#!/usr/bin/env python3
"""
Live candle feeds for SEV Radar (read-only, public data only).

- Binance spot klines via the public data mirror
  (data-api.binance.vision; api.binance.com is geo-restricted in some
  regions and returns HTTP 451 there, so the mirror is tried first).
  No API key needed for public klines.
- Deriv synthetics / forex via the public WebSocket
  wss://api.derivws.com/trading/v1/options/ws/public
  (ticks_history candles; no token, no account access, no trading).
  Needs the `websockets` package (see requirements.txt).

Live scans use CLOSED candles only: the still-forming last candle is
dropped, because SEV confirmation is a body close, not a wick mid-candle.
Outcome tracking asks for the forming candle too (include_forming=True)
so a TP/SL touch is seen as soon as it happens.
"""
from __future__ import annotations

import asyncio
import json
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone

from sev_radar import Candle

BINANCE_HOSTS = ("https://data-api.binance.vision", "https://api.binance.com")
DERIV_WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public"

# timeframe label -> (binance interval, deriv granularity seconds)
# SEV cascades: W1->D1 (storyline->breakout), D1->H4, setups H4/H1
# confirm M5/M1. Any 3-label chain works, e.g. ["W1","D1","H4"],
# ["D1","H4","M15"], ["H4","H1","M5"], ["H1","M15","M1"].
TIMEFRAMES = {
    "W1": ("1w", 604800),
    "D1": ("1d", 86400),
    "H4": ("4h", 14400),
    "H1": ("1h", 3600),
    "M15": ("15m", 900),
    "M5": ("5m", 300),
    "M1": ("1m", 60),
}


class FeedError(RuntimeError):
    pass


def _iso(epoch_seconds: float) -> str:
    return datetime.fromtimestamp(epoch_seconds, timezone.utc).isoformat()


# ------------------------------------------------------------------ Binance
def parse_binance_klines(raw) -> list[Candle]:
    """Binance kline rows: [openTimeMs, open, high, low, close, volume, ...]"""
    candles = []
    for row in raw:
        candles.append(Candle(
            time=_iso(int(row[0]) / 1000),
            open=float(row[1]), high=float(row[2]),
            low=float(row[3]), close=float(row[4]),
            volume=float(row[5]) if len(row) > 5 else 0.0,
            taker_buy_volume=float(row[9]) if len(row) > 9 else None,
        ))
    return candles


def fetch_binance(symbol: str, interval: str, limit: int = 120,
                  include_forming: bool = False, timeout: int = 20) -> list[Candle]:
    errors = []
    for host in BINANCE_HOSTS:
        qs = urllib.parse.urlencode(
            {"symbol": symbol, "interval": interval, "limit": limit})
        req = urllib.request.Request(
            f"{host}/api/v3/klines?{qs}",
            headers={"User-Agent": "sev-radar/0.2 (public klines, read-only)"})
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                candles = parse_binance_klines(json.loads(resp.read().decode()))
            if not candles:
                raise FeedError(f"{host}: empty klines for {symbol} {interval}")
            return candles if include_forming else candles[:-1]
        except (urllib.error.URLError, FeedError, ValueError, KeyError) as exc:
            errors.append(f"{host}: {exc}")
    raise FeedError("Binance feed failed — " + "; ".join(errors))


# -------------------------------------------------------------------- Deriv
def parse_deriv_candles(msg: dict) -> list[Candle]:
    if msg.get("error"):
        raise FeedError(f"Deriv error: {msg['error'].get('message', msg['error'])}")
    candles = []
    for c in msg.get("candles", []):
        candles.append(Candle(
            time=_iso(int(c["epoch"])),
            open=float(c["open"]), high=float(c["high"]),
            low=float(c["low"]), close=float(c["close"]),
            volume=0.0,  # Deriv synthetics carry no reliable volume
        ))
    return candles


