-- Custo fixo: "Todo mês" passa a VALER no lugar dos lançamentos do Tiny (02/dez/2026, pedido do dono:
-- valor fixo por mês para o pessoal; os valores ficam nas regras do banco, não neste arquivo).
-- Antes: a regra com grupo_ref só entrava nos meses SEM lançamento real do fornecedor (o real ganhava).
-- Agora: em todo mês da regra (mes_inicio até mes_fim ou o mês atual) o valor da regra é o que conta para
-- aquele fornecedor; os lançamentos continuam no detalhe e entra um ajuste com a diferença (igual à célula
-- digitada). Célula digitada no mês continua valendo mais que a regra.
-- Bônus de produção pago pelo Tiny (descrição com "bônus") NÃO é substituído: ele continua contando e é
-- abatido pela linha "Bônus de produção (já no CMV)" como sempre — senão o bônus sairia duas vezes.
-- Só muda view_dre_custo_fixo_ajuste (+ coluna da_regra no fim) e o texto do ajuste no detalhe.
-- Desfazer: recriar as duas views com as definições em debug_fulfillment (modulo 'dre-regra-substitui-antes');
-- a coluna da_regra exige drop/create da view_dre_custo_fixo_ajuste e das que dependem dela.

set local lock_timeout = '4s';

insert into debug_fulfillment (modulo, etapa, resultado)
select 'dre-regra-substitui-antes', v, jsonb_build_object('def', pg_get_viewdef(v::regclass, true))
from unnest(array['view_dre_custo_fixo_ajuste','view_dre_despesas_detalhe']) v;

create or replace view public.view_dre_custo_fixo_ajuste as
with regra as (
  select to_char(gs.m, 'YYYY-MM') as mes, g.categoria, g.grupo_ref as grupo, g.valor,
         'todo mês'::text as por, g.atualizado_em as em
  from public.dre_gastos_recorrentes g
  cross join lateral generate_series(
    to_date(g.mes_inicio || '-01', 'YYYY-MM-DD')::timestamptz,
    least(coalesce(to_date(g.mes_fim || '-01', 'YYYY-MM-DD'), date_trunc('month', now() at time zone 'America/Sao_Paulo')::date),
          date_trunc('month', now() at time zone 'America/Sao_Paulo')::date)::timestamptz,
    '1 mon') gs(m)
  where g.grupo_ref is not null
), alvo as (
  select v.mes, v.categoria, v.grupo, v.valor, v.por, v.em, false as da_regra from public.dre_custo_fixo_valor v
  union all
  select r.mes, r.categoria, r.grupo, r.valor, r.por, r.em, true from regra r
  where not exists (select 1 from public.dre_custo_fixo_valor v where v.mes = r.mes and v.categoria = r.categoria and v.grupo = r.grupo)
)
select a.mes, a.categoria, a.grupo, a.valor as valor_digitado,
       coalesce(s.total, 0)::numeric as valor_sistema,
       (a.valor - coalesce(case when a.da_regra then s.total_sem_bonus else s.total end, 0))::numeric as ajuste,
       a.por, a.em, a.da_regra
from alvo a
left join (
  select d.mes, d.categoria, d.grupo, sum(d.valor_total) as total,
         coalesce(sum(d.valor_total) filter (where coalesce(d.descricao, '') !~* 'b[oô]nus'), 0) as total_sem_bonus
  from public.view_dre_despesas_detalhe_sistema d
  where not d.excluida
  group by 1, 2, 3
) s on s.mes = a.mes and s.categoria = a.categoria and s.grupo = a.grupo;

create or replace view public.view_dre_despesas_detalhe as
select s.mes, s.categoria, s.fornecedor_nome, s.descricao, s.valor_total::numeric(14,2) as valor_total, s.data_vencimento, s.data_pagamento,
       s.status, s.tiny_id, s.excluida, s.grupo
from public.view_dre_despesas_detalhe_sistema s
union all
select a.mes, a.categoria, a.grupo,
       case when a.da_regra then 'Ajuste: valor fixo de todo mês (Painel financeiro)'
            else 'Ajuste: valor digitado no Painel financeiro (' || coalesce(a.por, '?') || ')' end,
       a.ajuste::numeric(14,2), null::date, null::date, 'ajuste_manual', null::bigint, false, a.grupo
from public.view_dre_custo_fixo_ajuste a
where a.ajuste <> 0;
