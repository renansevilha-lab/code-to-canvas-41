-- Clientes B2C: uma linha por pessoa cadastrada na loja Nuvemshop (Bumi) — 28/dez/2026, pedido do dono.
--
-- Base dos e-mails pelo Resend. Promoção só para quem aceitou: marketing_aceito_em preenchido e
-- email_descadastrado_em vazio (view_b2c_email_marketing já filtra). E-mail de pedido não depende disso.
-- tipo 'atacado' = pediu a tabela de revenda ou escreveu querendo comprar para revender; fica fora dos e-mails B2C.
-- Não guarda CPF nem endereço (só cidade/UF): o e-mail não precisa.
-- Carga inicial de 28/12 lida do painel da loja; no mesmo dia o app 53962 ganhou o escopo read_customers e a
-- b2c_sincronizar passou a trazer novos e mudados de hora em hora (cron b2c-clientes-nuvemshop, minuto 27).
-- "accepts_marketing" da loja vem true até em quem só mandou mensagem (formulário sem caixa de aceite): NÃO é
-- consentimento. Fica em loja_aceita_promocoes e só serve para excluir quem está false.
-- LGPD: o aviso customers_redact da Nuvemshop apaga a linha (gatilho em nuvemshop_webhook_eventos).
-- Desfazer: no fim do arquivo.

create table public.b2c_clientes (
  id uuid primary key default gen_random_uuid(),
  nuvemshop_id bigint unique,                                              -- id do cliente na loja
  nome text check (char_length(nome) between 1 and 120),                   -- vazio em quem só assinou a newsletter
  email text not null unique check (char_length(email) <= 160 and email = lower(email)),
  whatsapp text check (whatsapp ~ '^[0-9]{10,13}$'),                       -- com 55, como em b2b_clientes
  cidade text check (char_length(cidade) <= 80),
  uf text check (uf ~ '^[A-Z]{2}$'),
  tipo text not null default 'varejo' check (tipo in ('varejo', 'atacado')),
  origem text not null check (origem in ('compra', 'conta', 'mensagem', 'newsletter', 'manual')),
  marketing_aceito_em timestamptz,                                         -- quando aceitou receber promoções
  marketing_origem text check (char_length(marketing_origem) <= 80),       -- onde aceitou (prova do consentimento)
  email_descadastrado_em timestamptz,                                      -- pediu para não receber
  observacoes text check (char_length(observacoes) <= 2000),
  cadastrado_em timestamptz,                                               -- primeira interação na loja
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now(),
  check (marketing_aceito_em is null or marketing_origem is not null)
);

alter table public.b2c_clientes enable row level security;
revoke all on public.b2c_clientes from public, anon, authenticated;
grant select on public.b2c_clientes to authenticated;
grant update (nome, whatsapp, cidade, uf, tipo, email_descadastrado_em, observacoes) on public.b2c_clientes to authenticated;
grant all on public.b2c_clientes to service_role;
create policy app_ler on public.b2c_clientes for select to authenticated using ((select public.tem_modulo('financeiro')));
create policy app_mudar on public.b2c_clientes for update to authenticated
  using ((select public.tem_modulo('financeiro'))) with check ((select public.tem_modulo('financeiro')));

create function public.b2c_clientes_carimbo() returns trigger language plpgsql set search_path = public as $f$
begin
  new.atualizado_em := now();
  return new;
end $f$;
revoke all on function public.b2c_clientes_carimbo() from public, anon, authenticated;
create trigger trg_b2c_clientes_carimbo before update on public.b2c_clientes
  for each row execute function public.b2c_clientes_carimbo();

-- Quem pode receber promoção pelo Resend.
create view public.view_b2c_email_marketing with (security_invoker = true) as
select id, nome, email, cidade, uf, origem, marketing_aceito_em, marketing_origem
from public.b2c_clientes
where tipo = 'varejo' and marketing_aceito_em is not null and email_descadastrado_em is null;
revoke all on public.view_b2c_email_marketing from public, anon, authenticated;
grant select on public.view_b2c_email_marketing to authenticated, service_role;

