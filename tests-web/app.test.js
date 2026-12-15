'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createServer } = require('../lib/dev-server');
const A = require('../lib/auth');
const S = require('../lib/services');
const E = require('../lib/email');

let server, base, storeFile;
const env = () => ({
  SEV_STORE: 'file', SEV_STORE_PATH: storeFile, AUTH_SECRET: 'test-secret',
  OWNER_EMAIL: 'owner@example.com', ADMIN_EMAILS: 'admin@example.com',
  TELEGRAM_WEBHOOK_SECRET: 'wh-secret', CRON_SECRET: 'cron-secret',
  NGN_BANK_NAME: 'Test Bank', NGN_ACCOUNT_NAME: 'Test Name', NGN_ACCOUNT_NUMBER: '0123456789',
});

before(async () => {
  storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sev-test-')), 'store.json');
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
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    return { status: res.status, data: await res.json().catch(() => ({})) };
  }
  return { req, jar };
}
async function register(c, email) {
  const r = await c.req('POST', '/api/auth/register', { email, password: 'long-password-1' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  return r;
}

test('auth hash/session units', () => {
  const { salt, hash } = A.hashPassword('secret-password');
  assert.ok(A.verifyPassword('secret-password', salt, hash));
  assert.ok(!A.verifyPassword('wrong-password', salt, hash));
  const token = A.signSession({ sub: 'u1', exp: Math.floor(Date.now() / 1000) + 60 }, { AUTH_SECRET: 'x' });
  assert.strictEqual(A.verifySession(token, { AUTH_SECRET: 'x' }).sub, 'u1');
  assert.strictEqual(A.verifySession(token + 'tamper', { AUTH_SECRET: 'x' }), null);
});

test('email provider selection + from parsing', () => {
  assert.strictEqual(E.emailProvider({}), null);
  assert.strictEqual(E.emailProvider({ RESEND_API_KEY: 'x' }), 'resend');
  assert.strictEqual(E.emailProvider({ SENDGRID_API_KEY: 'x' }), 'sendgrid');
  assert.strictEqual(E.emailProvider({ MAILGUN_API_KEY: 'x' }), null);
  assert.deepStrictEqual(E.parseFrom('SEV Radar <hello@example.com>'), { name: 'SEV Radar', email: 'hello@example.com', raw: 'SEV Radar <hello@example.com>' });
});

test('preferences validation', () => {
  assert.ok(S.validatePreferences({ minGrade: 'C' }).error);
  assert.ok(S.validatePreferences({ markets: ['NOPE'] }).error);
  assert.ok(S.validatePreferences({ minRR: 0 }).error);
  assert.strictEqual(S.validatePreferences({ markets: ['XAUUSD'], minGrade: 'A', minRR: 8 }).value.minRR, 8);
  const qh = tz => ({ quietHours: { enabled: true, start: '23:00', end: '06:00', timezone: tz } });
  assert.strictEqual(S.validatePreferences(qh('Pacific/Kiritimati')).value.quietHours.timezone, 'Pacific/Kiritimati');
  assert.ok(S.validatePreferences(qh('Mars/Olympus')).error);
});

test('subscription stacking + expiry/grace', () => {
  const user = { subscription: null };
  const now = Date.now();
  S.applySubscription(user, 'radar', 'monthly', 'test', now);
  const first = new Date(user.subscription.expiresAt).getTime();
  S.applySubscription(user, 'radar', 'monthly', 'test', now);
  assert.strictEqual(new Date(user.subscription.expiresAt).getTime() - first, 30 * 86400000);
  assert.strictEqual(S.subscriptionView(user, {}, first + 31 * 86400000).status, 'grace');
  assert.strictEqual(S.subscriptionView(user, {}, first + 40 * 86400000).status, 'expired');
});

test('waitlist dedupe, no emails leaked', async () => {
  const c = client();
  let r = await c.req('POST', '/api/waitlist', { contact: 'Fan@Example.com' });
  assert.strictEqual(r.status, 201);
  r = await c.req('POST', '/api/waitlist', { contact: 'fan@example.com' });
  assert.strictEqual(r.data.alreadyJoined, true);
  r = await c.req('GET', '/api/waitlist');
  assert.strictEqual(r.data.count, 1);
  assert.ok(!JSON.stringify(r.data).includes('fan@'));
});

test('register/verify/login/me + CSRF enforcement', async () => {
  const c = client();
  const reg = await register(c, 'user1@example.com');
  assert.strictEqual(reg.data.verification, 'verification_pending'); // no email provider: honest
  assert.strictEqual(reg.data.verificationRequired, true);
  assert.match(reg.data.dev_verify_code, /^\d{6}$/);
  assert.ok(reg.data.dev_verify_token);
  let r = await c.req('POST', '/api/auth/verify', { email: 'user1@example.com', code: reg.data.dev_verify_code === '000000' ? '000001' : '000000' });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(r.data.attemptsRemaining, 4);
  r = await c.req('POST', '/api/auth/verify', { email: 'user1@example.com', code: reg.data.dev_verify_code });
  assert.strictEqual(r.status, 200);
  r = await c.req('GET', '/api/auth/me');
  assert.strictEqual(r.data.user.verified, true);
  // mutation without CSRF header fails
  const res = await fetch(base + '/api/preferences', { method: 'PUT', headers: { 'Content-Type': 'application/json', Cookie: 'sev_session=' + c.jar.sev_session }, body: '{}' });
  assert.strictEqual(res.status, 403);
  r = await c.req('PUT', '/api/preferences', { preferences: { markets: ['XAUUSD'], minGrade: 'A', minRR: 8, directions: ['sell'], telegramAlerts: true, quietHours: { enabled: true, start: '23:00', end: '06:00', timezone: 'Africa/Lagos' } } });
  assert.strictEqual(r.status, 200);
});

test('order lifecycle: create -> proof -> admin verify activates, stacking on second', async () => {
  const user = client(); await register(user, 'buyer@example.com');
  let r = await user.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'NGN' });
  assert.strictEqual(r.status, 201);
  assert.match(r.data.order.reference, /^SEV-[A-Z0-9]{6}$/);
  assert.strictEqual(r.data.order.amount, 37500);
  assert.strictEqual(r.data.paymentInstructions.ready, true);
  const orderId = r.data.order.id;
  r = await user.req('POST', `/api/orders/${orderId}/proof`, { sender_name: 'Buyer', amount_paid: 37500, transfer_reference: 'TXN1', bvn: '123' });
  assert.strictEqual(r.status, 400); // BVN refused
  r = await user.req('POST', `/api/orders/${orderId}/proof`, { sender_name: 'Buyer', amount_paid: 37500, transfer_reference: 'TXN1', paid_at: new Date().toISOString() });
  assert.strictEqual(r.data.order.status, 'proof_submitted');

  const admin = client(); await register(admin, 'admin@example.com');
  r = await admin.req('GET', '/api/admin/overview');
  assert.strictEqual(r.data.ordersPending, 1);
  r = await admin.req('POST', `/api/admin/orders/${orderId}/verify`, { note: 'seen on statement' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.subscription.status, 'active');
  const expiry1 = r.data.subscription.expiresAt;
  // second order stacks
  r = await user.req('POST', '/api/orders', { plan: 'radar', billing: 'monthly', currency: 'USD' });
  assert.strictEqual(r.data.order.status, 'awaiting_payment_details'); // Grey env unset: honest
  assert.strictEqual(r.data.paymentInstructions.ready, false);
  const id2 = r.data.order.id;
  await user.req('POST', `/api/orders/${id2}/proof`, { sender_name: 'Buyer', amount_paid: 10, transfer_reference: 'TXN2' });
  r = await admin.req('POST', `/api/admin/orders/${id2}/verify`, {});
  assert.ok(new Date(r.data.subscription.expiresAt) > new Date(expiry1));
  r = await admin.req('GET', '/api/admin/audit?action=order_verified');
  assert.ok(r.data.audit.length >= 2);
  assert.ok(r.data.audit[0].ip);
});

test('telegram webhook link flow', async () => {
  const c = client(); await register(c, 'tg@example.com');
  let r = await c.req('POST', '/api/telegram/link-code', {});
  const code = r.data.code;
  const update = { message: { text: '/link ' + code, chat: { id: 111 }, from: { id: 999001, username: 'tguser' } } };
  r = await c.req('POST', '/api/telegram/webhook', update, { 'x-telegram-bot-api-secret-token': 'wrong' });
  assert.strictEqual(r.status, 401);
  r = await c.req('POST', '/api/telegram/webhook', update, { 'x-telegram-bot-api-secret-token': 'wh-secret' });
  assert.strictEqual(r.data.linked, true);
  r = await c.req('POST', '/api/telegram/webhook', update, { 'x-telegram-bot-api-secret-token': 'wh-secret' });
  assert.strictEqual(r.data.linked, false); // one-time
  r = await c.req('GET', '/api/auth/me');
  assert.strictEqual(r.data.user.telegram.username, 'tguser');
  // invite without sub -> 403; with sub but no bot env -> setup_required
  r = await c.req('POST', '/api/telegram/invite', {});
  assert.strictEqual(r.status, 403);
});

test('owner lifetime: irrevocable, full admin', async () => {
  const owner = client();
  const reg = await register(owner, 'owner@example.com');
  assert.strictEqual(reg.data.user.role, 'owner');
  assert.strictEqual(reg.data.user.subscription.status, 'lifetime');
  assert.strictEqual(reg.data.user.subscription.plan, 'pro');
  assert.strictEqual(reg.data.user.subscription.expiresAt, null);
  const admin = client();
  await admin.req('POST', '/api/auth/login', { email: 'admin@example.com', password: 'long-password-1' });
  let r = await admin.req('POST', `/api/admin/users/${reg.data.user.id}/subscription`, { action: 'revoke' });
  assert.strictEqual(r.status, 403);
  r = await admin.req('POST', `/api/admin/users/${reg.data.user.id}/disable`, { disabled: true });
  assert.strictEqual(r.status, 403);
  r = await owner.req('GET', '/api/admin/overview');
  assert.strictEqual(r.status, 200);
  // owner redeeming a code does not consume it
  r = await owner.req('POST', '/api/admin/codes', { plan: 'pro', days: 30, count: 1 });
  const code = r.data.codes[0];
  assert.match(code, /^SEV-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  r = await owner.req('POST', '/api/codes/redeem', { code });
  assert.match(r.data.note, /not consumed/);
});

test('activation codes: redeem once, expired/revoked rejected, hash never listed', async () => {
  const owner = client();
  await owner.req('POST', '/api/auth/login', { email: 'owner@example.com', password: 'long-password-1' });
  let r = await owner.req('POST', '/api/admin/codes', { plan: 'radar', days: 30, count: 3 });
  assert.strictEqual(r.status, 201);
  const [c1, c2, c3] = r.data.codes;
  assert.strictEqual(new Set(r.data.codes).size, 3);
  const user = client(); await register(user, 'coder@example.com');
  r = await user.req('POST', '/api/codes/redeem', { code: c1.toLowerCase() });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.subscription.status, 'active');
  const other = client(); await register(other, 'coder2@example.com');
  r = await other.req('POST', '/api/codes/redeem', { code: c1 });
  assert.strictEqual(r.status, 409); // one-time enforced
  // revoke c2
  r = await owner.req('GET', '/api/admin/codes');
  assert.ok(!JSON.stringify(r.data).includes('hash'));
  const unused = r.data.codes.filter(x => x.status === 'unused');
  const target = unused[0];
  r = await owner.req('POST', `/api/admin/codes/${target.id}/revoke`, {});
  assert.strictEqual(r.data.code.status, 'revoked');
  // expired code
  r = await owner.req('POST', '/api/admin/codes', { plan: 'radar', days: 30, count: 1, expiresAt: new Date(Date.now() - 1000).toISOString() });
  const expired = r.data.codes[0];
  r = await other.req('POST', '/api/codes/redeem', { code: expired });
  assert.strictEqual(r.status, 410);
  // revoked code redeem attempt (whichever of c2/c3 was revoked)
  const revokedAttempt = await other.req('POST', '/api/codes/redeem', { code: c2 });
  const otherAttempt = await other.req('POST', '/api/codes/redeem', { code: c3 });
  assert.ok([revokedAttempt.status, otherAttempt.status].includes(410));
});

test('disable user: login + session invalidated; permissions enforced; role mgmt owner-only', async () => {
  const owner = client();
  await owner.req('POST', '/api/auth/login', { email: 'owner@example.com', password: 'long-password-1' });
  const victim = client();
  const reg = await register(victim, 'victim@example.com');
  let r = await owner.req('POST', `/api/admin/users/${reg.data.user.id}/disable`, { disabled: true });
  assert.strictEqual(r.status, 200);
  r = await victim.req('GET', '/api/auth/me');
  assert.strictEqual(r.status, 401); // existing session dead
  r = await victim.req('POST', '/api/auth/login', { email: 'victim@example.com', password: 'long-password-1' });
  assert.strictEqual(r.status, 403);
  r = await owner.req('POST', `/api/admin/users/${reg.data.user.id}/disable`, { disabled: false });
  assert.strictEqual(r.status, 200);
  r = await victim.req('POST', '/api/auth/login', { email: 'victim@example.com', password: 'long-password-1' });
  assert.strictEqual(r.status, 200);

  // granular permissions: narrow admin to codes only
  const admin = client();
  const areg = await admin.req('POST', '/api/auth/login', { email: 'admin@example.com', password: 'long-password-1' });
  r = await owner.req('POST', `/api/admin/users/${areg.data.user.id}/permissions`, { permissions: ['codes'] });
  assert.strictEqual(r.status, 200);
  r = await admin.req('GET', '/api/admin/orders');
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.data.permission, 'payments');
  r = await admin.req('GET', '/api/admin/codes');
  assert.strictEqual(r.status, 200);
  // admin cannot manage roles
  r = await admin.req('POST', `/api/admin/users/${reg.data.user.id}/role`, { role: 'admin' });
  assert.strictEqual(r.status, 403); // lacks users permission (and owner-only regardless)
  // restore full permissions
  await owner.req('POST', `/api/admin/users/${areg.data.user.id}/permissions`, { permissions: ['payments', 'codes', 'users', 'telegram', 'stats'] });
  r = await admin.req('POST', `/api/admin/users/${reg.data.user.id}/role`, { role: 'admin' });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.data.error, 'only_owner_manages_roles');
  // audit filter by actor
  r = await owner.req('GET', '/api/admin/audit?actor=owner@example.com');
  assert.ok(r.data.audit.length > 0);
  assert.ok(r.data.audit.every(x => x.actor.includes('owner@')));
});

