#!/usr/bin/env python3
"""
Dedupe + outcome tracking for SEV Radar alerts.

State lives in one JSON file (default state/sev-radar-state.json):
  {
    "seen":    {dedupe_key: epoch_first_alerted},
    "records": [ {id, key, entry(watchlist), signal, status,
                  created_at, triggered_at, outcome_at, note} ]
  }

Status flow: pending-retest -> triggered -> tp-hit | sl-hit
             pending-retest -> expired (never returned to entry in time)
             triggered      -> expired (open too long, neither level hit)

Rules that keep the proof honest:
- Same symbol/direction/model/entry bucket inside the TTL = one alert.
- A candle that touches both SL and TP counts as SL first (conservative).
- Outcomes are appended to the proof log, never edited away.
"""
from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path

OPEN_STATUSES = ("pending-retest", "triggered")
VOID_STATUS = "invalidated-bug"
PENDING_EXPIRY_HOURS = 72
TRIGGERED_EXPIRY_HOURS = 24 * 7
DEDUPE_TTL_HOURS = 48


def dedupe_key(sig) -> str:
    entry_bucket = f"{sig.entry:.4g}" if sig.entry else "none"
    raw = "|".join([sig.symbol, sig.direction, sig.entry_model or "-",
                    entry_bucket, sig.timeframe_chain])
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


class StateStore:
    def __init__(self, path: str | Path):
        self.path = Path(path)
        if self.path.exists():
            self.data = json.loads(self.path.read_text())
        else:
            self.data = {"seen": {}, "records": []}
        self.data.setdefault("seen", {})
        self.data.setdefault("records", [])

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.data, indent=2))
        tmp.replace(self.path)

    # ------------------------------------------------------------- dedupe
    def is_duplicate(self, key: str, now: float | None = None,
                     ttl_hours: float = DEDUPE_TTL_HOURS) -> bool:
        now = time.time() if now is None else now
        seen_at = self.data["seen"].get(key)
        return seen_at is not None and (now - seen_at) < ttl_hours * 3600

    def mark_seen(self, key: str, now: float | None = None):
        self.data["seen"][key] = time.time() if now is None else now

    # ------------------------------------------------------------- records
    def add_record(self, watch_entry: dict, sig, now: float | None = None) -> dict:
        now = time.time() if now is None else now
        record = {
            "id": dedupe_key(sig) + f"-{int(now)}",
            "key": dedupe_key(sig),
            "watch": watch_entry,
            "signal": sig.to_dict(),
            "status": "pending-retest",
            "created_at": now,
            "triggered_at": None,
            "outcome_at": None,
            "note": "",
        }
        self.data["records"].append(record)
        return record

    def open_records(self) -> list[dict]:
        return [r for r in self.data["records"] if r["status"] in OPEN_STATUSES]


def geometry_ok(signal: dict) -> tuple[bool, str]:
    """Sell SL > entry > TP; buy SL < entry < TP (dict-signal version)."""
    direction = signal.get("direction")
    entry, sl, tp = (signal.get("entry"), signal.get("stop_loss"),
                     signal.get("take_profit"))
    if direction not in ("buy", "sell") or None in (entry, sl, tp):
        return False, "missing/invalid direction or levels"
    if direction == "sell" and not (sl > entry > tp):
        return False, f"sell need SL>entry>TP, got SL {sl} entry {entry} TP {tp}"
    if direction == "buy" and not (sl < entry < tp):
        return False, f"buy need SL<entry<TP, got SL {sl} entry {entry} TP {tp}"
    return True, ""


def void_invalid_records(state_path, note: str | None = None) -> list[dict]:
    """Migration: mark open records with wrong-side geometry as
    invalidated-bug (proof log history is NOT edited; stats exclude
    voided). Also clears their dedupe keys so a corrected setup can
    re-alert. Returns the voided records."""
    store = StateStore(state_path)
    voided = []
    for record in store.data["records"]:
        if record["status"] not in OPEN_STATUSES:
            continue
        ok, reason = geometry_ok(record["signal"])
        if ok:
            continue
        record["status"] = VOID_STATUS
        record["outcome_at"] = time.time()
        record["note"] = note or (
            f"Voided: wrong-side TP/DOL geometry bug ({reason}). "
            "Alert was invalid; do not trade it. Proof log left unedited.")
        store.data["seen"].pop(record.get("key"), None)
        voided.append(record)
    if voided:
        store.save()
    return voided


def _candle_epoch(candle) -> float:
    try:
        return datetime.fromisoformat(candle.time).timestamp()
    except (ValueError, TypeError):
        return 0.0


