'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const Access = require('../lib/access');
const candlesApi = require('../api/candles');
const E = require('../site/js/sev-engine');

function mockRes() {
  return {
    statusCode: null, headers: {}, body: '',
    setHeader(k, v) { this.headers[k] = v; },
    end(body) { this.body = body; },
  };
}
async function callApi(url, headers = {}) {
  const res = mockRes();
  await candlesApi({ method: 'GET', url, headers }, res, {});
  return { status: res.statusCode, headers: res.headers,
    data: JSON.parse(res.body || '{}') };
}

test('access tiers: free basic, radar, pro, owner lifetime', () => {
  assert.strictEqual(Access.tierForUser(null, {}), 'free');
  assert.strictEqual(Access.tierForUser({ role: 'owner' }, {}), 'pro');
  const future = new Date(Date.now() + 86400000).toISOString();
  assert.strictEqual(Access.tierForUser(
    { role: 'user', subscription: { plan: 'radar', expiresAt: future } }, {}), 'radar');
  assert.strictEqual(Access.tierForUser(
    { role: 'user', subscription: { plan: 'pro', expiresAt: future } }, {}), 'pro');
  const free = Access.entitlementsForTier('free');
  assert.strictEqual(free.features.basicChart, true);
  assert.strictEqual(free.features.allProviders, false);
  assert.strictEqual(free.features.backtest, false);
  assert.strictEqual(free.limits.maxCandles, 300);
  assert.strictEqual(Access.entitlementsForTier('radar').features.depth, true);
  assert.strictEqual(Access.entitlementsForTier('radar').features.backtest, false);
  assert.strictEqual(Access.entitlementsForTier('pro').features.funding, true);
});

test('market-data required tiers', () => {
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'binance', tf: 'M15', limit: 300, mode: 'candles' }), 'free');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'deriv', tf: 'D1', limit: 300, mode: 'candles' }), 'free');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'okx', tf: 'M15', limit: 300, mode: 'candles' }), 'radar');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'binance', tf: 'M1', limit: 300, mode: 'candles' }), 'radar');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'binance', tf: 'M15', limit: 500, mode: 'candles' }), 'radar');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'binance', mode: 'depth' }), 'radar');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'okx', mode: 'funding' }), 'pro');
  assert.strictEqual(Access.requiredTierForMarketData(
    { source: 'deribit', mode: 'options' }), 'pro');
});

test('anonymous premium market data is 403, never demo-faked by API', async () => {
  let r = await callApi('/api/candles?source=okx&symbol=BTC-USDT&tf=M15&limit=50');
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.data.requiredTier, 'radar');
  assert.strictEqual(r.headers['cache-control'], 'private, no-store');
  r = await callApi('/api/candles?mode=funding&source=okx&symbol=BTC-USDT-SWAP');
  assert.strictEqual(r.status, 403);
  assert.strictEqual(r.data.requiredTier, 'pro');
  r = await callApi('/api/candles?source=binance&symbol=BTCUSDT&tf=M1&limit=50');
  assert.strictEqual(r.status, 403);
});

test('provider symbol allowlists', () => {
  assert.ok(candlesApi.validSymbol('coinbase', 'BTC-USD'));
  assert.ok(candlesApi.validSymbol('kraken', 'XBTUSD'));
  assert.ok(candlesApi.validSymbol('okx', 'BTC-USDT'));
  assert.ok(candlesApi.validSymbol('kucoin', 'BTC-USDT'));
  assert.ok(candlesApi.validSymbol('gate', 'BTC_USDT'));
  assert.ok(candlesApi.validSymbol('mexc', 'BTCUSDT'));
  assert.ok(candlesApi.validSymbol('bitstamp', 'btcusd'));
  assert.ok(candlesApi.validSymbol('bybit', 'BTCUSDT'));
  assert.ok(!candlesApi.validSymbol('okx', 'BTC/USDT'));
  assert.ok(!candlesApi.validSymbol('coinbase', 'BTCUSDT'));
});

