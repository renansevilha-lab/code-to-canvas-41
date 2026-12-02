-- =====================================================================================================
-- ÁREA FISCAL (02/dez/2026, pedido do dono) — migração `fiscal_area_01`
-- 1. Cadastro fiscal do produto (produtos_fiscal ganha os campos que o Tiny tem; quem edita = módulo financeiro)
-- 2. Histórico único das notas: view_fiscal_notas = notas do Tiny (fiscal_nfe) + notas emitidas pelo app (nfe_emissao)
-- 3. Resumo por situação: fiscal_notas_resumo(...)
-- 4. Projeção de impostos por empresa: fiscal_impostos(p_meses)
-- 5. Configuração fiscal por empresa: fiscal_config(), fiscal_config_salvar(...) (só administrador)
-- Rollback no fim do arquivo.
-- =====================================================================================================

-- ---------- 1. cadastro fiscal do produto ----------
alter table public.produtos_fiscal
  add column if not exists cest text,
  add column if not exists gtin_embalagem text,
  add column if not exists peso_liquido numeric,
  add column if not exists peso_bruto numeric,
  add column if not exists ipi_classe text,
  add column if not exists ipi_fixo numeric,
  add column if not exists fonte text not null default 'tiny',   -- tiny | nota (tirado da última nota emitida) | manual
  add column if not exists chave_origem text,                    -- nota de onde os dados vieram (fonte = nota)
  add column if not exists editado_por text,
  add column if not exists editado_em timestamptz;

drop policy if exists app_logado on public.produtos_fiscal;
create policy ler on public.produtos_fiscal for select to authenticated using (true);
create policy editar on public.produtos_fiscal for all to authenticated using (tem_modulo('financeiro')) with check (tem_modulo('financeiro'));

create index if not exists fiscal_nfe_item_c_prod on public.fiscal_nfe_item (c_prod);

-- a regra de leitura das notas chamava tem_modulo() uma vez por LINHA (16 mil linhas = 0,3 s; 12 meses = 2 s): agora uma vez por consulta
alter policy ler on public.fiscal_nfe using ((select tem_modulo('financeiro')));
alter policy ler on public.fiscal_nfe_item using ((select tem_modulo('financeiro')));

-- semente: NCM, origem e unidade de cada SKU = o que saiu na ÚLTIMA nota de venda das nossas empresas
insert into public.produtos_fiscal (sku, conta, nome, ncm, origem, unidade, fonte, chave_origem, atualizado_em)
select distinct on (i.c_prod) i.c_prod, f.conta, i.x_prod,
       substr(i.ncm, 1, 4) || '.' || substr(i.ncm, 5, 2) || '.' || substr(i.ncm, 7, 2), i.orig, i.u_com, 'nota', f.chave, now()
from public.fiscal_nfe_item i
join public.fiscal_nfe f using (chave)
where f.emit_doc in ('37393638000140', '46176256000155') and f.tp_nf = 1 and f.fin_nfe = 1 and not f.cancelada
  and i.ncm ~ '^\d{8}$' and f.dia >= current_date - 400
  and exists (select 1 from public.produtos p where p.sku = i.c_prod)
order by i.c_prod, f.dia desc
on conflict (sku) do nothing;

-- uma linha por produto do catálogo que vai em nota (simples e variações; kit sai aberto nos componentes)
create or replace view public.view_fiscal_produtos with (security_invoker = true) as
select p.sku, p.nome, p.tipo, p.ativo, p.marca,
       regexp_replace(coalesce(pf.ncm, ''), '\D', '', 'g') as ncm,
       pf.cest, pf.origem,
       coalesce(nullif(pf.gtin, ''), nullif(p.gtin, '')) as gtin,
       pf.gtin_embalagem,
       coalesce(nullif(pf.unidade, ''), nullif(p.unidade, '')) as unidade,
       coalesce(pf.peso_liquido, p.peso_liquido) as peso_liquido,
       coalesce(pf.peso_bruto, p.peso_bruto) as peso_bruto,
       pf.ipi_classe, pf.ipi_fixo, pf.fonte, pf.chave_origem, pf.atualizado_em, pf.editado_por, pf.editado_em,
       (pf.sku is null) as sem_cadastro,
       (pf.sku is not null and regexp_replace(coalesce(pf.ncm, ''), '\D', '', 'g') !~ '^\d{8}$') as ncm_invalido,
       (pf.sku is not null and coalesce(pf.origem, '') = '') as sem_origem,
       (select count(*) from public.nfe_regra_ncm r where r.ncm = regexp_replace(coalesce(pf.ncm, ''), '\D', '', 'g')) as regras_ncm
