-- Metas e preços da Shopee (16/dez/2026, aprovado pelo dono): aba IA · Anúncios › "Metas e preços".
-- Metas dos produtos fixos: margem de contribuição >= 18% e ADS <= 4% das vendas.
-- O que cria:
--   preco_meta_config        metas e limites (linha única)
--   preco_meta_sku           exceção por produto base: entra ou não na meta (a regra da Pet Clean está na função)
--   preco_meta_anuncio       retrato diário por anúncio (grupo, margem, ADS, onda, opções com preço sugerido)
--   preco_meta_dia           histórico diário por loja (para acompanhar a meta)
--   preco_medicao            cada aumento de preço enviado e o resultado em 7 dias
--   custo_revisao            decisão de custo/kit por produto base (vira tarefa)
--   shopee_ads_grupo / shopee_ads_extra_diario   ADS que não vem nas campanhas por produto (GMV Max da loja, grupo)
-- Nada aqui escreve na Shopee. Preço só muda pelo clique do usuário (edge fn shopee-promocoes).
-- Desfazer: no fim do arquivo.

create table if not exists public.preco_meta_config (
  id int primary key default 1 check (id = 1),
  mc_alvo numeric not null default 0.18, ads_alvo numeric not null default 0.04,
  teto_aumento numeric not null default 0.06, queda_tipica numeric not null default 16,
  peso_maior numeric not null default 0.10, dias_medicao int not null default 7,
  atualizado_em timestamptz not null default now());
insert into public.preco_meta_config (id) values (1) on conflict do nothing;

create table if not exists public.preco_meta_sku (
  sku text primary key, entra boolean not null, motivo text, por text, em timestamptz not null default now());
insert into public.preco_meta_sku (sku, entra, motivo, por) values ('15963', false, 'Linha Pet Clean sem marca no cadastro', 'Renan') on conflict do nothing;

create table if not exists public.preco_meta_anuncio (
  shop_id bigint not null, item_id text not null, loja text not null, nome text, foto text,
  grupo text not null, motivo text, onda int, receita numeric, pedidos numeric, unidades numeric,
  margem_rs numeric, margem_sem_taxa numeric, ads_rs numeric, ads_extra_rs numeric, ads_pct numeric,
  margem_hoje numeric, margem_depois numeric, reajuste numeric, tolerancia numeric, custo_corte numeric,
  imposto numeric, ajuste numeric, base_sku text, base_nome text, base_marca text, base_custo numeric, fabricado boolean,
  vars jsonb not null default '[]'::jsonb, atualizado_em timestamptz not null default now(),
  primary key (shop_id, item_id));

create table if not exists public.preco_meta_dia (
  dia date not null, shop_id bigint not null, anuncios int, receita numeric, margem_rs numeric, margem_sem_taxa_rs numeric, ads_rs numeric,
  primary key (dia, shop_id));

create table if not exists public.preco_medicao (
  id bigint generated always as identity primary key,
  shop_id bigint not null, item_id text not null, nome text, foto text, onda int,
  mudancas jsonb not null, reajuste numeric, tolerancia numeric, discount_id bigint,
  estado text not null default 'enviando' check (estado in ('enviando','medindo','recusado','mantido','voltou')),
  inicio date, medir_ate date, veredito text, resultado jsonb, resultado_em timestamptz, erro text,
  criado_por text, criado_em timestamptz not null default now(), decidido_por text, decidido_em timestamptz);
create unique index if not exists preco_medicao_aberta on public.preco_medicao (shop_id, item_id) where estado in ('enviando','medindo');

create table if not exists public.custo_revisao (
  base_sku text primary key, decisao text not null check (decisao in ('reduzir_custo','rever_kit','subir_preco','tirar_catalogo')),
  responsavel_id text, responsavel text, prazo date, obs text, tarefa_id uuid, por text, em timestamptz not null default now());

create table if not exists public.shopee_ads_grupo (
  campaign_id bigint primary key, shop_id bigint not null, nome text, item_ids bigint[] not null default '{}', ativo boolean not null default true);
insert into public.shopee_ads_grupo (campaign_id, shop_id, nome, item_ids) values
  (96664357, 759046323, 'Areias Bumi Pet', '{50955595140}'), (91481502, 759046323, 'Banheiros Fechados Plastpet', '{}')
on conflict do nothing;

create table if not exists public.shopee_ads_extra_diario (
  shop_id bigint not null, item_id bigint not null, data date not null, tipo text not null check (tipo in ('gmv_loja','grupo')),
  campaign_id bigint not null default 0, gasto numeric not null default 0, impressoes int, cliques int, gmv numeric, pedidos int,
  atualizado_em timestamptz not null default now(), primary key (shop_id, item_id, data, tipo, campaign_id));
create index if not exists shopee_ads_extra_diario_data on public.shopee_ads_extra_diario (data);

