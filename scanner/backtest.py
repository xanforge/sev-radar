#!/usr/bin/env python3
"""
SEV Radar backtest engine — walk-forward, strictly no lookahead.

Method (mirrors the live scheduler as closely as history allows):
- At each entry-TF bar t (closed), scan() sees only candles that had
  CLOSED by t's close across HTF/MTF/LTF, last 120 per TF like live.
  HTF/MTF alignment is by timestamp: a daily candle that closes after
  t is invisible, even if it opened before t.
- A Grade A/B signal becomes a pending-retest limit. It can only fill
  on bars AFTER the signal bar. Pending expiry 72h, open-trade expiry
  7d (same windows as tracker.py).
- One open/pending trade per market at a time, plus the live 48h
  dedupe on identical setups. Signals whose SL is already beyond the
  signal-bar close are skipped as stale/invalid (counted).
- Same-candle SL+TP (or entry+SL) counts SL first — conservative,
  same as the live tracker. Gaps through SL exit at the candle open.
- Costs: half-spread + slippage as bps of price, applied adversely on
  both entry fill and exit (so round trip pays ~one full spread plus
  slippage twice); fee as a flat R charge per closed trade.
  R is measured against the planned risk distance |entry - SL|.

History limits (verified 2026-12-14): Deriv public WS returns at most
~2000 candles per request (~20 days of M15 for 24/7 synthetics, less
calendar time for session markets); Binance klines cap at 1000.
Results over such windows are a smoke test of the heuristic, NOT a
performance claim. See docs/BACKTEST.md caveats.

Examples:
  python3 scanner/backtest.py --markets 1HZ100V,R_100,XAUUSD,GER40,EURUSD,BOOM500
  python3 scanner/backtest.py --markets GER40 --count 2000 --spread-bps 3
  python3 scanner/backtest.py --symbol DEMO --csv data/sample_htf_d1.csv,data/sample_mtf_h4.csv,data/sample_ltf_m15.csv
"""
from __future__ import annotations

import argparse
import bisect
import json
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).parent))

from feeds import TIMEFRAMES, candle_epoch, fetch_history  # noqa: E402
from sev_radar import load_csv, load_json, scan, validate_geometry  # noqa: E402
from tracker import dedupe_key  # noqa: E402

CAVEATS = [
    "Heuristic scanner: QM/SNRC1/engulfing detection from raw candles is "
    "approximate and not yet validated against hand-marked charts.",
    "Short history: Deriv public feed caps at ~2000 candles/request "
    "(~3 weeks of M15); Binance at 1000. Sample sizes are small and "
    "regime-dependent — not a performance claim.",
    "Costs are modelled (half-spread+slippage per side, flat fee in R), "
    "not broker fills. Real spread on indices/boom-crash varies by "
    "session. SL distances are often tiny, so modelled costs can push "
    "a stopped trade beyond -1R.",
    "One trade at a time per market, 48h dedupe, SL-first same-candle "
    "rule: deliberately conservative, still not live execution.",
    "Past simulated results do not predict future results. Education "
    "only — not financial advice.",
]


# ------------------------------------------------------------------ helpers
def closed_by(candles, tf_seconds: int, cutoff_epoch: float):
    """Candles whose CLOSE time is <= cutoff. This is the no-lookahead
    gate for HTF/MTF alignment."""
    closes = [ (candle_epoch(c) or 0) + tf_seconds for c in candles ]
    idx = bisect.bisect_right(closes, cutoff_epoch)
    return candles[:idx], closes


def _summarize(trades: list[dict]) -> dict:
    closed = [t for t in trades if t["r"] is not None]
    wins = [t for t in closed if t["r"] > 0]
    losses = [t for t in closed if t["r"] <= 0]
    total_r = sum(t["r"] for t in closed)
    gross_win = sum(t["r"] for t in wins)
    gross_loss = -sum(t["r"] for t in losses)
    # max drawdown on the R equity curve, trades in exit order
    equity = peak = max_dd = 0.0
    for t in sorted(closed, key=lambda x: x["exit_epoch"] or 0):
        equity += t["r"]
        peak = max(peak, equity)
        max_dd = max(max_dd, peak - equity)
    return {
        "signals": len(trades),
        "trades_closed": len(closed),
        "wins": len(wins),
        "losses": len(losses),
        "winrate": round(len(wins) / len(closed), 4) if closed else None,
        "avg_r": round(total_r / len(closed), 3) if closed else None,
        "expectancy_r": round(total_r / len(closed), 3) if closed else None,
        "total_r": round(total_r, 2),
        "profit_factor": round(gross_win / gross_loss, 3) if gross_loss > 0 else None,
        "max_drawdown_r": round(max_dd, 2),
        "tp_hit": sum(1 for t in trades if t["outcome"] == "tp-hit"),
        "sl_hit": sum(1 for t in trades if t["outcome"] == "sl-hit"),
        "expired_pending": sum(1 for t in trades if t["outcome"] == "expired-pending"),
        "expired_open": sum(1 for t in trades if t["outcome"] == "expired-open"),
        "unresolved_end_of_data": sum(1 for t in trades if t["outcome"] == "unresolved"),
    }