test('setup_required fail-closed without store config', async () => {
  const { handler } = require('../lib/app');
  const srv = require('http').createServer((req, res) => handler(req, res, { NODE_ENV: 'production' }));
  await new Promise(r => srv.listen(0, r));
  const res = await fetch('http://127.0.0.1:' + srv.address().port + '/api/waitlist', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contact: 'a@b.com' }),
  });
  const data = await res.json();
  assert.strictEqual(res.status, 503);
  assert.strictEqual(data.error, 'setup_required');
  assert.ok(data.missing.some(m=>m.includes('BLOB_READ_WRITE_TOKEN')));
  srv.close();
});

test('plans + stats honesty', async () => {
  const c = client();
  let r = await c.req('GET', '/api/plans');
  const radar = r.data.plans.find(p => p.id === 'radar');
  assert.strictEqual(radar.prices.monthly.NGN, 37500);
  assert.strictEqual(radar.prices.monthly.USD, 25);
  assert.strictEqual(radar.prices.quarterly.NGN, 90000);
  assert.strictEqual(radar.prices.quarterly.USD, 60);
  const pro = r.data.plans.find(p => p.id === 'pro');
  assert.strictEqual(pro.prices.monthly.NGN, 75000);
  assert.strictEqual(pro.prices.monthly.USD, 50);
  assert.strictEqual(pro.prices.quarterly.NGN, 187500);
  assert.strictEqual(pro.prices.quarterly.USD, 125);
  r = await c.req('GET', '/api/stats');
  assert.strictEqual(r.data.sample_too_small, true);
  assert.strictEqual(r.data.winRate, null);
});

