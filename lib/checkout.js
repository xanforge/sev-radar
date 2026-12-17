'use strict';
/**
 * SEV Radar branded checkout layer.
 *
 * Buyer-facing checkout/receipt logic lives here so the experience feels
 * like SEV Radar's own payment system, while a licensed partner (Squad)
 * moves NGN money and Grey/manual transfer remains the fallback.
 * This module never sees card details or BVN, never invents account
 * numbers, and never activates access — activation stays behind
 * server-side Squad verification or admin statement review in app.js.
 */
const { findPlan, BILLING_DAYS } = require('./plans');
const Selar = require('./selar');

const CHECKOUT_STATES = ['pending', 'processing', 'paid', 'failed', 'expired'];
const STATE_LABELS = {
  pending: 'Pending payment',
  processing: 'Processing / verifying',
  paid: 'Paid — access activated',
  failed: 'Failed',
  expired: 'Expired',
};

const HONEST_COPY = {
  educationOnly: 'Education only — not financial advice. Paid access buys tools, alerts and journal access, never guaranteed returns.',
  proofGate: 'Proof first: the journal is below the 30-alert gate and the published backtest is negative, so no win rate is claimed. Judge from the public proof log and free trial before paying.',
  neverAsk: 'We never ask for BVN or card details on this site. Payment details are entered only on Selar or Squad hosted checkout.',
  noAutoRenew: 'No auto-renew and no card on file. Renewals stack onto remaining time.',
};

/** Map stored order status (+ Squad sub-status) to a buyer checkout state. */
function checkoutState(order, now = Date.now()) {
  if (!order) return 'failed';
  if (order.status === 'verified') return 'paid';
  if (order.status === 'rejected') return 'failed';
  if (order.squad && order.squad.status === 'verification_mismatch') return 'failed';
  if (order.status === 'expired') return 'expired';
  const open = ['awaiting_payment', 'awaiting_payment_details', 'proof_submitted'].includes(order.status);
  if (open && order.expiresAt && new Date(order.expiresAt).getTime() < now &&
      order.status !== 'proof_submitted') return 'expired';
  if (order.status === 'proof_submitted') return 'processing';
  if (order.squad && ['initiating', 'initiated', 'paid'].includes(order.squad.status)) return 'processing';
  return 'pending';
}

/** 'squad' once Squad is involved/paid, otherwise the manual/Grey path. */
function orderMethod(order) {
  if (!order) return 'manual';
  if (['squad', 'selar', 'manual'].includes(order.paymentMethod)) return order.paymentMethod;
  if (order.selar && (order.selar.status === 'paid' || order.status === 'verified')) return 'selar';
  if (order.squad && (order.squad.status === 'paid' || order.status === 'verified')) return 'squad';
  if (order.squad && order.squad.reference) return 'squad';
  return 'manual';
}

function normalizeChannel(raw) {
  const s = String(raw || '').toLowerCase();
  if (/ussd/.test(s)) return 'ussd';
  if (/transfer|bank|virtual/.test(s)) return 'transfer';
  if (/card|visa|master|verve/.test(s)) return 'card';
  return 'unknown';
}

/**
 * Estimated Squad fee in NGN (merchant absorbs it; pass_charge=false).
 * Official pricing page figures: card 1.5% capped ₦2,000, transfer 1%
 * capped ₦1,000, USSD ₦20 flat. Unknown channel is estimated at the
 * card rate (the most expensive) and labelled as an estimate.
 */
function estimateSquadFee(amountNgn, channel) {
  const amount = Number(amountNgn) || 0;
  const ch = normalizeChannel(channel);
  let fee;
  if (ch === 'ussd') fee = 20;
  else if (ch === 'transfer') fee = Math.min(amount * 0.01, 1000);
  else fee = Math.min(amount * 0.015, 2000); // card + unknown (conservative)
  return {
    channel: ch,
    fee: Math.round(fee * 100) / 100,
    net: Math.round((amount - fee) * 100) / 100,
    estimate: true,
    basis: ch === 'ussd' ? 'USSD ₦20 flat (estimate)'
      : ch === 'transfer' ? 'Transfer 1% capped ₦1,000 (estimate)'
        : ch === 'card' ? 'Card 1.5% capped ₦2,000 (estimate)'
          : 'Channel unknown — estimated at card 1.5% capped ₦2,000',
  };
}

/**
 * Future per-user virtual accounts (Squad) — data-model hook only.
 * No account number exists until Squad onboarding/KYC and the virtual
 * account API are live; never fabricate one.
 */
function defaultVirtualAccount() {
  return {
    provider: 'squad', status: 'not_available',
    accountNumber: null, bankName: null, accountName: null,
    createdAt: null, updatedAt: null,
  };
}
function ensureVirtualAccountHook(user) {
  if (user && !user.virtualAccount) user.virtualAccount = defaultVirtualAccount();
  return user ? user.virtualAccount : null;
}

/** Receipt snapshot for a verified order; null before activation. */
function buildReceipt(order, user, env = process.env) {
  if (!order || order.status !== 'verified') return null;
  if (order.receipt) return order.receipt;
  const plan = findPlan(order.plan, env);
  const method = orderMethod(order);
  return {
    receiptId: order.reference,
    orderId: order.id,
    orderReference: order.reference,
    buyerEmail: (user && user.email) || order.email || null,
    plan: order.plan,
    planName: plan ? plan.name : order.plan,
    billing: order.billing,
    periodDays: BILLING_DAYS[order.billing] || 30,
    amount: order.amount,
    currency: order.currency,
    method,
    methodLabel: method === 'squad' ? 'Squad (card / transfer / USSD)'
      : method === 'selar' ? 'Selar hosted checkout' : 'Manual transfer (Grey / bank)',
    squadReference: order.squad ? order.squad.reference : null,
    selarReference: order.selar ? (order.selar.orderId || null) : null,
    activatedAt: order.activatedAt || order.reviewedAt || null,
    subscriptionExpiresAt: user && user.subscription ? user.subscription.expiresAt : null,
    note: HONEST_COPY.educationOnly + ' ' + HONEST_COPY.noAutoRenew,
  };
}

