#!/usr/bin/env python3
"""
SEV Radar MVP scanner.

Original implementation of the user's SEV framework:
Structure Engulfing Volume -> storyline / CRT bias, breakout confirmation,
engulfing zone, QM / SNRC entry models, DOL target, proof-of-work log.

This is a rules engine over OHLCV candles. It does NOT place trades and
does NOT promise outcomes. Every alert is a forward projection:
where price may return to, what invalidates it, and where liquidity sits.

Heuristics are deliberately transparent and tunable. QM/SNRC detection
from raw candles is approximate in v0.1 and must be journaled/validated
against hand-marked charts before any paid launch.
"""
from __future__ import annotations

import argparse
import csv
import json
import math
import os
import statistics
import sys
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Optional


# ---------------------------------------------------------------- candles
@dataclass
class Candle:
    time: str
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0
    # Real taker-buy base volume where the feed reports it (Binance
    # kline row[9]). None on Deriv — delta is never fabricated.
    taker_buy_volume: Optional[float] = None

    @property
    def delta(self) -> Optional[float]:
        if self.taker_buy_volume is None or not self.volume:
            return None
        return 2 * self.taker_buy_volume - self.volume

    @property
    def body(self) -> float:
        return abs(self.close - self.open)

    @property
    def range(self) -> float:
        return max(self.high - self.low, 1e-12)

    @property
    def bullish(self) -> bool:
        return self.close > self.open

    @property
    def bearish(self) -> bool:
        return self.close < self.open

    @property
    def upper_wick(self) -> float:
        return self.high - max(self.open, self.close)

    @property
    def lower_wick(self) -> float:
        return min(self.open, self.close) - self.low


def load_csv(path: str | Path) -> list[Candle]:
    rows: list[Candle] = []
    with open(path, newline="") as fh:
        for r in csv.DictReader(fh):
            rows.append(Candle(
                time=str(r.get("time") or r.get("timestamp") or len(rows)),
                open=float(r["open"]), high=float(r["high"]),
                low=float(r["low"]), close=float(r["close"]),
                volume=float(r.get("volume") or 0),
                taker_buy_volume=(float(r["taker_buy_volume"])
                                  if r.get("taker_buy_volume") not in (None, "")
                                  else None),
            ))
    return rows


def load_json(path: str | Path) -> list[Candle]:
    raw = json.loads(Path(path).read_text())
    items = raw["candles"] if isinstance(raw, dict) else raw
    def _taker(c):
        v = c.get("takerBuyVolume", c.get("taker_buy_volume"))
        return float(v) if v is not None else None
    return [Candle(str(c.get("time", i)), float(c["open"]), float(c["high"]),
                   float(c["low"]), float(c["close"]), float(c.get("volume", 0)),
                   taker_buy_volume=_taker(c))
            for i, c in enumerate(items)]


def atr(candles: list[Candle], period: int = 14) -> float:
    if len(candles) < 2:
        return candles[-1].range if candles else 0.0
    trs = []
    for prev, cur in zip(candles[:-1], candles[1:]):
        trs.append(max(cur.high - cur.low,
                       abs(cur.high - prev.close),
                       abs(cur.low - prev.close)))
    return statistics.fmean(trs[-period:]) if trs else 0.0


def swings(candles: list[Candle], left: int = 2, right: int = 2):
    highs, lows = [], []
    for i in range(left, len(candles) - right):
        c = candles[i]
        if all(c.high >= candles[j].high for j in range(i - left, i + right + 1) if j != i):
            highs.append((i, c.high))
        if all(c.low <= candles[j].low for j in range(i - left, i + right + 1) if j != i):
            lows.append((i, c.low))
    return highs, lows


# ------------------------------------------------------------- MSNR levels
# MSNR basics from the user's own SEV notes (heuristic implementation):
# key levels are Classic A/V (opposite-direction candle pairs) and
# OC/GAP (same-direction pairs). A level is FRESH until a wick touches
# it (then unfresh); a body break through it makes it fresh again on
# the other side (SBR: support broken -> resistance, RBS: resistance
# broken -> support); max 2 uses, then discard.
@dataclass
class MsnrLevel:
    price: float
    kind: str            # "A" | "V" | "OC" | "GAP"
    side: str            # "support" | "resistance" (current, after flips)
    fresh: bool = True
    uses: int = 0        # wick-touch episodes consumed (max 2)
    flipped: bool = False
    flips: int = 0
    formed_index: int = 0
    active: bool = True  # False once discarded (2 uses / repeated flips)

    @property
    def flip_label(self) -> Optional[str]:
        if not self.flipped:
            return None
        return "SBR" if self.side == "resistance" else "RBS"

    def to_dict(self):
        d = asdict(self)
        d["flip_label"] = self.flip_label
        return d


def _msnr_formations(candles: list[Candle], atr_value: float) -> list[MsnrLevel]:
    """Candidate levels from consecutive candle pairs (before lifecycle)."""
    out: list[MsnrLevel] = []
    gap_tol = max(atr_value * 0.05, 1e-12)
    for i in range(1, len(candles)):
        prev, cur = candles[i - 1], candles[i]
        if prev.body < prev.range * 0.35 or cur.body < cur.range * 0.35:
            continue  # indecisive candles do not print key levels
        if prev.bullish and cur.bearish:
            # Classic A (peak): resistance at the body extreme.
            price = max(prev.open, prev.close, cur.open, cur.close)
            out.append(MsnrLevel(round(price, 5), "A", "resistance",
                                 formed_index=i))
        elif prev.bearish and cur.bullish:
            # Classic V (trough): support at the body extreme.
            price = min(prev.open, prev.close, cur.open, cur.close)
            out.append(MsnrLevel(round(price, 5), "V", "support",
                                 formed_index=i))
        elif prev.bullish and cur.bullish:
            # Same-direction up: OC junction is support; a real gap
            # between prev close and cur open prints a GAP level.
            if cur.open - prev.close > gap_tol:
                out.append(MsnrLevel(round(prev.close, 5), "GAP", "support",
                                     formed_index=i))
            else:
                out.append(MsnrLevel(round(cur.open, 5), "OC", "support",
                                     formed_index=i))
        elif prev.bearish and cur.bearish:
            if prev.close - cur.open > gap_tol:
                out.append(MsnrLevel(round(prev.close, 5), "GAP", "resistance",
                                     formed_index=i))
            else:
                out.append(MsnrLevel(round(cur.open, 5), "OC", "resistance",
                                     formed_index=i))
    return out


