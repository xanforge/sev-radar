'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const F = require('../lib/features');
const Access = require('../lib/access');
const { createServer } = require('../lib/dev-server');

const candles = Array.from({ length: 80 }, (_, i) => ({
  time: i * 900, open: 100 + i, high: 102 + i, low: 99 + i,
  close: 101 + i, volume: 10 + i,
}));

test('alert validation + firing conditions', () => {
  assert.ok(F.validateAlert({ source: 'deriv', symbol: 'frxXAUUSD', price: 2000 }).value);
  assert.strictEqual(F.validateAlert({ source: 'nope', symbol: 'X', price: 1 }).error,
    'alert_source_not_supported');
  assert.strictEqual(F.validateAlert({ source: 'deriv', symbol: 'X', price: -1 }).error,
    'alert_price_invalid');
  assert.strictEqual(F.alertFired({ condition: 'cross', price: 100 }, 99, 101), true);
  assert.strictEqual(F.alertFired({ condition: 'cross', price: 100 }, null, 101), false);
  assert.strictEqual(F.alertFired({ condition: 'above', price: 100 }, null, 101), true);
  assert.strictEqual(F.alertFired({ condition: 'below', price: 100 }, 101, 99), true);
  assert.strictEqual(F.alertFired({ condition: 'above', price: 100 }, 101, 102), false);
});

test('webhook SSRF guard', () => {
  assert.ok(F.validateWebhookUrl('https://hooks.example.com/sev').value);
  for (const bad of ['http://hooks.example.com', 'https://localhost/hook',
    'https://127.0.0.1/hook', 'https://10.0.0.5/hook', 'https://192.168.1.1/hook',
    'https://169.254.169.254/latest', 'https://user:pass@hooks.example.com',
    'https://[::1]/hook', 'not a url']) {
    assert.ok(F.validateWebhookUrl(bad).error, bad);
  }
});

test('journal R maths, stats, CSV', () => {
  const v = F.validateJournalEntry({ market: 'deriv:frxXAUUSD', direction: 'long',
    status: 'closed', entry: 100, stop: 99, target: 108, exit: 108, note: 'QM' });
  assert.strictEqual(v.value.plannedRR, 8);
  assert.strictEqual(v.value.rMultiple, 8);
  assert.strictEqual(F.validateJournalEntry({ market: 'x', direction: 'long',
    entry: 100, stop: 101 }).error, 'journal_stop_wrong_side');
  const short = F.validateJournalEntry({ market: 'x', direction: 'short',
    status: 'closed', entry: 100, stop: 101, target: 92, exit: 101 });
  assert.strictEqual(short.value.rMultiple, -1);
  const stats = F.journalStats([
    { status: 'closed', rMultiple: 8, closedAt: 1, model: 'QM' },
    { status: 'closed', rMultiple: -1, closedAt: 2, model: 'QM' },
    { status: 'open', rMultiple: null },
  ]);
  assert.strictEqual(stats.closed, 2);
  assert.strictEqual(stats.expectancyR, 3.5);
  assert.strictEqual(stats.maxDrawdownR, 1);
  assert.strictEqual(stats.sampleTooSmall, true);
  const csv = F.journalCsv([{ id: 'j1', market: 'a:b', note: 'hi, "there"',
    direction: 'long', status: 'closed', rMultiple: 8 }]);
  assert.match(csv, /"hi, ""there"""/);
});

test('curated calendar + feed normalisation', () => {
  const now = Date.UTC(2026, 11, 15);
  const events = F.curatedCalendar(now, now + 40 * 86400000);
  assert.ok(events.length > 3);
  assert.ok(events.every((e) => e.estimated && e.source === 'curated-schedule'));
  assert.ok(events.some((e) => /FOMC/.test(e.title) || /Payrolls/.test(e.title)));
  const row = F.normalizeCalendarRow({ title: 'CPI m/m', country: 'USD',
    date: '2026-12-16T13:30:00Z', impact: 'High', forecast: '0.3%' });
  assert.strictEqual(row.impact, 'high');
  assert.strictEqual(F.normalizeCalendarRow({ title: 'x' }), null);
});

