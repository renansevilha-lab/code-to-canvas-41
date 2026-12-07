-- =====================================================================================================================
-- ESTOQUE CONTROLADO SÓ PELO SISTEMA (07/dez/2026, pedido do dono; teste começa pelo SKU 16069)
-- ---------------------------------------------------------------------------------------------------------------------
-- Para os SKUs de `estoque_sistema_sku` (ativo), o saldo do galpão é o do LIVRO do app (`estoque_movimento`, só as linhas
-- com origem 'sis_*'), não o do Tiny:
--   sis_inicial  B  saldo de partida quando o produto passa a ser controlado
--   sis_producao E  lote ENCERRADO na Produção (sacos bons, custo real do lote)          ref lote:<id>:<sacos>
--   sis_venda    S  venda que sai do galpão (Shopee/ML/TikTok; Full/FBA fora; kit aberto) ref p:<pedido> | t:<tiktok>
--   sis_full     S  envio ao Full marcado "enviado" (kit aberto)                          ref f:<item do envio>
--   sis_manual   E/S/B lançado na tela de Estoque (B = contagem)                            ref man:<uuid>
--   sis_estorno  o contrário de um lançamento (pela tela, ou automático quando o lote é reaberto/cancelado,
--                o pedido é cancelado ou o envio volta de "enviado")                      ref m:<id do original>
-- Saldo = último balanço (B) + entradas − saídas depois dele. Nada disso vai ao Tiny (tiny_estado = 'nao_vai').
-- A rotina `estoque_sistema_sincronizar()` (cron a cada 10 min e logo depois de encerrar um lote) grava produção,
-- vendas e envios; é idempotente (um movimento por origem+ref+sku).
-- `mv_estoque_valor` passa a usar o saldo do sistema no "Geral" desses SKUs (Dashboard, Painel financeiro, Balanço).
-- ROLLBACK no fim do arquivo.
-- =====================================================================================================================

