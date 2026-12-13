-- 13/dez/2026: no monitor da expedicao o pedido so conta como embalado quando a TAG e finalizada (quem finalizou = quem embalou).
-- Aplicado como migracao expedicao_tv_embalado_pela_tag_finalizada. Desfazer: executar a definicao guardada em debug_fulfillment id 16205 (modulo expedicao-tv-ddl).
do $mig$
declare d text := pg_get_functiondef('public.expedicao_tv()'::regprocedure); a text; b text;
begin
  -- 1) fila: tira pedido de TAG finalizada; inclui embalado de hoje cuja TAG falta finalizar
  a := $a$limit 1) p on true
    where s.situacao = 1 and coalesce(pt.situacao, '') not in ('enviada','entregue','cancelada')$a$;
  b := $b$limit 1) p on true
    left join lateral (select tx.finalizada_em from public.tags_lote tx where tx.tag = s.tag_lote order by tx.criado_em desc limit 1) tl on true
    where coalesce(pt.situacao, '') not in ('enviada','entregue','cancelada')
      and tl.finalizada_em is null
      and (s.situacao = 1 or (s.situacao <> 1 and s.tag_lote is not null and s.tag_lote_em >= (select ini from par)))$b$;
  if position(a in d) = 0 then raise exception 'trecho 1 nao achado'; end if;
  d := replace(d, a, b);

  a := $a$             when p.status_pedido = 'CANCELLED' then 'cancelado'
$a$;
  b := $b$             when p.status_pedido = 'CANCELLED' then 'cancelado'
             when s.situacao <> 1 then 'falta_finalizar'
$b$;
  if position(a in d) = 0 then raise exception 'trecho 2 nao achado'; end if;
  d := replace(d, a, b);

  a := $a$case when f.estado in ('pronto','impresso','aguardando') then f.estado else 'travado' end as estado$a$;
  b := $b$case when f.estado in ('pronto','impresso','aguardando') then f.estado when f.estado = 'falta_finalizar' then 'impresso' else 'travado' end as estado$b$;
  if position(a in d) = 0 then raise exception 'trecho 3 nao achado'; end if;
  d := replace(d, a, b);

  -- 2) embalado = TAG finalizada (quem finalizou embalou); sem TAG vale o clique de embalar
  a := $a$  ), emb as materialized (
    select distinct on (l.separacao_id) l.separacao_id, l.usuario, l.criado_em, l.sku
    from public.separacao_log l
    where l.evento = 'embalado' and l.criado_em >= (select ini from par) - interval '1 day'
    order by l.separacao_id, l.criado_em desc
  )$a$;
  b := $b$  ), emb as materialized (
    -- embalado = TAG finalizada: a hora e a pessoa sao as da finalizacao (quem finalizou embalou)
    select distinct on (s.separacao_id) s.separacao_id, t.finalizada_por as usuario, t.finalizada_em as criado_em
    from public.tags_lote t
    join public.separacao_tiny s on s.tag_lote = t.tag
    where t.finalizada_em >= (select ini from par) - interval '1 day'
    order by s.separacao_id, t.finalizada_em desc
  ), emb_sem_tag as materialized (
    -- pedido embalado sem TAG (raro): vale o clique de embalar
    select distinct on (l.separacao_id) l.separacao_id, l.usuario, l.criado_em
    from public.separacao_log l
    join public.separacao_tiny s on s.separacao_id = l.separacao_id and s.tag_lote is null and s.situacao <> 1
    where l.evento = 'embalado' and l.criado_em >= (select ini from par) - interval '1 day'
    order by l.separacao_id, l.criado_em desc
  ), emb_todos as materialized (
    select * from emb union all select * from emb_sem_tag
  )$b$;
  if position(a in d) = 0 then raise exception 'trecho 4 nao achado'; end if;
  d := replace(d, a, b);

  a := $a$    from emb e
    join public.separacao_tiny s on s.separacao_id = e.separacao_id and s.situacao <> 1$a$;
  b := $b$    from emb_todos e
    join public.separacao_tiny s on s.separacao_id = e.separacao_id$b$;
  if position(a in d) = 0 then raise exception 'trecho 5 nao achado'; end if;
  d := replace(d, a, b);

  -- ontem (comparacao por hora) tambem pela nova regra
  a := $a$'ontem_hora', (select count(*) from emb where$a$;
  b := $b$'ontem_hora', (select count(*) from emb_todos where$b$;
  if position(a in d) = 0 then raise exception 'trecho 6 nao achado'; end if;
  d := replace(d, a, b);
  a := $a$count(*) n from emb where criado_em < (select ini from par) group by 1$a$;
  b := $b$count(*) n from emb_todos where criado_em < (select ini from par) group by 1$b$;
  if position(a in d) = 0 then raise exception 'trecho 7 nao achado'; end if;
  d := replace(d, a, b);

  a := $a$'aguardando', (select count(*) from pend where estado = 'aguardando')),$a$;
  b := $b$'aguardando', (select count(*) from pend where estado = 'aguardando'),
        'falta_finalizar', (select count(*) from fila where estado = 'falta_finalizar')),$b$;
  if position(a in d) = 0 then raise exception 'trecho 8 nao achado'; end if;
  d := replace(d, a, b);

  execute d;
end
$mig$;