def _msnr_lifecycle(level: MsnrLevel, candles: list[Candle]) -> MsnrLevel:
    """Walk candles after formation applying fresh/unfresh/flip/discard.
    A 'use' is a wick-touch episode (consecutive touching candles count
    once). Body close through the level flips it fresh to the other
    side without resetting uses; 2 uses (or 2 flips) discards it."""
    touching = False
    for c in candles[level.formed_index + 1:]:
        if level.side == "resistance":
            body_break = c.close > level.price
            wick_touch = c.high >= level.price
        else:
            body_break = c.close < level.price
            wick_touch = c.low <= level.price
        if body_break:
            level.side = "support" if level.side == "resistance" else "resistance"
            level.flipped = True
            level.flips += 1
            level.fresh = True
            touching = False
            if level.flips >= 2 or level.uses >= 2:
                level.active = False
                break
            continue
        if wick_touch and not touching:
            level.uses += 1
            level.fresh = False
            if level.uses >= 2:
                level.active = False
                break
        touching = wick_touch
    return level


def detect_msnr_levels(candles: list[Candle], lookback: int = 120,
                       max_levels: int = 12) -> list[MsnrLevel]:
    """Active MSNR levels from the last `lookback` candles, nearest-first
    deduped by price proximity. Each carries kind/side/fresh/uses/flip
    state as of the last candle (no lookahead: lifecycle only walks
    candles after formation, all within the input window)."""
    window = candles[-lookback:] if len(candles) > lookback else list(candles)
    if len(window) < 3:
        return []
    a = atr(window) or window[-1].range
    candidates = _msnr_formations(window, a)
    # Pre-dedupe near-identical prices keeping the most recent formation,
    # then cap candidates so lifecycle stays cheap in backtests.
    bucket = max(a * 0.08, 1e-12)
    by_bucket: dict[int, MsnrLevel] = {}
    for lvl in candidates:
        by_bucket[int(lvl.price / bucket)] = lvl
    candidates = sorted(by_bucket.values(),
                        key=lambda l: l.formed_index)[-40:]
    levels = [l for l in (_msnr_lifecycle(l, window) for l in candidates)
              if l.active]
    # Final dedupe: fresh and A/V/GAP outrank unfresh OC at same price.
    priority = {"A": 3, "V": 3, "GAP": 2, "OC": 1}
    levels.sort(key=lambda l: (l.fresh, priority[l.kind], l.formed_index),
                reverse=True)
    kept: list[MsnrLevel] = []
    for lvl in levels:
        if any(abs(lvl.price - k.price) <= bucket for k in kept):
            continue
        kept.append(lvl)
        if len(kept) >= max_levels:
            break
    return sorted(kept, key=lambda l: l.price)


def nearest_level(levels: list[MsnrLevel], price: float,
                  tolerance: float) -> Optional[MsnrLevel]:
    near = [l for l in levels if abs(l.price - price) <= tolerance]
    return min(near, key=lambda l: abs(l.price - price)) if near else None


# ---------------------------------------------------------------- signals
@dataclass
class Signal:
    symbol: str
    timeframe_chain: str
    direction: str                 # "sell" | "buy" | "none"
    bias_method: str               # storyline | CRT | storyline+CRT | none
    grade: str                     # A | B | no-trade
    score: int                     # 0..100 transparency score, not probability
    reasons: list[str] = field(default_factory=list)
    entry: Optional[float] = None
    stop_loss: Optional[float] = None
    take_profit: Optional[float] = None   # DOL
    rr: Optional[float] = None
    entry_model: Optional[str] = None     # QM | SNRC1 | SBR | RBS | GAP
    engulfing_zone: Optional[list[float]] = None
    dol: Optional[float] = None
    # MSNR context (fresh/unfresh key levels; see detect_msnr_levels)
    msnr_levels: list[dict] = field(default_factory=list)
    storyline_level: Optional[dict] = None   # fresh HTF level behind bias
    opposing_level: Optional[dict] = None    # fresh level blocking DOL path
    entry_level_fresh: Optional[bool] = None  # freshness of entry level
    volume: Optional[dict] = None  # volume grading breakdown (POC/VAH/VAL…)
    invalidation: str = ""
    status: str = "watching"       # watching | pending-retest | invalidated | no-trade
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    disclaimer: str = "Education only — not financial advice. Bias only; wait for your entry model."

    def to_dict(self):
        return asdict(self)


def validate_geometry(direction, entry, stop_loss, take_profit):
    """Direction geometry gate, used in scan/scheduler/tracker/backtest.
    Sell must have SL > entry > TP/DOL; buy SL < entry < TP/DOL.
    Returns (ok, reason). Missing levels are not ok for an alert."""
    if direction not in ("buy", "sell"):
        return False, f"invalid direction {direction!r}"
    if entry is None or stop_loss is None or take_profit is None:
        return False, "missing entry/SL/TP level"
    if direction == "sell" and not (stop_loss > entry > take_profit):
        return False, (f"sell geometry invalid: need SL > entry > TP, got "
                       f"SL {stop_loss} entry {entry} TP {take_profit}")
    if direction == "buy" and not (stop_loss < entry < take_profit):
        return False, (f"buy geometry invalid: need SL < entry < TP, got "
                       f"SL {stop_loss} entry {entry} TP {take_profit}")
    return True, ""


def signed_rr(direction, entry, stop_loss, take_profit):
    """RR from signed reward/risk only. Wrong-side TP or SL gives None,
    never an abs()-masked positive RR."""
    ok, _ = validate_geometry(direction, entry, stop_loss, take_profit)
    if not ok:
        return None
    if direction == "sell":
        risk, reward = stop_loss - entry, entry - take_profit
    else:
        risk, reward = entry - stop_loss, take_profit - entry
    return round(reward / risk, 2) if risk > 0 and reward > 0 else None


def detect_crt(htf: list[Candle], lookback: int = 20) -> tuple[Optional[str], list[str], Optional[tuple[float, float]]]:
    """CRT: HTF range swept on one side, candle closes back inside ->
    expansion expected toward the opposite side of the range."""
    if len(htf) < 6:
        return None, [], None
    window = htf[-lookback - 1:-1] if len(htf) > lookback else htf[:-1]
    range_high = max(c.high for c in window)
    range_low = min(c.low for c in window)
    last = htf[-1]
    # Sell CRT: swept the top, closed back inside, bearish rejection.
    if last.high > range_high and last.close < range_high and last.bearish:
        return "sell", [f"CRT: swept range high {range_high:.2f}, closed back inside at {last.close:.2f} (rejection wick {last.upper_wick:.2f})"], (range_low, range_high)
    if last.low < range_low and last.close > range_low and last.bullish:
        return "buy", [f"CRT: swept range low {range_low:.2f}, closed back inside at {last.close:.2f} (rejection wick {last.lower_wick:.2f})"], (range_low, range_high)
    return None, [], (range_low, range_high)


