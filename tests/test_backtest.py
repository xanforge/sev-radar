import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scanner"))

from backtest import _summarize, backtest_market, closed_by  # noqa: E402
from sev_radar import Candle, load_csv  # noqa: E402

DATA = Path(__file__).resolve().parents[1] / "data"
END = datetime(2026, 12, 14, tzinfo=timezone.utc).timestamp()


def assign_epochs(candles, secs, end=END):
    n = len(candles)
    for i, c in enumerate(candles):
        c.time = datetime.fromtimestamp(
            end - (n - i) * secs, timezone.utc).isoformat()
    return candles


def demo_series(future_prices=()):
    htf = assign_epochs(load_csv(DATA / "sample_htf_d1.csv"), 86400)
    mtf = assign_epochs(load_csv(DATA / "sample_mtf_h4.csv"), 14400)
    ltf = assign_epochs(load_csv(DATA / "sample_ltf_m15.csv"), 900)
    prev = ltf[-1].close
    for i, p in enumerate(future_prices):
        ltf.append(Candle(
            datetime.fromtimestamp(END + i * 900, timezone.utc).isoformat(),
            prev, max(prev, p) + 5, min(prev, p) - 5, p, 100))
        prev = p
    return htf, mtf, ltf


class TestNoLookahead(unittest.TestCase):
    def test_closed_by_excludes_candle_closing_after_cutoff(self):
        # Daily candle opened before cutoff but closes after it: invisible.
        candles = [Candle(datetime.fromtimestamp(END - 86400, timezone.utc).isoformat(),
                          1, 1, 1, 1),
                   Candle(datetime.fromtimestamp(END - 3600, timezone.utc).isoformat(),
                          1, 1, 1, 1)]
        visible, _ = closed_by(candles, 86400, END)
        self.assertEqual(len(visible), 1)

    def test_signal_only_after_htf_close(self):
        # Demo storyline prints on the last HTF candle; without future
        # LTF bars the only signal is at the final bar, unresolved.
        htf, mtf, ltf = demo_series()
        result = backtest_market("GER40-DEMO", ["D1", "H4", "M15"],
                                 htf, mtf, ltf, warmup=5)
        self.assertEqual(result["stats"]["signals"], 1)
        self.assertEqual(result["trades"][0]["outcome"], "unresolved")
        self.assertEqual(result["trades"][0]["signal_epoch"], END)

    def test_future_mutation_does_not_change_past_trades(self):
        future = [25250, 25300, 25360, 25350, 25200, 25050, 24950, 24880]
        htf, mtf, ltf = demo_series(future)
        base = backtest_market("X", ["D1", "H4", "M15"], htf, mtf, ltf, warmup=5)
        # Append wildly different future bars after the TP already hit.
        htf2, mtf2, ltf2 = demo_series(future + [30000, 10000, 30000])
        mutated = backtest_market("X", ["D1", "H4", "M15"], htf2, mtf2, ltf2,
                                  warmup=5)
        past_base = [t for t in base["trades"] if t["outcome"] == "tp-hit"]
        past_mut = [t for t in mutated["trades"] if t["outcome"] == "tp-hit"]
        self.assertEqual(len(past_base), 1)
        self.assertEqual(past_base[0]["r"], past_mut[0]["r"])
        self.assertEqual(past_base[0]["signal_epoch"],
                         past_mut[0]["signal_epoch"])


class TestFillsAndCosts(unittest.TestCase):
    def test_pending_retest_fill_then_tp(self):
        htf, mtf, ltf = demo_series(
            [25250, 25300, 25360, 25350, 25200, 25050, 24950, 24880, 24850])
        result = backtest_market("X", ["D1", "H4", "M15"], htf, mtf, ltf,
                                 warmup=5, spread_bps=0, slippage_bps=0, fee_r=0)
        trade = result["trades"][0]
        self.assertEqual(trade["outcome"], "tp-hit")
        self.assertAlmostEqual(trade["r"], 25.4, delta=0.05)  # alerted RR

    def test_costs_reduce_r(self):
        future = [25250, 25300, 25360, 25350, 25200, 25050, 24950, 24880]
        htf, mtf, ltf = demo_series(future)
        free = backtest_market("X", ["D1", "H4", "M15"], htf, mtf, ltf,
                               warmup=5, spread_bps=0, slippage_bps=0, fee_r=0)
        htf, mtf, ltf = demo_series(future)
        costly = backtest_market("X", ["D1", "H4", "M15"], htf, mtf, ltf,
                                 warmup=5, spread_bps=5, slippage_bps=5,
                                 fee_r=0.1)
        self.assertLess(costly["trades"][0]["r"], free["trades"][0]["r"])

    def test_same_candle_entry_sl_tp_counts_sl_first(self):
        htf, mtf, ltf = demo_series()
        # One huge candle touching entry (25350), SL (~25368) and DOL (24883).
        ltf.append(Candle(datetime.fromtimestamp(END, timezone.utc).isoformat(),
                          25210, 25400, 24800, 25000, 100))
        result = backtest_market("X", ["D1", "H4", "M15"], htf, mtf, ltf,
                                 warmup=5, spread_bps=0, slippage_bps=0, fee_r=0)
        self.assertEqual(result["trades"][0]["outcome"], "sl-hit")
        self.assertAlmostEqual(result["trades"][0]["r"], -1.0, delta=0.01)

    def test_pending_expires_without_retest(self):
        # Price runs away down, never returns to the sell limit.
        htf, mtf, ltf = demo_series([25000] * 300)
        result = backtest_market("X", ["D1", "H4", "M15"], htf, mtf, ltf,
                                 warmup=5)
        self.assertEqual(result["trades"][0]["outcome"], "expired-pending")
        self.assertIsNone(result["trades"][0]["r"])


class TestSummarize(unittest.TestCase):
    def test_profit_factor_and_drawdown(self):
        trades = [
            {"r": 3.0, "outcome": "tp-hit", "exit_epoch": 1},
            {"r": -1.0, "outcome": "sl-hit", "exit_epoch": 2},
            {"r": -1.0, "outcome": "sl-hit", "exit_epoch": 3},
            {"r": 2.0, "outcome": "tp-hit", "exit_epoch": 4},
            {"r": None, "outcome": "expired-pending", "exit_epoch": 5},
        ]
        s = _summarize(trades)
        self.assertEqual(s["trades_closed"], 4)
        self.assertEqual(s["winrate"], 0.5)
        self.assertEqual(s["total_r"], 3.0)
        self.assertEqual(s["profit_factor"], 2.5)
        self.assertEqual(s["max_drawdown_r"], 2.0)
        self.assertEqual(s["expired_pending"], 1)


if __name__ == "__main__":
    unittest.main()
