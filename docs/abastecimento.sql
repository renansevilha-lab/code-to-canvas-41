-- Agente de Abastecimento (20/dez/2026, decisões do dono: prepara e espera o clique; curva pela receita de 90 dias;
-- estratégicos de partida = tudo o que fabricamos; mostra no sistema e manda dois PDFs por e-mail, Fulfillment e Compras).
--
-- Junta compras, produção e reposição do Full numa conta só, feita do fim para o começo:
--   venda por dia (todos os canais, kit aberto) x (cobertura da classe + prazo)  -  (galpão + Fulls + a caminho)  =  falta
-- O que falta de produto comprado vai para a fila Comprar (por fornecedor); o que falta de produto fabricado vai para a
-- fila Produzir (com farinha e embalagem conferidas); a fila Enviar ao Full é a view_reposicao_full com a classe e com
-- "o galpão cobre?".
--
-- Objetos: abast_config, abast_regra_classe, abast_estrategico, abast_classe, abast_relatorio_dia, abast_aviso,
--          abast_cobertura, abast_insumo_contagem, abast_definir_cobertura(), abast_contar_fabricado(), abast_contar_insumo(),
--          producao_estoque_acabado_base() (a conta do acabado sem a checagem de acesso; a de sempre virou só a porta),
--          abast_sku_norm(), abast_vendas_fisico(), abast_classificar(), abast_gerar(), abast_relatorio_atual(), abast_avisos().
-- Rotinas: abast-gerar-manha (08h02 BRT, classifica e gera) e abast-gerar-dia (11h08, 14h08, 17h08 BRT, só gera).
--
-- DESFAZER:
--   select cron.unschedule('abast-gerar-manha'); select cron.unschedule('abast-gerar-dia');
--   drop function if exists abast_avisos(boolean, boolean), abast_relatorio_atual(), abast_gerar(boolean), abast_classificar(), abast_vendas_fisico(date, date, date, date), abast_sku_norm(text);
--   drop table if exists abast_aviso, abast_relatorio_dia, abast_classe, abast_estrategico, abast_regra_classe, abast_config;

-- ───────────────────────────── tabelas ─────────────────────────────

create table if not exists public.abast_config (
  id int primary key default 1 check (id = 1),
  dias_curva int not null default 90,                 -- janela da curva A/B/C
  corte_a numeric not null default 0.80,              -- curva A = até 80% da receita
  corte_b numeric not null default 0.95,              -- curva B = até 95%
  estrela_min_valor numeric not null default 1500,    -- Estrela: vendeu pelo menos isto em 30 dias...
  estrela_crescimento numeric not null default 0.30,  -- ...e cresceu pelo menos isto sobre os 30 dias anteriores
  queda_pct numeric not null default 0.40,            -- Em queda: caiu pelo menos isto em 30 dias
  lead_time_padrao int not null default 15,           -- prazo do fornecedor sem cadastro
  prazo_producao_dias int not null default 5,         -- prazo para produzir e ter o saco pronto
  fabricados_estrategicos boolean not null default true,
  atualizado_em timestamptz not null default now()
);
insert into public.abast_config (id) values (1) on conflict do nothing;

create table if not exists public.abast_regra_classe (
  classe text primary key check (classe in ('A','B','C')),
  cobertura_galpao_dias int not null,   -- quanto guardar, fora o prazo do fornecedor
  cobertura_full_dias int not null,     -- referência para o Full (a conta do Full segue a view_reposicao_full)
  aviso text not null check (aviso in ('na_hora','diario','semanal')),
  contagem_dias int not null,           -- de quanto em quanto tempo contar
  excesso_dias int not null             -- acima disto vira excesso
);
insert into public.abast_regra_classe values
  ('A', 30, 30, 'na_hora', 7, 90),
  ('B', 30, 30, 'diario', 30, 120),
  ('C', 20, 30, 'semanal', 90, 120)
on conflict do nothing;

-- Marcação manual do dono. Sem linha = vale a regra (fabricado é estratégico). estrategico = false tira um fabricado.
create table if not exists public.abast_estrategico (
  sku text primary key,
  estrategico boolean not null default true,
  motivo text,
  por text,
  em timestamptz not null default now()
);

-- Classificação do dia. escopo = 'empresa' (produto físico, kit aberto) ou o shop_id da conta do Full (SKU do anúncio).
create table if not exists public.abast_classe (
  escopo text not null,
  sku text not null,
  curva text not null check (curva in ('A','B','C')),
  estrela boolean not null default false,
  estrategico boolean not null default false,
  queda boolean not null default false,
  novo boolean not null default false,
  v90 numeric not null default 0, v90ant numeric not null default 0,
  v30 numeric not null default 0, v30ant numeric not null default 0,
  q90 numeric not null default 0, q30 numeric not null default 0, q14 numeric not null default 0,
  pct numeric not null default 0,
  posicao int,
  atualizado_em timestamptz not null default now(),
  primary key (escopo, sku)
);

create table if not exists public.abast_relatorio_dia (
  dia date primary key,
  gerado_em timestamptz not null default now(),
  payload jsonb not null
);

create table if not exists public.abast_aviso (
  chave text primary key,
  tipo text not null,
  canal text not null,
  texto text not null,
  primeiro_em timestamptz not null default now(),
  ultimo_em timestamptz not null default now(),
  avisado_em timestamptz,
  aberto boolean not null default true
);

-- Quantos dias de estoque queremos de um produto (tipo 'produto', chave = SKU) ou de uma matéria-prima (tipo 'insumo',
-- chave = id do insumo). Sem linha = o padrão: a regra da classe para produto, 30 dias para matéria-prima.
create table if not exists public.abast_cobertura (
  tipo text not null check (tipo in ('produto', 'insumo')),
  chave text not null,
  dias int not null check (dias between 1 and 365),
  por text,
  em timestamptz not null default now(),
  primary key (tipo, chave)
);

-- Contagem da matéria-prima feita na tela do Abastecimento. O saldo passa a ser: contado + entradas registradas depois
-- - consumo dos lotes depois. Sem contagem, vale o saldo registrado na Produção (entradas - consumo).
create table if not exists public.abast_insumo_contagem (
  id bigserial primary key,
  insumo_id bigint not null,
  qtd numeric not null check (qtd >= 0),
  em timestamptz not null default now(),
  por text
);
create index if not exists abast_insumo_contagem_insumo on public.abast_insumo_contagem (insumo_id, em desc);

alter table public.abast_cobertura enable row level security;
alter table public.abast_insumo_contagem enable row level security;
alter table public.abast_config enable row level security;
alter table public.abast_regra_classe enable row level security;
alter table public.abast_estrategico enable row level security;
alter table public.abast_classe enable row level security;
alter table public.abast_relatorio_dia enable row level security;
alter table public.abast_aviso enable row level security;

