-- =====================================================================================================================
-- LIVRO DE ESTOQUE DO APP (estoque_movimento) — 02/dez/2026, opção A do dono ("pode criar hoje à noite")
-- ---------------------------------------------------------------------------------------------------------------------
-- O que é: todo movimento de estoque que o SISTEMA faz passa a ficar num lugar só, na hora em que acontece:
--   venda com nota do sistema (na autorização da nota), compra, envio ao Full, produção, falta, contagem e lançamento
--   manual. Cada linha diz se já está no Tiny (`tiny_estado`): lancado | pendente (vai na rodada da noite) | conferir
--   (o Tiny recusou / sem resposta) | nao_vai (pedido cancelado: não saiu).
-- O que NÃO é (ainda): o saldo oficial. As vendas faturadas pelo Tiny (Ottz, ML, TikTok) não passam por aqui, então o
--   saldo continua sendo o do Tiny. A view `view_estoque_saida_pendente` dá o que já saiu no app e o espelho do Tiny
--   ainda não mostra — a tela desconta isso do saldo ("saldo de verdade agora").
-- Como é alimentado: GATILHOS nas tabelas de origem (nunca travam a origem: erro vira WARNING). O lançamento manual da
--   tela é gravado pela edge function `estoque`.
-- Aplicação: uma vez, pelo cron `estoque-movimento-criar` (02/dez 22h37 BRT), tudo numa transação; avisa no Discord.
-- ROLLBACK no fim do arquivo.
-- =====================================================================================================================

create table public.estoque_movimento (
  id          bigint generated always as identity primary key,
  sku         text not null,
  deposito    text not null default 'Geral',
  tipo        text not null check (tipo in ('E', 'S', 'B')),        -- entrada, saída, balanço (quantidade = saldo que fica)
  quantidade  numeric not null check (quantidade >= 0),
  custo_unit  numeric,
  origem      text not null,                                        -- venda | compra | full | producao | falta | contagem | manual
  ref         text,                                                 -- chave do registro de origem (um movimento por origem+ref+sku)
  descricao   text,
  obs         text,
  por         text,
  em          timestamptz not null default now(),
  tiny_estado text not null default 'lancado' check (tiny_estado in ('lancado', 'pendente', 'conferir', 'nao_vai')),
  tiny_em     timestamptz,
  criado_em   timestamptz not null default now()
);
create unique index estoque_movimento_origem_ref on public.estoque_movimento (origem, ref, sku) where ref is not null;
create index estoque_movimento_sku_em on public.estoque_movimento (sku, em desc);
create index estoque_movimento_fora_do_tiny on public.estoque_movimento (sku) where tiny_estado in ('pendente', 'conferir');
alter table public.estoque_movimento enable row level security;
create policy ler on public.estoque_movimento for select to authenticated
  using ((select public.tem_modulo('galpao')) or (select public.tem_modulo('financeiro')));
revoke all on public.estoque_movimento from anon, authenticated;
grant select on public.estoque_movimento to authenticated;
grant all on public.estoque_movimento to service_role;

-- venda com nota do sistema → saída (uma linha por SKU da nota; o estado segue nfe_emissao.dados.estoque)
create or replace function public.estoque_mov_registrar_nota(n public.nfe_emissao) returns void
language plpgsql security definer set search_path = public as $f$
declare
  v_est  text := n.dados->'estoque'->>'estado';
  v_tiny text;
