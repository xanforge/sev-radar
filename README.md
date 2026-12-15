# SEV Radar

Original scanner built on **SEV (Structure Engulfing Volume)** by Blxkhearted Xvn.
Conceptually in the same category as other structure/bias radar tools
(top-down bias → confirmation → Telegram alert), but the rules, models,
copy, design and code here are SEV's own: storyline/CRT gate, MSNR key
levels, engulfing zones, QM/SNRC1/GAP/SBR/RBS entry models, DOL targets,
public proof log.

**Live:** https://sev-radar.vercel.app · **Chart:** https://sev-radar.vercel.app/chart

**No storyline = no trade. Analysis projects what has not happened yet.**

**v1.1 features:** server alerts + history + Telegram/webhook delivery, trade journal with R-tracking/stats/CSV, sandboxed SEV Script, Deribit options chain + greeks, economic calendar, rule-based SEV coach, copy alerts with public proof links — see `docs/FEATURES.md`.

## What's built (premium chart, multi-provider feeds, server-side tiers)

- `scanner/sev_radar.py` — pure-Python (stdlib) rules engine:
  - HTF storyline detection (fresh key-level tap/rejection/close beyond)
  - CRT detection (range sweep + close back inside)
  - External breakout confirmation one TF lower (body close, wicks ignored)
  - **MSNR levels** (`detect_msnr_levels`): Classic A/V (opposite candles)
    and OC/GAP (same-direction) key levels with freshness lifecycle —
    fresh until a wick touch (unfresh), body break flips it fresh to the
    other side (SBR/RBS), max 2 uses then discarded. Fresh levels feed
    the storyline key level, DOL selection and the opposing-level check
    (fresh level blocking the path to DOL warns, caps grade, or skips).
  - Engulfing / OC-engulfing zone detection after breakout
  - Entry models: QM (apex/left-shoulder), SNRC1 (return to broken
    level), GAP/SBR/RBS confirmation models (grade B cap)
  - DOL = nearest untaken liquidity pool beyond entry in the trade
    direction (CRT range side / HTF swing / fresh MSNR level);
    **geometry gate everywhere: sell SL > entry > TP, buy SL < entry < TP**,
    RR from signed reward only (see bug note below)
  - Volume expansion check, transparent 0–100 score with printed reasons
  - Telegram alert formatter + append-only proof log (JSONL);
    send is **dry-run by default**, real send needs env token/chat
- `scanner/feeds.py` — live read-only candles: Deriv public WebSocket
  (no token) and Binance public klines via data-api.binance.vision.
  Closed candles only for scans. **Staleness gate**: forex/indices/metals
  close nights/weekends — overnight closure warns in the scan line,
  a latest-closed candle older than the category limit (26h intraday,
  4d daily; tight limits for 24/7 synthetics/crypto) is scanned and
  reported but **never alerted**.
- `config/watchlist.json` — **37 markets** (all Deriv symbols verified
  live via `active_symbols` + M15 candles 2026-12-14): synthetics
  (R_25/50/75/100, 1HZ100V), BOOM/CRASH 500/1000/300N/150N, metals
  XAU/XAG, forex majors (EURUSD…GBPJPY), indices (GER40=OTC_GDAXI,
  US30, NAS100, SPX500, UK100, JP225, AUS200, Euro50, France40),
  BTC/ETH/SOL. Each entry has `category` + `tier` (1 core, 2 extended).
  Chains are any 3 TF labels — SEV cascades W1→D1, D1→H4, H4/H1 setups
  confirming M5/M1 all work (e.g. `["W1","D1","H4"]`, `["H4","H1","M5"]`).
- `scanner/scheduler.py` — scan loop/cron pass, 48h dedupe, proof log,
  geometry + staleness defense-in-depth before any alert/proof/Telegram,
  Telegram dry-run by default, `--telegram` to post. Alerts attach a
  **chart snapshot** (`state/charts/*.png`, entry-TF candles + engulfing
  zone + entry/SL/DOL + fresh-solid/unfresh-dashed SNR levels) via
  sendPhoto with caption, text fallback. `--preferences` + `--chat-id`
  filter private/user alerts (proof group/log always get everything).
  Refreshes `state/stats.json` after each run.
- `scanner/chart.py` — stdlib PNG encoder + SVG renderer (no PIL).
- `scanner/backtest.py` — walk-forward backtest, strictly no lookahead
  (HTF/MTF alignment by close timestamp), pending-retest fills,
  spread/slippage/fee costs, SL-first same-candle rule, R stats by
  market/grade/model/direction/MSNR freshness. Live history (cached to
  gitignored `data/cache/`) or CSV. Results: `state/backtest-results.json`
  + `docs/BACKTEST.md` — read the caveats before quoting any number.
- `scanner/stats.py` — journal stats from state + proof log →
  `state/stats.json` (schema: `docs/STATS-SCHEMA.md`). Voided
  wrong-geometry alerts excluded from rates, counted separately.
