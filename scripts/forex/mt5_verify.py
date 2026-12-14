#!/usr/bin/env python3
"""Independent M1 -> H1/H4 verification for MT5 GBPUSD bid-only candidates."""
import argparse
import csv
import hashlib
import json
import math
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

PIP_SIZE = 0.0001
PRICE_TOLERANCE = 0.000005
ATR_PERIOD = 14

def digest(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()

def read_rows(path, step, published=False):
    rows = []
    previous = None
    with Path(path).open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        required = {"timestamp", "open", "high", "low", "close"}
        if published:
            required.add("source_m1_count")
        if not reader.fieldnames or not required.issubset(set(reader.fieldnames)):
            raise ValueError("invalid CSV schema in " + str(path))
        for line, row in enumerate(reader, 2):
            ts = int(float(row["timestamp"]))
            if ts % step:
                raise ValueError("timestamp is not aligned to timeframe at line %d" % line)
            if previous is not None and ts <= previous:
                raise ValueError("duplicate or out-of-order timestamp at line %d" % line)
            previous = ts
            o, h, l, c = [float(row[k]) for k in ("open", "high", "low", "close")]
            if not all(math.isfinite(x) and x > 0 for x in (o, h, l, c)):
                raise ValueError("non-positive or non-finite OHLC at line %d" % line)
            if h < max(o, l, c) or l > min(o, h, c):
                raise ValueError("invalid OHLC relationship at line %d" % line)
            item = {"timestamp": ts, "open": o, "high": h, "low": l, "close": c}
            if published:
                item["source_m1_count"] = int(row["source_m1_count"])
                if item["source_m1_count"] <= 0:
                    raise ValueError("source_m1_count must be positive")
            rows.append(item)
    return rows

def independent_aggregate(m1, step, as_of):
    buckets = defaultdict(list)
    for row in m1:
        start = (row["timestamp"] // step) * step
        if start + step <= as_of:
            buckets[start].append(row)
    result = []
    for start in sorted(buckets):
        items = buckets[start]
        result.append({
            "timestamp": start,
            "open": items[0]["open"],
            "high": max(x["high"] for x in items),
            "low": min(x["low"] for x in items),
            "close": items[-1]["close"],
            "source_m1_count": len(items)
        })
    return result

def reconcile(expected, actual):
    expected_by_ts = {x["timestamp"]: x for x in expected}
    actual_by_ts = {x["timestamp"]: x for x in actual}
    missing = sorted(set(expected_by_ts) - set(actual_by_ts))
    extra = sorted(set(actual_by_ts) - set(expected_by_ts))
    mismatches = []
    for ts in sorted(set(expected_by_ts) & set(actual_by_ts)):
        a, e = actual_by_ts[ts], expected_by_ts[ts]
        bad = {}
        for key in ("open", "high", "low", "close"):
            if abs(a[key] - e[key]) > PRICE_TOLERANCE:
                bad[key] = {"expected": e[key], "actual": a[key]}
        if a["source_m1_count"] != e["source_m1_count"]:
            bad["source_m1_count"] = {"expected": e["source_m1_count"], "actual": a["source_m1_count"]}
        if bad:
            mismatches.append({"timestamp": ts, "fields": bad})
    errors = []
    if missing: errors.append("missing %d reconstructed candles" % len(missing))
    if extra: errors.append("found %d unexplained published candles" % len(extra))
    if mismatches: errors.append("%d OHLC/count mismatches" % len(mismatches))
    return {
        "status": "PASS" if not errors else "FAIL",
        "expected_candles": len(expected),
        "actual_candles": len(actual),
        "missing": len(missing),
        "extra": len(extra),
        "mismatches": len(mismatches),
        "examples": mismatches[:10],
        "errors": errors
    }

def wilder_atr(rows, period=ATR_PERIOD):
    if len(rows) < period + 1:
        return None
    ranges = []
    for previous, current in zip(rows, rows[1:]):
        ranges.append(max(current["high"] - current["low"],
                          abs(current["high"] - previous["close"]),
                          abs(current["low"] - previous["close"])))
    value = sum(ranges[:period]) / period
    for item in ranges[period:]:
        value = ((period - 1) * value + item) / period
    return value

def weighted_atr(rows, period=ATR_PERIOD):
    if len(rows) < period + 1:
        return None
    ranges = []
    for previous, current in zip(rows, rows[1:]):
        ranges.append(max(current["high"] - current["low"],
                          abs(current["high"] - previous["close"]),
                          abs(current["low"] - previous["close"])))
    q = (period - 1) / period
    value = sum(ranges[:period]) / period
    tail = ranges[period:]
    return value * q ** len(tail) + sum((1 / period) * q ** (len(tail) - 1 - i) * x for i, x in enumerate(tail))

def verify(input_dir="data/mt5"):
    root = Path(input_dir)
    metadata_path = root / "mt5-import-report.json"
    if not metadata_path.exists():
        raise ValueError("MT5 import report is missing")
    metadata = json.loads(metadata_path.read_text(encoding="utf-8"))
    if metadata.get("instrument") != "GBPUSD" or metadata.get("source_price_side") != "bid":
        raise ValueError("candidate metadata does not identify GBPUSD bid data")
    if not metadata.get("broker_label") or not metadata.get("server_label") or not metadata.get("source_timezone"):
        raise ValueError("broker, server and timezone provenance must be populated")
    acquired = datetime.fromisoformat(metadata["acquired_at_utc"].replace("Z", "+00:00"))
    if acquired.tzinfo is None:
        raise ValueError("acquisition timestamp must include timezone")
    as_of = acquired.astimezone(timezone.utc).timestamp()
    raw_path = root / "gbpusd-m1-bid.csv"
    h1_path = root / "gbpusd-h1-bid.csv"
    h4_path = root / "gbpusd-h4-bid.csv"
    hash_results = {}
    for label, path, expected in (
        ("M1", raw_path, metadata.get("raw_canonical", {}).get("sha256")),
        ("H1", h1_path, next((x["sha256"] for x in metadata.get("derived_outputs", []) if x.get("timeframe") == "H1"), None)),
        ("H4", h4_path, next((x["sha256"] for x in metadata.get("derived_outputs", []) if x.get("timeframe") == "H4"), None))
    ):
        actual = digest(path) if path.exists() else None
        hash_results[label] = {"expected": expected, "actual": actual, "status": "PASS" if expected and actual == expected else "FAIL"}
    m1 = read_rows(raw_path, 60, False)
    results = {}
    atr = {}
    for label, step, path in (("H1", 3600, h1_path), ("H4", 14400, h4_path)):
        expected = independent_aggregate(m1, step, as_of)
        actual = read_rows(path, step, True)
        results[label] = reconcile(expected, actual)
        recursive = wilder_atr(actual)
        weighted = weighted_atr(actual)
        matches = recursive is not None and weighted is not None and abs(recursive - weighted) <= 1e-12
        atr[label] = {
            "status": "PASS" if matches else ("NOT_ENOUGH_CANDLES" if recursive is None else "FAIL"),
            "wilder_atr_price": recursive,
            "wilder_atr_pips": recursive / PIP_SIZE if recursive is not None else None,
            "independent_weighted_check": "PASS" if matches else "FAIL"
        }
    hashes_pass = all(x["status"] == "PASS" for x in hash_results.values())
    reconcile_pass = all(x["status"] == "PASS" for x in results.values())
    atr_pass = all(x["status"] == "PASS" for x in atr.values())
    freshness_pass = metadata.get("freshness", {}).get("status") == "PASS"
    technical = hashes_pass and reconcile_pass and atr_pass and freshness_pass
    report = {
        "schema_version": "1.0",
        "instrument": "GBPUSD",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "technical_validation_status": "PASS" if technical else "FAIL",
        "backtest_status": "BLOCKED_BID_ONLY_AND_BROKER_COSTS_UNVERIFIED",
        "source_provenance": {
            "provider": metadata.get("provider"),
            "broker_label": metadata.get("broker_label"),
            "server_label": metadata.get("server_label"),
            "timezone": metadata.get("source_timezone"),
            "price_side": "bid",
            "ask_history": "NOT_PROVIDED"
        },
        "hashes": hash_results,
        "independent_reconciliation": results,
        "atr14": atr,
        "freshness": metadata.get("freshness"),
        "gap_review": {
            "status": "REVIEW_REQUIRED" if metadata.get("gap_count", 0) else "NO_GAPS_DETECTED",
            "gap_count": metadata.get("gap_count", 0),
            "examples": metadata.get("gap_examples", [])
        },
        "notes": [
            "Technical validation does not establish broker execution costs or strategy profitability.",
            "Bid-only data is not converted into ask prices.",
            "Backtesting remains blocked until the project's separate acceptance and cost-model gates pass."
        ]
    }
    (root / "mt5-verification-report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input-dir", default="data/mt5")
    args = parser.parse_args()
    try:
        report = verify(args.input_dir)
        print(json.dumps(report, indent=2))
        return 0 if report["technical_validation_status"] == "PASS" else 2
    except Exception as exc:
        print(json.dumps({"technical_validation_status": "FAIL", "error": str(exc)}, indent=2), file=sys.stderr)
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
