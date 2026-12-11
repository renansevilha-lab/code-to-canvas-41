-- Conciliação do Flex (fatura da SOS Envios Express × pedidos do ML) — 11/dez/2026, pedido do dono.
-- Só funções novas e uma rotina; nenhuma tabela/view existente muda. Migração flex_conciliacao.
--
-- Para cada envio cobrado na fatura (flex_frete_fatura) mostra o pedido, o peso real (pedido_peso_envio: cadastro ou peso
-- do nome, kit pela composição), o tamanho que o peso pede (flex_frete_regra: ≤ limite_p_kg = P, ≤ limite_g1_kg = G1,
-- acima G2), o crédito de frete do ML (flex_frete_pedido) e se o produto de pedido cancelado voltou.
-- Pontos para contestar / cobrar:
--   avulso                 = envio sem pedido do ML ligado (canal 'avulso' ou sem order_ids): confirmar se é nosso.
--   cancelado_antes_envio  = pedido cancelado pelo comprador antes do envio (motivo ≠ mediations) e a SOS cobrou.
--   cancelado_sem_devolucao= pedido cancelado, a SOS diz ENTREGUE e não há entrada em devolucoes_recebidas nem
--                            devolução do ML entregue (ml_envio_devolucao status delivered): produto perdido.
--   tamanho_errado         = cobrado acima do tamanho que o peso pede (ex.: G1 com ≤ 8,05 kg). Só com peso completo.
-- contestar_sos = valor (avulso / cancelado antes do envio) ou valor − valor do tamanho certo.
-- prejuizo_produto = CMV do pedido cancelado que não voltou (pedidos.cmv_total).
--
-- O AGENTE: flex_conciliacao_agente() (cron flex-conciliacao-agente, 08h27 BRT) grava o relatório da ÚLTIMA fatura em
-- relatorios_agentes (agente 'conciliacao_flex', data_referencia = data da fatura) e avisa no Discord (#atualizações)
-- quando uma fatura nova entra ou muda (assinatura = envios + valor + última importação). A planilha sai pelo script
-- scripts/conciliacao-flex-xlsx.mjs (tarefa local agente-conciliacao-flex).
--
-- Desfazer:
--   select cron.unschedule('flex-conciliacao-agente');
--   drop function if exists public.flex_conciliacao_agente();
--   drop function if exists public.flex_conciliacao_resumo(date);
--   drop function if exists public.flex_conciliacao_envios(date);
--   delete from relatorios_agentes where agente = 'conciliacao_flex';

create or replace function public.flex_conciliacao_envios(p_fatura date default null)
returns table(
  fatura date, id_envio text, data_bipe date, tamanho text, valor numeric, canal text, status_sos text,
  pedidos text, situacao text, motivo_cancelamento text, venda numeric, cmv numeric, itens text,
  peso_kg numeric, peso_completo boolean, tamanho_pelo_peso text, valor_pelo_peso numeric, credito_ml numeric,
  devolucao text, avulso boolean, cancelado boolean, cancelado_antes_envio boolean, cancelado_sem_devolucao boolean,
  tamanho_errado boolean, contestar_sos numeric, prejuizo_produto numeric, categoria text, motivo text, reembolso_cmv numeric)
language sql stable security invoker set search_path = public
as $$
with rg as (select * from flex_frete_regra where id = 1),
base as (
  select f.fatura, f.id_envio, f.data_bipe, f.tamanho, f.valor, f.canal, f.status_canal,
         coalesce(f.order_ids, '{}'::text[]) ids,
         (f.canal = 'avulso') e_avulso
  from flex_frete_fatura f
  where p_fatura is null or f.fatura = p_fatura
),
ped as (
  select b.*, pd.*, it.itens, w.kg, w.completo, cr.credito, dv.devolucao, dv.voltou
  from base b
  left join lateral (
    select string_agg(p.id, ', ' order by p.id) pedidos,
           string_agg(distinct p.status_pedido, ', ') situacao,
           string_agg(distinct p.motivo_cancelamento, ', ') motivo_canc,
           coalesce(bool_or(p.status_pedido = 'CANCELLED'), false) canc,
           coalesce(bool_or(p.status_pedido = 'CANCELLED' and coalesce(p.motivo_cancelamento, '') <> 'mediations'), false) canc_antes,
           sum(p.subtotal_produtos) venda, sum(p.cmv_total) cmv,
           array_agg(p.pack_id::text) filter (where p.pack_id is not null) packs
    from pedidos p where p.id = any(b.ids)) pd on true
  left join lateral (
    select string_agg(trim(to_char(pi.quantidade, 'FM999990')) || 'x ' || coalesce(nullif(pi.sku_filho, ''), pi.sku_pai)
                      || coalesce(' ' || left(pr.nome, 50), ''), ' + ') itens
    from pedido_itens pi left join produtos pr on pr.sku = coalesce(nullif(pi.sku_filho, ''), pi.sku_pai)
    where pi.pedido_id = any(b.ids)) it on true
  left join lateral (
    select sum(x.peso_kg) kg, coalesce(bool_and(x.peso_completo), false) and count(*) > 0 completo
    from unnest(b.ids) o, lateral pedido_peso_envio(o) x) w on true
  left join lateral (
    select sum(x.credito) credito
    from pedidos p, lateral flex_frete_pedido(p.id, p.pack_id::text) x
    where p.id = any(b.ids) and p.status_pedido <> 'CANCELLED') cr on true
  left join lateral (
    select coalesce(
             (select 'recebida no galpão em ' || to_char(min(d.recebido_em) at time zone 'America/Sao_Paulo', 'DD/MM')
                from devolucoes_recebidas d
               where d.order_sn = any(b.ids || coalesce(pd.packs, '{}'::text[])) having count(*) > 0),
             (select 'devolução ML: ' || string_agg(distinct coalesce(e.status, '?'), ', ')
                from ml_envio_devolucao e where e.order_id = any(b.ids) and e.tipo = 'return' having count(*) > 0),
             (select 'reclamação ML ' || string_agg(distinct coalesce(c.status, '?') || coalesce('/' || (c.resolucao->>'reason'), ''), ', ')
                from ml_claims c where c.order_id = any(b.ids) having count(*) > 0)) devolucao,
           exists (select 1 from devolucoes_recebidas d where d.order_sn = any(b.ids || coalesce(pd.packs, '{}'::text[])))
           or exists (select 1 from ml_envio_devolucao e where e.order_id = any(b.ids) and e.tipo = 'return'
                        and e.status = 'delivered') voltou) dv on true
),
calc as (
  select p.*,
         case when not p.completo or p.kg is null then null
              when p.kg <= rg.limite_p_kg then 'P' when p.kg <= rg.limite_g1_kg then 'G1' else 'G2' end tam_peso,
         rg.preco_p, rg.preco_g1, rg.preco_g2
  from ped p, rg
),
fim as (
  select c.*,
         case c.tam_peso when 'P' then c.preco_p when 'G1' then c.preco_g1 when 'G2' then c.preco_g2 end val_peso,
         (not c.e_avulso and c.canc and not c.voltou and (c.canc_antes or c.status_canal ilike 'ENTREGUE%')) sem_dev
  from calc c
)
select f.fatura, f.id_envio, f.data_bipe, f.tamanho, f.valor, f.canal, f.status_canal,
       f.pedidos, f.situacao, f.motivo_canc, f.venda, f.cmv, f.itens,
       round(f.kg, 2), f.completo, f.tam_peso, f.val_peso, f.credito,
       f.devolucao, f.e_avulso, f.canc, f.canc_antes, f.sem_dev,
       (not f.e_avulso and not f.canc_antes and f.val_peso is not null and f.valor > f.val_peso + 0.005) tam_errado,
       round(case when f.e_avulso or f.canc_antes then f.valor
                  when f.val_peso is not null and f.valor > f.val_peso + 0.005 then f.valor - f.val_peso
                  else 0 end, 2) contestar,
       round(case when f.sem_dev and not f.canc_antes then coalesce(f.cmv, 0) else 0 end, 2) prejuizo,
       case when f.e_avulso then 'avulso'
            when cardinality(f.ids) = 0 then 'pedido não ligado'
            when f.canc_antes and f.sem_dev then 'cancelado antes do envio e não voltou'
            when f.canc_antes then 'cancelado antes do envio'
            when f.sem_dev then 'cancelado sem devolução'
            when f.canc then 'cancelado (devolvido)'
            when f.val_peso is not null and f.valor > f.val_peso + 0.005 then 'tamanho cobrado acima do peso'
            else 'ok' end categoria,
       case when f.e_avulso then 'Envio sem pedido do Mercado Livre: confirmar com a equipe se foi envio nosso'
            when cardinality(f.ids) = 0 then 'Envio do ML que não foi ligado a pedido (o extrato do Mercado Pago só começa em 24/09/2026)'
            when f.canc_antes then 'Pedido cancelado pelo comprador (' || coalesce(f.motivo_canc, '?') || ') e a SOS cobrou o envio'
                 || case when f.sem_dev then '; o produto não voltou: cobrar da SOS o frete e o custo do produto (R$ ' || translate(to_char(coalesce(f.cmv, 0), 'FM990D00'), '.', ',') || ')' else '' end
            when f.sem_dev then 'Pedido cancelado (' || coalesce(f.motivo_canc, '?') || '), SOS diz entregue e o produto não voltou'
            when f.val_peso is not null and f.valor > f.val_peso + 0.005 then
                 'Cobrado ' || f.tamanho || ' com ' || trim(to_char(f.kg, 'FM990D00')) || ' kg: pelo peso seria ' || f.tam_peso
            else null end motivo,
       round(case when f.canc_antes and f.sem_dev then coalesce(f.cmv, 0) else 0 end, 2) reembolso_cmv
from fim f
order by f.fatura, f.data_bipe, f.id_envio;
$$;

create or replace function public.flex_conciliacao_resumo(p_fatura date)
returns jsonb
language sql stable security invoker set search_path = public
as $$
with e as (select * from flex_conciliacao_envios(p_fatura))
select jsonb_build_object(
  'fatura', p_fatura,
  'periodo', jsonb_build_object('de', min(data_bipe), 'ate', max(data_bipe)),
  'envios', count(*),
  'cobrado', coalesce(sum(valor), 0),
  'por_tamanho', (select jsonb_object_agg(t, jsonb_build_object('envios', n, 'valor', v))
                    from (select tamanho t, count(*) n, sum(valor) v from e group by 1) x),
  'validos', jsonb_build_object(
      'envios', count(*) filter (where pedidos is not null and not cancelado),
      'custo_sos', coalesce(sum(valor) filter (where pedidos is not null and not cancelado), 0),
      'credito_ml', coalesce(sum(credito_ml) filter (where pedidos is not null and not cancelado), 0)),
  'nao_ligados', jsonb_build_object('envios', count(*) filter (where pedidos is null and not avulso), 'valor', coalesce(sum(valor) filter (where pedidos is null and not avulso), 0)),
  'avulsos', jsonb_build_object('envios', count(*) filter (where avulso), 'valor', coalesce(sum(valor) filter (where avulso), 0)),
  'cancelados_cobrados', jsonb_build_object('envios', count(*) filter (where cancelado),
      'valor', coalesce(sum(valor) filter (where cancelado), 0),
      'antes_do_envio', count(*) filter (where cancelado_antes_envio),
      'valor_antes_do_envio', coalesce(sum(valor) filter (where cancelado_antes_envio), 0)),
  'cancelados_sem_devolucao', jsonb_build_object('envios', count(*) filter (where cancelado_sem_devolucao),
      'cmv', coalesce(sum(prejuizo_produto), 0) + coalesce(sum(reembolso_cmv), 0), 'venda', coalesce(sum(venda) filter (where cancelado_sem_devolucao), 0)),
  'tamanho_errado', jsonb_build_object('envios', count(*) filter (where tamanho_errado),
      'a_mais', coalesce(sum(contestar_sos) filter (where tamanho_errado), 0)),
  'sem_peso', count(*) filter (where pedidos is not null and not peso_completo),
  'contestar_sos', coalesce(sum(contestar_sos), 0),
  'reembolso_cmv', coalesce(sum(reembolso_cmv), 0),
  'reembolso_cmv_envios', count(*) filter (where reembolso_cmv > 0),
  'cobrar_sos_total', coalesce(sum(contestar_sos), 0) + coalesce(sum(reembolso_cmv), 0),
  'prejuizo_produto', coalesce(sum(prejuizo_produto), 0),
  'assinatura', count(*) || '|' || coalesce(sum(valor), 0) || '|' ||
                coalesce((select max(importado_em)::text from flex_frete_fatura where fatura = p_fatura), ''))
from e;
$$;

create or replace function public.flex_conciliacao_agente()
returns jsonb
language plpgsql security definer set search_path = public, extensions
as $$
declare
  v_chave text := 'sb_publishable_p9wUZdS4TdWF6cRgP8QwEA_Rh5jhqmA';
  r record; v jsonb; v_ant text; v_html text; v_txt text; v_dest text; v_linhas text; v_dec jsonb;
  v_feitas jsonb := '[]'::jsonb; v_pend_dia date;
begin
  -- só a última fatura enviada pela SOS (pedido do dono, 11/dez): as anteriores não são reconciliadas
  for r in select max(f.fatura) fatura from flex_frete_fatura f loop
    v := flex_conciliacao_resumo(r.fatura);
    select resumo->>'assinatura' into v_ant from relatorios_agentes
     where agente = 'conciliacao_flex' and data_referencia = r.fatura;
    continue when v_ant is not distinct from v->>'assinatura';

    v_dest := 'Fatura SOS de ' || to_char(r.fatura, 'DD/MM') || ': R$ ' || translate(to_char((v->>'cobrado')::numeric, 'FM999G990D00'), ',.', '.,')
      || ' em ' || (v->>'envios') || ' envios; cobrar da SOS R$ ' || translate(to_char((v->>'cobrar_sos_total')::numeric, 'FM999G990D00'), ',.', '.,')
      || case when (v->'cancelados_sem_devolucao'->>'envios')::int > 0
              then ' e ' || (v->'cancelados_sem_devolucao'->>'envios') || ' cancelados sem devolução' else '' end || '.';

    v_dec := '[]'::jsonb;
    if (v->'cancelados_cobrados'->>'antes_do_envio')::int > 0 then
      v_dec := v_dec || jsonb_build_object('tom', 'red', 'o_que', 'Contestar ' || (v->'cancelados_cobrados'->>'antes_do_envio')
        || ' envios de pedidos cancelados antes do envio', 'detalhe', 'R$ ' || translate(to_char((v->'cancelados_cobrados'->>'valor_antes_do_envio')::numeric, 'FM999G990D00'), ',.', '.,') || ' na fatura da SOS');
    end if;
    if (v->'cancelados_sem_devolucao'->>'envios')::int > 0 then
      v_dec := v_dec || jsonb_build_object('tom', 'red', 'o_que', (v->'cancelados_sem_devolucao'->>'envios')
        || ' pedidos cancelados entregues e o produto não voltou', 'detalhe', 'custo R$ ' || translate(to_char((v->'cancelados_sem_devolucao'->>'cmv')::numeric, 'FM999G990D00'), ',.', '.,') || ': cobrar a SOS ou abrir reclamação no ML');
    end if;
    if (v->'avulsos'->>'envios')::int > 0 then
      v_dec := v_dec || jsonb_build_object('tom', 'amber', 'o_que', (v->'avulsos'->>'envios') || ' envios avulsos sem pedido do ML',
        'detalhe', 'R$ ' || translate(to_char((v->'avulsos'->>'valor')::numeric, 'FM999G990D00'), ',.', '.,') || ': confirmar se foram nossos');
    end if;
    if (v->'tamanho_errado'->>'envios')::int > 0 then
      v_dec := v_dec || jsonb_build_object('tom', 'amber', 'o_que', (v->'tamanho_errado'->>'envios') || ' envios cobrados num tamanho acima do peso',
        'detalhe', 'R$ ' || translate(to_char((v->'tamanho_errado'->>'a_mais')::numeric, 'FM999G990D00'), ',.', '.,') || ' a mais');
    end if;
    v := v || jsonb_build_object('versao', 'v1', 'decisoes', v_dec);

    select string_agg('<tr><td>' || id_envio || '</td><td>' || to_char(data_bipe, 'DD/MM') || '</td><td>' || tamanho || '</td><td>'
             || translate(to_char(valor, 'FM990D00'), ',.', '.,') || '</td><td>' || coalesce(pedidos, '—') || '</td><td>' || categoria || '</td><td>'
             || translate(to_char(contestar_sos, 'FM990D00'), ',.', '.,') || '</td><td>' || coalesce(motivo, '') || '</td></tr>', '' order by categoria, data_bipe),
           string_agg(id_envio || ' | ' || to_char(data_bipe, 'DD/MM') || ' | ' || tamanho || ' | ' || translate(to_char(valor, 'FM990D00'), ',.', '.,')
             || ' | ' || coalesce(pedidos, '-') || ' | ' || categoria || ' | ' || translate(to_char(contestar_sos, 'FM990D00'), ',.', '.,')
             || ' | ' || coalesce(motivo, ''), E'\n' order by categoria, data_bipe)
      into v_linhas, v_txt
      from flex_conciliacao_envios(r.fatura) where categoria not in ('ok', 'cancelado (devolvido)', 'pedido não ligado');

    v_html := '<h2>Conciliação do Flex — fatura SOS de ' || to_char(r.fatura, 'DD/MM/YYYY') || '</h2>'
      || '<p>Coletas de ' || to_char((v->'periodo'->>'de')::date, 'DD/MM') || ' a ' || to_char((v->'periodo'->>'ate')::date, 'DD/MM')
      || '. ' || (v->>'envios') || ' envios, R$ ' || translate(to_char((v->>'cobrado')::numeric, 'FM999G990D00'), ',.', '.,') || '.</p>'
      || '<table><tr><th>Item</th><th>Envios</th><th>R$</th></tr>'
      || '<tr><td>Pedidos válidos: cobrado pela SOS</td><td>' || (v->'validos'->>'envios') || '</td><td>' || translate(to_char((v->'validos'->>'custo_sos')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Pedidos válidos: crédito de frete do ML</td><td></td><td>' || translate(to_char((v->'validos'->>'credito_ml')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Cancelados cobrados (antes do envio: ' || (v->'cancelados_cobrados'->>'antes_do_envio') || ')</td><td>' || (v->'cancelados_cobrados'->>'envios') || '</td><td>' || translate(to_char((v->'cancelados_cobrados'->>'valor')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Cancelados sem devolução (custo do produto)</td><td>' || (v->'cancelados_sem_devolucao'->>'envios') || '</td><td>' || translate(to_char((v->'cancelados_sem_devolucao'->>'cmv')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Envios avulsos</td><td>' || (v->'avulsos'->>'envios') || '</td><td>' || translate(to_char((v->'avulsos'->>'valor')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Tamanho cobrado acima do peso (a mais)</td><td>' || (v->'tamanho_errado'->>'envios') || '</td><td>' || translate(to_char((v->'tamanho_errado'->>'a_mais')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Frete a contestar com a SOS</td><td></td><td>' || translate(to_char((v->>'contestar_sos')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td>Reembolso do custo dos produtos que não voltaram</td><td>' || (v->>'reembolso_cmv_envios') || '</td><td>' || translate(to_char((v->>'reembolso_cmv')::numeric, 'FM999G990D00'), ',.', '.,') || '</td></tr>'
      || '<tr><td><b>Total a cobrar da SOS</b></td><td></td><td><b>' || translate(to_char((v->>'cobrar_sos_total')::numeric, 'FM999G990D00'), ',.', '.,') || '</b></td></tr></table>'
      || '<h3>Envios para conferir</h3><table><tr><th>Envio</th><th>Coleta</th><th>Tam.</th><th>R$</th><th>Pedido</th><th>Situação</th><th>Contestar</th><th>Motivo</th></tr>'
      || coalesce(v_linhas, '<tr><td colspan="8">Nenhum</td></tr>') || '</table>';
    v_txt := v_dest || E'\n\nEnvio | Coleta | Tam. | R$ | Pedido | Situação | Contestar | Motivo\n' || coalesce(v_txt, 'Nenhum');

    insert into relatorios_agentes (agente, data_referencia, categoria, titulo, destaque, resumo, corpo_html, corpo_texto)
    values ('conciliacao_flex', r.fatura, 'Financeiro', 'Conciliação do Flex (SOS) · fatura ' || to_char(r.fatura, 'DD/MM/YYYY'),
            v_dest, v, v_html, v_txt)
    on conflict (agente, data_referencia) do update
      set destaque = excluded.destaque, resumo = excluded.resumo, corpo_html = excluded.corpo_html,
          corpo_texto = excluded.corpo_texto, titulo = excluded.titulo, categoria = excluded.categoria, gerado_em = now();

    -- Discord só para fatura importada nos últimos 7 dias (a 1ª rodada grava o histórico sem avisar)
    if exists (select 1 from flex_frete_fatura where fatura = r.fatura and importado_em > now() - interval '7 days') then
    perform net.http_post(
      url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/discord-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_chave, 'apikey', v_chave),
      body := jsonb_build_object('canal', 'atualizacoes', 'nivel', case when (v->>'contestar_sos')::numeric > 0 then 'aviso' else 'ok' end,
        'titulo', 'Conciliação do Flex: fatura SOS de ' || to_char(r.fatura, 'DD/MM'),
        'mensagem', v_dest || ' Detalhe em Relatórios (Financeiro) e na planilha do agente.'),
      timeout_milliseconds := 20000);
    end if;
    v_feitas := v_feitas || jsonb_build_object('fatura', r.fatura, 'contestar', v->'contestar_sos');
  end loop;
  return jsonb_build_object('atualizadas', v_feitas);
end $$;

revoke all on function public.flex_conciliacao_envios(date) from public, anon;
revoke all on function public.flex_conciliacao_resumo(date) from public, anon;
revoke all on function public.flex_conciliacao_agente() from public, anon, authenticated;
grant execute on function public.flex_conciliacao_envios(date) to authenticated, service_role;
grant execute on function public.flex_conciliacao_resumo(date) to authenticated, service_role;
grant execute on function public.flex_conciliacao_agente() to service_role;

select cron.schedule('flex-conciliacao-agente', '27 11 * * *', $c$select public.flex_conciliacao_agente()$c$);
