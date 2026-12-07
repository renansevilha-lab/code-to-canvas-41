-- =============================================================================
-- Produção: ficha com DUAS farinhas de big bag (07/dez/2026, pedido do dono).
-- Caso: 16069 "Areia Bumi Pet Milho e Mandioca 4kg" = 50% Milho FECOMIX (Milhão) — média + 50% farinha de
-- mandioca MARROM (Lotus) — fina. Até aqui a ficha só aceitava UMA farinha (a "mistura" do sistema é para
-- pacote de produto comprado do Tiny, como o tofu do 16640), então o custo e o consumo do 16069 saíam 100% milho.
--   * producao_parametros.farinha2_id / farinha2_pct: segunda farinha e o % do saco que ela ocupa (0 < % < 100).
--     Não convive com a mistura de pacote (mistura_insumo_id) — uma coisa ou outra.
--   * producao_ordem.entrada2_id / sobra2_kg: o big bag da segunda farinha usado no lote.
--   * producao_abrir_lote ganha p_big_bag2; producao_encerrar_lote ganha p_sobra2_kg e p_bag2_acabou
--     (opcionais, com padrão: as telas antigas continuam funcionando para as fichas de uma farinha).
--   * view_producao_big_bag: o big bag usado como 2ª farinha também aparece como "no lote aberto".
--   * view_producao_lote / view_producao_ficha: colunas novas no fim (big_bag2, farinha2...).
--   * view_custo_materia_bags: big bag de lote com 2 farinhas conta como "mistura" (fora da medição de kg/saco).
--   * custo_cenario_calcular: R$/kg = média ponderada das duas farinhas (mesma fonte de preço; o manual do
--     cenário continua sendo o R$/kg final) e o nome mostra as duas com o %.
-- Migração: producao_duas_farinhas. As views e o custo mudam por troca de trechos conferida (aborta se
-- algum trecho não existir ou aparecer mais de uma vez).
-- =============================================================================

alter table public.producao_parametros
  add column farinha2_id bigint references public.producao_insumo(id),
  add column farinha2_pct numeric;
alter table public.producao_parametros add constraint producao_parametros_farinha2_check check (
  (farinha2_id is null and farinha2_pct is null)
  or (farinha2_id is not null and farinha2_pct > 0 and farinha2_pct < 100
      and farinha2_id is distinct from farinha_id and mistura_insumo_id is null));
comment on column public.producao_parametros.farinha2_id is 'segunda farinha de big bag da ficha (mistura de duas farinhas); null = uma farinha só';
comment on column public.producao_parametros.farinha2_pct is '% do saco que é da segunda farinha (ex.: 50); a primeira fica com o resto';

alter table public.producao_ordem
  add column entrada2_id bigint references public.producao_entrada(id),
  add column sobra2_kg numeric;

create function pg_temp.trocar(src text, pares text[]) returns text language plpgsql as $$
declare i int; n int;
begin
  for i in 1 .. array_length(pares, 1) by 2 loop
    n := (length(src) - length(replace(src, pares[i], ''))) / length(pares[i]);
    if n <> 1 then raise exception 'trecho encontrado % vezes (esperado 1): %', n, left(pares[i], 90); end if;
    src := replace(src, pares[i], pares[i + 1]);
  end loop;
  return src;
end $$;

-- big bag usado como 2ª farinha também está "no lote aberto"
do $$ begin
  execute 'create or replace view public.view_producao_big_bag with (security_invoker = true) as ' ||
    pg_temp.trocar(pg_get_viewdef('public.view_producao_big_bag'::regclass, true), array[
      'WHERE producao_ordem.entrada_id = b.id AND',
      'WHERE (producao_ordem.entrada_id = b.id OR producao_ordem.entrada2_id = b.id) AND']);
end $$;

-- lote: 2º big bag e 2ª farinha no fim
do $$ begin
  execute 'create or replace view public.view_producao_lote as ' ||
    pg_temp.trocar(pg_get_viewdef('public.view_producao_lote'::regclass, true), array[
      'mx.custo_un AS mistura_custo_un',
      'mx.custo_un AS mistura_custo_un, b2.codigo AS big_bag2, f2.nome AS farinha2_nome, p.farinha2_pct, o.sobra2_kg',
      'JOIN producao_entrada b ON b.id = o.entrada_id',
      'JOIN producao_entrada b ON b.id = o.entrada_id LEFT JOIN producao_entrada b2 ON b2.id = o.entrada2_id LEFT JOIN producao_insumo f2 ON f2.id = p.farinha2_id']);
