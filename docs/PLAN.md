# SEV Radar — Plan

## Positioning
"SEV Radar" = SEV framework automated as a scanner + public proof.
Differentiator vs generic bias radars: entry-model levels (QM/SNRC1),
engulfing-zone return projection, DOL + RR printed on every alert,
and a public proof log that posts losses too. Brand: Blxkhearted Xvn,
anonymous, BX black/red. Proof group: t.me/BlxkheartedSEV.

## MVP (done, v0.1)
- [x] Rules engine: storyline, CRT, breakout, engulfing, QM, SNRC1, DOL, RR, grades
- [x] Telegram alert format + dry-run send + append-only proof log
- [x] Landing page + demo scan API + tests + demo data

## Phase 1 — Proof before product (next 2–4 weeks)
1. Live data adapters (read-only, public where possible):
   - [x] Deriv synthetics + frxXAUUSD (public WS, no token)
   - [x] Binance spot klines BTC/ETH/SOL (data-api.binance.vision mirror)
   - [x] Forex majors + indices + metals via Deriv public WS (37-market
     watchlist, symbols verified live 2026-12-14; category/tier fields;
     stale-candle gate so weekend/closed markets never alert stale)
   - [x] BOOM/CRASH 500/1000/300N/150N (verified live)
2. [x] Scheduler: D1→H4→M15 + H4→H1→M15 chains, --once cron mode or
   15-min loop; 48h dedupe (same symbol/model/level = one alert).
   [x] Any 3-TF chain incl. W1→D1 and H4/H1→M5/M1 cascades (config only);
   [x] recurring 15-min cron posting to the proof group.
3. [x] Outcome tracker: pending-retest → triggered → DOL/SL/expired,
   conservative same-candle rule, outcome posts + proof-log events.
   [x] Journal stats by grade/model/market/direction/MSNR freshness
     (`scanner/stats.py` → `state/stats.json`, schema in
     `docs/STATS-SCHEMA.md`; sample still tiny, no claims yet).
4. [x] Chart snapshots on alerts (stdlib PNG/SVG: candles, engulfing
   zone, entry/SL/DOL, fresh-solid vs unfresh-dashed MSNR SNR levels;
   Telegram sendPhoto + caption, text fallback; `state/charts/`).
   [x] MSNR levels in scanner (A/V + OC/GAP, freshness lifecycle,
   SBR/RBS/GAP grade-B confirmation models, opposing-level check).
   [x] Walk-forward backtest (`scanner/backtest.py`, no lookahead,
   costs, R stats; first run negative — `docs/BACKTEST.md`).
   [x] Per-user alert preferences (`--preferences`, quiet hours WAT;
   proof group always gets everything).
5. Hand-validation loop: compare scanner QM/SNRC vs hand-marked charts weekly;
   tune swing/engulfing params; log false positives.

Gate to charge: 30+ timestamped public alerts, outcomes posted,
grade-A hit-rate/RR journaled honestly (whatever it is).

## Phase 2 — Product
- Accounts + Telegram linking (one account, one Telegram), watchlists
  (preferences filtering exists scanner-side), custom price alerts,
  replay mode (step through history candle by candle).
- Waitlist → real provider; payments via a Nigeria-friendly rail
  (evaluate Grey-compatible / card processors; no BVN-mandatory services).
- Pricing shape: Free (public proof, delayed), Radar (real-time alerts),
  Radar Pro (all markets + replay). Price after proof gate, not before.
- Deploy: static landing on Vercel (sev-radar project); scanner worker
  on cron/scheduled job on this machine first, VPS later; secrets in env only.

## Phase 3 — Moat
- SEV playbook integration (alert → lesson link), backtest journal exports,
  TradingView/Deriv chart dock extension for price alerts,
  community leaderboard of journaled (not cherry-picked) results.

## Rules / guardrails
- Education only, not financial advice, on every surface.
- No accuracy % claims without the proof-log sample behind them.
- No trade execution, no custody, no account access.
- Original code/copy/design; competitor sites are category reference only.
- Anonymity: BX brand only, no real photo/name on public surfaces.
