/*
 * SEV Engine — browser + Node port of scanner/sev_radar.py
 * Structure Engulfing Volume (SEV) by Blxkhearted Xvn.
 *
 * Rules mirror the Python scanner: HTF storyline/CRT gate (no storyline =
 * no trade), body-close breakout one TF lower, engulfing zone, QM
 * left-shoulder / SNRC1 entry, DOL target, RR, grade A/B/no-trade.
 * Heuristics are transparent and approximate; QM/SNRC detection from raw
 * candles must be journaled against hand-marked charts. Education only —
 * not financial advice, no outcome is promised or implied.
 *
 * Candle shape: { time, open, high, low, close, volume }
 *   time = epoch seconds (ms and ISO strings are normalised), open time.
 * Pure functions, deterministic, no I/O.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SEVEngine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------- helpers
  function tsec(c) {
    var t = c && c.time;
    if (typeof t === 'number') return t > 1e12 ? t / 1000 : t;
    var p = Date.parse(t);
    return isNaN(p) ? 0 : p / 1000;
  }
  function body(c) { return Math.abs(c.close - c.open); }
  function range(c) { return Math.max(c.high - c.low, 1e-12); }
  function bullish(c) { return c.close > c.open; }
  function bearish(c) { return c.close < c.open; }
  function upperWick(c) { return c.high - Math.max(c.open, c.close); }
  function lowerWick(c) { return Math.min(c.open, c.close) - c.low; }
  function fmt(n) { return Number(n).toFixed(2); }
  function round5(n) { return n == null ? null : Math.round(n * 1e5) / 1e5; }
  function mean(a) { return a.reduce(function (s, x) { return s + x; }, 0) / a.length; }

  function atrValue(candles, period) {
    period = period || 14;
    if (!candles.length) return 0;
    if (candles.length < 2) return range(candles[candles.length - 1]);
    var trs = [];
    for (var i = 1; i < candles.length; i++) {
      var cur = candles[i], prev = candles[i - 1];
      trs.push(Math.max(cur.high - cur.low,
        Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
    }
    return mean(trs.slice(-period));
  }

  function swings(candles, left, right) {
    left = left || 2; right = right || 2;
    var highs = [], lows = [];
    for (var i = left; i < candles.length - right; i++) {
      var c = candles[i], isH = true, isL = true;
      for (var j = i - left; j <= i + right; j++) {
        if (j === i) continue;
        if (candles[j].high > c.high) isH = false;
        if (candles[j].low < c.low) isL = false;
      }
      if (isH) highs.push([i, c.high]);
      if (isL) lows.push([i, c.low]);
    }
    return { highs: highs, lows: lows };
  }

  // ---------------------------------------------------------- indicators
  // All return arrays aligned to input, null where undefined.
  function closes(candles) { return candles.map(function (c) { return c.close; }); }

  function sma(values, period) {
    var out = new Array(values.length).fill(null), sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function ema(values, period) {
    var out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    var k = 2 / (period + 1), prev = mean(values.slice(0, period));
    out[period - 1] = prev;
    for (var i = period; i < values.length; i++) {
      prev = values[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function rsi(candles, period) {
    period = period || 14;
    var v = closes(candles), out = new Array(v.length).fill(null);
    if (v.length <= period) return out;
    var gain = 0, loss = 0, i, d;
    for (i = 1; i <= period; i++) {
      d = v[i] - v[i - 1];
      if (d > 0) gain += d; else loss -= d;
    }
    gain /= period; loss /= period;
    out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    for (i = period + 1; i < v.length; i++) {
      d = v[i] - v[i - 1];
      gain = (gain * (period - 1) + Math.max(d, 0)) / period;
      loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }

  function macd(candles, fast, slow, signalPeriod) {
    fast = fast || 12; slow = slow || 26; signalPeriod = signalPeriod || 9;
    var v = closes(candles), ef = ema(v, fast), es = ema(v, slow);
    var line = v.map(function (_, i) {
      return (ef[i] == null || es[i] == null) ? null : ef[i] - es[i];
    });
    var firstIdx = line.findIndex(function (x) { return x != null; });
    var signal = new Array(v.length).fill(null), hist = new Array(v.length).fill(null);
    if (firstIdx >= 0) {
      var seg = ema(line.slice(firstIdx), signalPeriod);
      for (var i = 0; i < seg.length; i++) {
        if (seg[i] != null) {
          signal[firstIdx + i] = seg[i];
          hist[firstIdx + i] = line[firstIdx + i] - seg[i];
        }
      }
    }
    return { macd: line, signal: signal, histogram: hist };
  }

  function atr(candles, period) {
    period = period || 14;
    var out = new Array(candles.length).fill(null);
    if (candles.length <= period) return out;
    var trs = [null];
    for (var i = 1; i < candles.length; i++) {
      var cur = candles[i], prev = candles[i - 1];
      trs.push(Math.max(cur.high - cur.low,
        Math.abs(cur.high - prev.close), Math.abs(cur.low - prev.close)));
    }
    var prevAtr = mean(trs.slice(1, period + 1));
    out[period] = prevAtr;
    for (i = period + 1; i < candles.length; i++) {
      prevAtr = (prevAtr * (period - 1) + trs[i]) / period;
      out[i] = prevAtr;
    }
    return out;
  }

  // Cumulative VWAP; resets each UTC day when session=true (default).
  function vwap(candles, session) {
    if (session === undefined) session = true;
    var out = new Array(candles.length).fill(null);
    var pv = 0, vol = 0, day = null;
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i], d = Math.floor(tsec(c) / 86400);
      if (session && day !== null && d !== day) { pv = 0; vol = 0; }
      day = d;
      var tp = (c.high + c.low + c.close) / 3, v = c.volume || 0;
      pv += tp * v; vol += v;
      out[i] = vol > 0 ? pv / vol : null;
    }
    return out;
  }

  function bollinger(candles, period, mult) {
    period = period || 20; mult = mult || 2;
    var v = closes(candles), mid = sma(v, period);
    var upper = new Array(v.length).fill(null), lower = new Array(v.length).fill(null);
    for (var i = period - 1; i < v.length; i++) {
      var win = v.slice(i - period + 1, i + 1), m = mid[i];
      var sd = Math.sqrt(mean(win.map(function (x) { return (x - m) * (x - m); })));
      upper[i] = m + mult * sd; lower[i] = m - mult * sd;
    }
    return { upper: upper, middle: mid, lower: lower };
  }



  function wma(values, period) {
    var out = new Array(values.length).fill(null);
    var denom = period * (period + 1) / 2;
    for (var i = period - 1; i < values.length; i++) {
      var sum = 0, ok = true;
      for (var j = 0; j < period; j++) {
        var v = values[i - period + 1 + j];
        if (v == null || !isFinite(v)) { ok = false; break; }
        sum += v * (j + 1);
      }
      if (ok) out[i] = sum / denom;
    }
    return out;
  }
  function hma(candles, period) {
    period = Math.max(2, period || 20);
    var v = closes(candles);
    var half = Math.max(1, Math.round(period / 2));
    var root = Math.max(1, Math.round(Math.sqrt(period)));
    var a = wma(v, half), b = wma(v, period);
    var diff = v.map(function (_, i) {
      return (a[i] == null || b[i] == null) ? null : 2 * a[i] - b[i];
    });
    return wma(diff, root);
  }
  function vwma(candles, period) {
    period = Math.max(2, period || 20);
    var out = new Array(candles.length).fill(null);
    for (var i = period - 1; i < candles.length; i++) {
      var pv = 0, vol = 0;
      for (var j = i - period + 1; j <= i; j++) {
        pv += candles[j].close * (candles[j].volume || 0);
        vol += candles[j].volume || 0;
      }
      out[i] = vol > 0 ? pv / vol : null; // no volume -> unavailable, not faked
    }
    return out;
  }
  function stochastic(candles, period, smoothK, smoothD) {
    period = period || 14; smoothK = smoothK || 3; smoothD = smoothD || 3;
    var raw = new Array(candles.length).fill(null);
    for (var i = period - 1; i < candles.length; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - period + 1; j <= i; j++) {
        hi = Math.max(hi, candles[j].high); lo = Math.min(lo, candles[j].low);
      }
      raw[i] = hi > lo ? (candles[i].close - lo) / (hi - lo) * 100 : 50;
    }
    var k = sma(raw.map(function (x) { return x == null ? 0 : x; }), smoothK);
    // sma() over zero-filled prefix would leak; null out warm-up properly.
    for (i = 0; i < Math.min(candles.length, period + smoothK - 2); i++) k[i] = null;
    var d = sma(k.map(function (x) { return x == null ? 0 : x; }), smoothD);
    for (i = 0; i < Math.min(candles.length, period + smoothK + smoothD - 3); i++) d[i] = null;
    return { k: k, d: d };
  }
  function cci(candles, period) {
    period = period || 20;
    var tp = candles.map(function (c) { return (c.high + c.low + c.close) / 3; });
    var ma = sma(tp, period), out = new Array(candles.length).fill(null);
    for (var i = period - 1; i < candles.length; i++) {
      var dev = 0;
      for (var j = i - period + 1; j <= i; j++) dev += Math.abs(tp[j] - ma[i]);
      dev /= period;
      out[i] = dev > 0 ? (tp[i] - ma[i]) / (0.015 * dev) : 0;
    }
    return out;
  }
  function williamsR(candles, period) {
    period = period || 14;
    var out = new Array(candles.length).fill(null);
    for (var i = period - 1; i < candles.length; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - period + 1; j <= i; j++) {
        hi = Math.max(hi, candles[j].high); lo = Math.min(lo, candles[j].low);
      }
      out[i] = hi > lo ? (hi - candles[i].close) / (hi - lo) * -100 : -50;
    }
    return out;
  }
  function obv(candles) {
    var out = new Array(candles.length).fill(null), run = 0, any = false;
    for (var i = 0; i < candles.length; i++) {
      var v = candles[i].volume || 0;
      if (v > 0) any = true;
      if (i > 0) {
        if (candles[i].close > candles[i - 1].close) run += v;
        else if (candles[i].close < candles[i - 1].close) run -= v;
      }
      out[i] = any ? run : null;
    }
    return { available: any, values: out };
  }
  function mfi(candles, period) {
    period = period || 14;
    var out = new Array(candles.length).fill(null);
    var tp = candles.map(function (c) { return (c.high + c.low + c.close) / 3; });
    for (var i = period; i < candles.length; i++) {
      var pos = 0, neg = 0;
      for (var j = i - period + 1; j <= i; j++) {
        var flow = tp[j] * (candles[j].volume || 0);
        if (tp[j] > tp[j - 1]) pos += flow;
        else if (tp[j] < tp[j - 1]) neg += flow;
      }
      out[i] = (pos + neg) > 0 ? (neg === 0 ? 100 : 100 - 100 / (1 + pos / neg)) : null;
    }
    return out;
  }
  function donchian(candles, period) {
    period = period || 20;
    var upper = new Array(candles.length).fill(null);
    var lower = new Array(candles.length).fill(null);
    var middle = new Array(candles.length).fill(null);
    for (var i = period - 1; i < candles.length; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - period + 1; j <= i; j++) {
        hi = Math.max(hi, candles[j].high); lo = Math.min(lo, candles[j].low);
      }
      upper[i] = hi; lower[i] = lo; middle[i] = (hi + lo) / 2;
    }
    return { upper: upper, lower: lower, middle: middle };
  }
  function keltner(candles, period, mult) {
    period = period || 20; mult = mult || 2;
    var mid = ema(closes(candles), period), a = atr(candles, period);
    var upper = new Array(candles.length).fill(null);
    var lower = new Array(candles.length).fill(null);
    for (var i = 0; i < candles.length; i++) {
      if (mid[i] != null && a[i] != null) {
        upper[i] = mid[i] + mult * a[i]; lower[i] = mid[i] - mult * a[i];
      }
    }
    return { upper: upper, middle: mid, lower: lower };
  }
  function supertrend(candles, period, mult) {
    period = period || 10; mult = mult || 3;
    var a = atr(candles, period);
    var out = new Array(candles.length).fill(null);
    var dir = new Array(candles.length).fill(null);
    var finalUpper = null, finalLower = null, trend = 1;
    for (var i = 0; i < candles.length; i++) {
      if (a[i] == null) continue;
      var mid = (candles[i].high + candles[i].low) / 2;
      var basicUpper = mid + mult * a[i], basicLower = mid - mult * a[i];
      if (finalUpper == null) { finalUpper = basicUpper; finalLower = basicLower; }
      else {
        finalUpper = (basicUpper < finalUpper || candles[i - 1].close > finalUpper)
          ? basicUpper : finalUpper;
        finalLower = (basicLower > finalLower || candles[i - 1].close < finalLower)
          ? basicLower : finalLower;
      }
      if (trend === 1 && candles[i].close < finalLower) trend = -1;
      else if (trend === -1 && candles[i].close > finalUpper) trend = 1;
      dir[i] = trend;
      out[i] = trend === 1 ? finalLower : finalUpper;
    }
    return { values: out, direction: dir };
  }
  function ichimoku(candles) {
    function mid(period, shift) {
      var out = new Array(candles.length).fill(null);
      for (var i = period - 1; i < candles.length; i++) {
        var hi = -Infinity, lo = Infinity;
        for (var j = i - period + 1; j <= i; j++) {
          hi = Math.max(hi, candles[j].high); lo = Math.min(lo, candles[j].low);
        }
        var at = i + (shift || 0);
        if (at < candles.length) out[at] = (hi + lo) / 2;
      }
      return out;
    }
    var tenkan = mid(9, 0), kijun = mid(26, 0);
    var senkouA = new Array(candles.length).fill(null);
    for (var i = 0; i < candles.length; i++) {
      var src = i - 26;
      if (src >= 0 && tenkan[src] != null && kijun[src] != null) {
        senkouA[i] = (tenkan[src] + kijun[src]) / 2;
      }
    }
    return { tenkan: tenkan, kijun: kijun, senkouA: senkouA,
      senkouB: mid(52, 26), chikou: mid(1, -26) };
  }
  function pivotPoints(candles) {
    // Classic pivots from the previous UTC day, projected onto today.
    var byDay = {};
    candles.forEach(function (c) {
      var d = Math.floor(tsec(c) / 86400);
      if (!byDay[d]) byDay[d] = { high: c.high, low: c.low, close: c.close };
      else {
        byDay[d].high = Math.max(byDay[d].high, c.high);
        byDay[d].low = Math.min(byDay[d].low, c.low);
        byDay[d].close = c.close;
      }
    });
    var names = ['p', 'r1', 'r2', 'r3', 's1', 's2', 's3'];
    var out = {};
    names.forEach(function (n) { out[n] = new Array(candles.length).fill(null); });
    candles.forEach(function (c, i) {
      var prev = byDay[Math.floor(tsec(c) / 86400) - 1];
      if (!prev) return;
      var p = (prev.high + prev.low + prev.close) / 3;
      var range = prev.high - prev.low;
      out.p[i] = p;
      out.r1[i] = 2 * p - prev.low; out.s1[i] = 2 * p - prev.high;
      out.r2[i] = p + range; out.s2[i] = p - range;
      out.r3[i] = prev.high + 2 * (p - prev.low);
      out.s3[i] = prev.low - 2 * (prev.high - p);
    });
    return out;
  }
  function heikinAshi(candles) {
    var out = [], prev = null;
    candles.forEach(function (c) {
      var close = (c.open + c.high + c.low + c.close) / 4;
      var open = prev ? (prev.open + prev.close) / 2 : (c.open + c.close) / 2;
      var ha = { time: tsec(c), open: open, close: close,
        high: Math.max(c.high, open, close),
        low: Math.min(c.low, open, close), volume: c.volume || 0 };
      if (c.takerBuyVolume != null) ha.takerBuyVolume = c.takerBuyVolume;
      out.push(ha); prev = ha;
    });
    return out;
  }

  // Anchored VWAP: cumulative from anchorIndex (null before anchor).
  // Needs real volume; zero-volume bars contribute nothing.
  function anchoredVwap(candles, anchorIndex) {
    var out = new Array(candles.length).fill(null);
    var start = Math.max(0, Math.min(candles.length - 1, anchorIndex | 0));
    var pv = 0, vol = 0;
    for (var i = start; i < candles.length; i++) {
      var c = candles[i], tp = (c.high + c.low + c.close) / 3, v = c.volume || 0;
      pv += tp * v; vol += v;
      out[i] = vol > 0 ? pv / vol : null;
    }
    return out;
  }
  function sessionVwap(candles) { return vwap(candles, true); }

  // Real order-flow delta ONLY where the feed reports taker-buy volume
  // (Binance klines row[9]). delta = takerBuy - takerSell
  // = 2*takerBuy - volume. No taker data -> available:false, never
  // inferred from candle colour.
  function candleDelta(c) {
    if (!c || c.takerBuyVolume == null || !isFinite(c.takerBuyVolume) ||
        !(c.volume > 0)) return null;
    return 2 * c.takerBuyVolume - c.volume;
  }
  function deltaSeries(candles) {
    var delta = candles.map(candleDelta);
    var available = delta.some(function (d) { return d != null; });
    var cumulative = new Array(candles.length).fill(null), run = 0;
    for (var i = 0; i < candles.length; i++) {
      if (delta[i] != null) { run += delta[i]; cumulative[i] = run; }
    }
    return { available: available, delta: delta, cumulative: cumulative };
  }
  function hasVolume(candles) {
    return candles.filter(function (c) { return (c.volume || 0) > 0; }).length >= 10;
  }

  /*
   * Volume Profile over the given candles. Each candle's volume is
   * spread across the price bins its [low,high] range overlaps,
   * proportional to overlap (a zero-range candle puts all volume in
   * its bin). POC = highest-volume bin centre. Value area expands
   * from POC toward the heavier neighbour until >= valueArea (70%)
   * of total volume is covered; VAH/VAL are its edges. HVN/LVN are
   * interior local maxima/minima vs the mean bin volume.
   */
  function volumeProfile(candles, opts) {
    opts = opts || {};
    var binCount = Math.max(4, Math.min(200, opts.bins || 24));
    var vaFrac = opts.valueArea || 0.7;
    var usable = candles.filter(function (c) { return (c.volume || 0) > 0; });
    if (usable.length < 3) {
      return { available: false, bins: [], poc: null, vah: null, val: null,
               totalVolume: 0, hvn: [], lvn: [],
               reason: 'volume/delta not available on this feed' };
    }
    var lo = Math.min.apply(null, usable.map(function (c) { return c.low; }));
    var hi = Math.max.apply(null, usable.map(function (c) { return c.high; }));
    if (!(hi > lo)) hi = lo + Math.max(Math.abs(lo) * 0.001, 1e-9);
    var step = (hi - lo) / binCount, bins = [];
    for (var b = 0; b < binCount; b++) {
      bins.push({ priceLow: lo + b * step, priceHigh: lo + (b + 1) * step,
                  price: lo + (b + 0.5) * step, volume: 0 });
    }
    usable.forEach(function (c) {
      var span = c.high - c.low;
      if (!(span > 0)) {
        var idx = Math.min(binCount - 1, Math.max(0,
          Math.floor((c.close - lo) / step)));
        bins[idx].volume += c.volume;
        return;
      }
      for (var i = 0; i < binCount; i++) {
        var overlap = Math.min(c.high, bins[i].priceHigh) -
                      Math.max(c.low, bins[i].priceLow);
        if (overlap > 0) bins[i].volume += c.volume * overlap / span;
      }
    });
    var total = bins.reduce(function (s2, x) { return s2 + x.volume; }, 0);
    var pocIdx = 0;
    bins.forEach(function (x, i) { if (x.volume > bins[pocIdx].volume) pocIdx = i; });
    var vaLo = pocIdx, vaHi = pocIdx, covered = bins[pocIdx].volume;
    while (covered < total * vaFrac && (vaLo > 0 || vaHi < binCount - 1)) {
      var below = vaLo > 0 ? bins[vaLo - 1].volume : -1;
      var above = vaHi < binCount - 1 ? bins[vaHi + 1].volume : -1;
      if (above >= below) { vaHi++; covered += bins[vaHi].volume; }
      else { vaLo--; covered += bins[vaLo].volume; }
    }
    var meanBin = total / binCount, hvn = [], lvn = [];
    for (var j = 1; j < binCount - 1; j++) {
      if (bins[j].volume >= meanBin * 1.5 &&
          bins[j].volume >= bins[j - 1].volume &&
          bins[j].volume >= bins[j + 1].volume) {
        hvn.push({ price: round5(bins[j].price), volume: bins[j].volume });
      }
      if (bins[j].volume <= meanBin * 0.5 &&
          bins[j].volume <= bins[j - 1].volume &&
          bins[j].volume <= bins[j + 1].volume) {
        lvn.push({ price: round5(bins[j].price), volume: bins[j].volume });
      }
    }
    return {
      available: true, bins: bins, totalVolume: total,
      poc: round5(bins[pocIdx].price),
      vah: round5(bins[vaHi].priceHigh), val: round5(bins[vaLo].priceLow),
      valueAreaVolume: covered, hvn: hvn, lvn: lvn,
    };
  }

  // Measure tool math. a/b: {time (epoch s), price, index?}.
  function measure(a, b, tfSeconds) {
    var priceDiff = b.price - a.price;
    var seconds = Math.abs(b.time - a.time);
    var bars = (a.index != null && b.index != null)
      ? Math.abs(b.index - a.index)
      : (tfSeconds ? Math.round(seconds / tfSeconds) : null);
    return {
      priceDiff: priceDiff,
      pct: a.price ? priceDiff / Math.abs(a.price) * 100 : null,
      bars: bars, seconds: seconds,
      direction: priceDiff > 0 ? 'up' : priceDiff < 0 ? 'down' : 'flat',
    };
  }

  // Undo/redo stack of JSON-cloneable snapshots (drawings).
  function createHistory(limit) {
    limit = limit || 60;
    var past = [], future = [], present = null;
    function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
    return {
      init: function (state) { past = []; future = []; present = clone(state); },
      push: function (state) {
        if (present != null) past.push(present);
        if (past.length > limit) past.shift();
        present = clone(state); future = [];
      },
      undo: function () {
        if (!past.length) return null;
        future.push(present); present = past.pop();
        return clone(present);
      },
      redo: function () {
        if (!future.length) return null;
        past.push(present); present = future.pop();
        return clone(present);
      },
      canUndo: function () { return past.length > 0; },
      canRedo: function () { return future.length > 0; },
    };
  }

  // Magnet snapping: nearest OHLC of the candle at idxFloat, if within
  // threshold (price units); otherwise the raw price.
  function snapToOHLC(candles, idxFloat, price, threshold) {
    var idx = Math.round(idxFloat);
    var c = candles[idx];
    if (!c) return { price: price, snapped: null, index: idx };
    var best = null, bestD = Infinity;
    [['open', c.open], ['high', c.high], ['low', c.low], ['close', c.close]]
      .forEach(function (row) {
        var d = Math.abs(row[1] - price);
        if (d < bestD) { bestD = d; best = row; }
      });
    if (best && bestD <= threshold) {
      return { price: best[1], snapped: best[0], index: idx };
    }
    return { price: price, snapped: null, index: idx };
  }

  function alertCrossed(prevPrice, price, level) {
    if (prevPrice == null || price == null || level == null) return false;
    return (prevPrice < level && price >= level) ||
           (prevPrice > level && price <= level);
  }

  // UTC session windows (standard FX approximations, no DST shifts).
  var SESSIONS = [
    { id: 'asia', label: 'Asia', startUtc: 0, endUtc: 9 },
    { id: 'london', label: 'London', startUtc: 8, endUtc: 17 },
    { id: 'ny', label: 'New York', startUtc: 13, endUtc: 22 },
  ];
  function sessionsAt(epochSeconds) {
    var hour = new Date(epochSeconds * 1000).getUTCHours();
    return SESSIONS.filter(function (s) {
      return hour >= s.startUtc && hour < s.endUtc;
    }).map(function (s) { return s.id; });
  }


  // ------------------------------------------------- settings (per user)
  var DEFAULT_SEV_PARAMS = {
    minRR: 3, gradeFilter: ['A', 'B'],
    storylineLookback: 30, crtLookback: 20, engulfingLookback: 40,
    qmSwingLeft: 2, qmSwingRight: 2,
    msnrToleranceMult: 0.1, msnrMaxUses: 2,
    dolMode: 'farthest', volumeWeight: 1,
    expiryBars: 96, feesBps: 0, slippageBps: 0, spreadBps: 0,
  };
  var DEFAULT_CHART_SETTINGS = {
    upColor: '#35d99a', downColor: '#ff3b57',
    wickUpColor: '#35d99a', wickDownColor: '#ff3b57',
    borderUpColor: '#35d99a', borderDownColor: '#ff3b57',
    showBorders: true, showWicks: true, hollowCandles: false,
    background: '#101216', gridColor: '#1c212b', textColor: '#9aa3b2',
    gridVisible: true, gridStyle: 'solid', vertGrid: true, horzGrid: true,
    crosshairColor: '#9598a1', crosshairStyle: 'dashed',
    lastPriceLine: true, lastPriceLabel: true, showOhlc: true,
    watermark: true, axisFontSize: 11, invertScale: false,
    percentScale: false, countdown: false,
    lineWidth: 1.4, candleWidth: 0.65,
    timezone: 'UTC', scale: 'linear',
    sessions: false, msnr: false, sevOverlay: false,
    providerFilter: 'all', chartType: 'candles', compareSymbol: '', compareSource: '',
    magnet: true, syncCrosshair: true, stayInDrawing: false, layout: 1,
    cleanDefaultsVersion: 1,
    sessionColors: { asia: '#5aa7ff', london: '#e8b64c', ny: '#b78bff' },
    sessionOpacity: 0.07,
    profileMode: 'visible', profileBars: 100, profileBins: 24,
    // Clean chart by default: every auto-drawn overlay/indicator is
    // opt-in. Users draw their own levels, or explicitly enable these.
    indicators: {
      sma: false, ema: false, vwap: false, avwap: false, bb: false,
      volume: false, profile: false, delta: false, rsi: false,
      macd: false, atr: false, hma: false, vwma: false, stochastic: false,
      cci: false, williams: false, obv: false, mfi: false, donchian: false,
      keltner: false, supertrend: false, ichimoku: false, pivots: false,
    },
    indicatorParams: {
      sma: 50, ema: 21, bb: 20, bbMult: 2, volMa: 20, rsi: 14,
      macdFast: 12, macdSlow: 26, macdSignal: 9, atr: 14,
      hma: 20, vwma: 20, stochastic: 14, cci: 20, williams: 14,
      mfi: 14, donchian: 20, keltner: 20, keltnerMult: 2,
      supertrend: 10, supertrendMult: 3,
    },
    indicatorColors: {
      sma: '#e8b64c', ema: '#5aa7ff', vwap: '#b78bff', avwap: '#ff9f43',
      bb: '#5aa7ff', volume: '#9aa3b2', rsi: '#e8b64c',
      macd: '#5aa7ff', atr: '#b78bff', delta: '#35d99a',
      hma: '#ff9f43', vwma: '#35d99a', stochastic: '#5aa7ff',
      cci: '#e8b64c', williams: '#b78bff', obv: '#35d99a', mfi: '#ff9f43',
      donchian: '#5aa7ff', keltner: '#b78bff', supertrend: '#35d99a',
      ichimoku: '#e8b64c', pivots: '#9aa3b2',
    },
    watchlist: [], alerts: [],
  };
  var DEFAULT_ALERT_SETTINGS = {
    sound: true, notification: true, repeat: false, pollSeconds: 30,
  };
  function clampNum(v, lo, hi, dflt) {
    var n = Number(v);
    return isFinite(n) ? Math.max(lo, Math.min(hi, n)) : dflt;
  }
  function cleanColor(v, dflt) {
    if (typeof v !== 'string' || v.length > 180) return dflt;
    if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v)) return v;
    if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)$/.test(v)) return v;
    if (/^linear-gradient\(\s*\d{1,3}deg(?:\s*,\s*(?:#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))(?:\s+\d{1,3}%)?){2,6}\s*\)$/.test(v)) return v;
    return dflt;
  }
  function sanitizeSevParams(input) {
    var p = Object.assign({}, DEFAULT_SEV_PARAMS, input || {});
    p.minRR = clampNum(p.minRR, 0.5, 100, 3);
    p.gradeFilter = Array.isArray(p.gradeFilter)
      ? p.gradeFilter.filter(function (g) { return g === 'A' || g === 'B'; })
      : ['A', 'B'];
    if (!p.gradeFilter.length) p.gradeFilter = ['A', 'B'];
    p.storylineLookback = Math.round(clampNum(p.storylineLookback, 5, 200, 30));
    p.crtLookback = Math.round(clampNum(p.crtLookback, 5, 200, 20));
    p.engulfingLookback = Math.round(clampNum(p.engulfingLookback, 2, 200, 40));
    p.qmSwingLeft = Math.round(clampNum(p.qmSwingLeft, 1, 10, 2));
    p.qmSwingRight = Math.round(clampNum(p.qmSwingRight, 1, 10, 2));
    p.msnrToleranceMult = clampNum(p.msnrToleranceMult, 0, 2, 0.1);
    p.msnrMaxUses = Math.round(clampNum(p.msnrMaxUses, 1, 5, 2));
    p.dolMode = p.dolMode === 'nearest' ? 'nearest' : 'farthest';
    p.volumeWeight = clampNum(p.volumeWeight, 0, 3, 1);
    p.expiryBars = Math.round(clampNum(p.expiryBars, 1, 2000, 96));
    p.feesBps = clampNum(p.feesBps, 0, 1000, 0);
    p.slippageBps = clampNum(p.slippageBps, 0, 1000, 0);
    p.spreadBps = clampNum(p.spreadBps, 0, 1000, 0);
    return p;
  }
  function sanitizeChartSettings(input) {
    var d = DEFAULT_CHART_SETTINGS, c = Object.assign({}, d, input || {});
    ['upColor', 'downColor', 'wickUpColor', 'wickDownColor', 'borderUpColor',
     'borderDownColor', 'background', 'gridColor', 'textColor',
     'crosshairColor'].forEach(function (k) {
      c[k] = cleanColor(c[k], d[k]);
    });
    c.lineWidth = clampNum(c.lineWidth, 0.5, 5, d.lineWidth);
    c.candleWidth = clampNum(c.candleWidth, 0.2, 1, d.candleWidth);
    c.timezone = (typeof c.timezone === 'string' && c.timezone.length <= 64)
      ? c.timezone : 'UTC';
    c.scale = c.scale === 'log' ? 'log' : 'linear';
    ['showBorders','showWicks','hollowCandles','gridVisible','vertGrid',
     'horzGrid','lastPriceLine','lastPriceLabel','showOhlc','watermark',
     'invertScale','percentScale','countdown'].forEach(function (k) {
      c[k] = c[k] == null ? d[k] : !!c[k];
    });
    c.gridStyle = ['solid','dashed','dotted'].indexOf(c.gridStyle) >= 0 ? c.gridStyle : 'solid';
    c.crosshairStyle = ['solid','dashed','dotted'].indexOf(c.crosshairStyle) >= 0 ? c.crosshairStyle : 'dashed';
    c.axisFontSize = clampNum(c.axisFontSize, 9, 18, d.axisFontSize);
    c.sessions = !!c.sessions; c.msnr = !!c.msnr;
    c.stayInDrawing = !!c.stayInDrawing;
    c.sevOverlay = !!c.sevOverlay; c.magnet = !!c.magnet;
    c.syncCrosshair = !!c.syncCrosshair;
    c.layout = [1, 2, 4].indexOf(c.layout) >= 0 ? c.layout : 1;
    c.providerFilter = ['all','deriv','binance','coinbase','kraken','okx','kucoin','gate','mexc','bitstamp','bybit','stooq','oanda','saxo','forexcom','pepperstone'].indexOf(c.providerFilter) >= 0 ? c.providerFilter : 'all';
    c.chartType = ['candles','heikin','bars','line','area'].indexOf(c.chartType) >= 0 ? c.chartType : 'candles';
    c.compareSymbol = typeof c.compareSymbol === 'string' ? c.compareSymbol.slice(0, 40) : '';
    c.compareSource = typeof c.compareSource === 'string' ? c.compareSource.slice(0, 30) : '';
    c.sessionColors = Object.assign({}, d.sessionColors, c.sessionColors || {});
    ['asia', 'london', 'ny'].forEach(function (k) {
      c.sessionColors[k] = cleanColor(c.sessionColors[k], d.sessionColors[k]);
    });
    c.sessionOpacity = clampNum(c.sessionOpacity, 0, 0.4, d.sessionOpacity);
    c.profileMode = ['visible', 'fixed', 'selected'].indexOf(c.profileMode) >= 0
      ? c.profileMode : 'visible';
    c.profileBars = Math.round(clampNum(c.profileBars, 10, 1000, 100));
    c.profileBins = Math.round(clampNum(c.profileBins, 6, 80, 24));
    c.indicatorColors = Object.assign({}, d.indicatorColors,
      c.indicatorColors || {});
    Object.keys(d.indicatorColors).forEach(function (k) {
      c.indicatorColors[k] = cleanColor(c.indicatorColors[k],
        d.indicatorColors[k]);
    });
    c.indicators = Object.assign({}, d.indicators, c.indicators || {});
    Object.keys(d.indicators).forEach(function (k) {
      c.indicators[k] = !!c.indicators[k];
    });
    c.indicatorParams = Object.assign({}, d.indicatorParams,
      c.indicatorParams || {});
    Object.keys(d.indicatorParams).forEach(function (k) {
      c.indicatorParams[k] = clampNum(c.indicatorParams[k], 0.1, 1000,
        d.indicatorParams[k]);
    });
    // One-time migration for settings saved before the clean-chart
    // default: old bundles had sessions/MSNR/EMA/volume switched on for
    // the user. Turn every auto-drawn label/line off once; after that,
    // whatever the user explicitly enables is preserved.
    if (!(Number(input && input.cleanDefaultsVersion) >= 1)) {
      c.sessions = false; c.msnr = false; c.sevOverlay = false;
      Object.keys(c.indicators).forEach(function (k) {
        c.indicators[k] = false;
      });
    }
    c.cleanDefaultsVersion = 1;
    c.watchlist = Array.isArray(c.watchlist) ? c.watchlist.slice(0, 50) : [];
    c.alerts = Array.isArray(c.alerts) ? c.alerts.slice(0, 100) : [];
    return c;
  }
  function sanitizeAlertSettings(input) {
    var a = Object.assign({}, DEFAULT_ALERT_SETTINGS, input || {});
    a.sound = !!a.sound; a.notification = !!a.notification;
    a.repeat = !!a.repeat;
    a.pollSeconds = Math.round(clampNum(a.pollSeconds, 10, 600, 30));
    return a;
  }
  /*
   * Merge local vs server settings bundles
   * {updatedAt, chartSettings, sevParams, templates, alertSettings}.
   * Server wins only when its timestamp is strictly newer; otherwise
   * local wins (and should be pushed). Winner is sanitized over
   * defaults so old/partial bundles stay valid.
   */
  function mergeSettings(local, server) {
    local = local || {}; server = server || {};
    var serverWins = (server.updatedAt || 0) > (local.updatedAt || 0) &&
      !!(server.chartSettings || server.sevParams || server.templates);
    var win = serverWins ? server : local;
    return {
      source: serverWins ? 'server' : 'local',
      updatedAt: win.updatedAt || 0,
      chartSettings: sanitizeChartSettings(win.chartSettings),
      sevParams: sanitizeSevParams(win.sevParams),
      templates: (win.templates && typeof win.templates === 'object' &&
        !Array.isArray(win.templates)) ? win.templates : {},
      alertSettings: sanitizeAlertSettings(win.alertSettings),
    };
  }

  // ------------------------------------------------------- SEV detectors
  function detectCRT(htf, lookback) {
    lookback = lookback || 20;
    if (htf.length < 6) return { direction: null, reasons: [], range: null };
    var window = htf.length > lookback ? htf.slice(-lookback - 1, -1) : htf.slice(0, -1);
    var rangeHigh = Math.max.apply(null, window.map(function (c) { return c.high; }));
    var rangeLow = Math.min.apply(null, window.map(function (c) { return c.low; }));
    var last = htf[htf.length - 1];
    if (last.high > rangeHigh && last.close < rangeHigh && bearish(last)) {
      return { direction: 'sell', range: [rangeLow, rangeHigh], reasons: [
        'CRT: swept range high ' + fmt(rangeHigh) + ', closed back inside at ' +
        fmt(last.close) + ' (rejection wick ' + fmt(upperWick(last)) + ')'] };
    }
    if (last.low < rangeLow && last.close > rangeLow && bullish(last)) {
      return { direction: 'buy', range: [rangeLow, rangeHigh], reasons: [
        'CRT: swept range low ' + fmt(rangeLow) + ', closed back inside at ' +
        fmt(last.close) + ' (rejection wick ' + fmt(lowerWick(last)) + ')'] };
    }
    return { direction: null, reasons: [], range: [rangeLow, rangeHigh] };
  }

  function detectStoryline(htf, lookback) {
    lookback = lookback || 30;
    if (htf.length < 8) return { direction: null, reasons: [], keyLevel: null };
    var window = htf.length > lookback ? htf.slice(-lookback - 1, -1) : htf.slice(0, -1);
    var keyHigh = Math.max.apply(null, window.map(function (c) { return c.high; }));
    var keyLow = Math.min.apply(null, window.map(function (c) { return c.low; }));
    var last = htf[htf.length - 1], prev = htf[htf.length - 2];
    if (last.high >= keyHigh * 0.999 && bearish(last) &&
        upperWick(last) > body(last) * 0.5 && body(last) >= range(last) * 0.25) {
      return { direction: 'sell', keyLevel: keyHigh, reasons: [
        'Storyline: HTF rejection at key level ' + fmt(keyHigh) +
        ', bearish close ' + fmt(last.close)] };
    }
    if (last.low <= keyLow * 1.001 && bullish(last) &&
        lowerWick(last) > body(last) * 0.5 && body(last) >= range(last) * 0.25) {
      return { direction: 'buy', keyLevel: keyLow, reasons: [
        'Storyline: HTF rejection at key level ' + fmt(keyLow) +
        ', bullish close ' + fmt(last.close)] };
    }
    if (prev.close < keyHigh && last.close > keyHigh && bullish(last)) {
      return { direction: 'buy', keyLevel: keyHigh, reasons: [
        'Storyline: tapped and closed above key level ' + fmt(keyHigh)] };
    }
    if (prev.close > keyLow && last.close < keyLow && bearish(last)) {
      return { direction: 'sell', keyLevel: keyLow, reasons: [
        'Storyline: tapped and closed below key level ' + fmt(keyLow)] };
    }
    return { direction: null, reasons: [], keyLevel: null };
  }

  function detectBreakout(ltf, direction, lookback, search) {
    lookback = lookback || 15; search = search || 6;
    if (ltf.length < 6) return { confirmed: false, reasons: [], level: null };
    for (var i = ltf.length - 1; i > Math.max(5, ltf.length - 1 - search); i--) {
      var window = ltf.slice(Math.max(0, i - lookback), i).slice(-8);
      var cur = ltf[i], ago = ltf.length - 1 - i;
      var suffix = ago === 0 ? '' : ' (' + ago + ' bars ago)';
      if (direction === 'sell') {
        var levelS = Math.min.apply(null, window.map(function (c) { return c.low; }));
        if (cur.close < levelS && bearish(cur)) {
          return { confirmed: true, level: levelS, reasons: [
            'Breakout: body close ' + fmt(cur.close) + ' below structure ' +
            fmt(levelS) + ' (external body breakout, wicks ignored)' + suffix] };
        }
      }
      if (direction === 'buy') {
        var levelB = Math.max.apply(null, window.map(function (c) { return c.high; }));
        if (cur.close > levelB && bullish(cur)) {
          return { confirmed: true, level: levelB, reasons: [
            'Breakout: body close ' + fmt(cur.close) + ' above structure ' +
            fmt(levelB) + ' (external body breakout, wicks ignored)' + suffix] };
        }
      }
    }
    return { confirmed: false, reasons: [], level: null };
  }

  function detectEngulfing(candles, direction, lookback) {
    lookback = lookback || 40;
    for (var i = candles.length - 1; i > Math.max(0, candles.length - 1 - lookback); i--) {
      var prev = candles[i - 1], cur = candles[i], kind = null;
      if (direction === 'sell' && bearish(cur) && bullish(prev) &&
          cur.open >= prev.close && cur.close <= prev.open) {
        kind = cur.high >= prev.high ? 'Engulfing' : 'OC engulfing';
      } else if (direction === 'buy' && bullish(cur) && bearish(prev) &&
          cur.open <= prev.close && cur.close >= prev.open) {
        kind = cur.low <= prev.low ? 'Engulfing' : 'OC engulfing';
      }
      if (kind) {
        var zone = [round5(Math.min(prev.open, prev.close)),
                    round5(Math.max(prev.open, prev.close))];
        return { zone: zone, reasons: [kind + ' zone ' + fmt(zone[0]) + '–' +
          fmt(zone[1]) + ' after breakout (institutional zone, expect return)'] };
      }
    }
    return { zone: null, reasons: [] };
  }

  function detectQM(ltf, direction, left, right) {
    var sw = swings(ltf, left || 2, right || 2), highs = sw.highs, lows = sw.lows;
    if (direction === 'sell' && highs.length >= 2 && lows.length >= 1) {
      var h1 = highs[highs.length - 2], h2 = highs[highs.length - 1];
      var priorLows = lows.filter(function (p) { return p[0] < h2[0]; })
                          .map(function (p) { return p[1]; });
      var later = ltf.slice(h2[0] + 1).map(function (c) { return c.low; });
      var priorLow = priorLows.length ? Math.min.apply(null, priorLows) : null;
      var laterLow = later.length ? Math.min.apply(null, later) : null;
      if (h2[1] > h1[1] && priorLow != null && laterLow != null && laterLow < priorLow) {
        return { entry: h1[1], stopLoss: h2[1], reasons: [
          'QM (sell): HH ' + fmt(h2[1]) + ' then LL ' + fmt(laterLow) +
          ', left-shoulder (apex) limit ' + fmt(h1[1]) + ', SL beyond wick ' + fmt(h2[1])] };
      }
    }
    if (direction === 'buy' && lows.length >= 2 && highs.length >= 1) {
      var l1 = lows[lows.length - 2], l2 = lows[lows.length - 1];
      var priorHighs = highs.filter(function (p) { return p[0] < l2[0]; })
                            .map(function (p) { return p[1]; });
      var laterH = ltf.slice(l2[0] + 1).map(function (c) { return c.high; });
      var priorHigh = priorHighs.length ? Math.max.apply(null, priorHighs) : null;
      var laterHigh = laterH.length ? Math.max.apply(null, laterH) : null;
      if (l2[1] < l1[1] && priorHigh != null && laterHigh != null && laterHigh > priorHigh) {
        return { entry: l1[1], stopLoss: l2[1], reasons: [
          'QM (buy): LL ' + fmt(l2[1]) + ' then HH, left-shoulder entry ' +
          fmt(l1[1]) + ', SL beyond wick ' + fmt(l2[1])] };
      }
    }
    return { entry: null, stopLoss: null, reasons: [] };
  }

  function detectSNRC1(ltf, direction, breakoutLevel) {
    if (breakoutLevel == null || ltf.length < 4) {
      return { entry: null, stopLoss: null, reasons: [] };
    }
    var a = atrValue(ltf) || range(ltf[ltf.length - 1]);
    var buffer = Math.max(a * 0.15, Math.abs(breakoutLevel) * 0.0002);
    var sl;
    if (direction === 'sell') {
      sl = breakoutLevel + buffer +
        Math.max.apply(null, ltf.slice(-5).map(upperWick));
      return { entry: breakoutLevel, stopLoss: sl, reasons: [
        'SNRC1 (sell): limit on return to broken level ' + fmt(breakoutLevel) +
        ', SL beyond wick ' + fmt(sl)] };
    }
    sl = breakoutLevel - buffer -
      Math.max.apply(null, ltf.slice(-5).map(lowerWick));
    return { entry: breakoutLevel, stopLoss: sl, reasons: [
      'SNRC1 (buy): limit on return to broken level ' + fmt(breakoutLevel) +
      ', SL beyond wick ' + fmt(sl)] };
  }

  function findDOL(htf, direction, crtRange, entry, dolMode) {
    // DOL must sit on the profit side of entry: sell TP below entry,
    // buy TP above entry. A CRT-range opposite side on the wrong side
    // of entry is rejected and swing liquidity is tried instead; if no
    // correct-side pool exists there is no DOL and no trade.
    function correctSide(dol) {
      if (dol == null) return false;
      if (entry == null) return true;
      return direction === 'sell' ? dol < entry : dol > entry;
    }
    if (crtRange) {
      var dol = direction === 'sell' ? crtRange[0] : crtRange[1];
      if (correctSide(dol)) {
        return { dol: dol, reasons: ['DOL: opposite side of CRT range at ' + fmt(dol)] };
      }
      var rejected = 'DOL rejected: CRT range opposite side ' + fmt(dol) +
        ' is on the wrong side of entry ' + fmt(entry) + ' for a ' + direction +
        ' (TP must be ' + (direction === 'sell' ? 'below' : 'above') + ' entry)';
      var fallback = swingDOL(htf, direction, entry, dolMode);
      if (fallback.dol != null) {
        return { dol: fallback.dol, reasons: [rejected].concat(fallback.reasons) };
      }
      return { dol: null, reasons: [rejected,
        'No correct-side HTF swing liquidity pool — no DOL, no trade.'] };
    }
    return swingDOL(htf, direction, entry, dolMode);
  }

  function swingDOL(htf, direction, entry, dolMode) {
    var sw = swings(htf, 3, 3), nearest = dolMode === 'nearest';
    if (direction === 'sell' && sw.lows.length) {
      var lows = sw.lows.slice(-5).map(function (p) { return p[1]; })
        .filter(function (v) { return entry == null || v < entry; });
      if (lows.length) {
        var dS = nearest ? Math.max.apply(null, lows) : Math.min.apply(null, lows);
        return { dol: dS, reasons: ['DOL: ' + (nearest ? 'nearest' : 'farthest') +
          ' HTF swing low liquidity at ' + fmt(dS)] };
      }
    }
    if (direction === 'buy' && sw.highs.length) {
      var highs = sw.highs.slice(-5).map(function (p) { return p[1]; })
        .filter(function (v) { return entry == null || v > entry; });
      if (highs.length) {
        var dB = nearest ? Math.min.apply(null, highs) : Math.max.apply(null, highs);
        return { dol: dB, reasons: ['DOL: ' + (nearest ? 'nearest' : 'farthest') +
          ' HTF swing high liquidity at ' + fmt(dB)] };
      }
    }
    return { dol: null, reasons: entry == null ? [] : [
      'No correct-side HTF swing liquidity pool relative to entry ' +
      fmt(entry) + ' — no DOL, no trade.'] };
  }

  /*
   * SEV volume grading. Transparent components, summed:
   *  - expansion: recent 3-bar volume vs 20-bar average;
   *  - profile confluence: entry near POC / value-area edge scores,
   *    entry at a premium (sell above VAH / buy below VAL) scores,
   *    chasing outside value on the wrong side penalises;
   *  - session-VWAP side: sell above / buy below VWAP aligns;
   *  - delta (real taker volume only): aligned flow scores, opposed
   *    flow + price/delta divergence penalises.
   * No real volume (Deriv) -> score 0, neutral, never fabricated.
   * Strongly against (score <= -12) caps the grade at B.
   */
  function volumeConfirmation(candles, opts) {
    opts = opts || {};
    var direction = opts.direction || null, entry = opts.entry;
    if (!hasVolume(candles)) {
      return { score: 0, available: false, gradeCap: null, breakdown: {},
        profile: null, vwap: null, deltaRatio: null,
        reasons: ['Volume/delta not available on this feed (score neutral)'] };
    }
    var reasons = [], breakdown = {}, score = 0;
    var vols = candles.map(function (c) { return c.volume || 0; });
    var recent = mean(vols.slice(-3)), base = mean(vols.slice(-20));
    var ratio = base > 0 ? recent / base : 1;
    if (ratio > 1.3) {
      breakdown.expansion = ratio > 2 ? 10 : 8;
      reasons.push('Volume: expansion ' + ratio.toFixed(1) +
        'x vs 20-bar average (+' + breakdown.expansion + ')');
    } else if (ratio < 0.6) {
      breakdown.expansion = -6;
      reasons.push('Volume: contracting ' + ratio.toFixed(1) +
        'x vs 20-bar average into the move (-6)');
    } else {
      breakdown.expansion = 2;
      reasons.push('Volume: in line with 20-bar average (' +
        ratio.toFixed(1) + 'x, +2)');
    }
    score += breakdown.expansion;

    var profile = volumeProfile(candles.slice(-(opts.profileBars || 100)),
                                { bins: opts.profileBins || 24 });
    if (profile.available && entry != null && direction) {
      var a = atrValue(candles) || Math.abs(entry) * 0.001;
      var tol = Math.max(a * 0.35, Math.abs(entry) * 0.0015);
      var pts = 0, why = '';
      if (Math.abs(entry - profile.poc) <= tol) {
        pts = 6; why = 'entry at POC ' + fmt(profile.poc) + ' (fair-value magnet)';
      } else if (Math.abs(entry - profile.vah) <= tol ||
                 Math.abs(entry - profile.val) <= tol) {
        pts = 5; why = 'entry at value-area edge (VAH ' + fmt(profile.vah) +
          ' / VAL ' + fmt(profile.val) + ')';
      } else if (direction === 'sell' && entry > profile.vah) {
        pts = 4; why = 'sell entry above VAH ' + fmt(profile.vah) + ' (premium)';
      } else if (direction === 'buy' && entry < profile.val) {
        pts = 4; why = 'buy entry below VAL ' + fmt(profile.val) + ' (discount)';
      } else if (entry >= profile.val && entry <= profile.vah) {
        pts = 2; why = 'entry inside value area ' + fmt(profile.val) +
          '–' + fmt(profile.vah) + ', POC ' + fmt(profile.poc);
      } else {
        pts = -6; why = 'entry outside value on the chasing side (VA ' +
          fmt(profile.val) + '–' + fmt(profile.vah) + ', POC ' +
          fmt(profile.poc) + ')';
      }
      breakdown.profile = pts;
      score += pts;
      reasons.push('Volume profile: ' + why + ' (' + (pts >= 0 ? '+' : '') + pts + ')');
    }

    var vw = sessionVwap(candles);
    var lastVwap = null;
    for (var i = vw.length - 1; i >= 0; i--) {
      if (vw[i] != null) { lastVwap = vw[i]; break; }
    }
    if (lastVwap != null && entry != null && direction) {
      var aligned = direction === 'sell' ? entry > lastVwap : entry < lastVwap;
      var near = Math.abs(entry - lastVwap) <=
        Math.max((atrValue(candles) || 0) * 0.15, Math.abs(entry) * 0.0005);
      breakdown.vwap = near ? 0 : (aligned ? 4 : -4);
      score += breakdown.vwap;
      reasons.push('VWAP: entry ' + fmt(entry) + ' is ' +
        (entry >= lastVwap ? 'above' : 'below') + ' session VWAP ' +
        fmt(lastVwap) + ' for a ' + direction + ' (' +
        (breakdown.vwap >= 0 ? '+' : '') + breakdown.vwap + ')');
    }

    var ds = deltaSeries(candles), deltaRatio = null;
    if (ds.available && direction) {
      var tail = candles.slice(-10);
      var dSum = 0, vSum = 0;
      tail.forEach(function (c) {
        var d = candleDelta(c);
        if (d != null) { dSum += d; vSum += c.volume; }
      });
      if (vSum > 0) {
        deltaRatio = dSum / vSum; // -1..1 net taker aggression
        var alignedDelta = direction === 'buy' ? deltaRatio : -deltaRatio;
        var dPts = alignedDelta > 0.1 ? 6 : alignedDelta < -0.1 ? -8 : 0;
        // Divergence: price pushed one way, taker flow the other.
        var priceChg = tail[tail.length - 1].close - tail[0].close;
        var divergence = priceChg !== 0 && dSum !== 0 &&
          Math.sign(priceChg) !== Math.sign(dSum);
        if (divergence) dPts -= 4;
        breakdown.delta = dPts;
        score += dPts;
        reasons.push('Delta: net taker flow ' +
          (deltaRatio >= 0 ? '+' : '') + (deltaRatio * 100).toFixed(0) +
          '% of volume (10 bars)' +
          (divergence ? ', diverging from price' : '') +
          ' for a ' + direction + ' (' + (dPts >= 0 ? '+' : '') + dPts + ')');
      }
    } else if (direction) {
      reasons.push('Delta: no taker-volume data on this feed (not scored)');
    }

    var weight = opts.weight == null ? 1 : Math.max(0, Math.min(3, opts.weight));
    score = Math.round(score * weight) + 0; // +0 normalises -0
    var gradeCap = (weight > 0 && score <= -12) ? 'B' : null;
    if (gradeCap) {
      reasons.push('Volume strongly against (score ' + score +
        ') — grade capped at B');
    }
    return {
      score: score, available: true, gradeCap: gradeCap,
      breakdown: breakdown, reasons: reasons,
      profile: profile.available
        ? { poc: profile.poc, vah: profile.vah, val: profile.val } : null,
      vwap: lastVwap, deltaRatio: deltaRatio,
    };
  }

  // ------------------------------------------------- MSNR key levels
  /*
   * MSNR basics (from the user's SEV notes; heuristic approximation):
   *  - Classic A/V (opposite-candle): A = bullish candle then bearish
   *    candle at a peak -> resistance at the body junction; V = bearish
   *    then bullish at a valley -> support at the body junction.
   *  - OC (same-candle): a strong expansion candle's open is the level
   *    (bullish open = support, bearish open = resistance).
   *  - GAP (same-candle): a candle gapping away from the prior close
   *    leaves a level at that prior close (gap up = support below,
   *    gap down = resistance above).
   * Freshness lifecycle, evaluated candle by candle after formation:
   *  - fresh until a wick touch (range reaches the level, body closes
   *    back on the same side) -> unfresh, that counts as one use;
   *  - a second separate touch is the second use -> exhausted
   *    (max 2 uses, level retired);
   *  - a body break (close beyond the level) flips it fresh again:
   *    support -> SBR resistance, resistance -> RBS support,
   *    uses reset (max 2 flips, then exhausted).
   * Consecutive touching candles count as one touch episode.
   */
  function updateMSNRLevel(level, candle, maxUses, maxFlips) {
    maxUses = maxUses || 2; maxFlips = maxFlips == null ? 2 : maxFlips;
    if (level.state === 'exhausted') return level;
    var beyond = level.side === 'support'
      ? candle.close < level.price
      : candle.close > level.price;
    var touches = candle.low <= level.price && level.price <= candle.high;
    if (beyond) {
      level.flips++;
      if (level.flips > maxFlips) {
        level.state = 'exhausted';
      } else {
        level.side = level.side === 'support' ? 'resistance' : 'support';
        level.type = level.side === 'resistance' ? 'SBR' : 'RBS';
        level.state = 'fresh';
        level.uses = 0;
      }
      level.inTouch = touches;
      return level;
    }
    if (touches && !level.inTouch) {
      level.uses++;
      level.state = level.uses >= maxUses ? 'exhausted' : 'unfresh';
    }
    level.inTouch = touches;
    return level;
  }

  function detectMSNRLevels(candles, opts) {
    opts = opts || {};
    var lookback = opts.lookback || 250;
    var start = Math.max(1, candles.length - lookback);
    var atrRef = atrValue(candles.slice(Math.max(0, start - 20))) ||
      (candles.length ? range(candles[candles.length - 1]) : 0);
    var tol = Math.max(atrRef * (opts.toleranceMult == null ? 0.1 : opts.toleranceMult), 1e-9);
    var levels = [];

    function addCandidate(type, side, price, i) {
      var dup = levels.some(function (l) {
        return l.state !== 'exhausted' && l.side === side &&
          Math.abs(l.price - price) <= tol;
      });
      if (dup || !isFinite(price)) return;
      levels.push({
        type: type, side: side, price: round5(price),
        state: 'fresh', uses: 0, flips: 0, inTouch: false,
        formedIndex: i, formedTime: tsec(candles[i]),
      });
    }

    for (var i = start; i < candles.length; i++) {
      var cur = candles[i], prev = candles[i - 1];
      // Lifecycle first: existing levels react to this candle; levels
      // formed by this candle start fresh and react from the next one.
      levels.forEach(function (l) { updateMSNRLevel(l, cur, opts.maxUses, opts.maxFlips); });

      // Classic A / V (opposite-candle).
      if (bullish(prev) && bearish(cur) && cur.close < prev.close &&
          (i < 2 || Math.max(prev.high, cur.high) > candles[i - 2].high)) {
        addCandidate('A', 'resistance', Math.max(prev.close, cur.open), i);
      }
      if (bearish(prev) && bullish(cur) && cur.close > prev.close &&
          (i < 2 || Math.min(prev.low, cur.low) < candles[i - 2].low)) {
        addCandidate('V', 'support', Math.min(prev.close, cur.open), i);
      }
      // GAP (same-candle): open gapped away from prior close.
      var gap = cur.open - prev.close;
      if (Math.abs(gap) >= Math.max(atrRef * 0.25, Math.abs(prev.close) * 0.0002)) {
        if (gap > 0) addCandidate('GAP', 'support', prev.close, i);
        else addCandidate('GAP', 'resistance', prev.close, i);
      }
      // OC (same-candle): expansion candle, level at its open.
      var prior = candles.slice(Math.max(0, i - 10), i);
      if (prior.length >= 3) {
        var avgBody = mean(prior.map(body));
        if (body(cur) >= Math.max(avgBody * 1.8, atrRef * 0.8) &&
            body(cur) >= range(cur) * 0.55) {
          if (bullish(cur)) addCandidate('OC', 'support', cur.open, i);
          else if (bearish(cur)) addCandidate('OC', 'resistance', cur.open, i);
        }
      }
    }
    return levels;
  }

  /*
   * GAP / SBR / RBS confirmation model: nearest FRESH flipped or gap
   * level on the retest side of price (sell limit above, buy limit
   * below), within 4 ATR. SL beyond the level plus a buffer.
   */
  function msnrEntryModel(candles, direction, levels) {
    if (!candles.length) return { entry: null, stopLoss: null, model: null, level: null, reasons: [] };
    levels = levels || detectMSNRLevels(candles);
    var lastClose = candles[candles.length - 1].close;
    var a = atrValue(candles) || range(candles[candles.length - 1]);
    var wantSide = direction === 'sell' ? 'resistance' : 'support';
    var candidates = levels.filter(function (l) {
      if (l.state !== 'fresh' || l.side !== wantSide) return false;
      if (['SBR', 'RBS', 'GAP'].indexOf(l.type) === -1) return false;
      var dist = direction === 'sell' ? l.price - lastClose : lastClose - l.price;
      return dist >= -a * 0.1 && dist <= a * 4;
    }).sort(function (x, y) {
      return Math.abs(x.price - lastClose) - Math.abs(y.price - lastClose);
    });
    if (!candidates.length) {
      return { entry: null, stopLoss: null, model: null, level: null, reasons: [] };
    }
    var level = candidates[0];
    var buffer = Math.max(a * 0.2, Math.abs(level.price) * 0.0002);
    var sl = direction === 'sell' ? level.price + buffer : level.price - buffer;
    return {
      entry: level.price, stopLoss: sl, model: level.type, level: level,
      reasons: [level.type + ' confirmation (' + direction + '): fresh ' +
        level.type + ' ' + level.side + ' at ' + fmt(level.price) +
        ' (uses ' + level.uses + '/2), limit on retest, SL beyond level ' + fmt(sl)],
    };
  }

  // ---------------------------------------------------------------- scan
  // Mirrors scanner/sev_radar.py scan(). Inputs must be CLOSED candles only.
  function scan(opts) {
    opts = opts || {};
    var symbol = opts.symbol || 'DEMO';
    var htf = opts.htf || [], mtf = opts.mtf || [], ltf = opts.ltf || [];
    var chain = opts.chain || 'D1→H4→M15';
    var P = Object.assign({}, DEFAULT_SEV_PARAMS, opts.params || {});
    var minRR = opts.minRR == null ? P.minRR : opts.minRR;
    var reasons = [], score = 0;

    var crtDir = null, storyDir = null, crtReasons = [], storyReasons = [], crtRange = null, storyKey = null;
    for (var offset = 0; offset < 3; offset++) {
      var window = offset ? htf.slice(0, htf.length - offset) : htf;
      if (window.length < 8) break;
      var crt = detectCRT(window, P.crtLookback), story = detectStoryline(window, P.storylineLookback);
      if (offset === 0) crtRange = crt.range;
      if (crt.direction && !crtDir) {
        crtDir = crt.direction; crtRange = crt.range;
        crtReasons = crt.reasons.map(function (r) {
          return offset ? r + ' (' + offset + ' HTF bars ago)' : r;
        });
      }
      if (story.direction && !storyDir) {
        storyDir = story.direction; storyKey = story.keyLevel;
        storyReasons = story.reasons.map(function (r) {
          return offset ? r + ' (' + offset + ' HTF bars ago)' : r;
        });
      }
      if (crtDir && storyDir) break;
    }

    var direction = null, method = 'none';
    if (crtDir && storyDir && crtDir === storyDir) {
      direction = crtDir; method = 'storyline+CRT';
      reasons = reasons.concat(storyReasons, crtReasons); score += 40;
    } else if (storyDir) {
      direction = storyDir; method = 'storyline';
      reasons = reasons.concat(storyReasons); score += 30;
    } else if (crtDir) {
      direction = crtDir; method = 'CRT';
      reasons = reasons.concat(crtReasons); score += 30;
    }

    function result(patch) {
      var base = {
        symbol: symbol, chain: chain, timeframeChain: chain,
        direction: 'none', biasMethod: 'none', grade: 'no-trade', score: 0,
        reasons: [], entry: null, stopLoss: null, takeProfit: null, rr: null,
        entryModel: null, engulfingZone: null, dol: null, invalidation: '', msnr: null,
        status: 'watching',
        disclaimer: 'Education only — not financial advice. Bias only; wait for your entry model.'
      };
      Object.assign(base, patch);
      base.score = Math.max(0, Math.min(100, base.score));
      return base;
    }

    if (!direction) {
      return result({
        reasons: ['No HTF storyline and no CRT sweep. No storyline = no trade.'],
        status: 'no-trade',
        invalidation: 'Wait for HTF tap/rejection or CRT sweep + close back inside.'
      });
    }

    // MSNR: storyline should reject from a FRESH HTF key level; the
    // external body breakout one TF lower is checked next.
    var msnrOpts = { maxUses: P.msnrMaxUses, toleranceMult: P.msnrToleranceMult };
    var htfLevels = detectMSNRLevels(htf, msnrOpts);
    var ltfLevels = detectMSNRLevels(ltf, msnrOpts);
    var alignedSide = direction === 'sell' ? 'resistance' : 'support';
    var refPrice = storyKey != null ? storyKey
      : (htf.length ? htf[htf.length - 1].close : 0);
    var nearHTF = htfLevels.filter(function (l) {
      return l.side === alignedSide && refPrice &&
        Math.abs(l.price - refPrice) <= Math.abs(refPrice) * 0.015;
    }).sort(function (a, b) {
      return Math.abs(a.price - refPrice) - Math.abs(b.price - refPrice);
    });
    if (nearHTF.length && nearHTF[0].state === 'fresh') {
      reasons.push('MSNR: fresh HTF ' + nearHTF[0].type + ' ' + alignedSide +
        ' at ' + fmt(nearHTF[0].price) + ' behind the storyline rejection (uses ' +
        nearHTF[0].uses + '/2)');
      score += 5;
    } else if (nearHTF.length) {
      reasons.push('MSNR warning: nearest HTF ' + nearHTF[0].type + ' ' + alignedSide +
        ' at ' + fmt(nearHTF[0].price) + ' is ' + nearHTF[0].state +
        ' (uses ' + nearHTF[0].uses + '/2) — storyline level is not fresh');
      score -= 5;
    }

    var bo = detectBreakout(mtf, direction);
    if (!bo.confirmed) {
      return result({
        direction: direction, biasMethod: method, grade: 'no-trade', score: score,
        reasons: reasons.concat(['Bias only: no body-close breakout one TF lower yet.']),
        status: 'watching',
        invalidation: 'Bias dies if HTF closes through the key level against direction.'
      });
    }
    reasons = reasons.concat(bo.reasons); score += 25;

    var eng = detectEngulfing(mtf, direction, P.engulfingLookback);
    if (eng.zone) { reasons = reasons.concat(eng.reasons); score += 15; }
    else reasons.push('No aligned engulfing zone on breakout TF yet (watch).');

    var entry = null, sl = null, model = null;
    var qm = detectQM(ltf, direction, P.qmSwingLeft, P.qmSwingRight);
    if (qm.entry != null) {
      entry = qm.entry; sl = qm.stopLoss; model = 'QM';
      reasons = reasons.concat(qm.reasons); score += 15;
    } else {
      var msnrModel = msnrEntryModel(ltf, direction, ltfLevels);
      if (msnrModel.entry != null) {
        entry = msnrModel.entry; sl = msnrModel.stopLoss; model = msnrModel.model;
        reasons = reasons.concat(msnrModel.reasons); score += 13;
      } else {
        var snrc = detectSNRC1(ltf, direction, bo.level);
        if (snrc.entry != null) {
          entry = snrc.entry; sl = snrc.stopLoss; model = 'SNRC1';
          reasons = reasons.concat(snrc.reasons); score += 12;
        }
      }
    }

    var dolRes = findDOL(htf, direction, method !== 'storyline' ? crtRange : null, entry, P.dolMode);
    reasons = reasons.concat(dolRes.reasons);
    if (dolRes.dol != null) score += 5;

    // MSNR: fresh level at the entry strengthens it; a fresh opposing
    // level between entry and DOL is in the way of the projection.
    var opposing = [];
    if (entry != null && dolRes.dol != null) {
      var oppSide = direction === 'sell' ? 'support' : 'resistance';
      opposing = ltfLevels.filter(function (l) {
        if (l.state !== 'fresh' || l.side !== oppSide) return false;
        return direction === 'sell'
          ? l.price < entry && l.price > dolRes.dol
          : l.price > entry && l.price < dolRes.dol;
      }).sort(function (a, b) {
        return Math.abs(a.price - entry) - Math.abs(b.price - entry);
      });
      if (opposing.length) {
        reasons.push('MSNR warning: fresh opposing ' + opposing[0].type + ' ' +
          oppSide + ' at ' + fmt(opposing[0].price) +
          ' sits between entry and DOL — expect a reaction there first');
        score -= 10;
      }
      var atEntry = ltfLevels.filter(function (l) {
        return l.state === 'fresh' && l.side === alignedSide &&
          Math.abs(l.price - entry) <= Math.max(Math.abs(entry) * 0.001, 1e-9);
      });
      if (atEntry.length && model !== atEntry[0].type) {
        reasons.push('MSNR: entry stacks on fresh ' + atEntry[0].type + ' ' +
          alignedSide + ' at ' + fmt(atEntry[0].price));
        score += 5;
      }
    }

    var vol = volumeConfirmation(mtf, { direction: direction, entry: entry, weight: P.volumeWeight });
    score += vol.score; reasons = reasons.concat(vol.reasons);

    var rr = null;
    if (entry != null && sl != null && dolRes.dol != null) {
      var risk = Math.abs(entry - sl), reward = Math.abs(dolRes.dol - entry);
      // Reward must be in the trade direction, not just distance.
      var signed = direction === 'sell' ? entry - dolRes.dol : dolRes.dol - entry;
      rr = risk > 0 ? Math.round((signed / risk) * 100) / 100 : null;
      if (rr != null) {
        reasons.push('Projection: entry ' + fmt(entry) + ', SL ' + fmt(sl) +
          ' (risk ' + fmt(risk) + '), DOL/TP ' + fmt(dolRes.dol) +
          ' (reward ' + fmt(reward) + '), RR 1:' + rr);
      }
    }

    // Direction geometry is non-negotiable: sell SL above / TP below
    // entry, buy SL below / TP above. Anything else is no-trade and
    // the levels are cleared so nothing downstream can act on them.
    var geometryOk = entry == null || sl == null || dolRes.dol == null ||
      (direction === 'sell'
        ? (sl > entry && dolRes.dol < entry)
        : (sl < entry && dolRes.dol > entry));
    if (!geometryOk) {
      reasons.push('Direction geometry invalid for ' + direction + ': entry ' +
        fmt(entry) + ', SL ' + fmt(sl) + ', TP/DOL ' + fmt(dolRes.dol) +
        ' — rejected, no trade.');
      entry = null; sl = null; model = null; rr = null;
      dolRes = { dol: null, reasons: dolRes.reasons };
    }

    var grade;
    if (model && eng.zone && rr != null && rr >= minRR) grade = 'A';
    else if (model && rr != null && rr >= 1.5) grade = 'B';
    else grade = 'no-trade';
    if (grade === 'A' && vol.gradeCap === 'B') grade = 'B';
    var gradeFilter = opts.gradeFilter || P.gradeFilter;
    if (grade !== 'no-trade' && gradeFilter && gradeFilter.length &&
        gradeFilter.indexOf(grade) === -1) {
      reasons.push('Filtered: grade ' + grade + ' below your grade filter (' +
        gradeFilter.join('+') + ' only).');
      grade = 'no-trade';
    }

    var status = (grade === 'A' || grade === 'B') ? 'pending-retest' : 'watching';
    if (grade === 'no-trade') {
      reasons.push('Filtered: RR/model stack below threshold (min RR 1:' + minRR +
        ' for grade A). Do not chase.');
    }

    return result({
      direction: direction, biasMethod: method, grade: grade, score: score,
      reasons: reasons,
      entry: entry ? round5(entry) : null,
      stopLoss: sl ? round5(sl) : null,
      takeProfit: dolRes.dol ? round5(dolRes.dol) : null,
      rr: rr, entryModel: model, engulfingZone: eng.zone,
      dol: dolRes.dol ? round5(dolRes.dol) : null,
      invalidation: 'Body close beyond SL / HTF close through key level against bias. ' +
        'SL hit = trade done, no moving SL, no revenge re-entry.',
      status: status, volume: vol,
      msnr: {
        htfLevels: htfLevels, ltfLevels: ltfLevels, opposing: opposing,
      }
    });
  }

  // ------------------------------------------------------------ backtest
  function inferDuration(candles) {
    if (candles.length < 2) return 0;
    var diffs = [];
    for (var i = 1; i < candles.length; i++) {
      var d = tsec(candles[i]) - tsec(candles[i - 1]);
      if (d > 0) diffs.push(d);
    }
    if (!diffs.length) return 0;
    diffs.sort(function (a, b) { return a - b; });
    return diffs[Math.floor(diffs.length / 2)];
  }

  // Index of last candle closed by `deadline` (open time + duration <= deadline).
  function closedUpTo(candles, duration, deadline) {
    var lo = 0, hi = candles.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (tsec(candles[mid]) + duration <= deadline) lo = mid + 1; else hi = mid;
    }
    return lo; // count of closed candles
  }

  function statsFor(trades) {
    var total = trades.length;
    var wins = trades.filter(function (x) { return x.r > 0; }).length;
    var totalR = trades.reduce(function (s, x) { return s + x.r; }, 0);
    var grossWin = trades.filter(function (x) { return x.r > 0; })
                         .reduce(function (s, x) { return s + x.r; }, 0);
    var grossLoss = Math.abs(trades.filter(function (x) { return x.r < 0; })
                         .reduce(function (s, x) { return s + x.r; }, 0));
    var cum = 0, peak = 0, maxDD = 0;
    trades.forEach(function (x) {
      cum += x.r; peak = Math.max(peak, cum); maxDD = Math.max(maxDD, peak - cum);
    });
    return {
      total: total, wins: wins, losses: total - wins,
      winRate: total ? wins / total : 0,
      avgR: total ? totalR / total : 0, totalR: totalR,
      profitFactor: grossLoss > 0 ? grossWin / grossLoss
        : (grossWin > 0 ? Infinity : 0),
      maxDrawdownR: maxDD
    };
  }

  /*
   * Walk-forward backtest. Steps LTF bars; at each bar close it scans using
   * only HTF/MTF/LTF candles closed by that moment (strict no lookahead).
   * One pending/open position at a time; identical re-scans are deduped.
   * Pending limit fills when a later bar's range touches entry; if SL and
   * TP are both touched in the fill/exit candle, SL is taken first
   * (conservative). Costs: feesBps per side, slippageBps + half spreadBps
   * adverse on entry and exit, all converted to R against original risk.
   */
  function backtest(opts) {
    opts = opts || {};
    var htf = opts.htf || [], mtf = opts.mtf || [], ltf = opts.ltf || [];
    var minRR = opts.minRR == null ? 3.0 : opts.minRR;
    var grades = opts.grades || ['A', 'B'];
    var feesBps = opts.feesBps || 0;
    var slippageBps = opts.slippageBps || 0;
    var spreadBps = opts.spreadBps || 0;
    var expiryBars = opts.expiryBars == null ? 96 : opts.expiryBars;
    var maxHoldBars = opts.maxHoldBars == null ? 500 : opts.maxHoldBars;
    var durations = opts.durations || {};
    var htfDur = durations.htf || inferDuration(htf);
    var mtfDur = durations.mtf || inferDuration(mtf);
    var ltfDur = durations.ltf || inferDuration(ltf);
    var startIdx = opts.startIndex == null ? 0 : Math.max(0, opts.startIndex);
    var endIdx = opts.endIndex == null ? ltf.length - 1
      : Math.min(ltf.length - 1, opts.endIndex);
    if (opts.startTime != null) {
      while (startIdx < ltf.length && tsec(ltf[startIdx]) < opts.startTime) startIdx++;
    }
    if (opts.endTime != null) {
      while (endIdx >= 0 && tsec(ltf[endIdx]) > opts.endTime) endIdx--;
    }

    var adverse = (slippageBps + spreadBps / 2) / 10000;
    var feeRate = feesBps / 10000;
    var trades = [], setups = 0, expired = 0, deduped = 0;
    var seen = {};
    var pending = null; // {sig, createdIdx, key}
    var open = null;    // {sig, entryIdx, entryPrice(effective), risk}

    function closeTrade(exitIdx, exitLevel, reason) {
      var dir = open.sig.direction;
      var exitEff = dir === 'buy' ? exitLevel * (1 - adverse)
                                  : exitLevel * (1 + adverse);
      var pnl = dir === 'buy' ? exitEff - open.entryEff
                              : open.entryEff - exitEff;
      pnl -= feeRate * (open.sig.entry + exitLevel);
      trades.push({
        symbol: opts.symbol || 'DEMO', direction: dir,
        model: open.sig.entryModel, grade: open.sig.grade,
        score: open.sig.score, biasMethod: open.sig.biasMethod,
        setupTime: tsec(ltf[open.createdIdx]),
        entryTime: tsec(ltf[open.entryIdx]),
        exitTime: tsec(ltf[exitIdx]),
        entry: open.sig.entry, stopLoss: open.sig.stopLoss,
        takeProfit: open.sig.takeProfit, exit: round5(exitLevel),
        exitReason: reason, rr: open.sig.rr,
        r: Math.round((pnl / open.risk) * 10000) / 10000,
        barsHeld: exitIdx - open.entryIdx,
        reasons: open.sig.reasons
      });
      open = null;
    }

    for (var i = startIdx; i <= endIdx; i++) {
      var bar = ltf[i];

      // 1) Manage existing pending/open on this bar (created on earlier bars).
      if (pending && i > pending.createdIdx) {
        var s = pending.sig;
        var touched = bar.low <= s.entry && s.entry <= bar.high;
        if (touched) {
          var risk = Math.abs(s.entry - s.stopLoss);
          open = {
            sig: s, createdIdx: pending.createdIdx, entryIdx: i, risk: risk,
            entryEff: s.direction === 'buy' ? s.entry * (1 + adverse)
                                            : s.entry * (1 - adverse)
          };
          pending = null;
          // Same-candle: SL first, then TP.
          var slHit = s.direction === 'buy' ? bar.low <= s.stopLoss
                                            : bar.high >= s.stopLoss;
          var tpHit = s.direction === 'buy' ? bar.high >= s.takeProfit
                                            : bar.low <= s.takeProfit;
          if (slHit) closeTrade(i, s.stopLoss, 'stop-loss (same candle as fill)');
          else if (tpHit) closeTrade(i, s.takeProfit, 'take-profit (same candle as fill)');
        } else if (i - pending.createdIdx >= expiryBars) {
          pending = null; expired++;
        }
      } else if (open && i > open.entryIdx) {
        var os = open.sig;
        var oSl = os.direction === 'buy' ? bar.low <= os.stopLoss
                                         : bar.high >= os.stopLoss;
        var oTp = os.direction === 'buy' ? bar.high >= os.takeProfit
                                         : bar.low <= os.takeProfit;
        if (oSl) closeTrade(i, os.stopLoss, 'stop-loss');
        else if (oTp) closeTrade(i, os.takeProfit, 'take-profit');
        else if (i - open.entryIdx >= maxHoldBars) closeTrade(i, bar.close, 'max-hold expiry');
      }

      // 2) Scan at this bar's close, flat only, closed candles only.
      if (!pending && !open && i >= 20) {
        var deadline = tsec(bar) + ltfDur;
        var hN = closedUpTo(htf, htfDur, deadline);
        var mN = closedUpTo(mtf, mtfDur, deadline);
        if (hN >= 8 && mN >= 8) {
          var sig = scan({
            symbol: opts.symbol, chain: opts.chain, minRR: minRR,
            params: opts.params,
            htf: htf.slice(Math.max(0, hN - 200), hN),
            mtf: mtf.slice(Math.max(0, mN - 200), mN),
            ltf: ltf.slice(Math.max(0, i + 1 - 300), i + 1)
          });
          if ((sig.grade === 'A' || sig.grade === 'B') &&
              grades.indexOf(sig.grade) !== -1 &&
              sig.entry != null && sig.stopLoss != null && sig.takeProfit != null &&
              sig.rr != null && sig.rr >= minRR) {
            var key = [sig.direction, sig.entryModel, sig.entry,
                       sig.stopLoss, sig.takeProfit].join('|');
            if (seen[key]) { deduped++; }
            else {
              seen[key] = true; setups++;
              pending = { sig: sig, createdIdx: i, key: key };
            }
          }
        }
      }
    }

    // Force-close anything still open at the last bar in range (marked).
    if (open) closeTrade(endIdx, ltf[endIdx].close, 'end-of-range close');
    if (pending) expired++;

    var byGrade = {}, byModel = {};
    ['A', 'B'].forEach(function (g) {
      byGrade[g] = statsFor(trades.filter(function (x) { return x.grade === g; }));
    });
    ['QM', 'SNRC1', 'SBR', 'RBS', 'GAP'].forEach(function (m) {
      byModel[m] = statsFor(trades.filter(function (x) { return x.model === m; }));
    });
    var cum = 0;
    var equity = trades.map(function (x) {
      cum += x.r;
      return { time: x.exitTime, cumR: Math.round(cum * 10000) / 10000 };
    });

    return {
      trades: trades, equity: equity, stats: statsFor(trades),
      byGrade: byGrade, byModel: byModel,
      setups: setups, expiredPending: expired, deduped: deduped,
      params: {
        minRR: minRR, grades: grades, feesBps: feesBps,
        slippageBps: slippageBps, spreadBps: spreadBps,
        expiryBars: expiryBars, maxHoldBars: maxHoldBars
      },
      disclaimer: 'Backtest of a rules heuristic on past candles. Past results ' +
        'do not predict future results. Education only — not financial advice.'
    };
  }

  // Stale-data check: last candle should be the forming bar or just
  // closed. Older than ~3 bars means feed/market may be closed or dead.
  function staleInfo(candles, tfSeconds, nowSeconds) {
    if (!candles || !candles.length || !tfSeconds) {
      return { stale: true, ageSeconds: null, lastTime: null, thresholdSeconds: null };
    }
    var lastTime = tsec(candles[candles.length - 1]);
    var now = nowSeconds == null ? Date.now() / 1000 : nowSeconds;
    var age = now - (lastTime + tfSeconds); // seconds since last bar closed
    var threshold = tfSeconds * 2;
    return {
      stale: age > threshold, ageSeconds: Math.round(age),
      lastTime: lastTime, thresholdSeconds: threshold,
    };
  }

  // ------------------------------------------------------- live streaming
  // Pure helpers for the chart's live layer. Historical candles load via
  // /api/candles; then ticks/kline updates mutate the forming candle and
  // roll a new candle at the timeframe boundary. Credential brokers are
  // polled through the authenticated server API (tokens never reach the
  // browser); public feeds stream directly over WebSocket.
  var LIVE_TF_INTERVAL = { M1:'1m', M3:'3m', M5:'5m', M15:'15m', M30:'30m',
    H1:'1h', H2:'2h', H4:'4h', H6:'6h', H12:'12h', D1:'1d', W1:'1w' };
  function liveStreamSpec(source, symbol, tf) {
    symbol = String(symbol || '');
    var poll = { mode:'poll', source:source, symbol:symbol, tf:tf,
      pollSeconds: source === 'stooq' ? 20 : 5,
      delayed: source === 'stooq' };
    var ws = function (url, subscribe, ping, pingSeconds) {
      return { mode:'websocket', source:source, symbol:symbol, tf:tf,
        url:url, subscribe:subscribe || null, ping:ping || null,
        pingSeconds:pingSeconds || 25, pollSeconds:5, delayed:false };
    };
    switch (source) {
      case 'deriv':
        return ws('wss://api.derivws.com/trading/v1/options/ws/public',
          { ticks:symbol, subscribe:1 }, { ping:1 }, 30);
      case 'binance':
        return ws('wss://data-stream.binance.vision/ws/' +
          symbol.toLowerCase() + '@kline_' + (LIVE_TF_INTERVAL[tf] || '15m'));
      case 'coinbase':
        return ws('wss://ws-feed.exchange.coinbase.com',
          { type:'subscribe', product_ids:[symbol], channels:['ticker'] });
      case 'kraken': {
        var pair = symbol.replace(/USD$/, '');
        if (pair === 'XBT') pair = 'BTC';
        return ws('wss://ws.kraken.com/v2', { method:'subscribe',
          params:{ channel:'ticker', symbol:[pair + '/USD'] } },
          { method:'ping' }, 30);
      }
      case 'okx':
        return ws('wss://ws.okx.com:8443/ws/v5/public',
          { op:'subscribe', args:[{ channel:'tickers', instId:symbol }] },
          'ping', 20);
      case 'gate':
        return ws('wss://api.gateio.ws/ws/v4/', { time:0,
          channel:'spot.tickers', event:'subscribe', payload:[symbol] },
          { time:0, channel:'spot.ping' }, 20);
      case 'bitstamp':
        return ws('wss://ws.bitstamp.net', { event:'bts:subscribe',
          data:{ channel:'live_trades_' + symbol.toLowerCase() } });
      case 'bybit':
        return ws('wss://stream.bybit.com/v5/public/spot',
          { op:'subscribe', args:['tickers.' + symbol] },
          { op:'ping' }, 20);
      case 'mexc':
        return ws('wss://wbs.mexc.com/ws', { method:'SUBSCRIPTION',
          params:['spot@public.miniTicker.v3.api@' + symbol] },
          { method:'PING' }, 20);
      default:
        // kucoin (token-issued WS), stooq (delayed CSV), oanda, saxo,
        // forexcom, pepperstone (account credentials stay server-side).
        return poll;
    }
  }
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }
  function tickEvent(price, time, qty, takerBuyQty) {
    price = num(price);
    if (price == null || price <= 0) return null;
    var t = num(time);
    if (t != null && t > 1e12) t = t / 1000;
    return { type:'tick', price:price,
      time:t == null ? Date.now() / 1000 : t,
      qty:num(qty), takerBuyQty:num(takerBuyQty) };
  }
  function parseLiveMessage(source, raw) {
    var d = raw;
    if (typeof raw === 'string') {
      if (raw === 'pong') return { type:'pong' };
      try { d = JSON.parse(raw); } catch (_) { return null; }
    }
    if (!d || typeof d !== 'object') return null;
    switch (source) {
      case 'deriv':
        if (d.tick) return tickEvent(d.tick.quote, d.tick.epoch);
        if (d.ohlc) return { type:'candle', candle:{
          time:num(d.ohlc.open_time), open:num(d.ohlc.open),
          high:num(d.ohlc.high), low:num(d.ohlc.low),
          close:num(d.ohlc.close), volume:0 } };
        if (d.pong || d.msg_type === 'ping') return { type:'pong' };
        return null;
      case 'binance':
        if (d.k) return { type:'candle', candle:{
          time:num(d.k.t) / 1000, open:num(d.k.o), high:num(d.k.h),
          low:num(d.k.l), close:num(d.k.c), volume:num(d.k.v) || 0,
          takerBuyVolume:num(d.k.V) || 0,
          delta:2 * (num(d.k.V) || 0) - (num(d.k.v) || 0) } };
        return null;
      case 'coinbase':
        if (d.type === 'ticker') return tickEvent(d.price,
          Date.parse(d.time) / 1000, d.last_size);
        return null;
      case 'kraken':
        if (d.channel === 'heartbeat' || d.method === 'pong') {
          return { type:'pong' };
        }
        if (d.channel === 'ticker' && d.data && d.data[0]) {
          return tickEvent(d.data[0].last,
            d.data[0].timestamp ? Date.parse(d.data[0].timestamp) / 1000 : null);
        }
        return null;
      case 'okx':
        if (d.event === 'subscribe') return { type:'subscribed' };
        if (d.data && d.data[0]) return tickEvent(d.data[0].last,
          d.data[0].ts, d.data[0].lastSz);
        return null;
      case 'gate':
        if (d.channel === 'spot.pong') return { type:'pong' };
        if (d.result && d.result.last != null) {
          return tickEvent(d.result.last,
            d.result.time_ms || (d.time ? d.time * 1000 : null));
        }
        return null;
      case 'bitstamp':
        if (d.event === 'trade' && d.data) {
          return tickEvent(d.data.price, d.data.timestamp, d.data.amount,
            Number(d.data.type) === 0 ? d.data.amount : 0);
        }
        return null;
      case 'bybit':
        if (d.op === 'pong' || d.ret_msg === 'pong') return { type:'pong' };
        if (d.data && d.data.lastPrice != null) {
          return tickEvent(d.data.lastPrice, d.ts);
        }
        return null;
      case 'mexc': {
        var m = d.d || d.data || {};
        if (d.msg === 'PONG' || d.method === 'PONG') return { type:'pong' };
        return tickEvent(m.c != null ? m.c : m.price, m.t || d.t);
      }
      default:
        return null;
    }
  }
  // Apply one tick to the forming candle (mutates a copy of the tail).
  // Returns {candles, changed, appended, candle} — appended=true when a
  // new timeframe bucket started. Late ticks from a closed bucket and
  // non-positive prices are ignored; gaps step on the existing grid so
  // weekly/daily alignment from the provider is preserved.
  function applyLiveTick(candles, tick, tfSeconds) {
    if (!candles || !candles.length || !tick || !tfSeconds) {
      return { candles:candles || [], changed:false, appended:false };
    }
    var price = num(tick.price), time = num(tick.time);
    if (price == null || price <= 0) {
      return { candles:candles, changed:false, appended:false };
    }
    if (time == null) time = Date.now() / 1000;
    if (time > 1e12) time = time / 1000;
    var out = candles.slice();
    var last = Object.assign({}, out[out.length - 1]);
    var lastTime = tsec(last);
    if (time < lastTime) {
      return { candles:candles, changed:false, appended:false };
    }
    var appended = false;
    if (time >= lastTime + tfSeconds) {
      var steps = Math.floor((time - lastTime) / tfSeconds);
      last = { time:lastTime + steps * tfSeconds, open:price, high:price,
        low:price, close:price, volume:0 };
      if (tick.takerBuyQty != null) { last.takerBuyVolume = 0; last.delta = 0; }
      out.push(last);
      appended = true;
    } else {
      last.close = price;
      if (price > last.high) last.high = price;
      if (price < last.low) last.low = price;
      out[out.length - 1] = last;
    }
    var qty = num(tick.qty);
    if (qty != null && qty > 0) {
      last.volume = (Number(last.volume) || 0) + qty;
      var tb = num(tick.takerBuyQty);
      if (tb != null) {
        last.takerBuyVolume = (Number(last.takerBuyVolume) || 0) + tb;
        last.delta = 2 * last.takerBuyVolume - last.volume;
      }
    }
    return { candles:out, changed:true, appended:appended, candle:last };
  }
  // Merge freshly-polled candles into history: same-time bars replace
  // (forming bar), newer bars append, older duplicates are ignored.
  function mergeLiveCandles(candles, incoming) {
    if (!incoming || !incoming.length) {
      return { candles:candles || [], changed:false, appended:false };
    }
    var out = (candles || []).slice(), changed = false, appended = false;
    incoming.slice().sort(function (a, b) { return tsec(a) - tsec(b); })
      .forEach(function (c) {
        if (!c || num(c.close) == null) return;
        var t = tsec(c);
        if (!out.length || t > tsec(out[out.length - 1])) {
          out.push(Object.assign({}, c)); changed = true; appended = true;
        } else if (t === tsec(out[out.length - 1])) {
          var prev = out[out.length - 1];
          if (prev.close !== c.close || prev.high !== c.high ||
              prev.low !== c.low || prev.volume !== c.volume) changed = true;
          out[out.length - 1] = Object.assign({}, prev, c);
        }
      });
    return { candles:out, changed:changed, appended:appended,
      candle:out[out.length - 1] || null };
  }


  return {
    // indicators
    sma: sma, ema: ema, rsi: rsi, macd: macd, atr: atr, vwap: vwap,
    wma: wma, hma: hma, vwma: vwma, stochastic: stochastic, cci: cci,
    williamsR: williamsR, obv: obv, mfi: mfi, donchian: donchian,
    keltner: keltner, supertrend: supertrend, ichimoku: ichimoku,
    pivotPoints: pivotPoints, heikinAshi: heikinAshi,
    bollinger: bollinger, anchoredVwap: anchoredVwap,
    sessionVwap: sessionVwap, volumeProfile: volumeProfile,
    candleDelta: candleDelta, deltaSeries: deltaSeries,
    hasVolume: hasVolume, measure: measure, createHistory: createHistory,
    snapToOHLC: snapToOHLC, alertCrossed: alertCrossed,
    SESSIONS: SESSIONS, sessionsAt: sessionsAt,
    DEFAULT_SEV_PARAMS: DEFAULT_SEV_PARAMS,
    DEFAULT_CHART_SETTINGS: DEFAULT_CHART_SETTINGS,
    DEFAULT_ALERT_SETTINGS: DEFAULT_ALERT_SETTINGS,
    sanitizeSevParams: sanitizeSevParams,
    sanitizeChartSettings: sanitizeChartSettings,
    sanitizeAlertSettings: sanitizeAlertSettings,
    mergeSettings: mergeSettings,
    // detectors + scan
    detectCRT: detectCRT, detectStoryline: detectStoryline,
    detectBreakout: detectBreakout, detectEngulfing: detectEngulfing,
    detectQM: detectQM, detectSNRC1: detectSNRC1, findDOL: findDOL,
    volumeConfirmation: volumeConfirmation, scan: scan,
    detectMSNRLevels: detectMSNRLevels, updateMSNRLevel: updateMSNRLevel,
    msnrEntryModel: msnrEntryModel,
    // backtest
    backtest: backtest, statsFor: statsFor,
    // utils
    tsec: tsec, swings: swings, atrValue: atrValue, inferDuration: inferDuration,
    staleInfo: staleInfo,
    liveStreamSpec: liveStreamSpec, parseLiveMessage: parseLiveMessage,
    applyLiveTick: applyLiveTick, mergeLiveCandles: mergeLiveCandles
  };
});
