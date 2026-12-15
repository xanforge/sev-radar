# SEV Radar Chart

Full charting platform for SEV (Structure Engulfing Volume by Blxkhearted Xvn):
canvas candlesticks, indicators, drawings, SEV + MSNR overlays, volume
profile / VWAP / delta, watchlist, price alerts, multi-pane layouts,
templates, per-user customizable settings, replay, and a walk-forward
backtester. No external JS/CSS libraries or CDNs.

**Education only — not financial advice.** Scanner output is a rules-based
forward projection (where price may return to, what invalidates it, where
liquidity sits), not a signal guarantee. No outcome is promised.

## Files

| File | What |
|---|---|
| `site/chart.html` | Chart page shell + controls |
| `site/css/chart.css` | Dark BX styling, mobile-responsive |
| `site/js/chart-app.js` | Canvas chart, pan/zoom/pinch, crosshair OHLC, drawings, replay, backtest UI |
| `site/js/sev-engine.js` | Browser+Node SEV/MSNR engine, indicators, backtester (UMD export) |
| `api/candles.js` | Vercel serverless candle proxy (public data, no tokens) |
| `tests-web/chart-engine.test.js` | Node tests (`node --test tests-web/chart-engine.test.js`) |

Deployment note: the page calls `/api/candles` and loads `css/chart.css` +
`js/sev-engine.js` + `js/chart-app.js` relative to `chart.html`, so the host
must serve `site/` at the root (or equivalent) with `api/` as serverless
functions. Verify routing on the live deployment; if `/api/candles` is not
reachable the page falls back to labelled DEMO data rather than going blank.

## Data API

```
GET /api/candles?source=binance|deriv&symbol=BTCUSDT&tf=M15&limit=300
→ { candles: [{time, open, high, low, close, volume,
               takerBuyVolume?, takerSellVolume?, delta?}], source, symbol, tf }
```

- `tf`: `D1 | H4 | H1 | M15 | M5`; `limit` clamped to 10–1000.
- Binance: public klines via `data-api.binance.vision` (fallback
  `api.binance.com`). Kline row[9] is real taker-buy base volume, returned
  as `takerBuyVolume` with `delta = 2·takerBuy − volume`. Deriv: public
  WebSocket
  `wss://api.derivws.com/trading/v1/options/ws/public`, `ticks_history`
  candles. No tokens, no account access, no trading.
- Symbols are allowlist-validated per source (Deriv: `R_10…R_100`,
  `1HZ…V`, `BOOM/CRASH 300/500/1000`, `frxXXXXXX`, `OTC_*`, `stpRNG`;
  Binance: uppercase pairs). Anything else → `400`.
- `time` is candle open time, epoch seconds. **The last candle may still be
  forming** — the chart displays it, but SEV scan/backtest drop it and use
  closed candles only.
- Cache headers scale with timeframe (`s-maxage` 30s at M5 → 3600s at D1).
- Upstream failure → `502 {error, source, symbol, tf}`; the chart then shows
  seeded synthetic candles clearly labelled **DEMO** (badge, watermark,
  status line, footer). Demo data is never presented as market data.
- **Stale warning:** if the last bar closed more than ~2 bars ago, the chart
  shows a `STALE CANDLES` badge + status warning, and SEV/backtest results
  carry the same warning (market closed/weekend or delayed feed).

Markets in the UI: Deriv synthetics (Volatility, 1s, Boom/Crash, Step),
forex (`frxEURUSD` …), indices (`OTC_GDAXI` GER40, `OTC_NDX`, `OTC_DJI`, …),
metals (`frxXAUUSD`, `frxXAGUSD`), Binance crypto (`BTCUSDT` …).

## SEV engine (`sev-engine.js`)

JS port of `scanner/sev_radar.py`, same sequence and heuristics:

1. **HTF storyline / CRT gate** — rejection at a key level or CRT range sweep
   closing back inside. No storyline = no trade. Storyline freshness is
   checked against MSNR levels (below).
