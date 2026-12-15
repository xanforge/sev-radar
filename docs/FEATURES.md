# SEV Radar features (v1.1)

Live streaming already existed (public WebSocket feeds + authenticated
server poll for credential brokers, honest LIVE/DELAYED badge) and is
unchanged. Everything below is new in v1.1. Tier gating is enforced
server-side in `lib/access.js` + `lib/feature-routes.js`; hiding a
button is never the enforcement. Owner = lifetime Pro.

## Alerts (local free · server Radar)
- Local price alerts (free, 3): cross/above/below, sound, browser
  notification, Android native notification, local history.
- Server alerts (Radar, 50; Pro 100): persisted on the account in the
  Blob/Supabase store (`db.alerts`), with alert history (`db.alertHistory`,
  delivery results recorded per channel).
- Delivery: in-app history always; Telegram to the account's own linked
  Telegram id via the existing bot (needs `TELEGRAM_BOT_TOKEN`, already
  configured in production); webhook = https POST JSON, SSRF-guarded
  (no localhost/private/link-local/metadata hosts, no credentials,
  redirects not followed, 5s timeout).
- Checking: on chart poll ("Check now" / page-open polling) and by
  `GET|POST /api/cron/alerts` (`CRON_SECRET`). Vercel Hobby cron is
  daily-only, so the bundled cron is a daily backstop at 03:15 UTC.
  **Honest gap:** minute-level push while every tab is closed needs an
  external scheduler (any free cron service) hitting
  `/api/cron/alerts` with the `x-cron-secret` header, or a Vercel Pro
  plan for frequent crons. No fake "instant push" is claimed.
- API: `GET|POST /api/alerts`, `POST /api/alerts/check`,
  `PUT /api/alerts/delivery`, `POST /api/alerts/:id/rearm|delete`.

## Trade journal (basics free · R stats/CSV Pro)
- Entries: market/source/symbol/TF, direction, status
  (planned/open/closed/cancelled), entry/stop/target/exit, model, grade,
  tags, note. Geometry validated (stop on the correct side).
- Planned RR and realised R-multiple computed server-side.
- Free: 20 entries, synced when logged in (local offline copy merges).
  Radar: 500. Pro: 5000 + stats (win rate, expectancy R, profit factor,
  max drawdown R, worst loss streak, by-model) + CSV export.
  Stats say "sample too small" under 30 closed trades.
- API: `GET|POST /api/journal`, `PATCH|DELETE /api/journal/:id`,
  `GET /api/journal/export.csv` (Pro).

## SEV Script (run free/local · sync Radar)
Pine-style mini-language, hand-written tokenizer/Pratt parser/series
evaluator in `site/js/sev-features.js`. **No eval/Function, no property
access, no loops, no I/O** — sandbox escapes are rejected by the parser
and covered by tests. Series: `open high low close volume`. Functions:
`sma ema rsi atr highest lowest crossover crossunder abs plot
alertcondition`, arithmetic/comparison/`and`/`or`/`not`, assignments,
`//` comments. Plots draw in the Script panel (main chart stays clean
by default); fired alertconditions notify in-app/Android. Radar/Pro can
save/sync scripts (`GET|POST /api/scripts`, validated server-side).

## Options data (Pro)
Deribit public API expanded from top-30 summaries to the full chain:
expiry → strike grid with call/put mark, IV, open interest, put/call OI
ratio, average IV, approximate max pain, days to expiry. Greeks
(delta/gamma/vega/theta/rho) come from the per-instrument public ticker
(book summaries don't carry them — labelled, never invented):
`GET /api/candles?mode=options&source=deribit&symbol=BTC|ETH[&instrument=BTC-…-C]`.

## Economic calendar (free)
`GET /api/calendar`: public weekly calendar feed when reachable
(source labelled `public-feed`), otherwise a curated recurring schedule
(NFP, CPI, FOMC 2026/2027 dates, ECB/BoE cycles, retail sales, ISM)
labelled `curated-schedule` + `estimated` with a verify warning.
Actuals are never invented. Impact filter in the Calendar panel; the
coach uses high-impact events within 4h as an event-risk check.

## SEV coach (basics free · journal-aware Pro)
Deterministic rule-based coach — **explicitly not an AI model**, no
external API key. `POST /api/coach` checks: storyline gate (no
storyline = no trade), entry-model presence, RR vs your floor,
invalidation, high-impact event risk, position risk %, and (Pro)
journal expectancy/win-rate/drawdown/streak with sample-size honesty.
Verdicts: `plan`, `plan-with-caution`, `wait`, `skip`, `no-trade`,
with next actions.

## Copy alerts (feed free · publish/follow Radar)
Publish the current SEV setup as a copy alert with a public proof link
(`/proof?id=…`), copy-ready alert text, public subscriber feed
(`GET /api/copy-feed`), follow/unfollow, close/delete your own.
Geometry validated (buy: SL < entry < TP; sell mirrored), planned RR
computed. This is alert sharing with timestamped proof — **not**
copy-trading execution; nobody trades anyone's account.
API: `GET|POST /api/copy-alerts`, `POST /api/copy-alerts/:id/follow|close|delete`,
`GET /api/proof/:id`.

## Mobile polish
New Coach/Script/Calendar/Copy panels in desktop rail + mobile nav
(2-row touch nav, safe-area padding), 44px touch targets, 16px inputs
(no iOS focus zoom), scrollable tables, stacked coach checks on small
screens. Chart remains clean by default — no new default labels/lines.

## Honest gaps / needs user action
- Minute-level closed-tab alert push: external scheduler or Vercel Pro
  (see Alerts above). Telegram/webhook delivery itself is live.
- Stooq key still pending (unchanged); Saxo SIM env already in Vercel.
- Play Store AAB signing/upload still needs the Play account + $25 and
  a release keystore; the shipped APK is debug-signed for direct install.