end $$;

-- ficha: 2ª farinha no fim
do $$ begin
  execute 'create or replace view public.view_producao_ficha with (security_invoker = true) as ' ||
    pg_temp.trocar(pg_get_viewdef('public.view_producao_ficha'::regclass, true), array[
      'p.instrucoes',
      'p.instrucoes, f2.nome AS farinha2, p.farinha2_id, p.farinha2_pct',
      'LEFT JOIN producao_insumo f ON f.id = p.farinha_id',
      'LEFT JOIN producao_insumo f ON f.id = p.farinha_id LEFT JOIN producao_insumo f2 ON f2.id = p.farinha2_id']);
end $$;

-- medição de kg/saco pelo big bag: lote com 2 farinhas fica fora (como a mistura) e o 2º bag entra no uso
do $$ begin
  execute 'create or replace view public.view_custo_materia_bags with (security_invoker = true) as ' ||
    pg_temp.trocar(pg_get_viewdef('public.view_custo_materia_bags'::regclass, true), array[
      'SELECT o.entrada_id,', 'SELECT o.bag AS entrada_id,',
      'GROUP BY o.entrada_id', 'GROUP BY o.bag',
      'FROM producao_ordem o', 'FROM ( SELECT x.*, x.entrada_id AS bag FROM producao_ordem x UNION ALL SELECT x.*, x.entrada2_id AS bag FROM producao_ordem x WHERE x.entrada2_id IS NOT NULL) o',
      'bool_or(p.mistura_insumo_id IS NOT NULL)', 'bool_or(p.mistura_insumo_id IS NOT NULL OR p.farinha2_id IS NOT NULL)']);
end $$;

