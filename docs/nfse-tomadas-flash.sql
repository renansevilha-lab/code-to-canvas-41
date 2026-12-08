-- Notas de serviço tomadas (NFS-e) + recarga mensal da Flash — 07/dez/2026, pedido do dono.
--
-- 1) nfse_tomadas: as notas de SERVIÇO emitidas contra a empresa (prefeitura, não passam pelo
--    Tiny nem pela Receita). Começa pelas 20 notas da Flash (crédito de benefícios), lidas do
--    e-mail. A nota entra no DRE sozinha quando não existe conta a pagar do Tiny para ela
--    (conta_tiny_id nulo); quando existe, quem conta é a conta do Tiny — nunca os dois.
-- 2) flash_recarga*: conta mensal dos créditos da Flash por pessoa
--    (bônus fixo + dias úteis × passagens × tarifa). Os valores das pessoas ficam SÓ no banco
--    (repositório público). O pedido na Flash e o PIX continuam sendo feitos pelo dono.
--
-- DESFAZER: ver o fim do arquivo.

-- ───────────────────────── 1. notas de serviço tomadas ─────────────────────────
create table if not exists public.nfse_tomadas (
  id bigint generated always as identity primary key,
  empresa text not null default 'acz',
  tomador_cnpj text not null,
  prestador_cnpj text not null,
  prestador_nome text not null,
  prestador_im text,
  municipio text,
  numero text not null,
  codigo_verificacao text,
  chave_nacional text,
  emitida_em timestamptz not null,
  dia date not null,
  competencia text not null check (competencia ~ '^\d{4}-\d{2}$'),
  situacao text not null default 'normal' check (situacao in ('normal', 'cancelada')),
  valor_total numeric(14,2) not null check (valor_total >= 0),
  valor_servicos numeric(14,2) not null default 0,
  valor_repasse numeric(14,2) not null default 0,
  iss numeric(14,2) not null default 0,
  aliquota numeric(7,4),
  iss_retido boolean,
  codigo_servico text,
  discriminacao text,
  detalhe jsonb,
  link text,
  xml text,
  origem text not null default 'manual',
  categoria_dre text not null default 'Outras / a classificar',
  grupo_dre text,
  fora_dre boolean not null default false,
  conta_tiny_id bigint,
  conta_casada_em timestamptz,
  criado_em timestamptz not null default now(),
  criado_por text,
  atualizado_em timestamptz not null default now(),
  atualizado_por text,
  unique (prestador_cnpj, numero)
);
create unique index if not exists nfse_tomadas_conta_uniq on public.nfse_tomadas (conta_tiny_id) where conta_tiny_id is not null;
create index if not exists nfse_tomadas_dia on public.nfse_tomadas (dia desc);

alter table public.nfse_tomadas enable row level security;
revoke all on public.nfse_tomadas from anon, public;
grant select, insert, update, delete on public.nfse_tomadas to authenticated;
grant all on public.nfse_tomadas to service_role;
drop policy if exists nfse_tomadas_fin on public.nfse_tomadas;
create policy nfse_tomadas_fin on public.nfse_tomadas for all to authenticated
  using ((select public.tem_modulo('financeiro'))) with check ((select public.tem_modulo('financeiro')));

