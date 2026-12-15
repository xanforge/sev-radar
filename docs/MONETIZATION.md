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

## Revenue path (how money actually arrives)

1. **Discovery** — public Telegram proof group, X/Threads/IG posts, SEO
   (OG/Twitter cards, sitemap, JSON-LD), share links. Tag links with
   `?utm_source=telegram|x|threads|whatsapp` to see what converts.
2. **Capture** — free chart, waitlist (with plan interest), register.
3. **Trial** — 7-day Radar, once per account, no card (`POST /api/trial/start`).
   If an email provider is configured the email must be verified first.
4. **Order** — dashboard order in NGN (bank transfer) or USD/EUR/GBP
   (Grey). Exact amount + `SEV-XXXXXX` reference as narration, 72h pay
   window, duplicate open orders are reused instead of stacked.
   Payment details come only from env; unconfigured currency = honest
   `awaiting_payment_details`, never invented numbers.
5. **Proof → verify** — buyer submits sender/amount/reference (BVN/card
   fields are actively rejected). Admins get an email ping if a provider
   is configured. Admin verifies against the actual Grey/bank statement
   in `/admin` → subscription activates/stacks. Activation codes remain
   the alternative fulfilment path.
6. **Retain** — private Telegram alerts, renewal reminder email at T-3d
   (cron), grace period, stacking renewals.
7. **Refer** — every account has a `BX-XXXXXX` link (`/?ref=BX-XXXXXX`).
   First verified payment by a referred user gives **both** +7 days,
   once. No cash payouts (no payout/KYC infrastructure), no self-referral.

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
- A real payment processor (later, only with proven payouts): add beside
  manual verification, never replace it blind. BVN-mandatory services
  stay ruled out.

## Guardrails

- Never quote win rate/returns below 30 journaled alerts; keep the
  negative backtest visible in `docs/BACKTEST.md`.
- Refund rule shown on the landing FAQ: unactivatable verified payment =
  refund; activated+used access = final (trial/proof first).
- Secrets only in Vercel env; account numbers are shown to a buyer only
  on their own order.
