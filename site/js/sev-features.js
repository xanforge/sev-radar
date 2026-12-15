/**
 * SEV Radar feature logic — pure, dependency-free, shared by the browser
 * (window.SEVFeatures) and the Node API (lib/features.js re-exports this
 * file). No eval, no network, no storage here: validation, journal maths,
 * the rule-based SEV coach, the curated economic calendar, Deribit chain
 * shaping, copy-alert text, and the sandboxed SEV Script mini-language.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SEVFeatures = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function num(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function str(v, max) {
    return String(v == null ? '' : v).trim().slice(0, max || 200);
  }
  function round(n, dp) {
    if (n == null || !Number.isFinite(n)) return null;
    var f = Math.pow(10, dp == null ? 4 : dp);
    return Math.round(n * f) / f;
  }

  // ------------------------------------------------------------- alerts
  var ALERT_SOURCES = ['deriv', 'binance', 'coinbase', 'kraken', 'okx',
    'kucoin', 'gate', 'mexc', 'bitstamp', 'bybit', 'stooq'];
  var ALERT_CONDITIONS = ['cross', 'above', 'below'];

  function validateAlert(input) {
    input = input || {};
    var source = str(input.source, 20).toLowerCase();
    var symbol = str(input.symbol, 40);
    var price = num(input.price);
    var condition = ALERT_CONDITIONS.indexOf(input.condition) >= 0
      ? input.condition : 'cross';
    if (ALERT_SOURCES.indexOf(source) < 0) return { error: 'alert_source_not_supported' };
    if (!/^[A-Za-z0-9_.\/-]{1,40}$/.test(symbol)) return { error: 'alert_symbol_invalid' };
    if (price == null || price <= 0) return { error: 'alert_price_invalid' };
    return { value: {
      source: source, symbol: symbol, price: price, condition: condition,
      repeat: !!input.repeat,
      note: str(input.note, 160),
      delivery: {
        inApp: true,
        telegram: !!(input.delivery && input.delivery.telegram),
        webhook: !!(input.delivery && input.delivery.webhook),
      },
    } };
  }

  /** Did this alert fire between prev and now? prev may be null (first check). */
  function alertFired(alert, prev, now) {
    if (now == null || !Number.isFinite(now)) return false;
    if (alert.condition === 'above') return now >= alert.price &&
      (prev == null || prev < alert.price);
    if (alert.condition === 'below') return now <= alert.price &&
      (prev == null || prev > alert.price);
    if (prev == null) return false; // cross needs both sides
    return (prev < alert.price && now >= alert.price) ||
      (prev > alert.price && now <= alert.price);
  }

  /**
   * Webhook URL guard: https only, no credentials, no localhost / private /
   * link-local / metadata hosts. This is a first line of SSRF defence; the
   * server also never follows redirects for webhook delivery.
   */
  function validateWebhookUrl(raw) {
    var u;
    try { u = new URL(String(raw || '')); } catch (_) {
      return { error: 'webhook_url_invalid' };
    }
    if (u.protocol !== 'https:') return { error: 'webhook_must_be_https' };
    if (u.username || u.password) return { error: 'webhook_credentials_not_allowed' };
    var host = u.hostname.toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') ||
        host.endsWith('.internal') || host === 'metadata.google.internal') {
      return { error: 'webhook_host_not_allowed' };
    }
    var m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      var a = +m[1], b = +m[2];
      if (a === 10 || a === 127 || a === 0 || (a === 172 && b >= 16 && b <= 31) ||
          (a === 192 && b === 168) || (a === 169 && b === 254) ||
          (a === 100 && b >= 64 && b <= 127)) {
        return { error: 'webhook_host_not_allowed' };
      }
    }
    if (host.indexOf(':') >= 0) return { error: 'webhook_host_not_allowed' }; // IPv6 literal
    if (String(raw).length > 500) return { error: 'webhook_url_too_long' };
    return { value: u.toString() };
  }

  // ------------------------------------------------------------- journal
  var JOURNAL_STATUSES = ['planned', 'open', 'closed', 'cancelled'];
  var JOURNAL_DIRECTIONS = ['long', 'short', 'note'];

  function validateJournalEntry(input) {
    input = input || {};
    var direction = JOURNAL_DIRECTIONS.indexOf(input.direction) >= 0
      ? input.direction : (input.entry != null || input.stop != null ? 'long' : 'note');
    var status = JOURNAL_STATUSES.indexOf(input.status) >= 0
      ? input.status : (direction === 'note' ? 'closed' : 'planned');
    var entry = num(input.entry), stop = num(input.stop),
      target = num(input.target), exit = num(input.exit);
    if ([entry, stop, target, exit].some(function (v) {
      return v != null && v <= 0;
    })) return { error: 'journal_price_invalid' };
    if (direction !== 'note' && entry != null && stop != null && entry === stop) {
      return { error: 'journal_entry_equals_stop' };
    }
    if (direction === 'long' && entry != null && stop != null && stop > entry) {
      return { error: 'journal_stop_wrong_side' };
    }
    if (direction === 'short' && entry != null && stop != null && stop < entry) {
      return { error: 'journal_stop_wrong_side' };
    }
    var note = str(input.note, 1000);
    var market = str(input.market || ((input.source || '') + ':' + (input.symbol || '')), 80)
      .replace(/^:/, '');
    if (!note && direction === 'note') return { error: 'journal_note_required' };
    if (!market) return { error: 'journal_market_required' };
    var value = {
      market: market,
      source: str(input.source, 20).toLowerCase() || null,
      symbol: str(input.symbol, 40) || null,
      tf: str(input.tf, 8).toUpperCase() || null,
      direction: direction, status: status,
      entry: entry, stop: stop, target: target, exit: exit,
      size: num(input.size), riskPct: num(input.riskPct),
      model: str(input.model, 40) || null,
      grade: str(input.grade, 8) || null,
      tags: Array.isArray(input.tags)
        ? input.tags.slice(0, 8).map(function (t) { return str(t, 24); }).filter(Boolean)
        : [],
      note: note,
      openedAt: num(input.openedAt) || null,
      closedAt: status === 'closed' ? (num(input.closedAt) || null) : null,
    };
    value.rMultiple = rMultiple(value);
    value.plannedRR = plannedRR(value);
    return { value: value };
  }

  function plannedRR(e) {
    if (!e || e.entry == null || e.stop == null || e.target == null) return null;
    var risk = Math.abs(e.entry - e.stop);
    if (!risk) return null;
    return round(Math.abs(e.target - e.entry) / risk, 3);
  }
  /** Realised R: signed move from entry to exit in units of initial risk. */
  function rMultiple(e) {
    if (!e || e.entry == null || e.stop == null || e.exit == null) return null;
    var risk = Math.abs(e.entry - e.stop);
    if (!risk) return null;
    var move = e.direction === 'short' ? e.entry - e.exit : e.exit - e.entry;
    return round(move / risk, 3);
  }

  function journalStats(entries) {
    var closed = (entries || []).filter(function (e) {
      return e.status === 'closed' && e.rMultiple != null;
    });
    var wins = closed.filter(function (e) { return e.rMultiple > 0; });
    var losses = closed.filter(function (e) { return e.rMultiple < 0; });
    var totalR = closed.reduce(function (s, e) { return s + e.rMultiple; }, 0);
    var grossWin = wins.reduce(function (s, e) { return s + e.rMultiple; }, 0);
    var grossLoss = Math.abs(losses.reduce(function (s, e) { return s + e.rMultiple; }, 0));
    // Max drawdown of the cumulative-R curve, in R.
    var peak = 0, cum = 0, maxDd = 0, streak = 0, worstStreak = 0;
    closed.slice().sort(function (a, b) {
      return (a.closedAt || a.at || 0) - (b.closedAt || b.at || 0);
    }).forEach(function (e) {
      cum += e.rMultiple;
      if (cum > peak) peak = cum;
      if (peak - cum > maxDd) maxDd = peak - cum;
      streak = e.rMultiple < 0 ? streak + 1 : 0;
      if (streak > worstStreak) worstStreak = streak;
    });
    var byModel = {};
    closed.forEach(function (e) {
      var k = e.model || 'unspecified';
      byModel[k] = byModel[k] || { trades: 0, totalR: 0, wins: 0 };
      byModel[k].trades++; byModel[k].totalR = round(byModel[k].totalR + e.rMultiple, 3);
      if (e.rMultiple > 0) byModel[k].wins++;
    });
    return {
      entries: (entries || []).length,
      open: (entries || []).filter(function (e) { return e.status === 'open'; }).length,
      planned: (entries || []).filter(function (e) { return e.status === 'planned'; }).length,
      closed: closed.length,
      wins: wins.length, losses: losses.length,
      winRate: closed.length ? round(wins.length / closed.length, 4) : null,
      totalR: round(totalR, 3),
      expectancyR: closed.length ? round(totalR / closed.length, 3) : null,
      avgWinR: wins.length ? round(grossWin / wins.length, 3) : null,
      avgLossR: losses.length ? round(-grossLoss / losses.length, 3) : null,
      profitFactor: grossLoss > 0 ? round(grossWin / grossLoss, 3) : null,
      maxDrawdownR: round(maxDd, 3),
      worstLossStreak: worstStreak,
      byModel: byModel,
      sampleTooSmall: closed.length < 30,
      note: closed.length < 30
        ? 'Sample too small (<30 closed trades) to quote expectancy as an edge.'
        : 'Journal statistics from your own closed entries.',
    };
  }

  function journalCsv(entries) {
    var head = 'id,created_at,market,source,symbol,tf,direction,status,entry,stop,target,exit,planned_rr,r_multiple,model,grade,tags,note';
    function cell(v) {
      if (v == null) return '';
      var s = String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var rows = (entries || []).map(function (e) {
      return [e.id, e.createdAt || (e.at ? new Date(e.at).toISOString() : ''),
        e.market, e.source, e.symbol, e.tf, e.direction, e.status,
        e.entry, e.stop, e.target, e.exit, e.plannedRR, e.rMultiple,
        e.model, e.grade, (e.tags || []).join('|'), e.note].map(cell).join(',');
    });
    return head + '\n' + rows.join('\n') + (rows.length ? '\n' : '');
  }

  // ------------------------------------------------- economic calendar
  // Curated recurring schedule. Times are the customary release times in
  // UTC; US releases shift by an hour with daylight saving, so every
  // curated row is labelled "scheduled/estimated — verify before trading".
  // When the public calendar feed is reachable the API serves that instead
  // and labels the source; this is the honest offline fallback.
  var FOMC_2026 = ['2026-01-28', '2026-03-18', '2026-04-29', '2026-06-17',
    '2026-07-29', '2026-09-16', '2026-10-28', '2026-12-09'];
  var FOMC_2027 = ['2027-01-27', '2027-03-17', '2027-04-28', '2027-06-16',
    '2027-07-28', '2027-09-15', '2027-10-27', '2027-12-08'];
  function firstWeekday(year, month, weekday) { // month 0-based
    var d = new Date(Date.UTC(year, month, 1));
    while (d.getUTCDay() !== weekday) d.setUTCDate(d.getUTCDate() + 1);
    return d;
  }
  function nthWeekday(year, month, weekday, n) {
    var d = firstWeekday(year, month, weekday);
    d.setUTCDate(d.getUTCDate() + (n - 1) * 7);
    return d;
  }
  function curatedCalendar(fromMs, toMs) {
    var events = [];
    function add(date, timeUtc, title, currency, impact, kind) {
      var parts = timeUtc.split(':');
      var at = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(),
        date.getUTCDate(), +parts[0], +parts[1]);
      if (at >= fromMs && at <= toMs) {
        events.push({ at: new Date(at).toISOString(), title: title,
          currency: currency, impact: impact, kind: kind,
          source: 'curated-schedule', estimated: true,
          note: 'Scheduled release pattern; exact time can shift with daylight saving/holidays — verify.' });
      }
    }
    var start = new Date(fromMs), end = new Date(toMs);
    for (var y = start.getUTCFullYear(); y <= end.getUTCFullYear(); y++) {
      for (var m = 0; m < 12; m++) {
        add(firstWeekday(y, m, 5), '13:30', 'US Non-Farm Payrolls + Unemployment Rate', 'USD', 'high', 'jobs');
        add(nthWeekday(y, m, 3, 2), '13:30', 'US CPI (inflation)', 'USD', 'high', 'inflation');
        add(nthWeekday(y, m, 4, 1), '12:45', 'ECB rate decision (approx. cycle)', 'EUR', 'high', 'rates');
        add(nthWeekday(y, m, 4, 1), '12:00', 'Bank of England rate decision (approx. cycle)', 'GBP', 'high', 'rates');
        add(new Date(Date.UTC(y, m, 15)), '13:30', 'US Retail Sales (approx.)', 'USD', 'medium', 'growth');
        add(new Date(Date.UTC(y, m, 1)), '15:00', 'US ISM Manufacturing PMI (approx.)', 'USD', 'medium', 'growth');
      }
      [FOMC_2026, FOMC_2027].forEach(function (list) {
        list.forEach(function (iso) {
          var d = new Date(iso + 'T00:00:00Z');
          if (d.getUTCFullYear() === y) {
            add(d, '19:00', 'FOMC rate decision + press conference', 'USD', 'high', 'rates');
          }
        });
      });
    }
    return events.sort(function (a, b) { return a.at < b.at ? -1 : 1; });
  }

  /** Normalise a public-feed row (ForexFactory-style JSON) or drop it. */
  function normalizeCalendarRow(row) {
    if (!row || !row.title || !row.date) return null;
    var at = Date.parse(row.date);
    if (!Number.isFinite(at)) return null;
    var impact = String(row.impact || '').toLowerCase();
    return {
      at: new Date(at).toISOString(),
      title: str(row.title, 140),
      currency: str(row.country || row.currency, 8).toUpperCase() || null,
      impact: ['high', 'medium', 'low', 'holiday'].indexOf(impact) >= 0 ? impact : 'low',
      forecast: str(row.forecast, 40) || null,
      previous: str(row.previous, 40) || null,
      actual: str(row.actual, 40) || null,
      source: 'public-feed', estimated: false,
    };
  }

  // ------------------------------------------------------- SEV coach
  /**
   * Deterministic, rule-based SEV coach. It is NOT an LLM and says so.
   * Input: { sev: scan summary, journal: journalStats, calendar: events,
   *          riskPct, minRR, now } — all optional, missing data is called
   * out rather than assumed.
   */
  function coachReport(input) {
    input = input || {};
    var sev = input.sev || null;
    var journal = input.journal || null;
    var calendar = Array.isArray(input.calendar) ? input.calendar : [];
    var now = num(input.now) || Date.now();
    var minRR = num(input.minRR) || 3;
    var checks = [];
    function check(name, status, detail) {
      checks.push({ name: name, status: status, detail: detail });
    }
    var verdict = 'wait', headline = 'No setup loaded — run the SEV overlay first.';

    if (!sev) {
      check('Storyline gate', 'unknown', 'No SEV scan supplied. No storyline = no trade.');
    } else if (!sev.direction || sev.direction === 'none' || sev.grade === 'no-trade') {
      verdict = 'no-trade';
      headline = 'No storyline/CRT bias — SEV says stand aside.';
      check('Storyline gate', 'fail',
        'Direction is none. Wait for an HTF key-level tap/rejection or a CRT sweep + close back inside.');
    } else {
      check('Storyline gate', 'pass',
        String(sev.direction).toUpperCase() + ' bias via ' + (sev.biasMethod || 'storyline') +
        ', grade ' + (sev.grade || '?') + ', score ' + (sev.score == null ? '?' : sev.score) + '/100.');
      if (sev.entry == null) {
        verdict = 'wait';
        headline = 'Bias exists, entry model has not formed yet.';
        check('Entry model', 'wait',
          'No QM/SNRC/GAP/SBR/RBS entry at a level yet. Bias alone is not an entry — set an alert at the engulfing zone / key level.');
      } else {
        check('Entry model', 'pass',
          (sev.entryModel || 'Entry') + ' limit ' + sev.entry + ', SL ' + sev.stopLoss +
          ' (beyond the wick), DOL/TP ' + sev.takeProfit + '.');
        var rr = num(sev.rr);
        if (rr == null) {
          check('Reward:risk', 'unknown', 'RR not supplied — compute it before sizing.');
        } else if (rr < minRR) {
          check('Reward:risk', 'fail',
            'RR 1:' + rr + ' is below your 1:' + minRR + ' floor. Skip or wait for a deeper retracement entry.');
        } else {
          check('Reward:risk', 'pass', 'RR 1:' + rr + ' clears your 1:' + minRR + ' floor.');
        }
        verdict = checks.some(function (c) { return c.status === 'fail'; })
          ? 'skip' : 'plan';
        headline = verdict === 'plan'
          ? 'Setup passes the SEV checklist — plan it, journal it, respect invalidation.'
          : 'Setup fails a hard check — skip it; the next storyline will come.';
        if (sev.invalidation) {
          check('Invalidation', 'info', String(sev.invalidation).slice(0, 240));
        }
      }
    }

    var soon = calendar.filter(function (e) {
      var at = Date.parse(e.at);
      return e.impact === 'high' && at >= now && at - now <= 4 * 3600000;
    });
    if (soon.length) {
      check('Event risk', 'warn',
        'High-impact release within 4h: ' + soon.map(function (e) {
          return e.title + ' (' + (e.currency || '') + ' ' + e.at.slice(11, 16) + ' UTC)';
        }).join('; ') + '. Spreads/slippage can invalidate a tight SL — consider waiting or reducing size.');
      if (verdict === 'plan') verdict = 'plan-with-caution';
    } else {
      check('Event risk', 'pass', 'No high-impact release in the next 4 hours on the loaded calendar.');
    }

    var riskPct = num(input.riskPct);
    if (riskPct != null) {
      check('Position risk', riskPct > 2 ? 'warn' : 'pass',
        'Risking ' + riskPct + '% on this idea.' +
        (riskPct > 2 ? ' Above 2% a short losing streak does real damage — the journal streak below is the evidence.' : ''));
    }

    if (journal && journal.closed > 0) {
      check('Journal evidence', journal.sampleTooSmall ? 'warn' : 'info',
        journal.closed + ' closed, expectancy ' +
        (journal.expectancyR == null ? '—' : journal.expectancyR + 'R') +
        ', win rate ' + (journal.winRate == null ? '—' : Math.round(journal.winRate * 100) + '%') +
        ', max drawdown ' + journal.maxDrawdownR + 'R, worst loss streak ' +
        journal.worstLossStreak + '.' +
        (journal.sampleTooSmall ? ' Sample too small to call this an edge yet.' : ''));
      if (journal.expectancyR != null && journal.expectancyR < 0 && !journal.sampleTooSmall) {
        check('Expectancy', 'fail',
          'Negative expectancy over 30+ trades. Fix the model/grade filter before increasing size.');
      }
    } else {
      check('Journal evidence', 'unknown',
        'No closed journal trades yet — log every planned setup so the coach can grade your process, not your memory.');
    }

    return {
      kind: 'rule-based-sev-coach',
      disclaimer: 'Deterministic SEV rules coach — not an AI model, not financial advice. It checks your setup against your own rules and journal.',
      verdict: verdict, headline: headline, checks: checks,
      nextActions: verdict === 'plan' || verdict === 'plan-with-caution'
        ? ['Set the pending limit + alert at entry', 'Journal the plan before entry (entry/SL/DOL/model/grade)',
           'Define invalidation and do not move the SL beyond the wick']
        : verdict === 'wait'
          ? ['Alert at the engulfing zone / fresh MSNR level', 'Re-scan after the next HTF close']
          : ['Stand aside', 'Watch for the next storyline/CRT, journal why you skipped'],
    };
  }

  // ---------------------------------------------------- copy alerts
  function copyAlertText(a, baseUrl) {
    a = a || {};
    var lines = ['SEV Radar copy alert — ' + (a.symbol || 'market') +
      (a.tf ? ' ' + a.tf : '')];
    if (a.direction) lines.push('Direction: ' + String(a.direction).toUpperCase() +
      (a.model ? ' · ' + a.model : '') + (a.grade ? ' · Grade ' + a.grade : ''));
    if (a.entry != null) lines.push('Entry: ' + a.entry);
    if (a.stopLoss != null) lines.push('Stop loss: ' + a.stopLoss);
    if (a.takeProfit != null) lines.push('DOL / take profit: ' + a.takeProfit);
    if (a.rr != null) lines.push('Planned RR: 1:' + a.rr);
    if (a.note) lines.push('Note: ' + String(a.note).slice(0, 240));
    if (a.id && baseUrl) lines.push('Proof: ' + baseUrl.replace(/\/$/, '') + '/proof?id=' + a.id);
    lines.push('Education only — not financial advice. Validate on your own chart; no storyline = no trade.');
    return lines.join('\n');
  }

  function validateCopyAlert(input) {
    input = input || {};
    var symbol = str(input.symbol, 40);
    if (!/^[A-Za-z0-9_.\/-]{1,40}$/.test(symbol)) return { error: 'copy_symbol_invalid' };
    var direction = ['buy', 'sell', 'long', 'short'].indexOf(
      String(input.direction || '').toLowerCase()) >= 0
      ? String(input.direction).toLowerCase() : null;
    var entry = num(input.entry), stopLoss = num(input.stopLoss),
      takeProfit = num(input.takeProfit);
    if (direction && entry != null && stopLoss != null && takeProfit != null) {
      var buy = direction === 'buy' || direction === 'long';
      var ok = buy ? (stopLoss < entry && entry < takeProfit)
        : (takeProfit < entry && entry < stopLoss);
      if (!ok) return { error: 'copy_geometry_invalid' };
    }
    var rr = null;
    if (entry != null && stopLoss != null && takeProfit != null &&
        Math.abs(entry - stopLoss) > 0) {
      rr = round(Math.abs(takeProfit - entry) / Math.abs(entry - stopLoss), 3);
    }
    return { value: {
      symbol: symbol, source: str(input.source, 20).toLowerCase() || null,
      tf: str(input.tf, 8).toUpperCase() || null,
      direction: direction, model: str(input.model, 40) || null,
      grade: str(input.grade, 8) || null,
      entry: entry, stopLoss: stopLoss, takeProfit: takeProfit, rr: rr,
      note: str(input.note, 500),
      visibility: input.visibility === 'private' ? 'private' : 'public',
    } };
  }

  // ------------------------------------------------- Deribit options
  /** BTC-27DEC26-100000-C → {expiry, strike, type} (null when unparsable). */
  function parseDeribitInstrument(name) {
    var m = String(name || '').match(/^([A-Z]+)-(\d{1,2}[A-Z]{3}\d{2})-(\d+(?:\.\d+)?)-([CP])$/);
    if (!m) return null;
    var months = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6,
      AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
    var dm = m[2].match(/^(\d{1,2})([A-Z]{3})(\d{2})$/);
    var expiryMs = Date.UTC(2000 + (+dm[3]), months[dm[2]], +dm[1], 8, 0);
    return { currency: m[1], expiry: m[2], expiryMs: expiryMs,
      strike: Number(m[3]), type: m[4] === 'C' ? 'call' : 'put' };
  }

  /**
   * Shape Deribit book summaries into an expiry → strike chain with
   * put/call OI ratio, average IV and an approximate max-pain strike
   * (the strike minimising total intrinsic payout at expiry, from OI).
   */
  function shapeOptionsChain(rows, nowMs) {
    var now = nowMs || Date.now();
    var byExpiry = {};
    (rows || []).forEach(function (r) {
      var p = parseDeribitInstrument(r.instrument_name || r.instrument);
      if (!p || p.expiryMs < now - 86400000) return;
      var g = byExpiry[p.expiry] || (byExpiry[p.expiry] = {
        expiry: p.expiry, expiryMs: p.expiryMs, strikes: {},
        callOi: 0, putOi: 0, ivSum: 0, ivCount: 0, underlying: null,
      });
      var s = g.strikes[p.strike] || (g.strikes[p.strike] = { strike: p.strike });
      s[p.type] = {
        instrument: r.instrument_name || r.instrument,
        bid: num(r.bid_price != null ? r.bid_price : r.bid),
        ask: num(r.ask_price != null ? r.ask_price : r.ask),
        mark: num(r.mark_price != null ? r.mark_price : r.mark),
        markIv: num(r.mark_iv != null ? r.mark_iv : r.markIv),
        openInterest: num(r.open_interest != null ? r.open_interest : r.openInterest) || 0,
        volume: num(r.volume) || 0,
      };
      if (p.type === 'call') g.callOi += s[p.type].openInterest;
      else g.putOi += s[p.type].openInterest;
      if (s[p.type].markIv != null) { g.ivSum += s[p.type].markIv; g.ivCount++; }
      var u = num(r.underlying_price != null ? r.underlying_price : r.underlying);
      if (u != null) g.underlying = u;
    });
    return Object.values(byExpiry).sort(function (a, b) {
      return a.expiryMs - b.expiryMs;
    }).map(function (g) {
      var strikes = Object.values(g.strikes).sort(function (a, b) {
        return a.strike - b.strike;
      });
      var maxPain = null, best = Infinity;
      strikes.forEach(function (candidate) {
        var payout = 0;
        strikes.forEach(function (s) {
          if (s.call) payout += s.call.openInterest *
            Math.max(0, candidate.strike - s.strike);
          if (s.put) payout += s.put.openInterest *
            Math.max(0, s.strike - candidate.strike);
        });
        if (payout < best) { best = payout; maxPain = candidate.strike; }
      });
      return {
        expiry: g.expiry, expiryMs: g.expiryMs,
        daysToExpiry: round((g.expiryMs - now) / 86400000, 2),
        underlying: g.underlying,
        callOi: round(g.callOi, 2), putOi: round(g.putOi, 2),
        putCallOiRatio: g.callOi > 0 ? round(g.putOi / g.callOi, 3) : null,
        avgIv: g.ivCount ? round(g.ivSum / g.ivCount, 2) : null,
        maxPain: maxPain,
        strikes: strikes,
      };
    });
  }

  // ------------------------------------------------------ SEV Script
  /**
   * SEV Script — a safe Pine-style mini-language. Hand-written tokenizer,
   * Pratt parser and series evaluator. There is NO eval/Function, no
   * property access, no loops, no I/O: a script can only read OHLCV
   * series, call the whitelisted indicator functions, plot lines and
   * raise alert conditions. Runs locally in the browser on loaded candles.
   *
   *   fast = ema(close, 9)
   *   slow = ema(close, 21)
   *   plot(fast, "EMA 9")
   *   plot(slow, "EMA 21")
   *   alertcondition(crossover(fast, slow), "EMA cross up")
   */
  var SCRIPT_FUNCS = ['sma', 'ema', 'rsi', 'atr', 'highest', 'lowest',
    'crossover', 'crossunder', 'abs', 'plot', 'alertcondition'];
  var SCRIPT_SERIES = ['open', 'high', 'low', 'close', 'volume'];

  function tokenizeScript(src) {
    var tokens = [], i = 0;
    while (i < src.length) {
      var c = src[i];
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      if (c === '\n' || c === ';') { tokens.push({ t: 'nl' }); i++; continue; }
      if (c === '/' && src[i + 1] === '/') {
        while (i < src.length && src[i] !== '\n') i++;
        continue;
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) {
        var n = '';
        while (i < src.length && /[0-9.]/.test(src[i])) n += src[i++];
        if ((n.match(/\./g) || []).length > 1) throw new Error('bad number ' + n);
        tokens.push({ t: 'num', v: Number(n) });
        continue;
      }
      if (c === '"' || c === "'") {
        var q = c, s = ''; i++;
        while (i < src.length && src[i] !== q && src[i] !== '\n') s += src[i++];
        if (src[i] !== q) throw new Error('unterminated string');
        i++;
        tokens.push({ t: 'str', v: s.slice(0, 60) });
        continue;
      }
      if (/[A-Za-z_]/.test(c)) {
        var id = '';
        while (i < src.length && /[A-Za-z0-9_]/.test(src[i])) id += src[i++];
        tokens.push({ t: 'id', v: id });
        continue;
      }
      var two = src.slice(i, i + 2);
      if (['>=', '<=', '==', '!='].indexOf(two) >= 0) {
        tokens.push({ t: 'op', v: two }); i += 2; continue;
      }
      if ('+-*/(),=<>'.indexOf(c) >= 0) {
        tokens.push({ t: 'op', v: c }); i++; continue;
      }
      throw new Error('unexpected character "' + c + '"');
    }
    tokens.push({ t: 'eof' });
    return tokens;
  }

  function parseScript(src) {
    if (String(src || '').length > 8000) throw new Error('script too long (8000 chars max)');
    var tokens = tokenizeScript(String(src || ''));
    var pos = 0, statements = 0;
    function peek() { return tokens[pos]; }
    function next() { return tokens[pos++]; }
    function expectOp(v) {
      var t = next();
      if (t.t !== 'op' || t.v !== v) throw new Error('expected "' + v + '"');
    }
    // Pratt parser. Precedence: or < and < comparison < + - < * / < unary
    function parseExpr(minPrec) {
      var left = parseUnary();
      for (;;) {
        var t = peek(), op = null, prec = 0;
        if (t.t === 'id' && (t.v === 'and' || t.v === 'or')) {
          op = t.v; prec = t.v === 'or' ? 1 : 2;
        } else if (t.t === 'op' && ['>', '<', '>=', '<=', '==', '!='].indexOf(t.v) >= 0) {
          op = t.v; prec = 3;
        } else if (t.t === 'op' && (t.v === '+' || t.v === '-')) {
          op = t.v; prec = 4;
        } else if (t.t === 'op' && (t.v === '*' || t.v === '/')) {
          op = t.v; prec = 5;
        }
        if (!op || prec < minPrec) return left;
        next();
        var right = parseExpr(prec + 1);
        left = { kind: 'bin', op: op, left: left, right: right };
      }
    }
    function parseUnary() {
      var t = peek();
      if (t.t === 'op' && t.v === '-') {
        next();
        return { kind: 'neg', expr: parseUnary() };
      }
      if (t.t === 'id' && t.v === 'not') {
        next();
        return { kind: 'not', expr: parseUnary() };
      }
      return parseAtom();
    }
    function parseAtom() {
      var t = next();
      if (t.t === 'num') return { kind: 'num', v: t.v };
      if (t.t === 'str') return { kind: 'str', v: t.v };
      if (t.t === 'op' && t.v === '(') {
        var e = parseExpr(1);
        expectOp(')');
        return e;
      }
      if (t.t === 'id') {
        if (peek().t === 'op' && peek().v === '(') {
          if (SCRIPT_FUNCS.indexOf(t.v) < 0) {
            throw new Error('unknown function "' + t.v + '" (allowed: ' +
              SCRIPT_FUNCS.join(', ') + ')');
          }
          next();
          var args = [];
          if (!(peek().t === 'op' && peek().v === ')')) {
            args.push(parseExpr(1));
            while (peek().t === 'op' && peek().v === ',') {
              next(); args.push(parseExpr(1));
            }
          }
          expectOp(')');
          return { kind: 'call', fn: t.v, args: args };
        }
        return { kind: 'var', name: t.v };
      }
      throw new Error('unexpected token in expression');
    }
    var program = [];
    while (peek().t !== 'eof') {
      if (peek().t === 'nl') { next(); continue; }
      if (++statements > 100) throw new Error('too many statements (100 max)');
      var t = peek(), after = tokens[pos + 1];
      if (t.t === 'id' && after && after.t === 'op' && after.v === '=' &&
          SCRIPT_SERIES.indexOf(t.v) < 0 && SCRIPT_FUNCS.indexOf(t.v) < 0) {
        next(); next();
        program.push({ kind: 'assign', name: t.v, expr: parseExpr(1) });
      } else {
        program.push({ kind: 'expr', expr: parseExpr(1) });
      }
      if (peek().t !== 'nl' && peek().t !== 'eof') {
        throw new Error('expected end of line');
      }
    }
    return program;
  }

  function seriesOf(candles, field) {
    return candles.map(function (c) {
      var v = Number(c[field]);
      return Number.isFinite(v) ? v : null;
    });
  }
  function smaSeries(src, period) {
    var out = new Array(src.length).fill(null), sum = 0;
    for (var i = 0; i < src.length; i++) {
      if (src[i] == null) { sum = 0; continue; }
      sum += src[i];
      if (i >= period && src[i - period] != null) sum -= src[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function emaSeries(src, period) {
    var out = new Array(src.length).fill(null), k = 2 / (period + 1), prev = null;
    for (var i = 0; i < src.length; i++) {
      if (src[i] == null) continue;
      prev = prev == null ? src[i] : src[i] * k + prev * (1 - k);
      if (i >= period - 1) out[i] = prev;
    }
    return out;
  }
  function rsiSeries(src, period) {
    var out = new Array(src.length).fill(null);
    if (src.length <= period) return out;
    var gain = 0, loss = 0;
    for (var i = 1; i <= period; i++) {
      var d = src[i] - src[i - 1];
      if (d > 0) gain += d; else loss -= d;
    }
    gain /= period; loss /= period;
    out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    for (var j = period + 1; j < src.length; j++) {
      var dd = src[j] - src[j - 1];
      gain = (gain * (period - 1) + Math.max(dd, 0)) / period;
      loss = (loss * (period - 1) + Math.max(-dd, 0)) / period;
      out[j] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
    }
    return out;
  }
  function atrSeries(candles, period) {
    var trs = candles.map(function (c, i) {
      if (i === 0) return c.high - c.low;
      var pc = candles[i - 1].close;
      return Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
    });
    return smaSeries(trs, period);
  }
  function extremeSeries(src, period, fn) {
    return src.map(function (_, i) {
      if (i < period - 1) return null;
      var vals = src.slice(i - period + 1, i + 1).filter(function (v) { return v != null; });
      return vals.length ? fn.apply(null, vals) : null;
    });
  }

  /**
   * Run a SEV Script over candles. Returns { plots:[{name,values}],
   * alerts:[{message, fired, lastIndex}], vars } — values align 1:1 with
   * candles, null where undefined. Throws Error with a readable message.
   */
  function runScript(src, candles) {
    candles = Array.isArray(candles) ? candles : [];
    if (!candles.length) throw new Error('no candles loaded');
    var program = parseScript(src);
    var env = {};
    SCRIPT_SERIES.forEach(function (f) { env[f] = seriesOf(candles, f); });
    var plots = [], alerts = [], ops = 0;
    function isSeries(v) { return Array.isArray(v); }
    function map2(a, b, fn) {
      if (!isSeries(a) && !isSeries(b)) return fn(a, b);
      var out = new Array(candles.length);
      for (var i = 0; i < candles.length; i++) {
        var x = isSeries(a) ? a[i] : a, y = isSeries(b) ? b[i] : b;
        out[i] = (x == null || y == null) ? null : fn(x, y);
      }
      return out;
    }
    function periodArg(node, fnName) {
      var v = evalNode(node);
      if (isSeries(v) || v == null || v < 1 || v > 500) {
        throw new Error(fnName + ' period must be a number 1–500');
      }
      return Math.round(v);
    }
    function seriesArg(node, fnName) {
      var v = evalNode(node);
      if (!isSeries(v)) throw new Error(fnName + ' needs a series (e.g. close)');
      return v;
    }
    function evalNode(node) {
      if (++ops > 200000) throw new Error('script too complex');
      switch (node.kind) {
        case 'num': return node.v;
        case 'str': return node.v;
        case 'var':
          if (!(node.name in env)) {
            throw new Error('unknown name "' + node.name +
              '" (series: ' + SCRIPT_SERIES.join(', ') + ')');
          }
          return env[node.name];
        case 'neg': {
          var v = evalNode(node.expr);
          return isSeries(v) ? v.map(function (x) { return x == null ? null : -x; }) : -v;
        }
        case 'not': {
          var nv = evalNode(node.expr);
          return isSeries(nv)
            ? nv.map(function (x) { return x == null ? null : !x; }) : !nv;
        }
        case 'bin': {
          var a = evalNode(node.left), b = evalNode(node.right);
          switch (node.op) {
            case '+': return map2(a, b, function (x, y) { return x + y; });
            case '-': return map2(a, b, function (x, y) { return x - y; });
            case '*': return map2(a, b, function (x, y) { return x * y; });
            case '/': return map2(a, b, function (x, y) { return y === 0 ? null : x / y; });
            case '>': return map2(a, b, function (x, y) { return x > y; });
            case '<': return map2(a, b, function (x, y) { return x < y; });
            case '>=': return map2(a, b, function (x, y) { return x >= y; });
            case '<=': return map2(a, b, function (x, y) { return x <= y; });
            case '==': return map2(a, b, function (x, y) { return x === y; });
            case '!=': return map2(a, b, function (x, y) { return x !== y; });
            case 'and': return map2(a, b, function (x, y) { return !!x && !!y; });
            case 'or': return map2(a, b, function (x, y) { return !!x || !!y; });
          }
          throw new Error('bad operator ' + node.op);
        }
        case 'call': {
          var fn = node.fn, args = node.args;
          if (fn === 'plot') {
            if (args.length < 1 || args.length > 2) throw new Error('plot(series, "name")');
            var vals = seriesArg(args[0], 'plot');
            var name = args[1] ? String(evalNode(args[1])).slice(0, 60) : 'plot ' + (plots.length + 1);
            if (plots.length >= 8) throw new Error('max 8 plots');
            plots.push({ name: name, values: vals.map(function (x) {
              return typeof x === 'number' && Number.isFinite(x) ? round(x, 6) : null;
            }) });
            return null;
          }
          if (fn === 'alertcondition') {
            if (args.length < 1 || args.length > 2) throw new Error('alertcondition(cond, "message")');
            var cond = seriesArg(args[0], 'alertcondition');
            var msg = args[1] ? String(evalNode(args[1])).slice(0, 120) : 'SEV Script alert';
            var last = cond[cond.length - 1];
            var firedCount = cond.filter(Boolean).length;
            alerts.push({ message: msg, fired: !!last, firedCount: firedCount });
            return null;
          }
          if (fn === 'crossover' || fn === 'crossunder') {
            if (args.length !== 2) throw new Error(fn + '(a, b)');
            var sa = seriesArg(args[0], fn), sb = seriesArg(args[1], fn);
            return sa.map(function (x, i) {
              if (i === 0 || x == null || sb[i] == null || sa[i - 1] == null || sb[i - 1] == null) return null;
              return fn === 'crossover'
                ? (sa[i - 1] <= sb[i - 1] && x > sb[i])
                : (sa[i - 1] >= sb[i - 1] && x < sb[i]);
            });
          }
          if (fn === 'abs') {
            var av = evalNode(args[0]);
            return isSeries(av) ? av.map(function (x) { return x == null ? null : Math.abs(x); })
              : Math.abs(av);
          }
          if (fn === 'atr') {
            return atrSeries(candles, args[0] ? periodArg(args[0], 'atr') : 14);
          }
          if (args.length !== 2) throw new Error(fn + '(series, period)');
          var s = seriesArg(args[0], fn), p = periodArg(args[1], fn);
          if (fn === 'sma') return smaSeries(s, p);
          if (fn === 'ema') return emaSeries(s, p);
          if (fn === 'rsi') return rsiSeries(s, p);
          if (fn === 'highest') return extremeSeries(s, p, Math.max);
          if (fn === 'lowest') return extremeSeries(s, p, Math.min);
          throw new Error('unknown function ' + fn);
        }
      }
      throw new Error('bad expression');
    }
    program.forEach(function (stmt) {
      if (stmt.kind === 'assign') env[stmt.name] = evalNode(stmt.expr);
      else evalNode(stmt.expr);
    });
    return { plots: plots, alerts: alerts };
  }

  var SCRIPT_EXAMPLE = [
    '// SEV Script — runs locally on the loaded candles. No eval, no network.',
    'fast = ema(close, 9)',
    'slow = ema(close, 21)',
    'plot(fast, "EMA 9")',
    'plot(slow, "EMA 21")',
    'plot(highest(high, 20), "20-bar high")',
    'alertcondition(crossover(fast, slow), "EMA 9 crossed above EMA 21")',
    'alertcondition(rsi(close, 14) > 70, "RSI above 70")',
  ].join('\n');

  return {
    ALERT_SOURCES: ALERT_SOURCES, ALERT_CONDITIONS: ALERT_CONDITIONS,
    validateAlert: validateAlert, alertFired: alertFired,
    validateWebhookUrl: validateWebhookUrl,
    validateJournalEntry: validateJournalEntry, plannedRR: plannedRR,
    rMultiple: rMultiple, journalStats: journalStats, journalCsv: journalCsv,
    curatedCalendar: curatedCalendar, normalizeCalendarRow: normalizeCalendarRow,
    coachReport: coachReport,
    copyAlertText: copyAlertText, validateCopyAlert: validateCopyAlert,
    parseDeribitInstrument: parseDeribitInstrument,
    shapeOptionsChain: shapeOptionsChain,
    parseScript: parseScript, runScript: runScript,
    SCRIPT_EXAMPLE: SCRIPT_EXAMPLE,
    SCRIPT_FUNCS: SCRIPT_FUNCS, SCRIPT_SERIES: SCRIPT_SERIES,
  };
});
