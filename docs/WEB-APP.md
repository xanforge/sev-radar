# SEV Radar Web App

Live site: https://sev-radar.vercel.app · Public proof group: t.me/BlxkheartedSEV · Bot: @BlxkheartedSEVRadarBot

Node stdlib only, zero npm dependencies. Static frontend in `site/`, API as one
Vercel serverless catch-all (`api/[...path].js` → `lib/app.js`), shared logic in `lib/`.
Local dev: `npm start` (file store), tests: `npm test`.

**Honesty rules baked in:** no fake checkout, no invented account numbers, no
accuracy/win-rate claims (stats say "sample too small" until the journal has
30+ alerts), no BVN or card details collected anywhere (the proof endpoint
actively rejects them), and missing production config returns
`503 {error:"setup_required", missing:[...]}` instead of faking success.

## 1. Storage (required for production)

Create a free Supabase project, then run in the SQL editor:

```sql
create table if not exists sev_radar_kv (
  key text primary key,
  value jsonb not null
);
-- RLS on with no policies: only the service-role key (server-side) can read/write.
alter table sev_radar_kv enable row level security;
```

The whole app state is one JSON document under key `sev_radar_db_v1`, with
optimistic versioning (`_v` inside the jsonb; conflicting writers retry).
This is deliberately simple for launch scale; migrate to real tables when
user/order volume justifies it.

Dev/test alternative: `SEV_STORE=file` + `SEV_STORE_PATH=/path/store.json`
(local JSON file, atomic rename writes). Never use the file store on Vercel
(filesystem is ephemeral).

## 2. Environment variables (Vercel project `sev-radar`)

Required:
- `BLOB_READ_WRITE_TOKEN (private Vercel Blob store sev-radar-db, auto-set) OR SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` — storage (service role, server only)
- `AUTH_SECRET` — long random string, signs session cookies
- `OWNER_EMAIL` — owner's email: role `owner`, lifetime Radar Pro, free forever,
  never expires, cannot be disabled/downgraded/revoked via the admin API
- `ADMIN_EMAILS` — comma-separated bootstrap admins (all permissions until the
  owner narrows them)

Payments (manual verification; until set, orders are created with status
`awaiting_payment_details` and tell the user to contact admin — no numbers invented):
- `GREY_USD_ACCOUNT_NAME`, `GREY_USD_ACCOUNT_NUMBER`, `GREY_USD_BANK` (USD via Grey)
- `GREY_EUR_ACCOUNT_NAME`, `GREY_EUR_IBAN`, `GREY_EUR_BANK` (+ optional `GREY_EUR_SWIFT`, `GREY_EUR_BANK_ADDRESS`)
- `GREY_GBP_ACCOUNT_NAME`, `GREY_GBP_ACCOUNT_NUMBER`, `GREY_GBP_SORT_CODE`, `GREY_GBP_BANK`
- `NGN_BANK_NAME`, `NGN_ACCOUNT_NAME`, `NGN_ACCOUNT_NUMBER` (NGN bank transfer)
Full monetization (trial, referral, funnel, revenue dashboard): `docs/MONETIZATION.md`.

Telegram private access:
- `TELEGRAM_BOT_TOKEN` — from BotFather (already exists; set it in Vercel, never commit)
- `SEV_PRIVATE_CHAT_ID` — private group chat id (see §4)
- `TELEGRAM_WEBHOOK_SECRET` — random string, must match the webhook registration
- `CRON_SECRET` — random string; Vercel Cron sends it as `Authorization: Bearer …`

Optional:
- One transactional email provider: `RESEND_API_KEY` (preferred), or
  `SENDGRID_API_KEY`, `POSTMARK_SERVER_TOKEN`, `BREVO_API_KEY`, or
  `MAILGUN_API_KEY` + `MAILGUN_DOMAIN` (`MAILGUN_REGION=eu` for EU). Also set
  `EMAIL_FROM` to a sender/domain verified with that provider and `APP_URL`.
  Registration emails a 6-digit code (15-minute expiry, 5 attempts, resend
  invalidates the old code) plus a fallback verification link. Without a
  provider key, registration returns `verification_pending` honestly and an
  admin verifies users manually in the admin UI. Password reset likewise
  needs email. `/api/health` reports `emailConfigured`/`emailProvider` only.