def _group(trades, key):
    groups: dict[str, list[dict]] = {}
    for t in trades:
        groups.setdefault(str(t.get(key) or "unknown"), []).append(t)
    return {k: _summarize(v) for k, v in sorted(groups.items())}


# ------------------------------------------------------------------- engine
def backtest_market(symbol: str, chain_labels: list[str],
                    htf, mtf, ltf, *, min_rr: float = 3.0, step: int = 1,
                    spread_bps: float = 2.0, slippage_bps: float = 1.0,
                    fee_r: float = 0.02, pending_expiry_hours: float = 72,
                    open_expiry_hours: float = 24 * 7,
                    window: int = 120, warmup: int = 40) -> dict:
    """Walk-forward one market. Candles need ISO times (epoch alignment).
    Returns {symbol, chain, candles:{...}, range, skipped_stale, trades}."""
    tf_secs = [TIMEFRAMES[l][1] for l in chain_labels]
    ltf_epochs = [candle_epoch(c) for c in ltf]
    if any(e is None for e in ltf_epochs):
        raise ValueError(f"{symbol}: LTF candles need ISO timestamps for backtest")
    htf_closes = [(candle_epoch(c) or 0) + tf_secs[0] for c in htf]
    mtf_closes = [(candle_epoch(c) or 0) + tf_secs[1] for c in mtf]
    chain = "→".join(chain_labels)
    cost_frac = (spread_bps / 2 + slippage_bps) / 10000.0  # per side

    trades: list[dict] = []
    open_trade: dict | None = None     # pending or triggered
    seen_keys: dict[str, float] = {}
    skipped_stale = 0

    def close_trade(trade, outcome, exit_price, exit_epoch, note=""):
        direction = trade["direction"]
        # adverse cost on exit: sell buys back higher, buy sells lower
        adj_exit = exit_price * (1 + cost_frac) if direction == "sell" \
            else exit_price * (1 - cost_frac)
        risk = abs(trade["entry"] - trade["stop_loss"])
        move = (trade["fill_price"] - adj_exit) if direction == "sell" \
            else (adj_exit - trade["fill_price"])
        trade.update(outcome=outcome, exit_price=round(adj_exit, 5),
                     exit_epoch=exit_epoch,
                     r=round(move / risk - fee_r, 3) if risk else None,
                     note=note)
        trades.append(trade)

    for t in range(len(ltf)):
        bar = ltf[t]
        bar_open, bar_close = ltf_epochs[t], ltf_epochs[t] + tf_secs[2]

        # ---- advance open/pending trade on this bar (bars after signal)
        if open_trade is not None and t > open_trade["_signal_idx"]:
            tr = open_trade
            direction, entry = tr["direction"], tr["entry"]
            sl, tp = tr["stop_loss"], tr["take_profit"]
            if tr["status"] == "pending":
                if bar_open - tr["signal_epoch"] > pending_expiry_hours * 3600:
                    tr.update(outcome="expired-pending", r=None,
                              exit_epoch=bar_open, exit_price=None,
                              note="never returned to entry in window")
                    trades.append(tr)
                    open_trade = None
                else:
                    touched = bar.high >= entry if direction == "sell" \
                        else bar.low <= entry
                    if touched:
                        tr["status"] = "triggered"
                        tr["triggered_epoch"] = bar_open
                        # adverse fill cost
                        tr["fill_price"] = entry * (1 - cost_frac) \
                            if direction == "sell" else entry * (1 + cost_frac)
            if open_trade is not None and tr["status"] == "triggered":
                if bar_open - tr["triggered_epoch"] > open_expiry_hours * 3600:
                    close_trade(tr, "expired-open", bar.close, bar_open,
                                "neither DOL nor SL in window; exit at close")
                    open_trade = None
                else:
                    hit_sl = bar.high >= sl if direction == "sell" else bar.low <= sl
                    hit_tp = bar.low <= tp if direction == "sell" else bar.high >= tp
                    if hit_sl:  # SL first, incl. same candle as entry/TP
                        gap = (bar.open > sl if direction == "sell"
                               else bar.open < sl)
                        close_trade(tr, "sl-hit", bar.open if gap else sl,
                                    bar_open,
                                    "gap through SL" if gap else
                                    "SL first (conservative)" if hit_tp else "SL hit")
                        open_trade = None
                    elif hit_tp:
                        close_trade(tr, "tp-hit", tp, bar_open, "DOL reached")
                        open_trade = None

        # ---- scan for a new signal (only when flat, like a journal)
        if open_trade is not None or t < warmup or (t - warmup) % step:
            continue
        h_idx = bisect.bisect_right(htf_closes, bar_close)
        m_idx = bisect.bisect_right(mtf_closes, bar_close)
        if h_idx < warmup or m_idx < warmup:
            continue
        sig = scan(symbol, htf[max(0, h_idx - window):h_idx],
                   mtf[max(0, m_idx - window):m_idx],
                   ltf[max(0, t + 1 - window):t + 1],
                   chain=chain, min_rr=min_rr)
        if sig.grade not in ("A", "B") or sig.entry is None:
            continue
        geo_ok, _ = validate_geometry(sig.direction, sig.entry,
                                      sig.stop_loss, sig.take_profit)
        if not geo_ok:
            skipped_stale += 1  # wrong-side geometry never trades
            continue
        # stale/invalid: price already beyond SL at signal close
        if (sig.direction == "sell" and bar.close >= sig.stop_loss) or \
           (sig.direction == "buy" and bar.close <= sig.stop_loss):
            skipped_stale += 1
            continue
        key = dedupe_key(sig)
        if key in seen_keys and bar_close - seen_keys[key] < 48 * 3600:
            continue
        seen_keys[key] = bar_close
        open_trade = {
            "symbol": symbol, "direction": sig.direction, "grade": sig.grade,
            "model": sig.entry_model, "bias_method": sig.bias_method,
            "entry": sig.entry, "stop_loss": sig.stop_loss,
            "level_freshness": ("fresh" if sig.entry_level_fresh else
                                "unfresh" if sig.entry_level_fresh is False
                                else "unknown"),
            "opposing_level": bool(sig.opposing_level),
            "take_profit": sig.take_profit, "rr": sig.rr, "score": sig.score,
            "status": "pending", "signal_epoch": bar_close,
            "signal_time": datetime.fromtimestamp(bar_close, timezone.utc).isoformat(),
            "triggered_epoch": None, "fill_price": None,
            "outcome": "unresolved", "exit_epoch": None, "exit_price": None,
            "r": None, "note": "", "_signal_idx": t,
        }

    if open_trade is not None:
        open_trade["note"] = "still open/pending at end of data; excluded from R stats"
        trades.append(open_trade)
    for tr in trades:
        tr.pop("_signal_idx", None)
        tr.pop("status", None)
        if tr.get("fill_price") is not None:
            tr["fill_price"] = round(tr["fill_price"], 5)
    return {
        "symbol": symbol, "chain": chain,
        "candles": {"htf": len(htf), "mtf": len(mtf), "ltf": len(ltf)},
        "ltf_range": [ltf[0].time, ltf[-1].time] if ltf else [],
        "skipped_stale_signals": skipped_stale,
        "stats": _summarize(trades),
        "trades": trades,
    }


