# SEV Radar — Monetization

Owner: Blxkhearted Xvn (BX). No spending, no fake checkout, no KYC/BVN,
no performance claims. Backtest is negative and the journal is below the
30-alert proof gate, so paid access is sold as **tools + alerts + journal
access**, never returns. The free chart, public proof log and trial exist
so buyers can judge before paying.

## Offers

| Plan | Monthly | Quarterly (90d, −20%) |
|---|---|---|
| Free | ₦0 / $0 / €0 / £0 | — |
| Radar | ₦37,500 / $25 / €23 / £20 | ₦90,000 / $60 / €55 / £48 |
| Radar Pro | ₦75,000 / $50 / €46 / £40 | ₦187,500 / $125 / €115 / £100 |

All prices env-overridable (`PLAN_*`, see `lib/plans.js`). No auto-renew,
no card on file; renewals stack onto remaining time; 3-day grace.

**Radar Lite — Nigeria pass (₦2,500/month):** cheap entry tier (basic
alerts + saved layouts) positioned under Radar for Nigerian buyers.
Sold via Selar only, manual activation against the matched sale; the
landing pricing section carries a static Lite card linking to the Selar
store until the product URL exists. Exact Selar product spec (name,
price, description, activation copy) in `docs/SELAR-RADAR-LITE.md`.
Same honesty rules: negative backtest / <30-alert proof gate disclosed
on the card and in the product description; tools + alerts, never
returns.

## Revenue path (how money actually arrives)

1. **Discovery** — public Telegram proof group, X/Threads/IG posts, SEO
   (OG/Twitter cards, sitemap, JSON-LD), share links. Tag links with
   `?utm_source=telegram|x|threads|whatsapp` to see what converts.
2. **Capture** — free chart, waitlist (with plan interest), register.
3. **Trial** — 7-day Radar, once per account, no card (`POST /api/trial/start`).
   If an email provider is configured the email must be verified first.
4. **Order** — dashboard or `/checkout` order in NGN (bank transfer) or
   USD/EUR/GBP (Grey). Exact amount + `SEV-XXXXXX` reference as
   narration, 72h pay window, duplicate open orders are reused instead
   of stacked. Payment details come only from env; unconfigured
   currency = honest `awaiting_payment_details`, never invented numbers.
5. **Proof → verify** — buyer submits sender/amount/reference (BVN/card
   fields are actively rejected). Admins get an email ping if a provider
   is configured. Admin verifies against the actual Grey/bank statement
   in `/admin` → subscription activates/stacks. Activation codes remain
   the alternative fulfilment path.
6. **Retain** — private Telegram alerts, renewal reminder email at T-3d
   (cron) linking to `/checkout?plan=…&billing=…&currency=NGN`, grace
   period, stacking renewals.
7. **Refer** — every account has a `BX-XXXXXX` link (`/?ref=BX-XXXXXX`).
   First verified payment by a referred user gives **both** +7 days,
   once. No cash payouts (no payout/KYC infrastructure), no self-referral.

## Branded checkout layer (`lib/checkout.js`, `/checkout/:orderId`)

SEV Radar's own checkout experience on top of licensed rails — Selar
is the primary NGN route (hosted checkout), Squad code remains intact
but parked (see below), Grey/manual remains fallback; we never touch
card details or BVN and hold no gateway licence.

**Squad status (2026-12-15):** account created, but KYC Verification
requires **both NIN and BVN** — no NIN-only path. BVN is a hard no for
the owner, so Squad cannot settle live money. Integration stays
sandbox-ready in code; do not configure live keys unless that changes.

**Selar (primary NGN, pending account setup):** hosted product
checkout per plan via env URLs (`SELAR_RADAR_MONTHLY_URL`,
`SELAR_RADAR_QUARTERLY_URL`, `SELAR_PRO_MONTHLY_URL`,
`SELAR_PRO_QUARTERLY_URL`; fail-closed/hidden when unset or non-Selar
host). Official NGN fee 4% + ₦50/sale, payout 1 day after sale
(selar.com/pricing). Buyer pays with their SEV account email, then
submits the Selar order ID as labelled proof; admin matches against
the Selar sale and verifies (activation labelled `selar`). Selar
announced Custom Webhooks (sales/refunds/subscription changes,
dashboard Integrations) and a Zapier webhook, but publishes no
payload schema, signature scheme, or verify API — so
`POST /api/payments/selar/webhook` is fail-closed without
`SELAR_WEBHOOK_SECRET`, shared-secret authenticated, and only
auto-activates with `SELAR_WEBHOOK_AUTO_ACTIVATE=true` on an exact
single-order email+amount(+product) match; otherwise it files a
`selar_webhook` proof for admin confirmation. Confirm payload with a
test sale before enabling auto-activate. No license-key/activation-code
delivery is assumed from Selar; access is granted in-app.

