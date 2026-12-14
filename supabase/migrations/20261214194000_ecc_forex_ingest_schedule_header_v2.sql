-- Re-establish the single five-minute ECC Forex ingestion schedule.
-- Apply ONLY after a controlled authenticated ingestion test returns ok=true
-- and confirms completed candles were written to public.ecc_forex_market_candles.
-- Uses a dedicated internal header so the ECC token is not interpreted as a JWT.

do $$
declare
  existing_job_id bigint;
begin
  select jobid into existing_job_id
  from cron.job
  where jobname = 'ecc-forex-ingest-every-five-minutes'
  limit 1;

  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;
end
$$;

select cron.schedule(
  'ecc-forex-ingest-every-five-minutes',
  '*/5 * * * *',
  $cron$
    select net.http_post(
      url := 'https://kouvnqcdmsiyifugwesw.supabase.co/functions/v1/ecc-forex-ingest',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', 'sb_publishable_BZdwr5RUaJfdVxATkPoDOw_mSJCgeuH',
        'x-ecc-ingest-token', (
          select decrypted_secret
          from vault.decrypted_secrets
          where name = 'ecc_forex_ingest_token'
          limit 1
        )
      ),
      body := jsonb_build_object(
        'trigger', 'supabase_cron',
        'scheduled_at', now()
      ),
      timeout_milliseconds := 10000
    ) as request_id;
  $cron$
);
