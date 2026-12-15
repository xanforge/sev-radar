'use strict';
/**
 * Feature API routes: server alerts (+history, delivery, check), trade
 * journal (+R stats, CSV), SEV coach, economic calendar, copy alerts /
 * public proof feed, SEV Script sync. Tier gating is enforced here from
 * lib/access.js — the UI hiding a button is never the enforcement.
 */
const F = require('./features');
const Access = require('./access');
const { transact, readDb } = require('./store');

function id(prefix) {
  return prefix + '_' + Date.now().toString(36) +
    Math.random().toString(36).slice(2, 10);
}
function tierOf(me, env) { return Access.tierForUser(me, env); }
function gate(send, res, me, env, feature, required) {
  if (Access.hasFeature(tierOf(me, env), feature)) return false;
  send(res, 403, Access.accessError(
    { tier: tierOf(me, env), loggedIn: !!me }, required, feature));
  return true;
}
function ensureCollections(db) {
  db.alerts = db.alerts || {};
  db.alertHistory = db.alertHistory || [];
  db.journal = db.journal || {};
  db.scripts = db.scripts || {};
  db.copyAlerts = db.copyAlerts || {};
  db.copyFollows = db.copyFollows || {};
}
function publicCopyAlert(a, baseUrl) {
  return Object.assign({}, a, {
    copyText: F.copyAlertText(a, baseUrl),
    proofUrl: (baseUrl || '') + '/proof?id=' + a.id,
  });
}
function baseUrlOf(req, env) {
  if (env.APP_URL) return env.APP_URL.replace(/\/$/, '');
  const host = req.headers && req.headers.host;
  return host ? 'https://' + host : 'https://sev-radar.vercel.app';
}

/** Latest price via the existing candles handler, in-process. */
async function latestPrice(source, symbol, env) {
  const candlesHandler = require('../api/candles');
  const url = '/api/candles?source=' + encodeURIComponent(source) +
    '&symbol=' + encodeURIComponent(symbol) + '&tf=M15&limit=10&live=1';
  return new Promise((resolve) => {
    const res = {
      statusCode: 0, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) {
        try {
          const data = JSON.parse(body);
          const cs = data.candles || [];
          resolve(cs.length ? cs[cs.length - 1].close : null);
        } catch (_) { resolve(null); }
      },
    };
    // Free-tier sources only for server checks; premium-source alerts are
    // checked in-page while open (labelled honestly in the UI).
    Promise.resolve(candlesHandler({ method: 'GET', url, headers: {} }, res, env))
      .catch(() => resolve(null));
  });
}

/**
 * Check a set of users' active server alerts against live prices, record
 * history, deliver webhook/Telegram. Shared by the per-user check
 * endpoint and the cron endpoint.
 */
async function checkAlerts(env, userIds) {
  const db = await readDb(env);
  ensureCollections(db);
  const wanted = userIds ? new Set(userIds) : null;
  const active = Object.values(db.alerts).filter((a) =>
    a.status === 'active' && (!wanted || wanted.has(a.userId)));
  const markets = {};
  active.forEach((a) => { markets[a.source + ':' + a.symbol] = a; });
  const prices = {};
  for (const key of Object.keys(markets)) {
    const a = markets[key];
    prices[key] = await latestPrice(a.source, a.symbol, env);
  }
  const fired = [];
  const nowIso = new Date().toISOString();
  await transact((db2) => {
    ensureCollections(db2);
    for (const a of Object.values(db2.alerts)) {
      if (a.status !== 'active' || (wanted && !wanted.has(a.userId))) continue;
      const price = prices[a.source + ':' + a.symbol];
      if (price == null) continue;
      const prev = a.lastPrice != null ? a.lastPrice : null;
      if (F.alertFired(a, prev, price)) {
        const event = {
          id: id('evt'), alertId: a.id, userId: a.userId,
          source: a.source, symbol: a.symbol, condition: a.condition,
          alertPrice: a.price, price, note: a.note || null,
          firedAt: nowIso, delivery: null,
        };
        db2.alertHistory.push(event);
        if (db2.alertHistory.length > 5000) {
          db2.alertHistory = db2.alertHistory.slice(-5000);
        }
        a.lastFiredAt = nowIso;
        a.fireCount = (a.fireCount || 0) + 1;
        if (!a.repeat) a.status = 'triggered';
        fired.push({ event, alert: Object.assign({}, a) });
      }
      a.lastPrice = price;
      a.lastCheckedAt = nowIso;
    }
    return { ok: true };
  }, env);
  // Delivery after the write so a slow webhook never blocks persistence.
  for (const { event, alert } of fired) {
    const user = db.users[alert.userId];
    const delivery = await F.deliverAlert(env, user, alert, event.price)
      .catch((e) => ({ error: String(e.message || e) }));
    await transact((db2) => {
      ensureCollections(db2);
      const ev = db2.alertHistory.find((e) => e.id === event.id);
      if (ev) ev.delivery = delivery;
      return { ok: true };
    }, env).catch(() => {});
    event.delivery = delivery;
  }
  return { checked: active.length, fired: fired.map((f) => f.event), prices };
}

