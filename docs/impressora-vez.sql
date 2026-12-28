-- Impressão: ordem da fila e vez na impressora (28/dez/2026, pedido do dono).
-- 1) print_jobs_pegar devolvia os trabalhos fora de ordem quando pegava 2 ou mais (UPDATE ... RETURNING
--    não respeita o ORDER BY da subconsulta): a identificadora podia sair antes das etiquetas dela.
-- 2) print_vez: quem pede a vez imprime a TAG inteira; os outros esperam na ordem em que pediram.
--    A vez cai sozinha 90 s depois do último sinal da tela. Um pedido por linha, apagado ao soltar.
create or replace function public.print_jobs_pegar(p_agente uuid, p_max integer default 20)
returns setof public.print_jobs
language sql
as $function$
  with pegos as (
    update public.print_jobs j
       set estado = 'pegou', pego_em = now()
     where j.id in (
       select j2.id
         from public.print_jobs j2
         join public.impressoras i on i.id = j2.impressora_id
        where i.agente_id = p_agente and j2.estado = 'pendente'
        order by j2.id
        limit greatest(1, least(p_max, 50))
          for update of j2 skip locked)
    returning j.*)
  select * from pegos order by id;
$function$;

create table if not exists public.print_vez (
  id bigint generated always as identity primary key,
  impressora_id bigint not null references public.impressoras(id) on delete cascade,
  token uuid not null unique,
  rotulo text,
  por text,
  pedido_em timestamptz not null default clock_timestamp(),
  vivo_em timestamptz not null default clock_timestamp(),
  comecou_em timestamptz
);
create index if not exists print_vez_impressora on public.print_vez (impressora_id, id);
alter table public.print_vez enable row level security;
revoke all on public.print_vez from public, anon, authenticated;

create or replace function public.print_vez_pedir(p_printer bigint, p_token uuid, p_rotulo text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_imp bigint; v_nome text; v_dono public.print_vez; v_frente int; v_agora timestamptz;
begin
  if auth.uid() is null then raise exception 'entre no sistema para imprimir' using errcode = '42501'; end if;
  if p_token is null then raise exception 'token obrigatório'; end if;
  -- mesma escolha da print_enfileirar_se_proprio (id antigo do PrintNode ou o nosso)
  select i.id into v_imp
    from public.impressoras i join public.print_agentes a on a.id = i.agente_id
   where i.ativa and a.ativo
     and (i.printnode_id = p_printer or (i.printnode_id is null and i.id = p_printer))
   order by (i.printnode_id = p_printer) desc nulls last, i.visto_em desc
   limit 1;
  if v_imp is null then return jsonb_build_object('minha', true, 'sem_fila', true); end if;

  perform pg_advisory_xact_lock(hashtext('print_vez'), v_imp::int);
  v_agora := clock_timestamp();
  select nullif(btrim(nome), '') into v_nome from public.perfis_usuario where user_id = auth.uid();

  delete from public.print_vez where impressora_id = v_imp and vivo_em < v_agora - interval '90 seconds';
  insert into public.print_vez (impressora_id, token, rotulo, por)
  values (v_imp, p_token, left(p_rotulo, 80), v_nome)
  on conflict (token) do update set vivo_em = clock_timestamp();

  select * into v_dono from public.print_vez where impressora_id = v_imp and comecou_em is not null order by id limit 1;
  if not found then
    -- próximo da fila que ainda está com a tela viva
    select * into v_dono from public.print_vez
     where impressora_id = v_imp and (token = p_token or vivo_em > v_agora - interval '10 seconds')
     order by id limit 1;
    if v_dono.token = p_token then
      update public.print_vez set comecou_em = clock_timestamp() where token = p_token;
    end if;
  end if;
  select count(*) into v_frente from public.print_vez
   where impressora_id = v_imp and id < (select id from public.print_vez where token = p_token);
  return jsonb_build_object('minha', v_dono.token = p_token, 'por', v_dono.por, 'rotulo', v_dono.rotulo, 'na_frente', v_frente);
end $function$;

create or replace function public.print_vez_soltar(p_token uuid)
returns void
language sql
security definer
set search_path to 'public'
as $function$ delete from public.print_vez where token = p_token; $function$;

revoke all on function public.print_vez_pedir(bigint, uuid, text) from public, anon;
revoke all on function public.print_vez_soltar(uuid) from public, anon;
grant execute on function public.print_vez_pedir(bigint, uuid, text) to authenticated;
grant execute on function public.print_vez_soltar(uuid) to authenticated;

-- Desfazer: drop function print_vez_pedir(bigint, uuid, text); drop function print_vez_soltar(uuid); drop table print_vez;
-- (a tela segue imprimindo sem a vez). A print_jobs_pegar antiga era o mesmo UPDATE com "returning j.*" direto, sem o select final.
