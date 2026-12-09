-- Visão financeira do estoque (09/dez/2026, pedido do dono): parado, lento e sem giro dentro de IA › Anúncios.
-- Base: mv_estoque_valor (estoque a custo da empresa + Fulls, venda 30 d com kit aberto; refresh no cron 167).
-- Acrescenta:
--   · mv_estoque_ultima_venda — última venda de cada produto com estoque, em qualquer canal (pedidos do Tiny, 540 dias;
--     direto ou como componente de kit). Ao vivo custa ~5,7 s, por isso é matview, refeita junto da mv_estoque_valor.
--   · view_estoque_financeiro — uma linha por produto com estoque, com a classificação de giro:
--       sem_giro = tem estoque e 0 vendido em 30 dias · parado = estoque > 120 dias de venda · lento = 60 a 120 dias · ok.
--   · view_estoque_financeiro_resumo — produtos e valor por classificação (a tela não soma no navegador).

begin;

create materialized view public.mv_estoque_ultima_venda as
with alvo as (select sku from public.mv_estoque_valor where estoque_total > 0),
it as (
  select i.sku, t.data_pedido::date as d
  from public.pedido_itens_tiny i join public.pedidos_tiny t on t.id = i.pedido_tiny_id
  where t.situacao <> 'cancelada' and t.data_pedido >= now() - interval '540 days'),
dir as (select sku, max(d) as d from it where sku in (select sku from alvo) group by 1),
kit as (
  select k.sku_componente as sku, max(it.d) as d
  from it join public.produto_kits k on k.sku_kit = it.sku
  where k.sku_componente in (select sku from alvo) group by 1)
select a.sku, greatest(dir.d, kit.d) as ultima_venda, now() as calculado_em
from alvo a left join dir using (sku) left join kit using (sku);

create unique index mv_estoque_ultima_venda_sku on public.mv_estoque_ultima_venda (sku);
revoke all on public.mv_estoque_ultima_venda from anon, public;
grant select on public.mv_estoque_ultima_venda to authenticated, service_role;

create view public.view_estoque_financeiro with (security_invoker = true) as
select m.sku, m.nome, m.marca, m.ativo, f.foto,
  m.custo, m.geral, m.geral_fonte, m.geral_em,
  coalesce(m.full_amazon, 0) + coalesce(m.full_ml, 0) + coalesce(m.full_shopee, 0) + coalesce(m.full_transito, 0) as fulls,
  m.full_amazon, m.full_ml, m.full_shopee, m.full_transito, m.estoque_total,
  m.valor_geral, m.valor_full, m.valor_total, m.un30, m.venda_dia,
  case when m.un30 > 0 then round(m.estoque_total / (m.un30 / 30.0)) end as cobertura_dias,
  u.ultima_venda,
  case when u.ultima_venda is not null then ((now() at time zone 'America/Sao_Paulo')::date - u.ultima_venda) end as dias_sem_venda,
  case
    when coalesce(m.un30, 0) = 0 then 'sem_giro'
    when m.estoque_total / (m.un30 / 30.0) > 120 then 'parado'
    when m.estoque_total / (m.un30 / 30.0) > 60 then 'lento'
    else 'ok' end as giro,
  m.status_compras, (m.geral_fonte = 'sistema') as pelo_sistema,
  (select count(*) from public.produto_kits k where k.sku_componente = m.sku) as n_kits,
  m.calculado_em,
  -- dias sem venda com "nunca vendeu" = 9999, para filtrar e ordenar (migração estoque_financeiro_dias_parado)
  coalesce((now() at time zone 'America/Sao_Paulo')::date - u.ultima_venda, 9999) as dias_parado
from public.mv_estoque_valor m
left join public.mv_estoque_ultima_venda u using (sku)
left join public.view_foto_produto f using (sku)
where m.estoque_total > 0;

revoke all on public.view_estoque_financeiro from anon, public;
grant select on public.view_estoque_financeiro to authenticated, service_role;

create view public.view_estoque_financeiro_resumo with (security_invoker = true) as
select giro, count(*) as produtos, round(sum(coalesce(valor_total, 0)), 2) as valor, sum(estoque_total) as unidades,
  count(*) filter (where geral_fonte = 'cadastro') as lidos_no_cadastro,
  round(sum(coalesce(valor_total, 0)) filter (where geral_fonte = 'cadastro'), 2) as valor_lido_no_cadastro,
  count(*) filter (where coalesce(custo, 0) = 0) as sem_custo,
  max(calculado_em) as calculado_em
from public.view_estoque_financeiro
group by rollup (giro);

revoke all on public.view_estoque_financeiro_resumo from anon, public;
grant select on public.view_estoque_financeiro_resumo to authenticated, service_role;

-- refeita junto da mv_estoque_valor (cron 167, 08h52 e 18h52)
select cron.alter_job(167, command := 'refresh materialized view concurrently public.mv_estoque_valor; refresh materialized view concurrently public.mv_estoque_ultima_venda');

commit;

-- desfazer:
-- begin;
-- select cron.alter_job(167, command := 'refresh materialized view concurrently public.mv_estoque_valor');
-- drop view public.view_estoque_financeiro_resumo;
-- drop view public.view_estoque_financeiro;
-- drop materialized view public.mv_estoque_ultima_venda;
-- commit;
