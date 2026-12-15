/*
 * GET /api/candles?source=deriv|stooq|oanda|saxo|forexcom|pepperstone|binance|coinbase|kraken|okx|kucoin|gate|mexc|bitstamp|bybit
 *                  &symbol=BTCUSDT&tf=M15&limit=300
 *
 * Public candle proxy for the SEV chart. No tokens, no account access,
 * no trading and no scraping of private broker terminals: every source
 * below is the provider's documented public market-data endpoint.
 * Deriv covers synthetics/forex/indices/metals; the crypto exchanges
 * cover spot crypto so the same canonical asset can be compared across
 * providers. USD and USDT quotes are labelled separately and are not
 * treated as identical.
 *
 * Returns { candles: [{time,open,high,low,close,volume,takerBuyVolume?,delta?}],
 * source, provider, symbol, tf }. Only Binance carries taker-buy volume
 * in this integration; delta is never fabricated for other providers.
 * time = epoch seconds (candle open time). The final candle may still be
 * forming; consumers that need closed candles only should drop it.
 * Live layer: public feeds stream tick-by-tick in the browser over
 * WebSocket; credential brokers are refreshed by the chart with
 * &live=1 (cache-bypassing, serverTime + forming flag) every few
 * seconds so account tokens never reach the browser.
 * Node stdlib + global fetch / WebSocket only.
 */
'use strict';

// tf label -> [binance interval, deriv granularity seconds, cache s-maxage]
const TIMEFRAMES = {
  W1: ['1w', 604800, 86400],
  D1: ['1d', 86400, 3600],
  H12: ['12h', 43200, 1800],
  H6: ['6h', 21600, 1200],
  H4: ['4h', 14400, 900],
  H2: ['2h', 7200, 600],
  H1: ['1h', 3600, 300],
  M30: ['30m', 1800, 120],
  M15: ['15m', 900, 60],
  M5: ['5m', 300, 30],
  M3: ['3m', 180, 20],
  M1: ['1m', 60, 10],
};
const TF_SECONDS = Object.fromEntries(
  Object.entries(TIMEFRAMES).map(([tf, v]) => [tf, v[1]]));
const { resolveAccess, requiredTierForMarketData, accessError, TIER_RANK } =
  require('../lib/access');

const PROVIDERS = {
  deriv: { label: 'Deriv', quote: 'broker feed', volume: false, delta: false,
    note: 'Synthetics, forex, indices and metals. No reliable volume.' },
  binance: { label: 'Binance', quote: 'USDT', volume: true, delta: true,
    note: 'Spot USDT with real taker-buy volume/delta.' },
  coinbase: { label: 'Coinbase', quote: 'USD', volume: true, delta: false,
    note: 'Spot USD. H4 is aggregated from H1 (no native 4h granularity).' },
  kraken: { label: 'Kraken', quote: 'USD', volume: true, delta: false,
    note: 'Spot USD. Public OHLC returns at most 720 candles.' },
  okx: { label: 'OKX', quote: 'USDT', volume: true, delta: false,
    note: 'Spot USDT.' },
  kucoin: { label: 'KuCoin', quote: 'USDT', volume: true, delta: false,
    note: 'Spot USDT.' },
  gate: { label: 'Gate.io', quote: 'USDT', volume: true, delta: false,
    note: 'Spot USDT.' },
  mexc: { label: 'MEXC', quote: 'USDT', volume: true, delta: false,
    note: 'Spot USDT.' },
  bitstamp: { label: 'Bitstamp', quote: 'USD', volume: true, delta: false,
    note: 'Spot USD; smaller pair list than USDT exchanges.' },
  bybit: { label: 'Bybit', quote: 'USDT', volume: true, delta: false,
    note: 'Spot USDT. Public endpoint may be region-restricted (403).' },
  stooq: { label: 'Stooq', quote: 'public delayed', volume: true, delta: false,
    note: 'Public delayed forex/metals/indices/commodity futures CSV feed. Optional STOOQ_API_KEY (free captcha-issued key) avoids CSV 403s.' },
  oanda: { label: 'OANDA', quote: 'broker feed', volume: true, delta: false,
    note: 'OANDA v20 REST. Needs OANDA_API_TOKEN (practice or live account token).' },
  saxo: { label: 'Saxo', quote: 'broker feed', volume: false, delta: false,
    note: 'Saxo OpenAPI. Needs SAXO_ACCESS_TOKEN (SIM 24h) or SAXO_APP_KEY+SAXO_APP_SECRET+SAXO_REFRESH_TOKEN (OAuth).' },
  forexcom: { label: 'FOREX.com', quote: 'broker feed', volume: false, delta: false,
    note: 'FOREX.com/StoneX CIAPI. Needs FOREXCOM_USERNAME/PASSWORD/APP_KEY.' },
  pepperstone: { label: 'Pepperstone (cTrader)', quote: 'broker feed', volume: true, delta: false,
    note: 'Pepperstone via cTrader Open API. Needs CTRADER_CLIENT_ID/SECRET/ACCESS_TOKEN/ACCOUNT_ID.' },
};

const BINANCE_HOSTS = ['https://data-api.binance.vision', 'https://api.binance.com'];
const DERIV_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';

// Allowlist patterns — anything else is rejected before any upstream call.
const DERIV_PATTERNS = [
  /^R_(10|25|50|75|100)$/,                 // Volatility indices
  /^1HZ(10|25|50|75|100)V$/,               // Volatility (1s) indices
  /^(BOOM|CRASH)(300|500|1000)$/,          // Boom / Crash
  /^frx[A-Z]{6}$/,                         // forex + metals (frxEURUSD, frxXAUUSD)
  /^OTC_[A-Z0-9]{2,10}$/,                  // indices (OTC_GDAXI=GER40, OTC_NDX, OTC_DJI…)
  /^stpRNG$/,                              // Step Index
];
const SYMBOL_PATTERNS = {
  binance: /^[A-Z0-9]{5,20}$/,
  bybit: /^[A-Z0-9]{5,20}$/,
  mexc: /^[A-Z0-9]{5,20}$/,
  coinbase: /^[A-Z0-9]{2,15}-[A-Z0-9]{2,10}$/,
  okx: /^[A-Z0-9]{2,15}-[A-Z0-9]{2,10}$/,
  kucoin: /^[A-Z0-9]{2,15}-[A-Z0-9]{2,10}$/,
  kraken: /^[A-Z0-9]{5,20}$/,
  gate: /^[A-Z0-9]{2,15}_[A-Z0-9]{2,10}$/,
  bitstamp: /^[a-z0-9]{5,20}$/,
  stooq: /^(\^[a-z0-9]{2,10}|[a-z0-9]{2,12}(\.[a-z])?)$/,
  oanda: /^[A-Z0-9]{2,10}_[A-Z]{3}$/,
  saxo: /^[A-Z0-9]{3,12}$/,
  forexcom: /^[A-Z0-9]{2,10}(\/[A-Z]{3})?$/,
  pepperstone: /^[A-Z0-9]{3,12}$/,
};

