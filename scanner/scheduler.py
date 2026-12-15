#!/usr/bin/env python3
"""
SEV Radar scheduler: live scan -> dedupe -> proof log -> Telegram (optional),
plus outcome tracking for open alerts.

Examples:
  # one pass, dry-run Telegram (prints previews, sends nothing)
  python3 scanner/scheduler.py --once

  # one pass, actually post alerts/results to Telegram (needs env, see
  # docs/TELEGRAM-BOT.md). Suitable for cron every 15 minutes.
  python3 scanner/scheduler.py --once --telegram

  # loop in-process every 15 minutes
  python3 scanner/scheduler.py --interval-minutes 15 --telegram

Cron example (every 15 min, logs appended):
  */15 * * * * cd sev-radar && \
    python3 scanner/scheduler.py \
    --once --telegram >> state/scheduler.log 2>&1

Only Grade A/B setups alert. Everything else is a one-line summary.
No storyline = no trade, and the radar stays silent.

Alerts carry a chart snapshot (state/charts/*.png, entry-TF candles +
engulfing zone + entry/SL/DOL) posted via Telegram sendPhoto with a
caption; if the photo send fails it falls back to the text alert.
Stale chains (market closed over the weekend, feed down) are scanned
and reported but never alerted — see feeds.staleness.

--preferences <path> filters PRIVATE/user alerts only (see
scanner/preferences.py): proof log, dedupe, tracking and the public
proof group behaviour are unchanged when the flag is absent, which is
how the cron proof run works. With the flag, Telegram sends that fail
the preferences are suppressed and noted in the summary; pair with
--chat-id to post the filtered alerts to a private chat instead.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).parent))

from chart import build_caption, render_chart_png, save_snapshot  # noqa: E402
from feeds import FeedError, fetch_chain, fetch_latest_candles, staleness  # noqa: E402
from preferences import load_preferences, matches_preferences  # noqa: E402
from sev_radar import (append_proof_log, format_telegram, scan,  # noqa: E402
                       send_telegram, send_telegram_photo,
                       validate_geometry)
from tracker import (StateStore, append_outcome_event, dedupe_key,  # noqa: E402
                     evaluate_record, format_outcome)


def load_env(path: Path = ROOT / ".env"):
    """Tiny .env loader (KEY=VALUE lines). Real env vars win. No secrets in repo."""
    if not path.exists():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, value = line.split("=", 1)
            os.environ.setdefault(key.strip(), value.strip())


def load_watchlist(path: str | Path) -> list[dict]:
    data = json.loads(Path(path).read_text())
    return data["markets"] if isinstance(data, dict) else data


def _send_alert(sig, candles, telegram: bool, chart_dir,
                chat_id: str | None = None) -> dict:
    """Chart photo + caption when possible, text alert as fallback.
    Snapshot is saved under chart_dir even in dry-run (proof of what
    would have posted); chart failures never block the alert."""
    result = {"sent": False, "via": "text", "chart": None}
    try:
        png = render_chart_png(candles["ltf"], sig)
        if chart_dir:
            stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
            safe = "".join(ch if ch.isalnum() else "-" for ch in sig.symbol)
            path = save_snapshot(candles["ltf"], sig, chart_dir,
                                 stem=f"{safe}-{sig.direction}-{sig.grade}-{stamp}")
            result["chart"] = str(path)
        sent = send_telegram_photo(png, build_caption(sig),
                                   dry_run=not telegram, chat_id=chat_id)
        result.update(sent=bool(sent.get("sent")), via="photo")
        if telegram and not sent.get("sent"):
            raise RuntimeError(sent.get("reason", "photo send not confirmed"))
        return result
    except Exception as exc:  # fall back to plain text alert
        result["photo_error"] = str(exc)
    sent = send_telegram(format_telegram(sig), dry_run=not telegram,
                         chat_id=chat_id)
    result.update(sent=bool(sent.get("sent")), via="text")
    return result


def run_once(watchlist: list[dict], state_path, proof_log,
             telegram: bool = False, min_rr: float = 3.0,
             fetch_chain_fn=fetch_chain,
             fetch_latest_fn=fetch_latest_candles,
             now: float | None = None,
             preferences: dict | None = None,
             chat_id: str | None = None,
             chart_dir=None) -> dict:
    """One full pass. fetch_*_fn injectable for tests. Returns summary dict.
    preferences=None (cron proof run): every Grade A/B alert posts.
    preferences given: proof log/tracking still record every alert, but
    Telegram sends are filtered for the private/user chat."""
    now = time.time() if now is None else now
    store = StateStore(state_path)
    summary = {"scanned": 0, "alerts": [], "deduped": [], "errors": [],
               "outcomes": [], "lines": [], "stale": [], "filtered": [],
               "invalid_geometry": []}

    for entry in watchlist:
        symbol = entry.get("display") or entry["symbol"]
        chain_labels = entry.get("chain", ["D1", "H4", "M15"])
        chain = "→".join(chain_labels)
        try:
            candles = fetch_chain_fn(entry)
            sig = scan(symbol, candles["htf"], candles["mtf"], candles["ltf"],
                       chain=chain, min_rr=min_rr)
        except Exception as exc:  # feed down for one market != whole run down
            summary["errors"].append(f"{symbol}: {exc}")
            summary["lines"].append(f"{symbol} [{chain}] ERROR {exc}")
            continue
        summary["scanned"] += 1
        fresh = staleness(candles, chain_labels, entry.get("category"), now)
        line = (f"{symbol} [{chain}] {sig.direction} {sig.bias_method} "
                f"grade={sig.grade} score={sig.score} status={sig.status}")
        if sig.entry is not None:
            line += f" entry={sig.entry} sl={sig.stop_loss} dol={sig.take_profit} rr=1:{sig.rr}"
        if fresh["status"] != "ok":
            line += f" [{fresh['status'].upper()}: {fresh['detail']}]"
        summary["lines"].append(line)

        if sig.grade in ("A", "B"):
            # Defense in depth: never proof-log/post wrong-side geometry,
            # even if scan() regresses. Sell SL>entry>TP, buy SL<entry<TP.
            geo_ok, geo_reason = validate_geometry(
                sig.direction, sig.entry, sig.stop_loss, sig.take_profit)
            if not geo_ok:
                summary["invalid_geometry"].append(symbol)
                summary["errors"].append(f"{symbol}: {geo_reason}")
                summary["lines"].append(
                    f"  ↳ INVALID GEOMETRY — not alerted/proof-logged: {geo_reason}")
                continue
            if fresh["status"] == "stale":
                summary["stale"].append(symbol)
                summary["lines"].append(
                    "  ↳ STALE — not alerted (latest closed candle too old; "
                    "market closed/weekend or feed down)")
                continue
            key = dedupe_key(sig)
            if store.is_duplicate(key, now=now):
                summary["deduped"].append(symbol)
                summary["lines"].append(f"  ↳ deduped (same setup alerted <48h ago)")
                continue
            store.mark_seen(key, now=now)
            record = store.add_record(entry, sig, now=now)
            append_proof_log(sig, proof_log)
            allowed, filter_reasons = (True, []) if preferences is None else \
                matches_preferences(sig, entry, preferences, now)
            if allowed:
                result = _send_alert(sig, candles, telegram, chart_dir,
                                     chat_id=chat_id)
            else:
                result = {"sent": False, "via": "filtered", "chart": None}
                summary["filtered"].append(
                    {"symbol": symbol, "reasons": filter_reasons})
            summary["alerts"].append(
                {"symbol": symbol, "grade": sig.grade, "record_id": record["id"],
                 "telegram_sent": bool(result.get("sent")),
                 "via": result.get("via"), "chart": result.get("chart"),
                 "filtered": not allowed})
            if not allowed:
                summary["lines"].append(
                    f"  ↳ ALERT grade {sig.grade} logged for proof; private "
                    f"send filtered by preferences ({'; '.join(filter_reasons)})")
            else:
                summary["lines"].append(
                    f"  ↳ ALERT grade {sig.grade} "
                    f"({'posted to Telegram' if result.get('sent') else 'dry-run preview only'}"
                    f" via {result.get('via')}"
                    f"{', chart ' + result['chart'] if result.get('chart') else ''})")

    # Outcome tracking for open alerts (including ones just added: a fresh
    # alert cannot trigger on candles before it existed, by construction).
    for record in store.open_records():
        entry = record["watch"]
        try:
            candles = fetch_latest_fn(entry, label=entry.get("chain", ["D1", "H4", "M15"])[2])
        except Exception as exc:
            summary["errors"].append(f"outcome {record['signal']['symbol']}: {exc}")
            continue
        new_status = evaluate_record(record, candles, now=now)
        if new_status:
            append_outcome_event(record, proof_log)
            allowed = True if preferences is None else matches_preferences(
                record["signal"], entry, preferences, now)[0]
            result = send_telegram(format_outcome(record),
                                   dry_run=not telegram or not allowed,
                                   chat_id=chat_id)
            summary["outcomes"].append(
                {"symbol": record["signal"]["symbol"], "status": new_status,
                 "telegram_sent": bool(result.get("sent")) and allowed,
                 "filtered": not allowed})
            summary["lines"].append(
                f"OUTCOME {record['signal']['symbol']} -> {new_status} "
                f"({'posted' if result.get('sent') and allowed else 'dry-run/filtered'})")

    store.save()
    # Refresh journal stats next to the state file (state/stats.json in
    # production) for the web layer. Never let stats break a scan run.
    try:
        from stats import compute_stats
        state_dir = Path(state_path).parent
        stats = compute_stats(state_path, proof_log,
                              state_dir / "backtest-results.json")
        (state_dir / "stats.json").write_text(json.dumps(stats, indent=2) + "\n")
        summary["stats_path"] = str(state_dir / "stats.json")
    except Exception as exc:
        summary["errors"].append(f"stats refresh: {exc}")
    return summary


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="SEV Radar live scheduler")
    ap.add_argument("--once", action="store_true", help="single pass then exit (cron mode)")
    ap.add_argument("--interval-minutes", type=float, default=15)
    ap.add_argument("--watchlist", default=str(ROOT / "config/watchlist.json"))
    ap.add_argument("--state", default=str(ROOT / "state/sev-radar-state.json"))
    ap.add_argument("--proof-log", default=str(ROOT / "state/proof-log.jsonl"))
    ap.add_argument("--min-rr", type=float, default=3.0)
    ap.add_argument("--only", help="only scan symbols containing this text")
    ap.add_argument("--telegram", action="store_true",
                    help="actually send Telegram alerts (needs env token/chat)")
    ap.add_argument("--preferences",
                    help="preferences JSON filtering PRIVATE/user Telegram "
                         "sends (proof log/tracking unaffected). Omit for "
                         "the public proof run, which posts everything.")
    ap.add_argument("--chat-id",
                    help="override Telegram chat id (private user chat); "
                         "default is SEV_TELEGRAM_CHAT_ID env")
    ap.add_argument("--chart-dir", default=str(ROOT / "state/charts"),
                    help="directory for alert chart snapshots")
    args = ap.parse_args(argv)

    load_env()
    preferences = load_preferences(args.preferences) if args.preferences else None
    watchlist = load_watchlist(args.watchlist)
    if args.only:
        watchlist = [e for e in watchlist
                     if args.only.lower() in (e["symbol"] + e.get("display", "")).lower()]

    while True:
        stamp = datetime.now(timezone.utc).isoformat(timespec="seconds")
        print(f"=== SEV Radar scan {stamp} ({len(watchlist)} markets, "
              f"telegram={'live' if args.telegram else 'dry-run'}) ===")
        summary = run_once(watchlist, args.state, args.proof_log,
                           telegram=args.telegram, min_rr=args.min_rr,
                           preferences=preferences, chat_id=args.chat_id,
                           chart_dir=args.chart_dir)
        for line in summary["lines"]:
            print(line)
        print(f"scanned={summary['scanned']} alerts={len(summary['alerts'])} "
              f"deduped={len(summary['deduped'])} stale-skipped={len(summary['stale'])} "
              f"filtered={len(summary['filtered'])} outcomes={len(summary['outcomes'])} "
              f"errors={len(summary['errors'])}")
        if args.once:
            return 0 if summary["scanned"] else 1
        time.sleep(args.interval_minutes * 60)


if __name__ == "__main__":
    sys.exit(main())