// ---------------------------------------------------------- public routes
async function handlePublic(ctx) {
  const { req, res, env, p, method, send } = ctx;
  if (p === '/api/calendar' && method === 'GET') {
    const cal = await F.economicCalendar(env);
    return send(res, 200, {
      events: cal.events, source: cal.source,
      note: cal.note || (cal.source === 'public-feed'
        ? 'Public economic-calendar feed (this week). Times in UTC; verify high-impact releases before trading.'
        : 'Curated recurring schedule — estimated times, verify before trading.'),
    }), true;
  }
  if (p === '/api/copy-feed' && method === 'GET') {
    const db = await readDb(env);
    ensureCollections(db);
    const base = baseUrlOf(req, env);
    const feed = Object.values(db.copyAlerts)
      .filter((a) => a.visibility === 'public' && a.status !== 'deleted')
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, 100)
      .map((a) => publicCopyAlert(a, base));
    return send(res, 200, {
      feed,
      note: feed.length
        ? 'Public copy alerts with proof links. Education only — not financial advice, not copy-trading execution.'
        : 'No public copy alerts yet. Radar/Pro members can publish one from the chart; proof also posts in the public Telegram group.',
      telegramProof: 'https://t.me/BlxkheartedSEV',
    }), true;
  }
  const proofMatch = p.match(/^\/api\/proof\/([^/]+)$/);
  if (proofMatch && method === 'GET') {
    const db = await readDb(env);
    ensureCollections(db);
    const a = db.copyAlerts[decodeURIComponent(proofMatch[1])];
    if (!a || a.visibility !== 'public' || a.status === 'deleted') {
      return send(res, 404, { error: 'proof_not_found' }), true;
    }
    return send(res, 200, { proof: publicCopyAlert(a, baseUrlOf(req, env)) }), true;
  }
  if (p === '/api/coach' && method === 'POST') {
    // Anonymous basic coach; logged-in Pro gets the journal-aware report
    // via the authenticated route below (same path, session present).
    if (ctx.me || /(?:^|;\s*)sev_session=/.test(String(req.headers.cookie || ''))) return false;
    const report = F.coachReport({
      sev: sanitizeSev(ctx.body && ctx.body.sev),
      calendar: (await F.economicCalendar(env)).events,
      riskPct: ctx.body && ctx.body.riskPct,
      minRR: ctx.body && ctx.body.minRR,
    });
    return send(res, 200, { coach: report, tier: 'free' }), true;
  }
  return false;
}

function sanitizeSev(sev) {
  if (!sev || typeof sev !== 'object') return null;
  const n = (v) => (Number.isFinite(Number(v)) && v != null ? Number(v) : null);
  return {
    direction: ['buy', 'sell', 'none'].includes(sev.direction) ? sev.direction : 'none',
    biasMethod: String(sev.biasMethod || '').slice(0, 40),
    grade: String(sev.grade || '').slice(0, 12),
    score: n(sev.score), entry: n(sev.entry), stopLoss: n(sev.stopLoss),
    takeProfit: n(sev.takeProfit), rr: n(sev.rr),
    entryModel: String(sev.entryModel || '').slice(0, 40),
    invalidation: String(sev.invalidation || '').slice(0, 240),
  };
}

