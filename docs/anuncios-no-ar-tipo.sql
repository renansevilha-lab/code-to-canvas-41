-- =============================================================================
-- Anúncios no ar: filtro SIMPLES / KITS (28/nov/2026, pedido do dono: "vamos colocar um filtro para
-- produtos simples e Kits")
--
-- Tipo do anúncio = tipo (produtos.tipo) dos SKUs dele: as variações da Shopee
-- (shopee_anuncios_variacao), os seller_sku do TikTok ou, sem esses, o sku do próprio anúncio.
--   'simples' = nenhum SKU é kit (tipo K)      'kit' = todos os SKUs são kit
--   'misto'   = tem SKU simples e SKU kit       null  = anúncio sem SKU
-- (28/nov: 2.113 no ar → 1.063 simples, 1.003 kit, 8 misto; SKU sem cadastro conta como não-kit.
-- O SKU "pai" do anúncio (tipo V) não entra quando há variações — antes dele os mistos davam 294.)
-- anuncios_no_ar ganha p_tipo text default null ('simples' | 'kit' | 'misto'), a coluna tipo_prod nas
-- linhas e 'por_tipo' (contagem dentro do marketplace/loja escolhidos) no retorno.
-- As variações são agregadas uma vez (CTEs vs/tt) — por anúncio (lateral) a função ficava 2× mais lenta.
-- Feito trocando trechos da função NO AR (cada trecho tem de existir uma vez, senão aborta) — a
-- assinatura muda, então é drop + create com os mesmos grants (authenticated, service_role).
-- ROLLBACK: o bloco comentado no fim (desfaz as mesmas trocas sobre a função no ar).
-- Migração: anuncios_no_ar_tipo
-- =============================================================================
do $mig$
declare s text := pg_get_functiondef('public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer)'::regprocedure);
  pares text[][] := array[
    array['p_dias integer DEFAULT 7)', 'p_dias integer DEFAULT 7, p_tipo text DEFAULT NULL::text)'],
    array['  jt as materialized (
', '  vs as (select vv.shop_id, vv.item_id::text item_id, count(*) qtd, count(*) filter (where pr.tipo = ''K'') qk
             from shopee_anuncios_variacao vv left join produtos pr on pr.sku = vv.sku
            where vv.sku is not null group by 1, 2),
  tt as (select t.product_id item_id, count(*) qtd, count(*) filter (where pr.tipo = ''K'') qk
           from tiktok_produtos t left join produtos pr on pr.sku = t.seller_sku
          where t.seller_sku is not null group by 1),
  jt as materialized (
'],
    array['mud.ultima
      from anuncio_base() b
', 'mud.ultima,
           case when coalesce(vs.qtd, tt.qtd, case when b.sku is not null then 1 end) is null then null
                when coalesce(vs.qk, tt.qk, case when (select pr.tipo from produtos pr where pr.sku = b.sku limit 1) = ''K'' then 1 else 0 end) = 0 then ''simples''
                when coalesce(vs.qk, tt.qk, case when (select pr.tipo from produtos pr where pr.sku = b.sku limit 1) = ''K'' then 1 else 0 end) = coalesce(vs.qtd, tt.qtd, 1) then ''kit''
                else ''misto'' end tipo_prod
      from anuncio_base() b
      left join vs on b.mkt = ''shopee'' and vs.shop_id = b.shop_id and vs.item_id = b.item_id
      left join tt on b.mkt = ''tiktok'' and tt.item_id = b.item_id
'],
    array['and (not coalesce(p_mudou7, false) or n7 > 0)),', 'and (not coalesce(p_mudou7, false) or n7 > 0)
       and (p_tipo is null or j.tipo_prod = p_tipo)),'],
    array['''dias'', n,', '''dias'', n,
    ''por_tipo'', (select jsonb_build_object(''simples'', count(*) filter (where tipo_prod = ''simples''),
                    ''kit'', count(*) filter (where tipo_prod = ''kit''), ''misto'', count(*) filter (where tipo_prod = ''misto'')) from j),']
  ];
  i int;
begin
  for i in 1 .. array_length(pares, 1) loop
    if (length(s) - length(replace(s, pares[i][1], ''))) / length(pares[i][1]) <> 1 then
      raise exception 'trecho % não encontrado exatamente uma vez: %', i, left(pares[i][1], 90);
    end if;
    s := replace(s, pares[i][1], pares[i][2]);
  end loop;
  drop function public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer);
  execute s;
  revoke all on function public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer,text) from public, anon;
  grant execute on function public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer,text) to authenticated, service_role;
end $mig$;

-- =============================================================================
-- ROLLBACK
-- =============================================================================
/*
do $rb$
declare s text := pg_get_functiondef('public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer,text)'::regprocedure);
begin
  s := replace(s, 'p_dias integer DEFAULT 7, p_tipo text DEFAULT NULL::text)', 'p_dias integer DEFAULT 7)');
  s := regexp_replace(s, '  vs as \(select vv\.shop_id.*?group by 1\),\n  jt as materialized \(\n', E'  jt as materialized (\n', 's');
  s := regexp_replace(s, 'mud\.ultima,\n           case when coalesce\(vs\.qtd.*?left join tt on b\.mkt = ''tiktok'' and tt\.item_id = b\.item_id\n',
                         E'mud.ultima\n      from anuncio_base() b\n', 's');
  s := replace(s, E'\n       and (p_tipo is null or j.tipo_prod = p_tipo)),', '),');
  s := regexp_replace(s, E'\n    ''por_tipo'', \(select jsonb_build_object.*?from j\),', '', 's');
  drop function public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer,text);
  execute s;
  revoke all on function public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer) from public, anon;
  grant execute on function public.anuncios_no_ar(text,text,text,boolean,boolean,text,integer,integer,text,integer) to authenticated, service_role;
end $rb$;
*/