-- Pedido de exclusão da LGPD vindo da Nuvemshop. Corpo: {store_id, customer:{id, email, ...}, orders_to_redact}.
create function public.b2c_clientes_lgpd() returns trigger language plpgsql security definer set search_path = public as $f$
begin
  delete from public.b2c_clientes
   where nuvemshop_id::text = new.payload->'customer'->>'id'
      or email = lower(trim(new.payload->'customer'->>'email'));
  return new;
end $f$;
revoke all on function public.b2c_clientes_lgpd() from public, anon, authenticated;
create trigger trg_b2c_clientes_lgpd after insert on public.nuvemshop_webhook_eventos
  for each row when (new.evento = 'lgpd/customers_redact') execute function public.b2c_clientes_lgpd();

-- ============ PARTE 2: atualização automática pela API ============
alter table public.b2c_clientes
  add column loja_aceita_promocoes boolean,
  add column total_comprado numeric not null default 0,
  add column ultimo_pedido_id bigint,
  add column sincronizado_em timestamptz;
create or replace view public.view_b2c_email_marketing with (security_invoker = true) as
select id, nome, email, cidade, uf, origem, marketing_aceito_em, marketing_origem, total_comprado, ultimo_pedido_id
from public.b2c_clientes
where tipo = 'varejo' and marketing_aceito_em is not null and email_descadastrado_em is null
  and loja_aceita_promocoes is distinct from false;