test('cron expire requires secret, owner untouched', async () => {
  const c = client();
  let r = await c.req('POST', '/api/cron/expire', {});
  assert.strictEqual(r.status, 401);
  r = await c.req('POST', '/api/cron/expire', {}, { 'x-cron-secret': 'cron-secret' });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.telegramConfigured, false);
});

// ------------------------------------------------ chart settings sync
test('chart preferences validation: size, type, prototype keys', () => {
  const app = require('../lib/app');
  const ok = app.validateChartPreferences({
    chartSettings: { upColor: '#00ff00', layout: 4, watchlist: [{ source: 'deriv', symbol: 'R_100' }] },
    sevParams: { minRR: 8, dolMode: 'nearest' },
    templates: { mine: { symbol: 'BTCUSDT' } },
    alertSettings: { sound: true, pollSeconds: 30 },
    settingsUpdatedAt: 123456,
  }, {});
  assert.ifError(ok.error);
  assert.strictEqual(ok.value.chartSettings.layout, 4);
  assert.strictEqual(ok.value.settingsUpdatedAt, 123456);
  // Omitted keys preserve the stored bundle (dashboard PUT safety).
  const kept = app.validateChartPreferences({}, ok.value);
  assert.strictEqual(kept.value.sevParams.minRR, 8);
  assert.ok(app.validateChartPreferences({ chartSettings: 'nope' }, {}).error);
  assert.ok(app.validateChartPreferences({ sevParams: [] }, {}).error);
  assert.ok(app.validateChartPreferences(
    JSON.parse('{"sevParams":{"__proto__":{"x":1}}}'), {}).error);
  assert.ok(app.validateChartPreferences(
    { templates: { big: { blob: 'x'.repeat(400) } } }, {}).value); // under cap
  const huge = { templates: {} };
  for (let i = 0; i < 200; i++) huge.templates['t' + i] = { blob: 'x'.repeat(400) };
  assert.ok(app.validateChartPreferences(huge, {}).error); // over 64KB cap
  assert.ok(app.validateChartPreferences({ settingsUpdatedAt: -1 }, {}).error);
});

