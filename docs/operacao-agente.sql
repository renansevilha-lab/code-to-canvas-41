-- Agente de OPERAÇÃO (vigia) — 10/dez/2026, caminho A do dono.
-- Só DETECTA e organiza a fila de decisões: não altera peso, estoque, anúncio nem nada em marketplace ou no Tiny.
-- Grava um relatório por dia em relatorios_agentes (agente 'operacao'); o coordenador lê resumo.decisoes e põe na fila
-- agente_decisoes, junto das decisões de financeiro, compras, ADS e tendências.
--
-- Detectores:
--   1. anúncio Shopee ABERTO (estoque > 0) de produto SEM SALDO no galpão            -> op:estoque:<sku físico>
--   2. anúncio Shopee ZERADO há 2 dias com produto no galpão e venda recente         -> op:fechado:<loja>:<anúncio>
--   3. saldo em que não dá para confiar (negativo no Tiny, fabricado sem contagem)   -> op:saldo:<sku físico>
--   4. pedidos acima do limite de peso do envio (7 dias)                             -> op:peso:<sku vendido>
--      e peso do cadastro que não bate com o nome (alarme falso; só avisa)           -> op:peso_cadastro:<sku físico>
--   5. anúncio que parou de vender / perdeu exposição / ADS parou (ads_alertas_dia)  -> op:parado:<mkt>:<anúncio>
--
-- Desfazer:
--   select cron.unschedule('operacao-gerar');
--   drop function if exists operacao_gerar(date); drop function if exists operacao_relatorio(date); drop function if exists operacao_saldo_fisico();
--   drop function if exists operacao_peso_nome(text); drop function if exists operacao_n(numeric);
--   delete from agente_dono_padrao where agente = 'operacao';
--   delete from relatorios_agentes where agente = 'operacao'; delete from agente_decisoes where agente = 'operacao';
--   e recriar coordenador_candidatas sem as 3 trocas do fim deste arquivo (a definição de antes fica em debug_fulfillment,
--   modulo 'operacao-agente-ddl', etapa 'coordenador_candidatas_antes').

-- 1) Saldo do galpão por produto FÍSICO e se dá para confiar nele --------------------------------------------------------
create or replace function public.operacao_saldo_fisico()
returns table(sku text, fonte text, saldo numeric, reservado numeric, disponivel numeric, confiavel boolean, lido_em timestamptz, motivo text)
language sql stable set search_path = public as $fn$
  with sis as (
    select s.sku, s.saldo::numeric saldo, s.ultimo_mov_em em
      from view_estoque_sistema_saldo s join estoque_sistema_sku e on e.sku = s.sku and e.ativo),
  fab as (select pp.sku from producao_parametros pp where pp.ativo),
  tin as (
    select t.sku, t.saldo::numeric saldo, t.saldo_reservado::numeric res, t.saldo_disponivel::numeric disp, t.atualizado_em em
      from estoque_tiny t where t.deposito = 'Geral')
  select p.sku,
         case when sis.sku is not null then 'sistema' when fab.sku is not null then 'producao' when tin.sku is not null then 'tiny' else 'sem_leitura' end,
         coalesce(sis.saldo, tin.saldo),
         case when sis.sku is not null then 0 else coalesce(tin.res, 0) end,
         coalesce(sis.saldo, tin.disp),
         case when sis.sku is not null then true
              when fab.sku is not null then false
              when tin.sku is not null then tin.saldo >= 0 and tin.em > now() - interval '60 hours'
              else false end,
         coalesce(sis.em, tin.em),
         case when sis.sku is not null then null
              when fab.sku is not null then 'fabricado aqui e sem contagem no galpão: o saldo do Tiny não vale'
              when tin.sku is null then 'sem leitura do estoque no Tiny'
              when tin.saldo < 0 then 'saldo negativo no Tiny'
              when tin.em <= now() - interval '60 hours' then 'leitura do Tiny com mais de 2 dias' end
    from produtos p
    left join sis on sis.sku = p.sku left join fab on fab.sku = p.sku left join tin on tin.sku = p.sku
   where p.ativo and p.tipo = 'S';
$fn$;

-- Peso escrito no nome do produto ("3kg", "500 g"); o maior, em kg. (A produto_peso_nome usa \b, que no Postgres não é
-- limite de palavra, e devolve sempre nulo; esta usa \y.)
create or replace function public.operacao_peso_nome(p_nome text)
returns numeric language sql immutable set search_path = public as $fn$
  select max(case when m[2] ~* '^k' then replace(m[1], ',', '.')::numeric else replace(m[1], ',', '.')::numeric / 1000 end)
    from regexp_matches(coalesce(p_nome, ''), '(\d+(?:[.,]\d+)?)\s*(kg|g)\y', 'gi') m
$fn$;

-- Número inteiro com ponto de milhar
create or replace function public.operacao_n(v numeric)
returns text language sql immutable set search_path = public as $fn$
  select replace(to_char(round(coalesce(v, 0)), 'FM999,999,999,990'), ',', '.')
$fn$;

-- 2) O relatório do dia (jsonb) ------------------------------------------------------------------------------------------
create or replace function public.operacao_relatorio(p_ref date default null)
returns jsonb language plpgsql set search_path = public, extensions as $fn$
declare
  v_dia date := coalesce(p_ref, (now() at time zone 'America/Sao_Paulo')::date);
  v_alerta date;
  v_est jsonb; v_base jsonb; v_fech jsonb; v_peso jsonb; v_pcad jsonb; v_par jsonb; v_dec jsonb; v_rep jsonb;
  v_peso_total int; v_peso_falso int;
