'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createServer } = require('../lib/dev-server');
const Squad = require('../lib/squad');

const SECRET = 'test_squad_secret_not_real';

// ---- unit: amounts / reference / signature / config ----
test('squad amounts are plan NGN prices in kobo', () => {
  assert.strictEqual(Squad.amountKobo('radar', 'monthly', {}), 3750000);
  assert.strictEqual(Squad.amountKobo('radar', 'quarterly', {}), 9000000);
  assert.strictEqual(Squad.amountKobo('pro', 'monthly', {}), 7500000);
  assert.strictEqual(Squad.amountKobo('pro', 'quarterly', {}), 18750000);
  assert.strictEqual(Squad.amountKobo('free', 'monthly', {}), null);
  assert.strictEqual(Squad.amountKobo('nope', 'monthly', {}), null);
});

test('squad reference is unique-shaped and tied to order/plan', () => {
  const order = { reference: 'SEV-ABC123', plan: 'radar', billing: 'monthly' };
  const a = Squad.makeReference(order, 'deadbeef');
  assert.strictEqual(a, 'SEV-SEV-ABC123-RADAR-MONTHLY-DEADBEEF');
  assert.notStrictEqual(Squad.makeReference(order), Squad.makeReference(order));
});

test('squad webhook signature is HMAC-SHA512 uppercase hex', () => {
  const raw = JSON.stringify({ Event: 'charge_successful', Body: { transaction_ref: 'X1' } });
  const sig = crypto.createHmac('sha512', SECRET).update(raw).digest('hex').toUpperCase();
  assert.strictEqual(Squad.verifyWebhookSignature(raw, sig, SECRET), true);
  assert.strictEqual(Squad.verifyWebhookSignature(raw, sig.toLowerCase(), SECRET), true);
  assert.strictEqual(Squad.verifyWebhookSignature(raw + ' ', sig, SECRET), false);
  assert.strictEqual(Squad.verifyWebhookSignature(raw, 'ABCD', SECRET), false);
  assert.strictEqual(Squad.verifyWebhookSignature(raw, sig, 'wrong'), false);
  assert.strictEqual(Squad.verifyWebhookSignature(raw, null, SECRET), false);
});

test('squad config defaults to sandbox, unconfigured without secret', () => {
  assert.strictEqual(Squad.squadConfig({}).mode, 'sandbox');
  assert.strictEqual(Squad.squadConfig({}).baseUrl, Squad.SANDBOX_BASE);
  assert.strictEqual(Squad.isConfigured({}), false);
  assert.strictEqual(Squad.squadConfig({ SQUAD_ENV: 'live' }).baseUrl, Squad.LIVE_BASE);
  assert.strictEqual(Squad.squadConfig({ SQUAD_SECRET_KEY: 'x' }).webhookSecret, 'x');
});

// ---- integration with a mock Squad API ----
let server, base, storeFile, mock, mockBase;
const paidRefs = new Map(); // reference -> {amount, status}
let initiateCalls = [];