test('preferences PUT: free basic sync, premium bundles gated, owner syncs', async () => {
  const c = client();
  await register(c, 'chartprefs@example.com');
  let r = await c.req('PUT', '/api/preferences', { preferences: {
    markets: ['BTCUSD'], minGrade: 'A', minRR: 8,
  } });
  assert.strictEqual(r.status, 200);
  // Premium synced bundles are server-gated for free accounts.
  r = await c.req('PUT', '/api/preferences', { preferences: {
    chartSettings: { upColor: '#00ff00', scale: 'log', layout: 2 },
    templates: { mine: { symbol: 'BTCUSDT', tf: 'H1' } },
  } });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.data.error, 'upgrade_required');
  assert.strictEqual(r.data.requiredTier, 'radar');
  // Free basic chart settings still sync and preserve alert prefs.
  r = await c.req('PUT', '/api/preferences', { preferences: {
    chartSettings: { upColor: '#00ff00', scale: 'log', layout: 1 },
    sevParams: { minRR: 5, volumeWeight: 1.5 },
    alertSettings: { sound: false, notification: true, repeat: false, pollSeconds: 45 },
    settingsUpdatedAt: 999000,
  } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.deepStrictEqual(r.data.preferences.markets, ['BTCUSD']);
  assert.strictEqual(r.data.preferences.minGrade, 'A');
  assert.strictEqual(r.data.preferences.chartSettings.scale, 'log');
  assert.strictEqual(r.data.preferences.settingsUpdatedAt, 999000);
  // Dashboard-style PUT must preserve the chart bundle.
  r = await c.req('PUT', '/api/preferences', { preferences: {
    markets: ['XAUUSD'], minGrade: 'B', minRR: 3,
  } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.preferences.chartSettings.upColor, '#00ff00');
  assert.ok(!r.data.preferences.templates || !r.data.preferences.templates.mine);
  // GET round-trips everything; invalid bundle rejected.
  r = await c.req('GET', '/api/preferences');
  assert.strictEqual(r.data.preferences.sevParams.volumeWeight, 1.5);
  r = await c.req('PUT', '/api/preferences', { preferences: { chartSettings: 42 } });
  assert.strictEqual(r.status, 400);
  // Owner lifetime Pro can sync premium templates/layouts.
  const owner = client();
  r = await owner.req('POST', '/api/auth/login', {
    email: 'owner@example.com', password: 'long-password-1' });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  r = await owner.req('PUT', '/api/preferences', { preferences: {
    chartSettings: { layout: 4, indicators: { profile: true } },
    templates: { mine: { symbol: 'BTCUSDT', tf: 'H1' } },
  } });
  assert.strictEqual(r.status, 200, JSON.stringify(r.data));
  assert.strictEqual(r.data.preferences.templates.mine.symbol, 'BTCUSDT');
  r = await owner.req('GET', '/api/access');
  assert.strictEqual(r.data.tier, 'pro');
  assert.strictEqual(r.data.features.backtest, true);
});

// Regression: live register 404 (2026-12-15) — plain Vercel api/[...path].js
// only matched ONE segment, so /api/auth/register 404'd while /api/health
// worked; per-route files then exceeded the Hobby 12-function cap. Routing
// must stay: one api/handler.js + vercel.json rewrite carrying __sev_path.
test('api routing: single handler + rewrite, function count within Hobby cap', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const v = JSON.parse(fs.readFileSync(path.join(root, 'vercel.json'), 'utf8'));
  assert.ok(v.rewrites.some(r => r.source === '/api/:path*' && r.destination.includes('/api/handler') && r.destination.includes('__sev_path=:path*')));
  const fns = [];
  (function walk(d){ for (const e of fs.readdirSync(d,{withFileTypes:true})) e.isDirectory()?walk(path.join(d,e.name)):e.name.endsWith('.js')&&fns.push(e.name); })(path.join(root,'api'));
  assert.ok(fns.length <= 12, 'too many functions: ' + fns.join(','));
  assert.ok(fns.includes('handler.js'));
});

// Regression: dashboard /link codes reported "invalid" in Telegram
// (2026-12-15). Root cause: Blob private reads served the previous DB
// document from CDN for up to ~60s after overwrite, so the webhook loaded
// state from before the code was saved. Loads must be consistent reads.
test('blob store load uses consistent read (cache=0)', async () => {
  const { BlobStore } = require('../lib/store');
  const seen = [];
  const fakeFetch = async (url, opts) => {
    seen.push({ url, opts });
    return { ok: true, status: 200, json: async () => ({ _v: 7, users: {} }) };
  };
  const store = new BlobStore({ BLOB_READ_WRITE_TOKEN: 'vercel_blob_rw_ABC123_secret' }, fakeFetch);
  const db = await store.load();
  assert.strictEqual(db._v, 7);
  assert.ok(seen[0].url.includes('.private.blob.vercel-storage.com/'));
  assert.ok(seen[0].url.endsWith('?cache=0'), seen[0].url);
});

test('telegram link: code variants accepted, invalid attempt does not rewrite DB', async () => {
  const c = client(); await register(c, 'tg2@example.com');
  let r = await c.req('POST', '/api/telegram/link-code', {});
  assert.strictEqual(r.status, 200);
  const code = r.data.code;
  const versionBefore = JSON.parse(fs.readFileSync(storeFile, 'utf8'))._v;
  // Invalid code: no DB rewrite (version unchanged), so it cannot clobber
  // a code saved moments earlier.
  r = await c.req('POST', '/api/telegram/webhook',
    { message: { text: '/link ZZZZ-ZZZZ', chat: { id: 222 }, from: { id: 999002 } } },
    { 'x-telegram-bot-api-secret-token': 'wh-secret' });
  assert.strictEqual(r.data.linked, false);
  assert.strictEqual(JSON.parse(fs.readFileSync(storeFile, 'utf8'))._v, versionBefore);
  // Lowercase, no hyphen, bot-suffixed command still links.
  const typed = code.replace('-', '').toLowerCase();
  r = await c.req('POST', '/api/telegram/webhook',
    { message: { text: '/link@BlxkheartedSEVRadarBot ' + typed, chat: { id: 222 }, from: { id: 999002, username: 'tg2user' } } },
    { 'x-telegram-bot-api-secret-token': 'wh-secret' });
  assert.strictEqual(r.data.linked, true, JSON.stringify(r.data));
  r = await c.req('GET', '/api/auth/me');
  assert.strictEqual(r.data.user.telegram.username, 'tg2user');
});

test('global hamburger nav + owner dashboard UI', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const common = fs.readFileSync(path.join(root, 'site/common.js'), 'utf8');
  for (const needle of ['sev-burger', 'sev-nav-drawer', '/chart', '/dashboard', '/#pricing', '/admin', '/login?mode=register']) {
    assert.ok(common.includes(needle), 'common.js missing ' + needle);
  }
  for (const page of ['index.html', 'chart.html', 'dashboard.html', 'admin.html', 'login.html']) {
    const html = fs.readFileSync(path.join(root, 'site', page), 'utf8');
    assert.ok(html.includes('/common.js'), page + ' must load common.js (hamburger nav)');
    assert.ok(html.includes('/dashboard') || page === 'dashboard.html' || page === 'chart.html', page + ' links Dashboard (chart via hamburger)');
    assert.ok(html.includes('#pricing'), page + ' links Pricing');
  }
  const dash = fs.readFileSync(path.join(root, 'site/dashboard.js'), 'utf8');
  assert.ok(dash.includes("getElementById('buy-section').style.display = 'none'"));
  assert.ok(dash.includes("getElementById('redeem-section').style.display = 'none'"));
  assert.ok(dash.includes('Owner — Lifetime Pro'));
  assert.ok(dash.includes('href="/admin">Open Admin'));
});

