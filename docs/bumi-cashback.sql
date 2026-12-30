-- Cashback automático da 1ª compra na loja Bumi (30/dez/2026, regras do dono). Migração bumi_cashback_automatico.
-- 10% do pago em produtos (sem frete, arredondado para cima em R$ 0,10), 30 dias, compra mínima de R$ 49, um uso.
-- Todos na 1ª compra (decisão do dono: benefício da compra), menos atacado e quem pediu para não receber.
-- Sai quando a loja marca "entregue" ou, sem essa marca, 10 dias depois do pagamento. Liga/desliga na tela /email-marketing.
alter table public.bumi_email_fila add column if not exists campos jsonb, add column if not exists situacao text, add column if not exists situacao_em timestamptz;
alter table public.loja_entrega_emails add column if not exists situacao text, add column if not exists situacao_em timestamptz;

create table public.bumi_cashback (
  pedido_id bigint primary key, numero int, codigo text not null unique, valor numeric(10,2), vence_em date, cupom_id bigint,
  estado text not null default 'novo' check (estado in ('novo', 'na_fila', 'nao')), -- nao = não tem direito (motivo diz por quê)
  motivo text, tentativas int not null default 0, tentando_em timestamptz, criado_em timestamptz not null default now()
);
alter table public.bumi_cashback enable row level security;
revoke all on public.bumi_cashback from public, anon, authenticated;
grant all on public.bumi_cashback to service_role;

create or replace function public.bumi_cashback_rodar() returns jsonb language plpgsql security definer set search_path = '' as $f$
declare
  t record; p record; b record; r record; o jsonb; v_h extensions.http_header[]; v_u text; v_cli bigint; v_email text; v_valor numeric; v_vence date;
  v_cupom bigint; v_cod text; v_nao text; v_feitos int := 0; v_nao_n int := 0; v_erros int := 0; v_txt text;
