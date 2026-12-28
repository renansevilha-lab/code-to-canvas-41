-- Margem da loja Nuvemshop: o frete deixa de contar como receita (28/dez/2026, OK do dono).
-- A API parou de mandar shipping_cost_*; o frete vem em raw->'envio' (nuvemshop-sync v2). recebido = total - taxa - custo
-- cheio do envio (merchant_cost). Antes: frete nulo = receita. Sem raw.envio, frete do cliente = total - (subtotal - desconto).
-- Troca 5 trechos da view NO AR (cada um precisa existir a quantidade certa de vezes) e só mexe em margem de Nuvemshop.
-- Desfazer: executar a definição guardada em debug_fulfillment (modulo 'nuvemshop-margem-ddl', etapa 'antes').
do $ddl$
declare v text; v0 text; r record;
begin
  perform set_config('lock_timeout', '5s', true);
  v0 := pg_get_viewdef('public.view_margem_nuvemshop'::regclass, true); v := v0;
  if position('fr.custo' in v) > 0 then raise notice 'ja aplicada'; return; end if;
  insert into debug_fulfillment(modulo, etapa, status_http, resultado) values ('nuvemshop-margem-ddl', 'antes', 200, jsonb_build_object('sql', v0));
  for r in select * from (values
    (1, 'COALESCE(n.frete_cliente, 0::numeric) + COALESCE(n.frete_loja, 0::numeric) AS frete_total', 'fr.custo AS frete_total', 1),
    (2, 'n.frete_cliente::numeric AS frete_pago_comprador', 'fr.cliente AS frete_pago_comprador', 1),
    (3, 'n.frete_loja::numeric AS frete_pago_vendedor', 'fr.custo - fr.cliente AS frete_pago_vendedor', 1),
    (4, 'tx.taxa + COALESCE(n.frete_loja, 0::numeric)', 'tx.taxa + (fr.custo - fr.cliente)', 2),
    (5, 'COALESCE(n.total, 0::numeric) - tx.taxa - COALESCE(n.frete_cliente, 0::numeric) - COALESCE(n.frete_loja, 0::numeric) AS recebido',
        'COALESCE(n.total, 0::numeric) - tx.taxa - fr.custo AS recebido', 1),
    (6, 'CROSS JOIN LATERAL ( SELECT COALESCE(n.total, 0::numeric) - tx.taxa',
        'CROSS JOIN LATERAL ( SELECT f0.cliente, COALESCE((n.raw #>> ''{envio,frete_loja}''::text[])::numeric, n.frete_loja::numeric, f0.cliente) AS custo
           FROM ( SELECT COALESCE((n.raw #>> ''{envio,frete_cliente}''::text[])::numeric, n.frete_cliente::numeric, GREATEST(COALESCE(n.total, 0::numeric) - COALESCE(n.subtotal, 0::numeric) + COALESCE(n.desconto, 0::numeric), 0::numeric)) AS cliente) f0) fr
     CROSS JOIN LATERAL ( SELECT COALESCE(n.total, 0::numeric) - tx.taxa', 1)
  ) t(ord, de, para, n) order by ord loop
    if (length(v) - length(replace(v, r.de, ''))) / length(r.de) <> r.n then raise exception 'trecho % apareceu numero diferente de vezes', r.ord; end if;
    v := replace(v, r.de, r.para);
  end loop;
  execute 'create or replace view public.view_margem_nuvemshop as ' || v;
end $ddl$;