test('rule-based coach verdicts', () => {
  const plan = F.coachReport({ sev: { direction: 'sell', biasMethod: 'storyline',
    grade: 'A', score: 82, entry: 100, stopLoss: 101, takeProfit: 92, rr: 8,
    entryModel: 'QM', invalidation: 'body close above 101' }, calendar: [] });
  assert.strictEqual(plan.verdict, 'plan');
  assert.match(plan.disclaimer, /not an AI model/);
  const noTrade = F.coachReport({ sev: { direction: 'none', grade: 'no-trade' } });
  assert.strictEqual(noTrade.verdict, 'no-trade');
  const skip = F.coachReport({ sev: { direction: 'buy', grade: 'B', entry: 100,
    stopLoss: 99, takeProfit: 101, rr: 1, entryModel: 'GAP' }, minRR: 3 });
  assert.strictEqual(skip.verdict, 'skip');
  const caution = F.coachReport({ sev: { direction: 'buy', grade: 'A', entry: 100,
    stopLoss: 99, takeProfit: 108, rr: 8, entryModel: 'QM' },
    calendar: [{ at: new Date(Date.now() + 3600000).toISOString(),
      title: 'CPI', currency: 'USD', impact: 'high' }] });
  assert.strictEqual(caution.verdict, 'plan-with-caution');
});

test('copy alert geometry + text', () => {
  const ok = F.validateCopyAlert({ symbol: 'frxXAUUSD', direction: 'sell',
    entry: 100, stopLoss: 101, takeProfit: 92, model: 'QM', grade: 'A' });
  assert.strictEqual(ok.value.rr, 8);
  assert.strictEqual(F.validateCopyAlert({ symbol: 'X', direction: 'buy',
    entry: 100, stopLoss: 101, takeProfit: 108 }).error, 'copy_geometry_invalid');
  const text = F.copyAlertText(Object.assign({ id: 'cpy_1' }, ok.value),
    'https://sev-radar.vercel.app');
  assert.match(text, /Proof: https:\/\/sev-radar\.vercel\.app\/proof\?id=cpy_1/);
  assert.match(text, /not financial advice/);
});

test('Deribit chain shaping: expiry/strike, P/C ratio, max pain', () => {
  const rows = [
    { instrument_name: 'BTC-26DEC26-100000-C', bid_price: 0.1, ask_price: 0.11,
      mark_price: 0.105, mark_iv: 50, open_interest: 10, volume: 1, underlying_price: 99000 },
    { instrument_name: 'BTC-26DEC26-100000-P', bid_price: 0.1, ask_price: 0.11,
      mark_price: 0.105, mark_iv: 52, open_interest: 20, volume: 1, underlying_price: 99000 },
    { instrument_name: 'BTC-26DEC26-110000-C', bid_price: 0.05, ask_price: 0.06,
      mark_price: 0.055, mark_iv: 48, open_interest: 5, volume: 1, underlying_price: 99000 },
    { instrument_name: 'garbage', open_interest: 99 },
  ];
  const chain = F.shapeOptionsChain(rows, Date.UTC(2026, 11, 15));
  assert.strictEqual(chain.length, 1);
  assert.strictEqual(chain[0].putCallOiRatio, 1.333);
  assert.strictEqual(chain[0].avgIv, 50);
  assert.strictEqual(chain[0].maxPain, 100000);
  assert.strictEqual(chain[0].strikes.length, 2);
  assert.strictEqual(F.parseDeribitInstrument('ETH-30JAN27-3000-P').type, 'put');
  assert.strictEqual(F.parseDeribitInstrument('BTC-PERPETUAL'), null);
});