function validSymbol(source, symbol) {
  if (typeof symbol !== 'string' || !symbol) return false;
  if (source === 'deriv') return DERIV_PATTERNS.some((re) => re.test(symbol));
  const re = SYMBOL_PATTERNS[source];
  return !!re && re.test(symbol);
}

function cleanCandles(rows) {
  const byTime = new Map();
  for (const c of rows || []) {
    if (!c || ![c.time, c.open, c.high, c.low, c.close].every(Number.isFinite)) continue;
    if (c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close)) continue;
    byTime.set(c.time, { ...c, volume: Number(c.volume) || 0 });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

async function fetchJson(url, label, options = {}) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15000),
    ...options,
    headers: { accept: 'application/json', 'user-agent': 'SEV-Radar/1.0',
      ...(options.headers || {}) },
  });
  if (!res.ok) throw new Error(`${label} HTTP ${res.status}`);
  return res.json();
}
class SetupRequired extends Error {
  constructor(missing) { super('setup_required: ' + missing.join(', '));
    this.code = 'setup_required'; this.missing = missing; }
}
function needEnv(env, names) {
  const missing = names.filter((n) => !env[n]);
  if (missing.length) throw new SetupRequired(missing);
}

// ------------------------------------------------------------- Binance
function parseBinanceKlines(raw) {
  if (!Array.isArray(raw)) throw new Error('unexpected Binance response');
  return cleanCandles(raw.map((r) => {
    const volume = Number(r[5]) || 0;
    const takerBuyVolume = r.length > 9 ? Number(r[9]) : NaN;
    const c = {
      time: Math.floor(Number(r[0]) / 1000),
      open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
      close: Number(r[4]), volume,
    };
    if (Number.isFinite(takerBuyVolume) && volume > 0) {
      c.takerBuyVolume = takerBuyVolume;
      c.takerSellVolume = volume - takerBuyVolume;
      c.delta = 2 * takerBuyVolume - volume;
    }
    return c;
  }));
}

async function fetchBinance(symbol, interval, limit) {
  const qs = new URLSearchParams({ symbol, interval, limit: String(limit) });
  let lastErr = null;
  for (const host of BINANCE_HOSTS) {
    try {
      const candles = parseBinanceKlines(
        await fetchJson(`${host}/api/v3/klines?${qs}`, host));
      if (!candles.length) throw new Error(`${host}: empty klines`);
      return candles;
    } catch (err) { lastErr = err; }
  }
  throw new Error(`Binance feed failed — ${lastErr && lastErr.message}`);
}

// --------------------------------------------------------------- Deriv
function parseDerivCandles(msg) {
  const rows = (msg && msg.candles) || [];
  return cleanCandles(rows.map((c) => ({
    time: Number(c.epoch),
    open: Number(c.open), high: Number(c.high), low: Number(c.low),
    close: Number(c.close),
    volume: 0, // Deriv synthetics carry no reliable volume
  })));
}

function fetchDeriv(symbol, granularity, limit) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined') {
      reject(new Error('global WebSocket unavailable in this Node runtime'));
      return;
    }
    let settled = false;
    const ws = new WebSocket(DERIV_WS_URL);
    const timer = setTimeout(() => finish(new Error('Deriv WS timeout')), 12000);
    function finish(err, candles) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { if (ws.terminate) ws.terminate(); else ws.close(); } catch (_) { /* already closed */ }
      if (err) reject(err); else resolve(candles);
    }
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        ticks_history: symbol, style: 'candles',
        granularity, count: limit, end: 'latest', req_id: 1,
      }));
    });
    ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch (_) { return; }
      if (msg.error) {
        finish(new Error(`Deriv: ${msg.error.message || msg.error.code || 'error'}`));
        return;
      }
      if (msg.msg_type === 'candles' || Array.isArray(msg.candles)) {
        const candles = parseDerivCandles(msg);
        if (!candles.length) finish(new Error(`Deriv: no candles for ${symbol}`));
        else finish(null, candles);
      }
    });
    ws.addEventListener('error', () => finish(new Error('Deriv WS connection error')));
    ws.addEventListener('close', () => {
      if (!settled) finish(new Error('Deriv WS closed before candles arrived'));
    });
  });
}

// ------------------------------------------------------------ Coinbase
// Rows: [time, low, high, open, close, volume], newest first, max 300.
function parseCoinbaseCandles(raw) {
  if (!Array.isArray(raw)) throw new Error('unexpected Coinbase response');
  return cleanCandles(raw.map((r) => ({
    time: Number(r[0]), low: Number(r[1]), high: Number(r[2]),
    open: Number(r[3]), close: Number(r[4]), volume: Number(r[5]) || 0,
  })));
}

