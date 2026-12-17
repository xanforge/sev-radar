# Selar product spec — SEV Radar Lite (Nigeria pass)

Create this product in the existing Selar store (https://selar.com/m/sevradar).
Until it exists, the in-app Radar Lite card links to the store front.

## Exact fields

- **Product name:** SEV Radar Lite — Nigeria Pass (1 Month)
- **Price:** ₦2,500
- **Type:** Digital product / subscription pass, 1 month access
- **Delivery:** Manual activation. Buyer must pay with the same email as
  their SEV Radar account, then submit the Selar order ID in-app
  (checkout proof) or reply to the receipt email with it. Access is
  switched on manually after the sale is matched. No auto-renew.
- **Cover:** SEV Radar / BX branding only — no real name or photo.

## Description (paste as-is)

SEV Radar Lite is the cheap Nigeria entry pass to SEV Radar: basic SEV
alerts and saved chart layouts for 1 month, without the full Radar/Pro
toolset.

How activation works: pay here with the SAME email as your SEV Radar
account (create a free account first at sev-radar.vercel.app if you do
not have one), then submit your Selar order ID in the app so we can
match your payment and activate Lite manually. Activation is manual,
not instant. No auto-renew and no card kept on file — when the month
ends, it ends, unless you buy again.

Honest note before you pay: SEV Radar's performance is unproven. The
first backtest was negative and the public journal is still below our
30-alert proof gate, so no win rate is quoted. Lite buys chart tools,
basic alerts and saved layouts — education only, never guaranteed
returns, and not financial advice. Check the free chart and public
proof log at sev-radar.vercel.app first; only pay if the tools earn it.

We will never ask for your BVN or card details outside Selar's own
checkout. Anyone who does is not us.

## After creation

1. Copy the product URL.
2. Point the Radar Lite card in `site/index.html` (`#radar-lite`) at the
   product URL instead of the store front, redeploy, verify live.
3. Optional later: add a `SELAR_LITE_MONTHLY_URL` env var + plan wiring
   if Lite becomes a first-class in-app plan. For now fulfilment is
   manual activation against the matched Selar sale (same as other
   Selar orders — see docs/MONETIZATION.md).