def detect_storyline(htf: list[Candle], lookback: int = 30) -> tuple[Optional[str], list[str], Optional[float]]:
    """Storyline: tap of HTF key level + rejection wick + close beyond it.
    No storyline = no trade (core SEV gate)."""
    if len(htf) < 8:
        return None, [], None
    window = htf[-lookback - 1:-1] if len(htf) > lookback else htf[:-1]
    key_high = max(c.high for c in window)
    key_low = min(c.low for c in window)
    last, prev = htf[-1], htf[-2]
    # Daily rejection at the top: wick into/above key level, bearish close below prior body.
    if (last.high >= key_high * 0.999 and last.bearish
            and last.upper_wick > last.body * 0.5 and last.body >= last.range * 0.25):
        return "sell", [f"Storyline: HTF rejection at key level {key_high:.2f}, bearish close {last.close:.2f}"], key_high
    if (last.low <= key_low * 1.001 and last.bullish
            and last.lower_wick > last.body * 0.5 and last.body >= last.range * 0.25):
        return "buy", [f"Storyline: HTF rejection at key level {key_low:.2f}, bullish close {last.close:.2f}"], key_low
    # Tap + close beyond a broken level (continuation storyline).
    if prev.close < key_high and last.close > key_high and last.bullish:
        return "buy", [f"Storyline: tapped and closed above key level {key_high:.2f}"], key_high
    if prev.close > key_low and last.close < key_low and last.bearish:
        return "sell", [f"Storyline: tapped and closed below key level {key_low:.2f}"], key_low
    return None, [], None


def detect_breakout(ltf: list[Candle], direction: str, lookback: int = 15,
                    search: int = 12):
    """One TF lower: body close beyond structure. Wicks ignored.
    Collects breakouts in the last `search` candles and picks the
    displacement candle with the furthest origin line — a later minor
    break near price must not replace the real SNRC1 broken level
    (EURGBP 2026-12-17: origin 0.83867, not 0.83646). Returns
    (confirmed, reasons, structure_level, origin_line, origin_wick)."""
    if len(ltf) < 6:
        return False, [], None, None, None
    candidates = []
    for i in range(len(ltf) - 1, max(5, len(ltf) - 1 - search), -1):
        window = ltf[max(0, i - lookback):i]
        cur = ltf[i]
        ago = len(ltf) - 1 - i
        suffix = "" if ago == 0 else f" ({ago} bars ago)"
        if direction == "sell":
            level = min(c.low for c in window[-8:])
            if cur.close < level and cur.bearish:
                origin = max(cur.open, cur.close)
                candidates.append((origin, True,
                    [f"External breakout: body close {cur.close:.5g} below structure {level:.5g} (wicks ignored){suffix}"],
                    level, origin, cur.high))
        if direction == "buy":
            level = max(c.high for c in window[-8:])
            if cur.close > level and cur.bullish:
                origin = min(cur.open, cur.close)
                candidates.append((-origin, True,
                    [f"External breakout: body close {cur.close:.5g} above structure {level:.5g} (wicks ignored){suffix}"],
                    level, origin, cur.low))
    if not candidates:
        return False, [], None, None, None
    candidates.sort(key=lambda c: c[0], reverse=True)
    _, confirmed, reasons, level, origin, wick = candidates[0]
    return confirmed, reasons, level, origin, wick


def detect_engulfing(candles: list[Candle], direction: str) -> tuple[Optional[list[float]], list[str]]:
    """Latest engulfing zone aligned with direction. Two-candle engulfing counts.
    OC engulfing (open-close engulf without full wick engulf) is flagged."""
    for i in range(len(candles) - 1, max(0, len(candles) - 41), -1):
        prev, cur = candles[i - 1], candles[i]
        if direction == "sell" and cur.bearish and prev.bullish:
            body_engulf = cur.open >= prev.close and cur.close <= prev.open
            if body_engulf:
                kind = "engulfing" if cur.high >= prev.high else "OC engulfing"
                zone = [round(min(prev.open, prev.close), 5), round(max(prev.open, prev.close), 5)]
                return zone, [f"{kind.capitalize()} zone {zone[0]:.2f}–{zone[1]:.2f} after breakout (institutional zone, expect return)"]
        if direction == "buy" and cur.bullish and prev.bearish:
            body_engulf = cur.open <= prev.close and cur.close >= prev.open
            if body_engulf:
                kind = "engulfing" if cur.low <= prev.low else "OC engulfing"
                zone = [round(min(prev.open, prev.close), 5), round(max(prev.open, prev.close), 5)]
                return zone, [f"{kind.capitalize()} zone {zone[0]:.2f}–{zone[1]:.2f} after breakout (institutional zone, expect return)"]
    return None, []


def detect_qm(ltf: list[Candle], direction: str) -> tuple[Optional[float], Optional[float], list[str]]:
    """QM entry = the specific left-shoulder LINE (body extreme of the
    shoulder candle), SL just beyond that shoulder's wick — never a
    lower minor swing / OC / current-price level (user corrections:
    XAUUSD 2026-12-14, EURGBP 2026-12-17 entry 0.83867/SL 0.83886, not
    the scanner's 0.83638 near price). Searches all recent swing pairs,
    not only the last two minor swings, and requires a genuine retest:
    entry must sit at least 0.35 ATR on the return side of current
    price, otherwise it is chasing, not a limit."""
    if len(ltf) < 8:
        return None, None, []
    highs, lows = swings(ltf, 2, 2)
    a = atr(ltf) or ltf[-1].range
    last_close = ltf[-1].close
    buffer = max(a * 0.02, abs(last_close) * 0.00002)
    candidates = []
    if direction == "sell":
        for i1, h1 in highs:
            shoulder = ltf[i1]
            entry = max(shoulder.open, shoulder.close)  # solid line
            sl = shoulder.high + buffer                 # beyond wick
            if not (last_close + 0.35 * a <= entry <= last_close + 4 * a):
                continue
            for i2, h2 in highs:
                if i2 <= i1 or h2 <= h1:
                    continue
                prior_low = min((p for i, p in lows if i1 < i < i2),
                                default=None)
                later = ltf[i2 + 1:]
                if prior_low is None or not later:
                    continue
                later_low = min(c.low for c in later)
                if later_low >= prior_low:
                    continue  # no LL break after the head yet
                if max(c.close for c in later) >= entry:
                    continue  # body already returned through entry: consumed
                candidates.append((entry, i2, entry, sl, h2, later_low))
    elif direction == "buy":
        for i1, l1 in lows:
            shoulder = ltf[i1]
            entry = min(shoulder.open, shoulder.close)
            sl = shoulder.low - buffer
            if not (last_close - 4 * a <= entry <= last_close - 0.35 * a):
                continue
            for i2, l2 in lows:
                if i2 <= i1 or l2 >= l1:
                    continue
                prior_high = max((p for i, p in highs if i1 < i < i2),
                                 default=None)
                later = ltf[i2 + 1:]
                if prior_high is None or not later:
                    continue
                later_high = max(c.high for c in later)
                if later_high <= prior_high:
                    continue
                if min(c.close for c in later) <= entry:
                    continue
                candidates.append((-entry, i2, entry, sl, l2, later_high))
    if not candidates:
        return None, None, []
    # Prefer the furthest valid left-shoulder/key level on the retest
    # side (highest sell entry / lowest buy entry), then most recent head.
    candidates.sort(key=lambda c: (c[0], c[1]), reverse=True)
    _, _, entry, sl, head, extreme = candidates[0]
    return entry, sl, [f"QM ({direction}): left-shoulder line entry "
                       f"{entry:.5g}, SL beyond shoulder wick {sl:.5g} "
                       f"(head {head:.5g}, displacement to {extreme:.5g}); "
                       f"limit on return, not current price"]


