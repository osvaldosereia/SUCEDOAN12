-- Retenção do histórico de execuções do pg_cron: mantém 14 dias.
-- A limpeza roda todo dia às 05:17 UTC (01:17 em Cuiabá).
select cron.schedule(
  'cron-history-retention-v1',
  '17 5 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '14 days'$$
);

-- A fila de status do PapoAI está parada desde 29/10/2026 (0 itens elegíveis).
-- Reduz a verificação de 10 em 10 segundos para 1 vez por minuto.
select cron.alter_job(
  job_id := (select jobid from cron.job where jobname = 'dona-papoai-guard-drain-v1'),
  schedule := '* * * * *'
);

-- Limpeza inicial do histórico acumulado.
delete from cron.job_run_details where end_time < now() - interval '14 days';
