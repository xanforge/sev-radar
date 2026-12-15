import json
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scanner"))

from chart import build_caption, render_chart_png, render_chart_svg  # noqa: E402
from feeds import TIMEFRAMES, staleness  # noqa: E402
from preferences import in_quiet_hours, load_preferences, matches_preferences  # noqa: E402
from scheduler import load_watchlist, run_once  # noqa: E402
from sev_radar import Candle, load_csv, scan  # noqa: E402
from stats import compute_stats  # noqa: E402

DATA = ROOT / "data"
NOW = datetime(2026, 12, 14, 22, 30, tzinfo=timezone.utc).timestamp()


def demo_signal():
    return scan("GER40", load_csv(DATA / "sample_htf_d1.csv"),
                load_csv(DATA / "sample_mtf_h4.csv"),
                load_csv(DATA / "sample_ltf_m15.csv"))


def candle_at(epoch):
    return Candle(datetime.fromtimestamp(epoch, timezone.utc).isoformat(),
                  100, 101, 99, 100.5, 0)


class TestChart(unittest.TestCase):
    def test_png_signature_and_dimensions(self):
        png = render_chart_png(load_csv(DATA / "sample_ltf_m15.csv"),
                               demo_signal())
        self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        width, height = struct.unpack(">II", png[16:24])
        self.assertEqual((width, height), (960, 540))
        self.assertGreater(len(png), 2000)

    def test_svg_has_levels_and_zone(self):
        svg = render_chart_svg(load_csv(DATA / "sample_ltf_m15.csv"),
                               demo_signal())
        for text in ("ENTRY", "SL", "DOL", "ENGULFING ZONE", "not financial advice"):
            self.assertIn(text, svg)

    def test_caption_fits_telegram_limit(self):
        caption = build_caption(demo_signal())
        self.assertLessEqual(len(caption), 1024)
        self.assertIn("not financial advice", caption)


class TestWatchlistAndStaleness(unittest.TestCase):
    def test_watchlist_shape(self):
        markets = load_watchlist(ROOT / "config/watchlist.json")
        self.assertGreaterEqual(len(markets), 30)
        symbols = [m["symbol"] for m in markets]
        self.assertEqual(len(symbols), len(set(symbols)))
        categories = {m["category"] for m in markets}
        self.assertTrue({"forex", "indices", "metals", "boom-crash",
                         "synthetics", "crypto"} <= categories)
        for m in markets:
            self.assertIn(m["tier"], (1, 2))
            self.assertEqual(len(m["chain"]), 3)
            for label in m["chain"]:
                self.assertIn(label, TIMEFRAMES)
        displays = {m["display"] for m in markets}
        for expected in ("EURUSD", "GBPJPY", "GER40", "US30", "NAS100",
                         "SPX500", "UK100", "JP225", "AUS200", "Euro50",
                         "France40", "XAUUSD", "XAGUSD", "BOOM500",
                         "CRASH1000", "BOOM300N", "CRASH150N"):
            self.assertIn(expected, displays)

    def _chain(self, ltf_age_hours):
        return {"htf": [candle_at(NOW - 86400)],
                "mtf": [candle_at(NOW - 4 * 3600)],
                "ltf": [candle_at(NOW - ltf_age_hours * 3600 - 900)]}

    def test_fresh_chain_ok(self):
        fresh = staleness(self._chain(0.1), ["D1", "H4", "M15"], "forex", NOW)
        self.assertEqual(fresh["status"], "ok")

    def test_index_overnight_warns_but_alerts(self):
        fresh = staleness(self._chain(10), ["D1", "H4", "M15"], "indices", NOW)
        self.assertEqual(fresh["status"], "warn")

    def test_weekend_stale_blocks(self):
        fresh = staleness(self._chain(50), ["D1", "H4", "M15"], "indices", NOW)
        self.assertEqual(fresh["status"], "stale")

    def test_synthetic_stale_tight_limit(self):
        fresh = staleness(self._chain(10), ["D1", "H4", "M15"], "synthetics", NOW)
        self.assertEqual(fresh["status"], "stale")

    def test_unparseable_times_never_block(self):
        demo = {"htf": load_csv(DATA / "sample_htf_d1.csv"),
                "mtf": load_csv(DATA / "sample_mtf_h4.csv"),
                "ltf": load_csv(DATA / "sample_ltf_m15.csv")}
        fresh = staleness(demo, ["D1", "H4", "M15"], "indices", NOW)
        self.assertEqual(fresh["status"], "ok")