def detect_snrc1(ltf: list[Candle], direction: str, breakout_level: Optional[float],
                 origin_level: Optional[float] = None,
                 origin_wick: Optional[float] = None,
                 reference_atr: Optional[float] = None):
    """SNRC1: limit on return to the broken level, SL beyond the wick.
    The broken level is the breakout candle's origin body line — the
    level price broke FROM (EURGBP 2026-12-17: entry 0.83867, SL
    0.83886) — NOT the lower structure/current-price level it broke
    through (scanner's wrong 0.83638 QM / 0.83646). Anti-chase: a
    level at current price is not a retest limit."""
    entry = origin_level if origin_level is not None else breakout_level
    if entry is None or len(ltf) < 4:
        return None, None, []
    a = reference_atr or atr(ltf) or ltf[-1].range
    last_close = ltf[-1].close
    if direction == "sell" and not (last_close + 0.35 * a <= entry <= last_close + 4 * a):
        return None, None, [f"SNRC1 rejected: broken level {entry:.5g} "
                            f"is at/too far from current price "
                            f"{last_close:.5g} (chasing, no retest)"]
    if direction == "buy" and not (last_close - 4 * a <= entry <= last_close - 0.35 * a):
        return None, None, [f"SNRC1 rejected: broken level {entry:.5g} "
                            f"is at/too far from current price "
                            f"{last_close:.5g} (chasing, no retest)"]
    buffer = max(a * 0.02, abs(entry) * 0.00002)
    if direction == "sell":
        sl = (origin_wick + buffer) if origin_wick is not None else \
            entry + max(a * 0.15, abs(entry) * 0.0002) + max(c.upper_wick for c in ltf[-5:])
        return entry, sl, [f"SNRC1 (sell): limit on return to broken level {entry:.5g}, SL beyond wick {sl:.5g}"]
    sl = (origin_wick - buffer) if origin_wick is not None else \
        entry - max(a * 0.15, abs(entry) * 0.0002) - max(c.lower_wick for c in ltf[-5:])
    return entry, sl, [f"SNRC1 (buy): limit on return to broken level {entry:.5g}, SL beyond wick {sl:.5g}"]


def detect_snrc1_displacement(ltf, mtf, direction, body_mult=3.0):
    """SNRC1 from the displacement candle itself: a large body-close
    break whose origin body line is the broken level to return to,
    even if it printed many bars ago (EURGBP 0.83867). Level must be
    unconsumed (no later body close through it) and within retest
    range of current price."""
    if len(ltf) < 12:
        return None, None, []
    ref = atr(mtf) if mtf else atr(ltf)
    a = atr(ltf) or ref
    last_close = ltf[-1].close
    buffer = max(ref * 0.02, abs(last_close) * 0.00002)
    candidates = []
    for i in range(max(8, len(ltf) - 80), len(ltf)):
        cur = ltf[i]
        if direction == "sell" and cur.bearish and cur.body >= body_mult * a:
            origin = max(cur.open, cur.close)
            prior_low = min(c.low for c in ltf[i - 3:i])
            if cur.close >= prior_low:
                continue
            if not (last_close + 0.35 * ref <= origin <= last_close + 2.5 * ref):
                continue
            if any(c.close >= origin for c in ltf[i + 1:]):
                continue
            candidates.append((origin, origin, cur.high + buffer))
        if direction == "buy" and cur.bullish and cur.body >= body_mult * a:
            origin = min(cur.open, cur.close)
            prior_high = max(c.high for c in ltf[i - 3:i])
            if cur.close <= prior_high:
                continue
            if not (last_close - 2.5 * ref <= origin <= last_close - 0.35 * ref):
                continue
            if any(c.close <= origin for c in ltf[i + 1:]):
                continue
            candidates.append((-origin, origin, cur.low - buffer))
    if not candidates:
        return None, None, []
    candidates.sort(key=lambda c: c[0], reverse=True)
    _, entry, sl = candidates[0]
    return entry, sl, [f"SNRC1 ({direction}): limit on return to broken level {entry:.5g}, SL beyond wick {sl:.5g} (displacement origin)"]


def select_entry(ltf, mtf, direction, bo_level, bo_origin=None, bo_wick=None):
    """Choose QM vs SNRC1 by furthest valid retest level (sell: highest
    entry, buy: lowest), labelling the model that actually produced
    it. A minor QM swing near price must not pre-empt or mislabel a
    genuine SNRC1 return-to-broken-level (EURGBP 2026-12-17).
    Returns (entry, sl, model, reasons, score_points)."""
    candidates = []
    notes = []
    q_entry, q_sl, q_reasons = detect_qm(ltf, direction)
    if q_entry is not None:
        candidates.append((q_entry, q_sl, "QM", q_reasons, 15))
    s_entry, s_sl, s_reasons = detect_snrc1(
        ltf, direction, bo_level, origin_level=bo_origin,
        origin_wick=bo_wick, reference_atr=atr(mtf) if mtf else None)
    if s_entry is not None:
        candidates.append((s_entry, s_sl, "SNRC1", s_reasons, 12))
    elif s_reasons:
        notes += s_reasons
    for series, mult in ((ltf, 3.0), (mtf, 1.2)):
        d_entry, d_sl, d_reasons = detect_snrc1_displacement(
            series, mtf, direction, body_mult=mult)
        if d_entry is not None:
            candidates.append((d_entry, d_sl, "SNRC1", d_reasons, 12))
    if not candidates:
        return None, None, None, notes, 0
    # Furthest retest wins; SNRC1 wins ties (same level = broken level).
    candidates.sort(key=lambda c: (c[0] if direction == "sell" else -c[0],
                                   c[2] == "SNRC1"), reverse=True)
    entry, sl, model, reasons, pts = candidates[0]
    return entry, sl, model, notes + reasons, pts


