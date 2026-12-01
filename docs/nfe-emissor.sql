-- Emissor próprio de NF-e (01/dez/2026) — tabelas de regras fiscais, numeração e fila.
-- Migração: nfe_emissor_01_tabelas. Regras copiadas das notas reais do Tiny (ACZ, série 20, ago–nov/2026)
-- e conferidas item a item (8.252 itens de venda e 1.124 de devolução de nov/2026, zero diferenças).
--
-- ROLLBACK:
--   drop function if exists nfe_calcular_item(bigint,text,text,text,text,text,numeric,date);
--   drop function if exists nfe_proximo_numero(bigint);
--   drop table if exists nfe_evento, nfe_emissao, nfe_regra_ncm, nfe_regra_uf, nfe_regra_operacao, nfe_emitente;

create table nfe_emitente (
  id bigint generated always as identity primary key,
  apelido text not null unique,                -- 'acz'
  cnpj text not null unique,
  razao_social text not null,
  ie text, crt smallint not null,              -- 3 = regime normal (Lucro Real)
  uf text not null, endereco jsonb,            -- preenchido a partir de um XML real
  serie integer not null,
  proximo_numero integer not null default 1,
  ambiente smallint not null default 2,        -- 2 = testes da SEFAZ, 1 = produção
  ativo boolean not null default true,
  criado_em timestamptz not null default now()
);

create table nfe_regra_operacao (
  emitente_id bigint not null references nfe_emitente(id),
  operacao text not null,                      -- 'venda' | 'devolucao'
  natureza text not null,
  tp_nf smallint not null, fin_nfe smallint not null,
  cfop_interno text not null, cfop_interestadual text not null,
  cst_pis text not null, cst_cofins text not null,
  p_pis numeric not null, p_cofins numeric not null,
  primary key (emitente_id, operacao)
);

create table nfe_regra_uf (
  emitente_id bigint not null references nfe_emitente(id),
  uf text not null,
  aliq_interna numeric not null,               -- alíquota interna do estado de destino
  aliq_interestadual numeric,                  -- saindo do estado do emitente (nulo no próprio estado)
  fcp numeric not null default 0,
  primary key (emitente_id, uf)
);

create table nfe_regra_ncm (
  id bigint generated always as identity primary key,
  emitente_id bigint not null references nfe_emitente(id),
  ncm text not null,
  uf text,                                     -- nulo = qualquer destino
  operacoes text[] not null default '{venda}',
  cst_icms text not null,
  motivo text,
  vigencia_inicio date not null default '2000-01-01'
);

create table nfe_emissao (
  id uuid primary key default gen_random_uuid(),
  emitente_id bigint not null references nfe_emitente(id),
  operacao text not null,
  canal text, pedido_ref text not null,        -- id do pedido no marketplace (sempre texto)
  ref_chave text,                              -- devolução: chave da nota de venda
  ambiente smallint not null,
  serie integer, numero integer, chave text unique,
  estado text not null default 'pendente',     -- pendente|montada|assinada|enviada|autorizada|rejeitada|cancelada|inutilizada|erro
  c_stat text, x_motivo text, protocolo text, recibo text,
  dados jsonb not null default '{}'::jsonb,    -- destinatário, itens e totais usados para montar o XML
  v_nf numeric,
  xml_path text,
  tentativas integer not null default 0, proxima_em timestamptz,
  criado_por text, criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now(),
  autorizada_em timestamptz,
  unique (emitente_id, ambiente, operacao, pedido_ref)   -- uma nota por pedido: nunca em dobro
);
create index nfe_emissao_estado on nfe_emissao (estado, proxima_em);

create table nfe_evento (
  id bigint generated always as identity primary key,
  emissao_id uuid references nfe_emissao(id),
  emitente_id bigint not null references nfe_emitente(id),
  tipo text not null,                          -- cancelamento|carta_correcao|inutilizacao
  sequencia smallint not null default 1,
  estado text not null default 'pendente',
  c_stat text, x_motivo text, protocolo text,
  dados jsonb not null default '{}'::jsonb, xml_path text,
  criado_por text, criado_em timestamptz not null default now()
);