test('provider candle parsers normalize OHLCV', () => {
  const coinbase = candlesApi.parseCoinbaseCandles(
    [[1700000000, 90, 110, 100, 105, 12]]);
  assert.deepStrictEqual(coinbase[0],
    { time: 1700000000, open: 100, high: 110, low: 90, close: 105, volume: 12 });
  const kraken = candlesApi.parseKrakenCandles({ error: [], result: {
    XXBTZUSD: [[1700000000, '100', '110', '90', '105', '102', '12', 3]] } });
  assert.strictEqual(kraken[0].close, 105);
  const okx = candlesApi.parseOkxCandles({ code: '0', data: [
    ['1700000000000', '100', '110', '90', '105', '12', '1200', '1200', '1']] });
  assert.strictEqual(okx[0].time, 1700000000);
  const kucoin = candlesApi.parseKucoinCandles({ code: '200000', data: [
    ['1700000000', '100', '105', '110', '90', '12', '1200']] });
  assert.strictEqual(kucoin[0].high, 110);
  const gate = candlesApi.parseGateCandles([
    ['1700000000', '1200', '105', '110', '90', '100', '12', 'true']]);
  assert.strictEqual(gate[0].open, 100);
  assert.strictEqual(gate[0].volume, 12);
  const mexc = candlesApi.parseMexcCandles([
    [1700000000000, '100', '110', '90', '105', '12']]);
  assert.strictEqual(mexc[0].close, 105);
  const bitstamp = candlesApi.parseBitstampCandles({ data: { ohlc: [
    { timestamp: '1700000000', open: '100', high: '110', low: '90',
      close: '105', volume: '12' }] } });
  assert.strictEqual(bitstamp[0].volume, 12);
  const bybit = candlesApi.parseBybitCandles({ retCode: 0, result: { list: [
    ['1700000000000', '100', '110', '90', '105', '12', '1200']] } });
  assert.strictEqual(bybit[0].close, 105);
});

test('extended timeframe aggregation is UTC-bucket OHLCV', () => {
  const rows = Array.from({ length: 4 }, (_, i) => ({
    time: 1700006400 + i * 3600, open: 100 + i, high: 110 + i,
    low: 90 + i, close: 105 + i, volume: 10,
  }));
  const out = candlesApi.aggregateCandles(rows, 14400);
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].open, 100);
  assert.strictEqual(out[0].close, 108);
  assert.strictEqual(out[0].volume, 40);
  assert.ok(candlesApi.TIMEFRAMES.W1 && candlesApi.TIMEFRAMES.M1);
});

test('premium indicators + heikin ashi + clean defaults', () => {
  const cs = Array.from({ length: 90 }, (_, i) => ({
    time: i * 900, open: 100 + i, high: 102 + i, low: 99 + i,
    close: 101 + i, volume: 10 + i,
  }));
  assert.ok(E.hma(cs, 20).at(-1) > 0);
  assert.ok(E.vwma(cs, 20).at(-1) > 0);
  assert.ok(E.stochastic(cs).k.at(-1) > 80);
  assert.ok(E.cci(cs).at(-1) > 0);
  assert.ok(E.williamsR(cs).at(-1) < 0);
  assert.strictEqual(E.obv(cs).available, true);
  assert.strictEqual(E.mfi(cs).at(-1), 100);
  assert.ok(E.donchian(cs).upper.at(-1) >= cs.at(-1).high);
  assert.ok(E.keltner(cs).upper.at(-1) > E.keltner(cs).lower.at(-1));
  assert.strictEqual(E.supertrend(cs).direction.at(-1), 1);
  assert.ok(E.ichimoku(cs).tenkan.at(-1) > 0);
  assert.strictEqual(E.heikinAshi(cs).length, cs.length);
  const settings = E.sanitizeChartSettings({});
  assert.strictEqual(settings.chartType, 'candles');
  assert.strictEqual(settings.providerFilter, 'all');
  assert.ok(Object.values(settings.indicators).every(v => v === false));
  assert.strictEqual(settings.sevOverlay, false);
  assert.strictEqual(settings.msnr, false);
  assert.strictEqual(settings.sessions, false);
});
