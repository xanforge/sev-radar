"""Regression: EURGBP 2026-12-17 user correction.

Direction sell correct; scanner entry 0.83638 labelled QM (then
0.83646 SNRC1) sat at current price ~0.83630 — label and entry both
off. Correct model is SNRC1: return to broken level 0.83867, SL
0.83886 beyond wick, TP/DOL 0.83552, RR ~1:16.6.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scanner"))
from sev_radar import (Candle, detect_snrc1, select_entry,  # noqa: E402
                       signed_rr)


def candles(rows):
    return [Candle(str(i), o, h, l, c, 10)
            for i, (o, h, l, c) in enumerate(rows)]


def eurgbp_ltf():
    # Minor swing high 0.83638 near current 0.83630 (old wrong QM).
    return candles([
        (0.83790, 0.83810, 0.83770, 0.83800),
        (0.83800, 0.83830, 0.83785, 0.83820),
        (0.83820, 0.83886, 0.83805, 0.83867),
        (0.83867, 0.83875, 0.83810, 0.83820),
        (0.83820, 0.83835, 0.83750, 0.83765),
        (0.83765, 0.83840, 0.83760, 0.83830),
        (0.83830, 0.83983, 0.83825, 0.83860),
        (0.83860, 0.83870, 0.83780, 0.83790),
        (0.83790, 0.83800, 0.83690, 0.83700),
        (0.83700, 0.83710, 0.83593, 0.83620),
        (0.83620, 0.83638, 0.83600, 0.83630),
        (0.83630, 0.83635, 0.83605, 0.83615),
        (0.83615, 0.83632, 0.83602, 0.83630),
    ])


def eurgbp_mtf():
    # Breakout candle: origin body line 0.83867, wick 0.83886,
    # displacement through structure 0.83646 to close 0.83665.
    return candles([
        (0.83820, 0.83840, 0.83800, 0.83830),
        (0.83830, 0.83850, 0.83810, 0.83840),
        (0.83840, 0.83860, 0.83820, 0.83850),
        (0.83850, 0.83870, 0.83830, 0.83860),
        (0.83867, 0.83886, 0.83646, 0.83665),  # breakout candle
        (0.83665, 0.83680, 0.83610, 0.83630),
    ])


class TestSnrc1Eurgbp(unittest.TestCase):
    def test_select_entry_labels_snrc1_at_broken_level(self):
        entry, sl, model, reasons, _ = select_entry(
            eurgbp_ltf(), eurgbp_mtf(), "sell",
            bo_level=0.83646, bo_origin=0.83867, bo_wick=0.83886)
        self.assertEqual(model, "SNRC1")
        self.assertAlmostEqual(entry, 0.83867, places=5)
        self.assertGreater(sl, 0.83886)
        self.assertLess(sl, 0.83895)
        self.assertNotAlmostEqual(entry, 0.83638, places=4)
        self.assertIn("SNRC1 (sell): limit on return to broken level",
                      reasons[-1])

    def test_rr_recomputed_from_corrected_levels(self):
        entry, sl, model, _, _ = select_entry(
            eurgbp_ltf(), eurgbp_mtf(), "sell",
            bo_level=0.83646, bo_origin=0.83867, bo_wick=0.83886)
        self.assertEqual(model, "SNRC1")
        self.assertGreater(signed_rr("sell", entry, sl, 0.83552), 12)
        self.assertAlmostEqual(
            signed_rr("sell", 0.83867, 0.83886, 0.83552), 16.58, places=1)

    def test_structure_level_at_current_price_rejected_as_chase(self):
        # Old behaviour: SNRC1 entry = structure low 0.83646 at price.
        entry, sl, reasons = detect_snrc1(
            eurgbp_ltf(), "sell", 0.83646, reference_atr=0.00147)
        self.assertIsNone(entry)
        self.assertIn("chasing", reasons[0])


if __name__ == "__main__":
    unittest.main()