test('SEV Script: indicators, plots, alerts — and sandbox escapes fail', () => {
  const out = F.runScript(F.SCRIPT_EXAMPLE, candles);
  assert.strictEqual(out.plots.length, 3);
  assert.strictEqual(out.plots[0].values.length, candles.length);
  assert.strictEqual(out.alerts.length, 2);
  const cross = F.runScript(
    'a = sma(close, 5)\nb = sma(close, 20)\nplot(a - b, "spread")\n' +
    'alertcondition(close > highest(high, 10), "breakout")', candles);
  assert.strictEqual(cross.plots[0].name, 'spread');
  for (const evil of [
    'x = process.exit()', 'plot(close.constructor)', 'x = eval("1")',
    'x = fetch("https://example.com")', 'close = 1\nplot(close)',
    'x = window.location', 'plot(unknownSeries)',
    'x = ' + '1+'.repeat(5000) + '1',
  ]) {
    assert.throws(() => F.runScript(evil, candles), Error, evil.slice(0, 40));
  }
});

test('feature tiers: basic free, advanced radar/pro', () => {
  const free = Access.entitlementsForTier('free').features;
  const radar = Access.entitlementsForTier('radar').features;
  const pro = Access.entitlementsForTier('pro').features;
  for (const f of ['tradeJournal', 'scripting', 'economicCalendar', 'sevCoach', 'copyFeed', 'alertHistory']) {
    assert.strictEqual(free[f], true, f);
  }
  for (const f of ['serverAlerts', 'alertDelivery', 'scriptSync', 'copyAlerts']) {
    assert.strictEqual(free[f], false, f);
    assert.strictEqual(radar[f], true, f);
  }
  for (const f of ['journalStats', 'sevCoachFull', 'options']) {
    assert.strictEqual(radar[f], false, f);
    assert.strictEqual(pro[f], true, f);
  }
});

// ------------------------------------------------------------ API tests
let server, base, storeFile;
before(async () => {
  storeFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sev-feat-')), 'store.json');
  server = createServer({
    SEV_STORE: 'file', SEV_STORE_PATH: storeFile, AUTH_SECRET: 'test-secret',
    OWNER_EMAIL: 'owner@example.com', CRON_SECRET: 'cron-test',
  });
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port;
});
after(() => server.close());

