-- Painel da expedicao para a TV (/tv-expedicao) — 10/dez/2026, pedido do dono.
-- Migracoes aplicadas: expedicao_tv_tabelas, expedicao_tv_funcao, expedicao_tv_pedido_do_dia_pelo_prazo e
-- expedicao_tv_shopee_sem_prazo_fora_do_dia (de dia, com o OK do dono).
-- A tela so desenha: tudo vem de expedicao_tv().
--
-- Desfazer:
--   drop function if exists public.expedicao_tv();
--   drop table if exists public.expedicao_corte, public.expedicao_tv_config;
--
-- Mudar um horario de corte (vale na proxima leitura da TV, 15 s):
--   update public.expedicao_corte set hora = '12:30', atualizado_em = now() where grupo = 'ER';
-- Mudar os prazos "normais" (minutos):
--   update public.expedicao_tv_config set importacao_min = 40, etiqueta_min = 60 where id = 1;

create table if not exists public.expedicao_corte (
  grupo text primary key,              -- TIKTOK | ML | ER | SPX
  nome text not null,
  sigla text not null,
  hora time not null,                  -- horario de Brasilia
  ordem int not null default 0,
  ativo boolean not null default true,
  atualizado_em timestamptz not null default now()
);
insert into public.expedicao_corte (grupo, nome, sigla, hora, ordem) values
  ('TIKTOK', 'TikTok', 'TT', '12:00', 1),
  ('ML', 'Mercado Livre', 'ML', '12:00', 2),
  ('ER', 'Entrega Rápida', 'ER', '12:30', 3),
  ('SPX', 'Shopee Express', 'SPX', '16:00', 4)
on conflict (grupo) do nothing;

create table if not exists public.expedicao_tv_config (
  id int primary key default 1 check (id = 1),
  importacao_min int not null default 40,   -- pago e fora do Tiny ha mais que isto = problema
  etiqueta_min int not null default 60,     -- na fila sem etiqueta ha mais que isto = problema
  atualizado_em timestamptz not null default now()
);
insert into public.expedicao_tv_config (id) values (1) on conflict (id) do nothing;

alter table public.expedicao_corte enable row level security;
alter table public.expedicao_tv_config enable row level security;
revoke all on public.expedicao_corte, public.expedicao_tv_config from anon, public;
grant select, insert, update, delete on public.expedicao_corte, public.expedicao_tv_config to authenticated;
grant all on public.expedicao_corte, public.expedicao_tv_config to service_role;

create policy expedicao_corte_ler on public.expedicao_corte for select to authenticated
  using ((select public.tem_modulo('galpao')) or (select public.tem_modulo('tv')));
create policy expedicao_corte_editar on public.expedicao_corte for all to authenticated
  using ((select public.tem_modulo('todos'))) with check ((select public.tem_modulo('todos')));
create policy expedicao_tv_config_ler on public.expedicao_tv_config for select to authenticated
  using ((select public.tem_modulo('galpao')) or (select public.tem_modulo('tv')));
create policy expedicao_tv_config_editar on public.expedicao_tv_config for all to authenticated
  using ((select public.tem_modulo('todos'))) with check ((select public.tem_modulo('todos')));

