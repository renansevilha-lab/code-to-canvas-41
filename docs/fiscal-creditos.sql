-- ============================================================================
-- Fiscal › Impostos: CRÉDITOS de ICMS e PIS/COFINS com saldo levado de um mês ao outro
-- (07/dez/2026, pedido do dono: "calcular também os créditos das compras a partir de novembro",
--  com os recibos da EFD de out/2026 como ponto de partida).
--
-- O que cria:
--   fiscal_efd_declarado         o que a contabilidade transmitiu (recibo da EFD), por empresa e mês.
--                                O saldo credor do mês declarado é o saldo de abertura do mês seguinte.
--   fiscal_credito_fornecedor    classe do fornecedor: mercadoria | insumo (dão crédito) · ativo | consumo (não dão)
--   fiscal_credito_nota          exceção por nota (chave): crédito de ICMS e/ou de PIS/COFINS sim/não
--   fiscal_ncm_pis_cofins_zero   NCMs vendidos com PIS/COFINS a zero (alíquota zero / monofásico)
--   fiscal_creditos(p_empresa)   conta mês a mês desde o mês seguinte ao 1º recibo
--
-- Regras da conta (Lucro Real):
--   ICMS      débito = ICMS próprio destacado nas vendas; crédito = ICMS destacado nas compras que dão
--             crédito (CST 00/10/20/70/90) + ICMS das devoluções de venda; saldo credor passa de mês.
--   Destino   diferencial de alíquota + fundo de pobreza: por estado, pago à parte, não usa o saldo credor.
--   PIS/COFINS débito = (valor do item − ICMS) × 1,65% / 7,6%, fora os NCMs a zero;
--             crédito = (valor do item + IPI − ICMS) × 1,65% / 7,6% nas compras que dão crédito e cujo
--             fornecedor não vendeu com alíquota zero/isenção/suspensão (CST 04 a 09); bonificação não dá;
--             devolução de venda devolve o que a venda pagou. Saldo passa de mês.
--   Compra dá crédito quando: nota ligada a ordem de compra, fornecedor com ordem de compra, fornecedor de
--   matéria-prima da Produção, ou fornecedor marcado mercadoria/insumo. O resto fica "a conferir" (sem crédito).
--
-- Desfazer:
--   drop function if exists public.fiscal_creditos(text);
--   drop table if exists public.fiscal_ncm_pis_cofins_zero, public.fiscal_credito_nota,
--     public.fiscal_credito_fornecedor, public.fiscal_efd_declarado;
-- ============================================================================

create table if not exists public.fiscal_efd_declarado (
  emitente_id bigint not null references public.nfe_emitente(id),
  competencia date not null check (competencia = date_trunc('month', competencia)::date),
  icms_debitos numeric(14,2), icms_creditos numeric(14,2), icms_recolher numeric(14,2), icms_saldo_credor numeric(14,2),
  difal_recolher numeric(14,2), fcp_recolher numeric(14,2),
  pis_apurado numeric(14,2), pis_credito_disponivel numeric(14,2), pis_recolher numeric(14,2), pis_saldo_credor numeric(14,2),
  cofins_apurado numeric(14,2), cofins_credito_disponivel numeric(14,2), cofins_recolher numeric(14,2), cofins_saldo_credor numeric(14,2),
  fonte text, obs text, criado_por text, criado_em timestamptz not null default now(),
  primary key (emitente_id, competencia)
);

create table if not exists public.fiscal_credito_fornecedor (
  emit_doc text primary key check (emit_doc ~ '^\d{11,14}$'),
  nome text,
  classe text not null check (classe in ('mercadoria', 'insumo', 'ativo', 'consumo')),
  motivo text, por text, em timestamptz not null default now()
);

create table if not exists public.fiscal_credito_nota (
  chave text primary key check (chave ~ '^\d{44}$'),
  icms boolean, pis_cofins boolean,   -- nulo = segue a regra
  motivo text, por text, em timestamptz not null default now()
);