-- custo: R$/kg ponderado pelas duas farinhas
do $$ begin
  execute pg_temp.trocar(pg_get_functiondef('public.custo_cenario_calcular(bigint)'::regprocedure), array[
      'p.farinha_id, fi.nome farinha_nome,',
      'p.farinha_id, case when f2.id is null then fi.nome else fi.nome || '' ('' || trim(to_char(100 - p.farinha2_pct, ''FM990.##'')) || ''%) + '' || f2.nome || '' ('' || trim(to_char(p.farinha2_pct, ''FM990.##'')) || ''%)'' end farinha_nome,
           coalesce(p.farinha2_pct, 0) / 100 w2, pk2.custo_referencia pk2_ref, pk2.ultima_custo pk2_ult, pk2.media_90d pk2_med,',
      'left join view_custo_preco_kg pk on pk.insumo_id = p.farinha_id',
      'left join view_custo_preco_kg pk on pk.insumo_id = p.farinha_id
      left join producao_insumo f2 on f2.id = p.farinha2_id
      left join view_custo_preco_kg pk2 on pk2.insumo_id = p.farinha2_id',
      'case b.preco_kg_fonte when ''manual'' then coalesce(b.preco_kg_manual, b.pk_ult, b.pk_ref)
                                 when ''referencia'' then b.pk_ref
                                 when ''media_90d'' then coalesce(b.pk_med, b.pk_ult, b.pk_ref)
                                 else coalesce(b.pk_ult, b.pk_ref) end pkg,',
      'case when b.preco_kg_fonte = ''manual'' and b.preco_kg_manual is not null then b.preco_kg_manual
                else (1 - b.w2) * case b.preco_kg_fonte when ''referencia'' then b.pk_ref
                                                  when ''media_90d'' then coalesce(b.pk_med, b.pk_ult, b.pk_ref)
                                                  else coalesce(b.pk_ult, b.pk_ref) end
                   + b.w2 * coalesce(case b.preco_kg_fonte when ''referencia'' then b.pk2_ref
                                                  when ''media_90d'' then coalesce(b.pk2_med, b.pk2_ult, b.pk2_ref)
                                                  else coalesce(b.pk2_ult, b.pk2_ref) end, 0) end pkg,',
      'round(g.pkg, 4), g.preco_kg_fonte, g.pk_ref, g.pk_ult, round(g.pk_med, 4),',
      'round(g.pkg, 4), g.preco_kg_fonte, round((1 - g.w2) * g.pk_ref + g.w2 * coalesce(g.pk2_ref, 0), 4),
         round((1 - g.w2) * g.pk_ult + g.w2 * coalesce(g.pk2_ult, g.pk2_ref, 0), 4),
         round((1 - g.w2) * g.pk_med + g.w2 * coalesce(g.pk2_med, g.pk2_ult, g.pk2_ref, 0), 4),',
      'case when g.pk_ult is null and g.preco_kg_fonte = ''ultima_entrada'' then ''farinha sem entrada com custo: usando a referência'' end,',
      'case when g.pk_ult is null and g.preco_kg_fonte = ''ultima_entrada'' then ''farinha sem entrada com custo: usando a referência'' end,
           case when g.w2 > 0 and g.pk2_ult is null and g.preco_kg_fonte = ''ultima_entrada'' then ''2ª farinha sem entrada com custo: usando a referência'' end,']);
end $$;

-- abrir lote: 2º big bag quando a ficha tem 2 farinhas
drop function public.producao_abrir_lote(text, bigint, bigint, integer, jsonb, text);
create function public.producao_abrir_lote(p_sku text, p_big_bag bigint, p_embalagem bigint default null,
  p_qtd_planejada integer default null, p_pessoas jsonb default '{}'::jsonb, p_turno text default null,
  p_big_bag2 bigint default null)
returns producao_ordem language plpgsql set search_path to 'public' as $function$
declare v_par producao_parametros; v_bag view_producao_big_bag; v_bag2 view_producao_big_bag;
  v_dia date := (now() at time zone 'America/Sao_Paulo')::date;
  v_n int; v_op producao_ordem; v_emb bigint; k text; v text; v_far numeric; v_far2 numeric; v_w numeric; v_rende int;
begin
  if not tem_modulo('galpao') then raise exception 'sem acesso à produção'; end if;
  select * into v_par from producao_parametros where sku = p_sku and ativo;
  if not found then raise exception 'SKU % sem ficha técnica', p_sku; end if;
  v_w := coalesce(v_par.farinha2_pct, 0) / 100;
  v_far := v_par.consumo_padrao_kg * coalesce(v_par.mistura_farinha_kg / nullif(v_par.mistura_farinha_kg + v_par.mistura_un_kg, 0), 1) * (1 - v_w);
  v_far2 := v_par.consumo_padrao_kg * v_w;
  select * into v_bag from view_producao_big_bag where id = p_big_bag;
  if not found then raise exception 'big bag não encontrado'; end if;
  if v_bag.a_classificar then raise exception 'classifique a farinha do big bag % antes de abrir o lote', v_bag.codigo; end if;
  if v_bag.insumo_id is distinct from v_par.farinha_id then raise exception 'o big bag % não é da farinha do SKU %', v_bag.codigo, p_sku; end if;
  if v_bag.lote_aberto is not null then raise exception 'big bag já está no lote %', v_bag.lote_aberto; end if;
  if v_bag.saldo_kg < v_far then raise exception 'big bag sem saldo'; end if;
  v_rende := floor(v_bag.saldo_kg / v_far)::int;
  if v_par.farinha2_id is not null then
    if p_big_bag2 is null then
      raise exception 'escolha o big bag da segunda farinha (%)', (select nome from producao_insumo where id = v_par.farinha2_id); end if;
    if p_big_bag2 = p_big_bag then raise exception 'os dois big bags precisam ser diferentes'; end if;
    select * into v_bag2 from view_producao_big_bag where id = p_big_bag2;
    if not found then raise exception 'big bag da segunda farinha não encontrado'; end if;
    if v_bag2.a_classificar then raise exception 'classifique a farinha do big bag % antes de abrir o lote', v_bag2.codigo; end if;
    if v_bag2.insumo_id is distinct from v_par.farinha2_id then raise exception 'o big bag % não é da segunda farinha do SKU %', v_bag2.codigo, p_sku; end if;
    if v_bag2.lote_aberto is not null then raise exception 'big bag % já está no lote %', v_bag2.codigo, v_bag2.lote_aberto; end if;
    if v_bag2.saldo_kg < v_far2 then raise exception 'big bag % sem saldo', v_bag2.codigo; end if;
    v_rende := least(v_rende, floor(v_bag2.saldo_kg / v_far2)::int);
  elsif p_big_bag2 is not null then
    raise exception 'o SKU % usa uma farinha só', p_sku;
  end if;
  v_emb := coalesce(p_embalagem, v_par.embalagem_padrao_id);
  perform pg_advisory_xact_lock(hashtext('producao_lote:' || v_par.prefixo_lote || v_dia));
  select count(*) + 1 into v_n from producao_ordem where codigo like v_par.prefixo_lote || '-' || to_char(v_dia, 'YYYYMMDD') || '-%';
  insert into producao_ordem (codigo, sku, entrada_id, entrada2_id, embalagem_id, data, turno, qtd_planejada)
  values (v_par.prefixo_lote || '-' || to_char(v_dia, 'YYYYMMDD') || '-' || lpad(v_n::text, 2, '0'), p_sku, p_big_bag,
          case when v_par.farinha2_id is not null then p_big_bag2 end, v_emb, v_dia, p_turno,
          coalesce(p_qtd_planejada, v_rende)) returning * into v_op;
  for k, v in select * from jsonb_each_text(p_pessoas) loop
    if v is not null and v <> '' then insert into producao_etapa (ordem_id, etapa, pessoa_id) values (v_op.id, k, v); end if;
  end loop;
  return v_op;
end $function$;
revoke all on function public.producao_abrir_lote(text, bigint, bigint, integer, jsonb, text, bigint) from public, anon;
grant execute on function public.producao_abrir_lote(text, bigint, bigint, integer, jsonb, text, bigint) to authenticated, service_role;

-- encerrar lote: baixa a 2ª farinha do 2º big bag (padrão = sacos × consumo × %; ou sobra / bag acabou)
drop function public.producao_encerrar_lote(bigint, integer, integer, integer, integer, numeric, text, boolean, integer);
create function public.producao_encerrar_lote(p_ordem bigint, p_boas integer, p_refugo integer, p_embalagens integer,
  p_etiquetas integer default 0, p_sobra_kg numeric default 0, p_obs text default null, p_bag_acabou boolean default false,
  p_mistura_un integer default null, p_sobra2_kg numeric default 0, p_bag2_acabou boolean default false)
returns producao_ordem language plpgsql set search_path to 'public' as $function$
declare o producao_ordem; b view_producao_big_bag; b2 view_producao_big_bag; emb producao_insumo; v_kg numeric; v_kg2 numeric; v_eti bigint;
  par producao_parametros; mi producao_insumo; v_un int := null; v_custo_mi numeric; v_w numeric; v_sacos int;
begin
  if not tem_modulo('galpao') then raise exception 'sem acesso à produção'; end if;
  select * into o from producao_ordem where id = p_ordem for update;
  if not found then raise exception 'lote não encontrado'; end if;
  if o.status <> 'aberta' then raise exception 'o lote % já está %', o.codigo, o.status; end if;
  if coalesce(p_boas, -1) < 0 or coalesce(p_refugo, 0) < 0 or coalesce(p_embalagens, 0) < 0
     or coalesce(p_etiquetas, 0) < 0 or coalesce(p_sobra_kg, 0) < 0 or coalesce(p_mistura_un, 0) < 0
     or coalesce(p_sobra2_kg, 0) < 0 then
    raise exception 'quantidades não podem ser negativas'; end if;
  select * into b from view_producao_big_bag where id = o.entrada_id;
  if coalesce(p_sobra_kg, 0) > b.saldo_kg then raise exception 'sobra de % kg é maior que o saldo do big bag (% kg)', p_sobra_kg, b.saldo_kg; end if;
  select * into par from producao_parametros where sku = o.sku;
  v_sacos := coalesce(p_boas, 0) + coalesce(p_refugo, 0);
  v_w := case when o.entrada2_id is not null then coalesce(par.farinha2_pct, 0) / 100 else 0 end;
  if par.mistura_insumo_id is not null then
    select * into mi from producao_insumo where id = par.mistura_insumo_id;
    v_un := coalesce(p_mistura_un, round(v_sacos * par.consumo_padrao_kg / (par.mistura_farinha_kg + par.mistura_un_kg))::int);
  end if;
  if coalesce(p_bag_acabou, false) then
    v_kg := b.saldo_kg;
  elsif coalesce(p_sobra_kg, 0) > 0 then
    v_kg := b.saldo_kg - p_sobra_kg;
  elsif v_un is not null then
    v_kg := least(b.saldo_kg, round(v_un * par.mistura_farinha_kg, 3));
  else
    if par.consumo_padrao_kg is null then raise exception 'o SKU % não tem consumo padrão na ficha técnica', o.sku; end if;
    v_kg := least(b.saldo_kg, round(v_sacos * par.consumo_padrao_kg * (1 - v_w), 3));
  end if;
  insert into producao_consumo (ordem_id, insumo_id, entrada_id, quantidade, custo_un) values (o.id, b.insumo_id, b.id, v_kg, b.custo_kg);
  if o.entrada2_id is not null then
    select * into b2 from view_producao_big_bag where id = o.entrada2_id;
    if coalesce(p_sobra2_kg, 0) > b2.saldo_kg then raise exception 'sobra de % kg é maior que o saldo do big bag % (% kg)', p_sobra2_kg, b2.codigo, b2.saldo_kg; end if;
    if coalesce(p_bag2_acabou, false) then v_kg2 := b2.saldo_kg;
    elsif coalesce(p_sobra2_kg, 0) > 0 then v_kg2 := b2.saldo_kg - p_sobra2_kg;
    else v_kg2 := least(b2.saldo_kg, round(v_sacos * par.consumo_padrao_kg * v_w, 3));
    end if;
    insert into producao_consumo (ordem_id, insumo_id, entrada_id, quantidade, custo_un) values (o.id, b2.insumo_id, b2.id, v_kg2, b2.custo_kg);
  end if;
  if v_un is not null and v_un > 0 then
    select coalesce(nullif(custo, 0), mi.custo_referencia, 0) into v_custo_mi from produtos where sku = mi.tiny_sku;
    insert into producao_consumo (ordem_id, insumo_id, quantidade, custo_un)
    values (o.id, mi.id, v_un, coalesce(v_custo_mi, mi.custo_referencia, 0));
  end if;
  if o.embalagem_id is not null then select * into emb from producao_insumo where id = o.embalagem_id; end if;
  if coalesce(p_embalagens, 0) > 0 then
    if emb.id is null then raise exception 'o lote não tem embalagem definida'; end if;
    insert into producao_consumo (ordem_id, insumo_id, quantidade, custo_un)
    values (o.id, emb.id, p_embalagens, coalesce((select custo_medio from view_producao_estoque where insumo_id = emb.id), emb.custo_referencia, 0));
  end if;
  if coalesce(p_etiquetas, 0) > 0 then
    v_eti := emb.etiqueta_id;
    if v_eti is null then raise exception 'a embalagem do lote não usa etiqueta'; end if;
    insert into producao_consumo (ordem_id, insumo_id, quantidade, custo_un)
    values (o.id, v_eti, p_etiquetas, coalesce((select custo_medio from view_producao_estoque where insumo_id = v_eti),
                                                 (select custo_referencia from producao_insumo where id = v_eti), 0));
  end if;
  update producao_etapa set fim_em = now() where ordem_id = o.id and fim_em is null;
  update producao_parada set fim_em = now() where ordem_id = o.id and fim_em is null;
  update producao_ordem set status = 'encerrada', fim_em = now(), qtd_boa_final = p_boas, refugo_final = coalesce(p_refugo, 0),
         embalagens_usadas = coalesce(p_embalagens, 0), etiquetas_usadas = coalesce(p_etiquetas, 0),
         sobra_kg = b.saldo_kg - v_kg, sobra2_kg = case when b2.id is not null then b2.saldo_kg - v_kg2 end, mistura_un = v_un,
         obs = coalesce(nullif(p_obs, ''), obs)
   where id = o.id returning * into o;
  return o;
end $function$;
revoke all on function public.producao_encerrar_lote(bigint, integer, integer, integer, integer, numeric, text, boolean, integer, numeric, boolean) from public, anon;
grant execute on function public.producao_encerrar_lote(bigint, integer, integer, integer, integer, numeric, text, boolean, integer, numeric, boolean) to authenticated, service_role;

-- 16069 = 50% Milho FECOMIX (Milhão) — média (19) + 50% mandioca MARROM (Lotus) — fina (1)
update public.producao_parametros set farinha2_id = 1, farinha2_pct = 50 where sku = '16069' and farinha_id = 19;

-- ROLLBACK (na ordem):
-- update producao_parametros set farinha2_id = null, farinha2_pct = null;
-- recriar producao_abrir_lote (6 args) e producao_encerrar_lote (9 args) com as definições de docs/producao-mistura.sql
--   / o histórico de migrações e apagar as de 7 e 11 args;
-- recriar as 4 views e custo_cenario_calcular com as trocas inversas (os trechos novos voltam aos originais acima);
-- alter table producao_ordem drop column entrada2_id, drop column sobra2_kg;
-- alter table producao_parametros drop constraint producao_parametros_farinha2_check, drop column farinha2_id, drop column farinha2_pct;
