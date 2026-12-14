import { describe, expect, it } from "vitest";
import {
  calculateRiskBudget, calculatePositionSize, calculateAtrSpacing,
  calculateBasketExposure, weightedAverageEntry, validateStrategyConfig,
  calculateDrawdownPct, summarizeTrades, calculatePipsDifference,
  calculateTradePnl, calculateWilderAtr, checkResearchStops
} from "../scripts/forex/research-core.js";

describe("ECC Forex research mathematics", () => {
  it("caps basket risk at 0.5 percent", () => {
    expect(calculateRiskBudget(10000, 0.5).riskAmount).toBe(50);
    expect(() => calculateRiskBudget(10000, 0.51)).toThrow(/0.5%/);
  });

  it("sizes position only from explicit pip-value input", () => {
    const result = calculatePositionSize({
      equity: 10000, riskPct: 0.5, stopPips: 25, pipValuePerLot: 10
    });
    expect(result.lots).toBeCloseTo(0.2);
    expect(result.modeledLoss).toBeCloseTo(50);
  });

  it("rejects missing or invalid pip-value inputs", () => {
    expect(() => calculatePositionSize({
      equity: 10000, riskPct: 0.5, stopPips: 25, pipValuePerLot: 0
    })).toThrow(/Pip value/);
  });

  it.each([[0.5, 5], [0.75, 7.5], [1, 10]])(
    "calculates ATR spacing at multiplier %s",
    (multiplier, expected) => {
      expect(calculateAtrSpacing(10, multiplier).spacingPips).toBeCloseTo(expected);
    }
  );

  it("caps a basket at three equal-size entries", () => {
    const exposure = calculateBasketExposure({
      entries: 3, lotsPerEntry: 0.1, stopPips: 20, pipValuePerLot: 10
    });
    expect(exposure.entries).toBe(3);
    expect(exposure.totalLots).toBeCloseTo(0.3);
    expect(exposure.modeledLoss).toBeCloseTo(60);
    expect(() => calculateBasketExposure({
      entries: 4, lotsPerEntry: 0.1, stopPips: 20, pipValuePerLot: 10
    })).toThrow(/1–3/);
  });

  it("computes volume-weighted average entry", () => {
    expect(weightedAverageEntry([
      { price: 1.25, lots: 0.1 }, { price: 1.26, lots: 0.2 }
    ])).toBeCloseTo(1.2566666667);
  });

  it("blocks grid unless ranging filter is verified", () => {
    expect(validateStrategyConfig({
      strategy: "grid", levels: 3, lots: 0.1, riskPct: 0.5
    }).status).toBe("BLOCKED");
    expect(validateStrategyConfig({
      strategy: "grid", levels: 3, lots: 0.1, riskPct: 0.5, rangingFilterVerified: true
    }).status).toBe("CONFIG_VALID_ONLY");
  });

  it("blocks DCA over three entries and basket risk over cap", () => {
    expect(validateStrategyConfig({
      strategy: "dca", entries: 4, lots: 0.1, riskPct: 0.5
    }).status).toBe("BLOCKED");
    expect(validateStrategyConfig({
      strategy: "dca", entries: 3, lots: 0.1, riskPct: 0.6
    }).status).toBe("BLOCKED");
  });

  it("calculates percentage drawdown from peak equity", () => {
    expect(calculateDrawdownPct(10000, 9500)).toBeCloseTo(5);
  });

  it("blocks a second basket and enforces daily loss and drawdown stops", () => {
    expect(validateStrategyConfig({
      strategy: "dca", entries: 1, lots: 0.1, riskPct: 0.5, activeBaskets: 1
    }).status).toBe("BLOCKED");
    expect(validateStrategyConfig({
      strategy: "dca", entries: 1, lots: 0.1, riskPct: 0.5, dailyLossPct: 1
    }).status).toBe("BLOCKED");
    expect(validateStrategyConfig({
      strategy: "dca", entries: 1, lots: 0.1, riskPct: 0.5, drawdownPct: 5
    }).status).toBe("BLOCKED");
    expect(checkResearchStops({
      dayStartEquity: 10000, currentEquity: 9900, peakEquity: 10000, activeBaskets: 0
    }).status).toBe("BLOCKED");
  });

  it("calculates signed GBPUSD pip movement and cost-aware hypothetical PnL", () => {
    expect(calculatePipsDifference(1.25, 1.252)).toBeCloseTo(20);
    const buy = calculateTradePnl({
      side: "BUY", entryPrice: 1.25, exitPrice: 1.252, lots: 0.1,
      pipValuePerLot: 10, costs: 2
    });
    expect(buy.pips).toBeCloseTo(20);
    expect(buy.grossPnl).toBeCloseTo(20);
    expect(buy.netPnl).toBeCloseTo(18);
    const sell = calculateTradePnl({
      side: "SELL", entryPrice: 1.252, exitPrice: 1.25, lots: 0.1,
      pipValuePerLot: 10, costs: 2
    });
    expect(sell.netPnl).toBeCloseTo(18);
    expect(() => calculateTradePnl({
      side: "BUY", entryPrice: 1.25, exitPrice: 1.252, lots: 0.1, pipValuePerLot: 10
    })).toThrow(/explicitly supplied/);
  });

  it("calculates Wilder ATR(14) from OHLC bars", () => {
    const bars = Array.from({ length: 15 }, () => ({
      high: 1.001, low: 0.999, close: 1.000
    }));
    const result = calculateWilderAtr(bars, 14);
    expect(result.atrPrice).toBeCloseTo(0.002);
    expect(result.atrPips).toBeCloseTo(20);
    expect(result.trueRangeCount).toBe(14);
    expect(() => calculateWilderAtr(bars.slice(0, 10), 14)).toThrow(/period/);
  });

  it("summarizes closed research trades", () => {
    const result = summarizeTrades([100, -50, 25, -25]);
    expect(result.netPnl).toBe(50);
    expect(result.winRatePct).toBe(50);
    expect(result.expectancy).toBe(12.5);
    expect(result.profitFactor).toBeCloseTo(125 / 75);
    expect(result.maxDrawdownAbsolute).toBe(50);
  });
});