create or replace function public.expedicao_tv()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  r jsonb;
begin
  if not (public.tem_modulo('galpao') or public.tem_modulo('tv')) then
    raise exception 'sem acesso ao painel da expedicao' using errcode = '42501';
  end if;

  with par as materialized (
    select now() as agora,
           (now() at time zone 'America/Sao_Paulo')::date as dia,
           ((now() at time zone 'America/Sao_Paulo')::date)::timestamp at time zone 'America/Sao_Paulo' as ini,
           coalesce((select importacao_min from public.expedicao_tv_config where id = 1), 40) as imp_min,
           coalesce((select etiqueta_min from public.expedicao_tv_config where id = 1), 60) as etq_min
  ), cortes as materialized (
    select c.grupo, c.nome, c.sigla, c.ordem, to_char(c.hora, 'HH24:MI') as hora,
           ((select dia from par) + c.hora) at time zone 'America/Sao_Paulo' as corte_em
    from public.expedicao_corte c where c.ativo
  ), fila as materialized (
    -- pedidos na fila de separacao (situacao 1), a mesma regra da view_separacao_pedidos
    select s.separacao_id, s.qtd_unidades, s.falta_estoque_em, p.logistica_tipo,
           coalesce(p.data_pagamento_shopee, p.data_pedido, pt.criado_em) as entrou,
           (p.ship_by_date at time zone 'America/Sao_Paulo')::date as vence,
           case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER'
                when s.marca_canal ilike '%shopee%' then 'SPX'
                when pt.forma_envio ilike '%mercado%' or s.marca_canal ilike '%mercado%' then 'ML'
                when pt.forma_envio ilike '%tiktok%' or s.marca_canal ilike '%tiktok%' then 'TIKTOK'
                else 'OUTROS' end as grupo,
           case
             when p.status_pedido = 'CANCELLED' then 'cancelado'
             when exists (select 1 from public.impressao_etiquetas ie where ie.separacao_id = s.separacao_id and ie.estado in ('done','forcado')) then 'impresso'
             when s.marca_canal not ilike '%shopee%' then 'pronto'
             when exists (select 1 from public.etiquetas_cache ec where ec.order_sn = pt.numero_ecommerce) then 'pronto'
             when coalesce(p.data_pagamento_shopee, p.data_pedido, pt.criado_em) > (select agora from par) - make_interval(mins => (select etq_min from par)) then 'aguardando'
             when p.status_pedido = 'PROCESSED' then 'shopee_recusou'
             when pt.situacao in ('faturada','pronto_envio','preparando_envio')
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
    -- pagos no marketplace que ainda nao estao no Tiny
    select case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER' else 'SPX' end as grupo,
           coalesce(p.data_pagamento_shopee, p.data_pedido) as entrou, 'nao_importado'::text as motivo, null::text as logistica_tipo,
           (p.ship_by_date at time zone 'America/Sao_Paulo')::date as vence
    from public.pedidos p
    where p.marketplace = 'shopee' and p.status_pedido in ('READY_TO_SHIP','PROCESSED') and coalesce(p.opcao_envio, '') <> 'Full'
      and p.data_pedido > now() - interval '6 days'
      and not exists (select 1 from public.pedidos_tiny pt where pt.numero_ecommerce = p.id)
    union all
    select 'ML', p.data_pedido, 'nao_importado', p.logistica_tipo, (p.ship_by_date at time zone 'America/Sao_Paulo')::date
    from public.pedidos p
    where p.marketplace = 'mercadolivre' and p.status_pedido = 'PAID' and coalesce(p.logistica_tipo, '') <> 'fulfillment'
      and p.data_pedido > now() - interval '3 days'
      and not exists (select 1 from public.pedidos_tiny pt where pt.numero_ecommerce = p.id or pt.numero_ecommerce = p.pack_id)
    union all
    select 'TIKTOK', coalesce(t.pago_em, t.criado_em_tt), 'nao_importado', null, null::date
    from public.tiktok_pedidos t
    where t.status in ('AWAITING_SHIPMENT','AWAITING_COLLECTION') and t.criado_em_tt > now() - interval '6 days'
      and not exists (select 1 from public.pedidos_tiny pt where pt.numero_ecommerce = t.id::text)
    union all
    -- no Tiny, em aberto e sem separacao (o Tiny ainda nao aprovou). O Mercado Livre em aberto e etiqueta programada: fica fora.
    select case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER'
                when pt.marca_canal ilike '%shopee%' then 'SPX'
                when pt.marca_canal ilike '%tiktok%' then 'TIKTOK' else 'OUTROS' end,
           coalesce(p.data_pagamento_shopee, p.data_pedido, pt.criado_em), 'tiny_nao_aprovou', null, (p.ship_by_date at time zone 'America/Sao_Paulo')::date
    from public.pedidos_tiny pt
    left join public.pedidos p on p.id = pt.numero_ecommerce
    where pt.situacao = 'aberta' and pt.criado_em > now() - interval '6 days'
      and pt.marca_canal not ilike '%mercado%' and pt.marca_canal not ilike '%temu%' and pt.marca_canal not ilike '%shein%'
      and coalesce(p.status_pedido, '') not in ('CANCELLED','UNPAID')
      and not exists (select 1 from public.separacao_tiny s where s.venda_numero = pt.numero_pedido)
  ), pend as materialized (
    select f.grupo, f.entrou, f.logistica_tipo, f.qtd_unidades, f.vence, f.falta_estoque_em,
           case when f.estado in ('pronto','impresso','aguardando') then f.estado else 'travado' end as estado,
           case when f.estado in ('sem_nota','shopee_nao_liberou','shopee_recusou') then f.estado end as motivo, true as na_fila
    from fila f where f.estado <> 'cancelado'
    union all
    select o.grupo, o.entrou, o.logistica_tipo, null, o.vence, null,
           case when o.entrou > (select agora from par) - make_interval(mins => (select imp_min from par)) then 'aguardando' else 'travado' end,
           case when o.entrou > (select agora from par) - make_interval(mins => (select imp_min from par)) then null else o.motivo end, false
    from fora o
  ), emb as materialized (
    select distinct on (l.separacao_id) l.separacao_id, l.usuario, l.criado_em, l.sku
    from public.separacao_log l
    where l.evento = 'embalado' and l.criado_em >= (select ini from par) - interval '1 day'
    order by l.separacao_id, l.criado_em desc
  ), embh as materialized (
    select e.separacao_id, e.usuario, e.criado_em, s.qtd_unidades, s.qtd_skus, s.nome_produto,
           case when p.opcao_envio ilike 'Entrega R%pida%' then 'ER'
                when s.marca_canal ilike '%shopee%' then 'SPX'
                when pt.forma_envio ilike '%mercado%' or s.marca_canal ilike '%mercado%' then 'ML'
                when pt.forma_envio ilike '%tiktok%' or s.marca_canal ilike '%tiktok%' then 'TIKTOK'
                else 'OUTROS' end as grupo
    from emb e
    join public.separacao_tiny s on s.separacao_id = e.separacao_id and s.situacao <> 1
    left join public.pedidos_tiny pt on pt.numero_pedido = s.venda_numero
    left join lateral (
      select px.opcao_envio from public.pedidos px
      where px.id = pt.numero_ecommerce or px.pack_id = pt.numero_ecommerce
      order by (px.id = pt.numero_ecommerce) desc limit 1) p on true
    where e.criado_em >= (select ini from par)
  )
  select jsonb_build_object(
    'agora', (select agora from par),
    'prazos', jsonb_build_object('importacao_min', (select imp_min from par), 'etiqueta_min', (select etq_min from par)),
    'cortes', (select coalesce(jsonb_agg(to_jsonb(x) order by x.ordem), '[]'::jsonb) from (
        select c.grupo, c.nome, c.sigla, c.hora, c.ordem, c.corte_em,
               c.corte_em <= (select agora from par) as passou,
               round(extract(epoch from (c.corte_em - (select agora from par))) / 60)::int as minutos,
               (select count(*) from embh e where e.grupo = c.grupo) as embalados,
               (select count(*) from embh e where e.grupo = c.grupo and e.criado_em <= c.corte_em) as embalados_ate_corte,
               pp.*
        from cortes c
        left join lateral (
          select count(*) as pendentes,
                 count(*) filter (where p.estado in ('pronto','impresso')) as prontos,
                 count(*) filter (where p.estado = 'aguardando') as aguardando,
                 count(*) filter (where p.estado = 'travado') as travados,
                 count(*) filter (where p.do_dia) as dia,
                 count(*) filter (where p.do_dia and p.estado in ('pronto','impresso')) as dia_separar,
                 count(*) filter (where p.do_dia and p.estado = 'aguardando') as dia_aguardando,
                 count(*) filter (where p.do_dia and p.estado = 'travado') as dia_travados,
                 count(*) filter (where p.do_dia and p.vence < (select dia from par)) as dia_vencidos,
                 count(*) filter (where p.do_dia and p.vence is null) as dia_sem_prazo,
                 count(*) filter (where not p.do_dia) as depois,
                 count(*) filter (where not p.do_dia and p.vence is null) as sem_prazo,
                 count(*) filter (where p.do_dia and p.logistica_tipo = 'self_service') as flex
          from (
            -- pedido do dia = prazo de envio (ship_by_date) ate hoje; sem prazo gravado fora da Shopee (TikTok), pago antes do corte
            select q.*, case when q.vence is not null then q.vence <= (select dia from par)
                             when q.grupo in ('ER','SPX') then false   -- Shopee sem prazo = envio ainda nao liberado
                             else q.entrou < c.corte_em end as do_dia
            from pend q where q.grupo = c.grupo) p) pp on true) x),
    'outros', jsonb_build_object(
        'pendentes', (select count(*) from pend p where not exists (select 1 from cortes c where c.grupo = p.grupo)),
        'embalados', (select count(*) from embh e where not exists (select 1 from cortes c where c.grupo = e.grupo))),
    'embalados', jsonb_build_object(
        'pedidos', (select count(*) from embh),
        'unidades', (select coalesce(sum(qtd_unidades), 0) from embh),
        'ultima_hora', (select count(*) from embh where criado_em >= (select agora from par) - interval '60 minutes'),
        'ontem_hora', (select count(*) from emb where criado_em < (select agora from par) - interval '1 day'),
        'por_hora', (select coalesce(jsonb_agg(jsonb_build_object('h', h, 'n', n) order by h), '[]'::jsonb) from (select extract(hour from criado_em at time zone 'America/Sao_Paulo')::int h, count(*) n from embh group by 1) x),
        'ontem_por_hora', (select coalesce(jsonb_agg(jsonb_build_object('h', h, 'n', n) order by h), '[]'::jsonb) from (select extract(hour from criado_em at time zone 'America/Sao_Paulo')::int h, count(*) n from emb where criado_em < (select ini from par) group by 1) x),
        'pessoas', (select coalesce(jsonb_agg(jsonb_build_object('nome', usuario, 'pedidos', n, 'unidades', un, 'ultimo', ult) order by n desc), '[]'::jsonb) from (select coalesce(nullif(btrim(usuario), ''), 'Sem nome') usuario, count(*) n, coalesce(sum(qtd_unidades), 0) un, max(criado_em) ult from embh group by 1) x),
        'ultimos', (select coalesce(jsonb_agg(jsonb_build_object('em', criado_em, 'quem', usuario, 'produto', case when qtd_skus > 1 then null else nome_produto end, 'unidades', qtd_unidades, 'grupo', grupo) order by criado_em desc), '[]'::jsonb) from (select * from embh order by criado_em desc limit 6) x)),
    'fila', jsonb_build_object(
        'pendentes', (select count(*) from pend),
        'prontos', (select count(*) from pend where estado in ('pronto','impresso')),
        'impressos', (select count(*) from pend where estado = 'impresso'),
        'aguardando', (select count(*) from pend where estado = 'aguardando')),
    'problemas', (
        select jsonb_build_object(
          'nao_importado', q.nao_importado, 'tiny_nao_aprovou', q.tiny_nao_aprovou, 'sem_nota', q.sem_nota,
          'shopee_nao_liberou', q.shopee_nao_liberou, 'shopee_recusou', q.shopee_recusou, 'impressao', i.n,
          'total', q.nao_importado + q.tiny_nao_aprovou + q.sem_nota + q.shopee_nao_liberou + q.shopee_recusou + i.n)
        from (select count(*) filter (where motivo = 'nao_importado') nao_importado,
                     count(*) filter (where motivo = 'tiny_nao_aprovou') tiny_nao_aprovou,
                     count(*) filter (where motivo = 'sem_nota') sem_nota,
                     count(*) filter (where motivo = 'shopee_nao_liberou') shopee_nao_liberou,
                     count(*) filter (where motivo = 'shopee_recusou') shopee_recusou
              from pend where estado = 'travado') q,
             (select count(distinct ie.separacao_id) n
              from public.impressao_etiquetas ie
              where ie.enviado_em >= (select ini from par)
                and (ie.estado in ('error','preso') or (ie.estado = 'sent' and ie.enviado_em < (select agora from par) - interval '5 minutes'))
                and not exists (select 1 from public.impressao_etiquetas o where o.separacao_id = ie.separacao_id and o.estado in ('done','forcado'))) i),
    'atencao', jsonb_build_object(
        'prazo_vencido', (select count(*) from pend where vence < (select dia from par)),
        'vence_hoje', (select count(*) from pend where vence = (select dia from par)),
        'falta_estoque', (select count(*) from pend where falta_estoque_em is not null),
        'cancelados_na_fila', (select count(*) from fila where estado = 'cancelado'),
        'cancela_hoje', (select coalesce(sum(pedidos), 0) from public.view_risco_cancelamento_resumo where dias_para_cancelar <= 0),
        'cancela_amanha', (select coalesce(sum(pedidos), 0) from public.view_risco_cancelamento_resumo where dias_para_cancelar = 1),
        'cancela_amanha_fila', (select coalesce(sum(na_fila), 0) from public.view_risco_cancelamento_resumo where dias_para_cancelar = 1),
        'ml_programados', (select count(*) from public.pedidos_tiny pt where pt.situacao = 'aberta' and pt.criado_em > now() - interval '6 days' and pt.marca_canal ilike '%mercado%'
                             and not exists (select 1 from public.separacao_tiny s where s.venda_numero = pt.numero_pedido)))
  ) into r;

  return r;
end
$fn$;

revoke all on function public.expedicao_tv() from public, anon;
grant execute on function public.expedicao_tv() to authenticated, service_role;
