'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../site/js/sev-engine.js');
const candlesApi = require('../api/candles.js');

const C = (time, open, high, low, close, volume = 100) =>
  ({ time, open, high, low, close, volume });
const flat = (closes, t0 = 0, step = 900) =>
  closes.map((c, i) => C(t0 + i * step, c, c, c, c, 10));

// ------------------------------------------------------------ indicators
test('SMA / EMA known values', () => {
  assert.deepEqual(E.sma([1, 2, 3, 4], 2), [null, 1.5, 2.5, 3.5]);
  assert.deepEqual(E.ema([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]);
});

test('RSI: monotonic rise = 100, monotonic fall = 0', () => {
  const up = flat(Array.from({ length: 30 }, (_, i) => 100 + i));
  const down = flat(Array.from({ length: 30 }, (_, i) => 130 - i));
  assert.equal(E.rsi(up, 14)[29], 100);
  assert.equal(E.rsi(down, 14)[29], 0);
});

test('MACD of a constant series is zero; Bollinger collapses', () => {
  const cs = flat(new Array(60).fill(50));
  const m = E.macd(cs);
  assert.equal(m.macd[59], 0);
  assert.equal(m.signal[59], 0);
  assert.equal(m.histogram[59], 0);
  const b = E.bollinger(cs, 20, 2);
  assert.equal(b.upper[59], 50);
  assert.equal(b.lower[59], 50);
});

test('ATR known value and VWAP', () => {
  // TR each bar = 2 (high-low), no gaps -> ATR 2.
  const cs = Array.from({ length: 20 }, (_, i) =>
    C(i * 900, 100, 101, 99, 100, 10));
  assert.equal(E.atr(cs, 14)[19], 2);
  // VWAP: typical prices 100 (vol 10) then 110 (vol 30) same UTC day.
  const v = [C(0, 100, 100, 100, 100, 10), C(900, 110, 110, 110, 110, 30)];
  assert.equal(E.vwap(v)[1], (100 * 10 + 110 * 30) / 40);
  assert.equal(E.vwap([C(0, 1, 1, 1, 1, 0)])[0], null); // no volume -> null
});

// ------------------------------------------------------- crafted SEV setup
// HTF: range 90–110, last candle sweeps 110 and closes back inside bearish
// (storyline + CRT sell, DOL = 90). MTF: sell engulfing then body-close
// breakout below 99.4. LTF: monotonic descent (no QM) -> SNRC1 at 99.4.
const T0 = 1700000000 - (1700000000 % 86400);
function makeChains(ltfTail) {
  const htf = [];
  for (let i = 0; i < 31; i++) {
    htf.push(C(T0 - (40 - i) * 86400, 100, 110, 90, 100));
  }
  htf.push(C(T0 - 9 * 86400, 108, 112, 104, 105)); // sweep + rejection
  const mtf = [];
  for (let i = 0; i < 17; i++) {
    const o = 104 - i * 0.05;
    mtf.push(C(T0 - (20 - i) * 14400, o, o + 0.5, o - 1.5, o - 0.5));
  }
  mtf.push(C(T0 - 3 * 14400, 100, 103.2, 99.8, 103));   // bullish prev
  mtf.push(C(T0 - 2 * 14400, 103.5, 104, 99.4, 99.5));  // bearish engulfing
  mtf.push(C(T0 - 1 * 14400, 99.4, 99.6, 97.8, 98));    // breakout close
  const ltf = [];
  for (let i = 0; i < 21; i++) {
    const o = 106 - i * 0.35;
    ltf.push(C(T0 + i * 900, o, o + 0.1, o - 0.4, o - 0.3));
  }
  ltfTail.forEach((c, i) => ltf.push(C(T0 + (21 + i) * 900, ...c)));
  return { htf, mtf, ltf };
}
// Retest of 99.4 (below SL), then drop through DOL 90.
const WIN_TAIL = [
  [98.8, 99.5, 98.6, 99.3],
  [99.3, 99.4, 96.8, 97],
  [97, 97.2, 94.8, 95],
  [95, 95.2, 92.8, 93],
  [93, 93.2, 90.5, 91],
  [91, 91.2, 89, 89.5],
];

test('scan: storyline+CRT sell, engulfing, SNRC1, DOL, grade A', () => {
  const { htf, mtf, ltf } = makeChains(WIN_TAIL);
  const sig = E.scan({ symbol: 'TEST', htf, mtf, ltf: ltf.slice(0, 21), minRR: 3 });
  assert.equal(sig.direction, 'sell');
  assert.equal(sig.biasMethod, 'storyline+CRT');
  assert.equal(sig.entryModel, 'SNRC1');
  assert.equal(sig.entry, 99.4);
  assert.equal(sig.dol, 90);
  assert.ok(sig.stopLoss > sig.entry);
  assert.ok(sig.rr >= 3, `rr ${sig.rr}`);
  assert.equal(sig.grade, 'A');
  assert.ok(sig.engulfingZone);
  assert.ok(sig.reasons.some((r) => r.startsWith('CRT')));
  assert.ok(sig.reasons.some((r) => r.startsWith('Breakout')));
});

test('scan: no storyline and no CRT = no trade', () => {
  const { mtf, ltf } = makeChains(WIN_TAIL);
  const htf = Array.from({ length: 32 }, (_, i) =>
    C(T0 + i * 86400, 100, 101, 99, 100.2));
  const sig = E.scan({ symbol: 'TEST', htf, mtf, ltf, minRR: 3 });
  assert.equal(sig.direction, 'none');
  assert.equal(sig.grade, 'no-trade');
});

// -------------------------------------------------------------- backtest
test('backtest: pending retest fills, DOL exit, stats shape', () => {
  const chains = makeChains(WIN_TAIL);
  const res = E.backtest({ ...chains, symbol: 'TEST', minRR: 3 });
  assert.equal(res.trades.length, 1);
  const tr = res.trades[0];
  assert.equal(tr.direction, 'sell');
  assert.equal(tr.model, 'SNRC1');
  assert.equal(tr.exitReason, 'take-profit');
  assert.ok(tr.r > 3, `r ${tr.r}`);
  assert.equal(res.stats.total, 1);
  assert.equal(res.stats.winRate, 1);
  assert.equal(res.byGrade.A.total, 1);
  assert.equal(res.byModel.SNRC1.total, 1);
  assert.equal(res.equity.length, 1);
});

test('backtest: no lookahead — future candles do not change past trades', () => {
  const base = makeChains(WIN_TAIL);
  const a = E.backtest({ ...base, symbol: 'TEST', minRR: 3 });
  // Append wild future LTF bars plus future HTF/MTF candles that would
  // flip the bias if the engine peeked at them.
  const wildTail = Array.from({ length: 60 }, (_, i) => {
    const p = 200 + i * 5;
    return C(T0 + (27 + i) * 900, p, p + 50, p - 50, p + 40);
  });
  const futureHtf = Array.from({ length: 10 }, (_, i) =>
    C(T0 + (i + 1) * 86400, 500, 600, 400, 590));
  const b = E.backtest({
    htf: base.htf.concat(futureHtf),
    mtf: base.mtf.concat(futureHtf),
    ltf: base.ltf.concat(wildTail),
    symbol: 'TEST', minRR: 3,
  });
  const pastB = b.trades.filter((t) => t.exitTime <= a.trades[0].exitTime);
  assert.deepEqual(pastB, a.trades);
});

test('backtest: fees/slippage/spread reduce R', () => {
  const chains = makeChains(WIN_TAIL);
  const free = E.backtest({ ...chains, minRR: 3 });
  const costly = E.backtest({
    ...chains, minRR: 3, feesBps: 25, slippageBps: 10, spreadBps: 20,
  });
  assert.equal(costly.trades.length, 1);
  assert.ok(costly.trades[0].r < free.trades[0].r,
    `${costly.trades[0].r} !< ${free.trades[0].r}`);
});

test('backtest: same-candle SL and TP touched -> SL first', () => {
  // Fill bar spans entry, SL and DOL all at once: must exit at SL (~-1R).
  const chains = makeChains([[99, 105, 85, 95], ...WIN_TAIL.slice(1)]);
  const res = E.backtest({ ...chains, minRR: 3 });
  assert.equal(res.trades.length, 1);
  assert.match(res.trades[0].exitReason, /stop-loss/);
  assert.ok(Math.abs(res.trades[0].r + 1) < 0.01, `r ${res.trades[0].r}`);
});

test('backtest: pending setup expires unfilled', () => {
  // Price runs away down without retesting entry.
  const tail = Array.from({ length: 30 }, (_, i) => {
    const o = 98 - i;
    return [o, o + 0.2, o - 0.8, o - 0.5];
  });
  const res = E.backtest({ ...makeChains(tail), minRR: 3, expiryBars: 10 });
  assert.equal(res.trades.length, 0);
  assert.ok(res.expiredPending >= 1);
});

// ------------------------------------------------------------------- API
test('api: symbol allowlist patterns', () => {
  assert.ok(candlesApi.validSymbol('binance', 'BTCUSDT'));
  assert.ok(!candlesApi.validSymbol('binance', 'btc-usdt'));
  assert.ok(candlesApi.validSymbol('deriv', 'R_100'));
  assert.ok(candlesApi.validSymbol('deriv', '1HZ100V'));
  assert.ok(candlesApi.validSymbol('deriv', 'BOOM500'));
  assert.ok(candlesApi.validSymbol('deriv', 'frxXAUUSD'));
  assert.ok(candlesApi.validSymbol('deriv', 'OTC_GDAXI'));
  assert.ok(!candlesApi.validSymbol('deriv', '../../etc'));
  assert.ok(!candlesApi.validSymbol('deriv', 'R_999'));
});

test('api: kline/candle parsing', () => {
  const b = candlesApi.parseBinanceKlines(
    [[1700000000000, '100', '110', '90', '105', '12.5']]);
  assert.deepEqual(b, [{ time: 1700000000, open: 100, high: 110, low: 90, close: 105, volume: 12.5 }]);
  const d = candlesApi.parseDerivCandles(
    { candles: [{ epoch: 1700000000, open: '1', high: '2', low: '0.5', close: '1.5' }] });
  assert.deepEqual(d, [{ time: 1700000000, open: 1, high: 2, low: 0.5, close: 1.5, volume: 0 }]);
});

// ------------------------------------------------------------ MSNR levels
const seq = (rows) => rows.map((r, i) => C(T0 + i * 900, ...r));
const findLevel = (levels, type, price) =>
  levels.find((l) => l.type === type && Math.abs(l.price - price) < 1e-9);

test('MSNR A: fresh -> wick touch unfresh (1 use) -> 2nd touch exhausted', () => {
  const base = [
    [100, 106, 99, 105],   // bullish
    [105, 107, 100, 101],  // bearish -> A resistance at 105
  ];
  let levels = E.detectMSNRLevels(seq(base));
  let a = findLevel(levels, 'A', 105);
  assert.ok(a, 'A level formed');
  assert.equal(a.side, 'resistance');
  assert.equal(a.state, 'fresh');
  assert.equal(a.uses, 0);

  const touched = [...base,
    [102, 105.5, 101, 103], // wick touch, close below -> unfresh, 1 use
    [103, 104.5, 102, 103.2], // away (re-arm; consecutive touches = 1 episode)
  ];
  a = findLevel(E.detectMSNRLevels(seq(touched)), 'A', 105);
  assert.equal(a.state, 'unfresh');
  assert.equal(a.uses, 1);

  const twice = [...touched, [103, 105.2, 102, 102.5]]; // 2nd use -> retired
  a = findLevel(E.detectMSNRLevels(seq(twice)), 'A', 105);
  assert.equal(a.state, 'exhausted');
  assert.equal(a.uses, 2);
});

test('MSNR body break flips fresh: A resistance -> RBS, V support -> SBR', () => {
  const rbs = E.detectMSNRLevels(seq([
    [100, 106, 99, 105], [105, 107, 100, 101], // A resistance 105
    [104, 108, 103, 107],                      // body close above -> RBS support, fresh
  ]));
  const flipped = rbs.find((l) => l.type === 'RBS');
  assert.ok(flipped);
  assert.equal(flipped.side, 'support');
  assert.equal(flipped.state, 'fresh');
  assert.equal(flipped.uses, 0);
  assert.equal(flipped.price, 105);

  const sbr = E.detectMSNRLevels(seq([
    [105, 106, 99, 100], [100, 104, 99, 104], // V support 100
    [101, 102, 97, 98],                       // body close below -> SBR resistance
  ]));
  const s = sbr.find((l) => l.type === 'SBR');
  assert.ok(s);
  assert.equal(s.side, 'resistance');
  assert.equal(s.state, 'fresh');
  assert.equal(s.price, 100);
});

test('MSNR OC and GAP same-candle levels', () => {
  const small = Array.from({ length: 5 }, () => [100, 100.3, 99.8, 100.2]);
  const oc = E.detectMSNRLevels(seq([...small, [100.2, 104.4, 100, 104.2]]));
  const ocLevel = oc.find((l) => l.type === 'OC');
  assert.ok(ocLevel, 'OC level formed');
  assert.equal(ocLevel.side, 'support');
  assert.equal(ocLevel.price, 100.2);
  assert.equal(ocLevel.state, 'fresh');

  const gap = E.detectMSNRLevels(seq([...small, [103, 104, 102.8, 103.8]]));
  const gapLevel = gap.find((l) => l.type === 'GAP');
  assert.ok(gapLevel, 'GAP level formed');
  assert.equal(gapLevel.side, 'support'); // gap up leaves support at prior close
  assert.equal(gapLevel.price, 100.2);
});

test('MSNR SBR confirmation model: fresh flipped level is the sell limit', () => {
  const candles = seq([
    [105, 106, 99, 100], [100, 104, 99, 104], // V support 100
    [101, 102, 97, 98],                       // break -> SBR resistance 100 fresh
    [98, 98.6, 96.8, 97.2],
  ]);
  const m = E.msnrEntryModel(candles, 'sell');
  assert.equal(m.model, 'SBR');
  assert.equal(m.entry, 100);
  assert.ok(m.stopLoss > m.entry);
});

test('backtest stats include SBR/RBS/GAP model buckets', () => {
  const res = E.backtest({ ...makeChains(WIN_TAIL), minRR: 3 });
  for (const k of ['QM', 'SNRC1', 'SBR', 'RBS', 'GAP']) {
    assert.ok(res.byModel[k], `byModel.${k}`);
    assert.equal(typeof res.byModel[k].totalR, 'number');
  }
});

// ------------------------------------------------- direction geometry parity
test('regression: EURUSD-style sell with TP/DOL above entry = no-trade', () => {
  const { mtf, ltf } = makeChains(WIN_TAIL);
  // HTF range sits ABOVE the LTF entry (99.4): CRT opposite side = 102,
  // which would put sell TP above entry. No swing low below entry either.
  const htf = [];
  for (let i = 0; i < 31; i++) htf.push(C(T0 - (40 - i) * 86400, 106, 110, 102, 106));
  htf.push(C(T0 - 9 * 86400, 108, 112, 104, 105)); // sweep + rejection, sell bias
  const sig = E.scan({ symbol: 'frxEURUSD', htf, mtf, ltf: ltf.slice(0, 21), minRR: 3 });
  assert.equal(sig.direction, 'sell');
  assert.equal(sig.grade, 'no-trade');
  assert.ok(sig.takeProfit == null || sig.takeProfit < sig.entry,
    `sell TP ${sig.takeProfit} must be below entry ${sig.entry}`);
  assert.ok(sig.reasons.some((r) => /wrong side|No correct-side/.test(r)));
});

test('regression: BOOM-style buy with TP/DOL below entry = no-trade', () => {
  const htf = [];
  for (let i = 0; i < 31; i++) htf.push(C(T0 - (40 - i) * 86400, 94, 98, 90, 94));
  htf.push(C(T0 - 9 * 86400, 92, 96, 88, 95)); // sweep low, close inside: buy bias, DOL=98
  const mtf = [];
  for (let i = 0; i < 17; i++) {
    const o = 96 + i * 0.05;
    mtf.push(C(T0 - (20 - i) * 14400, o, o + 1.5, o - 0.5, o + 0.5));
  }
  mtf.push(C(T0 - 3 * 14400, 103, 103.2, 99.8, 100));    // bearish prev
  mtf.push(C(T0 - 2 * 14400, 99.5, 103.6, 99.4, 103.5)); // bullish engulfing
  mtf.push(C(T0 - 1 * 14400, 103.6, 105.2, 103.4, 105)); // breakout close, entry ~103.6
  const ltf = [];
  for (let i = 0; i < 21; i++) {
    const o = 98 + i * 0.35;
    ltf.push(C(T0 + i * 900, o, o + 0.4, o - 0.1, o + 0.3));
  }
  const sig = E.scan({ symbol: 'BOOM500', htf, mtf, ltf, minRR: 3 });
  assert.equal(sig.direction, 'buy');
  assert.equal(sig.grade, 'no-trade');
  assert.ok(sig.takeProfit == null || sig.takeProfit > sig.entry,
    `buy TP ${sig.takeProfit} must be above entry ${sig.entry}`);
  assert.ok(sig.reasons.some((r) => /wrong side|No correct-side/.test(r)));
});

test('findDOL falls back to correct-side swing liquidity', () => {
  const lows = [95, 94, 93, 80, 93, 94, 95, 96, 97];
  const htf = lows.map((lo, i) => C(T0 + i * 86400, lo + 1, lo + 2, lo, lo + 1));
  const res = E.findDOL(htf, 'sell', [102, 110], 99.4); // CRT side wrong, swing 80 correct
  assert.equal(res.dol, 80);
  const none = E.findDOL(htf, 'buy', [90, 98], 103.6);   // no swing high above entry
  assert.equal(none.dol, null);
});

test('staleInfo flags old last candle', () => {
  const now = T0 + 100 * 900;
  const fresh = [C(now - 900, 1, 1, 1, 1)];
  assert.equal(E.staleInfo(fresh, 900, now).stale, false);
  const old = [C(now - 20 * 900, 1, 1, 1, 1)];
  const info = E.staleInfo(old, 900, now);
  assert.equal(info.stale, true);
  assert.ok(info.ageSeconds > info.thresholdSeconds);
});

// ------------------------------------------------- volume profile / delta
test('volume profile: POC and 70% value area math', () => {
  const cs = [
    C(0, 10, 10, 10, 10, 10),
    C(900, 20, 20, 20, 20, 70),
    C(1800, 30, 30, 30, 30, 20),
  ];
  const prof = E.volumeProfile(cs, { bins: 4 });
  assert.equal(prof.available, true);
  assert.equal(prof.totalVolume, 100);
  assert.equal(prof.poc, 22.5); // bin holding the 70-volume candle
  assert.equal(prof.val, 20);
  assert.equal(prof.vah, 25); // POC bin alone is exactly 70%
  assert.ok(prof.valueAreaVolume >= 70);
  // No volume -> unavailable, never fabricated.
  const none = E.volumeProfile([C(0, 1, 1, 1, 1, 0), C(900, 1, 1, 1, 1, 0),
    C(1800, 1, 1, 1, 1, 0)]);
  assert.equal(none.available, false);
  assert.equal(none.poc, null);
});

test('volume profile: range volume spreads across overlapped bins', () => {
  const cs = Array.from({ length: 10 }, (_, i) =>
    C(i * 900, 100, 110, 90, 100, 100));
  const prof = E.volumeProfile(cs, { bins: 10 });
  assert.equal(Math.round(prof.totalVolume), 1000);
  assert.ok(prof.val < prof.poc && prof.poc < prof.vah);
  const vaVol = prof.bins
    .filter((b) => b.priceLow >= prof.val - 1e-9 && b.priceHigh <= prof.vah + 1e-9)
    .reduce((s, b) => s + b.volume, 0);
  assert.ok(vaVol >= 700, `value area holds ${vaVol}`);
});

test('delta: real taker volume only, cumulative sums', () => {
  const cs = [
    { ...C(0, 100, 101, 99, 100, 100), takerBuyVolume: 80 },
    { ...C(900, 100, 101, 99, 99, 100), takerBuyVolume: 30 },
    C(1800, 99, 100, 98, 99, 0),
  ];
  assert.equal(E.candleDelta(cs[0]), 60); // 2*80 - 100
  assert.equal(E.candleDelta(cs[2]), null);
  const ds = E.deltaSeries(cs);
  assert.equal(ds.available, true);
  assert.deepEqual(ds.delta, [60, -40, null]);
  assert.deepEqual(ds.cumulative, [60, 20, null]);
  assert.equal(E.deltaSeries([C(0, 1, 1, 1, 1, 50)]).available, false);
});

test('anchored VWAP starts at the anchor candle', () => {
  const cs = [C(0, 100, 100, 100, 100, 10), C(900, 110, 110, 110, 110, 30),
    C(1800, 120, 120, 120, 120, 10)];
  const av = E.anchoredVwap(cs, 1);
  assert.equal(av[0], null);
  assert.equal(av[1], 110);
  assert.equal(av[2], (110 * 30 + 120 * 10) / 40);
  assert.deepEqual(E.sessionVwap(cs), E.vwap(cs));
});

test('measure: price, percent, bars, time', () => {
  const m = E.measure({ time: 0, price: 100, index: 5 },
    { time: 9000, price: 110, index: 15 }, 900);
  assert.equal(m.priceDiff, 10);
  assert.equal(m.pct, 10);
  assert.equal(m.bars, 10);
  assert.equal(m.seconds, 9000);
  assert.equal(m.direction, 'up');
});

test('undo/redo history stack', () => {
  const h = E.createHistory(10);
  h.init([]);
  h.push([{ type: 'horizontal' }]);
  h.push([{ type: 'horizontal' }, { type: 'rect' }]);
  assert.equal(h.canUndo(), true);
  assert.deepEqual(h.undo(), [{ type: 'horizontal' }]);
  assert.deepEqual(h.undo(), []);
  assert.equal(h.undo(), null);
  assert.deepEqual(h.redo(), [{ type: 'horizontal' }]);
  h.push([{ type: 'text' }]); // new branch clears redo
  assert.equal(h.canRedo(), false);
});

test('magnet snap, alert crossing, sessions', () => {
  const cs = [C(0, 100, 105, 95, 102, 10)];
  assert.deepEqual(E.snapToOHLC(cs, 0.1, 104.6, 1),
    { price: 105, snapped: 'high', index: 0 });
  assert.equal(E.snapToOHLC(cs, 0, 103, 0.5).snapped, null);
  assert.equal(E.alertCrossed(99, 101, 100), true);
  assert.equal(E.alertCrossed(101, 99, 100), true);
  assert.equal(E.alertCrossed(101, 102, 100), false);
  assert.equal(E.alertCrossed(null, 102, 100), false);
  const at = (h) => Date.UTC(2026, 0, 5, h) / 1000;
  assert.deepEqual(E.sessionsAt(at(3)), ['asia']);
  assert.ok(E.sessionsAt(at(14)).includes('london'));
  assert.ok(E.sessionsAt(at(14)).includes('ny'));
  assert.deepEqual(E.sessionsAt(at(23)), []);
});

// ------------------------------------------------------- volume grading
test('volume grading: no feed = neutral, confluence scores, against caps', () => {
  const noVol = Array.from({ length: 30 }, (_, i) =>
    C(i * 900, 100, 101, 99, 100, 0));
  const neutral = E.volumeConfirmation(noVol, { direction: 'sell', entry: 100 });
  assert.equal(neutral.score, 0);
  assert.equal(neutral.available, false);
  assert.equal(neutral.gradeCap, null);
  assert.match(neutral.reasons[0], /not available on this feed/);

  // Expansion + entry at POC + aligned taker delta.
  const good = Array.from({ length: 30 }, (_, i) => ({
    ...C(i * 900, 100, 100.5, 99.5, 100.2, i >= 27 ? 400 : 100),
    takerBuyVolume: (i >= 27 ? 400 : 100) * 0.9,
  }));
  const poc = E.volumeProfile(good.slice(-100)).poc;
  const up = E.volumeConfirmation(good, { direction: 'buy', entry: poc });
  assert.ok(up.score >= 15, `score ${up.score}: ${up.reasons.join(' | ')}`);
  assert.equal(up.gradeCap, null);
  assert.ok(up.breakdown.profile > 0 && up.breakdown.delta > 0);

  // Contracting volume, chasing above value, delta + VWAP against a buy.
  const bad = Array.from({ length: 30 }, (_, i) => {
    const p = 90 + i * 0.7;
    const v = i >= 27 ? 100 : 1000;
    return { ...C(i * 900, p, p + 0.5, p - 0.5, p + 0.3, v),
      takerBuyVolume: v * 0.05 };
  });
  const down = E.volumeConfirmation(bad, { direction: 'buy', entry: 115 });
  assert.ok(down.score <= -12, `score ${down.score}: ${down.reasons.join(' | ')}`);
  assert.equal(down.gradeCap, 'B');
  assert.ok(down.reasons.some((r) => /capped at B/.test(r)));
  // Weight 0 disables grading + cap.
  const off = E.volumeConfirmation(bad,
    { direction: 'buy', entry: 115, weight: 0 });
  assert.equal(off.score, 0);
  assert.equal(off.gradeCap, null);
});

test('scan: volume strongly against caps grade A to B', () => {
  const chains = makeChains(WIN_TAIL);
  chains.mtf = chains.mtf.map((c, i, arr) => ({
    ...c,
    volume: i >= arr.length - 3 ? 10 : 1000,
    takerBuyVolume: (i >= arr.length - 3 ? 10 : 1000) * 0.95,
  }));
  const sig = E.scan({ symbol: 'TEST', ...chains, ltf: chains.ltf.slice(0, 21) });
  assert.equal(sig.grade, 'B');
  assert.equal(sig.volume.gradeCap, 'B');
  assert.ok(sig.reasons.some((r) => /Volume strongly against/.test(r)));
});

// ------------------------------------------------------------ settings
test('settings merge: newer timestamp wins, values sanitized', () => {
  const local = { updatedAt: 100, sevParams: { minRR: 8 },
    chartSettings: { upColor: '#00ff00' }, templates: { mine: {} } };
  const serverNewer = { updatedAt: 200, sevParams: { minRR: 2 },
    chartSettings: { upColor: 'not-a-color', scale: 'log' }, templates: {} };
  const merged = E.mergeSettings(local, serverNewer);
  assert.equal(merged.source, 'server');
  assert.equal(merged.sevParams.minRR, 2);
  assert.equal(merged.chartSettings.upColor,
    E.DEFAULT_CHART_SETTINGS.upColor); // invalid colour -> default
  assert.equal(merged.chartSettings.scale, 'log');
  const localWins = E.mergeSettings(local, { updatedAt: 50, sevParams: { minRR: 1 } });
  assert.equal(localWins.source, 'local');
  assert.equal(localWins.sevParams.minRR, 8);
  assert.deepEqual(Object.keys(localWins.templates), ['mine']);
  const clamped = E.sanitizeSevParams({ minRR: 9999, qmSwingLeft: 0,
    dolMode: 'sideways', gradeFilter: ['C'] });
  assert.equal(clamped.minRR, 100);
  assert.equal(clamped.qmSwingLeft, 1);
  assert.equal(clamped.dolMode, 'farthest');
  assert.deepEqual(clamped.gradeFilter, ['A', 'B']);
});

test('clean chart defaults: overlays/indicators off, old settings migrated once', () => {
  const d = E.sanitizeChartSettings();
  assert.equal(d.sessions, false);
  assert.equal(d.msnr, false);
  assert.equal(d.sevOverlay, false);
  assert.ok(Object.values(d.indicators).every(v => v === false));

  // Settings saved before clean defaults had auto-drawn lines/labels on.
  const migrated = E.sanitizeChartSettings({
    sessions: true, msnr: true, sevOverlay: true,
    indicators: { ema: true, volume: true, profile: true },
  });
  assert.equal(migrated.sessions, false);
  assert.equal(migrated.msnr, false);
  assert.equal(migrated.sevOverlay, false);
  assert.ok(Object.values(migrated.indicators).every(v => v === false));
  assert.equal(migrated.cleanDefaultsVersion, 1);

  // After migration, explicit user opt-ins are preserved.
  const optedIn = E.sanitizeChartSettings({
    cleanDefaultsVersion: 1, sessions: true, msnr: true,
    sevOverlay: true, indicators: { ema: true },
  });
  assert.equal(optedIn.sessions, true);
  assert.equal(optedIn.msnr, true);
  assert.equal(optedIn.sevOverlay, true);
  assert.equal(optedIn.indicators.ema, true);
  assert.equal(optedIn.indicators.volume, false);
});

test('SEV params affect scan: grade filter, DOL mode, MSNR max uses', () => {
  const chains = makeChains(WIN_TAIL);
  const base = { symbol: 'TEST', ...chains, ltf: chains.ltf.slice(0, 21) };
  assert.equal(E.scan(base).grade, 'A');
  const filtered = E.scan({ ...base, params: { gradeFilter: ['B'] } });
  assert.equal(filtered.grade, 'no-trade');
  assert.ok(filtered.reasons.some((r) => /grade filter/.test(r)));
  // DOL nearest vs farthest swing liquidity.
  const lows = [96, 95, 94, 80, 94, 95, 96, 97, 96, 95, 90, 95, 96, 97, 98];
  const htf = lows.map((lo, i) => C(T0 + i * 86400, lo + 1, lo + 2, lo, lo + 1));
  assert.equal(E.findDOL(htf, 'sell', null, 99.4, 'farthest').dol, 80);
  assert.equal(E.findDOL(htf, 'sell', null, 99.4, 'nearest').dol, 90);
  // MSNR maxUses=1: a single wick touch exhausts the level.
  const seqRows = [
    [100, 106, 99, 105], [105, 107, 100, 101],
    [102, 105.5, 101, 103], [103, 104.5, 102, 103.2],
  ];
  const lvl = E.detectMSNRLevels(seq(seqRows), { maxUses: 1 })
    .find((l) => l.type === 'A' && l.price === 105);
  assert.equal(lvl.state, 'exhausted');
});

test('api: Binance taker-buy volume -> delta; Deriv has none', () => {
  const row = [1700000000000, '100', '110', '90', '105', '12.5',
    1700000899999, '1300', 42, '10', '1050', '0'];
  const b = candlesApi.parseBinanceKlines([row]);
  assert.equal(b[0].takerBuyVolume, 10);
  assert.equal(b[0].takerSellVolume, 2.5);
  assert.equal(b[0].delta, 7.5);
  const d = candlesApi.parseDerivCandles(
    { candles: [{ epoch: 1700000000, open: '1', high: '2', low: '0.5', close: '1.5' }] });
  assert.equal(d[0].volume, 0);
  assert.ok(!('takerBuyVolume' in d[0]) && !('delta' in d[0]));
});
