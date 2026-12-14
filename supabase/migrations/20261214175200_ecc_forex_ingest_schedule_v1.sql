-- Apply only after the ecc-forex-ingest Edge Function has been deployed
-- and TWELVE_DATA_API_KEY has been configured in Supabase Edge Function secrets.
-- The apikey value below is the project's public publishable key, not a secret.
select cron.schedule(
  'ecc-forex-ingest-every-five-minutes',
  '*/5 * * * *',
  $cron$
    select net.http_post(
      url := 'https://kouvnqcdmsiyifugwesw.supabase.co/functions/v1/ecc-forex-ingest',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', 'sb_publishable_BZdwr5RUaJfdVxATkPoDOw_mSJCgeuH',
        'Authorization', 'Bearer ' || (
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