function client() {
  const jar = {};
  async function req(method, p, body, headers = {}) {
    const cookie = Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
    const res = await fetch(base + p, {
      method,
      headers: Object.assign({ 'Content-Type': 'application/json', Cookie: cookie,
        'X-CSRF-Token': jar.sev_csrf || '' }, headers),
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie ? res.headers.getSetCookie() : []) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      jar[pair.slice(0, i)] = pair.slice(i + 1);
    }
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch (_) { data = { text }; }
    return { status: res.status, data };
  }
  return { req, jar };
}
async function register(c, email) {
  const r = await c.req('POST', '/api/auth/register',
    { email, password: 'long-password-1' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  return r;
}

test('public calendar/coach/copy-feed + owner full flow', async () => {
  const anon = client();
  let r = await anon.req('GET', '/api/calendar');
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.data.events) && r.data.events.length);
  assert.ok(['public-feed', 'curated-schedule'].includes(r.data.source));
  r = await anon.req('POST', '/api/coach', { sev: { direction: 'none' } });
  assert.strictEqual(r.data.coach.verdict, 'no-trade');
  r = await anon.req('GET', '/api/copy-feed');
  assert.strictEqual(r.status, 200);
  assert.ok(Array.isArray(r.data.feed));

  // Free user: journal basics yes, server alerts/copy/stats gated.
  const free = client();
  await register(free, 'free@example.com');
  r = await free.req('POST', '/api/journal', { market: 'deriv:R_100',
    direction: 'long', status: 'closed', entry: 100, stop: 99, target: 108,
    exit: 108, note: 'test' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  assert.strictEqual(r.data.entry.rMultiple, 8);
  r = await free.req('GET', '/api/journal');
  assert.strictEqual(r.data.stats, null);
  assert.strictEqual(r.data.statsLocked, true);
  r = await free.req('GET', '/api/journal/export.csv');
  assert.strictEqual(r.status, 403);
  r = await free.req('POST', '/api/alerts',
    { source: 'deriv', symbol: 'R_100', price: 100 });
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.data.error, 'upgrade_required');
  r = await free.req('POST', '/api/copy-alerts',
    { symbol: 'R_100', direction: 'buy', entry: 100, stopLoss: 99, takeProfit: 108 });
  assert.strictEqual(r.status, 403);

  // Owner = lifetime Pro: everything works end to end.
  const owner = client();
  await register(owner, 'owner@example.com');
  r = await owner.req('POST', '/api/alerts', { source: 'deriv', symbol: 'R_100',
    price: 1, condition: 'above', delivery: { webhook: true } });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const alertId = r.data.alert.id;
  r = await owner.req('PUT', '/api/alerts/delivery',
    { webhookUrl: 'https://127.0.0.1/hook' });
  assert.strictEqual(r.status, 400); // SSRF guard
  r = await owner.req('GET', '/api/alerts');
  assert.strictEqual(r.data.alerts.length, 1);
  r = await owner.req('POST', '/api/alerts/' + alertId + '/delete', {});
  assert.strictEqual(r.status, 200);

  r = await owner.req('POST', '/api/journal', { market: 'deriv:frxXAUUSD',
    direction: 'short', status: 'closed', entry: 100, stop: 101, target: 92,
    exit: 92, model: 'QM', grade: 'A', note: 'owner trade' });
  assert.strictEqual(r.status, 201);
  r = await owner.req('GET', '/api/journal');
  assert.strictEqual(r.data.stats.closed, 1);
  assert.strictEqual(r.data.stats.totalR, 8);
  r = await owner.req('GET', '/api/journal/export.csv');
  assert.strictEqual(r.status, 200);
  assert.match(r.data.text, /r_multiple/);

  r = await owner.req('POST', '/api/copy-alerts', { symbol: 'frxXAUUSD',
    source: 'deriv', tf: 'H4', direction: 'sell', entry: 100, stopLoss: 101,
    takeProfit: 92, model: 'QM', grade: 'A' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  const copyId = r.data.copyAlert.id;
  assert.match(r.data.copyAlert.copyText, /Proof:/);
  r = await anon.req('GET', '/api/proof/' + copyId);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.proof.symbol, 'frxXAUUSD');
  r = await anon.req('GET', '/api/copy-feed');
  assert.ok(r.data.feed.some((a) => a.id === copyId));

  r = await owner.req('POST', '/api/scripts',
    { name: 'ema-cross', source: F.SCRIPT_EXAMPLE });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  r = await owner.req('POST', '/api/scripts',
    { name: 'evil', source: 'x = process.exit()' });
  assert.strictEqual(r.status, 400);

  r = await owner.req('POST', '/api/coach', { sev: { direction: 'sell',
    grade: 'A', entry: 100, stopLoss: 101, takeProfit: 92, rr: 8,
    entryModel: 'QM' } });
  assert.strictEqual(r.data.tier, 'pro');
  assert.ok(r.data.coach.checks.some((c) => c.name === 'Journal evidence'));

  // Cron alerts requires the secret.
  r = await anon.req('GET', '/api/cron/alerts');
  assert.strictEqual(r.status, 401);
  r = await anon.req('GET', '/api/cron/alerts', null,
    { 'x-cron-secret': 'cron-test' });
  assert.strictEqual(r.status, 200);
});

test('chart page ships feature panels + clean defaults intact', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'site', 'chart.html'), 'utf8');
  for (const id of ['coachPanel', 'scriptPanel', 'calendarPanel', 'copyPanel',
    'serverAlertAdd', 'alertHistory', 'journalStats', 'optionsExpiry']) {
    assert.ok(html.includes(id), id);
  }
  assert.ok(html.includes('js/sev-features.js'));
  assert.ok(html.includes('js/features-app.js'));
  assert.match(html, /not an AI model/);
});
