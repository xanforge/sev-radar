'use strict';
/** Pure domain logic: subscriptions, preferences, audit, public views. */
const { BILLING_DAYS, graceDays } = require('./plans');
const Checkout = require('./checkout');

const PERMISSIONS = ['payments', 'codes', 'users', 'telegram', 'stats'];
function isValidTimeZone(zone) {
  if (zone === 'UTC') return true;
  try { Intl.DateTimeFormat('en-US', { timeZone: zone }); return true; } catch { return false; }
}
function userPermissions(user) {
  if (!user) return [];
  if (user.role === 'owner') return [...PERMISSIONS];
  if (user.role !== 'admin') return [];
  // Bootstrap admins (ADMIN_EMAILS, permissions unset) get all; owner can narrow.
  return Array.isArray(user.permissions) ? user.permissions.filter(x => PERMISSIONS.includes(x)) : [...PERMISSIONS];
}
function hasPermission(user, perm) { return userPermissions(user).includes(perm); }

function audit(db, actor, action, target, detail, extra) {
  db.audit.push(Object.assign({ at: new Date().toISOString(), actor, action, target: target || null, detail: detail || null }, extra || {}));
  if (db.audit.length > 1000) db.audit = db.audit.slice(-1000);
}

/** Computed subscription status. Stored: user.subscription {plan, expiresAt, startedAt, source} */
function subscriptionView(user, env = process.env, now = Date.now()) {
  if (user && user.role === 'owner') {
    return { plan: 'pro', status: 'lifetime', expiresAt: null, startedAt: null,
      source: 'owner', daysLeft: null, graceEndsAt: null, active: true };
  }
  const sub = user && user.subscription;
  if (!sub || !sub.plan || sub.plan === 'free' || !sub.expiresAt) {
    return { plan: 'free', status: 'free', expiresAt: null, daysLeft: 0, graceEndsAt: null, active: false };
  }
  const exp = new Date(sub.expiresAt).getTime();
  const graceEnd = exp + graceDays(env) * 86400000;
  let status = 'expired';
  if (now <= exp) status = 'active';
  else if (now <= graceEnd) status = 'grace';
  return {
    plan: sub.plan, status, expiresAt: sub.expiresAt,
    startedAt: sub.startedAt || null, source: sub.source || null,
    daysLeft: Math.max(0, Math.ceil((exp - now) / 86400000)),
    graceEndsAt: new Date(graceEnd).toISOString(),
    active: status === 'active' || status === 'grace',
  };
}

