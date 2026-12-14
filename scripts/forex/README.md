# GBPUSD historical research acquisition

Isolated, demo-research-only GBPUSD historical acquisition on `feat/ecc-orbit-cloudflare-v1`.

## Execution
- **Manual only:** GitHub Actions → ECC GBPUSD historical acquisition → Run workflow.
- Automatic schedule and push-triggered acquisition are paused because the latest HistData response was over 13 days stale and the hosted runner received HTTP 403 from Dukascopy.
- Do not rerun acquisition until a source update or alternative provider can be verified; repeated full-range HistData downloads have returned the same stale cutoff.
- Requested range: provider start through current UTC acquisition date.
- Artifacts expire after 30 days; no permanent database or production storage.

## Acceptance gates
1. **Source integrity:** raw M1 gzip CSV, exact provider metadata, reproducible SHA-256, verified CSV schema and fixed EST timezone.
2. **Freshness:** age is measured from the end of the latest completed candle to acquisition completion. Maximum age is 36 hours during normal weekdays, 72 hours across weekend closure, and 120 hours only when a bounded scheduled closure interval is explicitly recorded. Future candles beyond five minutes of clock skew fail. Missing acquisition timestamps fail. A requested-end date is recorded and enforced.
3. **Independent aggregation:** a separate standard-library CSV/gzip implementation parses HistData naive timestamps as fixed EST (UTC-5, no DST), converts to UTC, buckets by UTC epoch boundaries, and reconstructs OHLC from raw M1. It compares every H1/H4 timestamp, OHLC value and source M1 count with published files. Price tolerance is 0.000005.
4. **Technical validation:** existing OHLC, duplicate, timestamp, SHA-256 and Wilder ATR(14) checks remain mandatory.

HistData M1 is a sparse provider export, not a guaranteed one-row-per-clock-minute tape. The independent verifier does not invent absent minutes or require 60/240 rows in every candle; it proves that every provider-supplied M1 record was included exactly once and that published candle OHLC and `source_m1_count` match that raw source. Missing/duplicate/out-of-order source records, missing/extra candles and mismatches fail.

## Source limitations
- Dukascopy is attempted first; the hosted GitHub Actions runner currently receives HTTP 403 from the Dukascopy historical endpoint.
- HistData.com M1 acquisition requested through 2026-11-26 but returned records only through 2026-11-13 21:58 UTC. The requested end date is metadata, not observed coverage.
- Provenance records the actual selected provider, not merely the first attempted source.
- HistData M1 OHLC is bid-only. Ask series are never synthesized.
- This is not an MT5 broker feed and does not establish broker-specific spreads, commission, swaps, slippage or execution.
- No broker credentials, MT5 connection, order execution, Cloudflare/Supabase changes or production deployment.
- DCA/grid strategy research remains blocked until every mandatory acceptance gate passes.

## Manual MT5 reference observations
- A separate `mt5_reference.py` utility validates manually supplied, explicitly time-zoned MT5 observations; it does not connect to MT5 or treat screenshots as historical OHLC.
- The supplied 26 November 2026 GBPUSD H1/H4 screenshot observations are stored in `scripts/forex/fixtures/mt5-reference-gbpusd-20261126.json`.
- The observation is timestamped in Africa/Kampala UTC+03:00. Broker server timezone, candle boundaries, price side and broker identity remain unknown; both screenshot candles were forming.
- ATR comparison returns `NOT_COMPARABLE` until timeframe alignment, broker candle boundaries, price basis and ATR calculation settings are established. Values are not forced to match.


## Offline research console

A dependency-free, local browser interface is available at `scripts/forex/research-console.html`.

### Launch (desktop)

From the repository root, run:

```bash
python3 -m http.server 8000
```

Then open:

`http://localhost:8000/scripts/forex/research-console.html`

Stop the local server with `Ctrl+C`.

The console uses the adjacent `research-console.js` and `research-core.js` modules. Serve it over localhost rather than opening the HTML with a `file://` URL, because browser module imports are restricted for local files.

### Included functions

- Risk budget and theoretical position-size calculation using an explicitly supplied pip value per lot.
- Hypothetical BUY/SELL pip movement and net P/L using explicitly supplied transaction costs.
- Wilder ATR(14) calculation from a locally selected OHLC CSV.
- Single-active-basket, daily-loss and research-drawdown configuration gates.
- ATR spacing at 0.5, 0.75 and 1.0 multiples.
- DCA/grid configuration guardrails.
- Equal-size basket gross exposure calculation.
- JSON configuration export and print-to-PDF.
- Explicit historical-data, broker-cost, MT5-alignment and execution status.

### Limitations

- This is an offline calculator and configuration interface, not a market-data terminal.
- No broker connection, credentials, order functions, trading signals or backtest execution are included.
- Account currency, pip value per lot, stop distance and other broker-specific inputs must be verified independently.
- The last accepted historical dataset remains unavailable. The stale November 2026 artifact is not approved for current analysis or backtesting.
- A strategy status of `CONFIG_VALID_ONLY` means only that the entered configuration meets the coded limits. It is not strategy validation or permission to trade.

### Tests

The mathematical core is covered by `tests/forex-research-core.test.js` and runs with the repository's existing `npm test` command.
