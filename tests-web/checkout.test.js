'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { createServer } = require('../lib/dev-server');
const Checkout = require('../lib/checkout');
const M = require('../lib/monetize');

// ---- unit: states / fees / receipt / virtual-account hook ----
test('checkout state transitions map order + squad status', () => {
  const now = Date.now();
  const base = { status: 'awaiting_payment', expiresAt: new Date(now + 3600000).toISOString() };
  assert.strictEqual(Checkout.checkoutState(base, now), 'pending');
  assert.strictEqual(Checkout.checkoutState({ ...base, squad: { status: 'initiated' } }, now), 'processing');
  assert.strictEqual(Checkout.checkoutState({ ...base, status: 'proof_submitted' }, now), 'processing');
  assert.strictEqual(Checkout.checkoutState({ ...base, status: 'verified' }, now), 'paid');
  assert.strictEqual(Checkout.checkoutState({ ...base, status: 'rejected' }, now), 'failed');
  assert.strictEqual(Checkout.checkoutState({ ...base, squad: { status: 'verification_mismatch' } }, now), 'failed');
  assert.strictEqual(Checkout.checkoutState({ ...base, status: 'expired' }, now), 'expired');
  assert.strictEqual(Checkout.checkoutState(
    { ...base, expiresAt: new Date(now - 1000).toISOString() }, now), 'expired');
  // Proof already in before expiry stays processing, not expired.
  assert.strictEqual(Checkout.checkoutState(
    { status: 'proof_submitted', expiresAt: new Date(now - 1000).toISOString() }, now), 'processing');
});

test('squad fee estimation: card/transfer/ussd caps, unknown at card rate', () => {
  assert.strictEqual(Checkout.estimateSquadFee(37500, 'card').fee, 562.5);
  assert.strictEqual(Checkout.estimateSquadFee(187500, 'card').fee, 2000); // cap
  assert.strictEqual(Checkout.estimateSquadFee(37500, 'transfer').fee, 375);
  assert.strictEqual(Checkout.estimateSquadFee(187500, 'bank transfer').fee, 1000); // cap
  assert.strictEqual(Checkout.estimateSquadFee(37500, 'ussd').fee, 20);
  const unknown = Checkout.estimateSquadFee(37500, null);
  assert.strictEqual(unknown.fee, 562.5);
  assert.strictEqual(unknown.estimate, true);
  assert.match(unknown.basis, /estimated at card/);
  assert.strictEqual(Checkout.estimateSquadFee(37500, 'card').net, 36937.5);
});

test('receipt only after verified activation; email carries honest copy', () => {
  const order = { id: 'ord_1', reference: 'SEV-ABC123', plan: 'radar', billing: 'monthly',
    currency: 'NGN', amount: 37500, status: 'awaiting_payment', email: 'buyer@example.com' };
  assert.strictEqual(Checkout.buildReceipt(order, { email: order.email }, {}), null);
  order.status = 'verified'; order.paymentMethod = 'squad';
  order.reviewedAt = '2026-12-15T10:00:00.000Z';
  order.squad = { reference: 'SEV-SEV-ABC123-RADAR-MONTHLY-DEADBEEF', status: 'paid' };
  const user = { email: order.email, subscription: { expiresAt: '2027-01-14T10:00:00.000Z' } };
  const receipt = Checkout.buildReceipt(order, user, {});
  assert.strictEqual(receipt.receiptId, 'SEV-ABC123');
  assert.strictEqual(receipt.planName, 'Radar');
  assert.strictEqual(receipt.periodDays, 30);
  assert.strictEqual(receipt.method, 'squad');
  const mail = Checkout.receiptEmail(receipt, 'https://sev-radar.vercel.app');
  assert.match(mail.subject, /receipt SEV-ABC123/);
  assert.match(mail.text, /\/checkout\/ord_1/);
  assert.match(mail.text, /never guaranteed returns/);
  assert.match(mail.text, /below the 30-alert gate/);
});

test('virtual account hook is data-model only, no fake number', () => {
  const user = {};
  const va = Checkout.ensureVirtualAccountHook(user);
  assert.strictEqual(va.status, 'not_available');
  assert.strictEqual(va.accountNumber, null);
  assert.strictEqual(Checkout.ensureVirtualAccountHook(user), va); // idempotent
});

