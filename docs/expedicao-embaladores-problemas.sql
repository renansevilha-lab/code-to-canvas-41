-- 15/dez/2026 (pedido do dono): Monitor interativo.
-- 1) expedicao_embaladores(p_de, p_ate): "Quem embalou" com filtro de período (Ontem, 7 dias, Mês, Mês passado).
--    Mesma regra do expedicao_tv: embalado = último registro 'embalado' do separacao_log por pedido (separacao_id),
--    no nome de quem estava logado; unidades da separacao_tiny; dia em Brasília.
-- 2) expedicao_tv_problemas(): a lista de pedidos por trás do quadro "Pedidos com problema" (abre em /monitor-problemas).
--    Copia as CTEs fila/fora/pend do expedicao_tv (mesma regra de motivo) e acrescenta pedido, nº no Tiny, canal e produto.
--    Se a regra de motivo do expedicao_tv mudar, mude aqui também.
-- Desfazer: drop function public.expedicao_embaladores(date, date); drop function public.expedicao_tv_problemas();

create or replace function public.expedicao_embaladores(p_de date, p_ate date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare r jsonb;
begin
  if not (public.tem_modulo('galpao') or public.tem_modulo('tv')) then
    raise exception 'sem acesso ao painel da expedicao' using errcode = '42501';
  end if;
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 400 then
    raise exception 'periodo invalido';
  end if;
  with emb as materialized (
    select distinct on (l.separacao_id) l.separacao_id, l.usuario, l.criado_em
    from public.separacao_log l
    where l.evento = 'embalado' and l.separacao_id is not null
      and l.criado_em >= (p_de::timestamp at time zone 'America/Sao_Paulo')
      and l.criado_em < ((p_ate + 1)::timestamp at time zone 'America/Sao_Paulo')
    order by l.separacao_id, l.criado_em desc
  ), x as (
    select coalesce(nullif(btrim(e.usuario), ''), 'Sem nome') as nome, count(*) as n,
           coalesce(sum(s.qtd_unidades), 0) as un, max(e.criado_em) as ult,
           count(distinct (e.criado_em at time zone 'America/Sao_Paulo')::date) as dias
    -- igual ao expedicao_tv: so conta pedido que saiu da fila (situacao <> 1)
    from emb e join public.separacao_tiny s on s.separacao_id = e.separacao_id and s.situacao <> 1
    group by 1
  )
  select jsonb_build_object(
    'de', p_de, 'ate', p_ate,
    'pedidos', coalesce(sum(n), 0), 'unidades', coalesce(sum(un), 0),
    'pessoas', coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'pedidos', n, 'unidades', un, 'ultimo', ult, 'dias', dias) order by n desc), '[]'::jsonb))
  into r from x;
  return r;
end
$fn$;
revoke all on function public.expedicao_embaladores(date, date) from public, anon;
grant execute on function public.expedicao_embaladores(date, date) to authenticated, service_role;

