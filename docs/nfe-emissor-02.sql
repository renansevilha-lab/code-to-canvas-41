-- Emissor próprio de NF-e — 2ª migração (01/dez/2026): nfe_emissor_02_ibs_beneficio
-- Código de benefício fiscal por regra de NCM, dados fixos do emitente (endereço, IE, IBS/CBS, IPI, quem pode
-- baixar o XML) e o cálculo do item devolvendo também benefício, IPI e IBS/CBS. Tudo tirado das 4 notas
-- autorizadas no ambiente de testes em 01/dez (iguais às do Tiny).
--
-- ROLLBACK:
--   alter table nfe_regra_ncm drop column c_benef;
--   alter table nfe_emitente drop column config, drop column fantasia;
--   e recriar nfe_calcular_item pela versão de docs/nfe-emissor.sql

alter table nfe_regra_ncm add column c_benef text;
update nfe_regra_ncm set c_benef = 'SP011230' where ncm = '11062000' and uf = 'SP' and cst_icms = '40';

alter table nfe_emitente add column fantasia text, add column config jsonb not null default '{}'::jsonb;
update nfe_emitente set
  ie = '239232330119', fantasia = 'ACZ PET',
  endereco = '{"xLgr":"Rua Sao Cristovao","nro":"062","xBairro":"Jardim Sao Francisco","cMun":"3509007","xMun":"Caieiras","UF":"SP","CEP":"03545050","fone":"1127918795"}'::jsonb,
  config = '{"ibs":{"cst":"000","cclasstrib":"000001","p_ibs_uf":0.10,"p_ibs_mun":0,"p_cbs":0.90},"ipi":{"cenq":"999","cst":"50"},"aut_xml":["51036015000140"],"ind_pres":"2","ind_intermed":"0"}'::jsonb
where apelido = 'acz';

create or replace function nfe_calcular_item(
  p_emitente bigint, p_operacao text, p_uf text, p_ind_ie text, p_ncm text, p_orig text, p_base numeric,
  p_dia date default (now() at time zone 'America/Sao_Paulo')::date
) returns jsonb language plpgsql stable set search_path = public as $$
declare e nfe_emitente; o nfe_regra_operacao; u nfe_regra_uf; uo nfe_regra_uf;
  interno boolean; v_cst text; v_benef text; v_p numeric; v_bc numeric; v_icms numeric; v_difal numeric := 0; v_fcp numeric := 0;
  v_pis numeric; v_cofins numeric; ibs jsonb; b_ibs numeric;
begin
  select * into e from nfe_emitente where id = p_emitente;
  select * into o from nfe_regra_operacao where emitente_id = p_emitente and operacao = p_operacao;
  select * into u from nfe_regra_uf where emitente_id = p_emitente and uf = p_uf;
  select * into uo from nfe_regra_uf where emitente_id = p_emitente and uf = e.uf;
  if e.id is null or o.emitente_id is null or u.uf is null then
    return jsonb_build_object('erro', 'sem regra para emitente/operação/estado ' || coalesce(p_uf,'?'));
  end if;
  interno := (p_uf = e.uf);
  select r.cst_icms, r.c_benef into v_cst, v_benef from nfe_regra_ncm r
   where r.emitente_id = p_emitente and r.ncm = p_ncm and (r.uf is null or r.uf = p_uf)
     and p_operacao = any(r.operacoes) and r.vigencia_inicio <= p_dia
   order by (r.uf is not null) desc, r.vigencia_inicio desc limit 1;
  v_cst := coalesce(v_cst, '00');
  if v_cst = '00' then
    v_p := case when interno then uo.aliq_interna when p_orig in ('1','2','3','8') then 4 else u.aliq_interestadual end;
    v_bc := p_base;
    if not interno and p_ind_ie = '9' then
      v_difal := round(p_base * (u.aliq_interna - v_p) / 100, 2);
      v_fcp := round(p_base * u.fcp / 100, 2);
    end if;
  else
    v_p := 0; v_bc := 0;
  end if;
  v_icms := round(v_bc * v_p / 100, 2);
  v_pis := round(p_base * o.p_pis / 100, 2);
  v_cofins := round(p_base * o.p_cofins / 100, 2);
  -- IBS e CBS (reforma tributária): base = valor do item − ICMS − PIS − COFINS − diferencial − fundo de pobreza
  ibs := e.config->'ibs';
  b_ibs := p_base - v_icms - v_pis - v_cofins - v_difal - v_fcp;
  return jsonb_build_object(
    'cfop', case when interno then o.cfop_interno else o.cfop_interestadual end,
    'cst_icms', v_cst, 'c_benef', v_benef, 'p_icms', v_p, 'v_bc', v_bc, 'v_icms', v_icms,
    'aliq_interna_destino', u.aliq_interna, 'p_fcp', u.fcp, 'v_difal', v_difal, 'v_fcp', v_fcp,
    'cst_pis', o.cst_pis, 'p_pis', o.p_pis, 'v_pis', v_pis,
    'cst_cofins', o.cst_cofins, 'p_cofins', o.p_cofins, 'v_cofins', v_cofins,
    'ipi', case when e.config ? 'ipi' then jsonb_build_object('cenq', e.config->'ipi'->>'cenq', 'cst', e.config->'ipi'->>'cst',
                  'v_bc', case when p_operacao = 'venda' then p_base else 0 end) end,
    'ibs', case when ibs is not null then jsonb_build_object('cst', ibs->>'cst', 'cclasstrib', ibs->>'cclasstrib', 'v_bc', b_ibs,
                  'p_ibs_uf', (ibs->>'p_ibs_uf')::numeric, 'v_ibs_uf', round(b_ibs * (ibs->>'p_ibs_uf')::numeric / 100, 2),
                  'p_ibs_mun', (ibs->>'p_ibs_mun')::numeric, 'v_ibs_mun', round(b_ibs * (ibs->>'p_ibs_mun')::numeric / 100, 2),
                  'p_cbs', (ibs->>'p_cbs')::numeric, 'v_cbs', round(b_ibs * (ibs->>'p_cbs')::numeric / 100, 2)) end);
end $$;
