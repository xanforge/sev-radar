#!/usr/bin/env python3
"""Generate demo candles modelled on the 2026-12-14 outlook discussed in chat:
daily rejection, H4 breakout + engulfing, M15 QM, DOL at the low.
Synthetic demo data only — not live market data."""
import csv
from pathlib import Path

OUT = Path(__file__).parent

def write(name, rows):
    with open(OUT / name, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["time", "open", "high", "low", "close", "volume"])
        w.writerows(rows)
    print(name, len(rows))

# D1: range 24883.43–26082.81, final candle sweeps top, rejects, closes inside.
htf = []
for i in range(24):
    o = 25400 + (i % 5) * 90
    c = o + (120 if i % 2 else -80)
    htf.append([f"D{i+1}", o, max(o, c) + 70, min(o, c) - 70, c, 1000 + i * 20])
htf.append(["D25", 25500, 26082.81, 25420, 25980, 1600])   # key high
htf.append(["D26", 25980, 26010, 24883.43, 25197.15, 2400])  # DOL low printed
htf.append(["D27", 25800, 26100, 25380, 25436.28, 2600])   # sweep + rejection close inside
write("sample_htf_d1.csv", htf)

# H4: rally into engulfing zone, bearish engulfing, body-close breakout below 25230.
mtf = []
price = 25000.0
for i in range(18):
    o = price
    c = o + 22
    mtf.append([f"H{i+1}", o, c + 18, o - 15, c, 900 + i * 30])
    price = c
mtf += [
    ["H19", 25355, 25436.28, 25340, 25420, 1500],  # bullish body to be engulfed
    ["H20", 25420, 25477.24, 25245, 25260, 2100],  # bearish engulfing
    ["H21", 25260, 25275, 25194.39, 25197.15, 2300],  # breakout body close < 25230 structure
]
write("sample_mtf_h4.csv", mtf)

# M15: QM — left shoulder 25367.33, head wick 25387.33, then lower low.
ltf = []
base = [
    (25280, 25310, 25260, 25300), (25300, 25340, 25290, 25330),
    (25330, 25367.33, 25320, 25350),   # left shoulder high
    (25350, 25360, 25310, 25320), (25320, 25335, 25295, 25305),
    (25305, 25345, 25300, 25340),
    (25340, 25387.33, 25335, 25360),   # head (HH wick)
    (25360, 25370, 25300, 25310), (25310, 25325, 25260, 25270),
    (25270, 25290, 25230, 25240), (25240, 25255, 25194.39, 25197.15),
    (25197.15, 25220, 25190, 25210),
]
for i, (o, h, l, c) in enumerate(base):
    ltf.append([f"M{i+1}", o, h, l, c, 500 + i * 40])
write("sample_ltf_m15.csv", ltf)