# -------------------------------------------------------------------- data
def _cache_path(cache_dir: Path, entry: dict, label: str, count: int) -> Path:
    safe = "".join(ch if ch.isalnum() else "-" for ch in entry["symbol"])
    return cache_dir / f"{safe}_{label}_{count}.json"


def fetch_market_history(entry: dict, count: int, cache_dir: Path,
                         use_cache: bool = True, max_cache_age_hours: float = 12):
    """Fetch (or reuse cached) closed candles for the entry's chain.
    Cache: data/cache/<symbol>_<label>_<count>.json (gitignored)."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    out = {}
    for key, label in zip(("htf", "mtf", "ltf"), entry.get("chain", ["D1", "H4", "M15"])):
        path = _cache_path(cache_dir, entry, label, count)
        candles = None
        if use_cache and path.exists() and \
                time.time() - path.stat().st_mtime < max_cache_age_hours * 3600:
            raw = json.loads(path.read_text())
            candles = load_json(path) if isinstance(raw, dict) else None
            if candles is not None and raw.get("symbol") != entry["symbol"]:
                candles = None
        if candles is None:
            candles = fetch_history(entry, label, count=count)
            path.write_text(json.dumps({
                "symbol": entry["symbol"], "label": label,
                "fetched_at": datetime.now(timezone.utc).isoformat(),
                "candles": [{"time": c.time, "open": c.open, "high": c.high,
                             "low": c.low, "close": c.close,
                             "volume": c.volume} for c in candles]}))
        out[key] = candles
    return out


def run_backtest(entries: list[dict], *, count: int = 2000, use_cache: bool = True,
                 cache_dir: Path = ROOT / "data/cache", **params) -> dict:
    markets, all_trades = {}, []
    for entry in entries:
        symbol = entry.get("display") or entry["symbol"]
        history = fetch_market_history(entry, count, cache_dir, use_cache)
        result = backtest_market(symbol, entry.get("chain", ["D1", "H4", "M15"]),
                                 history["htf"], history["mtf"], history["ltf"],
                                 **params)
        result["category"] = entry.get("category")
        result["source_symbol"] = entry["symbol"]
        markets[symbol] = result
        all_trades += result["trades"]
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "params": {"count_requested": count, **params},
        "caveats": CAVEATS,
        "markets": markets,
        "overall": _summarize(all_trades),
        "by_market": _group(all_trades, "symbol"),
        "by_grade": _group(all_trades, "grade"),
        "by_model": _group(all_trades, "model"),
        "by_direction": _group(all_trades, "direction"),
        "by_freshness": _group(all_trades, "level_freshness"),
    }


def render_markdown(results: dict) -> str:
    p, o = results["params"], results["overall"]
    lines = [
        "# SEV Radar — Backtest results",
        "",
        f"Generated {results['generated_at']} by `scanner/backtest.py` "
        "(walk-forward, no lookahead; see module docstring for method).",
        "",
        f"Params: count requested {p.get('count_requested')} candles/TF, "
        f"min RR 1:{p.get('min_rr', 3.0)}, step {p.get('step', 1)} LTF bar(s), "
        f"spread {p.get('spread_bps', 2.0)}bps (half per side) + slippage "
        f"{p.get('slippage_bps', 1.0)}bps per side, "
        f"fee {p.get('fee_r', 0.02)}R/trade, pending expiry "
        f"{p.get('pending_expiry_hours', 72)}h, open expiry "
        f"{p.get('open_expiry_hours', 168)}h, SL-first same-candle rule.",
        "",
        "## Headline (all markets pooled)",
        "",
        f"- Signals taken: {o['signals']} · closed trades: {o['trades_closed']} "
        f"(TP {o['tp_hit']} / SL {o['sl_hit']} / expired-open {o['expired_open']}) · "
        f"expired pending (never filled): {o['expired_pending']} · "
        f"unresolved at data end: {o['unresolved_end_of_data']}",
        f"- Winrate (closed trades): "
        f"{'n/a' if o['winrate'] is None else f'{o['winrate']:.1%}'} · "
        f"avg R / expectancy: {o['avg_r']}R · total {o['total_r']}R · "
        f"profit factor {o['profit_factor']} · max drawdown {o['max_drawdown_r']}R",
        "",
        "## By market",
        "",
        "| Market | LTF candles | LTF range (UTC) | Signals | Closed | Winrate | Avg R | Total R | PF | Max DD (R) |",
        "|---|---|---|---|---|---|---|---|---|---|",
    ]
    for symbol, m in results["markets"].items():
        s = m["stats"]
        rng = " → ".join(x[:16].replace("T", " ") for x in m["ltf_range"])
        lines.append(
            f"| {symbol} | {m['candles']['ltf']} | {rng} | {s['signals']} | "
            f"{s['trades_closed']} | "
            f"{'n/a' if s['winrate'] is None else f'{s['winrate']:.0%}'} | "
            f"{s['avg_r']} | {s['total_r']} | {s['profit_factor']} | "
            f"{s['max_drawdown_r']} |")
    for title, key in (("By grade", "by_grade"), ("By model", "by_model"),
                       ("By direction", "by_direction"),
                       ("By entry-level freshness (MSNR)", "by_freshness")):
        lines += ["", f"## {title}", "",
                  "| Group | Signals | Closed | Winrate | Avg R | Total R | PF |",
                  "|---|---|---|---|---|---|---|"]
        for name, s in results[key].items():
            lines.append(
                f"| {name} | {s['signals']} | {s['trades_closed']} | "
                f"{'n/a' if s['winrate'] is None else f'{s['winrate']:.0%}'} | "
                f"{s['avg_r']} | {s['total_r']} | {s['profit_factor']} |")
    lines += ["", "Models/grades with zero signals in this window are "
              "omitted from the breakdowns (GAP/SBR/RBS are grade-B "
              "confirmation models behind QM/SNRC1 priority).",
              "", "## Caveats — read before quoting any number", ""]
    lines += [f"- {c}" for c in results["caveats"]]
    lines += ["",
              "Full trade list: `state/backtest-results.json`. "
              "Re-run: `python3 scanner/backtest.py --markets <list> --md docs/BACKTEST.md`.",
              ""]
    return "\n".join(lines)


# --------------------------------------------------------------------- CLI
def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="SEV Radar walk-forward backtest")
    ap.add_argument("--markets", help="comma list of display names/symbols from watchlist")
    ap.add_argument("--watchlist", default=str(ROOT / "config/watchlist.json"))
    ap.add_argument("--count", type=int, default=2000,
                    help="candles per TF requested (Deriv caps ~2000, Binance 1000)")
    ap.add_argument("--csv", help="single-market CSV mode: htf.csv,mtf.csv,ltf.csv "
                                  "(needs ISO timestamps in time column)")
    ap.add_argument("--symbol", default="CSV", help="display name for --csv mode")
    ap.add_argument("--chain", default="D1,H4,M15")
    ap.add_argument("--min-rr", type=float, default=3.0)
    ap.add_argument("--step", type=int, default=1, help="scan every N LTF bars")
    ap.add_argument("--spread-bps", type=float, default=2.0)
    ap.add_argument("--slippage-bps", type=float, default=1.0)
    ap.add_argument("--fee-r", type=float, default=0.02)
    ap.add_argument("--pending-expiry-hours", type=float, default=72)
    ap.add_argument("--open-expiry-hours", type=float, default=24 * 7)
    ap.add_argument("--no-cache", action="store_true")
    ap.add_argument("--out", default=str(ROOT / "state/backtest-results.json"))
    ap.add_argument("--md", help="also write markdown summary to this path")
    args = ap.parse_args(argv)
    params = dict(min_rr=args.min_rr, step=args.step, spread_bps=args.spread_bps,
                  slippage_bps=args.slippage_bps, fee_r=args.fee_r,
                  pending_expiry_hours=args.pending_expiry_hours,
                  open_expiry_hours=args.open_expiry_hours)

    if args.csv:
        paths = args.csv.split(",")
        if len(paths) != 3:
            ap.error("--csv needs exactly htf,mtf,ltf paths")
        htf, mtf, ltf = (load_csv(p.strip()) for p in paths)
        result = backtest_market(args.symbol, args.chain.split(","), htf, mtf, ltf,
                                 **params)
        results = {"generated_at": datetime.now(timezone.utc).isoformat(),
                   "params": {"count_requested": None, **params}, "caveats": CAVEATS,
                   "markets": {args.symbol: result},
                   "overall": result["stats"],
                   "by_market": {args.symbol: result["stats"]},
                   "by_grade": _group(result["trades"], "grade"),
                   "by_model": _group(result["trades"], "model"),
                   "by_direction": _group(result["trades"], "direction"),
                   "by_freshness": _group(result["trades"], "level_freshness")}
    else:
        if not args.markets:
            ap.error("give --markets or --csv")
        watch = json.loads(Path(args.watchlist).read_text())["markets"]
        wanted = [m.strip().lower() for m in args.markets.split(",")]
        entries = [e for e in watch
                   if e["symbol"].lower() in wanted
                   or str(e.get("display", "")).lower() in wanted]
        found = {e["symbol"].lower() for e in entries} | \
                {str(e.get("display", "")).lower() for e in entries}
        missing = [w for w in wanted if w not in found]
        if missing:
            ap.error(f"not in watchlist: {missing}")
        results = run_backtest(entries, count=args.count,
                               use_cache=not args.no_cache, **params)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(results, indent=2) + "\n")
    if args.md:
        Path(args.md).write_text(render_markdown(results))
    o = results["overall"]
    for symbol, m in results["markets"].items():
        s = m["stats"]
        print(f"{symbol}: ltf={m['candles']['ltf']} signals={s['signals']} "
              f"closed={s['trades_closed']} winrate={s['winrate']} "
              f"avgR={s['avg_r']} totalR={s['total_r']} PF={s['profit_factor']} "
              f"maxDD={s['max_drawdown_r']}R expired-pending={s['expired_pending']}")
    print(f"OVERALL: signals={o['signals']} closed={o['trades_closed']} "
          f"winrate={o['winrate']} avgR={o['avg_r']} totalR={o['total_r']} "
          f"PF={o['profit_factor']} maxDD={o['max_drawdown_r']}R")
    print(f"wrote {out}" + (f" and {args.md}" if args.md else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