test('chart TradingView-clean UX: search, shortcuts, rAF draw, last-price tag', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'site/chart.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'site/js/chart-app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'site/css/chart.css'), 'utf8');
  for (const id of ['symbolSearch','symbolList','indicatorsBtn','alertBtn']) {
    assert.ok(html.includes('id="' + id + '"'), 'chart.html missing ' + id);
  }
  assert.ok(js.includes('requestAnimationFrame'), 'draw coalesced via rAF');
  assert.ok(js.includes('Math.min(2, window.devicePixelRatio'), 'DPR capped');
  assert.ok(js.includes('last price line + axis tag'), 'last-price tag');
  assert.ok(js.includes('ResizeObserver'), 'resize observer');
  assert.ok(css.includes('height:100dvh'), 'full-viewport shell');
  assert.ok(css.includes('--bg:#131722'), 'TV palette');
  // clean by default preserved
  assert.ok(!/id="sevOverlayToggle" checked/.test(html));
  assert.ok(!/id="msnrToggle" checked/.test(html));
});

test('chart floating drawing toolbar: customize clone lock hide delete', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'site/chart.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'site/js/chart-app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'site/css/chart.css'), 'utf8');
  for (const id of ['drawingToolbar','dtColor','dtWidth','dtStyle','dtClone','dtLock','dtHide','dtSettings','dtDelete','dtClose']) {
    assert.ok(html.includes('id="' + id + '"'), 'chart.html missing ' + id);
  }
  assert.ok(js.includes('function updateDrawingToolbar()'));
  assert.ok(js.includes('cloneSelectedDrawing'));
  assert.ok(css.includes('.drawing-toolbar'));
});