/** Activate/extend with stacking: new period starts at max(now, current expiry). */
function applySubscription(user, plan, billing, source, now = Date.now()) {
  return applySubscriptionDays(user, plan, BILLING_DAYS[billing] || 30, source, now, billing);
}
function applySubscriptionDays(user, plan, days, source, now = Date.now(), billing = null) {
  const current = user.subscription && user.subscription.expiresAt
    ? new Date(user.subscription.expiresAt).getTime() : 0;
  const base = Math.max(now, current);
  const expiresAt = new Date(base + days * 86400000).toISOString();
  user.subscription = {
    plan, billing: billing || (days >= 90 ? 'quarterly' : 'monthly'), expiresAt, source,
    startedAt: (user.subscription && user.subscription.startedAt) || new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  return user.subscription;
}

const MARKETS = ['XAUUSD', 'GER40', 'US30', 'NAS100', 'BTCUSD', 'ETHUSD', 'SOLUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'DERIV_SYNTHETICS'];
const CATEGORIES = ['metals', 'indices', 'crypto', 'forex', 'synthetics'];

function defaultPreferences() {
  return {
    markets: [], categories: [], minGrade: 'B', minRR: 3,
    directions: ['buy', 'sell'], telegramAlerts: true,
    quietHours: { enabled: false, start: '23:00', end: '06:00', timezone: 'Africa/Lagos' },
  };
}

function validatePreferences(input) {
  if (!input || typeof input !== 'object') return { error: 'preferences_object_required' };
  const p = defaultPreferences();
  const arr = (v, allowed, name) => {
    if (v === undefined) return null;
    if (!Array.isArray(v) || v.some(x => !allowed.includes(x))) return name + '_invalid';
    return null;
  };
  let e;
  if ((e = arr(input.markets, MARKETS, 'markets'))) return { error: e };
  if ((e = arr(input.categories, CATEGORIES, 'categories'))) return { error: e };
  if (input.markets) p.markets = [...new Set(input.markets)];
  if (input.categories) p.categories = [...new Set(input.categories)];
  if (input.minGrade !== undefined) {
    if (!['A', 'B'].includes(input.minGrade)) return { error: 'minGrade_must_be_A_or_B' };
    p.minGrade = input.minGrade;
  }
  if (input.minRR !== undefined) {
    const n = Number(input.minRR);
    if (!Number.isFinite(n) || n < 1 || n > 100) return { error: 'minRR_must_be_1_to_100' };
    p.minRR = n;
  }
  if (input.directions !== undefined) {
    if (!Array.isArray(input.directions) || !input.directions.length ||
        input.directions.some(d => !['buy', 'sell'].includes(d))) return { error: 'directions_invalid' };
    p.directions = [...new Set(input.directions)];
  }
  if (input.telegramAlerts !== undefined) {
    if (typeof input.telegramAlerts !== 'boolean') return { error: 'telegramAlerts_must_be_boolean' };
    p.telegramAlerts = input.telegramAlerts;
  }
  if (input.quietHours !== undefined) {
    const q = input.quietHours;
    const time = /^\d{2}:\d{2}$/;
    if (!q || typeof q !== 'object' || typeof q.enabled !== 'boolean' ||
        !time.test(q.start || '') || !time.test(q.end || '') ||
        typeof q.timezone !== 'string' || q.timezone.length > 64 ||
        !isValidTimeZone(q.timezone)) return { error: 'quietHours_invalid' };
    const [sh, sm] = q.start.split(':').map(Number);
    const [eh, em] = q.end.split(':').map(Number);
    if (sh > 23 || eh > 23 || sm > 59 || em > 59) return { error: 'quietHours_invalid' };
    p.quietHours = { enabled: q.enabled, start: q.start, end: q.end, timezone: q.timezone };
  }
  return { value: p };
}

function publicUser(user, env) {
  return {
    id: user.id, email: user.email, role: user.role, verified: !!user.verified,
    disabled: !!user.disabled, permissions: userPermissions(user),
    createdAt: user.createdAt,
    telegram: user.telegram ? { username: user.telegram.username || null, linked: true } : { linked: false },
    subscription: subscriptionView(user, env),
    referralCode: user.referralCode || null,
    trialUsed: !!user.trialUsedAt,
  };
}

function publicOrder(order) {
  return {
    id: order.id, reference: order.reference, plan: order.plan, billing: order.billing,
    currency: order.currency, amount: order.amount, status: order.status,
    createdAt: order.createdAt, proof: order.proof || null,
    reviewNote: order.reviewNote || null, reviewedAt: order.reviewedAt || null,
    expiresAt: order.expiresAt || null, source: order.source || null,
    checkoutState: Checkout.checkoutState(order),
    checkoutPath: '/checkout/' + order.id,
    paymentMethod: order.status === 'verified' ? Checkout.orderMethod(order) : null,
    receiptAvailable: order.status === 'verified',
    squad: order.squad ? { reference: order.squad.reference, status: order.squad.status,
      channel: order.squad.channel || null,
      checkoutUrl: order.squad.status === 'initiated' ? order.squad.checkoutUrl : null } : null,
    selar: order.selar ? { status: order.selar.status, orderId: order.selar.orderId || null } : null,
  };
}

/** Payment instructions from env only — never invent account numbers. */
function paymentInstructions(currency, reference, env = process.env) {
  if (currency === 'USD') {
    const name = env.GREY_USD_ACCOUNT_NAME, number = env.GREY_USD_ACCOUNT_NUMBER, bank = env.GREY_USD_BANK;
    if (name && number) {
      return { ready: true, method: 'Grey USD account', accountName: name, accountNumber: number, bank: bank || null,
        accountType: env.GREY_USD_ACCOUNT_TYPE || null, achRouting: env.GREY_USD_ACH_ROUTING || null,
        wireRouting: env.GREY_USD_WIRE_ROUTING || null, bankAddress: env.GREY_USD_BANK_ADDRESS || null,
        narration: reference,
        note: 'Send the exact amount and use the order reference as narration/reference if your bank allows it.' };
    }
  } else if (currency === 'EUR' || currency === 'GBP') {
    const p = 'GREY_' + currency + '_';
    const name = env[p + 'ACCOUNT_NAME'], bank = env[p + 'BANK'];
    const iban = env[p + 'IBAN'], number = env[p + 'ACCOUNT_NUMBER'];
    if (name && (iban || number)) {
      return { ready: true, method: 'Grey ' + currency + ' account', accountName: name, bank: bank || null,
        iban: iban || null, accountNumber: number || null, sortCode: env[p + 'SORT_CODE'] || null,
        swift: env[p + 'SWIFT'] || null, bankAddress: env[p + 'BANK_ADDRESS'] || null, narration: reference,
        note: 'Send the exact amount and use the order reference as narration/reference if your bank allows it.' };
    }
  } else {
    const bank = env.NGN_BANK_NAME, name = env.NGN_ACCOUNT_NAME, number = env.NGN_ACCOUNT_NUMBER;
    if (bank && name && number) {
      return { ready: true, method: 'Nigerian bank transfer', bank, accountName: name, accountNumber: number, narration: reference,
        note: 'Use the order reference as the transfer narration.' };
    }
  }
  return { ready: false, method: null,
    note: 'Payment details pending setup — contact admin (Telegram t.me/BlxkheartedSEV) with your order reference. Do not send money anywhere else.' };
}

module.exports = {
  audit, subscriptionView, applySubscription, applySubscriptionDays, defaultPreferences, validatePreferences,
  publicUser, publicOrder, paymentInstructions, MARKETS, CATEGORIES, PERMISSIONS, userPermissions, hasPermission,
};
