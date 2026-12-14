# GBPUSD MT5 historical-data intake

This is the preferred zero-cost next source candidate because it can be exported from the user's existing MT5 desktop terminal. It is not an automated MT5 connection.

## Export from MT5 desktop

1. Open the existing MetaQuotes-Demo terminal. Do not enter or share credentials with this repository.
2. Open **Market Watch** and select **Symbols**.
3. Select **GBPUSD** and open the **Bars** tab.
4. Select **M1** and request the available history.
5. Export the returned bars to CSV.
6. Preserve the original export unchanged. Work from a copy.

MetaTrader 5 documents the Bars/Ticks request and CSV export workflow in its [Market Watch help](https://www.metatrader5.com/en/terminal/help/trading/market_watch). Its documentation says quote history is stored as minute bars and other timeframes are calculated from them; the broker's maximum-bars setting can limit returned history.

## Required evidence accompanying the export

Record these values alongside the untouched CSV:

- Instrument exactly as shown by the terminal (for example, GBPUSD).
- Broker name and server label, as displayed in the terminal.
- Export timestamp in UTC.
- Exported timeframe (M1).
- Price side and file columns.
- Broker-server timezone, including daylight-saving rules if applicable.
- First and last record timestamps as displayed in the export.
- Whether the file is Bars or Ticks data.

The MT5 terminal displays quote-arrival time according to the broker's server timezone. Do not assume that it is UTC, Kampala time or fixed EST. If the server timezone cannot be established, timestamp normalization remains BLOCKED.

## Bid/ask handling

- An M1 Bars export may provide bid OHLC only. Preserve it as bid-only.
- MT5's Ticks export can contain Bid and Ask values. Use it only if the actual exported columns and timestamp semantics are verified.
- Never create ask OHLC by adding an assumed spread to bid OHLC.
- A bid-only dataset can support price-structure research, but it cannot by itself support a realistic bid/ask execution backtest.

## Acceptance

The CSV is a candidate, not an accepted dataset. It must still pass:

- Actual byte-level inspection and SHA-256 hashing.
- Header and numeric OHLC validation.
- Duplicate and out-of-order timestamp checks.
- Explicit timezone conversion to UTC.
- Coverage and freshness checks against the acquisition time.
- Gap review, including weekends and session closures.
- Independent M1-to-H1/H4 aggregation and reconciliation.
- Wilder ATR(14) independent reproduction.

Do not run DCA/grid backtests until all mandatory acceptance gates pass.

## Current integration status

**BLOCKED / NOT RUN:** No MT5 export file is present in this repository. This document does not claim a dataset has been acquired or accepted. The existing HistData archive remains stale and rejected for current research.