async def _deriv_fetch_many(requests: list[tuple[str, int, int]]) -> dict:
    """requests: [(symbol, granularity, count)] -> {(symbol, gran): [Candle]}"""
    try:
        import websockets
    except ImportError as exc:  # pragma: no cover
        raise FeedError(
            "Deriv feed needs the 'websockets' package: "
            "pip install -r requirements.txt") from exc
    out: dict[tuple[str, int], list[Candle]] = {}
    async with websockets.connect(DERIV_WS_URL, open_timeout=20) as ws:
        for i, (symbol, gran, count) in enumerate(requests):
            await ws.send(json.dumps({
                "ticks_history": symbol, "style": "candles",
                "granularity": gran, "count": count, "end": "latest",
                "req_id": i + 1,
            }))
        pending = {(s, g) for s, g, _ in requests}
        while pending:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=30))
            echo = msg.get("echo_req", {})
            key = (echo.get("ticks_history"), echo.get("granularity"))
            if key in pending:
                out[key] = parse_deriv_candles(msg)
                pending.discard(key)
    return out


def fetch_deriv(symbol: str, granularity: int, count: int = 120,
                include_forming: bool = False) -> list[Candle]:
    result = asyncio.run(_deriv_fetch_many([(symbol, granularity, count)]))
    candles = result.get((symbol, granularity), [])
    if not candles:
        raise FeedError(f"Deriv: no candles for {symbol} gran={granularity}")
    return candles if include_forming else candles[:-1]


# -------------------------------------------------------------------- chains
def fetch_chain(entry: dict, count: int = 120) -> dict[str, list[Candle]]:
    """entry: {symbol, source: binance|deriv, chain: [htf, mtf, ltf] labels}
    Returns {'htf': [...], 'mtf': [...], 'ltf': [...]} closed candles."""
    source = entry["source"]
    symbol = entry["symbol"]
    labels = entry.get("chain", ["D1", "H4", "M15"])
    if len(labels) != 3:
        raise FeedError(f"{symbol}: chain must be 3 timeframe labels, got {labels}")
    if source == "binance":
        fetched = [fetch_binance(symbol, TIMEFRAMES[l][0], limit=count)
                   for l in labels]
    elif source == "deriv":
        reqs = [(symbol, TIMEFRAMES[l][1], count) for l in labels]
        result = asyncio.run(_deriv_fetch_many(reqs))
        fetched = []
        for label in labels:
            candles = result.get((symbol, TIMEFRAMES[label][1]), [])
            if len(candles) < 10:
                raise FeedError(
                    f"Deriv: only {len(candles)} candles for {symbol} {label}")
            fetched.append(candles[:-1])  # drop forming
    else:
        raise FeedError(f"{symbol}: unknown source {source!r}")
    return {"htf": fetched[0], "mtf": fetched[1], "ltf": fetched[2]}


def fetch_latest_candles(entry: dict, label: str = "M15",
                         count: int = 200) -> list[Candle]:
    """Candles including the forming one — for outcome tracking."""
    source, symbol = entry["source"], entry["symbol"]
    if source == "binance":
        return fetch_binance(symbol, TIMEFRAMES[label][0], limit=count,
                             include_forming=True)
    if source == "deriv":
        return fetch_deriv(symbol, TIMEFRAMES[label][1], count=count,
                           include_forming=True)
    raise FeedError(f"{symbol}: unknown source {source!r}")


def fetch_history(entry: dict, label: str, count: int = 2000) -> list[Candle]:
    """Closed candles only, as deep as the public feed allows.
    Deriv caps one ticks_history response at ~2000 candles (verified
    2026-12-14: M15 request for 5000 returned 2000); Binance caps klines
    at 1000 per request. Callers must report the depth they actually got."""
    source, symbol = entry["source"], entry["symbol"]
    if source == "binance":
        return fetch_binance(symbol, TIMEFRAMES[label][0],
                             limit=min(count, 1000))
    if source == "deriv":
        return fetch_deriv(symbol, TIMEFRAMES[label][1], count=count)
    raise FeedError(f"{symbol}: unknown source {source!r}")