from public.produtos p
left join public.produtos_fiscal pf on pf.sku = p.sku
where coalesce(p.tipo, 'S') not in ('K', 'V');
revoke all on public.view_fiscal_produtos from anon;
grant select on public.view_fiscal_produtos to authenticated;

-- ---------- 2. histórico único das notas ----------
create or replace view public.view_fiscal_notas with (security_invoker = true) as
select 'tiny'::text as origem, f.chave as id, f.chave,
       case when f.emit_doc = '46176256000155' then 'svl' when f.emit_doc = '37393638000140' then 'acz'
            when f.conta = 'svl' then 'svl' else 'acz' end as empresa,
       case when f.emit_doc in ('37393638000140', '46176256000155') then
              case when f.fin_nfe = 4 then 'devolucao' when f.tp_nf = 0 then 'entrada_propria' else 'venda' end
            else 'compra' end as operacao,
       f.numero, f.serie, f.dia, coalesce(f.data_emissao, f.dia::timestamptz) as emissao,
       case when f.emit_doc in ('37393638000140', '46176256000155') then null else f.emit_nome end as contraparte,
       case when f.emit_doc in ('37393638000140', '46176256000155') then f.dest_uf else f.emit_uf end as uf,
       f.v_nf as valor,
       case when f.cancelada or f.situacao_tiny = '3' then 'cancelada'
            when f.c_stat in ('100', '150') or f.situacao_tiny in ('6', '7', '8') then 'autorizada'
            when f.situacao_tiny in ('5', '10') then 'rejeitada'
            else 'pendente' end as situacao,
       null::text as pedido_ref, f.nat_op as natureza, (f.xml_em is not null) as tem_xml,
       null::text as loja, null::text as marketplace_nota, null::text as motivo
from public.fiscal_nfe f
union all
select 'sistema', e.id::text, e.chave, m.apelido,
       case when e.operacao = 'devolucao' then 'devolucao' else 'venda' end,
       e.numero::text, e.serie::text, (coalesce(e.autorizada_em, e.criado_em) at time zone 'America/Sao_Paulo')::date, coalesce(e.autorizada_em, e.criado_em),
       e.dados ->> 'cliente', e.dados ->> 'uf', e.v_nf,
       case e.estado when 'autorizada' then 'autorizada' when 'rejeitada' then 'rejeitada' when 'cancelada' then 'cancelada' else 'aguardando' end,
       e.pedido_ref, e.dados ->> 'natureza', (e.xml_path is not null),
       e.canal,
       case when e.estado <> 'autorizada' or e.canal <> 'shopee_bumi' then null
            when (e.dados -> 'shopee' ->> 'ok') = 'true' then 'aceita' when e.dados ? 'shopee' then 'recusada' else 'nao_enviada' end,
       e.x_motivo
from public.nfe_emissao e
join public.nfe_emitente m on m.id = e.emitente_id
where e.ambiente = 1;
revoke all on public.view_fiscal_notas from anon;
grant select on public.view_fiscal_notas to authenticated;

-- contagem e total por situação com os mesmos filtros da lista (uma chamada)
create or replace function public.fiscal_notas_resumo(p_de date, p_ate date, p_empresa text default null, p_operacao text default null, p_origem text default null, p_busca text default null)
returns jsonb language sql stable security invoker set search_path = public as $$
  select coalesce(jsonb_object_agg(situacao, jsonb_build_object('n', n, 'valor', v)), '{}'::jsonb)
  from (
    select situacao, count(*) n, round(coalesce(sum(valor), 0), 2) v
    from view_fiscal_notas
    where (p_de is null or dia >= p_de) and (p_ate is null or dia <= p_ate)
      and (p_empresa is null or empresa = p_empresa)
      and (p_operacao is null or operacao = p_operacao)
      and (p_origem is null or origem = p_origem)
      and (coalesce(p_busca, '') = '' or numero = regexp_replace(p_busca, '^0+', '') or chave = regexp_replace(p_busca, '\D', '', 'g')
           or pedido_ref ilike '%' || p_busca || '%' or contraparte ilike '%' || p_busca || '%')
    group by 1
  ) x;
$$;
revoke all on function public.fiscal_notas_resumo(date, date, text, text, text, text) from public, anon;
grant execute on function public.fiscal_notas_resumo(date, date, text, text, text, text) to authenticated, service_role;

