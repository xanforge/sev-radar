import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scanner"))

from feeds import parse_binance_klines, parse_deriv_candles  # noqa: E402
from scheduler import run_once  # noqa: E402
from sev_radar import Candle, load_csv  # noqa: E402
from tracker import StateStore, dedupe_key, evaluate_record  # noqa: E402

DATA = Path(__file__).resolve().parents[1] / "data"
NOW = datetime(2026, 12, 15, 12, 0, tzinfo=timezone.utc).timestamp()


def candle(epoch, o, h, l, c):
    return Candle(datetime.fromtimestamp(epoch, timezone.utc).isoformat(),
                  o, h, l, c, 0)


class TestFeedParsing(unittest.TestCase):
    def test_binance_klines(self):
        raw = [[1797033600000, "100", "110", "90", "105", "12.5", 1797119999999]]
        candles = parse_binance_klines(raw)
        self.assertEqual(len(candles), 1)
        self.assertEqual(candles[0].close, 105)
        self.assertEqual(candles[0].volume, 12.5)

    def test_deriv_candles(self):
        msg = {"candles": [{"epoch": 1797033600, "open": 100, "high": 110,
                            "low": 90, "close": 105}]}
        candles = parse_deriv_candles(msg)
        self.assertEqual(candles[0].high, 110)
        self.assertEqual(candles[0].volume, 0)

    def test_deriv_error_raises(self):
        with self.assertRaises(Exception):
            parse_deriv_candles({"error": {"message": "bad symbol"}})


def sell_record(created=NOW):
    return {
        "id": "x", "key": "k", "watch": {"symbol": "R_100", "source": "deriv"},
        "signal": {"symbol": "R_100", "direction": "sell", "entry_model": "QM",
                   "entry": 100.0, "stop_loss": 102.0, "take_profit": 90.0,
                   "rr": 5.0, "grade": "A"},
        "status": "pending-retest", "created_at": created,
        "triggered_at": None, "outcome_at": None, "note": "",
    }


class TestOutcomes(unittest.TestCase):
    def test_pending_then_trigger_then_tp(self):
        rec = sell_record()
        candles = [candle(NOW + 900, 98, 99, 97, 98),      # no touch
                   candle(NOW + 1800, 99, 100.5, 98, 99),  # triggers entry
                   candle(NOW + 2700, 95, 96, 89, 91)]     # DOL hit
        self.assertEqual(evaluate_record(rec, candles, now=NOW + 3600), "tp-hit")
        self.assertIsNotNone(rec["triggered_at"])

    def test_sl_first_when_both_touched(self):
        rec = sell_record()
        candles = [candle(NOW + 900, 100, 103, 89, 95)]
        self.assertEqual(evaluate_record(rec, candles, now=NOW + 3600), "sl-hit")
        self.assertIn("conservative", rec["note"])

    def test_expires_without_retest(self):
        rec = sell_record()
        candles = [candle(NOW + 900, 90, 91, 85, 88)]
        later = NOW + 73 * 3600
        self.assertEqual(evaluate_record(rec, candles, now=later), "expired")

    def test_candles_before_alert_ignored(self):
        rec = sell_record()
        old = [candle(NOW - 7200, 100, 105, 80, 90)]
        self.assertIsNone(evaluate_record(rec, old, now=NOW + 600))
        self.assertEqual(rec["status"], "pending-retest")


class TestSchedulerDedupe(unittest.TestCase):
    def test_alert_once_then_deduped(self):
        demo = {"htf": load_csv(DATA / "sample_htf_d1.csv"),
                "mtf": load_csv(DATA / "sample_mtf_h4.csv"),
                "ltf": load_csv(DATA / "sample_ltf_m15.csv")}
        watch = [{"symbol": "GER40-DEMO", "display": "GER40-DEMO",
                  "source": "deriv", "chain": ["D1", "H4", "M15"]}]
        with tempfile.TemporaryDirectory() as td:
            state, proof = f"{td}/state.json", f"{td}/proof.jsonl"
            first = run_once(watch, state, proof,
                             fetch_chain_fn=lambda e: demo,
                             fetch_latest_fn=lambda e, label="M15": [],
                             now=NOW)
            self.assertEqual(len(first["alerts"]), 1)
            self.assertFalse(first["alerts"][0]["telegram_sent"])  # dry-run
            second = run_once(watch, state, proof,
                              fetch_chain_fn=lambda e: demo,
                              fetch_latest_fn=lambda e, label="M15": [],
                              now=NOW + 900)
            self.assertEqual(len(second["alerts"]), 0)
            self.assertEqual(second["deduped"], ["GER40-DEMO"])
            store = StateStore(state)
            self.assertEqual(len(store.open_records()), 1)
            self.assertTrue(Path(proof).exists())

    def test_dedupe_key_stable(self):
        demo = {"htf": load_csv(DATA / "sample_htf_d1.csv"),
                "mtf": load_csv(DATA / "sample_mtf_h4.csv"),
                "ltf": load_csv(DATA / "sample_ltf_m15.csv")}
        from sev_radar import scan
        a = scan("X", demo["htf"], demo["mtf"], demo["ltf"])
        b = scan("X", demo["htf"], demo["mtf"], demo["ltf"])
        self.assertEqual(dedupe_key(a), dedupe_key(b))


if __name__ == "__main__":
    unittest.main()
