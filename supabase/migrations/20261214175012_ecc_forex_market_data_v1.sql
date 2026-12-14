create table if not exists public.ecc_forex_market_candles (
  id bigint generated always as identity primary key,
  provider text not null default 'twelve_data',
  symbol text not null,
  timeframe text not null,
  candle_time timestamptz not null,
  open numeric(20,10) not null,
  high numeric(20,10) not null,
  low numeric(20,10) not null,
  close numeric(20,10) not null,
  price_basis text not null default 'provider_ohlc_unspecified',
  provider_timezone text not null default 'UTC',
  retrieved_at timestamptz not null default now(),
  provider_meta jsonb not null default '{}'::jsonb,
  constraint ecc_forex_market_candles_symbol_check check (symbol = 'GBP/USD'),
  constraint ecc_forex_market_candles_timeframe_check check (timeframe = '1min'),
  constraint ecc_forex_market_candles_ohlc_check check (
    high >= greatest(open, close, low)
    and low <= least(open, close, high)
  ),
  constraint ecc_forex_market_candles_unique unique (provider, symbol, timeframe, candle_time)
);

comment on table public.ecc_forex_market_candles is
  'Private ECC Forex AI ORBIT market-data evidence. Twelve Data provider OHLC only; not broker Bid/Ask or accepted backtest data by default.';
comment on column public.ecc_forex_market_candles.price_basis is
  'Provider OHLC basis is not assumed to equal broker Bid, Ask, or midpoint.';
comment on column public.ecc_forex_market_candles.candle_time is
  'Candle timestamp normalized to UTC from provider response requested with timezone=UTC.';

create index if not exists ecc_forex_market_candles_symbol_time_idx
  on public.ecc_forex_market_candles (symbol, timeframe, candle_time desc);

alter table public.ecc_forex_market_candles enable row level security;
revoke all on table public.ecc_forex_market_candles from anon, authenticated;
grant select, insert, update on table public.ecc_forex_market_candles to service_role;
grant usage, select on sequence public.ecc_forex_market_candles_id_seq to service_role;
