'use strict';
/**
 * Monetization helpers: referral codes, privacy-first funnel analytics
 * (aggregate counts only — no IPs, emails or fingerprints stored),
 * attribution sanitising and the admin revenue summary.
 * No performance claims anywhere: revenue = verified manual payments only.
 */
const crypto = require('crypto');
const { getPlans } = require('./plans');
const S = require('./services');
const Checkout = require('./checkout');

const CURRENCIES = ['NGN', 'USD', 'EUR', 'GBP'];
const TRIAL_DAYS = 7;
const REFERRAL_REWARD_DAYS = 7;
const ORDER_PAY_WINDOW_HOURS = 72;

const EVENT_NAMES = [
  'page_view', 'pricing_view', 'plan_click', 'trial_click', 'register_click',
  'waitlist_join', 'register', 'order_created', 'proof_submitted',
  'order_verified', 'trial_started', 'referral_click', 'share_click',
  'chart_open', 'upgrade_click',
];

function sanitizeSource(v) {
  const s = String(v || '').trim().toLowerCase();
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(s) ? s : null;
}
function sanitizeRef(v) {
  const s = String(v || '').trim().toUpperCase();
  return /^BX-[A-Z0-9]{6}$/.test(s) ? s : null;
}
function newReferralCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(6)) s += alphabet[b % alphabet.length];
  return 'BX-' + s;
}
/** Assign (once) a unique referral code; returns the code. */
function ensureReferralCode(db, user) {
  if (user.referralCode) return user.referralCode;
  let code = newReferralCode();
  while (Object.values(db.users).some(u => u.referralCode === code)) code = newReferralCode();
  user.referralCode = code;
  return code;
}
function referralStats(db, user) {
  const referred = Object.values(db.users).filter(u => u.referredBy && u.referredBy === user.referralCode);
  const rewarded = referred.filter(u => u.referralRewardedAt);
  return {
    code: user.referralCode || null,
    link: user.referralCode ? '/?ref=' + user.referralCode : null,
    referredCount: referred.length,
    rewardedCount: rewarded.length,
    rewardDaysEach: REFERRAL_REWARD_DAYS,
    daysEarned: rewarded.length * REFERRAL_REWARD_DAYS,
    rule: 'When someone who registered with your link makes their first verified payment, you both get +' +
      REFERRAL_REWARD_DAYS + ' days. No cash payout, no self-referral.',
  };
}

/** Aggregate-only event recording. Lazily creates db.events on old docs. */
function recordEvent(db, name, source) {
  if (!EVENT_NAMES.includes(name)) return false;
  db.events = db.events || { total: {}, byDay: {}, sources: {} };
  const day = new Date().toISOString().slice(0, 10);
  db.events.total[name] = (db.events.total[name] || 0) + 1;
  db.events.byDay[day] = db.events.byDay[day] || {};
  db.events.byDay[day][name] = (db.events.byDay[day][name] || 0) + 1;
  const src = sanitizeSource(source);
  if (src) {
    db.events.sources[src] = db.events.sources[src] || {};
    db.events.sources[src][name] = (db.events.sources[src][name] || 0) + 1;
  }
  // Keep the single-document store bounded: 90 days of daily buckets.
  const days = Object.keys(db.events.byDay).sort();
  while (days.length > 90) delete db.events.byDay[days.shift()];
  return true;
}

