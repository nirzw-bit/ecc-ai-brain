# ECC Forex AI ORBIT — Supabase market-data integration

## Scope

This integration is deliberately limited to GBP/USD M1 provider OHLC from Twelve Data Basic. It is not an MT5 broker feed, does not supply verified Bid/Ask execution prices, and is not accepted historical backtest data by default.

## Components

- `public.ecc_forex_market_candles`: RLS-enabled evidence table. No grants are given to `anon` or `authenticated`; the Edge Function uses the server-side service role.
- `public.ecc_forex_get_ingest_token()`: security-definer helper with an empty search path. EXECUTE is revoked from PUBLIC, anon and authenticated, and granted only to service_role.
- Vault secret `ecc_forex_ingest_token`: generated once by the auth migration using 256 bits of random data. It is not printed or committed.
- `functions/ecc-forex-ingest`: read-only POST handler. It authenticates the scheduled caller with the Vault token, fetches Twelve Data's `/time_series` endpoint using the `TWELVE_DATA_API_KEY` Edge Function secret, requests UTC, validates OHLC, skips the currently forming minute, and upserts overlapping complete candles.
- `20261214175200_ecc_forex_ingest_schedule_v1.sql`: prepared five-minute Supabase Cron schedule. Apply only after the Edge Function is deployed and the provider secret is configured.

## Provider quota

One request is made every five minutes: 288 scheduled calls per 24-hour day. Twelve Data documents a Basic daily limit of 800 API credits, with the quota resetting at 00:00 UTC. The implementation requests one symbol and one time-series endpoint per call; verify the account's actual usage with `/api_usage` before increasing frequency. Leave quota headroom for manual tests and retries.

## Required owner action

1. Create a Twelve Data account on the Basic/free plan: https://twelvedata.com/
2. Copy the API key from the Twelve Data dashboard.
3. Open the existing Supabase project `ecc-ai-brain-prototype`.
4. Navigate to Edge Functions → Secrets.
5. Add a secret named exactly `TWELVE_DATA_API_KEY` and paste the key into its value field.
6. Do not paste the key into ChatGPT, GitHub, source files, issue comments or logs.

The internal cron bearer token is generated and stored in Supabase Vault by the database migration. It is not a second user-supplied API key.

## Deployment gate

The database table and Vault-backed internal authentication migrations have been applied to the existing Supabase project under the user's explicit authorization. The Edge Function source and schedule migration are committed to the authorized GitHub development branch.

The Edge Function has NOT been deployed and the five-minute Cron job has NOT been created. Both are held because deployment to the active Supabase project is a production deployment and the user required separate approval for production deployment.

After the owner adds `TWELVE_DATA_API_KEY`, obtain explicit approval to deploy the single function and activate the single five-minute schedule. Then run a one-shot authenticated test, verify provider response, row count, UTC timestamps, RLS, cron execution and quota usage.

## Data interpretation and safety

- Provider timestamps are requested in UTC and normalized to ISO-8601 UTC.
- Only completed M1 bars are stored; the currently forming minute is skipped.
- Duplicate candles are upserted by provider, symbol, timeframe and candle timestamp.
- The price basis is explicitly recorded as `provider_ohlc_unspecified`. Do not relabel it Bid, Ask or midpoint without provider evidence.
- A stale flag is reported when the latest completed candle is more than ten minutes old. Market closure can legitimately produce stale observations.
- Provider data is independent of the user's MT5 broker. Broker-specific symbol suffix, server, spread, tick value, commission, swap and slippage remain unverified.
- DCA/grid backtesting remains blocked until historical acceptance and transaction-cost requirements pass.
- No trading/order APIs are called.
