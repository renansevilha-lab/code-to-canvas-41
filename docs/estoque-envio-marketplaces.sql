-- Envio do estoque do sistema aos marketplaces, configurável por produto (15/dez/2026, pedido do dono).
-- Antes: a edge fn `estoque` (v6/v7) tinha a lista fixa ENVIA_SHOPEE = 16876, 16877 e só a Shopee.
-- Agora:
--   estoque_envio_config  = por produto controlado pelo sistema (estoque_sistema_sku): manda à Shopee? ao ML? reserva.
--   estoque_envio_vinculo = anúncio (e variação) ligado à mão a um produto/kit, quando o SKU do anúncio não bate
--                           com o nosso (o envio também acha sozinho os anúncios pelo SKU).
-- Escrita só pela edge fn `estoque` (service role), com login de galpão/financeiro. O app só lê.

create table if not exists public.estoque_envio_config (
  sku            text primary key,
  shopee         boolean not null default false,
  ml             boolean not null default false,
  reserva        integer not null default 10 check (reserva >= 0 and reserva <= 100000),
  atualizado_em  timestamptz not null default now(),
  atualizado_por text
);

create table if not exists public.estoque_envio_vinculo (
  id           bigserial primary key,
  marketplace  text not null check (marketplace in ('shopee', 'ml')),
  conta        text not null,          -- shop_id da Shopee ou user_id do ML
  item_id      text not null,          -- item da Shopee ou MLB
  model_id     text not null default '', -- variação da Shopee ('' = anúncio sem variação / ML)
  sku          text not null,          -- produto ou kit vendido nesse anúncio/variação
  item_nome    text,
  model_nome   text,
  criado_em    timestamptz not null default now(),
  criado_por   text,
  unique (marketplace, conta, item_id, model_id)
);
create index if not exists estoque_envio_vinculo_sku on public.estoque_envio_vinculo (sku);

alter table public.estoque_envio_config enable row level security;
alter table public.estoque_envio_vinculo enable row level security;
drop policy if exists app_ler on public.estoque_envio_config;
create policy app_ler on public.estoque_envio_config for select to authenticated
  using ((select tem_modulo('galpao')) or (select tem_modulo('financeiro')));
drop policy if exists app_ler on public.estoque_envio_vinculo;
create policy app_ler on public.estoque_envio_vinculo for select to authenticated
  using ((select tem_modulo('galpao')) or (select tem_modulo('financeiro')));
revoke all on public.estoque_envio_config, public.estoque_envio_vinculo from anon, authenticated;
grant select on public.estoque_envio_config, public.estoque_envio_vinculo to authenticated;
grant all on public.estoque_envio_config, public.estoque_envio_vinculo to service_role;
grant usage, select on sequence public.estoque_envio_vinculo_id_seq to service_role;

-- o que valia fixo no código (família Ecoprime), agora com o Mercado Livre ligado (OK do dono em 15/dez)
insert into public.estoque_envio_config (sku, shopee, ml, reserva, atualizado_por)
values ('16876', true, true, 10, 'carga inicial (era fixo no código)'),
       ('16877', true, true, 10, 'carga inicial (era fixo no código)')
on conflict (sku) do nothing;

-- Desfazer:
-- drop table public.estoque_envio_vinculo; drop table public.estoque_envio_config;
-- (e voltar a edge fn estoque para o commit b1420350, que usa a lista fixa)