create table public.estoque_sistema_sku (
  sku           text primary key,
  desde         timestamptz not null default now(),
  ativo         boolean not null default true,
  obs           text,
  por           text,
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
alter table public.estoque_sistema_sku enable row level security;
create policy ler on public.estoque_sistema_sku for select to authenticated
  using ((select public.tem_modulo('galpao')) or (select public.tem_modulo('financeiro')));
revoke all on public.estoque_sistema_sku from anon, authenticated;
grant select on public.estoque_sistema_sku to authenticated;
grant all on public.estoque_sistema_sku to service_role;

-- saldo do sistema por SKU controlado
create view public.view_estoque_sistema_saldo with (security_invoker = true) as
with m as (
  select m.id, m.sku, m.tipo, m.quantidade, m.em, m.origem
    from public.estoque_movimento m
    join public.estoque_sistema_sku s on s.sku = m.sku and s.ativo
   where m.origem like 'sis\_%' and m.em >= s.desde
),
b as (
  select distinct on (sku) sku, id, em, quantidade from m where tipo = 'B' order by sku, em desc, id desc
)
select s.sku, s.desde, s.obs, s.por,
       (coalesce(b.quantidade, 0)
        + coalesce(sum(case m.tipo when 'E' then m.quantidade when 'S' then -m.quantidade else 0 end)
                     filter (where b.id is null or (m.em, m.id) > (b.em, b.id)), 0)) as saldo,
       b.em as balanco_em, b.quantidade as balanco_qtd,
       coalesce(sum(m.quantidade) filter (where m.tipo = 'E' and m.origem = 'sis_producao' and m.em >= now() - interval '30 days'), 0) as produzido_30d,
       coalesce(sum(m.quantidade) filter (where m.tipo = 'S' and m.origem in ('sis_venda', 'sis_full') and m.em >= now() - interval '30 days'), 0) as saida_30d,
       max(m.em) as ultimo_mov_em,
       count(m.id)::int as movimentos
  from public.estoque_sistema_sku s
  left join m on m.sku = s.sku
  left join b on b.sku = s.sku
 where s.ativo
 group by s.sku, s.desde, s.obs, s.por, b.id, b.em, b.quantidade;
revoke all on public.view_estoque_sistema_saldo from anon;
grant select on public.view_estoque_sistema_saldo to authenticated, service_role;

-- rotina: produção, vendas e envios ao Full dos SKUs controlados (idempotente)
create or replace function public.estoque_sistema_sincronizar(p_sku text default null)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_estorno int := 0; v_prod int := 0; v_venda int := 0; v_full int := 0; n int;
  v_skus text[];
begin
  if auth.uid() is not null and not (tem_modulo('galpao') or tem_modulo('financeiro')) then
    raise exception 'sem acesso ao estoque';
  end if;
  if not exists (select 1 from estoque_sistema_sku s where s.ativo and (p_sku is null or s.sku = p_sku)) then
    return jsonb_build_object('ok', true, 'nada', true);
  end if;

  -- SKUs vendidos que baixam algum controlado: ele mesmo e os kits que o levam
  select array_agg(distinct x) into v_skus from (
    select s.sku as x from estoque_sistema_sku s where s.ativo and (p_sku is null or s.sku = p_sku)
    union select k.sku_kit from produto_kits k join estoque_sistema_sku s on s.sku = k.sku_componente and s.ativo and (p_sku is null or s.sku = p_sku)) z;

  -- 1) estorno automático: lote reaberto/cancelado/com outra quantidade · pedido cancelado · envio que deixou de estar enviado
  insert into estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em, tiny_estado)
  select m.sku, m.deposito, case m.tipo when 'E' then 'S' else 'E' end, m.quantidade, m.custo_unit, 'sis_estorno', 'm:' || m.id,
         'estorno · ' || coalesce(m.descricao, m.origem),
         case m.origem when 'sis_producao' then 'automático: o lote foi reaberto, cancelado ou mudou a quantidade'
                       when 'sis_venda' then 'automático: o pedido foi cancelado'
                       else 'automático: o envio voltou de "enviado" ou foi apagado' end,
         'automático', now(), 'nao_vai'
    from estoque_movimento m
    join estoque_sistema_sku s on s.sku = m.sku and s.ativo and (p_sku is null or s.sku = p_sku)
   where m.origem in ('sis_producao', 'sis_venda', 'sis_full') and m.em >= s.desde
     and not exists (select 1 from estoque_movimento e where e.origem = 'sis_estorno' and e.ref = 'm:' || m.id and e.sku = m.sku)
     and case m.origem
           when 'sis_producao' then not exists (
             select 1 from producao_ordem o
              where o.id = nullif(split_part(m.ref, ':', 2), '')::bigint and o.status = 'encerrada'
                and coalesce(o.qtd_boa_final, 0) = m.quantidade)
           when 'sis_venda' then
             case when m.ref like 'p:%' then
                    exists (select 1 from pedidos p where p.id = substr(m.ref, 3))
                    and not exists (select 1 from pedidos_validos v where v.id = substr(m.ref, 3))
                  else exists (select 1 from tiktok_pedidos t where t.id = substr(m.ref, 3) and coalesce(t.status, '') in ('CANCELLED', 'UNPAID'))
             end
           else not exists (
             select 1 from fulfillment_envio_itens ei join fulfillment_envios e on e.id = ei.envio_id
              where ei.id::text = substr(m.ref, 3) and e.status = 'enviado')
         end
  on conflict (origem, ref, sku) where ref is not null do nothing;
  get diagnostics v_estorno = row_count;

  -- 2) produção: lote encerrado depois de o produto passar a ser controlado
  insert into estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em, tiny_estado)
  select o.sku, 'Geral', 'E', o.qtd_boa_final, l.custo_real_un, 'sis_producao', 'lote:' || o.id || ':' || o.qtd_boa_final,
         'lote ' || o.codigo, coalesce(o.refugo_final, 0) || ' de refugo', 'automático (lote encerrado)', o.fim_em, 'nao_vai'
    from producao_ordem o
    join estoque_sistema_sku s on s.sku = o.sku and s.ativo and (p_sku is null or s.sku = p_sku)
    left join view_producao_lote l on l.id = o.id
   where o.status = 'encerrada' and coalesce(o.qtd_boa_final, 0) > 0 and o.fim_em >= s.desde
  on conflict (origem, ref, sku) where ref is not null do nothing;
  get diagnostics v_prod = row_count;

  -- 3) vendas que saem do galpão (mesma regra do estoque do acabado da Produção)
  with mapa as materialized (
    select s.sku as vendido, s.sku as fab, 1::numeric as fator, s.desde from estoque_sistema_sku s where s.ativo and (p_sku is null or s.sku = p_sku)
    union all
    select k.sku_kit, k.sku_componente, k.quantidade, s.desde
      from produto_kits k join estoque_sistema_sku s on s.sku = k.sku_componente and s.ativo and (p_sku is null or s.sku = p_sku)
  ),
  itens as materialized (
    select i.id, i.pedido_id, i.sku_pai, i.sku_filho, i.quantidade from pedido_itens i where i.sku_filho = any(v_skus)
    union
    select i.id, i.pedido_id, i.sku_pai, i.sku_filho, i.quantidade from pedido_itens i where i.sku_pai = any(v_skus)
  ),
  esperado as (
    select 'p:' || p.id as ref, m.fab as sku, sum(i.quantidade * m.fator) as qtd, min(p.data_pedido) as em,
           'venda ' || coalesce(p.marketplace, '') || ' · ' || p.id as descricao,
           string_agg(distinct case when m.vendido <> m.fab then 'kit ' || m.vendido || ' × ' || trim_scale(i.quantidade) end, ', ') as obs
      from itens i
      join pedidos_validos p on p.id = i.pedido_id
      join mapa m on m.vendido = case when p.marketplace = 'amazon' then i.sku_pai else coalesce(nullif(i.sku_filho, ''), i.sku_pai) end
     where p.data_pedido >= m.desde
       and not coalesce(p.logistica_tipo in ('fulfillment', 'FBA') or p.marketplace = 'amazon'
                        or (p.marketplace = 'shopee' and p.opcao_envio ilike '%full%'), false)
     group by p.id, p.marketplace, m.fab
    union all
    select 't:' || t.id, m.fab, sum(m.fator), min(coalesce(t.pago_em, t.criado_em_tt)), 'venda tiktok · ' || t.id,
           string_agg(distinct case when m.vendido <> m.fab then 'kit ' || m.vendido end, ', ')
      from tiktok_pedido_itens ti
      join mapa m on m.vendido = ti.sku
      join tiktok_pedidos t on t.id = ti.pedido_id
     where ti.sku = any(v_skus) and coalesce(ti.display_status, '') <> 'CANCELLED' and coalesce(t.status, '') not in ('CANCELLED', 'UNPAID')
       and coalesce(t.pago_em, t.criado_em_tt) >= m.desde and not coalesce(t.fulfillment_type ilike '%platform%', false)
     group by t.id, m.fab
  )
  insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado)
  select e.sku, 'Geral', 'S', e.qtd, 'sis_venda', e.ref, e.descricao, e.obs, 'automático', e.em, 'nao_vai'
    from esperado e where e.qtd > 0
  on conflict (origem, ref, sku) where ref is not null do nothing;
  get diagnostics v_venda = row_count;

  -- 4) envios ao Full marcados como enviados
  with mapa as materialized (
    select s.sku as vendido, s.sku as fab, 1::numeric as fator, s.desde from estoque_sistema_sku s where s.ativo and (p_sku is null or s.sku = p_sku)
    union all
    select k.sku_kit, k.sku_componente, k.quantidade, s.desde
      from produto_kits k join estoque_sistema_sku s on s.sku = k.sku_componente and s.ativo and (p_sku is null or s.sku = p_sku)
  ),
  envios as (
    select 'f:' || ei.id as ref, m.fab as sku, coalesce(ei.qtd_separada, ei.qtd_planejada, 0) * m.fator as qtd,
           least((e.data_envio_agendada + time '12:00') at time zone 'America/Sao_Paulo', coalesce(e.estoque_lancado_em, e.atualizado_em)) as em,
           'envio ao Full ' || coalesce(e.marketplace, '') || coalesce(' · ' || e.numero, '') as descricao,
           case when m.vendido <> m.fab then 'kit ' || m.vendido || ' × ' || coalesce(ei.qtd_separada, ei.qtd_planejada, 0)::text end as obs,
           m.desde
      from fulfillment_envio_itens ei
      join mapa m on m.vendido = ei.sku
      join fulfillment_envios e on e.id = ei.envio_id
     where e.status = 'enviado'
  )
  insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado)
  select x.sku, 'Geral', 'S', x.qtd, 'sis_full', x.ref, x.descricao, x.obs, 'automático', x.em, 'nao_vai'
    from envios x where x.qtd > 0 and x.em >= x.desde
  on conflict (origem, ref, sku) where ref is not null do nothing;
  get diagnostics v_full = row_count;

  return jsonb_build_object('ok', true, 'estornos', v_estorno, 'producao', v_prod, 'vendas', v_venda, 'envios_full', v_full);
