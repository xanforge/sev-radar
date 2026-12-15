# SEV Radar — Backtest results

Generated 2026-12-14T22:40:48.120038+00:00 by `scanner/backtest.py` (walk-forward, no lookahead; see module docstring for method).

Params: count requested 2000 candles/TF, min RR 1:3.0, step 1 LTF bar(s), spread 2.0bps (half per side) + slippage 1.0bps per side, fee 0.02R/trade, pending expiry 72h, open expiry 168h, SL-first same-candle rule.

## Headline (all markets pooled)

- Signals taken: 19 · closed trades: 15 (TP 1 / SL 14 / expired-open 0) · expired pending (never filled): 3 · unresolved at data end: 1
- Winrate (closed trades): 6.7% · avg R / expectancy: -1.068R · total -16.02R · profit factor 0.11 · max drawdown 16.02R

## By market

| Market | LTF candles | LTF range (UTC) | Signals | Closed | Winrate | Avg R | Total R | PF | Max DD (R) |
|---|---|---|---|---|---|---|---|---|---|
| Volatility 100 | 1999 | 2026-11-24 02:45 → 2026-12-14 22:15 | 1 | 0 | n/a | None | 0 | None | 0.0 |
| Volatility 100 (1s) | 1999 | 2026-11-24 02:45 → 2026-12-14 22:15 | 9 | 8 | 12% | -0.716 | -5.73 | 0.257 | 5.73 |
| BOOM500 | 1999 | 2026-11-24 02:45 → 2026-12-14 22:15 | 3 | 2 | 0% | -1.589 | -3.18 | 0.0 | 3.18 |
| XAUUSD | 1312 | 2026-11-24 02:37 → 2026-12-14 21:30 | 3 | 2 | 0% | -1.315 | -2.63 | 0.0 | 2.63 |
| EURUSD | 1388 | 2026-11-24 02:37 → 2026-12-14 22:15 | 2 | 2 | 0% | -1.5 | -3.0 | 0.0 | 3.0 |
| GER40 | 818 | 2026-11-24 07:00 → 2026-12-14 20:00 | 1 | 1 | 0% | -1.485 | -1.49 | 0.0 | 1.49 |

## By grade

| Group | Signals | Closed | Winrate | Avg R | Total R | PF |
|---|---|---|---|---|---|---|
| A | 15 | 12 | 0% | -1.255 | -15.06 | 0.0 |
| B | 4 | 3 | 33% | -0.32 | -0.96 | 0.673 |

## By model

| Group | Signals | Closed | Winrate | Avg R | Total R | PF |
|---|---|---|---|---|---|---|
| QM | 3 | 2 | 0% | -1.29 | -2.58 | 0.0 |
| SNRC1 | 16 | 13 | 8% | -1.034 | -13.44 | 0.128 |

## By direction

| Group | Signals | Closed | Winrate | Avg R | Total R | PF |
|---|---|---|---|---|---|---|
| buy | 11 | 8 | 0% | -1.273 | -10.18 | 0.0 |
| sell | 8 | 7 | 14% | -0.834 | -5.84 | 0.253 |

## By entry-level freshness (MSNR)

| Group | Signals | Closed | Winrate | Avg R | Total R | PF |
|---|---|---|---|---|---|---|
| fresh | 12 | 9 | 11% | -0.887 | -7.99 | 0.199 |
| unknown | 7 | 6 | 0% | -1.339 | -8.03 | 0.0 |

Models/grades with zero signals in this window are omitted from the breakdowns (GAP/SBR/RBS are grade-B confirmation models behind QM/SNRC1 priority).

## Caveats — read before quoting any number

- Heuristic scanner: QM/SNRC1/engulfing detection from raw candles is approximate and not yet validated against hand-marked charts.
- Short history: Deriv public feed caps at ~2000 candles/request (~3 weeks of M15); Binance at 1000. Sample sizes are small and regime-dependent — not a performance claim.
- Costs are modelled (half-spread+slippage per side, flat fee in R), not broker fills. Real spread on indices/boom-crash varies by session. SL distances are often tiny, so modelled costs can push a stopped trade beyond -1R.
- One trade at a time per market, 48h dedupe, SL-first same-candle rule: deliberately conservative, still not live execution.
- Past simulated results do not predict future results. Education only — not financial advice.

Full trade list: `state/backtest-results.json`. Re-run: `python3 scanner/backtest.py --markets <list> --md docs/BACKTEST.md`.