- `scanner/preferences.py` + `config/preferences.example.json` —
  per-user filters: markets/categories/tiers, min grade, min RR,
  directions, quiet hours (WAT).
- `scanner/tracker.py` — outcome tracking pending-retest → triggered →
  DOL/SL/expired (same-candle SL+TP counts SL first), outcome posts,
  `--void-invalid` migration for wrong-geometry records.
- `scanner/server.py` — stdlib dev server: landing page + `/api/demo-scan`
- `site/` — landing page (web layer; separate ownership)
- `data/` — synthetic demo candles modelled on the 2026-12-14 GER40-style
  outlook. Not live data.
- `tests/` — 56 unit tests, all passing (incl. geometry regression tests
  using the exact 2026-12-14 wrong alerts, MSNR freshness lifecycle,
  backtest no-lookahead, stale-no-alert).

## Run it

```bash
cd sev-radar
python3 -m unittest discover -s tests -v
python3 scanner/sev_radar.py --symbol GER40-DEMO \
  --htf data/sample_htf_d1.csv --mtf data/sample_mtf_h4.csv \
  --ltf data/sample_ltf_m15.csv

# Live scan (needs websockets for Deriv: pip install -r requirements.txt)
python3 scanner/scheduler.py --once            # dry-run, sends nothing
python3 scanner/scheduler.py --once --telegram # post alerts/results (cron)
python3 scanner/scheduler.py --once --telegram \
  --preferences config/preferences.example.json --chat-id <private-chat-id>

# Backtest + stats
python3 scanner/backtest.py --markets 1HZ100V,R_100,XAUUSD,GER40,EURUSD,BOOM500 --md docs/BACKTEST.md
python3 scanner/stats.py
```

Demo output: SELL, storyline+CRT, Grade A, QM entry 25367.33,
SL 25387.33, DOL 24883.43, RR 1:24.2, status pending-retest.

## Telegram

- Public proof group: https://t.me/BlxkheartedSEV
- Bot alerts: full setup in `docs/TELEGRAM-BOT.md` (BotFather → add bot
  as group admin → token into gitignored `.env` → `--telegram`).
  Never commit or paste real tokens.

## Bug note (2026-12-14, fixed)

The first expanded-watchlist run posted 6 alerts with TP/DOL on the
wrong side of entry (EURUSD/GBPUSD/AUDUSD/NZDUSD sells, BOOM500/USDCHF
buys): DOL picked the absolute CRT-range/swing side even when entry sat
outside it, and `abs()` RR masked the wrong side as huge reward. Fixed
with correct-side nearest-pool DOL, signed RR, and geometry validation
in scan/scheduler/tracker/backtest, plus regression tests using the
exact posted cases. The 6 records are marked `invalidated-bug` in state
(proof log history unedited, stats exclude them); a public correction
belongs in the proof group. 2 alerts from that run were geometrically
valid (Volatility 100 (1s) sell, CRASH300N buy).

## Honest limits

- QM/SNRC/MSNR detection from raw candles is heuristic; validate against
  hand-marked charts and journal by grade/model/freshness before
  charging anyone. First backtest (6 markets, ~3 weeks M15) is negative:
  19 signals, 15 closed, 6.7% winrate, -16.0R total — see
  `docs/BACKTEST.md`. That is a smoke test of the heuristic, not proof
  it works; do not market performance from it.
- Deriv public history caps at ~2000 candles/request; Binance at 1000.
- Storyline/CRT/breakout detection looks back a few HTF/MTF bars;
  still heuristic — journal false positives against hand charts.
- Score is transparency, not probability. No accuracy claims until the
  proof log has a real sample (target: 30+ timestamped alerts with outcomes).
- Education only — not financial advice. No trade execution, ever, in this product.


## Monetization

Free / Radar $25mo·$60qtr / Pro $50·$125 (NGN/EUR/GBP equivalents),
7-day no-card Radar trial, BX referral (+7d both on first verified
payment), manual Grey/bank payment with proof verification, aggregate
funnel analytics and an admin revenue dashboard. No performance claims
below the 30-alert proof gate. Detail: `docs/MONETIZATION.md`.

## Chart tiers

Free basic chart (Deriv + Binance, core timeframes, 300 candles), Radar
(all public providers, compare/screener/depth/replay/multi-pane/templates),
and Radar Pro (backtest sweep, paper/journal, funding/options/global,
orderflow, export/share). Owner is lifetime Pro. Premium market data and
synced premium bundles are gated server-side in `lib/access.js`, not only
hidden in the UI. See `docs/CHARTING.md` for providers and honest
unavailable-data labels.

## License

Proprietary — © Blxkhearted Xvn. All rights reserved. Published for
transparency and proof of work; no permission to copy, redistribute or
sell this code or the SEV Radar service without written consent.
