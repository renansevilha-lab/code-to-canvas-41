-- Impresso = embalado, no nome de quem imprimiu (pedido do dono, 29/dez/2026)
-- + leitura dos lotes para as telas Monitoramento e Historico.
-- DESFAZER:
--   drop trigger if exists trg_impressao_embalar on public.impressao_etiquetas;
--   drop trigger if exists trg_log_quem_imprimiu on public.separacao_log;
--   drop trigger if exists trg_tags_lote_fecha on public.tags_lote;
--   drop function if exists public.separacao_embalar_ao_imprimir(), public.separacao_acerta_quem_imprimiu(),
--     public.tags_lote_fecha_ao_aplicar(), public.separacao_fechar_tag(text), public.separacao_lotes(date,date,text,text,int),
--     public.separacao_lote_detalhe(text), public.separacao_por_pessoa(date,date), public.separacao_voltar_fila(bigint,text),
--     public.separacao_voltar_ligado(), public.separacao_tiny_situacao(bigint,int), public.separacao_quem_imprimiu(text);
--   (sem as funcoes de leitura as duas telas voltam sozinhas para a versao anterior)

create or replace function public.separacao_quem_imprimiu(p_tag text) returns text
language sql stable security definer set search_path = public as $f$
  select l.usuario from separacao_log l
   where l.tag = p_tag and l.evento in ('etiqueta_impressa','tag_aplicada') and l.usuario is not null
     and coalesce(l.detalhe->>'via','') <> 'monitoramento-reimprimir'
   order by (l.evento = 'etiqueta_impressa') desc, l.criado_em desc limit 1 $f$;
revoke all on function public.separacao_quem_imprimiu(text) from public, anon;
grant execute on function public.separacao_quem_imprimiu(text) to authenticated, service_role;

create or replace function public.separacao_fechar_tag(p_tag text) returns void
language sql security definer set search_path = public as $f$
  update tags_lote t set status = 'embalada', embalado_em = coalesce(t.embalado_em, now()),
         finalizada_em = coalesce(t.finalizada_em, now()),
         finalizada_por = coalesce(t.finalizada_por, separacao_quem_imprimiu(p_tag))
   where t.tag = p_tag and t.status in ('aplicada','embalada')
     and exists (select 1 from separacao_tiny s where s.tag_lote = p_tag and s.situacao = 3)
     and not exists (select 1 from separacao_tiny s where s.tag_lote = p_tag and s.situacao = 1) $f$;
revoke all on function public.separacao_fechar_tag(text) from public, anon, authenticated;

create or replace function public.separacao_embalar_ao_imprimir() returns trigger
language plpgsql security definer set search_path = public as $f$
declare v_sep bigint; v_tag text; v_sku text; v_por text;
begin
  if new.estado is distinct from 'done' then return new; end if;
  if tg_op = 'UPDATE' and old.estado is not distinct from new.estado then return new; end if;
  begin
    select s.separacao_id, s.tag_lote, s.sku_unico into v_sep, v_tag, v_sku from separacao_tiny s
     where s.situacao = 1
       and (s.separacao_id = new.separacao_id or (new.separacao_id is null and s.numero_ecommerce = new.order_sn))
     limit 1;
    if v_sep is null then return new; end if;
    v_por := separacao_quem_imprimiu(v_tag);
    if v_por is null then
      select l.usuario into v_por from separacao_log l
       where l.criado_em > now() - interval '6 hours' and l.evento = 'etiqueta_impressa' and l.usuario is not null
         and (l.separacao_id = v_sep or l.order_sn = new.order_sn) order by l.criado_em desc limit 1;
    end if;
    update separacao_tiny set situacao = 3, atualizado_em = now() where separacao_id = v_sep and situacao = 1;
    insert into separacao_embalar_fila(separacao_id, pedido_por, forcado) values (v_sep, coalesce(v_por,'impressao'), false)
    on conflict (separacao_id) do update set pedido_por = excluded.pedido_por, criado_em = now(), tentativas = 0,
      proxima_em = now(), ultimo_erro = null, concluido_em = null, desistiu_em = null;
    insert into separacao_log(evento, tag, order_sn, separacao_id, sku, usuario, detalhe)
    values ('embalado', v_tag, new.order_sn, v_sep, v_sku, v_por, jsonb_build_object('via','impressao_confirmada','impressao_id',new.id));
    if v_tag is not null then perform separacao_fechar_tag(v_tag); end if;
  exception when others then raise warning 'separacao_embalar_ao_imprimir %: %', new.id, sqlerrm;
  end;
  return new;
