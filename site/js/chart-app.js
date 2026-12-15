/*
 * SEV Radar chart app — canvas candlesticks, indicators, drawings,
 * SEV overlay, replay, walk-forward backtest. No external libraries.
 * Data: /api/candles (Binance public klines / Deriv public WS).
 * On any API failure it falls back to clearly-labelled DEMO candles
 * generated locally, so the page is never blank. Education only.
 */
(function () {
  'use strict';
  var E = window.SEVEngine;

  var CRYPTO_ASSETS = ['BTC','ETH','SOL','XRP','DOGE','ADA','LTC','LINK',
    'AVAX','DOT','BCH','UNI','ATOM','NEAR','ARB','OP','INJ','SUI','PEPE'];
  function cryptoSymbol(source, asset) {
    if (source === 'coinbase') return asset + '-USD';
    if (source === 'kraken') return (asset === 'BTC' ? 'XBT' : asset) + 'USD';
    if (source === 'okx' || source === 'kucoin') return asset + '-USDT';
    if (source === 'gate') return asset + '_USDT';
    if (source === 'bitstamp') return asset.toLowerCase() + 'usd';
    return asset + 'USDT'; // binance, mexc, bybit
  }
  function cryptoGroup(label, source, quote) {
    return [label, source, CRYPTO_ASSETS.map(function (asset) {
      return [cryptoSymbol(source, asset), asset + '/' + quote];
    })];
  }
  var PROVIDER_LABELS = { deriv: 'Deriv', binance: 'Binance',
    coinbase: 'Coinbase', kraken: 'Kraken', okx: 'OKX', kucoin: 'KuCoin',
    gate: 'Gate.io', mexc: 'MEXC', bitstamp: 'Bitstamp', bybit: 'Bybit',
    stooq: 'Stooq', oanda: 'OANDA', saxo: 'Saxo',
    forexcom: 'FOREX.com', pepperstone: 'Pepperstone (cTrader)' };
  // Whole-range forex/metals/indices/commodities per provider. Deriv and
  // Stooq are public feeds; OANDA/Saxo/FOREX.com/Pepperstone need the
  // account holder's API credentials configured server-side (the API
  // returns an honest setup_required until then — never fake candles).
  var FX_PAIRS = ['EURUSD','GBPUSD','USDJPY','AUDUSD','USDCAD','USDCHF',
    'NZDUSD','EURGBP','EURJPY','GBPJPY','EURAUD','EURCAD','EURCHF',
    'EURNZD','GBPAUD','GBPCAD','GBPCHF','GBPNZD','AUDJPY','AUDCAD',
    'AUDCHF','AUDNZD','NZDJPY','USDMXN','USDPLN','USDZAR','USDTRY',
    'USDSGD','USDHKD','USDNOK','USDSEK','USDDKK','EURSEK','EURNOK',
    'GBPSEK','AUDSGD','CADJPY','CHFJPY','EURPLN','EURHUF','USDHUF',
    'USDCZK','EURCZK','USDILS','USDTHB','USDKRW','USDINR','USDCNH'];
  function fxLabel(pair) { return pair.slice(0, 3) + '/' + pair.slice(3); }
  function fxGroup(label, source, fmt, pairs) {
    return [label, source, (pairs || FX_PAIRS).map(function (pair) {
      return [fmt(pair), fxLabel(pair)];
    })];
  }
  var DERIV_FX = FX_PAIRS.slice(0, 25);
  var MARKETS = [
    ['Synthetics (Deriv)', 'deriv', [
      ['R_100', 'Volatility 100'], ['R_75', 'Volatility 75'],
      ['R_50', 'Volatility 50'], ['R_25', 'Volatility 25'], ['R_10', 'Volatility 10'],
      ['1HZ100V', 'Volatility 100 (1s)'], ['1HZ75V', 'Volatility 75 (1s)'],
      ['1HZ50V', 'Volatility 50 (1s)'], ['1HZ25V', 'Volatility 25 (1s)'],
      ['1HZ10V', 'Volatility 10 (1s)'],
      ['BOOM500', 'Boom 500'], ['BOOM1000', 'Boom 1000'],
      ['CRASH500', 'Crash 500'], ['CRASH1000', 'Crash 1000'],
      ['stpRNG', 'Step Index']]],
    fxGroup('Forex (Deriv)', 'deriv', function (x) { return 'frx' + x; }, DERIV_FX),
    ['Metals (Deriv)', 'deriv', [
      ['frxXAUUSD', 'XAU/USD Gold'], ['frxXAGUSD', 'XAG/USD Silver'],
      ['frxXPTUSD', 'XPT/USD Platinum'], ['frxXPDUSD', 'XPD/USD Palladium']]],
    ['Indices (Deriv)', 'deriv', [
      ['OTC_GDAXI', 'GER40 (DAX)'], ['OTC_NDX', 'US Tech 100 (NDX)'],
      ['OTC_DJI', 'US Wall Street 30 (DJI)'], ['OTC_SPC', 'US 500 (SPC)'],
      ['OTC_FTSE', 'UK 100 (FTSE)'], ['OTC_N225', 'Japan 225 (N225)'],
      ['OTC_AEX', 'Netherlands 25 (AEX)'], ['OTC_AS51', 'Australia 200'],
      ['OTC_FCHI', 'France 40 (CAC)'], ['OTC_HSI', 'Hong Kong 50'],
      ['OTC_SSMI', 'Swiss 20 (SMI)'], ['OTC_SX5E', 'Euro 50']]],
    fxGroup('Forex (Stooq · delayed)', 'stooq',
      function (x) { return x.toLowerCase(); }, DERIV_FX),
    ['Metals & commodities (Stooq)', 'stooq', [
      ['xauusd', 'XAU/USD Gold'], ['xagusd', 'XAG/USD Silver'],
      ['gc.f', 'Gold futures'], ['si.f', 'Silver futures'],
      ['cl.f', 'WTI Crude futures'], ['br.f', 'Brent futures'],
      ['ng.f', 'Natural Gas futures'], ['hg.f', 'Copper futures'],
      ['zc.f', 'Corn futures'], ['zw.f', 'Wheat futures'],
      ['zs.f', 'Soybean futures']]],
    ['Indices (Stooq)', 'stooq', [
      ['^spx', 'US 500 (SPX)'], ['^ndq', 'US Tech 100 (NDQ)'],
      ['^dji', 'US Wall Street 30 (DJI)'], ['^dax', 'GER40 (DAX)'],
      ['^ftse', 'UK 100 (FTSE)'], ['^nkx', 'Japan 225 (NKX)'],
      ['^hsi', 'Hong Kong 50'], ['^aex', 'Netherlands 25'],
      ['^cac', 'France 40'], ['^smi', 'Swiss 20']]],
    fxGroup('Forex (OANDA · API key)', 'oanda',
      function (x) { return x.slice(0, 3) + '_' + x.slice(3); }),
    ['Metals & commodities (OANDA)', 'oanda', [
      ['XAU_USD', 'XAU/USD Gold'], ['XAG_USD', 'XAG/USD Silver'],
      ['XPT_USD', 'XPT/USD Platinum'], ['XPD_USD', 'XPD/USD Palladium'],
      ['WTICO_USD', 'WTI Crude'], ['BCO_USD', 'Brent Crude'],
      ['NATGAS_USD', 'Natural Gas'], ['XCU_USD', 'Copper'],
      ['CORN_USD', 'Corn'], ['WHEAT_USD', 'Wheat'],
      ['SOYBN_USD', 'Soybean'], ['SUGAR_USD', 'Sugar']]],
    ['Indices (OANDA)', 'oanda', [
      ['SPX500_USD', 'US 500'], ['NAS100_USD', 'US Tech 100'],
      ['US30_USD', 'US Wall Street 30'], ['DE30_EUR', 'GER40 (DAX)'],
      ['UK100_GBP', 'UK 100'], ['JP225_USD', 'Japan 225'],
      ['EU50_EUR', 'Euro 50'], ['FR40_EUR', 'France 40'],
      ['AU200_AUD', 'Australia 200'], ['HK33_HKD', 'Hong Kong 33']]],
    fxGroup('Forex (Saxo · API key)', 'saxo', function (x) { return x; }),
    ['Metals & indices (Saxo)', 'saxo', [
      ['XAUUSD', 'XAU/USD Gold'], ['XAGUSD', 'XAG/USD Silver'],
      ['US500', 'US 500'], ['USTECH100', 'US Tech 100'],
      ['US30', 'US Wall Street 30'], ['GER40', 'GER40 (DAX)'],
      ['UK100', 'UK 100'], ['JP225', 'Japan 225']]],
    fxGroup('Forex (FOREX.com · API key)', 'forexcom',
      function (x) { return fxLabel(x); }),
    ['Metals & indices (FOREX.com)', 'forexcom', [
      ['XAU/USD', 'XAU/USD Gold'], ['XAG/USD', 'XAG/USD Silver'],
      ['SPX500', 'US 500'], ['NAS100', 'US Tech 100'],
      ['US30', 'US Wall Street 30'], ['GER40', 'GER40 (DAX)'],
      ['UK100', 'UK 100'], ['JP225', 'Japan 225'],
      ['WTI', 'WTI Crude'], ['BRENT', 'Brent Crude']]],
    fxGroup('Forex (Pepperstone cTrader · API key)', 'pepperstone',
      function (x) { return x; }),
    ['Metals & indices (Pepperstone)', 'pepperstone', [
      ['XAUUSD', 'XAU/USD Gold'], ['XAGUSD', 'XAG/USD Silver'],
      ['XPTUSD', 'XPT/USD Platinum'], ['XPDUSD', 'XPD/USD Palladium'],
      ['US500', 'US 500'], ['USTEC', 'US Tech 100'],
      ['US30', 'US Wall Street 30'], ['GER40', 'GER40 (DAX)'],
      ['UK100', 'UK 100'], ['JP225', 'Japan 225'],
      ['USOIL', 'WTI Crude'], ['UKOIL', 'Brent Crude'],
      ['NATGAS', 'Natural Gas'], ['COPPER', 'Copper']]],
    cryptoGroup('Crypto (Binance · USDT)', 'binance', 'USDT'),
    cryptoGroup('Crypto (Coinbase · USD)', 'coinbase', 'USD'),
    cryptoGroup('Crypto (Kraken · USD)', 'kraken', 'USD'),
    cryptoGroup('Crypto (OKX · USDT)', 'okx', 'USDT'),
    cryptoGroup('Crypto (KuCoin · USDT)', 'kucoin', 'USDT'),
    cryptoGroup('Crypto (Gate.io · USDT)', 'gate', 'USDT'),
    cryptoGroup('Crypto (MEXC · USDT)', 'mexc', 'USDT'),
    cryptoGroup('Crypto (Bitstamp · USD)', 'bitstamp', 'USD'),
    cryptoGroup('Crypto (Bybit · USDT)', 'bybit', 'USDT'),
  ];
  // Canonical assets for provider compare across broker + crypto feeds.
  var COMPARE_ASSETS = {
    EURUSD: { deriv: 'frxEURUSD', stooq: 'eurusd', oanda: 'EUR_USD',
      saxo: 'EURUSD', forexcom: 'EUR/USD', pepperstone: 'EURUSD' },
    GBPUSD: { deriv: 'frxGBPUSD', stooq: 'gbpusd', oanda: 'GBP_USD',
      saxo: 'GBPUSD', forexcom: 'GBP/USD', pepperstone: 'GBPUSD' },
    USDJPY: { deriv: 'frxUSDJPY', stooq: 'usdjpy', oanda: 'USD_JPY',
      saxo: 'USDJPY', forexcom: 'USD/JPY', pepperstone: 'USDJPY' },
    XAUUSD: { deriv: 'frxXAUUSD', stooq: 'xauusd', oanda: 'XAU_USD',
      saxo: 'XAUUSD', forexcom: 'XAU/USD', pepperstone: 'XAUUSD' },
    XAGUSD: { deriv: 'frxXAGUSD', stooq: 'xagusd', oanda: 'XAG_USD',
      saxo: 'XAGUSD', forexcom: 'XAG/USD', pepperstone: 'XAGUSD' },
    SPX500: { deriv: 'OTC_SPC', stooq: '^spx', oanda: 'SPX500_USD',
      saxo: 'US500', forexcom: 'SPX500', pepperstone: 'US500' },
    NAS100: { deriv: 'OTC_NDX', stooq: '^ndq', oanda: 'NAS100_USD',
      saxo: 'USTECH100', forexcom: 'NAS100', pepperstone: 'USTEC' },
    US30: { deriv: 'OTC_DJI', stooq: '^dji', oanda: 'US30_USD',
      saxo: 'US30', forexcom: 'US30', pepperstone: 'US30' },
    GER40: { deriv: 'OTC_GDAXI', stooq: '^dax', oanda: 'DE30_EUR',
      saxo: 'GER40', forexcom: 'GER40', pepperstone: 'GER40' },
    UK100: { deriv: 'OTC_FTSE', stooq: '^ftse', oanda: 'UK100_GBP',
      saxo: 'UK100', forexcom: 'UK100', pepperstone: 'UK100' },
  };
  var TFS = ['M1','M3','M5','M15','M30','H1','H2','H4','H6','H12','D1','W1'];
  var TF_SEC = { M1:60, M3:180, M5:300, M15:900, M30:1800, H1:3600, H2:7200, H4:14400, H6:21600, H12:43200, D1:86400, W1:604800 };
  var COLORS = {
    up: '#35d99a', down: '#ff3b57', grid: '#1c212b', text: '#9aa3b2',
    gold: '#e8b64c', blue: '#5aa7ff', purple: '#b78bff', zone: 'rgba(232,182,76,.14)',
  };

  function colorOf(el) { return el ? (el.dataset.sevColor || el.value) : '#e8b64c'; }
  function setColor(el, v) {
    if (!el) return;
    if (window.SEV && SEV.setColorValue) SEV.setColorValue(el, v, false);
    else { el.dataset.sevColor = v; el.value = String(v).match(/#[0-9a-fA-F]{6}/)?.[0] || '#e8b64c'; }
  }
  function paint(color, x0, y0, x1, y1) {
    var m = String(color || '').match(/^linear-gradient\(\s*(\d{1,3})deg\s*,(.+)\)$/);
    if (!m) return color;
    var rad = (parseFloat(m[1]) - 90) * Math.PI / 180;
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    var len = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) / 2;
    var grad = ctx.createLinearGradient(cx - Math.cos(rad) * len, cy - Math.sin(rad) * len,
      cx + Math.cos(rad) * len, cy + Math.sin(rad) * len);
    var stops = m[2].match(/(#[0-9a-fA-F]{3,8}|rgba?\([^)]+\))(?:\s+(\d{1,3})%)?/g) || [];
    stops.forEach(function (stop, i) {
      var parts = stop.trim().split(/\s+(?=\d+%$)/);
      var at = parts[1] ? parseFloat(parts[1]) / 100 : (stops.length > 1 ? i / (stops.length - 1) : 0);
      try { grad.addColorStop(Math.max(0, Math.min(1, at)), parts[0]); } catch (_) {}
    });
    return grad;
  }
  var els = {};
  ['symbolSelect', 'tfGroup', 'chainSelect', 'sevBtn', 'replayBtn', 'chart',
   'ohlcReadout', 'statusLine', 'demoBadge', 'staleBadge', 'liveBadge', 'demoFoot', 'sevSummary',
   'sevReasons', 'drawTools', 'clearDrawings', 'replayBar', 'rpBack', 'rpPlay',
   'rpFwd', 'rpSpeed', 'rpSlider', 'rpLabel', 'rpSev', 'rpExit', 'rpSelectStart', 'rpRestart', 'rpBack10', 'rpFwd10', 'rpLoop', 'rpStartDate', 'rpGoDate', 'indGrid',
   'btRun', 'btStatus', 'btResults', 'btTrades', 'equityCanvas', 'btExport',
   'btCsv', 'btJson', 'btMinRR', 'btGrades', 'btFees', 'btSlippage',
   'btSpread', 'btExpiry', 'btBars', 'msnrToggle', 'sevOverlayToggle', 'syncBadge',
   'sessionsToggle', 'magnetToggle', 'layoutSelect', 'syncCrossToggle', 'stayDrawingToggle', 'stayDrawingBtn',
   'refreshBtn', 'paneGrid', 'undoBtn', 'redoBtn', 'deleteDrawing',
   'watchlist', 'wlSource', 'wlSymbol', 'wlAdd', 'wlAddCurrent', 'wlRefresh',
   'alertPrice', 'alertAdd', 'alertFromDrawing', 'alertList', 'alertSound',
   'alertNotify', 'alertRepeat', 'alertPoll', 'notifyPerm', 'indTemplate',
   'profileMode', 'profileBars', 'profileBins', 'volumeNote', 'avwapNote',
   'tplName', 'tplSave', 'tplSelect', 'tplLoad', 'tplDelete', 'tplExport',
   'tplImport', 'chartSettings', 'sevParams', 'settingsReset', 'syncNote',
   'toasts','tierBadge','upgradeBtn','providerFilter','chartTypeSelect',
   'snapshotBtn','shareBtn','fullscreenBtn','compareAsset','compareRun',
   'compareSource','compareSymbol','compareOverlayBtn','compareClearBtn',
   'compareResults','screenerQuery','screenerSort','screenerRun',
   'screenerResults','depthRun','fundingRun','optionsRun','globalRun',
   'depthResults','paperBalance','riskPct','paperEntry','paperStop',
   'paperTarget','paperUnits','riskCalc','paperLong','paperShort',
   'paperResults','journalNote','journalAdd','journalExport','journalList',
   'symbolSearch','symbolList','indicatorsBtn','alertBtn','objectList','drawingColor','drawingWidth','drawingDashed',
   'drawingStyleApply','csvExport','btSweep','btSweepResults','drawingToolbar','drawingToolbarName','dtColor','dtWidth','dtStyle','dtAngle','dtRotateL','dtRotateR','dtClone','dtLock','dtHide','dtSettings','dtDelete','dtClose','chartSettingsBtn','chartSettingsModal','chartSettingsModalBody','csSessionsToggle','csDefaults','csResetScale','csResetView','chartContextMenu'].forEach(function (id) {
    els[id] = document.getElementById(id);
  });

  var state = {
    source: 'deriv', symbol: 'R_100', tf: 'M15',
    candles: [], demo: false,
    view: { end: 0, bars: 120 }, // end = float index just past last visible bar
    cross: null, tool: 'cursor', pendingPoint: null,
    drawings: [], sev: null, chainsCache: {},
    replay: { active: false, idx: 0, startIdx: 0, playing: false, timer: null, selecting: false },
    lastBacktest: null, indCache: null, msnrCache: null,
    selected: -1, measure: null, history: E.createHistory(60),
    avwapAnchorTime: null, lastPrice: null, prevPrices: {},
    panes: [], crossTime: null, compare: null, priceScaleFactor: 1,
    access: { tier: 'free', loggedIn: false, features: {}, limits: {} },
    live: { gen: 0, ws: null, timers: [], mode: 'off', wsOk: false,
      lastMsgAt: 0, retries: 0, badgeAt: 0 },
  };

  // ------------------------------------------------- settings (per user)
  // Bundle {updatedAt, chartSettings, sevParams, templates,
  // alertSettings}: always in localStorage; synced to the account via
  // /api/preferences when logged in (newer timestamp wins).
  var SETTINGS_KEY = 'sev-chart-settings-v1';
  var settings = E.mergeSettings(loadLocalSettings(), null);
  function loadLocalSettings() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null'); }
    catch (_) { return null; }
  }
  function chartSet() { return settings.chartSettings; }
  function sevParams() { return E.sanitizeSevParams(settings.sevParams); }
  function hasFeature(feature) {
    return !!(state.access && state.access.features &&
      state.access.features[feature]);
  }
  function tierRank(tier) { return { free: 0, radar: 1, pro: 2 }[tier] || 0; }
  function requireFeature(feature, label) {
    if (hasFeature(feature)) return true;
    var required = (state.access.featureTiers || {})[feature] || 'radar';
    toast('<b>' + esc(label || feature) + '</b> is a ' +
      (required === 'pro' ? 'Radar Pro' : 'Radar') +
      ' feature. Free basic chart stays available. ' +
      '<a href="index.html#pricing">See plans</a>');
    return false;
  }
  function loadAccess() {
    return fetch('/api/access').then(function (res) { return res.json(); })
      .then(function (data) {
        state.access = data;
        loggedIn = !!data.loggedIn;
        els.tierBadge.textContent = String(data.tier || 'free').toUpperCase();
        els.tierBadge.className = 'badge tier tier-' + data.tier;
        els.upgradeBtn.hidden = data.tier === 'pro';
        applyAccessToUi();
        return data;
      }).catch(function () { return state.access; });
  }
  function applyAccessToUi() {
    document.querySelectorAll('.lock').forEach(function (el) {
      var required = /pro/i.test(el.textContent) ? 'pro' : 'radar';
      el.hidden = tierRank(state.access.tier) >= tierRank(required);
    });
    // Free users keep a real basic chart; premium controls are visibly
    // locked and the API independently returns 403 for premium data.
    els.layoutSelect.querySelectorAll('option').forEach(function (o) {
      o.disabled = Number(o.value) > 1 && !hasFeature('multiPane');
    });
    els.chartTypeSelect.querySelectorAll('option').forEach(function (o) {
      o.disabled = ['heikin','bars','area'].includes(o.value) &&
        !hasFeature('advancedIndicators');
    });
    els.providerFilter.querySelectorAll('option').forEach(function (o) {
      o.disabled = !['all','deriv','binance','stooq'].includes(o.value) &&
        !hasFeature('allProviders');
    });
    document.querySelectorAll('#tfGroup button').forEach(function (b) {
      var free = (state.access.freeTimeframes || []).includes(b.dataset.tf);
      b.disabled = !free && !hasFeature('extendedTimeframes');
      b.title = b.disabled ? 'Radar timeframe' : b.dataset.tf;
    });
  }
  var syncTimer = null, loggedIn = false;
  function persistSettings(push) {
    settings.updatedAt = Date.now();
    settings.chartSettings = E.sanitizeChartSettings(settings.chartSettings);
    settings.sevParams = sevParams();
    settings.alertSettings = E.sanitizeAlertSettings(settings.alertSettings);
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
    catch (_) { /* storage unavailable */ }
    if (push !== false) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(pushSettings, 800); // debounced
    }
  }
  function csrfToken() {
    var m = document.cookie.match(/(?:^|;\s*)sev_csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }
  function pushSettings() {
    fetch('/api/preferences', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json',
                 'X-CSRF-Token': csrfToken() },
      body: JSON.stringify({ preferences: {
        chartSettings: settings.chartSettings,
        sevParams: settings.sevParams,
        templates: settings.templates,
        alertSettings: settings.alertSettings,
        settingsUpdatedAt: settings.updatedAt,
      } }),
    }).then(function (res) {
      loggedIn = res.ok;
      els.syncBadge.textContent = res.ok ? 'SYNCED TO ACCOUNT' : 'LOCAL SETTINGS';
      els.syncNote.textContent = res.ok
        ? 'Settings synced to your account just now (also kept in this browser).'
        : 'Saved in this browser. Log in to sync settings across devices.';
    }).catch(function () {
      els.syncBadge.textContent = 'LOCAL SETTINGS';
    });
  }
  function loadServerSettings() {
    return fetch('/api/preferences').then(function (res) {
      if (!res.ok) throw new Error('not logged in');
      return res.json();
    }).then(function (data) {
      loggedIn = true;
      var prefs = data.preferences || {};
      var server = {
        updatedAt: prefs.settingsUpdatedAt || 0,
        chartSettings: prefs.chartSettings, sevParams: prefs.sevParams,
        templates: prefs.templates, alertSettings: prefs.alertSettings,
      };
      var merged = E.mergeSettings(settings, server);
      settings = merged;
      try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
      catch (_) { /* ignore */ }
      els.syncBadge.textContent = 'SYNCED TO ACCOUNT';
      els.syncNote.textContent = merged.source === 'server'
        ? 'Loaded your account settings (newer than this browser).'
        : 'This browser had newer settings — pushing them to your account.';
      applySettingsToUi();
      if (merged.source === 'local' && settings.updatedAt) pushSettings();
    }).catch(function () {
      els.syncBadge.textContent = 'LOCAL SETTINGS';
    });
  }

  // ------------------------------------------------------------ utilities
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function fmtP(p) {
    if (p == null || !isFinite(p)) return '—';
    var a = Math.abs(p);
    return p.toFixed(a >= 100 ? 2 : a >= 10 ? 3 : 5);
  }
  function fmtTime(t, tf) {
    var tz = chartSet().timezone;
    try {
      var opts = tf === 'D1'
        ? { year: 'numeric', month: '2-digit', day: '2-digit' }
        : { month: '2-digit', day: '2-digit', hour: '2-digit',
            minute: '2-digit', hour12: false };
      if (tz && tz !== 'local') opts.timeZone = tz;
      return new Intl.DateTimeFormat('en-GB', opts).format(new Date(t * 1000));
    } catch (_) {
      var d = new Date(t * 1000);
      if (tf === 'D1') return d.toISOString().slice(0, 10);
      return d.toISOString().slice(5, 16).replace('T', ' ');
    }
  }
  function tzLabel() {
    var tz = chartSet().timezone;
    return tz === 'local' ? 'local time' : tz;
  }
  function setStatus(msg) { els.statusLine.textContent = msg; }
  function setDemo(on, why) {
    state.demo = on;
    els.demoBadge.hidden = !on;
    els.demoFoot.textContent = on
      ? ' Currently showing DEMO candles generated in your browser' +
        (why ? ' (' + why + ')' : '') + ' — not market data.'
      : '';
  }

  // ------------------------------------------------------------- demo data
  function hashSeed(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  var DEMO_BASE = { frxEURUSD: 1.08, frxGBPUSD: 1.27, frxXAUUSD: 2650, BTCUSDT: 97000,
    ETHUSDT: 3400, OTC_GDAXI: 19800, OTC_NDX: 21000, OTC_DJI: 44000 };
  function demoCandles(symbol, tf, count) {
    var rnd = mulberry32(hashSeed(symbol + tf));
    var base = DEMO_BASE[symbol] || 1000;
    var step = TF_SEC[tf] || 900;
    var end = Math.floor(Date.now() / 1000 / step) * step;
    var price = base, trend = 0, out = [];
    for (var i = 0; i < count; i++) {
      if (i % 60 === 0) trend = (rnd() - 0.5) * 0.0016;
      var vol = base * 0.0012;
      var open = price;
      var close = open * (1 + trend + (rnd() - 0.5) * 0.0024);
      var high = Math.max(open, close) + rnd() * vol;
      var low = Math.min(open, close) - rnd() * vol;
      var isCrypto = /(USDT|USD)$/.test(symbol) || /-USD/.test(symbol);
      var demoVol = isCrypto ? Math.round(500 + rnd() * 1500) : 0;
      var row = {
        time: end - (count - 1 - i) * step, open: open, high: high, low: low,
        close: close, volume: demoVol,
      };
      if (isCrypto) { // labelled DEMO order flow, crypto only
        row.takerBuyVolume = Math.round(demoVol * (close >= open ? 0.62 : 0.38));
        row.delta = 2 * row.takerBuyVolume - demoVol;
      }
      out.push(row);
      price = close;
    }
    return out;
  }

  // ----------------------------------------------------------------- data
  function apiError(data, status) {
    var err = new Error((data && (data.message || data.error)) ||
      ('HTTP ' + status));
    err.status = status; err.data = data || {};
    return err;
  }
  function fetchCandles(source, symbol, tf, limit) {
    var url = '/api/candles?source=' + encodeURIComponent(source) +
      '&symbol=' + encodeURIComponent(symbol) + '&tf=' + tf + '&limit=' + limit;
    return fetch(url).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.error) throw apiError(data, res.status);
        if (!data.candles || data.candles.length < 10) throw new Error('too few candles');
        return data.candles;
      });
    });
  }
  function fetchMarket(mode, source, symbol) {
    var url = '/api/candles?mode=' + encodeURIComponent(mode) +
      '&source=' + encodeURIComponent(source) +
      '&symbol=' + encodeURIComponent(symbol || '');
    return fetch(url).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.error) throw apiError(data, res.status);
        return data;
      });
    });
  }
  function candleLimit(wanted) {
    var max = (state.access.limits && state.access.limits.maxCandles) || 300;
    return Math.min(wanted, max);
  }

  function staleNote(candles, tf) {
    var info = E.staleInfo(candles, TF_SEC[tf]);
    if (!info.stale) return '';
    var mins = Math.round((info.ageSeconds || 0) / 60);
    return '⚠ Stale candles: last ' + tf + ' bar closed ~' + mins +
      ' min ago (market closed/weekend or feed delayed) — levels may not reflect live price.';
  }
  function loadChart() {
    stopLive();
    stopReplay();
    state.sev = null;
    state.chainsCache = {};
    setStatus('Loading ' + state.symbol + ' ' + state.tf + '…');
    return fetchCandles(state.source, state.symbol, state.tf, candleLimit(500))
      .then(function (candles) {
        state.candles = candles;
        setDemo(false);
        var stale = staleNote(candles, state.tf);
        els.staleBadge.hidden = !stale;
        setStatus(state.symbol + ' · ' + state.tf + ' · ' + candles.length +
          ' candles via ' + state.source + ' (last may be forming)' +
          (stale ? ' · ' + stale : ''));
      })
      .catch(function (err) {
        state.candles = demoCandles(state.symbol, state.tf, candleLimit(500));
        els.staleBadge.hidden = true;
        setDemo(true, 'API unavailable: ' + err.message);
        setStatus('DEMO data — live API unavailable (' + err.message + ')');
      })
      .then(function () {
        state.view = { end: state.candles.length, bars: 120 };
        loadDrawings();
        state.indCache = null;
        state.measure = null;
        try {
          var anchor = localStorage.getItem('sev-avwap:' + state.source + ':' + state.symbol) || localStorage.getItem('sev-avwap:' + state.symbol);
          state.avwapAnchorTime = anchor ? Number(anchor) : null;
        } catch (_) { state.avwapAnchorTime = null; }
        var last = state.candles[state.candles.length - 1];
        if (last) {
          checkAlerts(state.source, state.symbol, last.close);
          els.alertPrice.value = fmtP(last.close);
        }
        els.volumeNote.textContent = E.hasVolume(state.candles)
          ? 'Real volume on this feed' +
            (E.deltaSeries(state.candles).available
              ? ' with taker-buy delta (Binance). Profile/VWAP/delta are live.'
              : ' (no taker data, so delta stays off).')
          : 'Volume/delta not available on this feed (' + state.source +
            ') — profile/VWAP/delta stay empty and SEV volume grading is neutral. Nothing is fabricated.';
        updateReadout(state.candles.length - 1);
        var cs = chartSet();
        if (cs.lastSymbol !== state.symbol || cs.lastSource !== state.source ||
            cs.lastTf !== state.tf) {
          cs.lastSymbol = state.symbol;
          cs.lastSource = state.source;
          cs.lastTf = state.tf;
          persistSettings();
        }
        draw();
        startLive();
      });
  }

  // HTF/MTF/LTF chains for SEV + backtest. Falls back to demo as a set so
  // timeframes stay consistent with each other.
  function ensureChains(ltfLimit) {
    var chain = els.chainSelect.value.split(',');
    var key = state.symbol + '|' + chain.join(',') + '|' + ltfLimit;
    if (state.chainsCache[key]) return Promise.resolve(state.chainsCache[key]);
    var limits = [candleLimit(300), candleLimit(500), candleLimit(ltfLimit || 500)];
    return Promise.all(chain.map(function (tf, i) {
      return fetchCandles(state.source, state.symbol, tf, limits[i]);
    })).then(function (parts) {
      var out = { chain: chain, htf: parts[0], mtf: parts[1], ltf: parts[2], demo: false };
      state.chainsCache[key] = out;
      return out;
    }).catch(function (err) {
      var out = {
        chain: chain, demo: true, error: err.message,
        htf: demoCandles(state.symbol, chain[0], limits[0]),
        mtf: demoCandles(state.symbol, chain[1], limits[1]),
        ltf: demoCandles(state.symbol, chain[2], limits[2]),
      };
      state.chainsCache[key] = out;
      return out;
    });
  }
  // Closed candles only: drop the (possibly forming) last bar, and in
  // replay drop anything not closed by the replay deadline.
  function closedOnly(candles, tf, deadline) {
    var out = candles.slice(0, -1);
    if (deadline != null) {
      out = out.filter(function (c) { return c.time + TF_SEC[tf] <= deadline; });
    }
    return out;
  }


  // ------------------------------------------------------- live streaming
  // Historical candles load once; then the forming candle updates live:
  // public feeds stream tick-by-tick over WebSocket, credential brokers
  // (Saxo/OANDA/FOREX.com/Pepperstone) refresh through the authenticated
  // /api/candles?live=1 poll so account tokens never reach the browser.
  // Any WebSocket failure falls back to that same poll — never to fake
  // ticks. Replay and DEMO pause the stream.
  function setLiveBadge(text, cls, title) {
    if (!els.liveBadge) return;
    els.liveBadge.hidden = false;
    els.liveBadge.textContent = text;
    els.liveBadge.className = 'badge live ' + (cls || '');
    els.liveBadge.title = title || text;
  }
  function liveTimer(fn, ms) {
    var id = setTimeout(fn, ms);
    state.live.timers.push(id);
    return id;
  }
  function stopLive() {
    var live = state.live;
    live.gen++;
    live.timers.forEach(function (id) { clearTimeout(id); clearInterval(id); });
    live.timers = [];
    if (live.ws) {
      try { live.ws.onclose = null; live.ws.close(); } catch (_) {}
      live.ws = null;
    }
    live.mode = 'off'; live.wsOk = false; live.retries = 0;
    if (els.liveBadge) {
      els.liveBadge.hidden = true;
    }
  }
  function applyLiveResult(result, price) {
    if (!result || !result.changed) return;
    var oldLen = state.candles.length;
    var following = state.view.end >= oldLen - 0.5;
    state.candles = result.candles;
    if (result.appended) {
      state.chainsCache = {}; // next SEV scan re-reads closed bars
      if (following) state.view.end = state.candles.length;
      // Keep memory bounded on long sessions.
      if (state.candles.length > 1200) {
        var drop = state.candles.length - 1000;
        state.candles = state.candles.slice(drop);
        state.view.end = Math.max(state.view.bars, state.view.end - drop);
      }
    }
    state.indCache = null;
    state.lastPrice = price;
    els.staleBadge.hidden = true;
    checkAlerts(state.source, state.symbol, price);
    if (!state.cross) updateReadout(state.candles.length - 1);
    draw();
  }
  function liveBadgeTick(modeLabel) {
    var now = Date.now();
    if (now - state.live.badgeAt < 1000) return;
    state.live.badgeAt = now;
    var last = state.candles[state.candles.length - 1];
    setLiveBadge('● LIVE · ' + modeLabel +
      (last ? ' ' + fmtP(last.close) : ''), 'on',
      'Live ' + state.symbol + ' via ' + state.source + ' (' + modeLabel +
      '). Forming candle updates in real time; SEV scans use closed bars.');
  }
  function pollLive(gen, spec) {
    if (gen !== state.live.gen || state.replay.active || state.demo) return;
    var url = '/api/candles?source=' + encodeURIComponent(state.source) +
      '&symbol=' + encodeURIComponent(state.symbol) + '&tf=' + state.tf +
      '&limit=10&live=1';
    fetch(url).then(function (res) {
      return res.json().then(function (data) {
        if (!res.ok || data.error) throw apiError(data, res.status);
        return data;
      });
    }).then(function (data) {
      if (gen !== state.live.gen) return;
      state.live.retries = 0;
      var result = E.mergeLiveCandles(state.candles, data.candles);
      if (result.candle) applyLiveResult(result, result.candle.close);
      if (!state.live.wsOk) {
        if (spec.delayed) {
          setLiveBadge('● DELAYED · ' + spec.pollSeconds + 's', 'delayed',
            'Stooq is a delayed public feed — refreshed every ' +
            spec.pollSeconds + 's, not tick-live.');
        } else {
          liveBadgeTick(spec.pollSeconds + 's poll');
        }
      }
    }).catch(function (err) {
      if (gen !== state.live.gen) return;
      if (err.status === 403 || err.status === 503) {
        setLiveBadge('● LIVE LOCKED', 'off',
          'Live refresh unavailable: ' + err.message);
        return; // tier/setup problem: do not hammer the API
      }
      if (!state.live.wsOk) {
        setLiveBadge('● RECONNECTING…', 'delayed',
          'Live feed hiccup (' + err.message + ') — retrying.');
      }
    }).then(function () {
      if (gen !== state.live.gen) return;
      // WebSocket healthy: poll rarely as reconciliation. Otherwise the
      // poll IS the live feed, so keep it tight.
      var secs = state.live.wsOk ? 30 : spec.pollSeconds;
      liveTimer(function () { pollLive(gen, spec); }, secs * 1000);
    });
  }
  function connectLiveWs(gen, spec) {
    if (gen !== state.live.gen || !window.WebSocket) {
      state.live.mode = 'poll';
      return;
    }
    var ws;
    try { ws = new WebSocket(spec.url); } catch (_) {
      state.live.mode = 'poll';
      return;
    }
    state.live.ws = ws;
    var gotMessage = false;
    var firstTimer = liveTimer(function () {
      if (gen === state.live.gen && !gotMessage) {
        // Feed unreachable from this network/region: poll is the live
        // feed for this session. Honest label, no fake ticks.
        state.live.mode = 'poll';
        try { ws.onclose = null; ws.close(); } catch (_) {}
        if (state.live.ws === ws) state.live.ws = null;
        setLiveBadge('● LIVE · ' + spec.pollSeconds + 's poll', 'on',
          'WebSocket unreachable here — live via authenticated ' +
          spec.pollSeconds + 's refresh instead.');
      }
    }, 9000);
    ws.onopen = function () {
      if (gen !== state.live.gen) return;
      if (spec.subscribe) {
        var sub = JSON.parse(JSON.stringify(spec.subscribe));
        if (sub.time === 0) sub.time = Math.floor(Date.now() / 1000);
        try { ws.send(JSON.stringify(sub)); } catch (_) {}
      }
      if (spec.ping) {
        var pingId = setInterval(function () {
          if (gen !== state.live.gen || ws.readyState !== 1) return;
          var ping = spec.ping;
          if (typeof ping === 'object') {
            ping = JSON.parse(JSON.stringify(ping));
            if (ping.time === 0) ping.time = Math.floor(Date.now() / 1000);
            ping = JSON.stringify(ping);
          }
          try { ws.send(ping); } catch (_) {}
        }, (spec.pingSeconds || 25) * 1000);
        state.live.timers.push(pingId);
      }
    };
    ws.onmessage = function (event) {
      if (gen !== state.live.gen || state.replay.active) return;
      var ev = E.parseLiveMessage(state.source, event.data);
      if (!ev) return;
      if (ev.type === 'pong' || ev.type === 'subscribed') {
        state.live.lastMsgAt = Date.now();
        return;
      }
      gotMessage = true;
      clearTimeout(firstTimer);
      state.live.wsOk = true;
      state.live.mode = 'websocket';
      state.live.retries = 0;
      state.live.lastMsgAt = Date.now();
      if (ev.type === 'tick') {
        applyLiveResult(
          E.applyLiveTick(state.candles, ev, TF_SEC[state.tf]), ev.price);
      } else if (ev.type === 'candle' && ev.candle) {
        var result = E.mergeLiveCandles(state.candles, [ev.candle]);
        if (result.candle) applyLiveResult(result, result.candle.close);
      }
      liveBadgeTick('WS');
    };
    ws.onerror = function () { /* onclose handles recovery */ };
    ws.onclose = function () {
      if (gen !== state.live.gen) return;
      if (state.live.ws === ws) state.live.ws = null;
      var wasOk = state.live.wsOk;
      state.live.wsOk = false;
      if (!gotMessage && !wasOk) {
        state.live.mode = 'poll'; // poll loop already running
        return;
      }
      state.live.retries++;
      setLiveBadge('● RECONNECTING…', 'delayed',
        'Live stream dropped — reconnecting, poll covering meanwhile.');
      var wait = Math.min(30000, 2000 * Math.pow(2, state.live.retries - 1));
      liveTimer(function () { connectLiveWs(gen, spec); }, wait);
    };
  }
  function startLive() {
    stopLive();
    if (state.demo || state.replay.active || !state.candles.length) {
      setLiveBadge(state.demo ? '● DEMO — NOT LIVE' : '● LIVE PAUSED',
        'off', state.demo
          ? 'Demo candles are generated locally and never streamed.'
          : 'Live stream paused during replay.');
      return;
    }
    var gen = state.live.gen;
    var spec = E.liveStreamSpec(state.source, state.symbol, state.tf);
    state.live.mode = spec.mode;
    state.live.lastMsgAt = Date.now();
    setLiveBadge('● CONNECTING…', 'delayed',
      'Connecting live ' + state.symbol + ' feed via ' + state.source + '…');
    if (spec.mode === 'websocket') connectLiveWs(gen, spec);
    // Poll always runs: it is the feed for credential brokers and the
    // reconciliation/fallback layer under every WebSocket.
    liveTimer(function () { pollLive(gen, spec); },
      spec.mode === 'websocket' ? 4000 : 1500);
    // Watchdog: a silent socket (half-open mobile connection) gets
    // recycled instead of freezing the forming candle.
    var watchdog = setInterval(function () {
      if (gen !== state.live.gen) return;
      if (state.live.wsOk && Date.now() - state.live.lastMsgAt > 60000 &&
          state.live.ws) {
        try { state.live.ws.close(); } catch (_) {}
      }
    }, 10000);
    state.live.timers.push(watchdog);
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || state.demo || state.replay.active) return;
    if (Date.now() - state.live.lastMsgAt > 30000) startLive();
  });
  window.addEventListener('beforeunload', stopLive);

  // ------------------------------------------------------------- drawings
  function drawingsKey() { return 'sev-drawings:' + state.source + ':' + state.symbol; }
  function loadDrawings() {
    try {
      var raw = localStorage.getItem(drawingsKey());
      if (!raw) raw = localStorage.getItem('sev-drawings:' + state.symbol);
      state.drawings = JSON.parse(raw || '[]');
    } catch (_) { state.drawings = []; }
    if (!Array.isArray(state.drawings)) state.drawings = [];
    state.pendingPoint = null;
    state.selected = -1;
    state.history.init(state.drawings);
    updateUndoButtons(); renderObjects();
  }
  function saveDrawings() {
    try { localStorage.setItem(drawingsKey(), JSON.stringify(state.drawings)); }
    catch (_) { /* storage unavailable */ }
  }
  function commitDrawings() {
    saveDrawings();
    state.history.push(state.drawings);
    updateUndoButtons(); renderObjects();
  }
  function selectedDrawing() { return state.drawings[state.selected] || null; }
  function syncDrawingStyleInputs(d) {
    if (!d) return;
    var color = d.color || '#e8b64c';
    setColor(els.drawingColor, color);
    if (els.drawingWidth) els.drawingWidth.value = d.width || 1.6;
    if (els.drawingDashed) els.drawingDashed.checked = !!(d.dashed || d.style === 'dashed');
    setColor(els.dtColor, color);
    if (els.dtWidth) els.dtWidth.value = String(d.width || 1.6);
    if (els.dtStyle) els.dtStyle.value = d.style || (d.dashed ? 'dashed' : 'solid');
    if (els.dtAngle && document.activeElement !== els.dtAngle) els.dtAngle.value = normAngle(d.rotation || 0);
  }
  function updateDrawingToolbar() {
    var bar = els.drawingToolbar, d = selectedDrawing();
    if (!bar) return;
    if (!d || d.hidden || !geom || !canvas.parentElement) { bar.hidden = true; return; }
    var pts = drawingPointsPx(d);
    if (!pts.length) { bar.hidden = true; return; }
    var xs = pts.map(function (p) { return p.x; }), ys = pts.map(function (p) { return p.y; });
    var box = canvas.parentElement.getBoundingClientRect();
    var cx = d.type === 'horizontal' || d.type === 'hray' ? geom.plotW / 2 :
      (Math.min.apply(null, xs) + Math.max.apply(null, xs)) / 2;
    var top = d.type === 'vertical' ? 64 : Math.min.apply(null, ys);
    bar.hidden = false;
    syncDrawingStyleInputs(d);
    els.drawingToolbarName.textContent = d.type + (d.locked ? ' · locked' : '');
    els.dtLock.textContent = d.locked ? '🔒' : '🔓';
    els.dtLock.title = d.locked ? 'Unlock' : 'Lock';
    els.dtLock.classList.toggle('active', !!d.locked);
    els.dtHide.textContent = d.hidden ? '◌' : '◉';
    els.dtDelete.disabled = !!d.locked;
    var half = Math.min(bar.offsetWidth / 2, box.width / 2 - 4);
    var left = Math.max(half + 4, Math.min(box.width - half - 4, cx));
    var y = top - 12;
    if (y < bar.offsetHeight + 8) { // flip below the drawing near chart top
      bar.style.transform = 'translate(-50%,0)';
      y = Math.min(box.height - bar.offsetHeight - 8, Math.max.apply(null, ys) + 14);
    } else bar.style.transform = 'translate(-50%,-100%)';
    bar.style.left = left + 'px';
    bar.style.top = Math.max(4, y) + 'px';
  }
  function selectDrawing(i) {
    state.selected = i;
    renderObjects(); draw();
  }
  function cloneSelectedDrawing() {
    var d = selectedDrawing(); if (!d) return;
    var copy = JSON.parse(JSON.stringify(d));
    copy.locked = false; copy.hidden = false;
    copy.points = copy.points.map(function (pt) {
      return { time: pt.time + TF_SEC[state.tf], price: pt.price };
    });
    state.drawings.push(copy); state.selected = state.drawings.length - 1;
    commitDrawings(); draw();
  }
  function updateUndoButtons() {
    if (els.undoBtn) els.undoBtn.disabled = !state.history.canUndo();
    if (els.redoBtn) els.redoBtn.disabled = !state.history.canRedo();
  }
  function undoDrawings() {
    var prev = state.history.undo();
    if (prev) { state.drawings = prev; state.selected = -1; saveDrawings(); }
    updateUndoButtons(); draw();
  }
  function redoDrawings() {
    var next = state.history.redo();
    if (next) { state.drawings = next; state.selected = -1; saveDrawings(); }
    updateUndoButtons(); draw();
  }

  // ------------------------------------------------------------ indicators
  function indConfig() {
    var cfg = { on: {}, params: {}, colors: {} };
    els.indGrid.querySelectorAll('[data-ind]').forEach(function (el) {
      cfg.on[el.dataset.ind] = el.checked;
    });
    els.indGrid.querySelectorAll('[data-param]').forEach(function (el) {
      cfg.params[el.dataset.param] = parseFloat(el.value) || 0;
    });
    els.indGrid.querySelectorAll('[data-color]').forEach(function (el) {
      cfg.colors[el.dataset.color] = colorOf(el);
    });
    cfg.profileMode = els.profileMode.value;
    cfg.profileBars = parseInt(els.profileBars.value, 10) || 100;
    cfg.profileBins = parseInt(els.profileBins.value, 10) || 24;
    return cfg;
  }
  function applyIndConfig(cfg) {
    if (!cfg) return;
    els.indGrid.querySelectorAll('[data-ind]').forEach(function (el) {
      // Missing indicator state means off (clean chart), never inherit
      // whatever happened to be enabled before loading a template.
      el.checked = !!(cfg.on && cfg.on[el.dataset.ind]);
    });
    els.indGrid.querySelectorAll('[data-param]').forEach(function (el) {
      if (cfg.params && cfg.params[el.dataset.param] != null) {
        el.value = cfg.params[el.dataset.param];
      }
    });
    els.indGrid.querySelectorAll('[data-color]').forEach(function (el) {
      if (cfg.colors && cfg.colors[el.dataset.color]) {
        setColor(el, cfg.colors[el.dataset.color]);
      }
    });
    if (cfg.profileMode) els.profileMode.value = cfg.profileMode;
    if (cfg.profileBars) els.profileBars.value = cfg.profileBars;
    if (cfg.profileBins) els.profileBins.value = cfg.profileBins;
    state.indCache = null;
  }
  function indicators() {
    var cfg = indConfig();
    var key = JSON.stringify(cfg) + '|' + state.avwapAnchorTime + '|' +
      state.candles.length + '|' +
      (state.candles.length ? state.candles[state.candles.length - 1].time : 0);
    if (state.indCache && state.indCache.key === key) return state.indCache.data;
    var c = state.candles, p = cfg.params, data = { cfg: cfg };
    var closes = c.map(function (x) { return x.close; });
    if (cfg.on.sma) data.sma = E.sma(closes, Math.max(2, p.sma | 0));
    if (cfg.on.ema) data.ema = E.ema(closes, Math.max(2, p.ema | 0));
    if (cfg.on.vwap) data.vwap = E.sessionVwap(c);
    if (cfg.on.avwap && state.avwapAnchorTime != null) {
      var anchorIdx = Math.round(idxOfTime(state.avwapAnchorTime));
      data.avwap = E.anchoredVwap(c, anchorIdx);
      data.avwapAnchorIdx = anchorIdx;
    }
    if (cfg.on.volume) {
      data.volMa = E.sma(c.map(function (x) { return x.volume || 0; }),
        Math.max(2, (p.volMa | 0) || 20));
    }
    if (cfg.on.delta) data.delta = E.deltaSeries(c);
    if (cfg.on.bb) data.bb = E.bollinger(c, Math.max(2, p.bb | 0), p.bbMult || 2);
    if (cfg.on.rsi) data.rsi = E.rsi(c, Math.max(2, p.rsi | 0));
    if (cfg.on.macd) data.macd = E.macd(c, p.macdFast | 0, p.macdSlow | 0, p.macdSignal | 0);
    if (cfg.on.atr) data.atr = E.atr(c, Math.max(2, p.atr | 0));
    if (cfg.on.hma) data.hma = E.hma(c, Math.max(2, p.hma | 0));
    if (cfg.on.vwma) data.vwma = E.vwma(c, Math.max(2, p.vwma | 0));
    if (cfg.on.donchian) data.donchian = E.donchian(c, Math.max(2, p.donchian | 0));
    if (cfg.on.keltner) data.keltner = E.keltner(c, Math.max(2, p.keltner | 0), p.keltnerMult || 2);
    if (cfg.on.supertrend) data.supertrend = E.supertrend(c, Math.max(2, p.supertrend | 0), p.supertrendMult || 3);
    if (cfg.on.ichimoku) data.ichimoku = E.ichimoku(c);
    if (cfg.on.pivots) data.pivots = E.pivotPoints(c);
    if (cfg.on.stochastic) data.stochastic = E.stochastic(c, Math.max(2, p.stochastic | 0));
    if (cfg.on.cci) data.cci = E.cci(c, Math.max(2, p.cci | 0));
    if (cfg.on.williams) data.williams = E.williamsR(c, Math.max(2, p.williams | 0));
    if (cfg.on.obv) data.obv = E.obv(c);
    if (cfg.on.mfi) data.mfi = E.mfi(c, Math.max(2, p.mfi | 0));
    state.indCache = { key: key, data: data };
    return data;
  }

  // -------------------------------------------------------------- geometry
  var canvas = els.chart, ctx = canvas.getContext('2d');
  var geom = null;
  function visibleCount() {
    return state.replay.active ? state.replay.idx + 1 : state.candles.length;
  }
  function computeGeom(w, h) {
    var ind = indicators();
    var panes = [];
    if (ind.cfg.on.volume) panes.push({ id: 'volume', h: 64, label: 'VOL' });
    if (ind.cfg.on.delta) panes.push({ id: 'delta', h: 72, label: 'DELTA / CVD' });
    if (ind.cfg.on.rsi) panes.push({ id: 'rsi', h: 84, label: 'RSI ' + ind.cfg.params.rsi });
    if (ind.cfg.on.macd) panes.push({ id: 'macd', h: 84, label: 'MACD' });
    if (ind.cfg.on.atr) panes.push({ id: 'atr', h: 64, label: 'ATR ' + ind.cfg.params.atr });
    if (ind.cfg.on.stochastic) panes.push({ id: 'stochastic', h: 76, label: 'STOCH' });
    if (ind.cfg.on.cci) panes.push({ id: 'cci', h: 76, label: 'CCI' });
    if (ind.cfg.on.williams) panes.push({ id: 'williams', h: 76, label: 'WILLIAMS %R' });
    if (ind.cfg.on.obv) panes.push({ id: 'obv', h: 64, label: 'OBV' });
    if (ind.cfg.on.mfi) panes.push({ id: 'mfi', h: 76, label: 'MFI' });
    var axisW = 72, timeH = 22;
    var panesH = panes.reduce(function (s, p) { return s + p.h; }, 0);
    var mainH = Math.max(140, h - timeH - panesH);
    var plotW = Math.max(80, w - axisW);
    var end = Math.min(state.view.end, visibleCount() + 4);
    var start = end - state.view.bars;
    var lo = Infinity, hi = -Infinity;
    var i0 = Math.max(0, Math.floor(start)), i1 = Math.min(visibleCount() - 1, Math.ceil(end));
    for (var i = i0; i <= i1; i++) {
      var c = state.candles[i];
      if (!c) continue;
      lo = Math.min(lo, c.low); hi = Math.max(hi, c.high);
      if (ind.bb && ind.bb.upper[i] != null) {
        hi = Math.max(hi, ind.bb.upper[i]); lo = Math.min(lo, ind.bb.lower[i]);
      }
      [ind.donchian && ind.donchian.upper, ind.keltner && ind.keltner.upper,
       ind.supertrend && ind.supertrend.values].forEach(function (series) {
        if (series && series[i] != null) hi = Math.max(hi, series[i]);
      });
      [ind.donchian && ind.donchian.lower, ind.keltner && ind.keltner.lower,
       ind.supertrend && ind.supertrend.values].forEach(function (series) {
        if (series && series[i] != null) lo = Math.min(lo, series[i]);
      });
    }
    if (els.sevOverlayToggle.checked && state.sev && state.sev.entry != null) {
      [state.sev.entry, state.sev.stopLoss, state.sev.takeProfit].forEach(function (v) {
        if (v != null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      });
    }
    if (!isFinite(lo) || hi <= lo) { lo = 0; hi = 1; }
    var pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    if (state.priceScaleFactor && state.priceScaleFactor !== 1) {
      var mid = (lo + hi) / 2, half = (hi - lo) / 2 * state.priceScaleFactor;
      lo = mid - half; hi = mid + half;
    }
    var y = mainH;
    panes.forEach(function (p) { p.y = y; y += p.h; });
    return {
      w: w, h: h, plotW: plotW, mainH: mainH, panes: panes, ind: ind,
      start: start, end: end, barW: plotW / state.view.bars, lo: lo, hi: hi,
      i0: i0, i1: i1,
    };
  }
  function xOf(g, idx) { return (idx - g.start + 0.5) * g.barW; }
  function scaleT(price) { // log scale transform (prices are positive)
    return chartSet().scale === 'log' && price > 0
      ? Math.log10(price) : price;
  }
  function yOf(g, price) {
    var lo = scaleT(g.lo), hi = scaleT(g.hi);
    var t = (scaleT(price) - lo) / (hi - lo);
    if (chartSet().invertScale) t = 1 - t;
    return g.mainH - t * g.mainH;
  }
  function idxAtX(g, x) { return g.start + x / g.barW - 0.5; }
  function priceAtY(g, y) {
    var lo = scaleT(g.lo), hi = scaleT(g.hi);
    var t = (g.mainH - y) / g.mainH;
    if (chartSet().invertScale) t = 1 - t;
    var v = lo + t * (hi - lo);
    return chartSet().scale === 'log' && g.lo > 0 ? Math.pow(10, v) : v;
  }
  function timeOfIdx(idx) {
    if (!state.candles.length) return 0;
    return state.candles[0].time + idx * TF_SEC[state.tf];
  }
  function idxOfTime(t) {
    if (!state.candles.length) return 0;
    return (t - state.candles[0].time) / TF_SEC[state.tf];
  }

  // ----------------------------------------------------------------- draw
  function line(g, series, color, width) {
    ctx.strokeStyle = paint(color, 0, 0, g.plotW, g.mainH); ctx.lineWidth = width || 1.2;
    ctx.beginPath();
    var started = false;
    for (var i = g.i0; i <= g.i1; i++) {
      var v = series[i];
      if (v == null || !isFinite(v)) { started = false; continue; }
      var x = xOf(g, i), y = yOf(g, v);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  function paneLine(g, pane, series, lo, hi, color) {
    ctx.strokeStyle = paint(color, 0, pane.y, g.plotW, pane.y + pane.h); ctx.lineWidth = 1.2; ctx.beginPath();
    var started = false;
    for (var i = g.i0; i <= g.i1; i++) {
      var v = series[i];
      if (v == null || !isFinite(v)) { started = false; continue; }
      var x = xOf(g, i);
      var y = pane.y + pane.h - (v - lo) / (hi - lo) * (pane.h - 14) - 4;
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  function seriesRange(g, series) {
    var lo = Infinity, hi = -Infinity;
    for (var i = g.i0; i <= g.i1; i++) {
      var v = series[i];
      if (v != null && isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    if (!isFinite(lo)) return [0, 1];
    if (hi <= lo) hi = lo + 1;
    return [lo, hi];
  }

  function drawSevOverlay(g) {
    if (!els.sevOverlayToggle.checked) return;
    var s = state.sev;
    if (!s || s.entry == null || (s.grade !== 'A' && s.grade !== 'B')) return;
    if (s.engulfingZone) {
      ctx.fillStyle = COLORS.zone;
      var y1 = yOf(g, s.engulfingZone[1]), y2 = yOf(g, s.engulfingZone[0]);
      ctx.fillRect(0, y1, g.plotW, Math.max(2, y2 - y1));
      ctx.fillStyle = COLORS.gold; ctx.font = '11px system-ui';
      ctx.fillText('engulfing zone', 8, y1 - 4);
    }
    [[s.entry, COLORS.blue, 'ENTRY ' + (s.entryModel || '')],
     [s.stopLoss, COLORS.down, 'SL'],
     [s.takeProfit, COLORS.up, 'DOL/TP']].forEach(function (row) {
      if (row[0] == null) return;
      var y = yOf(g, row[0]);
      ctx.strokeStyle = row[1]; ctx.lineWidth = 1.4;
      ctx.setLineDash([6, 4]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(g.plotW, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = row[1]; ctx.font = 'bold 11px system-ui';
      ctx.fillText(row[2] + ' ' + fmtP(row[0]), 8, y - 5);
    });
  }

  // MSNR key levels on the chart TF, computed only from candles visible
  // at the current point (replay-safe). Fresh = solid, unfresh = dashed,
  // exhausted retired. Nearest 14 to last visible close, in price range.
  function drawMSNR(g) {
    if (!els.msnrToggle.checked || !state.candles.length) return;
    var n = visibleCount();
    var key = state.symbol + '|' + state.tf + '|' + n + '|' +
      state.candles[n - 1].time;
    if (!state.msnrCache || state.msnrCache.key !== key) {
      state.msnrCache = {
        key: key,
        levels: E.detectMSNRLevels(state.candles.slice(0, n)),
      };
    }
    var lastClose = state.candles[n - 1].close;
    var levels = state.msnrCache.levels.filter(function (l) {
      return l.state !== 'exhausted' && l.price >= g.lo && l.price <= g.hi;
    }).sort(function (a, b) {
      return Math.abs(a.price - lastClose) - Math.abs(b.price - lastClose);
    }).slice(0, 14);
    ctx.font = '10px system-ui';
    levels.forEach(function (l) {
      var y = yOf(g, l.price);
      var x0 = Math.max(0, xOf(g, idxOfTime(l.formedTime)));
      var col = l.side === 'support' ? COLORS.up : COLORS.down;
      ctx.strokeStyle = col;
      ctx.globalAlpha = l.state === 'fresh' ? 0.85 : 0.5;
      ctx.lineWidth = l.state === 'fresh' ? 1.4 : 1;
      ctx.setLineDash(l.state === 'fresh' ? [] : [5, 5]);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(g.plotW, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.textAlign = 'right';
      ctx.fillText(l.type + ' ' + l.state + ' · ' + l.uses + '/2 ' + fmtP(l.price),
        g.plotW - 6, y - 4);
      ctx.textAlign = 'left';
      ctx.globalAlpha = 1;
    });
  }


  function hexA(hex, alpha) {
    var str = String(hex || '');
    if (str.indexOf('linear-gradient') === 0) return paint(str, 0, 0, geom ? geom.plotW : 300, geom ? geom.mainH : 200);
    var m = str.match(/^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/);
    if (m) {
      var n = parseInt(m[1], 16), a = alpha * (m[2] ? parseInt(m[2], 16) / 255 : 1);
      return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
    }
    var r = str.match(/^rgba?\(([^)]+)\)$/);
    if (r) { var p = r[1].split(',').map(Number); return 'rgba(' + p[0] + ',' + p[1] + ',' + p[2] + ',' + alpha * (p[3] == null ? 1 : p[3]) + ')'; }
    return hex;
  }
  // Session shading: contiguous runs by primary session (NY > London >
  // Asia in overlaps), UTC windows from the engine.
  function drawSessions(g) {
    if (!els.sessionsToggle.checked) return;
    var cs = chartSet(), run = null;
    function flush(endIdx) {
      if (!run) return;
      var x0 = Math.max(0, xOf(g, run.start) - g.barW / 2);
      var x1 = Math.min(g.plotW, xOf(g, endIdx) + g.barW / 2);
      ctx.fillStyle = hexA(cs.sessionColors[run.id], cs.sessionOpacity);
      ctx.fillRect(x0, 0, Math.max(0, x1 - x0), g.mainH);
      if (x1 - x0 > 52) {
        ctx.fillStyle = hexA(cs.sessionColors[run.id], 0.85);
        ctx.font = '10px system-ui';
        ctx.fillText(run.label, x0 + 4, 12);
      }
      run = null;
    }
    for (var i = g.i0; i <= g.i1; i++) {
      var c = state.candles[i];
      if (!c) continue;
      var ids = E.sessionsAt(c.time);
      var id = ids.indexOf('ny') >= 0 ? 'ny'
        : ids.indexOf('london') >= 0 ? 'london'
        : ids.indexOf('asia') >= 0 ? 'asia' : null;
      if (!id) { flush(i - 1); continue; }
      if (run && run.id === id) continue;
      flush(i - 1);
      var meta = E.SESSIONS.filter(function (x) { return x.id === id; })[0];
      run = { id: id, label: meta.label, start: i };
    }
    flush(g.i1);
  }

  function profileCandles(g) {
    var mode = els.profileMode.value, n = visibleCount();
    if (mode === 'fixed') {
      var bars = parseInt(els.profileBars.value, 10) || 100;
      return state.candles.slice(Math.max(0, n - bars), n);
    }
    if (mode === 'selected' && state.selected >= 0) {
      var d = state.drawings[state.selected];
      if (d && d.type === 'rect' && d.points.length >= 2) {
        var t0 = Math.min(d.points[0].time, d.points[1].time);
        var t1 = Math.max(d.points[0].time, d.points[1].time);
        var seg = state.candles.slice(0, n).filter(function (c) {
          return c.time >= t0 && c.time <= t1;
        });
        if (seg.length >= 3) return seg;
      }
    }
    return state.candles.slice(g.i0, g.i1 + 1); // visible range
  }
  function drawProfile(g) {
    if (!g.ind.cfg.on.profile) return;
    var prof = E.volumeProfile(profileCandles(g),
      { bins: parseInt(els.profileBins.value, 10) || 24 });
    ctx.font = '10px system-ui';
    if (!prof.available) {
      ctx.fillStyle = COLORS.gold;
      ctx.fillText('Volume profile: volume/delta not available on this feed',
        8, g.mainH - 8);
      return;
    }
    var maxV = Math.max.apply(null, prof.bins.map(function (b) { return b.volume; }));
    var maxW = g.plotW * 0.18;
    prof.bins.forEach(function (b) {
      var yTop = yOf(g, b.priceHigh), yBot = yOf(g, b.priceLow);
      var w = maxV > 0 ? b.volume / maxV * maxW : 0;
      var inVa = b.priceLow >= prof.val - 1e-9 && b.priceHigh <= prof.vah + 1e-9;
      ctx.fillStyle = inVa ? 'rgba(90,167,255,.34)' : 'rgba(154,163,178,.20)';
      ctx.fillRect(g.plotW - w, yTop, w, Math.max(1, yBot - yTop - 1));
    });
    [[prof.poc, COLORS.gold, 'POC', []],
     [prof.vah, COLORS.blue, 'VAH', [5, 4]],
     [prof.val, COLORS.blue, 'VAL', [5, 4]]].forEach(function (row) {
      var y = yOf(g, row[0]);
      ctx.strokeStyle = row[1]; ctx.lineWidth = 1.2; ctx.setLineDash(row[3]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(g.plotW, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = row[1]; ctx.font = 'bold 10px system-ui';
      ctx.fillText(row[2] + ' ' + fmtP(row[0]), 8, y - 4);
    });
    ctx.font = '9px system-ui';
    prof.hvn.slice(0, 4).forEach(function (h) {
      ctx.fillStyle = COLORS.up;
      ctx.fillText('HVN ' + fmtP(h.price), g.plotW - maxW - 64, yOf(g, h.price) + 3);
    });
    prof.lvn.slice(0, 4).forEach(function (h) {
      ctx.fillStyle = COLORS.down;
      ctx.fillText('LVN ' + fmtP(h.price), g.plotW - maxW - 64, yOf(g, h.price) + 3);
    });
  }

  function drawMeasure(g) {
    var m = state.measure;
    if (!m || !m.a) return;
    var b = m.b || (state.cross ? {
      time: timeOfIdx(idxAtX(g, state.cross.x)),
      price: priceAtY(g, state.cross.y),
      index: Math.round(idxAtX(g, state.cross.x)),
    } : null);
    if (!b) return;
    var x1 = xOf(g, idxOfTime(m.a.time)), y1 = yOf(g, m.a.price);
    var x2 = xOf(g, idxOfTime(b.time)), y2 = yOf(g, b.price);
    var res = E.measure(m.a, b, TF_SEC[state.tf]);
    var col = res.priceDiff >= 0 ? chartSet().upColor : chartSet().downColor;
    ctx.fillStyle = hexA(col, 0.13);
    ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2),
      Math.abs(x2 - x1), Math.abs(y2 - y1));
    ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
    ctx.setLineDash([]);
    var secs = res.seconds;
    var dur = secs >= 86400 ? (secs / 86400).toFixed(1) + 'd'
      : secs >= 3600 ? (secs / 3600).toFixed(1) + 'h'
      : Math.round(secs / 60) + 'm';
    var label = (res.priceDiff >= 0 ? '+' : '') + fmtP(res.priceDiff) +
      ' (' + (res.pct >= 0 ? '+' : '') + res.pct.toFixed(2) + '%) · ' +
      res.bars + ' bars · ' + dur;
    ctx.font = 'bold 12px system-ui';
    var tw = ctx.measureText(label).width;
    var lx = Math.max(4, Math.min(g.plotW - tw - 14, (x1 + x2) / 2 - tw / 2));
    var ly = Math.max(16, Math.min(y1, y2) - 10);
    ctx.fillStyle = 'rgba(10,12,16,.88)';
    ctx.fillRect(lx - 6, ly - 14, tw + 12, 20);
    ctx.fillStyle = col;
    ctx.fillText(label, lx, ly);
  }

  function drawAlertLines(g) {
    (chartSet().alerts || []).forEach(function (a) {
      if (a.source !== state.source || a.symbol !== state.symbol || a.triggered) return;
      var y = yOf(g, a.price);
      if (y < 0 || y > g.mainH) return;
      ctx.strokeStyle = COLORS.gold; ctx.lineWidth = 1; ctx.setLineDash([2, 4]);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(g.plotW, y); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = COLORS.gold; ctx.font = '10px system-ui';
      ctx.fillText('🔔 ' + fmtP(a.price), g.plotW - 84, y - 4);
    });
  }

  function drawDrawings(g) {
    var all = state.drawings.slice();
    if (state.pendingPoint && state.cross) {
      var pendingPts = Array.isArray(state.pendingPoint)
        ? state.pendingPoint.slice() : [state.pendingPoint];
      pendingPts.push({ time: timeOfIdx(idxAtX(g, state.cross.x)),
        price: priceAtY(g, state.cross.y) });
      // 3-point tools preview with the live point duplicated until placed.
      while (pendingPts.length < 3 &&
             ['channel','fibext','longpos','shortpos'].includes(state.tool)) {
        pendingPts.push(pendingPts[pendingPts.length - 1]);
      }
      all.push({ type: state.tool, points: pendingPts, preview: true });
    }
    all.forEach(function (d, di) {
      if (d.hidden && !d.preview) return;
      var rawPts = d.points.map(function (p) {
        return { x: xOf(g, idxOfTime(p.time)), y: yOf(g, p.price), price: p.price };
      });
      var centerPx = rawPts.length ? {
        x: rawPts.reduce(function (a, p) { return a + p.x; }, 0) / rawPts.length,
        y: rawPts.reduce(function (a, p) { return a + p.y; }, 0) / rawPts.length,
      } : { x: 0, y: 0 };
      var rotDeg = d.preview ? 0 : (d.rotation || 0);
      var pts = rotDeg ? rawPts.map(function (pt) {
        return rotatePx(pt, centerPx, rotDeg);
      }) : rawPts;
      var isSel = di === state.selected && !d.preview;
      var dPaint = paint(d.color || COLORS.blue,
        Math.min.apply(null, pts.map(function (p) { return p.x; }).concat([0])),
        Math.min.apply(null, pts.map(function (p) { return p.y; }).concat([0])),
        Math.max.apply(null, pts.map(function (p) { return p.x; }).concat([g.plotW])),
        Math.max.apply(null, pts.map(function (p) { return p.y; }).concat([g.mainH])));
      ctx.strokeStyle = d.preview ? COLORS.gold : isSel ? COLORS.gold : dPaint;
      ctx.fillStyle = isSel ? COLORS.gold : dPaint;
      ctx.lineWidth = (d.width || chartSet().lineWidth) + (isSel ? 0.8 : 0);
      ctx.setLineDash(d.style === 'dotted' ? [1.5, 4] : (d.dashed || d.style === 'dashed') ? [6, 4] : []);
      if ((d.type === 'vertical' || d.type === 'horizontal' || d.type === 'hray') && pts[0]) {
        var lineAng = (rotDeg + (d.type === 'vertical' ? 90 : 0)) * Math.PI / 180;
        var ux = Math.cos(lineAng), uy = Math.sin(lineAng);
        var span = Math.max(g.plotW, g.mainH);
        ctx.beginPath();
        ctx.moveTo(pts[0].x - (d.type === 'hray' ? 0 : ux * span),
          pts[0].y - (d.type === 'hray' ? 0 : uy * span));
        ctx.lineTo(pts[0].x + ux * span, pts[0].y + uy * span); ctx.stroke();
        if (d.type !== 'vertical') {
          ctx.font = '11px system-ui';
          ctx.fillText(fmtP(pts[0].price), g.plotW + 4, pts[0].y + 3);
        }
      } else if (d.type === 'text' && pts[0]) {
        ctx.save(); ctx.translate(pts[0].x, pts[0].y);
        ctx.rotate(rotDeg * Math.PI / 180);
        ctx.font = '13px system-ui';
        ctx.fillText(d.text || '', 4, -4);
        ctx.restore();
        ctx.beginPath(); ctx.arc(pts[0].x, pts[0].y, 3, 0, 7); ctx.fill();
      } else if (pts.length >= 2) {
        if (d.type === 'ellipse') {
          ctx.beginPath();
          ctx.ellipse(centerPx.x, centerPx.y,
            Math.abs(rawPts[1].x - rawPts[0].x) / 2,
            Math.abs(rawPts[1].y - rawPts[0].y) / 2,
            rotDeg * Math.PI / 180, 0, Math.PI * 2);
          ctx.fillStyle = hexA(d.color || COLORS.blue, 0.10); ctx.fill(); ctx.stroke();
        } else if (d.type === 'arrow') {
          ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y); ctx.stroke();
          var ang = Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x);
          ctx.beginPath();
          ctx.moveTo(pts[1].x, pts[1].y);
          ctx.lineTo(pts[1].x - 10 * Math.cos(ang - 0.45), pts[1].y - 10 * Math.sin(ang - 0.45));
          ctx.lineTo(pts[1].x - 10 * Math.cos(ang + 0.45), pts[1].y - 10 * Math.sin(ang + 0.45));
          ctx.closePath(); ctx.fill();
        } else if ((d.type === 'channel' || d.type === 'fibext' ||
                    d.type === 'longpos' || d.type === 'shortpos') && pts.length >= 3) {
          if (d.type === 'channel') {
            var dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y;
            ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y);
            ctx.moveTo(pts[2].x, pts[2].y); ctx.lineTo(pts[2].x + dx, pts[2].y + dy); ctx.stroke();
            ctx.fillStyle = hexA(d.color || COLORS.blue, 0.08);
            ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(pts[1].x, pts[1].y);
            ctx.lineTo(pts[2].x + dx, pts[2].y + dy); ctx.lineTo(pts[2].x, pts[2].y);
            ctx.closePath(); ctx.fill();
          } else if (d.type === 'fibext') {
            var base = pts[1].price - pts[0].price;
            [0, 0.618, 1, 1.272, 1.618, 2, 2.618].forEach(function (f) {
              var price = pts[2].price + base * f, y = yOf(g, price);
              ctx.beginPath(); ctx.moveTo(Math.min(pts[0].x, pts[2].x), y);
              ctx.lineTo(g.plotW, y); ctx.stroke();
              ctx.font = '10px system-ui';
              ctx.fillText(f + ' ' + fmtP(price), Math.max(pts[0].x, pts[2].x) + 4, y + 3);
            });
          } else {
            var entry = pts[0].price, stop = pts[1].price, target = pts[2].price;
            var x0 = Math.min(pts[0].x, pts[1].x, pts[2].x), x1 = g.plotW;
            ctx.fillStyle = 'rgba(255,59,87,.16)';
            ctx.fillRect(x0, Math.min(yOf(g, entry), yOf(g, stop)), x1 - x0,
              Math.abs(yOf(g, stop) - yOf(g, entry)));
            ctx.fillStyle = 'rgba(53,217,154,.16)';
            ctx.fillRect(x0, Math.min(yOf(g, entry), yOf(g, target)), x1 - x0,
              Math.abs(yOf(g, target) - yOf(g, entry)));
            [[entry, COLORS.blue, 'ENTRY'], [stop, COLORS.down, 'STOP'],
             [target, COLORS.up, 'TARGET']].forEach(function (row) {
              var y = yOf(g, row[0]);
              ctx.strokeStyle = row[1]; ctx.beginPath(); ctx.moveTo(x0, y);
              ctx.lineTo(x1, y); ctx.stroke();
              ctx.fillStyle = row[1]; ctx.font = 'bold 10px system-ui';
              ctx.fillText(row[2] + ' ' + fmtP(row[0]), x0 + 4, y - 4);
            });
            var risk = Math.abs(entry - stop), reward = Math.abs(target - entry);
            ctx.fillStyle = COLORS.gold; ctx.font = 'bold 11px system-ui';
            ctx.fillText((d.type === 'longpos' ? 'LONG' : 'SHORT') + ' RR 1:' +
              (risk ? (reward / risk).toFixed(2) : '—'), x0 + 4, yOf(g, entry) + 14);
          }
        } else if (d.type === 'rect') {
          var corners = [
            { x: rawPts[0].x, y: rawPts[0].y }, { x: rawPts[1].x, y: rawPts[0].y },
            { x: rawPts[1].x, y: rawPts[1].y }, { x: rawPts[0].x, y: rawPts[1].y },
          ].map(function (pt) { return rotatePx(pt, centerPx, rotDeg); });
          ctx.fillStyle = 'rgba(90,167,255,.12)';
          ctx.beginPath();
          corners.forEach(function (pt, i) {
            if (i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);
          });
          ctx.closePath(); ctx.fill(); ctx.stroke();
        } else if (d.type === 'fib') {
          var hi = Math.max(pts[0].price, pts[1].price);
          var lo = Math.min(pts[0].price, pts[1].price);
          [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].forEach(function (f) {
            var price = hi - (hi - lo) * f, y = yOf(g, price);
            ctx.strokeStyle = 'rgba(183,139,255,.7)';
            ctx.beginPath();
            ctx.moveTo(Math.min(pts[0].x, pts[1].x), y);
            ctx.lineTo(Math.max(pts[0].x, pts[1].x), y);
            ctx.stroke();
            ctx.fillStyle = COLORS.purple; ctx.font = '10px system-ui';
            ctx.fillText((f * 100).toFixed(1) + '% ' + fmtP(price),
              Math.max(pts[0].x, pts[1].x) + 4, y + 3);
          });
        } else { // trendline / ray
          var x2 = pts[1].x, y2 = pts[1].y;
          if (d.type === 'ray' && pts[1].x !== pts[0].x) {
            var slope = (pts[1].y - pts[0].y) / (pts[1].x - pts[0].x);
            x2 = pts[1].x > pts[0].x ? g.plotW : 0;
            y2 = pts[0].y + slope * (x2 - pts[0].x);
          }
          ctx.beginPath(); ctx.moveTo(pts[0].x, pts[0].y); ctx.lineTo(x2, y2); ctx.stroke();
        }
      }
      ctx.setLineDash([]);
      if (d.locked && pts[0]) {
        ctx.font = '10px system-ui'; ctx.fillText('🔒', pts[0].x + 5, pts[0].y - 5);
      }
      pts.forEach(function (p) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, isSel ? 5 : 3, 0, 7); ctx.fill();
      });
      if (isSel && !d.locked) {
        var handle = rotatePx({ x: centerPx.x, y: centerPx.y - 42 }, centerPx, rotDeg);
        ctx.strokeStyle = COLORS.gold; ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(centerPx.x, centerPx.y);
        ctx.lineTo(handle.x, handle.y); ctx.stroke(); ctx.setLineDash([]);
        ctx.beginPath(); ctx.arc(handle.x, handle.y, 9, 0, 7);
        ctx.fillStyle = '#1e222d'; ctx.fill(); ctx.stroke();
        ctx.fillStyle = COLORS.gold; ctx.font = '11px system-ui';
        ctx.textAlign = 'center'; ctx.fillText('⟳', handle.x, handle.y + 4);
        ctx.textAlign = 'left';
        if (rotDeg) ctx.fillText(normAngle(rotDeg) + '°', handle.x + 12, handle.y + 4);
      }
    });
  }

  var drawQueued = false;
  function draw() { // coalesce bursts (pan/zoom/crosshair) into one frame
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(function () { drawQueued = false; drawNow(); updateDrawingToolbar(); });
  }
  function drawNow() {
    var rect = canvas.getBoundingClientRect();
    if (rect.width < 40) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1); // cap: perf on hi-dpi phones
    if (canvas.width !== Math.round(rect.width * dpr) ||
        canvas.height !== Math.round(rect.height * dpr)) {
      canvas.width = Math.round(rect.width * dpr);
      canvas.height = Math.round(rect.height * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var w = rect.width, h = rect.height;
    ctx.fillStyle = paint(chartSet().background, 0, 0, w, h);
    ctx.fillRect(0, 0, w, h);
    if (!state.candles.length) return;
    var g = geom = computeGeom(w, h);
    var ind = g.ind;

    drawSessions(g);
    if (chartSet().watermark) {
      ctx.save(); ctx.globalAlpha = 0.055; ctx.fillStyle = chartSet().textColor;
      ctx.font = '800 ' + Math.max(34, Math.min(72, g.plotW / 7)) + 'px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText(state.symbol, g.plotW / 2, g.mainH / 2);
      ctx.restore(); ctx.textAlign = 'left';
    }
    // grid + price axis (geometric steps on log scale)
    var axisFs = chartSet().axisFontSize || 11;
    ctx.font = axisFs + 'px system-ui'; ctx.fillStyle = chartSet().textColor;
    var dashFor = function (s) { return s === 'dashed' ? [6, 5] : s === 'dotted' ? [2, 4] : []; };
    var pctBase = state.candles[g.i0] ? state.candles[g.i0].close : null;
    for (var k = 0; k <= 6; k++) {
      var price = chartSet().scale === 'log' && g.lo > 0
        ? g.lo * Math.pow(g.hi / g.lo, k / 6)
        : g.lo + (g.hi - g.lo) * k / 6;
      var y = yOf(g, price);
      if (chartSet().gridVisible && chartSet().horzGrid) {
        ctx.strokeStyle = paint(chartSet().gridColor, 0, 0, g.plotW, g.mainH);
        ctx.lineWidth = 1; ctx.setLineDash(dashFor(chartSet().gridStyle));
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(g.plotW, y); ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.fillStyle = chartSet().textColor;
      ctx.fillText(chartSet().percentScale && pctBase
        ? ((price / pctBase - 1) * 100).toFixed(2) + '%'
        : fmtP(price), g.plotW + 6, y + 3);
    }
    // time axis (+ optional vertical grid)
    var step = Math.max(1, Math.floor(state.view.bars / 6));
    for (var ti = Math.ceil(g.start / step) * step; ti < g.end; ti += step) {
      if (ti < 0 || ti >= state.candles.length) continue;
      if (chartSet().gridVisible && chartSet().vertGrid) {
        ctx.strokeStyle = paint(chartSet().gridColor, 0, 0, g.plotW, g.mainH);
        ctx.lineWidth = 1; ctx.setLineDash(dashFor(chartSet().gridStyle));
        ctx.beginPath(); ctx.moveTo(xOf(g, ti), 0);
        ctx.lineTo(xOf(g, ti), g.mainH); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.fillStyle = chartSet().textColor;
      ctx.fillText(fmtTime(state.candles[ti].time, state.tf), xOf(g, ti) - 24, h - 6);
    }

    // bollinger band fill
    if (ind.bb) {
      ctx.fillStyle = 'rgba(90,167,255,.07)';
      ctx.beginPath();
      var started = false, i;
      for (i = g.i0; i <= g.i1; i++) {
        if (ind.bb.upper[i] == null) continue;
        var x = xOf(g, i);
        if (!started) { ctx.moveTo(x, yOf(g, ind.bb.upper[i])); started = true; }
        else ctx.lineTo(x, yOf(g, ind.bb.upper[i]));
      }
      for (i = g.i1; i >= g.i0; i--) {
        if (ind.bb.lower[i] == null) continue;
        ctx.lineTo(xOf(g, i), yOf(g, ind.bb.lower[i]));
      }
      ctx.closePath(); ctx.fill();
      line(g, ind.bb.upper, 'rgba(90,167,255,.55)', 1);
      line(g, ind.bb.lower, 'rgba(90,167,255,.55)', 1);
      line(g, ind.bb.middle, 'rgba(90,167,255,.35)', 1);
    }

    drawSevOverlay(g);

    // price series: candles / Heikin Ashi / bars / line / area
    var bodyW = Math.max(1, g.barW * chartSet().candleWidth);
    var chartType = chartSet().chartType || 'candles';
    var displayCandles = chartType === 'heikin'
      ? E.heikinAshi(state.candles) : state.candles;
    if (chartType === 'line' || chartType === 'area') {
      ctx.strokeStyle = chartSet().upColor;
      ctx.lineWidth = Math.max(1.4, chartSet().lineWidth);
      ctx.beginPath();
      var startedLine = false;
      for (var li = g.i0; li <= g.i1; li++) {
        var lc = displayCandles[li]; if (!lc) continue;
        var lx = xOf(g, li), ly = yOf(g, lc.close);
        if (!startedLine) { ctx.moveTo(lx, ly); startedLine = true; }
        else ctx.lineTo(lx, ly);
      }
      ctx.stroke();
      if (chartType === 'area' && startedLine) {
        ctx.lineTo(xOf(g, g.i1), g.mainH); ctx.lineTo(xOf(g, g.i0), g.mainH);
        ctx.closePath();
        ctx.fillStyle = hexA(chartSet().upColor, 0.14); ctx.fill();
      }
    } else {
      for (var ci = g.i0; ci <= g.i1; ci++) {
        var c = displayCandles[ci];
        if (!c) continue;
        var up = c.close >= c.open;
        var col = up ? chartSet().upColor : chartSet().downColor;
        var cx = xOf(g, ci);
        ctx.strokeStyle = up ? chartSet().wickUpColor : chartSet().wickDownColor;
        ctx.fillStyle = col; ctx.lineWidth = 1;
        if (chartSet().showWicks) {
          ctx.beginPath(); ctx.moveTo(cx, yOf(g, c.high));
          ctx.lineTo(cx, yOf(g, c.low)); ctx.stroke();
        }
        if (chartType === 'bars') {
          ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, chartSet().lineWidth);
          ctx.beginPath();
          ctx.moveTo(cx - bodyW / 2, yOf(g, c.open)); ctx.lineTo(cx, yOf(g, c.open));
          ctx.moveTo(cx, yOf(g, c.close)); ctx.lineTo(cx + bodyW / 2, yOf(g, c.close));
          ctx.stroke();
        } else {
          var yO = yOf(g, c.open), yC = yOf(g, c.close);
          var bodyH = Math.max(1, Math.abs(yC - yO));
          if (chartSet().hollowCandles && up) {
            ctx.strokeStyle = up ? chartSet().borderUpColor : chartSet().borderDownColor;
            ctx.strokeRect(cx - bodyW / 2, Math.min(yO, yC), bodyW, bodyH);
          } else {
            ctx.fillRect(cx - bodyW / 2, Math.min(yO, yC), bodyW, bodyH);
            if (chartSet().showBorders && bodyW > 2) {
              ctx.strokeStyle = up ? chartSet().borderUpColor : chartSet().borderDownColor;
              ctx.strokeRect(cx - bodyW / 2, Math.min(yO, yC), bodyW, bodyH);
            }
          }
        }
      }
    }
    // compare overlay: normalized % from first visible close, own scale
    if (state.compare && state.compare.candles && state.compare.candles.length) {
      var cmpByTime = {};
      state.compare.candles.forEach(function (cc) { cmpByTime[cc.time] = cc.close; });
      var baseMain = null, baseCmp = null;
      for (var bi = g.i0; bi <= g.i1; bi++) {
        if (state.candles[bi] && cmpByTime[state.candles[bi].time]) {
          baseMain = state.candles[bi].close;
          baseCmp = cmpByTime[state.candles[bi].time]; break;
        }
      }
      if (baseMain && baseCmp) {
        ctx.strokeStyle = COLORS.purple; ctx.lineWidth = 1.6;
        ctx.setLineDash([7, 4]); ctx.beginPath();
        var cmpStarted = false;
        for (var ki = g.i0; ki <= g.i1; ki++) {
          var mc = state.candles[ki];
          if (!mc || !cmpByTime[mc.time]) { cmpStarted = false; continue; }
          var pct = (cmpByTime[mc.time] / baseCmp - 1) * 100;
          var mainPctRange = Math.max(1,
            Math.abs((g.hi / baseMain - 1) * 100),
            Math.abs((g.lo / baseMain - 1) * 100));
          var yy = g.mainH / 2 - pct / mainPctRange * (g.mainH / 2 - 18);
          var xx = xOf(g, ki);
          if (!cmpStarted) { ctx.moveTo(xx, yy); cmpStarted = true; }
          else ctx.lineTo(xx, yy);
        }
        ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = COLORS.purple; ctx.font = 'bold 11px system-ui';
        ctx.fillText('COMPARE ' + state.compare.source + ':' +
          state.compare.symbol + ' (% normalized)', 10, 34);
      }
    }
    var ic = ind.cfg.colors;
    if (ind.sma) line(g, ind.sma, ic.sma, chartSet().lineWidth);
    if (ind.ema) line(g, ind.ema, ic.ema, chartSet().lineWidth);
    if (ind.vwap) line(g, ind.vwap, ic.vwap, chartSet().lineWidth);
    if (ind.avwap) {
      line(g, ind.avwap, ic.avwap, chartSet().lineWidth);
      if (ind.avwapAnchorIdx != null) {
        var ax = xOf(g, ind.avwapAnchorIdx);
        ctx.strokeStyle = hexA(ic.avwap, 0.6); ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(ax, 0); ctx.lineTo(ax, g.mainH); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = ic.avwap; ctx.font = '11px system-ui';
        ctx.fillText('⚓ AVWAP', ax + 4, 24);
      }
    }

    if (ind.hma) line(g, ind.hma, ic.hma, chartSet().lineWidth);
    if (ind.vwma) line(g, ind.vwma, ic.vwma, chartSet().lineWidth);
    if (ind.donchian) {
      line(g, ind.donchian.upper, ic.donchian, 1);
      line(g, ind.donchian.middle, hexA(ic.donchian, 0.55), 1);
      line(g, ind.donchian.lower, ic.donchian, 1);
    }
    if (ind.keltner) {
      line(g, ind.keltner.upper, ic.keltner, 1);
      line(g, ind.keltner.middle, hexA(ic.keltner, 0.55), 1);
      line(g, ind.keltner.lower, ic.keltner, 1);
    }
    if (ind.supertrend) line(g, ind.supertrend.values, ic.supertrend, 1.6);
    if (ind.ichimoku) {
      line(g, ind.ichimoku.tenkan, COLORS.blue, 1);
      line(g, ind.ichimoku.kijun, COLORS.down, 1);
      line(g, ind.ichimoku.senkouA, hexA(COLORS.up, 0.75), 1);
      line(g, ind.ichimoku.senkouB, hexA(COLORS.down, 0.75), 1);
      line(g, ind.ichimoku.chikou, hexA(ic.ichimoku, 0.8), 1);
    }
    if (ind.pivots) {
      ['p','r1','r2','r3','s1','s2','s3'].forEach(function (key) {
        line(g, ind.pivots[key], key === 'p' ? COLORS.gold :
          key[0] === 'r' ? hexA(COLORS.down, 0.65) : hexA(COLORS.up, 0.65), 1);
      });
    }
    drawProfile(g);
    drawMSNR(g);
    drawAlertLines(g);
    drawDrawings(g);
    drawMeasure(g);

    // subpanes
    g.panes.forEach(function (pane) {
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath(); ctx.moveTo(0, pane.y); ctx.lineTo(g.plotW, pane.y); ctx.stroke();
      ctx.fillStyle = COLORS.text; ctx.font = '10px system-ui';
      ctx.fillText(pane.label, 6, pane.y + 12);
      var i, c, x;
      if (pane.id === 'volume') {
        var maxV = 0;
        for (i = g.i0; i <= g.i1; i++) maxV = Math.max(maxV, state.candles[i].volume || 0);
        if (maxV > 0) {
          for (i = g.i0; i <= g.i1; i++) {
            c = state.candles[i];
            var vh = (c.volume || 0) / maxV * (pane.h - 16);
            ctx.fillStyle = hexA(c.close >= c.open
              ? chartSet().upColor : chartSet().downColor, 0.55);
            ctx.fillRect(xOf(g, i) - bodyW / 2, pane.y + pane.h - vh, bodyW, vh);
          }
          if (ind.volMa) {
            paneLine(g, pane, ind.volMa, 0, maxV, COLORS.gold);
            ctx.fillStyle = COLORS.gold; ctx.font = '10px system-ui';
            ctx.fillText('MA' + ind.cfg.params.volMa, 40, pane.y + 12);
          }
        } else {
          ctx.fillText('volume/delta not available on this feed', 44, pane.y + 12);
        }
      } else if (pane.id === 'delta') {
        if (!ind.delta || !ind.delta.available) {
          ctx.fillStyle = COLORS.gold;
          ctx.fillText('delta not available on this feed (no taker volume — Binance only)',
            86, pane.y + 12);
        } else {
          var dRange = seriesRange(g, ind.delta.delta);
          var dMax = Math.max(Math.abs(dRange[0]), Math.abs(dRange[1]), 1e-9);
          var zeroDy = pane.y + pane.h / 2 + 4;
          ctx.strokeStyle = COLORS.grid;
          ctx.beginPath(); ctx.moveTo(0, zeroDy); ctx.lineTo(g.plotW, zeroDy); ctx.stroke();
          for (i = g.i0; i <= g.i1; i++) {
            var dv = ind.delta.delta[i];
            if (dv == null) continue;
            var dh = dv / dMax * (pane.h / 2 - 10);
            ctx.fillStyle = hexA(dv >= 0 ? chartSet().upColor
              : chartSet().downColor, 0.7);
            ctx.fillRect(xOf(g, i) - bodyW / 2, Math.min(zeroDy, zeroDy - dh),
              bodyW, Math.max(1, Math.abs(dh)));
          }
          var cRange = seriesRange(g, ind.delta.cumulative);
          paneLine(g, pane, ind.delta.cumulative, cRange[0], cRange[1],
            ind.cfg.colors.delta);
          ctx.fillStyle = ind.cfg.colors.delta; ctx.font = '10px system-ui';
          ctx.fillText('CVD', g.plotW - 30, pane.y + 12);
        }
      } else if (pane.id === 'rsi' && ind.rsi) {
        [30, 70].forEach(function (lvl) {
          var yy = pane.y + pane.h - lvl / 100 * (pane.h - 14) - 4;
          ctx.strokeStyle = 'rgba(232,182,76,.4)';
          ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(g.plotW, yy); ctx.stroke();
          ctx.fillStyle = COLORS.text; ctx.fillText(String(lvl), g.plotW + 6, yy + 3);
        });
        paneLine(g, pane, ind.rsi, 0, 100, COLORS.gold);
      } else if (pane.id === 'macd' && ind.macd) {
        var r1 = seriesRange(g, ind.macd.macd), r2 = seriesRange(g, ind.macd.histogram);
        var lo = Math.min(r1[0], r2[0]), hi = Math.max(r1[1], r2[1]);
        var zeroY = pane.y + pane.h - (0 - lo) / (hi - lo) * (pane.h - 14) - 4;
        ctx.strokeStyle = COLORS.grid;
        ctx.beginPath(); ctx.moveTo(0, zeroY); ctx.lineTo(g.plotW, zeroY); ctx.stroke();
        for (i = g.i0; i <= g.i1; i++) {
          var hv = ind.macd.histogram[i];
          if (hv == null) continue;
          var hy = pane.y + pane.h - (hv - lo) / (hi - lo) * (pane.h - 14) - 4;
          ctx.fillStyle = hv >= 0 ? 'rgba(53,217,154,.6)' : 'rgba(255,59,87,.6)';
          ctx.fillRect(xOf(g, i) - bodyW / 2, Math.min(hy, zeroY), bodyW,
            Math.max(1, Math.abs(zeroY - hy)));
        }
        paneLine(g, pane, ind.macd.macd, lo, hi, COLORS.blue);
        paneLine(g, pane, ind.macd.signal, lo, hi, COLORS.down);
      } else if (pane.id === 'atr' && ind.atr) {
        var ra = seriesRange(g, ind.atr);
        paneLine(g, pane, ind.atr, Math.min(0, ra[0]), ra[1], COLORS.purple);
      } else if (pane.id === 'stochastic' && ind.stochastic) {
        [20, 80].forEach(function (lvl) {
          var yy = pane.y + pane.h - lvl / 100 * (pane.h - 14) - 4;
          ctx.strokeStyle = 'rgba(232,182,76,.4)';
          ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(g.plotW, yy); ctx.stroke();
        });
        paneLine(g, pane, ind.stochastic.k, 0, 100, ind.cfg.colors.stochastic);
        paneLine(g, pane, ind.stochastic.d, 0, 100, COLORS.down);
      } else if (pane.id === 'cci' && ind.cci) {
        var rc = seriesRange(g, ind.cci);
        paneLine(g, pane, ind.cci, Math.min(-100, rc[0]), Math.max(100, rc[1]),
          ind.cfg.colors.cci);
      } else if (pane.id === 'williams' && ind.williams) {
        paneLine(g, pane, ind.williams, -100, 0, ind.cfg.colors.williams);
      } else if (pane.id === 'obv' && ind.obv) {
        if (!ind.obv.available) {
          ctx.fillStyle = COLORS.gold;
          ctx.fillText('OBV unavailable: no volume on this feed', 44, pane.y + 12);
        } else {
          var ro = seriesRange(g, ind.obv.values);
          paneLine(g, pane, ind.obv.values, ro[0], ro[1], ind.cfg.colors.obv);
        }
      } else if (pane.id === 'mfi' && ind.mfi) {
        paneLine(g, pane, ind.mfi, 0, 100, ind.cfg.colors.mfi);
      }
    });

    // last price line + axis tag (TradingView-style)
    var lastC = state.candles[visibleCount() - 1];
    if (lastC && !state.replay.active && (chartSet().lastPriceLine || chartSet().lastPriceLabel)) {
      var ly = yOf(g, lastC.close);
      if (ly >= 0 && ly <= g.mainH) {
        var lcol = lastC.close >= lastC.open ? chartSet().upColor : chartSet().downColor;
        if (chartSet().lastPriceLine) {
          ctx.strokeStyle = hexA(lcol, 0.65); ctx.setLineDash([5, 4]); ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(g.plotW, ly); ctx.stroke();
          ctx.setLineDash([]);
        }
        if (chartSet().lastPriceLabel) {
          ctx.fillStyle = lcol; ctx.fillRect(g.plotW + 1, ly - 10, 70, 20);
          ctx.fillStyle = '#fff'; ctx.font = 'bold 11px system-ui';
          ctx.fillText(fmtP(lastC.close), g.plotW + 6, ly + 4);
          if (chartSet().countdown) {
            var remain = Math.max(0, lastC.time + (TF_SEC[state.tf] || 900) -
              Math.floor(Date.now() / 1000));
            var mm = String(Math.floor(remain / 60)).padStart(2, '0');
            var ss = String(remain % 60).padStart(2, '0');
            ctx.fillStyle = chartSet().textColor; ctx.font = '10px system-ui';
            ctx.fillText(mm + ':' + ss, g.plotW + 6, ly + 24);
          }
        }
      }
    }
    // crosshair
    if (state.cross && state.cross.x <= g.plotW) {
      ctx.strokeStyle = hexA(chartSet().crosshairColor, 0.55);
      ctx.setLineDash(chartSet().crosshairStyle === 'solid' ? []
        : chartSet().crosshairStyle === 'dotted' ? [2, 4] : [4, 4]);
      ctx.beginPath();
      ctx.moveTo(state.cross.x, 0); ctx.lineTo(state.cross.x, g.mainH);
      if (state.cross.y <= g.mainH) {
        ctx.moveTo(0, state.cross.y); ctx.lineTo(g.plotW, state.cross.y);
      }
      ctx.stroke(); ctx.setLineDash([]);
      if (state.cross.y <= g.mainH) {
        ctx.fillStyle = '#262b36';
        ctx.fillRect(g.plotW + 2, state.cross.y - 9, 68, 18);
        ctx.fillStyle = '#f2f3f5'; ctx.font = '11px system-ui';
        ctx.fillText(fmtP(priceAtY(g, state.cross.y)), g.plotW + 6, state.cross.y + 4);
      }
    }
    if (state.demo) {
      ctx.fillStyle = 'rgba(232,182,76,.16)';
      ctx.font = '900 44px system-ui';
      ctx.fillText('DEMO', g.plotW / 2 - 70, g.mainH / 2);
    }
    if (state.replay.active) {
      ctx.fillStyle = COLORS.gold; ctx.font = 'bold 12px system-ui';
      ctx.fillText(state.replay.selecting
        ? 'REPLAY — click a bar to set start'
        : 'REPLAY — future hidden', 10, 18);
      var rx = xOf(g, state.replay.idx) + g.barW / 2;
      if (rx >= 0 && rx <= g.plotW) {
        ctx.strokeStyle = 'rgba(232,182,76,.75)'; ctx.setLineDash([6, 4]);
        ctx.beginPath(); ctx.moveTo(rx, 0); ctx.lineTo(rx, g.mainH); ctx.stroke();
        ctx.setLineDash([]);
      }
    }
  }

  function updateReadout(idx) {
    els.ohlcReadout.style.display = chartSet().showOhlc ? '' : 'none';
    var c = state.candles[idx];
    if (!c) { els.ohlcReadout.textContent = '—'; return; }
    var chg = c.open ? (c.close - c.open) / c.open * 100 : 0;
    els.ohlcReadout.innerHTML =
      '<b>' + esc(state.symbol) + ' ' + state.tf + '</b> ' +
      fmtTime(c.time, state.tf) + ' ' + tzLabel() + ' · O ' + fmtP(c.open) + ' H ' + fmtP(c.high) +
      ' L ' + fmtP(c.low) + ' C ' + fmtP(c.close) +
      ' <span class="' + (chg >= 0 ? 'pos' : 'neg') + '">' +
      (chg >= 0 ? '+' : '') + chg.toFixed(2) + '%</span>' +
      (c.volume ? ' · Vol ' + Math.round(c.volume).toLocaleString() : '') +
      (E.candleDelta(c) != null
        ? ' · Δ ' + Math.round(E.candleDelta(c)).toLocaleString() : '') +
      (state.demo ? ' · <b>DEMO</b>' : '');
  }

  // ------------------------------------------------------------ interaction
  var pointers = new Map(), drag = null, pinchDist = 0;
  var lastTap = null, tapStart = null;
  function evtPos(e) {
    var r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function distToSegment(p, a, b) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len2 = dx * dx + dy * dy || 1;
    var t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
  }
  function normAngle(deg) {
    var a = ((Number(deg) || 0) + 540) % 360 - 180;
    return Math.round(a * 10) / 10;
  }
  function rotatePx(pt, center, deg) {
    var rad = (Number(deg) || 0) * Math.PI / 180;
    var dx = pt.x - center.x, dy = pt.y - center.y;
    return { x: center.x + dx * Math.cos(rad) - dy * Math.sin(rad),
      y: center.y + dx * Math.sin(rad) + dy * Math.cos(rad),
      price: pt.price };
  }
  function drawingCenterPx(d) {
    var raw = d.points.map(function (p) {
      return { x: xOf(geom, idxOfTime(p.time)), y: yOf(geom, p.price) };
    });
    if (!raw.length) return { x: 0, y: 0 };
    return { x: raw.reduce(function (a, p) { return a + p.x; }, 0) / raw.length,
      y: raw.reduce(function (a, p) { return a + p.y; }, 0) / raw.length };
  }
  function drawingPointsPx(d) {
    var raw = d.points.map(function (p) {
      return { x: xOf(geom, idxOfTime(p.time)), y: yOf(geom, p.price) };
    });
    if (!d.rotation) return raw;
    var center = drawingCenterPx(d);
    return raw.map(function (pt) { return rotatePx(pt, center, d.rotation); });
  }
  function rotateHandlePx(d) {
    var center = drawingCenterPx(d);
    return rotatePx({ x: center.x, y: center.y - 42 }, center, d.rotation || 0);
  }
  function hitDrawing(pos) {
    if (!geom) return { index: -1, point: -1 };
    var best = -1, bestD = 14, bestPoint = -1;
    state.drawings.forEach(function (d, di) {
      if (d.hidden) return;
      var pts = drawingPointsPx(d);
      pts.forEach(function (pt, pi) {
        var pd = Math.hypot(pos.x - pt.x, pos.y - pt.y);
        if (pd < 10 && pd < bestD) { bestD = pd; best = di; bestPoint = pi; }
      });
      var dist;
      if (d.type === 'horizontal' || d.type === 'hray' || d.type === 'vertical') {
        var ang = ((d.rotation || 0) + (d.type === 'vertical' ? 90 : 0)) * Math.PI / 180;
        var span2 = 2000;
        dist = distToSegment(pos,
          { x: pts[0].x - Math.cos(ang) * span2, y: pts[0].y - Math.sin(ang) * span2 },
          { x: pts[0].x + Math.cos(ang) * span2, y: pts[0].y + Math.sin(ang) * span2 });
      }
      else if (d.type === 'rect' && pts.length >= 2) {
        var inX = pos.x >= Math.min(pts[0].x, pts[1].x) &&
                  pos.x <= Math.max(pts[0].x, pts[1].x);
        var inY = pos.y >= Math.min(pts[0].y, pts[1].y) &&
                  pos.y <= Math.max(pts[0].y, pts[1].y);
        dist = inX && inY ? 6 : Math.min(
          distToSegment(pos, pts[0], { x: pts[1].x, y: pts[0].y }),
          distToSegment(pos, pts[1], { x: pts[0].x, y: pts[1].y }));
      } else if (pts.length >= 2) dist = distToSegment(pos, pts[0], pts[1]);
      else dist = Math.hypot(pos.x - pts[0].x, pos.y - pts[0].y);
      if (dist < bestD) { bestD = dist; best = di; bestPoint = -1; }
    });
    return { index: best, point: bestPoint };
  }
  function eraseAt(pos) {
    var hit = hitDrawing(pos);
    if (hit.index >= 0) {
      if (state.drawings[hit.index].locked) { toast('Drawing is locked.'); return; }
      state.drawings.splice(hit.index, 1);
      state.selected = -1;
      commitDrawings(); draw();
    }
  }
  // Magnet: snap price to nearest OHLC within ~12px, time to candle open.
  function snappedPoint(pos) {
    var idxF = idxAtX(geom, pos.x);
    var price = priceAtY(geom, pos.y);
    var idx = Math.round(idxF);
    if (els.magnetToggle.checked) {
      var pxPerPrice = geom.mainH / Math.abs(geom.hi - geom.lo);
      var snap = E.snapToOHLC(state.candles, idxF, price, 12 / pxPerPrice);
      price = snap.price; idx = snap.index;
      return { time: Math.round(timeOfIdx(idx)), price: price, index: idx };
    }
    return { time: Math.round(timeOfIdx(idxF)), price: price, index: idx };
  }
  function setTool(tool) {
    state.tool = tool;
    state.pendingPoint = null;
    els.drawTools.querySelectorAll('[data-tool]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tool === tool);
    });
    canvas.style.cursor = tool === 'cursor' ? 'crosshair' : '';
    draw();
  }
  // TradingView behaviour: finishing a drawing returns to the crosshair
  // cursor, unless "Stay in drawing" is pinned on.
  function finishDrawing() {
    if (!chartSet().stayInDrawing) setTool('cursor');
    else draw();
  }
  function placePoint(pos) {
    if (!geom || pos.y > geom.mainH) return;
    var point = snappedPoint(pos);
    if (state.tool === 'avwap') {
      state.avwapAnchorTime = point.time;
      try { localStorage.setItem('sev-avwap:' + state.source + ':' + state.symbol, String(point.time)); }
      catch (_) { /* ignore */ }
      var avwapBox = els.indGrid.querySelector('[data-ind="avwap"]');
      if (avwapBox) avwapBox.checked = true;
      els.avwapNote.textContent = '(anchor ' + fmtTime(point.time, state.tf) + ')';
      state.indCache = null;
      finishDrawing();
      return;
    }
    if (state.tool === 'measure') {
      if (!state.measure || state.measure.b) state.measure = { a: point, b: null };
      else { state.measure.b = point; finishDrawing(); return; }
      draw();
      return;
    }
    var stored = { time: point.time, price: point.price };
    if (['horizontal','vertical','hray'].includes(state.tool)) {
      state.drawings.push({ type: state.tool, points: [stored] });
      state.selected = state.drawings.length - 1;
    } else if (state.tool === 'text') {
      var text = window.prompt('Note text:');
      if (!text) return;
      state.drawings.push({ type: 'text', points: [stored], text: text.slice(0, 80) });
      state.selected = state.drawings.length - 1;
    } else {
      var needed = ['channel','fibext','longpos','shortpos'].includes(state.tool) ? 3 : 2;
      if (!Array.isArray(state.pendingPoint)) state.pendingPoint = [];
      state.pendingPoint.push(stored);
      if (state.pendingPoint.length < needed) { draw(); return; }
      state.drawings.push({ type: state.tool, points: state.pendingPoint.slice() });
      state.pendingPoint = null;
      state.selected = state.drawings.length - 1;
    }
    commitDrawings();
    finishDrawing();
  }

  canvas.addEventListener('pointerdown', function (e) {
    canvas.setPointerCapture(e.pointerId);
    var pos = evtPos(e);
    pointers.set(e.pointerId, pos);
    if (pointers.size === 2) {
      var ps = Array.from(pointers.values());
      pinchDist = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
      drag = null;
      return;
    }
    tapStart = { t: Date.now(), x: pos.x, y: pos.y, pointerType: e.pointerType };
    if (state.replay.selecting && geom) {
      var sIdx = Math.round(idxAtX(geom, pos.x));
      state.replay.selecting = false;
      els.rpSelectStart.classList.remove('armed');
      els.rpSelectStart.textContent = '⌖ Start';
      state.replay.startIdx = Math.max(30, Math.min(state.candles.length - 1, sIdx));
      setReplayIdx(state.replay.startIdx);
      toast('Replay start set at bar ' + (state.replay.startIdx + 1) +
        ' — press ▶ to play.');
      return;
    }
    if (geom && pos.x > geom.plotW && (state.tool === 'cursor' || state.tool === 'select')) {
      drag = { axisScale: true, y: pos.y, factor: state.priceScaleFactor || 1 };
      return;
    }
    var selD = selectedDrawing();
    if (selD && !selD.locked && geom &&
        (state.tool === 'cursor' || state.tool === 'select')) {
      var handlePx = rotateHandlePx(selD);
      if (Math.hypot(pos.x - handlePx.x, pos.y - handlePx.y) < 16) {
        var cPx = drawingCenterPx(selD);
        drag = { rotateDrawing: state.selected, center: cPx,
          startAng: Math.atan2(pos.y - cPx.y, pos.x - cPx.x),
          origRotation: selD.rotation || 0, moved: false };
        return;
      }
    }
    if (state.tool === 'eraser') { eraseAt(pos); finishDrawing(); return; }
    if (state.tool === 'cursor' || state.tool === 'select') {
      var hit = hitDrawing(pos);
      if (hit.index >= 0) {
        state.selected = hit.index;
        renderObjects();
        if (state.drawings[hit.index].locked) { draw(); return; }
        drag = {
          moveDrawing: hit.index, movePoint: hit.point,
          startPos: pos, moved: false,
          orig: JSON.parse(JSON.stringify(state.drawings[hit.index].points)),
        };
        draw();
        return;
      }
      state.selected = -1;
      if (state.tool === 'select') { draw(); return; }
    } else { placePoint(pos); return; }
    drag = { x: pos.x, end: state.view.end };
  });
  canvas.addEventListener('pointermove', function (e) {
    var pos = evtPos(e);
    state.cross = pos;
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, pos);
    if (pointers.size === 2 && geom) {
      var ps = Array.from(pointers.values());
      var d = Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y);
      if (pinchDist > 0 && d > 0) zoomAt((ps[0].x + ps[1].x) / 2, pinchDist / d);
      pinchDist = d;
      draw();
      return;
    }
    if (drag && drag.axisScale) {
      state.priceScaleFactor = Math.max(0.15, Math.min(6,
        drag.factor * Math.exp((pos.y - drag.y) / 180)));
      draw();
    } else if (drag && drag.rotateDrawing != null) {
      var rd = state.drawings[drag.rotateDrawing];
      if (rd) {
        var delta = (Math.atan2(pos.y - drag.center.y, pos.x - drag.center.x) -
          drag.startAng) * 180 / Math.PI;
        var next = normAngle(drag.origRotation + delta);
        next = e.shiftKey ? Math.round(next / 15) * 15 : Math.round(next);
        rd.rotation = normAngle(next);
        drag.moved = true;
        if (els.dtAngle) els.dtAngle.value = rd.rotation;
      }
    } else if (drag && drag.moveDrawing != null && geom) {
      var d = state.drawings[drag.moveDrawing];
      if (d) {
        var dt = timeOfIdx(idxAtX(geom, pos.x)) -
                 timeOfIdx(idxAtX(geom, drag.startPos.x));
        var dp = priceAtY(geom, pos.y) - priceAtY(geom, drag.startPos.y);
        if (drag.movePoint >= 0) {
          var sp = snappedPoint(pos);
          d.points[drag.movePoint] = { time: sp.time, price: sp.price };
        } else {
          d.points = drag.orig.map(function (p) {
            return { time: Math.round(p.time + dt), price: p.price + dp };
          });
          if (els.magnetToggle.checked && d.points[0]) {
            var pxPerPrice = geom.mainH / Math.abs(geom.hi - geom.lo);
            var snap = E.snapToOHLC(state.candles,
              idxOfTime(d.points[0].time), d.points[0].price, 12 / pxPerPrice);
            var shift = snap.price - d.points[0].price;
            if (shift) d.points.forEach(function (p) { p.price += shift; });
          }
        }
        drag.moved = true;
      }
    } else if (drag && geom) {
      state.view.end = drag.end - (pos.x - drag.x) / geom.barW;
      clampView();
    }
    if (geom && pos.x <= geom.plotW) {
      state.crossTime = timeOfIdx(idxAtX(geom, pos.x));
      if (els.syncCrossToggle.checked) drawMiniPanes();
    }
    if (geom) {
      var idx = Math.round(idxAtX(geom, pos.x));
      if (idx >= 0 && idx < visibleCount()) updateReadout(idx);
    }
    draw();
  });
  function endPointer(e) {
    var pos = evtPos(e);
    // Double-tap (touch/pen): two quick taps on empty chart = settings.
    if (e.type === 'pointerup' && tapStart && e.pointerType !== 'mouse' &&
        Date.now() - tapStart.t < 300 &&
        Math.hypot(pos.x - tapStart.x, pos.y - tapStart.y) < 14 &&
        (state.tool === 'cursor' || state.tool === 'select') &&
        !(drag && drag.axisScale)) {
      var now = Date.now();
      if (lastTap && now - lastTap.t < 380 &&
          Math.hypot(pos.x - lastTap.x, pos.y - lastTap.y) < 44) {
        lastTap = null;
        if (geom && pos.x > geom.plotW) resetPriceScale();
        else if (hitDrawing(pos).index < 0) openChartSettings('symbol');
      } else lastTap = { t: now, x: pos.x, y: pos.y };
    }
    tapStart = null;
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (drag && (drag.moveDrawing != null || drag.rotateDrawing != null) && drag.moved) commitDrawings();
    drag = null;
  }
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('pointerleave', function () { state.cross = null; draw(); });
  function clampView() {
    state.view.bars = Math.max(15, Math.min(600, state.view.bars));
    state.view.end = Math.max(state.view.bars * 0.4,
      Math.min(visibleCount() + 10, state.view.end));
  }
  function zoomAt(x, factor) {
    if (!geom) return;
    var idx = idxAtX(geom, x);
    state.view.bars = Math.max(15, Math.min(600, state.view.bars * factor));
    state.view.end = idx + 0.5 + (geom.plotW - x) / (geom.plotW / state.view.bars);
    clampView();
  }
  canvas.addEventListener('wheel', function (e) {
    e.preventDefault();
    zoomAt(evtPos(e).x, e.deltaY > 0 ? 1.15 : 1 / 1.15);
    draw();
  }, { passive: false });

  els.drawTools.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-tool]');
    if (!btn) return;
    setTool(btn.dataset.tool);
  });
  function syncStayDrawingUi() {
    var on = !!chartSet().stayInDrawing;
    if (els.stayDrawingToggle) els.stayDrawingToggle.checked = on;
    if (els.stayDrawingBtn) {
      els.stayDrawingBtn.classList.toggle('active', on);
      els.stayDrawingBtn.setAttribute('aria-pressed', String(on));
    }
  }
  function setStayDrawing(on) {
    chartSet().stayInDrawing = !!on;
    syncStayDrawingUi();
    persistSettings();
    toast(on ? 'Stay in drawing <b>on</b> — tool stays active.'
      : 'Stay in drawing <b>off</b> — auto-return to crosshair.');
  }
  if (els.stayDrawingBtn) els.stayDrawingBtn.addEventListener('click', function () {
    setStayDrawing(!chartSet().stayInDrawing);
  });
  if (els.stayDrawingToggle) els.stayDrawingToggle.addEventListener('change', function () {
    setStayDrawing(els.stayDrawingToggle.checked);
  });
  els.clearDrawings.addEventListener('click', function () {
    state.drawings = []; state.pendingPoint = null; state.selected = -1;
    commitDrawings(); draw();
  });
  els.undoBtn.addEventListener('click', undoDrawings);
  els.redoBtn.addEventListener('click', redoDrawings);
  function deleteSelected() {
    if (state.selected < 0) return;
    if (state.drawings[state.selected] && state.drawings[state.selected].locked) {
      toast('Drawing is locked.'); return;
    }
    state.drawings.splice(state.selected, 1);
    state.selected = -1;
    commitDrawings(); draw();
  }
  els.deleteDrawing.addEventListener('click', deleteSelected);
  document.addEventListener('keydown', function (e) {
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redoDrawings(); else undoDrawings();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
      e.preventDefault(); redoDrawings();
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      deleteSelected();
    } else if (e.key === 'Escape') {
      state.pendingPoint = null; state.measure = null; state.selected = -1;
      draw();
    }
  });
  els.msnrToggle.addEventListener('change', settingsChanged);
  els.sevOverlayToggle.addEventListener('change', settingsChanged);
  var PREMIUM_INDICATORS = { profile:'orderflow', delta:'orderflow',
    obv:'orderflow', mfi:'orderflow', hma:'advancedIndicators',
    vwma:'advancedIndicators', donchian:'advancedIndicators',
    keltner:'advancedIndicators', supertrend:'advancedIndicators',
    ichimoku:'advancedIndicators', pivots:'advancedIndicators',
    stochastic:'advancedIndicators', cci:'advancedIndicators',
    williams:'advancedIndicators' };
  els.indGrid.addEventListener('change', function (e) {
    var box = e.target.closest('[data-ind]');
    if (box && box.checked && PREMIUM_INDICATORS[box.dataset.ind] &&
        !requireFeature(PREMIUM_INDICATORS[box.dataset.ind],
          box.dataset.ind + ' indicator')) {
      box.checked = false;
    }
    collectSettingsFromUi(); state.indCache = null; draw();
  });
  els.indGrid.addEventListener('input', function () {
    collectSettingsFromUi(); state.indCache = null; draw();
  });


  // ------------------------------------------ settings UI / templates
  function setSettingInput(el, v) {
    if (v == null) return;
    if (el.type === 'color') setColor(el, v);
    else if (el.type === 'checkbox') el.checked = !!v;
    else el.value = v;
  }
  function syncSettingInputs() {
    var cs = chartSet();
    [els.chartSettings, els.chartSettingsModalBody].forEach(function (root) {
      if (!root) return;
      root.querySelectorAll('[data-set]').forEach(function (el) {
        setSettingInput(el, cs[el.dataset.set]);
      });
      root.querySelectorAll('[data-session-color]').forEach(function (el) {
        setColor(el, cs.sessionColors[el.dataset.sessionColor]);
      });
    });
    if (els.csSessionsToggle) els.csSessionsToggle.checked = cs.sessions;
    els.ohlcReadout.style.display = cs.showOhlc ? '' : 'none';
  }
  function applySettingsToUi() {
    var cs = chartSet(), P = sevParams(), as = settings.alertSettings;
    syncSettingInputs();
    els.sevParams.querySelectorAll('[data-sev]').forEach(function (el) {
      var k = el.dataset.sev;
      el.value = k === 'gradeFilter' ? P.gradeFilter.join(',') : P[k];
    });
    els.sessionsToggle.checked = cs.sessions;
    els.msnrToggle.checked = cs.msnr;
    els.sevOverlayToggle.checked = cs.sevOverlay;
    els.indGrid.querySelectorAll('[data-ind]').forEach(function (el) {
      el.checked = !!(cs.indicators && cs.indicators[el.dataset.ind]);
    });
    els.indGrid.querySelectorAll('[data-param]').forEach(function (el) {
      var v = cs.indicatorParams && cs.indicatorParams[el.dataset.param];
      if (v != null) el.value = v;
    });
    els.magnetToggle.checked = cs.magnet;
    if (els.stayDrawingToggle) els.stayDrawingToggle.checked = !!cs.stayInDrawing;
    if (els.stayDrawingBtn) { els.stayDrawingBtn.classList.toggle('active', !!cs.stayInDrawing); els.stayDrawingBtn.setAttribute('aria-pressed', String(!!cs.stayInDrawing)); }
    els.syncCrossToggle.checked = cs.syncCrosshair;
    els.layoutSelect.value = String(cs.layout);
    els.providerFilter.value = cs.providerFilter || 'all';
    els.chartTypeSelect.value = cs.chartType || 'candles';
    els.profileMode.value = cs.profileMode;
    els.profileBars.value = cs.profileBars;
    els.profileBins.value = cs.profileBins;
    els.indGrid.querySelectorAll('[data-color]').forEach(function (el) {
      var col = cs.indicatorColors[el.dataset.color];
      if (col) setColor(el, col);
    });
    els.alertSound.checked = as.sound;
    els.alertNotify.checked = as.notification;
    els.alertRepeat.checked = as.repeat;
    els.alertPoll.value = as.pollSeconds;
    // Backtest defaults follow SEV parameters.
    els.btMinRR.value = P.minRR;
    els.btGrades.value = P.gradeFilter.join(',');
    els.btFees.value = P.feesBps;
    els.btSlippage.value = P.slippageBps;
    els.btSpread.value = P.spreadBps;
    els.btExpiry.value = P.expiryBars;
    renderWatchlist();
    renderAlerts();
    renderTemplateList();
    buildLayout(cs.layout, false);
    state.indCache = null;
    draw();
  }
  function collectSettingsFromUi(root) {
    var cs = chartSet();
    root = root || els.chartSettings;
    root.querySelectorAll('[data-set]').forEach(function (el) {
      var k = el.dataset.set;
      cs[k] = el.type === 'checkbox' ? el.checked
        : (el.type === 'number' || el.type === 'range') ? parseFloat(el.value)
        : el.type === 'color' ? colorOf(el) : el.value;
    });
    root.querySelectorAll('[data-session-color]').forEach(function (el) {
      cs.sessionColors[el.dataset.sessionColor] = colorOf(el);
    });
    cs.sessions = root === els.chartSettingsModalBody && els.csSessionsToggle
      ? els.csSessionsToggle.checked : els.sessionsToggle.checked;
    els.sessionsToggle.checked = cs.sessions;
    if (els.csSessionsToggle) els.csSessionsToggle.checked = cs.sessions;
    cs.msnr = els.msnrToggle.checked;
    cs.sevOverlay = els.sevOverlayToggle.checked;
    cs.indicators = cs.indicators || {};
    els.indGrid.querySelectorAll('[data-ind]').forEach(function (el) {
      cs.indicators[el.dataset.ind] = el.checked;
    });
    cs.indicatorParams = cs.indicatorParams || {};
    els.indGrid.querySelectorAll('[data-param]').forEach(function (el) {
      cs.indicatorParams[el.dataset.param] = parseFloat(el.value) || 0;
    });
    cs.magnet = els.magnetToggle.checked;
    if (els.stayDrawingToggle) cs.stayInDrawing = els.stayDrawingToggle.checked;
    cs.syncCrosshair = els.syncCrossToggle.checked;
    cs.layout = parseInt(els.layoutSelect.value, 10) || 1;
    cs.providerFilter = els.providerFilter.value;
    cs.chartType = els.chartTypeSelect.value;
    cs.profileMode = els.profileMode.value;
    cs.profileBars = parseInt(els.profileBars.value, 10) || 100;
    cs.profileBins = parseInt(els.profileBins.value, 10) || 24;
    els.indGrid.querySelectorAll('[data-color]').forEach(function (el) {
      cs.indicatorColors[el.dataset.color] = colorOf(el);
    });
    var P = {};
    els.sevParams.querySelectorAll('[data-sev]').forEach(function (el) {
      var k = el.dataset.sev;
      P[k] = k === 'gradeFilter' ? el.value.split(',')
        : k === 'dolMode' ? el.value : parseFloat(el.value);
    });
    settings.sevParams = P;
    settings.alertSettings = {
      sound: els.alertSound.checked,
      notification: els.alertNotify.checked,
      repeat: els.alertRepeat.checked,
      pollSeconds: parseInt(els.alertPoll.value, 10) || 30,
    };
    persistSettings();
  }
  function settingsChanged(root) {
    collectSettingsFromUi(root && root.querySelectorAll ? root : undefined);
    syncSettingInputs();
    applyBtDefaults();
    restartAlertPoll();
    state.indCache = null;
    draw();
    drawMiniPanes();
  }
  function applyBtDefaults() {
    var P = sevParams();
    els.btMinRR.value = P.minRR;
    els.btGrades.value = P.gradeFilter.join(',');
    els.btFees.value = P.feesBps;
    els.btSlippage.value = P.slippageBps;
    els.btSpread.value = P.spreadBps;
    els.btExpiry.value = P.expiryBars;
  }
  [els.chartSettings, els.sevParams].forEach(function (root) {
    root.addEventListener('input', function () { settingsChanged(root); });
    root.addEventListener('change', function () { settingsChanged(root); });
  });
  if (els.chartSettingsModalBody) {
    els.chartSettingsModalBody.addEventListener('input', function () {
      settingsChanged(els.chartSettingsModalBody);
    });
    els.chartSettingsModalBody.addEventListener('change', function () {
      settingsChanged(els.chartSettingsModalBody);
    });
  }
  [els.sessionsToggle, els.magnetToggle, els.syncCrossToggle,
   els.profileMode, els.profileBars, els.profileBins].forEach(function (el) {
    el.addEventListener('change', settingsChanged);
  });
  els.layoutSelect.addEventListener('change', function () {
    if (Number(els.layoutSelect.value) > 1 && !requireFeature('multiPane', 'Multi-pane')) {
      els.layoutSelect.value = '1';
    }
    collectSettingsFromUi();
    buildLayout(chartSet().layout, true);
  });
  els.providerFilter.addEventListener('change', function () {
    if (!['all','deriv','binance','stooq'].includes(els.providerFilter.value) &&
        !requireFeature('allProviders', 'All providers')) {
      els.providerFilter.value = 'all';
    }
    collectSettingsFromUi();
    buildSymbolOptions();
  });
  els.chartTypeSelect.addEventListener('change', function () {
    if (['heikin','bars','area'].includes(els.chartTypeSelect.value) &&
        !requireFeature('advancedIndicators', 'Premium chart types')) {
      els.chartTypeSelect.value = 'candles';
    }
    collectSettingsFromUi(); draw();
  });
  els.settingsReset.addEventListener('click', function () {
    settings.chartSettings = E.sanitizeChartSettings(
      Object.assign({}, E.DEFAULT_CHART_SETTINGS, {
        watchlist: chartSet().watchlist, alerts: chartSet().alerts,
      }));
    settings.sevParams = Object.assign({}, E.DEFAULT_SEV_PARAMS);
    settings.alertSettings = Object.assign({}, E.DEFAULT_ALERT_SETTINGS);
    persistSettings();
    applySettingsToUi();
  });


  // ---------------- chart settings modal (double-click / double-tap)
  var csReturnFocus = null;
  function openChartSettings(tab) {
    if (!els.chartSettingsModal) return;
    syncSettingInputs();
    csReturnFocus = document.activeElement;
    els.chartSettingsModal.hidden = false;
    if (tab) switchCsTab(tab);
    var x = els.chartSettingsModal.querySelector('.cs-x');
    if (x) x.focus({ preventScroll: true });
  }
  function closeChartSettings() {
    if (!els.chartSettingsModal || els.chartSettingsModal.hidden) return;
    els.chartSettingsModal.hidden = true;
    collectSettingsFromUi(els.chartSettingsModalBody);
    syncSettingInputs(); draw(); drawMiniPanes();
    if (csReturnFocus && csReturnFocus.focus) csReturnFocus.focus({ preventScroll: true });
  }
  function switchCsTab(name) {
    els.chartSettingsModal.querySelectorAll('[data-cs-tab]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.csTab === name);
    });
    els.chartSettingsModal.querySelectorAll('[data-cs-pane]').forEach(function (s) {
      s.hidden = s.dataset.csPane !== name;
    });
  }
  function resetPriceScale() { state.priceScaleFactor = 1; draw(); drawMiniPanes(); }
  function resetChartView() {
    state.priceScaleFactor = 1;
    state.view.bars = 120; state.view.end = visibleCount() + 4;
    clampView(); draw(); drawMiniPanes();
  }
  if (els.chartSettingsBtn) els.chartSettingsBtn.addEventListener('click', function () {
    openChartSettings('symbol');
  });
  if (els.chartSettingsModal) {
    els.chartSettingsModal.querySelectorAll('[data-cs-close]').forEach(function (el) {
      el.addEventListener('click', closeChartSettings);
    });
    els.chartSettingsModal.querySelectorAll('[data-cs-tab]').forEach(function (b) {
      b.addEventListener('click', function () { switchCsTab(b.dataset.csTab); });
    });
    els.chartSettingsModal.querySelectorAll('[data-cs-preset]').forEach(function (b) {
      b.addEventListener('click', function () {
        var cs = chartSet(), presets = {
          classic: { upColor:'#089981', downColor:'#f23645', wickUpColor:'#089981', wickDownColor:'#f23645', borderUpColor:'#089981', borderDownColor:'#f23645', background:'#131722', gridColor:'#1e222d', textColor:'#787b86', hollowCandles:false },
          mono: { upColor:'#d1d4dc', downColor:'#5d606b', wickUpColor:'#d1d4dc', wickDownColor:'#5d606b', borderUpColor:'#d1d4dc', borderDownColor:'#5d606b', background:'#131722', gridColor:'#1e222d', textColor:'#787b86', hollowCandles:false },
          gold: { upColor:'#e8b64c', downColor:'#f23645', wickUpColor:'#e8b64c', wickDownColor:'#f23645', borderUpColor:'#e8b64c', borderDownColor:'#f23645', background:'#0b0b0d', gridColor:'#232323', textColor:'#9aa3b2', hollowCandles:false },
          light: { upColor:'#089981', downColor:'#f23645', wickUpColor:'#089981', wickDownColor:'#f23645', borderUpColor:'#089981', borderDownColor:'#f23645', background:'#ffffff', gridColor:'#e0e3eb', textColor:'#5d606b', hollowCandles:false },
        };
        Object.assign(cs, presets[b.dataset.csPreset] || {});
        persistSettings(); syncSettingInputs(); draw(); drawMiniPanes();
      });
    });
  }
  if (els.csDefaults) els.csDefaults.addEventListener('click', function () {
    settings.chartSettings = E.sanitizeChartSettings(Object.assign({},
      E.DEFAULT_CHART_SETTINGS, { watchlist: chartSet().watchlist,
        alerts: chartSet().alerts, lastSymbol: chartSet().lastSymbol,
        lastSource: chartSet().lastSource, lastTf: chartSet().lastTf }));
    persistSettings(); applySettingsToUi(); resetPriceScale();
  });
  if (els.csResetScale) els.csResetScale.addEventListener('click', resetPriceScale);
  if (els.csResetView) els.csResetView.addEventListener('click', resetChartView);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      closeChartSettings();
      if (els.chartContextMenu) els.chartContextMenu.hidden = true;
    } else if (e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault(); openChartSettings('symbol');
    }
  });

  // Double-click: empty chart = settings, drawing = its settings,
  // price axis = reset auto-scale (TradingView behaviour).
  canvas.addEventListener('dblclick', function (e) {
    var pos = evtPos(e);
    if (geom && pos.x > geom.plotW) { resetPriceScale(); return; }
    var hit = (state.tool === 'cursor' || state.tool === 'select')
      ? hitDrawing(pos) : { index: -1 };
    if (hit.index >= 0) {
      state.selected = hit.index; renderObjects(); draw();
      setPanelTab('tools');
      var h = document.querySelector('#objectsPanel h2');
      if (h) h.scrollIntoView({ block: 'start' });
      return;
    }
    openChartSettings('symbol');
  });
  // Right-click context menu at the clicked price.
  var ctxPos = null;
  canvas.addEventListener('contextmenu', function (e) {
    e.preventDefault();
    if (!els.chartContextMenu) return;
    ctxPos = evtPos(e);
    var menu = els.chartContextMenu;
    menu.hidden = false;
    menu.style.left = Math.min(e.clientX, window.innerWidth - 240) + 'px';
    menu.style.top = Math.min(e.clientY, window.innerHeight - 320) + 'px';
  });
  document.addEventListener('pointerdown', function (e) {
    if (els.chartContextMenu && !els.chartContextMenu.hidden &&
        !els.chartContextMenu.contains(e.target)) {
      els.chartContextMenu.hidden = true;
    }
  });
  if (els.chartContextMenu) els.chartContextMenu.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-ctx]'); if (!btn) return;
    els.chartContextMenu.hidden = true;
    var act = btn.dataset.ctx;
    if (act === 'settings') openChartSettings('symbol');
    else if (act === 'reset') resetChartView();
    else if (act === 'snapshot') els.snapshotBtn.click();
    else if (act === 'fullscreen') els.fullscreenBtn.click();
    else if ((act === 'alert' || act === 'hline') && geom && ctxPos) {
      var price = priceAtY(geom, ctxPos.y);
      if (act === 'alert') {
        els.alertPrice.value = fmtP(price);
        setPanelTab('watch');
        els.alertPrice.focus({ preventScroll: true });
        toast('Alert price set from chart — tap Add alert to save it.');
      } else {
        var idx = Math.round(idxAtX(geom, ctxPos.x));
        state.drawings.push({ type: 'horizontal',
          points: [{ time: Math.round(timeOfIdx(idx)), price: price }] });
        state.selected = state.drawings.length - 1;
        commitDrawings(); draw();
      }
    }
  });

  var IND_TEMPLATES = {
    sev: { ema: true, volume: true, profile: true, msnr: true, sevOverlay: true },
    trend: { sma: true, ema: true, bb: true, volume: true },
    momentum: { ema: true, rsi: true, macd: true, atr: true, volume: true },
    orderflow: { vwap: true, avwap: true, volume: true, profile: true, delta: true },
    minimal: {},
  };
  els.indTemplate.addEventListener('change', function () {
    var tpl = IND_TEMPLATES[els.indTemplate.value];
    if (!tpl) return;
    els.indGrid.querySelectorAll('[data-ind]').forEach(function (el) {
      el.checked = !!tpl[el.dataset.ind];
    });
    els.msnrToggle.checked = !!tpl.msnr;
    els.sevOverlayToggle.checked = !!tpl.sevOverlay;
    collectSettingsFromUi();
    state.indCache = null;
    draw();
    drawMiniPanes();
  });

  function currentTemplate() {
    return {
      source: state.source, symbol: state.symbol, tf: state.tf,
      chain: els.chainSelect.value, msnr: els.msnrToggle.checked,
      sevOverlay: els.sevOverlayToggle.checked,
      indicators: indConfig(), drawings: state.drawings,
      chartSettings: chartSet(), sevParams: sevParams(),
      panes: state.panes.map(function (pn) {
        return { source: pn.source, symbol: pn.symbol, tf: pn.tf };
      }),
    };
  }
  function renderTemplateList() {
    var names = Object.keys(settings.templates || {}).sort();
    els.tplSelect.innerHTML = names.length
      ? names.map(function (n) {
          return '<option value="' + esc(n) + '">' + esc(n) + '</option>';
        }).join('')
      : '<option value="">— no templates saved —</option>';
  }
  els.tplSave.addEventListener('click', function () {
    if (!requireFeature('templates', 'Templates')) return;
    var name = els.tplName.value.trim().slice(0, 60);
    if (!name) { toast('Name the template first.'); return; }
    settings.templates[name] = currentTemplate();
    persistSettings();
    renderTemplateList();
    els.tplSelect.value = name;
    toast('Template <b>' + esc(name) + '</b> saved.');
  });
  function applyTemplate(tpl) {
    if (!tpl || typeof tpl !== 'object') return;
    if (tpl.chartSettings) {
      var keepWl = chartSet().watchlist, keepAlerts = chartSet().alerts;
      settings.chartSettings = E.sanitizeChartSettings(tpl.chartSettings);
      if (!settings.chartSettings.watchlist.length) {
        settings.chartSettings.watchlist = keepWl;
      }
      if (!settings.chartSettings.alerts.length) {
        settings.chartSettings.alerts = keepAlerts;
      }
    }
    if (tpl.sevParams) settings.sevParams = E.sanitizeSevParams(tpl.sevParams);
    if (tpl.chain) els.chainSelect.value = tpl.chain;
    // Old templates without explicit overlay state load clean/off.
    chartSet().msnr = tpl.msnr === true;
    chartSet().sevOverlay = tpl.sevOverlay === true;
    els.msnrToggle.checked = chartSet().msnr;
    els.sevOverlayToggle.checked = chartSet().sevOverlay;
    applyIndConfig(tpl.indicators);
    collectSettingsFromUi();
    applySettingsToUi();
    if (tpl.panes && tpl.panes.length) {
      tpl.panes.forEach(function (pn, i) {
        if (state.panes[i]) Object.assign(state.panes[i], pn);
      });
      buildLayout(chartSet().layout, true);
    }
    if (tpl.symbol && tpl.source) {
      state.source = tpl.source; state.symbol = tpl.symbol;
      state.tf = tpl.tf || state.tf;
      els.symbolSelect.value = state.source + ':' + state.symbol;
      els.tfGroup.querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('active', b.textContent === state.tf);
      });
      loadChart().then(function () {
        if (Array.isArray(tpl.drawings)) {
          state.drawings = tpl.drawings;
          state.selected = -1;
          commitDrawings();
          draw();
        }
      });
    } else if (Array.isArray(tpl.drawings)) {
      state.drawings = tpl.drawings;
      commitDrawings();
      draw();
    }
    persistSettings();
  }
  els.tplLoad.addEventListener('click', function () {
    if (!requireFeature('templates', 'Templates')) return;
    var tpl = settings.templates[els.tplSelect.value];
    if (tpl) { applyTemplate(tpl); toast('Template loaded.'); }
  });
  els.tplDelete.addEventListener('click', function () {
    var name = els.tplSelect.value;
    if (!name || !settings.templates[name]) return;
    delete settings.templates[name];
    persistSettings();
    renderTemplateList();
    toast('Template <b>' + esc(name) + '</b> deleted.');
  });
  els.tplExport.addEventListener('click', function () {
    if (!requireFeature('exportShare', 'Export')) return;
    download('sev-chart-templates.json', JSON.stringify({
      exportedAt: new Date().toISOString(), templates: settings.templates,
      chartSettings: chartSet(), sevParams: sevParams(),
      alertSettings: settings.alertSettings,
    }, null, 2), 'application/json');
  });
  els.tplImport.addEventListener('change', function () {
    var file = els.tplImport.files && els.tplImport.files[0];
    if (!file) return;
    file.text().then(function (text) {
      var data = JSON.parse(text);
      var templates = data.templates || data;
      if (!templates || typeof templates !== 'object') {
        throw new Error('no templates object in file');
      }
      var count = 0;
      Object.keys(templates).slice(0, 50).forEach(function (name) {
        if (templates[name] && typeof templates[name] === 'object') {
          settings.templates[name.slice(0, 60)] = templates[name];
          count++;
        }
      });
      persistSettings();
      renderTemplateList();
      toast('Imported <b>' + count + '</b> template(s).');
    }).catch(function (err) {
      toast('Import failed: ' + esc(err.message));
    });
    els.tplImport.value = '';
  });

  // ------------------------------------------------------------------- SEV
  function renderSev(sig, note) {
    state.sev = sig;
    var pillCls = sig.direction === 'sell' ? 'sell'
      : sig.direction === 'buy' ? 'buy' : 'wait';
    var head = '<span class="pill ' + pillCls + '">' +
      esc(sig.direction.toUpperCase()) + ' · ' + esc(sig.biasMethod) + '</span>' +
      '<b>Grade ' + esc(sig.grade) + '</b> · Score ' + sig.score + '/100 · ' +
      esc(sig.chain) + '<br>';
    if (sig.entry != null) {
      head += 'Model <b>' + esc(sig.entryModel || '—') + '</b> limit ' + fmtP(sig.entry) +
        ' · SL ' + fmtP(sig.stopLoss) + ' · DOL/TP ' + fmtP(sig.takeProfit) +
        ' · RR 1:' + sig.rr + ' · ' + esc(sig.status);
    } else {
      head += esc(sig.status) + ' — no entry model yet.';
    }
    if (note) head += '<br><span class="small">' + esc(note) + '</span>';
    head += '<br><span class="small">Invalidation: ' + esc(sig.invalidation) + '</span>';
    els.sevSummary.innerHTML = head;
    els.sevReasons.innerHTML = sig.reasons.map(function (r) {
      return '<li>' + esc(r) + '</li>';
    }).join('');
    draw();
  }
  function runSev(deadline) {
    els.sevBtn.disabled = true;
    els.sevSummary.textContent = 'Scanning HTF storyline/CRT → breakout → engulfing → entry model…';
    return ensureChains(500).then(function (chains) {
      var sig = E.scan({
        symbol: state.symbol, chain: chains.chain.join('→'),
        params: sevParams(),
        htf: closedOnly(chains.htf, chains.chain[0], deadline),
        mtf: closedOnly(chains.mtf, chains.chain[1], deadline),
        ltf: closedOnly(chains.ltf, chains.chain[2], deadline),
      });
      renderSev(sig, (chains.demo ? 'DEMO candles (API unavailable). ' : '') +
        (chains.demo ? '' : staleNote(chains.ltf, chains.chain[2]) + ' ') +
        (deadline ? 'Scan at replay point — only candles closed by then were used.' : ''));
    }).catch(function (err) {
      els.sevSummary.textContent = 'SEV scan failed: ' + err.message;
    }).then(function () { els.sevBtn.disabled = false; });
  }
  els.sevBtn.addEventListener('click', function () { runSev(null); });

  // ---------------------------------------------------------------- replay
  // TradingView-style bar replay: select start (chart click or date),
  // play/pause, speed 0.25x-20x, step +/-1 and +/-10, scrub, loop,
  // restart. Future bars stay hidden (visibleCount caps at replay idx).
  function replayLabel() {
    var c = state.candles[state.replay.idx];
    els.rpLabel.textContent = c
      ? 'Bar ' + (state.replay.idx + 1) + '/' + state.candles.length + ' · ' +
        fmtTime(c.time, state.tf) + ' ' + tzLabel() + ' · ' +
        (state.candles.length - 1 - state.replay.idx) + ' bars ahead hidden'
      : '';
    els.rpSlider.value = String(state.replay.idx);
    updateReadout(state.replay.idx);
  }
  function setReplayIdx(idx) {
    state.replay.idx = Math.max(30, Math.min(state.candles.length - 1, idx));
    if (state.view.end > state.replay.idx + 5 || state.view.end < state.replay.idx - 5) {
      state.view.end = state.replay.idx + 1;
    }
    clampView();
    replayLabel();
    draw();
  }
  function stopReplayTimer() {
    if (state.replay.timer) clearTimeout(state.replay.timer);
    state.replay.timer = null;
    state.replay.playing = false;
    els.rpPlay.textContent = '▶';
    els.rpPlay.classList.remove('playing');
  }
  function playReplay() {
    if (!state.replay.active) return;
    if (state.replay.idx >= state.candles.length - 1) {
      if (els.rpLoop.checked) setReplayIdx(state.replay.startIdx);
      else { stopReplayTimer(); return; }
    }
    state.replay.playing = true;
    els.rpPlay.textContent = '⏸';
    els.rpPlay.classList.add('playing');
    state.replay.timer = setTimeout(function () {
      setReplayIdx(state.replay.idx + 1);
      if (state.replay.playing) playReplay();
    }, parseInt(els.rpSpeed.value, 10) || 500);
  }
  function stopReplay() {
    stopReplayTimer();
    state.replay.active = false;
    state.replay.selecting = false;
    els.replayBar.hidden = true;
  }
  function enterReplay(selectStart) {
    if (!requireFeature('replay', 'Replay')) return false;
    if (state.candles.length < 40) { toast('Not enough bars loaded for replay.'); return false; }
    stopLive();
    state.replay.active = true;
    els.replayBar.hidden = false;
    els.rpSlider.min = '30';
    els.rpSlider.max = String(state.candles.length - 1);
    if (!state.replay.startIdx) {
      state.replay.startIdx = Math.floor(state.candles.length * 0.7);
    }
    setReplayIdx(state.replay.startIdx);
    if (selectStart) armReplaySelect();
    return true;
  }
  function armReplaySelect() {
    state.replay.selecting = true;
    els.rpSelectStart.classList.add('armed');
    els.rpSelectStart.textContent = '⌖ Click a bar…';
    toast('Click / tap the bar where replay should start. Esc cancels.');
  }
  els.replayBtn.addEventListener('click', function () {
    if (state.replay.active) { stopReplay(); state.view.end = state.candles.length; draw(); startLive(); return; }
    enterReplay(true); // TradingView flow: pick the start bar first
  });
  els.rpSelectStart.addEventListener('click', armReplaySelect);
  els.rpRestart.addEventListener('click', function () {
    stopReplayTimer(); setReplayIdx(state.replay.startIdx);
  });
  els.rpBack.addEventListener('click', function () { stopReplayTimer(); setReplayIdx(state.replay.idx - 1); });
  els.rpFwd.addEventListener('click', function () { stopReplayTimer(); setReplayIdx(state.replay.idx + 1); });
  els.rpBack10.addEventListener('click', function () { stopReplayTimer(); setReplayIdx(state.replay.idx - 10); });
  els.rpFwd10.addEventListener('click', function () { stopReplayTimer(); setReplayIdx(state.replay.idx + 10); });
  els.rpSlider.addEventListener('input', function () {
    stopReplayTimer();
    setReplayIdx(parseInt(els.rpSlider.value, 10));
  });
  els.rpPlay.addEventListener('click', function () {
    if (state.replay.playing) { stopReplayTimer(); return; }
    playReplay();
  });
  els.rpSpeed.addEventListener('change', function () {
    if (state.replay.playing) { clearTimeout(state.replay.timer); playReplay(); }
  });
  els.rpGoDate.addEventListener('click', function () {
    if (!els.rpStartDate.value) { toast('Pick a start date/time first.'); return; }
    var target = Math.floor(new Date(els.rpStartDate.value).getTime() / 1000);
    var best = 30, bestD = Infinity;
    state.candles.forEach(function (c, i) {
      var d = Math.abs(c.time - target);
      if (d < bestD) { bestD = d; best = i; }
    });
    stopReplayTimer();
    state.replay.startIdx = Math.max(30, best);
    setReplayIdx(state.replay.startIdx);
  });
  els.rpExit.addEventListener('click', function () {
    stopReplay(); state.view.end = state.candles.length; draw();
  });
  els.rpSev.addEventListener('click', function () {
    var c = state.candles[state.replay.idx];
    if (c) runSev(c.time + TF_SEC[state.tf]);
  });
  document.addEventListener('keydown', function (e) {
    if (!state.replay.active) return;
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === ' ') { e.preventDefault(); els.rpPlay.click(); }
    else if (e.key === 'ArrowRight') { stopReplayTimer(); setReplayIdx(state.replay.idx + (e.shiftKey ? 10 : 1)); }
    else if (e.key === 'ArrowLeft') { stopReplayTimer(); setReplayIdx(state.replay.idx - (e.shiftKey ? 10 : 1)); }
    else if (e.key === 'Escape' && state.replay.selecting) {
      state.replay.selecting = false;
      els.rpSelectStart.classList.remove('armed');
      els.rpSelectStart.textContent = '⌖ Start';
    }
  });

  // -------------------------------------------------------------- backtest
  function statsRow(label, s) {
    var pf = s.profitFactor === Infinity ? '∞' : s.profitFactor.toFixed(2);
    return '<tr><td>' + esc(label) + '</td><td>' + s.total + '</td><td>' +
      (s.winRate * 100).toFixed(0) + '%</td><td>' + s.avgR.toFixed(2) + '</td><td class="' +
      (s.totalR >= 0 ? 'pos' : 'neg') + '">' + s.totalR.toFixed(2) + '</td><td>' + pf +
      '</td><td>' + s.maxDrawdownR.toFixed(2) + '</td></tr>';
  }
  function drawEquity(equity) {
    var c = els.equityCanvas;
    c.hidden = equity.length === 0;
    if (!equity.length) return;
    var g = c.getContext('2d'), w = c.width, h = c.height;
    g.clearRect(0, 0, w, h);
    var vals = [0].concat(equity.map(function (p) { return p.cumR; }));
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
    if (hi <= lo) hi = lo + 1;
    var X = function (i) { return 8 + i / (vals.length - 1 || 1) * (w - 16); };
    var Y = function (v) { return h - 14 - (v - lo) / (hi - lo) * (h - 28); };
    g.strokeStyle = COLORS.grid;
    g.beginPath(); g.moveTo(0, Y(0)); g.lineTo(w, Y(0)); g.stroke();
    g.strokeStyle = COLORS.gold; g.lineWidth = 2; g.beginPath();
    vals.forEach(function (v, i) { i ? g.lineTo(X(i), Y(v)) : g.moveTo(X(i), Y(v)); });
    g.stroke();
    g.fillStyle = COLORS.text; g.font = '11px system-ui';
    g.fillText('Equity in R · final ' + vals[vals.length - 1].toFixed(2) + 'R', 8, 14);
  }
  function renderBacktest(res, note) {
    state.lastBacktest = res;
    var html = '<p class="small">' + esc(note) + ' Setups ' + res.setups +
      ' · expired pending ' + res.expiredPending + ' · deduped re-scans ' +
      res.deduped + '.</p>';
    html += '<table><thead><tr><th></th><th>Trades</th><th>Win%</th><th>Avg R</th>' +
      '<th>Total R</th><th>PF</th><th>Max DD (R)</th></tr></thead><tbody>' +
      statsRow('All', res.stats) +
      statsRow('Grade A', res.byGrade.A) + statsRow('Grade B', res.byGrade.B) +
      statsRow('QM', res.byModel.QM) + statsRow('SNRC1', res.byModel.SNRC1) +
      statsRow('SBR', res.byModel.SBR) + statsRow('RBS', res.byModel.RBS) +
      statsRow('GAP', res.byModel.GAP) +
      '</tbody></table>';
    if (!res.trades.length) {
      html += '<p class="small">No filled trades in range. That is a valid result: ' +
        'the gate stayed shut, or setups never retested before expiry.</p>';
    }
    els.btResults.innerHTML = html;
    drawEquity(res.equity);
    els.btExport.hidden = res.trades.length === 0;
    els.btTrades.innerHTML = res.trades.length
      ? '<table><thead><tr><th>Entry time (UTC)</th><th>Dir/Model</th><th>Grade</th>' +
        '<th>Entry</th><th>Exit</th><th>Reason</th><th>R</th></tr></thead><tbody>' +
        res.trades.map(function (t) {
          return '<tr><td>' + fmtTime(t.entryTime, 'M15') + '</td><td>' +
            esc(t.direction) + ' ' + esc(t.model) + '</td><td>' + esc(t.grade) +
            '</td><td>' + fmtP(t.entry) + '</td><td>' + fmtP(t.exit) + '</td><td>' +
            esc(t.exitReason) + '</td><td class="' + (t.r >= 0 ? 'pos' : 'neg') + '">' +
            t.r.toFixed(2) + '</td></tr>';
        }).join('') + '</tbody></table>'
      : '';
  }
  els.btRun.addEventListener('click', function () {
    if (!requireFeature('backtest', 'Backtest')) return;
    var bars = Math.max(100, Math.min(1000, parseInt(els.btBars.value, 10) || 1000));
    els.btRun.disabled = true;
    els.btStatus.textContent = 'Fetching chains + walking forward…';
    ensureChains(bars).then(function (chains) {
      // Let the status paint before the synchronous walk.
      return new Promise(function (resolve) { setTimeout(resolve, 30); })
        .then(function () {
          var res = E.backtest({
            symbol: state.symbol, chain: chains.chain.join('→'),
            htf: closedOnly(chains.htf, chains.chain[0]),
            mtf: closedOnly(chains.mtf, chains.chain[1]),
            ltf: closedOnly(chains.ltf, chains.chain[2]),
            durations: {
              htf: TF_SEC[chains.chain[0]], mtf: TF_SEC[chains.chain[1]],
              ltf: TF_SEC[chains.chain[2]],
            },
            params: sevParams(),
            minRR: parseFloat(els.btMinRR.value) || sevParams().minRR,
            grades: els.btGrades.value.split(','),
            feesBps: parseFloat(els.btFees.value) || 0,
            slippageBps: parseFloat(els.btSlippage.value) || 0,
            spreadBps: parseFloat(els.btSpread.value) || 0,
            expiryBars: parseInt(els.btExpiry.value, 10) || 96,
          });
          renderBacktest(res, (chains.demo ? 'DEMO candles (API unavailable). ' : '') +
            (chains.demo ? '' : staleNote(chains.ltf, chains.chain[2]) + ' ') +
            state.symbol + ' ' + chains.chain.join('→') + ', last ' + bars + ' LTF bars.');
          els.btStatus.textContent = 'Done — ' + res.trades.length + ' filled trades.';
        });
    }).catch(function (err) {
      els.btStatus.textContent = 'Backtest failed: ' + err.message;
    }).then(function () { els.btRun.disabled = false; });
  });
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type }));
    a.download = name;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }
  els.btCsv.addEventListener('click', function () {
    if (!state.lastBacktest) return;
    var rows = [['setup_time', 'entry_time', 'exit_time', 'direction', 'model',
      'grade', 'entry', 'stop_loss', 'take_profit', 'exit', 'exit_reason', 'rr', 'r']];
    state.lastBacktest.trades.forEach(function (t) {
      rows.push([t.setupTime, t.entryTime, t.exitTime, t.direction, t.model, t.grade,
        t.entry, t.stopLoss, t.takeProfit, t.exit, t.exitReason, t.rr, t.r]);
    });
    download('sev-backtest-' + state.symbol + '.csv',
      rows.map(function (r) { return r.join(','); }).join('\n'), 'text/csv');
  });
  els.btJson.addEventListener('click', function () {
    if (!state.lastBacktest) return;
    download('sev-backtest-' + state.symbol + '.json',
      JSON.stringify(state.lastBacktest, null, 2), 'application/json');
  });


  // ------------------------------------------------------------- toasts
  function toast(html) {
    var el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = html;
    els.toasts.appendChild(el);
    setTimeout(function () { el.remove(); }, 9000);
  }
  function beep() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      var ac = new AC(), osc = ac.createOscillator(), gain = ac.createGain();
      osc.frequency.value = 880;
      gain.gain.setValueAtTime(0.12, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.5);
      osc.connect(gain); gain.connect(ac.destination);
      osc.start(); osc.stop(ac.currentTime + 0.5);
    } catch (_) { /* audio blocked */ }
  }

  // ---------------------------------------------------------- watchlist
  var DEFAULT_WATCHLIST = [
    { source: 'deriv', symbol: 'R_100' },
    { source: 'deriv', symbol: 'frxXAUUSD' },
    { source: 'deriv', symbol: 'OTC_GDAXI' },
    { source: 'binance', symbol: 'BTCUSDT' },
    { source: 'binance', symbol: 'ETHUSDT' },
  ];
  function watchlist() {
    var wl = chartSet().watchlist;
    if (!wl || !wl.length) {
      chartSet().watchlist = DEFAULT_WATCHLIST.slice();
      return chartSet().watchlist;
    }
    return wl;
  }
  function renderWatchlist() {
    var wl = watchlist();
    els.watchlist.innerHTML = wl.map(function (w, i) {
      var key = w.source + ':' + w.symbol;
      var q = state.prevPrices['wl:' + key];
      var px = q ? fmtP(q.last) : '…';
      var chg = q && q.change != null
        ? ' <span class="' + (q.change >= 0 ? 'pos' : 'neg') + '">' +
          (q.change >= 0 ? '+' : '') + q.change.toFixed(2) + '%</span>' : '';
      return '<div class="wl-row" data-wl="' + i + '" role="button" tabindex="0">' +
        '<span class="sym">' + esc(w.symbol) + '</span>' +
        '<span class="src">' + esc(w.source) + '</span>' +
        '<span class="px">' + px + chg + '</span>' +
        '<button type="button" class="icon-btn" data-wl-remove="' + i +
        '" title="Remove">✕</button></div>';
    }).join('') || '<p class="small">Watchlist empty — add a symbol below.</p>';
  }
  function refreshWatchlist() {
    return Promise.all(watchlist().map(function (w) {
      return fetchCandles(w.source, w.symbol, 'D1', 3).then(function (cs) {
        var last = cs[cs.length - 1], prev = cs[cs.length - 2];
        state.prevPrices['wl:' + w.source + ':' + w.symbol] = {
          last: last.close,
          change: prev && prev.close
            ? (last.close - prev.close) / prev.close * 100 : null,
        };
      }).catch(function () { /* keep last shown */ });
    })).then(renderWatchlist);
  }
  els.watchlist.addEventListener('click', function (e) {
    var rm = e.target.closest('[data-wl-remove]');
    if (rm) {
      watchlist().splice(parseInt(rm.dataset.wlRemove, 10), 1);
      persistSettings(); renderWatchlist();
      return;
    }
    var row = e.target.closest('[data-wl]');
    if (!row) return;
    var w = watchlist()[parseInt(row.dataset.wl, 10)];
    if (!w) return;
    state.source = w.source; state.symbol = w.symbol;
    els.symbolSelect.value = w.source + ':' + w.symbol;
    loadChart();
  });
  function addToWatchlist(source, symbol) {
    symbol = String(symbol || '').trim();
    if (!symbol) return;
    if (!['deriv','binance','stooq'].includes(source) &&
        !requireFeature('allProviders', 'All providers')) return;
    var wl = watchlist();
    var wlMax = (state.access.limits && state.access.limits.watchlist) || 5;
    if (wl.length >= wlMax) {
      toast('Watchlist limit for your tier is <b>' + wlMax + '</b>.');
      return;
    }
    if (wl.some(function (w) {
      return w.source === source && w.symbol === symbol;
    })) { toast('Already on the watchlist.'); return; }
    wl.push({ source: source, symbol: symbol });
    persistSettings(); renderWatchlist(); refreshWatchlist();
  }
  els.wlAdd.addEventListener('click', function () {
    addToWatchlist(els.wlSource.value, els.wlSymbol.value);
    els.wlSymbol.value = '';
  });
  els.wlAddCurrent.addEventListener('click', function () {
    addToWatchlist(state.source, state.symbol);
  });
  els.wlRefresh.addEventListener('click', refreshWatchlist);

  // ------------------------------------------------------------- alerts
  function alerts() {
    if (!Array.isArray(chartSet().alerts)) chartSet().alerts = [];
    return chartSet().alerts;
  }
  function renderAlerts() {
    var list = alerts();
    els.alertList.innerHTML = list.length ? list.map(function (a, i) {
      return '<div class="alert-row' + (a.triggered ? ' triggered' : '') + '">' +
        '<span>🔔 <b>' + esc(a.symbol) + '</b> ' + fmtP(a.price) +
        ' <span class="src">' + esc(a.source) + '</span>' +
        (a.triggered ? ' · triggered' : '') + '</span>' +
        '<span class="spacer"></span>' +
        (a.triggered
          ? '<button type="button" class="icon-btn" data-alert-rearm="' + i +
            '" title="Re-arm">↺</button>' : '') +
        '<button type="button" class="icon-btn" data-alert-remove="' + i +
        '" title="Delete alert">✕</button></div>';
    }).join('') : '<p class="small">No alerts. Set a price, or select a horizontal level and use “From selected level”.</p>';
  }
  function addAlert(price) {
    price = Number(price);
    if (!isFinite(price) || price <= 0) { toast('Enter a valid alert price.'); return; }
    var alertMax = (state.access.limits && state.access.limits.alerts) || 3;
    if (alerts().filter(function (a) { return !a.triggered; }).length >= alertMax) {
      toast('Active alert limit for your tier is <b>' + alertMax + '</b>.');
      return;
    }
    alerts().push({
      id: Date.now() + '-' + Math.floor(Math.random() * 1e6),
      source: state.source, symbol: state.symbol, price: price,
      triggered: false, createdAt: Date.now(),
    });
    persistSettings(); renderAlerts(); draw();
    toast('Alert set: <b>' + esc(state.symbol) + '</b> at ' + fmtP(price) +
      ' (checks while this page is open).');
  }
  els.alertAdd.addEventListener('click', function () {
    addAlert(els.alertPrice.value);
  });
  els.alertFromDrawing.addEventListener('click', function () {
    var d = state.drawings[state.selected];
    if (!d || !d.points || !d.points[0]) {
      toast('Select a drawing first (click it), then use this button.');
      return;
    }
    addAlert(d.points[0].price);
  });
  els.alertList.addEventListener('click', function (e) {
    var rm = e.target.closest('[data-alert-remove]');
    var re = e.target.closest('[data-alert-rearm]');
    if (rm) alerts().splice(parseInt(rm.dataset.alertRemove, 10), 1);
    else if (re) alerts()[parseInt(re.dataset.alertRearm, 10)].triggered = false;
    else return;
    persistSettings(); renderAlerts(); draw();
  });
  [els.alertSound, els.alertNotify, els.alertRepeat, els.alertPoll]
    .forEach(function (el) { el.addEventListener('change', settingsChanged); });
  els.notifyPerm.addEventListener('click', function () {
    if (!('Notification' in window)) {
      toast('This browser has no Notification API.');
      return;
    }
    Notification.requestPermission().then(function (perm) {
      toast('Notification permission: <b>' + esc(perm) + '</b>');
    });
  });
  function fireAlert(a, price) {
    var msg = a.symbol + ' crossed ' + fmtP(a.price) +
      ' (now ' + fmtP(price) + ')';
    toast('🔔 <b>Price alert</b> — ' + esc(msg));
    if (settings.alertSettings.sound) beep();
    if (settings.alertSettings.notification &&
        'Notification' in window && Notification.permission === 'granted') {
      try { new Notification('SEV Radar price alert', { body: msg }); }
      catch (_) { /* blocked */ }
    }
    if (!settings.alertSettings.repeat) a.triggered = true;
    try {
      var hist = JSON.parse(localStorage.getItem('sev-alert-history') || '[]');
      hist.push({ symbol: a.symbol, source: a.source, alertPrice: a.price,
        price: price, firedAt: new Date().toISOString() });
      localStorage.setItem('sev-alert-history',
        JSON.stringify(hist.slice(-100)));
    } catch (_) {}
    if (window.SevRadarNative && SevRadarNative.notify) {
      try { SevRadarNative.notify('SEV Radar price alert', msg); } catch (_) {}
    }
    document.dispatchEvent(new CustomEvent('sev-alert-fired',
      { detail: { symbol: a.symbol, price: price } }));
  }
  function checkAlerts(source, symbol, price) {
    var key = source + ':' + symbol;
    var prev = state.prevPrices[key];
    state.prevPrices[key] = price;
    if (prev == null || prev === price) return;
    var changed = false;
    alerts().forEach(function (a) {
      if (a.source === source && a.symbol === symbol && !a.triggered &&
          E.alertCrossed(prev, price, a.price)) {
        fireAlert(a, price);
        changed = true;
      }
    });
    if (changed) { persistSettings(); renderAlerts(); draw(); }
  }
  var alertTimer = null;
  function pollAlerts() {
    var seen = {};
    alerts().filter(function (a) { return !a.triggered; }).forEach(function (a) {
      var key = a.source + ':' + a.symbol;
      if (seen[key]) return;
      seen[key] = true;
      fetchCandles(a.source, a.symbol, 'M15', 10).then(function (cs) {
        checkAlerts(a.source, a.symbol, cs[cs.length - 1].close);
      }).catch(function () { /* feed hiccup: retry next poll */ });
    });
  }
  function restartAlertPoll() {
    if (alertTimer) clearInterval(alertTimer);
    var secs = settings.alertSettings.pollSeconds || 30;
    alertTimer = setInterval(pollAlerts, secs * 1000);
  }
  els.refreshBtn.addEventListener('click', function () {
    loadChart().then(function () { pollAlerts(); refreshWatchlist(); });
  });

  // --------------------------------------------------------- multi-pane
  var FLAT_MARKETS = [];
  MARKETS.forEach(function (group) {
    group[2].forEach(function (m) {
      FLAT_MARKETS.push({ source: group[1], symbol: m[0], label: m[1] });
    });
  });
  function buildLayout(count, reload) {
    count = [1, 2, 4].indexOf(count) >= 0 ? count : 1;
    els.paneGrid.className = 'pane-grid layout-' + count;
    els.paneGrid.querySelectorAll('.mini-pane').forEach(function (el) {
      el.remove();
    });
    var defaults = [
      { source: 'binance', symbol: 'BTCUSDT', tf: 'M15' },
      { source: 'deriv', symbol: 'frxXAUUSD', tf: 'M15' },
      { source: 'deriv', symbol: 'OTC_GDAXI', tf: 'H1' },
    ];
    while (state.panes.length < count - 1) {
      state.panes.push(Object.assign({}, defaults[state.panes.length % 3],
        { candles: [], demo: false }));
    }
    state.panes = state.panes.slice(0, count - 1);
    state.panes.forEach(function (pane, i) {
      var wrap = document.createElement('div');
      wrap.className = 'mini-pane';
      var symOptions = FLAT_MARKETS.map(function (m) {
        var v = m.source + ':' + m.symbol;
        return '<option value="' + v + '"' +
          (m.source === pane.source && m.symbol === pane.symbol
            ? ' selected' : '') + '>' + esc(m.label) + ' · ' +
          esc(m.symbol) + '</option>';
      }).join('');
      var tfOptions = TFS.map(function (tf) {
        return '<option value="' + tf + '"' +
          (tf === pane.tf ? ' selected' : '') + '>' + tf + '</option>';
      }).join('');
      wrap.innerHTML = '<div class="mini-head">' +
        '<select data-pane-sym="' + i + '" aria-label="Pane market">' +
        symOptions + '</select>' +
        '<select data-pane-tf="' + i + '" aria-label="Pane timeframe">' +
        tfOptions + '</select>' +
        '<span class="mini-last" id="miniLast' + i + '">…</span></div>' +
        '<canvas data-pane-canvas="' + i + '"></canvas>';
      els.paneGrid.appendChild(wrap);
      pane.canvas = wrap.querySelector('canvas');
      pane.lastEl = wrap.querySelector('.mini-last');
      wrap.querySelector('[data-pane-sym]').addEventListener('change',
        function (e) {
          var parts = e.target.value.split(':');
          pane.source = parts[0]; pane.symbol = parts[1];
          loadPane(pane);
        });
      wrap.querySelector('[data-pane-tf]').addEventListener('change',
        function (e) { pane.tf = e.target.value; loadPane(pane); });
      pane.canvas.addEventListener('pointermove', function (e) {
        var r = pane.canvas.getBoundingClientRect();
        var x = e.clientX - r.left;
        if (!pane.candles.length || !pane.geom) return;
        var idx = pane.geom.start + x / pane.geom.barW;
        var c = pane.candles[Math.max(0, Math.min(pane.candles.length - 1,
          Math.round(idx)))];
        if (c && els.syncCrossToggle.checked) {
          state.crossTime = c.time;
          if (geom) {
            state.cross = { x: xOf(geom, idxOfTime(c.time)), y: -1 };
          }
          draw();
          drawMiniPanes();
        }
      });
      pane.canvas.addEventListener('dblclick', function () {
        state.source = pane.source; state.symbol = pane.symbol;
        state.tf = pane.tf;
        els.symbolSelect.value = pane.source + ':' + pane.symbol;
        els.tfGroup.querySelectorAll('button').forEach(function (b) {
          b.classList.toggle('active', b.textContent === state.tf);
        });
        loadChart();
      });
      if (reload || !pane.candles.length) loadPane(pane);
      else drawMiniPane(pane);
    });
    draw();
  }
  function loadPane(pane) {
    return fetchCandles(pane.source, pane.symbol, pane.tf, 300)
      .then(function (cs) { pane.candles = cs; pane.demo = false; })
      .catch(function () {
        pane.candles = demoCandles(pane.symbol, pane.tf, 300);
        pane.demo = true;
      })
      .then(function () { drawMiniPane(pane); });
  }
  function drawMiniPanes() {
    state.panes.forEach(drawMiniPane);
  }
  function drawMiniPane(pane) {
    if (!pane.canvas || !pane.candles.length) return;
    var rect = pane.canvas.getBoundingClientRect();
    if (rect.width < 40) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1); // cap: perf on hi-dpi phones
    if (pane.canvas.width !== Math.round(rect.width * dpr)) {
      pane.canvas.width = Math.round(rect.width * dpr);
      pane.canvas.height = Math.round(rect.height * dpr);
    }
    var g2 = pane.canvas.getContext('2d');
    g2.setTransform(dpr, 0, 0, dpr, 0, 0);
    var w = rect.width, h = rect.height, axisW = 64, plotW = w - axisW;
    var cs = pane.candles.slice(-120);
    var lo = Math.min.apply(null, cs.map(function (c) { return c.low; }));
    var hi = Math.max.apply(null, cs.map(function (c) { return c.high; }));
    var pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
    var barW = plotW / cs.length;
    pane.geom = { start: pane.candles.length - cs.length, barW: barW };
    var X = function (i) { return (i + 0.5) * barW; };
    var Y = function (price) {
      var t = chartSet().scale === 'log' && lo > 0
        ? (Math.log10(price) - Math.log10(lo)) /
          (Math.log10(hi) - Math.log10(lo))
        : (price - lo) / (hi - lo);
      return h - 18 - t * (h - 30);
    };
    g2.fillStyle = chartSet().background;
    g2.fillRect(0, 0, w, h);
    if (els.sessionsToggle.checked) {
      cs.forEach(function (c, i) {
        var ids = E.sessionsAt(c.time);
        var id = ids.indexOf('ny') >= 0 ? 'ny'
          : ids.indexOf('london') >= 0 ? 'london'
          : ids.indexOf('asia') >= 0 ? 'asia' : null;
        if (!id) return;
        g2.fillStyle = hexA(chartSet().sessionColors[id],
          chartSet().sessionOpacity);
        g2.fillRect(i * barW, 0, barW + 1, h - 18);
      });
    }
    g2.font = '10px system-ui'; g2.fillStyle = chartSet().textColor;
    for (var k = 0; k <= 4; k++) {
      var price = lo + (hi - lo) * k / 4, y = Y(price);
      g2.strokeStyle = chartSet().gridColor;
      g2.beginPath(); g2.moveTo(0, y); g2.lineTo(plotW, y); g2.stroke();
      g2.fillText(fmtP(price), plotW + 5, y + 3);
    }
    var bodyW = Math.max(1, barW * chartSet().candleWidth);
    cs.forEach(function (c, i) {
      var up = c.close >= c.open;
      g2.strokeStyle = up ? chartSet().wickUpColor : chartSet().wickDownColor;
      g2.fillStyle = up ? chartSet().upColor : chartSet().downColor;
      g2.beginPath();
      g2.moveTo(X(i), Y(c.high)); g2.lineTo(X(i), Y(c.low)); g2.stroke();
      var yO = Y(c.open), yC = Y(c.close);
      g2.fillRect(X(i) - bodyW / 2, Math.min(yO, yC), bodyW,
        Math.max(1, Math.abs(yC - yO)));
    });
    var emaOn = !!(chartSet().indicators && chartSet().indicators.ema);
    var ema = emaOn
      ? E.ema(pane.candles.map(function (c) { return c.close; }),
          Math.max(2, (chartSet().indicatorParams.ema | 0) || 21))
      : [];
    g2.strokeStyle = chartSet().indicatorColors.ema;
    g2.lineWidth = chartSet().lineWidth;
    g2.beginPath();
    var started = false, offset = pane.candles.length - cs.length;
    cs.forEach(function (c, i) {
      var v = ema[offset + i];
      if (v == null) return;
      if (!started) { g2.moveTo(X(i), Y(v)); started = true; }
      else g2.lineTo(X(i), Y(v));
    });
    g2.stroke();
    if (els.syncCrossToggle.checked && state.crossTime != null) {
      var idx = cs.findIndex(function (c) { return c.time >= state.crossTime; });
      if (idx >= 0) {
        g2.strokeStyle = 'rgba(242,243,245,.4)';
        g2.setLineDash([4, 4]);
        g2.beginPath();
        g2.moveTo(X(idx), 0); g2.lineTo(X(idx), h - 18); g2.stroke();
        g2.setLineDash([]);
      }
    }
    var last = cs[cs.length - 1];
    if (pane.lastEl) {
      pane.lastEl.textContent = pane.symbol + ' ' + pane.tf + ' · ' +
        fmtP(last.close) + (pane.demo ? ' · DEMO' : '');
    }
    g2.fillStyle = chartSet().textColor;
    g2.fillText(fmtTime(cs[0].time, pane.tf), 4, h - 5);
    var endLabel = fmtTime(last.time, pane.tf) + ' ' + tzLabel();
    g2.fillText(endLabel, Math.max(4, plotW - g2.measureText(endLabel).width), h - 5);
  }


  // ------------------------------------------------ premium panels
  function renderObjects() {
    if (!els.objectList) return;
    if (!state.drawings.length) {
      els.objectList.innerHTML = '<p class="small">No drawings on this market yet.</p>';
      return;
    }
    els.objectList.innerHTML = state.drawings.map(function (d, i) {
      var label = d.type + ' · ' + (d.points && d.points[0]
        ? fmtP(d.points[0].price) : '') + (d.text ? ' · ' + esc(d.text) : '');
      return '<div class="object-row' + (i === state.selected ? ' selected' : '') + '">' +
        '<button type="button" data-obj-select="' + i + '">' + esc(label) + '</button>' +
        '<button type="button" data-obj-lock="' + i + '" title="Lock/unlock">' +
          (d.locked ? '🔒' : '🔓') + '</button>' +
        '<button type="button" data-obj-hide="' + i + '" title="Hide/show">' +
          (d.hidden ? '◌' : '◉') + '</button>' +
        '<button type="button" data-obj-clone="' + i + '" title="Clone">⧉</button>' +
        '<button type="button" data-obj-delete="' + i + '" title="Delete">✕</button></div>';
    }).join('');
  }
  els.objectList.addEventListener('click', function (e) {
    var btn = e.target.closest('button'); if (!btn) return;
    var keys = ['objSelect','objLock','objHide','objClone','objDelete'];
    var key = keys.find(function (k) { return btn.dataset[k] != null; });
    if (!key) return;
    var i = parseInt(btn.dataset[key], 10), d = state.drawings[i];
    if (!d) return;
    if (key === 'objSelect') state.selected = i;
    else if (key === 'objLock') { d.locked = !d.locked; commitDrawings(); }
    else if (key === 'objHide') { d.hidden = !d.hidden; commitDrawings(); }
    else if (key === 'objClone') {
      var copy = JSON.parse(JSON.stringify(d));
      copy.locked = false;
      copy.points = copy.points.map(function (pt) {
        return { time: pt.time + TF_SEC[state.tf], price: pt.price };
      });
      state.drawings.push(copy); state.selected = state.drawings.length - 1;
      commitDrawings();
    } else if (key === 'objDelete') {
      if (d.locked) { toast('Drawing is locked.'); return; }
      state.drawings.splice(i, 1); state.selected = -1; commitDrawings();
    }
    renderObjects(); draw();
  });
  els.drawingStyleApply.addEventListener('click', function () {
    var d = state.drawings[state.selected];
    if (!d) { toast('Select a drawing first.'); return; }
    d.color = colorOf(els.drawingColor);
    d.width = Math.max(0.5, Math.min(6, parseFloat(els.drawingWidth.value) || 1.6));
    d.dashed = els.drawingDashed.checked; d.style = d.dashed ? 'dashed' : 'solid';
    commitDrawings(); draw();
  });

  // Floating toolbar actions (click/tap a drawing on the chart)
  if (els.drawingToolbar) {
    els.drawingToolbar.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
    els.dtColor.addEventListener('input', function () {
      var d = selectedDrawing(); if (!d) return;
      d.color = colorOf(els.dtColor); commitDrawings(); draw();
    });
    els.dtWidth.addEventListener('change', function () {
      var d = selectedDrawing(); if (!d) return;
      d.width = parseFloat(els.dtWidth.value) || 1.6; commitDrawings(); draw();
    });
    els.dtStyle.addEventListener('change', function () {
      var d = selectedDrawing(); if (!d) return;
      d.style = els.dtStyle.value; d.dashed = d.style === 'dashed';
      commitDrawings(); draw();
    });
    function setRotation(deg) {
      var d = selectedDrawing(); if (!d || d.locked) return;
      d.rotation = normAngle(deg);
      if (els.dtAngle) els.dtAngle.value = d.rotation;
      commitDrawings(); draw();
    }
    if (els.dtAngle) els.dtAngle.addEventListener('change', function () {
      setRotation(parseFloat(els.dtAngle.value) || 0);
    });
    if (els.dtRotateL) els.dtRotateL.addEventListener('click', function () {
      var d = selectedDrawing(); if (d) setRotation((d.rotation || 0) - 15);
    });
    if (els.dtRotateR) els.dtRotateR.addEventListener('click', function () {
      var d = selectedDrawing(); if (d) setRotation((d.rotation || 0) + 15);
    });
    els.dtClone.addEventListener('click', cloneSelectedDrawing);
    els.dtLock.addEventListener('click', function () {
      var d = selectedDrawing(); if (!d) return;
      d.locked = !d.locked; commitDrawings(); draw();
    });
    els.dtHide.addEventListener('click', function () {
      var d = selectedDrawing(); if (!d) return;
      d.hidden = true; state.selected = -1; commitDrawings(); draw();
      toast('Drawing hidden — show it again from Tools → Drawing objects.');
    });
    els.dtDelete.addEventListener('click', deleteSelected);
    els.dtClose.addEventListener('click', function () {
      state.selected = -1; renderObjects(); draw();
    });
    els.dtSettings.addEventListener('click', function () {
      var d = selectedDrawing(); if (!d) return;
      if (d.type === 'text') {
        var text = window.prompt('Note text:', d.text || '');
        if (text != null) { d.text = text.slice(0, 80); commitDrawings(); draw(); }
        return;
      }
      setPanelTab('tools');
      var panel = document.getElementById('objectsPanel');
      if (panel) panel.scrollIntoView({ block: 'start' });
    });
  }
  function setPanelTab(name) {
    document.querySelectorAll('[data-panel-tab]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.panelTab === name);
    });
    document.querySelectorAll('[data-panel]').forEach(function (panel) {
      panel.hidden = panel.dataset.panel !== name;
    });
    document.body.classList.toggle('show-rail', name !== 'chart');
    document.querySelectorAll('[data-mobile-panel]').forEach(function (b) {
      b.classList.toggle('active', b.dataset.mobilePanel === name);
    });
    if (name === 'chart') draw();
  }
  document.querySelectorAll('[data-panel-tab]').forEach(function (b) {
    b.addEventListener('click', function () { setPanelTab(b.dataset.panelTab); });
  });
  document.querySelectorAll('[data-mobile-panel]').forEach(function (b) {
    b.addEventListener('click', function () { setPanelTab(b.dataset.mobilePanel); });
  });

  function compareRows(asset) {
    var canonical = COMPARE_ASSETS[asset];
    var sources = canonical ? Object.keys(canonical)
      : ['binance','coinbase','kraken','okx','kucoin','gate',
        'mexc','bitstamp','bybit'];
    return Promise.all(sources.map(function (source) {
      var symbol = canonical ? canonical[source] : cryptoSymbol(source, asset);
      return fetchCandles(source, symbol, state.tf, 50).then(function (cs) {
        var last = cs[cs.length - 1], first = cs[0];
        return { source: source, symbol: symbol, ok: true,
          last: last.close,
          change: first.close ? (last.close - first.close) / first.close * 100 : null,
          high: Math.max.apply(null, cs.map(function (c) { return c.high; })),
          low: Math.min.apply(null, cs.map(function (c) { return c.low; })),
          volume: cs.reduce(function (sum, c) { return sum + (c.volume || 0); }, 0),
          candles: cs.length, time: last.time };
      }).catch(function (err) {
        return { source: source, symbol: symbol, ok: false,
          error: err.message, status: err.status || null };
      });
    }));
  }
  els.compareRun.addEventListener('click', function () {
    if (!requireFeature('providerCompare', 'Provider compare')) return;
    var asset = els.compareAsset.value;
    els.compareResults.innerHTML = '<p class="small">Comparing ' + esc(asset) +
      ' across providers…</p>';
    compareRows(asset).then(function (rows) {
      var ok = rows.filter(function (r) { return r.ok; })
        .sort(function (a, b) { return a.last - b.last; });
      var median = ok.length ? ok[Math.floor(ok.length / 2)].last : null;
      els.compareResults.innerHTML = '<table><thead><tr><th>Provider</th>' +
        '<th>Symbol</th><th>Last</th><th>vs median</th><th>Change</th>' +
        '<th>Volume</th><th>Status</th></tr></thead><tbody>' +
        rows.map(function (r) {
          if (!r.ok) return '<tr><td>' + esc(PROVIDER_LABELS[r.source]) +
            '</td><td>' + esc(r.symbol) + '</td><td colspan="4" class="neg">' +
            esc(r.error) + '</td><td>unavailable</td></tr>';
          var bps = median ? (r.last - median) / median * 10000 : 0;
          return '<tr data-compare-load="' + r.source + ':' + r.symbol +
            '" tabindex="0"><td>' + esc(PROVIDER_LABELS[r.source]) + '</td><td>' +
            esc(r.symbol) + '</td><td>' + fmtP(r.last) + '</td><td>' +
            bps.toFixed(1) + ' bps</td><td class="' +
            (r.change >= 0 ? 'pos' : 'neg') + '">' + r.change.toFixed(2) +
            '%</td><td>' + Math.round(r.volume).toLocaleString() +
            '</td><td>' + r.candles + ' bars</td></tr>';
        }).join('') + '</tbody></table>' +
        '<p class="small">Median of available providers. Broker feeds differ by spread/session and USD vs USDT quotes differ; deviation is not arbitrage proof after fees/slippage. OANDA/Saxo/FOREX.com/Pepperstone rows show setup_required until their API credentials are configured.</p>';
    });
  });
  els.compareResults.addEventListener('click', function (e) {
    var row = e.target.closest('[data-compare-load]'); if (!row) return;
    var parts = row.dataset.compareLoad.split(':');
    state.source = parts[0]; state.symbol = parts[1];
    els.providerFilter.value = parts[0];
    collectSettingsFromUi(); buildSymbolOptions();
    els.symbolSelect.value = row.dataset.compareLoad;
    loadChart(); setPanelTab('chart');
  });
  function refreshCompareSymbols() {
    var source = els.compareSource.value;
    var seen = {};
    var opts = [];
    MARKETS.forEach(function (group) {
      if (group[1] !== source) return;
      group[2].forEach(function (m) {
        if (seen[m[0]]) return; seen[m[0]] = 1;
        opts.push('<option value="' + m[0] + '">' + m[1] + ' · ' + m[0] + '</option>');
      });
    });
    els.compareSymbol.innerHTML = opts.join('');
  }
  els.compareSource.addEventListener('change', refreshCompareSymbols);
  els.compareOverlayBtn.addEventListener('click', function () {
    if (!requireFeature('compareOverlay', 'Compare overlay')) return;
    var source = els.compareSource.value, symbol = els.compareSymbol.value;
    fetchCandles(source, symbol, state.tf, candleLimit(500)).then(function (cs) {
      state.compare = { source: source, symbol: symbol, candles: cs };
      chartSet().compareSource = source; chartSet().compareSymbol = symbol;
      persistSettings(); draw();
      toast('Compare overlay: <b>' + esc(source + ':' + symbol) + '</b>');
    }).catch(function (err) { toast('Compare unavailable: ' + esc(err.message)); });
  });
  els.compareClearBtn.addEventListener('click', function () {
    state.compare = null; draw();
  });

  els.screenerRun.addEventListener('click', function () {
    if (!requireFeature('screener', 'Screener')) return;
    var query = els.screenerQuery.value.trim().toLowerCase();
    var markets = FLAT_MARKETS.filter(function (m) {
      return !query || (m.source + ' ' + m.symbol + ' ' + m.label)
        .toLowerCase().includes(query);
    }).slice(0, 36);
    els.screenerResults.innerHTML = '<p class="small">Screening ' +
      markets.length + ' markets on ' + state.tf + '…</p>';
    Promise.all(markets.map(function (m) {
      return fetchCandles(m.source, m.symbol, state.tf, 60).then(function (cs) {
        var last = cs[cs.length - 1], first = cs[0];
        var ema = E.ema(cs.map(function (c) { return c.close; }), 21);
        var rsi = E.rsi(cs, 14);
        return { market: m, ok: true, last: last.close,
          change: first.close ? (last.close - first.close) / first.close * 100 : null,
          volume: cs.reduce(function (sum, c) { return sum + (c.volume || 0); }, 0),
          rsi: rsi[rsi.length - 1],
          trend: ema[ema.length - 1] == null ? '—'
            : last.close >= ema[ema.length - 1] ? 'above EMA21' : 'below EMA21' };
      }).catch(function (err) {
        return { market: m, ok: false, error: err.message };
      });
    })).then(function (rows) {
      var sort = els.screenerSort.value;
      rows.sort(function (a, b) {
        if (a.ok !== b.ok) return a.ok ? -1 : 1;
        if (!a.ok) return 0;
        if (sort === 'symbol') return a.market.symbol.localeCompare(b.market.symbol);
        return (b[sort] || 0) - (a[sort] || 0);
      });
      els.screenerResults.innerHTML = '<table><thead><tr><th>Market</th>' +
        '<th>Last</th><th>Change</th><th>RSI</th><th>Trend</th><th>Volume</th>' +
        '</tr></thead><tbody>' + rows.map(function (r) {
          if (!r.ok) return '<tr><td>' + esc(r.market.label) + '</td>' +
            '<td colspan="5" class="neg">' + esc(r.error) + '</td></tr>';
          return '<tr data-screen-load="' + r.market.source + ':' +
            r.market.symbol + '" tabindex="0"><td>' + esc(r.market.label) +
            '<br><span class="small">' + esc(r.market.source) + '</span></td><td>' +
            fmtP(r.last) + '</td><td class="' + (r.change >= 0 ? 'pos' : 'neg') +
            '">' + r.change.toFixed(2) + '%</td><td>' +
            (r.rsi == null ? '—' : r.rsi.toFixed(1)) + '</td><td>' + r.trend +
            '</td><td>' + Math.round(r.volume).toLocaleString() + '</td></tr>';
        }).join('') + '</tbody></table>';
    });
  });
  els.screenerResults.addEventListener('click', function (e) {
    var row = e.target.closest('[data-screen-load]'); if (!row) return;
    var parts = row.dataset.screenLoad.split(':');
    state.source = parts[0]; state.symbol = parts[1];
    els.symbolSelect.value = row.dataset.screenLoad;
    loadChart(); setPanelTab('chart');
  });

  function marketError(el, err) {
    el.innerHTML = '<p class="small neg">' + esc(err.message) +
      (err.status === 403 ? ' Upgrade to unlock this data.' : '') + '</p>';
  }
  els.depthRun.addEventListener('click', function () {
    if (!requireFeature('depth', 'Depth + trades tape')) return;
    els.depthResults.innerHTML = '<p class="small">Loading depth + tape…</p>';
    Promise.all([
      fetchMarket('depth', state.source, state.symbol),
      fetchMarket('trades', state.source, state.symbol)
        .catch(function (err) { return { trades: [], error: err.message }; }),
    ]).then(function (parts) {
      var book = parts[0], tape = parts[1];
      function rows(levels, cls) {
        return levels.slice(0, 10).map(function (l) {
          return '<tr><td class="' + cls + '">' + fmtP(l.price) + '</td><td>' +
            Number(l.amount).toLocaleString() + '</td></tr>';
        }).join('');
      }
      els.depthResults.innerHTML =
        '<p class="small">Best bid <b>' + fmtP(book.bestBid) + '</b> · best ask <b>' +
        fmtP(book.bestAsk) + '</b> · spread <b>' + fmtP(book.spread) + '</b></p>' +
        '<div class="depth-grid"><table><thead><tr><th>Bid</th><th>Amount</th></tr></thead>' +
        '<tbody>' + rows(book.bids, 'pos') + '</tbody></table>' +
        '<table><thead><tr><th>Ask</th><th>Amount</th></tr></thead><tbody>' +
        rows(book.asks, 'neg') + '</tbody></table></div>' +
        '<h3>Recent trades</h3>' + (tape.error
          ? '<p class="small neg">' + esc(tape.error) + '</p>'
          : '<div class="table-wrap"><table><thead><tr><th>Time</th><th>Price</th>' +
            '<th>Amount</th><th>Side</th></tr></thead><tbody>' +
            tape.trades.slice(0, 15).map(function (t) {
              return '<tr><td>' + fmtTime(t.time, state.tf) + '</td><td>' +
                fmtP(t.price) + '</td><td>' + Number(t.amount).toLocaleString() +
                '</td><td class="' + (t.side === 'buy' ? 'pos' : 'neg') + '">' +
                esc(t.side) + '</td></tr>';
            }).join('') + '</tbody></table></div>');
    }).catch(function (err) { marketError(els.depthResults, err); });
  });
  els.fundingRun.addEventListener('click', function () {
    if (!requireFeature('funding', 'Funding')) return;
    var asset = CRYPTO_ASSETS.find(function (a) {
      return state.symbol.toUpperCase().includes(a);
    }) || 'BTC';
    var source = state.source === 'bybit' ? 'bybit' : 'okx';
    var symbol = source === 'okx' ? asset + '-USDT-SWAP' : asset + 'USDT';
    fetchMarket('funding', source, symbol).then(function (data) {
      var f = data.funding;
      els.depthResults.innerHTML = '<p><b>' + esc(f.instrument) +
        '</b> funding <b>' + (f.fundingRate * 100).toFixed(4) + '%</b></p>' +
        '<p class="small">' + esc(f.note) + ' Next funding: ' +
        (f.nextFundingTime ? fmtTime(f.nextFundingTime, 'H1') : '—') + '</p>';
    }).catch(function (err) { marketError(els.depthResults, err); });
  });
  els.optionsRun.addEventListener('click', function () {
    if (!requireFeature('options', 'Options')) return;
    if (window.SEVFeaturesApp && SEVFeaturesApp.loadOptions) {
      SEVFeaturesApp.loadOptions();
      return;
    }
    toast('Options panel loading…');
  });
  els.globalRun.addEventListener('click', function () {
    if (!requireFeature('globalMarket', 'Global market')) return;
    fetchMarket('global', 'coingecko', '').then(function (data) {
      var g = data.global;
      els.depthResults.innerHTML = '<div class="stat-grid">' +
        '<div><span>Market cap</span><b>$' + Math.round(g.totalMarketCapUsd).toLocaleString() + '</b></div>' +
        '<div><span>24h volume</span><b>$' + Math.round(g.totalVolumeUsd).toLocaleString() + '</b></div>' +
        '<div><span>BTC dominance</span><b>' + g.btcDominancePct.toFixed(2) + '%</b></div>' +
        '<div><span>ETH dominance</span><b>' + g.ethDominancePct.toFixed(2) + '%</b></div>' +
        '<div><span>Assets</span><b>' + Number(g.activeCryptocurrencies).toLocaleString() + '</b></div>' +
        '<div><span>24h cap change</span><b>' + g.marketCapChange24hPct.toFixed(2) + '%</b></div></div>' +
        '<p class="small">' + esc(g.note) + '</p>';
    }).catch(function (err) { marketError(els.depthResults, err); });
  });

  var paper = null;
  try { paper = JSON.parse(localStorage.getItem('sev-paper') || 'null'); }
  catch (_) { paper = null; }
  function latestClose() {
    return state.candles.length
      ? state.candles[state.candles.length - 1].close : null;
  }
  function riskSize() {
    var balance = parseFloat(els.paperBalance.value) || 0;
    var riskPct = parseFloat(els.riskPct.value) || 0;
    var entry = parseFloat(els.paperEntry.value) || latestClose();
    var stop = parseFloat(els.paperStop.value);
    if (!entry || !stop || entry === stop) return null;
    var riskAmount = balance * riskPct / 100;
    return { balance: balance, riskAmount: riskAmount, entry: entry,
      stop: stop, units: riskAmount / Math.abs(entry - stop) };
  }
  function renderPaper() {
    if (!paper) {
      els.paperResults.innerHTML = '<p class="small">No paper position.</p>';
      return;
    }
    var price = latestClose();
    var pnl = price == null ? null
      : (paper.side === 'long' ? price - paper.entry : paper.entry - price) *
        paper.units;
    els.paperResults.innerHTML = '<p><b>' + paper.side.toUpperCase() + ' ' +
      esc(paper.symbol) + '</b> · ' + paper.units.toFixed(6) + ' units @ ' +
      fmtP(paper.entry) + '</p><p class="small">Stop ' + fmtP(paper.stop) +
      ' · target ' + fmtP(paper.target) + ' · latest ' + fmtP(price) +
      ' · unrealized <b class="' + (pnl >= 0 ? 'pos' : 'neg') + '">' +
      (pnl == null ? '—' : pnl.toFixed(2)) + '</b></p>' +
      '<button type="button" class="btn ghost small" id="paperClose">Close paper position</button>';
    document.getElementById('paperClose').addEventListener('click', function () {
      addJournal('Paper ' + paper.side + ' closed. Entry ' + fmtP(paper.entry) +
        ', exit ' + fmtP(price) + ', PnL ' + (pnl == null ? '—' : pnl.toFixed(2)));
      paper = null;
      try { localStorage.removeItem('sev-paper'); } catch (_) {}
      renderPaper();
    });
  }
  els.riskCalc.addEventListener('click', function () {
    if (!requireFeature('paperTrading', 'Risk calculator')) return;
    var r = riskSize();
    if (!r) { toast('Enter entry and a different stop first.'); return; }
    els.paperUnits.value = r.units.toFixed(6);
    els.paperResults.innerHTML = '<p>Risk amount <b>' + r.riskAmount.toFixed(2) +
      '</b> · position size <b>' + r.units.toFixed(6) + ' units</b></p>' +
      '<p class="small">Before fees/slippage. This is arithmetic, not advice.</p>';
  });
  function openPaper(side) {
    if (!requireFeature('paperTrading', 'Paper trading')) return;
    var r = riskSize();
    var entry = parseFloat(els.paperEntry.value) || latestClose();
    var stop = parseFloat(els.paperStop.value);
    var target = parseFloat(els.paperTarget.value);
    var units = parseFloat(els.paperUnits.value) || (r && r.units);
    if (!entry || !stop || !target || !units) {
      toast('Entry, stop, target and units/risk are required.'); return;
    }
    if ((side === 'long' && !(stop < entry && target > entry)) ||
        (side === 'short' && !(stop > entry && target < entry))) {
      toast('Stop/target are on the wrong side for a ' + side + '.'); return;
    }
    paper = { side: side, source: state.source, symbol: state.symbol,
      entry: entry, stop: stop, target: target, units: units,
      openedAt: Date.now() };
    try { localStorage.setItem('sev-paper', JSON.stringify(paper)); } catch (_) {}
    addJournal('Paper ' + side + ' opened @ ' + fmtP(entry) +
      ', stop ' + fmtP(stop) + ', target ' + fmtP(target));
    renderPaper();
  }
  els.paperLong.addEventListener('click', function () { openPaper('long'); });
  els.paperShort.addEventListener('click', function () { openPaper('short'); });

  function journalEntries() {
    try { return JSON.parse(localStorage.getItem('sev-journal') || '[]'); }
    catch (_) { return []; }
  }
  function renderJournal() {
    var entries = journalEntries();
    els.journalList.innerHTML = entries.length ? entries.slice().reverse()
      .map(function (entry) {
        var r = entry.rMultiple != null ? ' · <b>' + entry.rMultiple + 'R</b>' : '';
        var plan = entry.plannedRR != null ? ' · planned 1:' + entry.plannedRR : '';
        var dir = entry.direction && entry.direction !== 'note'
          ? ' · ' + esc(entry.direction) + ' ' + esc(entry.status || '') : '';
        return '<div class="journal-row"><span class="small">' +
          new Date(entry.at || entry.createdAt).toLocaleString() + ' · ' +
          esc(entry.market) + dir + r + plan +
          '</span><p>' + esc(entry.note || '') + '</p></div>';
      }).join('') : '<p class="small">No journal entries yet.</p>';
    document.dispatchEvent(new CustomEvent('sev-journal-rendered'));
  }
  function addJournal(note, extra) {
    var entries = journalEntries();
    var entry = Object.assign({
      at: Date.now(), market: state.source + ':' + state.symbol + ' ' + state.tf,
      source: state.source, symbol: state.symbol, tf: state.tf,
      direction: 'note', status: 'closed', note: String(note || '').slice(0, 1000),
    }, extra || {});
    if (window.SEVFeatures) {
      var v = SEVFeatures.validateJournalEntry(entry);
      if (!v.error) Object.assign(entry, v.value);
    }
    entries.push(entry);
    try { localStorage.setItem('sev-journal', JSON.stringify(entries.slice(-500))); }
    catch (_) {}
    renderJournal();
    document.dispatchEvent(new CustomEvent('sev-journal-added',
      { detail: entry }));
    return entry;
  }
  els.journalAdd.addEventListener('click', function () {
    var val = function (id) {
      var el = document.getElementById(id);
      return el && el.value !== '' ? el.value : null;
    };
    var direction = val('journalDirection') || 'note';
    var note = els.journalNote.value.trim();
    if (direction === 'note' && !note) { toast('Write a note first.'); return; }
    addJournal(note, {
      direction: direction, status: val('journalStatus') || 'planned',
      entry: val('journalEntry'), stop: val('journalStop'),
      target: val('journalTarget'), exit: val('journalExit'),
      model: val('journalModel'), grade: val('journalGrade'),
    });
    els.journalNote.value = '';
    toast('Journal entry saved' +
      (state.access && state.access.loggedIn ? ' — syncing…' : ' locally. Log in to sync.'));
  });
  els.journalExport.addEventListener('click', function () {
    if (!requireFeature('journalStats', 'Journal CSV export')) return;
    var csv = window.SEVFeatures
      ? SEVFeatures.journalCsv(journalEntries())
      : 'time,market,note\n';
    download('sev-journal.csv', csv, 'text/csv');
  });

  els.snapshotBtn.addEventListener('click', function () {
    if (!requireFeature('exportShare', 'Snapshot')) return;
    drawNow(); // flush synchronously so the PNG is current
    var a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = 'sev-' + state.symbol + '-' + state.tf + '.png';
    a.click();
  });
  els.shareBtn.addEventListener('click', function () {
    if (!requireFeature('exportShare', 'Share link')) return;
    var url = new URL(window.location.href);
    url.searchParams.set('source', state.source);
    url.searchParams.set('symbol', state.symbol);
    url.searchParams.set('tf', state.tf);
    url.searchParams.set('type', chartSet().chartType || 'candles');
    var done = function () { toast('Share link copied.'); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url.toString()).then(done)
        .catch(function () { window.prompt('Copy share link:', url.toString()); });
    } else window.prompt('Copy share link:', url.toString());
  });
  els.csvExport.addEventListener('click', function () {
    if (!requireFeature('exportShare', 'Candle CSV export')) return;
    var csv = 'time,open,high,low,close,volume,takerBuyVolume\n' +
      state.candles.map(function (c) {
        return [new Date(c.time * 1000).toISOString(), c.open, c.high, c.low,
          c.close, c.volume || 0, c.takerBuyVolume == null ? '' : c.takerBuyVolume]
          .join(',');
      }).join('\n');
    download('sev-' + state.symbol + '-' + state.tf + '-candles.csv', csv, 'text/csv');
  });
  els.fullscreenBtn.addEventListener('click', function () {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch(function () {});
  });
  els.btSweep.addEventListener('click', function () {
    if (!requireFeature('backtestSweep', 'Parameter sweep')) return;
    els.btSweepResults.innerHTML = '<p class="small">Running sweep…</p>';
    var bars = Math.min(1000, Math.max(100, parseInt(els.btBars.value, 10) || 1000));
    ensureChains(bars).then(function (chains) {
      var combos = [];
      [2, 3, 4, 5].forEach(function (minRR) {
        [['A'], ['A','B']].forEach(function (grades) {
          combos.push({ minRR: minRR, grades: grades });
        });
      });
      var rows = combos.map(function (combo) {
        var res = E.backtest({
          symbol: state.symbol, chain: chains.chain.join('→'),
          htf: closedOnly(chains.htf, chains.chain[0]),
          mtf: closedOnly(chains.mtf, chains.chain[1]),
          ltf: closedOnly(chains.ltf, chains.chain[2]),
          durations: { htf: TF_SEC[chains.chain[0]],
            mtf: TF_SEC[chains.chain[1]], ltf: TF_SEC[chains.chain[2]] },
          params: sevParams(), minRR: combo.minRR, grades: combo.grades,
          feesBps: parseFloat(els.btFees.value) || 0,
          slippageBps: parseFloat(els.btSlippage.value) || 0,
          spreadBps: parseFloat(els.btSpread.value) || 0,
          expiryBars: parseInt(els.btExpiry.value, 10) || 96,
        });
        return { combo: combo, stats: res.stats, setups: res.setups };
      }).sort(function (a, b) {
        return (b.stats.totalR || 0) - (a.stats.totalR || 0);
      });
      els.btSweepResults.innerHTML = '<div class="table-wrap"><table><thead>' +
        '<tr><th>Min RR</th><th>Grades</th><th>Signals</th><th>Closed</th>' +
        '<th>Win%</th><th>Total R</th><th>PF</th><th>Max DD R</th></tr></thead><tbody>' +
        rows.map(function (r) {
          var st = r.stats;
          return '<tr><td>1:' + r.combo.minRR + '</td><td>' +
            r.combo.grades.join('+') + '</td><td>' + r.setups + '</td><td>' +
            st.total + '</td><td>' + (st.winRate == null ? '—'
              : (st.winRate * 100).toFixed(1)) + '</td><td class="' +
            (st.totalR >= 0 ? 'pos' : 'neg') + '">' + st.totalR.toFixed(2) +
            '</td><td>' + (st.profitFactor == null ? '—'
              : st.profitFactor.toFixed(2)) + '</td><td>' +
            st.maxDrawdownR.toFixed(2) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<p class="small">Best historical row is not a recommendation; sweep selection can overfit.</p>';
    }).catch(function (err) {
      els.btSweepResults.innerHTML = '<p class="small neg">' + esc(err.message) + '</p>';
    });
  });

  // ------------------------------------------------------------------ init
  function buildSymbolOptions() {
    var filter = chartSet().providerFilter || 'all';
    var current = state.source + ':' + state.symbol;
    els.symbolSelect.innerHTML = '';
    MARKETS.forEach(function (group) {
      if (filter !== 'all' && group[1] !== filter) return;
      var og = document.createElement('optgroup');
      og.label = group[0];
      group[2].forEach(function (m) {
        var opt = document.createElement('option');
        opt.value = group[1] + ':' + m[0];
        opt.textContent = m[1] + ' · ' + m[0];
        og.appendChild(opt);
      });
      els.symbolSelect.appendChild(og);
    });
    var exists = Array.from(els.symbolSelect.options).some(function (o) {
      return o.value === current;
    });
    if (exists) els.symbolSelect.value = current;
    else if (els.symbolSelect.options.length) {
      els.symbolSelect.selectedIndex = 0;
      var parts = els.symbolSelect.value.split(':');
      state.source = parts[0]; state.symbol = parts[1];
    }
  }
  function buildSymbolSearch() {
    if (!els.symbolList) return;
    els.symbolList.innerHTML = '';
    MARKETS.forEach(function (group) {
      group[2].forEach(function (m) {
        var o = document.createElement('option');
        o.value = m[1] + ' · ' + m[0] + ' (' + PROVIDER_LABELS[group[1]] + ')';
        o.dataset.value = group[1] + ':' + m[0];
        els.symbolList.appendChild(o);
      });
    });
  }
  if (els.symbolSearch) els.symbolSearch.addEventListener('change', function () {
    var q = els.symbolSearch.value.trim().toLowerCase();
    if (!q) return;
    var hit = Array.from(els.symbolList.options).find(function (o) {
      return o.value.toLowerCase() === q;
    }) || Array.from(els.symbolList.options).find(function (o) {
      return o.value.toLowerCase().indexOf(q) >= 0;
    });
    if (hit) {
      els.symbolSelect.value = hit.dataset.value;
      els.symbolSelect.dispatchEvent(new Event('change'));
      els.symbolSearch.value = '';
      els.symbolSearch.blur();
    } else toast('Symbol not found — pick from the list.');
  });
  if (els.indicatorsBtn) els.indicatorsBtn.addEventListener('click', function () {
    setPanelTab('tools');
    var h = document.querySelector('[data-panel="tools"] h2');
    if (h) h.scrollIntoView({ block: 'start' });
  });
  if (els.alertBtn) els.alertBtn.addEventListener('click', function () {
    setPanelTab('watch');
    if (els.alertPrice) els.alertPrice.focus({ preventScroll: true });
  });
  els.symbolSelect.addEventListener('change', function () {
    var parts = els.symbolSelect.value.split(':');
    if (!['deriv','binance','stooq'].includes(parts[0]) &&
        !requireFeature('allProviders', 'All providers')) {
      els.symbolSelect.value = state.source + ':' + state.symbol;
      return;
    }
    state.source = parts[0]; state.symbol = parts[1];
    loadChart();
  });
  TFS.forEach(function (tf) {
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = tf; b.dataset.tf = tf;
    b.classList.toggle('active', tf === state.tf);
    b.addEventListener('click', function () {
      state.tf = tf;
      els.tfGroup.querySelectorAll('button').forEach(function (x) {
        x.classList.toggle('active', x === b);
      });
      loadChart();
    });
    els.tfGroup.appendChild(b);
  });
  els.chainSelect.addEventListener('change', function () { state.chainsCache = {}; });
  setInterval(function () { if (chartSet().countdown) draw(); }, 1000);
  // Minimal read-only hook for features-app.js (coach/script/copy/journal).
  window.SEVChart = {
    getState: function () {
      return { source: state.source, symbol: state.symbol, tf: state.tf,
        candles: state.candles, sev: state.sev, access: state.access,
        demo: state.demo };
    },
    toast: toast, requireFeature: requireFeature, hasFeature: hasFeature,
    fmtP: fmtP,
  };
  window.addEventListener('resize', function () { draw(); drawMiniPanes(); });
  if (window.ResizeObserver && canvas.parentElement) {
    new ResizeObserver(function () { draw(); }).observe(canvas.parentElement);
  }
  document.addEventListener('keydown', function (e) {
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (e.key === 'f' || e.key === 'F') els.fullscreenBtn.click();
    else if (e.key === 'r' || e.key === 'R') els.refreshBtn.click();
    else if (e.key === 'Escape') {
      state.pendingPoint = null; state.measure = null; draw();
    } else if (/^[1-9]$/.test(e.key)) {
      var tf = TFS[Number(e.key) - 1];
      var btn = els.tfGroup.querySelector('[data-tf="' + tf + '"]');
      if (btn && !btn.disabled) btn.click();
    }
  });

  // Compare controls
  els.compareAsset.innerHTML = Object.keys(COMPARE_ASSETS).concat(CRYPTO_ASSETS)
    .map(function (asset) {
      return '<option value="' + asset + '">' + asset + '</option>';
    }).join('');
  els.compareSource.innerHTML = Object.keys(PROVIDER_LABELS)
    .map(function (source) {
      return '<option value="' + source + '">' + PROVIDER_LABELS[source] + '</option>';
    }).join('');
  els.compareSource.value = 'deriv';
  refreshCompareSymbols();
  renderJournal();
  renderPaper();
  setPanelTab(window.innerWidth <= 980 ? 'chart' : 'watch');

  // Restore last market/TF + share-link params, then access, then load.
  var savedCs = chartSet();
  if (savedCs.lastSymbol && savedCs.lastSource) {
    state.source = savedCs.lastSource;
    state.symbol = savedCs.lastSymbol;
  }
  if (savedCs.lastTf && TFS.indexOf(savedCs.lastTf) >= 0) state.tf = savedCs.lastTf;
  try {
    var q = new URLSearchParams(window.location.search);
    if (q.get('source') && q.get('symbol')) {
      state.source = q.get('source'); state.symbol = q.get('symbol');
    }
    if (q.get('tf') && TFS.indexOf(q.get('tf')) >= 0) state.tf = q.get('tf');
    if (q.get('type')) savedCs.chartType = q.get('type');
  } catch (_) { /* ignore */ }
  els.tfGroup.querySelectorAll('button').forEach(function (b) {
    b.classList.toggle('active', b.dataset.tf === state.tf);
  });
  applySettingsToUi();
  buildSymbolOptions();
  buildSymbolSearch();
  loadAccess().then(function () {
    // Downgrade premium selections honestly if the tier cannot use them.
    if (!hasFeature('allProviders') &&
        !['deriv','binance','stooq'].includes(state.source)) {
      state.source = 'binance'; state.symbol = 'BTCUSDT';
      chartSet().providerFilter = 'all';
      buildSymbolOptions();
      toast('That provider needs Radar — loaded free Binance BTC/USDT instead.');
    }
    if (!hasFeature('extendedTimeframes') &&
        !(state.access.freeTimeframes || []).includes(state.tf)) {
      state.tf = 'M15';
      els.tfGroup.querySelectorAll('button').forEach(function (b) {
        b.classList.toggle('active', b.dataset.tf === state.tf);
      });
    }
    if (!hasFeature('multiPane') && chartSet().layout > 1) {
      chartSet().layout = 1; els.layoutSelect.value = '1'; buildLayout(1, false);
    }
    refreshWatchlist();
    restartAlertPoll();
    return loadChart();
  }).then(function () {
    renderPaper();
    return loadServerSettings();
  }).then(function () {
    refreshWatchlist();
    restartAlertPoll();
    applyAccessToUi();
  });
})();
