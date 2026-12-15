#!/usr/bin/env python3
"""
Per-user alert preferences for SEV Radar.

The public proof group (t.me/BlxkheartedSEV) always gets every Grade
A/B alert — that is the proof. Preferences filter only PRIVATE/user
alerts (scheduler --preferences, optionally --chat-id for the user's
own chat), so a user can say "only forex + indices, grade A, RR>=5,
no alerts 23:00-06:00 WAT" without hiding anything from the proof log.

Preferences JSON shape (see config/preferences.example.json):
{
  "markets": ["EURUSD", "GER40"],        // display names or symbols; [] = all
  "categories": ["forex", "indices"],    // [] = all
  "tiers": [1],                          // [] = all
  "min_grade": "A",                      // "A" or "B"
  "min_rr": 5.0,
  "directions": ["buy", "sell"],         // [] = both
  "quiet_hours_wat": {"enabled": true, "start": "23:00", "end": "06:00"}
}
Quiet hours are Africa/Lagos (WAT = UTC+1 year-round, no DST) and may
wrap past midnight. During quiet hours private alerts are suppressed
(not queued); the proof group still posts and the outcome still tracks.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

WAT = timezone(timedelta(hours=1), "WAT")
_GRADE_RANK = {"A": 2, "B": 1, "no-trade": 0}

DEFAULTS = {
    "markets": [],
    "categories": [],
    "tiers": [],
    "min_grade": "B",
    "min_rr": 0.0,
    "directions": [],
    "quiet_hours_wat": {"enabled": False, "start": "23:00", "end": "06:00"},
}


def load_preferences(path: str | Path) -> dict:
    raw = json.loads(Path(path).read_text())
    prefs = {**DEFAULTS, **raw}
    quiet = {**DEFAULTS["quiet_hours_wat"], **(raw.get("quiet_hours_wat") or {})}
    prefs["quiet_hours_wat"] = quiet
    if prefs["min_grade"] not in ("A", "B"):
        raise ValueError(f"min_grade must be 'A' or 'B', got {prefs['min_grade']!r}")
    return prefs


def _minutes(hhmm: str) -> int:
    hh, mm = str(hhmm).split(":")
    return int(hh) * 60 + int(mm)


def in_quiet_hours(prefs: dict, now_epoch: float) -> bool:
    quiet = prefs.get("quiet_hours_wat") or {}
    if not quiet.get("enabled"):
        return False
    start, end = _minutes(quiet.get("start", "23:00")), _minutes(quiet.get("end", "06:00"))
    if start == end:
        return False
    local = datetime.fromtimestamp(now_epoch, WAT)
    cur = local.hour * 60 + local.minute
    if start < end:
        return start <= cur < end
    return cur >= start or cur < end  # wraps past midnight


def matches_preferences(sig, watch_entry: dict, prefs: dict,
                        now_epoch: float) -> tuple[bool, list[str]]:
    """(allowed, reasons_it_was_filtered). sig may be a Signal or dict."""
    get = (lambda k, d=None: sig.get(k, d)) if isinstance(sig, dict) else \
        (lambda k, d=None: getattr(sig, k, d))
    reasons = []

    markets = [str(m).lower() for m in prefs.get("markets") or []]
    if markets:
        names = {str(watch_entry.get("display", "")).lower(),
                 str(watch_entry.get("symbol", "")).lower(),
                 str(get("symbol") or "").lower()}
        if not names & set(markets):
            reasons.append(f"market {get('symbol')} not in preferences")

    categories = [str(c).lower() for c in prefs.get("categories") or []]
    if categories and str(watch_entry.get("category", "")).lower() not in categories:
        reasons.append(f"category {watch_entry.get('category')} not in preferences")

    tiers = prefs.get("tiers") or []
    if tiers and watch_entry.get("tier") not in tiers:
        reasons.append(f"tier {watch_entry.get('tier')} not in preferences")

    if _GRADE_RANK.get(get("grade"), 0) < _GRADE_RANK.get(prefs.get("min_grade", "B"), 1):
        reasons.append(f"grade {get('grade')} below min {prefs.get('min_grade')}")

    min_rr = float(prefs.get("min_rr") or 0)
    if min_rr and (get("rr") is None or get("rr") < min_rr):
        reasons.append(f"RR 1:{get('rr')} below min 1:{min_rr:g}")

    directions = [str(d).lower() for d in prefs.get("directions") or []]
    if directions and str(get("direction", "")).lower() not in directions:
        reasons.append(f"direction {get('direction')} not in preferences")

    if in_quiet_hours(prefs, now_epoch):
        q = prefs["quiet_hours_wat"]
        reasons.append(f"quiet hours WAT {q['start']}-{q['end']}")

    return (not reasons), reasons