end $f$;
revoke all on function public.separacao_embalar_ao_imprimir() from public, anon, authenticated;
drop trigger if exists trg_impressao_embalar on public.impressao_etiquetas;
create trigger trg_impressao_embalar after insert or update of estado on public.impressao_etiquetas
for each row when (new.estado = 'done') execute function public.separacao_embalar_ao_imprimir();

-- a tela grava quem imprimiu segundos DEPOIS da confirmacao: acerta o nome
create or replace function public.separacao_acerta_quem_imprimiu() returns trigger
language plpgsql security definer set search_path = public as $f$
begin
  if new.usuario is null or coalesce(new.detalhe->>'via','') = 'monitoramento-reimprimir' then return new; end if;
  begin
    update separacao_log e set usuario = new.usuario from impressao_etiquetas i
     where e.evento = 'embalado' and e.detalhe->>'via' = 'impressao_confirmada' and e.criado_em > now() - interval '10 minutes'
       and (e.tag = new.tag or (new.tag is null and e.order_sn = new.order_sn))
       and i.id = (e.detalhe->>'impressao_id')::bigint and i.enviado_em > now() - interval '5 minutes'
       and e.usuario is distinct from new.usuario;
    if new.tag is not null then
      update tags_lote set finalizada_por = new.usuario
       where tag = new.tag and finalizada_em > now() - interval '5 minutes' and finalizada_por is distinct from new.usuario;
    end if;
  exception when others then raise warning 'separacao_acerta_quem_imprimiu: %', sqlerrm;
  end;
  return new;
end $f$;
revoke all on function public.separacao_acerta_quem_imprimiu() from public, anon, authenticated;
drop trigger if exists trg_log_quem_imprimiu on public.separacao_log;
create trigger trg_log_quem_imprimiu after insert on public.separacao_log
for each row when (new.evento = 'etiqueta_impressa') execute function public.separacao_acerta_quem_imprimiu();

-- a TAG so vira 'aplicada' no fim da impressao: fecha se todos os pedidos ja sairam
create or replace function public.tags_lote_fecha_ao_aplicar() returns trigger
language plpgsql security definer set search_path = public as $f$
begin perform separacao_fechar_tag(new.tag); return new; end $f$;
revoke all on function public.tags_lote_fecha_ao_aplicar() from public, anon, authenticated;
drop trigger if exists trg_tags_lote_fecha on public.tags_lote;
create trigger trg_tags_lote_fecha after update of status on public.tags_lote
for each row when (new.status = 'aplicada' and old.status = 'imprimindo') execute function public.tags_lote_fecha_ao_aplicar();

