'use strict';
/**
 * Selar hosted-checkout route for NGN orders.
 *
 * Research basis (2026-12-15, official Selar sources):
 * - Hosted digital-product/subscription checkout; NGN fee 4% + ₦50,
 *   NGN payout 1 day after sale: https://selar.com/pricing
 * - Zapier webhook sends new order/customer data; connected bank
 *   account required before integration is available:
 *   https://help.selar.com/portal/en/kb/articles/guide-to-connecting-your-selar-store-to-zapier
 * - Custom Webhooks for sales/refunds/subscription changes were
 *   announced Dec 2026, configured in dashboard Integrations:
 *   https://selar.com/blog/the-gifts-keep-coming-heres-whats-new-on-selar/
 *   No public payload schema, signature scheme, or verify API was
 *   found in Selar's public docs. Therefore this module does NOT
 *   invent one: the webhook endpoint is fail-closed unless
 *   SELAR_WEBHOOK_SECRET is set, authenticates with that shared
 *   secret (header or HMAC-SHA256 of raw body — a scheme WE configure
 *   on both ends, not a claimed Selar scheme), parses fields
 *   defensively, and only auto-activates when
 *   SELAR_WEBHOOK_AUTO_ACTIVATE=true AND the event matches exactly
 *   one open NGN order on email + amount (+ plan/billing when the
 *   product can be identified). Anything else becomes a labelled
 *   proof for admin confirmation. Confirm the real payload with a
 *   test sale before enabling auto-activate.
 */
const crypto = require('crypto');

const PRODUCT_ENV = {
  'radar:monthly': 'SELAR_RADAR_MONTHLY_URL',
  'radar:quarterly': 'SELAR_RADAR_QUARTERLY_URL',
  'pro:monthly': 'SELAR_PRO_MONTHLY_URL',
  'pro:quarterly': 'SELAR_PRO_QUARTERLY_URL',
};
const PRODUCT_ID_ENV = {
  'radar:monthly': 'SELAR_RADAR_MONTHLY_PRODUCT',
  'radar:quarterly': 'SELAR_RADAR_QUARTERLY_PRODUCT',
  'pro:monthly': 'SELAR_PRO_MONTHLY_PRODUCT',
  'pro:quarterly': 'SELAR_PRO_QUARTERLY_PRODUCT',
};

