import "jsr:@supabase/functions-js/edge-runtime.d.ts";
type TwelveDataValue = {
  datetime: string;
  open: string;
  high: string;
  low: string;
  close: string;
};

type TwelveDataResponse = {
  status?: string;
  code?: number;
  message?: string;
  meta?: {
    symbol?: string;
    interval?: string;
    currency_base?: string;
    currency_quote?: string;
    exchange_timezone?: string;
  };
  values?: TwelveDataValue[];
};

type CandleRow = {
  provider: string;
  symbol: string;
  timeframe: string;
  candle_time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  price_basis: string;
  provider_timezone: string;
  retrieved_at: string;
  provider_meta: Record<string, string | null>;
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aa = enc.encode(a);
  const bb = enc.encode(b);
  let diff = aa.length ^ bb.length;
  const n = Math.max(aa.length, bb.length);
  for (let i = 0; i < n; i++) {
    diff |= (aa[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function parseProviderUtc(value: string): string {
  const normalized = value.includes("T") ? value : value.replace(" ", "T");
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized);
  const parsed = Date.parse(hasZone ? normalized : normalized + "Z");
  if (!Number.isFinite(parsed)) {
    throw new Error("invalid_provider_datetime");
  }
  return new Date(parsed).toISOString();
}

function parsePrice(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error("invalid_provider_price");
  }
  return parsed;
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") {
    return json({ error: "method_not_allowed" }, 405);
  }

  let supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  if (supabaseUrl.endsWith("/")) supabaseUrl = supabaseUrl.slice(0, -1);
  const modernSecretRaw = Deno.env.get("SUPABASE_SECRET_KEYS") ?? "";
  let serviceRoleKey = "";
  let legacyJwt = false;
  if (modernSecretRaw) {
    try {
      const secretKeys = JSON.parse(modernSecretRaw) as Record<string, unknown>;
      if (typeof secretKeys.default === "string") serviceRoleKey = secretKeys.default;
    } catch {
      console.error("ecc_forex_ingest_invalid_secret_keys_json");
    }
  }
  if (!serviceRoleKey) {
    serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    legacyJwt = Boolean(serviceRoleKey);
  }
  const twelveDataKey = Deno.env.get("TWELVE_DATA_API_KEY") ?? "";

  if (!supabaseUrl || !serviceRoleKey || !twelveDataKey) {
    console.error("ecc_forex_ingest_configuration_presence", {
      hasSupabaseUrl: Boolean(supabaseUrl),
      hasModernSecretKeys: Boolean(modernSecretRaw),
      hasLegacyServiceRoleKey: Boolean(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")),
      hasResolvedSupabaseKey: Boolean(serviceRoleKey),
      hasTwelveDataApiKey: Boolean(twelveDataKey),
    });
    return json({ error: "server_configuration_missing" }, 503);
  }

  const supabaseHeaders = (extra: Record<string, string> = {}) => {
    const headers = new Headers({ apikey: serviceRoleKey, ...extra });
    if (legacyJwt) headers.set("Authorization", `Bearer ${serviceRoleKey}`);
    return headers;
  };

  const suppliedToken = req.headers.get("x-ecc-ingest-token") ?? "";
  if (!suppliedToken) return json({ error: "unauthorized" }, 401);

  let tokenResponse: Response;
  try {
    tokenResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/ecc_forex_get_ingest_token`, {
      method: "POST",
      headers: supabaseHeaders({ "Content-Type": "application/json", "Accept": "application/json" }),
      body: "{}",
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    return json({ error: "internal_auth_service_unavailable" }, 502);
  }
  if (!tokenResponse.ok) return json({ error: "internal_auth_lookup_failed", status: tokenResponse.status }, 502);
  const expectedToken = await tokenResponse.json().catch(() => null);
  if (typeof expectedToken !== "string" || !constantTimeEqual(suppliedToken, expectedToken)) {
    return json({ error: "unauthorized" }, 401);
  }

  const params = new URLSearchParams({
    symbol: "GBP/USD",
    interval: "1min",
    outputsize: "5",
    timezone: "UTC",
    format: "JSON",
  });

  let upstream: Response;
  try {
    upstream = await fetch(
      `https://api.twelvedata.com/time_series?${params.toString()}`,
      {
        method: "GET",
        headers: {
          "Authorization": `apikey ${twelveDataKey}`,
          "Accept": "application/json",
        },
        signal: AbortSignal.timeout(12000),
      },
    );
  } catch {
    return json({ error: "provider_network_error" }, 502);
  }

  let payload: TwelveDataResponse;
  try {
    payload = await upstream.json() as TwelveDataResponse;
  } catch {
    return json({ error: "provider_invalid_json" }, 502);
  }

  if (!upstream.ok || payload.status === "error" || !Array.isArray(payload.values)) {
    const status = upstream.status === 429 ? 429 : 502;
    return json({
      error: "provider_request_failed",
      provider_status: upstream.status,
      provider_code: payload.code ?? null,
      provider_message: payload.message ?? "No usable time-series values",
    }, status);
  }

  const providerSymbol = (payload.meta?.symbol ?? "").replaceAll("/", "").toUpperCase();
  if (providerSymbol && providerSymbol !== "GBPUSD") {
    return json({ error: "provider_symbol_mismatch" }, 502);
  }
  if (payload.meta?.interval && payload.meta.interval !== "1min") {
    return json({ error: "provider_interval_mismatch" }, 502);
  }

  const retrievedAt = new Date();
  const retrievedAtIso = retrievedAt.toISOString();
  const completeRows: CandleRow[] = [];
  let skippedIncomplete = 0;

  try {
    for (const item of payload.values) {
      const candleTime = parseProviderUtc(item.datetime);
      const candleMs = Date.parse(candleTime);
      const open = parsePrice(item.open);
      const high = parsePrice(item.high);
      const low = parsePrice(item.low);
      const close = parsePrice(item.close);

      if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
        throw new Error("invalid_provider_ohlc");
      }

      // Never store the currently forming M1 candle as a completed historical bar.
      if (candleMs + 60_000 > retrievedAt.getTime()) {
        skippedIncomplete++;
        continue;
      }

      completeRows.push({
        provider: "twelve_data",
        symbol: "GBP/USD",
        timeframe: "1min",
        candle_time: candleTime,
        open,
        high,
        low,
        close,
        price_basis: "provider_ohlc_unspecified",
        provider_timezone: "UTC",
        retrieved_at: retrievedAtIso,
        provider_meta: {
          symbol: payload.meta?.symbol ?? "GBP/USD",
          interval: payload.meta?.interval ?? "1min",
          requested_timezone: "UTC",
          currency_base: payload.meta?.currency_base ?? null,
          currency_quote: payload.meta?.currency_quote ?? null,
          exchange_timezone: payload.meta?.exchange_timezone ?? null,
        },
      });
    }
  } catch (error) {
    return json({
      error: error instanceof Error ? error.message : "provider_data_validation_failed",
    }, 502);
  }

  let insertedOrUpdated = 0;
  if (completeRows.length > 0) {
    const upsertUrl = new URL(`${supabaseUrl}/rest/v1/ecc_forex_market_candles`);
    upsertUrl.searchParams.set("on_conflict", "provider,symbol,timeframe,candle_time");
    let dbResponse: Response;
    try {
      dbResponse = await fetch(upsertUrl, {
        method: "POST",
        headers: supabaseHeaders({
          "Content-Type": "application/json",
          "Accept": "application/json",
          "Prefer": "resolution=merge-duplicates,return=representation",
        }),
        body: JSON.stringify(completeRows),
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      return json({ error: "database_upsert_network_error" }, 502);
    }
    if (!dbResponse.ok) return json({ error: "database_upsert_failed", status: dbResponse.status }, 500);
    const savedRows = await dbResponse.json().catch(() => []);
    insertedOrUpdated = Array.isArray(savedRows) ? savedRows.length : 0;
  }

  const latestCandleTime = completeRows
    .map((row) => row.candle_time)
    .sort()
    .at(-1) ?? null;
  const ageSeconds = latestCandleTime === null
    ? null
    : Math.max(0, Math.floor((retrievedAt.getTime() - Date.parse(latestCandleTime)) / 1000));

  return json({
    ok: true,
    provider: "twelve_data",
    symbol: "GBP/USD",
    timeframe: "1min",
    retrieved_at_utc: retrievedAtIso,
    requested_provider_timezone: "UTC",
    accepted_completed_candles: insertedOrUpdated,
    skipped_incomplete_candles: skippedIncomplete,
    latest_candle_time_utc: latestCandleTime,
    latest_candle_age_seconds: ageSeconds,
    stale_over_10_minutes: ageSeconds === null || ageSeconds > 600,
    price_basis: "provider_ohlc_unspecified",
    note: "Independent provider OHLC; not broker Bid/Ask and not accepted for cost-aware backtesting by default.",
  });
});