def evaluate_record(record: dict, candles, now: float | None = None) -> str | None:
    """Advance one open record using candles since it was created.
    Returns the new status if it changed, else None. Mutates record."""
    now = time.time() if now is None else now
    sig = record["signal"]
    old = record["status"]
    ok, reason = geometry_ok(sig)
    if not ok:
        record["status"] = VOID_STATUS
        record["outcome_at"] = now
        record["note"] = f"Voided: wrong-side geometry bug ({reason})."
        return VOID_STATUS if old != VOID_STATUS else None
    direction, entry = sig["direction"], sig["entry"]
    sl, tp = sig["stop_loss"], sig["take_profit"]
    if entry is None or sl is None or tp is None:
        return None
    # Only candles that opened at/after creation count. The candle forming
    # at alert time is excluded: its high/low may predate the alert, and
    # counting it would fake a trigger. Conservative = honest proof.
    relevant = [c for c in candles
                if _candle_epoch(c) >= record["created_at"]]

    for c in relevant:
        if record["status"] == "pending-retest":
            touched = c.high >= entry if direction == "sell" else c.low <= entry
            if touched:
                record["status"] = "triggered"
                record["triggered_at"] = _candle_epoch(c) or now
            else:
                continue
        if record["status"] == "triggered":
            hit_sl = c.high >= sl if direction == "sell" else c.low <= sl
            hit_tp = c.low <= tp if direction == "sell" else c.high >= tp
            if hit_sl and hit_tp:
                record["status"] = "sl-hit"
                record["note"] = "SL and TP touched in same candle; counted SL first (conservative)."
            elif hit_sl:
                record["status"] = "sl-hit"
                record["note"] = "SL hit. Trade done — no moving SL, no revenge re-entry."
            elif hit_tp:
                record["status"] = "tp-hit"
                record["note"] = "DOL reached."
            if record["status"] in ("sl-hit", "tp-hit"):
                record["outcome_at"] = _candle_epoch(c) or now
                break

    if record["status"] == "pending-retest" and \
            now - record["created_at"] > PENDING_EXPIRY_HOURS * 3600:
        record["status"] = "expired"
        record["outcome_at"] = now
        record["note"] = f"Price never returned to entry within {PENDING_EXPIRY_HOURS}h. No chase."
    elif record["status"] == "triggered" and record["triggered_at"] and \
            now - record["triggered_at"] > TRIGGERED_EXPIRY_HOURS * 3600:
        record["status"] = "expired"
        record["outcome_at"] = now
        record["note"] = "Triggered but neither DOL nor SL hit inside the window; closed as expired."

    return record["status"] if record["status"] != old else None


def format_outcome(record: dict) -> str:
    sig = record["signal"]
    icon = {"tp-hit": "✅ DOL HIT", "sl-hit": "🛑 SL HIT",
            "expired": "⌛ EXPIRED", "triggered": "🎯 TRIGGERED"}.get(
                record["status"], record["status"].upper())
    lines = [
        f"📡 SEV RADAR RESULT — {sig['symbol']} {sig['direction'].upper()} {icon}",
        f"Model: {sig['entry_model']} entry {sig['entry']} | SL {sig['stop_loss']} "
        f"| DOL/TP {sig['take_profit']} | RR 1:{sig['rr']} | Grade {sig['grade']}",
        f"Alerted: {datetime.fromtimestamp(record['created_at'], timezone.utc).isoformat()}",
    ]
    if record.get("note"):
        lines.append(record["note"])
    lines.append("Posted win or lose. Education only — not financial advice.")
    return "\n".join(lines)


def append_outcome_event(record: dict, proof_log: str | Path):
    event = {"event": "outcome", "record_id": record["id"],
             "status": record["status"], "note": record.get("note", ""),
             "signal": record["signal"],
             "logged_at": datetime.now(timezone.utc).isoformat()}
    p = Path(proof_log)
    p.parent.mkdir(parents=True, exist_ok=True)
    with open(p, "a") as fh:
        fh.write(json.dumps(event) + "\n")
    return event


if __name__ == "__main__":
    import argparse
    import sys
    ap = argparse.ArgumentParser(description="SEV Radar tracker utilities")
    ap.add_argument("--void-invalid", action="store_true",
                    help="void open records with wrong-side geometry "
                         "(marks invalidated-bug; proof log untouched)")
    ap.add_argument("--state", default=str(
        Path(__file__).resolve().parents[1] / "state/sev-radar-state.json"))
    args = ap.parse_args()
    if args.void_invalid:
        voided = void_invalid_records(args.state)
        for r in voided:
            sig = r["signal"]
            print(f"VOID {r['id']} {sig['symbol']} {sig['direction']} "
                  f"entry {sig['entry']} SL {sig['stop_loss']} TP {sig['take_profit']}")
        print(f"voided {len(voided)} record(s)")
        sys.exit(0)
    ap.print_help()
