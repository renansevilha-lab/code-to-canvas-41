-- NÃO APLICADO (aguarda OK do dono). Prazo de despacho dos pedidos da loja Nuvemshop na Separação.
-- Pago até 12h = mesmo dia; depois das 12h, sábado, domingo e feriado = próximo dia útil. Só na opção "mesmo dia".
-- Desfazer: executar a definição guardada em debug_fulfillment (modulo 'separacao-prazo-site-ddl', etapa 'antes').
do $ddl$
declare v text; v0 text; a text := '    p.ship_by_date,'; b text := '  WHERE s.situacao = 1 AND';
begin
  perform set_config('lock_timeout', '5s', true);
  v0 := pg_get_viewdef('public.view_separacao_pedidos'::regclass, true);
  if position('ns.prazo' in v0) > 0 then return; end if;
  if (length(v0) - length(replace(v0, a, ''))) / length(a) <> 1 or (length(v0) - length(replace(v0, b, ''))) / length(b) <> 1 then raise exception 'view mudou: revisar'; end if;
  insert into debug_fulfillment(modulo, etapa, status_http, resultado) values ('separacao-prazo-site-ddl', 'antes', 200, jsonb_build_object('sql', v0));
  v := replace(v0, a, '    COALESCE(p.ship_by_date, ns.prazo) AS ship_by_date,');
  v := replace(v, b, $q$     LEFT JOIN LATERAL ( SELECT (proximo_dia_util(GREATEST((np.raw #>> '{envio,entrega_max}'::text[])::date, (np.pago_em AT TIME ZONE 'America/Sao_Paulo')::date + CASE WHEN (np.pago_em AT TIME ZONE 'America/Sao_Paulo')::time > '12:00'::time THEN 1 ELSE 0 END))::timestamp + interval '23:59:59') AT TIME ZONE 'America/Sao_Paulo' AS prazo
           FROM nuvemshop_pedidos np
          WHERE s.marca_canal ILIKE '%nuvemshop%' AND np.numero::text = pt.numero_ecommerce AND np.raw #>> '{envio,opcao}'::text[] ILIKE '%mesmo dia%'
          ORDER BY np.id DESC LIMIT 1) ns ON true
  WHERE s.situacao = 1 AND$q$);
  execute 'create or replace view public.view_separacao_pedidos as ' || v;
end $ddl$;