-- ---------- 3. projeção de impostos por empresa ----------
-- Fatos = o que está destacado nas notas (Tiny + app). Estimativas (marcadas na tela): crédito de PIS/COFINS das compras
-- (9,25% sobre compras sem o ICMS — Lucro Real não cumulativo), DAS do Simples pelo Anexo I e a projeção do mês corrente
-- (o que já saiu ÷ dias fechados × dias do mês). IRPJ e CSLL não entram (dependem do lucro contábil).
create or replace function public.fiscal_impostos(p_meses int default 12)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ini date := (date_trunc('month', v_hoje) - make_interval(months => greatest(p_meses, 1) + 12))::date;  -- 12 a mais para a receita de 12 meses do Simples
  v_dia int := extract(day from v_hoje)::int;
  v_dias_mes int := extract(day from (date_trunc('month', v_hoje) + interval '1 month - 1 day'))::int;
  v_out jsonb := '[]'::jsonb; e record; v_meses jsonb; v_cob date; v_conta text;
begin
  if not (tem_modulo('financeiro')) then raise exception 'sem permissão'; end if;
  for e in select id, apelido, cnpj, crt, razao_social, coalesce(fantasia, upper(apelido)) nome, config from nfe_emitente order by id loop
    v_conta := case when e.apelido = 'svl' then 'svl' else 'ottz' end;
    -- notas da empresa importadas do Tiny DELA (a SVL tem algumas notas antigas no Tiny da Ottz: não contam como cobertura)
    select min(dia) into v_cob from fiscal_nfe where emit_doc = e.cnpj and conta = v_conta and tp_nf = 1;
    with meses as (
      select generate_series(date_trunc('month', v_ini::timestamp), date_trunc('month', v_hoje::timestamp), interval '1 month')::date m
    ), tiny as (
      select date_trunc('month', dia)::date m,
        sum(v_nf) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada and (c_stat in ('100','150') or situacao_tiny in ('6','7'))) fat,
        count(*) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada and (c_stat in ('100','150') or situacao_tiny in ('6','7'))) n,
        sum(v_nf) filter (where tp_nf = 1 and fin_nfe = 1 and cancelada) canc,
        sum(v_icms) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada) icms,
        sum(coalesce(v_difal, 0)) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada) difal,
        sum(coalesce(v_fcp, 0)) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada) fcp,
        sum(v_pis) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada) pis,
        sum(v_cofins) filter (where tp_nf = 1 and fin_nfe = 1 and not cancelada) cofins,
        sum(v_nf) filter (where tp_nf = 0 and fin_nfe = 4 and not cancelada) dev,
        sum(v_icms) filter (where tp_nf = 0 and fin_nfe = 4 and not cancelada) dev_icms,
        sum(coalesce(v_pis, 0) + coalesce(v_cofins, 0)) filter (where tp_nf = 0 and fin_nfe = 4 and not cancelada) dev_pc
      from fiscal_nfe where emit_doc = e.cnpj and dia >= v_ini group by 1
    ), app as (
      select date_trunc('month', (coalesce(autorizada_em, criado_em) at time zone 'America/Sao_Paulo'))::date m,
        sum(v_nf) filter (where operacao = 'venda') fat, count(*) filter (where operacao = 'venda') n,
        sum(v_nf) filter (where operacao = 'devolucao') dev
      from nfe_emissao where emitente_id = e.id and ambiente = 1 and estado = 'autorizada' group by 1
    ), compras as (  -- notas de terceiros para a empresa (fora o retorno do Full do Mercado Livre)
      select date_trunc('month', dia)::date m, sum(v_nf) v, sum(coalesce(v_icms, 0)) icms, count(*) n
      from fiscal_nfe
      where conta = v_conta and tipo = 'E' and tp_nf = 1 and not cancelada and dia >= v_ini
        and emit_doc not in ('37393638000140', '46176256000155') and emit_doc not like '03007331%'
      group by 1
    ), pedidos as (  -- reserva para a receita de 12 meses do Simples enquanto as notas antigas não terminam de ser importadas
      select date_trunc('month', dia)::date m, sum(valor) v from tiny_vendas_dia where conta = v_conta and situacao <> 2 and dia >= v_ini group by 1
    ), base as (
      select ms.m, coalesce(t.fat, 0) + coalesce(a.fat, 0) fat, coalesce(t.n, 0) + coalesce(a.n, 0) n, coalesce(t.canc, 0) canc,
        coalesce(t.icms, 0) icms, coalesce(t.difal, 0) difal, coalesce(t.fcp, 0) fcp, coalesce(t.pis, 0) pis, coalesce(t.cofins, 0) cofins,
        coalesce(t.dev, 0) + coalesce(a.dev, 0) dev, coalesce(t.dev_icms, 0) dev_icms, coalesce(t.dev_pc, 0) dev_pc,
        coalesce(c.v, 0) compras, coalesce(c.icms, 0) compras_icms, coalesce(c.n, 0) compras_n,
        -- receita do mês para o Simples: notas quando o mês está coberto, senão os pedidos do Tiny
        case when v_cob is not null and ms.m >= date_trunc('month', v_cob + 31)::date then coalesce(t.fat, 0) + coalesce(a.fat, 0) - coalesce(t.dev, 0) - coalesce(a.dev, 0)
             else coalesce(p.v, 0) end receita_simples,
        (v_cob is not null and ms.m >= date_trunc('month', v_cob + 31)::date) coberto
      from meses ms left join tiny t on t.m = ms.m left join app a on a.m = ms.m left join compras c on c.m = ms.m left join pedidos p on p.m = ms.m
    ), calc as (
      select b.*,
        (select coalesce(sum(x.receita_simples), 0) from base x where x.m >= (b.m - interval '12 months')::date and x.m < b.m) rbt12,
        (select bool_and(x.coberto) from base x where x.m >= (b.m - interval '12 months')::date and x.m < b.m) rbt12_por_notas
      from base b
    ), fx as (
      select c.*,
        case when c.rbt12 <= 180000 then 4.0 when c.rbt12 <= 360000 then 7.3 when c.rbt12 <= 720000 then 9.5 when c.rbt12 <= 1800000 then 10.7 when c.rbt12 <= 3600000 then 14.3 else 19.0 end aliq,
        case when c.rbt12 <= 180000 then 0 when c.rbt12 <= 360000 then 5940 when c.rbt12 <= 720000 then 13860 when c.rbt12 <= 1800000 then 22500 when c.rbt12 <= 3600000 then 87300 else 378000 end pd
      from calc c
    )
    select jsonb_agg(jsonb_build_object(
      'mes', to_char(m, 'YYYY-MM'), 'notas', n, 'faturamento', round(fat, 2), 'canceladas', round(canc, 2), 'devolucoes', round(dev, 2),
      'icms', round(icms, 2), 'difal', round(difal, 2), 'fcp', round(fcp, 2), 'pis', round(pis, 2), 'cofins', round(cofins, 2),
      'dev_icms', round(dev_icms, 2), 'dev_pis_cofins', round(dev_pc, 2),
      'compras', round(compras, 2), 'compras_notas', compras_n, 'compras_icms', round(compras_icms, 2),
      'compras_pis_cofins_estimado', round(greatest(compras - compras_icms, 0) * 0.0925, 2),
      'rbt12', round(rbt12, 2), 'rbt12_por_notas', coalesce(rbt12_por_notas, false),
      'simples_aliquota_efetiva', case when rbt12 > 0 then round((rbt12 * aliq / 100 - pd) / rbt12 * 100, 3) else 4.0 end,
      'simples_das', round(greatest(fat - dev, 0) * (case when rbt12 > 0 then (rbt12 * aliq / 100 - pd) / rbt12 else 0.04 end), 2)
    ) order by m)
    into v_meses from fx where m >= (date_trunc('month', v_hoje) - make_interval(months => greatest(p_meses, 1)))::date;

    v_out := v_out || jsonb_build_object('apelido', e.apelido, 'nome', e.nome, 'razao_social', e.razao_social, 'cnpj', e.cnpj, 'crt', e.crt,
      'regime', case e.crt when 1 then 'Simples Nacional' when 3 then 'Lucro Real' else 'Regime ' || e.crt end,
      'notas_desde', v_cob, 'meses', coalesce(v_meses, '[]'::jsonb));
  end loop;
  return jsonb_build_object('hoje', v_hoje, 'dia', v_dia, 'dias_fechados', v_dia - 1, 'dias_mes', v_dias_mes, 'empresas', v_out,
    'gerado_em', now());
