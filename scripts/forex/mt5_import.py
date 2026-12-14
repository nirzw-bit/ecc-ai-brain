#!/usr/bin/env python3
"""Normalize an MT5 desktop M1 Bars CSV into a UTC GBPUSD research candidate.

Standard-library only. This does not connect to MT5 or create ask prices.
"""
import argparse
import csv
import hashlib
import json
import math
import sys
from collections import defaultdict
from datetime import datetime, timezone, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

PIP_SIZE = 0.0001
CLOCK_SKEW_SECONDS = 300
WEEKDAY_MAX_AGE = 36 * 3600
WEEKEND_MAX_AGE = 72 * 3600

def sha256(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()

def normalize_header(value):
    return str(value or "").replace("\ufeff", "").strip().strip("<>").strip().upper().replace(" ", "_")

def parse_date(value):
    value = str(value).strip()
    for fmt in ("%Y.%m.%d", "%Y-%m-%d", "%d.%m.%Y", "%d/%m/%Y"):
        try:
            return datetime.strptime(value, fmt).date()
        except ValueError:
            pass
    raise ValueError("unsupported MT5 date format: " + value)

def parse_time(value):
    value = str(value).strip()
    for fmt in ("%H:%M:%S", "%H:%M"):
        try:
            return datetime.strptime(value, fmt).time()
        except ValueError:
            pass
    raise ValueError("unsupported MT5 time format: " + value)

def localize(naive, zone):
    first = naive.replace(tzinfo=zone, fold=0)
    second = naive.replace(tzinfo=zone, fold=1)
    if first.utcoffset() != second.utcoffset():
        raise ValueError("ambiguous local timestamp at daylight-saving transition; resolve timezone/fold before import")
    roundtrip = first.astimezone(timezone.utc).astimezone(zone).replace(tzinfo=None)
    if roundtrip != naive:
        raise ValueError("nonexistent local timestamp at daylight-saving transition")
    return first.astimezone(timezone.utc)

def parse_timestamp(row, zone):
    if row.get("DATE") is not None and row.get("TIME") is not None:
        naive = datetime.combine(parse_date(row["DATE"]), parse_time(row["TIME"]))
        return localize(naive, zone)
    raw = row.get("DATETIME") or row.get("TIMESTAMP")
    if not raw:
        raise ValueError("MT5 CSV requires DATE+TIME or DATETIME/TIMESTAMP columns")
    parsed = datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        return localize(parsed, zone)
    return parsed.astimezone(timezone.utc)

def resolve_timezone(timezone_name):
    name = timezone_name.strip().upper()
    if name in ("UTC", "GMT", "Z"):
        return timezone.utc
    if name.startswith("UTC+") or name.startswith("UTC-"):
        sign = 1 if name[3] == "+" else -1
        parts = name[4:].split(":")
        if len(parts) == 1 and len(parts[0]) == 4:
            hours, minutes = int(parts[0][:2]), int(parts[0][2:])
        elif len(parts) == 2:
            hours, minutes = int(parts[0]), int(parts[1])
        else:
            raise ValueError("fixed offset must use UTC+HH:MM or UTC-HH:MM")
        if hours > 14 or minutes > 59 or (hours == 14 and minutes != 0):
            raise ValueError("fixed UTC offset is outside the supported range")
        return timezone(sign * timedelta(hours=hours, minutes=minutes))
    try:
        return ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError as exc:
        raise ValueError("unknown IANA timezone or unsupported fixed offset: " + timezone_name) from exc

def read_mt5_bars(source, timezone_name):
    zone = resolve_timezone(timezone_name)
    source = Path(source)
    with source.open("r", encoding="utf-8-sig", newline="") as f:
        sample = f.read(8192)
        f.seek(0)
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
        except csv.Error:
            dialect = csv.excel
        reader = csv.DictReader(f, dialect=dialect)
        if not reader.fieldnames:
            raise ValueError("CSV header is missing")
        reader.fieldnames = [normalize_header(x) for x in reader.fieldnames]
        required = {"OPEN", "HIGH", "LOW", "CLOSE"}
        if not required.issubset(set(reader.fieldnames)):
            raise ValueError("CSV must contain OPEN,HIGH,LOW,CLOSE columns; found " + repr(reader.fieldnames))
        if not ({"DATE", "TIME"}.issubset(set(reader.fieldnames)) or {"DATETIME"}.issubset(set(reader.fieldnames)) or {"TIMESTAMP"}.issubset(set(reader.fieldnames))):
            raise ValueError("CSV must contain DATE and TIME, DATETIME, or TIMESTAMP columns")
        rows, errors = [], []
        previous = None
        for line, raw in enumerate(reader, 2):
            row = {normalize_header(k): (v.strip() if isinstance(v, str) else v) for k, v in raw.items()}
            try:
                dt = parse_timestamp(row, zone)
                ts = int(dt.timestamp())
                if ts % 60:
                    raise ValueError("M1 candle timestamp is not aligned to a minute boundary")
                if previous is not None and ts <= previous:
                    raise ValueError("timestamps must be strictly increasing with no duplicates")
                values = {k: float(row[k]) for k in ("OPEN", "HIGH", "LOW", "CLOSE")}
                if not all(math.isfinite(v) and v > 0 for v in values.values()):
                    raise ValueError("OHLC values must be positive finite numbers")
                if values["HIGH"] < max(values.values()) or values["LOW"] > min(values.values()):
                    raise ValueError("invalid OHLC relationship")
                extra = {}
                for src, dst in (("TICKVOL", "tick_volume"), ("VOLUME", "volume"), ("VOL", "volume"), ("SPREAD", "spread_points")):
                    if row.get(src) not in (None, "") and dst not in extra:
                        extra[dst] = row[src]
                rows.append({"timestamp": ts, **{k.lower(): v for k, v in values.items()}, **extra})
                previous = ts
            except Exception as exc:
                errors.append({"line": line, "error": str(exc)})
                if len(errors) >= 25:
                    break
    if errors:
        raise ValueError("MT5 CSV validation failed: " + json.dumps(errors[:10]))
    if not rows:
        raise ValueError("MT5 CSV contains no M1 rows")
    return rows

def freshness_status(rows, acquired_at):
    now = acquired_at.astimezone(timezone.utc)
    as_of = now.timestamp()
    completed = [row for row in rows if row["timestamp"] + 60 <= as_of]
    future = [row for row in rows if row["timestamp"] > as_of + CLOCK_SKEW_SECONDS]
    errors = []
    if not completed:
        errors.append("no completed M1 candle exists at acquisition time")
        latest = None
        age = None
    else:
        latest = completed[-1]
        latest_end = datetime.fromtimestamp(latest["timestamp"] + 60, timezone.utc)
        age = (now - latest_end).total_seconds()
        limit = WEEKEND_MAX_AGE if now.weekday() >= 5 else WEEKDAY_MAX_AGE
        if age > limit:
            errors.append("latest completed M1 candle is stale: %.2f hours exceeds %.2f hours" % (age / 3600, limit / 3600))
    if future:
        errors.append("source contains M1 timestamps more than five minutes in the future")
    limit = WEEKEND_MAX_AGE if now.weekday() >= 5 else WEEKDAY_MAX_AGE
    return {
        "status": "PASS" if not errors else "FAIL",
        "latest_completed_m1_start_utc": datetime.fromtimestamp(latest["timestamp"], timezone.utc).isoformat() if latest else None,
        "age_hours": round(max(0, age) / 3600, 3) if age is not None else None,
        "max_age_hours": limit / 3600,
        "forming_or_incomplete_m1_rows": len(rows) - len(completed),
        "future_rows": len(future),
        "errors": errors
    }

def aggregate(rows, step, as_of):
    groups = {}
    for row in rows:
        bucket = (row["timestamp"] // step) * step
        if bucket + step > as_of:
            continue
        if bucket not in groups:
            groups[bucket] = {"timestamp": bucket, "open": row["open"], "high": row["high"], "low": row["low"], "close": row["close"], "source_m1_count": 1}
        else:
            item = groups[bucket]
            item["high"] = max(item["high"], row["high"])
            item["low"] = min(item["low"], row["low"])
            item["close"] = row["close"]
            item["source_m1_count"] += 1
    return [groups[k] for k in sorted(groups)]

def write_csv(path, rows, fields):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fields)
        writer.writeheader()
        writer.writerows(rows)
    return path

def import_export(source, timezone_name, broker, server, output_dir="data/mt5", acquired_at=None):
    acquired_at = acquired_at or datetime.now(timezone.utc)
    if acquired_at.tzinfo is None:
        raise ValueError("acquisition time must be timezone-aware")
    rows = read_mt5_bars(source, timezone_name)
    freshness = freshness_status(rows, acquired_at)
    gaps = []
    for left, right in zip(rows, rows[1:]):
        delta = right["timestamp"] - left["timestamp"]
        if delta != 60:
            gaps.append({"from_utc": datetime.fromtimestamp(left["timestamp"], timezone.utc).isoformat(), "to_utc": datetime.fromtimestamp(right["timestamp"], timezone.utc).isoformat(), "elapsed_seconds": delta, "missing_minute_slots": max(0, delta // 60 - 1)})
    out = Path(output_dir)
    raw_path = write_csv(out / "gbpusd-m1-bid.csv", rows, list(dict.fromkeys(k for row in rows for k in row.keys())))
    as_of = acquired_at.timestamp()
    h1 = aggregate(rows, 3600, as_of)
    h4 = aggregate(rows, 14400, as_of)
    h1_path = write_csv(out / "gbpusd-h1-bid.csv", h1, ["timestamp", "open", "high", "low", "close", "source_m1_count"])
    h4_path = write_csv(out / "gbpusd-h4-bid.csv", h4, ["timestamp", "open", "high", "low", "close", "source_m1_count"])
    report = {
        "schema_version": "1.0",
        "status": "CANDIDATE" if freshness["status"] == "PASS" else "BLOCKED",
        "instrument": "GBPUSD",
        "provider": "MT5 desktop export",
        "broker_label": broker,
        "server_label": server,
        "source_timezone": timezone_name,
        "source_price_side": "bid",
        "source_timeframe": "M1",
        "acquired_at_utc": acquired_at.astimezone(timezone.utc).isoformat(),
        "source_file": str(Path(source)),
        "source_sha256": sha256(source),
        "m1_rows": len(rows),
        "first_m1_utc": datetime.fromtimestamp(rows[0]["timestamp"], timezone.utc).isoformat(),
        "last_m1_utc": datetime.fromtimestamp(rows[-1]["timestamp"], timezone.utc).isoformat(),
        "freshness": freshness,
        "gap_count": len(gaps),
        "gap_examples": gaps[:20],
        "derived_outputs": [
            {"path": str(h1_path), "timeframe": "H1", "rows": len(h1), "sha256": sha256(h1_path)},
            {"path": str(h4_path), "timeframe": "H4", "rows": len(h4), "sha256": sha256(h4_path)}
        ],
        "raw_canonical": {"path": str(raw_path), "sha256": sha256(raw_path)},
        "limitations": [
            "Bid-only M1 bars; no ask prices synthesized.",
            "CANDIDATE is not historical acceptance. Independent aggregation, gap review, ATR reproduction and all project acceptance gates remain required.",
            "Broker labels and timezone are supplied by the operator and must be verified against the MT5 terminal."
        ]
    }
    report_path = out / "mt5-import-report.json"
    report_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Original MT5 M1 Bars CSV export")
    parser.add_argument("--timezone", required=True, help="Verified broker-server IANA timezone, e.g. Europe/Athens")
    parser.add_argument("--broker", required=True, help="Broker label displayed by MT5")
    parser.add_argument("--server", required=True, help="Server label displayed by MT5")
    parser.add_argument("--output-dir", default="data/mt5")
    args = parser.parse_args()
    try:
        report = import_export(args.input, args.timezone, args.broker, args.server, args.output_dir)
        print(json.dumps(report, indent=2))
        return 0 if report["status"] == "CANDIDATE" else 2
    except Exception as exc:
        print(json.dumps({"status": "FAIL", "error": str(exc)}, indent=2), file=sys.stderr)
        return 1

if __name__ == "__main__":
    raise SystemExit(main())
