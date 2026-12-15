-- 15/dez/2026 (pedido do dono): Monitor interativo.
-- 1) expedicao_embaladores(p_de, p_ate): "Quem embalou" com filtro de período (Ontem, 7 dias, Mês, Mês passado).
--    Mesma regra do expedicao_tv: embalado = último registro 'embalado' do separacao_log por pedido (separacao_id),
--    no nome de quem estava logado; unidades da separacao_tiny; dia em Brasília.
-- 2) expedicao_tv_problemas(): a lista de pedidos por trás do quadro "Pedidos com problema" (abre em /monitor-problemas).
--    Copia as CTEs fila/fora/pend do expedicao_tv (mesma regra de motivo) e acrescenta pedido, nº no Tiny, canal e produto.
--    Se a regra de motivo do expedicao_tv mudar, mude aqui também.
-- Desfazer: drop function public.expedicao_embaladores(date, date); drop function public.expedicao_tv_problemas();

create or replace function public.expedicao_embaladores(p_de date, p_ate date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare r jsonb;
begin
  if not (public.tem_modulo('galpao') or public.tem_modulo('tv')) then
    raise exception 'sem acesso ao painel da expedicao' using errcode = '42501';
  end if;
  if p_de is null or p_ate is null or p_ate < p_de or p_ate - p_de > 400 then
    raise exception 'periodo invalido';
  end if;
  with emb as materialized (
    select distinct on (l.separacao_id) l.separacao_id, l.usuario, l.criado_em
    from public.separacao_log l
    where l.evento = 'embalado' and l.separacao_id is not null
      and l.criado_em >= (p_de::timestamp at time zone 'America/Sao_Paulo')
      and l.criado_em < ((p_ate + 1)::timestamp at time zone 'America/Sao_Paulo')
    order by l.separacao_id, l.criado_em desc
  ), x as (
    select coalesce(nullif(btrim(e.usuario), ''), 'Sem nome') as nome, count(*) as n,
           coalesce(sum(s.qtd_unidades), 0) as un, max(e.criado_em) as ult,
           count(distinct (e.criado_em at time zone 'America/Sao_Paulo')::date) as dias
    from emb e left join public.separacao_tiny s on s.separacao_id = e.separacao_id
    group by 1
  )
  select jsonb_build_object(
    'de', p_de, 'ate', p_ate,
    'pedidos', coalesce(sum(n), 0), 'unidades', coalesce(sum(un), 0),
    'pessoas', coalesce(jsonb_agg(jsonb_build_object('nome', nome, 'pedidos', n, 'unidades', un, 'ultimo', ult, 'dias', dias) order by n desc), '[]'::jsonb))
  into r from x;
  return r;
end
$fn$;
revoke all on function public.expedicao_embaladores(date, date) from public, anon;
grant execute on function public.expedicao_embaladores(date, date) to authenticated, service_role;