def detect_msnr_entry(ltf: list[Candle], direction: str,
                      levels: list[MsnrLevel] | None = None):
    """GAP/SBR/RBS confirmation entry (grade B cap): limit return to a
    flipped level (SBR resistance for sells, RBS support for buys) or a
    GAP level on the retest side of current price. SL beyond the level
    plus ATR/wick buffer. Returns (entry, sl, model, level, reasons)."""
    if len(ltf) < 4:
        return None, None, None, None, []
    levels = detect_msnr_levels(ltf) if levels is None else levels
    last_close = ltf[-1].close
    a = atr(ltf) or ltf[-1].range
    want_side = "resistance" if direction == "sell" else "support"
    candidates = []
    for lvl in levels:
        if lvl.side != want_side:
            continue
        # Retest geometry: sell limit above price, buy limit below price,
        # and not so far away it is a different trade entirely.
        if direction == "sell" and not (last_close < lvl.price <= last_close + 2.5 * a):
            continue
        if direction == "buy" and not (last_close - 2.5 * a <= lvl.price < last_close):
            continue
        if lvl.flipped:
            model = lvl.flip_label  # SBR (sell) / RBS (buy)
        elif lvl.kind == "GAP":
            model = "GAP"
        else:
            continue
        # Prefer fresh, then nearest to price.
        candidates.append((not lvl.fresh, abs(lvl.price - last_close),
                           lvl, model))
    if not candidates:
        return None, None, None, None, []
    candidates.sort(key=lambda x: (x[0], x[1]))
    _, _, lvl, model = candidates[0]
    buffer = max(a * 0.25, abs(lvl.price) * 0.0002)
    if direction == "sell":
        sl = lvl.price + buffer + max(c.upper_wick for c in ltf[-5:])
    else:
        sl = lvl.price - buffer - max(c.lower_wick for c in ltf[-5:])
    fresh_word = "fresh" if lvl.fresh else f"unfresh (use {lvl.uses + 1} of 2)"
    reasons = [f"{model} ({direction}): {fresh_word} {lvl.kind} level "
               f"{lvl.price:.5g} flipped to {lvl.side}; limit on return, "
               f"SL beyond level/wick {sl:.5g} (grade B confirmation model)"]
    return lvl.price, sl, model, lvl, reasons


def find_dol(htf: list[Candle], direction: str, crt_range=None,
             entry: Optional[float] = None,
             current_price: Optional[float] = None,
             levels: list[MsnrLevel] | None = None) -> tuple[Optional[float], list[str]]:
    """Draw on liquidity: nearest UNTAKEN pool beyond entry in the trade
    direction. Candidates: opposite side of the CRT range, HTF swing
    pools, fresh MSNR A/V/GAP levels. A pool is valid only on the
    correct side of entry AND not already reached by current price —
    when entry sits outside the CRT range (price already through the
    draw), the absolute range side is NOT the DOL; the next valid pool
    beyond entry is, or None (no-trade) if there is none."""
    if current_price is None and htf:
        current_price = htf[-1].close
    candidates: list[tuple[float, str]] = []
    if crt_range:
        lo, hi = crt_range
        candidates.append((lo if direction == "sell" else hi,
                           "opposite side of CRT range"))
    highs, lows = swings(htf, 3, 3)
    pools = lows[-8:] if direction == "sell" else highs[-8:]
    for _, price in pools:
        candidates.append((price, "HTF swing liquidity pool"))
    for lvl in levels or []:
        if lvl.fresh and lvl.kind in ("A", "V", "GAP"):
            candidates.append((lvl.price,
                               f"fresh HTF {lvl.kind} {lvl.side} level"))

    def valid(price: float) -> bool:
        if direction == "sell":
            return (entry is None or price < entry) and \
                   (current_price is None or price < current_price)
        return (entry is None or price > entry) and \
               (current_price is None or price > current_price)

    valid_candidates = [(p, src) for p, src in candidates if valid(p)]
    if not valid_candidates:
        return None, ["DOL: no untaken liquidity pool beyond entry in the "
                      "trade direction (draw already reached)"]
    if direction == "sell":
        price, source = max(valid_candidates, key=lambda x: x[0])
    else:
        price, source = min(valid_candidates, key=lambda x: x[0])
    return price, [f"DOL: nearest valid pool beyond entry — {source} at {price:.5g}"]

def volume_profile(candles: list[Candle], bins: int = 24,
                   value_area: float = 0.7) -> dict:
    """Volume Profile: each candle's volume spread across the price
    bins its [low, high] overlaps, proportional to overlap. POC =
    highest-volume bin centre; value area expands from POC toward the
    heavier neighbour until >=70% of volume is covered (VAH/VAL are
    its edges). Mirrors sev-engine.js volumeProfile exactly."""
    usable = [c for c in candles if c.volume > 0]
    if len(usable) < 3:
        return {"available": False, "bins": [], "poc": None, "vah": None,
                "val": None, "total_volume": 0.0, "hvn": [], "lvn": [],
                "reason": "volume/delta not available on this feed"}
    bins = max(4, min(200, bins))
    lo = min(c.low for c in usable)
    hi = max(c.high for c in usable)
    if not hi > lo:
        hi = lo + max(abs(lo) * 0.001, 1e-9)
    step = (hi - lo) / bins
    rows = [{"price_low": lo + i * step, "price_high": lo + (i + 1) * step,
             "price": lo + (i + 0.5) * step, "volume": 0.0}
            for i in range(bins)]
    for c in usable:
        span = c.high - c.low
        if span <= 0:
            idx = min(bins - 1, max(0, int((c.close - lo) / step)))
            rows[idx]["volume"] += c.volume
            continue
        for row in rows:
            overlap = min(c.high, row["price_high"]) - max(c.low, row["price_low"])
            if overlap > 0:
                row["volume"] += c.volume * overlap / span
    total = sum(r["volume"] for r in rows)
    poc_idx = max(range(bins), key=lambda i: rows[i]["volume"])
    va_lo = va_hi = poc_idx
    covered = rows[poc_idx]["volume"]
    while covered < total * value_area and (va_lo > 0 or va_hi < bins - 1):
        below = rows[va_lo - 1]["volume"] if va_lo > 0 else -1
        above = rows[va_hi + 1]["volume"] if va_hi < bins - 1 else -1
        if above >= below:
            va_hi += 1
            covered += rows[va_hi]["volume"]
        else:
            va_lo -= 1
            covered += rows[va_lo]["volume"]
    mean_bin = total / bins
    hvn, lvn = [], []
    for j in range(1, bins - 1):
        v = rows[j]["volume"]
        if v >= mean_bin * 1.5 and v >= rows[j - 1]["volume"] \
                and v >= rows[j + 1]["volume"]:
            hvn.append({"price": round(rows[j]["price"], 5), "volume": v})
        if v <= mean_bin * 0.5 and v <= rows[j - 1]["volume"] \
                and v <= rows[j + 1]["volume"]:
            lvn.append({"price": round(rows[j]["price"], 5), "volume": v})
    return {"available": True, "bins": rows, "total_volume": total,
            "poc": round(rows[poc_idx]["price"], 5),
            "vah": round(rows[va_hi]["price_high"], 5),
            "val": round(rows[va_lo]["price_low"], 5),
            "value_area_volume": covered, "hvn": hvn, "lvn": lvn}


def _session_vwap(candles: list[Candle]) -> Optional[float]:
    """Last UTC-session VWAP value (resets each UTC day). Candle times
    are ISO strings in the scanner; unparseable times share one session."""
    pv = vol = 0.0
    day = None
    last = None
    for c in candles:
        d = str(c.time)[:10]
        if day is not None and d != day:
            pv = vol = 0.0
        day = d
        tp = (c.high + c.low + c.close) / 3
        pv += tp * c.volume
        vol += c.volume
        last = pv / vol if vol > 0 else None
    return last