function aggregateCandles(candles, bucketSeconds) {
  const buckets = new Map();
  for (const c of cleanCandles(candles)) {
    const t = Math.floor(c.time / bucketSeconds) * bucketSeconds;
    const b = buckets.get(t);
    if (!b) {
      buckets.set(t, { time: t, open: c.open, high: c.high, low: c.low,
        close: c.close, volume: c.volume || 0 });
    } else {
      b.high = Math.max(b.high, c.high);
      b.low = Math.min(b.low, c.low);
      b.close = c.close;
      b.volume += c.volume || 0;
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

async function fetchCoinbase(symbol, tf, limit) {
  // Native granularities only: 60/300/900/3600/21600/86400. Aggregate
  // the nearest smaller native granularity for M3/M30/H2/H4/H12/W1.
  const native = { M1: 60, M3: 60, M5: 300, M15: 900, M30: 900,
    H1: 3600, H2: 3600, H4: 3600, H6: 21600, H12: 21600, D1: 86400,
    W1: 86400 };
  const granularity = native[tf];
  const ratio = TF_SECONDS[tf] / granularity;
  const wanted = Math.min(limit * ratio, 2100);
  const end = Math.floor(Date.now() / 1000 / granularity) * granularity;
  const start = end - (wanted - 1) * granularity;
  const chunks = [];
  for (let s = start; s <= end; s += 300 * granularity) {
    const e = Math.min(end, s + 299 * granularity);
    const qs = new URLSearchParams({
      granularity: String(granularity),
      start: new Date(s * 1000).toISOString(),
      end: new Date(e * 1000).toISOString(),
    });
    chunks.push(parseCoinbaseCandles(await fetchJson(
      `https://api.exchange.coinbase.com/products/${symbol}/candles?${qs}`,
      'Coinbase')));
  }
  let candles = cleanCandles(chunks.flat());
  if (ratio > 1) candles = aggregateCandles(candles, TF_SECONDS[tf]);
  return candles.slice(-limit);
}

// -------------------------------------------------------------- Kraken
const KRAKEN_INTERVALS = { M1: 1, M5: 5, M15: 15, M30: 30, H1: 60, H4: 240, D1: 1440, W1: 10080 };
// result: { PAIR: [[time,open,high,low,close,vwap,volume,count]], last }
function parseKrakenCandles(raw) {
  if (!raw || (Array.isArray(raw.error) && raw.error.length)) {
    throw new Error(`Kraken: ${(raw && raw.error && raw.error[0]) || 'error'}`);
  }
  const result = raw.result || {};
  const key = Object.keys(result).find((k) => k !== 'last');
  const rows = key ? result[key] : [];
  return cleanCandles((rows || []).map((r) => ({
    time: Number(r[0]), open: Number(r[1]), high: Number(r[2]),
    low: Number(r[3]), close: Number(r[4]), volume: Number(r[6]) || 0,
  })));
}

async function fetchKraken(symbol, tf, limit) {
  const baseTf = KRAKEN_INTERVALS[tf] ? tf
    : ({ M3: 'M1', H2: 'H1', H6: 'H1', H12: 'H4' })[tf];
  const qs = new URLSearchParams({
    pair: symbol, interval: String(KRAKEN_INTERVALS[baseTf]),
  });
  let candles = parseKrakenCandles(await fetchJson(
    `https://api.kraken.com/0/public/OHLC?${qs}`, 'Kraken'));
  if (baseTf !== tf) candles = aggregateCandles(candles, TF_SECONDS[tf]);
  return candles.slice(-Math.min(limit, 720));
}

// ----------------------------------------------------------------- OKX
const OKX_BARS = { M1: '1m', M3: '3m', M5: '5m', M15: '15m', M30: '30m', H1: '1H', H2: '2H', H4: '4H', H6: '6H', H12: '12H', D1: '1Dutc', W1: '1Wutc' };
// data rows newest first: [tsMs,open,high,low,close,vol,volCcy,volCcyQuote,confirm]
function parseOkxCandles(raw) {
  if (!raw || String(raw.code) !== '0') {
    throw new Error(`OKX: ${(raw && raw.msg) || 'error'}`);
  }
  return cleanCandles((raw.data || []).map((r) => ({
    time: Math.floor(Number(r[0]) / 1000), open: Number(r[1]),
    high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
    volume: Number(r[5]) || 0,
  })));
}

async function fetchOkx(symbol, tf, limit) {
  const all = [];
  let after = null; // ms timestamp: return candles older than this
  while (all.length < limit) {
    const qs = new URLSearchParams({
      instId: symbol, bar: OKX_BARS[tf],
      limit: String(Math.min(300, limit - all.length)),
    });
    if (after != null) qs.set('after', String(after));
    const page = parseOkxCandles(await fetchJson(
      `https://www.okx.com/api/v5/market/candles?${qs}`, 'OKX'));
    if (!page.length) break;
    all.push(...page);
    after = page[0].time * 1000;
    if (page.length < 2) break;
  }
  return cleanCandles(all).slice(-limit);
}

// -------------------------------------------------------------- KuCoin
const KUCOIN_TYPES = { M1: '1min', M3: '3min', M5: '5min', M15: '15min', M30: '30min', H1: '1hour', H2: '2hour', H4: '4hour', H6: '6hour', H12: '12hour', D1: '1day', W1: '1week' };
// data rows newest first: [time,open,close,high,low,volume,turnover]
function parseKucoinCandles(raw) {
  if (!raw || String(raw.code) !== '200000') {
    throw new Error(`KuCoin: ${(raw && raw.msg) || 'error'}`);
  }
  return cleanCandles((raw.data || []).map((r) => ({
    time: Number(r[0]), open: Number(r[1]), close: Number(r[2]),
    high: Number(r[3]), low: Number(r[4]), volume: Number(r[5]) || 0,
  })));
}

async function fetchKucoin(symbol, tf, limit) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - limit * TF_SECONDS[tf];
  const qs = new URLSearchParams({
    type: KUCOIN_TYPES[tf], symbol,
    startAt: String(start), endAt: String(end),
  });
  const candles = parseKucoinCandles(await fetchJson(
    `https://api.kucoin.com/api/v1/market/candles?${qs}`, 'KuCoin'));
  return candles.slice(-limit);
}

// ------------------------------------------------------------- Gate.io
const GATE_INTERVALS = { M1: '1m', M3: '3m', M5: '5m', M15: '15m', M30: '30m', H1: '1h', H4: '4h', D1: '1d', W1: '7d' };
// rows: [time, quoteVolume, close, high, low, open, baseVolume, closed]
function parseGateCandles(raw) {
  if (!Array.isArray(raw)) throw new Error('unexpected Gate.io response');
  return cleanCandles(raw.map((r) => ({
    time: Number(r[0]), close: Number(r[2]), high: Number(r[3]),
    low: Number(r[4]), open: Number(r[5]), volume: Number(r[6]) || 0,
  })));
}

async function fetchGate(symbol, tf, limit) {
  const baseTf = GATE_INTERVALS[tf] ? tf : ({ H2: 'H1', H6: 'H1', H12: 'H4' })[tf];
  const ratio = TF_SECONDS[tf] / TF_SECONDS[baseTf];
  const qs = new URLSearchParams({
    currency_pair: symbol, interval: GATE_INTERVALS[baseTf],
    limit: String(Math.min(limit * ratio, 1000)),
  });
  let candles = parseGateCandles(await fetchJson(
    `https://api.gateio.ws/api/v4/spot/candlesticks?${qs}`, 'Gate.io'));
  if (baseTf !== tf) candles = aggregateCandles(candles, TF_SECONDS[tf]);
  return candles.slice(-limit);
}

// ---------------------------------------------------------------- MEXC
const MEXC_INTERVALS = { M1: '1m', M3: '3m', M5: '5m', M15: '15m', M30: '30m', H1: '60m', H4: '4h', D1: '1d', W1: '1W' };
// rows: [openTimeMs,open,high,low,close,volume,closeTimeMs,quoteVolume]
function parseMexcCandles(raw) {
  if (!Array.isArray(raw)) throw new Error('unexpected MEXC response');
  return cleanCandles(raw.map((r) => ({
    time: Math.floor(Number(r[0]) / 1000), open: Number(r[1]),
    high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
    volume: Number(r[5]) || 0,
  })));
}

async function fetchMexc(symbol, tf, limit) {
  const baseTf = MEXC_INTERVALS[tf] ? tf : ({ H2: 'H1', H6: 'H1', H12: 'H4' })[tf];
  const ratio = TF_SECONDS[tf] / TF_SECONDS[baseTf];
  const qs = new URLSearchParams({
    symbol, interval: MEXC_INTERVALS[baseTf],
    limit: String(Math.min(limit * ratio, 1000)),
  });
  let candles = parseMexcCandles(await fetchJson(
    `https://api.mexc.com/api/v3/klines?${qs}`, 'MEXC'));
  if (baseTf !== tf) candles = aggregateCandles(candles, TF_SECONDS[tf]);
  return candles.slice(-limit);
}

// ------------------------------------------------------------ Bitstamp
function parseBitstampCandles(raw) {
  const rows = raw && raw.data && raw.data.ohlc;
  if (!Array.isArray(rows)) throw new Error('unexpected Bitstamp response');
  return cleanCandles(rows.map((r) => ({
    time: Number(r.timestamp), open: Number(r.open), high: Number(r.high),
    low: Number(r.low), close: Number(r.close), volume: Number(r.volume) || 0,
  })));
}

async function fetchBitstamp(symbol, tf, limit) {
  const qs = new URLSearchParams({
    step: String(TF_SECONDS[tf]), limit: String(Math.min(limit, 1000)),
  });
  return parseBitstampCandles(await fetchJson(
    `https://www.bitstamp.net/api/v2/ohlc/${symbol}/?${qs}`, 'Bitstamp'));
}

// --------------------------------------------------------------- Bybit
const BYBIT_INTERVALS = { M1: '1', M3: '3', M5: '5', M15: '15', M30: '30', H1: '60', H2: '120', H4: '240', H6: '360', H12: '720', D1: 'D', W1: 'W' };
// result.list newest first: [startMs,open,high,low,close,volume,turnover]
function parseBybitCandles(raw) {
  if (!raw || Number(raw.retCode) !== 0) {
    throw new Error(`Bybit: ${(raw && raw.retMsg) || 'error'}`);
  }
  const rows = (raw.result && raw.result.list) || [];
  return cleanCandles(rows.map((r) => ({
    time: Math.floor(Number(r[0]) / 1000), open: Number(r[1]),
    high: Number(r[2]), low: Number(r[3]), close: Number(r[4]),
    volume: Number(r[5]) || 0,
  })));
}

async function fetchBybit(symbol, tf, limit) {
  const qs = new URLSearchParams({
    category: 'spot', symbol, interval: BYBIT_INTERVALS[tf],
    limit: String(Math.min(limit, 1000)),
  });
  return parseBybitCandles(await fetchJson(
    `https://api.bybit.com/v5/market/kline?${qs}`, 'Bybit'));
}

// ------------------------------------------------- forex / CFD brokers
// OANDA, Saxo, FOREX.com and Pepperstone(cTrader) do NOT publish legal
// unauthenticated candle feeds: every one requires the account holder's
// own API credentials. These adapters read credentials only from server
// env vars and return 503 setup_required naming the missing vars until
// the owner configures them. No scraping, no geo-evasion, no fake data.

// Stooq public delayed CSV (forex, metals, indices, commodity futures).
function parseStooqCsv(text) {
  const lines = String(text || '').trim().split(/\r?\n/);
  if (lines.length < 2 || !/^date/i.test(lines[0])) {
    throw new Error('Stooq: unexpected response');
  }
  const head = lines[0].toLowerCase().split(',');
  const idx = (n) => head.indexOf(n);
  return cleanCandles(lines.slice(1).map((line) => {
    const r = line.split(',');
    const date = r[idx('date')]; const time = idx('time') >= 0 ? r[idx('time')] : '';
    const stamp = Date.parse(`${date}T${time || '00:00:00'}Z`);
    return { time: Math.floor(stamp / 1000), open: Number(r[idx('open')]),
      high: Number(r[idx('high')]), low: Number(r[idx('low')]),
      close: Number(r[idx('close')]),
      volume: idx('volume') >= 0 ? Number(r[idx('volume')]) || 0 : 0 };
  }));
}
async function fetchStooq(symbol, tf, limit, env = {}) {
  // Stooq intervals: 5 = 5-minute intraday, d = daily, w = weekly.
  const base = tf === 'W1' ? 'w' : (TF_SECONDS[tf] >= 86400 ? 'd' : '5');
  const qs = new URLSearchParams({ s: symbol, i: base });
  // Stooq's free captcha-issued key: appended as &apikey=... per its own
  // get_apikey instructions. Without it CSV downloads may return 403.
  if (env.STOOQ_API_KEY) qs.set('apikey', env.STOOQ_API_KEY);
  const res = await fetch(
    `https://stooq.com/q/d/l/?${qs}`,
    { signal: AbortSignal.timeout(15000),
      headers: { 'user-agent': 'SEV-Radar/1.0' } });
  if (!res.ok) throw new Error(`Stooq HTTP ${res.status}`);
  let candles = parseStooqCsv(await res.text());
  const baseSec = base === 'w' ? 604800 : base === 'd' ? 86400 : 300;
  if (TF_SECONDS[tf] > baseSec) candles = aggregateCandles(candles, TF_SECONDS[tf]);
  else if (TF_SECONDS[tf] < baseSec) {
    throw new Error(`Stooq intraday floor is M5; ${tf} unavailable on this feed`);
  }
  return candles.slice(-limit);
}

// OANDA v20 REST: GET /v3/instruments/{instrument}/candles
const OANDA_GRAN = { M1: 'M1', M3: 'M1', M5: 'M5', M15: 'M15', M30: 'M30',
  H1: 'H1', H2: 'H2', H4: 'H4', H6: 'H6', H12: 'H12', D1: 'D', W1: 'W' };
function parseOandaCandles(raw) {
  const rows = (raw && raw.candles) || [];
  return cleanCandles(rows.map((c) => {
    const m = c.mid || c.bid || c.ask || {};
    return { time: Math.floor(Date.parse(c.time) / 1000),
      open: Number(m.o), high: Number(m.h), low: Number(m.l),
      close: Number(m.c), volume: Number(c.volume) || 0 };
  }));
}
async function fetchOanda(symbol, tf, limit, env) {
  needEnv(env, ['OANDA_API_TOKEN']);
  const host = env.OANDA_ENV === 'live'
    ? 'https://api-fxtrade.oanda.com' : 'https://api-fxpractice.oanda.com';
  const baseTf = tf === 'M3' ? 'M1' : tf;
  const qs = new URLSearchParams({ price: 'M', granularity: OANDA_GRAN[tf],
    count: String(Math.min(limit * (tf === 'M3' ? 3 : 1), 5000)) });
  let candles = parseOandaCandles(await fetchJson(
    `${host}/v3/instruments/${symbol}/candles?${qs}`, 'OANDA',
    { headers: { authorization: `Bearer ${env.OANDA_API_TOKEN}` } }));
  if (baseTf !== tf) candles = aggregateCandles(candles, TF_SECONDS[tf]);
  return candles.slice(-limit);
}

// Saxo OpenAPI: resolve keyword -> Uic/AssetType, then /chart/v3/charts.
function parseSaxoCandles(raw) {
  const rows = (raw && raw.Data) || [];
  return cleanCandles(rows.map((c) => ({
    time: Math.floor(Date.parse(c.Time) / 1000),
    open: Number(c.Open != null ? c.Open : c.OpenBid),
    high: Number(c.High != null ? c.High : c.HighBid),
    low: Number(c.Low != null ? c.Low : c.LowBid),
    close: Number(c.Close != null ? c.Close : c.CloseBid),
    volume: Number(c.Volume) || 0,
  })));
}
let saxoTokenCache = { token: null, expiresAt: 0 };
async function saxoAccessToken(env) {
  if (env.SAXO_ACCESS_TOKEN) return env.SAXO_ACCESS_TOKEN;
  needEnv(env, ['SAXO_APP_KEY', 'SAXO_APP_SECRET', 'SAXO_REFRESH_TOKEN']);
  if (saxoTokenCache.token && Date.now() < saxoTokenCache.expiresAt) {
    return saxoTokenCache.token;
  }
  const authHost = env.SAXO_ENV === 'live'
    ? 'https://live.logonvalidation.net' : 'https://sim.logonvalidation.net';
  const basic = Buffer.from(
    `${env.SAXO_APP_KEY}:${env.SAXO_APP_SECRET}`).toString('base64');
  const data = await fetchJson(`${authHost}/token`, 'Saxo token', {
    method: 'POST',
    headers: { authorization: `Basic ${basic}`,
      'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'refresh_token',
      refresh_token: env.SAXO_REFRESH_TOKEN }).toString(),
  });
  if (!data || !data.access_token) throw new Error('Saxo: token refresh failed');
  saxoTokenCache = { token: data.access_token,
    expiresAt: Date.now() + Math.max(60, (Number(data.expires_in) || 1200) - 60) * 1000 };
  return saxoTokenCache.token;
}
async function fetchSaxo(symbol, tf, limit, env) {
  const host = env.SAXO_ENV === 'live'
    ? 'https://gateway.saxobank.com/openapi'
    : 'https://gateway.saxobank.com/sim/openapi';
  const headers = { authorization: `Bearer ${await saxoAccessToken(env)}` };
  const search = await fetchJson(
    `${host}/ref/v1/instruments?Keywords=${encodeURIComponent(symbol)}` +
    '&AssetTypes=FxSpot,CfdOnIndex,CfdOnFutures,CfdOnStock,ContractFutures',
    'Saxo instruments', { headers });
  const rows = (search && search.Data) || [];
  const hit = rows.find((r) => String(r.Symbol).replace(/[^A-Z0-9]/gi, '')
    .toUpperCase() === symbol) || rows[0];
  if (!hit) throw new Error(`Saxo: instrument ${symbol} not found`);
  const horizon = Math.max(1, Math.round(TF_SECONDS[tf] / 60));
  const qs = new URLSearchParams({ Uic: String(hit.Identifier),
    AssetType: hit.AssetType, Horizon: String(horizon),
    Count: String(Math.min(limit, 1200)), Mode: 'UpTo',
    Time: new Date().toISOString() });
  return parseSaxoCandles(await fetchJson(
    `${host}/chart/v3/charts?${qs}`, 'Saxo chart', { headers })).slice(-limit);
}

// FOREX.com / StoneX CIAPI: session login, market search, bar history.
function parseForexcomBars(raw) {
  const rows = (raw && (raw.PriceBars || raw.priceBars)) || [];
  return cleanCandles(rows.map((b) => {
    const m = String(b.BarDate || b.barDate || '').match(/(\d{10,})/);
    return { time: m ? Math.floor(Number(m[1]) / 1000)
        : Math.floor(Date.parse(b.BarDate) / 1000),
      open: Number(b.Open), high: Number(b.High), low: Number(b.Low),
      close: Number(b.Close), volume: 0 };
  }));
}
async function fetchForexcom(symbol, tf, limit, env) {
  needEnv(env, ['FOREXCOM_USERNAME', 'FOREXCOM_PASSWORD', 'FOREXCOM_APP_KEY']);
  const host = env.FOREXCOM_HOST || 'https://ciapi.cityindex.com/TradingAPI';
  const session = await fetchJson(`${host}/session`, 'FOREX.com session', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ UserName: env.FOREXCOM_USERNAME,
      Password: env.FOREXCOM_PASSWORD, AppKey: env.FOREXCOM_APP_KEY }),
  });
  const token = session && (session.Session || session.session);
  if (!token) throw new Error('FOREX.com: session login failed');
  const headers = { session: token, username: env.FOREXCOM_USERNAME };
  const name = symbol.includes('/') ? symbol
    : symbol.length === 6 ? `${symbol.slice(0, 3)}/${symbol.slice(3)}` : symbol;
  const found = await fetchJson(
    `${host}/market/search?MarketName=${encodeURIComponent(name)}&MaxResults=10`,
    'FOREX.com market search', { headers });
  const markets = (found && (found.Markets || found.markets)) || [];
  const hit = markets.find((m) => String(m.Name || m.name || '')
    .replace(/\s/g, '').toUpperCase() === name.replace('/', '')) || markets[0];
  if (!hit) throw new Error(`FOREX.com: market ${name} not found`);
  const interval = TF_SECONDS[tf] >= 604800 ? ['WEEK', 1]
    : TF_SECONDS[tf] >= 86400 ? ['DAY', 1]
    : TF_SECONDS[tf] >= 3600 ? ['HOUR', TF_SECONDS[tf] / 3600]
    : ['MINUTE', Math.max(1, TF_SECONDS[tf] / 60)];
  const qs = new URLSearchParams({ PriceType: 'MID', Interval: interval[0],
    Span: String(interval[1]), PriceBars: String(Math.min(limit, 4000)) });
  const id = hit.MarketId || hit.marketId || hit.Id;
  return parseForexcomBars(await fetchJson(
    `${host}/market/${id}/barhistory?${qs}`, 'FOREX.com barhistory',
    { headers })).slice(-limit);
}

