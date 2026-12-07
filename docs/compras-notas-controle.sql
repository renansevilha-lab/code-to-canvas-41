-- =============================================================================
-- Compras › Notas de entrada: INDICADORES por nota (07/dez/2026, pedido do dono: "identificadores
-- na aba de Notas de Entrada, para marcar se o estoque já foi lançado, se as contas foram lançadas
-- e etc."; caso real: NFs 990/991 da Milhão já tinham entrado como matéria-prima em 04/12 e a aba
-- mostrava "sem ordem").
--
-- 1) compras_nota_controle — marcações MANUAIS por nota (chave_ref = chave de acesso, ou
--    'tiny:<tiny_id>' quando a nota do Tiny não tem chave): estoque lançado no Tiny e contas
--    lançadas, com data e quem. Vale para notas do Tiny e para as que só estão na Receita.
-- 2) view_compras_nota_controle (security_invoker) — uma linha por nota da aba (Tiny válidas ou
--    "não é compra" + só na Receita), filtrável por `dia`:
--      · matéria-prima: entradas da Produção (producao_entrada) pela chave ou número + CNPJ —
--        big bags, kg, valor, custo médio/kg, recebimento, nomes das matérias-primas;
--      · contas a pagar do Tiny casadas pelo número da NF na descrição + CNPJ (a mesma regra da
--        view_cp_parcela_origem, sem reler as 21 mil notas: ~100 ms para 90 dias): parcelas,
--        valor, pago, em aberto e próximo vencimento;
--      · as marcações manuais acima.
-- 3) view_compras_notas_entrada ganha no fim a coluna `materia_prima` (a nota já entrou na
--    Produção) — o contador "sem ordem" do Quadro passa a não contar essas notas.
-- Migração: compras_notas_controle
-- =============================================================================

begin;

create table if not exists public.compras_nota_controle (
  chave_ref text primary key,
  estoque_lancado_em timestamptz,
  estoque_lancado_por text,
  contas_lancadas_em timestamptz,
  contas_lancadas_por text,
  atualizado_em timestamptz not null default now()
);
comment on table public.compras_nota_controle is
  'Marcações manuais por nota de entrada (aba Notas de entrada): estoque lançado no Tiny e contas lançadas. chave_ref = chave de acesso ou tiny:<tiny_id>.';
alter table public.compras_nota_controle enable row level security;
drop policy if exists app_logado on public.compras_nota_controle;
create policy app_logado on public.compras_nota_controle for all to authenticated using (true) with check (true);
grant select, insert, update, delete on public.compras_nota_controle to authenticated;

create or replace view public.view_compras_nota_controle with (security_invoker = true) as
with notas as (
  select coalesce(nullif(n.chave_acesso, ''), 'tiny:' || n.tiny_id) as chave_ref,
         nullif(n.chave_acesso, '') as chave,
         nullif(regexp_replace(coalesce(n.numero, ''), '\D', '', 'g'), '')::bigint as numero,
         regexp_replace(coalesce(n.fornecedor_cnpj, ''), '\D', '', 'g') as cnpj,
         n.data_emissao as dia
    from compras_nf_entrada n
   where (not n.ignorar or n.nao_compra_em is not null)
  union all
  select r.chave, r.chave,
         nullif(substr(r.chave, 26, 9), '')::bigint,
         regexp_replace(coalesce(r.emit_doc, ''), '\D', '', 'g'),
         (r.dh_emi at time zone 'America/Sao_Paulo')::date
    from nfe_recebidas r
   where not exists (select 1 from compras_nf_entrada x where x.chave_acesso = r.chave)
),
cp as materialized (
  select (regexp_match(c.descricao, '\m(?:nf|nota fiscal)\M\s*(?:n\s*[ºo°]\.?\s*|l\s+)?(\d+)', 'i'))[1]::bigint as nf_num,
         regexp_replace(coalesce(c.fornecedor_cnpj_cpf, ''), '\D', '', 'g') as cnpj,
         c.valor_total, c.valor_pago, c.status, c.data_vencimento
    from contas_pagar c
   where c.status <> 'cancelada'
)
select nt.chave_ref,
       nt.dia,
       nullif(mp.bags, 0) as mp_bags,
       mp.kg as mp_kg,
       mp.valor as mp_valor,
       round(mp.valor / nullif(mp.kg, 0), 4) as mp_custo_kg,
       mp.recebido as mp_recebido_em,
       mp.insumos as mp_insumos,
       nullif(cpa.parcelas, 0) as cp_parcelas,
       cpa.valor as cp_valor,
       cpa.pago as cp_pago,
       cpa.abertas as cp_abertas,
       cpa.prox as cp_proximo_vencimento,
       k.estoque_lancado_em, k.estoque_lancado_por,
       k.contas_lancadas_em, k.contas_lancadas_por
  from notas nt
  left join lateral (
    select count(*) as bags, sum(e.quantidade) as kg, sum(e.quantidade * e.custo_un) as valor,
           max(e.recebido_em) as recebido, string_agg(distinct i.nome, ' · ') as insumos
      from producao_entrada e
      left join producao_insumo i on i.id = e.insumo_id
     where (nt.chave is not null and e.nf_chave = nt.chave)
        or (nt.numero is not null and ltrim(coalesce(e.nf_numero, ''), '0') = nt.numero::text
            and regexp_replace(coalesce(e.fornecedor_cnpj, ''), '\D', '', 'g') = nt.cnpj)
  ) mp on true
  left join lateral (
    select count(*) as parcelas, sum(c.valor_total) as valor, sum(coalesce(c.valor_pago, 0)) as pago,
           count(*) filter (where c.status = 'aberto') as abertas,
           min(c.data_vencimento) filter (where c.status = 'aberto') as prox
      from cp c
     where nt.cnpj <> '' and c.nf_num = nt.numero and c.cnpj = nt.cnpj
  ) cpa on true
  left join compras_nota_controle k on k.chave_ref = nt.chave_ref;