do $do$ declare t text; begin
  foreach t in array array['preco_meta_config','preco_meta_sku','preco_meta_anuncio','preco_meta_dia','preco_medicao','custo_revisao','shopee_ads_grupo','shopee_ads_extra_diario'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists ler on public.%I', t);
    execute format('create policy ler on public.%I for select to authenticated using ((select public.tem_modulo(''ia'')) or (select public.tem_modulo(''ads'')))', t);
  end loop;
end $do$;

-- ───────────────────────────── retrato diário
create or replace function public.precos_metas_calcular() returns jsonb
language plpgsql security definer set search_path to 'public' set statement_timeout to '120s' as $f$
declare cfg preco_meta_config; hoje date := (now() at time zone 'America/Sao_Paulo')::date; t0 timestamptz := clock_timestamp(); n int; tempos text := ''; d date;
begin
  select * into cfg from preco_meta_config where id = 1;

  create temp table _t on commit drop as select preco_min a, coalesce(preco_max + 0.01, 1e9) b, pct, fixo_unidade fx from shopee_tarifa_vigente();

  create temp table _s on commit drop as
    select m.shop_id, m.anuncio_id item_id, m.sku, m.receita rec, coalesce(m.unidades, 0) un, coalesce(m.pedidos, 0) ped,
           coalesce(m.cmv, 0) cmv, coalesce(m.margem_contribuicao, 0) mc, coalesce(m.gasto_ads, 0) ads
      from ads_margem_anuncio m
     where m.marketplace = 'shopee' and m.nivel = 'sku' and m.anuncio_id is not null and m.receita > 0;

  -- taxa de 5% da campanha (regra 1000091), na mesma janela de 30 dias
  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _taxa=';
  create temp table _taxa on commit drop as
    with f as (
      select p.shop_id, sum((x ->> 'fee_amount')::numeric) v
        from pedidos_validos p join escrow_componentes e on e.order_sn = p.id
        cross join lateral jsonb_path_query(e.raw_json, '$.order_income.net_service_fee_info_list[*]') x
       where p.marketplace = 'shopee' and p.data_pedido >= ((hoje - 30)::timestamp at time zone 'America/Sao_Paulo')
         and p.data_pedido < (hoje::timestamp at time zone 'America/Sao_Paulo')
         and x ->> 'rule_id' = '1000091'
       group by 1)
    select r.shop_id, coalesce(f.v, 0) / nullif(r.rec, 0) pp from (select shop_id, sum(rec) rec from _s group by 1) r left join f using (shop_id);

  -- composição de cada SKU vendido, com a situação do produto físico
  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _c=';
  create temp table _c on commit drop as
    select s.sku, coalesce(k.sku_componente, s.sku) comp, coalesce(k.quantidade, 1) q, coalesce(p.nome, e.nome) nome,
           coalesce(nullif(p.marca, ''), e.marca, '') marca, coalesce(p.custo, e.custo, 0) custo, p.sku is not null cadastro,
           exists (select 1 from producao_parametros pp where pp.sku = coalesce(k.sku_componente, s.sku) and pp.ativo) fab,
           coalesce(e.cobertura_dias, -1) cob, coalesce(e.situacao, '') sit, coalesce(e.valor_total, 0) valor
      from (select distinct sku from _s) s
      left join produto_kits k on k.sku_kit = s.sku
      left join produtos p on p.sku = coalesce(k.sku_componente, s.sku)
      left join mv_estoque_valor e on e.sku = coalesce(k.sku_componente, s.sku);

  -- semanas com venda na Shopee, por produto físico
  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _w=';
  create temp table _w on commit drop as
    with v as (
      select coalesce(nullif(pi.sku_filho, ''), pi.sku_pai) sku, hoje - 1 - (p.data_pedido at time zone 'America/Sao_Paulo')::date d
        from pedidos_validos p join pedido_itens pi on pi.pedido_id = p.id
       where p.marketplace = 'shopee' and p.data_pedido >= ((hoje - 75)::timestamp at time zone 'America/Sao_Paulo')
         and p.data_pedido < (hoje::timestamp at time zone 'America/Sao_Paulo')
       group by 1, 2)
    select coalesce(k.sku_componente, v.sku) comp, count(distinct v.d / 7) filter (where v.d < 56) semanas,
           least(8, ceil((max(v.d) + 1) / 7.0)) idade
      from v left join produto_kits k on k.sku_kit = v.sku group by 1;

  -- estoque de produto fabricado aqui não entra no "escoar": ninguém contou, o saldo não é confiável
  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _cls=';
  create temp table _cls on commit drop as
    select c1.sku,
           case when not bool_and(c1.cadastro) then 'ocasional'
                when bool_or((c1.sit = 'excesso' or c1.cob > 120) and not c1.fab and c1.valor >= 150) then 'escoar'
                when coalesce(min(coalesce(w.semanas, 0)), 0) < least(6, greatest(3, min(coalesce(w.idade, 1)) - 1)) then 'ocasional'
                else 'manter' end g,
           (array_agg(c1.comp order by c1.custo * c1.q desc, c1.comp))[1] base
      from _c c1 left join _w w on w.comp = c1.comp group by c1.sku;

  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _a=';
  create temp table _a on commit drop as
    with g as (select s.shop_id, s.item_id, k.g, sum(s.rec) rec from _s s join _cls k using (sku) group by 1, 2, 3),
    gg as (select distinct on (shop_id, item_id) shop_id, item_id, g.g from g order by shop_id, item_id, rec desc),
    b as (select distinct on (s.shop_id, s.item_id) s.shop_id, s.item_id, k.base from _s s join _cls k using (sku) order by s.shop_id, s.item_id, s.rec desc),
    t as (select s.shop_id, s.item_id, sum(s.rec) rec, sum(s.un) un, sum(s.ped) ped, sum(s.cmv) cmv, sum(s.mc) mc, sum(s.ads) ads,
                 -- o que a tabela da Shopee não explica (afiliado, cupom), em % da venda
                 sum(case when s.un > 0 then s.rec - s.un * (s.rec / s.un * tf.pct + tf.fixo_unidade) - s.rec * coalesce(l.aliquota_imposto, 0.10) - s.cmv else 0 end) previsto,
                 max(coalesce(l.aliquota_imposto, 0.10)) imp
            from _s s left join lojas l on l.shop_id = s.shop_id
            left join lateral (select f.pct, f.fixo_unidade from shopee_tarifa_vigente() f
                                where s.un > 0 and s.rec / s.un >= f.preco_min and (f.preco_max is null or s.rec / s.un < f.preco_max + 0.01) limit 1) tf on true
           group by 1, 2),
    x as (select shop_id, item_id::text item_id, sum(gasto) v from shopee_ads_extra_diario where data between hoje - 30 and hoje - 1 group by 1, 2)
    select t.*, coalesce(x.v, 0) extra_ads, t.mc / t.rec + coalesce(tx.pp, 0) ma,
           greatest(-0.03, least(0.10, coalesce(t.previsto, 0) / t.rec - (t.mc / t.rec + coalesce(tx.pp, 0)))) ajuste,
           gg.g, b.base, co.nome base_nome, co.marca base_marca, co.custo base_custo, co.fab,
           case when ms.entra is not null then ms.entra
                when co.marca ilike 'pet clean%' then co.nome ~* '(adestrador|xixi|x[oô] ?gatinho)' else true end entra,
           coalesce(ms.motivo, case when co.marca ilike 'pet clean%' then 'Pet Clean: só Adestradores e Xô Gatinho entram na meta' end) motivo,
           an.nome, an.imagem_url foto
      from t join gg using (shop_id, item_id) join b using (shop_id, item_id)
      left join _taxa tx on tx.shop_id = t.shop_id
      left join x on x.shop_id = t.shop_id and x.item_id = t.item_id
      left join lateral (select * from _c where comp = b.base limit 1) co on true
      left join preco_meta_sku ms on ms.sku = b.base
      left join shopee_anuncios an on an.shop_id = t.shop_id and an.item_id::text = t.item_id;

  -- opções com preço de hoje, custo de hoje e o menor preço que chega à meta (terminado em 9)
  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _v=';
  select max(data) into d from ads_anuncio_snapshot where marketplace = 'shopee' and data > hoje - 5;
  create temp table _sn on commit drop as
    select q.* from (select s.shop_id, s.anuncio_id, s.variacao_id, s.sku, s.preco, s.preco_original, s.estoque, bool_or(s.variacao_id <> '') over (partition by s.shop_id, s.anuncio_id) tem_var
                       from ads_anuncio_snapshot s where s.marketplace = 'shopee' and s.data = d and s.preco > 0) q
      join _a a on a.shop_id = q.shop_id and a.item_id = q.anuncio_id and a.g = 'manter' where q.variacao_id <> '' or not q.tem_var;
  create temp table _cus on commit drop as select z.sku, cmv_na_data(z.sku, hoje) c from (select distinct sku from _sn where sku is not null) z;
  create temp table _kk on commit drop as
    select o.sku, case when count(*) = 1 then max(coalesce(k.quantidade, 1)) end q,
           case when count(*) = 1 then max(coalesce(k.quantidade, 1) * replace(substring(pc.nome from '(?i)([0-9]+(?:,[0-9]+)?) ?kg'), ',', '.')::numeric) end kg
      from _cus o left join produto_kits k on k.sku_kit = o.sku left join produtos pc on pc.sku = coalesce(k.sku_componente, o.sku) group by 1;
  analyze _sn; analyze _cus; analyze _kk; analyze _a; analyze _s;
  create temp table _v on commit drop as
    with b as (select a.shop_id, a.item_id, a.imp, a.ajuste, coalesce(nullif(sn.variacao_id, ''), '0') model_id, sn.sku, round(sn.preco, 2) p, round(coalesce(sn.preco_original, sn.preco), 2) po,
                 coalesce(sn.estoque, 0) e, coalesce(round(cus.c, 2), 0) c, round(coalesce(u.un, 0)) un, p.nome pnome, kk.q, kk.kg
            from _a a join _sn sn on sn.shop_id = a.shop_id and sn.anuncio_id = a.item_id
            left join _cus cus on cus.sku = sn.sku
            left join (select shop_id, item_id, sku, sum(un) un from _s group by 1, 2, 3) u on u.shop_id = a.shop_id and u.item_id = a.item_id and u.sku = sn.sku
            left join produtos p on p.sku = sn.sku
            left join _kk kk on kk.sku = sn.sku),
    m as (select b.*, b.p * (1 - t.pct - b.imp - b.ajuste) - t.fx rende, (b.p * (1 - t.pct - b.imp - b.ajuste) - t.fx - b.c) / b.p mg from b join _t t on b.p >= t.a and b.p < t.b)
    select m.*, case when m.c <= 0 or m.mg >= cfg.mc_alvo then m.p else coalesce(
             (select coalesce(min(g.np) filter (where (g.rende - m.c) / g.np >= cfg.mc_alvo),
                              -- não chega à meta dentro do teto: o maior preço que ainda rende mais (cruzar R$ 80, 100 ou 200 muda a tarifa)
                              max(g.np) filter (where g.rende > m.rende))
                from (select z.np, z.np * (1 - t.pct - m.imp - m.ajuste) - t.fx rende
                        from (select ceil(m.p * 10)::int / 10.0 - 0.01 + i * 0.1 np from generate_series(0, ceil(m.p * cfg.teto_aumento * 10)::int) i) z
                        join _t t on z.np >= t.a and z.np < t.b
                       where z.np > m.p and z.np <= m.p * (1 + cfg.teto_aumento) and (m.po <= m.p or z.np < m.po)) g), m.p) end np0,
           coalesce(case when m.pnome like '% - %' then nullif(btrim(regexp_replace(regexp_replace(m.pnome, '^.* - ', ''), '\s+l\s+', ' ', 'g')), '') end,
                    case when m.kg is not null then replace((trim_scale(round(m.kg, 2)))::text, '.', ',') || ' kg' end,
                    case when m.model_id = '0' then 'Único' end, case when m.q > 1 then round(m.q) || ' unidades' end, left(m.pnome, 40), m.sku, 'Opção') rotulo
      from m;
  alter table _v add column np numeric;
  update _v set np = case when np0 / p - 1 < 0.005 then p else round(np0, 2) end;

  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000) || ' _f=';
  create temp table _f on commit drop as
    with w as (select v.*, case when sum(v.un) over (partition by v.shop_id, v.item_id) > 0 then v.un else 1 end w from _v v),
    z as (select shop_id, item_id, sum(w * p) r0, sum(w * np) r1, sum(w * c) cc,
                 sum(w * (p * (1 - ta.pct - imp - ajuste) - ta.fx - c)) m0,
                 sum(w * (np * (1 - tb.pct - imp - ajuste) - tb.fx - c)) m1,
                 bool_or(np <> p) mexe,
                 jsonb_agg(jsonb_build_object('v', model_id, 's', sku, 'n', rotulo, 'p', p, 'po', po, 'e', e, 'c', c, 'u', un, 'np', np, 'q', coalesce(q, 1)) order by un desc, p) vars
            from w join _t ta on p >= ta.a and p < ta.b join _t tb on np >= tb.a and np < tb.b group by 1, 2)
    select a.*, z.r0, z.r1, z.m0, z.m1, z.mexe, coalesce(z.vars, '[]'::jsonb) vars, (a.ads + a.extra_ads) / a.rec t,
           z.m0 / nullif(z.r0, 0) mh, z.m1 / nullif(z.r1, 0) md, z.r1 / nullif(z.r0, 0) - 1 dp,
           case when z.m0 / nullif(z.r0, 0) < cfg.mc_alvo and z.cc > 0 then (cfg.mc_alvo * z.r0 - z.m0) / z.cc else 0 end cr
      from _a a left join z using (shop_id, item_id);

  tempos := tempos || round(extract(epoch from clock_timestamp() - t0) * 1000);
  delete from preco_meta_anuncio;
  insert into preco_meta_anuncio (shop_id, item_id, loja, nome, foto, grupo, motivo, onda, receita, pedidos, unidades, margem_rs, margem_sem_taxa, ads_rs, ads_extra_rs, ads_pct,
      margem_hoje, margem_depois, reajuste, tolerancia, custo_corte, imposto, ajuste, base_sku, base_nome, base_marca, base_custo, fabricado, vars)
  select y.shop_id, y.item_id, case when y.shop_id = 759046323 then 'Bumi' else 'Ottz' end, coalesce(y.nome, y.base_nome, y.item_id), y.foto, y.grupo,
         case when y.grupo = 'fora' then y.motivo end,
         case when y.grupo <> 'preco' then null when coalesce(y.tol, 0) < cfg.queda_tipica then 3
              when y.rec > cfg.peso_maior * sum(y.rec) filter (where y.grupo in ('ok','alvo','preco','custo')) over () then 2 else 1 end,
         round(y.rec, 2), y.ped, y.un, round(y.mc, 2), round(y.ma * 100, 2), round(y.ads + y.extra_ads, 2), round(y.extra_ads, 2), round(y.t * 100, 2),
         round(y.mh * 100, 2), round(y.md * 100, 2), round(y.dp * 100, 2), y.tol, round(y.cr * 100, 1), y.imp, round(y.ajuste, 4),
         y.base, y.base_nome, y.base_marca, coalesce(nullif(round(cmv_na_data(y.base, hoje), 2), 0), y.base_custo), coalesce(y.fab, false), y.vars
    from (select f.*, case when f.g <> 'manter' then f.g when not f.entra then 'fora' when f.ma >= cfg.mc_alvo then 'ok'
                           when f.mh >= cfg.mc_alvo - 0.0005 then 'alvo'
                           when f.ma >= 0.15 or f.md >= cfg.mc_alvo - 0.002 then case when f.mexe and f.dp >= 0.003 then 'preco' else 'alvo' end else 'custo' end grupo,
                 case when f.m0 - f.t * f.r0 > 0 and f.m1 - f.t * f.r1 > 0 then greatest(0, round(100 * (1 - (f.m0 - f.t * f.r0) / (f.m1 - f.t * f.r1)))) end tol
            from _f f) y;
  get diagnostics n = row_count;

  insert into preco_meta_dia (dia, shop_id, anuncios, receita, margem_rs, margem_sem_taxa_rs, ads_rs)
  select hoje, shop_id, count(*), sum(receita), sum(margem_rs), sum(margem_sem_taxa * receita / 100), sum(ads_rs)
    from preco_meta_anuncio where grupo in ('ok','alvo','preco','custo') group by shop_id
  on conflict (dia, shop_id) do update set anuncios = excluded.anuncios, receita = excluded.receita, margem_rs = excluded.margem_rs,
    margem_sem_taxa_rs = excluded.margem_sem_taxa_rs, ads_rs = excluded.ads_rs;
  return jsonb_build_object('ok', true, 'anuncios', n, 'tempos', tempos, 'ms', round(extract(epoch from clock_timestamp() - t0) * 1000));