- Pricing overrides (integers): `PLAN_RADAR_NGN` (37500), `PLAN_RADAR_USD` (25),
  `PLAN_RADAR_QUARTERLY_NGN` (90000), `PLAN_RADAR_QUARTERLY_USD` (60),
  `PLAN_PRO_NGN` (75000), `PLAN_PRO_USD` (50), `PLAN_PRO_QUARTERLY_NGN` (187500),
  `PLAN_PRO_QUARTERLY_USD` (125), `GRACE_DAYS` (3). These are launch prices,
  shown as such; paid access is sold as alerts/journal access behind the proof
  gate, never as guaranteed returns.

## 3. How money flows (no processor yet)

1. User registers, picks plan/currency on `/dashboard`, creates an order
   (`SEV-XXXXXX` reference).
2. They transfer the exact amount to the NGN bank account or Grey USD account
   shown, using the reference as narration.
3. They submit proof (sender name, amount, transfer reference, time). No BVN,
   no card details — ever.
4. Admin checks the actual statement in `/admin` and verifies → subscription
   activates/extends (stacking: renewals add onto remaining time). Reject with
   a note if it doesn't match.
5. Alternative: after confirming a manual Grey/bank payment, admin can instead
   generate an **activation code** and send it to the buyer; redeeming it in
   the dashboard activates/extends the same way. Codes are
   `SEV-XXXX-XXXX-XXXX` (crypto-random, ~60 bits, uniqueness-checked against
   existing hashes with retry, stored hashed only, shown once), bound to
   plan + duration days, one-time by default (`maxUses` configurable), with an
   optional code expiry; unused codes can be revoked. Owner redeeming a code
   does not consume it (already lifetime).

When a real processor is approved later, add it beside this flow — do not
replace manual verification until payouts are proven.

## 4. Telegram private group setup (manual, cannot be done from code)

1. In Telegram, create a **new private group** (e.g. "SEV Radar — Private Alerts").
   Keep the public proof group t.me/BlxkheartedSEV separate.
2. Add @BlxkheartedSEVRadarBot to the private group and promote it to **admin**
   with permission to invite users via link and ban users.
3. Get the chat id: send a message in the group, then open
   `https://api.telegram.org/bot<TOKEN>/getUpdates` and read
   `message.chat.id` (negative number, often `-100…`). Set it as
   `SEV_PRIVATE_CHAT_ID` in Vercel.
4. Register the webhook (once, after deploy):
   ```
   curl "https://api.telegram.org/bot<TOKEN>/setWebhook" \
     -d "url=https://sev-radar.vercel.app/api/telegram/webhook" \
     -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>"
   ```
5. User flow: dashboard → "Generate link code" → send `/link CODE` to the bot →
   dashboard → "Get private group invite" (single-use, 1-hour link, active
   subscription required).
6. Expiry: Vercel Cron hits `/api/cron/expire` daily 03:00 UTC; expired
   subscribers (past grace) are removed (ban+unban, so renewals can rejoin).
   Admins can also remove a linked user manually from `/admin`.

## 5. Roles & permissions

- `owner` (from `OWNER_EMAIL`, or granted by an existing owner): lifetime Pro,
  all permissions, immutable — cannot be disabled, downgraded, or have the
  subscription revoked through the API.
- `admin`: sub-permissions `payments` (orders), `codes`, `users`, `telegram`,
  `stats` (overview + audit), enforced server-side on every admin endpoint.
  Only the owner manages roles and permissions.
- `user`: normal account. Admins/owner can disable an account — disabled users
  cannot log in and existing sessions stop working immediately.
- Every admin action is audit-logged with actor, action, target, detail,
  before/after where applicable, timestamp, and IP; filterable in `/admin`.

## 6. API summary