begin
  if not exists (select 1 from public.bumi_email_campanhas where gatilho = 'cashback_compra' and ligado_em is not null) then return '{"desligado":true}'; end if;
  if not pg_try_advisory_xact_lock(530126) then return '{"ocupado":true}'; end if;
  select store_id, access_token into t from public.oauth_tokens_nuvemshop where store_id = 8014425;
  if t.access_token is null then raise exception 'loja Nuvemshop sem conexão'; end if;
  v_u := 'https://api.nuvemshop.com.br/2025-03/' || t.store_id;
  v_h := array[extensions.http_header('Authorization', 'Bearer ' || t.access_token), extensions.http_header('User-Agent', 'Gestao Ottz Pet (https://ottz-pet-app.ottzpet.workers.dev)')];
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT_MS', '15000');
  for p in
    select n.id, n.numero from public.nuvemshop_pedidos n left join public.bumi_cashback c on c.pedido_id = n.id
    where n.store_id = 8014425 and n.payment_status = 'paid' and n.cancelado_em is null and n.status is distinct from 'cancelled'
      and n.pago_em >= '2026-12-30 15:00+00' and n.pago_em > now() - interval '45 days'
      and (n.shipping_status = 'delivered' or n.pago_em < now() - interval '10 days')
      and (c.pedido_id is null or (c.estado = 'novo' and c.tentativas < 8 and c.tentando_em < now() - interval '30 minutes'))
    order by n.pago_em limit 5
  loop
    -- o código fica reservado fora do bloco protegido: se algo falhar, a próxima rodada usa o mesmo e não cria outro cupom
    select 'VOLTA' || string_agg(substr('ACDEFGHJKMNPQRTUVWXY34679', 1 + get_byte(g.x, i) % 25, 1), '') into v_cod
      from (select extensions.gen_random_bytes(6) x) g, generate_series(0, 5) i;
    insert into public.bumi_cashback (pedido_id, numero, codigo, tentativas, tentando_em) values (p.id, p.numero, v_cod, 1, now())
      on conflict (pedido_id) do update set tentativas = bumi_cashback.tentativas + 1, tentando_em = now() returning * into b;
    begin
      v_nao := null;
      select * into r from extensions.http(row('GET', v_u || '/orders/' || p.id, v_h, null, null)::extensions.http_request);
      if r.status <> 200 then raise exception 'pedido: HTTP %', r.status; end if;
      o := r.content::jsonb;
      v_cli := nullif(o->'customer'->>'id', '')::bigint;
      v_email := lower(trim(coalesce(nullif(o->'customer'->>'email', ''), o->>'contact_email')));
      if o->>'payment_status' <> 'paid' or o->>'status' = 'cancelled' then v_nao := 'pedido cancelado ou estornado';
      elsif v_cli is null or v_email is null then v_nao := 'pedido sem cliente ou sem e-mail';
      elsif split_part(v_email, '@', 2) = 'ottzpet.com.br' then v_nao := 'pedido da equipe';
      elsif exists (select 1 from public.bumi_email_fila where gatilho = 'cashback_compra' and email = v_email) then v_nao := 'já recebeu cashback';
      end if;
      if v_nao is null then
        perform pg_sleep(0.6); -- limite da API: 2 por segundo
        select * into r from extensions.http(row('GET', v_u || '/orders?customer_ids=' || v_cli || '&per_page=200&fields=id,status,payment_status,created_at', v_h, null, null)::extensions.http_request);
        if r.status <> 200 then raise exception 'pedidos do cliente: HTTP %', r.status; end if;
        if exists (select 1 from jsonb_array_elements(r.content::jsonb) x where (x->>'id')::bigint <> p.id and x->>'status' <> 'cancelled'
                     and x->>'payment_status' in ('paid', 'partially_paid', 'partially_refunded', 'authorized') and (x->>'created_at')::timestamptz < (o->>'created_at')::timestamptz) then
          v_nao := 'não é a primeira compra';
        end if;
      end if;
      if v_nao is null then
        if not exists (select 1 from public.b2c_clientes where nuvemshop_id = v_cli or email = v_email) then raise exception 'cliente ainda não sincronizado'; end if;
        if exists (select 1 from public.b2c_clientes where (nuvemshop_id = v_cli or email = v_email) and (tipo <> 'varejo' or email_descadastrado_em is not null)) then
          v_nao := 'atacado ou pediu para não receber';
        end if;
      end if;
      v_valor := ceil(((o->>'subtotal')::numeric - coalesce(nullif(o->>'discount', '')::numeric, 0)) * 0.10 * 10) / 10;
      if v_nao is null and v_valor <= 0 then v_nao := 'pedido sem valor em produtos'; end if;
      if v_nao is not null then
        update public.bumi_cashback set estado = 'nao', motivo = v_nao where pedido_id = p.id; v_nao_n := v_nao_n + 1; continue;
      end if;
      v_vence := (now() at time zone 'America/Sao_Paulo')::date + 30;
      -- cupom que uma rodada anterior já tenha criado
      perform pg_sleep(0.6);
      select * into r from extensions.http(row('GET', v_u || '/coupons?q=' || b.codigo, v_h, null, null)::extensions.http_request);
      if r.status not in (200, 404) then raise exception 'busca do cupom: HTTP %', r.status; end if;
      v_cupom := null;
      if r.status = 200 then select (x->>'id')::bigint, ((x->>'end_date') || ' ' || (x->>'end_time') || '+00')::timestamptz at time zone 'America/Sao_Paulo', (x->>'value')::numeric
        into v_cupom, v_vence, v_valor from jsonb_array_elements(r.content::jsonb) x where x->>'code' = b.codigo limit 1; end if;
      if v_cupom is null then
        v_vence := (now() at time zone 'America/Sao_Paulo')::date + 30;
        v_valor := ceil(((o->>'subtotal')::numeric - coalesce(nullif(o->>'discount', '')::numeric, 0)) * 0.10 * 10) / 10;
        perform pg_sleep(0.6);
        select * into r from extensions.http(row('POST', v_u || '/coupons', v_h, 'application/json', public.bumi_cashback_cupom(b.codigo, v_valor, v_vence)::text)::extensions.http_request);
        if r.status not in (200, 201) then raise exception 'criar cupom: HTTP % %', r.status, left(r.content, 150); end if;
        v_cupom := (r.content::jsonb->>'id')::bigint;
      end if;
      insert into public.bumi_email_fila (gatilho, email, nome, campos) values ('cashback_compra', v_email, coalesce((select nome from public.b2c_clientes where nuvemshop_id = v_cli limit 1), o->'customer'->>'name'),
        jsonb_build_object('valor', 'R$ ' || replace(to_char(v_valor, 'FM999990.00'), '.', ','), 'cupom', b.codigo, 'validade', to_char(v_vence, 'DD/MM/YYYY')));
      update public.bumi_cashback set estado = 'na_fila', motivo = null, valor = v_valor, vence_em = v_vence, cupom_id = v_cupom where pedido_id = p.id;
      v_feitos := v_feitos + 1;
    exception when others then
      get stacked diagnostics v_txt = message_text;
      update public.bumi_cashback set motivo = left(v_txt, 300) where pedido_id = p.id; v_erros := v_erros + 1;
    end;
    perform pg_sleep(0.6);
  end loop;
  return jsonb_build_object('na_fila', v_feitos, 'sem_direito', v_nao_n, 'erros', v_erros);
end $f$;

-- corpo do cupom; a loja guarda as datas em UTC (23:59 de Brasília = 02:59 do dia seguinte)
create or replace function public.bumi_cashback_cupom(p_codigo text, p_valor numeric, p_vence date) returns jsonb language sql immutable set search_path = '' as $f$
  select jsonb_build_object('code', p_codigo, 'type', 'absolute', 'value', to_char(p_valor, 'FM999990.00'), 'max_uses', 1, 'min_price', 49, 'includes_shipping', false,
    'combines_with_other_discounts', true, 'end_date', to_char(p_vence + 1, 'YYYY-MM-DD') || 'T02:59:00+0000')
$f$;
revoke all on function public.bumi_cashback_rodar(), public.bumi_cashback_cupom(text, numeric, date) from public, anon, authenticated;
grant execute on function public.bumi_cashback_rodar() to service_role;
select cron.schedule('bumi-cashback', '6-56/10 * * * *', 'select public.bumi_cashback_rodar()');

-- DESFAZER: select cron.unschedule('bumi-cashback'); drop function public.bumi_cashback_rodar(); drop function public.bumi_cashback_cupom(text, numeric, date); drop table public.bumi_cashback;
