import {
  calculatePositionSize, calculateAtrSpacing, calculateBasketExposure,
  validateStrategyConfig, calculateTradePnl, calculateWilderAtr, LIMITS
} from "./research-core.js";

const $ = id => document.getElementById(id);
const num = id => Number($(id).value);
const show = (id, html, kind = "") => {
  $(id).innerHTML = html;
  $(id).className = "result " + kind;
};
const fmt = n => Number(n).toLocaleString(undefined, { maximumFractionDigits: 6 });

$("calcRisk").addEventListener("click", () => {
  try {
    const r = calculatePositionSize({
      equity: num("equity"), riskPct: num("risk"),
      stopPips: num("stop"), pipValuePerLot: num("pipvalue")
    });
    show("riskResult", "<strong>Calculated theoretical size:</strong> " + fmt(r.lots) +
      " lots<br>Risk budget: " + fmt(r.riskAmount) +
      " account-currency units<br>Modeled loss at stated stop: " + fmt(r.modeledLoss) +
      "<br><span class=\"small\">Excludes spread, commission, swap, slippage and gaps. Verify pip value and broker contract specifications.</span>", "good");
  } catch (e) { show("riskResult", e.message, "danger"); }
});

$("clearRisk").addEventListener("click", () => {
  ["equity", "pipvalue"].forEach(id => $(id).value = "");
  $("riskResult").textContent = "Enter verified inputs to calculate. No default lot size is assumed.";
});

$("calcAtr").addEventListener("click", () => {
  try {
    const r = calculateAtrSpacing(num("atr"), num("multiplier"));
    show("atrResult", "Spacing: <strong>" + fmt(r.spacingPips) + " pips</strong> (" +
      r.multiplier + " × " + fmt(r.atrPips) +
      " pips ATR).<br><span class=\"small\">This is a spacing calculation, not an entry signal.</span>", "good");
  } catch (e) { show("atrResult", e.message, "danger"); }
});

$("checkStrategy").addEventListener("click", () => {
  const strategy = $("strategy").value;
  const r = validateStrategyConfig({
    strategy, entries: num("count"), levels: num("count"), lots: num("lots"),
    riskPct: num("basketRisk"), rangingFilterVerified: $("rangeVerified").checked,
    activeBaskets: $("activeBaskets").value === "" ? NaN : num("activeBaskets"),
    dailyLossPct: $("dailyLossPct").value === "" ? NaN : num("dailyLossPct"),
    drawdownPct: $("drawdownPct").value === "" ? NaN : num("drawdownPct")
  });
  const title = r.status === "BLOCKED" ? "BLOCKED" : "CONFIGURATION VALID ONLY";
  show("strategyResult", "<strong>" + title + "</strong><br>" +
    (r.errors.length ? r.errors.map(x => "• " + x).join("<br>") :
      "Limits are satisfied. This does not authorize execution, prove market suitability or enable backtesting."),
    r.errors.length ? "danger" : "good");
});

$("calcBasket").addEventListener("click", () => {
  try {
    const r = calculateBasketExposure({
      entries: num("basketEntries"), lotsPerEntry: num("basketLots"),
      stopPips: num("basketStop"), pipValuePerLot: num("basketPip")
    });
    show("basketResult", "Total hypothetical volume: <strong>" + fmt(r.totalLots) +
      " lots</strong><br>Modeled gross stop exposure: " + fmt(r.modeledLoss) +
      " account-currency units.<br><span class=\"small\">Before transaction costs and execution effects. Not an account risk guarantee.</span>", "good");
  } catch (e) { show("basketResult", e.message, "danger"); }
});

$("calcPnl").addEventListener("click", () => {
  try {
    const r = calculateTradePnl({
      side: $("pnlSide").value, entryPrice: num("pnlEntry"), exitPrice: num("pnlExit"),
      lots: num("pnlLots"), pipValuePerLot: num("pnlPipValue"),
      costs: $("pnlCosts").value === "" ? NaN : num("pnlCosts")
    });
    show("pnlResult", "Move: <strong>" + fmt(r.pips) + " pips</strong><br>Gross P/L: " +
      fmt(r.grossPnl) + "<br>Explicit costs: " + fmt(r.transactionCosts) +
      "<br>Net hypothetical P/L: <strong>" + fmt(r.netPnl) + "</strong>", "good");
  } catch (e) { show("pnlResult", e.message, "danger"); }
});

$("calcFileAtr").addEventListener("click", async () => {
  try {
    const file = $("atrFile").files[0];
    if (!file) throw new Error("Select an OHLC CSV file first.");
    const raw = await file.text();
    const lines = raw.trim().split(/\r?\n/);
    if (lines.length < 3) throw new Error("CSV contains too few rows.");
    const delimiter = lines[0].includes("\t") ? "\t" : ",";
    const header = lines[0].split(delimiter).map(x => x.replace(/[<>\ufeff]/g, "").trim().toLowerCase());
    const hi = header.indexOf("high"), lo = header.indexOf("low"), cl = header.indexOf("close");
    if (hi < 0 || lo < 0 || cl < 0) throw new Error("CSV needs high, low and close columns.");
    const bars = lines.slice(1).filter(Boolean).map(line => {
      const cells = line.split(delimiter);
      return { high: Number(cells[hi]), low: Number(cells[lo]), close: Number(cells[cl]) };
    });
    const r = calculateWilderAtr(bars, 14);
    show("fileAtrResult", "Wilder ATR(14): <strong>" + fmt(r.atrPips) +
      " pips</strong> (" + fmt(r.atrPrice) + " price units), from " +
      r.trueRangeCount + " true ranges.<br><span class=\"small\">Calculation only. Data acceptance remains a separate gate.</span>", "good");
  } catch (e) { show("fileAtrResult", e.message, "danger"); }
});

$("export").addEventListener("click", () => {
  const data = {
    product: "ECC Forex AI ORBIT Research Console", schemaVersion: 1,
    createdAt: new Date().toISOString(), instrument: "GBPUSD",
    executionAuthority: "NONE", budget: "$0",
    parameters: {
      equity: $("equity").value || null, riskPct: $("risk").value,
      stopPips: $("stop").value, pipValuePerLot: $("pipvalue").value || null,
      atrPips: $("atr").value || null, atrMultiplier: $("multiplier").value,
      strategy: $("strategy").value, entriesOrLevels: $("count").value,
      lotsPerEntry: $("lots").value || null, basketRiskPct: $("basketRisk").value,
      activeBaskets: $("activeBaskets").value || null, dailyLossPct: $("dailyLossPct").value || null,
      drawdownPct: $("drawdownPct").value || null, rangingFilterVerified: $("rangeVerified").checked
    },
    guardrails: LIMITS,
    dataGates: {
      historicalAcceptance: "BLOCKED", brokerCosts: "BLOCKED",
      mt5Alignment: "NOT_COMPARABLE", backtesting: "DISABLED",
      execution: "NOT_IMPLEMENTED"
    }
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "ecc-orbit-research-config.json"; a.click();
  URL.revokeObjectURL(url);
  $("exportStatus").textContent = "Configuration JSON export requested by your browser.";
});

$("print").addEventListener("click", () => window.print());