end $f$;

-- ───────────────────────────── resultado dos aumentos: pedidos por dia contra anúncios parecidos que não mudaram
create or replace function public.precos_metas_medir() returns jsonb
language plpgsql security definer set search_path to 'public', 'extensions' as $f$
declare m record; r record; ontem date := (now() at time zone 'America/Sao_Paulo')::date - 1; fim date; k int; fator numeric; npar int; esperado numeric; queda numeric; v text; novos int := 0; feitos int := 0;
  v_chave text := 'sb_publishable_p9wUZdS4TdWF6cRgP8QwEA_Rh5jhqmA';
begin
  for m in select * from preco_medicao where estado = 'medindo' loop
    fim := least(ontem, m.medir_ate); k := fim - m.inicio;
    if k < 1 then continue; end if;
    select coalesce(sum(pedidos) filter (where data < m.inicio), 0) a, coalesce(sum(pedidos) filter (where data > m.inicio), 0) d,
           coalesce(sum(coalesce(margem, 0) - gasto) filter (where data < m.inicio), 0) ma, coalesce(sum(coalesce(margem, 0) - gasto) filter (where data > m.inicio), 0) md
      into r from ads_metrica_anuncio_dia
     where marketplace = 'shopee' and nivel = 'anuncio' and shop_id = m.shop_id and anuncio_id = m.item_id and data between m.inicio - 7 and fim;
    with p as (
      select shop_id, anuncio_id, coalesce(sum(pedidos) filter (where data < m.inicio), 0) a, coalesce(sum(pedidos) filter (where data > m.inicio), 0) d
        from ads_metrica_anuncio_dia where marketplace = 'shopee' and nivel = 'anuncio' and data between m.inicio - 7 and fim group by 1, 2),
    q as (
      select p.* from p
       where (p.shop_id, p.anuncio_id) <> (m.shop_id, m.item_id) and p.a between greatest(3, 0.4 * r.a) and greatest(8, 2.5 * r.a)
         and not exists (select 1 from preco_medicao z where z.shop_id = p.shop_id and z.item_id = p.anuncio_id and z.estado <> 'recusado' and z.inicio >= m.inicio - 7)
         and not exists (select 1 from (select s.preco, lag(s.preco) over (partition by s.variacao_id order by s.data) pa from ads_anuncio_snapshot s
                                         where s.marketplace = 'shopee' and s.shop_id = p.shop_id and s.anuncio_id = p.anuncio_id and s.data between m.inicio - 7 and fim) h
                          where h.pa > 0 and abs(h.preco / h.pa - 1) >= 0.03)
       order by abs(ln(p.a / greatest(r.a, 1)::numeric)) limit 10)
    select case when sum(a) > 0 then (sum(d) / k) / (sum(a) / 7.0) end, count(*) into fator, npar from q;
    fator := greatest(0.4, least(2.5, coalesce(fator, 1)));
    esperado := r.a / 7.0 * k * fator;
    queda := case when esperado > 0 then round(100 * (1 - r.d / esperado), 1) end;
    v := case when k < m.medir_ate - m.inicio then case when k >= 3 and esperado >= 15 and queda > 1.5 * coalesce(m.tolerancia, 0) then 'voltar' else 'medindo' end
              when esperado < 10 or queda is null then 'poucos'
              when queda <= 0.75 * coalesce(m.tolerancia, 0) then 'manter' when queda <= 1.1 * coalesce(m.tolerancia, 0) then 'limite' else 'voltar' end;
    if v = 'voltar' and m.veredito is distinct from 'voltar' then novos := novos + 1; end if;
    update preco_medicao set veredito = v, resultado_em = now(), resultado = jsonb_build_object('dias', k, 'queda', queda, 'pedidos', r.d, 'esperado', round(esperado, 1), 'antes7', r.a,
        'parecidos', npar, 'margem_dia_antes', round(r.ma / 7.0, 2), 'margem_dia_depois', round(r.md / k, 2),
        'mexeu_ads', exists (select 1 from ads_config_historico h join ads_config_atual ca on ca.mkt = h.mkt and ca.shop_id = h.shop_id and ca.campaign_id = h.campaign_id
                              where h.mkt = 'shopee' and h.campo in ('roas_target', 'budget', 'status') and ca.shop_id = m.shop_id and ca.item_id = m.item_id and (h.ate at time zone 'America/Sao_Paulo')::date between m.inicio and fim),
        'sem_estoque', exists (select 1 from ads_anuncio_snapshot s where s.marketplace = 'shopee' and s.shop_id = m.shop_id and s.anuncio_id = m.item_id and s.data between m.inicio + 1 and fim
                              and s.estoque <= 0 and s.variacao_id in (select coalesce(nullif(e ->> 'v', '0'), '') from jsonb_array_elements(m.mudancas) e)))
     where id = m.id;
    feitos := feitos + 1;
  end loop;
  if novos > 0 then
    perform net.http_post(url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/discord-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_chave, 'apikey', v_chave),
      body := jsonb_build_object('canal', 'atualizacoes', 'nivel', 'aviso', 'titulo', 'Preço: ' || novos || ' anúncio(s) perderam pedidos demais',
        'descricao', 'Veja em IA · Anúncios › Metas e preços › Em medição. Nada volta sozinho.'), timeout_milliseconds := 20000);
  end if;
  return jsonb_build_object('ok', true, 'medidos', feitos, 'novos_voltar', novos);
