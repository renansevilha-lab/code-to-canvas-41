-- Pedido acima do peso do envio: quanto enviar e o motivo provavel (pedido do dono, 29/dez/2026). So leitura.
-- DESFAZER: drop function if exists public.separacao_acima_peso(), public.pedido_acima_peso(text), public.sku_peso_real(text);

-- peso real de 1 unidade: cadastro; em areia/granulado com cadastro que nao bate com o nome, o do nome; kit = composicao
create or replace function public.sku_peso_real(p_sku text) returns numeric
language sql stable security definer set search_path = public as $f$
  with n as (
    select p.sku, p.tipo, nullif(p.peso_bruto, 0)::numeric cad, k.quantidade q,
      case when p.nome ~* 'areia|granulado|s[ií]lica|farinha' and p.nome !~* 'kg\s*(a|e|ou|até)\s*\d' then
        coalesce((select replace(m[1],',','.')::numeric * replace(m[2],',','.')::numeric from regexp_matches(p.nome, '(\d+)\s*x\s*(\d+(?:[.,]\d+)?)\s*kg', 'i') m limit 1),
                 (select replace(m[1],',','.')::numeric from regexp_matches(p.nome, '(\d+(?:[.,]\d+)?)\s*kg', 'gi') with ordinality t(m, o) order by o desc limit 1)) end kn
      from (select p_sku sku, 1::numeric quantidade where not exists (select 1 from produtos x where x.sku = p_sku and x.tipo = 'K')
            union all select sku_componente, quantidade from produto_kits where sku_kit = p_sku and exists (select 1 from produtos x where x.sku = p_sku and x.tipo = 'K')) k
      left join produtos p on p.sku = k.sku)
  , w as (select q, case when kn > 0 and (cad is null or abs(cad - kn) > greatest(0.5, kn * 0.15)) then kn else cad end kg from n)
  select case when bool_and(kg is not null) then sum(q * kg) end from w $f$;

create or replace function public.pedido_acima_peso(p_pedido text) returns jsonb
language plpgsql stable security definer set search_path = public as $f$
declare p record; r record; v_lim numeric; v_max numeric; v_kg numeric := 0; v_un int := 0; v_lin int := 0; v_skus text[] := '{}'; v_resta numeric; v_ok boolean := true;
  v_env int; v_envia text := ''; v_fora text := ''; v_kge numeric := 0; v_motivo text; v_cheio boolean := false; v_promo boolean := false; v_itens jsonb := '[]'; v_nome text; v_kit boolean := false;
