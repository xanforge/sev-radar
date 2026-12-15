import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scanner"))

from chart import render_chart_svg  # noqa: E402
from sev_radar import (Candle, Signal, detect_msnr_entry,  # noqa: E402
                       detect_msnr_levels, load_csv, scan,
                       volume_assessment, volume_confirmation,
                       volume_profile)

DATA = ROOT / "data"


def c(o, h, l, cl, t="x"):
    return Candle(t, o, h, l, cl, 0)


class TestMsnrFormation(unittest.TestCase):
    def test_classic_a_resistance_and_v_support(self):
        # Bullish then bearish = A resistance at body extreme (110).
        candles = [c(100, 101, 99, 105), c(105, 111, 104, 110),
                   c(110, 112, 103, 104), c(104, 106, 100, 102),
                   c(102, 104, 99, 101)]
        levels = detect_msnr_levels(candles)
        a_levels = [l for l in levels if l.kind == "A"]
        self.assertTrue(a_levels)
        self.assertEqual(a_levels[0].side, "resistance")
        self.assertAlmostEqual(a_levels[0].price, 110)
        # Bearish then bullish = V support.
        candles = [c(110, 111, 104, 105), c(105, 106, 99, 100),
                   c(100, 107, 98, 106), c(106, 109, 104, 108),
                   c(108, 110, 106, 109)]
        levels = detect_msnr_levels(candles)
        v_levels = [l for l in levels if l.kind == "V"]
        self.assertTrue(v_levels)
        self.assertEqual(v_levels[0].side, "support")

    def test_oc_and_gap_same_direction(self):
        # Two bullish, continuous open = OC support at junction.
        candles = [c(100, 106, 99, 105), c(105, 111, 104, 110),
                   c(110, 116, 109, 115), c(115, 118, 112, 117)]
        kinds = {l.kind for l in detect_msnr_levels(candles)}
        self.assertIn("OC", kinds)
        # Two bullish with a jump between close and next open = GAP.
        candles = [c(100, 106, 99, 105), c(112, 118, 111, 117),
                   c(117, 122, 116, 121), c(121, 124, 119, 123)]
        levels = detect_msnr_levels(candles)
        gap = [l for l in levels if l.kind == "GAP"]
        self.assertTrue(gap)
        self.assertAlmostEqual(gap[0].price, 105)  # prev close edge
        self.assertEqual(gap[0].side, "support")


class TestFreshnessLifecycle(unittest.TestCase):
    def _a_level_series(self, tail):
        # A resistance at 110 formed at index 2, then `tail` candles.
        base = [c(100, 101, 99, 105), c(105, 111, 104, 110),
                c(110, 112, 103, 104)]
        return base + tail

    def _level_at_110(self, candles):
        return [l for l in detect_msnr_levels(candles)
                if abs(l.price - 110) < 0.5]

    def test_fresh_until_wick_touch_then_unfresh(self):
        fresh = self._level_at_110(self._a_level_series(
            [c(104, 106, 100, 102), c(102, 105, 99, 103)]))
        self.assertTrue(fresh and fresh[0].fresh and fresh[0].uses == 0)
        touched = self._level_at_110(self._a_level_series(
            [c(104, 106, 100, 102), c(102, 111, 101, 103),  # wick to 111
             c(103, 105, 100, 101)]))
        self.assertTrue(touched)
        self.assertFalse(touched[0].fresh)
        self.assertEqual(touched[0].uses, 1)

    def test_body_break_flips_fresh_other_side_sbr_rbs(self):
        # Resistance 110 body-broken upward -> support, fresh, RBS.
        candles = self._a_level_series(
            [c(104, 108, 102, 107), c(107, 114, 106, 113),
             c(113, 116, 111, 115)])
        lvl = self._level_at_110(candles)
        self.assertTrue(lvl)
        self.assertEqual(lvl[0].side, "support")
        self.assertTrue(lvl[0].fresh)
        self.assertTrue(lvl[0].flipped)
        self.assertEqual(lvl[0].flip_label, "RBS")

    def test_max_two_uses_then_discarded(self):
        candles = self._a_level_series([
            c(104, 111, 102, 103),   # touch 1 (wick)
            c(103, 105, 100, 101),   # away
            c(101, 112, 100, 102),   # touch 2 (wick) -> discard
            c(102, 104, 99, 100)])
        self.assertEqual(self._level_at_110(candles), [])


class TestMsnrEntryModels(unittest.TestCase):
    def test_sbr_entry_for_sell(self):
        # Support ~100 body-broken down -> SBR resistance; price below,
        # sell limit on return to the flipped level.
        candles = [c(110, 111, 104, 105), c(105, 106, 99, 100),
                   c(100, 107, 98, 106),          # V support at 100
                   c(106, 108, 102, 103),
                   c(103, 104, 96, 97),           # body break below 100
                   c(97, 99, 95, 98), c(98, 99.5, 96, 97)]
        entry, sl, model, lvl, reasons = detect_msnr_entry(candles, "sell")
        self.assertEqual(model, "SBR")
        self.assertAlmostEqual(entry, 100, delta=1)
        self.assertGreater(sl, entry)

    def test_gap_entry_for_buy(self):
        candles = [c(100, 106, 99, 105), c(112, 118, 111, 117),  # GAP 105
                   c(117, 120, 114, 116), c(116, 118, 112, 114),
                   c(114, 116, 110, 112)]
        entry, sl, model, lvl, reasons = detect_msnr_entry(candles, "buy")
        self.assertEqual(model, "GAP")
        self.assertAlmostEqual(entry, 105)
        self.assertLess(sl, entry)


