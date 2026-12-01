-- Agente de atendimento (01/dez/2026, opção C do dono): pesquisa sozinho, NUNCA envia, aprende com as correções.
-- Migração: atendimento_agente
-- Rollback:
--   select cron.unschedule('atendimento-aprender'); select cron.unschedule('atendimento-agente-limpar');
--   drop function if exists atendimento_aprender_tick(), atendimento_licao_aplicar(bigint, text, bigint, jsonb, text),
--     atendimento_correcao_pegar(), atendimento_buscar_anuncios(text, bigint, text, int);
--   drop table if exists atendimento_correcoes, atendimento_licoes, atendimento_sugestoes;
--   (e publicar de novo shopee-chat no commit e530645 e ml-chat no commit af0ee48)

-- Cada resposta que o agente sugeriu: situação, o que consultou e os aprendizados que recebeu.
create table atendimento_sugestoes (
  id bigint generated always as identity primary key,
  criado_em timestamptz not null default now(),
  marketplace text not null check (marketplace in ('shopee', 'mercadolivre')),
  loja text not null check (loja in ('ottz', 'svl')),
  tipo text not null,
  referencia text not null,
  situacao text,
  sugestao text not null,
  instrucao text,
  modelo text,
  passos jsonb not null default '[]',
  licoes bigint[] not null default '{}',
  precisa_humano boolean,
  motivo text,
  ms integer
);
create index on atendimento_sugestoes (marketplace, loja, referencia, criado_em desc);
create index on atendimento_sugestoes (criado_em);

