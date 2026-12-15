#!/usr/bin/env python3
"""
Journal stats for SEV Radar — computed from the tracker state and the
append-only proof log, never hand-entered.

    python3 scanner/stats.py            # writes state/stats.json, prints it

Shape is documented in docs/STATS-SCHEMA.md (the web layer consumes
state/stats.json; this module is the single source of that shape).

Honesty rules:
- Winrate is tp-hit / (tp-hit + sl-hit) only. Pending, triggered and
  expired alerts are reported separately, never folded into the rate.
- Realized R: tp-hit = +RR as alerted, sl-hit = -1R. Expired-after-
  trigger has no honest exit price in the journal, so it contributes
  no R and is counted, not hidden.
- Small samples say so: `sample_note` flags <30 resolved alerts.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(Path(__file__).parent))


def _bucket(records: list[dict]) -> dict:
    statuses = Counter(r.get("status", "unknown") for r in records)
    tp, sl = statuses.get("tp-hit", 0), statuses.get("sl-hit", 0)
    resolved = tp + sl
    rrs = [r["signal"]["rr"] for r in records
           if isinstance(r.get("signal", {}).get("rr"), (int, float))]
    realized = [r["signal"]["rr"] if r["status"] == "tp-hit" else -1.0
                for r in records if r["status"] in ("tp-hit", "sl-hit")
                and isinstance(r.get("signal", {}).get("rr"), (int, float))]
    gross_win = sum(r for r in realized if r > 0)
    gross_loss = -sum(r for r in realized if r < 0)
    return {
        "alerts": len(records),
        "pending_retest": statuses.get("pending-retest", 0),
        "triggered_open": statuses.get("triggered", 0),
        "triggered_total": sum(1 for r in records if r.get("triggered_at")),
        "tp_hit": tp,
        "sl_hit": sl,
        "expired": statuses.get("expired", 0),
        "resolved": resolved,
        "winrate": round(tp / resolved, 4) if resolved else None,
        "avg_rr_alerted": round(sum(rrs) / len(rrs), 2) if rrs else None,
        "realized_r_total": round(sum(realized), 2) if realized else None,
        "realized_r_avg": round(sum(realized) / len(realized), 3) if realized else None,
        "profit_factor_r": (round(gross_win / gross_loss, 3)
                            if gross_loss > 0 else None),
    }


def _group(records: list[dict], key_fn) -> dict:
    groups: dict[str, list[dict]] = {}
    for r in records:
        groups.setdefault(str(key_fn(r) or "unknown"), []).append(r)
    return {k: _bucket(v) for k, v in sorted(groups.items())}


def _proof_log_counts(path: Path) -> dict:
    counts = {"alert_events": 0, "outcome_events": 0, "outcomes_by_status": {}}
    if not path.exists():
        return counts
    outcomes = Counter()
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            continue
        if event.get("event") == "outcome":
            counts["outcome_events"] += 1
            outcomes[event.get("status", "unknown")] += 1
        elif "signal" in event:
            counts["alert_events"] += 1
    counts["outcomes_by_status"] = dict(sorted(outcomes.items()))
    return counts


def compute_stats(state_path, proof_log_path, backtest_path=None) -> dict:
    state_path, proof_log_path = Path(state_path), Path(proof_log_path)
    records = []
    if state_path.exists():
        records = json.loads(state_path.read_text()).get("records", [])
    # Voided wrong-geometry alerts (invalidated-bug) are excluded from
    # every rate; they are counted separately, never hidden.
    voided = [r for r in records if r.get("status") == "invalidated-bug"]
    records = [r for r in records if r.get("status") != "invalidated-bug"]
    overall = _bucket(records)
    stats = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "source": {"state": str(state_path), "proof_log": str(proof_log_path)},
        "overall": overall,
        "voided_invalid_bug": len(voided),
        "by_market": _group(records, lambda r: r["signal"].get("symbol")),
        "by_category": _group(records, lambda r: r.get("watch", {}).get("category")),
        "by_grade": _group(records, lambda r: r["signal"].get("grade")),
        "by_model": _group(records, lambda r: r["signal"].get("entry_model")),
        "by_direction": _group(records, lambda r: r["signal"].get("direction")),
        "by_freshness": _group(records, lambda r: (
            "fresh" if r["signal"].get("entry_level_fresh") else
            "unfresh" if r["signal"].get("entry_level_fresh") is False
            else "unknown")),
        "proof_log": _proof_log_counts(proof_log_path),
        "sample_note": (
            f"Only {overall['resolved']} resolved alert(s) so far — too small "
            "for any accuracy claim. Target: 30+ timestamped alerts with "
            "outcomes before quoting a hit rate."
            if overall["resolved"] < 30 else
            f"{overall['resolved']} resolved alerts; still journal by grade/model "
            "and report losses alongside wins."),
        "backtest": None,
    }
    if backtest_path and Path(backtest_path).exists():
        try:
            bt = json.loads(Path(backtest_path).read_text())
            stats["backtest"] = {
                "generated_at": bt.get("generated_at"),
                "params": bt.get("params"),
                "markets": sorted((bt.get("markets") or {}).keys()),
                "overall": bt.get("overall"),
                "by_grade": bt.get("by_grade"),
                "by_model": bt.get("by_model"),
                "by_freshness": bt.get("by_freshness"),
                "caveats": bt.get("caveats"),
            }
        except (json.JSONDecodeError, OSError):
            stats["backtest"] = None
    return stats


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="SEV Radar journal stats")
    ap.add_argument("--state", default=str(ROOT / "state/sev-radar-state.json"))
    ap.add_argument("--proof-log", default=str(ROOT / "state/proof-log.jsonl"))
    ap.add_argument("--backtest", default=str(ROOT / "state/backtest-results.json"))
    ap.add_argument("--out", default=str(ROOT / "state/stats.json"))
    args = ap.parse_args(argv)
    stats = compute_stats(args.state, args.proof_log, args.backtest)
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(stats, indent=2) + "\n")
    print(json.dumps(stats, indent=2))
    print(f"\nwrote {out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