create table if not exists public.fiscal_ncm_pis_cofins_zero (
  ncm_prefixo text primary key check (ncm_prefixo ~ '^\d{2,8}$'),
  motivo text not null,
  desde date,
  confirmado_por text, em timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['fiscal_efd_declarado', 'fiscal_credito_fornecedor', 'fiscal_credito_nota', 'fiscal_ncm_pis_cofins_zero'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, public', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_financeiro', t);
    execute format('create policy %I on public.%I for all to authenticated using ((select tem_modulo(''financeiro''))) with check ((select tem_modulo(''financeiro'')))', t || '_financeiro', t);
  end loop;
end $$;

create or replace function public.fiscal_creditos(p_empresa text default 'acz')
returns jsonb
language plpgsql stable security definer
set search_path to 'public'
as $function$
declare
  e record; d record; v record; dv record;
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_ini date; m date; prox date; v_conta text;
  s_icms numeric := 0; s_pis numeric := 0; s_cofins numeric := 0;
  a_icms numeric; a_pis numeric; a_cofins numeric;
  v_forn_oc text[]; v_forn_mp text[]; v_proprios text[];
  v_meses jsonb := '[]'::jsonb; v_compras jsonb; v_decl jsonb;
  x_icms numeric; x_pis numeric; x_cofins numeric; k_pis constant numeric := 0.0165; k_cofins constant numeric := 0.076;
begin
  if not (tem_modulo('financeiro')) then raise exception 'sem permissão'; end if;
  select id, apelido, cnpj, crt, coalesce(fantasia, upper(apelido)) nome into e from nfe_emitente where apelido = p_empresa;
  if not found then raise exception 'empresa não cadastrada: %', p_empresa; end if;
  v_conta := case when e.apelido = 'svl' then 'svl' else 'ottz' end;
  select min(competencia) into v_ini from fiscal_efd_declarado where emitente_id = e.id;
  if v_ini is null then
    return jsonb_build_object('empresa', e.apelido, 'nome', e.nome, 'crt', e.crt, 'abertura', null, 'meses', '[]'::jsonb);
  end if;

  select array_agg(cnpj) into v_proprios from nfe_emitente;
  select coalesce(array_agg(distinct regexp_replace(fornecedor_cnpj, '\D', '', 'g')), '{}') into v_forn_oc
    from compras_nf_entrada where ordem_tiny_id is not null and fornecedor_cnpj is not null;
  select coalesce(array_agg(distinct regexp_replace(fornecedor_cnpj, '\D', '', 'g')), '{}') into v_forn_mp
    from producao_entrada where fornecedor_cnpj is not null;

  m := (v_ini + interval '1 month')::date;
  while m <= date_trunc('month', v_hoje)::date loop
    prox := (m + interval '1 month')::date;
    -- saldo que entra no mês: o do recibo do mês anterior, se existir; senão o calculado
    select * into d from fiscal_efd_declarado where emitente_id = e.id and competencia = (m - interval '1 month')::date;
    if found then
      s_icms := coalesce(d.icms_saldo_credor, s_icms); s_pis := coalesce(d.pis_saldo_credor, s_pis); s_cofins := coalesce(d.cofins_saldo_credor, s_cofins);
    end if;
    a_icms := s_icms; a_pis := s_pis; a_cofins := s_cofins;

    -- vendas (débitos) e devoluções de venda (créditos): cabeçalho para ICMS e destino, itens para PIS/COFINS
    select
      coalesce(sum(v_icms) filter (where tp_nf = 1 and fin_nfe = 1), 0) icms,
      coalesce(sum(coalesce(v_difal, 0)) filter (where tp_nf = 1 and fin_nfe = 1), 0) difal,
      coalesce(sum(coalesce(v_fcp, 0)) filter (where tp_nf = 1 and fin_nfe = 1), 0) fcp,
      coalesce(sum(v_nf) filter (where tp_nf = 1 and fin_nfe = 1), 0) fat,
      coalesce(sum(coalesce(v_pis, 0) + coalesce(v_cofins, 0)) filter (where tp_nf = 1 and fin_nfe = 1), 0) pc_notas,
      coalesce(sum(v_icms) filter (where tp_nf = 0 and fin_nfe = 4), 0) dev_icms,
      coalesce(sum(coalesce(v_difal, 0)) filter (where tp_nf = 0 and fin_nfe = 4), 0) dev_difal,
      coalesce(sum(coalesce(v_fcp, 0)) filter (where tp_nf = 0 and fin_nfe = 4), 0) dev_fcp,
      coalesce(sum(v_nf) filter (where tp_nf = 0 and fin_nfe = 4), 0) dev,
      count(*) filter (where tp_nf = 0 and fin_nfe = 4) dev_n
    into v
    from fiscal_nfe
    where emit_doc = e.cnpj and dia >= m and dia < prox and not cancelada
      and ((tp_nf = 1 and fin_nfe = 1 and (c_stat in ('100', '150') or situacao_tiny in ('6', '7'))) or (tp_nf = 0 and fin_nfe = 4));

    select
      coalesce(sum(b) filter (where venda), 0) base, coalesce(sum(b) filter (where venda and zero), 0) base_zero,
      coalesce(sum(b) filter (where not venda and not zero), 0) dev_base
    into dv
    from (
      select (f.tp_nf = 1) venda,
        i.v_prod - coalesce(i.v_desc, 0) + coalesce(i.v_frete, 0) + coalesce(i.v_outro, 0) - coalesce(i.v_icms, 0) b,
        exists (select 1 from fiscal_ncm_pis_cofins_zero z where i.ncm like z.ncm_prefixo || '%' and (z.desde is null or f.dia >= z.desde)) zero
      from fiscal_nfe f join fiscal_nfe_item i on i.chave = f.chave
      where f.emit_doc = e.cnpj and f.dia >= m and f.dia < prox and not f.cancelada
        and ((f.tp_nf = 1 and f.fin_nfe = 1 and (f.c_stat in ('100', '150') or f.situacao_tiny in ('6', '7'))) or (f.tp_nf = 0 and f.fin_nfe = 4))
    ) t;

    -- compras: uma linha por nota de terceiro, com a classe e o crédito
    with notas as (
      select f.chave, f.dia, f.numero, f.emit_nome, f.emit_doc, f.emit_uf, f.nat_op, f.v_nf,
        exists (select 1 from compras_nf_entrada cn where cn.chave_acesso = f.chave and cn.ordem_tiny_id is not null) com_oc
      from fiscal_nfe f
      where f.conta = v_conta and f.tipo = 'E' and f.tp_nf = 1 and not f.cancelada and f.dia >= m and f.dia < prox
        and f.emit_doc <> all (v_proprios) and f.emit_doc not like '03007331%'
    ), it as (
      select n.chave,
        coalesce(sum(coalesce(i.v_icms, 0)) filter (where i.cst_icms in ('00', '10', '20', '70', '90')), 0) icms,
        coalesce(sum(i.v_prod - coalesce(i.v_desc, 0) + coalesce(i.v_frete, 0) + coalesce(i.v_outro, 0) + coalesce(i.v_ipi, 0) - coalesce(i.v_icms, 0))
          filter (where coalesce(i.cst_pis, '') not in ('04', '05', '06', '07', '08', '09')), 0) base_pc,
        coalesce(bool_and(i.cfop in ('5910', '6910')), false) so_bonif, count(i.chave) itens
      from notas n left join fiscal_nfe_item i on i.chave = n.chave group by 1
    ), cl as (
      select n.*, it.icms, it.base_pc, it.itens,
        (it.so_bonif or n.nat_op ~* 'bonifica|doa[cç][aã]o|brinde') bonif,
        cf.classe classe_forn, cn.icms n_icms, cn.pis_cofins n_pc, coalesce(cn.motivo, cf.motivo) motivo_manual,
        coalesce(cf.classe, case when n.com_oc or n.emit_doc = any (v_forn_oc) or n.emit_doc = any (v_forn_mp) then 'mercadoria' else 'conferir' end) classe,
        case when cf.classe is not null then 'fornecedor marcado'
             when n.com_oc then 'nota ligada a ordem de compra'
             when n.emit_doc = any (v_forn_oc) then 'fornecedor com ordem de compra'
             when n.emit_doc = any (v_forn_mp) then 'matéria-prima da Produção'
             else 'sem ordem de compra' end origem
      from notas n join it on it.chave = n.chave
        left join fiscal_credito_fornecedor cf on cf.emit_doc = n.emit_doc
        left join fiscal_credito_nota cn on cn.chave = n.chave
    ), fim as (
      select cl.*,
        coalesce(n_icms, classe in ('mercadoria', 'insumo')) da_icms,
        coalesce(n_pc, classe in ('mercadoria', 'insumo') and not bonif) da_pc
      from cl
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'chave', chave, 'dia', dia, 'numero', numero, 'fornecedor', emit_nome, 'cnpj', emit_doc, 'uf', emit_uf, 'natureza', nat_op,
        'valor', round(v_nf, 2), 'classe', classe, 'origem', origem, 'bonificacao', bonif, 'sem_itens', itens = 0, 'motivo', motivo_manual,
        'icms_nota', round(icms, 2), 'base_pis_cofins', round(base_pc, 2),
        'credito_icms', case when da_icms then round(icms, 2) else 0 end,
        'credito_pis', case when da_pc then round(base_pc * k_pis, 2) else 0 end,
        'credito_cofins', case when da_pc then round(base_pc * k_cofins, 2) else 0 end,
        'manual', (n_icms is not null or n_pc is not null)) order by v_nf desc), '[]'::jsonb),
      coalesce(sum(icms) filter (where da_icms), 0), coalesce(sum(base_pc) filter (where da_pc), 0) * k_pis, coalesce(sum(base_pc) filter (where da_pc), 0) * k_cofins
    into v_compras, x_icms, x_pis, x_cofins
    from fim;

    select to_jsonb(dd) - 'emitente_id' - 'competencia' - 'criado_em' into v_decl
      from fiscal_efd_declarado dd where dd.emitente_id = e.id and dd.competencia = m;

    -- conta do mês (negativo = sobra crédito)
    s_icms   := a_icms + x_icms + v.dev_icms - v.icms;
    s_pis    := a_pis + x_pis + dv.dev_base * k_pis - (dv.base - dv.base_zero) * k_pis;
    s_cofins := a_cofins + x_cofins + dv.dev_base * k_cofins - (dv.base - dv.base_zero) * k_cofins;

    v_meses := v_meses || jsonb_build_object(
      'mes', to_char(m, 'YYYY-MM'), 'em_andamento', m = date_trunc('month', v_hoje)::date,
      'faturamento', round(v.fat, 2), 'devolucoes', round(v.dev, 2), 'devolucoes_notas', v.dev_n,
      'icms', jsonb_build_object('saldo_anterior', round(a_icms, 2), 'debitos', round(v.icms, 2),
        'credito_compras', round(x_icms, 2), 'credito_devolucoes', round(v.dev_icms, 2),
        'recolher', round(greatest(-s_icms, 0), 2), 'saldo_credor', round(greatest(s_icms, 0), 2)),
      -- diferencial de aliquota (ICMS do estado de destino) e fundo de pobreza: cada um a parte; destino = a soma dos dois
      'difal', jsonb_build_object('debitos', round(v.difal, 2), 'devolucoes', round(v.dev_difal, 2), 'recolher', round(greatest(v.difal - v.dev_difal, 0), 2)),
      'fcp', jsonb_build_object('debitos', round(v.fcp, 2), 'devolucoes', round(v.dev_fcp, 2), 'recolher', round(greatest(v.fcp - v.dev_fcp, 0), 2)),
      'destino', jsonb_build_object('debitos', round(v.difal + v.fcp, 2), 'devolucoes', round(v.dev_difal + v.dev_fcp, 2),
        'recolher', round(greatest(v.difal - v.dev_difal, 0), 2) + round(greatest(v.fcp - v.dev_fcp, 0), 2)),
      'pis', jsonb_build_object('saldo_anterior', round(a_pis, 2), 'debitos', round((dv.base - dv.base_zero) * k_pis, 2),
        'credito_compras', round(x_pis, 2), 'credito_devolucoes', round(dv.dev_base * k_pis, 2),
        'recolher', round(greatest(-s_pis, 0), 2), 'saldo_credor', round(greatest(s_pis, 0), 2)),
      'cofins', jsonb_build_object('saldo_anterior', round(a_cofins, 2), 'debitos', round((dv.base - dv.base_zero) * k_cofins, 2),
        'credito_compras', round(x_cofins, 2), 'credito_devolucoes', round(dv.dev_base * k_cofins, 2),
        'recolher', round(greatest(-s_cofins, 0), 2), 'saldo_credor', round(greatest(s_cofins, 0), 2)),
      'pis_cofins_base', jsonb_build_object('vendas_sem_icms', round(dv.base, 2), 'a_zero', round(dv.base_zero, 2), 'destacado_nas_notas', round(v.pc_notas, 2)),
      'compras', v_compras, 'declarado', v_decl);

    s_icms := greatest(s_icms, 0); s_pis := greatest(s_pis, 0); s_cofins := greatest(s_cofins, 0);
    m := prox;
  end loop;

  return jsonb_build_object('empresa', e.apelido, 'nome', e.nome, 'crt', e.crt, 'hoje', v_hoje,
    'abertura', (select to_jsonb(dd) - 'emitente_id' - 'criado_em' from fiscal_efd_declarado dd where dd.emitente_id = e.id and dd.competencia = v_ini),
    'ncm_zero', (select coalesce(jsonb_agg(jsonb_build_object('ncm', ncm_prefixo, 'motivo', motivo, 'desde', desde) order by ncm_prefixo), '[]'::jsonb) from fiscal_ncm_pis_cofins_zero),
    'meses', v_meses, 'gerado_em', now());
