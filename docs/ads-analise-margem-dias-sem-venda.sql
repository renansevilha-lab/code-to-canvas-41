-- 01/dez/2026 (opção B do dono): margem depois do ADS na análise do anúncio da Shopee.
-- Antes: o período somava margem_pos_ads de cada dia, que é NULO em dia com gasto e sem venda
-- (ads_metrica_anuncio_dia: margem nula quando não há venda) -> o ADS desses dias sumia da conta.
-- Ex.: campanha 114016710, nov/26: mostrava -24,45; o certo é 199,77 - 293,47 = -93,70.
-- Agora: dia SEM venda = -gasto do anúncio; dia COM venda e SEM custo continua desconhecido
-- (sem_custo = true; o período conta em dias_sem_custo e a tela marca como parcial).
-- Novos no período: venda_total, margem (sem ADS), gasto_item, pedidos_direto, dias_sem_custo.
-- Novos no dia: pedidos_direto, sem_custo.
-- Baseline antes: tabela _bkp_ads_analise_01dez (16 campanhas, 01–30/11).
-- Rollback: recriar a função com os trechos "antes" abaixo (substituição inversa).
do $m$
declare d text := pg_get_functiondef('public.ads_analise_anuncio(bigint,text,integer,date,date,boolean)'::regprocedure);
  a1 text := 'm.venda_total, m.margem, m.margem_pos_ads, m.gasto as gasto_item,';
  b1 text := 'm.venda_total, m.margem, m.margem_pos_ads, m.gasto as gasto_item, coalesce(c.pedidos_direto, 0) pedidos_direto,';
  a2 text := '''venda_total'', round(f.venda_total, 2), ''margem'', round(f.margem, 2), ''margem_pos_ads'', round(f.margem_pos_ads, 2),';
  b2 text := '''venda_total'', round(f.venda_total, 2), ''margem'', round(f.margem, 2), ''margem_pos_ads'', round(case when f.margem is not null then f.margem_pos_ads when coalesce(f.venda_total, 0) = 0 and f.gasto_item is not null then -f.gasto_item end, 2), ''pedidos_direto'', f.pedidos_direto, ''sem_custo'', coalesce(f.venda_total, 0) > 0 and f.margem is null,';
  a3 text := '''margem_pos_ads'', round(sum((e->>''margem_pos_ads'')::numeric), 2))';
  b3 text := '''margem_pos_ads'', round(sum((e->>''margem_pos_ads'')::numeric), 2), ''venda_total'', round(sum((e->>''venda_total'')::numeric), 2), ''margem'', round(sum((e->>''margem'')::numeric), 2), ''gasto_item'', round(sum((e->>''gasto_item'')::numeric), 2), ''pedidos_direto'', coalesce(sum((e->>''pedidos_direto'')::numeric), 0), ''dias_sem_custo'', count(*) filter (where (e->>''sem_custo'')::boolean))';
  n int;
begin
  n := (length(d) - length(replace(d, a1, ''))) / length(a1); if n <> 1 then raise exception 'trecho 1 achado % vezes', n; end if;
  n := (length(d) - length(replace(d, a2, ''))) / length(a2); if n <> 1 then raise exception 'trecho 2 achado % vezes', n; end if;
  n := (length(d) - length(replace(d, a3, ''))) / length(a3); if n <> 2 then raise exception 'trecho 3 achado % vezes', n; end if;
  execute replace(replace(replace(d, a1, b1), a2, b2), a3, b3);
end $m$;