# ------------------------------------------------------------- staleness
# Categories whose markets close (nights/weekends). A scan on Friday's
# candles run on Sunday must not alert as if the setup were fresh.
CLOSED_PRONE_CATEGORIES = ("forex", "indices", "metals")


def candle_epoch(candle: Candle) -> float | None:
    """Open-time epoch of a candle, or None for synthetic/non-ISO times
    (demo CSVs) where staleness simply cannot be judged."""
    try:
        return datetime.fromisoformat(candle.time).timestamp()
    except (ValueError, TypeError, AttributeError):
        return None


def _stale_limit_seconds(label: str, category: str | None) -> float:
    """Max age of the latest CLOSED candle (measured from its close)
    before a setup is too stale to alert on.

    24/7 markets (synthetics, boom-crash, crypto): a missed candle or
    two means a broken feed, so the limit is tight.
    Closed-prone markets (forex/indices/metals): overnight closure is
    normal (index sessions gap ~10-14h) and alerting then is a forward
    projection for the next session, deduped for 48h; but a weekend gap
    (~48h+) must not re-alert Friday's setup, hence 26h for intraday
    TFs. D1 gets 4 days so a Monday scan is not blocked by Friday's
    daily candle (weekend + a holiday)."""
    tf = TIMEFRAMES[label][1]
    limit = 2 * tf + 3600
    if category in CLOSED_PRONE_CATEGORIES:
        limit = max(limit, 4 * 86400 if label in ("D1", "W1") else 26 * 3600)
    return limit


def _warn_limit_seconds(label: str, category: str | None) -> float:
    """Age after which to warn (market likely closed / feed lagging).
    Intraday TFs warn after ~2 missed candles (index overnight). D1/W1
    get weekend-aware limits: on Monday evening the last closed daily
    candle is Friday's (~3 days old) and that is normal, not stale."""
    tf = TIMEFRAMES[label][1]
    if category in CLOSED_PRONE_CATEGORIES and label == "D1":
        return 3.2 * 86400
    if category in CLOSED_PRONE_CATEGORIES and label == "W1":
        return 10 * 86400
    return 2 * tf + 900


def staleness(candles_by_tf: dict[str, list[Candle]], chain_labels: list[str],
              category: str | None, now: float) -> dict:
    """Judge freshness of a fetched chain at epoch `now`.

    Returns {"status": "ok"|"warn"|"stale", "detail": str,
             "ages_hours": {label: float|None}}.
    - warn: latest closed candle is older than ~2 TFs (market likely
      closed for the night, or feed lagging) — scan still alerts.
    - stale: older than the category limit — scheduler must not alert.
    Unknown (unparseable) candle times never block a scan."""
    ages: dict[str, float | None] = {}
    status, notes = "ok", []
    for key, label in zip(("htf", "mtf", "ltf"), chain_labels):
        candles = candles_by_tf.get(key) or []
        epoch = candle_epoch(candles[-1]) if candles else None
        if epoch is None:
            ages[label] = None
            continue
        close_epoch = epoch + TIMEFRAMES[label][1]
        age = now - close_epoch
        ages[label] = round(age / 3600, 2)
        if age > _stale_limit_seconds(label, category):
            status = "stale"
            notes.append(f"{label} last closed {age/3600:.1f}h ago "
                         f"(limit {_stale_limit_seconds(label, category)/3600:.0f}h, "
                         f"market closed/weekend or feed down)")
        elif age > _warn_limit_seconds(label, category) and status == "ok":
            status = "warn"
            notes.append(f"{label} last closed {age/3600:.1f}h ago "
                         f"(market likely closed; projection for next session)")
    return {"status": status, "detail": "; ".join(notes), "ages_hours": ages}
