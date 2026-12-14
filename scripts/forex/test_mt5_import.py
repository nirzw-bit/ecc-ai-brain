import csv
import importlib.util
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

MODULE = Path(__file__).with_name("mt5_import.py")
SPEC = importlib.util.spec_from_file_location("mt5_import", MODULE)
mt5 = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(mt5)
VERIFY_SPEC = importlib.util.spec_from_file_location('mt5_verify', Path(__file__).with_name('mt5_verify.py'))
verify = importlib.util.module_from_spec(VERIFY_SPEC)
VERIFY_SPEC.loader.exec_module(verify)

class Mt5ImportTests(unittest.TestCase):
    def write_export(self, path, rows):
        with path.open("w", newline="", encoding="utf-8") as f:
            writer = csv.writer(f)
            writer.writerow(["<DATE>", "<TIME>", "<OPEN>", "<HIGH>", "<LOW>", "<CLOSE>", "<TICKVOL>", "<VOL>", "<SPREAD>"])
            writer.writerows(rows)

    def test_imports_kampala_timestamps_as_utc_and_derives_timeframes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "mt5.csv"
            rows = []
            for minute in range(300):
                hour, minute_of_hour = divmod(minute, 60)
                rows.append(["2026.12.14", "%02d:%02d:00" % (3 + hour, minute_of_hour), "1.25000", "1.25100", "1.24900", "1.25050", "10", "0", "12"])
            self.write_export(source, rows)
            acquired = datetime(2026, 12, 14, 6, 0, tzinfo=timezone.utc)
            report = mt5.import_export(source, "Africa/Kampala", "Demo Broker", "Demo Server", root / "out", acquired)
            self.assertEqual(report["status"], "CANDIDATE")
            self.assertEqual(report["first_m1_utc"], "2026-12-14T00:00:00+00:00")
            self.assertEqual(report["m1_rows"], 300)
            self.assertEqual(report["derived_outputs"][0]["rows"], 5)
            self.assertEqual(report["derived_outputs"][1]["rows"], 1)
            self.assertIn("Bid-only", report["limitations"][0])

    def test_forming_last_minute_is_not_treated_as_completed(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "mt5.csv"
            self.write_export(source, [
                ["2026.12.14", "03:00:00", "1.25", "1.251", "1.249", "1.2505", "1", "0", "10"],
                ["2026.12.14", "03:01:00", "1.25", "1.251", "1.249", "1.2505", "1", "0", "10"]
            ])
            acquired = datetime(2026, 12, 14, 0, 1, 30, tzinfo=timezone.utc)
            report = mt5.import_export(source, "Africa/Kampala", "Demo Broker", "Demo Server", Path(tmp) / "out", acquired)
            self.assertEqual(report["freshness"]["forming_or_incomplete_m1_rows"], 1)
            self.assertEqual(report["freshness"]["latest_completed_m1_start_utc"], "2026-12-14T00:00:00+00:00")

    def test_stale_export_is_blocked(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "mt5.csv"
            self.write_export(source, [["2026.11.01", "12:00:00", "1.25", "1.251", "1.249", "1.2505", "1", "0", "10"]])
            acquired = datetime(2026, 12, 14, 6, 0, tzinfo=timezone.utc)
            report = mt5.import_export(source, "UTC", "Demo Broker", "Demo Server", Path(tmp) / "out", acquired)
            self.assertEqual(report["status"], "BLOCKED")
            self.assertEqual(report["freshness"]["status"], "FAIL")

    def test_rejects_out_of_order_timestamps(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "mt5.csv"
            self.write_export(source, [
                ["2026.12.14", "03:01:00", "1.25", "1.251", "1.249", "1.2505", "1", "0", "10"],
                ["2026.12.14", "03:00:00", "1.25", "1.251", "1.249", "1.2505", "1", "0", "10"]
            ])
            with self.assertRaisesRegex(ValueError, "strictly increasing"):
                mt5.read_mt5_bars(source, "Africa/Kampala")

    def test_independent_verifier_accepts_consistent_bid_candidate_but_blocks_backtest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "mt5.csv"
            rows = []
            for minute in range(3600):
                dt_hour, minute_of_hour = divmod(minute, 60)
                day = 14 + dt_hour // 24
                hour = 3 + dt_hour % 24
                if hour >= 24:
                    day += 1
                    hour -= 24
                price = 1.25000 + minute * 0.000001
                rows.append(["2026.12.%02d" % day, "%02d:%02d:00" % (hour, minute_of_hour),
                             "%.6f" % price, "%.6f" % (price + 0.00020),
                             "%.6f" % (price - 0.00020), "%.6f" % (price + 0.00005),
                             "10", "0", "12"])
            self.write_export(source, rows)
            acquired = datetime(2026, 12, 16, 13, 0, tzinfo=timezone.utc)
            out = root / "data" / "mt5"
            mt5.import_export(source, "Africa/Kampala", "Demo Broker", "Demo Server", out, acquired)
            result = verify.verify(out)
            self.assertEqual(result["technical_validation_status"], "PASS")
            self.assertEqual(result["backtest_status"], "BLOCKED_BID_ONLY_AND_BROKER_COSTS_UNVERIFIED")
            self.assertEqual(result["independent_reconciliation"]["H1"]["status"], "PASS")
            self.assertEqual(result["independent_reconciliation"]["H4"]["status"], "PASS")

    def test_independent_verifier_detects_tampered_h1_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "mt5.csv"
            rows = []
            for minute in range(3600):
                hour, minute_of_hour = divmod(minute, 60)
                day = 14 + hour // 24
                clock_hour = 3 + hour % 24
                if clock_hour >= 24:
                    day += 1
                    clock_hour -= 24
                price = 1.25000 + minute * 0.000001
                rows.append(["2026.12.%02d" % day, "%02d:%02d:00" % (clock_hour, minute_of_hour),
                             "%.6f" % price, "%.6f" % (price + 0.00020),
                             "%.6f" % (price - 0.00020), "%.6f" % (price + 0.00005),
                             "10", "0", "12"])
            self.write_export(source, rows)
            acquired = datetime(2026, 12, 16, 13, 0, tzinfo=timezone.utc)
            out = root / "data" / "mt5"
            mt5.import_export(source, "Africa/Kampala", "Demo Broker", "Demo Server", out, acquired)
            h1_path = out / "gbpusd-h1-bid.csv"
            with h1_path.open(newline="", encoding="utf-8") as f:
                published = list(csv.DictReader(f))
            published[0]["close"] = "1.25010"
            with h1_path.open("w", newline="", encoding="utf-8") as f:
                writer = csv.DictWriter(f, fieldnames=published[0].keys())
                writer.writeheader()
                writer.writerows(published)
            result = verify.verify(out)
            self.assertEqual(result["technical_validation_status"], "FAIL")
            self.assertEqual(result["hashes"]["H1"]["status"], "FAIL")
            self.assertEqual(result["independent_reconciliation"]["H1"]["status"], "FAIL")

    def test_fixed_utc_offset_requires_no_extra_timezone_package(self):
        zone = mt5.resolve_timezone("UTC+03:00")
        self.assertEqual(zone.utcoffset(None).total_seconds(), 10800)

    def test_rejects_ambiguous_dst_timestamp(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp) / "mt5.csv"
            self.write_export(source, [["2026.10.25", "01:30:00", "1.25", "1.251", "1.249", "1.2505", "1", "0", "10"]])
            with self.assertRaisesRegex(ValueError, "ambiguous local timestamp"):
                mt5.read_mt5_bars(source, "Europe/London")

if __name__ == "__main__":
    unittest.main()
