do $$
begin
  if not exists (select 1 from vault.secrets where name = 'ecc_forex_ingest_token') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'ecc_forex_ingest_token',
      'Internal bearer token for scheduled ECC Forex ingestion'
    );
  end if;
end
$$;

create or replace function public.ecc_forex_get_ingest_token()
returns text
language sql
security definer
set search_path = ''
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where name = 'ecc_forex_ingest_token'
  limit 1;
$$;

revoke all on function public.ecc_forex_get_ingest_token() from public, anon, authenticated;
grant execute on function public.ecc_forex_get_ingest_token() to service_role;

comment on function public.ecc_forex_get_ingest_token() is
  'Internal-only secret retrieval for ECC Forex ingestion. EXECUTE restricted to service_role.';