// ---------------------------------------------------- authenticated routes
async function handleAuthed(ctx) {
  const { req, res, env, p, method, body, me, send, rateCheck, clientIp } = ctx;
  const tier = tierOf(me, env);
  const limits = Access.LIMITS[tier];

  // ---- coach (journal-aware for Pro) ----
  if (p === '/api/coach' && method === 'POST') {
    const db = await readDb(env);
    ensureCollections(db);
    const mine = Object.values(db.journal).filter((e) => e.userId === me.id);
    const full = Access.hasFeature(tier, 'sevCoachFull');
    const report = F.coachReport({
      sev: sanitizeSev(body.sev),
      journal: full ? F.journalStats(mine) : null,
      calendar: (await F.economicCalendar(env)).events,
      riskPct: body.riskPct, minRR: body.minRR,
    });
    if (!full) {
      report.checks.push({ name: 'Journal-aware coaching', status: 'info',
        detail: 'Radar Pro adds your journal expectancy/streak/drawdown to this report.' });
    }
    return send(res, 200, { coach: report, tier }), true;
  }

  // ---- server alerts ----
  if (p === '/api/alerts' && method === 'GET') {
    const db = await readDb(env);
    ensureCollections(db);
    const alerts = Object.values(db.alerts)
      .filter((a) => a.userId === me.id && a.status !== 'deleted')
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const history = db.alertHistory
      .filter((e) => e.userId === me.id).slice(-100).reverse();
    return send(res, 200, {
      alerts, history,
      delivery: {
        webhookConfigured: !!(me.alertDelivery && me.alertDelivery.webhookUrl),
        telegramLinked: !!(me.telegram && me.telegram.id),
        telegramConfigured: !!env.TELEGRAM_BOT_TOKEN,
      },
      note: 'Server alerts persist on your account and are checked on chart ' +
        'poll, on demand, and by the daily cron. Minute-level push while ' +
        'every tab is closed needs an external scheduler hitting ' +
        '/api/cron/alerts — see docs/FEATURES.md.',
    }), true;
  }
  if (p === '/api/alerts' && method === 'POST') {
    if (gate(send, res, me, env, 'serverAlerts', 'radar')) return true;
    const v = F.validateAlert(body);
    if (v.error) return send(res, 400, { error: v.error }), true;
    const out = await transact((db) => {
      ensureCollections(db);
      if (!rateCheck(db, 'alerts:' + me.id, 60, 3600000)) {
        return { status: 429, error: 'rate_limited' };
      }
      const active = Object.values(db.alerts).filter((a) =>
        a.userId === me.id && a.status === 'active').length;
      if (active >= limits.alerts) {
        return { status: 403, error: 'alert_limit_reached', limit: limits.alerts };
      }
      const alert = Object.assign({
        id: id('alr'), userId: me.id, status: 'active',
        createdAt: new Date().toISOString(), lastPrice: null,
        lastCheckedAt: null, lastFiredAt: null, fireCount: 0,
      }, v.value);
      db.alerts[alert.id] = alert;
      return { status: 201, alert };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error, limit: out.limit } : { ok: true, alert: out.alert }), true;
  }
  if (p === '/api/alerts/check' && method === 'POST') {
    if (gate(send, res, me, env, 'serverAlerts', 'radar')) return true;
    const out = await transact((db) => {
      if (!rateCheck(db, 'alert-check:' + me.id, 120, 3600000)) {
        return { status: 429, error: 'rate_limited' };
      }
      return { status: 200 };
    }, env);
    if (out.error) return send(res, 429, { error: out.error }), true;
    const result = await checkAlerts(env, [me.id]);
    return send(res, 200, { ok: true, checked: result.checked,
      fired: result.fired }), true;
  }
  if (p === '/api/alerts/delivery' && method === 'PUT') {
    if (gate(send, res, me, env, 'alertDelivery', 'radar')) return true;
    let webhookUrl = null;
    if (body.webhookUrl) {
      const v = F.validateWebhookUrl(body.webhookUrl);
      if (v.error) return send(res, 400, { error: v.error }), true;
      webhookUrl = v.value;
    }
    await transact((db) => {
      db.users[me.id].alertDelivery = { webhookUrl };
      return { ok: true };
    }, env);
    return send(res, 200, { ok: true, webhookConfigured: !!webhookUrl,
      telegramLinked: !!(me.telegram && me.telegram.id) }), true;
  }
  const alertMatch = p.match(/^\/api\/alerts\/([^/]+)\/(rearm|delete)$/);
  if (alertMatch && method === 'POST') {
    const alertId = decodeURIComponent(alertMatch[1]);
    const out = await transact((db) => {
      ensureCollections(db);
      const a = db.alerts[alertId];
      if (!a || a.userId !== me.id || a.status === 'deleted') {
        return { status: 404, error: 'alert_not_found' };
      }
      if (alertMatch[2] === 'delete') a.status = 'deleted';
      else { a.status = 'active'; a.lastPrice = null; }
      return { status: 200, alert: a };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error } : { ok: true, alert: out.alert }), true;
  }

  // ---- journal ----
  if (p === '/api/journal' && method === 'GET') {
    const db = await readDb(env);
    ensureCollections(db);
    const entries = Object.values(db.journal)
      .filter((e) => e.userId === me.id)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    const full = Access.hasFeature(tier, 'journalStats');
    return send(res, 200, {
      entries,
      stats: full ? F.journalStats(entries) : null,
      statsLocked: !full,
      limit: limits.journal,
    }), true;
  }
  if (p === '/api/journal' && method === 'POST') {
    const v = F.validateJournalEntry(body);
    if (v.error) return send(res, 400, { error: v.error }), true;
    const out = await transact((db) => {
      ensureCollections(db);
      if (!rateCheck(db, 'journal:' + me.id, 240, 3600000)) {
        return { status: 429, error: 'rate_limited' };
      }
      const count = Object.values(db.journal)
        .filter((e) => e.userId === me.id).length;
      if (count >= limits.journal) {
        return { status: 403, error: 'journal_limit_reached', limit: limits.journal };
      }
      const now = new Date().toISOString();
      const entry = Object.assign({
        id: id('jrn'), userId: me.id, createdAt: now, updatedAt: now,
      }, v.value);
      if (entry.status === 'closed' && !entry.closedAt) entry.closedAt = Date.now();
      if (!entry.openedAt) entry.openedAt = Date.now();
      db.journal[entry.id] = entry;
      return { status: 201, entry };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error, limit: out.limit } : { ok: true, entry: out.entry }), true;
  }
  if (p === '/api/journal/export.csv' && method === 'GET') {
    if (gate(send, res, me, env, 'journalStats', 'pro')) return true;
    const db = await readDb(env);
    ensureCollections(db);
    const entries = Object.values(db.journal)
      .filter((e) => e.userId === me.id)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="sev-journal.csv"',
      'Cache-Control': 'no-store' });
    res.end(F.journalCsv(entries));
    return true;
  }
  const journalMatch = p.match(/^\/api\/journal\/([^/]+)$/);
  if (journalMatch && (method === 'PATCH' || method === 'DELETE' || method === 'POST')) {
    const entryId = decodeURIComponent(journalMatch[1]);
    const out = await transact((db) => {
      ensureCollections(db);
      const existing = db.journal[entryId];
      if (!existing || existing.userId !== me.id) {
        return { status: 404, error: 'journal_entry_not_found' };
      }
      if (method === 'DELETE' || body.action === 'delete') {
        delete db.journal[entryId];
        return { status: 200, deleted: true };
      }
      const v = F.validateJournalEntry(Object.assign({}, existing, body));
      if (v.error) return { status: 400, error: v.error };
      const entry = Object.assign({}, existing, v.value,
        { updatedAt: new Date().toISOString() });
      if (entry.status === 'closed' && !entry.closedAt) entry.closedAt = Date.now();
      db.journal[entryId] = entry;
      return { status: 200, entry };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error } : { ok: true, entry: out.entry, deleted: !!out.deleted }), true;
  }

  // ---- copy alerts ----
  if (p === '/api/copy-alerts' && method === 'GET') {
    const db = await readDb(env);
    ensureCollections(db);
    const base = baseUrlOf(req, env);
    const mine = Object.values(db.copyAlerts)
      .filter((a) => a.userId === me.id && a.status !== 'deleted')
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .map((a) => publicCopyAlert(a, base));
    const follows = db.copyFollows[me.id] || [];
    return send(res, 200, { copyAlerts: mine, follows }), true;
  }
  if (p === '/api/copy-alerts' && method === 'POST') {
    if (gate(send, res, me, env, 'copyAlerts', 'radar')) return true;
    const v = F.validateCopyAlert(body);
    if (v.error) return send(res, 400, { error: v.error }), true;
    const out = await transact((db) => {
      ensureCollections(db);
      if (!rateCheck(db, 'copy:' + me.id, 60, 3600000)) {
        return { status: 429, error: 'rate_limited' };
      }
      const count = Object.values(db.copyAlerts).filter((a) =>
        a.userId === me.id && a.status !== 'deleted').length;
      if (count >= limits.copyAlerts) {
        return { status: 403, error: 'copy_alert_limit_reached', limit: limits.copyAlerts };
      }
      const alert = Object.assign({
        id: id('cpy'), userId: me.id, status: 'live',
        author: 'BX member', createdAt: new Date().toISOString(),
        followers: 0,
      }, v.value);
      db.copyAlerts[alert.id] = alert;
      return { status: 201, alert };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error, limit: out.limit }
      : { ok: true, copyAlert: publicCopyAlert(out.alert, baseUrlOf(req, env)) }), true;
  }
  const copyMatch = p.match(/^\/api\/copy-alerts\/([^/]+)\/(follow|delete|close)$/);
  if (copyMatch && method === 'POST') {
    const alertId = decodeURIComponent(copyMatch[1]);
    const action = copyMatch[2];
    if (action === 'follow' && gate(send, res, me, env, 'copyAlerts', 'radar')) return true;
    const out = await transact((db) => {
      ensureCollections(db);
      const a = db.copyAlerts[alertId];
      if (!a || a.status === 'deleted') return { status: 404, error: 'copy_alert_not_found' };
      if (action === 'follow') {
        if (a.visibility !== 'public') return { status: 404, error: 'copy_alert_not_found' };
        const follows = db.copyFollows[me.id] || (db.copyFollows[me.id] = []);
        const i = follows.indexOf(alertId);
        if (i >= 0) { follows.splice(i, 1); a.followers = Math.max(0, (a.followers || 0) - 1); }
        else { follows.push(alertId); a.followers = (a.followers || 0) + 1; }
        return { status: 200, following: i < 0, followers: a.followers };
      }
      if (a.userId !== me.id) return { status: 403, error: 'not_your_copy_alert' };
      a.status = action === 'delete' ? 'deleted' : 'closed';
      return { status: 200, copyAlert: a };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error }
      : { ok: true, following: out.following, followers: out.followers,
          copyAlert: out.copyAlert
            ? publicCopyAlert(out.copyAlert, baseUrlOf(req, env)) : undefined }), true;
  }

  // ---- SEV Script sync ----
  if (p === '/api/scripts' && method === 'GET') {
    if (gate(send, res, me, env, 'scriptSync', 'radar')) return true;
    const db = await readDb(env);
    ensureCollections(db);
    const scripts = Object.values(db.scripts)
      .filter((s) => s.userId === me.id)
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
    return send(res, 200, { scripts, limit: limits.scripts }), true;
  }
  if (p === '/api/scripts' && method === 'POST') {
    if (gate(send, res, me, env, 'scriptSync', 'radar')) return true;
    const name = String(body.name || '').trim().slice(0, 80);
    const source = String(body.source || '');
    if (!name) return send(res, 400, { error: 'script_name_required' }), true;
    try { F.parseScript(source); } catch (e) {
      return send(res, 400, { error: 'script_invalid', detail: e.message }), true;
    }
    const out = await transact((db) => {
      ensureCollections(db);
      const existing = Object.values(db.scripts)
        .find((s) => s.userId === me.id && s.name === name);
      if (!existing) {
        const count = Object.values(db.scripts)
          .filter((s) => s.userId === me.id).length;
        if (count >= limits.scripts) {
          return { status: 403, error: 'script_limit_reached', limit: limits.scripts };
        }
      }
      const script = existing || { id: id('scr'), userId: me.id,
        createdAt: new Date().toISOString() };
      script.name = name; script.source = source;
      script.updatedAt = new Date().toISOString();
      db.scripts[script.id] = script;
      return { status: existing ? 200 : 201, script };
    }, env);
    return send(res, out.status, out.error
      ? { error: out.error, limit: out.limit } : { ok: true, script: out.script }), true;
  }
  const scriptMatch = p.match(/^\/api\/scripts\/([^/]+)\/delete$/);
  if (scriptMatch && method === 'POST') {
    const out = await transact((db) => {
      ensureCollections(db);
      const s = db.scripts[decodeURIComponent(scriptMatch[1])];
      if (!s || s.userId !== me.id) return { status: 404, error: 'script_not_found' };
      delete db.scripts[s.id];
      return { status: 200 };
    }, env);
    return send(res, out.status, out.error ? { error: out.error } : { ok: true }), true;
  }

  return false;
}

// ------------------------------------------------------------- cron route
async function handleCronAlerts(ctx) {
  const { req, res, env, send } = ctx;
  const secret = env.CRON_SECRET;
  const provided = req.headers['x-cron-secret'] ||
    String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!secret || provided !== secret) {
    return send(res, 401, { error: 'cron_secret_invalid' }), true;
  }
  const result = await checkAlerts(env, null);
  return send(res, 200, { ok: true, checked: result.checked,
    fired: result.fired.length }), true;
}

module.exports = { handlePublic, handleAuthed, handleCronAlerts,
  checkAlerts, sanitizeSev, ensureCollections };