begin
  drop table if exists _op_fis, _op_lin, _op_comp, _op_disp, _op_v, _op_pp, _op_po, _op_dec;

  create temp table _op_fis on commit drop as select * from operacao_saldo_fisico();

  -- linhas de anúncio da Shopee (uma por variação; anúncio sem variação = o SKU do anúncio), lidas nos últimos 3 dias
  create temp table _op_lin on commit drop as
    select a.shop_id, a.item_id, a.nome, v.sku, coalesce(v.estoque, 0)::numeric estoque
      from shopee_anuncios a join shopee_anuncios_variacao v on v.item_id = a.item_id and v.shop_id = a.shop_id
     where a.status = 'NORMAL' and a.atualizado_em > now() - interval '3 days' and coalesce(v.sku, '') <> ''
    union all
    select a.shop_id, a.item_id, a.nome, a.sku_pai, coalesce(a.estoque_total, 0)::numeric
      from shopee_anuncios a
     where a.status = 'NORMAL' and a.atualizado_em > now() - interval '3 days' and coalesce(a.sku_pai, '') <> ''
       and not exists (select 1 from shopee_anuncios_variacao v where v.item_id = a.item_id and v.shop_id = a.shop_id);

  -- kit aberto nos componentes
  create temp table _op_comp on commit drop as
    select s.sku, coalesce(k.sku_componente, s.sku) comp, coalesce(k.quantidade, 1)::numeric q
      from (select distinct sku from _op_lin) s
      join produtos p on p.sku = s.sku
      left join produto_kits k on k.sku_kit = s.sku and p.tipo = 'K';

  create temp table _op_disp on commit drop as
    select c.sku,
           min(floor(f.disponivel / c.q)) disp_kit,
           bool_and(coalesce(f.confiavel, false)) confiavel,
           (array_agg(c.comp order by case when f.sku is null then 1e12 else floor(f.disponivel / c.q) end, c.comp))[1] fis_lim,
           (array_agg(c.comp order by c.comp) filter (where not coalesce(f.confiavel, false)))[1] fis_duv
      from _op_comp c left join _op_fis f on f.sku = c.comp
     group by c.sku;

  create temp table _op_v on commit drop as
    select p.shop_id, coalesce(pi.sku_filho, pi.sku_pai) sku,
           count(distinct p.id) filter (where p.data_pedido > now() - interval '3 days') ped3,
           count(distinct p.id) filter (where p.data_pedido > now() - interval '7 days') ped7,
           count(distinct p.id) ped14,
           coalesce(sum(pi.subtotal_produto) filter (where p.data_pedido > now() - interval '7 days'), 0) rec7
      from pedidos p join pedido_itens pi on pi.pedido_id = p.id
     where p.marketplace = 'shopee' and p.data_pedido > now() - interval '14 days' and p.status_pedido not in ('CANCELLED', 'UNPAID')
     group by 1, 2;

  ----------------------------------------------------------------------------------------------------------------------
  -- (1) anúncio aberto de produto sem saldo. Vale só quando o anúncio também tinha estoque no retrato de ontem
  --     (anúncio ligado ao Tiny que zerou de madrugada não entra).
  with alvo as (
    select l.shop_id, l.item_id, l.nome, l.sku, l.estoque, d.fis_lim
      from _op_lin l join _op_disp d on d.sku = l.sku
     where l.estoque > 0 and d.confiavel and d.disp_kit <= 0
       and exists (select 1 from ads_anuncio_snapshot s where s.marketplace = 'shopee' and s.shop_id = l.shop_id and s.anuncio_id::text = l.item_id::text
                    and s.sku = l.sku and s.data = v_dia - 1 and coalesce(s.estoque, 0) > 0)),
  anu as (
    select a.fis_lim, a.shop_id, a.item_id, max(a.nome) nome, sum(a.estoque) est,
           jsonb_agg(jsonb_build_object('sku', a.sku, 'estoque', a.estoque) order by a.sku) opcoes
      from (select fis_lim, shop_id, item_id, nome, sku, sum(estoque) estoque from alvo group by 1, 2, 3, 4, 5) a
     group by 1, 2, 3),
  ven as (
    select a.fis_lim, sum(v.ped3) ped3, sum(v.ped7) ped7, sum(v.rec7) rec7
      from (select distinct fis_lim, shop_id, sku from alvo) a join _op_v v on v.shop_id = a.shop_id and v.sku = a.sku
     group by 1),
  adsg as (
    select a.fis_lim, sum(m.gasto) gasto
      from (select distinct fis_lim, shop_id, item_id from alvo) a
      join ads_metrica_anuncio_dia m on m.marketplace = 'shopee' and m.nivel = 'anuncio' and m.shop_id = a.shop_id
                                    and m.anuncio_id = a.item_id::text and m.data >= v_dia - 7
     group by 1)
  select coalesce(jsonb_agg(to_jsonb(x) order by x.ped3 desc, x.rec7 desc), '[]'::jsonb) into v_est from (
    select f.sku, pr.nome produto, f.fonte, f.saldo, f.reservado, f.disponivel, f.lido_em,
           (select count(*) from anu a where a.fis_lim = f.sku) n_anuncios,
           (select jsonb_agg(jsonb_build_object('shop', a.shop_id::text,
                     'loja', case a.shop_id when 522186766 then 'Shopee Ottz' when 759046323 then 'Shopee Bumi' else 'Shopee' end,
                     'item', a.item_id::text, 'nome', a.nome, 'estoque', a.est, 'opcoes', a.opcoes) order by a.est desc)
              from anu a where a.fis_lim = f.sku) anuncios,
           coalesce(ven.ped3, 0) ped3, coalesce(ven.ped7, 0) ped7, coalesce(ven.rec7, 0) rec7, round(coalesce(adsg.gasto, 0), 2) ads_7d,
           c.status status_compras, coalesce(c.oc_aguardando, 0) oc_aguardando, c.venda_30d,
           (select o.numero from compras_ordens o join compra_ordem_itens i on i.ordem_tiny_id = o.tiny_id
             where i.sku = f.sku and o.kanban_status = 'orcamento' and o.arquivada_em is null and not coalesce(i.so_na_nf, false) and i.quantidade > 0
             order by o.data_pedido desc limit 1) rascunho
      from _op_fis f join produtos pr on pr.sku = f.sku
      left join ven on ven.fis_lim = f.sku left join adsg on adsg.fis_lim = f.sku left join ads_cobertura_sku c on c.sku = f.sku
     where exists (select 1 from anu a where a.fis_lim = f.sku)) x;

  -- (2) anúncio zerado há 2 dias, produto no galpão, nenhum outro anúncio da loja vendendo o mesmo SKU, e vendia há pouco
  with z as (
    select l.shop_id, l.item_id, max(l.nome) nome, l.sku, d.fis_lim, d.disp_kit
      from _op_lin l join _op_disp d on d.sku = l.sku
     where d.confiavel and d.disp_kit >= 5
     group by l.shop_id, l.item_id, l.sku, d.fis_lim, d.disp_kit
    having sum(l.estoque) = 0),
  zz as (
    select z.*, v.ped14, v.rec7
      from z join _op_v v on v.shop_id = z.shop_id and v.sku = z.sku and v.ped14 >= 3
     where not exists (select 1 from _op_lin l2 where l2.shop_id = z.shop_id and l2.sku = z.sku and l2.estoque > 0)
       and exists (select 1 from ads_anuncio_snapshot s where s.marketplace = 'shopee' and s.shop_id = z.shop_id and s.anuncio_id::text = z.item_id::text
                    and s.sku = z.sku and s.data = v_dia - 1 and coalesce(s.estoque, 0) = 0))
  select coalesce(jsonb_agg(to_jsonb(x) order by x.ped14 desc), '[]'::jsonb) into v_fech from (
    select zz.shop_id::text shop, case zz.shop_id when 522186766 then 'Shopee Ottz' when 759046323 then 'Shopee Bumi' else 'Shopee' end loja,
           zz.item_id::text item, max(zz.nome) nome, (array_agg(zz.sku order by zz.ped14 desc))[1] sku,
           jsonb_agg(jsonb_build_object('sku', zz.sku, 'cabem', zz.disp_kit, 'pedidos_14d', zz.ped14) order by zz.ped14 desc) opcoes,
           sum(zz.ped14) ped14, min(zz.disp_kit) cabem_min
      from zz group by zz.shop_id, zz.item_id
     order by sum(zz.ped14) desc limit 20) x;

  -- (3) saldo em que não dá para confiar, com anúncio aberto e venda na semana
  with alvo as (
    select l.shop_id, l.item_id, l.sku, d.fis_duv
      from _op_lin l join _op_disp d on d.sku = l.sku
     where l.estoque > 0 and not d.confiavel and d.fis_duv is not null),
  ven as (
    select a.fis_duv, sum(v.ped7) ped7
      from (select distinct fis_duv, shop_id, sku from alvo) a join _op_v v on v.shop_id = a.shop_id and v.sku = a.sku
     group by 1)
  select coalesce(jsonb_agg(to_jsonb(x) order by x.ped7 desc), '[]'::jsonb) into v_base from (
    select f.sku, pr.nome produto, f.fonte, f.saldo, f.reservado, f.motivo, f.lido_em,
           count(distinct (a.shop_id, a.item_id)) n_anuncios, max(ven.ped7) ped7
      from alvo a join _op_fis f on f.sku = a.fis_duv join produtos pr on pr.sku = f.sku
      join ven on ven.fis_duv = f.sku and ven.ped7 > 0
     group by f.sku, pr.nome, f.fonte, f.saldo, f.reservado, f.motivo, f.lido_em
     order by max(ven.ped7) desc limit 40) x;

  ----------------------------------------------------------------------------------------------------------------------
  -- (4) peso: pedidos Shopee de 7 dias acima do limite do envio (mesma conta do painel de devoluções) e, para cada um,
  --     o peso refeito pelo NOME do produto: se pelo nome cabe, o alarme vem do peso do cadastro.
  create temp table _op_pp on commit drop as
    select p.id, p.shop_id, w.opcao_envio, w.peso_kg, w.limite_kg
      from pedidos p cross join lateral pedido_peso_envio(p.id::text) w
     where p.marketplace = 'shopee' and p.data_pedido > now() - interval '7 days' and p.status_pedido not in ('CANCELLED', 'UNPAID')
       and coalesce(p.opcao_envio, '') not ilike '%full%' and w.acima_limite;

  create temp table _op_po on commit drop as
    with it as (
      select pp.id, coalesce(pi.sku_filho, pi.sku_pai) sku, pi.quantidade q
        from _op_pp pp join pedido_itens pi on pi.pedido_id = pp.id),
    cp as (
      select it.id, it.sku, it.q, coalesce(k.sku_componente, it.sku) comp, coalesce(k.quantidade, 1) kq
        from it left join produtos pr on pr.sku = it.sku left join produto_kits k on k.sku_kit = it.sku and pr.tipo = 'K'),
    w as (
      select cp.*, coalesce(c.peso_bruto, 0)::numeric pc, coalesce(operacao_peso_nome(c.nome), 0)::numeric pn
        from cp left join produtos c on c.sku = cp.comp)
    select w.id, w.sku, w.comp, w.q, w.kq, w.pc, w.pn,
           sum(w.q * w.kq * coalesce(nullif(w.pn, 0), w.pc)) over (partition by w.id) peso_nome,
           first_value(w.sku) over (partition by w.id order by w.q * w.kq * greatest(w.pc, w.pn) desc, w.sku) sku_principal
      from w;

  select count(*), count(*) filter (where o.peso_nome <= pp.limite_kg) into v_peso_total, v_peso_falso
    from _op_pp pp join (select distinct id, peso_nome from _op_po) o on o.id = pp.id;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.pedidos desc), '[]'::jsonb) into v_peso from (
    select o.sku_principal sku, pr.nome produto, count(distinct pp.id) pedidos,
           max(pp.peso_kg) peso_max, (array_agg(pp.limite_kg order by pp.peso_kg desc))[1] limite, (array_agg(pp.opcao_envio order by pp.peso_kg desc))[1] envio
      from _op_pp pp join (select distinct id, peso_nome, sku_principal from _op_po) o on o.id = pp.id
      left join produtos pr on pr.sku = o.sku_principal
     where o.peso_nome > pp.limite_kg
     group by 1, 2 order by count(distinct pp.id) desc limit 20) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.pedidos desc), '[]'::jsonb) into v_pcad from (
    select o.comp sku, pr.nome produto, max(o.pc) peso_cadastro, max(o.pn) peso_nome, count(distinct pp.id) pedidos
      from _op_po o join _op_pp pp on pp.id = o.id left join produtos pr on pr.sku = o.comp
     where o.peso_nome <= pp.limite_kg and o.pn > 0 and o.pc > 0 and abs(o.pc - o.pn) / o.pn > 0.15 and abs(o.pc - o.pn) > 0.5
     group by 1, 2 order by count(distinct pp.id) desc limit 20) x;

  select jsonb_build_object(
           'abertos', count(*) filter (where evento = 'excesso_peso'),
           'resolvidos', count(*) filter (where evento = 'excesso_peso_resolvido')) into v_rep
    from separacao_log where evento like 'excesso_peso%' and criado_em > now() - interval '7 days';

  ----------------------------------------------------------------------------------------------------------------------
  -- (5) anúncios parando: alertas fortes do agente de ADS do último dia gravado (um por anúncio)
  select max(data_ref) into v_alerta from ads_alertas_dia where data_ref >= v_dia - 2;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.venda_base_7d desc nulls last), '[]'::jsonb) into v_par from (
    select distinct on (a.marketplace, a.anuncio_id)
           case when a.marketplace like 'merc%' then 'ml' else a.marketplace end mkt, a.shop_id::text shop, a.empresa,
           case when a.marketplace like 'merc%' then 'Mercado Livre' when a.shop_id = 759046323 then 'Shopee Bumi' else 'Shopee Ottz' end loja,
           a.anuncio_id anuncio, a.anuncio nome, a.sku_pai sku, a.campaign_id campanha, a.tipo_alerta tipo, a.variacao_pct, a.dias_em_queda,
           round(a.valor_base, 2) valor_base, round(a.valor_ontem, 2) valor_ontem, round(a.venda_base_7d, 2) venda_base_7d, a.data_ref dia,
           (select jsonb_agg(c ->> 'evidencia') from jsonb_array_elements(coalesce(a.causas, '[]'::jsonb)) c
             where c ->> 'tipo' <> 'historico_insuficiente') causas,
           exists (select 1 from jsonb_array_elements(coalesce(a.causas, '[]'::jsonb)) c
                    where c ->> 'tipo' in ('ruptura_empresa', 'estoque_critico', 'ruptura_full', 'variacao_sem_estoque')) por_estoque
      from ads_alertas_dia a
     where a.data_ref = v_alerta and a.nivel = 'anuncio' and a.severidade = 'alta'
       and a.tipo_alerta in ('anuncio_parado', 'queda_vendas', 'queda_impressoes') and coalesce(a.venda_base_7d, 0) >= 300
     order by a.marketplace, a.anuncio_id,
              case a.tipo_alerta when 'queda_vendas' then 1 when 'anuncio_parado' then 2 else 3 end) x;

  ----------------------------------------------------------------------------------------------------------------------
  -- Decisões (formato que o coordenador lê): chave estável por assunto
  create temp table _op_dec (ord serial, pri numeric, chave text, tom text, o_que text, detalhe text, sku text, valor numeric, nota text, opcoes jsonb, ref jsonb) on commit drop;

  insert into _op_dec (pri, chave, tom, o_que, detalhe, sku, valor, nota, opcoes, ref)
  select case when (e ->> 'ped3')::numeric > 0 then 3e7 else 2e7 end + (e ->> 'rec7')::numeric,
         'op:estoque:' || (e ->> 'sku'),
         case when (e ->> 'ped3')::numeric > 0 then 'red' else 'amber' end,
         format('Fechar o estoque de %s anúncio%s de %s', e ->> 'n_anuncios', case when (e ->> 'n_anuncios')::int = 1 then '' else 's' end, coord_curto(e ->> 'produto', 44)),
         format('sem saldo disponível: o galpão tem %s e há %s reservadas para pedidos · %s · %s pedido%s em 3 dias e %s em 7 dessas opções%s%s',
           operacao_n((e ->> 'saldo')::numeric), operacao_n((e ->> 'reservado')::numeric),
           (select string_agg(format('%s %s mostra %s un', a ->> 'loja', a ->> 'item', operacao_n((a ->> 'estoque')::numeric)), '; ')
              from (select a from jsonb_array_elements(e -> 'anuncios') a limit 2) q)
             || case when (e ->> 'n_anuncios')::int > 2 then format(' e mais %s', (e ->> 'n_anuncios')::int - 2) else '' end,
           e ->> 'ped3', case when (e ->> 'ped3')::numeric = 1 then '' else 's' end, e ->> 'ped7',
           case when (e ->> 'oc_aguardando')::numeric > 0 then format(' · %s un em ordem de compra', operacao_n((e ->> 'oc_aguardando')::numeric))
                when e ->> 'rascunho' is not null then format(' · rascunho %s ainda não pedido ao fornecedor', e ->> 'rascunho')
                else ' · sem ordem de compra' end,
           case when (e ->> 'ads_7d')::numeric >= 1 then format(' · ADS de %s em 7 dias nesses anúncios', rel_rs((e ->> 'ads_7d')::numeric)) else '' end),
         e ->> 'sku', (e ->> 'rec7')::numeric,
         case when e ->> 'status_compras' in ('ruptura_empresa', 'comprar_urgente') then 'Compras aponta a falta do mesmo produto: resolver os dois juntos.' end,
         jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'Zerar o estoque desses anúncios até o produto chegar', 'texto', 'em Anúncios › Estoque, Alterar estoque; evita cancelamento e penalidade da Shopee'),
           jsonb_build_object('letra', 'B', 'titulo', 'Tem produto no galpão: acertar o saldo', 'texto', 'se a prateleira tem o produto, lançar a contagem em Estoque (ou tirar do Tiny as reservas de pedidos antigos); o aviso some na leitura seguinte'),
           jsonb_build_object('letra', 'C', 'titulo', 'Ligar o anúncio ao produto no Tiny', 'texto', 'o estoque deste anúncio não acompanha o Tiny; ligado, ele zera e volta sozinho')),
         jsonb_build_object('tipo', 'anuncio_estoque', 'sku', e ->> 'sku', 'anuncios', (select jsonb_agg(jsonb_build_object('shop', a ->> 'shop', 'item', a ->> 'item', 'loja', a ->> 'loja')) from jsonb_array_elements(e -> 'anuncios') a))
    from (select e from jsonb_array_elements(v_est) with ordinality t(e, o) where o <= 6) s;

  insert into _op_dec (pri, chave, tom, o_que, detalhe, sku, valor, nota, opcoes, ref)
  select 2e7 + (f ->> 'ped14')::numeric,
         'op:fechado:' || (f ->> 'shop') || ':' || (f ->> 'item'), 'amber',
         'Abrir o estoque do anúncio ' || coord_curto(f ->> 'nome', 44),
         format('%s %s está zerado há pelo menos 2 dias, vendeu %s pedidos em 14 dias e o galpão tem produto para %s unidades da menor opção',
           f ->> 'loja', f ->> 'item', f ->> 'ped14', f ->> 'cabem_min'),
         f ->> 'sku', null, null,
         jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'Abrir o estoque do anúncio', 'texto', 'em Anúncios › Estoque, Alterar estoque'),
           jsonb_build_object('letra', 'B', 'titulo', 'Ligar o anúncio ao produto no Tiny', 'texto', 'assim o estoque sobe e desce sozinho'),
           jsonb_build_object('letra', 'C', 'titulo', 'Está fechado de propósito', 'texto', 'recuse a decisão dizendo o motivo; o aviso some por 14 dias')),
         jsonb_build_object('tipo', 'anuncio_estoque', 'sku', f ->> 'sku', 'anuncios', jsonb_build_array(jsonb_build_object('shop', f ->> 'shop', 'item', f ->> 'item', 'loja', f ->> 'loja')))
    from (select f from jsonb_array_elements(v_fech) with ordinality t(f, o) where o <= 3) s;

  insert into _op_dec (pri, chave, tom, o_que, detalhe, sku, valor, nota, opcoes, ref)
  select case when (p ->> 'pedidos')::int >= 3 then 2e7 else 1e7 end + (p ->> 'pedidos')::numeric,
         'op:peso:' || (p ->> 'sku'), case when (p ->> 'pedidos')::int >= 3 then 'amber' else 'gray' end,
         format('%s pedido%s acima do limite de peso: %s', p ->> 'pedidos', case when (p ->> 'pedidos')::int = 1 then '' else 's' end, coord_curto(p ->> 'produto', 40)),
         format('em 7 dias; o mais pesado tem %s kg no envio %s, que aceita %s kg', rel_n1((p ->> 'peso_max')::numeric), p ->> 'envio', round((p ->> 'limite')::numeric)),
         p ->> 'sku', null, null,
         jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'Limitar a quantidade por pedido no anúncio', 'texto', 'o comprador não consegue montar um pedido acima do limite'),
           jsonb_build_object('letra', 'B', 'titulo', 'Conferir o peso declarado no anúncio', 'texto', 'na Separação › Excesso de peso; com o peso certo a Shopee não oferece esse envio'),
           jsonb_build_object('letra', 'C', 'titulo', 'Aceitar e enviar em mais de um volume', 'texto', 'recuse a decisão; o aviso some por 14 dias')),
         jsonb_build_object('tipo', 'peso', 'sku', p ->> 'sku')
    from (select p from jsonb_array_elements(v_peso) with ordinality t(p, o) where o <= 3 and (p ->> 'pedidos')::int >= 2) s;

  insert into _op_dec (pri, chave, tom, o_que, detalhe, sku, valor, nota, opcoes, ref)
  select 1e7 + (p ->> 'pedidos')::numeric,
         'op:peso_cadastro:' || (p ->> 'sku'), 'gray',
         'Conferir o peso de ' || coord_curto(p ->> 'produto', 44) || ' no cadastro',
         format('o cadastro diz %s kg e o nome do produto diz %s kg; por isso %s pedido%s de 7 dias aparece%s acima do limite sem estar. O sistema só avisa: não altera o peso',
           rel_n1((p ->> 'peso_cadastro')::numeric), rel_n1((p ->> 'peso_nome')::numeric), p ->> 'pedidos',
           case when (p ->> 'pedidos')::int = 1 then '' else 's' end, case when (p ->> 'pedidos')::int = 1 then '' else 'm' end),
         p ->> 'sku', null, null,
         jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'O nome está certo: corrigir o peso no Tiny', 'texto', 'depois reler o peso em Separação › Excesso de peso'),
           jsonb_build_object('letra', 'B', 'titulo', 'O cadastro está certo', 'texto', 'recuse a decisão dizendo isso; o aviso some por 14 dias')),
         jsonb_build_object('tipo', 'peso', 'sku', p ->> 'sku')
    from (select p from jsonb_array_elements(v_pcad) with ordinality t(p, o) where o <= 3) s;

  insert into _op_dec (pri, chave, tom, o_que, detalhe, sku, valor, nota, opcoes, ref)
  select case when (a ->> 'tipo') <> 'queda_impressoes' and (a ->> 'venda_base_7d')::numeric >= 2000 then 3e7 else 2e7 end + (a ->> 'venda_base_7d')::numeric,
         'op:parado:' || (a ->> 'mkt') || ':' || (a ->> 'anuncio'),
         case when (a ->> 'tipo') <> 'queda_impressoes' and (a ->> 'venda_base_7d')::numeric >= 2000 then 'red' else 'amber' end,
         case a ->> 'tipo' when 'queda_vendas' then 'Anúncio parou de vender: ' when 'anuncio_parado' then 'ADS parou de rodar: ' else 'Anúncio perdeu exposição: ' end || coord_curto(a ->> 'nome', 44),
         format('%s · %s em %s%s · vendia %s em 7 dias%s', a ->> 'loja',
           case a ->> 'tipo' when 'queda_vendas' then format('vendas de %s por dia para %s', rel_rs((a ->> 'valor_base')::numeric), rel_rs((a ->> 'valor_ontem')::numeric))
                             when 'anuncio_parado' then format('gasto de ADS de %s por dia para zero', rel_rs2((a ->> 'valor_base')::numeric))
                             else format('impressões de %s por dia para %s', round((a ->> 'valor_base')::numeric), round((a ->> 'valor_ontem')::numeric)) end,
           to_char((a ->> 'dia')::date, 'DD/MM'),
           case when a ->> 'dias_em_queda' is not null then format(' (%s dias seguidos)', a ->> 'dias_em_queda') else '' end,
           rel_rs((a ->> 'venda_base_7d')::numeric),
           coalesce(' · causa provável: ' || coord_curto(a -> 'causas' ->> 0, 150), '')),
         a ->> 'sku', (a ->> 'venda_base_7d')::numeric,
         case when (a ->> 'por_estoque')::boolean then 'A causa provável é falta de estoque: resolver junto com a compra do produto.' end,
         jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'Abrir o anúncio e conferir preço, estoque e situação', 'texto', 'pela análise do anúncio no sistema'),
           jsonb_build_object('letra', 'B', 'titulo', 'É falta de produto: repor e reabrir', 'texto', 'a decisão de compra do produto resolve este aviso'),
           jsonb_build_object('letra', 'C', 'titulo', 'Parou de propósito', 'texto', 'recuse a decisão; o aviso some por 14 dias')),
         jsonb_build_object('tipo', 'ads_anuncio', 'mkt', a ->> 'mkt', 'anuncio', a ->> 'anuncio', 'campanha', a ->> 'campanha', 'sku', a ->> 'sku', 'shop', a ->> 'shop',
                            'empresa', case when (a ->> 'empresa') ~* 'svl|bumi' then 'svl' else 'ottz' end, 'nome', a ->> 'nome', 'loja', a ->> 'loja')
    from (select a from jsonb_array_elements(v_par) with ordinality t(a, o) where o <= 4) s;

  insert into _op_dec (pri, chave, tom, o_que, detalhe, sku, valor, nota, opcoes, ref)
  select 1e7 + (b ->> 'ped7')::numeric,
         'op:saldo:' || (b ->> 'sku'), 'gray',
         case when b ->> 'fonte' = 'producao' then 'Contar no galpão: ' else 'Acertar o saldo de ' end || coord_curto(b ->> 'produto', 44),
         format('%s%s · %s anúncio%s aberto%s e %s pedidos em 7 dias. Sem um saldo certo o sistema não sabe avisar quando o produto acaba',
           b ->> 'motivo', case when b ->> 'saldo' is not null and b ->> 'fonte' = 'tiny' then format(' (%s)', round((b ->> 'saldo')::numeric)) else '' end,
           b ->> 'n_anuncios', case when (b ->> 'n_anuncios')::int = 1 then '' else 's' end, case when (b ->> 'n_anuncios')::int = 1 then '' else 's' end, b ->> 'ped7'),
         b ->> 'sku', null, null,
         case when b ->> 'fonte' = 'producao' then jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'Contar e registrar na Produção', 'texto', 'botão Contar na linha do produto em O que produzir'),
           jsonb_build_object('letra', 'B', 'titulo', 'Passar o produto para o estoque controlado pelo sistema', 'texto', 'em Estoque, Controlar só pelo sistema; o saldo passa a seguir produção e vendas'))
         else jsonb_build_array(
           jsonb_build_object('letra', 'A', 'titulo', 'Contar e lançar o balanço', 'texto', 'criar a tarefa de contagem no Fulfillment › Tarefas e ajustar o Tiny pelo contado'),
           jsonb_build_object('letra', 'B', 'titulo', 'Produto fora de linha', 'texto', 'recuse a decisão; o aviso some por 14 dias')) end,
         jsonb_build_object('tipo', 'estoque', 'sku', b ->> 'sku')
    from (select b from jsonb_array_elements(v_base) with ordinality t(b, o) where o <= 3) s;

  select coalesce(jsonb_agg(jsonb_build_object('chave', chave, 'tom', tom, 'o_que', o_que, 'detalhe', detalhe, 'sku', sku, 'valor', valor, 'nota', nota,
                                               'opcoes', opcoes, 'ref', ref) order by pri desc, ord), '[]'::jsonb)
    into v_dec from _op_dec;

  return jsonb_build_object(
    'versao', 'v1', 'origem', 'automatico', 'dia', v_dia, 'gerado_em', now(),
    'contagem', jsonb_build_object(
      'sem_saldo_produtos', jsonb_array_length(v_est),
      'sem_saldo_anuncios', (select coalesce(sum((e ->> 'n_anuncios')::int), 0) from jsonb_array_elements(v_est) e),
      'sem_saldo_pedidos_3d', (select coalesce(sum((e ->> 'ped3')::numeric), 0) from jsonb_array_elements(v_est) e),
      'fechados', jsonb_array_length(v_fech),
      'saldo_duvidoso', jsonb_array_length(v_base),
      'peso_pedidos', coalesce(v_peso_total, 0), 'peso_alarme_falso', coalesce(v_peso_falso, 0),
      'parados', jsonb_array_length(v_par),
      'decisoes', jsonb_array_length(v_dec)),
    'estoque_sem_saldo', v_est, 'anuncio_fechado', v_fech, 'saldo_duvidoso', v_base,
    'peso', jsonb_build_object('acima_do_limite', v_peso, 'cadastro_a_conferir', v_pcad, 'reportes_bancada_7d', v_rep),
    'anuncios_parados', v_par, 'alertas_de', v_alerta,
    'decisoes', v_dec,
    'limites', jsonb_build_array(
      'Só anúncios da Shopee; Mercado Livre, Amazon e TikTok ainda não entram na conferência de estoque.',
      'O estoque do anúncio é o lido de madrugada e o do galpão o lido de manhã; o pedido não guarda de qual anúncio saiu.',
      'Produto fabricado aqui sem contagem e produto com saldo negativo no Tiny ficam fora do aviso de venda sem saldo.',
      'Nada é alterado: o agente só avisa.'));