-- Liga cada nota à conta a pagar do Tiny que já a representa (mesmo fornecedor, mesmo valor,
-- até 10 dias de distância, uma conta por nota). Solta a ligação se a conta sumiu, foi
-- cancelada ou mudou de valor. Roda ao registrar nota e 2×/dia pelo cron.
create or replace function public.nfse_tomadas_casar()
returns integer language plpgsql security definer set search_path = public as $$
declare n integer := 0; r record; v bigint;
begin
  update nfse_tomadas t set conta_tiny_id = null, conta_casada_em = null, atualizado_em = now()
   where t.conta_tiny_id is not null
     and not exists (select 1 from contas_pagar cp where cp.tiny_id = t.conta_tiny_id
                        and coalesce(cp.status, '') not ilike 'cancel%'
                        and abs(cp.valor_total - t.valor_total) <= 0.01);
  for r in select * from nfse_tomadas where conta_tiny_id is null and situacao = 'normal' order by dia, id loop
    v := null;
    select cp.tiny_id into v
      from contas_pagar cp
      left join dre_fornecedor_grupo fg on fg.fornecedor_nome = cp.fornecedor_nome
     where coalesce(cp.status, '') not ilike 'cancel%'
       and abs(cp.valor_total - r.valor_total) <= 0.01
       and coalesce(cp.data_vencimento, cp.data_pagamento) between r.dia - 10 and r.dia + 10
       and (regexp_replace(coalesce(cp.fornecedor_cnpj_cpf, ''), '\D', '', 'g') = r.prestador_cnpj
            or coalesce(fg.grupo, btrim(cp.fornecedor_nome)) = r.grupo_dre)
       and not exists (select 1 from nfse_tomadas o where o.conta_tiny_id = cp.tiny_id)
     order by abs(coalesce(cp.data_vencimento, cp.data_pagamento) - r.dia), cp.tiny_id
     limit 1;
    if v is not null then
      update nfse_tomadas set conta_tiny_id = v, conta_casada_em = now(), atualizado_em = now() where id = r.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function public.nfse_tomadas_casar() from public, anon;
grant execute on function public.nfse_tomadas_casar() to authenticated, service_role;

