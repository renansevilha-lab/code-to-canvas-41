-- Promoções ML: frete separado para o preço CHEIO (2ª parte da opção A do dono, 01/dez/2026).
-- APLICAR SÓ À NOITE (DDL recarrega o schema da API). Estado: PREPARADO, ainda não aplicado.
--
-- 1ª parte (no ar em 01/12, sem DDL): ml-promocoes v28 grava em ml_promocao_itens.frete_vendedor o frete que o ML
-- cobra no preço da PROMOÇÃO. mc_promo e as decisões do robô já estão certos.
-- Falta: mc_atual / mc_atual_pct / delta_mc (preço cheio) ainda usam o frete do preço da promoção. Em 01/12,
-- 15 das 102 linhas tinham diferença de R$ 0,50 ou mais entre os dois fretes.
--
-- Ordem: (1) este SQL; (2) ml-promocoes v29 gravando frete_atual = freteNoPreco(token, mlb, original_price) nas 3
-- gravações e no complemento do sync; (3) rodar o sync com fresh_h=0; (4) conferir. Nunca publicar a v29 antes do
-- SQL: sem a coluna, o upsert falha e o sync para de gravar.

begin;
set local lock_timeout = '4s';

-- cópia da view para desfazer
insert into debug_fulfillment (modulo, etapa, resultado)
values ('ml-frete-view-antes', 'view_ml_promocoes', jsonb_build_object('def', pg_get_viewdef('public.view_ml_promocoes'::regclass, true)));

alter table public.ml_promocao_itens add column if not exists frete_atual numeric;
comment on column public.ml_promocao_itens.frete_atual is
  'Frete pago pelo vendedor no preço cheio (original_price), informado pelo ML; nulo = usa frete_vendedor (preço da promoção)';

do $x$
declare
  d text := pg_get_viewdef('public.view_ml_promocoes'::regclass, true);
  procure text; troca text; esperado int; n int;
begin
  for procure, troca, esperado in values
    ('COALESCE(i.frete_vendedor, 0::numeric) AS frete,', 'COALESCE(i.frete_vendedor, 0::numeric) AS frete, i.frete_atual,', 1),
    ('original_price - comissao_atual - frete -', 'original_price - comissao_atual - COALESCE(frete_atual, frete) -', 3),
    ('AS mc_negativa', 'AS mc_negativa, frete_atual', 1)
  loop
    n := (length(d) - length(replace(d, procure, ''))) / length(procure);
    if n <> esperado then raise exception 'trecho "%" apareceu % vez(es), esperado %', procure, n, esperado; end if;
    d := replace(d, procure, troca);
  end loop;
  execute 'create or replace view public.view_ml_promocoes as ' || d;
end $x$;

-- com frete_atual ainda vazio, nada pode mudar
do $x$
declare n int;
begin
  select count(*) into n from public.view_ml_promocoes
   where mc_atual is not null
     and mc_atual is distinct from round(original_price - comissao_atual - frete - round(original_price * aliquota, 2) - cmv, 2);
  if n > 0 then raise exception '% linhas mudaram com frete_atual vazio', n; end if;
end $x$;

commit;

-- Desfazer:
--   1) publicar a ml-promocoes v28 (commit 669465298653ee369d798d251ab6b96ebce4aa8d);
--   2) deixar frete_atual vazio: `update ml_promocao_itens set frete_atual = null;` (a view volta à conta anterior).
--   CREATE OR REPLACE não remove coluna; para tirar frete_atual da view é preciso recriá-la junto com
--   view_ml_promo_decisao, usando a cópia em debug_fulfillment (modulo 'ml-frete-view-antes').
-- Voltar ao frete usual do SKU (antes da v28): ml-promocoes commit 9f6ac79; valores de antes em debug_fulfillment id 4106.