end $$;
revoke all on function public.fiscal_impostos(int) from public, anon;
grant execute on function public.fiscal_impostos(int) to authenticated, service_role;

-- ---------- 4. configuração fiscal por empresa ----------
create or replace function public.fiscal_config()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not (tem_modulo('financeiro')) then raise exception 'sem permissão'; end if;
  return (select jsonb_agg(jsonb_build_object(
      'id', e.id, 'apelido', e.apelido, 'cnpj', e.cnpj, 'razao_social', e.razao_social, 'fantasia', e.fantasia, 'ie', e.ie, 'uf', e.uf, 'crt', e.crt,
      'serie', e.serie, 'proximo_numero_testes', e.proximo_numero, 'ambiente', e.ambiente, 'ativo', e.ativo, 'endereco', e.endereco, 'config', e.config,
      'ultima_nota', (select jsonb_build_object('numero', x.numero, 'serie', x.serie, 'em', x.autorizada_em) from nfe_emissao x where x.emitente_id = e.id and x.ambiente = 1 and x.estado = 'autorizada' order by x.numero desc limit 1),
      'operacoes', (select coalesce(jsonb_agg(to_jsonb(o) order by o.operacao desc), '[]'::jsonb) from nfe_regra_operacao o where o.emitente_id = e.id),
      'excecoes_ncm', (select coalesce(jsonb_agg(to_jsonb(r) order by r.ncm), '[]'::jsonb) from nfe_regra_ncm r where r.emitente_id = e.id)
    ) order by e.id) from nfe_emitente e)
    || jsonb_build_array(jsonb_build_object('ufs', (select jsonb_agg(to_jsonb(u) order by u.uf) from nfe_regra_uf u)));
