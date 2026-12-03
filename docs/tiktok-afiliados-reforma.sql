-- Afiliados do TikTok Shop (loja ACZ) — reforma da tela (02/dez/2026, opção B do dono).
-- Espelho do que o TikTok devolve (comissões abertas, pedidos de amostra, convites, pedidos de afiliado),
-- registro do que o app envia e a marcação interna "aprovado" de cada criador.
-- Escrita no espelho: só a edge fn tiktok-afiliados (service_role). Marcação: o app (módulo ads).

create table if not exists public.tiktok_afiliados_status (
  open_id text primary key,
  username text,
  aprovado boolean not null default false,
  aprovado_por text,
  aprovado_em timestamptz,
  obs text,
  atualizado_em timestamptz not null default now()
);

create table if not exists public.tiktok_afiliados_envios (
  id bigint generated always as identity primary key,
  tipo text not null check (tipo in ('mensagem','convite','amostra')),
  open_id text,
  username text,
  conversation_id text,
  texto text,
  dados jsonb,
  ok boolean,
  resposta text,
  enviado_por text,
  enviado_em timestamptz not null default now()
);
create index if not exists tiktok_afiliados_envios_open on public.tiktok_afiliados_envios (open_id, enviado_em desc);
create index if not exists tiktok_afiliados_envios_conv on public.tiktok_afiliados_envios (conversation_id, enviado_em);

create table if not exists public.tiktok_afiliados_comissoes (
  product_id text primary key,
  collab_id text,
  titulo text,
  imagem text,
  preco_min numeric,
  preco_max numeric,
  comissao_pct numeric,
  status_colab text,
  status_produto text,
  criadores_conteudo integer,
  criadores_vitrine integer,
  sincronizado_em timestamptz not null default now()
);

create table if not exists public.tiktok_afiliados_amostras (
  id text primary key,
  open_id text,
  username text,
  nome text,
  seguidores integer,
  vendas_brl numeric,
  entrega_pct numeric,
  product_id text,
  sku_id text,
  produto text,
  imagem text,
  comissao_pct numeric,
  origem text,
  status text,
  order_id text,
  aprovavel boolean,
  expira_em timestamptz,
  criado_em timestamptz,
  atualizado_tt timestamptz,
  sincronizado_em timestamptz not null default now()
);
create index if not exists tiktok_afiliados_amostras_open on public.tiktok_afiliados_amostras (open_id);

create table if not exists public.tiktok_afiliados_convites (
  id text primary key,
  nome text,
  status text,
  fim timestamptz,
  produtos jsonb,
  criadores jsonb,
  mensagem text,
  criado_por text,
  dados jsonb,
  criado_em timestamptz not null default now(),
  sincronizado_em timestamptz
);

create table if not exists public.tiktok_afiliados_pedidos (
  order_id text not null,
  sku_id text not null,
  criado_em timestamptz,
  username text,
  product_id text,
  seller_sku text,
  quantidade integer,
  preco numeric,
  comissao_pct numeric,
  comissao_estimada numeric,
  comissao_paga numeric,
  tipo_conteudo text,
  liquidacao text,
  devolvido text,
  open_collab_id text,
  target_collab_id text,
  sincronizado_em timestamptz not null default now(),
  primary key (order_id, sku_id)
);
create index if not exists tiktok_afiliados_pedidos_user on public.tiktok_afiliados_pedidos (username, criado_em desc);

alter table public.tiktok_afiliados_status enable row level security;
alter table public.tiktok_afiliados_envios enable row level security;
alter table public.tiktok_afiliados_comissoes enable row level security;
alter table public.tiktok_afiliados_amostras enable row level security;
alter table public.tiktok_afiliados_convites enable row level security;
alter table public.tiktok_afiliados_pedidos enable row level security;

create policy app_ler on public.tiktok_afiliados_status for select to authenticated using ((select tem_modulo('ads')));
create policy app_gravar on public.tiktok_afiliados_status for insert to authenticated with check ((select tem_modulo('ads')));
create policy app_alterar on public.tiktok_afiliados_status for update to authenticated using ((select tem_modulo('ads'))) with check ((select tem_modulo('ads')));
create policy app_ler on public.tiktok_afiliados_envios for select to authenticated using ((select tem_modulo('ads')));
create policy app_ler on public.tiktok_afiliados_comissoes for select to authenticated using ((select tem_modulo('ads')));
create policy app_ler on public.tiktok_afiliados_amostras for select to authenticated using ((select tem_modulo('ads')));
create policy app_ler on public.tiktok_afiliados_convites for select to authenticated using ((select tem_modulo('ads')));
create policy app_ler on public.tiktok_afiliados_pedidos for select to authenticated using ((select tem_modulo('ads')));

revoke all on public.tiktok_afiliados_status, public.tiktok_afiliados_envios, public.tiktok_afiliados_comissoes,
  public.tiktok_afiliados_amostras, public.tiktok_afiliados_convites, public.tiktok_afiliados_pedidos from anon, public;