-- O que o agente aprendeu. "anterior" guarda a última versão quando uma correção muda a lição.
create table atendimento_licoes (
  id bigint generated always as identity primary key,
  ativa boolean not null default true,
  marketplace text not null default 'todos' check (marketplace in ('todos', 'shopee', 'mercadolivre')),
  loja text not null default 'todas' check (loja in ('todas', 'ottz', 'svl')),
  tipo text not null check (tipo in ('estilo', 'informacao', 'procedimento')),
  quando text not null check (length(quando) between 5 and 250),
  orientacao text not null check (length(orientacao) between 5 and 400),
  vezes integer not null default 1,
  correcoes bigint[] not null default '{}',
  anterior jsonb,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

-- Fila das correções da equipe (sugestão -> orientação -> o que foi enviado).
create table atendimento_correcoes (
  id bigint generated always as identity primary key,
  criado_em timestamptz not null default now(),
  marketplace text not null check (marketplace in ('shopee', 'mercadolivre')),
  loja text not null check (loja in ('ottz', 'svl')),
  tipo text not null,
  referencia text not null,
  resposta_id bigint not null,
  situacao text,
  sugestao text not null,
  instrucao text,
  enviado text not null,
  por text,
  status text not null default 'pendente' check (status in ('pendente', 'processando', 'aprendida', 'descartada', 'erro')),
  tentativas integer not null default 0,
  proxima_em timestamptz not null default now(),
  motivo text,
  licao_id bigint references atendimento_licoes (id) on delete set null,
  processado_em timestamptz,
  unique (marketplace, resposta_id)
);
create index on atendimento_correcoes (proxima_em) where status in ('pendente', 'processando');

alter table atendimento_sugestoes enable row level security;
alter table atendimento_licoes enable row level security;
alter table atendimento_correcoes enable row level security;
create policy app_ler on atendimento_sugestoes for select to authenticated using (tem_modulo('devolucoes'));
create policy app_ler on atendimento_licoes for select to authenticated using (tem_modulo('devolucoes'));
create policy app_ler on atendimento_correcoes for select to authenticated using (tem_modulo('devolucoes'));
revoke all on atendimento_sugestoes, atendimento_licoes, atendimento_correcoes from anon, authenticated;
grant select on atendimento_sugestoes, atendimento_licoes, atendimento_correcoes to authenticated;
grant all on atendimento_sugestoes, atendimento_licoes, atendimento_correcoes to service_role;

-- Pega UMA correção por vez (rodada que morreu no meio volta depois de 5 min; no máximo 5 tentativas).
create function atendimento_correcao_pegar() returns setof atendimento_correcoes
language plpgsql security definer set search_path = public as $$
begin
  update atendimento_correcoes set status = 'erro', motivo = coalesce(motivo, 'parou no meio 5 vezes')
   where status = 'processando' and proxima_em <= now() and tentativas >= 5;
  return query
  update atendimento_correcoes c
     set status = 'processando', tentativas = c.tentativas + 1, proxima_em = now() + interval '5 minutes'
   where c.id = (
     select x.id from atendimento_correcoes x
      where x.status in ('pendente', 'processando') and x.proxima_em <= now() and x.tentativas < 5
      order by x.id limit 1 for update skip locked)
  returning c.*;
end $$;

-- Grava a lição e fecha a correção na MESMA transação: repetir não duplica nem soma de novo.
create function atendimento_licao_aplicar(p_correcao bigint, p_acao text, p_licao bigint, p jsonb, p_motivo text) returns bigint
language plpgsql security definer set search_path = public as $$
declare c atendimento_correcoes; l bigint;
begin
  select * into c from atendimento_correcoes where id = p_correcao for update;
  if not found or c.status <> 'processando' then return null; end if;
  if p_acao = 'nova' then
    insert into atendimento_licoes (marketplace, loja, tipo, quando, orientacao, correcoes)
    values (p->>'marketplace', p->>'loja', p->>'tipo', p->>'quando', p->>'orientacao', array[p_correcao]) returning id into l;
  elsif p_acao = 'atualizar' then
    update atendimento_licoes x
       set anterior = to_jsonb(x) - 'anterior', quando = p->>'quando', orientacao = p->>'orientacao', tipo = p->>'tipo',
           vezes = x.vezes + 1, correcoes = x.correcoes || p_correcao, atualizado_em = now()
     where x.id = p_licao and x.ativa returning x.id into l;
  elsif p_acao = 'reforcar' then
    update atendimento_licoes x
       set vezes = x.vezes + 1, correcoes = x.correcoes || p_correcao, atualizado_em = now()
     where x.id = p_licao and x.ativa returning x.id into l;
  end if;
  if p_acao <> 'descartar' and l is null then raise exception 'lição % não encontrada ou desativada', p_licao; end if;
  update atendimento_correcoes
     set status = case when l is null then 'descartada' else 'aprendida' end, licao_id = l, motivo = left(p_motivo, 500), processado_em = now()
   where id = p_correcao;
  return l;
end $$;

-- Busca de anúncios para o agente (palavras soltas, sem acento). Só o nome e o código: preço e estoque ele lê ao vivo.
create function atendimento_buscar_anuncios(p_marketplace text, p_shop bigint, p_busca text, p_limite int default 8)
returns table (codigo text, nome text) language sql stable security definer set search_path = public as $$
  with p as (
    select distinct x w from regexp_split_to_table(ia_norm(p_busca), '[^a-z0-9]+') x
     where length(x) >= 3 and x not in ('para', 'com', 'sem', 'dos', 'das', 'embalagem', 'produto', 'tem')),
  b as (
    select s.item_id::text codigo, s.nome from shopee_anuncios s
     where p_marketplace = 'shopee' and s.shop_id = p_shop and s.status = 'NORMAL'
    union all
    select m.mlb, m.titulo from ml_anuncios m
     where p_marketplace = 'mercadolivre' and p_shop = 1107117809 and m.status = 'active'),
  n as (select b.codigo, b.nome, (select count(*) from p where position(p.w in ia_norm(b.nome)) > 0) achou from b)
  select n.codigo, n.nome from n
   where n.achou > 0 and n.achou * 2 >= (select count(*) from p)
   order by n.achou desc, length(n.nome) limit least(p_limite, 15)
$$;

revoke all on function atendimento_correcao_pegar(), atendimento_licao_aplicar(bigint, text, bigint, jsonb, text),
  atendimento_buscar_anuncios(text, bigint, text, int) from public, anon, authenticated;
grant execute on function atendimento_correcao_pegar(), atendimento_licao_aplicar(bigint, text, bigint, jsonb, text),
  atendimento_buscar_anuncios(text, bigint, text, int) to service_role;

-- Cron: só chama a função quando há correção esperando (minutos ímpares, fora do :00).
create function atendimento_aprender_tick() returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from atendimento_correcoes where status in ('pendente', 'processando') and proxima_em <= now()) then
    perform net.http_post(
      url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/shopee-chat?modulo=aprender',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
        (select (regexp_match(command, 'Bearer [A-Za-z0-9_.\-]+'))[1] from cron.job where jobname = 'atendimento-auto-shopee')),
      body := '{}'::jsonb, timeout_milliseconds := 60000);
  end if;
end $$;
revoke all on function atendimento_aprender_tick() from public, anon, authenticated;

select cron.schedule('atendimento-aprender', '3-59/2 * * * *', 'select public.atendimento_aprender_tick()');
-- as conversas guardadas para o aprendizado somem depois de 60 dias; as lições ficam
select cron.schedule('atendimento-agente-limpar', '47 6 * * *', $c$
  delete from public.atendimento_sugestoes where criado_em < now() - interval '60 days';
  update public.atendimento_correcoes set situacao = null where situacao is not null and criado_em < now() - interval '60 days' and status in ('aprendida', 'descartada', 'erro');
$c$);