end $f$;

-- estorno pela tela (lançamento E/S do controle pelo sistema; balanço não se estorna)
create or replace function public.estoque_sistema_estornar(p_id bigint, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare m estoque_movimento; v_por text; v_novo bigint;
begin
  if not (tem_modulo('galpao') or tem_modulo('financeiro')) then raise exception 'sem acesso ao estoque'; end if;
  if length(trim(coalesce(p_motivo, ''))) < 3 then raise exception 'escreva o motivo do estorno'; end if;
  select * into m from estoque_movimento where id = p_id for update;
  if not found then raise exception 'lançamento não encontrado'; end if;
  if m.origem not like 'sis\_%' or m.origem = 'sis_estorno' then raise exception 'só dá para estornar lançamentos do controle pelo sistema'; end if;
  if m.tipo not in ('E', 'S') then raise exception 'balanço não se estorna: faça uma nova contagem'; end if;
  if not exists (select 1 from estoque_sistema_sku where sku = m.sku and ativo) then raise exception 'este produto não está mais no controle pelo sistema'; end if;
  select nome into v_por from perfis_usuario where user_id = auth.uid();
  insert into estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em, tiny_estado)
  values (m.sku, m.deposito, case m.tipo when 'E' then 'S' else 'E' end, m.quantidade, m.custo_unit, 'sis_estorno', 'm:' || m.id,
          'estorno · ' || coalesce(m.descricao, m.origem), trim(p_motivo), coalesce(v_por, 'app'), now(), 'nao_vai')
  on conflict (origem, ref, sku) where ref is not null do nothing
  returning id into v_novo;
  if v_novo is null then raise exception 'este lançamento já foi estornado'; end if;
  return jsonb_build_object('ok', true, 'id', v_novo, 'saldo', (select saldo from view_estoque_sistema_saldo where sku = m.sku));