create or replace function public.expedicao_tv_problemas()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare r jsonb;
begin
  if not (public.tem_modulo('galpao') or public.tem_modulo('tv')) then
    raise exception 'sem acesso ao painel da expedicao' using errcode = '42501';
  end if;
  with par as materialized (
    select now() as agora,
           ((now() at time zone 'America/Sao_Paulo')::date)::timestamp at time zone 'America/Sao_Paulo' as ini,
           coalesce((select importacao_min from public.expedicao_tv_config where id = 1), 40) as imp_min,
           coalesce((select etiqueta_min from public.expedicao_tv_config where id = 1), 60) as etq_min
  ), fila as materialized (
    -- mesma regra do expedicao_tv (CTE fila)
    select s.separacao_id, pt.numero_ecommerce as pedido, pt.numero_pedido::text as tiny_numero, s.marca_canal as canal,
           s.nome_produto as produto, s.qtd_skus, s.qtd_unidades, pt.situacao as situacao_tiny, p.status_pedido as status_mkt, s.tag_lote as tag,
           coalesce(p.data_pagamento_shopee, p.data_pedido, pt.criado_em) as entrou,
           (p.ship_by_date at time zone 'America/Sao_Paulo')::date as vence,
           case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER'
                when s.marca_canal ilike '%shopee%' then 'SPX'
                when pt.forma_envio ilike '%mercado%' or s.marca_canal ilike '%mercado%' then case when p.logistica_tipo = 'self_service' then 'ML_FLEX' else 'ML' end
                when pt.forma_envio ilike '%tiktok%' or s.marca_canal ilike '%tiktok%' then 'TIKTOK'
                else 'OUTROS' end as grupo,
           case
             when p.status_pedido = 'CANCELLED' then 'cancelado'
             when exists (select 1 from public.impressao_etiquetas ie where ie.separacao_id = s.separacao_id and ie.estado in ('done','forcado')) then 'impresso'
             when s.marca_canal not ilike '%shopee%' then 'pronto'
             when exists (select 1 from public.etiquetas_cache ec where ec.order_sn = pt.numero_ecommerce) then 'pronto'
             when coalesce(p.data_pagamento_shopee, p.data_pedido, pt.criado_em) > (select agora from par) - make_interval(mins => (select etq_min from par)) then 'aguardando'
             when p.status_pedido = 'PROCESSED' then 'shopee_recusou'
             when pt.situacao in ('faturada','pronto_envio')
               or exists (select 1 from public.nfe_emissao n where n.pedido_ref = pt.numero_ecommerce and n.operacao = 'venda' and n.ambiente = 1 and n.estado = 'autorizada') then 'shopee_nao_liberou'
             else 'sem_nota' end as estado
    from public.separacao_tiny s
    join public.pedidos_tiny pt on pt.numero_pedido = s.venda_numero
    left join lateral (
      select px.opcao_envio, px.status_pedido, px.data_pedido, px.data_pagamento_shopee, px.ship_by_date, px.logistica_tipo
      from public.pedidos px
      where px.id = pt.numero_ecommerce or px.pack_id = pt.numero_ecommerce
      order by (px.id = pt.numero_ecommerce) desc, px.ship_by_date desc nulls last limit 1) p on true
    where s.situacao = 1 and coalesce(pt.situacao, '') not in ('enviada','entregue','cancelada')
  ), fora as materialized (
    -- mesma regra do expedicao_tv (CTE fora)
    select case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER' else 'SPX' end as grupo,
           coalesce(p.data_pagamento_shopee, p.data_pedido) as entrou, 'nao_importado'::text as motivo,
           (p.ship_by_date at time zone 'America/Sao_Paulo')::date as vence,
           p.id as pedido, null::text as tiny_numero, coalesce(l.nome, 'Shopee') as canal, p.status_pedido as status_mkt, null::text as situacao_tiny
    from public.pedidos p left join public.lojas l on l.shop_id = p.shop_id
    where p.marketplace = 'shopee' and p.status_pedido in ('READY_TO_SHIP','PROCESSED') and coalesce(p.opcao_envio, '') <> 'Full'
      and p.data_pedido > now() - interval '6 days'
      and not exists (select 1 from public.pedidos_tiny pt where pt.numero_ecommerce = p.id)
    union all
    select case when p.logistica_tipo = 'self_service' then 'ML_FLEX' else 'ML' end, p.data_pedido, 'nao_importado',
           (p.ship_by_date at time zone 'America/Sao_Paulo')::date, p.id, null, coalesce(l.nome, 'Mercado Livre'), p.status_pedido, null
    from public.pedidos p left join public.lojas l on l.shop_id = p.shop_id
    where p.marketplace = 'mercadolivre' and p.status_pedido = 'PAID' and coalesce(p.logistica_tipo, '') <> 'fulfillment'
      and p.data_pedido > now() - interval '3 days'
      and not exists (select 1 from public.pedidos_tiny pt where pt.numero_ecommerce = p.id or pt.numero_ecommerce = p.pack_id)
    union all
    select 'TIKTOK', coalesce(t.pago_em, t.criado_em_tt), 'nao_importado', null::date, t.id::text, null, 'TikTok', t.status, null
    from public.tiktok_pedidos t
    where t.status in ('AWAITING_SHIPMENT','AWAITING_COLLECTION') and t.criado_em_tt > now() - interval '6 days'
      and not exists (select 1 from public.pedidos_tiny pt where pt.numero_ecommerce = t.id::text)
    union all
    select case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER'
                when pt.marca_canal ilike '%shopee%' then 'SPX'
                when pt.marca_canal ilike '%tiktok%' then 'TIKTOK' else 'OUTROS' end,
           coalesce(p.data_pagamento_shopee, p.data_pedido, pt.criado_em), 'tiny_nao_aprovou', (p.ship_by_date at time zone 'America/Sao_Paulo')::date,
           pt.numero_ecommerce, pt.numero_pedido::text, pt.marca_canal, p.status_pedido, pt.situacao
    from public.pedidos_tiny pt
    left join public.pedidos p on p.id = pt.numero_ecommerce
    where pt.situacao = 'aberta' and pt.criado_em > now() - interval '6 days'
      and pt.marca_canal not ilike '%mercado%' and pt.marca_canal not ilike '%temu%' and pt.marca_canal not ilike '%shein%'
      and coalesce(p.status_pedido, '') not in ('CANCELLED','UNPAID')
      and not exists (select 1 from public.separacao_tiny s where s.venda_numero = pt.numero_pedido)
  ), lista as (
    select f.estado as motivo, f.grupo, f.pedido, f.tiny_numero, f.canal,
           case when f.qtd_skus > 1 then 'Pedido com vários produtos' else f.produto end as produto, f.qtd_unidades as unidades,
           f.entrou, f.vence, f.situacao_tiny, f.status_mkt, f.tag
    from fila f where f.estado in ('sem_nota','shopee_nao_liberou','shopee_recusou')
    union all
    select 'tiny', o.grupo, o.pedido, o.tiny_numero, o.canal,
           (select string_agg(distinct pi.nome_produto, ' + ') from public.pedido_itens pi where pi.pedido_id = o.pedido),
           (select sum(pi.quantidade)::int from public.pedido_itens pi where pi.pedido_id = o.pedido),
           o.entrou, o.vence, o.situacao_tiny, o.status_mkt, null
    from fora o where o.entrou <= (select agora from par) - make_interval(mins => (select imp_min from par))
    union all
    -- impressao com erro ou presa hoje (mesma regra do expedicao_tv)
    select 'impressao', null, ie.order_sn, s.venda_numero::text, s.marca_canal,
           case when s.qtd_skus > 1 then 'Pedido com vários produtos' else s.nome_produto end, s.qtd_unidades,
           ie.enviado_em, null::date, null, ie.estado, coalesce(ie.tag_lote, s.tag_lote)
    from (select distinct on (x.separacao_id) x.* from public.impressao_etiquetas x
          where x.enviado_em >= (select ini from par)
            and (x.estado in ('error','preso') or (x.estado = 'sent' and x.enviado_em < (select agora from par) - interval '5 minutes'))
            and not exists (select 1 from public.impressao_etiquetas o where o.separacao_id = x.separacao_id and o.estado in ('done','forcado'))
          order by x.separacao_id, x.enviado_em desc) ie
    left join public.separacao_tiny s on s.separacao_id = ie.separacao_id
  )
  select coalesce(jsonb_agg(to_jsonb(l)), '[]'::jsonb) into r from lista l;
  return r;
end
$fn$;
revoke all on function public.expedicao_tv_problemas() from public, anon;
grant execute on function public.expedicao_tv_problemas() to authenticated, service_role;