do $p$
declare t text;
begin
  foreach t in array array['abast_config','abast_regra_classe','abast_estrategico','abast_classe','abast_relatorio_dia','abast_aviso','abast_cobertura','abast_insumo_contagem'] loop
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists abast_ler on public.%I', t);
    execute format('create policy abast_ler on public.%I for select to authenticated using ((select tem_modulo(''galpao'')) or (select tem_modulo(''financeiro'')))', t);
  end loop;
  foreach t in array array['abast_config','abast_regra_classe','abast_estrategico'] loop
    execute format('grant insert, update, delete on public.%I to authenticated', t);
    execute format('drop policy if exists abast_editar on public.%I', t);
    execute format('create policy abast_editar on public.%I for all to authenticated using ((select tem_modulo(''todos''))) with check ((select tem_modulo(''todos'')))', t);
  end loop;
end $p$;

-- ───────────────────────────── SKU da Amazon → nosso produto ─────────────────────────────
-- As vendas por produto contam 15742_FBA, FBA-15825 etc. como produtos à parte. Aqui voltam para o produto certo.
create or replace function public.abast_sku_norm(p text) returns text
language sql stable set search_path = public as $fn$
  select coalesce(
    (select max(m.sku_correto) from sku_mapeamento m where m.sku_origem = p),
    case when exists (select 1 from produtos pr where pr.sku = regexp_replace(p, '(_FBAA?|_FBM|-FBA| - HJ)$|^FBA-', ''))
         then regexp_replace(p, '(_FBAA?|_FBM|-FBA| - HJ)$|^FBA-', '') else p end)
$fn$;

-- Vendas por produto físico: soma o SKU da Amazon ao produto certo e, se esse produto é um kit que as vendas não
-- abriram (o fardo fechado FBA-15825, por exemplo), abre nos componentes (receita pelo peso do custo).
create or replace function public.abast_vendas_fisico(p_de date, p_ate date, p_ant_de date, p_ant_ate date)
returns table (sku text, valor_atual numeric, valor_anterior numeric, qtd_atual numeric)
language sql stable set search_path = public as $fn$
  with v as (
    select abast_sku_norm(s.sku) sku, sum(s.valor_atual) va, sum(s.valor_anterior) vp, sum(s.qtd_atual) qa
    from vendas_por_sku(p_de, p_ate, null, p_ant_de, p_ant_ate) s group by 1),
  k as (
    select kk.sku_kit, kk.sku_componente, kk.quantidade,
      case when sum(kk.quantidade * coalesce(pc.custo, 0)) over (partition by kk.sku_kit) > 0
           then kk.quantidade * coalesce(pc.custo, 0) / sum(kk.quantidade * coalesce(pc.custo, 0)) over (partition by kk.sku_kit)
           else kk.quantidade / sum(kk.quantidade) over (partition by kk.sku_kit) end peso
    from produto_kits kk left join produtos pc on pc.sku = kk.sku_componente)
  select coalesce(k.sku_componente, v.sku), sum(v.va * coalesce(k.peso, 1)), sum(v.vp * coalesce(k.peso, 1)), sum(v.qa * coalesce(k.quantidade, 1))
  from v left join k on k.sku_kit = v.sku
  group by 1
$fn$;

-- ───────────────────────────── classificação (1x por dia) ─────────────────────────────
create or replace function public.abast_classificar() returns jsonb
language plpgsql security definer set search_path = public as $fn$
declare
  cfg public.abast_config;
  fim date := (now() at time zone 'America/Sao_Paulo')::date - 1;
  d int;
begin
  select * into cfg from abast_config where id = 1;
  d := cfg.dias_curva;

  delete from abast_classe where escopo = 'empresa';
  insert into abast_classe (escopo, sku, curva, estrela, estrategico, queda, novo, v90, v90ant, v30, v30ant, q90, q30, q14, pct, posicao)
  with v90 as (
    select sku, sum(valor_atual) v90, sum(valor_anterior) v90ant, sum(qtd_atual) q90
    from abast_vendas_fisico(fim - (d - 1), fim, fim - (2 * d - 1), fim - d) group by 1),
  v30 as (
    select sku, sum(valor_atual) v30, sum(valor_anterior) v30ant, sum(qtd_atual) q30
    from abast_vendas_fisico(fim - 29, fim, fim - 59, fim - 30) group by 1),
  v14 as (
    select sku, sum(qtd_atual) q14
    from abast_vendas_fisico(fim - 13, fim, fim - 27, fim - 14) group by 1),
  est as (
    select p.sku from producao_parametros p
     where p.ativo and cfg.fabricados_estrategicos
       and not exists (select 1 from abast_estrategico e where e.sku = p.sku and not e.estrategico)
    union
    select e.sku from abast_estrategico e where e.estrategico),
  u as (select sku from v90 where v90 > 0 union select sku from est),
  j as (
    select u.sku, coalesce(v90.v90, 0) v90, coalesce(v90.v90ant, 0) v90ant, coalesce(v90.q90, 0) q90,
           coalesce(v30.v30, 0) v30, coalesce(v30.v30ant, 0) v30ant, coalesce(v30.q30, 0) q30, coalesce(v14.q14, 0) q14,
           exists (select 1 from est where est.sku = u.sku) estrategico
    from u left join v90 using (sku) left join v30 using (sku) left join v14 using (sku)
    where exists (select 1 from produtos pr where pr.sku = u.sku)),
  k as (
    select j.*, sum(v90) over (order by v90 desc, sku) acum, sum(v90) over () tot,
           row_number() over (order by v90 desc, sku) pos
    from j)
  select 'empresa', sku,
    case when tot > 0 and v90 > 0 and (acum - v90) / tot < cfg.corte_a then 'A'
         when tot > 0 and v90 > 0 and (acum - v90) / tot < cfg.corte_b then 'B' else 'C' end,
    (v30 >= cfg.estrela_min_valor and v30 >= (1 + cfg.estrela_crescimento) * v30ant),
    estrategico,
    (v30ant >= cfg.estrela_min_valor and v30 <= (1 - cfg.queda_pct) * v30ant),
    (v90 > 0 and v90ant = 0),
    v90, v90ant, v30, v30ant, q90, q30, q14,
    case when tot > 0 then round(100 * v90 / tot, 2) else 0 end, pos
  from k;

  -- por conta do Full: venda que saiu do CD em 30 dias; os selos vêm do produto físico
  delete from abast_classe where escopo <> 'empresa';
  insert into abast_classe (escopo, sku, curva, estrela, estrategico, queda, novo, v30, q30, pct, posicao)
  with m as (
    select shop_id::text escopo, sku, venda_full v, coalesce(un_full, 0) q
    from mv_reposicao_margem_30d where coalesce(venda_full, 0) > 0),
  k as (
    select m.*, sum(v) over (partition by escopo order by v desc, sku) acum, sum(v) over (partition by escopo) tot,
           row_number() over (partition by escopo order by v desc, sku) pos
    from m),
  b as (
    select k.escopo, k.sku,
           bool_or(coalesce(e.estrela, false)) estrela, bool_or(coalesce(e.estrategico, false)) estrategico,
           bool_or(coalesce(e.queda, false)) queda, bool_or(coalesce(e.novo, false)) novo
    from k
    left join lateral (
      select kk.sku_componente s from produto_kits kk where kk.sku_kit = k.sku
      union all
      select k.sku where not exists (select 1 from produto_kits kk where kk.sku_kit = k.sku)) x on true
    left join abast_classe e on e.escopo = 'empresa' and e.sku = x.s
    group by 1, 2)
  select k.escopo, k.sku,
    case when (k.acum - k.v) / k.tot < cfg.corte_a then 'A' when (k.acum - k.v) / k.tot < cfg.corte_b then 'B' else 'C' end,
    b.estrela, b.estrategico, b.queda, b.novo, k.v, k.q, round(100 * k.v / k.tot, 2), k.pos
  from k join b using (escopo, sku);

  return jsonb_build_object(
    'ate', fim,
    'empresa', (select jsonb_object_agg(curva, n) from (select curva, count(*) n from abast_classe where escopo = 'empresa' group by 1) s),
    'full_contas', (select count(distinct escopo) from abast_classe where escopo <> 'empresa'));
