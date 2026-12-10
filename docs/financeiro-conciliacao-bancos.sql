-- Conciliação de bancos e dados do agente financeiro (10/dez/2026, pedido do dono).
-- Extrato da Olist Conta Digital e a conta de cada baixa do Tiny são lidos da TELA (tarefa diária do Claude no Chrome):
-- a API do Tiny não informa a conta da baixa e o extrato bancário dá 403.
-- Desfazer: drop function financeiro_agente_gravar(text,text,text), financeiro_agente_dados(), financeiro_notas_lancamento(int), financeiro_conciliacao_bancos(int),
--   contas_pagar_conta_gravar(text,text), banco_extrato_leitura_registrar(text,date,date,numeric,text), banco_extrato_gravar(text,text);
--   drop table contas_pagar_conta, banco_extrato_leitura, banco_extrato;

create table if not exists public.banco_extrato (
  id bigint generated always as identity primary key,
  conta text not null,                      -- 'olist'
  data_hora timestamp not null,             -- hora de Brasília, como o banco mostra
  dia date generated always as ((data_hora)::date) stored,
  origem_destino text,
  descricao text not null,                  -- Pix enviado, Pix recebido, Boleto pago...
  identificador text not null,              -- 8 primeiros caracteres do identificador do banco
  valor numeric(14,2) not null,             -- negativo = saída
  lido_em timestamptz not null default now(),
  unique (conta, data_hora, identificador, valor)
);
create index if not exists banco_extrato_dia on public.banco_extrato (conta, dia);

create table if not exists public.banco_extrato_leitura (
  id bigint generated always as identity primary key,
  conta text not null, de date not null, ate date not null,
  saldo numeric(14,2), linhas int, por text, em timestamptz not null default now()
);

create table if not exists public.contas_pagar_conta (
  tiny_id bigint primary key,
  conta text not null,                      -- conta da baixa, como aparece na tela do Tiny
  lido_em timestamptz not null default now()
);

alter table public.banco_extrato enable row level security;
alter table public.banco_extrato_leitura enable row level security;
alter table public.contas_pagar_conta enable row level security;
drop policy if exists banco_extrato_ler on public.banco_extrato;
create policy banco_extrato_ler on public.banco_extrato for select to authenticated using ((select tem_modulo('financeiro')));
drop policy if exists banco_extrato_leitura_ler on public.banco_extrato_leitura;
create policy banco_extrato_leitura_ler on public.banco_extrato_leitura for select to authenticated using ((select tem_modulo('financeiro')));
drop policy if exists contas_pagar_conta_ler on public.contas_pagar_conta;
create policy contas_pagar_conta_ler on public.contas_pagar_conta for select to authenticated using ((select tem_modulo('financeiro')));
revoke all on public.banco_extrato, public.banco_extrato_leitura, public.contas_pagar_conta from public, anon, authenticated;
grant select on public.banco_extrato, public.banco_extrato_leitura, public.contas_pagar_conta to authenticated;
grant all on public.banco_extrato, public.banco_extrato_leitura, public.contas_pagar_conta to service_role;

