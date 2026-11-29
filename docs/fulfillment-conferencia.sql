-- Fulfillment › Conferência (29/nov/2026, pedido do dono: "um espaço para conferir Fulls", ex. envio 80211200)
-- Enviado (o que a equipe embalou) × recebido no CD do marketplace, por SKU. Só campos NOVOS (nulos); nada muda no
-- que já existe. A conferência não mexe no Tiny.
-- Enviado = qtd_separada; se ninguém contou nada no envio (soma 0), vale o planejado (base = 'planejado').

alter table public.fulfillment_envio_itens
  add column if not exists qtd_recebida integer check (qtd_recebida >= 0),   -- null = ainda não conferido
  add column if not exists obs_recebimento text;
alter table public.fulfillment_envios
  add column if not exists full_conferido_em timestamptz,
  add column if not exists full_conferido_por text;

create or replace view public.view_fulfillment_conferencia_itens with (security_invoker = true) as
select i.id, i.envio_id, i.sku, i.sku_origem, i.titulo, i.ordem, i.qtd_planejada, i.qtd_separada,
       case when b.sep > 0 then i.qtd_separada else i.qtd_planejada end as qtd_enviada,
       case when b.sep > 0 then 'separado' else 'planejado' end as base,
       i.qtd_recebida, i.obs_recebimento,
       i.qtd_recebida - case when b.sep > 0 then i.qtd_separada else i.qtd_planejada end as diferenca
from public.fulfillment_envio_itens i
join lateral (select coalesce(sum(x.qtd_separada), 0) as sep
              from public.fulfillment_envio_itens x where x.envio_id = i.envio_id) b on true;

-- Um envio por linha. Entram: marcados enviados, e os que já passaram da data de coleta com algo contado
-- (inclusive arquivados sem marcar enviado, caso do 80211200).
create or replace view public.view_fulfillment_conferencia with (security_invoker = true) as
select e.id, e.numero, e.marketplace, coalesce(e.empresa, 'ACZ Pet') as empresa, e.centro, e.status,
       e.data_envio_agendada, coalesce(e.data_envio_agendada, (e.criado_em at time zone 'America/Sao_Paulo')::date) as dia,
       e.arquivado_em, e.arquivado_por, e.estoque_lancado_em, e.full_conferido_em, e.full_conferido_por,
       t.n_itens, t.n_conferidos, t.enviado, t.recebido, t.falta, t.sobra, t.base,
       case when e.full_conferido_em is not null and (t.falta > 0 or t.sobra > 0) then 'diferenca'
            when e.full_conferido_em is not null then 'ok'
            when t.n_conferidos > 0 then 'andamento'
            else 'pendente' end as situacao
from public.fulfillment_envios e
join lateral (
  select count(*)::int as n_itens, count(v.qtd_recebida)::int as n_conferidos,
         coalesce(sum(v.qtd_enviada), 0)::int as enviado, coalesce(sum(v.qtd_recebida), 0)::int as recebido,
         coalesce(sum(greatest(-v.diferenca, 0)), 0)::int as falta,
         coalesce(sum(greatest(v.diferenca, 0)), 0)::int as sobra,
         coalesce(sum(v.qtd_separada), 0)::int as sep, min(v.base) as base
  from public.view_fulfillment_conferencia_itens v where v.envio_id = e.id) t on t.n_itens > 0
where e.status = 'enviado'
   or (e.data_envio_agendada < (now() at time zone 'America/Sao_Paulo')::date and t.sep > 0);

revoke all on public.view_fulfillment_conferencia, public.view_fulfillment_conferencia_itens from anon, public;
grant select on public.view_fulfillment_conferencia, public.view_fulfillment_conferencia_itens to authenticated, service_role;

-- Rollback:
-- drop view public.view_fulfillment_conferencia; drop view public.view_fulfillment_conferencia_itens;
-- alter table public.fulfillment_envio_itens drop column qtd_recebida, drop column obs_recebimento;
-- alter table public.fulfillment_envios drop column full_conferido_em, drop column full_conferido_por;
