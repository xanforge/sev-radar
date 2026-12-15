'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const E = require('../site/js/sev-engine');

const base = [
  { time: 1000, open: 10, high: 11, low: 9, close: 10.5, volume: 5 },
  { time: 1900, open: 10.5, high: 11, low: 10, close: 10.8, volume: 3 },
];

test('live tick updates forming candle OHLC + volume/delta', () => {
  const r = E.applyLiveTick(base,
    { price: 11.4, time: 2000, qty: 2, takerBuyQty: 1.5 }, 900);
  assert.strictEqual(r.changed, true);
  assert.strictEqual(r.appended, false);
  assert.strictEqual(r.candle.close, 11.4);
  assert.strictEqual(r.candle.high, 11.4);
  assert.strictEqual(r.candle.volume, 5);
  assert.strictEqual(r.candle.takerBuyVolume, 1.5);
  assert.strictEqual(r.candle.delta, -2);
  assert.strictEqual(base[1].close, 10.8); // input untouched
});

test('live tick rolls a new candle on the provider grid, ignores late ticks', () => {
  const r = E.applyLiveTick(base, { price: 12, time: 2805 }, 900);
  assert.strictEqual(r.appended, true);
  assert.strictEqual(r.candle.time, 2800);
  assert.deepStrictEqual(
    [r.candle.open, r.candle.high, r.candle.low, r.candle.close],
    [12, 12, 12, 12]);
  const late = E.applyLiveTick(r.candles, { price: 99, time: 2000 }, 900);
  assert.strictEqual(late.changed, false);
  const gap = E.applyLiveTick(base, { price: 12, time: 10000 }, 900);
  assert.strictEqual(gap.candle.time, 1900 + 9 * 900);
});

test('mergeLiveCandles replaces forming bar and appends newer bars', () => {
  const r = E.mergeLiveCandles(base, [
    { time: 1900, open: 10.5, high: 12, low: 10, close: 11.9, volume: 9 },
    { time: 2800, open: 11.9, high: 12.2, low: 11.7, close: 12.1, volume: 1 },
    { time: 1000, open: 1, high: 1, low: 1, close: 1, volume: 1 },
  ]);
  assert.strictEqual(r.appended, true);
  assert.strictEqual(r.candles.length, 3);
  assert.strictEqual(r.candles[1].close, 11.9);
  assert.strictEqual(r.candles[2].close, 12.1);
});

test('live stream specs: WS for public feeds, server poll for brokers', () => {
  assert.strictEqual(E.liveStreamSpec('deriv', 'R_100', 'M15').mode, 'websocket');
  assert.ok(E.liveStreamSpec('binance', 'BTCUSDT', 'M15').url
    .includes('btcusdt@kline_15m'));
  assert.ok(E.liveStreamSpec('kraken', 'XBTUSD', 'H1').subscribe
    .params.symbol[0] === 'BTC/USD');
  for (const src of ['saxo', 'oanda', 'forexcom', 'pepperstone', 'kucoin']) {
    const spec = E.liveStreamSpec(src, 'EURUSD', 'H1');
    assert.strictEqual(spec.mode, 'poll', src);
    assert.strictEqual(spec.pollSeconds, 5, src);
  }
  const stooq = E.liveStreamSpec('stooq', 'eurusd', 'H1');
  assert.strictEqual(stooq.delayed, true);
});

test('live message parsers normalize provider ticks/klines', () => {
  assert.strictEqual(E.parseLiveMessage('deriv',
    { tick: { quote: 3089.3, epoch: 1765670400 } }).price, 3089.3);
  const k = E.parseLiveMessage('binance', { k: { t: 1765670400000,
    o: '1', h: '2', l: '0.5', c: '1.5', v: '10', V: '7' } });
  assert.strictEqual(k.type, 'candle');
  assert.strictEqual(k.candle.delta, 4);
  assert.strictEqual(E.parseLiveMessage('coinbase',
    { type: 'ticker', price: '97000', time: '2026-12-15T00:00:00Z',
      last_size: '0.1' }).price, 97000);
  assert.strictEqual(E.parseLiveMessage('okx',
    { data: [{ last: '97000', ts: '1765670400000', lastSz: '1' }] }).price,
    97000);
  assert.strictEqual(E.parseLiveMessage('bybit',
    { topic: 'tickers.BTCUSDT', ts: 1765670400000,
      data: { lastPrice: '97000' } }).price, 97000);
  assert.strictEqual(E.parseLiveMessage('gate',
    { channel: 'spot.tickers', result: { last: '97000', time_ms: 1765670400000 } })
    .price, 97000);
  assert.strictEqual(E.parseLiveMessage('bitstamp',
    { event: 'trade', data: { price: '97000', amount: '0.2',
      timestamp: '1765670400', type: 0 } }).takerBuyQty, 0.2);
  assert.strictEqual(E.parseLiveMessage('okx', 'pong').type, 'pong');
});

test('chart wires live transport + badge; API live flag bypasses cache', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'site/js/chart-app.js'), 'utf8');
  for (const needle of ['function startLive', 'function stopLive',
    'connectLiveWs', 'pollLive', 'live=1', 'applyLiveTick',
    'mergeLiveCandles', 'visibilitychange']) {
    assert.ok(app.includes(needle), needle);
  }
  const html = fs.readFileSync(path.join(__dirname, '..', 'site/chart.html'), 'utf8');
  assert.ok(html.includes('id="liveBadge"'));
  const api = fs.readFileSync(path.join(__dirname, '..', 'api/candles.js'), 'utf8');
  assert.ok(api.includes("params.get('live') === '1'"));
  assert.ok(api.includes('serverTime'));
  assert.ok(api.includes('premium || live ? 0 : cacheSeconds'));
});
