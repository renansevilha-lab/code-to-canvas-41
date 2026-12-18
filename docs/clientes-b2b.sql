-- Clientes B2B: uma linha por cliente de atacado/revenda — 17/dez/2026, pedido do dono.
--
-- Junta o que estava espalhado: catalogo_cadastros (quem se cadastrou para ver preços), catalogo_contatos_whatsapp
-- (quem tocou no WhatsApp do catálogo), catalogo_pedidos (pedidos do catálogo) e o histórico do Tiny pelo CNPJ.
-- Quem se cadastra ou pede no catálogo entra sozinho (gatilhos); a equipe completa e cadastra à mão na tela /clientes-b2b.
-- O que a equipe preencheu nunca é sobrescrito pelo catálogo (só completa campo vazio).
-- Base para o e-mail marketing: email_descadastrado_em guarda quem pediu para não receber.
-- Desfazer: no fim do arquivo.

-- ============ PARTE 1: tabela e entrada pelos cadastros e contatos do catálogo ============
create table public.b2b_clientes (
  id uuid primary key default gen_random_uuid(),
  nome text not null check (char_length(nome) between 1 and 120),        -- pessoa de contato
  loja text check (char_length(loja) <= 120),                             -- nome da loja / fantasia
  razao_social text check (char_length(razao_social) <= 160),
  cnpj text check (cnpj ~ '^[0-9A-Z]{14}$'),                               -- só dígitos (aceita o CNPJ alfanumérico)
  email text check (char_length(email) <= 160 and email = lower(email)),
  whatsapp text check (whatsapp ~ '^[0-9]{10,13}$'),
  cidade text check (char_length(cidade) <= 80),
  uf text check (uf ~ '^[A-Z]{2}$'),
  tabela_id text check (tabela_id in ('lojas', '7t', '14t')),
  etapa text not null default 'interessado' check (etapa in ('interessado', 'negociando', 'cliente', 'inativo', 'perdido')),
  origem text not null check (origem in ('catalogo', 'whatsapp', 'manual')),
  lojista boolean,
  cadastro_id uuid unique references public.catalogo_cadastros(id) on delete set null,
  contato_id uuid unique references public.catalogo_contatos_whatsapp(id) on delete set null,
  email_descadastrado_em timestamptz,                                      -- pediu para não receber e-mail marketing
  observacoes text check (char_length(observacoes) <= 2000),
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
create unique index b2b_clientes_email on public.b2b_clientes (email) where email is not null;
create unique index b2b_clientes_cnpj on public.b2b_clientes (cnpj) where cnpj is not null;

alter table public.b2b_clientes enable row level security;
revoke all on public.b2b_clientes from public, anon, authenticated;
grant select, insert, delete on public.b2b_clientes to authenticated;
grant update (nome, loja, razao_social, cnpj, email, whatsapp, cidade, uf, tabela_id, etapa, lojista, email_descadastrado_em, observacoes)
  on public.b2b_clientes to authenticated;
grant all on public.b2b_clientes to service_role;
create policy app_ler on public.b2b_clientes for select to authenticated using ((select public.tem_modulo('financeiro')));
create policy app_criar on public.b2b_clientes for insert to authenticated
  with check ((select public.tem_modulo('financeiro')) and origem = 'manual' and cadastro_id is null and contato_id is null);
create policy app_mudar on public.b2b_clientes for update to authenticated
  using ((select public.tem_modulo('financeiro'))) with check ((select public.tem_modulo('financeiro')));
create policy app_apagar on public.b2b_clientes for delete to authenticated using ((select public.tem_modulo('financeiro')) and origem = 'manual');

create function public.b2b_clientes_carimbo() returns trigger language plpgsql security definer set search_path = public as $f$
begin
  new.atualizado_em := now();
  if auth.uid() is not null then
    new.atualizado_por := (select p.nome from public.perfis_usuario p where p.user_id = auth.uid());
  end if;
  return new;
end $f$;
revoke all on function public.b2b_clientes_carimbo() from public, anon, authenticated;
create trigger trg_b2b_clientes_carimbo before insert or update on public.b2b_clientes
  for each row execute function public.b2b_clientes_carimbo();

-- Acha o cliente (cadastro → contato → e-mail → CNPJ) e só completa o que está vazio; senão cria. Uso interno dos gatilhos.
create function public.b2b_cliente_sincronizar(
  p_nome text, p_email text, p_whatsapp text, p_cnpj text, p_lojista boolean, p_cadastro uuid, p_contato uuid, p_origem text,
  p_loja text default null, p_cidade text default null, p_uf text default null, p_tabela text default null
) returns uuid language plpgsql security definer set search_path = public as $f$
declare
  v_id uuid;
  v_email text := nullif(lower(trim(p_email)), '');
  v_cnpj text := nullif(upper(regexp_replace(coalesce(p_cnpj, ''), '[^0-9A-Za-z]', '', 'g')), '');
  v_whats text := nullif(regexp_replace(coalesce(p_whatsapp, ''), '\D', '', 'g'), '');
  v_uf text := nullif(upper(trim(p_uf)), '');
begin
  if v_cnpj !~ '^[0-9A-Z]{14}$' then v_cnpj := null; end if;
  if v_whats !~ '^[0-9]{10,13}$' then v_whats := null; end if;
  if v_uf !~ '^[A-Z]{2}$' then v_uf := null; end if;
  if p_tabela not in ('lojas', '7t', '14t') then p_tabela := null; end if;
  select id into v_id from public.b2b_clientes where p_cadastro is not null and cadastro_id = p_cadastro;
  if v_id is null then select id into v_id from public.b2b_clientes where p_contato is not null and contato_id = p_contato; end if;
  if v_id is null then select id into v_id from public.b2b_clientes where v_email is not null and email = v_email; end if;
  if v_id is null then select id into v_id from public.b2b_clientes where v_cnpj is not null and cnpj = v_cnpj; end if;

  if v_id is null then
    insert into public.b2b_clientes (nome, email, whatsapp, cnpj, lojista, cadastro_id, contato_id, origem, loja, cidade, uf, tabela_id)
    values (left(coalesce(nullif(trim(p_nome), ''), v_email, 'Sem nome'), 120), v_email, v_whats, v_cnpj, p_lojista, p_cadastro, p_contato, p_origem,
            nullif(left(trim(p_loja), 120), ''), nullif(left(trim(p_cidade), 80), ''), v_uf, p_tabela)
    returning id into v_id;
  else
    update public.b2b_clientes c set
      email = coalesce(c.email, case when not exists (select 1 from public.b2b_clientes o where o.email = v_email and o.id <> c.id) then v_email end),
      cnpj = coalesce(c.cnpj, case when not exists (select 1 from public.b2b_clientes o where o.cnpj = v_cnpj and o.id <> c.id) then v_cnpj end),
      whatsapp = coalesce(c.whatsapp, v_whats),
      lojista = coalesce(c.lojista, p_lojista),
      cadastro_id = coalesce(c.cadastro_id, p_cadastro),
      contato_id = coalesce(c.contato_id, p_contato),
      loja = coalesce(c.loja, nullif(left(trim(p_loja), 120), '')),
      cidade = coalesce(c.cidade, nullif(left(trim(p_cidade), 80), '')),
      uf = coalesce(c.uf, v_uf),
      tabela_id = coalesce(c.tabela_id, p_tabela)
    where c.id = v_id;
  end if;
  return v_id;
end $f$;
revoke all on function public.b2b_cliente_sincronizar(text, text, text, text, boolean, uuid, uuid, text, text, text, text, text) from public, anon, authenticated;

create function public.b2b_clientes_de_cadastro() returns trigger language plpgsql security definer set search_path = public as $f$
begin
  perform public.b2b_cliente_sincronizar(new.nome, new.email, new.whatsapp, new.cnpj, new.lojista, new.id, null, 'catalogo');
  return new;
exception when others then
  raise warning 'b2b_clientes (cadastro %): %', new.id, sqlerrm;  -- nunca derruba o cadastro do catálogo
  return new;
end $f$;
revoke all on function public.b2b_clientes_de_cadastro() from public, anon, authenticated;
create trigger trg_b2b_clientes_de_cadastro after insert or update on public.catalogo_cadastros
  for each row execute function public.b2b_clientes_de_cadastro();

create function public.b2b_clientes_de_contato() returns trigger language plpgsql security definer set search_path = public as $f$
begin
  perform public.b2b_cliente_sincronizar(new.nome, new.email, null, null, null, null, new.id, 'whatsapp');
  return new;
exception when others then
  raise warning 'b2b_clientes (contato %): %', new.id, sqlerrm;
  return new;
end $f$;
revoke all on function public.b2b_clientes_de_contato() from public, anon, authenticated;
create trigger trg_b2b_clientes_de_contato after insert or update on public.catalogo_contatos_whatsapp
  for each row execute function public.b2b_clientes_de_contato();

-- carga inicial: cadastros primeiro (dados mais completos), depois os contatos do WhatsApp
select public.b2b_cliente_sincronizar(nome, email, whatsapp, cnpj, lojista, id, null, 'catalogo') from public.catalogo_cadastros order by criado_em;
select public.b2b_cliente_sincronizar(nome, email, null, null, null, null, id, 'whatsapp') from public.catalogo_contatos_whatsapp order by criado_em;

-- ============ PARTE 2: pedidos do catálogo (depois que catalogo_pedidos existe) e a view da tela ============
-- Pedido novo: completa loja/cidade/UF/tabela e põe em "negociando"; confirmado ou enviado: "cliente".
create function public.b2b_clientes_de_pedido() returns trigger language plpgsql security definer set search_path = public as $f$
declare v_id uuid;
begin
  v_id := public.b2b_cliente_sincronizar(new.nome, new.email, new.whatsapp, new.cnpj, new.lojista, new.cadastro_id, null, 'catalogo',
                                          new.loja, new.cidade, new.uf, new.tabela_id);
  if new.status in ('confirmado', 'enviado') then
    update public.b2b_clientes set etapa = 'cliente' where id = v_id and etapa <> 'cliente';
  elsif tg_op = 'INSERT' and new.status = 'novo' then
    update public.b2b_clientes set etapa = 'negociando' where id = v_id and etapa in ('interessado', 'inativo', 'perdido');
  end if;
  return new;
exception when others then
  raise warning 'b2b_clientes (pedido %): %', new.codigo, sqlerrm;
  return new;
end $f$;
revoke all on function public.b2b_clientes_de_pedido() from public, anon, authenticated;
create trigger trg_b2b_clientes_de_pedido after insert or update of status, loja, cidade, uf on public.catalogo_pedidos
  for each row execute function public.b2b_clientes_de_pedido();

select public.b2b_cliente_sincronizar(nome, email, whatsapp, cnpj, lojista, cadastro_id, null, 'catalogo', loja, cidade, uf, tabela_id)
  from public.catalogo_pedidos order by criado_em;
update public.b2b_clientes c set etapa = case when exists (select 1 from public.catalogo_pedidos p where p.cadastro_id = c.cadastro_id and p.status in ('confirmado','enviado')) then 'cliente' else 'negociando' end
 where etapa = 'interessado' and exists (select 1 from public.catalogo_pedidos p where p.cadastro_id = c.cadastro_id and p.status <> 'cancelado');

-- histórico do Tiny pelo CNPJ (só fora dos marketplaces)
create index if not exists pedidos_tiny_doc_sem_canal_idx on public.pedidos_tiny ((regexp_replace(coalesce(cliente_cpf_cnpj, ''), '[^0-9A-Za-z]', '', 'g'))) where marca_canal is null;

-- A tela lê esta view: cliente + pedidos do catálogo (sem cancelados) + compras no Tiny pelo CNPJ (fora dos marketplaces).
create view public.view_b2b_clientes with (security_invoker = true) as
select c.*,
       coalesce(pc.n, 0) as pedidos_catalogo, coalesce(pc.total, 0) as total_catalogo, pc.ultimo as ultimo_catalogo,
       coalesce(pt.n, 0) as pedidos_tiny, coalesce(pt.total, 0) as total_tiny, pt.ultimo as ultimo_tiny,
       greatest(pc.ultimo, pt.ultimo) as ultimo_pedido,
       cad.acessos as acessos_catalogo
from public.b2b_clientes c
left join public.catalogo_cadastros cad on cad.id = c.cadastro_id
left join lateral (
  select count(*) n, sum(p.total) total, max(p.criado_em) ultimo from public.catalogo_pedidos p
   where p.status <> 'cancelado' and (p.cadastro_id = c.cadastro_id or (c.cnpj is not null and p.cnpj = c.cnpj))
) pc on true
left join lateral (
  select count(*) n, sum(t.valor_total) total, max(t.data_pedido)::timestamptz ultimo from public.pedidos_tiny t
   where c.cnpj is not null and t.marca_canal is null and regexp_replace(coalesce(t.cliente_cpf_cnpj, ''), '[^0-9A-Za-z]', '', 'g') = c.cnpj
) pt on true;
grant select on public.view_b2b_clientes to authenticated;

-- DESFAZER:
-- drop view public.view_b2b_clientes; drop index public.pedidos_tiny_doc_sem_canal_idx;
-- drop trigger trg_b2b_clientes_de_pedido on public.catalogo_pedidos; drop function public.b2b_clientes_de_pedido();
-- drop trigger trg_b2b_clientes_de_contato on public.catalogo_contatos_whatsapp; drop function public.b2b_clientes_de_contato();
-- drop trigger trg_b2b_clientes_de_cadastro on public.catalogo_cadastros; drop function public.b2b_clientes_de_cadastro();
-- drop function public.b2b_cliente_sincronizar(text, text, text, text, boolean, uuid, uuid, text, text, text, text, text);
-- drop table public.b2b_clientes; drop function public.b2b_clientes_carimbo();
