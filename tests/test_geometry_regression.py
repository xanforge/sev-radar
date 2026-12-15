"""Regression tests for the 2026-12-14 live wrong-side TP bug.

Posted alerts had TP/DOL on the wrong side of entry (abs() RR masked
it): EURUSD/GBPUSD/AUDUSD/NZDUSD sells with TP above entry, BOOM500
and USDCHF buys with TP below entry. These exact cases must now be
rejected at every layer: validate_geometry, signed_rr, find_dol,
scheduler (no proof/Telegram), tracker (void), stats (excluded).
"""
import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scanner"))

import scheduler  # noqa: E402
from sev_radar import (Candle, Signal, find_dol, signed_rr,  # noqa: E402
                       validate_geometry)
from stats import compute_stats  # noqa: E402
from tracker import evaluate_record, void_invalid_records  # noqa: E402

NOW = datetime(2026, 12, 14, 22, 38, tzinfo=timezone.utc).timestamp()

# (symbol, direction, entry, sl, tp) exactly as posted live.
WRONG = [
    ("EURUSD", "sell", 1.07502, 1.07555, 1.07901),
    ("GBPUSD", "sell", 1.28541, 1.28635, 1.29188),
    ("AUDUSD", "sell", 0.64611, 0.64654, 0.65591),
    ("NZDUSD", "sell", 0.535, 0.53521, 0.53611),
    ("BOOM500", "buy", 6585.663, 6577.44773, 6128.258),
    ("USDCHF", "buy", 0.86599, 0.86545, 0.8444),
]
VALID = [
    ("Volatility 100 (1s)", "sell", 2139.86, 2157.84804, 2076.02),
    ("CRASH300N", "buy", 2150.395, 2140.47295, 3177.025),
]


class TestValidateGeometry(unittest.TestCase):
    def test_exact_live_wrong_cases_rejected(self):
        for symbol, direction, entry, sl, tp in WRONG:
            ok, reason = validate_geometry(direction, entry, sl, tp)
            self.assertFalse(ok, symbol)
            self.assertIn("geometry invalid", reason)
            self.assertIsNone(signed_rr(direction, entry, sl, tp), symbol)

    def test_valid_cases_pass_with_signed_rr(self):
        for symbol, direction, entry, sl, tp in VALID:
            ok, _ = validate_geometry(direction, entry, sl, tp)
            self.assertTrue(ok, symbol)
            self.assertGreater(signed_rr(direction, entry, sl, tp), 0)

    def test_wrong_side_sl_also_rejected(self):
        self.assertFalse(validate_geometry("sell", 100, 99, 90)[0])
        self.assertFalse(validate_geometry("buy", 100, 101, 110)[0])
        self.assertFalse(validate_geometry("sell", 100, None, 90)[0])


def htf_with_swings():
    # D1-ish series with swing lows at 90/80 and highs at 110/120.
    prices = [100, 105, 110, 105, 100, 95, 90, 95, 100, 105, 110, 115,
              120, 115, 110, 105, 100, 95, 90, 85, 80, 85, 90, 95, 100]
    return [Candle(str(i), p, p + 1, p - 1, p, 0) for i, p in enumerate(prices)]


class TestFindDolCorrectSide(unittest.TestCase):
    def test_sell_entry_below_crt_range_uses_next_pool_below(self):
        # CRT range low (95) is above entry (92): absolute range side is
        # invalid; nearest untaken pool below entry/current (91) is 90-ish.
        dol, reasons = find_dol(htf_with_swings(), "sell",
                                crt_range=(95, 115), entry=92,
                                current_price=91)
        self.assertIsNotNone(dol)
        self.assertLess(dol, 91)

    def test_buy_entry_above_crt_range_uses_next_pool_above(self):
        dol, _ = find_dol(htf_with_swings(), "buy", crt_range=(85, 105),
                          entry=108, current_price=109)
        self.assertIsNotNone(dol)
        self.assertGreater(dol, 109)

    def test_no_valid_pool_returns_none(self):
        # Sell with price already below every pool: no-trade, not abs RR.
        dol, reasons = find_dol(htf_with_swings(), "sell",
                                crt_range=(95, 115), entry=79,
                                current_price=78)
        self.assertIsNone(dol)
        self.assertIn("no untaken liquidity pool", reasons[0])


