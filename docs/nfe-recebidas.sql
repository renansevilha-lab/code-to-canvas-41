-- =====================================================================================================================
-- NOTAS RECEBIDAS PELA RECEITA (distribuição de DF-e + ciência automática) — 04/dez/2026, opção C do dono.
-- Notas emitidas CONTRA a ACZ e a SVL, lidas direto do Ambiente Nacional (NFeDistribuicaoDFe), sem o Tiny.
-- Quem grava: edge fn nfe-emissor ?modulo=recebidas (cron nfe-recebidas). App só lê (módulos financeiro e galpao).
-- Fluxo: resumo (resNFe) → ciência da operação (evento 210210, automática) → a Receita manda o XML completo (procNFe),
-- guardado em fiscal-xml/recebidas/AAAA-MM/<chave>.xml.gz. A Receita só devolve os últimos 90 dias.
-- ACZ começa no NSU 662448 (o Tiny já tinha lido a fila até ali); SVL começa no 0 (se der 656, a resposta traz o NSU certo).
-- =====================================================================================================================
begin;

-- 1) a saída pelo banco passa a aceitar os dois serviços do Ambiente Nacional
create or replace function public.nfe_sefaz_post(p_url text, p_content_type text, p_corpo text, p_cert text, p_key text)
 returns jsonb language plpgsql security definer set search_path to 'public', 'extensions' as $function$
declare r record;
begin
  if p_url !~ '^https://(homologacao\.)?nfe\.fazenda\.sp\.gov\.br/ws/[a-z0-9]+\.asmx$'
     and p_url !~ '^https://www1?\.nfe\.fazenda\.gov\.br/(NFeDistribuicaoDFe/NFeDistribuicaoDFe|NFeRecepcaoEvento4/NFeRecepcaoEvento4)\.asmx$' then
    raise exception 'destino não permitido';
  end if;
  perform http_reset_curlopt();
  perform http_set_curlopt('CURLOPT_SSLCERT_BLOB', p_cert);
  perform http_set_curlopt('CURLOPT_SSLKEY_BLOB', p_key);
  perform http_set_curlopt('CURLOPT_SSL_VERIFYPEER', '0');
  perform http_set_curlopt('CURLOPT_TIMEOUT', '45');
  begin
    select status, content into r from http(('POST', p_url, null, p_content_type, p_corpo)::http_request);
  exception when others then
    perform http_reset_curlopt();
    return jsonb_build_object('ok', false, 'erro', left(sqlerrm, 300));
  end;
  perform http_reset_curlopt();
  return jsonb_build_object('ok', r.status = 200, 'http', r.status, 'texto', r.content);
end $function$;
revoke all on function public.nfe_sefaz_post(text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.nfe_sefaz_post(text,text,text,text,text) to service_role;

-- 2) fila por empresa
create table if not exists public.nfe_dist_estado (
  empresa text primary key,                 -- apelido em nfe_emitente
  ativo boolean not null default true,
  ciencia_auto boolean not null default true,
  ult_nsu bigint not null default 0,
  max_nsu bigint,
  proxima_em timestamptz,                   -- antes disso não pergunta (1 h depois de 137 / 656 / fila no fim)
  ultimo_cstat text,
  ultimo_motivo text,
  consultado_em timestamptz
);
alter table public.nfe_dist_estado enable row level security;
create policy ler on public.nfe_dist_estado for select to authenticated using ((select tem_modulo('financeiro')));
grant select on public.nfe_dist_estado to authenticated;
grant all on public.nfe_dist_estado to service_role;
insert into public.nfe_dist_estado (empresa, ult_nsu, proxima_em) values ('acz', 662448, now()), ('svl', 0, now())
on conflict (empresa) do nothing;