Public: `GET /api/plans`, `GET /api/stats` (reads `site/data/stats.json` if the
scanner pipeline publishes it there, else honest zeros + `sample_too_small`),
`GET|POST /api/waitlist` (dedupe; count only, no emails leaked),
`GET /api/health`.
Auth: `POST /api/auth/register|login|logout|verify|resend-verification|reset-request|reset` (`verify` accepts `{email, code}` or legacy `{token}`),
`GET /api/auth/me`. scrypt password hashing, HMAC session cookie
(httpOnly, SameSite=Lax, Secure in production), CSRF double-submit on
authenticated mutations, login rate-limit + lockout.
User: `POST|GET /api/orders`, `POST /api/orders/:id/proof`, `POST /api/trial/start` (7-day Radar, once), `GET /api/referral`, `POST /api/events` (aggregate funnel),
`GET /api/subscription`, `GET|PUT /api/preferences`,
`POST /api/codes/redeem`, `POST /api/telegram/link-code|invite`.
Admin: `GET /api/admin/overview|orders|users|codes|telegram/users|audit`
(audit filters: `?action=&actor=&target=`),
`POST /api/admin/orders/:id/verify|reject`, `POST /api/admin/codes`,
`POST /api/admin/codes/:id/revoke`,
`POST /api/admin/users/:id/verify|role|subscription|disable|permissions`,
`POST /api/admin/telegram/revoke`.
Machine: `POST /api/telegram/webhook` (secret header), `GET|POST /api/cron/expire`
(`CRON_SECRET` via `x-cron-secret` or Bearer; Vercel Cron uses GET+Bearer).

## 7. Stats publishing

The scanner writes its journal stats to `state/stats.json`; copy/publish that
file to `site/data/stats.json` on deploy to light up `/api/stats` and the
landing stats section. Expected fields: `alerts`, `wins`, `losses`, `open`,
optional `winRate` (only shown once `alerts >= 30`).

## Access tiers and premium gating

`GET /api/access` returns the caller's tier, feature map and limits.
Anonymous callers are Free. Owner is lifetime Pro; admins receive Pro for
operations; other users need an active/grace Radar or Pro subscription.
`/api/candles` enforces the same rules server-side for premium providers,
timeframes, history and modes (`depth`, `trades`, `funding`, `options`,
`global`). Free basic chart data stays public/cacheable; premium responses
are private/no-store. Preference sync rejects templates, multi-pane layouts
and premium indicator bundles for free accounts with `403 upgrade_required`.

## Deploy notes (2026-12-15)
- Blob DB reads MUST be consistent (`?cache=0` in lib/store.js). Without it,
  the CDN can serve the previous DB document for ~60s after an overwrite,
  which made fresh Telegram /link codes report "invalid".
- Full-file deployments only: `create_deployment` with `deploymentId` +
  a partial `files` list REPLACES the site with just those files (prod 404).
  Redeploy-without-files restores the previous deployment.
- `site/js/chart-app.js` source (and even the terser-minified bundle)
  exceeds the connector argv limit for `upload_file`. Deploy pattern:
  terser-minify, split into `site/js/chart-app-{1,2,3}.txt`, and deploy
  a small loader as `site/js/chart-app.js` that fetches + evals the
  parts in order (source stays readable in repo). Upload changed files
  by SHA1/size, reference every file in one full-file
  `create_deployment` (35 files at v1.1) — never partial.

## Feature routes (v1.1)
`lib/feature-routes.js` + shared pure logic in `site/js/sev-features.js`
(re-exported by `lib/features.js`): server alerts/history/delivery,
journal, coach, calendar, copy alerts/proof, script sync. Full detail
and honest gaps in `docs/FEATURES.md`. New store collections
(`alerts`, `alertHistory`, `journal`, `scripts`, `copyAlerts`,
`copyFollows`) live in the same single-document DB; old documents gain
them lazily. Cron: `/api/cron/alerts` daily 03:15 UTC backstop
(Hobby daily limit) — external scheduler for minute-level checks.

## SEV Radar Everywhere — installable PWA (2026-12-17)
- Installable app for iOS, Windows, Linux and Android: `site/manifest.webmanifest`
  (standalone, maskable+any 192/512 icons, screenshots, shortcuts), iOS
  apple-touch icons/meta/splash screens, `site/pwa.js` (beforeinstallprompt
  capture with dismissible banner remembered 14 days, iOS Safari Add to Home
  Screen guidance, honest offline banner), `site/sw.js` (network-first
  navigations, stale-while-revalidate static, `/api/*` network-only — prices
  never cached), `site/offline.html`, install page at `/download`.
- Honest positioning: installable web app, not a native App Store/Store app.
  Phase 2 if wanted: Apple Developer ($99/yr) native iOS, signed Windows
  installer (code-signing), Linux AppImage/Tauri wrapper.
- Assets regenerable via `scripts/generate-pwa-assets.py`; tests in
  `tests-web/pwa.test.js`. Deployed production 2026-12-17 (66 files, full-file
  pattern above, chart-app split loader preserved) and verified live:
  `/download`, manifest, `/sw.js`, icons, chart and `/api/plans` all 200.
