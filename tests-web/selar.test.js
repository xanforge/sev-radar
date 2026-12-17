'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../lib/dev-server');
const Selar = require('../lib/selar');
const Checkout = require('../lib/checkout');

const SECRET = 'test_selar_secret_not_real';

// ---- unit ----
test('selar product urls: env per plan, fail-closed, selar hosts only', () => {
  const env = { SELAR_RADAR_MONTHLY_URL: 'https://selar.com/sev-radar-monthly' };
  assert.strictEqual(Selar.productUrl('radar', 'monthly', env),
    'https://selar.com/sev-radar-monthly');
  assert.strictEqual(Selar.productUrl('pro', 'monthly', env), null);
  assert.strictEqual(Selar.isConfigured(env), true);
  assert.strictEqual(Selar.isConfigured({}), false);
  assert.strictEqual(Selar.validSelarUrl('https://evil.example/x'), null);
  assert.strictEqual(Selar.validSelarUrl('http://selar.com/x'), null);
  assert.strictEqual(Selar.validSelarUrl('https://sevradar.selar.com/x'),
    'https://sevradar.selar.com/x');
});

test('selar fee estimate 4% + ₦50', () => {
  assert.strictEqual(Selar.estimateSelarFee(37500).fee, 1550);
  assert.strictEqual(Selar.estimateSelarFee(37500).net, 35950);
  assert.strictEqual(Checkout.estimateSelarFee(187500).fee, 7550);
});

test('selar webhook auth: shared secret or HMAC, fail-closed', () => {
  const env = { SELAR_WEBHOOK_SECRET: SECRET };
  const raw = JSON.stringify({ event: 'sale' });
  const sig = crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  assert.strictEqual(Selar.verifyWebhook(
    { headers: { 'x-sev-selar-secret': SECRET }, rawBody: raw }, env), true);
  assert.strictEqual(Selar.verifyWebhook(
    { headers: { 'x-selar-signature': 'sha256=' + sig }, rawBody: raw }, env), true);
  assert.strictEqual(Selar.verifyWebhook(
    { headers: { 'x-sev-selar-secret': 'wrong' }, rawBody: raw }, env), false);
  assert.strictEqual(Selar.verifyWebhook(
    { headers: { 'x-sev-selar-secret': SECRET }, rawBody: raw }, {}), false);
});

test('selar event parsing + plan identification are defensive', () => {
  const ev = Selar.parseEvent({ event: 'new_sale', data: {
    customer: { email: 'Buyer@Example.com' }, amount_paid: 37500,
    currency: 'NGN', order_id: 'SELAR-1',
    product: { name: 'SEV Radar Monthly' } } });
  assert.strictEqual(ev.email, 'buyer@example.com');
  assert.strictEqual(ev.amount, 37500);
  assert.strictEqual(ev.selarOrderId, 'SELAR-1');
  assert.strictEqual(Selar.identifyPlan(ev, {}), 'radar:monthly');
  assert.strictEqual(Selar.isSaleEvent({ event: 'refund' }), false);
  assert.strictEqual(Selar.isSaleEvent(ev), true);
});

test('checkout view: selar first for NGN when configured, hidden otherwise', () => {
  const order = { id: 'ord_1', reference: 'SEV-ABC123', plan: 'radar',
    billing: 'monthly', currency: 'NGN', amount: 37500,
    status: 'awaiting_payment', email: 'buyer@example.com',
    expiresAt: new Date(Date.now() + 3600000).toISOString() };
  const user = { email: order.email };
  const on = Checkout.checkoutView({ order, user,
    env: { SELAR_RADAR_MONTHLY_URL: 'https://selar.com/sev-radar-monthly' },
    instructions: { ready: false }, squadConfigured: false });
  assert.strictEqual(on.methods[0].id, 'selar');
  assert.strictEqual(on.methods[0].available, true);
  assert.match(on.methods[0].checkoutUrl, /selar\.com/);
  assert.match(on.methods[0].note, /same email/);
  assert.match(on.copy.neverAsk, /BVN or card/);
  const off = Checkout.checkoutView({ order, user, env: {},
    instructions: { ready: false }, squadConfigured: false });
  assert.strictEqual(off.methods[0].available, false);
  assert.strictEqual(off.methods[0].checkoutUrl, null);
  assert.match(off.methods[0].note, /not configured yet/);
});

