-- Aberturas e cliques da campanha para lojistas (30/dez/2026). Migração b2b_reativacao_aberturas.
-- A bumi-lojistas zera "situacao" a cada novo e-mail (dias 0, 4 e 10); abriu_em e clicou_em ficam. São a hora em que o sistema viu, não a hora exata.
alter table public.b2b_reativacao_contatos add column if not exists situacao_em timestamptz, add column if not exists abriu_em timestamptz, add column if not exists clicou_em timestamptz;
-- relê no Resend, em segundo plano, até 15 por rodada (cada lojista a cada 3 h, por 30 dias). Só lê: não envia nada.
select cron.schedule('bumi-lojistas-aberturas', '5-55/10 * * * *', $c$
  select net.http_post(url := 'https://vhogjofsxyhnyxdyglmq.supabase.co/functions/v1/bumi-email?lojistas=1',
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||substring(j.command from 'Bearer ([A-Za-z0-9_.-]{20,})')), body := '{}'::jsonb, timeout_milliseconds := 60000)
  from cron.job j where j.jobname = 'bumi-email-fila' and exists (select 1 from public.b2b_reativacao_contatos where resend_id is not null
    and situacao in ('delivered', 'opened', 'clicked') and ultimo_em > now() - interval '30 days' and (situacao_em is null or situacao_em < now() - interval '3 hours'));
$c$);
-- DESFAZER: select cron.unschedule('bumi-lojistas-aberturas');