end $fn$;

-- ───────────────────────────── a conta única (várias vezes por dia) ─────────────────────────────
create or replace function public.abast_gerar(p_classificar boolean default false) returns jsonb
language plpgsql security definer set search_path = public set statement_timeout = '60s' as $fn$
declare
  cfg public.abast_config;
  hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_comprar jsonb; v_produzir jsonb; v_full jsonb; v_contar jsonb; v_excesso jsonb; v_classes jsonb; v_envios jsonb;
  v_produtos jsonb; v_contas jsonb; v_materia jsonb; v_mp_ordens jsonb; v jsonb;
begin
  if auth.uid() is not null and not (tem_modulo('galpao') or tem_modulo('financeiro')) then
    raise exception 'sem acesso ao abastecimento';
  end if;
  select * into cfg from abast_config where id = 1;
  if p_classificar or not exists (select 1 from abast_classe where escopo = 'empresa' and atualizado_em > now() - interval '20 hours') then
    perform abast_classificar();
  end if;

  -- base por produto físico
  drop table if exists _abb;
  create temp table _abb on commit drop as
  with ful as (
    select coalesce(k.sku_componente, ef.sku) sku,
           sum((coalesce(ef.sellable, 0) + coalesce(ef.reserved, 0) + coalesce(ef.in_transit, 0)) * coalesce(k.quantidade, 1)) un
    from estoque_fulfillment ef left join produto_kits k on k.sku_kit = ef.sku
    group by 1),
  op as (select sku, sum(greatest(falta, 0)) falta from view_producao_op where status = 'aberta' group by 1),
  x as (
    select c.sku, p.nome, c.curva, c.estrela, c.estrategico, c.queda, c.novo, c.v90, c.v30, c.v30ant, c.q90, c.q30, c.q14, c.pct, c.posicao,
      (pp.sku is not null) fabricado,
      cf.fornecedor, coalesce(cf.apelido, cf.fornecedor) forn,
      case when pp.sku is not null then cfg.prazo_producao_dias else coalesce(cf.lead_time_dias, cfg.lead_time_padrao) end prazo,
      greatest(coalesce(cf.multiplo_compra, 1), 1) multiplo,
      case when pp.sku is not null then coalesce(op.falta, 0) else coalesce(cf.oc_aguardando, 0) end a_caminho,
      coalesce(cf.oc_orcamento, 0) em_rascunho,
      coalesce(ful.un, 0) fulls,
      sf.saldo, sf.reservado, sf.disponivel, coalesce(sf.confiavel, false) confiavel, sf.fonte, sf.motivo saldo_motivo,
      coalesce(p.custo, 0) custo,
      coalesce(cs.dias, rg.cobertura_galpao_dias) cobertura_galpao_dias, (cs.dias is not null) cobertura_propria,
      rg.excesso_dias, rg.aviso, rg.contagem_dias
    from abast_classe c
    join produtos p on p.sku = c.sku
    join abast_regra_classe rg on rg.classe = c.curva
    left join producao_parametros pp on pp.sku = c.sku and pp.ativo
    left join view_cobertura_fornecedor cf on cf.sku = c.sku
    left join ful on ful.sku = c.sku
    left join op on op.sku = c.sku
    left join operacao_saldo_fisico() sf on sf.sku = c.sku
    left join abast_cobertura cs on cs.tipo = 'produto' and cs.chave = c.sku
    where c.escopo = 'empresa'),
  y as (
    select x.*,
      -- fabricado sem contagem: o saldo do Tiny não vale, a conta supõe galpão zerado e a tela manda contar
      case when x.fonte = 'producao' and not x.confiavel then 0 else greatest(coalesce(x.disponivel, 0), 0) end galpao,
      case when x.estrela then greatest(x.q30 / 30.0, x.q14 / 14.0)                                   -- em alta: ritmo dos últimos 14 dias
           when coalesce(x.disponivel, 0) <= 0 then greatest(x.q30 / 30.0, x.q90 / cfg.dias_curva::numeric) -- em falta: a venda recente está deprimida
           else x.q30 / 30.0 end venda_dia
    from x),
  z as (
    select y.*, (y.galpao + y.fulls + y.a_caminho) tem,
      (y.cobertura_galpao_dias + y.prazo) alvo_dias,
      greatest(ceil(y.venda_dia * (y.cobertura_galpao_dias + y.prazo) - (y.galpao + y.fulls + y.a_caminho)), 0) falta
    from y)
  select z.*,
    case when z.venda_dia > 0 then round(z.tem / z.venda_dia) end cobertura_dias,
    (ceil(z.falta / z.multiplo) * z.multiplo) sugestao,
    case when z.venda_dia <= 0 then 'sem_venda'
         when z.tem / z.venda_dia < z.prazo then 'agora'
         when z.tem / z.venda_dia < z.prazo + 7 then 'semana'
         when z.falta > 0 then 'programar' else 'ok' end urgencia
  from z;

  -- fila Comprar, por fornecedor. Curva C só entra junto de fornecedor que já tem item A ou B para pedir.
  select coalesce(jsonb_agg(to_jsonb(f) - 'ordem' - 'fornecedor_tiny' order by f.ordem, f.valor desc), '[]') into v_comprar
  from (
    select g.forn fornecedor, g.fornecedor_tiny, g.prazo, g.itens_n, g.itens_destaque, g.unidades, round(g.valor, 2) valor, g.urgencia,
      case g.urgencia when 'agora' then 0 when 'semana' then 1 else 2 end ordem,
      (select coalesce(jsonb_agg(jsonb_build_object('numero', o.numero, 'situacao', o.kanban_status, 'previsto', o.data_prevista) order by o.kanban_status, o.data_prevista), '[]')
         from compras_ordens o
        where o.arquivada_em is null and o.kanban_status in ('orcamento', 'aguardando')
          and lower(btrim(o.fornecedor_nome)) = lower(btrim(g.fornecedor_tiny))) ordens,
      g.itens
    from (
      select coalesce(b.forn, 'Sem fornecedor no cadastro') forn, max(b.fornecedor) fornecedor_tiny, max(b.prazo) prazo,
        count(*) itens_n, sum(b.sugestao) unidades, sum(b.sugestao * b.custo) valor,
        coalesce((array_agg(b.urgencia order by case b.urgencia when 'agora' then 0 when 'semana' then 1 else 2 end)
                  filter (where b.curva in ('A', 'B') or b.estrela or b.estrategico))[1], 'programar') urgencia,
        count(*) filter (where b.curva in ('A', 'B') or b.estrela or b.estrategico) itens_destaque,
        jsonb_agg(jsonb_build_object(
          'sku', b.sku, 'nome', b.nome, 'curva', b.curva, 'estrela', b.estrela, 'estrategico', b.estrategico, 'queda', b.queda,
          'venda_dia', round(b.venda_dia, 1), 'galpao', b.galpao, 'confiavel', b.confiavel, 'saldo_motivo', b.saldo_motivo,
          'fulls', b.fulls, 'a_caminho', b.a_caminho, 'em_rascunho', b.em_rascunho, 'cobertura_dias', b.cobertura_dias,
          'alvo_dias', b.alvo_dias, 'queremos_dias', b.cobertura_galpao_dias, 'queremos_proprio', b.cobertura_propria, 'falta', b.falta, 'sugestao', b.sugestao, 'multiplo', b.multiplo, 'custo', b.custo,
          'valor', round(b.sugestao * b.custo, 2), 'urgencia', b.urgencia)
          order by case when b.curva = 'A' or b.estrela or b.estrategico then 0 when b.curva = 'B' then 1 else 2 end, b.v90 desc) itens
      from _abb b
      where not b.fabricado and b.falta > 0
        and (b.curva in ('A', 'B') or b.estrela or b.estrategico
             or exists (select 1 from _abb b2 where not b2.fabricado and b2.falta > 0 and b2.curva in ('A', 'B')
                          and coalesce(b2.forn, '') = coalesce(b.forn, '')))
      group by 1) g) f;

  -- matéria-prima: saldo (contado na tela, ou o registrado na Produção) e quanto cada saco usa
  drop table if exists _abi;
  create temp table _abi on commit drop as
  select e.insumo_id,
    case when c.id is not null then
      c.qtd + coalesce((select sum(pe.quantidade) from producao_entrada pe where pe.insumo_id = e.insumo_id and pe.criado_em > c.em), 0)
            - coalesce((select sum(pc.quantidade) from producao_consumo pc where pc.insumo_id = e.insumo_id and pc.em > c.em), 0)
    else e.saldo end saldo,
    case when c.id is not null then 'contagem' else 'registro' end origem, c.em contado_em, c.por contado_por
  from view_producao_estoque e
  left join lateral (select k.* from abast_insumo_contagem k where k.insumo_id = e.insumo_id order by k.em desc, k.id desc limit 1) c on true;

  drop table if exists _abu;
  create temp table _abu on commit drop as
  select pp.sku, pp.farinha_id insumo_id, coalesce(fi.farinha_kg, pp.consumo_padrao_kg) * (1 - coalesce(pp.farinha2_pct, 0) / 100.0) por_saco
    from producao_parametros pp left join view_producao_ficha fi on fi.sku = pp.sku where pp.ativo and pp.farinha_id is not null
  union all
  select pp.sku, pp.farinha2_id, coalesce(fi.farinha_kg, pp.consumo_padrao_kg) * pp.farinha2_pct / 100.0
    from producao_parametros pp left join view_producao_ficha fi on fi.sku = pp.sku where pp.ativo and pp.farinha2_id is not null
  union all
  select pp.sku, pp.embalagem_padrao_id, 1 from producao_parametros pp where pp.ativo and pp.embalagem_padrao_id is not null
  union all
  select pp.sku, i.etiqueta_id, 1 from producao_parametros pp join producao_insumo i on i.id = pp.embalagem_padrao_id
   where pp.ativo and i.precisa_etiqueta and i.etiqueta_id is not null;

  -- fila Produzir: o que fabricamos, com farinha e embalagem para a quantidade sugerida
  select coalesce(jsonb_agg(to_jsonb(f) order by case f.urgencia when 'agora' then 0 when 'semana' then 1 when 'programar' then 2 else 3 end, f.v90 desc), '[]') into v_produzir
  from (
    select b.sku, b.nome, b.curva, b.estrela, b.estrategico, b.queda, b.v90,
      round(b.venda_dia, 1) venda_dia, b.galpao, b.confiavel, b.saldo_motivo, b.fonte, b.fulls, b.a_caminho ordem_aberta,
      b.cobertura_dias, b.alvo_dias, b.cobertura_galpao_dias queremos_dias, b.cobertura_propria queremos_proprio, b.falta, b.sugestao sacos, b.urgencia,
      fi.farinha, round(coalesce(ef.saldo, 0)) farinha_saldo_kg,
      round(b.sugestao * coalesce(fi.farinha_kg, pp.consumo_padrao_kg) * (1 - coalesce(pp.farinha2_pct, 0) / 100.0)) farinha_precisa_kg,
      (coalesce(ef.saldo, 0) >= b.sugestao * coalesce(fi.farinha_kg, pp.consumo_padrao_kg) * (1 - coalesce(pp.farinha2_pct, 0) / 100.0)) farinha_ok,
      fi.farinha2, case when pp.farinha2_id is not null then round(coalesce(ef2.saldo, 0)) end farinha2_saldo_kg,
      fi.embalagem, round(coalesce(ee.saldo, 0)) embalagem_saldo, (coalesce(ee.saldo, 0) >= b.sugestao) embalagem_ok
    from _abb b
    join producao_parametros pp on pp.sku = b.sku and pp.ativo
    left join view_producao_ficha fi on fi.sku = b.sku
    left join _abi ef on ef.insumo_id = pp.farinha_id
    left join _abi ef2 on ef2.insumo_id = pp.farinha2_id
    left join _abi ee on ee.insumo_id = pp.embalagem_padrao_id
    where b.fabricado and b.q90 > 0 and (b.falta > 0 or not b.confiavel)) f;

  -- aba Matéria-prima: saldo, uso por dia (venda dos produtos que usam), quanto dura e quanto falta comprar
  select coalesce(jsonb_agg(to_jsonb(f) - 'ordem' order by f.ordem, f.nome), '[]') into v_materia
  from (
    select i.id insumo_id, i.nome, i.tipo, i.unidade, round(a.saldo, 1) saldo, a.origem saldo_origem, a.contado_em, a.contado_por,
      round(coalesce(u.uso_dia, 0), 1) uso_dia,
      case when u.uso_dia > 0 then round(greatest(a.saldo, 0) / u.uso_dia) end dura_dias,
      coalesce(cs.dias, 30) queremos_dias, (cs.dias is not null) queremos_proprio, cfg.lead_time_padrao prazo,
      greatest(ceil(coalesce(u.uso_dia, 0) * (coalesce(cs.dias, 30) + cfg.lead_time_padrao) - greatest(a.saldo, 0)), 0) falta,
      case when coalesce(u.uso_dia, 0) <= 0 then 'sem_venda'
           when greatest(a.saldo, 0) / u.uso_dia < cfg.lead_time_padrao then 'agora'
           when greatest(a.saldo, 0) / u.uso_dia < cfg.lead_time_padrao + 7 then 'semana'
           when u.uso_dia * (coalesce(cs.dias, 30) + cfg.lead_time_padrao) > greatest(a.saldo, 0) then 'programar'
           else 'ok' end urgencia,
      coalesce(u.produtos, '[]'::jsonb) produtos,
      case when coalesce(u.uso_dia, 0) <= 0 then 9 when greatest(a.saldo, 0) / u.uso_dia < cfg.lead_time_padrao then 0
           when greatest(a.saldo, 0) / u.uso_dia < cfg.lead_time_padrao + 7 then 1 else 2 end ordem
    from producao_insumo i
    join _abi a on a.insumo_id = i.id
    left join (
      select uu.insumo_id, sum(b.venda_dia * uu.por_saco) uso_dia,
        jsonb_agg(jsonb_build_object('sku', b.sku, 'nome', b.nome, 'por_dia', round(b.venda_dia * uu.por_saco, 1)) order by b.venda_dia * uu.por_saco desc) produtos
      from _abu uu join _abb b on b.sku = uu.sku where b.venda_dia > 0 group by 1) u on u.insumo_id = i.id
    left join abast_cobertura cs on cs.tipo = 'insumo' and cs.chave = i.id::text
    where i.ativo and i.tipo <> 'produto') f;

  select coalesce(jsonb_agg(jsonb_build_object('numero', o.numero, 'fornecedor', o.fornecedor_nome, 'situacao', o.kanban_status, 'previsto', o.data_prevista) order by o.data_prevista), '[]') into v_mp_ordens
  from compras_ordens o
  where o.arquivada_em is null and o.kanban_status in ('orcamento', 'aguardando') and (o.numero like 'SUG-MP%' or o.categoria ilike '%mat%ria%prima%');

  -- fila Enviar ao Full: a reposição de hoje com a classe da conta e se o galpão cobre
  select coalesce(jsonb_agg(to_jsonb(f) order by f.mk, f.empresa, f.curva, f.venda_full desc nulls last), '[]') into v_full
  from (
    with r as (
      select r.*, m.mc_pct_full, m.mc_pct_fora, m.venda_full
      from view_reposicao_full r
      left join mv_reposicao_margem_30d m on m.shop_id = r.shop_id and m.sku = r.sku
      where coalesce(r.necessidade, 0) > 0 or (coalesce(r.und_dia, 0) > 0 and coalesce(r.estoque_full, 0) = 0)),
    bs as (
      select r.shop_id, r.sku,
        bool_or(coalesce(b.fabricado, false)) fabricado, max(b.forn) forn,
        bool_or(b.fonte = 'producao' and not b.confiavel) sem_contagem,
        bool_or(coalesce(b.estrela, false)) estrela, bool_or(coalesce(b.estrategico, false)) estrategico
      from r
      left join lateral (
        select kk.sku_componente s from produto_kits kk where kk.sku_kit = r.sku
        union all
        select r.sku where not exists (select 1 from produto_kits kk where kk.sku_kit = r.sku)) x on true
      left join _abb b on b.sku = x.s
      group by 1, 2)
    select r.marketplace mk, r.empresa, r.shop_id::text shop_id, r.sku, r.produto, r.eh_kit,
      coalesce(fc.curva, 'C') curva, bs.estrela, bs.estrategico,
      round(r.und_dia, 1) und_dia, r.unidades_30d u30, coalesce(r.estoque_full, 0) estoque_full, coalesce(r.em_transito, 0) em_transito,
      coalesce(r.em_envio_aberto, 0) envio_aberto, round(r.cobertura_atual_dias) cobertura_dias, r.cobertura_alvo_dias alvo_dias,
      coalesce(r.prazo_envio_dias, 0) prazo_envio_dias, round(coalesce(r.necessidade, 0)) necessidade, round(coalesce(r.sugestao_envio, 0)) sugestao,
      round(coalesce(r.estoque_empresa, 0)) galpao, round(r.venda_full) venda_full,
      round(100 * r.mc_pct_full, 1) mc_full, round(100 * r.mc_pct_fora, 1) mc_fora,
      (coalesce(fc.curva, 'C') = 'C' and not bs.estrela and not bs.estrategico and r.mc_pct_full is not null and r.mc_pct_fora is not null and r.mc_pct_full < r.mc_pct_fora) nao_repor,
      case when bs.fabricado then 'produzir' else 'comprar' end origem, bs.forn fornecedor,
      case when coalesce(r.necessidade, 0) <= 0 then 'ok'
           when bs.sem_contagem then 'sem_contagem'
           when coalesce(r.sugestao_envio, 0) >= coalesce(r.necessidade, 0) then 'sim'
           when coalesce(r.sugestao_envio, 0) > 0 then 'parcial'
           else 'nao' end cobre
    from r
    join bs on bs.shop_id = r.shop_id and bs.sku = r.sku
    left join abast_classe fc on fc.escopo = r.shop_id::text and fc.sku = r.sku) f;

  select coalesce(jsonb_agg(to_jsonb(f) order by f.criado_em desc), '[]') into v_envios
  from (select marketplace mk, coalesce(empresa, 'ACZ Pet') empresa, numero, status, total_unidades, data_envio_agendada, criado_em
          from fulfillment_envios where status <> 'enviado' and arquivado_em is null order by criado_em desc limit 20) f;

  -- saldo em que não dá para confiar (curva A, Estrela ou Estratégico primeiro)
  select coalesce(jsonb_agg(to_jsonb(f) order by f.ordem, f.v90 desc), '[]') into v_contar
  from (
    select b.sku, b.nome, b.curva, b.estrela, b.estrategico, b.v90, b.fonte, round(coalesce(b.disponivel, 0)) saldo_sistema, b.saldo_motivo motivo,
      case when b.fabricado then 'produzir' else 'comprar' end fila, b.contagem_dias,
      case when b.curva = 'A' or b.estrela or b.estrategico then 0 when b.curva = 'B' then 1 else 2 end ordem
    from _abb b
    where not b.confiavel and b.q30 > 0 and (b.curva in ('A', 'B') or b.estrela or b.estrategico)) f;

  -- excesso no galpão, pela regra da classe (produto novo fica de fora)
  select coalesce(jsonb_agg(to_jsonb(f) order by f.valor_parado desc), '[]') into v_excesso
  from (
    select b.sku, b.nome, b.curva, b.galpao, round(b.venda_dia, 1) venda_dia, round(b.galpao / b.venda_dia) dias, b.excesso_dias,
      round((b.galpao - b.venda_dia * b.excesso_dias) * b.custo) valor_parado
    from _abb b
    where b.confiavel and b.venda_dia > 0 and not b.novo and not b.estrategico
      and b.galpao / b.venda_dia > b.excesso_dias and (b.galpao - b.venda_dia * b.excesso_dias) * b.custo >= 300
    order by 8 desc limit 20) f;

  -- classificação para a tela
  select coalesce(jsonb_agg(to_jsonb(f) order by f.posicao), '[]') into v_produtos
  from (
    select b.sku, b.nome, b.curva, b.estrela, b.estrategico, b.queda, b.novo, round(b.v90) v90, b.pct, round(b.v30) v30, round(b.v30ant) v30ant, b.posicao,
      case when b.fabricado then 'produzir' else 'comprar' end fila, b.forn fornecedor,
      b.galpao, b.confiavel, b.cobertura_dias, b.urgencia
    from _abb b where b.curva in ('A', 'B') or b.estrela or b.estrategico or b.queda) f;

  select jsonb_build_object(
    'curvas', (select jsonb_agg(to_jsonb(s) order by s.curva) from (
        select curva, count(*) n, round(sum(v90)) receita, round(sum(pct), 1) pct,
               count(*) filter (where estrela) estrelas, count(*) filter (where estrategico) estrategicos, count(*) filter (where queda) em_queda
        from abast_classe where escopo = 'empresa' group by 1) s),
    'atualizado_em', (select max(atualizado_em) from abast_classe where escopo = 'empresa'),
    'produtos', v_produtos) into v_classes;

  select coalesce(jsonb_agg(to_jsonb(s) order by s.venda desc), '[]') into v_contas
  from (
    select x->>'mk' mk, x->>'empresa' empresa, count(*) linhas,
      count(*) filter (where x->>'curva' = 'A') curva_a,
      count(*) filter (where x->>'curva' = 'A' and (x->>'estoque_full')::numeric = 0 and (x->>'und_dia')::numeric > 0) a_zerado,
      count(*) filter (where (x->>'sugestao')::numeric > 0) com_envio, sum((x->>'sugestao')::numeric) unidades,
      count(*) filter (where x->>'cobre' in ('nao', 'parcial')) galpao_nao_cobre,
      coalesce(sum((x->>'venda_full')::numeric), 0) venda
    from jsonb_array_elements(v_full) x group by 1, 2) s;

  v := jsonb_build_object(
    'versao', 1,
    'dia', hoje,
    'gerado_em', now(),
    'resumo', jsonb_build_object(
      'curva_a', (select count(*) from _abb where curva = 'A'),
      'a_em_falta', (select count(*) from _abb where curva = 'A' and urgencia = 'agora'),
      'destaque_em_falta', (select count(*) from _abb where (curva = 'A' or estrela or estrategico) and urgencia = 'agora'),
      'fornecedores_agora', (select count(*) from jsonb_array_elements(v_comprar) x where x->>'urgencia' = 'agora'),
      'comprar_valor', (select coalesce(sum((x->>'valor')::numeric), 0) from jsonb_array_elements(v_comprar) x),
      'produzir_sacos', (select coalesce(sum((x->>'sacos')::numeric), 0) from jsonb_array_elements(v_produzir) x),
      'produzir_itens', jsonb_array_length(v_produzir),
      'full_a_zerado', (select coalesce(sum((x->>'a_zerado')::numeric), 0) from jsonb_array_elements(v_contas) x),
      'full_unidades', (select coalesce(sum((x->>'unidades')::numeric), 0) from jsonb_array_elements(v_contas) x),
      'full_nao_cobre', (select coalesce(sum((x->>'galpao_nao_cobre')::numeric), 0) from jsonb_array_elements(v_contas) x),
      'materia_agora', (select count(*) from jsonb_array_elements(v_materia) x where x->>'urgencia' = 'agora'),
      'contar', jsonb_array_length(v_contar),
      'contar_destaque', (select count(*) from jsonb_array_elements(v_contar) x where (x->>'ordem')::int = 0)),
    'regras', (select jsonb_agg(to_jsonb(r) order by r.classe) from abast_regra_classe r),
    'config', to_jsonb(cfg),
    'classes', v_classes,
    'comprar', v_comprar,
    'produzir', v_produzir,
    'materia', v_materia,
    'materia_ordens', v_mp_ordens,
    'full', v_full,
    'full_contas', v_contas,
    'envios_abertos', v_envios,
    'contar', v_contar,
    'excesso', v_excesso);

  insert into abast_relatorio_dia (dia, gerado_em, payload) values (hoje, now(), v)
  on conflict (dia) do update set gerado_em = excluded.gerado_em, payload = excluded.payload;
  delete from abast_relatorio_dia where dia < hoje - 60;
  return v;
