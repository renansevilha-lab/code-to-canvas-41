-- Separacao: "Shopee Express" tambem e SPX (08/dez/2026, OK do dono)
--
-- A Shopee trocou o nome do envio "Shopee Xpress" por "Shopee Express" em 07/12/2026 (~15h30 BRT).
-- As tres views da fila so reconheciam o nome antigo como SPX; o nome novo virava um grupo a parte,
-- depois do ML na ordem, e o mesmo produto ficava partido em duas linhas (duas TAGs).
--
-- A migracao so acrescenta o nome novo na mesma regra, nas duas ocorrencias de cada view.
-- Conferido: total da fila igual antes e depois (371 pedidos); grupo "Shopee Express" sumiu.

do $$
declare
  v text;
  def text;
  nova text;
  antigo constant text := $a$ARRAY['Shopee Xpress'::text, 'Retirada pelo Comprador'::text]$a$;
  novo   constant text := $b$ARRAY['Shopee Xpress'::text, 'Shopee Express'::text, 'Retirada pelo Comprador'::text]$b$;
begin
  set local lock_timeout = '4s';
  foreach v in array array['view_separacao_pedidos','view_tags_pedidos','view_separacao_analise'] loop
    def := pg_get_viewdef(('public.' || v)::regclass);
    if (length(def) - length(replace(def, antigo, ''))) / length(antigo) <> 2 then
      raise exception 'view %: esperava 2 ocorrencias da regra do SPX', v;
    end if;
    insert into public.debug_fulfillment (modulo, etapa, status_http, resultado)
    values ('separacao-spx-ddl', v, 200, jsonb_build_object('definicao_antes', def, 'motivo', 'Shopee Xpress virou Shopee Express em 07/12/2026'));
    nova := replace(def, antigo, novo);
    execute format('create or replace view public.%I as %s', v, nova);
  end loop;
end $$;

-- DESFAZER: recriar cada view com a definicao guardada.
--   select etapa, resultado->>'definicao_antes'
--     from debug_fulfillment where modulo = 'separacao-spx-ddl' order by id;
--   create or replace view public.<etapa> as <definicao_antes>;