create function public.b2c_sincronizar(p_dias int default 3) returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  t record; r record; c jsonb; v_lista jsonb; v_pag int; v_id uuid;
  v_nuvem bigint; v_email text; v_nome text; v_fone text; v_uf text; v_cidade text; v_tipo text; v_news boolean; v_pedido bigint;
  v_novos int := 0; v_atual int := 0; v_fora int := 0;
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '20000');
  for t in select store_id, access_token from public.oauth_tokens_nuvemshop loop
    v_pag := 1;
    loop
      select h.status, h.content into r from extensions.http((
        'GET',
        'https://api.nuvemshop.com.br/2025-03/' || t.store_id || '/customers?per_page=200&page=' || v_pag || '&updated_at_min='
          || to_char((now() - make_interval(days => p_dias)) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        array[extensions.http_header('Authorization', 'Bearer ' || t.access_token),
              extensions.http_header('User-Agent', 'Gestao Ottz Pet (https://ottz-pet-app.ottzpet.workers.dev)')],
        null, null)::extensions.http_request) h;
      exit when r.status = 404;  -- sem cliente no período ou depois da última página
      if r.status <> 200 then raise exception 'clientes da Nuvemshop: HTTP %', r.status; end if;
      v_lista := r.content::jsonb;
      for c in select * from jsonb_array_elements(v_lista) loop
        v_email := nullif(lower(trim(c->>'email')), '');
        if v_email is null or char_length(v_email) > 160 or split_part(v_email, '@', 2) = 'ottzpet.com.br' then
          v_fora := v_fora + 1; continue;  -- sem e-mail ou da própria equipe
        end if;
        v_nuvem := (c->>'id')::bigint;
        v_nome := nullif(left(trim(c->>'name'), 120), '');
        if v_nome in ('Sem nome', v_email) then v_nome := null; end if;
        v_fone := regexp_replace(coalesce(c->>'phone', ''), '\D', '', 'g');
        if length(v_fone) in (10, 11) then v_fone := '55' || v_fone; end if;
        if v_fone !~ '^[0-9]{10,13}$' then v_fone := null; end if;
        v_cidade := nullif(left(trim(c->'default_address'->>'city'), 80), '');
        v_uf := trim(c->'default_address'->>'province');
        v_uf := coalesce((select u.sg from (values ('Acre','AC'),('Alagoas','AL'),('Amapá','AP'),('Amazonas','AM'),('Bahia','BA'),('Ceará','CE'),
          ('Distrito Federal','DF'),('Espírito Santo','ES'),('Goiás','GO'),('Maranhão','MA'),('Mato Grosso','MT'),('Mato Grosso do Sul','MS'),
          ('Minas Gerais','MG'),('Pará','PA'),('Paraíba','PB'),('Paraná','PR'),('Pernambuco','PE'),('Piauí','PI'),('Rio de Janeiro','RJ'),
          ('Rio Grande do Norte','RN'),('Rio Grande do Sul','RS'),('Rondônia','RO'),('Roraima','RR'),('Santa Catarina','SC'),('São Paulo','SP'),
          ('Sergipe','SE'),('Tocantins','TO')) u(nm, sg) where lower(u.nm) = lower(v_uf)), case when v_uf ~ '^[A-Z]{2}$' then v_uf end);
        v_pedido := nullif(c->>'last_order_id', '')::bigint;
        v_tipo := case when (c->>'has_price_tables')::boolean then 'atacado' else 'varejo' end;
        v_news := v_nome is null and v_fone is null and v_pedido is null and not coalesce((c->>'active')::boolean, false);

        select id into v_id from public.b2c_clientes where nuvemshop_id = v_nuvem;
        if v_id is null then select id into v_id from public.b2c_clientes where email = v_email; end if;
        if v_id is null then
          insert into public.b2c_clientes (nuvemshop_id, nome, email, whatsapp, cidade, uf, tipo, origem, marketing_aceito_em, marketing_origem,
                                           cadastrado_em, loja_aceita_promocoes, total_comprado, ultimo_pedido_id, sincronizado_em)
          values (v_nuvem, v_nome, v_email, v_fone, v_cidade, v_uf, v_tipo,
                  case when v_pedido is not null then 'compra' when (c->>'active')::boolean then 'conta' when v_news then 'newsletter' else 'mensagem' end,
                  case when v_news then (c->>'created_at')::timestamptz end, case when v_news then 'newsletter do site' end,
                  (c->>'created_at')::timestamptz, (c->>'accepts_marketing')::boolean,
                  coalesce(nullif(c->>'total_spent', '')::numeric, 0), v_pedido, now());
          v_novos := v_novos + 1;
        else
          -- o que a equipe preencheu fica; atacado na loja sempre vale (tira dos e-mails B2C)
          update public.b2c_clientes b set
            nuvemshop_id = coalesce(b.nuvemshop_id, v_nuvem),
            nome = coalesce(b.nome, v_nome), whatsapp = coalesce(b.whatsapp, v_fone),
            cidade = coalesce(b.cidade, v_cidade), uf = coalesce(b.uf, v_uf),
            tipo = case when v_tipo = 'atacado' then 'atacado' else b.tipo end,
            loja_aceita_promocoes = (c->>'accepts_marketing')::boolean,
            total_comprado = coalesce(nullif(c->>'total_spent', '')::numeric, 0),
            ultimo_pedido_id = coalesce(v_pedido, b.ultimo_pedido_id), sincronizado_em = now()
          where b.id = v_id;
          v_atual := v_atual + 1;
        end if;
      end loop;
      exit when jsonb_array_length(v_lista) < 200;
      v_pag := v_pag + 1;
      perform pg_sleep(0.6);  -- limite da API: 2 por segundo
    end loop;
  end loop;
  return jsonb_build_object('novos', v_novos, 'atualizados', v_atual, 'fora', v_fora);
end $f$;
revoke all on function public.b2c_sincronizar(int) from public, anon, authenticated;
grant execute on function public.b2c_sincronizar(int) to service_role;
select cron.schedule('b2c-clientes-nuvemshop', '27 * * * *', 'select public.b2c_sincronizar(3)');

-- DESFAZER:
-- select cron.unschedule('b2c-clientes-nuvemshop'); drop function public.b2c_sincronizar(int);
-- drop trigger trg_b2c_clientes_lgpd on public.nuvemshop_webhook_eventos; drop function public.b2c_clientes_lgpd();
-- drop view public.view_b2c_email_marketing; drop table public.b2c_clientes; drop function public.b2c_clientes_carimbo();