end $fn$;

-- leitura da tela e da tarefa do e-mail
create or replace function public.abast_relatorio_atual() returns jsonb
language plpgsql stable security definer set search_path = public as $fn$
begin
  if auth.uid() is not null and not (tem_modulo('galpao') or tem_modulo('financeiro')) then
    raise exception 'sem acesso ao abastecimento';
  end if;
  return (select payload from abast_relatorio_dia order by dia desc limit 1);
end $fn$;

-- ───────────────────────────── avisos no Discord (só curva A, Estrela e Estratégico) ─────────────────────────────
-- Um aviso por assunto. Sai uma mensagem por canal com tudo o que é novo; fecha sozinho quando o problema acaba e só
-- volta a avisar se ficar 3 dias resolvido. p_silencio = marca como avisado sem mandar (usado na 1ª rodada).
create or replace function public.abast_avisos(p_dry boolean default false, p_silencio boolean default false) returns jsonb
language plpgsql security definer set search_path = public, extensions as $fn$
declare
  v jsonb;
  v_chave text := 'sb_publishable_p9wUZdS4TdWF6cRgP8QwEA_Rh5jhqmA';
  r record; v_saida jsonb := '[]'; v_desc text;
begin
  if auth.uid() is not null then raise exception 'só a rotina chama'; end if;
  select payload into v from abast_relatorio_dia order by dia desc limit 1;
  if v is null then return jsonb_build_object('erro', 'sem relatório'); end if;

  drop table if exists _aba;
  create temp table _aba on commit drop as
  select 'full_zero:' || (x->>'shop_id') || ':' || (x->>'sku') chave, 'full_zero' tipo, 'fulfilment' canal,
    format('**%s** · %s %s: zerou no Full vendendo %s por dia. %s', x->>'produto',
      case x->>'mk' when 'mercadolivre' then 'Mercado Livre' when 'amazon' then 'Amazon' when 'shopee' then 'Shopee' else x->>'mk' end,
      x->>'empresa', replace(x->>'und_dia', '.', ','),
      case x->>'cobre' when 'sim' then 'O galpão cobre: incluir ' || (x->>'sugestao') || ' no envio.'
                       when 'parcial' then 'O galpão cobre só ' || (x->>'sugestao') || ' de ' || (x->>'necessidade') || '.'
                       when 'sem_contagem' then 'Galpão sem contagem: contar antes.'
                       else 'O galpão não tem: depende de ' || case x->>'origem' when 'produzir' then 'produção.' else 'compra' || coalesce(' (' || (x->>'fornecedor') || ').', '.') end end) texto
  from jsonb_array_elements(v->'full') x
  where (x->>'curva' = 'A' or (x->>'estrela')::boolean or (x->>'estrategico')::boolean)
    and (x->>'estoque_full')::numeric = 0 and (x->>'und_dia')::numeric >= 0.3
    and (x->>'em_transito')::numeric = 0 and (x->>'envio_aberto')::numeric = 0
  union all
  select 'galpao_curto:' || (i->>'sku'), 'galpao_curto', 'compras',
    format('**%s** (%s): dura %s dias e o fornecedor entrega em %s. Sugestão: %s unidades.', i->>'nome', f->>'fornecedor',
      coalesce(i->>'cobertura_dias', '0'), f->>'prazo', i->>'sugestao')
  from jsonb_array_elements(v->'comprar') f, jsonb_array_elements(f->'itens') i
  where i->>'urgencia' = 'agora' and (i->>'curva' = 'A' or (i->>'estrela')::boolean or (i->>'estrategico')::boolean)
  union all
  select 'produzir_curto:' || (x->>'sku'), 'produzir_curto', 'producao',
    format('**%s**: %s. Sugestão: %s sacos%s.', x->>'nome',
      case when (x->>'confiavel')::boolean then 'dura ' || coalesce(x->>'cobertura_dias', '0') || ' dias' else 'galpão sem contagem' end,
      x->>'sacos',
      case when not (x->>'farinha_ok')::boolean then ' (falta farinha no sistema)' when not (x->>'embalagem_ok')::boolean then ' (falta embalagem no sistema)' else '' end)
  from jsonb_array_elements(v->'produzir') x
  where x->>'urgencia' = 'agora' and (x->>'curva' = 'A' or (x->>'estrela')::boolean or (x->>'estrategico')::boolean);

  if p_dry then
    return jsonb_build_object('dry', true,
      'novos', (select coalesce(jsonb_agg(jsonb_build_object('chave', a.chave, 'canal', a.canal, 'texto', a.texto)), '[]')
                  from _aba a left join abast_aviso w on w.chave = a.chave
                 where w.chave is null or w.avisado_em is null or (not w.aberto and w.ultimo_em < now() - interval '3 days')),
      'atuais', (select count(*) from _aba));
  end if;

  -- reabre quem ficou 3 dias resolvido; atualiza quem continua
  update abast_aviso w set avisado_em = case when not w.aberto and w.ultimo_em < now() - interval '3 days' then null else w.avisado_em end,
    aberto = true, ultimo_em = now(), texto = a.texto
  from _aba a where a.chave = w.chave;
  insert into abast_aviso (chave, tipo, canal, texto)
  select a.chave, a.tipo, a.canal, a.texto from _aba a where not exists (select 1 from abast_aviso w where w.chave = a.chave);
  update abast_aviso w set aberto = false where w.aberto and not exists (select 1 from _aba a where a.chave = w.chave);

  if p_silencio then
    update abast_aviso set avisado_em = now() where aberto and avisado_em is null;
    return jsonb_build_object('silencio', true, 'marcados', (select count(*) from abast_aviso where aberto));
  end if;

  for r in
    select canal, count(*) n, string_agg('• ' || texto, E'\n' order by tipo, texto) filter (where rn <= 10) linhas
    from (select w.*, row_number() over (partition by canal order by tipo, texto) rn from abast_aviso w where w.aberto and w.avisado_em is null) q
    group by canal
  loop
    v_desc := r.linhas || case when r.n > 10 then E'\n' || format('… e mais %s. A lista completa está em Abastecimento, no sistema.', r.n - 10) else '' end;
    perform net.http_post(
      url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/discord-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_chave, 'apikey', v_chave),
      body := jsonb_build_object('canal', r.canal, 'nivel', 'aviso',
        'titulo', format('Abastecimento: %s %s', r.n, case when r.n = 1 then 'aviso novo' else 'avisos novos' end),
        'descricao', v_desc, 'rodape', 'Curva A, Estrela e Estratégico. Fecha sozinho quando resolver.'),
      timeout_milliseconds := 20000);
    v_saida := v_saida || jsonb_build_object('canal', r.canal, 'n', r.n);
  end loop;
  update abast_aviso set avisado_em = now() where aberto and avisado_em is null;
  return jsonb_build_object('enviados', v_saida);