end $function$;

revoke all on function public.fiscal_creditos(text) from public, anon;
grant execute on function public.fiscal_creditos(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Dados de partida
-- ---------------------------------------------------------------------------
-- Recibos da EFD de out/2026 da ACZ (EFD ICMS/IPI transmitida em 19/11/2026; EFD-Contribuições em 23/11/2026)
insert into public.fiscal_efd_declarado (emitente_id, competencia, icms_debitos, icms_creditos, icms_recolher, icms_saldo_credor,
  difal_recolher, fcp_recolher, pis_apurado, pis_credito_disponivel, pis_recolher, pis_saldo_credor,
  cofins_apurado, cofins_credito_disponivel, cofins_recolher, cofins_saldo_credor, fonte, criado_por)
select id, date '2026-10-01', 55476.98, 31305.24, 0, 82371.46, 11308.18, 532.44,
  2370.52, 5055.23, 0, 2684.71, 10918.74, 23288.27, 0, 12369.53,
  'Recibos de entrega da EFD ICMS/IPI e da EFD-Contribuições de 10/2026', 'Renan (recibos enviados em 07/dez/2026)'
from public.nfe_emitente where apelido = 'acz'
on conflict (emitente_id, competencia) do nothing;

-- Fornecedores sem ordem de compra no sistema, pelo que as notas trazem (out-dez/2026)
insert into public.fiscal_credito_fornecedor (emit_doc, nome, classe, motivo, por) values
  ('07066784000108', 'GESOPLAST EMBALAGENS LTDA', 'insumo', 'saco impresso da areia (embalagem do produto)', 'carga inicial 07/dez/2026'),
  ('52651610000159', 'BRUNEPACK COMERCIO DE EMBALAGENS', 'insumo', 'sacos plásticos de embalagem', 'carga inicial 07/dez/2026'),
  ('03968742000101', 'PLASTIPACK BRASIL EMBALAGENS', 'insumo', 'tampas de embalagem', 'carga inicial 07/dez/2026'),
  ('60778123000180', 'RACKPLASTIC EMBALAGENS PLASTICAS', 'insumo', 'embalagens', 'carga inicial 07/dez/2026'),
  ('48126622000197', 'L2D COMERCIO DE ETIQUETAS', 'insumo', 'etiquetas de produto', 'carga inicial 07/dez/2026'),
  ('69085384000199', 'CAT HUGS LTDA', 'mercadoria', 'areia para revenda', 'carga inicial 07/dez/2026'),
  ('05414466000157', 'D.F.J. AUTOMACAO COMERCIAL LTDA', 'ativo', 'máquinas (seladora, dosadora): crédito em parcelas, fora desta conta', 'carga inicial 07/dez/2026')
on conflict (emit_doc) do nothing;

-- PIS/COFINS a zero nas vendas (ligado em 07/dez/2026, OK do dono): só o que a lei zera. 3302 e 2309 ficam tributados até o contador responder.
insert into public.fiscal_ncm_pis_cofins_zero (ncm_prefixo, motivo, confirmado_por)
select p, m, 'Renan (07/dez/2026); falta o contador confirmar' from (values
  ('110620', 'Farinha de mandioca (areias de mandioca): alíquota zero, Lei 10.925/2004 art. 1º V'),
  ('3306', 'Higiene bucal (creme dental, dedeira): alíquota zero, Lei 10.925/2004 art. 1º XXVII'),
  ('3303', 'Perfumaria: zero na revenda, Lei 10.147/2000 art. 2º'),
  ('3304', 'Produtos de beleza: zero na revenda, Lei 10.147/2000 art. 2º'),
  ('3305', 'Shampoo e preparações capilares: zero na revenda, Lei 10.147/2000 art. 2º (marca própria por encomenda: conferir)'),
  ('3307', 'Higiene e toucador: zero na revenda, Lei 10.147/2000 art. 2º'),
  ('34011190', 'Sabões de toucador: zero na revenda, Lei 10.147/2000 art. 2º'),
  ('34012010', 'Sabões de toucador: zero na revenda, Lei 10.147/2000 art. 2º'),
  ('3808', 'Defensivos (posição 38.08): alíquota zero, Lei 10.925/2004 art. 1º II'),
  ('1209', 'Sementes para semeadura: alíquota zero, Lei 10.925/2004 art. 1º III'),
  ('31', 'Adubos e fertilizantes (capítulo 31): alíquota zero, Lei 10.925/2004 art. 1º I'),
  ('300230', 'Código 3002.30: alíquota zero, Lei 10.925/2004 art. 1º VII')
) t(p, m) on conflict (ncm_prefixo) do nothing;