begin
  if n.ambiente <> 1 or n.operacao <> 'venda' then return; end if;
  if n.estado <> 'autorizada' then
    update estoque_movimento set tiny_estado = 'nao_vai', obs = 'a nota deixou de valer (' || n.estado || ')'
     where origem = 'venda' and ref = n.id::text and tiny_estado in ('pendente', 'conferir');
    return;
  end if;
  v_tiny := case when v_est = 'ok' then 'lancado' when v_est = 'pulado' then 'nao_vai'
                 when v_est in ('conferir', 'erro', 'incerto') then 'conferir' else 'pendente' end;
  insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
  select i->>'sku', 'Geral', 'S', sum((i->>'qtd')::numeric), 'venda', n.id::text,
         'NF ' || n.numero || '/' || n.serie || ' · ' || n.pedido_ref,
         case v_est
           when 'ok' then case n.dados->'estoque'->>'modo' when 'manual' then 'saída manual no Tiny' when 'resolvido_a_mao' then 'resolvido à mão' else 'baixado no Tiny pelo pedido' end
           when 'pulado' then 'pedido cancelado: não saiu'
           else coalesce(n.dados->'estoque'->>'detalhe', 'aguardando a rodada da noite no Tiny') end,
         coalesce(n.dados->'estoque'->>'por', n.criado_por), coalesce(n.autorizada_em, now()), v_tiny,
         case when v_est = 'ok' then nullif(n.dados->'estoque'->>'em', '')::timestamptz end
    from jsonb_array_elements(case when jsonb_typeof(n.dados->'itens') = 'array' then n.dados->'itens' else '[]'::jsonb end) i
   where coalesce(i->>'sku', '') <> '' and coalesce(nullif(i->>'qtd', '')::numeric, 0) > 0
   group by i->>'sku'
  on conflict (origem, ref, sku) where ref is not null
  do update set tiny_estado = excluded.tiny_estado, tiny_em = excluded.tiny_em, obs = excluded.obs, quantidade = excluded.quantidade, por = excluded.por;
end $f$;

create or replace function public.estoque_mov_trg_nota() returns trigger
language plpgsql security definer set search_path = public as $f$
begin
  begin
    perform estoque_mov_registrar_nota(new);
  exception when others then
    raise warning 'estoque_movimento (nota %): %', new.id, sqlerrm;   -- o livro nunca trava a emissão da nota
  end;
  return new;
end $f$;
create trigger trg_estoque_mov_nota after insert or update of estado, dados on public.nfe_emissao
  for each row execute function public.estoque_mov_trg_nota();

-- o que o app já lança no Tiny por outras telas → entra no livro na hora (já lançado)
create or replace function public.estoque_mov_trg_origem() returns trigger
language plpgsql security definer set search_path = public as $f$
begin
  begin
    if tg_table_name = 'compras_estoque_lancamentos' then
      insert into estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
      values (new.sku, 'Geral', case when new.quantidade < 0 then 'S' else 'E' end, abs(new.quantidade), new.preco_unitario, 'compra', new.id::text,
              'ordem de compra ' || new.ordem_tiny_id, case when new.base = 'nf' then 'pela nota' else 'pelo conferido' end,
              new.lancado_por, coalesce(new.lancado_em, now()), 'lancado', coalesce(new.lancado_em, now()))
      on conflict (origem, ref, sku) where ref is not null do nothing;
    elsif tg_table_name = 'fulfillment_estoque_lancamentos' then
      insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
      values (new.sku, coalesce(new.deposito_nome, 'Geral'), new.tipo, abs(new.quantidade), 'full', new.id::text,
              'envio ao Full' || coalesce(' (' || new.marketplace || ')', ''), new.observacao, new.lancado_por, coalesce(new.criado_em, now()), 'lancado', coalesce(new.criado_em, now()))
      on conflict (origem, ref, sku) where ref is not null do nothing;
    elsif tg_table_name = 'producao_tiny_lanc' then
      if new.ok and new.sku is not null then
        insert into estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, por, em, tiny_estado, tiny_em)
        values (new.sku, 'Geral', new.tipo, abs(new.quantidade), new.preco_un, 'producao', new.id::text,
                'produção · ' || coalesce(new.papel, '') || ' · lote ' || coalesce(new.ref_id::text, ''), new.lancado_por, coalesce(new.em, now()), 'lancado', coalesce(new.em, now()))
        on conflict (origem, ref, sku) where ref is not null do nothing;
      end if;
    elsif tg_table_name = 'falta_estoque_conferencia' then
      if tg_op = 'INSERT' and not coalesce(new.ja_zerado, false) then
        insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
        values (new.sku, 'Geral', 'B', 0, 'falta', 'z' || new.id, 'falta de estoque (balanço 0)' || coalesce(' · ' || new.ref, ''),
                'saldo anterior ' || coalesce(new.saldo_anterior::text, '?'), new.zerado_por, coalesce(new.zerado_em, now()), 'lancado', coalesce(new.zerado_em, now()))
        on conflict (origem, ref, sku) where ref is not null do nothing;
      elsif tg_op = 'UPDATE' and new.desfeito_em is not null and old.desfeito_em is null then
        insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, por, em, tiny_estado, tiny_em)
        values (new.sku, 'Geral', 'B', greatest(coalesce(new.saldo_anterior, 0), 0), 'falta', 'd' || new.id, 'estoque voltou (desfez a falta)',
                new.desfeito_por, new.desfeito_em, 'lancado', new.desfeito_em)
        on conflict (origem, ref, sku) where ref is not null do nothing;
      end if;
    elsif tg_table_name = 'fulfillment_tarefa_itens' then
      if new.ajuste_status = 'lancado' and new.ajuste_em is not null and new.qtd_contada is not null
         and (tg_op = 'INSERT' or old.ajuste_em is distinct from new.ajuste_em) then
        insert into estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
        values (new.sku, 'Geral', 'B', greatest(new.qtd_contada, 0), 'contagem', new.id || ':' || extract(epoch from new.ajuste_em)::bigint,
                'contagem de inventário', 'saldo antes ' || coalesce(new.ajuste_saldo_antes::text, '?'), new.ajuste_por, new.ajuste_em, 'lancado', new.ajuste_em)
        on conflict (origem, ref, sku) where ref is not null do nothing;
      end if;
    end if;
  exception when others then
    raise warning 'estoque_movimento (%): %', tg_table_name, sqlerrm;   -- o livro nunca trava a tela de origem
  end;
  return new;