class TestScanIntegration(unittest.TestCase):
    def test_demo_signal_carries_msnr_context(self):
        sig = scan("GER40-DEMO", load_csv(DATA / "sample_htf_d1.csv"),
                   load_csv(DATA / "sample_mtf_h4.csv"),
                   load_csv(DATA / "sample_ltf_m15.csv"))
        self.assertEqual(sig.grade, "A")
        self.assertTrue(sig.msnr_levels)
        self.assertIsNotNone(sig.storyline_level)
        self.assertIsNotNone(sig.entry_level_fresh)
        self.assertTrue(any("MSNR" in r for r in sig.reasons))

    def test_chart_svg_draws_fresh_solid_unfresh_dashed(self):
        sig = Signal("X", "D1→H4→M15", "sell", "storyline", "A", 90, [],
                     entry=105, stop_loss=108, take_profit=95, rr=3.3,
                     entry_model="QM",
                     msnr_levels=[
                         {"price": 102, "kind": "A", "side": "resistance",
                          "fresh": True, "uses": 0, "flip_label": None},
                         {"price": 98, "kind": "OC", "side": "support",
                          "fresh": False, "uses": 1, "flip_label": "SBR"}])
        candles = [c(100 + i, 103 + i, 98 + i, 101 + i) for i in range(10)]
        svg = render_chart_svg(candles, sig)
        self.assertIn("SNR A FRESH", svg)
        self.assertIn("SNR OC UNFRESH SBR", svg)
        self.assertIn("stroke-dasharray", svg)



class TestVolumeProfileAndGrading(unittest.TestCase):
    def test_profile_poc_and_value_area_math(self):
        candles = [Candle("a", 10, 10, 10, 10, 10),
                   Candle("b", 20, 20, 20, 20, 70),
                   Candle("c", 30, 30, 30, 30, 20)]
        prof = volume_profile(candles, bins=4)
        self.assertTrue(prof["available"])
        self.assertEqual(prof["total_volume"], 100)
        self.assertEqual(prof["poc"], 22.5)
        self.assertEqual(prof["val"], 20)
        self.assertEqual(prof["vah"], 25)  # POC bin alone = 70%
        self.assertGreaterEqual(prof["value_area_volume"], 70)

    def test_no_volume_is_neutral_never_fabricated(self):
        candles = [c(100, 101, 99, 100) for _ in range(30)]  # volume 0
        prof = volume_profile(candles)
        self.assertFalse(prof["available"])
        self.assertIsNone(prof["poc"])
        a = volume_assessment(candles, "sell", 100)
        self.assertEqual(a["score"], 0)
        self.assertFalse(a["available"])
        self.assertIsNone(a["grade_cap"])
        self.assertIn("not available on this feed", a["reasons"][0])
        score, _ = volume_confirmation(candles, "sell", 100)
        self.assertEqual(score, 0)

    def test_confluence_scores_and_against_caps_at_b(self):
        good = []
        for i in range(30):
            v = 400 if i >= 27 else 100
            good.append(Candle(str(i), 100, 100.5, 99.5, 100.2, v,
                               taker_buy_volume=v * 0.9))
        poc = volume_profile(good)["poc"]
        up = volume_assessment(good, "buy", poc)
        self.assertGreaterEqual(up["score"], 15)
        self.assertIsNone(up["grade_cap"])
        self.assertGreater(up["breakdown"]["profile"], 0)
        self.assertGreater(up["breakdown"]["delta"], 0)

        bad = []
        for i in range(30):
            price = 90 + i * 0.7
            v = 100 if i >= 27 else 1000
            bad.append(Candle(str(i), price, price + 0.5, price - 0.5,
                              price + 0.3, v, taker_buy_volume=v * 0.05))
        down = volume_assessment(bad, "buy", 115)  # chasing above value
        self.assertLessEqual(down["score"], -12)
        self.assertEqual(down["grade_cap"], "B")
        self.assertTrue(any("capped at B" in r for r in down["reasons"]))
        off = volume_assessment(bad, "buy", 115, weight=0)
        self.assertEqual(off["score"], 0)
        self.assertIsNone(off["grade_cap"])

    def test_delta_from_taker_volume_only(self):
        candle = Candle("x", 100, 101, 99, 100, 100, taker_buy_volume=80)
        self.assertEqual(candle.delta, 60)
        self.assertIsNone(Candle("x", 100, 101, 99, 100, 100).delta)
        self.assertIsNone(Candle("x", 100, 101, 99, 100, 0,
                                 taker_buy_volume=0).delta)

    def test_chart_svg_poc_vah_val_only_with_real_volume(self):
        sig = Signal("X", "D1→H4→M15", "sell", "storyline", "A", 90, [],
                     entry=105, stop_loss=108, take_profit=95, rr=3.3,
                     entry_model="QM")
        with_vol = [Candle(str(i), 100 + i, 103 + i, 98 + i, 101 + i, 500)
                    for i in range(10)]
        svg = render_chart_svg(with_vol, sig)
        self.assertIn("POC", svg)
        self.assertIn("VAH", svg)
        self.assertIn("VAL", svg)
        no_vol = [c(100 + i, 103 + i, 98 + i, 101 + i) for i in range(10)]
        svg2 = render_chart_svg(no_vol, sig)
        self.assertNotIn("POC", svg2)

    def test_scan_carries_volume_breakdown(self):
        sig = scan("GER40-DEMO", load_csv(DATA / "sample_htf_d1.csv"),
                   load_csv(DATA / "sample_mtf_h4.csv"),
                   load_csv(DATA / "sample_ltf_m15.csv"))
        self.assertIsNotNone(sig.volume)
        self.assertIn("score", sig.volume)
        self.assertTrue(any("Volume" in r for r in sig.reasons))


if __name__ == "__main__":
    unittest.main()
