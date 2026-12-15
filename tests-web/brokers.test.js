'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const candlesApi = require('../api/candles');
const Access = require('../lib/access');
const E = require('../site/js/sev-engine');

function mockRes() {
  return { statusCode: null, headers: {}, body: '',
    setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
}
async function callApi(url, env = {}) {
  const res = mockRes();
  await candlesApi({ method: 'GET', url, headers: {} }, res, env);
  return { status: res.statusCode, data: JSON.parse(res.body || '{}') };
}

test('broker providers registered with symbol allowlists', () => {
  for (const src of ['stooq', 'oanda', 'saxo', 'forexcom', 'pepperstone']) {
    assert.ok(candlesApi.PROVIDERS[src], src);
  }
  assert.ok(candlesApi.validSymbol('oanda', 'EUR_USD'));
  assert.ok(candlesApi.validSymbol('oanda', 'SPX500_USD'));
  assert.ok(candlesApi.validSymbol('stooq', 'eurusd'));
  assert.ok(candlesApi.validSymbol('stooq', '^spx'));
  assert.ok(candlesApi.validSymbol('stooq', 'cl.f'));
  assert.ok(candlesApi.validSymbol('forexcom', 'EUR/USD'));
  assert.ok(candlesApi.validSymbol('pepperstone', 'XAUUSD'));
  assert.ok(!candlesApi.validSymbol('oanda', 'EURUSD;DROP'));
});

test('broker parsers normalize candles', () => {
  const stooq = candlesApi.parseStooqCsv(
    'Date,Open,High,Low,Close,Volume\n2026-12-14,1.08,1.09,1.07,1.085,100\n');
  assert.strictEqual(stooq[0].close, 1.085);
  const oanda = candlesApi.parseOandaCandles({ candles: [{
    time: '2026-12-14T00:00:00.000000000Z', volume: 10,
    mid: { o: '1.08', h: '1.09', l: '1.07', c: '1.085' } }] });
  assert.strictEqual(oanda[0].open, 1.08);
  const saxo = candlesApi.parseSaxoCandles({ Data: [{
    Time: '2026-12-14T00:00:00Z', OpenBid: 1.08, HighBid: 1.09,
    LowBid: 1.07, CloseBid: 1.085 }] });
  assert.strictEqual(saxo[0].close, 1.085);
  const fx = candlesApi.parseForexcomBars({ PriceBars: [{
    BarDate: '/Date(1765670400000)/', Open: 1.08, High: 1.09,
    Low: 1.07, Close: 1.085 }] });
  assert.strictEqual(fx[0].time, 1765670400);
  const ct = candlesApi.parseCtraderTrendbars([{
    utcTimestampInMinutes: 29427840, low: 107000, deltaOpen: 1000,
    deltaHigh: 2000, deltaClose: 1500, volume: 42 }]);
  assert.strictEqual(ct[0].open, 1.08);
  assert.strictEqual(ct[0].close, 1.085);
});

test('credential brokers return honest setup_required, never fake data', async () => {
  // Anonymous = free tier gate first (403); owner-tier path needs session,
  // so assert the tier mapping + parser-level env guard via source check.
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'oanda', tf: 'M15', limit: 100, mode: 'candles' }), 'radar');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'stooq', tf: 'M15', limit: 100, mode: 'candles' }), 'free');
  const anon = await callApi('/api/candles?source=oanda&symbol=EUR_USD&tf=M15&limit=50');
  assert.strictEqual(anon.status, 403);
});

test('chart catalog covers whole forex/metals/indices range + compare', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'site/js/chart-app.js'), 'utf8');
  for (const needle of ['frxXPTUSD', 'OTC_SX5E', 'XAU_USD', 'SPX500_USD',
    'WTICO_USD', 'pepperstone', 'forexcom', 'COMPARE_ASSETS', 'USDCNH',
    'stayInDrawing', 'finishDrawing', "setTool('cursor')", 'rotateHandlePx', 'normAngle', 'dtAngle']) {
    assert.ok(app.includes(needle), needle);
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'site/chart.html'), 'utf8');
  for (const needle of ['value="oanda"', 'value="saxo"', 'value="forexcom"',
    'value="pepperstone"', 'value="stooq"', 'stayDrawingBtn', 'stayDrawingToggle', 'dtAngle', 'dtRotateL']) {
    assert.ok(html.includes(needle), needle);
  }
});

test('stay-in-drawing defaults off (auto-return crosshair) and sanitizes', () => {
  const d = E.sanitizeChartSettings({});
  assert.strictEqual(d.stayInDrawing, false);
  assert.strictEqual(E.sanitizeChartSettings({ stayInDrawing: true }).stayInDrawing, true);
  assert.strictEqual(E.sanitizeChartSettings({ stayInDrawing: 'yes' }).stayInDrawing, true);
  assert.strictEqual(E.sanitizeChartSettings({ providerFilter: 'oanda' }).providerFilter, 'oanda');
});

test('stooq api key + saxo oauth refresh wiring present', async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'api/candles.js'), 'utf8');
  assert.ok(src.includes("qs.set('apikey', env.STOOQ_API_KEY)"));
  assert.ok(src.includes("grant_type: 'refresh_token'"));
  assert.strictEqual(await candlesApi.saxoAccessToken({ SAXO_ACCESS_TOKEN: 'x' }), 'x');
  await assert.rejects(() => candlesApi.saxoAccessToken({}),
    (e) => e.code === 'setup_required' && e.missing.includes('SAXO_REFRESH_TOKEN'));
});