end $f$;
create trigger trg_estoque_mov after insert on public.compras_estoque_lancamentos for each row execute function public.estoque_mov_trg_origem();
create trigger trg_estoque_mov after insert on public.fulfillment_estoque_lancamentos for each row execute function public.estoque_mov_trg_origem();
create trigger trg_estoque_mov after insert or update of ok on public.producao_tiny_lanc for each row execute function public.estoque_mov_trg_origem();
create trigger trg_estoque_mov after insert or update of desfeito_em on public.falta_estoque_conferencia for each row execute function public.estoque_mov_trg_origem();
create trigger trg_estoque_mov after insert or update of ajuste_em on public.fulfillment_tarefa_itens for each row execute function public.estoque_mov_trg_origem();
revoke all on function public.estoque_mov_registrar_nota(public.nfe_emissao), public.estoque_mov_trg_nota(), public.estoque_mov_trg_origem() from public, anon, authenticated;

-- o que já saiu no app e o espelho do Tiny (depósito Geral) ainda não mostra: a tela desconta do saldo
create view public.view_estoque_saida_pendente with (security_invoker = true) as
select m.sku, sum(m.quantidade) as unidades, count(*)::int as movimentos, min(m.em) as desde
  from public.estoque_movimento m
  left join public.estoque_tiny e on e.sku = m.sku and e.deposito = 'Geral'
 where m.origem = 'venda' and m.tipo = 'S' and m.deposito = 'Geral'
   and (m.tiny_estado in ('pendente', 'conferir')
        or (m.tiny_estado = 'lancado' and m.em > now() - interval '7 days' and e.atualizado_em is not null and m.tiny_em > e.atualizado_em))
 group by m.sku;
revoke all on public.view_estoque_saida_pendente from anon;
grant select on public.view_estoque_saida_pendente to authenticated, service_role;

-- histórico: o que as telas já tinham lançado
insert into public.estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
select c.sku, 'Geral', 'E', abs(c.quantidade), c.preco_unitario, 'compra', c.id::text, 'ordem de compra ' || c.ordem_tiny_id,
       case when c.base = 'nf' then 'pela nota' else 'pelo conferido' end, c.lancado_por, coalesce(c.lancado_em, now()), 'lancado', coalesce(c.lancado_em, now())
  from public.compras_estoque_lancamentos c where c.sku is not null
