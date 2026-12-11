-- Organizador dos agentes + ADS estratégico + fila de pedidos ao Claude (11/dez/2026, pedido do dono).
-- Rodar à noite (DDL). Idempotente: pode rodar de novo.
-- Desfazer:
--   alter table agente_decisoes drop column if exists faixa, drop column if exists grupo, drop column if exists porque, drop column if exists org_em;
--   drop table if exists agente_pedidos_claude;
--   coordenador_candidatas: a definição de antes fica em debug_fulfillment (modulo 'organizador-ddl', etapa 'coordenador_candidatas_antes').

-- 1) O organizador (tarefa do Claude, 08h50) grava em cada decisão em que faixa ela entra, o grupo (produto ou assunto) e o porquê
alter table public.agente_decisoes
  add column if not exists faixa text check (faixa in ('agora', 'semana', 'acompanhar')),
  add column if not exists grupo text,
  add column if not exists porque text,
  add column if not exists org_em timestamptz;

-- 2) O coordenador passa a ler as decisões estratégicas do agente de ADS (resumo.estrategia.decisoes, no mesmo formato
--    das decisões de tendências/operação). Uma troca na função no ar; o trecho tem de existir uma vez.
do $do$
declare v_def text; v_novo text; v_n int; v_t text := $t$select 'operacao', d, o from jsonb_array_elements(coalesce(ope -> 'decisoes', '[]'::jsonb)) with ordinality t(d, o) where o <= 12$t$;
begin
  v_def := pg_get_functiondef('public.coordenador_candidatas(date)'::regprocedure);
  if position($t${estrategia,decisoes}$t$ in v_def) > 0 then raise notice 'coordenador_candidatas já lê a estratégia de ADS'; return; end if;
  insert into debug_fulfillment (modulo, etapa, status_http, resultado) values ('organizador-ddl', 'coordenador_candidatas_antes', 200, jsonb_build_object('def', v_def));
  v_n := (length(v_def) - length(replace(v_def, v_t, ''))) / length(v_t);
  if v_n <> 1 then raise exception 'troca: trecho aparece % vez(es)', v_n; end if;
  v_novo := replace(v_def, v_t, v_t || $t$
    union all
    select 'ads', d, o from jsonb_array_elements(coalesce(ads #> '{estrategia,decisoes}', '[]'::jsonb)) with ordinality t(d, o) where o <= 6$t$);
  execute v_novo;
end $do$;

-- 3) Fila de pedidos ao Claude, feitos pela tela de Decisões (mão dupla). Uma tarefa do Claude neste computador lê a fila,
--    faz a análise ou o rascunho e devolve a resposta aqui. Nada de marketplace, Tiny ou dinheiro é feito pela fila:
--    o que muda algo lá fora volta como caminho para o dono confirmar na tela.
create table if not exists public.agente_pedidos_claude (
  id bigint generated always as identity primary key,
  decisao_id bigint references public.agente_decisoes(id) on delete set null,
  texto text not null check (length(btrim(texto)) between 3 and 4000),
  por text,
  status text not null default 'fila' check (status in ('fila', 'trabalhando', 'pronto', 'erro', 'cancelado')),
  resposta text,
  resposta_html text,
  criado_em timestamptz not null default now(),
  iniciado_em timestamptz,
  concluido_em timestamptz
);
create index if not exists agente_pedidos_claude_status on public.agente_pedidos_claude (status, criado_em);
alter table public.agente_pedidos_claude enable row level security;
revoke all on public.agente_pedidos_claude from anon, public;
grant select, insert on public.agente_pedidos_claude to authenticated;
grant update (status) on public.agente_pedidos_claude to authenticated;
grant all on public.agente_pedidos_claude to service_role;
drop policy if exists pedidos_claude_ler on public.agente_pedidos_claude;
create policy pedidos_claude_ler on public.agente_pedidos_claude for select to authenticated using ((select tem_modulo('todos')));
drop policy if exists pedidos_claude_criar on public.agente_pedidos_claude;
create policy pedidos_claude_criar on public.agente_pedidos_claude for insert to authenticated with check ((select tem_modulo('todos')) and status = 'fila');
drop policy if exists pedidos_claude_cancelar on public.agente_pedidos_claude;
create policy pedidos_claude_cancelar on public.agente_pedidos_claude for update to authenticated
  using ((select tem_modulo('todos')) and status = 'fila') with check (status = 'cancelado');