function receiptEmail(receipt, appUrl) {
  const base = String(appUrl || 'https://sev-radar.vercel.app').replace(/\/+$/, '');
  const money = receipt.currency + ' ' + Number(receipt.amount).toLocaleString('en-NG');
  return {
    subject: 'SEV Radar receipt ' + receipt.receiptId + ' — ' + receipt.planName + ' activated',
    text: [
      'Thanks — your SEV Radar payment is verified and access is activated.',
      '',
      'Receipt: ' + receipt.receiptId,
      'Plan: ' + receipt.planName + ' (' + receipt.billing + ', ' + receipt.periodDays + ' days)',
      'Amount: ' + money,
      'Method: ' + receipt.methodLabel,
      receipt.squadReference ? 'Squad reference: ' + receipt.squadReference : null,
      receipt.selarReference ? 'Selar order: ' + receipt.selarReference : null,
      receipt.activatedAt ? 'Activated: ' + new Date(receipt.activatedAt).toUTCString() : null,
      receipt.subscriptionExpiresAt
        ? 'Access expires: ' + new Date(receipt.subscriptionExpiresAt).toUTCString() +
          ' (renewals stack onto remaining time; no auto-renew, no card on file)'
        : null,
      '',
      'View your receipt: ' + base + '/checkout/' + receipt.orderId,
      'Dashboard: ' + base + '/dashboard',
      '',
      HONEST_COPY.educationOnly,
      HONEST_COPY.proofGate,
    ].filter(Boolean).join('\n'),
  };
}

/**
 * Buyer checkout view-model. `instructions` is the manual/Grey payment
 * instruction object from services.paymentInstructions (env-only details).
 */
function checkoutView({ order, user, env = process.env, instructions, squadConfigured, squadMode, now = Date.now() }) {
  const plan = findPlan(order.plan, env);
  const state = checkoutState(order, now);
  const isNgn = order.currency === 'NGN';
  return {
    state,
    stateLabel: STATE_LABELS[state],
    checkoutPath: '/checkout/' + order.id,
    buyerEmail: (user && user.email) || order.email || null,
    summary: {
      plan: order.plan,
      planName: plan ? plan.name : order.plan,
      tagline: plan ? plan.tagline : null,
      billing: order.billing,
      periodDays: BILLING_DAYS[order.billing] || 30,
      amount: order.amount,
      currency: order.currency,
      orderReference: order.reference,
      createdAt: order.createdAt,
      payBy: order.expiresAt || null,
    },
    methods: [
      {
        id: 'selar',
        label: 'Selar — card / transfer / USSD',
        available: isNgn && !!Selar.productUrl(order.plan, order.billing, env) &&
          ['pending', 'processing'].includes(state),
        configured: !!Selar.productUrl(order.plan, order.billing, env),
        checkoutUrl: isNgn && ['pending', 'processing'].includes(state)
          ? Selar.productUrl(order.plan, order.billing, env) : null,
        note: !isNgn
          ? 'Selar checkout here is for NGN orders. Use Grey manual transfer for ' + order.currency + '.'
          : Selar.productUrl(order.plan, order.billing, env)
            ? 'Pay on Selar hosted checkout using this same email (' + ((user && user.email) || order.email || 'your account email') + '), then submit your Selar order ID below so we can match and activate. Education only — no profit promises. Never pay twice for one order.'
            : 'Selar checkout is not configured yet for this plan. Use manual transfer below — do not pay anywhere else.',
      },
      {
        id: 'squad',
        label: 'Squad — card / transfer / USSD',
        available: isNgn && !!squadConfigured && ['pending', 'processing'].includes(state),
        configured: !!squadConfigured,
        mode: squadMode || 'sandbox',
        channels: ['card', 'transfer', 'ussd'],
        note: !isNgn
          ? 'Squad checkout is NGN only. Use Grey manual transfer for ' + order.currency + '.'
          : squadConfigured
            ? 'You will be redirected to Squad hosted checkout. Access activates only after server-side verification — never pay twice for one order.'
            : 'Squad checkout is not configured yet. Use manual transfer below — do not pay anywhere else.',
      },
      {
        id: 'manual',
        label: isNgn ? 'Manual bank transfer + proof' : 'Grey ' + order.currency + ' transfer + proof',
        available: ['pending', 'processing'].includes(state),
        instructions: instructions || null,
        note: 'Transfer the exact amount with the order reference as narration, then submit proof. Admin verifies against the actual statement before activating.',
      },
    ],
    receipt: buildReceipt(order, user, env),
    copy: HONEST_COPY,
  };
}

module.exports = {
  CHECKOUT_STATES, STATE_LABELS, HONEST_COPY,
  checkoutState, orderMethod, normalizeChannel, estimateSquadFee,
  defaultVirtualAccount, ensureVirtualAccountHook,
  buildReceipt, receiptEmail, checkoutView, estimateSelarFee: Selar.estimateSelarFee,
};