grant select, insert, update on public.tiktok_afiliados_status to authenticated;
grant select on public.tiktok_afiliados_envios, public.tiktok_afiliados_comissoes, public.tiktok_afiliados_amostras,
  public.tiktok_afiliados_convites, public.tiktok_afiliados_pedidos to authenticated;
grant all on public.tiktok_afiliados_status, public.tiktok_afiliados_envios, public.tiktok_afiliados_comissoes,
  public.tiktok_afiliados_amostras, public.tiktok_afiliados_convites, public.tiktok_afiliados_pedidos to service_role;

-- Situação de cada criador do ranking (+ quem pediu amostra e não está no ranking).
-- vendendo > amostra a aprovar > amostra em andamento > convidado > mensagem > amostra concluída/cancelada > novo
create or replace view public.view_tiktok_afiliados_criadores with (security_invoker = true) as
with ped as (
  select username, count(distinct order_id)::int as pedidos, sum(preco * coalesce(quantidade, 1)) as vendas,
         sum(coalesce(comissao_paga, comissao_estimada)) as comissao, max(criado_em) as ultimo
  from public.tiktok_afiliados_pedidos group by username
), am as (
  select distinct on (open_id) open_id, status, order_id, expira_em, produto, criado_em
  from public.tiktok_afiliados_amostras where open_id is not null
  order by open_id, criado_em desc
), amn as (
  select open_id, count(*)::int as n,
         count(*) filter (where status = 'OVERDUE_CANCELLED')::int as sem_resposta,
         count(*) filter (where status = 'COMPLETED')::int as concluidas
  from public.tiktok_afiliados_amostras where open_id is not null group by open_id
), env as (
  select open_id,
         max(enviado_em) filter (where tipo = 'mensagem' and ok) as msg_em,
         max(enviado_em) filter (where tipo = 'convite' and ok) as convite_em
  from public.tiktok_afiliados_envios where open_id is not null group by open_id
), base as (
  select c.open_id, c.username, c.nome, c.seguidores, c.nivel::int as nivel, c.vendas_brl, c.parte_pets, c.vendas_pets_brl, c.dados, true as no_ranking
  from public.tiktok_afiliados_criadores c
  union all
  select * from (
    select distinct on (a.open_id) a.open_id, a.username, a.nome, a.seguidores, null::int as nivel, a.vendas_brl, null::numeric as parte_pets,
           null::numeric as vendas_pets_brl, jsonb_build_object('post', a.entrega_pct) as dados, false as no_ranking
    from public.tiktok_afiliados_amostras a
    where a.open_id is not null and not exists (select 1 from public.tiktok_afiliados_criadores c where c.open_id = a.open_id)
    order by a.open_id, a.criado_em desc
  ) x
)
select b.*,
  coalesce(s.aprovado, false) as aprovado, s.aprovado_por, s.aprovado_em, s.obs,
  coalesce(p.pedidos, 0) as pedidos, coalesce(p.vendas, 0) as vendas_conosco, coalesce(p.comissao, 0) as comissao_conosco, p.ultimo as ultima_venda,
  coalesce(amn.n, 0) as amostras, coalesce(amn.sem_resposta, 0) as amostras_sem_resposta, coalesce(amn.concluidas, 0) as amostras_concluidas,
  am.status as amostra_status, am.expira_em as amostra_expira, am.produto as amostra_produto,
  env.msg_em, env.convite_em,
  case
    when coalesce(p.pedidos, 0) > 0 then 'vendendo'
    when am.order_id = '0' and am.status not like '%CANCELLED' and am.status <> 'COMPLETED' then 'amostra_aprovar'
    when am.order_id <> '0' and am.status not like '%CANCELLED' and am.status <> 'COMPLETED' then 'amostra_andamento'
    when env.convite_em is not null then 'convidado'
    when env.msg_em is not null then 'mensagem'
    when am.status = 'COMPLETED' then 'amostra_entregue'
    when am.status = 'OVERDUE_CANCELLED' then 'amostra_sem_resposta'
    when am.status is not null then 'amostra_cancelada'
    else 'novo'
  end as situacao
from base b
left join public.tiktok_afiliados_status s on s.open_id = b.open_id
left join ped p on p.username = b.username
left join am on am.open_id = b.open_id
left join amn on amn.open_id = b.open_id
left join env on env.open_id = b.open_id;

grant select on public.view_tiktok_afiliados_criadores to authenticated;
revoke all on public.view_tiktok_afiliados_criadores from anon, public;

