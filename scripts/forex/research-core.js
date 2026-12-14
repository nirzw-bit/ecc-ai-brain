// ECC Forex AI ORBIT — offline research mathematics, no broker or execution access.
export const LIMITS = Object.freeze({
  maxBasketRiskPct: 0.5,
  maxDailyLossPct: 1,
  maxDrawdownPct: 5,
  maxDcaEntries: 3,
  maxGridLevelsPerDirection: 3,
  atrMultipliers: [0.5, 0.75, 1]
});

const finitePositive = (v, name) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new RangeError(name + " must be a positive finite number");
  return n;
};

export function calculateRiskBudget(equity, riskPct) {
  const e = finitePositive(equity, "Equity");
  const p = finitePositive(riskPct, "Risk percentage");
  if (p > LIMITS.maxBasketRiskPct) throw new RangeError("Basket risk cannot exceed 0.5%");
  return { equity: e, riskPct: p, riskAmount: e * p / 100 };
}

export function calculatePositionSize({ equity, riskPct, stopPips, pipValuePerLot }) {
  const budget = calculateRiskBudget(equity, riskPct);
  const stop = finitePositive(stopPips, "Stop distance");
  const pipValue = finitePositive(pipValuePerLot, "Pip value per lot");
  const lots = budget.riskAmount / (stop * pipValue);
  return {
    ...budget,
    stopPips: stop,
    pipValuePerLot: pipValue,
    lots,
    modeledLoss: lots * stop * pipValue
  };
}

export function calculateAtrSpacing(atrPips, multiplier) {
  const atr = finitePositive(atrPips, "ATR");
  const m = Number(multiplier);
  if (!LIMITS.atrMultipliers.includes(m)) throw new RangeError("ATR multiplier must be 0.5, 0.75 or 1.0");
  return { atrPips: atr, multiplier: m, spacingPips: atr * m };
}

export function calculateBasketExposure({ entries, lotsPerEntry, stopPips, pipValuePerLot }) {
  const count = Number(entries);
  if (!Number.isInteger(count) || count < 1 || count > LIMITS.maxDcaEntries) {
    throw new RangeError("Basket must contain 1–3 entries");
  }
  const lots = finitePositive(lotsPerEntry, "Lots per entry");
  const stop = finitePositive(stopPips, "Stop distance");
  const pipValue = finitePositive(pipValuePerLot, "Pip value per lot");
  return {
    entries: count,
    totalLots: count * lots,
    modeledLoss: count * lots * stop * pipValue
  };
}

export function weightedAverageEntry(entries) {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > 3) {
    throw new RangeError("Provide 1–3 entries");
  }
  let weighted = 0, volume = 0;
  for (const item of entries) {
    const price = finitePositive(item.price, "Entry price");
    const lots = finitePositive(item.lots, "Entry lots");
    weighted += price * lots;
    volume += lots;
  }
  return weighted / volume;
}

export function validateStrategyConfig({ strategy, entries, levels, lots, riskPct, rangingFilterVerified = false, activeBaskets = 0, dailyLossPct = 0, drawdownPct = 0 }) {
  const errors = [];
  const count = Number(strategy === "grid" ? levels : entries);
  if (!Number.isInteger(count) || count < 1) errors.push("At least one entry/level is required.");
  if (strategy === "dca" && count > LIMITS.maxDcaEntries) errors.push("DCA is limited to three entries.");
  if (strategy === "grid" && count > LIMITS.maxGridLevelsPerDirection) errors.push("Grid is limited to three levels per direction.");
  if (strategy === "grid" && !rangingFilterVerified) errors.push("Grid requires a verified ranging-market filter.");
  if (!Number.isInteger(Number(activeBaskets)) || Number(activeBaskets) < 0 || Number(activeBaskets) >= 1) errors.push("Only one simultaneous research basket is allowed; close the existing basket before opening another.");
  if (!Number.isFinite(Number(dailyLossPct)) || Number(dailyLossPct) < 0 || Number(dailyLossPct) >= LIMITS.maxDailyLossPct) errors.push("Daily simulated loss must remain below 1%.");
  if (!Number.isFinite(Number(drawdownPct)) || Number(drawdownPct) < 0 || Number(drawdownPct) >= LIMITS.maxDrawdownPct) errors.push("Research drawdown must remain below 5%.");
  if (!Number.isFinite(Number(lots)) || Number(lots) <= 0) errors.push("Lots per entry must be positive.");
  if (!Number.isFinite(Number(riskPct)) || Number(riskPct) <= 0 || Number(riskPct) > LIMITS.maxBasketRiskPct) {
    errors.push("Basket risk must be above zero and no more than 0.5%.");
  }
  return { status: errors.length ? "BLOCKED" : "CONFIG_VALID_ONLY", errors };
}