end $fn$;

revoke all on function public.abast_classificar() from public, anon, authenticated;
revoke all on function public.abast_avisos(boolean, boolean) from public, anon, authenticated;
revoke all on function public.abast_gerar(boolean) from public, anon;
revoke all on function public.abast_relatorio_atual() from public, anon;
revoke all on function public.abast_sku_norm(text) from public, anon;
revoke all on function public.abast_vendas_fisico(date, date, date, date) from public, anon, authenticated;
grant execute on function public.abast_vendas_fisico(date, date, date, date) to service_role;
grant execute on function public.abast_gerar(boolean) to authenticated, service_role;
grant execute on function public.abast_relatorio_atual() to authenticated, service_role;
grant execute on function public.abast_sku_norm(text) to authenticated, service_role;
grant execute on function public.abast_classificar() to service_role;
grant execute on function public.abast_avisos(boolean, boolean) to service_role;

-- ───────────────────────────── rotinas ─────────────────────────────
-- 08h02 BRT: classifica e gera (depois da leitura do estoque do Tiny e do Full). 11h08, 14h08 e 17h08: só gera e avisa.
select cron.unschedule(jobid) from cron.job where jobname in ('abast-gerar-manha', 'abast-gerar-dia');
select cron.schedule('abast-gerar-manha', '2 11 * * *', $c$select public.abast_gerar(true); select public.abast_avisos();$c$);
select cron.schedule('abast-gerar-dia', '8 14,17,20 * * *', $c$select public.abast_gerar(false); select public.abast_avisos();$c$);

