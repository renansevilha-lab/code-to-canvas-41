-- E-mail marketing da loja Bumi pelo Resend (28/dez/2026, pedido do dono). Tela /email-marketing, edge fn bumi-email.
-- Quem recebe: view_b2c_email_marketing (docs/clientes-b2c.sql). As tabelas não têm policy DE PROPÓSITO: só a edge
-- function (service_role) lê e grava; a tela passa sempre por ela, que confere o módulo e quem pode enviar.

-- ============ PARTE 1 (migração bumi_email_campanhas, já no ar) ============
create table if not exists public.bumi_email_campanhas (
  slug text primary key, assunto text not null, html text not null, broadcast_id text,
  criado_em timestamptz not null default now(), atualizado_em timestamptz not null default now()
);
-- pedido de uso único (10 minutos) para manutenção sem login; nunca envia a clientes
create table if not exists public.bumi_email_pedidos (
  id uuid primary key default gen_random_uuid(),
  modo text not null check (modo in ('gravar','conferir','teste','arte','rascunho')), campanha text,
  criado_em timestamptz not null default now(), usado_em timestamptz, resposta jsonb
);
alter table public.bumi_email_campanhas enable row level security;
alter table public.bumi_email_pedidos enable row level security;
revoke all on public.bumi_email_campanhas, public.bumi_email_pedidos from public, anon, authenticated;

-- ============ PARTE 2 (migração bumi_email_tela) ============
alter table public.bumi_email_campanhas
  add column if not exists nome text not null default 'Campanha' check (char_length(nome) between 1 and 80),
  add column if not exists conteudo jsonb,          -- campos digitados na tela; o html é montado deles pela edge fn
  add column if not exists enviando_em timestamptz, -- gravado ANTES de chamar o Resend; trava contra envio dobrado
  add column if not exists enviado_em timestamptz,
  add column if not exists enviados int,
  add column if not exists enviado_por text;
-- imagens de topo dos e-mails: leitura pública (o e-mail precisa abrir a imagem), gravação só pela edge function
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('bumi-email', 'bumi-email', true, 1048576, array['image/png', 'image/jpeg']) on conflict (id) do nothing;

-- DESFAZER:
-- drop table public.bumi_email_pedidos; drop table public.bumi_email_campanhas; apagar o bucket bumi-email no painel.