class TestPreferences(unittest.TestCase):
    ENTRY = {"symbol": "OTC_GDAXI", "display": "GER40",
             "category": "indices", "tier": 1}

    def prefs(self, **over):
        base = {"markets": [], "categories": [], "tiers": [],
                "min_grade": "B", "min_rr": 0, "directions": [],
                "quiet_hours_wat": {"enabled": False,
                                    "start": "23:00", "end": "06:00"}}
        base.update(over)
        return base

    def test_example_file_loads(self):
        prefs = load_preferences(ROOT / "config/preferences.example.json")
        self.assertEqual(prefs["min_grade"], "B")
        self.assertTrue(prefs["quiet_hours_wat"]["enabled"])

    def test_grade_rr_category_direction_filters(self):
        sig = demo_signal()  # sell, grade A, RR ~24
        ok, _ = matches_preferences(sig, self.ENTRY, self.prefs(), NOW)
        self.assertTrue(ok)
        ok, reasons = matches_preferences(
            sig, self.ENTRY, self.prefs(categories=["forex"]), NOW)
        self.assertFalse(ok)
        ok, _ = matches_preferences(
            sig, self.ENTRY, self.prefs(min_rr=30), NOW)
        self.assertFalse(ok)
        ok, _ = matches_preferences(
            sig, self.ENTRY, self.prefs(directions=["buy"]), NOW)
        self.assertFalse(ok)
        ok, _ = matches_preferences(
            sig, self.ENTRY, self.prefs(markets=["EURUSD"]), NOW)
        self.assertFalse(ok)
        ok, _ = matches_preferences(
            sig, self.ENTRY, self.prefs(markets=["GER40"]), NOW)
        self.assertTrue(ok)

    def test_quiet_hours_wat_wraps_midnight(self):
        prefs = self.prefs(quiet_hours_wat={"enabled": True,
                                            "start": "23:00", "end": "06:00"})
        # 22:30 UTC = 23:30 WAT -> quiet; 12:00 UTC = 13:00 WAT -> not.
        self.assertTrue(in_quiet_hours(prefs, NOW))
        noon_utc = datetime(2026, 12, 14, 12, 0, tzinfo=timezone.utc).timestamp()
        self.assertFalse(in_quiet_hours(prefs, noon_utc))
        ok, reasons = matches_preferences(demo_signal(), self.ENTRY, prefs, NOW)
        self.assertFalse(ok)
        self.assertIn("quiet hours", reasons[0])


class TestSchedulerPreferencesAndChart(unittest.TestCase):
    def _run(self, td, preferences=None):
        demo = {"htf": load_csv(DATA / "sample_htf_d1.csv"),
                "mtf": load_csv(DATA / "sample_mtf_h4.csv"),
                "ltf": load_csv(DATA / "sample_ltf_m15.csv")}
        watch = [{"symbol": "OTC_GDAXI", "display": "GER40", "source": "deriv",
                  "chain": ["D1", "H4", "M15"], "category": "indices", "tier": 1}]
        return run_once(watch, f"{td}/state.json", f"{td}/proof.jsonl",
                        fetch_chain_fn=lambda e: demo,
                        fetch_latest_fn=lambda e, label="M15": [],
                        now=NOW, preferences=preferences,
                        chart_dir=f"{td}/charts")

    def test_alert_saves_chart_and_stats(self):
        with tempfile.TemporaryDirectory() as td:
            summary = self._run(td)
            self.assertEqual(len(summary["alerts"]), 1)
            self.assertEqual(summary["alerts"][0]["via"], "photo")
            chart = Path(summary["alerts"][0]["chart"])
            self.assertTrue(chart.exists())
            self.assertTrue(chart.read_bytes().startswith(b"\x89PNG"))
            self.assertTrue(Path(td, "stats.json").exists())

    def test_preferences_filter_send_but_not_proof(self):
        prefs = {"markets": [], "categories": ["forex"], "tiers": [],
                 "min_grade": "B", "min_rr": 0, "directions": [],
                 "quiet_hours_wat": {"enabled": False, "start": "23:00",
                                     "end": "06:00"}}
        with tempfile.TemporaryDirectory() as td:
            summary = self._run(td, preferences=prefs)
            self.assertEqual(len(summary["alerts"]), 1)      # still logged
            self.assertTrue(summary["alerts"][0]["filtered"])
            self.assertEqual(len(summary["filtered"]), 1)
            self.assertTrue(Path(td, "proof.jsonl").exists())  # proof intact


class TestStats(unittest.TestCase):
    def test_stats_from_state_and_proof(self):
        def record(symbol, grade, model, direction, status, rr, category="indices"):
            return {"id": symbol + status, "watch": {"category": category},
                    "signal": {"symbol": symbol, "grade": grade,
                               "entry_model": model, "direction": direction,
                               "rr": rr, "entry": 100, "stop_loss": 101,
                               "take_profit": 90},
                    "status": status, "created_at": NOW,
                    "triggered_at": NOW if status != "pending-retest" else None,
                    "outcome_at": None, "note": ""}
        records = [record("GER40", "A", "QM", "sell", "tp-hit", 5.0),
                   record("GER40", "A", "QM", "sell", "sl-hit", 4.0),
                   record("EURUSD", "B", "SNRC1", "buy", "pending-retest", 3.0,
                          category="forex"),
                   record("EURUSD", "B", "SNRC1", "buy", "expired", 3.0,
                          category="forex")]
        with tempfile.TemporaryDirectory() as td:
            state, proof = Path(td, "state.json"), Path(td, "proof.jsonl")
            state.write_text(json.dumps({"seen": {}, "records": records}))
            proof.write_text("\n".join(
                [json.dumps({"signal": r["signal"]}) for r in records]
                + [json.dumps({"event": "outcome", "status": "tp-hit"})]))
            stats = compute_stats(state, proof)
        overall = stats["overall"]
        self.assertEqual(overall["alerts"], 4)
        self.assertEqual(overall["winrate"], 0.5)
        self.assertEqual(overall["realized_r_total"], 4.0)  # +5 -1
        self.assertEqual(stats["by_grade"]["A"]["resolved"], 2)
        self.assertEqual(stats["by_market"]["EURUSD"]["expired"], 1)
        self.assertEqual(stats["proof_log"]["alert_events"], 4)
        self.assertEqual(stats["proof_log"]["outcome_events"], 1)
        self.assertIn("too small", stats["sample_note"])
        self.assertIsNone(stats["backtest"])


if __name__ == "__main__":
    unittest.main()