end $f$;

-- lançamento manual (entrada, saída ou contagem) de um SKU controlado
create or replace function public.estoque_sistema_lancar(p_sku text, p_tipo text, p_qtd numeric, p_obs text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare v_por text; v_antes numeric; v_depois numeric;
begin
  if not (tem_modulo('galpao') or tem_modulo('financeiro')) then raise exception 'sem acesso ao estoque'; end if;
  if p_tipo not in ('E', 'S', 'B') then raise exception 'tipo inválido'; end if;
  if p_qtd is null or p_qtd < 0 or (p_tipo <> 'B' and p_qtd = 0) then raise exception 'quantidade inválida'; end if;
  if length(trim(coalesce(p_obs, ''))) < 3 then raise exception 'escreva o motivo'; end if;
  if not exists (select 1 from estoque_sistema_sku where sku = p_sku and ativo) then raise exception 'este produto não é controlado pelo sistema'; end if;
  select nome into v_por from perfis_usuario where user_id = auth.uid();
  select saldo into v_antes from view_estoque_sistema_saldo where sku = p_sku;
  insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado)
  values (p_sku, 'Geral', p_tipo, p_qtd, 'sis_manual', 'man:' || gen_random_uuid(),
          case p_tipo when 'E' then 'entrada manual' when 'S' then 'saída manual' else 'contagem (balanço)' end,
          trim(p_obs), coalesce(v_por, 'app'), now(), 'nao_vai');
  select saldo into v_depois from view_estoque_sistema_saldo where sku = p_sku;
  return jsonb_build_object('ok', true, 'saldo_antes', v_antes, 'saldo_depois', v_depois);
