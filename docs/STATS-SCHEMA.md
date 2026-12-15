# SEV Radar — stats.json schema

`scanner/stats.py` computes journal stats from `state/sev-radar-state.json`
+ `state/proof-log.jsonl` and writes **`state/stats.json`** (the scheduler
also refreshes it after every run, next to the state file). The web layer
consumes this file; this document is the contract. Nothing here is
hand-entered.

```bash
python3 scanner/stats.py            # writes state/stats.json, prints it
```

## Shape

```jsonc
{
  "generated_at": "2026-12-14T22:40:00+00:00",   // ISO UTC
  "source": {"state": ".../sev-radar-state.json", "proof_log": ".../proof-log.jsonl"},
  "overall": { /* bucket, see below */ },
  "voided_invalid_bug": 6,          // wrong-geometry alerts voided in state;
                                    // excluded from every rate, counted here
  "by_market":    {"EURUSD": {/* bucket */}, ...},
  "by_category":  {"forex": {}, "indices": {}, "synthetics": {}, ...},
  "by_grade":     {"A": {}, "B": {}},
  "by_model":     {"QM": {}, "SNRC1": {}, "SBR": {}, "RBS": {}, "GAP": {}},
  "by_direction": {"buy": {}, "sell": {}},
  "by_freshness": {"fresh": {}, "unfresh": {}, "unknown": {}},  // MSNR entry level
  "proof_log": {
    "alert_events": 9,              // append-only log lines (incl. voided:
                                    // history is never edited)
    "outcome_events": 0,
    "outcomes_by_status": {"tp-hit": 0, "sl-hit": 0, "expired": 0}
  },
  "sample_note": "Only N resolved alert(s) so far — too small for any accuracy claim...",
  "backtest": {                     // null until state/backtest-results.json exists
    "generated_at": "...",
    "params": {"count_requested": 2000, "min_rr": 3.0, "step": 1,
               "spread_bps": 2.0, "slippage_bps": 1.0, "fee_r": 0.02, ...},
    "markets": ["BOOM500", "EURUSD", "GER40", "Volatility 100", ...],
    "overall": {/* backtest bucket, see docs/BACKTEST.md */},
    "by_grade": {}, "by_model": {}, "by_freshness": {},
    "caveats": ["Heuristic scanner...", ...]
  }
}
```

## Bucket (overall and every by_* group)

```jsonc
{
  "alerts": 2,               // Grade A/B alerts recorded (voided excluded)
  "pending_retest": 2,       // waiting for price to return to entry
  "triggered_open": 0,       // filled, neither DOL nor SL yet
  "triggered_total": 0,      // ever filled (incl. later resolved)
  "tp_hit": 0, "sl_hit": 0, "expired": 0,
  "resolved": 0,             // tp_hit + sl_hit
  "winrate": null,           // tp/resolved; null when resolved == 0.
                             // Pending/expired NEVER fold into the rate.
  "avg_rr_alerted": 53.5,    // mean RR as alerted (signed, geometry-valid)
  "realized_r_total": null,  // tp = +RR alerted, sl = -1R; expired-after-
                             // trigger has no honest exit price, contributes
                             // no R and is only counted
  "realized_r_avg": null,
  "profit_factor_r": null    // gross win R / gross loss R; null if no losses
}
```

## Honesty rules for consumers

- Show `sample_note` (or equivalent) wherever a winrate is displayed;
  no accuracy claim below 30 resolved alerts.
- `proof_log.alert_events` can exceed `overall.alerts` by
  `voided_invalid_bug` — voided alerts stay in the append-only proof
  log (with a public correction), but are excluded from stats.
- Backtest numbers are a short-window heuristic smoke test; always
  carry `backtest.caveats` alongside them (see `docs/BACKTEST.md`).
