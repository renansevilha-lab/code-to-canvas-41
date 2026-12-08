-- Pedido da Temu fora da fila da Separação (pedido do dono, 08/dez/2026).
-- Migração aplicada: separacao_temu_fora_da_fila.
-- A linha continua em separacao_tiny (o sync do Tiny não a recria), mas qualquer
-- gravação a deixa em situação 9 (fora da fila). Não mexe no Tiny nem em pedidos_tiny.

create or replace function public.separacao_temu_fora()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.marca_canal ilike '%temu%' and new.situacao is distinct from 9 then
    new.situacao := 9;
  end if;
  return new;
end $$;

drop trigger if exists trg_separacao_temu_fora on public.separacao_tiny;
create trigger trg_separacao_temu_fora
  before insert or update on public.separacao_tiny
  for each row execute function public.separacao_temu_fora();

update public.separacao_tiny set situacao = 9, atualizado_em = now()
 where marca_canal ilike '%temu%' and situacao <> 9;

-- DESFAZER (a Temu volta à fila na próxima sincronização com o Tiny):
-- drop trigger if exists trg_separacao_temu_fora on public.separacao_tiny;
-- drop function if exists public.separacao_temu_fora();