end $f$;

-- passar um produto para o controle pelo sistema (ou voltar ao Tiny) — só o administrador
create or replace function public.estoque_sistema_ativar(p_sku text, p_saldo numeric, p_obs text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare v_por text; v_agora timestamptz := now();
begin
  if not tem_modulo('todos') then raise exception 'só o administrador muda o controle de estoque'; end if;
  if not exists (select 1 from produtos where sku = p_sku and coalesce(tipo, 'S') = 'S') then raise exception 'produto simples não encontrado'; end if;
  if p_saldo is null or p_saldo < 0 then raise exception 'informe o saldo de partida (contagem)'; end if;
  select nome into v_por from perfis_usuario where user_id = auth.uid();
  insert into estoque_sistema_sku (sku, desde, ativo, obs, por) values (p_sku, v_agora, true, nullif(trim(coalesce(p_obs, '')), ''), coalesce(v_por, 'app'))
  on conflict (sku) do update set desde = excluded.desde, ativo = true, obs = excluded.obs, por = excluded.por, atualizado_em = now();
  insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado)
  values (p_sku, 'Geral', 'B', p_saldo, 'sis_inicial', 'ini:' || p_sku || ':' || extract(epoch from v_agora)::bigint,
          'saldo de partida do controle pelo sistema', nullif(trim(coalesce(p_obs, '')), ''), coalesce(v_por, 'app'), v_agora, 'nao_vai');
  perform estoque_sistema_sincronizar(p_sku);
  return jsonb_build_object('ok', true, 'saldo', (select saldo from view_estoque_sistema_saldo where sku = p_sku));
end $f$;

create or replace function public.estoque_sistema_desativar(p_sku text)
returns jsonb language plpgsql security definer set search_path = public as $f$
begin
  if not tem_modulo('todos') then raise exception 'só o administrador muda o controle de estoque'; end if;
  update estoque_sistema_sku set ativo = false, atualizado_em = now() where sku = p_sku;
  return jsonb_build_object('ok', true);
end $f$;

revoke all on function public.estoque_sistema_sincronizar(text), public.estoque_sistema_estornar(bigint, text),
  public.estoque_sistema_lancar(text, text, numeric, text), public.estoque_sistema_ativar(text, numeric, text),
  public.estoque_sistema_desativar(text) from public, anon;
grant execute on function public.estoque_sistema_sincronizar(text), public.estoque_sistema_estornar(bigint, text),
  public.estoque_sistema_lancar(text, text, numeric, text), public.estoque_sistema_ativar(text, numeric, text),
  public.estoque_sistema_desativar(text) to authenticated, service_role;