-- Acesso: o app só lê (módulo financeiro); quem grava são as funções do servidor. Nunca anon.
do $$ declare t text; begin
  foreach t in array array['nfe_emitente','nfe_regra_operacao','nfe_regra_uf','nfe_regra_ncm','nfe_emissao','nfe_evento'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('create policy ler_financeiro on %I for select to authenticated using (tem_modulo(''financeiro''))', t);
  end loop;
end $$;

-- Numeração: um número por chamada, sem repetir (trava a linha do emitente).
create function nfe_proximo_numero(p_emitente bigint) returns integer
language sql security definer set search_path = public as $$
  update nfe_emitente set proximo_numero = proximo_numero + 1 where id = p_emitente returning proximo_numero - 1;
$$;
revoke all on function nfe_proximo_numero(bigint) from public, anon, authenticated;
grant execute on function nfe_proximo_numero(bigint) to service_role;

-- Imposto de um item. Base = produto − desconto + frete + outras.
create function nfe_calcular_item(
  p_emitente bigint, p_operacao text, p_uf text, p_ind_ie text, p_ncm text, p_orig text, p_base numeric,
  p_dia date default (now() at time zone 'America/Sao_Paulo')::date
) returns jsonb language plpgsql stable set search_path = public as $$
declare e nfe_emitente; o nfe_regra_operacao; u nfe_regra_uf; uo nfe_regra_uf;
  interno boolean; v_cst text; v_p numeric; v_bc numeric; v_difal numeric := 0; v_fcp numeric := 0;
begin
  select * into e from nfe_emitente where id = p_emitente;
  select * into o from nfe_regra_operacao where emitente_id = p_emitente and operacao = p_operacao;
  select * into u from nfe_regra_uf where emitente_id = p_emitente and uf = p_uf;
  select * into uo from nfe_regra_uf where emitente_id = p_emitente and uf = e.uf;
  if e.id is null or o.emitente_id is null or u.uf is null then
    return jsonb_build_object('erro', 'sem regra para emitente/operação/estado ' || coalesce(p_uf,'?'));
  end if;
  interno := (p_uf = e.uf);
  select r.cst_icms into v_cst from nfe_regra_ncm r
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
  return jsonb_build_object(
    'cfop', case when interno then o.cfop_interno else o.cfop_interestadual end,
    'cst_icms', v_cst, 'p_icms', v_p, 'v_bc', v_bc, 'v_icms', round(v_bc * v_p / 100, 2),
    'aliq_interna_destino', u.aliq_interna, 'p_fcp', u.fcp, 'v_difal', v_difal, 'v_fcp', v_fcp,
    'cst_pis', o.cst_pis, 'p_pis', o.p_pis, 'v_pis', round(p_base * o.p_pis / 100, 2),
    'cst_cofins', o.cst_cofins, 'p_cofins', o.p_cofins, 'v_cofins', round(p_base * o.p_cofins / 100, 2));
end $$;
revoke all on function nfe_calcular_item(bigint,text,text,text,text,text,numeric,date) from public, anon;
grant execute on function nfe_calcular_item(bigint,text,text,text,text,text,numeric,date) to authenticated, service_role;

-- Dados iniciais: ACZ, série 26, ambiente de testes.
insert into nfe_emitente (apelido, cnpj, razao_social, crt, uf, serie, ambiente)
values ('acz', '37393638000140', 'ACZ PET ARTIGOS PARA ANIMAIS DE ESTIMACAO LTDA', 3, 'SP', 26, 2);

insert into nfe_regra_operacao
select id, 'venda', 'Venda de Mercadoria Nao Contribuinte - Lucro Real', 1, 1, '5102', '6108', '01', '01', 1.65, 7.6 from nfe_emitente where apelido = 'acz'
union all
select id, 'devolucao', 'Devolucao de Venda de Mercadoria - Lucro Real', 0, 4, '1202', '2202', '50', '50', 1.65, 7.6 from nfe_emitente where apelido = 'acz';

insert into nfe_regra_uf (emitente_id, uf, aliq_interna, aliq_interestadual, fcp)
select e.id, v.uf, v.ai, case when v.uf = 'SP' then null when v.uf in ('MG','PR','RS','SC','RJ') then 12 else 7 end, v.fcp
from nfe_emitente e, (values ('SP',18,0),('AC',19,0),('AL',20.5,1),('AM',20,0),('AP',18,0),('BA',20.5,0),('CE',20,0),('DF',20,0),
  ('ES',17,0),('GO',19,0),('MA',22,0),('MG',18,0),('MS',17,0),('MT',17,0),('PA',19,0),('PB',19,0),('PE',20,0),('PI',21,0),
  ('PR',19.5,0),('RJ',20,2),('RN',18,0),('RO',19.5,0),('RR',20,0),('RS',17,0),('SC',17,0),('SE',19,1),('TO',20,0)) v(uf, ai, fcp)
where e.apelido = 'acz';

-- Areia de mandioca dentro de SP: isenta (o Tiny passou a emitir assim em 25/11/2026). Só venda:
-- a devolução copia o imposto da nota de venda original.
insert into nfe_regra_ncm (emitente_id, ncm, uf, operacoes, cst_icms, motivo, vigencia_inicio)
select id, '11062000', 'SP', '{venda}', '40', 'Isenção em SP, confirmada pelo dono em 01/12/2026 (contador corrigiu no Tiny em 25/11)', '2026-11-25'
from nfe_emitente where apelido = 'acz';