def volume_assessment(candles: list[Candle], direction: Optional[str] = None,
                      entry: Optional[float] = None,
                      weight: float = 1.0) -> dict:
    """SEV volume grading, mirror of sev-engine.js volumeConfirmation:
    expansion vs average, POC/VAH/VAL confluence, session-VWAP side,
    real-delta confluence/divergence. No real volume (Deriv) -> 0,
    neutral. Score <= -12 caps the grade at B."""
    vols = [c.volume for c in candles if c.volume > 0]
    if len(vols) < 10:
        return {"score": 0, "available": False, "grade_cap": None,
                "breakdown": {}, "profile": None, "vwap": None,
                "delta_ratio": None,
                "reasons": ["Volume/delta not available on this feed "
                            "(score neutral)"]}
    reasons: list[str] = []
    breakdown: dict[str, int] = {}
    score = 0
    all_vols = [c.volume for c in candles]
    recent = statistics.fmean(all_vols[-3:])
    base = statistics.fmean(all_vols[-20:])
    ratio = recent / base if base else 1.0
    if ratio > 1.3:
        breakdown["expansion"] = 10 if ratio > 2 else 8
        reasons.append(f"Volume: expansion {ratio:.1f}x vs 20-bar average "
                       f"(+{breakdown['expansion']})")
    elif ratio < 0.6:
        breakdown["expansion"] = -6
        reasons.append(f"Volume: contracting {ratio:.1f}x vs 20-bar average "
                       f"into the move (-6)")
    else:
        breakdown["expansion"] = 2
        reasons.append(f"Volume: in line with 20-bar average ({ratio:.1f}x, +2)")
    score += breakdown["expansion"]

    profile = volume_profile(candles[-100:])
    if profile["available"] and entry is not None and direction:
        a = atr(candles) or abs(entry) * 0.001
        tol = max(a * 0.35, abs(entry) * 0.0015)
        poc, vah, val = profile["poc"], profile["vah"], profile["val"]
        if abs(entry - poc) <= tol:
            pts, why = 6, f"entry at POC {poc:.5g} (fair-value magnet)"
        elif abs(entry - vah) <= tol or abs(entry - val) <= tol:
            pts, why = 5, f"entry at value-area edge (VAH {vah:.5g} / VAL {val:.5g})"
        elif direction == "sell" and entry > vah:
            pts, why = 4, f"sell entry above VAH {vah:.5g} (premium)"
        elif direction == "buy" and entry < val:
            pts, why = 4, f"buy entry below VAL {val:.5g} (discount)"
        elif val <= entry <= vah:
            pts, why = 2, f"entry inside value area {val:.5g}–{vah:.5g}, POC {poc:.5g}"
        else:
            pts, why = -6, (f"entry outside value on the chasing side "
                            f"(VA {val:.5g}–{vah:.5g}, POC {poc:.5g})")
        breakdown["profile"] = pts
        score += pts
        reasons.append(f"Volume profile: {why} ({pts:+d})")

    last_vwap = _session_vwap(candles)
    if last_vwap is not None and entry is not None and direction:
        aligned = entry > last_vwap if direction == "sell" else entry < last_vwap
        near = abs(entry - last_vwap) <= max(atr(candles) * 0.15,
                                             abs(entry) * 0.0005)
        breakdown["vwap"] = 0 if near else (4 if aligned else -4)
        score += breakdown["vwap"]
        reasons.append(f"VWAP: entry {entry:.5g} is "
                       f"{'above' if entry >= last_vwap else 'below'} session "
                       f"VWAP {last_vwap:.5g} for a {direction} "
                       f"({breakdown['vwap']:+d})")

    delta_ratio = None
    if direction and any(c.delta is not None for c in candles):
        tail = candles[-10:]
        d_sum = sum(c.delta for c in tail if c.delta is not None)
        v_sum = sum(c.volume for c in tail if c.delta is not None)
        if v_sum > 0:
            delta_ratio = d_sum / v_sum
            aligned_delta = delta_ratio if direction == "buy" else -delta_ratio
            d_pts = 6 if aligned_delta > 0.1 else (-8 if aligned_delta < -0.1 else 0)
            price_chg = tail[-1].close - tail[0].close
            divergence = bool(price_chg and d_sum
                              and (price_chg > 0) != (d_sum > 0))
            if divergence:
                d_pts -= 4
            breakdown["delta"] = d_pts
            score += d_pts
            reasons.append(f"Delta: net taker flow {delta_ratio * 100:+.0f}% of "
                           f"volume (10 bars)"
                           f"{', diverging from price' if divergence else ''} "
                           f"for a {direction} ({d_pts:+d})")
    elif direction:
        reasons.append("Delta: no taker-volume data on this feed (not scored)")

    weight = max(0.0, min(3.0, weight))
    score = round(score * weight)
    grade_cap = "B" if weight > 0 and score <= -12 else None
    if grade_cap:
        reasons.append(f"Volume strongly against (score {score}) — grade capped at B")
    return {"score": score, "available": True, "grade_cap": grade_cap,
            "breakdown": breakdown, "reasons": reasons,
            "profile": ({k: profile[k] for k in ("poc", "vah", "val")}
                        if profile["available"] else None),
            "vwap": last_vwap, "delta_ratio": delta_ratio}


def volume_confirmation(candles: list[Candle],
                        direction: Optional[str] = None,
                        entry: Optional[float] = None) -> tuple[int, list[str]]:
    """Back-compat (score, reasons) wrapper over volume_assessment."""
    a = volume_assessment(candles, direction, entry)
    return a["score"], a["reasons"]