before(async () => {
  mock = http.createServer((req, res) => {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => {
      const send = obj => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      assert.strictEqual(req.headers.authorization, 'Bearer ' + SECRET);
      if (req.url === '/transaction/initiate' && req.method === 'POST') {
        const body = JSON.parse(data);
        initiateCalls.push(body);
        paidRefs.set(body.transaction_ref, { amount: body.amount, status: 'success' });
        return send({ success: true, data: { checkout_url: 'https://checkout.example/' + body.transaction_ref, transaction_ref: body.transaction_ref } });
      }
      const m = req.url.match(/^\/transaction\/verify\/(.+)$/);
      if (m && req.method === 'GET') {
        const ref = decodeURIComponent(m[1]);
        const rec = paidRefs.get(ref) || { amount: 0, status: 'failed' };
        return send({ success: true, data: { transaction_status: rec.status, transaction_amount: rec.amount, transaction_currency: 'NGN', transaction_ref: ref } });
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => mock.listen(0, r));
  mockBase = 'http://127.0.0.1:' + mock.address().port;
  storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sev-squad-')), 'store.json');
  server = createServer({
    SEV_STORE: 'file', SEV_STORE_PATH: storeFile, AUTH_SECRET: 'test-secret',
    OWNER_EMAIL: 'owner@example.com',
    SQUAD_SECRET_KEY: SECRET, SQUAD_PUBLIC_KEY: 'test_pk_not_real',
    SQUAD_ENV: 'sandbox', SQUAD_API_BASE: mockBase, APP_URL: 'http://example.test',
  });
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.close(); mock.close(); });

function client() {
  const jar = {};
  async function req(method, p, body, headers = {}) {
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(base + p, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': jar.sev_csrf || '' }, headers),
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }
  return { req };
}
async function register(c, email) {
  const r = await c.req('POST', '/api/auth/register', { email, password: 'long-password-1' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
}
async function webhook(payload, secret = SECRET) {
  const raw = JSON.stringify(payload);
  const sig = crypto.createHmac('sha512', secret).update(raw).digest('hex').toUpperCase();
  const res = await fetch(base + '/api/payments/squad/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-squad-encrypted-body': sig },
    body: raw,
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('squad checkout initiates in kobo, reuses open checkout, webhook activates once', async () => {
  const c = client(); await register(c, 'squad1@example.com');
  let r = await c.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'NGN' });
  assert.strictEqual(r.status, 201);
  const oid = r.data.order.id;
  r = await c.req('POST', `/api/orders/${oid}/squad-checkout`, {});
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.strictEqual(r.data.amountKobo, 3750000);
  assert.match(r.data.checkoutUrl, /^https:\/\/checkout\.example\//);
  assert.match(r.data.reference, /RADAR-MONTHLY-[0-9A-F]{8}$/);
  const ref = r.data.reference;
  const sent = initiateCalls.find(b => b.transaction_ref === ref);
  assert.strictEqual(sent.amount, 3750000);
  assert.strictEqual(sent.currency, 'NGN');
  assert.strictEqual(sent.pass_charge, false);
  assert.strictEqual(sent.metadata.order_id, oid);
  assert.match(sent.callback_url, /squad_ref=/);
  // Double-click reuses, no second initiate for this order.
  const beforeCalls = initiateCalls.length;
  r = await c.req('POST', `/api/orders/${oid}/squad-checkout`, {});
  assert.strictEqual(r.data.reused, true);
  assert.strictEqual(initiateCalls.length, beforeCalls);
  // Bad signature rejected.
  let w = await webhook({ Event: 'charge_successful', Body: { transaction_ref: ref } }, 'wrong-secret');
  assert.strictEqual(w.status, 401);
  // Good webhook activates; retry is idempotent (no double stacking).
  w = await webhook({ Event: 'charge_successful', Body: { transaction_ref: ref } });
  assert.strictEqual(w.status, 200); assert.strictEqual(w.data.paid, true);
  r = await c.req('GET', '/api/subscription');
  assert.strictEqual(r.data.subscription.plan, 'radar');
  const exp1 = r.data.subscription.expiresAt;
  const days = (new Date(exp1) - Date.now()) / 86400000;
  assert.ok(days > 29 && days < 31, '30d, got ' + days);
  w = await webhook({ Event: 'charge_successful', Body: { transaction_ref: ref } });
  assert.strictEqual(w.data.alreadyVerified, true);
  r = await c.req('GET', '/api/subscription');
  assert.strictEqual(r.data.subscription.expiresAt, exp1);
  // Callback verify after webhook is also idempotent.
  r = await c.req('POST', '/api/payments/squad/verify', { reference: ref });
  assert.strictEqual(r.data.alreadyVerified, true);
});

test('squad verify failure / amount mismatch never activates', async () => {
  const c = client(); await register(c, 'squad2@example.com');
  let r = await c.req('POST', '/api/orders', { plan: 'pro', billing: 'quarterly', currency: 'NGN' });
  const oid = r.data.order.id;
  r = await c.req('POST', `/api/orders/${oid}/squad-checkout`, {});
  assert.strictEqual(r.data.amountKobo, 18750000);
  const ref = r.data.reference;
  // Gateway says failed -> paid:false, still free.
  paidRefs.set(ref, { amount: 18750000, status: 'failed' });
  r = await c.req('POST', '/api/payments/squad/verify', { reference: ref });
  assert.strictEqual(r.data.paid, false);
  r = await c.req('GET', '/api/subscription');
  assert.strictEqual(r.data.subscription.plan, 'free');
  // Gateway says success but wrong amount -> 409, still free.
  paidRefs.set(ref, { amount: 100, status: 'success' });
  r = await c.req('POST', '/api/payments/squad/verify', { reference: ref });
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.data.error, 'squad_amount_mismatch');
  r = await c.req('GET', '/api/subscription');
  assert.strictEqual(r.data.subscription.plan, 'free');
  // Correct amount via webhook activates quarterly (90d stacking base).
  paidRefs.set(ref, { amount: 18750000, status: 'success' });
  const w = await webhook({ Event: 'charge_successful', Body: { transaction_ref: ref } });
  assert.strictEqual(w.data.paid, true);
  r = await c.req('GET', '/api/subscription');
  assert.strictEqual(r.data.subscription.plan, 'pro');
  const days = (new Date(r.data.subscription.expiresAt) - Date.now()) / 86400000;
  assert.ok(days > 89 && days < 91, '90d, got ' + days);
});

test('squad checkout rejects non-NGN and other users orders', async () => {
  const c = client(); await register(c, 'squad3@example.com');
  let r = await c.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'USD' });
  r = await c.req('POST', `/api/orders/${r.data.order.id}/squad-checkout`, {});
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.data.error, 'squad_ngn_only');
  const other = client(); await register(other, 'squad4@example.com');
  r = await other.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'NGN' });
  const oid = r.data.order.id;
  r = await c.req('POST', `/api/orders/${oid}/squad-checkout`, {});
  assert.strictEqual(r.status, 404);
});

test('unconfigured squad fails closed, manual flow untouched', async () => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sev-squad-off-')), 'store.json');
  const srv = createServer({ SEV_STORE: 'file', SEV_STORE_PATH: f, AUTH_SECRET: 'test-secret' });
  await new Promise(r => srv.listen(0, r));
  const b = 'http://127.0.0.1:' + srv.address().port;
  try {
    const plans = await (await fetch(b + '/api/plans')).json();
    assert.strictEqual(plans.squadConfigured, false);
    assert.match(plans.payment, /Manual verification/);
    const res = await fetch(b + '/api/payments/squad/webhook', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.strictEqual(res.status, 503);
  } finally { srv.close(); }
});

test('plans endpoint reports squad configured + honest copy', async () => {
  const res = await fetch(base + '/api/plans');
  const data = await res.json();
  assert.strictEqual(data.squadConfigured, true);
  assert.strictEqual(data.squadMode, 'sandbox');
  assert.match(data.payment, /Squad hosted checkout/);
  assert.match(data.note, /never guaranteed returns/);
});