-- ============ leitura das telas ============
create or replace function public.separacao_lotes(p_de date, p_ate date, p_busca text default null, p_quem text default null, p_limite int default 300)
returns jsonb language plpgsql stable security definer set search_path = public as $f$
declare v_b text := nullif(btrim(p_busca), ''); v_out jsonb;
begin
  if not (tem_modulo('galpao') or tem_modulo('devolucoes')) then raise exception 'sem acesso' using errcode = '42501'; end if;
  with alvo as (
    select t.* from tags_lote t
     where coalesce(t.status,'') <> 'cancelada'
       and case when v_b is null then t.data between p_de and p_ate else t.data > current_date - 120 end
       and (v_b is null or t.tag ilike v_b || '%' or t.sku = v_b
            or t.tag in (select s.tag_lote from separacao_tiny s where s.tag_lote is not null and s.data_criacao > now() - interval '130 days'
                          and (s.numero_ecommerce ilike '%' || v_b || '%' or s.venda_numero = v_b or s.sku_unico = v_b
                               or (length(v_b) >= 3 and ia_bate_busca(s.sku_unico, s.nome_produto, v_b)))))
  ), l as (
    select t.tag, t.data, t.sequencia, t.sku, t.tipo_envio, t.criado_em, s.*, e.impresso_em,
           coalesce(t.finalizada_por, e.quem) quem
      from alvo t
      cross join lateral (
        select count(*) pedidos, sum(x.qtd_unidades) unidades, max(x.qtd_unidades) un_max, min(x.qtd_unidades) un_min,
               (array_agg(x.nome_produto order by x.separacao_id))[1] nome, bool_or(x.qtd_skus > 1) multi,
               count(*) filter (where x.situacao = 1) na_fila,
               count(*) filter (where x.situacao = 1 and x.falta_estoque_em is not null) faltas,
               count(*) filter (where x.situacao = 1 and exists (select 1 from impressao_etiquetas i where i.separacao_id = x.separacao_id and i.estado in ('error','preso'))
                                  and not exists (select 1 from impressao_etiquetas i where i.separacao_id = x.separacao_id and i.estado in ('done','forcado','sent'))) erros,
               min(p.ship_by_date) prazo
          from separacao_tiny x left join pedidos p on p.id = x.numero_ecommerce
         where x.tag_lote = t.tag) s
      left join lateral (
        select min(g.criado_em) filter (where g.evento = 'etiqueta_impressa') impresso_em,
               coalesce((array_agg(g.usuario order by g.criado_em desc) filter (where g.evento = 'etiqueta_impressa' and g.usuario is not null
                           and coalesce(g.detalhe->>'via','') <> 'monitoramento-reimprimir'))[1],
                        (array_agg(g.usuario order by g.criado_em) filter (where g.evento = 'tag_aplicada' and g.usuario is not null))[1]) quem
          from separacao_log g where g.tag = t.tag) e on true
     where s.pedidos > 0
  )
  select jsonb_build_object(
    'total', count(*), 'pedidos', coalesce(sum(pedidos),0), 'unidades', coalesce(sum(unidades),0),
    'pendentes', count(*) filter (where na_fila > 0),
    'pessoas', (select coalesce(jsonb_agg(jsonb_build_object('nome', quem, 'pedidos', n) order by n desc), '[]') from (select quem, sum(pedidos) n from l where quem is not null group by 1) q),
    'lotes', (select coalesce(jsonb_agg(to_jsonb(r) order by r.data desc, r.sequencia desc), '[]') from (
        select l.tag, l.data, l.sequencia, l.sku, l.tipo_envio, coalesce(l.impresso_em, l.criado_em) hora, l.impresso_em is not null impresso,
               l.pedidos, l.unidades, l.un_max, l.un_min, l.multi, case when l.multi then 'Vários produtos' else l.nome end nome,
               l.na_fila, l.faltas, l.erros, l.prazo, l.quem, f.foto
          from l left join view_foto_produto f on f.sku = l.sku
         where p_quem is null or l.quem = p_quem
         order by l.data desc, l.sequencia desc limit least(p_limite, 600)) r))
    into v_out from l where p_quem is null or quem = p_quem;
  return v_out;
end $f$;

