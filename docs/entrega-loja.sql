-- Entregas da loja Nuvemshop (LogManager / SOS): situação, atualização da loja e e-mails ao cliente (29/dez/2026, pedido do dono).
-- Quem grava é a edge function logmanager (?modulo=acompanhar), sempre relendo o pedido na LogManager. O app só lê, pela função
-- loja_entregas_painel() (módulos galpao ou financeiro). Nome, endereço e e-mail do cliente NÃO ficam aqui.
-- Desfazer: select cron.unschedule('logmanager-acompanhar'); drop function public.loja_entregas_painel(); drop table
--   public.loja_entrega_emails, public.loja_entregas, public.loja_entrega_config; drop function public.loja_prazo_entrega(timestamptz, date);
begin;
set local lock_timeout = '5s';

create table public.loja_entrega_config (
  id int primary key default 1 check (id = 1),
  emails_desde timestamptz,          -- nulo = e-mails desligados; só vale evento depois desta hora (nada retroativo)
  atualizar_loja boolean not null default true,
  espera_rota_min int not null default 30 check (espera_rota_min between 0 and 240)  -- "em rota" só vale se continuar assim por este tempo
);
insert into public.loja_entrega_config (id) values (1);

create table public.loja_entregas (
  pedido_id bigint primary key,       -- id do pedido na Nuvemshop
  numero int not null,
  ref text not null unique,           -- referência na LogManager
  rastreio text,
  status text, status_em timestamptz,
  coletado_em timestamptz, em_rota_em timestamptz, entregue_em timestamptz,
  previsao date, prazo date,          -- previsão da transportadora; data prometida ao cliente
  historico jsonb not null default '[]',
  encerrado_em timestamptz,
  loja_status text, loja_em timestamptz, loja_erro text, loja_tentado_em timestamptz, loja_eventos text[] not null default '{}',
  avisos text[] not null default '{}',-- avisos já mandados ao Discord
  lido_em timestamptz, erro text,
  criado_em timestamptz not null default now()
);

create table public.loja_entrega_emails (
  pedido_id bigint not null references public.loja_entregas on delete cascade,
  tipo text not null check (tipo in ('coletado', 'em_rota')),
  estado text not null check (estado in ('enviando', 'enviado', 'erro', 'pulado')),
  tentativas int not null default 1,
  resend_id text, erro text,
  em timestamptz not null default now(),
  primary key (pedido_id, tipo)       -- um e-mail de cada tipo por pedido
);

alter table public.loja_entrega_config enable row level security;
alter table public.loja_entregas enable row level security;
alter table public.loja_entrega_emails enable row level security;
revoke all on public.loja_entrega_config, public.loja_entregas, public.loja_entrega_emails from public, anon, authenticated;
grant all on public.loja_entrega_config, public.loja_entregas, public.loja_entrega_emails to service_role;

-- Data prometida: a mesma regra da Separação (docs/separacao-prazo-nuvemshop.sql).
create function public.loja_prazo_entrega(p_pago timestamptz, p_max date) returns date
language sql stable set search_path = public as $f$
  select proximo_dia_util(greatest(p_max, (p_pago at time zone 'America/Sao_Paulo')::date
    + case when (p_pago at time zone 'America/Sao_Paulo')::time > '12:00' then 1 else 0 end));
$f$;
revoke all on function public.loja_prazo_entrega(timestamptz, date) from public, anon;
grant execute on function public.loja_prazo_entrega(timestamptz, date) to authenticated, service_role;

create function public.loja_entregas_painel() returns jsonb
language plpgsql stable security definer set search_path = public as $f$
begin
  if not (tem_modulo('galpao') or tem_modulo('financeiro')) then raise exception 'sem acesso às entregas da loja' using errcode = '42501'; end if;
  return jsonb_build_object(
    'emails_ligados', (select emails_desde is not null from loja_entrega_config),
    'pedidos', coalesce((select jsonb_agg(x order by x.pago_em desc) from (
      select p.id::text pedido_id, p.numero, p.status loja_situacao, p.payment_status, p.pago_em, p.cidade, p.uf, p.total, p.envio_opcao,
             split_part(btrim(coalesce(p.raw #>> '{shipping_address,name}', '')), ' ', 1) cliente,
             coalesce(e.prazo, loja_prazo_entrega(p.pago_em, (p.raw #>> '{envio,entrega_max}')::date)) prazo,
             e.ref is not null com_entrega, e.rastreio, e.status, e.status_em, e.coletado_em, e.em_rota_em, e.entregue_em, e.previsao,
             coalesce(e.historico, '[]') historico, e.loja_status, e.loja_em, e.loja_erro, e.lido_em, e.erro,
             coalesce((select jsonb_object_agg(m.tipo, jsonb_build_object('estado', m.estado, 'em', m.em)) from loja_entrega_emails m where m.pedido_id = e.pedido_id), '{}') emails
      from nuvemshop_pedidos p left join loja_entregas e on e.pedido_id = p.id
      where p.payment_status = 'paid' and p.pago_em > now() - interval '90 days'
      order by p.pago_em desc limit 500) x), '[]'));
end $f$;
revoke all on function public.loja_entregas_painel() from public, anon;
grant execute on function public.loja_entregas_painel() to authenticated, service_role;

-- De 5 em 5 minutos, fora dos minutos cheios, e só se houver entrega aberta ou algo pendente na loja.
select cron.schedule('logmanager-acompanhar', '3-58/5 * * * *', $c$
  select net.http_post(url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/logmanager?modulo=acompanhar',
    headers := '{"Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb, timeout_milliseconds := 40000)
  where exists (select 1 from loja_entregas where encerrado_em is null or (loja_erro is not null and loja_tentado_em < now() - interval '1 hour' and criado_em > now() - interval '30 days'))
     or exists (select 1 from debug_fulfillment d where d.modulo = 'logmanager-envio' and d.resultado->>'estado' = 'enviado' and d.criado_em > now() - interval '30 days'
                and not exists (select 1 from loja_entregas e where e.pedido_id::text = d.etapa));
$c$);
commit;