begin
  select id, shop_id, marketplace, opcao_envio, logistica_tipo, data_pedido into p from pedidos where id = p_pedido;
  if p.id is null then select id, shop_id, marketplace, opcao_envio, logistica_tipo, data_pedido into p from pedidos where pack_id::text = p_pedido limit 1; end if;
  if p.id is null or coalesce(p.opcao_envio,'') = 'Full' or coalesce(p.logistica_tipo,'') = 'fulfillment' then return null; end if;
  v_lim := case when p.marketplace <> 'shopee' then 30 when p.opcao_envio ilike 'Entrega R%' then 10 when p.opcao_envio ilike 'Turbo%' then 18 else 30 end;
  v_max := v_lim + case when v_lim = 30 then 1 else 0.5 end; -- a mesma folga do aviso por e-mail
  v_resta := v_max;
  for r in
    select x.sku, max(x.pai) pai, sum(x.q)::int q, sum(x.val) / nullif(sum(x.q), 0) un, sku_peso_real(x.sku) kg, coalesce(max(pr.nome), max(x.nome), x.sku) nome, bool_or(pr.tipo = 'K') kit
      from (select coalesce(nullif(i.sku_filho,''), i.sku_pai) sku, i.sku_pai pai, i.quantidade q, i.subtotal_produto val, i.nome_produto nome
              from pedido_itens i join pedidos o on o.id = i.pedido_id
             where i.pedido_id = p.id or (p.marketplace = 'mercadolivre' and o.pack_id::text = p_pedido)) x
      left join produtos pr on pr.sku = x.sku group by x.sku order by sku_peso_real(x.sku) desc nulls last
  loop
    v_lin := v_lin + 1; v_un := v_un + r.q; v_skus := v_skus || r.sku;
    if r.kg is null then v_ok := false; continue; end if;
    v_kg := v_kg + r.q * r.kg;
    v_env := least(r.q, floor(v_resta / nullif(r.kg, 0))::int); v_resta := v_resta - v_env * r.kg; v_kge := v_kge + v_env * r.kg;
    v_kit := v_kit or coalesce(r.kit, false);
    v_nome := 'SKU ' || r.sku || ' de ' || replace(trim_scale(round(r.kg, 1))::text, '.', ',') || ' kg';
    if v_env > 0 then v_envia := v_envia || case when v_envia = '' then '' else ' + ' end || v_env || ' × ' || v_nome; end if;
    if v_env < r.q then v_fora := v_fora || case when v_fora = '' then '' else ' + ' end || (r.q - v_env) || ' × ' || v_nome; end if;
    v_itens := v_itens || jsonb_build_object('sku', r.sku, 'nome', r.nome, 'pediu', r.q, 'enviar', v_env, 'kg_un', round(r.kg, 2));
    if p.marketplace = 'shopee' and r.q > 1 then
      if exists (select 1 from ads_anuncio_snapshot s where s.marketplace = 'shopee' and s.shop_id::text = p.shop_id::text and s.sku = r.sku
                   and s.data = (p.data_pedido at time zone 'America/Sao_Paulo')::date and s.em_promocao
                   and r.un >= s.preco_original * 0.985 and r.un > s.preco * 1.02) then v_cheio := true;
      elsif exists (select 1 from ads_anuncio_snapshot s where s.marketplace = 'shopee' and s.shop_id::text = p.shop_id::text and s.sku = r.sku
                   and s.data = (p.data_pedido at time zone 'America/Sao_Paulo')::date and s.em_promocao and r.un <= s.preco * 1.05) then v_promo := true; end if;
    end if;
  end loop;
  if v_kg <= v_max then return null; end if;
  v_motivo := case
    when v_lin = 1 and v_un = 1 then 'Uma unidade só já passa do limite deste envio. O peso declarado no anúncio deve estar menor que o real.'
    when v_lin > 1 then 'O cliente juntou produtos ou opções diferentes no carrinho. O limite de unidades vale por anúncio e não soma os outros.'
    when v_cheio then 'O cliente pagou o preço cheio. O limite de unidades só trava o preço promocional: acima dele a Shopee vende sem o desconto.'
    when v_promo then 'O cliente levou ' || v_un || ' unidades no preço promocional. O limite por compra dessa promoção está alto ou não existe.'
    when p.marketplace = 'mercadolivre' then 'O anúncio aceitou ' || v_un || ' unidades. O limite por compra no Mercado Livre só se altera no painel deles.'
    else 'O anúncio aceitou ' || v_un || ' unidades. Não deu para saber se foi no preço cheio ou na promoção.' end;
  return jsonb_build_object('pedido', p.id, 'peso_kg', round(v_kg, 1), 'peso_completo', v_ok, 'limite_kg', v_lim, 'limite_oficial', p.marketplace = 'shopee', 'envio', p.opcao_envio,
    'pode_enviar', v_kge > 0, 'enviar', nullif(v_envia, ''), 'enviar_kg', round(v_kge, 1), 'fora', nullif(v_fora, ''), 'itens', v_itens, 'motivo', v_motivo,
    'instrucao', case when v_kge > 0 then 'Enviar só ' || v_envia || '. Fica de fora: ' || v_fora || '.' || case when v_kit then ' Não abra o kit para completar o peso.' else '' end
                      else 'Nada deste pedido cabe no limite de ' || v_lim || ' kg. Não embale: chame o Nikolas.' end);
end $f$;

create or replace function public.separacao_acima_peso() returns table (separacao_id bigint, tag_sugerida text, pedido text, info jsonb)
language plpgsql stable security definer set search_path = public as $f$
begin
  if not tem_modulo('galpao') then raise exception 'sem acesso' using errcode = '42501'; end if;
  return query select v.separacao_id, v.tag_sugerida, v.numero_ecommerce, x.info
    from view_separacao_pedidos v cross join lateral (select pedido_acima_peso(v.numero_ecommerce) info) x where x.info is not null;
end $f$;

revoke all on function public.sku_peso_real(text), public.pedido_acima_peso(text), public.separacao_acima_peso() from public, anon, authenticated;
grant execute on function public.separacao_acima_peso() to authenticated;
grant execute on function public.sku_peso_real(text), public.pedido_acima_peso(text), public.separacao_acima_peso() to service_role;
