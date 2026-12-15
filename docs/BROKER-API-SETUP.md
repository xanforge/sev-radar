# Broker demo API setup (free, no KYC, no money)

Goal: light up OANDA / Saxo / FOREX.com / Pepperstone / Stooq candle feeds.
Adapters are already implemented in `api/candles.js`; they return
`503 setup_required` until the env vars below exist in Vercel production.
Never paste keys/tokens/passwords in chat, GitHub, or files — copy them
directly from the provider page into Vercel env vars (type: Sensitive,
environment: Production), then redeploy production and verify.

Identity used for signups: the owner's own details only (Nigeria residence
stated truthfully; no VPN/geo-evasion, no false country). Stop at any
KYC/ID/BVN/deposit/card step — demo only.

## 1. Saxo SIM (easiest, do first)
- Sign up: https://www.developer.saxo/accounts/sim/signup
  (full name, email, country = Nigeria, captcha). Free simulation account,
  no live account, no deposit.
- In the portal: generate the 24-hour token for an immediate test, and
  create a SIM application (App Management) for durable OAuth:
  app key + app secret + refresh token via the authorization flow.
- Vercel env: `SAXO_ENV=sim` plus either `SAXO_ACCESS_TOKEN` (24h only)
  or `SAXO_APP_KEY` + `SAXO_APP_SECRET` + `SAXO_REFRESH_TOKEN` (durable;
  adapter refreshes/caches in memory).
- Caveat: SIM developer account is FX-only by default; indices/metals may
  need Saxo support to enable or a linked live account. Verify EURUSD first.

## 2. Stooq API key (free, captcha only)
- Open a Stooq historical page with `&get_apikey`, enter captcha, copy the
  `apikey` value from the CSV download link.
- Vercel env: `STOOQ_API_KEY`. Adapter appends `&apikey=` automatically.
- Caveat: Stooq data is personal-use / redistribution-restricted — fine for
  owner charting; get consent before selling redistribution.

## 3. Pepperstone cTrader demo (Nigeria OK, approval wait)
- Register demo at pepperstone.com (email/password, name, DOB, mobile;
  country = Nigeria). No deposit for demo. Create a **cTrader** demo
  (expires after 90 days inactivity — keep it active).
- Register Open API app at openapi.ctrader.com/apps with the cTrader ID:
  name "SEV Radar", description = personal charting/market-data for own
  demo account, read-only "Account info" scope, redirect URL
  https://sev-radar.vercel.app/ (or playground). Spotware reviews manually
  (hours–days); approval email follows.
- After approval: client ID + secret from Credentials; access token via
  Playground/OAuth for the demo account (~30-day token — calendar a renewal).
- Vercel env: `CTRADER_CLIENT_ID`, `CTRADER_CLIENT_SECRET`,
  `CTRADER_ACCESS_TOKEN`, `CTRADER_ACCOUNT_ID`, `CTRADER_ENV=demo`.

## 4. OANDA practice (check division first)
- Nigeria residents are served by OANDA Global Markets (BVI), and v20 API
  is NOT available to OANDA Global Markets — a Global Markets demo is
  MT5-only and will not light up this adapter. Only proceed if registration
  with Nigeria residence offers a v20/fxTrade Practice account; otherwise
  skip OANDA (do not register under another country).
- If v20 practice is offered: register fxTrade Practice (not MT5),
  Hub → Trading Tools → OANDA API → Generate token (shown once).
- Vercel env: `OANDA_API_TOKEN`, `OANDA_ENV=practice`.

## 5. FOREX.com (likely skip)
- REST API AppKey is issued by support for a standard (live, funded)
  account; demo-only access is not the documented path and Nigeria
  eligibility is doubtful. Only proceed if support confirms demo API
  access with no deposit/KYC beyond basic signup.
- Vercel env if issued: `FOREXCOM_USERNAME`, `FOREXCOM_PASSWORD`
  (full-access login — treat as secret), `FOREXCOM_APP_KEY`.

## Verify after env + redeploy
Owner logged in (Radar tier), then:
- `/api/candles?source=saxo&symbol=EURUSD&tf=H1`
- `/api/candles?source=stooq&symbol=eurusd&tf=H1`
- `/api/candles?source=pepperstone&symbol=EURUSD&tf=H1`
- `/api/candles?source=oanda&symbol=EUR_USD&tf=H1` (if applicable)
Expect 200 + candles; 503 names any missing env var. Deriv remains the
working full-range public feed meanwhile (verified live 2026-12-15).