end $$;
revoke all on function public.fiscal_config() from public, anon;
grant execute on function public.fiscal_config() to authenticated, service_role;

-- só administrador; só os campos que não mudam imposto (regra de imposto continua passando pelo gabarito)
create or replace function public.fiscal_config_salvar(p_emitente text, p_campo text, p_valor jsonb, p_operacao text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  if not (tem_modulo('todos')) then raise exception 'só o administrador altera a configuração fiscal'; end if;
  select id into v_id from nfe_emitente where apelido = p_emitente;
  if v_id is null then raise exception 'empresa não encontrada'; end if;
  if p_campo = 'auto_ativo' then
    update nfe_emitente set config = config || jsonb_build_object('auto_ativo', (p_valor #>> '{}')::boolean) where id = v_id;
  elsif p_campo = 'aut_xml' then  -- CNPJs autorizados a baixar o XML (contabilidade)
    if exists (select 1 from jsonb_array_elements_text(p_valor) x where x !~ '^\d{11}$|^\d{14}$') then raise exception 'informe só CPF/CNPJ, só dígitos'; end if;
    update nfe_emitente set config = config || jsonb_build_object('aut_xml', p_valor) where id = v_id;
  elsif p_campo = 'fantasia' then
    update nfe_emitente set fantasia = nullif(btrim(p_valor #>> '{}'), '') where id = v_id;
  elsif p_campo = 'natureza' then
    if p_operacao not in ('venda', 'devolucao') or length(btrim(p_valor #>> '{}')) < 5 then raise exception 'natureza inválida'; end if;
    update nfe_regra_operacao set natureza = btrim(p_valor #>> '{}') where emitente_id = v_id and operacao = p_operacao;
  else
    raise exception 'campo % não pode ser alterado pela tela', p_campo;
  end if;
  insert into debug_fulfillment (modulo, etapa, status_http, resultado)
  values ('fiscal-config', p_emitente || ':' || p_campo, 200, jsonb_build_object('valor', p_valor, 'operacao', p_operacao, 'por', auth.uid()));
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.fiscal_config_salvar(text, text, jsonb, text) from public, anon;
grant execute on function public.fiscal_config_salvar(text, text, jsonb, text) to authenticated, service_role;

-- =====================================================================================================
-- ROLLBACK
-- drop function if exists public.fiscal_config_salvar(text, text, jsonb, text);
-- drop function if exists public.fiscal_config();
-- drop function if exists public.fiscal_impostos(int);
-- drop function if exists public.fiscal_notas_resumo(date, date, text, text, text, text);
-- drop view if exists public.view_fiscal_notas;
-- drop view if exists public.view_fiscal_produtos;
-- drop index if exists public.fiscal_nfe_item_c_prod;
-- alter policy ler on public.fiscal_nfe using (tem_modulo('financeiro'));
-- alter policy ler on public.fiscal_nfe_item using (tem_modulo('financeiro'));
-- delete from public.produtos_fiscal where fonte = 'nota';
-- drop policy if exists ler on public.produtos_fiscal; drop policy if exists editar on public.produtos_fiscal;
-- create policy app_logado on public.produtos_fiscal for all to authenticated using (true) with check (true);
-- alter table public.produtos_fiscal drop column if exists cest, drop column if exists gtin_embalagem, drop column if exists peso_liquido,
--   drop column if exists peso_bruto, drop column if exists ipi_classe, drop column if exists ipi_fixo, drop column if exists fonte,
--   drop column if exists chave_origem, drop column if exists editado_por, drop column if exists editado_em;
-- =====================================================================================================
