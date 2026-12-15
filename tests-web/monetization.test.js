'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../lib/dev-server');
const { getPlans } = require('../lib/plans');
const M = require('../lib/monetize');

let server, base, storeFile;
const env = () => ({
  SEV_STORE: 'file', SEV_STORE_PATH: storeFile, AUTH_SECRET: 'test-secret',
  OWNER_EMAIL: 'owner@example.com', ADMIN_EMAILS: 'admin@example.com',
  // Fake test-only Grey EUR details (not real account data).
  GREY_EUR_ACCOUNT_NAME: 'Test Name', GREY_EUR_IBAN: 'DE00TESTIBAN', GREY_EUR_BANK: 'Test Bank',
  CRON_SECRET: 'cron-test',
});
before(async () => {
  storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sev-monetize-')), 'store.json');
  server = createServer(env());
  await new Promise(r => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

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
async function register(c, email, extra = {}) {
  const r = await c.req('POST', '/api/auth/register', { email, password: 'long-password-1', ...extra });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  return r;
}

test('plans price all four currencies, quarterly saves 20%', () => {
  const plans = getPlans({});
  const radar = plans.find(p => p.id === 'radar');
  assert.deepStrictEqual(
    [radar.prices.monthly.USD, radar.prices.quarterly.USD, radar.prices.monthly.EUR, radar.prices.monthly.GBP],
    [25, 60, 23, 20]);
  const pro = plans.find(p => p.id === 'pro');
  assert.deepStrictEqual([pro.prices.monthly.USD, pro.prices.quarterly.USD], [50, 125]);
  assert.strictEqual(M.sanitizeRef('bx-abc123'), 'BX-ABC123');
  assert.strictEqual(M.sanitizeRef('nope'), null);
  assert.strictEqual(M.sanitizeSource('Telegram_Ads!'), null);
});

test('EUR Grey order + dedupe + pay window', async () => {
  const c = client(); await register(c, 'eur@example.com');
  let r = await c.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'EUR', source: 'telegram' });
  assert.strictEqual(r.status, 201);
  assert.strictEqual(r.data.order.amount, 23);
  assert.strictEqual(r.data.order.currency, 'EUR');
  assert.strictEqual(r.data.paymentInstructions.ready, true);
  assert.strictEqual(r.data.paymentInstructions.iban, 'DE00TESTIBAN');
  assert.ok(r.data.order.expiresAt);
  const again = await c.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'EUR' });
  assert.strictEqual(again.status, 200);
  assert.strictEqual(again.data.reused, true);
  assert.strictEqual(again.data.order.reference, r.data.order.reference);
  r = await c.req('GET', '/api/orders');
  assert.strictEqual(r.data.orders.length, 1);
});

test('trial once per account, no card', async () => {
  const c = client(); await register(c, 'trial@example.com');
  let r = await c.req('POST', '/api/trial/start', {});
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.subscription.plan, 'radar');
  assert.strictEqual(r.data.subscription.active, true);
  r = await c.req('POST', '/api/trial/start', {});
  assert.strictEqual(r.status, 409);
});

test('referral reward on first verified payment, both +7d, once', async () => {
  const referrer = client(); const reg = await register(referrer, 'ref@example.com');
  const code = reg.data.user.referralCode;
  assert.match(code, /^BX-[A-Z0-9]{6}$/);
  const buyer = client(); await register(buyer, 'referred@example.com', { ref: code, source: 'x' });
  let r = await buyer.req('POST', '/api/orders', { plan: 'pro', billing: 'monthly', currency: 'GBP' });
  assert.strictEqual(r.data.order.amount, 40);
  assert.strictEqual(r.data.paymentInstructions.ready, false); // GBP env unset here: honest
  const oid = r.data.order.id;
  await buyer.req('POST', `/api/orders/${oid}/proof`, { sender_name: 'B', amount_paid: 40, transfer_reference: 'T1' });
  const admin = client(); await register(admin, 'admin@example.com');
  r = await admin.req('POST', `/api/admin/orders/${oid}/verify`, {});
  assert.strictEqual(r.status, 200);
  const days = (new Date(r.data.subscription.expiresAt) - Date.now()) / 86400000;
  assert.ok(days > 36 && days < 38, '30d plan + 7d referral bonus, got ' + days);
  r = await referrer.req('GET', '/api/referral');
  assert.strictEqual(r.data.referral.referredCount, 1);
  assert.strictEqual(r.data.referral.rewardedCount, 1);
  assert.strictEqual(r.data.referral.daysEarned, 7);
  r = await referrer.req('GET', '/api/subscription');
  assert.strictEqual(r.data.subscription.plan, 'radar');
  assert.strictEqual(r.data.subscription.active, true);
});

test('funnel events aggregate-only + admin revenue summary', async () => {
  const c = client();
  let r = await c.req('POST', '/api/events', { name: 'pricing_view', source: 'telegram' });
  assert.strictEqual(r.status, 202);
  r = await c.req('POST', '/api/events', { name: 'evil_event' });
  assert.strictEqual(r.status, 400);
  r = await c.req('POST', '/api/waitlist', { contact: 'wl@example.com', interest: 'pro', source: 'telegram' });
  assert.strictEqual(r.status, 201);
  const admin = client();
  await admin.req('POST', '/api/auth/login', { email: 'admin@example.com', password: 'long-password-1' });
  r = await admin.req('GET', '/api/admin/overview');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.revenueVerified.GBP, 40);
  assert.strictEqual(r.data.revenueByPlan.pro.GBP, 40);
  assert.ok(r.data.funnel.pricing_view >= 1);
  assert.ok(r.data.funnel.order_verified >= 1);
  assert.strictEqual(r.data.waitlistInterest.pro, 1);
  assert.ok(r.data.trialsStarted >= 1);
  assert.strictEqual(r.data.referrals.rewarded, 1);
  assert.ok(!JSON.stringify(r.data).includes('wl@example.com'));
});