end $fn$;

-- 3) Grava o relatório do dia --------------------------------------------------------------------------------------------
create or replace function public.operacao_gerar(p_dia date default null)
returns jsonb language plpgsql set search_path = public, extensions as $fn$
declare
  v_dia date := coalesce(p_dia, (now() at time zone 'America/Sao_Paulo')::date);
  r jsonb; c jsonb; v_destaque text; v_html text; p jsonb;
begin
  r := operacao_relatorio(v_dia); c := r -> 'contagem';
  p := r -> 'estoque_sem_saldo' -> 0;
  v_destaque := btrim(concat_ws(' ',
    case when (c ->> 'sem_saldo_produtos')::int > 0
         then format('%s produto%s sem saldo com anúncio aberto na Shopee (%s anúncio%s, %s pedidos em 3 dias); o maior é %s.',
                c ->> 'sem_saldo_produtos', case when (c ->> 'sem_saldo_produtos')::int = 1 then '' else 's' end,
                c ->> 'sem_saldo_anuncios', case when (c ->> 'sem_saldo_anuncios')::int = 1 then '' else 's' end,
                c ->> 'sem_saldo_pedidos_3d', coord_curto(p ->> 'produto', 40))
         else 'Nenhum anúncio aberto de produto sem saldo.' end,
    case when (c ->> 'parados')::int > 0 then format('%s anúncio%s parando.', c ->> 'parados', case when (c ->> 'parados')::int = 1 then '' else 's' end) end,
    case when (c ->> 'peso_pedidos')::int > 0 then format('%s pedidos acima do limite de peso em 7 dias, %s por peso errado no cadastro.', c ->> 'peso_pedidos', c ->> 'peso_alarme_falso') end,
    case when (c ->> 'saldo_duvidoso')::int > 0 then format('%s produto%s vendendo com saldo em que não dá para confiar.', c ->> 'saldo_duvidoso', case when (c ->> 'saldo_duvidoso')::int = 1 then '' else 's' end) end));

  v_html := '<h3>Vendendo sem saldo</h3><table><tr><th>Produto</th><th>Galpão</th><th>Reservado</th><th>Anúncios abertos</th><th>Pedidos 3 d</th><th>Pedidos 7 d</th><th>Compra</th></tr>'
    || coalesce((select string_agg(format('<tr><td>%s · %s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td></tr>',
                   rel_esc(e ->> 'sku'), rel_esc(e ->> 'produto'), round((e ->> 'saldo')::numeric), round((e ->> 'reservado')::numeric),
                   rel_esc((select string_agg(format('%s %s (%s un)', a ->> 'loja', a ->> 'item', operacao_n((a ->> 'estoque')::numeric)), '; ') from jsonb_array_elements(e -> 'anuncios') a)),
                   e ->> 'ped3', e ->> 'ped7',
                   case when (e ->> 'oc_aguardando')::numeric > 0 then round((e ->> 'oc_aguardando')::numeric)::text || ' un a caminho'
                        when e ->> 'rascunho' is not null then 'rascunho ' || rel_esc(e ->> 'rascunho') else 'sem ordem' end), '')
                   from jsonb_array_elements(r -> 'estoque_sem_saldo') e), '<tr><td colspan="7">Nenhum.</td></tr>') || '</table>'
    || '<h3>Anúncios parando</h3><table><tr><th>Anúncio</th><th>Loja</th><th>O que caiu</th><th>Vendia em 7 dias</th><th>Causa provável</th></tr>'
    || coalesce((select string_agg(format('<tr><td>%s</td><td>%s</td><td>%s (%s%%)</td><td>%s</td><td>%s</td></tr>',
                   rel_esc(a ->> 'nome'), rel_esc(a ->> 'loja'),
                   case a ->> 'tipo' when 'queda_vendas' then 'vendas' when 'anuncio_parado' then 'ADS parou' else 'impressões' end, a ->> 'variacao_pct',
                   rel_rs((a ->> 'venda_base_7d')::numeric), rel_esc(coalesce(a -> 'causas' ->> 0, '—'))), '')
                   from jsonb_array_elements(r -> 'anuncios_parados') a), '<tr><td colspan="5">Nenhum.</td></tr>') || '</table>'
    || '<h3>Anúncio zerado com produto no galpão</h3><table><tr><th>Anúncio</th><th>Loja</th><th>Pedidos em 14 dias</th><th>Cabem</th></tr>'
    || coalesce((select string_agg(format('<tr><td>%s · %s</td><td>%s</td><td>%s</td><td>%s</td></tr>', rel_esc(f ->> 'item'), rel_esc(f ->> 'nome'), rel_esc(f ->> 'loja'), f ->> 'ped14', f ->> 'cabem_min'), '')
                   from jsonb_array_elements(r -> 'anuncio_fechado') f), '<tr><td colspan="4">Nenhum.</td></tr>') || '</table>'
    || '<h3>Peso acima do limite (7 dias)</h3><table><tr><th>Produto</th><th>Pedidos</th><th>Mais pesado</th><th>Envio</th><th>Limite</th></tr>'
    || coalesce((select string_agg(format('<tr><td>%s · %s</td><td>%s</td><td>%s kg</td><td>%s</td><td>%s kg</td></tr>', rel_esc(x ->> 'sku'), rel_esc(x ->> 'produto'), x ->> 'pedidos',
                   rel_n1((x ->> 'peso_max')::numeric), rel_esc(x ->> 'envio'), round((x ->> 'limite')::numeric)), '')
                   from jsonb_array_elements(r #> '{peso,acima_do_limite}') x), '<tr><td colspan="5">Nenhum.</td></tr>') || '</table>'
    || '<h3>Peso do cadastro a conferir (alarme falso)</h3><table><tr><th>Produto</th><th>Cadastro</th><th>Nome</th><th>Pedidos afetados</th></tr>'
    || coalesce((select string_agg(format('<tr><td>%s · %s</td><td>%s kg</td><td>%s kg</td><td>%s</td></tr>', rel_esc(x ->> 'sku'), rel_esc(x ->> 'produto'),
                   rel_n1((x ->> 'peso_cadastro')::numeric), rel_n1((x ->> 'peso_nome')::numeric), x ->> 'pedidos'), '')
                   from jsonb_array_elements(r #> '{peso,cadastro_a_conferir}') x), '<tr><td colspan="4">Nenhum.</td></tr>') || '</table>'
    || '<h3>Saldo em que não dá para confiar</h3><table><tr><th>Produto</th><th>Motivo</th><th>Saldo no Tiny</th><th>Anúncios abertos</th><th>Pedidos 7 d</th></tr>'
    || coalesce((select string_agg(format('<tr><td>%s · %s</td><td>%s</td><td>%s</td><td>%s</td><td>%s</td></tr>', rel_esc(b ->> 'sku'), rel_esc(b ->> 'produto'), rel_esc(b ->> 'motivo'),
                   coalesce(round((b ->> 'saldo')::numeric)::text, '—'), b ->> 'n_anuncios', b ->> 'ped7'), '')
                   from jsonb_array_elements(r -> 'saldo_duvidoso') b), '<tr><td colspan="5">Nenhum.</td></tr>') || '</table>'
    || '<p><em>Gerado automaticamente. O agente só avisa: não altera estoque, peso, anúncio nem nada em marketplace.</em></p>';

  insert into relatorios_agentes (agente, data_referencia, categoria, titulo, destaque, resumo, corpo_html, corpo_texto)
  values ('operacao', v_dia, 'Coordenação', 'Vigia da operação · ' || to_char(v_dia, 'DD/MM/YYYY'), v_destaque, r, v_html, v_destaque)
  on conflict (agente, data_referencia) do update
    set destaque = excluded.destaque, resumo = excluded.resumo, corpo_html = excluded.corpo_html, corpo_texto = excluded.corpo_texto,
        categoria = excluded.categoria, titulo = excluded.titulo, gerado_em = now();

  return jsonb_build_object('dia', v_dia, 'destaque', v_destaque, 'contagem', c);
end $fn$;

revoke all on function public.operacao_peso_nome(text) from public, anon;
revoke all on function public.operacao_n(numeric) from public, anon;
grant execute on function public.operacao_peso_nome(text) to authenticated, service_role;
grant execute on function public.operacao_n(numeric) to authenticated, service_role;
revoke all on function public.operacao_saldo_fisico() from public, anon, authenticated;
revoke all on function public.operacao_relatorio(date) from public, anon, authenticated;
revoke all on function public.operacao_gerar(date) from public, anon, authenticated;
grant execute on function public.operacao_saldo_fisico() to service_role;
grant execute on function public.operacao_relatorio(date) to service_role;
grant execute on function public.operacao_gerar(date) to service_role;

insert into agente_dono_padrao (agente, dono) values ('operacao', 'renan') on conflict (agente) do nothing;
