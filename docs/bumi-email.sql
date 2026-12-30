-- E-mail marketing da loja Bumi pelo Resend (28/dez/2026, pedido do dono). Tela /email-marketing, edge fn bumi-email.
-- Quem recebe: view_b2c_email_marketing (docs/clientes-b2c.sql). As tabelas não têm policy DE PROPÓSITO: só a edge
-- function (service_role) lê e grava; a tela passa sempre por ela, que confere o módulo e quem pode enviar.

-- ============ PARTE 1 (migração bumi_email_campanhas, já no ar) ============
create table if not exists public.bumi_email_campanhas (
  slug text primary key, assunto text not null, html text not null, broadcast_id text,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
-- pedido de uso único (10 minutos) para manutenção sem login; nunca envia a clientes
create table if not exists public.bumi_email_pedidos (
  id uuid primary key default gen_random_uuid(),
  modo text not null check (modo in ('gravar','conferir','teste','arte','rascunho')), campanha text,
  criado_em timestamptz not null default now(), usado_em timestamptz, resposta jsonb
);
alter table public.bumi_email_campanhas enable row level security;
alter table public.bumi_email_pedidos enable row level security;
revoke all on public.bumi_email_campanhas, public.bumi_email_pedidos from public, anon, authenticated;

-- ============ PARTE 2 (migração bumi_email_tela) ============
alter table public.bumi_email_campanhas
  add column if not exists nome text not null default 'Campanha' check (char_length(nome) between 1 and 80),
  add column if not exists conteudo jsonb,          -- campos digitados na tela; o html é montado deles pela edge fn
  add column if not exists enviando_em timestamptz, -- gravado ANTES de chamar o Resend; trava contra envio dobrado
  add column if not exists enviado_em timestamptz,
  add column if not exists enviados int,
  add column if not exists enviado_por text;
-- imagens de topo dos e-mails: leitura pública (o e-mail precisa abrir a imagem), gravação só pela edge function
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bumi-email', 'bumi-email', true, 1048576, array['image/png', 'image/jpeg']) on conflict (id) do nothing;

-- ============ PARTE 3 (migração bumi_email_automaticos): e-mail que sai sozinho ============
alter table public.bumi_email_campanhas
  add column if not exists gatilho text unique check (gatilho in ('b2b_cadastro')), -- null = campanha comum
  add column if not exists ligado_em timestamptz;                                    -- null = desligado
-- quem disparou o gatilho com o e-mail ligado. Uma vez por e-mail, para sempre.
create table if not exists public.bumi_email_fila (
  id uuid primary key default gen_random_uuid(), gatilho text not null, email text not null, nome text,
  criado_em timestamptz not null default now(), tentativas int not null default 0, proxima_em timestamptz not null default now(), enviado_em timestamptz,
  desistiu_em timestamptz, erro text, resend_id text, unique (gatilho, email)
);
alter table public.bumi_email_fila enable row level security;
revoke all on public.bumi_email_fila from public, anon, authenticated;
create or replace view public.bumi_email_fila_resumo with (security_invoker = on) as
  select gatilho, count(enviado_em)::int enviados, max(enviado_em) ultimo_envio,
    count(*) filter (where enviado_em is null and desistiu_em is null and tentativas < 6 and criado_em > now() - interval '20 hours')::int na_fila,
    count(*) filter (where enviado_em is null and (desistiu_em is not null or tentativas >= 6 or criado_em <= now() - interval '20 hours'))::int com_erro
  from public.bumi_email_fila group by gatilho;
revoke all on public.bumi_email_fila_resumo from public, anon, authenticated;
grant select on public.bumi_email_fila_resumo to service_role;

-- cadastro NOVO no catálogo de atacado (repetir o cadastro é update e não entra). Um erro aqui nunca derruba o cadastro.
create or replace function public.bumi_email_de_cadastro_b2b() returns trigger language plpgsql security definer set search_path = '' as $f$
begin
  if exists (select 1 from public.bumi_email_campanhas where gatilho = 'b2b_cadastro' and ligado_em is not null) then
    insert into public.bumi_email_fila (gatilho, email, nome) values ('b2b_cadastro', lower(trim(new.email)), new.nome) on conflict do nothing;
  end if;
  return null;
exception when others then
  raise warning 'bumi_email_de_cadastro_b2b: %', sqlerrm;
  return null;
end $f$;
revoke all on function public.bumi_email_de_cadastro_b2b() from public, anon, authenticated;
create trigger trg_bumi_email_de_cadastro_b2b after insert on public.catalogo_cadastros
  for each row execute function public.bumi_email_de_cadastro_b2b();

-- a cada 2 minutos, e só chama a função se houver alguém esperando (a chave é a publicável)
select cron.schedule('bumi-email-fila', '*/2 * * * *', $c$
  select net.http_post(url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/bumi-email?fila=1',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || '<chave anon>'), body := '{}'::jsonb, timeout_milliseconds := 30000)
  where exists (select 1 from public.bumi_email_fila f join public.bumi_email_campanhas c on c.gatilho = f.gatilho and c.ligado_em is not null
    where f.enviado_em is null and f.desistiu_em is null and f.tentativas < 6 and f.proxima_em <= now() and f.criado_em > now() - interval '20 hours');
$c$);

-- DESFAZER A PARTE 3: select cron.unschedule('bumi-email-fila'); drop trigger trg_bumi_email_de_cadastro_b2b on public.catalogo_cadastros;
-- drop function public.bumi_email_de_cadastro_b2b(); drop view public.bumi_email_fila_resumo; drop table public.bumi_email_fila;
-- delete from public.bumi_email_campanhas where gatilho is not null; (as duas colunas podem ficar)

-- ============ PARTE 4 (migração bumi_email_cashback, 30/dez/2026): cashback individual ============
alter table public.bumi_email_campanhas drop constraint bumi_email_campanhas_gatilho_check;
alter table public.bumi_email_campanhas add constraint bumi_email_campanhas_gatilho_check check (gatilho in ('b2b_cadastro','cashback_compra'));
-- regras do dono: 10% do valor pago em produtos, 30 dias, compra mínima de R$ 49, cupom de um uso criado no painel da loja.

-- DESFAZER:
-- drop table public.bumi_email_pedidos; drop table public.bumi_email_campanhas; apagar o bucket bumi-email no painel.