2. **External body-close breakout** one TF lower (wicks ignored).
3. **Engulfing zone** on the breakout TF (OC engulfing flagged).
4. **Entry model** two TFs lower, in priority order: **QM** left-shoulder
   (apex) limit → **GAP / SBR / RBS** MSNR confirmation → **SNRC1** return to
   the broken level. SL beyond the wick/level.
5. **DOL target** — opposite side of the CRT range or HTF swing liquidity,
   **only on the profit side of entry** (sell TP below entry, buy TP above).
   A wrong-side CRT target is rejected, correct-side swing liquidity is
   tried, and if none exists there is no DOL and no trade. Final geometry
   (sell SL above/TP below, buy mirror) is validated; invalid geometry
   clears the levels and grades `no-trade`. RR is signed.
6. **Grade** A = model + engulfing + RR ≥ min (default 1:3); B = model +
   RR ≥ 1:1.5; else no-trade. Score 0–100 is a transparency score, not a
   probability.

Indicators (pure, array-aligned, `null` where undefined): SMA, EMA, RSI
(Wilder), MACD, ATR (Wilder), VWAP (UTC-session reset; needs real volume —
Deriv synthetics have none, so VWAP/volume stay empty there, matching the
scanner's neutral volume score), Bollinger Bands.

### MSNR key levels

Heuristic implementation of the MSNR basics in the SEV notes:

- **A / V (classic, opposite-candle):** bullish→bearish at a peak = A
  resistance at the body junction; bearish→bullish at a valley = V support.
- **OC (same-candle):** an expansion candle's open is the level (bullish
  open = support, bearish open = resistance).
- **GAP (same-candle):** a candle gapping away from the prior close leaves
  a level at that close (gap up = support, gap down = resistance).
- **Freshness lifecycle:** fresh until a wick touch (range reaches the
  level, body closes back) → unfresh, one use; a second separate touch is
  the second use → exhausted/retired (**max 2 uses**; consecutive touching
  candles count as one episode). A **body break** (close beyond) flips the
  level fresh again — support → **SBR** resistance, resistance → **RBS**
  support — uses reset, max 2 flips.
- Scan use: fresh HTF level behind the storyline scores up, unfresh warns;
  GAP/SBR/RBS fresh levels are confirmation entry models; a fresh opposing
  level between entry and DOL raises a warning and score penalty.
- Chart overlay (toggle **MSNR levels**, off by default): nearest 14 active
  levels to price on the chart TF, drawn from formation time; **fresh =
  solid, unfresh = dashed**, support green / resistance red, labelled
  `TYPE fresh|unfresh · uses/2 price`. Replay-safe (computed only from
  candles visible at the replay point).

QM/SNRC/MSNR detection from raw candles is approximate and must be
journaled against hand-marked charts before being trusted.

### Volume grading (SEV “V”)

`volumeConfirmation(candles, {direction, entry, weight})` (Python mirror:
`volume_assessment` in `scanner/sev_radar.py`, same numbers) sums
transparent components, each with its own reason line:

- **Expansion:** last-3-bar volume vs 20-bar average (>1.3× scores,
  <0.6× penalises).
- **Profile confluence:** entry at POC (+6) or a value-area edge (+5),
  sell above VAH / buy below VAL (+4, premium/discount), inside value
  (+2), chasing outside value on the wrong side (−6).
- **Session-VWAP side:** sell above / buy below VWAP (+4), opposite (−4).
- **Delta (real taker volume only):** net taker flow over 10 bars
  aligned with direction (+6), opposed (−8), price/delta divergence (−4).

No real volume (Deriv) → score 0, neutral, grade unaffected. A weighted
score ≤ −12 (“volume strongly against”) **caps the grade at B** in both
the JS engine and the Python scanner. `weight` (SEV parameter, 0–3)
scales the component; 0 disables volume grading entirely. The scan
result carries the full breakdown (`volume: {score, breakdown, profile:
{poc, vah, val}, vwap, deltaRatio, gradeCap}`; `Signal.volume` in Python),
and scanner chart snapshots draw POC/VAH/VAL lines when volume exists.

## Chart features

