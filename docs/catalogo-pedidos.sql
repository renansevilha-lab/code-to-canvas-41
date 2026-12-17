-- Pedidos B2B do catálogo (catalogo.bumipet.com.br) no app de gestão — 17/dez/2026, opção A do dono.
--
-- Antes: o catálogo só montava a mensagem do WhatsApp; o pedido não ficava em lugar nenhum.
-- Agora: /api/pedido (Cloudflare Pages, repositório catalogo-bumi-b2b) confere o cookie do cadastro, calcula os preços
-- no servidor e chama registrar_pedido_catalogo. A tela /pedidos-b2b (módulo financeiro) lista, muda a situação e gera o PDF.
--
-- A função de registro é pública (chave publicável), como registrar_cadastro_catalogo: o catálogo não tem login.
-- Ela só aceita um id de cadastro existente (uuid que só está no cookie assinado do cliente) e no máximo 30 pedidos por dia.
-- Desfazer: no fim do arquivo.

create table public.catalogo_pedidos (
  id uuid primary key default gen_random_uuid(),
  codigo text not null unique check (codigo ~ '^B2B-[A-Z0-9]{6}$'),
  cadastro_id uuid references public.catalogo_cadastros(id) on delete set null,
  -- dados do cliente copiados do cadastro no momento do pedido
  nome text not null,
  email text,
  whatsapp text,
  cnpj text,
  lojista boolean,
  loja text check (char_length(loja) <= 120),
  cidade text check (char_length(cidade) <= 80),
  uf text check (uf ~ '^[A-Z]{2}$'),
  tabela_id text not null,
  tabela text not null,
  frete text,
  validade text,
  condicoes jsonb, -- condições da tabela de preço no dia do pedido (lista de textos)
  -- [{sku, nome, gtin, unidade 'fardo'|'un', por_fardo, qtd, unidades, preco_un, subtotal, peso_kg}]
  itens jsonb not null check (jsonb_typeof(itens) = 'array'),
  total numeric(12,2) not null,
  peso_kg numeric(12,3),
  fardos integer not null default 0,
  -- preenchidos no app, saem no PDF
  pagamento text check (char_length(pagamento) <= 200),
  previsao text check (char_length(previsao) <= 100),
  observacoes text check (char_length(observacoes) <= 2000),
  status text not null default 'novo' check (status in ('novo', 'confirmado', 'enviado', 'cancelado')),
  origem text not null default 'catalogo',
  envios integer not null default 1,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
create index catalogo_pedidos_criado on public.catalogo_pedidos (criado_em desc);
create index catalogo_pedidos_cadastro on public.catalogo_pedidos (cadastro_id, criado_em desc);

alter table public.catalogo_pedidos enable row level security;
revoke all on public.catalogo_pedidos from public, anon, authenticated;
grant select on public.catalogo_pedidos to authenticated;
grant update (nome, loja, cidade, uf, frete, pagamento, previsao, observacoes, status) on public.catalogo_pedidos to authenticated;
grant all on public.catalogo_pedidos to service_role;
create policy app_ler on public.catalogo_pedidos for select to authenticated using ((select public.tem_modulo('financeiro')));
create policy app_mudar on public.catalogo_pedidos for update to authenticated
  using ((select public.tem_modulo('financeiro'))) with check ((select public.tem_modulo('financeiro')));

-- quem mexeu e quando (o app não escreve essas colunas)
create function public.catalogo_pedidos_carimbo() returns trigger language plpgsql security definer set search_path = public as $f$
begin
  new.atualizado_em := now();
  if auth.uid() is not null then
    new.atualizado_por := (select p.nome from public.perfis_usuario p where p.user_id = auth.uid());
  end if;
  return new;
end $f$;
revoke all on function public.catalogo_pedidos_carimbo() from public, anon, authenticated;
create trigger trg_catalogo_pedidos_carimbo before update on public.catalogo_pedidos
  for each row execute function public.catalogo_pedidos_carimbo();

create function public.registrar_pedido_catalogo(p_cadastro uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $f$
declare
  c public.catalogo_cadastros;
  v_cod text := upper(coalesce(p->>'codigo', ''));
  v_itens jsonb := coalesce(p->'itens', '[]'::jsonb);
  v_total numeric; v_peso numeric; v_fardos int; v_n int; v_envios int;
begin
  select * into c from public.catalogo_cadastros where id = p_cadastro;
  if not found then raise exception 'cadastro não encontrado'; end if;
  if v_cod !~ '^B2B-[A-Z0-9]{6}$' then raise exception 'código inválido'; end if;
  if jsonb_typeof(v_itens) <> 'array' or jsonb_array_length(v_itens) not between 1 and 60 or pg_column_size(p) > 60000 then
    raise exception 'itens inválidos';
  end if;
  if exists (select 1 from jsonb_array_elements(v_itens) i
              where coalesce((i->>'unidades')::numeric, 0) <= 0 or coalesce((i->>'preco_un')::numeric, 0) <= 0
                 or coalesce(i->>'sku', '') = '' or char_length(coalesce(i->>'nome', '')) > 200) then
    raise exception 'item inválido';
  end if;
  select round(sum(round((i->>'unidades')::numeric * (i->>'preco_un')::numeric, 2)), 2), round(sum(coalesce((i->>'peso_kg')::numeric, 0)), 3),
         coalesce(sum((i->>'qtd')::numeric) filter (where i->>'unidade' = 'fardo'), 0)::int
    into v_total, v_peso, v_fardos from jsonb_array_elements(v_itens) i;
  select count(*) into v_n from public.catalogo_pedidos where cadastro_id = c.id and criado_em > now() - interval '24 hours';
  if v_n >= 30 and not exists (select 1 from public.catalogo_pedidos where codigo = v_cod and cadastro_id = c.id) then
    raise exception 'limite de pedidos por dia';
  end if;

  insert into public.catalogo_pedidos as t (codigo, cadastro_id, nome, email, whatsapp, cnpj, lojista, loja, cidade, uf, tabela_id, tabela, frete, validade, condicoes, itens, total, peso_kg, fardos)
  values (v_cod, c.id, c.nome, c.email, c.whatsapp, c.cnpj, c.lojista,
          nullif(left(trim(p->>'loja'), 120), ''), nullif(left(trim(p->>'cidade'), 80), ''), nullif(upper(trim(p->>'uf')), ''),
          left(coalesce(p->>'tabela_id', ''), 30), left(coalesce(p->>'tabela', ''), 60), left(p->>'frete', 30), left(p->>'validade', 60),
          case when jsonb_typeof(p->'condicoes') = 'array' then p->'condicoes' end,
          v_itens, v_total, v_peso, v_fardos)
  -- o cliente tocou de novo em enviar com o mesmo pedido: conta o reenvio, sem duplicar nem desfazer o que a equipe mudou
  on conflict (codigo) do update set envios = t.envios + 1,
     loja = coalesce(t.loja, excluded.loja), cidade = coalesce(t.cidade, excluded.cidade), uf = coalesce(t.uf, excluded.uf)
   where t.cadastro_id = c.id
  returning envios into v_envios;
  if v_envios is null then raise exception 'código já usado'; end if;
  return jsonb_build_object('novo', v_envios = 1, 'nome', c.nome, 'email', c.email, 'whatsapp', c.whatsapp, 'cnpj', c.cnpj);
end $f$;
revoke all on function public.registrar_pedido_catalogo(uuid, jsonb) from public, authenticated;
grant execute on function public.registrar_pedido_catalogo(uuid, jsonb) to anon, service_role;

-- DESFAZER:
-- drop function public.registrar_pedido_catalogo(uuid, jsonb);
-- drop table public.catalogo_pedidos;
-- drop function public.catalogo_pedidos_carimbo();