-- Linhas: "AAAA-MM-DD HH:MM|origem ou destino|descricao (PE, PR, BP ou o texto)|identificador|valor", separadas por ";".
create or replace function public.banco_extrato_gravar(p_conta text, p_linhas text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare l text; a text[]; v_lidas int := 0; v_novas int := 0; v_n int;
begin
  foreach l in array string_to_array(coalesce(p_linhas, ''), ';') loop
    l := btrim(l);
    if l = '' then continue; end if;
    a := string_to_array(l, '|');
    if coalesce(array_length(a, 1), 0) <> 5 or a[1] !~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$' or a[5] !~ '^-?\d+(\.\d+)?$' or btrim(a[4]) = '' then
      raise exception 'linha fora do formato: %', l;
    end if;
    insert into banco_extrato (conta, data_hora, origem_destino, descricao, identificador, valor)
    values (p_conta, a[1]::timestamp, nullif(nullif(btrim(a[2]), '-'), ''),
            case btrim(a[3]) when 'PE' then 'Pix enviado' when 'PR' then 'Pix recebido' when 'BP' then 'Boleto pago' else btrim(a[3]) end,
            left(btrim(a[4]), 8), a[5]::numeric)
    on conflict (conta, data_hora, identificador, valor) do nothing;
    get diagnostics v_n = row_count;
    v_lidas := v_lidas + 1; v_novas := v_novas + v_n;
  end loop;
  return jsonb_build_object('lidas', v_lidas, 'novas', v_novas);
end $f$;

create or replace function public.banco_extrato_leitura_registrar(p_conta text, p_de date, p_ate date, p_saldo numeric default null, p_por text default 'tarefa')
returns jsonb language plpgsql security definer set search_path = public as $f$
declare v_n int;
begin
  if p_de is null or p_ate is null or p_de > p_ate then raise exception 'período inválido'; end if;
  select count(*) into v_n from banco_extrato where conta = p_conta and dia between p_de and p_ate;
  insert into banco_extrato_leitura (conta, de, ate, saldo, linhas, por) values (p_conta, p_de, p_ate, p_saldo, v_n, p_por);
  return jsonb_build_object('linhas_no_periodo', v_n,
    'cobertura_de', (select min(de) from banco_extrato_leitura where conta = p_conta),
    'cobertura_ate', (select max(ate) from banco_extrato_leitura where conta = p_conta));
end $f$;

-- p_ids = ids das contas do Tiny separados por vírgula, todos baixados naquela conta.
create or replace function public.contas_pagar_conta_gravar(p_conta text, p_ids text)
returns int language plpgsql security definer set search_path = public as $f$
declare v_n int;
begin
  if btrim(coalesce(p_conta, '')) = '' then raise exception 'conta vazia'; end if;
  insert into contas_pagar_conta (tiny_id, conta)
  select distinct x::bigint, btrim(p_conta) from regexp_split_to_table(coalesce(p_ids, ''), '\s*,\s*') x where x ~ '^\d+$'
  on conflict (tiny_id) do update set conta = excluded.conta, lido_em = now();
  get diagnostics v_n = row_count;
  return v_n;
end $f$;

-- Casa cada conta dada como PAGA no Tiny com uma saída do extrato (Olist e Mercado Pago): mesmo valor, de 3 dias antes a 4 depois.
create or replace function public.financeiro_conciliacao_bancos(p_dias int default 45)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  v_de date; v_ol_de date; v_ol_ate date; v_ol_lido timestamptz; v_ol_saldo numeric; v_mp_de date; v_mp_ate date;
  c record; s record; g record; v_ant int; v_avisos jsonb := '[]'::jsonb;
begin
  if auth.uid() is not null and not tem_modulo('financeiro') then raise exception 'sem acesso ao financeiro'; end if;
  v_de := v_hoje - greatest(coalesce(p_dias, 45), 1);
  select min(de), max(ate), max(em) into v_ol_de, v_ol_ate, v_ol_lido from banco_extrato_leitura where conta = 'olist';
  select saldo into v_ol_saldo from banco_extrato_leitura where conta = 'olist' and saldo is not null order by em desc limit 1;
  select min((data at time zone 'America/Sao_Paulo')::date), max((data at time zone 'America/Sao_Paulo')::date) into v_mp_de, v_mp_ate from mp_extrato;

  drop table if exists _cb_s; drop table if exists _cb_c;
  create temp table _cb_s on commit drop as
    select 'olist'::text fonte, 'o' || b.id ref, b.dia, -b.valor valor, b.origem_destino nome, b.descricao,
           coalesce(b.origem_destino, '') ~* '(ACZ PET|BMPC ARTIGOS|JUSSARA SEVILHA|RENAN SEVILHA)' proprio, false usado
    from banco_extrato b where b.conta = 'olist' and b.valor < 0 and b.dia >= v_de - 4
    union all
    select 'mercado_pago', 'm' || e.id, (e.data at time zone 'America/Sao_Paulo')::date, e.debito,
           (select left(t.descricao, 60) from transacoes_carteira t where t.marketplace = 'mercadolivre' and t.transaction_id::text = e.source_id::text limit 1),
           case e.descricao when 'payment' then 'Pagamento pelo Mercado Pago' else 'Saque ou Pix enviado' end,
           e.descricao = 'payout', false
    from mp_extrato e where e.descricao in ('payment', 'payout') and e.debito > 0 and (e.data at time zone 'America/Sao_Paulo')::date >= v_de - 4;

  create temp table _cb_c on commit drop as
    select p.tiny_id, p.fornecedor_nome, left(p.descricao, 90) descricao, coalesce(nullif(p.valor_pago, 0), p.valor_total) valor,
           p.data_vencimento, p.data_pagamento::date data_pagamento, cc.conta conta_tiny,
           case when cc.conta ilike 'olist%' then 'olist' when cc.conta ilike 'mercado pago%' then 'mercado_pago' when cc.conta is null then null else 'outro' end esperado,
           null::text estado, null::text achou_fonte, null::date achou_dia, null::numeric achou_valor
    from contas_pagar p left join contas_pagar_conta cc on cc.tiny_id = p.tiny_id
    where p.status = 'pago' and p.data_pagamento::date between v_de and v_hoje;

  -- 1a passada: saída perto da baixa; 2a: a baixa no Tiny costuma ser feita dias depois do pagamento (até 7)
  foreach v_ant in array array[3, 7] loop
  for c in select * from _cb_c where estado is null order by data_pagamento, valor desc loop
    select * into s from _cb_s x
     where not x.usado and abs(x.valor - c.valor) <= 0.05 and x.dia between c.data_pagamento - v_ant and c.data_pagamento + 4
     order by (x.fonte = c.esperado) desc nulls last, abs(x.dia - c.data_pagamento), x.proprio limit 1;
    if found then
      update _cb_s set usado = true where ref = s.ref;
      update _cb_c set achou_fonte = s.fonte, achou_dia = s.dia,
             estado = case when c.esperado is null or c.esperado = s.fonte then 'ok' else 'ok_outra_conta' end
       where tiny_id = c.tiny_id;
    end if;
  end loop;
  end loop;

  -- várias contas do mesmo fornecedor pagas no mesmo dia numa saída só
  for g in select fornecedor_nome, data_pagamento, sum(valor) total from _cb_c where estado is null group by 1, 2 having count(*) > 1 loop
    select * into s from _cb_s x
     where not x.usado and abs(x.valor - g.total) <= 0.05 and x.dia between g.data_pagamento - 3 and g.data_pagamento + 4
     order by abs(x.dia - g.data_pagamento) limit 1;
    if found then
      update _cb_s set usado = true where ref = s.ref;
      update _cb_c set estado = 'ok_agrupado', achou_fonte = s.fonte, achou_dia = s.dia
       where estado is null and fornecedor_nome is not distinct from g.fornecedor_nome and data_pagamento = g.data_pagamento;
    end if;
  end loop;

  -- paga com atraso e saída um pouco maior (até 2%): provável pagamento com juros, fica para conferir
  for c in select * from _cb_c where estado is null and data_pagamento > data_vencimento order by data_pagamento, valor desc loop
    select * into s from _cb_s x
     where not x.usado and x.valor > c.valor + 0.05 and x.valor <= c.valor * 1.02 and x.dia between c.data_pagamento - 3 and c.data_pagamento + 4
       and (c.esperado is null or c.esperado = 'outro' or x.fonte = c.esperado)
     order by x.valor - c.valor, abs(x.dia - c.data_pagamento) limit 1;
    if found then
      update _cb_s set usado = true where ref = s.ref;
      update _cb_c set estado = 'possivel_acrescimo', achou_fonte = s.fonte, achou_dia = s.dia, achou_valor = s.valor where tiny_id = c.tiny_id;
    end if;
  end loop;

  update _cb_c set estado = case
      when esperado = 'outro' then 'sem_extrato'
      when coalesce(esperado, 'olist') = 'olist' and (v_ol_de is null or data_pagamento < v_ol_de + 3) then 'fora_cobertura'
      when coalesce(esperado, 'olist') = 'olist' and data_pagamento >= v_ol_ate then 'aguardando'
      when esperado = 'mercado_pago' and (v_mp_de is null or data_pagamento < v_mp_de + 3) then 'fora_cobertura'
      when esperado = 'mercado_pago' and data_pagamento >= v_mp_ate then 'aguardando'
      when esperado is null then 'sem_conta_tiny'
      else 'sem_saida' end
   where estado is null;

  if v_ol_ate is null then v_avisos := v_avisos || to_jsonb('O extrato da Olist ainda não foi lido.'::text);
  elsif v_ol_ate < v_hoje - 2 then v_avisos := v_avisos || to_jsonb(format('O extrato da Olist está lido só até %s.', to_char(v_ol_ate, 'DD/MM'))); end if;
  if v_mp_ate is null or v_mp_ate < v_hoje - 3 then v_avisos := v_avisos || to_jsonb(format('O extrato do Mercado Pago está só até %s.', coalesce(to_char(v_mp_ate, 'DD/MM'), 'nunca'))); end if;
  if exists (select 1 from _cb_c where estado = 'sem_conta_tiny') then
    v_avisos := v_avisos || to_jsonb('Há contas pagas sem a conta bancária lida da tela do Tiny: não dá para dizer de onde deveriam ter saído.'::text);
  end if;
  v_avisos := v_avisos || to_jsonb('Nubank, Banco Inter e Itaú não têm extrato no sistema: baixa feita nessas contas não é conferida.'::text);

  return jsonb_build_object(
    'gerado_em', now(), 'de', v_de, 'ate', v_hoje,
    'cobertura', jsonb_build_object(
      'olist', jsonb_build_object('de', v_ol_de, 'ate', v_ol_ate, 'lido_em', v_ol_lido, 'saldo', v_ol_saldo),
      'mercado_pago', jsonb_build_object('de', v_mp_de, 'ate', v_mp_ate)),
    'resumo', (select jsonb_build_object(
        'pagas', count(*), 'pagas_valor', coalesce(sum(valor), 0),
        'conferidas', count(*) filter (where estado like 'ok%'), 'conferidas_valor', coalesce(sum(valor) filter (where estado like 'ok%'), 0),
        'outra_conta', count(*) filter (where estado = 'ok_outra_conta'),
        'sem_saida', count(*) filter (where estado = 'sem_saida'), 'sem_saida_valor', coalesce(sum(valor) filter (where estado = 'sem_saida'), 0),
        'sem_extrato', count(*) filter (where estado = 'sem_extrato'), 'sem_extrato_valor', coalesce(sum(valor) filter (where estado = 'sem_extrato'), 0),
        'possivel_acrescimo', count(*) filter (where estado = 'possivel_acrescimo'),
        'sem_conta_tiny', count(*) filter (where estado = 'sem_conta_tiny'),
        'aguardando', count(*) filter (where estado = 'aguardando'),
        'fora_cobertura', count(*) filter (where estado = 'fora_cobertura')) from _cb_c),
    'sem_saida', coalesce((select jsonb_agg(jsonb_build_object('tiny_id', tiny_id, 'fornecedor', fornecedor_nome, 'descricao', descricao, 'valor', valor,
        'vencimento', data_vencimento, 'pago_em', data_pagamento, 'conta_tiny', conta_tiny) order by data_pagamento desc, valor desc)
        from _cb_c where estado = 'sem_saida'), '[]'::jsonb),
    'outra_conta', coalesce((select jsonb_agg(jsonb_build_object('fornecedor', fornecedor_nome, 'descricao', descricao, 'valor', valor,
        'pago_em', data_pagamento, 'conta_tiny', conta_tiny, 'saiu_de', achou_fonte, 'saiu_em', achou_dia) order by data_pagamento desc)
        from _cb_c where estado = 'ok_outra_conta'), '[]'::jsonb),
    'possivel_acrescimo', coalesce((select jsonb_agg(jsonb_build_object('fornecedor', fornecedor_nome, 'descricao', descricao, 'valor', valor, 'vencimento', data_vencimento,
        'pago_em', data_pagamento, 'conta_tiny', conta_tiny, 'saida_valor', achou_valor, 'saida_dia', achou_dia, 'saiu_de', achou_fonte, 'diferenca', achou_valor - valor) order by data_pagamento desc)
        from _cb_c where estado = 'possivel_acrescimo'), '[]'::jsonb),
    'sem_extrato', coalesce((select jsonb_agg(x) from (select jsonb_build_object('fornecedor', fornecedor_nome, 'descricao', descricao, 'valor', valor,
        'pago_em', data_pagamento, 'conta_tiny', conta_tiny) x from _cb_c where estado = 'sem_extrato' order by valor desc limit 25) q), '[]'::jsonb),
    'sem_conta_tiny', coalesce((select jsonb_agg(x) from (select jsonb_build_object('fornecedor', fornecedor_nome, 'descricao', descricao, 'valor', valor,
        'pago_em', data_pagamento) x from _cb_c where estado = 'sem_conta_tiny' order by valor desc limit 25) q), '[]'::jsonb),
    'saidas_sem_conta', coalesce((select jsonb_agg(x) from (select jsonb_build_object('banco', fonte, 'dia', dia, 'para', nome, 'tipo', descricao, 'valor', valor) x
        from _cb_s where not usado and not proprio and valor >= 50 and dia >= v_de and dia >= coalesce(case fonte when 'olist' then v_ol_de else v_mp_de end, dia)
        order by dia desc, valor desc limit 60) q), '[]'::jsonb),
    'saidas_sem_conta_total', (select jsonb_build_object('n', count(*), 'valor', coalesce(sum(valor), 0)) from _cb_s where not usado and not proprio and valor >= 50 and dia >= v_de),
    'avisos', v_avisos);
end $f$;

-- Notas de entrada de fornecedor x conta a pagar: lançada, lançada em parte, paga sem lançamento (há saída do mesmo valor no extrato) ou sem lançamento.
create or replace function public.financeiro_notas_lancamento(p_dias int default 60)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  g record; s record;
begin
  if auth.uid() is not null and not tem_modulo('financeiro') then raise exception 'sem acesso ao financeiro'; end if;
  drop table if exists _nl; drop table if exists _nl_s;
  create temp table _nl_s on commit drop as
    select 'Mercado Pago'::text banco, (e.data at time zone 'America/Sao_Paulo')::date dia, e.debito valor
      from mp_extrato e where e.descricao in ('payment', 'payout') and e.debito >= 50 and e.data >= now() - make_interval(days => p_dias + 15)
    union all
    select 'Olist', b.dia, -b.valor from banco_extrato b where b.conta = 'olist' and b.valor <= -50 and b.dia >= v_hoje - (p_dias + 15);
  create temp table _nl on commit drop as
    select e.tiny_id, e.numero, e.data_emissao::date emissao, e.fornecedor_nome fornecedor,
           regexp_replace(coalesce(e.fornecedor_cnpj, ''), '\D', '', 'g') cnpj, e.valor, e.ordem_numero ordem, coalesce(e.materia_prima, false) materia_prima,
           coalesce(c.cp_parcelas, 0) parcelas, coalesce(c.cp_valor, 0) lancado, coalesce(c.cp_pago, 0) pago, coalesce(c.cp_abertas, 0) abertas,
           c.cp_proximo_vencimento proximo, null::text situacao, null::numeric falta, null::text saida_banco, null::date saida_dia
    from view_compras_notas_entrada e
    left join view_compras_nota_controle c on c.chave_ref = coalesce(e.chave_acesso, 'tiny:' || e.tiny_id)
    where not coalesce(e.ignorar, false) and e.nao_compra_em is null and e.fornecedor_cnpj is not null and e.data_emissao::date >= v_hoje - p_dias;

  update _nl set situacao = case when parcelas > 0 and lancado >= valor - 1 then 'lancada' when parcelas > 0 then 'lancada_parcial' end,
                 falta = case when parcelas > 0 and lancado < valor - 1 then valor - lancado end;
  update _nl n set situacao = 'conta_mesmo_valor'
   where n.situacao is null and exists (select 1 from contas_pagar p
         where regexp_replace(coalesce(p.fornecedor_cnpj_cpf, ''), '\D', '', 'g') = n.cnpj and p.status <> 'cancelada'
           and abs(p.valor_total - n.valor) < 0.05 and p.data_emissao::date >= n.emissao - 5);

  -- saída do mesmo valor (ou do valor que falta lançar) perto da emissão: paga sem conta lançada
  for g in select tiny_id, emissao, coalesce(falta, valor) alvo from _nl where situacao is null or situacao = 'lancada_parcial' loop
    select * into s from _nl_s x where abs(x.valor - g.alvo) < 0.05 and x.dia between g.emissao - 7 and g.emissao + 45
     order by abs(x.dia - g.emissao) limit 1;
    if found then
      update _nl set saida_banco = s.banco, saida_dia = s.dia, situacao = coalesce(situacao, 'paga_sem_lancamento') where tiny_id = g.tiny_id;
    end if;
  end loop;
  -- notas do mesmo fornecedor e do mesmo dia pagas numa saída só
  for g in select cnpj, emissao, sum(valor) total from _nl where situacao is null group by 1, 2 having count(*) > 1 loop
    select * into s from _nl_s x where abs(x.valor - g.total) < 0.05 and x.dia between g.emissao - 7 and g.emissao + 45
     order by abs(x.dia - g.emissao) limit 1;
    if found then
      update _nl set saida_banco = s.banco, saida_dia = s.dia, situacao = 'paga_sem_lancamento'
       where situacao is null and cnpj = g.cnpj and emissao = g.emissao;
    end if;
  end loop;
  update _nl set situacao = 'sem_lancamento' where situacao is null;

  return jsonb_build_object('de', v_hoje - p_dias, 'ate', v_hoje,
    'resumo', (select jsonb_object_agg(q.situacao, jsonb_build_object('n', q.n, 'valor', q.v))
                 from (select situacao, count(*) n, sum(valor) v from _nl where valor >= 500 group by 1) q),
    'notas', coalesce((select jsonb_agg(jsonb_build_object('situacao', situacao, 'fornecedor', left(fornecedor, 45), 'nota', numero, 'emissao', emissao,
                 'dias', v_hoje - emissao, 'valor', valor, 'ordem', ordem, 'materia_prima', materia_prima, 'parcelas', parcelas, 'lancado', lancado,
                 'pago', pago, 'em_aberto', abertas, 'proximo_vencimento', proximo, 'falta_lancar', falta, 'saida_banco', saida_banco, 'saida_dia', saida_dia)
                 order by case situacao when 'sem_lancamento' then 1 when 'paga_sem_lancamento' then 2 when 'lancada_parcial' then 3 when 'conta_mesmo_valor' then 4 else 5 end, valor desc)
               from _nl where valor >= 500), '[]'::jsonb),
    'pequenas', (select jsonb_build_object('n', count(*), 'valor', coalesce(sum(valor), 0),
                   'sem_lancamento', count(*) filter (where situacao = 'sem_lancamento')) from _nl where valor < 500),
    'nota', 'Só notas a partir de R$ 500 entram na lista. A saída do extrato é achada só pelo valor e pela data: confira antes de dar como paga. Nubank, Inter e Itaú não têm extrato no sistema.');
end $f$;

-- Tudo o que o agente financeiro precisa para o relatório do dia, numa chamada. Só para as rotinas (service_role).
create or replace function public.financeiro_agente_dados()
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  j jsonb; k jsonb; b jsonb; nl jsonb; bal jsonb; v_pagos jsonb; v_rec jsonb; v_admin uuid;
begin
  j := financeiro_relatorio_diario();
  begin k := financeiro_conciliacao(7); exception when others then k := jsonb_build_object('erro', sqlerrm); end;
  begin b := financeiro_conciliacao_bancos(45); exception when others then b := jsonb_build_object('erro', sqlerrm); end;
  begin nl := financeiro_notas_lancamento(60); exception when others then nl := jsonb_build_object('erro', sqlerrm); end;
  if jsonb_typeof(k -> 'mercado_pago') = 'object' then
    k := jsonb_set(k, '{mercado_pago}', coalesce((select jsonb_object_agg(e.key, e.value) from jsonb_each(k -> 'mercado_pago') e
          where jsonb_typeof(e.value) <> 'array' or jsonb_array_length(e.value) <= 6), '{}'::jsonb));
  end if;
  begin
    select user_id into v_admin from perfis_usuario where 'todos' = any(modulos) limit 1;
    perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
    bal := financeiro_balanco(null);
    bal := jsonb_build_object('totais', bal -> 'totais', 'indicadores', bal -> 'indicadores', 'pendentes', bal -> 'pendentes',
      'linhas', (select jsonb_agg(jsonb_build_object('grupo', l ->> 'grupo', 'nome', l ->> 'nome', 'valor', l -> 'valor', 'origem', l ->> 'origem')
                 order by (l ->> 'ordem')::int) from jsonb_array_elements(bal -> 'linhas') l));
    perform set_config('request.jwt.claims', '', true);
  exception when others then
    bal := jsonb_build_object('erro', sqlerrm);
    perform set_config('request.jwt.claims', '', true);
  end;
  select coalesce(jsonb_agg(jsonb_build_object('fornecedor', p.fornecedor_nome, 'descricao', left(p.descricao, 80),
           'valor', coalesce(nullif(p.valor_pago, 0), p.valor_total), 'pago_em', p.data_pagamento::date,
           'conta', (select c.conta from contas_pagar_conta c where c.tiny_id = p.tiny_id)) order by p.data_pagamento desc, p.valor_total desc), '[]'::jsonb)
    into v_pagos from contas_pagar p where p.status = 'pago' and p.data_pagamento::date >= v_hoje - 3;
  begin
    select jsonb_build_object('n', count(*), 'valor', coalesce(sum(r.valor), 0),
             'maiores', coalesce((select jsonb_agg(x) from (select jsonb_build_object('fornecedor', r2.emit_nome, 'valor', r2.valor,
                           'emissao', (r2.dh_emi at time zone 'America/Sao_Paulo')::date) x
                         from view_nfe_recebidas r2
                         where r2.nf_entrada_tiny_id is null and r2.ordem_tiny_id is null and r2.nao_compra_em is null
                           and not coalesce(r2.de_marketplace, false) and r2.situacao is distinct from 'cancelada' and r2.dh_emi >= now() - interval '30 days'
                         order by r2.valor desc limit 8) q), '[]'::jsonb))
      into v_rec
    from view_nfe_recebidas r
    where r.nf_entrada_tiny_id is null and r.ordem_tiny_id is null and r.nao_compra_em is null
      and not coalesce(r.de_marketplace, false) and r.situacao is distinct from 'cancelada' and r.dh_emi >= now() - interval '30 days';
  exception when others then v_rec := jsonb_build_object('erro', sqlerrm); end;
  return jsonb_build_object('data', v_hoje, 'diario', j - 'fluxo_30d', 'fluxo_30d', j -> 'fluxo_30d',
    'conciliacao', k, 'bancos', b, 'notas_entrada', nl, 'pagos_recentes', v_pagos, 'balanco', bal, 'notas_so_na_receita', v_rec);
end $f$;

-- Grava o relatório do dia escrito pelo agente (substitui o automático do mesmo dia).
create or replace function public.financeiro_agente_gravar(p_destaque text, p_html text, p_texto text)
returns jsonb language plpgsql security definer set search_path = public as $f$
declare
  v_hoje date := (now() at time zone 'America/Sao_Paulo')::date;
  j jsonb; k jsonb; b jsonb; v_id bigint;
begin
  if btrim(coalesce(p_destaque, '')) = '' or btrim(coalesce(p_html, '')) = '' then raise exception 'destaque e corpo são obrigatórios'; end if;
  j := financeiro_relatorio_diario();
  begin k := financeiro_conciliacao(7); exception when others then k := jsonb_build_object('erro', sqlerrm); end;
  begin b := financeiro_conciliacao_bancos(45); exception when others then b := jsonb_build_object('erro', sqlerrm); end;
  insert into relatorios_agentes (agente, data_referencia, destaque, resumo, corpo_html, corpo_texto)
  values ('financeiro', v_hoje, p_destaque,
          (j - 'fluxo_30d') || jsonb_build_object('conciliacao', k, 'bancos', b, 'origem', 'agente'), p_html, p_texto)
  on conflict (agente, data_referencia) do update
    set destaque = excluded.destaque, resumo = excluded.resumo, corpo_html = excluded.corpo_html,
        corpo_texto = excluded.corpo_texto, gerado_em = now()
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'data', v_hoje);
end $f$;

revoke all on function public.banco_extrato_gravar(text, text), public.banco_extrato_leitura_registrar(text, date, date, numeric, text),
  public.contas_pagar_conta_gravar(text, text), public.financeiro_agente_dados(), public.financeiro_agente_gravar(text, text, text),
  public.financeiro_conciliacao_bancos(int) from public, anon, authenticated;
grant execute on function public.banco_extrato_gravar(text, text), public.banco_extrato_leitura_registrar(text, date, date, numeric, text),
  public.contas_pagar_conta_gravar(text, text), public.financeiro_agente_dados(), public.financeiro_agente_gravar(text, text, text) to service_role;
grant execute on function public.financeiro_conciliacao_bancos(int) to authenticated, service_role;
revoke all on function public.financeiro_notas_lancamento(int) from public, anon;
grant execute on function public.financeiro_notas_lancamento(int) to authenticated, service_role;
