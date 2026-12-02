-- Custo fixo: "repetir todo mês" a partir de um fornecedor (02/dez/2026, pedido do dono no Painel financeiro).
-- dre_gastos_recorrentes ganha grupo_ref (= grupo do fornecedor no DRE, o mesmo de view_dre_despesas_detalhe.grupo).
-- Regra com grupo_ref conta em todo mês desde mes_inicio, MENOS nos meses em que já existe lançamento real
-- (não excluído) desse grupo: o real vale, a regra fica de fora. Assim não conta em dobro.
-- Regra sem grupo_ref (ex.: Claude) continua igual. O fluxo de caixa ignora as regras com grupo_ref
-- (a conta real do Tiny já entra lá quando é lançada).
-- Conferido: com nenhuma regra com grupo_ref, view_dre_mensal/despesas/detalhe/fluxo idênticos (md5).
-- Desfazer: recriar as 4 views com as definições guardadas em debug_fulfillment (modulo 'dre-recorrente-antes')
-- e depois `alter table dre_gastos_recorrentes drop column grupo_ref`.

begin;
set local lock_timeout = '4s';

insert into debug_fulfillment (modulo, etapa, resultado)
select 'dre-recorrente-antes', v, jsonb_build_object('def', pg_get_viewdef(v::regclass, true))
from unnest(array['view_dre_despesas','view_dre_despesas_detalhe','view_fluxo_caixa_eventos_live']) v;

create temp table _antes on commit drop as
select 'mensal' k, md5(string_agg(t::text, '|' order by t::text)) h from public.view_dre_mensal t
union all select 'desp', md5(string_agg(t::text, '|' order by t::text)) from public.view_dre_despesas t
union all select 'det', md5(string_agg(t::text, '|' order by t::text)) from public.view_dre_despesas_detalhe t
union all select 'fluxo', md5(string_agg(t::text, '|' order by t::text)) from public.view_fluxo_caixa_eventos_live t;

alter table public.dre_gastos_recorrentes add column if not exists grupo_ref text;
comment on column public.dre_gastos_recorrentes.grupo_ref is
  'Grupo do fornecedor no DRE. Preenchido = a regra só vale nos meses sem lançamento real desse grupo';

do $x$
declare
  v text; d text; procure text; troca text; esperado int; n int;
begin
  for v, procure, troca, esperado in values
    ('view_dre_despesas',
     E'COALESCE(o.excluir, false) AS excluida\n           FROM contas_pagar cp\n             LEFT JOIN dre_conta_override o ON o.tiny_id = cp.tiny_id\n',
     E'COALESCE(o.excluir, false) AS excluida,\n            COALESCE(fg.grupo, btrim(cp.fornecedor_nome)) AS grupo\n           FROM contas_pagar cp\n             LEFT JOIN dre_conta_override o ON o.tiny_id = cp.tiny_id\n             LEFT JOIN dre_fornecedor_grupo fg ON fg.fornecedor_nome = cp.fornecedor_nome\n', 1),
    ('view_dre_despesas',
     E'gs(m)\n        ), bonus AS (',
     E'gs(m)\n          WHERE g.grupo_ref IS NULL OR NOT (EXISTS ( SELECT 1 FROM base b2 WHERE NOT b2.excluida AND b2.grupo = g.grupo_ref AND b2.mes = to_char(gs.m, ''YYYY-MM''::text)))\n        ), bonus AS (', 1),
    ('view_dre_despesas_detalhe',
     E'g.descricao || '' (recorrente)''::text AS grupo',
     E'COALESCE(g.grupo_ref, g.descricao || '' (recorrente)''::text) AS grupo', 1),
    ('view_dre_despesas_detalhe',
     E'gs(m)\nUNION ALL',
     E'gs(m)\n  WHERE g.grupo_ref IS NULL OR NOT (EXISTS ( SELECT 1 FROM base b2 WHERE NOT b2.excluida AND b2.grupo = g.grupo_ref AND b2.mes = to_char(gs.m, ''YYYY-MM''::text)))\nUNION ALL', 1),
    ('view_fluxo_caixa_eventos_live',
     E'WHERE g.mes_inicio <= to_char(gs.m, ''YYYY-MM''::text)',
     E'WHERE g.grupo_ref IS NULL AND g.mes_inicio <= to_char(gs.m, ''YYYY-MM''::text)', 1)
  loop
    d := pg_get_viewdef(v::regclass, true);
    n := (length(d) - length(replace(d, procure, ''))) / length(procure);
    if n <> esperado then raise exception '%: trecho apareceu % vez(es), esperado %: %', v, n, esperado, left(procure, 80); end if;
    execute format('create or replace view public.%I as %s', v, replace(d, procure, troca));
  end loop;
end $x$;

do $x$
declare r record; h text;
begin
  for r in select * from _antes loop
    execute case r.k
      when 'mensal' then 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_dre_mensal t'
      when 'desp' then 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_dre_despesas t'
      when 'det' then 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_dre_despesas_detalhe t'
      else 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_fluxo_caixa_eventos_live t' end into h;
    if h is distinct from r.h then raise exception 'resultado mudou em %', r.k; end if;
  end loop;
end $x$;

commit;