// ---- integration: proof label + webhook pending-confirm + admin verify ----
let server, base;
before(async () => {
  const storeFile = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'sev-selar-')), 'store.json');
  server = createServer({
    SEV_STORE: 'file', SEV_STORE_PATH: storeFile, AUTH_SECRET: 'test-secret',
    OWNER_EMAIL: 'owner@example.com', APP_URL: 'http://example.test',
    SELAR_RADAR_MONTHLY_URL: 'https://selar.com/sev-radar-monthly',
    SELAR_WEBHOOK_SECRET: SECRET, // auto-activate OFF by default
  });
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

function client() {
  const jar = {};
  async function req(method, p, body, headers = {}) {
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(base + p, { method,
      headers: Object.assign({ 'Content-Type': 'application/json',
        Cookie: cookie, 'X-CSRF-Token': jar.sev_csrf || '' }, headers),
      body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }
  return { req };
}
async function register(c, email) {
  const r = await c.req('POST', '/api/auth/register',
    { email, password: 'long-password-1' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
}
async function selarWebhook(payload, secret = SECRET) {
  const res = await fetch(base + '/api/payments/selar/webhook', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-sev-selar-secret': secret },
    body: JSON.stringify(payload) });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

test('selar proof + webhook pending-confirm, admin verify labels selar', async () => {
  const c = client(); await register(c, 'selar1@example.com');
  let r = await c.req('POST', '/api/orders',
    { plan: 'radar', billing: 'monthly', currency: 'NGN' });
  assert.strictEqual(r.status, 201);
  const oid = r.data.order.id;
  r = await c.req('GET', `/api/orders/${oid}/checkout`);
  assert.strictEqual(r.data.checkout.methods[0].id, 'selar');
  assert.strictEqual(r.data.checkout.methods[0].available, true);

  // Bad secret rejected; good secret files pending-confirm proof (no auto).
  r = await selarWebhook({ event: 'new_sale', data: {
    customer_email: 'selar1@example.com', amount_paid: 37500,
    currency: 'NGN', order_id: 'SELAR-100',
    product_name: 'SEV Radar Monthly' } }, 'wrong');
  assert.strictEqual(r.status, 401);
  r = await selarWebhook({ event: 'new_sale', data: {
    customer_email: 'selar1@example.com', amount_paid: 37500,
    currency: 'NGN', order_id: 'SELAR-100',
    product_name: 'SEV Radar Monthly' } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.pendingAdminConfirm, true);
  assert.strictEqual(r.data.paid, false);
  // Retry is duplicate, never double-credit.
  r = await selarWebhook({ event: 'new_sale', data: {
    customer_email: 'selar1@example.com', amount_paid: 37500,
    currency: 'NGN', order_id: 'SELAR-100',
    product_name: 'SEV Radar Monthly' } });
  assert.strictEqual(r.data.duplicate, true);

  // Admin confirms -> verified, method selar, receipt carries Selar id.
  const admin = client(); await register(admin, 'owner@example.com');
  r = await admin.req('POST', `/api/admin/orders/${oid}/verify`, { note: 'selar sale matched' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.order.status, 'verified');
  assert.strictEqual(r.data.order.paymentMethod, 'selar');
  r = await c.req('GET', `/api/orders/${oid}/receipt`);
  assert.strictEqual(r.data.receipt.method, 'selar');
  assert.strictEqual(r.data.receipt.selarReference, 'SELAR-100');
  assert.match(r.data.receipt.methodLabel, /Selar/);
});

test('buyer-submitted selar proof is labelled; unmatched webhook ignored', async () => {
  const c = client(); await register(c, 'selar2@example.com');
  let r = await c.req('POST', '/api/orders',
    { plan: 'radar', billing: 'monthly', currency: 'NGN' });
  const oid = r.data.order.id;
  r = await c.req('POST', `/api/orders/${oid}/proof`, {
    payment_method: 'selar', sender_name: 'selar2@example.com',
    amount_paid: 37500, transfer_reference: 'SELAR-200' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.order.proof.method, 'selar');
  assert.strictEqual(r.data.order.selar.orderId, 'SELAR-200');
  assert.match(r.data.note, /Selar order ID received/);
  r = await selarWebhook({ event: 'new_sale', data: {
    customer_email: 'nobody@example.com', amount_paid: 37500,
    currency: 'NGN', order_id: 'SELAR-999' } });
  assert.strictEqual(r.data.unmatched, true);
  r = await selarWebhook({ event: 'refund', data: {
    customer_email: 'selar2@example.com', amount_paid: 37500,
    order_id: 'SELAR-201' } });
  assert.strictEqual(r.data.ignored, true);
});