create or replace function public.separacao_lote_detalhe(p_tag text) returns jsonb
language plpgsql stable security definer set search_path = public as $f$
begin
  if not (tem_modulo('galpao') or tem_modulo('devolucoes')) then raise exception 'sem acesso' using errcode = '42501'; end if;
  return jsonb_build_object(
    'pode_voltar', separacao_voltar_ligado(),
    'pedidos', (select coalesce(jsonb_agg(to_jsonb(r) order by r.numero), '[]') from (
      select s.separacao_id, coalesce(s.numero_ecommerce, s.venda_numero) numero, s.marca_canal, s.qtd_unidades unidades, s.situacao,
             s.itens_json itens, s.qtd_skus,
             case when coalesce(p.status_pedido,'') ilike 'cancel%' then 'cancelado'
                  when s.situacao = 1 and s.falta_estoque_em is not null then 'falta'
                  when s.situacao = 1 then case i.e when 4 then 'impresso' when 3 then 'imprimindo' when 2 then 'erro' else 'sem_etiqueta' end
                  else 'embalado' end estado,
             i.impressoes, i.ultima
        from separacao_tiny s left join pedidos p on p.id = s.numero_ecommerce
        left join lateral (select max(case when x.estado in ('done','forcado') then 4 when x.estado = 'sent' then 3 when x.estado in ('error','preso') then 2 end) e,
                                  count(*) filter (where x.estado in ('done','forcado')) impressoes,
                                  max(coalesce(x.confirmado_em, x.enviado_em)) filter (where x.estado in ('done','forcado')) ultima
                             from impressao_etiquetas x where x.separacao_id = s.separacao_id) i on true
       where s.tag_lote = p_tag) r),
    'eventos', (select coalesce(jsonb_agg(to_jsonb(r) order by r.em), '[]') from (
      select min(g.criado_em) em, g.evento, g.usuario, coalesce(g.detalhe->>'via','') via, count(*) n,
             bool_or(coalesce(g.detalhe->>'forcar', g.detalhe->>'forcado') = 'true') forcado,
             case when count(*) = 1 then max(g.order_sn) end pedido
        from separacao_log g where g.tag = p_tag
       group by g.evento, g.usuario, coalesce(g.detalhe->>'via',''), date_trunc('minute', g.criado_em)) r));
end $f$;

-- por pessoa: pedidos embalados no periodo e reclamacoes de clientes abertas no periodo
create or replace function public.separacao_por_pessoa(p_de date, p_ate date) returns jsonb
language plpgsql stable security definer set search_path = public as $f$
declare v_i timestamptz := p_de::timestamp at time zone 'America/Sao_Paulo'; v_f timestamptz := (p_ate + 1)::timestamp at time zone 'America/Sao_Paulo';
begin
  if not (tem_modulo('galpao') or tem_modulo('devolucoes')) then raise exception 'sem acesso' using errcode = '42501'; end if;
  return (with emb as (
      select usuario nome, count(*) pedidos, sum(un) unidades from (
        select distinct on (g.separacao_id) g.separacao_id, g.usuario, s.qtd_unidades un
          from separacao_log g join separacao_tiny s on s.separacao_id = g.separacao_id
         where g.evento = 'embalado' and g.separacao_id is not null and g.criado_em >= v_i and g.criado_em < v_f and s.situacao <> 1
         order by g.separacao_id, g.criado_em desc) x where usuario is not null group by 1
    ), err as materialized (
      select separador nome, count(*) filter (where causa = 'separacao_item_errado') errado,
             count(*) filter (where causa = 'separacao_item_faltando') faltando, count(*) filter (where grupo = 'embalagem') embalagem
        from view_devolucao_erros where data >= v_i and data < v_f and grupo in ('separacao','embalagem') group by 1)
    select coalesce(jsonb_agg(jsonb_build_object('nome', coalesce(e.nome, r.nome), 'pedidos', coalesce(e.pedidos,0), 'unidades', coalesce(e.unidades,0),
        'errado', coalesce(r.errado,0), 'faltando', coalesce(r.faltando,0), 'embalagem', coalesce(r.embalagem,0)) order by coalesce(e.pedidos,0) desc), '[]')
      from emb e full join err r on r.nome = e.nome);
end $f$;

-- ============ voltar o pedido para a fila (muda no Tiny primeiro; sem o OK dele nada muda aqui) ============
create or replace function public.separacao_voltar_ligado() returns boolean language sql immutable set search_path = public as $f$ select false $f$;