-- Registra (ou atualiza) uma nota lida do XML. Categoria e grupo do DRE: os informados, senão
-- os da última nota do mesmo prestador, senão a regra de categoria pelo nome.
create or replace function public.nfse_tomada_registrar(p jsonb, p_por text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id bigint; v_novo boolean; v_cnpj text := regexp_replace(coalesce(p->>'prestador_cnpj', ''), '\D', '', 'g');
  v_tom text := regexp_replace(coalesce(p->>'tomador_cnpj', ''), '\D', '', 'g');
  v_ant record; v_emit timestamptz; v_dia date;
begin
  if coalesce(auth.role(), '') = 'authenticated' and not tem_modulo('financeiro') then
    raise exception 'sem permissão (módulo financeiro)';
  end if;
  if v_cnpj = '' or coalesce(p->>'numero', '') = '' or (p->>'valor_total') is null or (p->>'emitida_em') is null then
    raise exception 'nota incompleta: precisa de prestador, número, valor e emissão';
  end if;
  -- a prefeitura manda a hora de Brasília, sem fuso
  v_emit := case when (p->>'emitida_em') ~ '(Z|[+-]\d\d:?\d\d)$' then (p->>'emitida_em')::timestamptz
                 else ((p->>'emitida_em')::timestamp at time zone 'America/Sao_Paulo') end;
  v_dia := (v_emit at time zone 'America/Sao_Paulo')::date;
  select categoria_dre, grupo_dre into v_ant from nfse_tomadas where prestador_cnpj = v_cnpj order by dia desc, id desc limit 1;
  insert into nfse_tomadas (empresa, tomador_cnpj, prestador_cnpj, prestador_nome, prestador_im, municipio, numero,
      codigo_verificacao, chave_nacional, emitida_em, dia, competencia, situacao, valor_total, valor_servicos, valor_repasse,
      iss, aliquota, iss_retido, codigo_servico, discriminacao, detalhe, link, xml, origem, categoria_dre, grupo_dre, criado_por, atualizado_por)
  values (
      case v_tom when '37393638000140' then 'acz' when '46176256000155' then 'svl' else 'outra' end,
      v_tom, v_cnpj, btrim(p->>'prestador_nome'), p->>'prestador_im', p->>'municipio', btrim(p->>'numero'),
      p->>'codigo_verificacao', p->>'chave_nacional', v_emit, v_dia, to_char(v_dia, 'YYYY-MM'),
      coalesce(p->>'situacao', 'normal'), (p->>'valor_total')::numeric, coalesce((p->>'valor_servicos')::numeric, 0),
      coalesce((p->>'valor_repasse')::numeric, 0), coalesce((p->>'iss')::numeric, 0), (p->>'aliquota')::numeric,
      (p->>'iss_retido')::boolean, p->>'codigo_servico', p->>'discriminacao', p->'detalhe', p->>'link', p->>'xml',
      coalesce(p->>'origem', 'xml'),
      coalesce(p->>'categoria_dre', v_ant.categoria_dre, categoria_despesa_dre(p->>'prestador_nome')),
      coalesce(p->>'grupo_dre', v_ant.grupo_dre, btrim(p->>'prestador_nome')), p_por, p_por)
  on conflict (prestador_cnpj, numero) do update set
      situacao = excluded.situacao, valor_total = excluded.valor_total, valor_servicos = excluded.valor_servicos,
      valor_repasse = excluded.valor_repasse, iss = excluded.iss, aliquota = excluded.aliquota, iss_retido = excluded.iss_retido,
      discriminacao = excluded.discriminacao, detalhe = excluded.detalhe, link = coalesce(excluded.link, nfse_tomadas.link),
      xml = coalesce(excluded.xml, nfse_tomadas.xml), chave_nacional = coalesce(excluded.chave_nacional, nfse_tomadas.chave_nacional),
      atualizado_em = now(), atualizado_por = p_por
  returning id, (xmax = 0) into v_id, v_novo;
  perform nfse_tomadas_casar();
  return jsonb_build_object('id', v_id, 'nova', v_novo,
    'conta_tiny_id', (select conta_tiny_id from nfse_tomadas where id = v_id));
end $$;
revoke all on function public.nfse_tomada_registrar(jsonb, text) from public, anon;
grant execute on function public.nfse_tomada_registrar(jsonb, text) to authenticated, service_role;

-- Lista da tela: a nota + a conta do Tiny casada + como ela entra no DRE.
create or replace view public.view_nfse_tomadas with (security_invoker = true) as
select t.id, t.empresa, t.prestador_cnpj, t.prestador_nome, t.municipio, t.numero, t.codigo_verificacao, t.chave_nacional,
       t.emitida_em, t.dia, t.competencia, t.situacao, t.valor_total, t.valor_servicos, t.valor_repasse, t.iss, t.aliquota,
       t.iss_retido, t.codigo_servico, t.discriminacao, t.detalhe, t.link, (t.xml is not null) as tem_xml, t.origem,
       t.categoria_dre, t.grupo_dre, t.fora_dre, t.conta_tiny_id, t.criado_em, t.criado_por,
       cp.fornecedor_nome as conta_fornecedor, cp.data_vencimento as conta_vencimento, cp.status as conta_status,
       case when t.situacao <> 'normal' then 'cancelada'
            when t.fora_dre then 'fora'
            when t.conta_tiny_id is not null then 'conta_tiny'
            when t.categoria_dre = any (array['Mercadoria (ref)', 'Cartão/Financeiro (fora DRE)', 'Impostos', 'Pessoal Renan (fora DRE)']) then 'fora'
            else 'nota' end as dre
  from public.nfse_tomadas t
  left join public.contas_pagar cp on cp.tiny_id = t.conta_tiny_id;
revoke all on public.view_nfse_tomadas from anon, public;
grant select on public.view_nfse_tomadas to authenticated, service_role;

-- ───────────────────────── 2. DRE: a nota sem conta do Tiny entra como despesa ─────────────────────────
-- (as duas views abaixo são as de antes + UM ramo novo cada; com a tabela vazia o resultado é idêntico)
create or replace view public.view_dre_despesas_detalhe_sistema as
 WITH base AS (
         SELECT to_char(date_trunc('month'::text, COALESCE(cp.data_vencimento, cp.data_pagamento)::timestamp with time zone), 'YYYY-MM'::text) AS mes,
            COALESCE(o.categoria_override, categoria_despesa_dre(cp.fornecedor_nome)) AS categoria,
            cp.fornecedor_nome,
            cp.descricao,
            cp.valor_total,
            cp.data_vencimento,
            cp.data_pagamento,
            cp.status,
            cp.tiny_id,
            COALESCE(o.excluir, false) AS excluida,
            COALESCE(g.grupo, btrim(cp.fornecedor_nome)) AS grupo
           FROM contas_pagar cp
             LEFT JOIN dre_conta_override o ON o.tiny_id = cp.tiny_id
             LEFT JOIN dre_fornecedor_grupo g ON g.fornecedor_nome = cp.fornecedor_nome
          WHERE COALESCE(cp.data_vencimento, cp.data_pagamento) IS NOT NULL AND COALESCE(cp.status, ''::text) !~~* 'cancel%'::text
        )
 SELECT base.mes,
    base.categoria,
    base.fornecedor_nome,
    base.descricao,
    base.valor_total,
    base.data_vencimento,
    base.data_pagamento,
    base.status,
    base.tiny_id,
    base.excluida,
    base.grupo
   FROM base
  WHERE base.categoria <> ALL (ARRAY['Mercadoria (ref)'::text, 'Cartão/Financeiro (fora DRE)'::text, 'Impostos'::text, 'Pessoal Renan (fora DRE)'::text])
UNION ALL
 SELECT to_char(gs.m, 'YYYY-MM'::text) AS mes,
    g.categoria,
    g.descricao || ' (recorrente)'::text AS fornecedor_nome,
    g.observacao AS descricao,
    g.valor AS valor_total,
    NULL::date AS data_vencimento,
    NULL::date AS data_pagamento,
    'recorrente'::text AS status,
    NULL::bigint AS tiny_id,
    false AS excluida,
    COALESCE(g.grupo_ref, g.descricao || ' (recorrente)'::text) AS grupo
   FROM dre_gastos_recorrentes g
     CROSS JOIN LATERAL generate_series(to_date(g.mes_inicio || '-01'::text, 'YYYY-MM-DD'::text)::timestamp with time zone, LEAST(COALESCE(to_date(g.mes_fim || '-01'::text, 'YYYY-MM-DD'::text), date_trunc('month'::text, (now() AT TIME ZONE 'America/Sao_Paulo'::text))::date), date_trunc('month'::text, (now() AT TIME ZONE 'America/Sao_Paulo'::text))::date)::timestamp with time zone, '1 mon'::interval) gs(m)
  WHERE g.grupo_ref IS NULL OR NOT (EXISTS ( SELECT 1
           FROM base b2
          WHERE NOT b2.excluida AND b2.grupo = g.grupo_ref AND b2.mes = to_char(gs.m, 'YYYY-MM'::text)))
UNION ALL
 SELECT to_char(b.pago_em::timestamp with time zone, 'YYYY-MM'::text) AS mes,
    'Pessoal'::text AS categoria,
    'Bônus de produção (já no CMV)'::text AS fornecedor_nome,
    ((COALESCE(ep.nome, b.pessoa_id) || ' · bônus pago em '::text) || to_char(b.pago_em::timestamp with time zone, 'DD/MM'::text)) || COALESCE(' · '::text || b.obs, ''::text) AS descricao,
    (- b.valor)::numeric(14,2) AS valor_total,
    NULL::date AS data_vencimento,
    b.pago_em AS data_pagamento,
    'ajuste'::text AS status,
    NULL::bigint AS tiny_id,
    false AS excluida,
    'Bônus de produção (já no CMV)'::text AS grupo
   FROM producao_bonus_pagamento b
     LEFT JOIN ponto_pessoas ep ON ep.id = b.pessoa_id
UNION ALL
 -- nota de serviço tomada que NÃO tem conta a pagar no Tiny (07/dez/2026)
 SELECT t.competencia AS mes,
    t.categoria_dre AS categoria,
    t.prestador_nome AS fornecedor_nome,
    ('Nota de serviço nº '::text || t.numero) || COALESCE(' · '::text || (t.detalhe ->> 'resumo'::text), ''::text) AS descricao,
    t.valor_total,
    t.dia AS data_vencimento,
    t.dia AS data_pagamento,
    'nota_servico'::text AS status,
    NULL::bigint AS tiny_id,
    false AS excluida,
    COALESCE(t.grupo_dre, btrim(t.prestador_nome)) AS grupo
   FROM nfse_tomadas t
  WHERE t.situacao = 'normal'::text AND NOT t.fora_dre AND t.conta_tiny_id IS NULL
    AND (t.categoria_dre <> ALL (ARRAY['Mercadoria (ref)'::text, 'Cartão/Financeiro (fora DRE)'::text, 'Impostos'::text, 'Pessoal Renan (fora DRE)'::text]));

create or replace view public.view_dre_despesas as
 WITH base AS (
         SELECT to_char(date_trunc('month'::text, COALESCE(cp.data_vencimento, cp.data_pagamento)::timestamp with time zone), 'YYYY-MM'::text) AS mes,
            COALESCE(o.categoria_override, categoria_despesa_dre(cp.fornecedor_nome)) AS categoria,
            cp.valor_total,
            COALESCE(o.excluir, false) AS excluida,
            COALESCE(fg.grupo, btrim(cp.fornecedor_nome)) AS grupo
           FROM contas_pagar cp
             LEFT JOIN dre_conta_override o ON o.tiny_id = cp.tiny_id
             LEFT JOIN dre_fornecedor_grupo fg ON fg.fornecedor_nome = cp.fornecedor_nome
          WHERE COALESCE(cp.data_vencimento, cp.data_pagamento) IS NOT NULL AND COALESCE(cp.status, ''::text) !~~* 'cancel%'::text
        ), rec AS (
         SELECT to_char(gs.m, 'YYYY-MM'::text) AS mes,
            g.categoria,
            g.valor AS valor_total
           FROM dre_gastos_recorrentes g
             CROSS JOIN LATERAL generate_series(to_date(g.mes_inicio || '-01'::text, 'YYYY-MM-DD'::text)::timestamp with time zone, LEAST(COALESCE(to_date(g.mes_fim || '-01'::text, 'YYYY-MM-DD'::text), date_trunc('month'::text, (now() AT TIME ZONE 'America/Sao_Paulo'::text))::date), date_trunc('month'::text, (now() AT TIME ZONE 'America/Sao_Paulo'::text))::date)::timestamp with time zone, '1 mon'::interval) gs(m)
          WHERE g.grupo_ref IS NULL OR NOT (EXISTS ( SELECT 1
                   FROM base b2
                  WHERE NOT b2.excluida AND b2.grupo = g.grupo_ref AND b2.mes = to_char(gs.m, 'YYYY-MM'::text)))
        ), bonus AS (
         SELECT to_char(b.pago_em::timestamp with time zone, 'YYYY-MM'::text) AS mes,
            'Pessoal'::text AS categoria,
            - b.valor AS valor_total
           FROM producao_bonus_pagamento b
        ), servico AS (
         SELECT t.competencia AS mes,
            t.categoria_dre AS categoria,
            t.valor_total
           FROM nfse_tomadas t
          WHERE t.situacao = 'normal'::text AND NOT t.fora_dre AND t.conta_tiny_id IS NULL
        )
 SELECT mes,
    categoria,
    count(*) AS contas,
    round(sum(valor_total), 2) AS total
   FROM ( SELECT base.mes,
            base.categoria,
            base.valor_total
           FROM base
          WHERE NOT base.excluida
        UNION ALL
         SELECT rec.mes,
            rec.categoria,
            rec.valor_total
           FROM rec
        UNION ALL
         SELECT bonus.mes,
            bonus.categoria,
            bonus.valor_total
           FROM bonus
        UNION ALL
         SELECT servico.mes,
            servico.categoria,
            servico.valor_total
           FROM servico
        UNION ALL
         SELECT a.mes,
            a.categoria,
            a.ajuste AS valor_total
           FROM view_dre_custo_fixo_ajuste a
          WHERE a.ajuste <> 0::numeric) x
  GROUP BY mes, categoria;

-- ───────────────────────── 3. recarga mensal da Flash ─────────────────────────
create table if not exists public.flash_recarga_regra (
  pessoa_id text primary key references public.equipe_membros(id),
  bonus numeric(10,2) not null default 0,
  passagens_dia integer not null default 2 check (passagens_dia between 0 and 8),
  tarifa numeric(6,2) not null check (tarifa >= 0),
  ativo boolean not null default true,
  obs text,
  atualizado_em timestamptz not null default now(),
  atualizado_por text
);
create table if not exists public.dias_sem_expediente (
  dia date primary key,
  motivo text not null,
  criado_por text,
  criado_em timestamptz not null default now()
);
create table if not exists public.flash_recarga (
  id bigint generated always as identity primary key,
  mes text not null check (mes ~ '^\d{4}-\d{2}$'),
  pessoa_id text not null references public.equipe_membros(id),
  bonus numeric(10,2) not null,
  dias_uteis integer not null,
  ajuste_dias integer not null default 0,
  passagens_dia integer not null,
  tarifa numeric(6,2) not null,
  transporte numeric(10,2) not null,
  total numeric(10,2) not null,
  estado text not null default 'calculado' check (estado in ('calculado', 'feito')),
  obs text,
  calculado_em timestamptz not null default now(),
  feito_em timestamptz,
  feito_por text,
  unique (mes, pessoa_id)
);
alter table public.flash_recarga_regra enable row level security;
alter table public.dias_sem_expediente enable row level security;
alter table public.flash_recarga enable row level security;
revoke all on public.flash_recarga_regra, public.dias_sem_expediente, public.flash_recarga from anon, public;
grant select on public.flash_recarga_regra, public.flash_recarga to authenticated;
grant select, insert, delete on public.dias_sem_expediente to authenticated;
grant all on public.flash_recarga_regra, public.dias_sem_expediente, public.flash_recarga to service_role;
drop policy if exists flash_regra_ler on public.flash_recarga_regra;
create policy flash_regra_ler on public.flash_recarga_regra for select to authenticated using ((select public.tem_modulo('financeiro')));
drop policy if exists flash_recarga_ler on public.flash_recarga;
create policy flash_recarga_ler on public.flash_recarga for select to authenticated using ((select public.tem_modulo('financeiro')));
drop policy if exists dias_sem_exp on public.dias_sem_expediente;
create policy dias_sem_exp on public.dias_sem_expediente for all to authenticated
  using ((select public.tem_modulo('financeiro'))) with check ((select public.tem_modulo('financeiro')));

-- Dias úteis do mês: segunda a sexta, fora feriados nacionais e os dias sem expediente cadastrados.
create or replace function public.dias_uteis_do_mes(p_mes text)
returns integer language sql stable set search_path = public as $$
  select count(*)::int
    from generate_series(to_date(p_mes || '-01', 'YYYY-MM-DD'),
                         (to_date(p_mes || '-01', 'YYYY-MM-DD') + interval '1 month - 1 day')::date, interval '1 day') d
   where extract(isodow from d) < 6
     and not exists (select 1 from feriados_nacionais f where f.dia = d::date)
     and not exists (select 1 from dias_sem_expediente s where s.dia = d::date);
$$;

-- Calcula (e grava) a recarga do mês. Linha já marcada "feito" não é recalculada.
create or replace function public.flash_recarga_calcular(p_mes text default null, p_gravar boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_mes text := coalesce(p_mes, to_char((now() at time zone 'America/Sao_Paulo')::date, 'YYYY-MM'));
  v_dias integer; v_ini date; v_fim date;
begin
  if coalesce(auth.role(), '') = 'authenticated' and not tem_modulo('financeiro') then
    raise exception 'sem permissão (módulo financeiro)';
  end if;
  if v_mes !~ '^\d{4}-\d{2}$' then raise exception 'mês inválido: %', v_mes; end if;
  v_ini := to_date(v_mes || '-01', 'YYYY-MM-DD'); v_fim := (v_ini + interval '1 month - 1 day')::date;
  v_dias := dias_uteis_do_mes(v_mes);
  if p_gravar then
    insert into flash_recarga (mes, pessoa_id, bonus, dias_uteis, passagens_dia, tarifa, transporte, total)
    select v_mes, r.pessoa_id, r.bonus, v_dias, r.passagens_dia, r.tarifa,
           round(v_dias * r.passagens_dia * r.tarifa, 2), round(r.bonus + v_dias * r.passagens_dia * r.tarifa, 2)
      from flash_recarga_regra r where r.ativo
    on conflict (mes, pessoa_id) do update set
      bonus = excluded.bonus, dias_uteis = excluded.dias_uteis, passagens_dia = excluded.passagens_dia, tarifa = excluded.tarifa,
      transporte = round(greatest(excluded.dias_uteis + flash_recarga.ajuste_dias, 0) * excluded.passagens_dia * excluded.tarifa, 2),
      total = round(excluded.bonus + greatest(excluded.dias_uteis + flash_recarga.ajuste_dias, 0) * excluded.passagens_dia * excluded.tarifa, 2),
      calculado_em = now()
    where flash_recarga.estado = 'calculado';
  end if;
  return jsonb_build_object(
    'mes', v_mes, 'dias_uteis', v_dias,
    'feriados', coalesce((select jsonb_agg(jsonb_build_object('dia', f.dia, 'nome', f.nome) order by f.dia)
                            from feriados_nacionais f where f.dia between v_ini and v_fim and extract(isodow from f.dia) < 6), '[]'::jsonb),
    'sem_expediente', coalesce((select jsonb_agg(jsonb_build_object('dia', s.dia, 'motivo', s.motivo) order by s.dia)
                            from dias_sem_expediente s where s.dia between v_ini and v_fim), '[]'::jsonb),
    'pessoas', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'pessoa_id', x.pessoa_id, 'nome', m.nome, 'bonus', x.bonus,
                              'dias_uteis', x.dias_uteis, 'ajuste_dias', x.ajuste_dias, 'passagens_dia', x.passagens_dia, 'tarifa', x.tarifa,
                              'transporte', x.transporte, 'total', x.total, 'estado', x.estado, 'obs', x.obs,
                              'feito_em', x.feito_em, 'feito_por', x.feito_por) order by m.nome)
                           from flash_recarga x join equipe_membros m on m.id = x.pessoa_id where x.mes = v_mes), '[]'::jsonb),
    'total', (select coalesce(sum(total), 0) from flash_recarga where mes = v_mes),
    'notas', coalesce((select jsonb_agg(jsonb_build_object('numero', t.numero, 'dia', t.dia, 'valor', t.valor_total) order by t.dia)
                         from nfse_tomadas t where t.prestador_cnpj = '32223020000118' and t.competencia = v_mes and t.situacao = 'normal'), '[]'::jsonb));