- Canvas candlesticks, crosshair with OHLC/%/volume/delta readout, drag
  pan, wheel + pinch zoom, price/time axes, linear or **log price scale**,
  display **timezone** (UTC, Africa/Lagos, London, New York, Tokyo, local).
- **Clean chart by default:** SEV overlay, MSNR levels, sessions and every indicator start **off**; only candles/axes and the user’s own drawings/alerts show. Each overlay is an explicit opt-in toggle and the choice persists per user. Settings saved before this default are migrated once to clean/off, then explicit choices are preserved.
- **Sessions shading** (toggle, off by default): Asia 00–09, London 08–17, New York
  13–22 UTC (standard approximations, no DST), colours + opacity
  customizable; overlaps shade by NY > London > Asia priority.
- Indicator toggles with period params **and per-indicator colours**;
  volume/RSI/MACD/ATR/delta subpanes. **Indicator templates** preset:
  SEV preset (optional), Trend, Momentum, Volume/order-flow, Minimal.
- **Volume:** bars coloured by candle direction + volume MA line.
  **Volume Profile** (visible range, last-N-bars fixed range, or the
  selected rectangle's range) with POC, VAH/VAL (70% value area),
  HVN/LVN labels. **Session VWAP** and **anchored VWAP** (⚓ tool clicks
  the anchor candle; anchor persists per symbol). **Delta + cumulative
  delta (CVD)** pane from real Binance taker volume; on Deriv both panes
  state volume/delta is not available on this feed.
- Drawing tools: trendline, ray, horizontal, rectangle/zone, fib
  retracement, text note, **measure** (price diff, %, bars, duration),
  eraser, clear. **Magnet** snapping to candle OHLC (toggle).
  **Selection:** click a drawing to select it, drag to move, drag its
  anchor dots to reshape, Del/button deletes. **Undo/redo**
  (Ctrl+Z / Ctrl+Y). Drawings persist per symbol in `localStorage`
  (`sev-drawings:<symbol>`) as time+price.
- **Watchlist:** add/remove symbols (Deriv or Binance), last price + day
  change from the candles API, click to load, persisted.
- **Price alerts:** create at a typed price or from the selected
  horizontal level; checked on refresh and by polling (configurable
  interval) with in-page toast, optional sound and browser
  Notification, optional repeat/re-arm. **Honest limit:** alerts only
  fire while the page is open — there is no server push.
- **Multi-chart layout:** 1 / 2 / 4 panes, each extra pane with its own
  symbol + timeframe (EMA/session shading only when those toggles are enabled), optional synced
  crosshair by time, double-click a pane to promote it to the main chart.
- **SEV overlay** (toggle, off by default; scan summary still runs without drawing lines/labels): fetches the selected chain (D1→H4→M15, H4→H1→M15, or
  H1→M15→M5), scans closed candles, draws engulfing zone + entry/SL/DOL
  lines (qualified A/B grades only), bias/grade/reasons panel.
- **Replay:** enter at ~70% of loaded bars, step/play (speed control),
  slider; future candles hidden. “SEV scan here” scans only candles closed
  by the replay point across all three chain timeframes.

## Customization & per-user persistence

Everything is customizable and saved per user:

- **Chart settings:** up/down candle + wick colours, background, grid,
  axis text, line width, candle width, timezone, log/linear scale,
  session colours/opacity, magnet/sessions/sync toggles, layout,
  profile mode/bars/bins, watchlist, alerts, last market/TF.
- **Indicator periods + colours** per indicator.
- **SEV parameters** passed into engine `scan`/`backtest`: min RR, grade
  filter, storyline/CRT/engulfing lookbacks, QM swing left/right, MSNR
  tolerance (×ATR) and max uses, DOL mode (nearest/farthest liquidity),
  volume grading weight, pending expiry, fees/slippage/spread defaults
  (these also seed the backtest form).
- **Alert settings:** sound, browser notification, repeat, poll seconds.
- **Templates/layouts:** save/load/delete named templates (symbol/TF,
  layout + panes, indicators, drawings, chart settings, SEV params),
  export/import as JSON.

Persistence: the bundle `{updatedAt, chartSettings, sevParams,
templates, alertSettings}` always saves to `localStorage`
(`sev-chart-settings-v1`). When logged in (session cookie) it also syncs
through the existing `/api/preferences`: `lib/app.js` validates the four
objects with size limits (chartSettings 32 KB, sevParams 8 KB, templates
64 KB, alertSettings 8 KB), depth/type checks and prototype-key
rejection, storing them alongside — never wiping — the dashboard alert
preferences (and vice versa). Saves are debounced (800 ms); on load the
server and local bundles merge by `settingsUpdatedAt`, **newer wins**
(`SEVEngine.mergeSettings`, sanitized over defaults so partial/old
bundles stay valid). The header badge shows LOCAL SETTINGS vs SYNCED TO
ACCOUNT honestly.

## Backtest

Walk-forward, in-browser, deterministic, **strict no lookahead**: steps LTF
bars and at each bar close scans using only HTF/MTF/LTF candles closed by
that moment (verified by test — appending wild future candles does not
change past trades).

- One pending/open position at a time; identical re-scans deduped.
- Pending limit fills when a later bar's range touches entry; pending
  expiry in bars (default 96); max-hold expiry (default 500 bars);
  still-open trades close at range end (marked as such).
- **Same-candle SL first:** if SL and TP are both touched in the fill/exit
  candle, SL is taken (conservative).
- Costs in bps: fees per side, slippage + half-spread adverse on entry and
  exit, converted to R against original risk. User controls: min RR
  (hard filter; also the grade-A threshold), grade filter, fees/slippage/
  spread, expiry, last-N LTF bars (≤1000, the API limit).
- Results: total/win%/avg R/total R/profit factor/max drawdown (R), split
  by grade (A/B) and model (QM, SNRC1, SBR, RBS, GAP), equity-in-R curve,
  trade list (entry/exit/reason/R), CSV + JSON export.
- Past results do not predict future results. A 1000-bar M15 window is
  ~10 days — small samples, wide error bars; zero filled trades is a valid
  result (the gate stayed shut), not an error.

## Tests

```
node --test tests-web/chart-engine.test.js   # 34 tests
node --test tests-web/app.test.js            # incl. preferences sync
python3 -m unittest discover -s tests        # scanner incl. volume parity
```

Covers indicator known values, crafted storyline+CRT scan, no-storyline
gate, backtest fill/TP/stats, no-lookahead, fees reducing R, same-candle
SL-first, pending expiry, API allowlist/parsing (incl. Binance taker-buy
→ delta, Deriv none), MSNR freshness lifecycle (A touch→unfresh→exhausted,
body-break flips to RBS/SBR, OC/GAP formation, SBR entry model),
direction-geometry regressions (sell TP above entry and buy TP below
entry both no-trade; correct-side DOL fallback), stale check, volume
profile POC/VA math, delta + cumulative, anchored/session VWAP, measure
math, undo/redo stack, magnet snap, alert crossing, session windows,
volume grading (neutral without a feed, confluence, strongly-against
grade cap in unit + full scan), settings merge/sanitize, SEV parameters
changing scan output, and (app tests) chart-preference validation +
sync round-trip preserving dashboard preferences. Python tests mirror
profile/grading/delta and assert POC/VAH/VAL snapshot lines appear only
with real volume.

## Known limitations

- Deriv public WS was unreachable from the build VM (connection closed,
  1006) while Binance worked; the API returns a graceful `502` and the
  chart demos with clear labelling if that happens in production too.
  Verify Deriv symbols on the live deployment.
- Live streaming runs while the chart tab is open (see below); alerts
  fire from live ticks in-tab but cannot fire from a closed tab
  (no server push).
- Backtest is single-position, limit-retest only, bar-resolution fills
  (no intrabar path beyond SL-first), no partials/trailing/breakeven.
- MSNR/QM/SNRC heuristics are approximations of hand-marked concepts.

## Premium chart, providers and server-side tiers (2026-12-15)

The chart is TradingView-like in workflow but deliberately cleaner: compact
top bar, drawing rail, right-rail tabs (Watch / SEV / Compare / Screen /
Depth / Trade / Tools), and a mobile bottom navigation. It starts clean:
SEV, MSNR, sessions and every indicator are off until the user enables them;
users draw their own labels/levels first.

### Tiers enforced on the server

`lib/access.js` is the source of truth. UI locks are only a convenience;
`/api/candles` independently checks the signed session + stored subscription
for premium providers, timeframes, history depth and market-data modes.
Premium responses are `private, no-store`; free basic responses remain
public/cacheable. Synced templates/layouts/premium indicators are also
rejected server-side for free accounts.

| Tier | Included |
|---|---|
| Free | Basic chart: Deriv + Binance, M5/M15/H1/H4/D1, 300 candles, candles/line, basic indicators/drawings, watchlist 5, alerts 3 |
| Radar | All providers, provider compare + overlay, screener, depth/trades, M1–W1, 1000 candles, Heikin Ashi/bars/area, advanced indicators/drawings, replay, multi-pane, templates |
| Radar Pro | Everything in Radar + walk-forward backtest/sweep, paper trading/risk/journal, funding/options/global, orderflow indicators, snapshot/share/CSV export |
| Owner | Lifetime Pro, free forever |

Pricing defaults: Radar $25/month or $60/quarter; Radar Pro $50/month or
$125/quarter. NGN defaults are ₦37,500/₦90,000 and ₦75,000/₦187,500
(₦1,500 = $1 planning ratio). Every amount is independently configurable via
`PLAN_*` env vars; see `lib/plans.js`.

### Public price providers

Deriv (synthetics/forex/indices/metals), Binance, Coinbase, Kraken, OKX,
KuCoin, Gate.io, MEXC, Bitstamp and Bybit spot crypto. Only public documented
market-data endpoints are used: no tokens, account access, trading, private
broker-terminal scraping, VPN/geo evasion or false-country claims. USD and
USDT quotes are labelled separately. Bybit may return HTTP 403 from some
regions; the UI/API report that honestly instead of evading it.

Timeframes M1, M3, M5, M15, M30, H1, H2, H4, H6, H12, D1 and W1 use native
provider intervals where available and UTC-bucket aggregation otherwise.

### Premium features

Chart types (candles, Heikin Ashi, bars, line, area); Stochastic, CCI,
Williams %R, OBV, MFI, Donchian, Keltner, Supertrend, Ichimoku, pivots,
Hull MA and VWMA in addition to SMA/EMA/RSI/MACD/ATR/Bollinger/VWAP/volume
profile/delta; vertical/horizontal-ray/channel/ellipse/arrow/fib-extension/
long-short position drawings with object list, lock/hide/clone/style;
provider compare with median deviation in bps; normalized compare overlay;
screener; depth + trades tape; perpetual funding; Deribit option summaries;
CoinGecko global aggregate; paper trading + risk sizing; local trade journal;
snapshot PNG, share link, candle/journal CSV; fullscreen and keyboard
shortcuts; backtest parameter sweep with overfitting warning.

### Honest unavailable labels

- Deriv public feed: no reliable volume, taker delta, order book or tape.
- Delta/CVD: Binance taker-buy volume only; never inferred from candle colour.
- Funding: perpetual/swap instruments only, labelled not spot. Binance
  futures may be region-restricted.
- Alerts: page-open polling only; no server push while the tab is closed.
- Not integrated: broker execution, footprint/order-book history, economic
  calendar/news, options Greeks beyond Deribit public summaries.
- Backtest/sweep results are historical and can overfit; they are not
  predictions or performance claims.

## TradingView-clean shell (2026-12-15)
Full-viewport app shell (100dvh, no page scroll on desktop): flat
#131722/#1e222d palette, 42px top bar, single compact toolbar (symbol
search with datalist across all providers, provider, timeframe segment,
chart type, ƒx Indicators / Alert shortcuts opening the right-rail panels,
SEV scan, overlays menu, layout, snapshot/share/fullscreen/refresh/replay),
46px slim drawing rail, chart fills remaining space, right rail scrolls
independently. Mobile: drawing rail becomes a horizontal strip under the
chart, bottom nav switches Chart/Watch/SEV/Compare/Trade/Tools, panels
take the full screen. Last-price dashed line + coloured axis tag.
Performance: redraws coalesced via requestAnimationFrame, DPR capped at
2, ResizeObserver on the chart container, snapshot flushes synchronously.
Clean-by-default preserved (SEV/MSNR/sessions/indicators off).