def scan(symbol: str, htf: list[Candle], mtf: list[Candle], ltf: list[Candle],
         chain: str = "D1→H4→M15", min_rr: float = 3.0) -> Signal:
    reasons: list[str] = []
    score = 0

    # Storyline/CRT may have printed on one of the last few HTF candles;
    # confirmation one TF lower often comes after. Most recent match wins.
    crt_dir = story_dir = None
    crt_reasons = story_reasons = []
    crt_range = None
    story_key = None
    for offset in range(0, 3):
        window = htf[:len(htf) - offset] if offset else htf
        if len(window) < 8:
            break
        c_dir, c_reasons, c_range = detect_crt(window)
        s_dir, s_reasons, s_key = detect_storyline(window)
        if s_dir and story_key is None:
            story_key = s_key
        if offset == 0:
            crt_range = c_range
        if c_dir and not crt_dir:
            crt_dir, crt_reasons, crt_range = c_dir, c_reasons, c_range
            if offset:
                crt_reasons = [r + f" ({offset} HTF bars ago)" for r in crt_reasons]
        if s_dir and not story_dir:
            story_dir, story_reasons = s_dir, s_reasons
            if offset:
                story_reasons = [r + f" ({offset} HTF bars ago)" for r in story_reasons]
        if crt_dir and story_dir:
            break

    direction = None
    method = "none"
    if crt_dir and story_dir and crt_dir == story_dir:
        direction, method = crt_dir, "storyline+CRT"
        reasons += story_reasons + crt_reasons
        score += 40
    elif story_dir:
        direction, method = story_dir, "storyline"
        reasons += story_reasons
        score += 30
    elif crt_dir:
        direction, method = crt_dir, "CRT"
        reasons += crt_reasons
        score += 30

    if not direction:
        return Signal(symbol, chain, "none", "none", "no-trade", 0,
                      ["No HTF storyline and no CRT sweep. No storyline = no trade."],
                      status="no-trade",
                      invalidation="Wait for HTF tap/rejection or CRT sweep + close back inside.")

    # MSNR key levels on the storyline TF: fresh level behind the bias
    # strengthens it; the same set feeds DOL + opposing-level checks.
    htf_levels = detect_msnr_levels(htf)
    htf_atr = atr(htf) or htf[-1].range
    storyline_level = None
    if story_key is not None:
        lvl = nearest_level(htf_levels, story_key, tolerance=htf_atr * 0.35)
        if lvl is not None:
            storyline_level = lvl.to_dict()
            if lvl.fresh:
                score += 5
                reasons.append(
                    f"MSNR: storyline key level {story_key:.5g} is a FRESH "
                    f"{lvl.kind} {lvl.side} level ({lvl.price:.5g}) — first "
                    f"touch, highest quality")
            else:
                reasons.append(
                    f"MSNR: storyline key level {story_key:.5g} is UNFRESH "
                    f"{lvl.kind} {lvl.side} ({lvl.price:.5g}, {lvl.uses} use(s) "
                    f"consumed) — treat with caution")

    confirmed, bo_reasons, bo_level, bo_origin, bo_wick = detect_breakout(mtf, direction)
    if not confirmed:
        return Signal(symbol, chain, direction, method, "no-trade", score,
                      reasons + ["Bias only: no external body-close breakout "
                                 "one TF lower yet."],
                      status="watching", storyline_level=storyline_level,
                      msnr_levels=[l.to_dict() for l in htf_levels],
                      invalidation="Bias dies if HTF closes through the key level against direction.")
    reasons += bo_reasons
    score += 25

    zone, eng_reasons = detect_engulfing(mtf, direction)
    if zone:
        reasons += eng_reasons
        score += 15
    else:
        reasons.append("No aligned engulfing zone on breakout TF yet (watch).")

    # Entry model: furthest valid retest of QM vs SNRC1, correctly
    # labelled, then GAP/SBR/RBS MSNR confirmation (grade B cap).
    ltf_levels = detect_msnr_levels(ltf)
    entry, sl, model, entry_reasons, entry_pts = select_entry(
        ltf, mtf, direction, bo_level, bo_origin, bo_wick)
    entry_level = None
    if entry is not None:
        reasons += entry_reasons
        score += entry_pts
    elif entry_reasons:
        reasons += entry_reasons
    if entry is None:
        entry, sl, model, entry_level, msnr_reasons = detect_msnr_entry(
            ltf, direction, ltf_levels)
        if entry is not None:
            reasons += msnr_reasons
            score += 10
    # Freshness of the entry level (for QM/SNRC1, nearest MSNR level).
    entry_level_fresh = None
    if entry is not None:
        if entry_level is None:
            entry_level = nearest_level(ltf_levels, entry,
                                        tolerance=(atr(ltf) or ltf[-1].range) * 0.35)
        if entry_level is not None:
            entry_level_fresh = entry_level.fresh
            if model in ("QM", "SNRC1"):
                reasons.append(
                    f"MSNR: entry level is {'FRESH' if entry_level.fresh else 'UNFRESH'} "
                    f"{entry_level.kind} {entry_level.side} "
                    f"({entry_level.price:.5g}, {entry_level.uses} use(s))")

    dol, dol_reasons = find_dol(
        htf, direction, crt_range if method != "storyline" else None,
        entry=entry, current_price=ltf[-1].close if ltf else None,
        levels=htf_levels)
    reasons += dol_reasons
    if dol is not None:
        score += 5

    vol = volume_assessment(mtf, direction, entry)
    score += vol["score"]
    reasons += vol["reasons"]

    # Geometry validation: sell SL > entry > DOL, buy SL < entry < DOL.
    # RR is signed reward/risk only — abs() must never disguise a
    # wrong-side target as a huge reward (live bug 2026-12-14).
    geometry_ok, geometry_reason = (True, "") if entry is None else \
        validate_geometry(direction, entry, sl, dol)
    if entry is not None and not geometry_ok:
        reasons.append(f"Filtered: {geometry_reason}. No chase.")
    rr = signed_rr(direction, entry, sl, dol) if entry is not None else None
    if rr is not None:
        risk = (sl - entry) if direction == "sell" else (entry - sl)
        reward = (entry - dol) if direction == "sell" else (dol - entry)
        reasons.append(f"Projection: entry {entry:.5g}, SL {sl:.5g} (risk {risk:.5g}), DOL/TP {dol:.5g} (reward {reward:.5g}), RR 1:{rr}")

    # Opposing-level check: a fresh HTF SNR level between entry and DOL
    # blocks the path. Warn always; cap grade by RR to the blocker;
    # skip entirely if even grade-B reward is blocked.
    opposing_level = None
    grade_cap = None
    if geometry_ok and entry is not None and dol is not None and rr is not None:
        blockers = [l for l in htf_levels if l.fresh and l.kind in ("A", "V", "GAP")
                    and (l.price < entry if direction == "sell" else l.price > entry)
                    and (l.price > dol if direction == "sell" else l.price < dol)]
        if blockers:
            blocker = (max(blockers, key=lambda l: l.price)
                       if direction == "sell"
                       else min(blockers, key=lambda l: l.price))
            opposing_level = blocker.to_dict()
            rr_blocked = abs(blocker.price - entry) / abs(entry - sl)
            reasons.append(
                f"MSNR opposing check: FRESH {blocker.kind} {blocker.side} "
                f"level {blocker.price:.5g} sits between entry and DOL "
                f"(RR to blocker 1:{rr_blocked:.2f}) — path is blocked "
                f"until that level is consumed/flipped")
            score -= 10
            if rr_blocked < 1.5:
                grade_cap = "no-trade"
            elif rr_blocked < min_rr:
                grade_cap = "B"

    # Grade: A = QM/SNRC1 + engulfing + RR>=min; B = model without full
    # stack; GAP/SBR/RBS confirmation models cap at B.
    if model in ("QM", "SNRC1") and zone and rr is not None and rr >= min_rr:
        grade = "A"
    elif model and rr is not None and rr >= 1.5:
        grade = "B"
    else:
        grade = "no-trade"
    if grade_cap == "no-trade":
        grade = "no-trade"
    elif grade_cap == "B" and grade == "A":
        grade = "B"
    if grade == "A" and vol["grade_cap"] == "B":
        grade = "B"

    status = "pending-retest" if grade in ("A", "B") else "watching"
    if grade == "no-trade":
        reasons.append(f"Filtered: RR/model stack below threshold (min RR 1:{min_rr} for grade A). Do not chase.")

    # Levels for chart overlay: HTF set + entry level, deduped, capped.
    overlay = [l.to_dict() for l in htf_levels]
    if entry_level is not None and all(
            abs(entry_level.price - o["price"]) > htf_atr * 0.08
            for o in overlay):
        overlay.append(entry_level.to_dict())

    return Signal(
        symbol=symbol, timeframe_chain=chain, direction=direction,
        bias_method=method, grade=grade, score=max(0, min(100, score)),
        reasons=reasons, entry=round(entry, 5) if entry else None,
        stop_loss=round(sl, 5) if sl else None,
        take_profit=round(dol, 5) if dol else None, rr=rr,
        entry_model=model, engulfing_zone=zone, dol=round(dol, 5) if dol else None,
        msnr_levels=overlay[:12], storyline_level=storyline_level,
        opposing_level=opposing_level, entry_level_fresh=entry_level_fresh,
        volume=vol,
        invalidation=("Body close beyond SL / HTF close through key level against bias. "
                      "SL hit = trade done, no moving SL, no revenge re-entry."),
        status=status,
    )

