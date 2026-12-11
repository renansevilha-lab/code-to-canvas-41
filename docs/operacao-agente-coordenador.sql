-- Agente de OPERAÇÃO, parte 2: liga o relatório da Operação ao coordenador e agenda a rotina diária.
-- Rodar depois de docs/operacao-agente.sql. Desfazer: ver o cabeçalho daquele arquivo.

-- 4) O coordenador passa a ler as decisões da Operação (3 trocas na função no ar; cada trecho tem de existir uma vez) ----
do $do$
declare v_def text; v_novo text; v_n int;
begin
  v_def := pg_get_functiondef('public.coordenador_candidatas(date)'::regprocedure);
  if position('ope jsonb' in v_def) > 0 then raise notice 'coordenador_candidatas já lê a operação'; return; end if;
  insert into debug_fulfillment (modulo, etapa, status_http, resultado) values ('operacao-agente-ddl', 'coordenador_candidatas_antes', 200, jsonb_build_object('def', v_def));
  v_novo := v_def;

  v_n := (length(v_novo) - length(replace(v_novo, 'ten jsonb; pos jsonb;', ''))) / length('ten jsonb; pos jsonb;');
  if v_n <> 1 then raise exception 'troca 1: trecho aparece % vez(es)', v_n; end if;
  v_novo := replace(v_novo, 'ten jsonb; pos jsonb;', 'ten jsonb; pos jsonb; ope jsonb;');

  v_n := (length(v_novo) - length(replace(v_novo, $t$where r1.agente = 'tendencias' and r1.data_referencia = p_dia;$t$, ''))) / length($t$where r1.agente = 'tendencias' and r1.data_referencia = p_dia;$t$);
  if v_n <> 1 then raise exception 'troca 2: trecho aparece % vez(es)', v_n; end if;
  v_novo := replace(v_novo, $t$where r1.agente = 'tendencias' and r1.data_referencia = p_dia;$t$,
    $t$where r1.agente = 'tendencias' and r1.data_referencia = p_dia;
  select r1.resumo into ope from relatorios_agentes r1 where r1.agente = 'operacao' and r1.data_referencia = p_dia;$t$);

  v_n := (length(v_novo) - length(replace(v_novo, $t$with ordinality t(d, o) where o <= 6$t$, ''))) / length($t$with ordinality t(d, o) where o <= 6$t$);
  if v_n <> 1 then raise exception 'troca 3: trecho aparece % vez(es)', v_n; end if;
  v_novo := replace(v_novo, $t$with ordinality t(d, o) where o <= 6$t$,
    $t$with ordinality t(d, o) where o <= 6
    union all
    select 'operacao', d, o from jsonb_array_elements(coalesce(ope -> 'decisoes', '[]'::jsonb)) with ordinality t(d, o) where o <= 12$t$);

  v_n := (length(v_novo) - length(replace(v_novo, $t$d_prazo := nullif(r.d ->> 'prazo', '')::date; d_nota := null;$t$, ''))) / length($t$d_prazo := nullif(r.d ->> 'prazo', '')::date; d_nota := null;$t$);
  if v_n <> 1 then raise exception 'troca 4: trecho aparece % vez(es)', v_n; end if;
  v_novo := replace(v_novo, $t$d_prazo := nullif(r.d ->> 'prazo', '')::date; d_nota := null;$t$,
    $t$d_prazo := nullif(r.d ->> 'prazo', '')::date; d_nota := nullif(r.d ->> 'nota', '');$t$);

  execute v_novo;
end $do$;

-- 5) Todo dia às 08h32 de Brasília, antes do coordenador (08h45) ----------------------------------------------------------
select cron.schedule('operacao-gerar', '32 11 * * *', $$select public.operacao_gerar()$$);

-- 6) Um caso por produto: a decisão de COMPRA de um produto avisa quando ainda há anúncio aberto vendendo ele sem saldo
--    (o dado vem do relatório da Operação do dia). Troca de um trecho da função no ar; roda uma vez.
do $do$
declare v_def text; v_novo text; v_n int;
begin
  v_def := pg_get_functiondef('public.coordenador_candidatas(date)'::regprocedure);
  if position('vendendo este produto sem saldo' in v_def) > 0 then raise notice 'já aplicado'; return; end if;
  if position('ope jsonb' in v_def) = 0 then raise exception 'rode antes as trocas do item 4'; end if;
  v_n := (length(v_def) - length(replace(v_def, $t$comprar o mínimo.' end;$t$, ''))) / length($t$comprar o mínimo.' end;$t$);
  if v_n <> 1 then raise exception 'troca 5: trecho aparece % vez(es)', v_n; end if;
  v_novo := replace(v_def, $t$comprar o mínimo.' end;$t$, $t$comprar o mínimo.' end;
    d_nota := nullif(concat_ws(' ',
      (select format('Ainda há %s anúncio%s aberto%s na Shopee vendendo este produto sem saldo (%s pedidos em 3 dias): fechar o estoque dele%s até chegar.',
                e ->> 'n_anuncios', case when (e ->> 'n_anuncios')::int = 1 then '' else 's' end, case when (e ->> 'n_anuncios')::int = 1 then '' else 's' end,
                e ->> 'ped3', case when (e ->> 'n_anuncios')::int = 1 then '' else 's' end)
         from jsonb_array_elements(coalesce(ope -> 'estoque_sem_saldo', '[]'::jsonb)) e where e ->> 'sku' = r.sku limit 1),
      d_nota), '');$t$);
  execute v_novo;
end $do$;