end $$;

-- Dias a mais ou a menos de uma pessoa no mês (falta, férias, recesso) e a observação.
create or replace function public.flash_recarga_ajustar(p_id bigint, p_ajuste_dias integer, p_obs text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_mes text;
begin
  if coalesce(auth.role(), '') = 'authenticated' and not tem_modulo('financeiro') then
    raise exception 'sem permissão (módulo financeiro)';
  end if;
  update flash_recarga set ajuste_dias = coalesce(p_ajuste_dias, 0), obs = nullif(btrim(coalesce(p_obs, '')), ''),
         transporte = round(greatest(dias_uteis + coalesce(p_ajuste_dias, 0), 0) * passagens_dia * tarifa, 2),
         total = round(bonus + greatest(dias_uteis + coalesce(p_ajuste_dias, 0), 0) * passagens_dia * tarifa, 2)
   where id = p_id and estado = 'calculado' returning mes into v_mes;
  if v_mes is null then raise exception 'recarga não encontrada ou já marcada como feita'; end if;
  return flash_recarga_calcular(v_mes, false);
end $$;

-- Marca (ou desmarca) o mês como feito na Flash. Só registro: nada é enviado à Flash.
create or replace function public.flash_recarga_marcar(p_mes text, p_feito boolean, p_por text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' and not tem_modulo('financeiro') then
    raise exception 'sem permissão (módulo financeiro)';
  end if;
  update flash_recarga set estado = case when p_feito then 'feito' else 'calculado' end,
         feito_em = case when p_feito then now() end, feito_por = case when p_feito then p_por end
   where mes = p_mes;
  return flash_recarga_calcular(p_mes, false);
end $$;

-- Regra de uma pessoa (só administrador).
create or replace function public.flash_regra_salvar(p_pessoa text, p_bonus numeric, p_tarifa numeric, p_passagens integer, p_ativo boolean, p_por text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if coalesce(auth.role(), '') = 'authenticated' and not tem_modulo('todos') then
    raise exception 'só o administrador muda a regra';
  end if;
  insert into flash_recarga_regra (pessoa_id, bonus, tarifa, passagens_dia, ativo, atualizado_por)
  values (p_pessoa, p_bonus, p_tarifa, coalesce(p_passagens, 2), coalesce(p_ativo, true), p_por)
  on conflict (pessoa_id) do update set bonus = excluded.bonus, tarifa = excluded.tarifa, passagens_dia = excluded.passagens_dia,
     ativo = excluded.ativo, atualizado_em = now(), atualizado_por = excluded.atualizado_por;
end $$;

revoke all on function public.dias_uteis_do_mes(text), public.flash_recarga_calcular(text, boolean), public.flash_recarga_ajustar(bigint, integer, text),
  public.flash_recarga_marcar(text, boolean, text), public.flash_regra_salvar(text, numeric, numeric, integer, boolean, text) from public, anon;
grant execute on function public.dias_uteis_do_mes(text), public.flash_recarga_calcular(text, boolean), public.flash_recarga_ajustar(bigint, integer, text),
  public.flash_recarga_marcar(text, boolean, text), public.flash_regra_salvar(text, numeric, numeric, integer, boolean, text) to authenticated, service_role;

-- Rotina do dia 1: calcula o mês e avisa no Discord SEM valores (os valores ficam na tela,
-- só para o financeiro). <CHAVE> = chave publicável do projeto (a mesma dos outros crons).
create or replace function public.flash_recarga_rotina()
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare v jsonb; v_chave text := '<CHAVE>'; v_nome text;
begin
  v := flash_recarga_calcular(null, true);
  v_nome := to_char(to_date((v->>'mes') || '-01', 'YYYY-MM-DD'), 'MM/YYYY');
  perform net.http_post(
    url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/discord-notify',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_chave, 'apikey', v_chave),
    body := jsonb_build_object('canal', 'atualizacoes', 'nivel', 'info', 'titulo', 'Recarga da Flash de ' || v_nome || ' calculada',
      'mensagem', (v->>'dias_uteis') || ' dias úteis no mês. Renan: conferir os valores em Compras › Notas de serviço › Recarga da Flash e fazer o pedido na Flash.'),
    timeout_milliseconds := 20000);
  insert into debug_fulfillment (modulo, etapa, status_http, resultado)
  values ('flash-recarga', v->>'mes', 200, v - 'pessoas' - 'total');
  return v - 'pessoas' - 'total';
end $$;
revoke all on function public.flash_recarga_rotina() from public, anon, authenticated;

-- crons (BRT = UTC−3): dia 1 às 08h07 calcula; 05h23 e 13h23 liga notas × contas do Tiny.
-- select cron.schedule('flash-recarga-mensal', '7 11 1 * *', $$select public.flash_recarga_rotina()$$);
-- select cron.schedule('nfse-tomadas-casar', '23 8,16 * * *', $$select public.nfse_tomadas_casar()$$);

-- ───────────────────────── DESFAZER ─────────────────────────
-- select cron.unschedule('flash-recarga-mensal'); select cron.unschedule('nfse-tomadas-casar');
-- recriar view_dre_despesas_detalhe_sistema e view_dre_despesas SEM o ramo nfse_tomadas / servico
--   (as definições de antes estão em debug_fulfillment, modulo 'nfse-tomadas-ddl', etapa 'views-antes');
-- drop view view_nfse_tomadas; drop function nfse_tomada_registrar(jsonb, text), nfse_tomadas_casar(),
--   flash_recarga_rotina(), flash_regra_salvar(text, numeric, numeric, integer, boolean, text), flash_recarga_marcar(text, boolean, text),
--   flash_recarga_ajustar(bigint, integer, text), flash_recarga_calcular(text, boolean), dias_uteis_do_mes(text);
-- drop table flash_recarga, flash_recarga_regra, dias_sem_expediente, nfse_tomadas;
-- delete from dre_fornecedor_grupo where grupo = 'Flash Benefícios';