# ---------------------------------------------------------------- alerts / proof
def format_telegram(sig: Signal) -> str:
    arrow = "🔻 SELL" if sig.direction == "sell" else "🔺 BUY" if sig.direction == "buy" else "⏸ NO TRADE"
    lines = [
        f"📡 SEV RADAR — {sig.symbol} {arrow}",
        f"Chain: {sig.timeframe_chain} | Bias: {sig.bias_method} | Grade: {sig.grade} | Score: {sig.score}/100",
        "",
        "Why (forward projection, not past-chart marking):",
    ]
    lines += [f"• {r}" for r in sig.reasons]
    if sig.entry is not None:
        lines += ["", f"Model: {sig.entry_model} limit {sig.entry} | SL {sig.stop_loss} | DOL/TP {sig.take_profit} | RR 1:{sig.rr}"]
    lines += ["", f"Invalidation: {sig.invalidation}", sig.disclaimer,
              "Proof log: every alert is timestamped before the move; results posted win or lose."]
    return "\n".join(lines)


def append_proof_log(sig: Signal, path: str | Path) -> dict:
    """Append-only proof-of-work record. Outcome filled later, never edited away."""
    record = {"signal": sig.to_dict(), "outcome": None, "outcome_at": None,
              "logged_at": datetime.now(timezone.utc).isoformat()}
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        fh.write(json.dumps(record) + "\n")
    return record


def send_telegram(text: str, dry_run: bool = True,
                  chat_id: Optional[str] = None) -> dict:
    """Send via Bot API only when explicitly enabled. Token/chat from env, never code.
    chat_id overrides the env chat (e.g. a private user chat for
    preference-filtered alerts; the public proof group stays the default)."""
    token = os.environ.get("SEV_TELEGRAM_BOT_TOKEN", "")
    chat = chat_id or os.environ.get("SEV_TELEGRAM_CHAT_ID", "")
    if dry_run or not token or not chat:
        return {"sent": False, "dry_run": True,
                "reason": "dry-run or SEV_TELEGRAM_BOT_TOKEN/SEV_TELEGRAM_CHAT_ID not set",
                "preview": text}
    data = urllib.parse.urlencode({"chat_id": chat, "text": text}).encode()
    req = urllib.request.Request(f"https://api.telegram.org/bot{token}/sendMessage", data=data)
    with urllib.request.urlopen(req, timeout=20) as resp:  # noqa: S310 - fixed telegram host
        return {"sent": True, "response": json.loads(resp.read().decode())}


def send_telegram_photo(photo: bytes, caption: str, dry_run: bool = True,
                        chat_id: Optional[str] = None,
                        filename: str = "sev-radar.png") -> dict:
    """sendPhoto with caption (Telegram caps captions at 1024 chars).
    Raises on transport/API failure so callers can fall back to text."""
    token = os.environ.get("SEV_TELEGRAM_BOT_TOKEN", "")
    chat = chat_id or os.environ.get("SEV_TELEGRAM_CHAT_ID", "")
    if dry_run or not token or not chat:
        return {"sent": False, "dry_run": True,
                "reason": "dry-run or SEV_TELEGRAM_BOT_TOKEN/SEV_TELEGRAM_CHAT_ID not set",
                "preview": caption, "photo_bytes": len(photo)}
    boundary = "----sev-radar-boundary"
    parts = []
    for name, value in (("chat_id", chat), ("caption", caption[:1024])):
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; "
                     f'name="{name}"\r\n\r\n{value}\r\n'.encode())
    parts.append(f"--{boundary}\r\nContent-Disposition: form-data; "
                 f'name="photo"; filename="{filename}"\r\n'
                 f"Content-Type: image/png\r\n\r\n".encode())
    body = b"".join(parts) + photo + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(
        f"https://api.telegram.org/bot{token}/sendPhoto", data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    with urllib.request.urlopen(req, timeout=30) as resp:  # noqa: S310 - fixed telegram host
        payload = json.loads(resp.read().decode())
    if not payload.get("ok"):
        raise RuntimeError(f"Telegram sendPhoto failed: {payload}")
    return {"sent": True, "response": payload}


# ---------------------------------------------------------------- CLI
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="SEV Radar MVP scanner")
    ap.add_argument("--symbol", default="DEMO")
    ap.add_argument("--htf", required=True, help="HTF candles CSV/JSON (e.g. D1)")
    ap.add_argument("--mtf", required=True, help="Breakout TF candles (e.g. H4)")
    ap.add_argument("--ltf", required=True, help="Entry TF candles (e.g. M15)")
    ap.add_argument("--chain", default="D1→H4→M15")
    ap.add_argument("--min-rr", type=float, default=3.0)
    ap.add_argument("--proof-log", default="proof-log.jsonl")
    ap.add_argument("--telegram", action="store_true", help="actually send (needs env token/chat)")
    args = ap.parse_args(argv)

    def load(p):
        return load_json(p) if str(p).endswith(".json") else load_csv(p)

    sig = scan(args.symbol, load(args.htf), load(args.mtf), load(args.ltf),
               chain=args.chain, min_rr=args.min_rr)
    print(json.dumps(sig.to_dict(), indent=2))
    print("\n--- Telegram preview ---\n" + format_telegram(sig))
    if sig.grade in ("A", "B"):
        append_proof_log(sig, args.proof_log)
        print(f"\nProof log appended: {args.proof_log}")
        result = send_telegram(format_telegram(sig), dry_run=not args.telegram)
        print(json.dumps({k: v for k, v in result.items() if k != "preview"}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