-- 3) as notas
create table if not exists public.nfe_recebidas (
  chave text primary key check (chave ~ '^\d{44}$'),
  empresa text not null,
  dest_cnpj text,
  emit_doc text, emit_nome text, emit_ie text,
  dh_emi timestamptz,
  tp_nf smallint,                           -- 1 saída do emitente (compra nossa); 0 entrada (ex.: devolução feita a nós)
  valor numeric(14,2),
  situacao text not null default 'autorizada' check (situacao in ('autorizada','denegada','cancelada')),
  prot_autorizacao text,
  nsu bigint, nsu_xml bigint,
  completo boolean not null default false,  -- já temos o XML completo (procNFe)
  xml_path text, xml_em timestamptz,
  ciencia_estado text not null default 'pendente'
    check (ciencia_estado in ('pendente','enviando','ok','erro','incerto','nao_precisa','nao_cabe')),
  ciencia_tentativas int not null default 0,
  ciencia_protocolo text, ciencia_em timestamptz, ciencia_erro text,
  manifestacao text, manifestacao_em timestamptz,  -- último evento do destinatário visto (210200/210210/210220/210240)
  -- tela (Compras › Notas de entrada): nota que só está na Receita pode ser ligada a uma ordem ou marcada 'não é compra'
  ordem_tiny_id bigint, ligada_por text, ligada_em timestamptz,
  nao_compra_em timestamptz, nao_compra_por text,
  criado_em timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);
create index if not exists nfe_recebidas_empresa_dh on public.nfe_recebidas (empresa, dh_emi desc);
create index if not exists nfe_recebidas_emit on public.nfe_recebidas (emit_doc);
create index if not exists nfe_recebidas_ciencia on public.nfe_recebidas (empresa, dh_emi) where ciencia_estado in ('pendente','erro','incerto');
alter table public.nfe_recebidas enable row level security;
create policy ler on public.nfe_recebidas for select to authenticated using ((select tem_modulo('financeiro')) or (select tem_modulo('galpao')));
grant select on public.nfe_recebidas to authenticated;
-- a tela só escreve a ligação com a ordem e o 'não é compra'; o resto é do servidor
create policy tela_ligar on public.nfe_recebidas for update to authenticated
  using ((select tem_modulo('financeiro')) or (select tem_modulo('galpao')))
  with check ((select tem_modulo('financeiro')) or (select tem_modulo('galpao')));
grant update (ordem_tiny_id, ligada_por, ligada_em, nao_compra_em, nao_compra_por) on public.nfe_recebidas to authenticated;
grant all on public.nfe_recebidas to service_role;

-- 4) leitura para as telas: nota recebida × nota de entrada do Tiny (pela chave) e se é de marketplace/frete
create or replace view public.view_nfe_recebidas with (security_invoker = true) as
select r.*,
       c.tiny_id as nf_entrada_tiny_id, c.ordem_tiny_id as nf_entrada_ordem_tiny_id, c.ignorar as nf_entrada_ignorar,
       (r.emit_nome ~* '(EBAZAR|MERCADO ?LIVRE|SHOPEE|SHPS|SHPX|SPX|AMAZON|TIKTOK)') as de_marketplace
from public.nfe_recebidas r
left join public.compras_nf_entrada c on c.chave_acesso = r.chave;
grant select on public.view_nfe_recebidas to authenticated;

-- 5) rotina: a cada 10 min, só chama a função se alguma fila está liberada ou há ciência pendente
select cron.schedule('nfe-recebidas', '4,14,24,34,44,54 * * * *', $c$
  select net.http_get(
    url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/nfe-emissor?modulo=recebidas',
    headers := jsonb_build_object('Authorization','Bearer sb_publishable_p9wUZdS4TdWF6cRgP8QwEA_Rh5jhqmA'),
    timeout_milliseconds := 60000)
  where exists (select 1 from public.nfe_dist_estado where ativo and (proxima_em is null or proxima_em <= now()))
     or exists (select 1 from public.nfe_recebidas where ciencia_estado in ('pendente','erro','incerto') and ciencia_tentativas < 3);
$c$);

commit;

-- ============================================== DESFAZER ==============================================
-- begin;
-- select cron.unschedule('nfe-recebidas');
-- drop view if exists public.view_nfe_recebidas;
-- drop table if exists public.nfe_recebidas;
-- drop table if exists public.nfe_dist_estado;
-- create or replace function public.nfe_sefaz_post(...)  -- voltar a regra só da SEFAZ-SP:
--   if p_url !~ '^https://(homologacao\.)?nfe\.fazenda\.sp\.gov\.br/ws/[a-z0-9]+\.asmx$' then raise exception 'destino não permitido'; end if;
-- commit;
-- (os XMLs ficam no bucket fiscal-xml/recebidas/ — apagar à parte se quiser)