-- o teste: 16069 (Areia Bumi Milho e Mandioca 4 kg). Partida = 0 antes do 1º lote (05/12, 133 sacos, que entra pela rotina);
-- o que sobrou de antes, se houver, entra com uma contagem pela tela.
insert into public.estoque_sistema_sku (sku, desde, ativo, obs, por)
values ('16069', '2026-12-05 20:27:00+00', true, 'teste do controle pelo sistema (pedido do dono, 07/12)', 'Renan');
insert into public.estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado)
values ('16069', 'Geral', 'B', 0, 'sis_inicial', 'ini:16069:1796502420', 'saldo de partida do controle pelo sistema',
        'partida 0 antes do lote MILHOMD4-20261205-01; o que havia antes entra por contagem', 'Renan', '2026-12-05 20:27:00+00', 'nao_vai');
select public.estoque_sistema_sincronizar();

select cron.schedule('estoque-sistema-sincronizar', '7-57/10 * * * *', $c$select public.estoque_sistema_sincronizar()$c$);

-- valor em estoque: o "Geral" dos SKUs controlados passa a ser o saldo do sistema
drop materialized view public.mv_estoque_valor;
create materialized view public.mv_estoque_valor as
 WITH hoje AS (
         SELECT ((now() AT TIME ZONE 'America/Sao_Paulo'::text))::date AS d
        ), geral_tiny AS (
         SELECT DISTINCT ON (estoque_tiny.sku) estoque_tiny.sku, estoque_tiny.saldo, estoque_tiny.atualizado_em
           FROM estoque_tiny
          WHERE (estoque_tiny.deposito ~~* 'geral%'::text)
          ORDER BY estoque_tiny.sku, estoque_tiny.atualizado_em DESC
        ), full_raw AS (
         SELECT ef.marketplace, ef.sku,
            (COALESCE(ef.sellable, (0)::numeric) + COALESCE(ef.reserved, (0)::numeric)) AS no_cd,
            COALESCE(ef.in_transit, (0)::numeric) AS transito, ef.atualizado_em
           FROM estoque_fulfillment ef
        ), full_fis AS (
         SELECT COALESCE(pk.sku_componente, f.sku) AS sku, f.marketplace,
            (f.no_cd * COALESCE(pk.quantidade, (1)::numeric)) AS no_cd,
            (f.transito * COALESCE(pk.quantidade, (1)::numeric)) AS transito, f.atualizado_em
           FROM ((full_raw f
             LEFT JOIN produtos pf ON ((pf.sku = f.sku)))
             LEFT JOIN produto_kits pk ON (((pf.tipo = 'K'::text) AND (pk.sku_kit = f.sku))))
        ), full_sku AS (
         SELECT full_fis.sku,
            sum(full_fis.no_cd) FILTER (WHERE (full_fis.marketplace = 'amazon'::text)) AS full_amazon,
            sum(full_fis.no_cd) FILTER (WHERE (full_fis.marketplace = 'mercadolivre'::text)) AS full_ml,
            sum(full_fis.no_cd) FILTER (WHERE (full_fis.marketplace = 'shopee'::text)) AS full_shopee,
            sum(full_fis.transito) AS full_transito, max(full_fis.atualizado_em) AS full_em
           FROM full_fis GROUP BY full_fis.sku
        ), itens AS (
         SELECT COALESCE(NULLIF(pi.sku_filho, ''::text), pi.sku_pai) AS sv, pi.quantidade AS q, pi.subtotal_produto AS s, pr.tipo
           FROM hoje, ((pedidos_validos pv
             JOIN pedido_itens pi ON ((pi.pedido_id = pv.id)))
             LEFT JOIN produtos pr ON ((pr.sku = COALESCE(NULLIF(pi.sku_filho, ''::text), pi.sku_pai))))
          WHERE ((((pv.data_pedido AT TIME ZONE 'America/Sao_Paulo'::text))::date >= (hoje.d - 30)) AND (((pv.data_pedido AT TIME ZONE 'America/Sao_Paulo'::text))::date <= (hoje.d - 1)))
        ), kit_peso AS (
         SELECT pk.sku_kit, pk.sku_componente, pk.quantidade AS qtd_comp,
                CASE
                    WHEN (sum((pk.quantidade * COALESCE(c.custo, (0)::numeric))) OVER w > (0)::numeric) THEN ((pk.quantidade * COALESCE(c.custo, (0)::numeric)) / sum((pk.quantidade * COALESCE(c.custo, (0)::numeric))) OVER w)
                    ELSE (pk.quantidade / NULLIF(sum(pk.quantidade) OVER w, (0)::numeric))
                END AS peso
           FROM (produto_kits pk LEFT JOIN produtos c ON ((c.sku = pk.sku_componente)))
          WINDOW w AS (PARTITION BY pk.sku_kit)
        ), vendas AS (
         SELECT e.sku, sum(e.un) AS un30, sum(e.rec) AS rec30
           FROM ( SELECT i.sv AS sku, i.q AS un, i.s AS rec
                   FROM itens i
                  WHERE (NOT ((i.tipo = 'K'::text) AND (EXISTS ( SELECT 1 FROM kit_peso k WHERE (k.sku_kit = i.sv)))))
                UNION ALL
                 SELECT kp.sku_componente, (i.q * kp.qtd_comp), (i.s * kp.peso)
                   FROM (itens i JOIN kit_peso kp ON ((kp.sku_kit = i.sv)))
                  WHERE (i.tipo = 'K'::text)) e
          GROUP BY e.sku
        ), base AS (
         SELECT p.sku, p.nome, p.marca, p.ativo,
                CASE WHEN (p.custo > (0)::numeric) THEN p.custo ELSE NULL::numeric END AS custo,
            GREATEST(COALESCE(sis.saldo, g.saldo, (p.estoque)::numeric, (0)::numeric), (0)::numeric) AS geral,
                CASE
                    WHEN (sis.sku IS NOT NULL) THEN 'sistema'::text
                    WHEN (g.sku IS NOT NULL) THEN 'estoque_tiny'::text
                    WHEN (p.estoque IS NOT NULL) THEN 'cadastro'::text
                    ELSE NULL::text
                END AS geral_fonte,
            CASE WHEN (sis.sku IS NOT NULL) THEN now() ELSE COALESCE(g.atualizado_em, p.estoque_atualizado_em) END AS geral_em,
            GREATEST(COALESCE(f.full_amazon, (0)::numeric), (0)::numeric) AS full_amazon,
            GREATEST(COALESCE(f.full_ml, (0)::numeric), (0)::numeric) AS full_ml,
            GREATEST(COALESCE(f.full_shopee, (0)::numeric), (0)::numeric) AS full_shopee,
            GREATEST(COALESCE(f.full_transito, (0)::numeric), (0)::numeric) AS full_transito,
            f.full_em,
            COALESCE(v.un30, (0)::numeric) AS un30,
            COALESCE(v.rec30, (0)::numeric) AS rec30,
            c.status AS status_compras,
            c.cobertura_com_oc_dias
           FROM (((((produtos p
             LEFT JOIN geral_tiny g ON ((g.sku = p.sku)))
             LEFT JOIN view_estoque_sistema_saldo sis ON ((sis.sku = p.sku)))
             LEFT JOIN full_sku f ON ((f.sku = p.sku)))
             LEFT JOIN vendas v ON ((v.sku = p.sku)))
             LEFT JOIN ads_cobertura_sku c ON ((c.sku = p.sku)))
          WHERE (COALESCE(p.tipo, 'S'::text) = 'S'::text)
        ), tot AS (
         SELECT b.sku, b.nome, b.marca, b.ativo, b.custo, b.geral, b.geral_fonte, b.geral_em, b.full_amazon, b.full_ml, b.full_shopee,
            b.full_transito, b.full_em, b.un30, b.rec30, b.status_compras, b.cobertura_com_oc_dias,
            ((((b.geral + b.full_amazon) + b.full_ml) + b.full_shopee) + b.full_transito) AS estoque_total
           FROM base b
        )
 SELECT sku, nome, marca, ativo, custo, geral, geral_fonte, geral_em, full_amazon, full_ml, full_shopee, full_transito, full_em,
    un30, rec30, status_compras, cobertura_com_oc_dias, estoque_total,
    round((geral * custo), 2) AS valor_geral,
    round(((estoque_total - geral) * custo), 2) AS valor_full,
    round((estoque_total * custo), 2) AS valor_total,
    round((un30 / 30.0), 2) AS venda_dia,
        CASE WHEN (un30 > (0)::numeric) THEN round((rec30 / un30), 2) ELSE NULL::numeric END AS preco_medio,
        CASE WHEN (un30 > (0)::numeric) THEN round((estoque_total / (un30 / 30.0)), 0) ELSE NULL::numeric END AS cobertura_dias,
        CASE
            WHEN (geral_fonte = 'sistema'::text) THEN
            CASE
                WHEN (estoque_total <= (0)::numeric) THEN CASE WHEN (un30 > (0)::numeric) THEN 'ruptura_empresa'::text ELSE 'sem_venda'::text END
                WHEN (un30 = (0)::numeric) THEN 'sem_giro'::text
                WHEN ((estoque_total / (un30 / 30.0)) > (120)::numeric) THEN 'excesso'::text
                ELSE 'ok'::text
            END
            WHEN ((status_compras IS NOT NULL) AND (status_compras <> 'estoque_nao_sincronizado'::text)) THEN status_compras
            WHEN (estoque_total <= (0)::numeric) THEN
            CASE WHEN (un30 > (0)::numeric) THEN 'ruptura_empresa'::text ELSE 'sem_venda'::text END
            WHEN (un30 = (0)::numeric) THEN 'sem_giro'::text
            WHEN ((estoque_total / (un30 / 30.0)) > (120)::numeric) THEN 'excesso'::text
            ELSE 'ok'::text
        END AS situacao,
    ((geral_fonte <> 'sistema'::text OR geral_fonte IS NULL) AND (status_compras IS NOT NULL) AND (status_compras <> 'estoque_nao_sincronizado'::text)) AS situacao_do_agente,
    now() AS calculado_em
   FROM tot t
  WHERE (((estoque_total > (0)::numeric) OR (un30 > (0)::numeric)) AND (NOT (sku IN ( SELECT ei.sku FROM estoque_ignorar ei))));
create unique index mv_estoque_valor_sku on public.mv_estoque_valor (sku);
revoke all on public.mv_estoque_valor from anon, public;
grant select on public.mv_estoque_valor to authenticated;
grant all on public.mv_estoque_valor to service_role;

-- =====================================================================================================================
-- ROLLBACK
-- select cron.unschedule('estoque-sistema-sincronizar');
-- recriar mv_estoque_valor com a definição anterior (a de docs/estoque-ignorar.sql: sem o join em view_estoque_sistema_saldo,
--   geral = greatest(coalesce(g.saldo, p.estoque, 0), 0) e a situação do agente de compras sempre que houver) + índice + grants;
-- delete from public.estoque_movimento where origem like 'sis\_%';
-- drop function if exists public.estoque_sistema_sincronizar(text), public.estoque_sistema_estornar(bigint, text),
--   public.estoque_sistema_lancar(text, text, numeric, text), public.estoque_sistema_ativar(text, numeric, text), public.estoque_sistema_desativar(text);
-- drop view if exists public.view_estoque_sistema_saldo;   -- (antes, recriar a mv sem ela)
-- drop table if exists public.estoque_sistema_sku;
-- =====================================================================================================================