function validSelarUrl(raw) {
  if (!raw) return null;
  try {
    const u = new URL(String(raw).trim());
    if (u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase();
    if (host !== 'selar.com' && host !== 'selar.co' &&
        !host.endsWith('.selar.com') && !host.endsWith('.selar.co')) return null;
    return u.toString();
  } catch { return null; }
}

function productUrl(plan, billing, env = process.env) {
  const key = PRODUCT_ENV[plan + ':' + billing];
  return key ? validSelarUrl(env[key]) : null;
}
function isConfigured(env = process.env) {
  return Object.values(PRODUCT_ENV).some(k => validSelarUrl(env[k]));
}
function webhookConfigured(env = process.env) { return !!env.SELAR_WEBHOOK_SECRET; }
function autoActivate(env = process.env) {
  return String(env.SELAR_WEBHOOK_AUTO_ACTIVATE || '').toLowerCase() === 'true';
}

/** Estimated Selar NGN fee: 4% + ₦50 per sale (official pricing page). */
function estimateSelarFee(amountNgn) {
  const amount = Number(amountNgn) || 0;
  const fee = Math.round((amount * 0.04 + 50) * 100) / 100;
  return { fee, net: Math.round((amount - fee) * 100) / 100, estimate: true,
    basis: 'Selar NGN 4% + ₦50 per sale (estimate; actual settlement wins)' };
}

function timingSafeEq(a, b) {
  const ba = Buffer.from(String(a || '')), bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

/**
 * Authenticate a webhook delivery with OUR shared secret: either the
 * secret itself in x-sev-selar-secret, or hex HMAC-SHA256(rawBody,
 * secret) (optional sha256= prefix) in a signature header. Fail-closed
 * when no secret is configured.
 */
function verifyWebhook(req, env = process.env) {
  const secret = env.SELAR_WEBHOOK_SECRET;
  if (!secret) return false;
  const h = req.headers || {};
  if (timingSafeEq(h['x-sev-selar-secret'], secret)) return true;
  const expected = crypto.createHmac('sha256', secret)
    .update(req.rawBody || '').digest('hex');
  for (const name of ['x-selar-signature', 'x-sev-selar-signature', 'x-webhook-signature']) {
    const got = String(h[name] || '').replace(/^sha256=/i, '').trim().toLowerCase();
    if (got && timingSafeEq(got, expected)) return true;
  }
  return false;
}

function pick(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') return obj[k];
  }
  return null;
}

/** Defensive field extraction — Selar publishes no payload schema. */
function parseEvent(body) {
  const root = (body && typeof body === 'object') ? body : {};
  const data = (root.data && typeof root.data === 'object') ? root.data : root;
  const order = (data.order && typeof data.order === 'object') ? data.order : data;
  const customer = (data.customer && typeof data.customer === 'object') ? data.customer
    : (order.customer && typeof order.customer === 'object') ? order.customer : {};
  const product = (data.product && typeof data.product === 'object') ? data.product
    : (order.product && typeof order.product === 'object') ? order.product : {};
  const event = String(pick(root, ['event', 'event_type', 'type']) ||
    pick(data, ['event', 'event_type', 'type', 'status']) || '').toLowerCase();
  const email = String(pick(customer, ['email']) ||
    pick(data, ['customer_email', 'buyer_email', 'email']) ||
    pick(order, ['customer_email', 'buyer_email', 'email']) || '').trim().toLowerCase();
  const amountRaw = pick(data, ['amount_paid', 'amount', 'total', 'price']) ??
    pick(order, ['amount_paid', 'amount', 'total', 'price']);
  const amount = Number(String(amountRaw ?? '').replace(/[^0-9.]/g, ''));
  const currency = String(pick(data, ['currency']) || pick(order, ['currency']) || 'NGN')
    .toUpperCase();
  const selarOrderId = String(pick(order, ['id', 'order_id', 'reference', 'transaction_id']) ||
    pick(data, ['order_id', 'transaction_id', 'reference', 'id']) || '').trim();
  const productName = String(pick(product, ['name', 'title']) ||
    pick(data, ['product_name', 'product']) || '').trim();
  const productId = String(pick(product, ['id', 'slug', 'url']) ||
    pick(data, ['product_id', 'product_url']) || '').trim();
  return { event, email, amount: Number.isFinite(amount) ? amount : null,
    currency, selarOrderId: selarOrderId || null, productName, productId };
}

function isSaleEvent(ev) {
  if (/refund|chargeback|cancel|fail|abandon/.test(ev.event)) return false;
  return true; // sale/new order/subscription payment or unspecified
}

/** Identify plan:billing from configured product id/url or product name. */
function identifyPlan(ev, env = process.env) {
  for (const [key, envName] of Object.entries(PRODUCT_ID_ENV)) {
    const want = String(env[envName] || '').trim();
    if (want && (ev.productId === want || ev.productName === want)) return key;
  }
  for (const [key, envName] of Object.entries(PRODUCT_ENV)) {
    const url = validSelarUrl(env[envName]);
    if (url && ev.productId && url.includes(ev.productId)) return key;
  }
  const name = (ev.productName || '').toLowerCase();
  if (/sev|radar/.test(name)) {
    const plan = /pro/.test(name) ? 'pro' : 'radar';
    const billing = /quarter|90/.test(name) ? 'quarterly' : 'monthly';
    return plan + ':' + billing;
  }
  return null;
}

module.exports = {
  PRODUCT_ENV, PRODUCT_ID_ENV, validSelarUrl, productUrl, isConfigured,
  webhookConfigured, autoActivate, estimateSelarFee, verifyWebhook,
  parseEvent, isSaleEvent, identifyPlan,
};