// Pepperstone via cTrader Open API (JSON over WebSocket).
// Payload types: 2100 app auth, 2102 account auth, 2114 symbols list,
// 2137 get trendbars. Prices are integers scaled by 100000.
const CTRADER_PERIOD = { M1: 1, M5: 5, M15: 7, M30: 8, H1: 9, H4: 10,
  H12: 11, D1: 12, W1: 13 };
function parseCtraderTrendbars(rows) {
  return cleanCandles((rows || []).map((b) => {
    const low = Number(b.low) / 100000;
    return { time: Math.floor(Number(b.utcTimestampInMinutes) * 60),
      open: low + Number(b.deltaOpen || 0) / 100000,
      high: low + Number(b.deltaHigh || 0) / 100000, low,
      close: low + Number(b.deltaClose || 0) / 100000,
      volume: Number(b.volume) || 0 };
  }));
}
function fetchPepperstone(symbol, tf, limit, env) {
  needEnv(env, ['CTRADER_CLIENT_ID', 'CTRADER_CLIENT_SECRET',
    'CTRADER_ACCESS_TOKEN', 'CTRADER_ACCOUNT_ID']);
  const baseTf = CTRADER_PERIOD[tf] ? tf
    : ({ M3: 'M1', H2: 'H1', H6: 'H1' })[tf];
  const url = env.CTRADER_ENV === 'live'
    ? 'wss://live.ctraderapi.com:5036' : 'wss://demo.ctraderapi.com:5036';
  const accountId = Number(env.CTRADER_ACCOUNT_ID);
  return new Promise((resolve, reject) => {
    if (typeof WebSocket === 'undefined') {
      reject(new Error('global WebSocket unavailable in this Node runtime'));
      return;
    }
    let settled = false; let seq = 0;
    const ws = new WebSocket(url);
    const timer = setTimeout(() => finish(new Error('cTrader WS timeout')), 20000);
    function finish(err, candles) {
      if (settled) return; settled = true; clearTimeout(timer);
      try { ws.close(); } catch (_) { /* closed */ }
      if (err) reject(err); else resolve(candles);
    }
    function send(payloadType, payload) {
      ws.send(JSON.stringify({ payloadType, payload,
        clientMsgId: String(++seq) }));
    }
    ws.addEventListener('open', () => send(2100, {
      clientId: env.CTRADER_CLIENT_ID, clientSecret: env.CTRADER_CLIENT_SECRET }));
    ws.addEventListener('message', (event) => {
      let msg; try { msg = JSON.parse(String(event.data)); } catch (_) { return; }
      const p = msg.payload || {};
      if (msg.payloadType === 2142 || p.errorCode) {
        finish(new Error(`cTrader: ${p.description || p.errorCode || 'error'}`));
        return;
      }
      if (msg.payloadType === 2101) {
        send(2102, { ctidTraderAccountId: accountId,
          accessToken: env.CTRADER_ACCESS_TOKEN });
      } else if (msg.payloadType === 2103) {
        send(2114, { ctidTraderAccountId: accountId,
          includeArchivedSymbols: false });
      } else if (msg.payloadType === 2115) {
        const hit = (p.symbol || []).find((s) =>
          String(s.symbolName).replace(/[^A-Z0-9]/gi, '').toUpperCase() === symbol);
        if (!hit) { finish(new Error(`Pepperstone: symbol ${symbol} not on account`)); return; }
        const to = Date.now();
        send(2137, { ctidTraderAccountId: accountId, symbolId: hit.symbolId,
          period: CTRADER_PERIOD[baseTf],
          fromTimestamp: to - limit * TF_SECONDS[tf] * 1000 * 2,
          toTimestamp: to, count: Math.min(limit * 2, 5000) });
      } else if (msg.payloadType === 2138) {
        let candles = parseCtraderTrendbars(p.trendbar);
        if (baseTf !== tf) candles = aggregateCandles(candles, TF_SECONDS[tf]);
        candles = candles.slice(-limit);
        if (!candles.length) finish(new Error('Pepperstone: no trendbars'));
        else finish(null, candles);
      }
    });
    ws.addEventListener('error', () => finish(new Error('cTrader WS connection error')));
    ws.addEventListener('close', () => {
      if (!settled) finish(new Error('cTrader WS closed early'));
    });
  });
}

