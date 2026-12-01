-- RAC ZUZA sempre fora do DRE (30/nov/2026, pedido do dono). Migração: dre_rac_zuza_fora
-- Motivo: os sacos/embalagens comprados dela já entram no CMV dos produtos.
-- Uma linha nova em categoria_despesa_dre(text), logo antes da regra do aluguel pessoal
-- (vem antes da regra "embalagem", então vale também para a razão social com essa palavra):
--     WHEN nome ~* '\mzuza\M' THEN 'Mercadoria (ref)'
-- 'Mercadoria (ref)' fica fora do DRE e segue no contas a pagar, no fluxo de caixa e no balanço
-- (conta em aberto = "Fornecedores de mercadoria"). Também conta como mercadoria nas views de prazo.
-- A migração confere que nenhum outro fornecedor mudou de categoria.
-- Categoria escolhida à mão na tela do DRE (dre_conta_override.categoria_override) vale mais que a regra.
-- O lançamento de 24/11 (tiny_id 821127701, R$ 7.693,11) tem 'Embalagem' escolhida à mão:
-- por isso está fora por excluir = true em dre_conta_override, e não pela regra.

-- ROLLBACK da regra
do $rb$
declare
  v_def text := pg_get_functiondef('public.categoria_despesa_dre(text)'::regprocedure);
  v_novo text;
begin
  v_novo := regexp_replace(v_def, '[^\n]*sacos/embalagem que ja entram no CMV[^\n]*\n[^\n]*zuza[^\n]*\n', '');
  if v_novo = v_def then raise exception 'regra da RAC ZUZA nao encontrada'; end if;
  execute v_novo;
end $rb$;

-- ROLLBACK do lançamento de 24/11 (ou "restaurar" na tela do DRE)
-- update dre_conta_override set excluir = false where tiny_id = 821127701;