end $f$;

-- ───────────────────────────── leitura da tela
create or replace function public.precos_metas_painel() returns jsonb
language plpgsql stable security definer set search_path to 'public' as $f$
declare hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not (tem_modulo('ia') or tem_modulo('ads')) then raise exception 'sem permissão'; end if;
  return jsonb_build_object(
    'config', (select to_jsonb(c) - 'id' from preco_meta_config c where id = 1),
    'atualizado_em', (select max(atualizado_em) from preco_meta_anuncio),
    'resumo', (select jsonb_object_agg(q.g, q.j) from (
       select case when grouping(loja) = 1 then 'todas' else loja end g,
              jsonb_build_object('anuncios', count(*), 'receita', sum(receita), 'margem', round(100 * sum(margem_rs) / nullif(sum(receita), 0), 1),
                'margem_sem_taxa', round(sum(margem_sem_taxa * receita) / nullif(sum(receita), 0), 1), 'ads', round(100 * sum(ads_rs) / nullif(sum(receita), 0), 1),
                'ads_rs', sum(ads_rs), 'ads_extra_rs', sum(ads_extra_rs), 'sobra', round(sum(margem_rs) - sum(ads_rs), 0)) j
         from preco_meta_anuncio where grupo in ('ok','alvo','preco','custo') group by grouping sets ((loja), ())) q),
    'grupos', (select jsonb_object_agg(grupo, jsonb_build_object('n', n, 'receita', r)) from (select grupo, count(*) n, sum(receita) r from preco_meta_anuncio group by 1) g),
    -- ADS da loja que ainda não conseguimos ligar a um anúncio (30 dias)
    'ads_sem_anuncio', greatest(0, round(coalesce((select sum(gasto) from shopee_ads_diario where data between hoje - 30 and hoje - 1), 0)
         - coalesce((select sum(gasto) from shopee_ads_campanha where data between hoje - 30 and hoje - 1), 0)
         - coalesce((select sum(gasto) from shopee_ads_extra_diario where data between hoje - 30 and hoje - 1), 0), 0)),
    'linhas', (select coalesce(jsonb_agg(to_jsonb(a) - 'atualizado_em' - 'ads_extra_rs' - 'unidades' order by a.receita desc), '[]'::jsonb) from preco_meta_anuncio a where a.grupo in ('preco','custo','alvo')),
    'medicoes', (select coalesce(jsonb_agg(to_jsonb(m) order by m.estado in ('medindo','enviando') desc, m.criado_em desc), '[]'::jsonb)
                   from (select * from preco_medicao where estado in ('medindo','enviando') or criado_em > now() - interval '60 days' order by criado_em desc limit 300) m),
    'custos', (select coalesce(jsonb_object_agg(r.base_sku, to_jsonb(r) || jsonb_build_object('tarefa_status', t.status)), '{}'::jsonb) from custo_revisao r left join fulfillment_tarefas t on t.id = r.tarefa_id),
    'dias', (select coalesce(jsonb_agg(d order by d.dia), '[]'::jsonb) from (select dia, round(100 * sum(margem_rs) / nullif(sum(receita), 0), 1) margem, round(100 * sum(ads_rs) / nullif(sum(receita), 0), 1) ads
                 from preco_meta_dia where dia > hoje - 90 group by dia) d),
    'equipe', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nome', nome) order by ordem), '[]'::jsonb) from equipe_membros where ativo));
end $f$;

-- ───────────────────────────── ações da tela
-- abre a medição ANTES do envio (um anúncio só tem uma aberta); sem resposta da Shopee ela fica em "enviando"
create or replace function public.preco_medicao_abrir(p_shop bigint, p_item text, p_mudancas jsonb, p_reajuste numeric, p_tolerancia numeric, p_discount bigint) returns bigint
language plpgsql security definer set search_path to 'public' as $f$
declare v bigint; a preco_meta_anuncio;
begin
  if not (tem_modulo('ia') or tem_modulo('ads')) then raise exception 'sem permissão'; end if;
  if jsonb_typeof(p_mudancas) <> 'array' or jsonb_array_length(p_mudancas) = 0 then raise exception 'nenhum preço para mudar'; end if;
  select * into a from preco_meta_anuncio where shop_id = p_shop and item_id = p_item;
  if exists (select 1 from preco_medicao where shop_id = p_shop and item_id = p_item and estado in ('enviando','medindo')) then raise exception 'este anúncio já está em medição'; end if;
  insert into preco_medicao (shop_id, item_id, nome, foto, onda, mudancas, reajuste, tolerancia, discount_id, criado_por)
  values (p_shop, p_item, a.nome, a.foto, a.onda, p_mudancas, p_reajuste, p_tolerancia, p_discount, (select nome from perfis_usuario where user_id = auth.uid() limit 1)) returning id into v;
  return v;
end $f$;

create or replace function public.preco_medicao_enviada(p_id bigint, p_ok boolean, p_mudancas jsonb default null, p_erro text default null) returns void
language plpgsql security definer set search_path to 'public' as $f$
declare hoje date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if not (tem_modulo('ia') or tem_modulo('ads')) then raise exception 'sem permissão'; end if;
  update preco_medicao set estado = case when p_ok then 'medindo' else 'recusado' end, mudancas = coalesce(p_mudancas, mudancas), erro = left(p_erro, 600), inicio = hoje,
         medir_ate = hoje + (select dias_medicao from preco_meta_config where id = 1), veredito = case when p_ok then 'medindo' end
   where id = p_id and estado = 'enviando';
  if not found then raise exception 'medição não encontrada'; end if;
end $f$;

create or replace function public.preco_medicao_decidir(p_id bigint, p_acao text) returns void
language plpgsql security definer set search_path to 'public' as $f$
begin
  if not (tem_modulo('ia') or tem_modulo('ads')) then raise exception 'sem permissão'; end if;
  if p_acao = 'estender' then
    update preco_medicao set medir_ate = greatest(medir_ate, (now() at time zone 'America/Sao_Paulo')::date) + 7, veredito = 'medindo' where id = p_id and estado = 'medindo';
  elsif p_acao in ('manter', 'voltou', 'descartar') then
    update preco_medicao set estado = case p_acao when 'manter' then 'mantido' when 'voltou' then 'voltou' else 'recusado' end, decidido_em = now(),
           decidido_por = (select nome from perfis_usuario where user_id = auth.uid() limit 1)
     where id = p_id and estado in ('medindo', 'enviando');
  else raise exception 'ação inválida'; end if;
  if not found then raise exception 'medição não encontrada ou já encerrada'; end if;
end $f$;

create or replace function public.custo_revisao_salvar(p_sku text, p_decisao text, p_responsavel text, p_prazo date, p_obs text default null) returns jsonb
language plpgsql security definer set search_path to 'public' as $f$
declare m equipe_membros; q text; r custo_revisao; t uuid; v_nome text; v_n int; v_corte numeric; v_tit text;
begin
  if not (tem_modulo('ia') or tem_modulo('ads')) then raise exception 'sem permissão'; end if;
  select * into m from equipe_membros where id = p_responsavel and ativo;
  if not found then raise exception 'escolha o responsável'; end if;
  if p_prazo is null then raise exception 'informe o prazo'; end if;
  select nome into q from perfis_usuario where user_id = auth.uid() limit 1;
  select max(base_nome), count(*), round(sum(custo_corte * receita) / nullif(sum(receita), 0), 0) into v_nome, v_n, v_corte from preco_meta_anuncio where base_sku = p_sku and grupo = 'custo';
  if v_nome is null then raise exception 'produto fora da lista'; end if;
  v_tit := case p_decisao when 'reduzir_custo' then 'Baixar o custo: ' when 'rever_kit' then 'Rever o kit: ' when 'subir_preco' then 'Estudar aumento de preço: ' when 'tirar_catalogo' then 'Avaliar tirar do catálogo: ' end || v_nome;
  if v_tit is null then raise exception 'decisão inválida'; end if;
  select * into r from custo_revisao where base_sku = p_sku for update;
  if r.tarefa_id is not null then
    update fulfillment_tarefas set titulo = left(v_tit, 140), responsavel_id = m.id, responsavel = m.nome, prazo = p_prazo, atualizado_em = now() where id = r.tarefa_id and status <> 'feito' and arquivado_em is null returning id into t;
  end if;
  if t is null then
    insert into fulfillment_tarefas (tipo, titulo, descricao, status, responsavel_id, responsavel, prazo, criado_por)
    values ('outro', left(v_tit, 140), concat_ws(E'\n', 'SKU ' || p_sku || ' · ' || v_n || ' anúncio(s) da Shopee abaixo de 18% de margem.',
            'Para chegar a 18% sem mexer no preço, o custo precisa cair cerca de ' || v_corte || '%.', nullif(btrim(coalesce(p_obs, '')), ''), 'Origem: Metas e preços (Shopee).'),
            'a_fazer', m.id, m.nome, p_prazo, coalesce(q, 'Metas e preços')) returning id into t;
  end if;
  insert into custo_revisao (base_sku, decisao, responsavel_id, responsavel, prazo, obs, tarefa_id, por) values (p_sku, p_decisao, m.id, m.nome, p_prazo, nullif(btrim(coalesce(p_obs, '')), ''), t, q)
  on conflict (base_sku) do update set decisao = excluded.decisao, responsavel_id = excluded.responsavel_id, responsavel = excluded.responsavel, prazo = excluded.prazo, obs = excluded.obs, tarefa_id = excluded.tarefa_id, por = excluded.por, em = now();
  return jsonb_build_object('ok', true, 'tarefa_id', t);
end $f$;

-- permissões: rotinas só no servidor; tela só com login (a função confere o módulo)
do $do$ declare f text; begin
  foreach f in array array['precos_metas_calcular()','precos_metas_medir()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon, authenticated';
    execute 'grant execute on function public.' || f || ' to service_role';
  end loop;
  foreach f in array array['precos_metas_painel()','preco_medicao_abrir(bigint,text,jsonb,numeric,numeric,bigint)','preco_medicao_enviada(bigint,boolean,jsonb,text)','preco_medicao_decidir(bigint,text)','custo_revisao_salvar(text,text,text,date,text)'] loop
    execute 'revoke all on function public.' || f || ' from public, anon';
    execute 'grant execute on function public.' || f || ' to authenticated, service_role';
  end loop;
end $do$;

-- ───────────────────────────── ADS que faltava também em Anúncios no ar e Mudanças (anuncio_dia)
do $m$
declare d text := pg_get_functiondef('public.anuncio_dia(date,date)'::regprocedure); i int; j int; fim text := 'and d.data between p_de and p_ate'; b text;
begin
  if position('shopee_ads_extra_diario' in d) > 0 then return; end if;
  i := position('select ''shopee''::text, d.shop_id' in d);
  if i = 0 then raise exception 'anuncio_dia: trecho da Shopee não achado'; end if;
  j := i + position(fim in substr(d, i)) + length(fim) - 1;
  insert into public.debug_fulfillment (modulo, etapa, resultado) values ('metas-precos-ddl', 'anuncio_dia_antes', to_jsonb(d));
  b := $q$select 'shopee'::text, k.shop_id, k.item_id, k.data, sum(k.venda), sum(k.un), sum(k.gasto), sum(k.vads), sum(k.margem), sum(k.mpos)
    from (
      select d.shop_id, d.anuncio_id item_id, d.data, coalesce(d.venda_total, 0) venda, coalesce(d.unidades, 0) un, coalesce(d.gasto, 0) gasto, coalesce(d.vendas_ads, 0) vads, d.margem, d.margem_pos_ads mpos
        from public.ads_metrica_anuncio_dia d
       where d.marketplace = 'shopee' and d.nivel = 'anuncio' and d.data between p_de and p_ate
      union all
      -- GMV Max da loja e anúncio em grupo: não vêm nas campanhas por produto
      select x.shop_id, x.item_id::text, x.data, 0, 0, x.gasto, coalesce(x.gmv, 0), null, -x.gasto
        from public.shopee_ads_extra_diario x where x.data between p_de and p_ate and x.gasto > 0) k
   group by k.shop_id, k.item_id, k.data$q$;
  execute substr(d, 1, i - 1) || b || substr(d, j);
end $m$;

-- Crons (o arquivo é aplicado por uma rotina noturna, que agenda estes no fim):
--   shopee-ads-loja-ottz/svl  captura dos últimos 4 dias (edge fn shopee-ads-loja), 02h52 e 02h56 de Brasília
--   precos-metas-diario       07h37 de Brasília, depois das métricas (06h20) e do retrato de preços (07h30)
--
-- DESFAZER:
--   select cron.unschedule(jobname) from cron.job where jobname in ('shopee-ads-loja-ottz','shopee-ads-loja-svl','precos-metas-diario');
--   anuncio_dia: recriar com o texto em debug_fulfillment (modulo 'metas-precos-ddl', etapa 'anuncio_dia_antes')
--   drop function precos_metas_calcular(), precos_metas_medir(), precos_metas_painel(), preco_medicao_abrir(bigint,text,jsonb,numeric,numeric,bigint),
--     preco_medicao_enviada(bigint,boolean,jsonb,text), preco_medicao_decidir(bigint,text), custo_revisao_salvar(text,text,text,date,text);
--   drop table preco_meta_config, preco_meta_sku, preco_meta_anuncio, preco_meta_dia, preco_medicao, custo_revisao, shopee_ads_grupo, shopee_ads_extra_diario;