const FETCHERS = {
  coinbase: fetchCoinbase, kraken: fetchKraken, okx: fetchOkx,
  kucoin: fetchKucoin, gate: fetchGate, mexc: fetchMexc,
  bitstamp: fetchBitstamp, bybit: fetchBybit, stooq: fetchStooq,
  oanda: fetchOanda, saxo: fetchSaxo, forexcom: fetchForexcom,
  pepperstone: fetchPepperstone,
};


// ------------------------------------------------- premium market data
// Depth / trades / funding / options / global. Public endpoints only;
// unavailable combinations return an honest 502/400, never invented data.
function levels(rows) {
  return (rows || []).slice(0, 20).map((r) => ({
    price: Number(r[0]), amount: Number(r[1]),
  })).filter((r) => Number.isFinite(r.price) && Number.isFinite(r.amount));
}
async function fetchDepth(source, symbol) {
  if (source === 'binance') {
    let lastErr = null;
    for (const host of BINANCE_HOSTS) {
      try {
        const raw = await fetchJson(`${host}/api/v3/depth?symbol=${symbol}&limit=20`, host);
        return { bids: levels(raw.bids), asks: levels(raw.asks) };
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }
  if (source === 'coinbase') {
    const raw = await fetchJson(
      `https://api.exchange.coinbase.com/products/${symbol}/book?level=2`, 'Coinbase');
    return { bids: levels(raw.bids), asks: levels(raw.asks) };
  }
  if (source === 'kraken') {
    const raw = await fetchJson(
      `https://api.kraken.com/0/public/Depth?pair=${symbol}&count=20`, 'Kraken');
    if (raw.error && raw.error.length) throw new Error('Kraken: ' + raw.error[0]);
    const book = Object.values(raw.result || {})[0] || {};
    return { bids: levels(book.bids), asks: levels(book.asks) };
  }
  if (source === 'okx') {
    const raw = await fetchJson(
      `https://www.okx.com/api/v5/market/books?instId=${symbol}&sz=20`, 'OKX');
    if (String(raw.code) !== '0') throw new Error('OKX: ' + raw.msg);
    const book = (raw.data || [])[0] || {};
    return { bids: levels(book.bids), asks: levels(book.asks) };
  }
  if (source === 'kucoin') {
    const raw = await fetchJson(
      `https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=${symbol}`, 'KuCoin');
    if (String(raw.code) !== '200000') throw new Error('KuCoin: ' + raw.msg);
    return { bids: levels(raw.data && raw.data.bids), asks: levels(raw.data && raw.data.asks) };
  }
  if (source === 'gate') {
    const raw = await fetchJson(
      `https://api.gateio.ws/api/v4/spot/order_book?currency_pair=${symbol}&limit=20`, 'Gate.io');
    return { bids: levels(raw.bids), asks: levels(raw.asks) };
  }
  if (source === 'mexc') {
    const raw = await fetchJson(
      `https://api.mexc.com/api/v3/depth?symbol=${symbol}&limit=20`, 'MEXC');
    return { bids: levels(raw.bids), asks: levels(raw.asks) };
  }
  if (source === 'bitstamp') {
    const raw = await fetchJson(
      `https://www.bitstamp.net/api/v2/order_book/${symbol}/`, 'Bitstamp');
    return { bids: levels(raw.bids), asks: levels(raw.asks) };
  }
  if (source === 'bybit') {
    const raw = await fetchJson(
      `https://api.bybit.com/v5/market/orderbook?category=spot&symbol=${symbol}&limit=20`, 'Bybit');
    if (Number(raw.retCode) !== 0) throw new Error('Bybit: ' + raw.retMsg);
    return { bids: levels(raw.result && raw.result.b), asks: levels(raw.result && raw.result.a) };
  }
  throw new Error(`depth not available on ${source} public feed`);
}

async function fetchTrades(source, symbol) {
  if (source === 'binance') {
    let lastErr = null;
    for (const host of BINANCE_HOSTS) {
      try {
        const raw = await fetchJson(`${host}/api/v3/aggTrades?symbol=${symbol}&limit=30`, host);
        return raw.map((r) => ({ time: Math.floor(r.T / 1000), price: Number(r.p),
          amount: Number(r.q), side: r.m ? 'sell' : 'buy' })).reverse();
      } catch (e) { lastErr = e; }
    }
    throw lastErr;
  }
  if (source === 'coinbase') {
    const raw = await fetchJson(
      `https://api.exchange.coinbase.com/products/${symbol}/trades?limit=30`, 'Coinbase');
    return raw.map((r) => ({ time: Math.floor(Date.parse(r.time) / 1000),
      price: Number(r.price), amount: Number(r.size), side: r.side }));
  }
  if (source === 'kraken') {
    const raw = await fetchJson(
      `https://api.kraken.com/0/public/Trades?pair=${symbol}&count=30`, 'Kraken');
    if (raw.error && raw.error.length) throw new Error('Kraken: ' + raw.error[0]);
    const rows = Object.entries(raw.result || {}).find(([k]) => k !== 'last');
    return ((rows && rows[1]) || []).map((r) => ({ time: Math.floor(Number(r[2])),
      price: Number(r[0]), amount: Number(r[1]), side: r[3] === 'b' ? 'buy' : 'sell' })).reverse();
  }
  if (source === 'okx') {
    const raw = await fetchJson(
      `https://www.okx.com/api/v5/market/trades?instId=${symbol}&limit=30`, 'OKX');
    if (String(raw.code) !== '0') throw new Error('OKX: ' + raw.msg);
    return (raw.data || []).map((r) => ({ time: Math.floor(Number(r.ts) / 1000),
      price: Number(r.px), amount: Number(r.sz), side: r.side }));
  }
  throw new Error(`trades tape not available on ${source} in this integration`);
}

async function fetchFunding(source, symbol) {
  // symbol is the perpetual/swap instrument, e.g. BTC-USDT-SWAP (OKX)
  // or BTCUSDT (Bybit/Binance). Spot funding does not exist — labelled.
  if (source === 'okx') {
    const raw = await fetchJson(
      `https://www.okx.com/api/v5/public/funding-rate?instId=${symbol}`, 'OKX');
    if (String(raw.code) !== '0') throw new Error('OKX: ' + raw.msg);
    const r = (raw.data || [])[0] || {};
    return { instrument: symbol, fundingRate: Number(r.fundingRate),
      nextFundingTime: r.fundingTime ? Math.floor(Number(r.fundingTime) / 1000) : null,
      note: 'Perpetual swap funding, not spot.' };
  }
  if (source === 'bybit') {
    const raw = await fetchJson(
      `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${symbol}`, 'Bybit');
    if (Number(raw.retCode) !== 0) throw new Error('Bybit: ' + raw.retMsg);
    const r = ((raw.result && raw.result.list) || [])[0] || {};
    return { instrument: symbol, fundingRate: Number(r.fundingRate),
      markPrice: Number(r.markPrice), openInterest: Number(r.openInterest),
      nextFundingTime: r.nextFundingTime ? Math.floor(Number(r.nextFundingTime) / 1000) : null,
      note: 'Linear perpetual funding/open interest, not spot.' };
  }
  if (source === 'binance') {
    const raw = await fetchJson(
      `https://fapi.binance.com/fapi/v1/premiumIndex?symbol=${symbol}`, 'Binance futures');
    return { instrument: symbol, fundingRate: Number(raw.lastFundingRate),
      markPrice: Number(raw.markPrice),
      nextFundingTime: raw.nextFundingTime ? Math.floor(Number(raw.nextFundingTime) / 1000) : null,
      note: 'USD-M perpetual funding, not spot. Endpoint may be region-restricted.' };
  }
  throw new Error(`funding not available on ${source} in this integration`);
}

async function fetchOptions(currency, instrument) {
  if (!/^(BTC|ETH)$/.test(currency)) throw new Error('options currency must be BTC or ETH');
  const Features = require('../lib/features');
  // Single-instrument ticker: the only public Deribit endpoint carrying
  // greeks. Instrument name is strictly validated before it reaches the URL.
  if (instrument) {
    if (!Features.parseDeribitInstrument(instrument) ||
        !instrument.startsWith(currency + '-')) {
      throw new Error('options instrument invalid for currency');
    }
    const raw = await fetchJson(
      'https://www.deribit.com/api/v2/public/ticker?instrument_name=' +
        encodeURIComponent(instrument), 'Deribit');
    const r = raw.result || {};
    const g = r.greeks || {};
    return { currency, ticker: {
      instrument, bid: r.best_bid_price, ask: r.best_ask_price,
      mark: r.mark_price, markIv: r.mark_iv, bidIv: r.bid_iv, askIv: r.ask_iv,
      openInterest: r.open_interest, underlying: r.underlying_price,
      indexPrice: r.index_price, interestRate: r.interest_rate,
      greeks: { delta: g.delta, gamma: g.gamma, vega: g.vega,
        theta: g.theta, rho: g.rho },
    }, note: 'Deribit public ticker; greeks/IV as reported by Deribit, prices in coin terms.' };
  }
  const raw = await fetchJson(
    `https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=${currency}&kind=option`,
    'Deribit');
  const all = raw.result || [];
  const rows = all.slice()
    .sort((a, b) => (b.open_interest || 0) - (a.open_interest || 0)).slice(0, 30)
    .map((r) => ({ instrument: r.instrument_name, bid: r.bid_price, ask: r.ask_price,
      mark: r.mark_price, markIv: r.mark_iv, openInterest: r.open_interest,
      volume: r.volume, underlying: r.underlying_price }));
  // Full chain grouped expiry -> strike, with put/call OI ratio, average
  // IV and approximate max pain. Greeks need the per-instrument ticker
  // above (book summaries do not carry them) — labelled, not invented.
  const chain = Features.shapeOptionsChain(all);
  return { currency, options: rows, chain,
    expiries: chain.map((c) => c.expiry),
    note: 'Deribit public option chain; prices in coin terms as reported. ' +
      'Select an instrument for greeks (per-instrument ticker).' };
}

async function fetchGlobal() {
  const raw = await fetchJson('https://api.coingecko.com/api/v3/global', 'CoinGecko');
  const d = raw.data || {};
  return {
    activeCryptocurrencies: d.active_cryptocurrencies,
    markets: d.markets,
    totalMarketCapUsd: d.total_market_cap && d.total_market_cap.usd,
    totalVolumeUsd: d.total_volume && d.total_volume.usd,
    marketCapChange24hPct: d.market_cap_change_percentage_24h_usd,
    btcDominancePct: d.market_cap_percentage && d.market_cap_percentage.btc,
    ethDominancePct: d.market_cap_percentage && d.market_cap_percentage.eth,
    note: 'CoinGecko public global aggregate; may be rate-limited.',
  };
}

async function handler(req, res, env = process.env) {
  const send = (status, payload, cacheSeconds, privateCache) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json; charset=utf-8');
    res.setHeader('cache-control', privateCache
      ? 'private, no-store'
      : cacheSeconds
        ? `public, s-maxage=${cacheSeconds}, stale-while-revalidate=${cacheSeconds * 2}`
        : 'no-store');
    res.end(JSON.stringify(payload));
  };

  if (req.method && req.method !== 'GET') {
    return send(405, { error: 'method not allowed' });
  }

  let params;
  try {
    params = new URL(req.url, 'http://localhost').searchParams;
  } catch (_) {
    return send(400, { error: 'bad request URL' });
  }
  const mode = (params.get('mode') || 'candles').toLowerCase();
  const source = (params.get('source') || '').toLowerCase();
  const symbol = params.get('symbol') || '';
  const tf = (params.get('tf') || 'M15').toUpperCase();
  const live = params.get('live') === '1';
  let limit = parseInt(params.get('limit') || '300', 10);
  if (!Number.isFinite(limit)) limit = 300;
  limit = Math.max(10, Math.min(1000, limit));

  if (!['candles', 'depth', 'trades', 'funding', 'options', 'global'].includes(mode)) {
    return send(400, { error: 'mode must be candles, depth, trades, funding, options or global' });
  }
  if (mode === 'options' && source !== 'deribit') {
    return send(400, { error: 'options source must be deribit' });
  }
  if (mode === 'global' && source !== 'coingecko') {
    return send(400, { error: 'global source must be coingecko' });
  }
  if (!['options', 'global'].includes(mode) && !PROVIDERS[source]) {
    return send(400, {
      error: `source must be one of ${Object.keys(PROVIDERS).join(', ')}`,
    });
  }
  if (mode === 'candles' && !TIMEFRAMES[tf]) {
    return send(400, { error: `tf must be one of ${Object.keys(TIMEFRAMES).join(', ')}` });
  }
  const fundingSymbolOk = /^[A-Z0-9]{2,15}(-[A-Z0-9]{2,10}){0,2}$/.test(symbol);
  if (mode === 'funding' && !fundingSymbolOk) {
    return send(400, { error: 'funding symbol not allowed' });
  }
  if (mode === 'options' && !/^(BTC|ETH)$/.test(symbol)) {
    return send(400, { error: 'options symbol must be BTC or ETH' });
  }
  if (['candles', 'depth', 'trades'].includes(mode) && !validSymbol(source, symbol)) {
    return send(400, { error: `symbol not allowed for source ${source}` });
  }

  // Server-side paid-tier gate. Free basic chart stays public/cacheable;
  // premium responses are private/no-store so a CDN cannot share them.
  const requiredTier = requiredTierForMarketData({ source, tf, limit, mode });
  let access = null;
  if (requiredTier !== 'free') {
    try {
      access = await resolveAccess(req, env);
    } catch (err) {
      if (err && (err.code === 'setup_required' || err.name === 'SetupError')) {
        return send(503, { error: 'setup_required', missing: err.missing || [] }, 0, true);
      }
      throw err;
    }
    if ((TIER_RANK[access.tier] || 0) < TIER_RANK[requiredTier]) {
      const feature = mode === 'candles' ? 'allProviders' : mode;
      return send(403, accessError(access, requiredTier, feature), 0, true);
    }
  }
  const premium = requiredTier !== 'free';
  const provider = PROVIDERS[source] ||
    (source === 'deribit' ? { label: 'Deribit', quote: 'options' }
      : { label: 'CoinGecko', quote: 'global' });

  try {
    if (mode === 'depth') {
      const book = await fetchDepth(source, symbol);
      const bestBid = book.bids[0] && book.bids[0].price;
      const bestAsk = book.asks[0] && book.asks[0].price;
      return send(200, { ...book, bestBid, bestAsk,
        spread: bestBid && bestAsk ? bestAsk - bestBid : null,
        source, provider, symbol, mode }, 0, true);
    }
    if (mode === 'trades') {
      const trades = await fetchTrades(source, symbol);
      return send(200, { trades, source, provider, symbol, mode }, 0, true);
    }
    if (mode === 'funding') {
      const funding = await fetchFunding(source, symbol);
      return send(200, { funding, source, provider, symbol, mode }, 0, true);
    }
    if (mode === 'options') {
      const options = await fetchOptions(symbol, params.get('instrument') || null);
      return send(200, { ...options, source, provider, symbol, mode }, 0, true);
    }
    if (mode === 'global') {
      const global = await fetchGlobal();
      return send(200, { global, source, provider, mode }, 0, true);
    }

    const [interval, granularity, cacheSeconds] = TIMEFRAMES[tf];
    let candles;
    if (source === 'binance') candles = await fetchBinance(symbol, interval, limit);
    else if (source === 'deriv') candles = await fetchDeriv(symbol, granularity, limit);
    else candles = await FETCHERS[source](symbol, tf, limit, env);
    if (!candles.length) throw new Error(`${provider.label}: no candles for ${symbol}`);
    const lastCandle = candles[candles.length - 1];
    return send(200, {
      candles, source, provider, symbol, tf,
      tier: premium && access ? access.tier : 'free',
      // Live refresh metadata: server clock + whether the tail bar is
      // still forming, so the chart can label LIVE vs delayed honestly.
      live, serverTime: Math.floor(Date.now() / 1000),
      forming: lastCandle.time + granularity > Date.now() / 1000,
      lastPrice: lastCandle.close,
    }, premium || live ? 0 : cacheSeconds, premium || live);
  } catch (err) {
    if (err && err.code === 'setup_required') {
      return send(503, { error: 'setup_required', missing: err.missing,
        source, provider, symbol, tf, mode,
        message: `${provider.label} needs the account holder's API credentials ` +
          `configured on the server (${err.missing.join(', ')}). ` +
          'No public unauthenticated feed exists for this broker.' }, 0, true);
    }
    return send(502, {
      error: String((err && err.message) || err),
      source, provider, symbol, tf, mode,
    }, 0, premium);
  }
}

module.exports = handler;
module.exports.validSymbol = validSymbol;
module.exports.PROVIDERS = PROVIDERS;
module.exports.TIMEFRAMES = TIMEFRAMES;
module.exports.aggregateCandles = aggregateCandles;
module.exports.parseBinanceKlines = parseBinanceKlines;
module.exports.parseDerivCandles = parseDerivCandles;
module.exports.parseCoinbaseCandles = parseCoinbaseCandles;
module.exports.parseKrakenCandles = parseKrakenCandles;
module.exports.parseOkxCandles = parseOkxCandles;
module.exports.parseKucoinCandles = parseKucoinCandles;
module.exports.parseGateCandles = parseGateCandles;
module.exports.parseMexcCandles = parseMexcCandles;
module.exports.parseBitstampCandles = parseBitstampCandles;
module.exports.parseBybitCandles = parseBybitCandles;
module.exports.fetchDepth = fetchDepth;
module.exports.fetchTrades = fetchTrades;
module.exports.fetchFunding = fetchFunding;
module.exports.fetchOptions = fetchOptions;
module.exports.parseStooqCsv = parseStooqCsv;
module.exports.saxoAccessToken = saxoAccessToken;
module.exports.parseOandaCandles = parseOandaCandles;
module.exports.parseSaxoCandles = parseSaxoCandles;
module.exports.parseForexcomBars = parseForexcomBars;
module.exports.parseCtraderTrendbars = parseCtraderTrendbars;
