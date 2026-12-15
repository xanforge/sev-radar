'use strict';
/**
 * Server-side feature entitlements.
 *
 * Free is a real basic chart, not a blank teaser. Premium data and
 * premium API modes are checked here on the server from the signed
 * session + stored subscription — hiding buttons in the UI is only a
 * convenience, never the enforcement. Owner = lifetime Pro. Admins get
 * Pro for operations/testing; ordinary users need an active/grace
 * Radar or Pro subscription.
 */
const { readDb, SetupError } = require('./store');
const A = require('./auth');
const S = require('./services');

const TIER_RANK = { free: 0, radar: 1, pro: 2 };

const FEATURE_TIERS = {
  basicChart: 'free',
  basicIndicators: 'free',
  basicDrawings: 'free',
  watchlist: 'free',
  priceAlerts: 'free',
  allProviders: 'radar',
  providerCompare: 'radar',
  compareOverlay: 'radar',
  screener: 'radar',
  depth: 'radar',
  tradesTape: 'radar',
  replay: 'radar',
  multiPane: 'radar',
  templates: 'radar',
  advancedIndicators: 'radar',
  advancedDrawings: 'radar',
  extendedTimeframes: 'radar',
  extendedHistory: 'radar',
  backtest: 'pro',
  backtestSweep: 'pro',
  paperTrading: 'pro',
  // Journal basics are free (limited entries); R stats + CSV export are Pro.
  tradeJournal: 'free',
  journalStats: 'pro',
  // Persistent server alerts + webhook/Telegram delivery are Radar;
  // the free tier keeps local in-page alerts (priceAlerts) + history.
  serverAlerts: 'radar',
  alertHistory: 'free',
  alertDelivery: 'radar',
  // SEV Script runs locally for everyone; account sync is Radar.
  scripting: 'free',
  scriptSync: 'radar',
  economicCalendar: 'free',
  // Rule-based coach basics free; journal-aware full report is Pro.
  sevCoach: 'free',
  sevCoachFull: 'pro',
  copyAlerts: 'radar',
  copyFeed: 'free',
  funding: 'pro',
  options: 'pro',
  globalMarket: 'pro',
  orderflow: 'pro',
  exportShare: 'pro',
};

const LIMITS = {
  free: { maxCandles: 300, watchlist: 5, alerts: 3, panes: 1, templates: 0,
    journal: 20, scripts: 0, copyAlerts: 0 },
  radar: { maxCandles: 1000, watchlist: 50, alerts: 50, panes: 4, templates: 50,
    journal: 500, scripts: 20, copyAlerts: 100 },
  pro: { maxCandles: 1000, watchlist: 50, alerts: 100, panes: 4, templates: 50,
    journal: 5000, scripts: 100, copyAlerts: 500 },
};

const FREE_SOURCES = ['deriv', 'binance', 'stooq'];
const FREE_TIMEFRAMES = ['M5', 'M15', 'H1', 'H4', 'D1'];

function tierForUser(user, env = process.env) {
  if (!user) return 'free';
  if (user.role === 'owner' || user.role === 'admin') return 'pro';
  const sub = S.subscriptionView(user, env);
  if (sub.active && (sub.plan === 'radar' || sub.plan === 'pro')) return sub.plan;
  return 'free';
}

function entitlementsForTier(tier) {
  const rank = TIER_RANK[tier] || 0;
  const features = {};
  for (const [feature, required] of Object.entries(FEATURE_TIERS)) {
    features[feature] = rank >= TIER_RANK[required];
  }
  return {
    tier,
    features,
    featureTiers: { ...FEATURE_TIERS },
    limits: { ...LIMITS[tier] },
    freeSources: [...FREE_SOURCES],
    freeTimeframes: [...FREE_TIMEFRAMES],
  };
}

function hasFeature(tier, feature) {
  const required = FEATURE_TIERS[feature];
  if (!required) return false;
  return (TIER_RANK[tier] || 0) >= TIER_RANK[required];
}

/**
 * Resolve the caller's tier. Anonymous/invalid session = free (basic
 * chart keeps working). The store is only read when a session cookie is
 * present, so free basic data does not depend on account storage.
 */
async function resolveAccess(req, env = process.env) {
  const cookies = A.parseCookies(req || { headers: {} });
  const token = cookies[A.SESSION_COOKIE];
  if (!token) {
    return { user: null, loggedIn: false, ...entitlementsForTier('free') };
  }
  let payload = null;
  try { payload = A.verifySession(token, env); } catch (_) { payload = null; }
  if (!payload) {
    return { user: null, loggedIn: false, invalidSession: true,
      ...entitlementsForTier('free') };
  }
  const db = await readDb(env); // SetupError propagates for premium checks
  const user = Object.values(db.users || {}).find((u) => u.id === payload.sub);
  if (!user || (user.disabled && user.role !== 'owner')) {
    return { user: null, loggedIn: false, invalidSession: true,
      ...entitlementsForTier('free') };
  }
  const tier = tierForUser(user, env);
  return {
    user, loggedIn: true,
    subscription: S.subscriptionView(user, env),
    ...entitlementsForTier(tier),
  };
}

/** Required tier for a candle/market-data request. */
function requiredTierForMarketData({ source, tf, limit, mode }) {
  const m = mode || 'candles';
  if (m === 'funding' || m === 'options' || m === 'global') return 'pro';
  if (m === 'depth' || m === 'trades') return 'radar';
  if (m !== 'candles') return 'pro';
  if (!FREE_SOURCES.includes(source)) return 'radar';
  if (tf && !FREE_TIMEFRAMES.includes(tf)) return 'radar';
  if (Number(limit) > LIMITS.free.maxCandles) return 'radar';
  return 'free';
}

function accessError(access, requiredTier, feature) {
  return {
    error: access && access.loggedIn ? 'upgrade_required' : 'login_or_upgrade_required',
    feature: feature || null,
    requiredTier,
    currentTier: access ? access.tier : 'free',
    message: requiredTier === 'pro'
      ? 'This is a Radar Pro feature. Free basic chart remains available.'
      : 'This is a Radar feature. Free basic chart remains available.',
    upgradeUrl: '/#pricing',
    loginUrl: '/login',
  };
}

module.exports = {
  TIER_RANK, FEATURE_TIERS, LIMITS, FREE_SOURCES, FREE_TIMEFRAMES,
  tierForUser, entitlementsForTier, hasFeature, resolveAccess,
  requiredTierForMarketData, accessError, SetupError,
};