## Chart settings modal & TradingView-parity audit (2026-12-15)

Original implementation (no TradingView code/assets copied). **Double-click**
desktop / **double-tap** mobile on empty chart opens the Chart settings modal
(bottom sheet on phones, centred dialog on desktop); ⚙ Settings toolbar button
and Alt+S open it too. Double-clicking a drawing opens its object settings;
double-clicking the price axis resets auto-scale; dragging the price axis
stretches/compresses price. Right-click opens a context menu (settings, alert
at price, horizontal line here, reset view, snapshot, fullscreen).

Modal tabs: **Symbol** (body/wick/border colours with the wide colour picker,
candle/line width sliders, wicks/borders/hollow/OHLC/last-price toggles,
presets Classic/Mono/BX gold/Light), **Canvas** (background/grid/axis/crosshair
colours, grid + crosshair styles, vertical/horizontal grid, watermark, axis
font size), **Scales** (linear/log, full IANA timezone dropdown, invert,
percent axis labels, bar-close countdown, reset scale/view), **Sessions**
(Asia/London/NY shading toggle, colours, opacity). Every change applies live,
persists to localStorage and syncs to the account like other settings; the
Tools-panel chart settings stay in sync both ways. Clean-by-default is
unchanged (sessions/overlays/indicators still off until enabled).