on conflict (origem, ref, sku) where ref is not null do nothing;
insert into public.estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
select x.sku, coalesce(x.deposito_nome, 'Geral'), x.tipo, abs(x.quantidade), 'full', x.id::text, 'envio ao Full' || coalesce(' (' || x.marketplace || ')', ''),
       x.observacao, x.lancado_por, coalesce(x.criado_em, now()), 'lancado', coalesce(x.criado_em, now())
  from public.fulfillment_estoque_lancamentos x where x.sku is not null and x.tipo in ('E', 'S', 'B')
on conflict (origem, ref, sku) where ref is not null do nothing;
insert into public.estoque_movimento (sku, deposito, tipo, quantidade, custo_unit, origem, ref, descricao, por, em, tiny_estado, tiny_em)
select x.sku, 'Geral', x.tipo, abs(x.quantidade), x.preco_un, 'producao', x.id::text,
       'produção · ' || coalesce(x.papel, '') || ' · lote ' || coalesce(x.ref_id::text, ''), x.lancado_por, coalesce(x.em, now()), 'lancado', coalesce(x.em, now())
  from public.producao_tiny_lanc x where x.ok and x.sku is not null and x.tipo in ('E', 'S', 'B')
on conflict (origem, ref, sku) where ref is not null do nothing;
insert into public.estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
select x.sku, 'Geral', 'B', 0, 'falta', 'z' || x.id, 'falta de estoque (balanço 0)' || coalesce(' · ' || x.ref, ''),
       'saldo anterior ' || coalesce(x.saldo_anterior::text, '?'), x.zerado_por, coalesce(x.zerado_em, now()), 'lancado', coalesce(x.zerado_em, now())
  from public.falta_estoque_conferencia x where x.sku is not null and not coalesce(x.ja_zerado, false)
on conflict (origem, ref, sku) where ref is not null do nothing;
insert into public.estoque_movimento (sku, deposito, tipo, quantidade, origem, ref, descricao, obs, por, em, tiny_estado, tiny_em)
select x.sku, 'Geral', 'B', greatest(x.qtd_contada, 0), 'contagem', x.id || ':' || extract(epoch from x.ajuste_em)::bigint, 'contagem de inventário',
       'saldo antes ' || coalesce(x.ajuste_saldo_antes::text, '?'), x.ajuste_por, x.ajuste_em, 'lancado', x.ajuste_em
  from public.fulfillment_tarefa_itens x where x.sku is not null and x.ajuste_status = 'lancado' and x.ajuste_em is not null and x.qtd_contada is not null
on conflict (origem, ref, sku) where ref is not null do nothing;
-- vendas com nota do sistema já emitidas (mesma regra do gatilho)
select count(*) from (select public.estoque_mov_registrar_nota(n) from public.nfe_emissao n where n.ambiente = 1 and n.operacao = 'venda' and n.estado = 'autorizada' offset 0) x;

-- =====================================================================================================================
-- ROLLBACK (nada mais depende destes objetos; as tabelas de origem ficam como estavam)
-- drop trigger if exists trg_estoque_mov_nota on public.nfe_emissao;
-- drop trigger if exists trg_estoque_mov on public.compras_estoque_lancamentos;
-- drop trigger if exists trg_estoque_mov on public.fulfillment_estoque_lancamentos;
-- drop trigger if exists trg_estoque_mov on public.producao_tiny_lanc;
-- drop trigger if exists trg_estoque_mov on public.falta_estoque_conferencia;
-- drop trigger if exists trg_estoque_mov on public.fulfillment_tarefa_itens;
-- drop view if exists public.view_estoque_saida_pendente;
-- drop function if exists public.estoque_mov_trg_nota(), public.estoque_mov_trg_origem(), public.estoque_mov_registrar_nota(public.nfe_emissao);
-- drop table if exists public.estoque_movimento;
-- =====================================================================================================================