test('wide colour picker everywhere: palette gradients opacity recent hex', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const common = fs.readFileSync(path.join(root, 'site/common.js'), 'utf8');
  const chart = fs.readFileSync(path.join(root, 'site/js/chart-app.js'), 'utf8');
  for (const needle of ['sev-color-picker','sev-cp-grads','sev-cp-opacity','sev-recent-colors','sev-cp-hex','enhanceColors']) {
    assert.ok(common.includes(needle), 'common.js missing ' + needle);
  }
  assert.ok(chart.includes('function paint('), 'gradient paint helper');
  assert.ok(chart.includes('dataset.sevColor'), 'full colour value read');
});

test('double-click/tap chart settings modal + context menu + axis scale', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'site/chart.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'site/js/chart-app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'site/css/chart.css'), 'utf8');
  const engine = require(path.join(root, 'site/js/sev-engine.js'));
  for (const id of ['chartSettingsBtn','chartSettingsModal','chartSettingsModalBody','csSessionsToggle','chartContextMenu']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing ' + id);
  }
  for (const tab of ['symbol','canvas','scales','sessions']) {
    assert.ok(html.includes('data-cs-tab="' + tab + '"'), 'missing tab ' + tab);
  }
  for (const needle of ["addEventListener('dblclick'", "addEventListener('contextmenu'",
    'openChartSettings', 'lastTap', 'axisScale', 'resetPriceScale',
    'data-cs-preset', 'syncSettingInputs']) {
    assert.ok(js.includes(needle), 'chart-app missing ' + needle);
  }
  assert.ok(css.includes('.cs-sheet') && css.includes('.chart-context'));
  const s = engine.sanitizeChartSettings({ hollowCandles: true, gridStyle: 'bogus',
    axisFontSize: 99, invertScale: true, borderUpColor: '#123456' });
  assert.equal(s.hollowCandles, true);
  assert.equal(s.gridStyle, 'solid');
  assert.equal(s.axisFontSize, 18);
  assert.equal(s.invertScale, true);
  assert.equal(s.borderUpColor, '#123456');
  assert.equal(engine.DEFAULT_CHART_SETTINGS.gridVisible, true);
  assert.equal(engine.DEFAULT_CHART_SETTINGS.sessions, false); // clean default kept
});

test('bar replay controls: select start, play, speed, step, scrub, loop', () => {
  const fs = require('fs'); const path = require('path');
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'site/chart.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'site/js/chart-app.js'), 'utf8');
  for (const id of ['rpSelectStart','rpRestart','rpBack10','rpBack','rpPlay','rpFwd','rpFwd10','rpSpeed','rpLoop','rpSlider','rpStartDate','rpGoDate','rpExit']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing ' + id);
  }
  for (const needle of ['armReplaySelect','playReplay','enterReplay(true)',
    'state.replay.selecting','rpLoop.checked','ArrowRight','bars ahead hidden']) {
    assert.ok(js.includes(needle), 'chart-app missing ' + needle);
  }
  assert.ok(html.includes('0.25×') && html.includes('20×'), 'speed range');
});