-- Produtos com comissão aberta (open collaboration) e a margem SEM a comissão de afiliado.
-- A taxa efetiva do TikTok (view_tiktok_taxas = 1 − recebido/venda, 120 d) já tem dentro a comissão dos
-- afiliados daquele período; aqui ela sai (comissão estimada dos pedidos de afiliado ÷ venda), para a tela
-- somar só a comissão do convite. bumi = título com "Bumi".
create or replace view public.view_tiktok_afiliados_produtos with (security_invoker = true) as
with tx as (select taxa_pct, imp_pct from public.view_tiktok_taxas),
af as (
  select coalesce(sum(coalesce(comissao_paga, comissao_estimada)), 0) as comissao
  from public.tiktok_afiliados_pedidos where criado_em > now() - interval '120 days' and coalesce(devolvido, 'No') <> 'Yes'
),
vd as (
  select nullif(sum(venda), 0) as venda from public.view_margem_pedido_v2
  where marketplace = 'tiktok' and recebido_estimado is not null and data_pedido > now() - interval '120 days'
),
aj as (
  select greatest(0, least(tx.taxa_pct, tx.taxa_pct - coalesce(af.comissao / vd.venda, 0))) as taxa_sem_af, tx.imp_pct,
         coalesce(af.comissao / vd.venda, 0) as parte_af
  from tx, af, vd
)
select co.product_id, co.collab_id, co.titulo, co.imagem, co.comissao_pct as comissao_aberta_pct, co.status_produto,
       co.criadores_conteudo, co.criadores_vitrine, (co.titulo ilike '%bumi%') as bumi,
       m.sku_id, m.seller_sku, m.preco, m.cmv, m.vendas_30d, m.foto,
       round(aj.taxa_sem_af, 4) as taxa_sem_afiliado, round(aj.parte_af, 4) as parte_afiliado_na_taxa, aj.imp_pct,
       round(m.preco * (1 - aj.taxa_sem_af - aj.imp_pct) - m.cmv, 2) as mc_sem_afiliado,
       round((m.preco * (1 - aj.taxa_sem_af - aj.imp_pct) - m.cmv) / nullif(m.preco, 0), 4) as mc_sem_afiliado_pct
from public.tiktok_afiliados_comissoes co
cross join aj
left join public.view_tiktok_produtos_mc m on m.product_id = co.product_id and m.status = 'ACTIVATE';

grant select on public.view_tiktok_afiliados_produtos to authenticated;
revoke all on public.view_tiktok_afiliados_produtos from anon, public;

-- Números do topo (vendas por afiliados 30 d, criadores vendendo, convites ativos, amostras).
create or replace function public.tiktok_afiliados_painel()
returns jsonb language sql stable security definer set search_path = public as $$
  select case when not tem_modulo('ads') then null else jsonb_build_object(
    'vendas_30d', (select coalesce(sum(preco * coalesce(quantidade,1)), 0) from tiktok_afiliados_pedidos where criado_em > now() - interval '30 days'),
    'pedidos_30d', (select count(distinct order_id) from tiktok_afiliados_pedidos where criado_em > now() - interval '30 days'),
    'comissao_30d', (select coalesce(sum(coalesce(comissao_paga, comissao_estimada)), 0) from tiktok_afiliados_pedidos where criado_em > now() - interval '30 days'),
    'criadores_vendendo_30d', (select count(distinct username) from tiktok_afiliados_pedidos where criado_em > now() - interval '30 days'),
    'convites_ativos', (select count(*) from tiktok_afiliados_convites where coalesce(status, 'ONGOING') = 'ONGOING' and (fim is null or fim > now())),
    'amostras_aprovar', (select count(*) from tiktok_afiliados_amostras where order_id = '0' and status not like '%CANCELLED' and status <> 'COMPLETED'),
    'amostras_vencem_24h', (select count(*) from tiktok_afiliados_amostras where order_id = '0' and status not like '%CANCELLED' and status <> 'COMPLETED' and expira_em < now() + interval '24 hours'),
    'amostras_sem_resposta', (select count(*) from tiktok_afiliados_amostras where status = 'OVERDUE_CANCELLED'),
    'nao_enviamos', (select count(*) from tiktok_afiliados_amostras where status = 'SELLER_NOT_SHIP_CANCELLED'),
    'sincronizado_em', (select max(sincronizado_em) from tiktok_afiliados_amostras)
  ) end;
$$;
revoke all on function public.tiktok_afiliados_painel() from public, anon;
grant execute on function public.tiktok_afiliados_painel() to authenticated, service_role;

-- Cron (jobid 210): tiktok-afiliados-sync 11,41 * * * * → POST tiktok-afiliados?modulo=sync (Bearer publicável).

-- Rollback:
-- select cron.unschedule('tiktok-afiliados-sync');
-- drop function if exists public.tiktok_afiliados_painel();
-- drop view if exists public.view_tiktok_afiliados_produtos, public.view_tiktok_afiliados_criadores;
-- drop table if exists public.tiktok_afiliados_pedidos, public.tiktok_afiliados_convites, public.tiktok_afiliados_amostras,
--   public.tiktok_afiliados_comissoes, public.tiktok_afiliados_envios, public.tiktok_afiliados_status;