class TestSchedulerDefense(unittest.TestCase):
    def test_invalid_geometry_never_alerts_or_proof_logs(self):
        bad = Signal("EURUSD", "D1→H4→M15", "sell", "storyline", "A", 90,
                     ["x"], entry=1.07502, stop_loss=1.07555,
                     take_profit=1.07901, rr=7.6, entry_model="SNRC1",
                     status="pending-retest")
        demo = {"htf": [Candle("a", 1, 1, 1, 1)], "mtf": [], "ltf": []}
        watch = [{"symbol": "frxEURUSD", "display": "EURUSD",
                  "source": "deriv", "chain": ["D1", "H4", "M15"],
                  "category": "forex", "tier": 1}]
        with tempfile.TemporaryDirectory() as td:
            with patch.object(scheduler, "scan", return_value=bad):
                summary = scheduler.run_once(
                    watch, f"{td}/state.json", f"{td}/proof.jsonl",
                    fetch_chain_fn=lambda e: demo,
                    fetch_latest_fn=lambda e, label="M15": [], now=NOW)
            self.assertEqual(summary["alerts"], [])
            self.assertEqual(summary["invalid_geometry"], ["EURUSD"])
            self.assertFalse(Path(td, "proof.jsonl").exists())
            state = json.loads(Path(td, "state.json").read_text())
            self.assertEqual(state["records"], [])


class TestTrackerVoidAndStats(unittest.TestCase):
    def _record(self, symbol, direction, entry, sl, tp):
        return {"id": symbol, "key": f"key-{symbol}", "watch": {},
                "signal": {"symbol": symbol, "direction": direction,
                           "entry": entry, "stop_loss": sl,
                           "take_profit": tp, "rr": 5.0, "grade": "A",
                           "entry_model": "SNRC1"},
                "status": "pending-retest", "created_at": NOW,
                "triggered_at": None, "outcome_at": None, "note": ""}

    def test_evaluate_voids_invalid_record(self):
        rec = self._record("EURUSD", "sell", 1.07502, 1.07555, 1.07901)
        self.assertEqual(evaluate_record(rec, [], now=NOW), "invalidated-bug")
        self.assertIn("Voided", rec["note"])

    def test_migration_voids_only_wrong_and_clears_dedupe(self):
        records = [self._record(*w) for w in WRONG] + \
                  [self._record(*v) for v in VALID]
        with tempfile.TemporaryDirectory() as td:
            state = Path(td, "state.json")
            state.write_text(json.dumps({
                "seen": {r["key"]: NOW for r in records},
                "records": records}))
            voided = void_invalid_records(state)
            self.assertEqual(len(voided), 6)
            after = json.loads(state.read_text())
            statuses = {r["signal"]["symbol"]: r["status"]
                        for r in after["records"]}
            for symbol, *_ in WRONG:
                self.assertEqual(statuses[symbol], "invalidated-bug")
            for symbol, *_ in VALID:
                self.assertEqual(statuses[symbol], "pending-retest")
            self.assertEqual(len(after["seen"]), 2)  # corrected can re-alert
            # Stats exclude voided from every rate.
            proof = Path(td, "proof.jsonl")
            proof.write_text("")
            stats = compute_stats(state, proof)
            self.assertEqual(stats["voided_invalid_bug"], 6)
            self.assertEqual(stats["overall"]["alerts"], 2)


class TestStaleNoAlert(unittest.TestCase):
    def test_weekend_stale_forex_does_not_alert(self):
        # Grade A demo setup but LTF last closed 50h ago (weekend):
        # scanned/reported, never alerted or proof-logged.
        from sev_radar import load_csv
        data = ROOT / "data"

        def aged(candles, secs, age_hours):
            n = len(candles)
            for i, c in enumerate(candles):
                epoch = NOW - age_hours * 3600 - (n - i) * secs
                c.time = datetime.fromtimestamp(
                    epoch, timezone.utc).isoformat()
            return candles

        demo = {"htf": aged(load_csv(data / "sample_htf_d1.csv"), 86400, 50),
                "mtf": aged(load_csv(data / "sample_mtf_h4.csv"), 14400, 50),
                "ltf": aged(load_csv(data / "sample_ltf_m15.csv"), 900, 50)}
        watch = [{"symbol": "frxEURUSD", "display": "EURUSD",
                  "source": "deriv", "chain": ["D1", "H4", "M15"],
                  "category": "forex", "tier": 1}]
        with tempfile.TemporaryDirectory() as td:
            summary = scheduler.run_once(
                watch, f"{td}/state.json", f"{td}/proof.jsonl",
                fetch_chain_fn=lambda e: demo,
                fetch_latest_fn=lambda e, label="M15": [], now=NOW)
            self.assertEqual(summary["alerts"], [])
            self.assertEqual(summary["stale"], ["EURUSD"])
            self.assertFalse(Path(td, "proof.jsonl").exists())


if __name__ == "__main__":
    unittest.main()
