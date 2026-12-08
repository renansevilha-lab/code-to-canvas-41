-- Cadastro só no app (08/dez/2026, pedido do dono): produtos cujo tipo e composição de kit são do APP, não do Tiny.
-- A leitura do Tiny (tiny-sync-produtos) não muda o tipo nem apaga/altera o kit dos SKUs de produto_cadastro_app.
-- Para o app mudar de propósito: set_config('app.cadastro_app', '1', true) na mesma transação.
-- Desfazer: drop trigger trg_cadastro_app_kit on produto_kits; drop trigger trg_cadastro_app_produto on produtos;
--           drop function trg_cadastro_app_kit(); drop function trg_cadastro_app_produto(); drop table produto_cadastro_app;
create table if not exists public.produto_cadastro_app (sku text primary key, motivo text, criado_em timestamptz not null default now());
alter table public.produto_cadastro_app enable row level security;
drop policy if exists ler on public.produto_cadastro_app;
create policy ler on public.produto_cadastro_app for select to authenticated using (true);
grant select on public.produto_cadastro_app to authenticated;
grant all on public.produto_cadastro_app to service_role;
insert into public.produto_cadastro_app (sku, motivo)
select sku, 'familia Ecoprime: cadastro e kit so no app (dono, 08/dez/2026)' from public.produtos
where sku in ('16876','16877','16878') or sku_pai = '16878' on conflict do nothing;
-- refaz o cadastro, caso a leitura do Tiny tenha passado antes
insert into public.produto_kits (sku_kit, sku_componente, quantidade, nome_kit, nome_componente)
select p.sku, '16877', q.q, p.nome, (select nome from public.produtos where sku = '16877')
from (values ('16894', 2), ('16895', 3), ('16896', 4)) q(s, q) join public.produtos p on p.sku = q.s
where not exists (select 1 from public.produto_kits k where k.sku_kit = p.sku);
update public.produtos set tipo = 'K' where sku in ('16894','16895','16896') and tipo is distinct from 'K';
create or replace function public.trg_cadastro_app_produto() returns trigger language plpgsql set search_path = public as $f$
begin
  if new.tipo is distinct from old.tipo and coalesce(current_setting('app.cadastro_app', true), '') <> '1'
     and exists (select 1 from produto_cadastro_app c where c.sku = old.sku) then
    new.tipo := old.tipo;
  end if;
  return new;
end $f$;
drop trigger if exists trg_cadastro_app_produto on public.produtos;
create trigger trg_cadastro_app_produto before update of tipo on public.produtos for each row execute function public.trg_cadastro_app_produto();
create or replace function public.trg_cadastro_app_kit() returns trigger language plpgsql set search_path = public as $f$
begin
  if coalesce(current_setting('app.cadastro_app', true), '') <> '1'
     and exists (select 1 from produto_cadastro_app c where c.sku = old.sku_kit) then
    return null;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $f$;
drop trigger if exists trg_cadastro_app_kit on public.produto_kits;
create trigger trg_cadastro_app_kit before update or delete on public.produto_kits for each row execute function public.trg_cadastro_app_kit();