Parity status (highest-impact gaps closed this pass): settings modal,
context menu, price-axis drag/reset, hollow/border/wick control, grid styles,
watermark, percent/invert scale, countdown, presets. Already present:
23 drawing tools + floating toolbar, indicators incl. volume profile/VWAP/
delta, replay, multi-pane, templates, alerts, screener, depth/tape, paper
trading, backtest. Still honestly unavailable (not faked): Pine-style custom
scripting, broker execution, footprint/order-book history, economic
calendar/news, server-push alerts with the tab closed, Deriv volume/delta.
- **Bar replay (TradingView-style):** Replay button enters select-start mode —
  click/tap any bar to start there (or pick date/time + Go, or ⌖ Start to
  reselect). Controls: play/pause (Space), speed 0.25×–20× (live change),
  step ±1 / ±10 (arrow keys, Shift = 10), scrub slider, restart from start,
  loop toggle, gold cut-line at the replay bar, future bars hidden, SEV scan
  at the replay point using only candles closed by then.

## Providers: forex / metals / indices / commodities (2026-12-15)
- **Deriv (public, free):** full active range — 25 forex pairs, XAU/XAG/XPT/XPD metals, 12 OTC indices, synthetics.
- **Stooq (public delayed, free):** forex majors/crosses, metals, commodity futures (WTI/Brent/gas/copper/grains), world indices. Intraday floor M5, aggregated up. Note: Stooq returned HTTP 403 from both the build network and Vercel production on 2026-12-15 (likely now requires a free Stooq API key); rows honestly show unavailable until the free captcha-issued key is set as `STOOQ_API_KEY` (adapter appends `&apikey=` per Stooq's get_apikey instructions; personal-use terms — check before commercial redistribution). Deriv full range is the working public feed.
- **OANDA / Saxo / FOREX.com / Pepperstone:** no legal unauthenticated candle feed exists — each requires the account holder's own API credentials. Adapters are implemented and credential-ready; until env vars are set the API returns `503 setup_required` naming the missing vars (never fake candles, no scraping/geo-evasion):
  - OANDA v20: `OANDA_API_TOKEN`, `OANDA_ENV=practice|live` (48 forex pairs incl. exotics, metals, energy, indices).
  - Saxo OpenAPI: `SAXO_ACCESS_TOKEN` (SIM portal token, 24h only) OR durable OAuth `SAXO_APP_KEY`+`SAXO_APP_SECRET`+`SAXO_REFRESH_TOKEN`, plus `SAXO_ENV=sim|live`. Adapter refreshes/caches the access token in memory; if Saxo rotates the refresh token, re-issue it in the portal and update env. SIM developer account is FX-only by default — other instruments may need Saxo support to enable / a linked live account.
  - FOREX.com/StoneX CIAPI: `FOREXCOM_USERNAME`, `FOREXCOM_PASSWORD`, `FOREXCOM_APP_KEY` (session + market search + bar history; full-access login, treat as secret).
  - Pepperstone via cTrader Open API: `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET`, `CTRADER_ACCESS_TOKEN`, `CTRADER_ACCOUNT_ID`, `CTRADER_ENV=demo|live` (JSON WebSocket trendbars; symbol IDs resolved per account).
- **Provider compare:** canonical EURUSD/GBPUSD/USDJPY/XAUUSD/XAGUSD/SPX500/NAS100/US30/GER40/UK100 across Deriv/Stooq/OANDA/Saxo/FOREX.com/Pepperstone, plus crypto assets across spot exchanges. Unavailable/setup rows show the reason.
- **Drawing UX:** finishing a drawing auto-returns to the crosshair cursor; 📌 Stay-in-drawing toggle (rail + Overlays menu, persisted/synced) keeps the tool active. Selected drawings get a ⟳ rotate handle (drag, Shift = 15° snap) plus numeric angle input (−180°…180°) and ±15° buttons in the floating toolbar; rotation persists per drawing and applies to lines, shapes, text and angled horizontal/vertical levels.


## Live streaming data (2026-12-15)

Historical candles load once from `/api/candles`; after that the forming
candle updates live and rolls a new bar at the timeframe boundary —
the chart is no longer refresh-only. The header badge always states
the real transport: `● LIVE · WS <price>`, `● LIVE · 5s poll <price>`,
`● DELAYED · 20s` (Stooq), `● RECONNECTING…`, or `● DEMO — NOT LIVE`.

- **WebSocket tick/kline streams (browser-direct, public feeds):**
  Deriv ticks (synthetics/forex/metals/indices), Binance kline stream
  via data-stream.binance.vision (with taker-buy volume/delta),
  Coinbase ticker, Kraken v2 ticker, OKX tickers, Gate.io spot.tickers,
  Bitstamp live trades, Bybit spot tickers, MEXC miniTicker.
  Heartbeats/pings per provider, exponential-backoff reconnect,
  60s silent-socket watchdog, pause in replay, resume on tab visible.
- **Authenticated live poll (credential brokers):** Saxo, OANDA,
  FOREX.com and Pepperstone have no browser-safe public stream and
  account tokens must never reach the browser, so the chart refreshes
  the forming candle every 5s through `/api/candles?live=1`
  (cache-bypassing, returns `serverTime`/`forming`/`lastPrice`,
  tier-gated server-side exactly like historical candles).
  KuCoin (token-issued WS) uses the same poll; Stooq polls at 20s and
  is labelled DELAYED because the source itself is delayed.
- **Fallback honesty:** if a WebSocket is unreachable from the user's
  network/region (no message in 9s), the poll becomes the live feed
  for that session and the badge says so. Poll also reconciles every
  30s under a healthy socket. No ticks are ever fabricated; DEMO data
  is never streamed.
- Live ticks update OHLC/volume/delta, the last-price line, OHLC
  readout and price alerts; the view follows appended bars only when
  already at the live edge. SEV scans/backtests still use closed
  candles only — the forming bar never leaks into a signal.

## Feature panels (v1.1)
Coach / Script / Calendar / Copy panels join Watch/SEV/Compare/Screen/
Depth/Trade/Tools in the rail and mobile nav. SEV Script plots render
in their own panel canvas — the main chart stays clean by default.
Options (Depth panel) renders the full Deribit chain; tapping a mark
loads per-instrument greeks. See `docs/FEATURES.md`.
