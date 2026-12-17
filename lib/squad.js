'use strict';
/**
 * Squad (HabariPay) NGN checkout — sandbox-ready, fail-closed.
 *
 * Official docs consulted 2026-12-15:
 * - Initiate Payment: POST /transaction/initiate with amount in kobo,
 *   email, currency, initiate_type, transaction_ref, callback_url;
 *   redirect customer to returned checkout_url.
 *   https://docs.squadco.com/Payments/google-pay (Initiate Payment section)
 * - Verify Transaction: GET /transaction/verify/{transaction_ref}; check
 *   transaction_status === 'success' and amount matches before value.
 * - Webhook signature: header x-squad-encrypted-body =
 *   HMAC-SHA512(raw JSON body, secret key) as UPPERCASE hex.
 *   https://docs.squadco.com/webhook-direct-url/signature-validation/
 * - Base URLs: sandbox https://sandbox-api-d.squadco.com,
 *   live https://api-d.squadco.com. Auth: Authorization: Bearer <secret>.
 *
 * No real credentials live in code. Without SQUAD_SECRET_KEY every
 * Squad route returns setup_required and the Grey/manual flow remains
 * the only NGN path. SQUAD_ENV defaults to sandbox so a stray key can
 * never silently charge live cards; going live is an explicit env flip.
 */
const crypto = require('crypto');
const { findPlan } = require('./plans');

const SANDBOX_BASE = 'https://sandbox-api-d.squadco.com';
const LIVE_BASE = 'https://api-d.squadco.com';

function squadConfig(env = process.env) {
  const mode = String(env.SQUAD_ENV || 'sandbox').toLowerCase() === 'live' ? 'live' : 'sandbox';
  return {
    mode,
    secretKey: env.SQUAD_SECRET_KEY || null,
    publicKey: env.SQUAD_PUBLIC_KEY || null,
    // Squad signs webhooks with the secret key per docs. SQUAD_WEBHOOK_SECRET
    // is an optional override if Squad ever issues a separate webhook secret.
    webhookSecret: env.SQUAD_WEBHOOK_SECRET || env.SQUAD_SECRET_KEY || null,
    baseUrl: (env.SQUAD_API_BASE || (mode === 'live' ? LIVE_BASE : SANDBOX_BASE)).replace(/\/+$/, ''),
  };
}
function isConfigured(env = process.env) { return !!squadConfig(env).secretKey; }

/** NGN plan price -> kobo. Returns null for free/unknown plans. */
function amountKobo(planId, billing, env = process.env) {
  const plan = findPlan(String(planId || ''), env);
  if (!plan || plan.id === 'free') return null;
  const ngn = plan.prices[billing === 'quarterly' ? 'quarterly' : 'monthly'].NGN;
  if (!Number.isFinite(ngn) || ngn <= 0) return null;
  return Math.round(ngn * 100);
}

/**
 * Unique Squad transaction_ref tied to the existing order/user/plan.
 * Format: SEV-<orderReference>-<plan>-<billing>-<8 hex>
 * The order reference inside makes webhook/verify lookups auditable even
 * if metadata is dropped by the gateway.
 */
function makeReference(order, randomHex) {
  const suffix = (randomHex || crypto.randomBytes(4).toString('hex')).toUpperCase();
  const clean = s => String(s || '').replace(/[^A-Za-z0-9-]/g, '').toUpperCase();
  return ['SEV', clean(order.reference), clean(order.plan), clean(order.billing), suffix].join('-');
}

/** HMAC-SHA512 uppercase-hex signature check, constant-time. */
function verifyWebhookSignature(rawBody, headerValue, secret) {
  if (!secret || !headerValue || rawBody === undefined || rawBody === null) return false;
  const expected = crypto.createHmac('sha512', secret)
    .update(typeof rawBody === 'string' ? rawBody : Buffer.from(rawBody))
    .digest('hex').toUpperCase();
  const got = String(headerValue).trim().toUpperCase();
  if (got.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

async function squadFetch(env, fetchImpl, method, pathname, payload) {
  const cfg = squadConfig(env);
  if (!cfg.secretKey) {
    const e = new Error('squad_not_configured'); e.code = 'setup_required'; e.missing = ['SQUAD_SECRET_KEY'];
    throw e;
  }
  const doFetch = fetchImpl || fetch;
  const res = await doFetch(cfg.baseUrl + pathname, {
    method,
    headers: { Authorization: 'Bearer ' + cfg.secretKey, 'Content-Type': 'application/json' },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const e = new Error('squad_api_error');
    e.code = 'squad_api_error'; e.status = res.status;
    e.detail = (data && (data.message || data.error)) || null;
    throw e;
  }
  return data;
}

/**
 * Initialize a hosted checkout for an existing NGN order.
 * pass_charge=false: merchant absorbs Squad's fee, buyer pays list price.
 */
async function initiateCheckout({ env = process.env, fetchImpl, order, email, reference, callbackUrl }) {
  const kobo = amountKobo(order.plan, order.billing, env);
  if (!kobo || order.currency !== 'NGN' || Math.round(order.amount * 100) !== kobo) {
    const e = new Error('squad_amount_mismatch'); e.code = 'squad_amount_mismatch'; throw e;
  }
  const data = await squadFetch(env, fetchImpl, 'POST', '/transaction/initiate', {
    amount: kobo,
    email,
    currency: 'NGN',
    initiate_type: 'inline',
    transaction_ref: reference,
    callback_url: callbackUrl,
    pass_charge: false,
    metadata: {
      order_id: order.id, order_reference: order.reference, user_id: order.userId,
      plan: order.plan, billing: order.billing,
    },
  });
  const inner = data.data || data;
  const checkoutUrl = inner.checkout_url || inner.authorization_url || null;
  if (!checkoutUrl) {
    const e = new Error('squad_no_checkout_url'); e.code = 'squad_no_checkout_url'; throw e;
  }
  return { checkoutUrl, reference, amountKobo: kobo, raw: inner };
}

/** Server-side verification — the only thing that may trigger activation. */
async function verifyTransaction({ env = process.env, fetchImpl, reference }) {
  const data = await squadFetch(env, fetchImpl, 'GET',
    '/transaction/verify/' + encodeURIComponent(reference));
  const inner = data.data || data;
  const status = String(inner.transaction_status || inner.status || '').toLowerCase();
  const amount = Number(inner.transaction_amount ?? inner.amount ?? inner.merchant_amount);
  return {
    ok: status === 'success',
    status: status || null,
    amountKobo: Number.isFinite(amount) ? amount : null,
    currency: inner.transaction_currency || inner.currency || null,
    channel: inner.transaction_channel || inner.channel || inner.payment_method ||
      inner.payment_channel || null,
    reference: inner.transaction_ref || inner.merchant_reference || reference,
    raw: inner,
  };
}

/** Extract event + reference from a webhook payload (defensive field names). */
function parseWebhook(body) {
  if (!body || typeof body !== 'object') return { event: null, reference: null };
  const inner = body.Body || body.body || body.data || body;
  const event = body.Event || body.event || inner.event || null;
  const reference = inner.transaction_ref || inner.merchant_reference ||
    inner.transaction_reference || body.transaction_ref || null;
  return { event: event ? String(event) : null, reference: reference ? String(reference) : null };
}

module.exports = {
  SANDBOX_BASE, LIVE_BASE, squadConfig, isConfigured, amountKobo,
  makeReference, verifyWebhookSignature, initiateCheckout, verifyTransaction, parseWebhook,
};
