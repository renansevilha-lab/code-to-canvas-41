-- Custo fixo editável como planilha (02/dez/2026, pedido do dono no Painel financeiro).
-- dre_custo_fixo_valor = valor DIGITADO para (categoria, fornecedor/grupo, mês). O que foi digitado é o que conta:
-- os lançamentos do Tiny continuam aparecendo no detalhe, e entra uma linha "ajuste_manual" com a diferença
-- (digitado − sistema), de modo que a soma do fornecedor no mês = valor digitado. Apagar a célula = volta ao sistema.
-- view_dre_despesas_detalhe_sistema = a definição que existia (lançamentos + recorrentes + bônus).
-- view_dre_custo_fixo_ajuste = digitado × sistema por célula.
-- Conferido: com a tabela vazia, view_dre_mensal / view_dre_despesas / view_dre_despesas_detalhe idênticos (md5).
-- Fluxo de caixa não muda (não lê esses valores).
-- Desfazer: recriar view_dre_despesas e view_dre_despesas_detalhe com as definições guardadas em debug_fulfillment
-- (modulo 'dre-planilha-antes'), depois drop view view_dre_custo_fixo_ajuste, view_dre_despesas_detalhe_sistema e
-- drop table dre_custo_fixo_valor.

set local lock_timeout = '4s';

insert into debug_fulfillment (modulo, etapa, resultado)
select 'dre-planilha-antes', v, jsonb_build_object('def', pg_get_viewdef(v::regclass, true))
from unnest(array['view_dre_despesas','view_dre_despesas_detalhe']) v;

create temp table _antes on commit drop as
select 'mensal' k, md5(string_agg(t::text, '|' order by t::text)) h from public.view_dre_mensal t
union all select 'desp', md5(string_agg(t::text, '|' order by t::text)) from public.view_dre_despesas t
union all select 'det', md5(string_agg(t::text, '|' order by t::text)) from public.view_dre_despesas_detalhe t;

create table public.dre_custo_fixo_valor (
  categoria text not null,
  grupo text not null,
  mes text not null check (mes ~ '^\d{4}-\d{2}$'),
  valor numeric(14,2) not null,
  por text,
  em timestamptz not null default now(),
  primary key (categoria, grupo, mes)
);
comment on table public.dre_custo_fixo_valor is 'Custo fixo digitado no Painel financeiro (planilha): o valor da célula substitui o do sistema no DRE';
alter table public.dre_custo_fixo_valor enable row level security;
create policy financeiro_tudo on public.dre_custo_fixo_valor for all to authenticated
  using ((select tem_modulo('financeiro'))) with check ((select tem_modulo('financeiro')));
revoke all on public.dre_custo_fixo_valor from anon;
grant select, insert, update, delete on public.dre_custo_fixo_valor to authenticated, service_role;

do $x$
declare d text;
begin
  d := rtrim(pg_get_viewdef('public.view_dre_despesas_detalhe'::regclass, true), E'; \n');
  execute 'create view public.view_dre_despesas_detalhe_sistema as ' || d;
end $x$;
revoke all on public.view_dre_despesas_detalhe_sistema from anon;
grant select on public.view_dre_despesas_detalhe_sistema to authenticated, service_role;

create view public.view_dre_custo_fixo_ajuste as
select v.mes, v.categoria, v.grupo, v.valor as valor_digitado,
       coalesce(s.total, 0)::numeric as valor_sistema,
       (v.valor - coalesce(s.total, 0))::numeric as ajuste, v.por, v.em
from public.dre_custo_fixo_valor v
left join (
  select d.mes, d.categoria, d.grupo, sum(d.valor_total) as total
  from public.view_dre_despesas_detalhe_sistema d
  where not d.excluida
  group by 1, 2, 3
) s on s.mes = v.mes and s.categoria = v.categoria and s.grupo = v.grupo;
revoke all on public.view_dre_custo_fixo_ajuste from anon;
grant select on public.view_dre_custo_fixo_ajuste to authenticated, service_role;

create or replace view public.view_dre_despesas_detalhe as
select s.mes, s.categoria, s.fornecedor_nome, s.descricao, s.valor_total::numeric(14,2) as valor_total, s.data_vencimento, s.data_pagamento,
       s.status, s.tiny_id, s.excluida, s.grupo
from public.view_dre_despesas_detalhe_sistema s
union all
select a.mes, a.categoria, a.grupo,
       'Ajuste: valor digitado no Painel financeiro (' || a.por || ')',
       a.ajuste::numeric(14,2), null::date, null::date, 'ajuste_manual', null::bigint, false, a.grupo
from public.view_dre_custo_fixo_ajuste a
where a.ajuste <> 0;

do $x$
declare d text; procure text := E'FROM bonus) x'; n int;
begin
  d := pg_get_viewdef('public.view_dre_despesas'::regclass, true);
  n := (length(d) - length(replace(d, procure, ''))) / length(procure);
  if n <> 1 then raise exception 'view_dre_despesas: trecho apareceu % vez(es)', n; end if;
  d := replace(d, procure, E'FROM bonus\n        UNION ALL\n         SELECT a.mes, a.categoria, a.ajuste AS valor_total FROM view_dre_custo_fixo_ajuste a WHERE a.ajuste <> 0::numeric) x');
  execute 'create or replace view public.view_dre_despesas as ' || d;
end $x$;

do $x$
declare r record; h text;
begin
  for r in select * from _antes loop
    execute case r.k
      when 'mensal' then 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_dre_mensal t'
      when 'desp' then 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_dre_despesas t'
      else 'select md5(string_agg(t::text, ''|'' order by t::text)) from public.view_dre_despesas_detalhe t' end into h;
    if h is distinct from r.h then raise exception 'resultado mudou em %', r.k; end if;
  end loop;
end $x$;