export function calculateDrawdownPct(peakEquity, currentEquity) {
  const peak = finitePositive(peakEquity, "Peak equity");
  const current = finitePositive(currentEquity, "Current equity");
  return Math.max(0, (peak - current) / peak * 100);
}

export function summarizeTrades(trades) {
  if (!Array.isArray(trades) || trades.length === 0) throw new RangeError("At least one closed research trade is required");
  const values = trades.map(x => Number(x));
  if (values.some(x => !Number.isFinite(x))) throw new RangeError("Trade P/L values must be finite numbers");
  const wins = values.filter(x => x > 0);
  const losses = values.filter(x => x < 0);
  const grossProfit = wins.reduce((a,b) => a+b, 0);
  const grossLoss = Math.abs(losses.reduce((a,b) => a+b, 0));
  let equity = 0, peak = 0, maxDrawdown = 0;
  for (const pnl of values) {
    equity += pnl;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return {
    trades: values.length,
    netPnl: values.reduce((a,b) => a+b, 0),
    winRatePct: wins.length / values.length * 100,
    expectancy: values.reduce((a,b) => a+b, 0) / values.length,
    profitFactor: grossLoss === 0 ? (grossProfit > 0 ? Infinity : null) : grossProfit / grossLoss,
    maxDrawdownAbsolute: maxDrawdown
  };
}

export function calculatePipsDifference(startPrice, endPrice, pipSize = 0.0001) {
  const start = finitePositive(startPrice, "Start price");
  const end = finitePositive(endPrice, "End price");
  const pip = finitePositive(pipSize, "Pip size");
  return (end - start) / pip;
}

export function calculateTradePnl({ side, entryPrice, exitPrice, lots, pipValuePerLot, costs, pipSize = 0.0001 }) {
  const direction = String(side).toUpperCase();
  if (direction !== "BUY" && direction !== "SELL") throw new RangeError("Side must be BUY or SELL");
  const entry = finitePositive(entryPrice, "Entry price");
  const exit = finitePositive(exitPrice, "Exit price");
  const volume = finitePositive(lots, "Lots");
  const pipValue = finitePositive(pipValuePerLot, "Pip value per lot");
  const pip = finitePositive(pipSize, "Pip size");
  const transactionCosts = Number(costs);
  if (!Number.isFinite(transactionCosts) || transactionCosts < 0) throw new RangeError("Transaction costs must be explicitly supplied and cannot be negative");
  const signedPips = (exit - entry) / pip * (direction === "BUY" ? 1 : -1);
  const grossPnl = signedPips * volume * pipValue;
  return { side: direction, pips: signedPips, grossPnl, transactionCosts, netPnl: grossPnl - transactionCosts };
}

export function calculateWilderAtr(bars, period = 14, pipSize = 0.0001) {
  if (!Array.isArray(bars) || !Number.isInteger(period) || period < 1 || bars.length < period + 1) {
    throw new RangeError("ATR requires at least period + 1 OHLC bars");
  }
  const ranges = [];
  for (let i = 1; i < bars.length; i++) {
    const previousClose = finitePositive(bars[i - 1].close, "Previous close");
    const high = finitePositive(bars[i].high, "High");
    const low = finitePositive(bars[i].low, "Low");
    if (high < low) throw new RangeError("High cannot be below low");
    ranges.push(Math.max(high - low, Math.abs(high - previousClose), Math.abs(low - previousClose)));
  }
  let atr = ranges.slice(0, period).reduce((sum, value) => sum + value, 0) / period;
  for (const tr of ranges.slice(period)) atr = ((period - 1) * atr + tr) / period;
  const pip = finitePositive(pipSize, "Pip size");
  return { period, atrPrice: atr, atrPips: atr / pip, trueRangeCount: ranges.length };
}

export function checkResearchStops({ dayStartEquity, currentEquity, peakEquity, activeBaskets = 0 }) {
  const start = finitePositive(dayStartEquity, "Day-start equity");
  const current = finitePositive(currentEquity, "Current equity");
  const peak = finitePositive(peakEquity, "Peak equity");
  const dailyLossPct = Math.max(0, (start - current) / start * 100);
  const drawdownPct = calculateDrawdownPct(peak, current);
  const count = Number(activeBaskets);
  const reasons = [];
  if (!Number.isInteger(count) || count < 0 || count > 1) reasons.push("Invalid active basket count.");
  if (count >= 1) reasons.push("One research basket is already active.");
  if (dailyLossPct >= LIMITS.maxDailyLossPct) reasons.push("Daily simulated loss limit reached.");
  if (drawdownPct >= LIMITS.maxDrawdownPct) reasons.push("Research drawdown stop reached.");
  return { status: reasons.length ? "BLOCKED" : "WITHIN_RESEARCH_LIMITS", dailyLossPct, drawdownPct, activeBaskets: count, reasons };
}