-- ───────────────────────────── download para a tarefa do e-mail ─────────────────────────────
-- O relatório tem ~150 kB: grande demais para passar pela conversa da tarefa agendada. A tarefa pede uma senha de uso
-- único (abast_token_download, vale 10 minutos) e baixa o relatório pela edge function abastecimento-relatorio.
create table if not exists public.abast_download (
  token text primary key,
  criado_em timestamptz not null default now(),
  expira_em timestamptz not null,
  usado_em timestamptz
);
alter table public.abast_download enable row level security;
revoke all on public.abast_download from anon, authenticated;
grant all on public.abast_download to service_role;

create or replace function public.abast_token_download() returns text
language plpgsql security definer set search_path = public, extensions as $fn$
declare t text := encode(gen_random_bytes(24), 'hex');
begin
  delete from abast_download where expira_em < now() - interval '1 day';
  insert into abast_download (token, expira_em) values (t, now() + interval '10 minutes');
  return t;
end $fn$;

create or replace function public.abast_download_usar(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $fn$
begin
  update abast_download set usado_em = now() where token = p_token and usado_em is null and expira_em > now();
  if not found then return null; end if;
  return (select payload from abast_relatorio_dia order by dia desc limit 1);
end $fn$;

revoke all on function public.abast_token_download() from public, anon, authenticated;
revoke all on function public.abast_download_usar(text) from public, anon, authenticated;
grant execute on function public.abast_token_download() to service_role;
grant execute on function public.abast_download_usar(text) to service_role;

-- ───────────────────────────── contagem do galpão e dias de estoque pela tela (21/dez/2026) ─────────────────────────────
-- Pedido do dono: digitar a contagem do galpão na própria linha, escolher quantos dias de estoque queremos de cada
-- produto (padrão 30) e ter uma aba só de matéria-prima.
update public.abast_regra_classe set cobertura_galpao_dias = 30 where classe = 'C' and cobertura_galpao_dias = 20;

-- A conta do estoque do acabado (contagem + lotes - vendas do galpão - envios ao Full) vira uma função interna, sem a
-- checagem de acesso, para o agente usar. producao_estoque_acabado() continua igual por fora: confere o acesso e chama a
-- interna. A interna é a própria definição antiga, copiada pelo banco (nada foi redigitado).
do $r$
declare def text; cab text; chk text := 'if not tem_modulo(''galpao'') then raise exception ''sem acesso à produção''; end if;';
begin
  if to_regprocedure('public.producao_estoque_acabado_base()') is null then
    select pg_get_functiondef(p.oid) into def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = 'producao_estoque_acabado';
    if position(chk in def) = 0 or position('AS $function$' in def) = 0 then raise exception 'producao_estoque_acabado mudou: confira antes de separar'; end if;
    execute replace(replace(def, 'FUNCTION public.producao_estoque_acabado()', 'FUNCTION public.producao_estoque_acabado_base()'), chk, '');
    cab := substring(def from 1 for position('AS $function$' in def) - 1);
    execute cab || 'AS $w$ begin ' || chk || ' return query select * from public.producao_estoque_acabado_base(); end $w$';
  end if;
end $r$;
revoke all on function public.producao_estoque_acabado_base() from public, anon, authenticated;
grant execute on function public.producao_estoque_acabado_base() to service_role;

-- Saldo físico: fabricado COM contagem passa a valer (antes, todo fabricado era "sem contagem").
create or replace function public.operacao_saldo_fisico()
returns table(sku text, fonte text, saldo numeric, reservado numeric, disponivel numeric, confiavel boolean, lido_em timestamptz, motivo text)
language sql stable set search_path to 'public' as $function$
  with sis as (
    select s.sku, s.saldo::numeric saldo, s.ultimo_mov_em em
      from view_estoque_sistema_saldo s join estoque_sistema_sku e on e.sku = s.sku and e.ativo),
  fab as (select pp.sku from producao_parametros pp where pp.ativo),
  fabc as (select b.sku, b.saldo::numeric saldo, b.contagem_em em from producao_estoque_acabado_base() b where b.contagem_em is not null),
  tin as (
    select t.sku, t.saldo::numeric saldo, t.saldo_reservado::numeric res, t.saldo_disponivel::numeric disp, t.atualizado_em em
      from estoque_tiny t where t.deposito = 'Geral')
  select p.sku,
         case when sis.sku is not null then 'sistema' when fab.sku is not null then 'producao' when tin.sku is not null then 'tiny' else 'sem_leitura' end,
         coalesce(sis.saldo, fabc.saldo, tin.saldo),
         case when sis.sku is not null or fabc.sku is not null then 0 else coalesce(tin.res, 0) end,
         coalesce(sis.saldo, fabc.saldo, tin.disp),
         case when sis.sku is not null then true
              when fabc.sku is not null then true
              when fab.sku is not null then false
              when tin.sku is not null then tin.saldo >= 0 and tin.em > now() - interval '60 hours'
              else false end,
         coalesce(sis.em, fabc.em, tin.em),
         case when sis.sku is not null or fabc.sku is not null then null
              when fab.sku is not null then 'fabricado aqui e sem contagem no galpão: o saldo do Tiny não vale'
              when tin.sku is null then 'sem leitura do estoque no Tiny'
              when tin.saldo < 0 then 'saldo negativo no Tiny'
              when tin.em <= now() - interval '60 hours' then 'leitura do Tiny com mais de 2 dias' end
    from produtos p
    left join sis on sis.sku = p.sku left join fab on fab.sku = p.sku left join fabc on fabc.sku = p.sku left join tin on tin.sku = p.sku
   where p.ativo and p.tipo = 'S';
$function$;

-- Dias de estoque que queremos. p_dias nulo ou 0 = volta ao padrão.
create or replace function public.abast_definir_cobertura(p_tipo text, p_chave text, p_dias int, p_por text default null) returns jsonb
language plpgsql security definer set search_path = public as $fn$
begin
  if auth.uid() is not null and not (tem_modulo('galpao') or tem_modulo('financeiro')) then raise exception 'sem acesso ao abastecimento'; end if;
  if p_tipo not in ('produto', 'insumo') or coalesce(btrim(p_chave), '') = '' then raise exception 'informe o produto ou a matéria-prima'; end if;
  if coalesce(p_dias, 0) <= 0 then
    delete from abast_cobertura where tipo = p_tipo and chave = p_chave;
    return jsonb_build_object('ok', true, 'padrao', true);
  end if;
  if p_dias > 365 then raise exception 'use até 365 dias'; end if;
  insert into abast_cobertura (tipo, chave, dias, por, em) values (p_tipo, p_chave, p_dias, p_por, now())
  on conflict (tipo, chave) do update set dias = excluded.dias, por = excluded.por, em = now();
  return jsonb_build_object('ok', true, 'dias', p_dias);
end $fn$;

-- Contagem do galpão de um produto que fabricamos. Produto com estoque pelo sistema recebe um balanço no livro do
-- sistema; os outros gravam a contagem da Produção (a mesma do botão Contar de lá). Produto comprado não entra aqui:
-- o saldo dele é o do Tiny e o ajuste é em Operação › Estoque.
create or replace function public.abast_contar_fabricado(p_sku text, p_qtd int, p_por text default null) returns jsonb
language plpgsql security definer set search_path = public as $fn$
begin
  if auth.uid() is not null and not tem_modulo('galpao') then raise exception 'sem acesso para contar o galpão'; end if;
  if p_qtd is null or p_qtd < 0 or p_qtd > 1000000 then raise exception 'quantidade inválida'; end if;
  if exists (select 1 from estoque_sistema_sku e where e.sku = p_sku and e.ativo) then
    perform estoque_sistema_lancar(p_sku, 'B', p_qtd, 'Contagem pelo Abastecimento' || coalesce(' (' || p_por || ')', ''));
    return jsonb_build_object('ok', true, 'onde', 'sistema');
  elsif exists (select 1 from producao_parametros pp where pp.sku = p_sku and pp.ativo) then
    insert into producao_estoque_contagem (sku, qtd, em, por, obs) values (p_sku, p_qtd, now(), p_por, 'Contagem pelo Abastecimento');
    return jsonb_build_object('ok', true, 'onde', 'producao');
  end if;
  raise exception 'este produto é comprado: o saldo dele é ajustado em Operação › Estoque';
end $fn$;

create or replace function public.abast_contar_insumo(p_insumo bigint, p_qtd numeric, p_por text default null) returns jsonb
language plpgsql security definer set search_path = public as $fn$
begin
  if auth.uid() is not null and not tem_modulo('galpao') then raise exception 'sem acesso para contar a matéria-prima'; end if;
  if p_qtd is null or p_qtd < 0 or p_qtd > 100000000 then raise exception 'quantidade inválida'; end if;
  if not exists (select 1 from producao_insumo i where i.id = p_insumo and i.ativo and i.tipo <> 'produto') then raise exception 'matéria-prima não encontrada'; end if;
  insert into abast_insumo_contagem (insumo_id, qtd, por) values (p_insumo, p_qtd, p_por);
  return jsonb_build_object('ok', true);
end $fn$;

revoke all on function public.abast_definir_cobertura(text, text, int, text) from public, anon;
revoke all on function public.abast_contar_fabricado(text, int, text) from public, anon;
revoke all on function public.abast_contar_insumo(bigint, numeric, text) from public, anon;
grant execute on function public.abast_definir_cobertura(text, text, int, text) to authenticated, service_role;
grant execute on function public.abast_contar_fabricado(text, int, text) to authenticated, service_role;
grant execute on function public.abast_contar_insumo(bigint, numeric, text) to authenticated, service_role;