test('revenue summary: method split, NGN gross/fees/net, checkout states', () => {
  const db = {
    users: { u1: { id: 'u1', role: 'user', virtualAccount: Checkout.defaultVirtualAccount() } },
    orders: {
      o1: { id: 'o1', userId: 'u1', plan: 'radar', billing: 'monthly', currency: 'NGN', amount: 37500,
        status: 'verified', paymentMethod: 'squad', squad: { status: 'paid', channel: 'transfer' },
        createdAt: '2026-12-15T00:00:00.000Z' },
      o2: { id: 'o2', userId: 'u1', plan: 'pro', billing: 'monthly', currency: 'NGN', amount: 75000,
        status: 'verified', paymentMethod: 'manual', createdAt: '2026-12-15T00:00:00.000Z' },
      o3: { id: 'o3', userId: 'u1', plan: 'radar', billing: 'monthly', currency: 'NGN', amount: 37500,
        status: 'awaiting_payment', expiresAt: new Date(Date.now() + 3600000).toISOString(),
        createdAt: '2026-12-15T00:00:00.000Z' },
    },
    waitlist: [], codes: {}, events: { total: {}, byDay: {}, sources: {} },
  };
  const r = M.revenueSummary(db, {});
  assert.deepStrictEqual(r.verifiedByMethod, { selar: 0, squad: 1, manual: 1 });
  assert.strictEqual(r.ngn.gross, 112500);
  assert.strictEqual(r.ngn.squadGross, 37500);
  assert.strictEqual(r.ngn.manualGross, 75000);
  assert.strictEqual(r.ngn.estimatedSquadFees, 375); // transfer 1%
  assert.strictEqual(r.ngn.estimatedNet, 112125);
  assert.match(r.ngn.feeBasis, /Estimate only/);
  assert.strictEqual(r.ordersByCheckoutState.paid, 2);
  assert.strictEqual(r.ordersByCheckoutState.pending, 1);
  assert.strictEqual(r.virtualAccounts.status, 'not_yet_available');
  assert.strictEqual(r.virtualAccounts.assigned, 0);
});

// ---- integration: checkout auth/ownership, receipt, email fail-soft ----
const SECRET = 'test_squad_secret_not_real';
let server, base, mock, mockBase;
const paidRefs = new Map();

