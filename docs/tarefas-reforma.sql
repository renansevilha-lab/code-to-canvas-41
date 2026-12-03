-- Tarefas: quadro pessoal + quadro da empresa (03/dez/2026, opcao A do dono em tudo).
-- Tela: /tarefas (src/components/tarefas/*). Proposta aprovada: https://claude.ai/artifact/Hiy3ETkGdkzkwXLyRSYLFJ
-- O que entra: area, urgente, "so eu vejo" (privada_de = login dono), quem pediu (solicitante_id),
-- conversa dentro da tarefa e a ligacao login -> pessoa da equipe.
-- A tela funciona sem isto (esconde os campos novos) e passa a usar sozinha quando as colunas existem.
--
-- DESFAZER (nesta ordem):
--   create or replace view public.view_fulfillment_tarefas as <definicao antiga, sem as 6 colunas do fim>;  -- precisa de drop view + create
--   drop policy if exists tarefas_app on public.fulfillment_tarefas;
--   create policy app_logado on public.fulfillment_tarefas for all to authenticated using (true) with check (true);
--   drop table if exists public.fulfillment_tarefa_comentarios;
--   drop table if exists public.equipe_membro_login;
--   alter table public.fulfillment_tarefas drop column if exists area, drop column if exists urgente,
--     drop column if exists privada_de, drop column if exists solicitante_id;

-- 1. campos novos da tarefa
alter table public.fulfillment_tarefas
  add column if not exists area text,
  add column if not exists urgente boolean not null default false,
  add column if not exists privada_de uuid,
  add column if not exists solicitante_id text;

comment on column public.fulfillment_tarefas.area is 'Area da tarefa (texto livre: Galpao, Compras de insumo, Sistema e acessos...)';
comment on column public.fulfillment_tarefas.privada_de is 'Login (auth.users.id) dono de um lembrete pessoal; nulo = todos veem';
comment on column public.fulfillment_tarefas.solicitante_id is 'Quem pediu (equipe_membros.id)';

-- 2. o que ja existe: quem pediu (pelo nome de quem criou) e a area
update public.fulfillment_tarefas t
   set solicitante_id = m.id
  from public.equipe_membros m
 where t.solicitante_id is null and lower(btrim(t.criado_por)) = lower(m.nome);

update public.fulfillment_tarefas set area = 'Galpão'
 where area is null and tipo in ('contagem', 'organizacao');
update public.fulfillment_tarefas set area = 'Compras de insumo'
 where area is null and tipo = 'outro'
   and titulo ~* '(comprar|encomendar|streach|stretch|envelope|pl[aá]stico bolha|saco de lixo|etiqueta t)';
update public.fulfillment_tarefas set area = 'Sistema e acessos'
 where area is null and tipo = 'outro'
   and titulo ~* '(acesso|no sistema|na aba|adicionar op)';

-- 3. login -> pessoa da equipe (um login = uma pessoa; a pessoa pode ter mais de um login)
create table if not exists public.equipe_membro_login (
  user_id uuid primary key,
  membro_id text not null references public.equipe_membros(id) on update cascade on delete cascade,
  criado_em timestamptz not null default now()
);
alter table public.equipe_membro_login enable row level security;
revoke all on public.equipe_membro_login from anon, public;
grant select, insert, update, delete on public.equipe_membro_login to authenticated, service_role;
drop policy if exists login_ler on public.equipe_membro_login;
create policy login_ler on public.equipe_membro_login for select to authenticated using (true);
drop policy if exists login_admin on public.equipe_membro_login;
create policy login_admin on public.equipe_membro_login for all to authenticated
  using ((select public.tem_modulo('todos'))) with check ((select public.tem_modulo('todos')));

insert into public.equipe_membro_login (user_id, membro_id)
select p.user_id, m.id
  from public.perfis_usuario p
  join public.equipe_membros m on lower(m.nome) = lower(btrim(p.nome))
on conflict (user_id) do nothing;

-- 4. conversa dentro da tarefa
create table if not exists public.fulfillment_tarefa_comentarios (
  id bigint generated always as identity primary key,
  tarefa_id uuid not null references public.fulfillment_tarefas(id) on delete cascade,
  autor_id text,
  autor text not null,
  texto text not null check (length(btrim(texto)) between 1 and 2000),
  user_id uuid default auth.uid(),
  criado_em timestamptz not null default now()
);
create index if not exists fulfillment_tarefa_comentarios_tarefa on public.fulfillment_tarefa_comentarios (tarefa_id, criado_em);
alter table public.fulfillment_tarefa_comentarios enable row level security;
revoke all on public.fulfillment_tarefa_comentarios from anon, public;
grant select, insert, delete on public.fulfillment_tarefa_comentarios to authenticated;
grant all on public.fulfillment_tarefa_comentarios to service_role;

-- 5. "so eu vejo": a tarefa privada so aparece para o login que criou
drop policy if exists app_logado on public.fulfillment_tarefas;
drop policy if exists tarefas_app on public.fulfillment_tarefas;
create policy tarefas_app on public.fulfillment_tarefas for all to authenticated
  using (privada_de is null or privada_de = (select auth.uid()))
  with check (privada_de is null or privada_de = (select auth.uid()));

-- a conversa segue a tarefa: quem nao ve a tarefa nao ve a conversa
drop policy if exists comentario_ler on public.fulfillment_tarefa_comentarios;
create policy comentario_ler on public.fulfillment_tarefa_comentarios for select to authenticated
  using (exists (select 1 from public.fulfillment_tarefas t where t.id = tarefa_id));
drop policy if exists comentario_escrever on public.fulfillment_tarefa_comentarios;
create policy comentario_escrever on public.fulfillment_tarefa_comentarios for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (select 1 from public.fulfillment_tarefas t where t.id = tarefa_id));
drop policy if exists comentario_apagar on public.fulfillment_tarefa_comentarios;
create policy comentario_apagar on public.fulfillment_tarefa_comentarios for delete to authenticated
  using (user_id = (select auth.uid()) or (select public.tem_modulo('todos')));

-- 6. a view do quadro: mesmas colunas de antes + as novas no fim; passa a respeitar a regra de quem ve
create or replace view public.view_fulfillment_tarefas with (security_invoker = true) as
 select t.id, t.tipo, t.titulo, t.descricao, t.status, t.responsavel_id, t.responsavel, t.prazo, t.checklist,
        t.contagem_cega, t.criado_por, t.criado_em, t.atualizado_em, t.iniciado_em, t.concluido_em, t.concluido_por,
        t.arquivado_em, t.arquivado_por, t.ajuste_em, t.ajuste_por,
        coalesce(a.n_itens, 0) as n_itens,
        coalesce(a.n_contados, 0) as n_contados,
        coalesce(a.n_divergentes, 0) as n_divergentes,
        coalesce(a.unidades_divergentes, 0::numeric) as unidades_divergentes,
        coalesce(a.n_ajustados, 0) as n_ajustados,
        coalesce(jsonb_array_length(t.checklist), 0) as n_checklist,
        ((select count(*) from jsonb_array_elements(t.checklist) c(value) where (c.value ->> 'feito')::boolean))::integer as n_checklist_feitos,
        t.prazo is not null and t.status <> 'feito' and t.prazo < (now() at time zone 'America/Sao_Paulo')::date as atrasada,
        t.area, t.urgente, t.privada_de, t.solicitante_id,
        coalesce(k.n, 0) as n_comentarios,
        k.ultimo as ultimo_comentario_em
   from public.fulfillment_tarefas t
   left join lateral (
     select count(*)::integer as n_itens,
            count(i.qtd_contada)::integer as n_contados,
            count(*) filter (where i.qtd_contada is not null and i.qtd_sistema is not null and i.qtd_contada <> i.qtd_sistema)::integer as n_divergentes,
            coalesce(sum(abs(i.qtd_contada - i.qtd_sistema)) filter (where i.qtd_contada is not null and i.qtd_sistema is not null), 0::numeric) as unidades_divergentes,
            count(*) filter (where i.ajuste_status = any (array['lancado', 'igual']))::integer as n_ajustados
       from public.fulfillment_tarefa_itens i
      where i.tarefa_id = t.id) a on true
   left join lateral (
     select count(*)::integer as n, max(c.criado_em) as ultimo
       from public.fulfillment_tarefa_comentarios c
      where c.tarefa_id = t.id) k on true;
revoke all on public.view_fulfillment_tarefas from anon, public;
grant select on public.view_fulfillment_tarefas to authenticated, service_role;