create or replace function public.separacao_tiny_situacao(p_id bigint, p_situacao int) returns int
language plpgsql security definer set search_path = public, extensions as $f$
declare v_tk text; v_r extensions.http_response;
begin
  select access_token into v_tk from oauth_tokens_tiny where conta = 'ottz' order by atualizado_em desc limit 1;
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '6000');
  if p_situacao is null then
    v_r := extensions.http(('GET', 'https://api.tiny.com.br/public-api/v3/separacao/' || p_id, array[extensions.http_header('Authorization','Bearer ' || v_tk)], null, null)::extensions.http_request);
    return case when v_r.status between 200 and 299 then (v_r.content::jsonb->>'situacao')::int else -v_r.status end;
  end if;
  v_r := extensions.http(('PUT', 'https://api.tiny.com.br/public-api/v3/separacao/' || p_id || '/situacao', array[extensions.http_header('Authorization','Bearer ' || v_tk)],
        'application/json', jsonb_build_object('situacao', p_situacao)::text)::extensions.http_request);
  return v_r.status;
end $f$;

create or replace function public.separacao_voltar_fila(p_separacao_id bigint, p_por text default null) returns jsonb
language plpgsql security definer set search_path = public as $f$
declare s separacao_tiny; v_st int; v_ped text;
begin
  if not tem_modulo('galpao') then raise exception 'sem acesso' using errcode = '42501'; end if;
  if not separacao_voltar_ligado() then return jsonb_build_object('ok', false, 'erro', 'Voltar para a fila ainda não está liberado.'); end if;
  select * into s from separacao_tiny where separacao_id = p_separacao_id for update;
  if s.separacao_id is null or s.situacao <> 3 then return jsonb_build_object('ok', false, 'erro', 'Este pedido não está como embalado (já saiu ou já está na fila).'); end if;
  select status_pedido into v_ped from pedidos where id = s.numero_ecommerce;
  if coalesce(v_ped,'') in ('SHIPPED','TO_CONFIRM_RECEIVE','COMPLETED','CANCELLED','IN_CANCEL','cancelled') then
    return jsonb_build_object('ok', false, 'erro', 'O pedido já foi enviado ou cancelado no marketplace.'); end if;
  v_st := separacao_tiny_situacao(p_separacao_id, 1);
  if v_st not between 200 and 299 then return jsonb_build_object('ok', false, 'erro', 'O Tiny não aceitou (HTTP ' || v_st || '). Nada mudou.'); end if;
  delete from separacao_embalar_fila where separacao_id = p_separacao_id;
  update separacao_tiny set situacao = 1, tag_lote = null, tag_lote_em = null, atualizado_em = now() where separacao_id = p_separacao_id;
  update impressao_etiquetas set estado = 'error', forcado_motivo = 'voltou para a fila', atualizado_em = now()
   where separacao_id = p_separacao_id and estado in ('done','forcado','sent','preso');
  update tags_lote set qtd_pedidos = greatest(coalesce(qtd_pedidos,1) - 1, 0) where tag = s.tag_lote;
  insert into separacao_log(evento, tag, order_sn, separacao_id, sku, usuario, detalhe)
  values ('voltou_fila', s.tag_lote, s.numero_ecommerce, p_separacao_id, s.sku_unico, p_por, jsonb_build_object('via','monitoramento'));
  return jsonb_build_object('ok', true);
end $f$;

do $g$ declare f text; begin
  foreach f in array array['separacao_lotes(date,date,text,text,int)','separacao_lote_detalhe(text)','separacao_por_pessoa(date,date)','separacao_voltar_fila(bigint,text)','separacao_voltar_ligado()'] loop
    execute 'revoke all on function public.' || f || ' from public, anon'; execute 'grant execute on function public.' || f || ' to authenticated, service_role'; end loop;
  execute 'revoke all on function public.separacao_tiny_situacao(bigint,int) from public, anon, authenticated';
end $g$;