before(async () => {
  mock = http.createServer((req, res) => {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => {
      const send = obj => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url === '/transaction/initiate' && req.method === 'POST') {
        const body = JSON.parse(data);
        paidRefs.set(body.transaction_ref, { amount: body.amount, status: 'success' });
        assert.match(body.callback_url, /\/checkout\/ord_[^?]+\?squad_ref=/);
        return send({ success: true, data: { checkout_url: 'https://checkout.example/' + body.transaction_ref } });
      }
      const m = req.url.match(/^\/transaction\/verify\/(.+)$/);
      if (m) {
        const ref = decodeURIComponent(m[1]);
        const rec = paidRefs.get(ref) || { amount: 0, status: 'failed' };
        return send({ success: true, data: { transaction_status: rec.status,
          transaction_amount: rec.amount, transaction_currency: 'NGN',
          transaction_channel: 'transfer', transaction_ref: ref } });
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise(r => mock.listen(0, r));
  mockBase = 'http://127.0.0.1:' + mock.address().port;
  const storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sev-checkout-')), 'store.json');
  server = createServer({
    SEV_STORE: 'file', SEV_STORE_PATH: storeFile, AUTH_SECRET: 'test-secret',
    OWNER_EMAIL: 'owner@example.com',
    SQUAD_SECRET_KEY: SECRET, SQUAD_ENV: 'sandbox', SQUAD_API_BASE: mockBase,
    APP_URL: 'http://example.test',
    NGN_BANK_NAME: 'Test Bank', NGN_ACCOUNT_NAME: 'SEV Test', NGN_ACCOUNT_NUMBER: '0123456789',
    // No RESEND_API_KEY: receipt email must fail gracefully.
  });
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.close(); mock.close(); });

function client() {
  const jar = {};
  async function req(method, p, body) {
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(base + p, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': jar.sev_csrf || '' },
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

test('checkout view: owner only, summary/methods/honest copy, receipt after pay', async () => {
  const anon = await fetch(base + '/api/orders/ord_nope/checkout');
  assert.strictEqual(anon.status, 401);

  const c = client(); await register(c, 'checkout1@example.com');
  let r = await c.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'NGN' });
  assert.strictEqual(r.status, 201);
  const oid = r.data.order.id;
  assert.strictEqual(r.data.checkoutPath, '/checkout/' + oid);
  assert.strictEqual(r.data.order.checkoutState, 'pending');

  const other = client(); await register(other, 'checkout2@example.com');
  r = await other.req('GET', `/api/orders/${oid}/checkout`);
  assert.strictEqual(r.status, 404); // ownership: not yours = not found
  r = await other.req('GET', `/api/orders/${oid}/receipt`);
  assert.strictEqual(r.status, 404);

  r = await c.req('GET', `/api/orders/${oid}/checkout`);
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.checkout.state, 'pending');
  assert.strictEqual(r.data.checkout.summary.amount, 37500);
  assert.strictEqual(r.data.checkout.summary.planName, 'Radar');
  assert.strictEqual(r.data.checkout.buyerEmail, 'checkout1@example.com');
  const squad = r.data.checkout.methods.find(m => m.id === 'squad');
  const manual = r.data.checkout.methods.find(m => m.id === 'manual');
  assert.strictEqual(squad.available, true);
  assert.deepStrictEqual(squad.channels, ['card', 'transfer', 'ussd']);
  assert.strictEqual(manual.available, true);
  assert.strictEqual(manual.instructions.ready, true);
  assert.match(r.data.checkout.copy.neverAsk, /never ask for BVN or card/);
  assert.match(r.data.checkout.copy.proofGate, /30-alert gate/);
  assert.strictEqual(r.data.checkout.receipt, null);
  assert.strictEqual('virtualAccount' in r.data.checkout, false); // not buyer-facing

  r = await c.req('GET', `/api/orders/${oid}/receipt`);
  assert.strictEqual(r.status, 409);
  assert.strictEqual(r.data.error, 'receipt_not_available');

  // Pay via Squad webhook -> paid state + receipt + channel captured.
  r = await c.req('POST', `/api/orders/${oid}/squad-checkout`, {});
  const ref = r.data.reference;
  r = await c.req('GET', `/api/orders/${oid}/checkout`);
  assert.strictEqual(r.data.checkout.state, 'processing');
  const raw = JSON.stringify({ Event: 'charge_successful', Body: { transaction_ref: ref } });
  const sig = crypto.createHmac('sha512', SECRET).update(raw).digest('hex').toUpperCase();
  const w = await fetch(base + '/api/payments/squad/webhook', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-squad-encrypted-body': sig }, body: raw,
  });
  assert.strictEqual(w.status, 200);

  r = await c.req('GET', `/api/orders/${oid}/checkout`);
  assert.strictEqual(r.data.checkout.state, 'paid');
  assert.strictEqual(r.data.order.paymentMethod, 'squad');
  assert.strictEqual(r.data.order.squad.channel, 'transfer');
  assert.ok(r.data.checkout.receipt);
  assert.strictEqual(r.data.checkout.receipt.amount, 37500);
  assert.ok(r.data.checkout.receipt.activatedAt);
  assert.ok(r.data.checkout.receipt.subscriptionExpiresAt);

  r = await c.req('GET', `/api/orders/${oid}/receipt`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.receipt.methodLabel, 'Squad (card / transfer / USSD)');

  // Receipt email with no provider configured fails gracefully, 200.
  r = await c.req('POST', `/api/orders/${oid}/receipt/email`, {});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.receiptEmail.sent, false);
  assert.match(r.data.note, /receipt above remains valid/);
});

test('checkout page route serves branded page (dev server)', async () => {
  for (const p of ['/checkout', '/checkout/ord_abc123']) {
    const res = await fetch(base + p);
    assert.strictEqual(res.status, 200, p);
    const html = await res.text();
    assert.match(html, /SEV Radar checkout/);
    assert.match(html, /never ask for BVN or card details/);
  }
});

test('admin overview exposes method/fee breakdown + virtual account status', async () => {
  const owner = client(); await register(owner, 'owner@example.com');
  const r = await owner.req('GET', '/api/admin/overview');
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.verifiedByMethod.squad >= 1);
  assert.ok(r.data.ngn.gross >= 37500);
  assert.ok(r.data.ngn.estimatedSquadFees > 0);
  assert.strictEqual(r.data.ngn.estimatedNet, Math.round((r.data.ngn.gross - r.data.ngn.estimatedSquadFees) * 100) / 100);
  assert.strictEqual(r.data.virtualAccounts.status, 'not_yet_available');
});