grant select on public.view_compras_nota_controle to authenticated;

-- 3) view_compras_notas_entrada: mesma definição + materia_prima no fim
create or replace view public.view_compras_notas_entrada with (security_invoker = true) as
 SELECT n.tiny_id,
    n.numero,
    n.serie,
    n.chave_acesso,
    n.data_emissao,
    n.data_inclusao,
    n.situacao,
    n.fornecedor_id,
    n.fornecedor_nome,
    n.fornecedor_cnpj,
    n.valor,
    n.valor_produtos,
    n.valor_frete,
    n.itens_qtd,
    n.match_metodo,
    n.conciliado_por,
    n.conciliado_em,
    n.ignorar,
    n.nao_compra_em,
    n.nao_compra_por,
    COALESCE(n.ordem_tiny_id, ap.tiny_id) AS ordem_tiny_id,
    n.ordem_tiny_id IS NULL AND ap.tiny_id IS NOT NULL AS ligada_pelo_app,
    o.numero AS ordem_numero,
    o.kanban_status,
    o.recebido_em,
    o.estoque_lancado_em,
    o.contas_lancadas_em,
    EXISTS ( SELECT 1
           FROM producao_entrada e
          WHERE (n.chave_acesso IS NOT NULL AND n.chave_acesso <> ''::text AND e.nf_chave = n.chave_acesso)
             OR (ltrim(COALESCE(e.nf_numero, ''::text), '0'::text) = ltrim(COALESCE(n.numero, ''::text), '0'::text)
                 AND ltrim(COALESCE(n.numero, ''::text), '0'::text) <> ''::text
                 AND regexp_replace(COALESCE(e.fornecedor_cnpj, ''::text), '\D'::text, ''::text, 'g'::text) = regexp_replace(COALESCE(n.fornecedor_cnpj, ''::text), '\D'::text, ''::text, 'g'::text))) AS materia_prima
   FROM compras_nf_entrada n
     LEFT JOIN LATERAL ( SELECT x.tiny_id
           FROM compras_ordens x
          WHERE n.ordem_tiny_id IS NULL AND x.tiny_id < 0 AND x.kanban_status <> 'excluida'::text AND (x.nf_numero = n.chave_acesso OR x.numero = ('NF-'::text || ltrim(n.numero, '0'::text))) AND upper("left"(COALESCE(x.fornecedor_nome, ''::text), 10)) = upper("left"(COALESCE(n.fornecedor_nome, ''::text), 10))
         LIMIT 1) ap ON true
     LEFT JOIN compras_ordens o ON o.tiny_id = COALESCE(n.ordem_tiny_id, ap.tiny_id);

commit;

-- =============================================================================
-- ROLLBACK
-- =============================================================================
/*
begin;
drop view if exists public.view_compras_nota_controle;
drop table if exists public.compras_nota_controle;
-- view_compras_notas_entrada sem a coluna materia_prima (é a última; DROP + CREATE porque
-- CREATE OR REPLACE não tira coluna):
drop view public.view_compras_notas_entrada;
create view public.view_compras_notas_entrada with (security_invoker = true) as
 SELECT n.tiny_id, n.numero, n.serie, n.chave_acesso, n.data_emissao, n.data_inclusao, n.situacao, n.fornecedor_id,
    n.fornecedor_nome, n.fornecedor_cnpj, n.valor, n.valor_produtos, n.valor_frete, n.itens_qtd, n.match_metodo,
    n.conciliado_por, n.conciliado_em, n.ignorar, n.nao_compra_em, n.nao_compra_por,
    COALESCE(n.ordem_tiny_id, ap.tiny_id) AS ordem_tiny_id,
    n.ordem_tiny_id IS NULL AND ap.tiny_id IS NOT NULL AS ligada_pelo_app,
    o.numero AS ordem_numero, o.kanban_status, o.recebido_em, o.estoque_lancado_em, o.contas_lancadas_em
   FROM compras_nf_entrada n
     LEFT JOIN LATERAL ( SELECT x.tiny_id FROM compras_ordens x
          WHERE n.ordem_tiny_id IS NULL AND x.tiny_id < 0 AND x.kanban_status <> 'excluida'::text AND (x.nf_numero = n.chave_acesso OR x.numero = ('NF-'::text || ltrim(n.numero, '0'::text))) AND upper("left"(COALESCE(x.fornecedor_nome, ''::text), 10)) = upper("left"(COALESCE(n.fornecedor_nome, ''::text), 10))
         LIMIT 1) ap ON true
     LEFT JOIN compras_ordens o ON o.tiny_id = COALESCE(n.ordem_tiny_id, ap.tiny_id);
grant all on public.view_compras_notas_entrada to authenticated, service_role;
commit;
*/
