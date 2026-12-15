#!/usr/bin/env python3
"""
Chart snapshots for SEV Radar alerts — stdlib only.

Renders entry-TF candles with the engulfing zone band and entry / SL /
DOL lines to PNG (for Telegram sendPhoto) or SVG. No PIL/matplotlib:
the PNG encoder is ~30 lines of zlib+struct and text uses a tiny
built-in 5x7 bitmap font, so the scanner stays dependency-light
(only `websockets` for the Deriv feed).

Dark BX style: near-black background, green/red candles, amber entry,
red SL, green DOL, translucent-looking zone band (pre-blended colour).
The chart is a projection snapshot: levels are where price may return
to, not a claim about what already happened.
"""
from __future__ import annotations

import struct
import zlib
from pathlib import Path

# ------------------------------------------------------------------- font
# 5x7 bitmap glyphs, rows top->bottom, '#' = pixel on.
_FONT = {
    "A": [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "B": ["####.", "#...#", "#...#", "####.", "#...#", "#...#", "####."],
    "C": [".####", "#....", "#....", "#....", "#....", "#....", ".####"],
    "D": ["####.", "#...#", "#...#", "#...#", "#...#", "#...#", "####."],
    "E": ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
    "F": ["#####", "#....", "#....", "####.", "#....", "#....", "#...."],
    "G": [".####", "#....", "#....", "#.###", "#...#", "#...#", ".###."],
    "H": ["#...#", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
    "I": [".###.", "..#..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "J": ["..###", "...#.", "...#.", "...#.", "...#.", "#..#.", ".##.."],
    "K": ["#...#", "#..#.", "#.#..", "##...", "#.#..", "#..#.", "#...#"],
    "L": ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
    "M": ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
    "N": ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
    "O": [".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "P": ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
    "Q": [".###.", "#...#", "#...#", "#...#", "#.#.#", "#..#.", ".##.#"],
    "R": ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
    "S": [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
    "T": ["#####", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
    "U": ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
    "V": ["#...#", "#...#", "#...#", "#...#", "#...#", ".#.#.", "..#.."],
    "W": ["#...#", "#...#", "#...#", "#.#.#", "#.#.#", "##.##", "#...#"],
    "X": ["#...#", ".#.#.", "..#..", "..#..", "..#..", ".#.#.", "#...#"],
    "Y": ["#...#", "#...#", ".#.#.", "..#..", "..#..", "..#..", "..#.."],
    "Z": ["#####", "....#", "...#.", "..#..", ".#...", "#....", "#####"],
    "0": [".###.", "#..##", "#.#.#", "##..#", "#...#", "#...#", ".###."],
    "1": ["..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."],
    "2": [".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"],
    "3": ["#####", "...#.", "..#..", "...#.", "....#", "#...#", ".###."],
    "4": ["...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."],
    "5": ["#####", "#....", "####.", "....#", "....#", "#...#", ".###."],
    "6": [".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."],
    "7": ["#####", "....#", "...#.", "..#..", "..#..", "..#..", "..#.."],
    "8": [".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."],
    "9": [".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."],
    ".": [".....", ".....", ".....", ".....", ".....", ".##..", ".##.."],
    ",": [".....", ".....", ".....", ".....", ".##..", ".##..", ".#..."],
    ":": [".....", ".##..", ".##..", ".....", ".##..", ".##..", "....."],
    "/": ["....#", "....#", "...#.", "..#..", ".#...", "#....", "#...."],
    "-": [".....", ".....", ".....", "#####", ".....", ".....", "....."],
    "+": [".....", "..#..", "..#..", "#####", "..#..", "..#..", "....."],
    "(": ["...#.", "..#..", ".#...", ".#...", ".#...", "..#..", "...#."],
    ")": [".#...", "..#..", "...#.", "...#.", "...#.", "..#..", ".#..."],
    "%": ["##..#", "##.#.", "....#", "...#.", "..#..", ".#...", "#..##"],
    "|": ["..#..", "..#..", "..#..", "..#..", "..#..", "..#..", "..#.."],
    "'": ["..#..", "..#..", ".#...", ".....", ".....", ".....", "....."],
    "=": [".....", ".....", "#####", ".....", "#####", ".....", "....."],
    ">": ["#....", ".#...", "..#..", "...#.", "..#..", ".#...", "#...."],
    "<": ["....#", "...#.", "..#..", ".#...", "..#..", "...#.", "....#"],
    " ": ["....."] * 7,
}

# ----------------------------------------------------------------- colours
BG = (11, 11, 16)
GRID = (38, 38, 50)
TEXT = (230, 230, 235)
MUTED = (150, 150, 165)
UP = (38, 200, 120)
DOWN = (230, 60, 70)
ENTRY_C = (255, 190, 60)
SL_C = (255, 70, 80)
DOL_C = (60, 230, 150)
ZONE_C = (70, 55, 25)       # amber pre-blended over BG
ZONE_EDGE = (160, 125, 45)
SNR_SUPPORT = (80, 170, 220)     # MSNR support level
SNR_RESISTANCE = (205, 120, 225)  # MSNR resistance level
SNR_UNFRESH = (110, 110, 130)    # unfresh levels drawn muted + dashed
POC_C = (255, 210, 90)           # volume-profile point of control
VA_C = (90, 167, 255)            # value-area high/low


def _get(sig, key, default=None):
    if isinstance(sig, dict):
        return sig.get(key, default)
    return getattr(sig, key, default)


def _fmt_price(v: float) -> str:
    if v is None:
        return "-"
    av = abs(v)
    if av >= 1000:
        return f"{v:,.2f}"
    if av >= 10:
        return f"{v:.3f}"
    return f"{v:.5f}"


class _Canvas:
    def __init__(self, w: int, h: int, bg=BG):
        self.w, self.h = w, h
        self.px = bytearray(bytes(bg) * (w * h))

    def set(self, x: int, y: int, colour):
        if 0 <= x < self.w and 0 <= y < self.h:
            i = (y * self.w + x) * 3
            self.px[i:i + 3] = bytes(colour)

    def rect(self, x0, y0, x1, y1, colour):
        x0, x1 = max(0, min(x0, x1)), min(self.w - 1, max(x0, x1))
        y0, y1 = max(0, min(y0, y1)), min(self.h - 1, max(y0, y1))
        row = bytes(colour) * (x1 - x0 + 1)
        for y in range(y0, y1 + 1):
            i = (y * self.w + x0) * 3
            self.px[i:i + len(row)] = row

    def hline(self, x0, x1, y, colour, dash=None):
        for x in range(max(0, x0), min(self.w - 1, x1) + 1):
            if dash and (x // dash) % 2:
                continue
            self.set(x, y, colour)

    def vline(self, x, y0, y1, colour):
        for y in range(max(0, y0), min(self.h - 1, y1) + 1):
            self.set(x, y, colour)

    def text(self, x, y, s: str, colour=TEXT, scale: int = 2):
        cx = x
        for ch in str(s).upper():
            glyph = _FONT.get(ch, _FONT[" "])
            for gy, row in enumerate(glyph):
                for gx, bit in enumerate(row):
                    if bit == "#":
                        self.rect(cx + gx * scale, y + gy * scale,
                                  cx + gx * scale + scale - 1,
                                  y + gy * scale + scale - 1, colour)
            cx += 6 * scale
        return cx

    def text_width(self, s: str, scale: int = 2) -> int:
        return len(str(s)) * 6 * scale

    def to_png(self) -> bytes:
        raw = b"".join(b"\x00" + bytes(self.px[y * self.w * 3:(y + 1) * self.w * 3])
                       for y in range(self.h))

        def chunk(tag: bytes, data: bytes) -> bytes:
            return (struct.pack(">I", len(data)) + tag + data
                    + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

        ihdr = struct.pack(">IIBBBBB", self.w, self.h, 8, 2, 0, 0, 0)  # 8-bit RGB
        return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr)
                + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


# ------------------------------------------------------------------ layout
def _layout(candles, sig, width=960, height=540, max_candles=60):
    candles = list(candles)[-max_candles:]
    if not candles:
        raise ValueError("no candles to chart")
    entry, sl, dol = (_get(sig, "entry"), _get(sig, "stop_loss"),
                      _get(sig, "take_profit") or _get(sig, "dol"))
    zone = _get(sig, "engulfing_zone")
    prices = [c.high for c in candles] + [c.low for c in candles]
    for v in (entry, sl, dol):
        if v is not None:
            prices.append(v)
    if zone:
        prices += list(zone)
    lo, hi = min(prices), max(prices)
    pad = (hi - lo) * 0.06 or abs(hi) * 0.01 or 1.0
    lo, hi = lo - pad, hi + pad
    plot = {"x0": 16, "x1": width - 224, "y0": 64, "y1": height - 36}
    return candles, entry, sl, dol, zone, lo, hi, plot


def _overlay_levels(sig, lo, hi, entry, sl, dol):
    """MSNR levels to draw: inside the price range and not duplicating
    the entry/SL/DOL lines. Fresh = solid, unfresh = dashed."""
    out = []
    span = hi - lo or 1
    for lvl in _get(sig, "msnr_levels", []) or []:
        price = lvl.get("price") if isinstance(lvl, dict) else None
        if price is None or not (lo < price < hi):
            continue
        if any(v is not None and abs(price - v) < span * 0.015
               for v in (entry, sl, dol)):
            continue
        out.append(lvl)
    return out[:8]


def _profile_levels(candles, sig):
    """POC/VAH/VAL for the snapshot when the feed carries real volume.
    Prefers the signal's volume breakdown; falls back to computing the
    profile from the shown candles. No volume -> no lines, never fake."""
    vol = _get(sig, "volume") or {}
    prof = vol.get("profile") if isinstance(vol, dict) else None
    if prof and prof.get("poc") is not None:
        return prof
    if not any(getattr(c, "volume", 0) > 0 for c in candles):
        return None
    try:
        from sev_radar import volume_profile
    except Exception:
        return None
    prof = volume_profile(list(candles))
    return prof if prof.get("available") else None


def _y(price, lo, hi, plot):
    frac = (price - lo) / (hi - lo) if hi > lo else 0.5
    return int(plot["y1"] - frac * (plot["y1"] - plot["y0"]))


def render_chart_png(candles, sig, width: int = 960, height: int = 540,
                     max_candles: int = 60) -> bytes:
    candles, entry, sl, dol, zone, lo, hi, plot = _layout(
        candles, sig, width, height, max_candles)
    cv = _Canvas(width, height)
    symbol = str(_get(sig, "symbol", "SEV"))
    direction = str(_get(sig, "direction", "")).upper()
    grade = str(_get(sig, "grade", ""))
    model = str(_get(sig, "entry_model") or "")
    chain = str(_get(sig, "timeframe_chain", "")).replace("→", ">")
    cv.text(16, 14, f"SEV RADAR {symbol} {direction}", TEXT, scale=3)
    cv.text(16, 40, f"GRADE {grade} {model} {chain} ENTRY-TF CANDLES", MUTED, scale=2)

    # gridlines + price labels
    for i in range(6):
        price = lo + (hi - lo) * i / 5
        y = _y(price, lo, hi, plot)
        cv.hline(plot["x0"], plot["x1"], y, GRID)
        cv.text(plot["x1"] + 8, y - 7, _fmt_price(price), MUTED, scale=2)

    # engulfing zone band (behind candles)
    if zone and len(zone) == 2:
        y_top, y_bot = _y(max(zone), lo, hi, plot), _y(min(zone), lo, hi, plot)
        cv.rect(plot["x0"], y_top, plot["x1"], y_bot, ZONE_C)
        cv.hline(plot["x0"], plot["x1"], y_top, ZONE_EDGE)
        cv.hline(plot["x0"], plot["x1"], y_bot, ZONE_EDGE)
        cv.text(plot["x0"] + 6, max(plot["y0"], y_top - 16), "ENGULFING ZONE",
                ZONE_EDGE, scale=2)

    # MSNR SNR levels: fresh solid, unfresh dashed/muted
    for lvl in _overlay_levels(sig, lo, hi, entry, sl, dol):
        y = _y(lvl["price"], lo, hi, plot)
        colour = (SNR_SUPPORT if lvl.get("side") == "support"
                  else SNR_RESISTANCE) if lvl.get("fresh") else SNR_UNFRESH
        cv.hline(plot["x0"], plot["x1"], y, colour,
                 dash=None if lvl.get("fresh") else 5)
        label = (f"SNR {lvl.get('kind', '')} "
                 f"{'FRESH' if lvl.get('fresh') else 'UNFRESH'}"
                 f"{' ' + lvl['flip_label'] if lvl.get('flip_label') else ''}")
        label_y = min(max(plot["y0"], y - 16), height - 24)
        cv.rect(plot["x0"] + 4, label_y - 1,
                plot["x0"] + 8 + cv.text_width(label, 2), label_y + 15, BG)
        cv.text(plot["x0"] + 6, label_y, label, colour, scale=2)

    # volume profile POC / VAH / VAL (only when real volume exists)
    prof = _profile_levels(candles, sig)
    if prof:
        for price, colour, label, dash in (
                (prof["poc"], POC_C, "POC", None),
                (prof["vah"], VA_C, "VAH", 4),
                (prof["val"], VA_C, "VAL", 4)):
            if price is None or not (lo < price < hi):
                continue
            y = _y(price, lo, hi, plot)
            cv.hline(plot["x0"], plot["x1"], y, colour, dash=dash)
            text = f"{label} {_fmt_price(price)}"
            label_y = min(max(plot["y0"], y - 16), height - 24)
            cv.rect(plot["x1"] - cv.text_width(text, 2) - 10, label_y - 1,
                    plot["x1"] - 2, label_y + 15, BG)
            cv.text(plot["x1"] - cv.text_width(text, 2) - 6, label_y,
                    text, colour, scale=2)

    # candles
    n = len(candles)
    slot = (plot["x1"] - plot["x0"]) / max(n, 1)
    body_w = max(2, int(slot * 0.62))
    for i, c in enumerate(candles):
        cx = int(plot["x0"] + slot * (i + 0.5))
        colour = UP if c.close >= c.open else DOWN
        cv.vline(cx, _y(c.high, lo, hi, plot), _y(c.low, lo, hi, plot), colour)
        y_o, y_c = _y(c.open, lo, hi, plot), _y(c.close, lo, hi, plot)
        cv.rect(cx - body_w // 2, min(y_o, y_c), cx - body_w // 2 + body_w,
                max(y_o, y_c, min(y_o, y_c) + 1), colour)

    # levels (labels de-collided: entry/SL are often a few px apart)
    levels = [(entry, ENTRY_C, f"ENTRY {_fmt_price(entry)}", None),
              (sl, SL_C, f"SL {_fmt_price(sl)}", 7),
              (dol, DOL_C, f"DOL {_fmt_price(dol)}", 7)]
    drawn = [(price, colour, label, dash, _y(price, lo, hi, plot))
             for price, colour, label, dash in levels if price is not None]
    label_ys = []
    for price, colour, label, dash, y in sorted(drawn, key=lambda d: d[4]):
        cv.hline(plot["x0"], plot["x1"], y, colour, dash=dash)
        cv.hline(plot["x0"], plot["x1"], y + 1, colour, dash=dash)
        label_y = min(max(plot["y0"], y - 8), height - 24)
        while any(abs(label_y - other) < 18 for other in label_ys):
            label_y += 18
        label_ys.append(label_y)
        cv.rect(plot["x1"] + 4, label_y - 2,
                plot["x1"] + 8 + cv.text_width(label, 2), label_y + 16, BG)
        cv.text(plot["x1"] + 8, label_y, label, colour, scale=2)

    rr = _get(sig, "rr")
    footer = "PROJECTION: PENDING RETEST. NOT FINANCIAL ADVICE."
    if rr:
        footer = f"RR 1:{rr}  " + footer
    cv.text(16, height - 24, footer, MUTED, scale=2)
    return cv.to_png()


def render_chart_svg(candles, sig, width: int = 960, height: int = 540,
                     max_candles: int = 60) -> str:
    candles, entry, sl, dol, zone, lo, hi, plot = _layout(
        candles, sig, width, height, max_candles)

    def hexc(c):
        return "#%02x%02x%02x" % c

    def esc(s):
        return (str(s).replace("&", "&amp;").replace("<", "&lt;")
                .replace(">", "&gt;"))

    out = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" '
           f'height="{height}" viewBox="0 0 {width} {height}">',
           f'<rect width="{width}" height="{height}" fill="{hexc(BG)}"/>',
           f'<text x="16" y="34" fill="{hexc(TEXT)}" font-family="monospace" '
           f'font-size="24">SEV RADAR {esc(_get(sig, "symbol", ""))} '
           f'{esc(str(_get(sig, "direction", "")).upper())} '
           f'Grade {esc(_get(sig, "grade", ""))} '
           f'{esc(_get(sig, "entry_model") or "")}</text>']
    for i in range(6):
        price = lo + (hi - lo) * i / 5
        y = _y(price, lo, hi, plot)
        out.append(f'<line x1="{plot["x0"]}" x2="{plot["x1"]}" y1="{y}" '
                   f'y2="{y}" stroke="{hexc(GRID)}"/>'
                   f'<text x="{plot["x1"] + 8}" y="{y + 4}" '
                   f'fill="{hexc(MUTED)}" font-family="monospace" '
                   f'font-size="13">{_fmt_price(price)}</text>')
    if zone and len(zone) == 2:
        y_top, y_bot = _y(max(zone), lo, hi, plot), _y(min(zone), lo, hi, plot)
        out.append(f'<rect x="{plot["x0"]}" y="{y_top}" '
                   f'width="{plot["x1"] - plot["x0"]}" height="{max(1, y_bot - y_top)}" '
                   f'fill="{hexc(ZONE_C)}" stroke="{hexc(ZONE_EDGE)}"/>'
                   f'<text x="{plot["x0"] + 6}" y="{max(plot["y0"] + 12, y_top - 4)}" '
                   f'fill="{hexc(ZONE_EDGE)}" font-family="monospace" '
                   f'font-size="13">ENGULFING ZONE</text>')
    for lvl in _overlay_levels(sig, lo, hi, entry, sl, dol):
        y = _y(lvl["price"], lo, hi, plot)
        colour = hexc((SNR_SUPPORT if lvl.get("side") == "support"
                       else SNR_RESISTANCE) if lvl.get("fresh")
                      else SNR_UNFRESH)
        dash = "" if lvl.get("fresh") else ' stroke-dasharray="5 5"'
        label = (f"SNR {lvl.get('kind', '')} "
                 f"{'FRESH' if lvl.get('fresh') else 'UNFRESH'}"
                 f"{' ' + lvl['flip_label'] if lvl.get('flip_label') else ''}")
        out.append(f'<line x1="{plot["x0"]}" x2="{plot["x1"]}" y1="{y}" '
                   f'y2="{y}" stroke="{colour}"{dash}/>'
                   f'<text x="{plot["x0"] + 6}" y="{y - 3}" fill="{colour}" '
                   f'font-family="monospace" font-size="11">{esc(label)}</text>')
    prof = _profile_levels(candles, sig)
    if prof:
        for price, colour, label, dash in (
                (prof["poc"], POC_C, "POC", ""),
                (prof["vah"], VA_C, "VAH", ' stroke-dasharray="4 4"'),
                (prof["val"], VA_C, "VAL", ' stroke-dasharray="4 4"')):
            if price is None or not (lo < price < hi):
                continue
            y = _y(price, lo, hi, plot)
            out.append(f'<line x1="{plot["x0"]}" x2="{plot["x1"]}" y1="{y}" '
                       f'y2="{y}" stroke="{hexc(colour)}"{dash}/>'
                       f'<text x="{plot["x1"] - 110}" y="{y - 3}" '
                       f'fill="{hexc(colour)}" font-family="monospace" '
                       f'font-size="11">{label} {_fmt_price(price)}</text>')
    n = len(candles)
    slot = (plot["x1"] - plot["x0"]) / max(n, 1)
    body_w = max(2, int(slot * 0.62))
    for i, c in enumerate(candles):
        cx = plot["x0"] + slot * (i + 0.5)
        colour = hexc(UP if c.close >= c.open else DOWN)
        y_o, y_c = _y(c.open, lo, hi, plot), _y(c.close, lo, hi, plot)
        out.append(f'<line x1="{cx:.1f}" x2="{cx:.1f}" y1="{_y(c.high, lo, hi, plot)}" '
                   f'y2="{_y(c.low, lo, hi, plot)}" stroke="{colour}"/>'
                   f'<rect x="{cx - body_w / 2:.1f}" y="{min(y_o, y_c)}" '
                   f'width="{body_w}" height="{max(2, abs(y_c - y_o))}" fill="{colour}"/>')
    for price, colour, label, dash in (
            (entry, ENTRY_C, "ENTRY", ""), (sl, SL_C, "SL", ' stroke-dasharray="7 7"'),
            (dol, DOL_C, "DOL", ' stroke-dasharray="7 7"')):
        if price is None:
            continue
        y = _y(price, lo, hi, plot)
        out.append(f'<line x1="{plot["x0"]}" x2="{plot["x1"]}" y1="{y}" y2="{y}" '
                   f'stroke="{hexc(colour)}" stroke-width="2"{dash}/>'
                   f'<text x="{plot["x1"] + 8}" y="{y + 4}" fill="{hexc(colour)}" '
                   f'font-family="monospace" font-size="14">'
                   f'{label} {_fmt_price(price)}</text>')
    out.append(f'<text x="16" y="{height - 10}" fill="{hexc(MUTED)}" '
               f'font-family="monospace" font-size="13">Projection: pending '
               f'retest. Education only — not financial advice.</text></svg>')
    return "\n".join(out)


def save_snapshot(candles, sig, chart_dir, stem: str | None = None) -> Path:
    """Write PNG snapshot under chart_dir; returns the path."""
    chart_dir = Path(chart_dir)
    chart_dir.mkdir(parents=True, exist_ok=True)
    if stem is None:
        safe = "".join(ch if ch.isalnum() else "-"
                       for ch in str(_get(sig, "symbol", "sev")))
        stem = f"{safe}-{_get(sig, 'direction', '')}-{_get(sig, 'grade', '')}"
    path = chart_dir / f"{stem}.png"
    path.write_bytes(render_chart_png(candles, sig))
    return path


def build_caption(sig, max_len: int = 1024) -> str:
    """Telegram photo caption (hard limit 1024 chars): headline, levels,
    as many reasons as fit, disclaimer. Full text stays in proof log."""
    arrow = "🔻 SELL" if _get(sig, "direction") == "sell" else "🔺 BUY"
    lines = [
        f"📡 SEV RADAR — {_get(sig, 'symbol')} {arrow}",
        f"Chain: {_get(sig, 'timeframe_chain')} | Bias: {_get(sig, 'bias_method')} "
        f"| Grade: {_get(sig, 'grade')} | Score: {_get(sig, 'score')}/100",
        f"Model: {_get(sig, 'entry_model')} limit {_get(sig, 'entry')} | "
        f"SL {_get(sig, 'stop_loss')} | DOL/TP {_get(sig, 'take_profit')} "
        f"| RR 1:{_get(sig, 'rr')}",
        "",
    ]
    tail = ["", "Invalidation: body close beyond SL. SL hit = done, no moving SL.",
            "Education only — not financial advice. Results posted win or lose."]
    budget = max_len - len("\n".join(lines + tail)) - 1
    for reason in _get(sig, "reasons", []) or []:
        bullet = f"• {reason}"
        if len(bullet) + 1 > budget:
            break
        lines.append(bullet)
        budget -= len(bullet) + 1
    return "\n".join(lines + tail)[:max_len]