function revenueSummary(db, env = process.env, now = Date.now()) {
  const users = Object.values(db.users || {});
  const orders = Object.values(db.orders || {});
  const verified = orders.filter(o => o.status === 'verified');
  const sumBy = (list, keyFn) => {
    const out = {};
    for (const o of list) { const k = keyFn(o); out[k] = (out[k] || 0) + o.amount; }
    return out;
  };
  const revenueVerified = sumBy(verified, o => o.currency);
  const revenueByPlan = {};
  for (const o of verified) {
    revenueByPlan[o.plan] = revenueByPlan[o.plan] || {};
    revenueByPlan[o.plan][o.currency] = (revenueByPlan[o.plan][o.currency] || 0) + o.amount;
  }
  const pending = orders.filter(o => ['awaiting_payment', 'awaiting_payment_details', 'proof_submitted'].includes(o.status));
  const ordersByStatus = {};
  for (const o of orders) ordersByStatus[o.status] = (ordersByStatus[o.status] || 0) + 1;
  // Branded-checkout breakdown: method (Squad vs manual/Grey), buyer
  // checkout states, and NGN gross/fees/net. Squad fees are ESTIMATES
  // from published rates (card 1.5% cap ₦2,000; transfer 1% cap ₦1,000;
  // USSD ₦20; unknown channel at card rate) — actual settlement wins.
  const ordersByMethod = { selar: 0, squad: 0, manual: 0 };
  const verifiedByMethod = { selar: 0, squad: 0, manual: 0 };
  const ordersByCheckoutState = {};
  for (const o of orders) {
    ordersByMethod[Checkout.orderMethod(o)] += 1;
    const st = Checkout.checkoutState(o, now);
    ordersByCheckoutState[st] = (ordersByCheckoutState[st] || 0) + 1;
  }
  let ngnGross = 0, ngnSquadGross = 0, ngnSelarGross = 0, ngnManualGross = 0, ngnEstimatedFees = 0, ngnEstimatedSelarFees = 0;
  for (const o of verified) {
    verifiedByMethod[Checkout.orderMethod(o)] += 1;
    if (o.currency !== 'NGN') continue;
    ngnGross += o.amount;
    if (Checkout.orderMethod(o) === 'squad') {
      ngnSquadGross += o.amount;
      ngnEstimatedFees += Checkout.estimateSquadFee(o.amount, o.squad && o.squad.channel).fee;
    } else if (Checkout.orderMethod(o) === 'selar') {
      ngnSelarGross += o.amount;
      ngnEstimatedSelarFees += Checkout.estimateSelarFee(o.amount).fee;
    } else ngnManualGross += o.amount;
  }
  const round2 = n => Math.round(n * 100) / 100;
  const ngn = {
    gross: round2(ngnGross),
    squadGross: round2(ngnSquadGross),
    selarGross: round2(ngnSelarGross),
    manualGross: round2(ngnManualGross),
    estimatedSquadFees: round2(ngnEstimatedFees),
    estimatedSelarFees: round2(ngnEstimatedSelarFees),
    estimatedNet: round2(ngnGross - ngnEstimatedFees - ngnEstimatedSelarFees),
    feeBasis: 'Estimate only: Selar NGN 4% + ₦50/sale; Squad card 1.5% capped ₦2,000, transfer 1% capped ₦1,000, USSD ₦20. Manual/Grey assumed no gateway fee.',
  };
  const virtualAccounts = {
    status: 'not_yet_available',
    assigned: users.filter(u => u.virtualAccount && u.virtualAccount.accountNumber).length,
    note: 'Per-user Squad virtual accounts are a data-model hook only until Squad KYC + virtual account API are live. No account numbers are issued yet.',
  };

  // Active paid subs (owner lifetime excluded) + monthly-equivalent estimate
  // at current USD list prices. Estimate only — labelled as such in admin UI.
  const plans = getPlans(env);
  const activeByPlan = {};
  let mrrUsdEstimate = 0;
  for (const u of users) {
    if (u.role === 'owner') continue;
    const view = S.subscriptionView(u, env, now);
    if (!view.active) continue;
    activeByPlan[view.plan] = (activeByPlan[view.plan] || 0) + 1;
    const plan = plans.find(p => p.id === view.plan);
    if (plan) {
      const billing = (u.subscription && u.subscription.billing) === 'quarterly' ? 'quarterly' : 'monthly';
      mrrUsdEstimate += billing === 'quarterly' ? plan.prices.quarterly.USD / 3 : plan.prices.monthly.USD;
    }
  }
  const events = (db.events && db.events.total) || {};
  const funnel = {};
  for (const n of EVENT_NAMES) funnel[n] = events[n] || 0;
  const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
  const waitlistInterest = {};
  for (const w of db.waitlist || []) {
    const k = w.interest || 'unspecified';
    waitlistInterest[k] = (waitlistInterest[k] || 0) + 1;
  }
  return {
    users: users.length,
    waitlist: (db.waitlist || []).length,
    waitlistInterest,
    ordersPending: orders.filter(o => o.status === 'proof_submitted').length,
    ordersTotal: orders.length,
    ordersByStatus,
    ordersByMethod,
    verifiedByMethod,
    ordersByCheckoutState,
    ngn,
    virtualAccounts,
    activeSubs: Object.values(activeByPlan).reduce((a, b) => a + b, 0),
    activeByPlan,
    revenueVerified,
    revenueByPlan,
    pendingValue: sumBy(pending, o => o.currency),
    verifiedOrders: verified.length,
    mrrUsdEstimate: Math.round(mrrUsdEstimate * 100) / 100,
    trialsStarted: users.filter(u => u.trialUsedAt).length,
    referrals: {
      referredUsers: users.filter(u => u.referredBy).length,
      rewarded: users.filter(u => u.referralRewardedAt).length,
      rewardDaysEach: REFERRAL_REWARD_DAYS,
    },
    funnel,
    funnelSources: (db.events && db.events.sources) || {},
    conversion: {
      pricingToOrderPct: pct(funnel.order_created, funnel.pricing_view),
      orderToVerifiedPct: pct(verified.length, orders.length),
      registerToOrderPct: pct(funnel.order_created, funnel.register),
    },
    codes: Object.values(db.codes || {}).length,
  };
}

module.exports = {
  CURRENCIES, TRIAL_DAYS, REFERRAL_REWARD_DAYS, ORDER_PAY_WINDOW_HOURS,
  EVENT_NAMES, sanitizeSource, sanitizeRef, newReferralCode,
  ensureReferralCode, referralStats, recordEvent, revenueSummary,
};
