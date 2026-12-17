import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scanner"))
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "data"))

from sev_radar import Candle, detect_crt, detect_engulfing, format_telegram, load_csv, scan  # noqa: E402

DATA = Path(__file__).resolve().parents[1] / "data"


class TestSevRadar(unittest.TestCase):
    def test_demo_outlook_is_sell_grade_a(self):
        sig = scan("GER40-DEMO",
                   load_csv(DATA / "sample_htf_d1.csv"),
                   load_csv(DATA / "sample_mtf_h4.csv"),
                   load_csv(DATA / "sample_ltf_m15.csv"))
        self.assertEqual(sig.direction, "sell")
        self.assertIn(sig.bias_method, ("storyline+CRT", "storyline", "CRT"))
        self.assertEqual(sig.grade, "A")
        self.assertEqual(sig.entry_model, "QM")
        # QM entry = left-shoulder body line, SL beyond shoulder wick
        # (EURGBP/XAUUSD correction), not shoulder wick / head.
        self.assertAlmostEqual(sig.entry, 25350.0, places=2)
        self.assertAlmostEqual(sig.stop_loss, 25368.37, places=2)
        self.assertAlmostEqual(sig.take_profit, 24883.43, places=2)
        self.assertGreater(sig.rr, 20)
        self.assertIsNotNone(sig.engulfing_zone)

    def test_no_storyline_no_trade(self):
        flat = [Candle(str(i), 100, 101, 99, 100.2, 10) for i in range(30)]
        sig = scan("FLAT", flat, flat, flat)
        self.assertEqual(sig.grade, "no-trade")
        self.assertEqual(sig.direction, "none")

    def test_crt_sweep_close_inside(self):
        candles = [Candle(str(i), 100, 110, 90, 105, 10) for i in range(10)]
        candles.append(Candle("last", 108, 115, 100, 102, 10))
        direction, reasons, rng = detect_crt(candles)
        self.assertEqual(direction, "sell")
        self.assertEqual(rng, (90, 110))

    def test_engulfing_zone(self):
        candles = [Candle("a", 100, 112, 99, 110, 10),
                   Candle("b", 110, 113, 98, 99, 10)]
        zone, reasons = detect_engulfing(candles, "sell")
        self.assertIsNotNone(zone)
        self.assertIn("engulfing", reasons[0].lower())

    def test_telegram_format_has_disclaimer_and_projection(self):
        sig = scan("GER40-DEMO",
                   load_csv(DATA / "sample_htf_d1.csv"),
                   load_csv(DATA / "sample_mtf_h4.csv"),
                   load_csv(DATA / "sample_ltf_m15.csv"))
        text = format_telegram(sig)
        self.assertIn("not financial advice", text)
        self.assertIn("forward projection", text)
        self.assertIn("DOL", text)


if __name__ == "__main__":
    unittest.main()
