-- =============================================================================
-- Devoluções recebidas: ANEXOS da conferência (30/nov/2026, pedido do dono: "na aba de devoluções dê a
-- opção de subir anexos, assim quem está fazendo a verificação já consegue subir os itens com
-- divergência lá mesmo")
--
-- * Bucket PRIVADO `devolucoes-anexos` (foto, vídeo e PDF, até 50 MB por arquivo), pasta `<devolucao_id>/`.
-- * Tabela `devolucao_anexos`: ligada à devolução + SKU/nome do item (sku e item_nome nulos = anexo geral).
--   NÃO aponta para devolucao_recebida_itens: salvar a conferência apaga e recria os itens.
-- * Quem usa: módulos devolucoes, galpao ou financeiro (`todos` passa em tem_modulo).
--   Apagar: só quem enviou ou o administrador (é prova). Sem UPDATE.
-- * Autor e data vêm do banco (default + grant por coluna: o app não consegue informar esses campos).
-- Migração: devolucao_anexos
-- =============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('devolucoes-anexos', 'devolucoes-anexos', false, 52428800,
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
              'video/mp4', 'video/quicktime', 'video/webm', 'video/3gpp', 'application/pdf'])
on conflict (id) do nothing;

create table public.devolucao_anexos (
  id            bigint generated always as identity primary key,
  devolucao_id  uuid not null references public.devolucoes_recebidas (id) on delete cascade,
  sku           text,
  item_nome     text,
  caminho       text not null unique,
  nome_arquivo  text not null,
  tipo          text not null,
  tamanho       bigint,
  enviado_por   uuid not null default auth.uid(),
  enviado_email text default (auth.jwt() ->> 'email'),
  criado_em     timestamptz not null default now(),
  constraint devolucao_anexos_caminho_da_devolucao check (caminho like devolucao_id::text || '/%')
);
create index devolucao_anexos_devolucao_idx on public.devolucao_anexos (devolucao_id);
comment on table public.devolucao_anexos is
  'Fotos, vídeos e PDFs da conferência da devolução (bucket devolucoes-anexos). sku/item_nome nulos = anexo geral.';

alter table public.devolucao_anexos enable row level security;
revoke all on public.devolucao_anexos from public, anon, authenticated;
grant select, delete on public.devolucao_anexos to authenticated;
grant insert (devolucao_id, sku, item_nome, caminho, nome_arquivo, tipo, tamanho) on public.devolucao_anexos to authenticated;
grant all on public.devolucao_anexos to service_role;

create policy devolucao_anexos_ler on public.devolucao_anexos for select to authenticated
  using (tem_modulo('devolucoes') or tem_modulo('galpao') or tem_modulo('financeiro'));
create policy devolucao_anexos_incluir on public.devolucao_anexos for insert to authenticated
  with check ((tem_modulo('devolucoes') or tem_modulo('galpao') or tem_modulo('financeiro')) and enviado_por = auth.uid());
create policy devolucao_anexos_apagar on public.devolucao_anexos for delete to authenticated
  using ((enviado_por = auth.uid() and (tem_modulo('devolucoes') or tem_modulo('galpao') or tem_modulo('financeiro')))
         or tem_modulo('todos'));

create policy devolucoes_anexos_obj_sel on storage.objects for select to authenticated
  using (bucket_id = 'devolucoes-anexos' and (tem_modulo('devolucoes') or tem_modulo('galpao') or tem_modulo('financeiro')));
create policy devolucoes_anexos_obj_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'devolucoes-anexos' and (tem_modulo('devolucoes') or tem_modulo('galpao') or tem_modulo('financeiro')));
create policy devolucoes_anexos_obj_del on storage.objects for delete to authenticated
  using (bucket_id = 'devolucoes-anexos'
         and ((owner_id = auth.uid()::text and (tem_modulo('devolucoes') or tem_modulo('galpao') or tem_modulo('financeiro')))
              or tem_modulo('todos')));

-- =============================================================================
-- ROLLBACK (apaga o REGISTRO dos anexos; baixe os arquivos antes, se precisar deles).
-- O bucket só pode ser removido vazio: esvazie e apague `devolucoes-anexos` em Storage no painel.
-- =============================================================================
/*
drop policy if exists devolucoes_anexos_obj_sel on storage.objects;
drop policy if exists devolucoes_anexos_obj_ins on storage.objects;
drop policy if exists devolucoes_anexos_obj_del on storage.objects;
drop table if exists public.devolucao_anexos;
*/