- **Page** — `/checkout` (buy/renew selector; renewal reminders land
  here) and `/checkout/:orderId`: SEV branding, plan/price/period
  summary, buyer email, method choice (Squad card/transfer/USSD when
  configured, manual/Grey transfer + proof), buyer states
  pending → processing/verifying → paid/activated, plus failed/expired.
  Honest copy on-page: education only, no profit promises, <30-alert /
  negative-backtest gate, never BVN/card on our site.
- **API** — `GET /api/orders/:id/checkout` (owner-only; other users get
  404), `GET /api/orders/:id/receipt` (409 until verified),
  `POST /api/orders/:id/receipt/email` (resend). Squad callback returns
  to `/checkout/:orderId?squad_ref=…` and verifies server-side.
- **Receipts** — snapshot frozen at activation (order ref, plan,
  amount, period, method, Squad reference, activation + expiry dates),
  shown on the checkout page and emailed via the existing provider
  setup (Resend first) on both Squad and manual activation. Email is
  fail-soft: no provider = no send, in-app receipt stays valid.
- **Admin** — `/admin` overview adds orders/verified by method (Squad
  vs manual), buyer checkout-state counts, NGN gross / Squad gross /
  manual gross / estimated Squad fees / estimated net (estimates:
  card 1.5% cap ₦2,000, transfer 1% cap ₦1,000, USSD ₦20, unknown
  channel at card rate; channel captured from Squad verify), plus the
  existing funnel/conversion counts.
- **Virtual accounts (future hook)** — `user.virtualAccount`
  `{provider:'squad', status:'not_available', accountNumber:null, …}`
  is a data-model field only, shown in admin/docs as not yet
  available, never buyer-facing, no fake numbers. Real per-user
  virtual accounts wait on Squad KYC + virtual-account API.

## Measurement (privacy-first)

`POST /api/events` stores **aggregate counts only** (allowlisted names,
sanitised `utm_source`): page/pricing views, plan/trial clicks, waitlist,
register, order created/proof/verified, trial started, shares. No IPs,
emails or fingerprints; no third-party tracker. `/admin` overview shows
verified revenue by currency/plan, pending order value, orders by status,
active subs by plan, MRR estimate (USD list prices, labelled estimate),
trials, referrals, waitlist interest, funnel + conversion %.

## Still needs owner input

- **NGN bank details** (`NGN_BANK_NAME/NGN_ACCOUNT_NAME/NGN_ACCOUNT_NUMBER`
  in Vercel env) — until set, NGN orders wait for manual details. USD/EUR/
  GBP Grey are configured via env.
- **Custom email domain + provider key** (`RESEND_API_KEY` etc. +
  `EMAIL_FROM` on a verified domain) — unlocks verification codes,
  password reset, proof-submitted admin pings and renewal reminders.
  Without it those flows say so honestly instead of faking sends.
- **Stooq API key** (`STOOQ_API_KEY`) — optional extra candle provider.
- **Selar account/products** — create seller account (store name SEV
  Radar / Blxkhearted Xvn only, never real name buyer-facing), connect
  payout bank, create 4 NGN products at ₦37,500 / ₦90,000 / ₦75,000 /
  ₦187,500 with education-only copy, set the 4 `SELAR_*_URL` env vars,
  register the custom webhook + secret, run a test sale, then decide
  on auto-activate.
- **Squad NGN gateway** — PARKED (KYC requires BVN+NIN, hard no).
  Integration is built sandbox-ready
  (`lib/squad.js`): hosted checkout from an existing NGN order, unique
  `SEV-<orderRef>-<plan>-<billing>-<hex>` reference, amount in kobo,
  HMAC-SHA512 webhook (`x-squad-encrypted-body`, uppercase hex, secret
  key), server-side verify before activation, idempotent activation with
  stacking + referral reward shared with manual verify. Manual/Grey
  proof flow remains the fallback and is never removed. To activate:
  1. ~~Complete Squad signup/KYC~~ — done 2026-12-15: BVN mandatory, stopped. Only revisit if owner lifts the BVN rule.
  2. Sandbox first: set `SQUAD_SECRET_KEY`/`SQUAD_PUBLIC_KEY` (test keys)
     in Vercel env, leave `SQUAD_ENV=sandbox`, register webhook
     `https://sev-radar.vercel.app/api/payments/squad/webhook` in the
     Squad dashboard, run a test payment end-to-end.
  3. Only then swap in live keys and set `SQUAD_ENV=live`.
  `SQUAD_WEBHOOK_SECRET` is optional (docs sign with the secret key).
  Without `SQUAD_SECRET_KEY` all Squad routes return `setup_required`
  and the dashboard button is disabled with honest copy.

## Guardrails

- Never quote win rate/returns below 30 journaled alerts; keep the
  negative backtest visible in `docs/BACKTEST.md`.
- Refund rule shown on the landing FAQ: unactivatable verified payment =
  refund; activated+used access = final (trial/proof first).
- Secrets only in Vercel env; account numbers are shown to a buyer only
  on their own order.
