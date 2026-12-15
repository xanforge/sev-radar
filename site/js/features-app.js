'use strict';
/**
 * SEV Radar feature panels: server alerts + history + delivery, journal
 * sync/stats, rule-based coach, SEV Script, economic calendar, copy
 * alerts/feed, Deribit options chain + greeks. Thin UI over
 * /api/* (lib/feature-routes.js) and SEVFeatures pure logic.
 * Server enforces tiers; this file only explains locks honestly.
 */
(function () {
  var F = window.SEVFeatures;
  var esc = window.SEV ? SEV.esc : function (s) { return String(s == null ? '' : s); };
  function $(id) { return document.getElementById(id); }
  function chart() {
    return window.SEVChart ? SEVChart.getState()
      : { source: 'deriv', symbol: 'R_100', tf: 'M15', candles: [], sev: null, access: {} };
  }
  function toast(msg) { if (window.SEVChart) SEVChart.toast(msg); }
  function api(path, opts) { return SEV.api(path, opts); }
  function errText(r) {
    var d = (r && r.data) || {};
    if (d.error === 'upgrade_required' || d.error === 'login_or_upgrade_required') {
      return (d.message || 'Upgrade required.') + ' <a href="/#pricing">See plans</a>';
    }
    if (d.error === 'not_logged_in') return 'Log in first — <a href="/login">login</a>.';
    return esc(d.message || d.error || ('Request failed (' + (r && r.status) + ')'));
  }
  function fmt(v) {
    if (v == null || v === '') return '—';
    var n = Number(v);
    return Number.isFinite(n) ? String(Math.round(n * 1e6) / 1e6) : esc(v);
  }
  function copyText(text, label) {
    function done() { toast((label || 'Text') + ' copied.'); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done)
        .catch(function () { window.prompt('Copy:', text); });
    } else if (navigator.share) {
      navigator.share({ text: text }).catch(function () {});
    } else window.prompt('Copy:', text);
  }

  // ---------------------------------------------------------- alerts
  function renderAlertHistory(serverHistory) {
    var el = $('alertHistory');
    if (!el) return;
    var local = [];
    try { local = JSON.parse(localStorage.getItem('sev-alert-history') || '[]'); }
    catch (_) {}
    var rows = (serverHistory || []).map(function (e) {
      var d = e.delivery || {};
      var via = ['in-app'];
      if (d.telegram) via.push('telegram ' + (d.telegram.ok ? '✓' : '✗'));
      if (d.webhook) via.push('webhook ' + (d.webhook.ok ? '✓' : '✗'));
      return { at: e.firedAt, text: e.symbol + ' ' + e.condition + ' ' +
        fmt(e.alertPrice) + ' → ' + fmt(e.price), via: via.join(', ') };
    }).concat(local.slice().reverse().map(function (e) {
      return { at: e.firedAt, text: e.symbol + ' crossed ' + fmt(e.alertPrice) +
        ' → ' + fmt(e.price), via: 'in-app (local)' };
    })).slice(0, 30);
    el.innerHTML = rows.length ? rows.map(function (r) {
      return '<div class="alert-row"><span>🔔 <b>' + esc(r.text) + '</b>' +
        ' <span class="src">' + esc(new Date(r.at).toLocaleString()) +
        ' · ' + esc(r.via) + '</span></span></div>';
    }).join('') : '<p class="small">No fired alerts recorded yet.</p>';
  }
  function renderServerAlerts(data) {
    var el = $('serverAlertList');
    if (!el) return;
    var alerts = (data && data.alerts) || [];
    el.innerHTML = alerts.length ? alerts.map(function (a) {
      return '<div class="alert-row' + (a.status === 'triggered' ? ' triggered' : '') + '">' +
        '<span>🛰 <b>' + esc(a.symbol) + '</b> ' + esc(a.condition) + ' ' + fmt(a.price) +
        ' <span class="src">' + esc(a.source) + ' · ' + esc(a.status) +
        (a.lastPrice != null ? ' · last ' + fmt(a.lastPrice) : '') + '</span></span>' +
        '<span class="spacer"></span>' +
        (a.status === 'triggered'
          ? '<button type="button" class="icon-btn" data-server-rearm="' + esc(a.id) + '" title="Re-arm">↺</button>' : '') +
        '<button type="button" class="icon-btn" data-server-remove="' + esc(a.id) + '" title="Delete">✕</button></div>';
    }).join('') : '<p class="small">No server alerts. Radar/Pro: add one above — it persists on your account.</p>';
    renderAlertHistory(data && data.history);
  }
  function loadServerAlerts() {
    if (!chart().access || !chart().access.loggedIn) {
      renderServerAlerts(null);
      return Promise.resolve();
    }
    return api('/api/alerts').then(function (r) {
      if (r.ok) renderServerAlerts(r.data);
      else renderServerAlerts(null);
    }).catch(function () { renderServerAlerts(null); });
  }
  var serverAlertAdd = $('serverAlertAdd');
  if (serverAlertAdd) serverAlertAdd.addEventListener('click', function () {
    var st = chart();
    var price = Number(($('alertPrice') || {}).value);
    if (!price) { toast('Enter an alert price first.'); return; }
    api('/api/alerts', { method: 'POST', body: {
      source: st.source, symbol: st.symbol, price: price,
      condition: ($('alertCondition') || {}).value || 'cross',
      repeat: !!($('alertRepeat') && $('alertRepeat').checked),
      delivery: {
        telegram: !!($('alertTelegram') && $('alertTelegram').checked),
        webhook: !!($('alertWebhook') && $('alertWebhook').checked),
      },
    } }).then(function (r) {
      if (r.ok) { toast('Server alert saved for <b>' + esc(st.symbol) + '</b>.'); loadServerAlerts(); }
      else toast(errText(r));
    });
  });
  var serverAlertCheck = $('serverAlertCheck');
  if (serverAlertCheck) serverAlertCheck.addEventListener('click', function () {
    api('/api/alerts/check', { method: 'POST', body: {} }).then(function (r) {
      if (r.ok) {
        toast('Checked ' + r.data.checked + ' server alert(s); fired ' +
          r.data.fired.length + '.');
        loadServerAlerts();
      } else toast(errText(r));
    });
  });
  var webhookSave = $('webhookSave');
  if (webhookSave) webhookSave.addEventListener('click', function () {
    api('/api/alerts/delivery', { method: 'PUT',
      body: { webhookUrl: ($('webhookUrl') || {}).value || '' } })
      .then(function (r) {
        toast(r.ok ? 'Webhook saved (https only, redirects not followed).'
          : errText(r));
      });
  });
  var serverAlertList = $('serverAlertList');
  if (serverAlertList) serverAlertList.addEventListener('click', function (e) {
    var rm = e.target.closest('[data-server-remove]');
    var re = e.target.closest('[data-server-rearm]');
    var id = rm ? rm.dataset.serverRemove : re && re.dataset.serverRearm;
    if (!id) return;
    api('/api/alerts/' + encodeURIComponent(id) + '/' + (rm ? 'delete' : 'rearm'),
      { method: 'POST', body: {} }).then(loadServerAlerts);
  });
  document.addEventListener('sev-alert-fired', function () { renderAlertHistory(null); });

  // ---------------------------------------------------------- journal
  function renderJournalStats(stats, locked) {
    var el = $('journalStats');
    if (!el) return;
    if (locked) {
      el.innerHTML = '<p class="small">R-tracking stats (expectancy, drawdown, profit factor) are Radar Pro. Entries still save and sync.</p>';
      return;
    }
    if (!stats || !stats.entries) { el.innerHTML = ''; return; }
    function cell(label, value) {
      return '<div><span>' + label + '</span><b>' + esc(value) + '</b></div>';
    }
    el.innerHTML =
      cell('Closed', stats.closed) +
      cell('Win rate', stats.winRate == null ? '—' : Math.round(stats.winRate * 100) + '%') +
      cell('Total R', fmt(stats.totalR)) +
      cell('Expectancy', stats.expectancyR == null ? '—' : fmt(stats.expectancyR) + 'R') +
      cell('Profit factor', fmt(stats.profitFactor)) +
      cell('Max DD', fmt(stats.maxDrawdownR) + 'R') +
      '<p class="small" style="grid-column:1/-1">' + esc(stats.note) + '</p>';
  }
  function syncJournal() {
    if (!chart().access || !chart().access.loggedIn) {
      renderJournalStats(null, false);
      return Promise.resolve(false);
    }
    return api('/api/journal').then(function (r) {
      if (!r.ok) return false;
      renderJournalStats(r.data.stats, r.data.statsLocked);
      // Merge server entries into the local offline copy (server wins by id).
      var local = [];
      try { local = JSON.parse(localStorage.getItem('sev-journal') || '[]'); }
      catch (_) {}
      var byId = {};
      local.forEach(function (e) { if (e.id) byId[e.id] = e; });
      r.data.entries.forEach(function (e) {
        byId[e.id] = Object.assign({}, e, { at: Date.parse(e.createdAt) });
      });
      var merged = Object.values(byId).concat(
        local.filter(function (e) { return !e.id; }));
      try { localStorage.setItem('sev-journal', JSON.stringify(merged.slice(-500))); }
      catch (_) {}
      return true;
    }).catch(function () { return false; });
  }
  var journalSync = $('journalSync');
  if (journalSync) journalSync.addEventListener('click', function () {
    syncJournal().then(function (ok) {
      toast(ok ? 'Journal synced with your account.'
        : 'Log in to sync the journal to your account.');
    });
  });
  var journalFromSev = $('journalFromSev');
  if (journalFromSev) journalFromSev.addEventListener('click', function () {
    var sev = chart().sev;
    if (!sev || sev.entry == null) {
      toast('Run the SEV overlay first — no entry setup to fill from.');
      return;
    }
    $('journalDirection').value = sev.direction === 'sell' ? 'short' : 'long';
    $('journalStatus').value = 'planned';
    $('journalEntry').value = sev.entry;
    $('journalStop').value = sev.stopLoss;
    $('journalTarget').value = sev.takeProfit;
    $('journalModel').value = sev.entryModel || '';
    $('journalGrade').value = sev.grade || '';
    toast('Journal filled from SEV setup (RR 1:' + fmt(sev.rr) + ').');
  });
  document.addEventListener('sev-journal-added', function (e) {
    if (!chart().access || !chart().access.loggedIn) return;
    api('/api/journal', { method: 'POST', body: e.detail }).then(function (r) {
      if (r.ok) syncJournal();
      else toast('Journal saved locally; server said: ' + errText(r));
    });
  });

  // ------------------------------------------------------------ coach
  var coachRun = $('coachRun');
  if (coachRun) coachRun.addEventListener('click', function () {
    var el = $('coachResults');
    el.innerHTML = '<p class="small">Coaching…</p>';
    api('/api/coach', { method: 'POST', body: {
      sev: chart().sev,
      riskPct: Number(($('coachRisk') || {}).value) || null,
      minRR: Number(($('coachMinRR') || {}).value) || null,
    } }).then(function (r) {
      if (!r.ok) { el.innerHTML = '<p class="small">' + errText(r) + '</p>'; return; }
      var c = r.data.coach;
      var icons = { pass: '✅', fail: '⛔', warn: '⚠️', wait: '⏳', info: 'ℹ️', unknown: '❔' };
      el.innerHTML =
        '<div class="coach-verdict ' + esc(c.verdict) + '"><b>' +
        esc(c.verdict.replace(/-/g, ' ').toUpperCase()) + '</b><p>' +
        esc(c.headline) + '</p></div>' +
        c.checks.map(function (chk) {
          return '<div class="coach-check"><b>' + (icons[chk.status] || '') +
            ' ' + esc(chk.name) + '</b><span>' + esc(chk.detail) + '</span></div>';
        }).join('') +
        '<h3>Next actions</h3><ul>' + c.nextActions.map(function (a) {
          return '<li>' + esc(a) + '</li>';
        }).join('') + '</ul><p class="small">' + esc(c.disclaimer) + '</p>';
    }).catch(function (err) {
      el.innerHTML = '<p class="small">Coach failed: ' + esc(err.message) + '</p>';
    });
  });

  // ----------------------------------------------------------- script
  var scriptSource = $('scriptSource');
  if (scriptSource && !scriptSource.value) {
    scriptSource.value = localStorage.getItem('sev-script-draft') || F.SCRIPT_EXAMPLE;
    scriptSource.addEventListener('input', function () {
      try { localStorage.setItem('sev-script-draft', scriptSource.value); } catch (_) {}
    });
  }
  var scriptExample = $('scriptExample');
  if (scriptExample) scriptExample.addEventListener('click', function () {
    scriptSource.value = F.SCRIPT_EXAMPLE;
  });
  function drawScriptPlots(plots, candles) {
    var canvas = $('scriptCanvas');
    if (!canvas || !plots.length) { if (canvas) canvas.hidden = true; return; }
    canvas.hidden = false;
    var ctx = canvas.getContext('2d');
    var W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    var all = [];
    plots.forEach(function (p) {
      p.values.forEach(function (v) { if (v != null) all.push(v); });
    });
    candles.forEach(function (c) { all.push(c.close); });
    if (!all.length) return;
    var min = Math.min.apply(null, all), max = Math.max.apply(null, all);
    if (max === min) max = min + 1;
    function x(i) { return 6 + (W - 12) * i / Math.max(1, candles.length - 1); }
    function y(v) { return 8 + (H - 16) * (1 - (v - min) / (max - min)); }
    ctx.strokeStyle = 'rgba(154,163,178,.55)';
    ctx.beginPath();
    candles.forEach(function (c, i) {
      if (i === 0) ctx.moveTo(x(i), y(c.close)); else ctx.lineTo(x(i), y(c.close));
    });
    ctx.stroke();
    var colors = ['#5aa7ff', '#e8b64c', '#35d99a', '#ff3b57', '#b78bff', '#ff9f43'];
    plots.forEach(function (p, pi) {
      ctx.strokeStyle = colors[pi % colors.length];
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      var started = false;
      p.values.forEach(function (v, i) {
        if (v == null) { started = false; return; }
        if (!started) { ctx.moveTo(x(i), y(v)); started = true; }
        else ctx.lineTo(x(i), y(v));
      });
      ctx.stroke();
      ctx.fillStyle = colors[pi % colors.length];
      ctx.font = '11px system-ui';
      ctx.fillText(p.name, 8, 14 + pi * 13);
    });
    ctx.lineWidth = 1;
  }
  var scriptRun = $('scriptRun');
  if (scriptRun) scriptRun.addEventListener('click', function () {
    var el = $('scriptResults');
    try {
      var candles = chart().candles;
      var out = F.runScript(scriptSource.value, candles);
      drawScriptPlots(out.plots, candles);
      el.innerHTML =
        out.plots.map(function (p) {
          var last = null;
          for (var i = p.values.length - 1; i >= 0; i--) {
            if (p.values[i] != null) { last = p.values[i]; break; }
          }
          return '<div class="alert-row"><span>📈 <b>' + esc(p.name) +
            '</b></span><span class="spacer"></span><span>' + fmt(last) + '</span></div>';
        }).join('') +
        out.alerts.map(function (a) {
          return '<div class="alert-row"><span>' + (a.fired ? '🔔' : '🔕') +
            ' ' + esc(a.message) + '</span><span class="spacer"></span>' +
            '<span class="src">' + (a.fired ? 'fired on last bar' : 'not fired') +
            ' · ' + a.firedCount + '× in history</span></div>';
        }).join('') +
        '<p class="small">Ran locally on ' + candles.length +
        ' loaded candles. Sandboxed — no eval, no network.</p>';
      out.alerts.forEach(function (a) {
        if (a.fired && window.SevRadarNative && SevRadarNative.notify) {
          try { SevRadarNative.notify('SEV Script', a.message); } catch (_) {}
        }
      });
    } catch (err) {
      el.innerHTML = '<p class="small neg">Script error: ' + esc(err.message) + '</p>';
    }
  });
  function loadScriptList() {
    var sel = $('scriptSelect');
    if (!sel || !chart().access || !chart().access.loggedIn) return;
    api('/api/scripts').then(function (r) {
      if (!r.ok) return;
      sel.innerHTML = r.data.scripts.map(function (s) {
        return '<option value="' + esc(s.id) + '">' + esc(s.name) + '</option>';
      }).join('');
      sel._scripts = r.data.scripts;
    }).catch(function () {});
  }
  var scriptSave = $('scriptSave');
  if (scriptSave) scriptSave.addEventListener('click', function () {
    var name = (($('scriptName') || {}).value || '').trim();
    if (!name) { toast('Name the script first.'); return; }
    api('/api/scripts', { method: 'POST',
      body: { name: name, source: scriptSource.value } }).then(function (r) {
      toast(r.ok ? 'Script saved to your account.' : errText(r));
      if (r.ok) loadScriptList();
    });
  });
  var scriptLoad = $('scriptLoad');
  if (scriptLoad) scriptLoad.addEventListener('click', function () {
    var sel = $('scriptSelect');
    var found = (sel._scripts || []).find(function (s) { return s.id === sel.value; });
    if (found) { scriptSource.value = found.source; $('scriptName').value = found.name; }
    else toast('No saved script selected (Radar sync).');
  });

  // --------------------------------------------------------- calendar
  var calendarEvents = [];
  function renderCalendar() {
    var el = $('calendarResults');
    var filter = ($('calendarImpact') || {}).value || '';
    var rows = calendarEvents.filter(function (e) {
      if (!filter) return true;
      if (filter === 'high') return e.impact === 'high';
      return e.impact === 'high' || e.impact === 'medium';
    });
    el.innerHTML = rows.length ? rows.slice(0, 60).map(function (e) {
      var when = new Date(e.at);
      return '<div class="cal-row"><span class="cal-impact ' + esc(e.impact) + '">' +
        esc(e.impact) + '</span><span><b>' + esc(e.title) + '</b> ' +
        esc(e.currency || '') + '<br><span class="small">' +
        esc(when.toUTCString().slice(0, 25)) + ' UTC' +
        (e.forecast ? ' · forecast ' + esc(e.forecast) : '') +
        (e.previous ? ' · previous ' + esc(e.previous) : '') +
        (e.actual ? ' · actual ' + esc(e.actual) : '') +
        (e.estimated ? ' · estimated' : '') + '</span></span></div>';
    }).join('') : '<p class="small">No events match this filter in the loaded window.</p>';
  }
  var calendarRun = $('calendarRun');
  if (calendarRun) calendarRun.addEventListener('click', function () {
    $('calendarResults').innerHTML = '<p class="small">Loading…</p>';
    api('/api/calendar').then(function (r) {
      if (!r.ok) {
        $('calendarResults').innerHTML = '<p class="small">' + errText(r) + '</p>';
        return;
      }
      calendarEvents = r.data.events || [];
      $('calendarNote').textContent = r.data.note + ' Source: ' + r.data.source + '.';
      renderCalendar();
    });
  });
  var calendarImpact = $('calendarImpact');
  if (calendarImpact) calendarImpact.addEventListener('change', renderCalendar);

  // ------------------------------------------------------------- copy
  function sevCopyPayload() {
    var st = chart(), sev = st.sev;
    if (!sev || sev.entry == null) return null;
    return {
      symbol: st.symbol, source: st.source, tf: st.tf,
      direction: sev.direction, model: sev.entryModel, grade: sev.grade,
      entry: sev.entry, stopLoss: sev.stopLoss, takeProfit: sev.takeProfit,
      rr: sev.rr, note: 'SEV ' + (sev.biasMethod || '') + ' · ' + (sev.chain || ''),
    };
  }
  var copyPublish = $('copyPublish');
  if (copyPublish) copyPublish.addEventListener('click', function () {
    var payload = sevCopyPayload();
    if (!payload) { toast('Run the SEV overlay first — no setup to publish.'); return; }
    api('/api/copy-alerts', { method: 'POST', body: payload }).then(function (r) {
      if (!r.ok) { toast(errText(r)); return; }
      var a = r.data.copyAlert;
      $('copyResults').innerHTML =
        '<div class="copy-card"><b>Published.</b> Proof link: <a href="' +
        esc(a.proofUrl) + '">' + esc(a.proofUrl) + '</a><pre>' +
        esc(a.copyText) + '</pre>' +
        '<button type="button" class="btn ghost small" id="copyPublishedText">Copy alert text</button></div>';
      $('copyPublishedText').addEventListener('click', function () {
        copyText(a.copyText, 'Copy alert');
      });
    });
  });
  var copyTextBtn = $('copyText');
  if (copyTextBtn) copyTextBtn.addEventListener('click', function () {
    var payload = sevCopyPayload();
    if (!payload) { toast('Run the SEV overlay first — no setup to copy.'); return; }
    copyText(F.copyAlertText(payload, location.origin), 'Copy alert');
  });
  function renderCopyFeed(feed, note) {
    var el = $('copyResults');
    el.innerHTML = (note ? '<p class="small">' + esc(note) + '</p>' : '') +
      (feed.length ? feed.map(function (a) {
        return '<div class="copy-card"><b>' + esc(a.symbol) + '</b> ' +
          esc(a.tf || '') + ' · ' + esc(String(a.direction || '').toUpperCase()) +
          ' · ' + esc(a.model || '') + ' · Grade ' + esc(a.grade || '—') +
          ' · RR 1:' + fmt(a.rr) + '<br><span class="small">' +
          esc(new Date(a.createdAt).toLocaleString()) + ' · ' +
          (a.followers || 0) + ' follower(s) · <a href="' + esc(a.proofUrl) +
          '">proof</a></span><pre>' + esc(a.copyText) + '</pre>' +
          '<button type="button" class="btn ghost small" data-copy-text="' +
          esc(a.id) + '">Copy text</button> ' +
          '<button type="button" class="btn ghost small" data-copy-follow="' +
          esc(a.id) + '">Follow · Radar</button></div>';
      }).join('') : '<p class="small">No public copy alerts yet.</p>');
    el.querySelectorAll('[data-copy-text]').forEach(function (b) {
      b.addEventListener('click', function () {
        var a = feed.find(function (x) { return x.id === b.dataset.copyText; });
        if (a) copyText(a.copyText, 'Copy alert');
      });
    });
    el.querySelectorAll('[data-copy-follow]').forEach(function (b) {
      b.addEventListener('click', function () {
        api('/api/copy-alerts/' + encodeURIComponent(b.dataset.copyFollow) +
          '/follow', { method: 'POST', body: {} }).then(function (r) {
          toast(r.ok ? (r.data.following ? 'Following this copy alert.'
            : 'Unfollowed.') : errText(r));
        });
      });
    });
  }
  var copyFeedRun = $('copyFeedRun');
  if (copyFeedRun) copyFeedRun.addEventListener('click', function () {
    api('/api/copy-feed').then(function (r) {
      if (r.ok) renderCopyFeed(r.data.feed || [], r.data.note);
      else $('copyResults').innerHTML = '<p class="small">' + errText(r) + '</p>';
    });
  });

  // ---------------------------------------------------------- options
  var optionsChain = [];
  function renderOptionsChain() {
    var el = $('depthResults');
    var expiry = ($('optionsExpiry') || {}).value;
    var group = optionsChain.find(function (c) { return c.expiry === expiry; }) ||
      optionsChain[0];
    if (!group) {
      el.innerHTML = '<p class="small">No option expiries returned.</p>';
      return;
    }
    var near = group.strikes.slice().sort(function (a, b) {
      return Math.abs(a.strike - (group.underlying || a.strike)) -
        Math.abs(b.strike - (group.underlying || b.strike));
    }).slice(0, 24).sort(function (a, b) { return a.strike - b.strike; });
    function leg(o) {
      if (!o) return '<td>—</td><td>—</td><td>—</td>';
      return '<td><button type="button" class="btn ghost small" data-greeks="' +
        esc(o.instrument) + '">' + fmt(o.mark) + '</button></td><td>' +
        fmt(o.markIv) + '</td><td>' + fmt(o.openInterest) + '</td>';
    }
    el.innerHTML =
      '<p><b>' + esc(group.expiry) + '</b> · ' + fmt(group.daysToExpiry) +
      'd · underlying ' + fmt(group.underlying) + ' · avg IV ' + fmt(group.avgIv) +
      ' · put/call OI ' + fmt(group.putCallOiRatio) + ' · max pain ' +
      fmt(group.maxPain) + '</p>' +
      '<p class="small">Mark prices in coin terms. Tap a mark for greeks.</p>' +
      '<div class="table-wrap"><table class="chain-table"><thead><tr>' +
      '<th>Call mark</th><th>IV</th><th>OI</th><th>Strike</th>' +
      '<th>Put mark</th><th>IV</th><th>OI</th></tr></thead><tbody>' +
      near.map(function (s) {
        return '<tr>' + leg(s.call) + '<td><b>' + fmt(s.strike) + '</b></td>' +
          leg(s.put) + '</tr>';
      }).join('') + '</tbody></table></div><div id="greeksResults"></div>';
    el.querySelectorAll('[data-greeks]').forEach(function (b) {
      b.addEventListener('click', function () { loadGreeks(b.dataset.greeks); });
    });
  }
  function loadGreeks(instrument) {
    var currency = ($('optionsCurrency') || {}).value || 'BTC';
    var el = $('greeksResults');
    if (el) el.innerHTML = '<p class="small">Loading greeks…</p>';
    fetch('/api/candles?mode=options&source=deribit&symbol=' + currency +
      '&instrument=' + encodeURIComponent(instrument))
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!el) return;
        if (!data.ticker) {
          el.innerHTML = '<p class="small neg">' + esc(data.error || 'No ticker') + '</p>';
          return;
        }
        var t = data.ticker, g = t.greeks || {};
        el.innerHTML = '<h3>' + esc(t.instrument) + '</h3>' +
          '<div class="stat-grid">' +
          [['Bid', t.bid], ['Ask', t.ask], ['Mark', t.mark], ['Mark IV', t.markIv],
           ['Delta', g.delta], ['Gamma', g.gamma], ['Vega', g.vega],
           ['Theta', g.theta], ['Rho', g.rho], ['Open interest', t.openInterest],
           ['Underlying', t.underlying], ['Index', t.indexPrice]]
            .map(function (kv) {
              return '<div><span>' + kv[0] + '</span><b>' + fmt(kv[1]) + '</b></div>';
            }).join('') + '</div><p class="small">' + esc(data.note) + '</p>';
      }).catch(function (err) {
        if (el) el.innerHTML = '<p class="small neg">' + esc(err.message) + '</p>';
      });
  }
  function loadOptions() {
    var currency = ($('optionsCurrency') || {}).value ||
      (/ETH/.test(chart().symbol.toUpperCase()) ? 'ETH' : 'BTC');
    $('optionsCurrency').value = currency;
    $('depthResults').innerHTML = '<p class="small">Loading Deribit chain…</p>';
    fetch('/api/candles?mode=options&source=deribit&symbol=' + currency)
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.chain) {
          $('depthResults').innerHTML = '<p class="small neg">' +
            esc(data.message || data.error || 'Options unavailable') + '</p>';
          return;
        }
        optionsChain = data.chain;
        $('optionsExpiry').innerHTML = optionsChain.map(function (c) {
          return '<option value="' + esc(c.expiry) + '">' + esc(c.expiry) +
            ' (' + fmt(c.daysToExpiry) + 'd)</option>';
        }).join('');
        renderOptionsChain();
      }).catch(function (err) {
        $('depthResults').innerHTML = '<p class="small neg">' + esc(err.message) + '</p>';
      });
  }
  var optionsExpiry = $('optionsExpiry');
  if (optionsExpiry) optionsExpiry.addEventListener('change', renderOptionsChain);

  window.SEVFeaturesApp = { loadOptions: loadOptions, loadServerAlerts: loadServerAlerts,
    syncJournal: syncJournal };

  // Initial loads once access is known (chart-app resolves /api/access).
  setTimeout(function () {
    loadServerAlerts();
    syncJournal();
    loadScriptList();
    renderAlertHistory(null);
  }, 1200);
})();
