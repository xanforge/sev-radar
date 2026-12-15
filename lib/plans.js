'use strict';
/**
 * Launch pricing — configurable via env, no code change needed.
 * Defaults are launch pricing only and stay behind the proof gate:
 * paid access is sold as access to alerts/journal, never as guaranteed returns.
 * Env overrides (integer amounts): PLAN_RADAR_NGN, PLAN_RADAR_USD,
 * PLAN_RADAR_QUARTERLY_NGN, PLAN_RADAR_QUARTERLY_USD, PLAN_PRO_NGN, PLAN_PRO_USD,
 * PLAN_PRO_QUARTERLY_NGN, PLAN_PRO_QUARTERLY_USD, GRACE_DAYS.
 * EUR/GBP (Grey accounts): PLAN_RADAR_EUR (23), PLAN_RADAR_GBP (20),
 * PLAN_RADAR_QUARTERLY_EUR (55), PLAN_RADAR_QUARTERLY_GBP (48),
 * PLAN_PRO_EUR (46), PLAN_PRO_GBP (40), PLAN_PRO_QUARTERLY_EUR (115),
 * PLAN_PRO_QUARTERLY_GBP (100). Quarterly = 20% below 3x monthly.
 * Default NGN prices use the prior ₦1,500 = $1 planning ratio; override
 * any NGN/USD amount independently through the env vars above.
 */
function num(env, key, fallback) {
  const v = parseInt(env[key], 10);
  return Number.isFinite(v) && v >= 0 ? v : fallback;
}

function getPlans(env = process.env) {
  return [
    {
      id: 'free', name: 'Free', tagline: 'Proof in public',
      features: ['Basic chart: Deriv + Binance, M5–D1 core timeframes, 300 candles', 'Basic indicators/drawings, watchlist (5), price alerts (3) + alert history', 'Trade journal basics (20 entries), SEV Script, economic calendar, SEV coach basics, public copy-alert feed', 'Public Telegram proof group (t.me/BlxkheartedSEV)', 'Public journal stats'],
      prices: { monthly: { NGN: 0, USD: 0, EUR: 0, GBP: 0 }, quarterly: { NGN: 0, USD: 0, EUR: 0, GBP: 0 } },
      privateTelegram: false,
    },
    {
      id: 'radar', name: 'Radar', tagline: 'Real-time bias + entry models',
      features: ['All price providers + provider compare/screener', 'Extended timeframes/history, replay, multi-pane, templates', 'Advanced indicators/drawings, depth + trades tape', 'Persistent server alerts + webhook/Telegram delivery + private Telegram alerts group', 'Copy alerts with public proof links, SEV Script account sync'],
      prices: {
        monthly: { NGN: num(env, 'PLAN_RADAR_NGN', 37500), USD: num(env, 'PLAN_RADAR_USD', 25), EUR: num(env, 'PLAN_RADAR_EUR', 23), GBP: num(env, 'PLAN_RADAR_GBP', 20) },
        quarterly: { NGN: num(env, 'PLAN_RADAR_QUARTERLY_NGN', 90000), USD: num(env, 'PLAN_RADAR_QUARTERLY_USD', 60), EUR: num(env, 'PLAN_RADAR_QUARTERLY_EUR', 55), GBP: num(env, 'PLAN_RADAR_QUARTERLY_GBP', 48) },
      },
      privateTelegram: true,
    },
    {
      id: 'pro', name: 'Radar Pro', tagline: 'All markets + journal',
      features: ['Everything in Radar', 'Walk-forward backtest + parameter sweep', 'Paper trading, risk calculator, journal R-tracking/stats/CSV export', 'Full journal-aware SEV coach, Deribit options chain + greeks', 'Funding, options summary, global market, orderflow, export/share'],
      prices: {
        monthly: { NGN: num(env, 'PLAN_PRO_NGN', 75000), USD: num(env, 'PLAN_PRO_USD', 50), EUR: num(env, 'PLAN_PRO_EUR', 46), GBP: num(env, 'PLAN_PRO_GBP', 40) },
        quarterly: { NGN: num(env, 'PLAN_PRO_QUARTERLY_NGN', 187500), USD: num(env, 'PLAN_PRO_QUARTERLY_USD', 125), EUR: num(env, 'PLAN_PRO_QUARTERLY_EUR', 115), GBP: num(env, 'PLAN_PRO_QUARTERLY_GBP', 100) },
      },
      privateTelegram: true,
    },
  ];
}

const BILLING_DAYS = { monthly: 30, quarterly: 90 };

function graceDays(env = process.env) { return num(env, 'GRACE_DAYS', 3); }

function findPlan(id, env) { return getPlans(env).find(p => p.id === id) || null; }

module.exports = { getPlans, findPlan, BILLING_DAYS, graceDays };
