'use strict';
/**
 * SEV Radar API router (Node stdlib only). Works as a Vercel serverless
 * function (api/[...path].js) and in the local dev server.
 * Fail-closed: missing production config -> 503 {error:'setup_required',missing:[...]}.
 * No BVN, no card details, no fake checkout anywhere in this file.
 */
const fs = require('fs');
const path = require('path');
const { transact, readDb, SetupError, backend } = require('./store');
const A = require('./auth');
const { getPlans, findPlan } = require('./plans');
const S = require('./services');
const Access = require('./access');
const { emailProvider, sendEmail } = require('./email');
const FeatureRoutes = require('./feature-routes');
const M = require('./monetize');
const Squad = require('./squad');
const Checkout = require('./checkout');
const Selar = require('./selar');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function send(res, status, obj, extraHeaders) {
  const body = JSON.stringify(obj);
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, extraHeaders || {}));
  res.end(body);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > 200000) req.destroy(); });
    req.on('end', () => {
      req.rawBody = data; // exact bytes for webhook HMAC verification
      if (!data) return resolve({});
      try { resolve(JSON.parse(data)); } catch { reject(new Error('invalid_json')); }
    });
    req.on('error', reject);
  });
}
function clientIp(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
}
function adminEmails(env) {
  return (env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}
function ownerEmails(env) {
  return (env.OWNER_EMAIL || env.OWNER_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}
/** OWNER_EMAIL => owner (lifetime Pro, irrevocable); ADMIN_EMAILS => admin. */
function roleFor(email, env) {
  if (ownerEmails(env).includes(email)) return 'owner';
  if (adminEmails(env).includes(email)) return 'admin';
  return 'user';
}
function isDevFile(env) { return env.SEV_STORE === 'file'; }

/** Rate limit inside the store: returns true if allowed. */
function rateCheck(db, key, limit, windowMs, now = Date.now()) {
  const rec = db.rate[key];
  if (!rec || now - rec.start > windowMs) { db.rate[key] = { start: now, count: 1 }; return true; }
  rec.count += 1;
  return rec.count <= limit;
}

async function telegramApi(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: !!data.ok, result: data.result, description: data.description };
}

function currentUser(req, db, env) {
  const cookies = A.parseCookies(req);
  const payload = A.verifySession(cookies[A.SESSION_COOKIE], env);
  if (!payload) return null;
  const user = Object.values(db.users).find(u => u.id === payload.sub);
  if (!user || (user.disabled && user.role !== 'owner')) return null; // disabled => sessions invalid
  return user;
}
function csrfOk(req) {
  const cookies = A.parseCookies(req);
  const header = req.headers['x-csrf-token'];
  return !!header && !!cookies[A.CSRF_COOKIE] && header === cookies[A.CSRF_COOKIE];
}
function issueSession(res, user, env) {
  const token = A.signSession({ sub: user.id, role: user.role, exp: Math.floor(Date.now() / 1000) + 7 * 24 * 3600 }, env);
  const csrf = A.randomToken(24);
  return { 'Set-Cookie': [A.sessionCookie(token, env), A.csrfCookie(csrf, env)] };
}


/*
 * Chart customization bundles stored inside preferences:
 * chartSettings / sevParams / templates / alertSettings (+
 * settingsUpdatedAt ms epoch for local-vs-server merge). Validated
 * here (size/depth/type limits, no prototype keys) so lib/services.js
 * alert-preference validation stays untouched. Dashboard PUTs that
 * omit these keys preserve the stored bundles, and chart PUTs that
 * omit alert fields preserve those — neither side wipes the other.
 */
const CHART_PREF_LIMITS = { chartSettings: 32768, sevParams: 8192, templates: 65536, alertSettings: 8192 };
function sanitizeChartPrefValue(value, depth) {
  if (depth > 6) return undefined;
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return value.length <= 500 ? value : undefined;
  if (Array.isArray(value)) {
    if (value.length > 200) return undefined;
    const out = [];
    for (const item of value) {
      const v = sanitizeChartPrefValue(item, depth + 1);
      if (v === undefined) return undefined;
      out.push(v);
    }
    return out;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (keys.length > 200) return undefined;
    const out = {};
    for (const k of keys) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k.length > 100) return undefined;
      const v = sanitizeChartPrefValue(value[k], depth + 1);
      if (v === undefined) return undefined;
      out[k] = v;
    }
    return out;
  }
  return undefined;
}
function validateChartPreferences(input, existing) {
  const out = {};
  for (const key of Object.keys(CHART_PREF_LIMITS)) {
    if (input[key] === undefined) {
      if (existing && existing[key] !== undefined) out[key] = existing[key];
      continue;
    }
    const v = input[key];
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: key + '_must_be_object' };
    const clean = sanitizeChartPrefValue(v, 0);
    if (clean === undefined) return { error: key + '_invalid' };
    if (JSON.stringify(clean).length > CHART_PREF_LIMITS[key]) return { error: key + '_too_large' };
    out[key] = clean;
  }
  if (input.settingsUpdatedAt !== undefined) {
    const n = Number(input.settingsUpdatedAt);
    if (!Number.isFinite(n) || n < 0) return { error: 'settingsUpdatedAt_invalid' };
    out.settingsUpdatedAt = n;
  } else if (existing && existing.settingsUpdatedAt !== undefined) {
    out.settingsUpdatedAt = existing.settingsUpdatedAt;
  }
  return { value: out };
}

async function handler(req, res, env = process.env) {
  const url = new URL(req.url, 'http://localhost');
  // Vercel rewrite passes the original /api/... path as ?__sev_path= (see api/handler.js).
  const sevPath = url.searchParams.get('__sev_path');
  const p = (sevPath ? '/api/' + sevPath.replace(/^\/+|\/+$/g, '') : url.pathname.replace(/\/+$/, '')) || '/';
  const method = req.method;
  try {
    // ---- public, no store needed ----
    if (p === '/api/plans' && method === 'GET') {
      return send(res, 200, {
        plans: getPlans(env), launchPricing: true,
        note: 'Launch pricing, configurable by the operator. Paid access buys alerts/journal access — never guaranteed returns. Education only. Proof is posted publicly first; check the journal stats before paying.',
        payment: Selar.isConfigured(env)
          ? 'SEV Radar checkout: NGN via Selar hosted checkout (card/transfer/USSD) — pay with your account email, then submit your Selar order ID for matching/activation; bank transfer + proof review by admin remains fallback. USD/EUR/GBP: Grey transfer + proof review. We never ask for BVN or card details on this site.'
          : Squad.isConfigured(env)
            ? 'SEV Radar checkout: NGN via Squad hosted checkout (card/transfer/USSD) with server-side verification, or bank transfer + proof review by admin as fallback. USD/EUR/GBP: Grey transfer + proof review. We never ask for BVN or card details on this site.'
            : 'SEV Radar checkout — Manual verification: bank/Grey transfer + proof review by admin. Selar hosted checkout activates once configured. No BVN ever.',
        selarConfigured: Selar.isConfigured(env),
        squadConfigured: Squad.isConfigured(env),
        squadMode: Squad.squadConfig(env).mode,
        currencies: M.CURRENCIES,
        trial: { days: M.TRIAL_DAYS, plan: 'radar', oncePerAccount: true, cardRequired: false },
        referral: { rewardDaysEach: M.REFERRAL_REWARD_DAYS, rule: 'First verified payment by a referred user gives both accounts +' + M.REFERRAL_REWARD_DAYS + ' days.' },
      });
    }
    if (p === '/api/stats' && method === 'GET') return stats(res);
    if (p === '/api/health' && method === 'GET') {
      return send(res, 200, { ok: true, store: backend(env) || 'not_configured', emailConfigured: !!emailProvider(env), emailProvider: emailProvider(env), privateTelegramConfigured: !!(env.TELEGRAM_BOT_TOKEN && env.SEV_PRIVATE_CHAT_ID), selarConfigured: Selar.isConfigured(env), selarWebhookConfigured: Selar.webhookConfigured(env), squadConfigured: Squad.isConfigured(env), squadMode: Squad.squadConfig(env).mode });
    }
    if (p === '/api/access' && method === 'GET') {
      // Anonymous = free basic chart. Logged-in paid/owner tiers unlock
      // premium features; the same check gates premium market data.
      try {
        const access = await Access.resolveAccess(req, env);
        return send(res, 200, {
          tier: access.tier, loggedIn: access.loggedIn,
          features: access.features, featureTiers: access.featureTiers,
          limits: access.limits, freeSources: access.freeSources,
          freeTimeframes: access.freeTimeframes,
          subscription: access.subscription || null,
        });
      } catch (e) {
        if (e instanceof SetupError || e.code === 'setup_required') {
          return send(res, 200, { tier: 'free', loggedIn: false,
            ...Access.entitlementsForTier('free'),
            note: 'Account storage not configured; free basic chart only.' });
        }
        throw e;
      }
    }

    const body = method === 'GET' ? {} : await readBody(req).catch(() => null);
    if (body === null) return send(res, 400, { error: 'invalid_json' });

    // ---- Public feature routes (calendar / copy feed / proof / coach) ----
    if (await FeatureRoutes.handlePublic({ req, res, env, p, method, body, send })) return;
    // ---- Telegram webhook (own secret, no session/CSRF) ----
    if (p === '/api/telegram/webhook' && method === 'POST') return telegramWebhook(req, res, env, body);
    // ---- Squad webhook (HMAC signature, no session/CSRF) ----
    if (p === '/api/payments/squad/webhook' && method === 'POST') return squadWebhook(req, res, env, body);
    // ---- Selar webhook (shared-secret auth, no session/CSRF) ----
    if (p === '/api/payments/selar/webhook' && method === 'POST') return selarWebhook(req, res, env, body);
    // ---- Cron (own secret) ----
    if (p === '/api/cron/expire' && (method === 'POST' || method === 'GET')) return cronExpire(req, res, env);
    if (p === '/api/cron/alerts' && (method === 'POST' || method === 'GET')) {
      return FeatureRoutes.handleCronAlerts({ req, res, env, send });
    }

    // Everything below needs the store; transact/readDb throw SetupError if unconfigured.
    if (p === '/api/events' && method === 'POST') {
      // Privacy-first funnel analytics: aggregate counts only, allowlisted
      // names, sanitised source tag. No IP/email/fingerprint is stored.
      const name = String(body.name || '');
      if (!M.EVENT_NAMES.includes(name)) return send(res, 400, { error: 'unknown_event' });
      const out = await transact(db => {
        if (!rateCheck(db, 'events:' + clientIp(req), 240, 3600000)) return { status: 429 };
        M.recordEvent(db, name, body.source);
        return { status: 202 };
      }, env);
      return send(res, out.status, out.status === 202 ? { ok: true } : { error: 'rate_limited' });
    }
    if (p === '/api/waitlist' && method === 'GET') {
      const db = await readDb(env);
      return send(res, 200, { count: db.waitlist.length });
    }
    if (p === '/api/waitlist' && method === 'POST') {
      const contact = String(body.contact || '').trim().toLowerCase();
      if (!EMAIL_RE.test(contact) && !/^@[a-z0-9_]{3,32}$/.test(contact)) {
        return send(res, 400, { error: 'enter_a_valid_email_or_telegram_handle' });
      }
      const out = await transact(db => {
        if (!rateCheck(db, 'waitlist:' + clientIp(req), 10, 3600000)) return { status: 429, error: 'rate_limited' };
        if (db.waitlist.some(w => w.contact === contact)) return { status: 200, already: true, count: db.waitlist.length };
        const interest = ['free', 'lite', 'radar', 'pro', 'trial'].includes(body.interest) ? body.interest : 'unsure';
        db.waitlist.push({ contact, at: new Date().toISOString(), interest,
          source: M.sanitizeSource(body.source), ref: M.sanitizeRef(body.ref) });
        M.recordEvent(db, 'waitlist_join', body.source);
        return { status: 201, count: db.waitlist.length };
      }, env);
      return send(res, out.status, out.error ? { error: out.error } : { ok: true, alreadyJoined: !!out.already, count: out.count });
    }

    // ---- Auth ----
    if (p === '/api/auth/register' && method === 'POST') return register(req, res, env, body);
    if (p === '/api/auth/login' && method === 'POST') return login(req, res, env, body);
    if (p === '/api/auth/verify' && method === 'POST') return verifyEmail(res, env, body);
    if (p === '/api/auth/reset-request' && method === 'POST') return resetRequest(req, res, env, body);
    if (p === '/api/auth/reset' && method === 'POST') return resetPassword(res, env, body);

    // Authenticated area: resolve user + CSRF for mutations.
    const db0 = await readDb(env);
    const me = currentUser(req, db0, env);
    if (p === '/api/auth/me' && method === 'GET') {
      if (!me) return send(res, 401, { error: 'not_logged_in' });
      return send(res, 200, { user: S.publicUser(me, env) });
    }
    if (!me) return send(res, 401, { error: 'not_logged_in' });
    if (method !== 'GET' && !csrfOk(req)) return send(res, 403, { error: 'csrf_token_missing_or_invalid' });

    if (p === '/api/auth/logout' && method === 'POST') {
      return send(res, 200, { ok: true }, { 'Set-Cookie': [A.clearSessionCookie()] });
    }
    if (p === '/api/auth/resend-verification' && method === 'POST') return resendVerification(res, env, me);

    // ---- Trial / referral ----
    if (p === '/api/trial/start' && method === 'POST') return startTrial(res, env, me);
    if (p === '/api/referral' && method === 'GET') {
      const stats = await transact(db => {
        const u = db.users[me.id];
        M.ensureReferralCode(db, u);
        return M.referralStats(db, u);
      }, env);
      return send(res, 200, { referral: stats });
    }

    // ---- Orders / subscription ----
    if (p === '/api/orders' && method === 'POST') return createOrder(res, env, me, body);
    if (p === '/api/orders' && method === 'GET') {
      const mine = Object.values(db0.orders).filter(o => o.userId === me.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(S.publicOrder);
      return send(res, 200, { orders: mine });
    }
    const proofMatch = p.match(/^\/api\/orders\/([^/]+)\/proof$/);
    if (proofMatch && method === 'POST') return submitProof(res, env, me, proofMatch[1], body);
    const squadCheckoutMatch = p.match(/^\/api\/orders\/([^/]+)\/squad-checkout$/);
    if (squadCheckoutMatch && method === 'POST') return squadCheckout(res, env, me, squadCheckoutMatch[1]);
    const checkoutMatch = p.match(/^\/api\/orders\/([^/]+)\/checkout$/);
    if (checkoutMatch && method === 'GET') return getCheckout(res, env, me, checkoutMatch[1], db0);
    const receiptMatch = p.match(/^\/api\/orders\/([^/]+)\/receipt$/);
    if (receiptMatch && method === 'GET') return getReceipt(res, env, me, receiptMatch[1], db0);
    const receiptEmailMatch = p.match(/^\/api\/orders\/([^/]+)\/receipt\/email$/);
    if (receiptEmailMatch && method === 'POST') return resendReceipt(res, env, me, receiptEmailMatch[1]);
    if (p === '/api/payments/squad/verify' && method === 'POST') return squadVerify(res, env, me, body);
    if (p === '/api/subscription' && method === 'GET') {
      return send(res, 200, { subscription: S.subscriptionView(me, env) });
    }

    // ---- Preferences ----
    if (p === '/api/preferences' && method === 'GET') {
      return send(res, 200, { preferences: me.preferences || S.defaultPreferences(), markets: S.MARKETS, categories: S.CATEGORIES });
    }
    if (p === '/api/preferences' && method === 'PUT') {
      const input = body.preferences || body;
      const existing = me.preferences || {};
      // Merge over stored alert preferences so a chart-settings PUT
      // (and vice versa) never resets the other side to defaults.
      const v = S.validatePreferences(Object.assign({}, existing, input));
      if (v.error) return send(res, 400, { error: v.error });
      const chart = validateChartPreferences(input, existing);
      if (chart.error) return send(res, 400, { error: chart.error });
      // Server-side tier gate for synced premium bundles. Free accounts
      // can sync basic chart settings; templates/layouts/premium
      // indicators require Radar+. Local browser settings still work.
      const tier = Access.tierForUser(me, env);
      const wantsTemplates = input.templates && typeof input.templates === 'object' &&
        Object.keys(input.templates).length > 0;
      const cs = input.chartSettings || {};
      const premiumIndicators = ['profile','delta','hma','vwma','stochastic','cci',
        'williams','obv','mfi','donchian','keltner','supertrend','ichimoku','pivots'];
      const wantsPremium = wantsTemplates || Number(cs.layout) > 1 ||
        premiumIndicators.some(k => cs.indicators && cs.indicators[k]);
      if (wantsPremium && !Access.hasFeature(tier, 'templates')) {
        return send(res, 403, Access.accessError(
          { tier, loggedIn: true }, 'radar', 'templates'));
      }
      const merged = Object.assign({}, v.value, chart.value);
      await transact(db => { db.users[me.id].preferences = merged; return { ok: true }; }, env);
      return send(res, 200, { ok: true, preferences: merged });
    }

    // ---- Telegram linking / invite ----
    if (p === '/api/telegram/link-code' && method === 'POST') {
      const code = A.linkCode();
      const codeHash = A.hashToken(code.replace(/-/g, ''));
      // Persist, then read back and only hand the code out once it is
      // verifiably stored — never show a code the webhook cannot find.
      let persisted = false;
      for (let attempt = 0; attempt < 3 && !persisted; attempt++) {
        await transact(db => {
          db.linkCodes = db.linkCodes || {};
          // Prune dead codes so the single-document store stays small.
          for (const [h, r] of Object.entries(db.linkCodes)) {
            if (r.used || r.expiresAt < Date.now()) delete db.linkCodes[h];
          }
          db.linkCodes[codeHash] = {
            userId: me.id, expiresAt: Date.now() + 15 * 60000, used: false,
          };
          return { ok: true };
        }, env);
        const check = await readDb(env);
        persisted = !!(check.linkCodes && check.linkCodes[codeHash] &&
          check.linkCodes[codeHash].userId === me.id && !check.linkCodes[codeHash].used);
      }
      if (!persisted) {
        return send(res, 503, { error: 'link_code_not_persisted',
          message: 'Could not store the link code just now. Please generate a fresh one.' });
      }
      return send(res, 200, {
        code, expiresInMinutes: 15,
        instructions: `Open @BlxkheartedSEVRadarBot in Telegram and send: /link ${code}`,
      });
    }
    if (p === '/api/telegram/invite' && method === 'POST') return telegramInvite(res, env, me);

    if (p === '/api/codes/redeem' && method === 'POST') return redeemCode(res, env, me, body);

    // ---- Feature routes (alerts / journal / coach / copy / scripts) ----
    if (await FeatureRoutes.handleAuthed({
      req, res, env, p, method, body, me, send, rateCheck, clientIp,
    })) return;

    // ---- Admin ----
    if (p.startsWith('/api/admin/')) {
      if (me.role !== 'admin' && me.role !== 'owner') return send(res, 403, { error: 'admin_only' });
      return admin(req, res, env, me, p, method, body, db0);
    }

    return send(res, 404, { error: 'not_found' });
  } catch (e) {
    if (e instanceof SetupError || e.code === 'setup_required') {
      return send(res, 503, { error: 'setup_required', missing: e.missing || [],
        message: 'Server storage/auth is not configured yet. This is a setup state, not a fake success — nothing was saved.' });
    }
    console.error('api_error', e && e.message);
    return send(res, 500, { error: 'server_error' });
  }
}

function stats(res) {
  const file = path.join(__dirname, '..', 'site', 'data', 'stats.json');
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const alerts = Number(raw.alerts || raw.total || (raw.overall && raw.overall.alerts) || 0);
    const clean = JSON.parse(JSON.stringify(raw)); delete clean.source;
    if (alerts < 30) { const scrub=(o)=>{ if(o&&typeof o==='object'){ for(const k of Object.keys(o)){ if(k==='winrate'||k==='winRate') o[k]=null; else scrub(o[k]); } } }; scrub(clean); }
    return send(res, 200, Object.assign({}, clean, {
      alerts, sample_too_small: alerts < 30,
      winRate: alerts < 30 ? null : (raw.winRate ?? (raw.overall && raw.overall.winrate) ?? null),
      note: alerts < 30
        ? 'Sample too small to quote a win rate honestly. Judge from the timestamped public proof log instead.'
        : 'Journal stats from posted alerts only. Past results do not guarantee future outcomes.',
    }));
  } catch {
    return send(res, 200, {
      alerts: 0, wins: 0, losses: 0, open: 0, winRate: null, sample_too_small: true,
      note: 'No journal stats published yet — sample too small. Proof alerts are posted in the public Telegram group; no win rate is claimed until the journal supports one.',
    });
  }
}

// ---- Auth handlers ----
const VERIFY_CODE_MS = 15 * 60000;
function issueVerification(user, env) {
  const token = A.randomToken();
  const code = A.verificationCode();
  user.verifyTokenHash = A.hashToken(token);
  user.verifyExpires = Date.now() + 48 * 3600000;
  user.verifyCodeHash = A.hashVerificationCode(user.email, code, env);
  user.verifyCodeExpires = Date.now() + VERIFY_CODE_MS;
  user.verifyAttempts = 0;
  user.verifyLastSentAt = Date.now();
  return { token, code };
}
function clearVerification(user) {
  user.verifyTokenHash = null; user.verifyExpires = null;
  user.verifyCodeHash = null; user.verifyCodeExpires = null;
  user.verifyAttempts = 0; user.verifyLastSentAt = null;
}
async function sendVerificationEmail(env, email, token, code) {
  return sendEmail(env, email, 'Your SEV Radar verification code',
    `Your SEV Radar verification code is: ${code}\n\nEnter it on the registration page within 15 minutes.\n\nOr verify with this link: ${env.APP_URL || 'https://sev-radar.vercel.app'}/login?verify=${token}\n\nIf you did not sign up, ignore this email.`);
}
async function register(req, res, env, body) {
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!EMAIL_RE.test(email)) return send(res, 400, { error: 'invalid_email' });
  if (password.length < 10) return send(res, 400, { error: 'password_must_be_at_least_10_characters' });
  let verification;
  const out = await transact(db => {
    if (!rateCheck(db, 'register:' + clientIp(req), 10, 3600000)) return { status: 429, error: 'rate_limited' };
    if (Object.values(db.users).some(u => u.email === email)) return { status: 409, error: 'email_already_registered' };
    const { salt, hash } = A.hashPassword(password);
    const ref = M.sanitizeRef(body.ref);
    const referrer = ref ? Object.values(db.users).find(u => u.referralCode === ref) : null;
    const user = {
      id: A.newId('usr'), email, salt, passHash: hash,
      referredBy: referrer ? ref : null, source: M.sanitizeSource(body.source),
      referralCode: null, trialUsedAt: null, referralRewardedAt: null,
      role: roleFor(email, env),
      verified: false,
      createdAt: new Date().toISOString(), failedLogins: 0, lockedUntil: 0,
      telegram: null, disabled: false, permissions: null, preferences: S.defaultPreferences(), subscription: null,
      virtualAccount: Checkout.defaultVirtualAccount(),
    };
    verification = issueVerification(user, env);
    db.users[user.id] = user;
    M.ensureReferralCode(db, user);
    M.recordEvent(db, 'register', body.source);
    S.audit(db, email, 'register', user.id, null);
    return { status: 201, user };
  }, env);
  if (out.error) return send(res, out.status, { error: out.error });
  const mail = await sendVerificationEmail(env, email, verification.token, verification.code);
  return send(res, 201, {
    ok: true, user: S.publicUser(out.user, env),
    verification: mail.sent ? 'email_sent' : 'verification_pending',
    verificationRequired: true, verificationCodeExpiresInMinutes: 15,
    verificationNote: mail.sent ? 'Enter the 6-digit code sent to your email. It expires in 15 minutes.'
      : 'Email sending is not configured yet, so no verification code was sent. An admin can verify your account manually.',
    ...(isDevFile(env) ? { dev_verify_token: verification.token, dev_verify_code: verification.code } : {}),
  }, issueSession(res, out.user, env));
}

async function login(req, res, env, body) {
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const out = await transact(db => {
    if (!rateCheck(db, 'login:' + clientIp(req), 30, 900000)) return { status: 429, error: 'rate_limited' };
    const user = Object.values(db.users).find(u => u.email === email);
    if (!user) return { status: 401, error: 'invalid_credentials', __skipSave: false };
    if (user.disabled && user.role !== 'owner') return { status: 403, error: 'account_disabled' };
    if (user.lockedUntil && user.lockedUntil > Date.now()) return { status: 423, error: 'account_locked_try_later' };
    if (!A.verifyPassword(password, user.salt, user.passHash)) {
      user.failedLogins = (user.failedLogins || 0) + 1;
      if (user.failedLogins >= 8) { user.lockedUntil = Date.now() + 15 * 60000; user.failedLogins = 0; }
      return { status: 401, error: 'invalid_credentials' };
    }
    user.failedLogins = 0; user.lockedUntil = 0;
    const envRole = roleFor(email, env);
    if (envRole === 'owner') user.role = 'owner';
    else if (envRole === 'admin' && user.role === 'user') user.role = 'admin';
    return { status: 200, user };
  }, env);
  if (out.error) return send(res, out.status, { error: out.error });
  return send(res, 200, { ok: true, user: S.publicUser(out.user, env) }, issueSession(res, out.user, env));
}

async function verifyEmail(res, env, body) {
  const code = String(body.code || '').replace(/\D/g, '');
  if (code) {
    const email = String(body.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(email) || code.length !== 6) return send(res, 400, { error: 'enter_the_6_digit_code' });
    const out = await transact(db => {
      if (!rateCheck(db, 'verify-code:' + email, 20, 3600000)) return { status: 429, error: 'rate_limited' };
      const user = Object.values(db.users).find(u => u.email === email);
      if (!user) return { status: 400, error: 'invalid_or_expired_code' };
      if (user.verified) return { status: 200, alreadyVerified: true };
      if (!user.verifyCodeHash || !user.verifyCodeExpires || user.verifyCodeExpires < Date.now()) {
        return { status: 400, error: 'invalid_or_expired_code' };
      }
      if ((user.verifyAttempts || 0) >= 5) return { status: 429, error: 'too_many_code_attempts_request_a_new_code' };
      if (!A.verifyVerificationCode(email, code, user.verifyCodeHash, env)) {
        user.verifyAttempts = (user.verifyAttempts || 0) + 1;
        return { status: 400, error: 'invalid_or_expired_code', attemptsRemaining: Math.max(0, 5 - user.verifyAttempts) };
      }
      user.verified = true; clearVerification(user);
      S.audit(db, user.email, 'email_verified_code', user.id, null);
      return { status: 200 };
    }, env);
    return send(res, out.status, out.error ? { error: out.error, ...(out.attemptsRemaining !== undefined ? { attemptsRemaining: out.attemptsRemaining } : {}) } : { ok: true, verified: true, alreadyVerified: !!out.alreadyVerified });
  }
  const tokenHash = A.hashToken(String(body.token || ''));
  const out = await transact(db => {
    const user = Object.values(db.users).find(u => u.verifyTokenHash === tokenHash);
    if (!user || !user.verifyExpires || user.verifyExpires < Date.now()) return { status: 400, error: 'invalid_or_expired_token' };
    user.verified = true; clearVerification(user);
    S.audit(db, user.email, 'email_verified', user.id, null);
    return { status: 200 };
  }, env);
  return send(res, out.status, out.error ? { error: out.error } : { ok: true, verified: true });
}
async function resendVerification(res, env, me) {
  if (me.verified) return send(res, 200, { ok: true, verification: 'already_verified' });
  let verification;
  const out = await transact(db => {
    const u = db.users[me.id];
    if (!u) return { status: 404, error: 'user_not_found' };
    if (u.verifyLastSentAt && Date.now() - u.verifyLastSentAt < 60000 && !isDevFile(env)) {
      return { status: 429, error: 'wait_before_requesting_another_code', retryAfterSeconds: Math.ceil((60000 - (Date.now() - u.verifyLastSentAt)) / 1000) };
    }
    verification = issueVerification(u, env);
    return { status: 200 };
  }, env);
  if (out.error) return send(res, out.status, { error: out.error, retryAfterSeconds: out.retryAfterSeconds });
  const mail = await sendVerificationEmail(env, me.email, verification.token, verification.code);
  return send(res, 200, {
    ok: true, verification: mail.sent ? 'email_sent' : 'verification_pending',
    verificationRequired: true, verificationCodeExpiresInMinutes: 15,
    verificationNote: mail.sent ? 'Enter the new 6-digit code sent to your email. It expires in 15 minutes.' : 'Email sending is not configured yet — ask an admin to verify you manually.',
    ...(isDevFile(env) ? { dev_verify_token: verification.token, dev_verify_code: verification.code } : {}),
  });
}
async function resetRequest(req, res, env, body) {
  const email = String(body.email || '').trim().toLowerCase();
  const token = A.randomToken();
  let found = false;
  await transact(db => {
    if (!rateCheck(db, 'reset:' + clientIp(req), 10, 3600000)) return { ok: true };
    const user = Object.values(db.users).find(u => u.email === email);
    if (user) {
      found = true;
      user.resetTokenHash = A.hashToken(token); user.resetExpires = Date.now() + 3600000;
    }
    return { ok: true };
  }, env);
  let mail = { sent: false };
  if (found) mail = await sendEmail(env, email, 'Reset your SEV Radar password',
    `Reset your password: ${env.APP_URL || 'https://sev-radar.vercel.app'}/login?reset=${token}\nExpires in 1 hour.`);
  // Always generic to avoid account enumeration.
  return send(res, 200, {
    ok: true,
    note: mail.sent ? 'If that email is registered, a reset link was sent.'
      : 'If that email is registered, a reset was prepared. Email sending may not be configured yet — contact admin if nothing arrives.',
    ...(isDevFile(env) && found ? { dev_reset_token: token } : {}),
  });
}

async function resetPassword(res, env, body) {
  const password = String(body.password || '');
  if (password.length < 10) return send(res, 400, { error: 'password_must_be_at_least_10_characters' });
  const tokenHash = A.hashToken(String(body.token || ''));
  const out = await transact(db => {
    const user = Object.values(db.users).find(u => u.resetTokenHash === tokenHash);
    if (!user || !user.resetExpires || user.resetExpires < Date.now()) return { status: 400, error: 'invalid_or_expired_token' };
    const { salt, hash } = A.hashPassword(password);
    user.salt = salt; user.passHash = hash; user.resetTokenHash = null; user.resetExpires = null;
    user.failedLogins = 0; user.lockedUntil = 0;
    S.audit(db, user.email, 'password_reset', user.id, null);
    return { status: 200 };
  }, env);
  return send(res, out.status, out.error ? { error: out.error } : { ok: true });
}

// ---- Orders ----
async function startTrial(res, env, me) {
  if (me.role === 'owner') return send(res, 200, { ok: true, note: 'Owner already has lifetime Pro.', subscription: S.subscriptionView(me, env) });
  if (emailProvider(env) && !me.verified) {
    return send(res, 403, { error: 'verify_email_first', message: 'Verify your email first, then start the free trial. No card required.' });
  }
  const out = await transact(db => {
    const user = db.users[me.id];
    if (user.trialUsedAt) return { status: 409, error: 'trial_already_used' };
    if (S.subscriptionView(user, env).active) return { status: 409, error: 'subscription_already_active' };
    user.trialUsedAt = new Date().toISOString();
    S.applySubscriptionDays(user, 'radar', M.TRIAL_DAYS, 'trial');
    S.audit(db, me.email, 'trial_started', user.id, M.TRIAL_DAYS + 'd radar');
    M.recordEvent(db, 'trial_started', user.source);
    return { status: 200, user };
  }, env);
  if (out.error) return send(res, out.status, { error: out.error });
  return send(res, 200, { ok: true, trialDays: M.TRIAL_DAYS, subscription: S.subscriptionView(out.user, env),
    note: 'Radar trial active for ' + M.TRIAL_DAYS + ' days. No card, no auto-renew — it simply expires unless you buy.' });
}

async function createOrder(res, env, me, body) {
  const plan = findPlan(String(body.plan || ''), env);
  const billing = body.billing === 'quarterly' ? 'quarterly' : 'monthly';
  const currency = M.CURRENCIES.includes(body.currency) ? body.currency : 'NGN';
  if (!plan || plan.id === 'free') return send(res, 400, { error: 'choose_a_paid_plan' });
  const amount = plan.prices[billing][currency];
  const out = await transact(db => {
    // Dedupe: reuse a still-open identical order instead of stacking
    // duplicate references a buyer might pay twice.
    const open = Object.values(db.orders).find(o => o.userId === me.id && o.plan === plan.id &&
      o.billing === billing && o.currency === currency &&
      ['awaiting_payment', 'awaiting_payment_details'].includes(o.status) &&
      (!o.expiresAt || new Date(o.expiresAt).getTime() > Date.now()));
    if (open) return { order: open, instructions: S.paymentInstructions(currency, open.reference, env), reused: true };
    let reference = A.orderReference();
    while (Object.values(db.orders).some(o => o.reference === reference)) reference = A.orderReference();
    const instructions = S.paymentInstructions(currency, reference, env);
    const order = {
      id: A.newId('ord'), reference, userId: me.id, email: me.email,
      plan: plan.id, billing, currency, amount,
      status: instructions.ready ? 'awaiting_payment' : 'awaiting_payment_details',
      proof: null, createdAt: new Date().toISOString(), reviewNote: null, reviewedAt: null, reviewedBy: null,
      expiresAt: new Date(Date.now() + M.ORDER_PAY_WINDOW_HOURS * 3600000).toISOString(),
      source: M.sanitizeSource(body.source) || me.source || null,
    };
    db.orders[order.id] = order;
    S.audit(db, me.email, 'order_created', order.id, reference + ' ' + plan.id + ' ' + currency + ' ' + amount);
    M.recordEvent(db, 'order_created', order.source);
    return { order, instructions };
  }, env);
  return send(res, out.reused ? 200 : 201, { ok: true, reused: !!out.reused, order: S.publicOrder(out.order),
    checkoutPath: '/checkout/' + out.order.id, paymentInstructions: out.instructions,
    next: (out.reused ? 'You already have this exact order open — pay that reference, do not pay twice. ' : '') +
      'Complete payment on your SEV Radar checkout page within ' + M.ORDER_PAY_WINDOW_HOURS + 'h. Selar payments activate after matching/admin confirmation; manual transfers activate after admin statement review. No auto-renew: renewals stack onto remaining time.' });
}

/**
 * Single activation path for every verified payment (admin manual verify
 * and Squad gateway alike): stacking renewal + one-time referral reward.
 * Idempotent — an already-verified order is never credited twice, so
 * webhook retries and callback+webhook races are safe.
 * Must be called inside transact().
 */
function activateVerifiedOrder(db, order, env, actor, sourceLabel, ip) {
  if (order.status === 'verified') return { alreadyVerified: true, user: db.users[order.userId] || null };
  const user = db.users[order.userId];
  order.status = 'verified';
  order.reviewedAt = new Date().toISOString();
  order.activatedAt = order.reviewedAt;
  order.reviewedBy = actor;
  order.paymentMethod = sourceLabel === 'squad_payment' ? 'squad' : sourceLabel === 'selar_payment' ? 'selar' : 'manual';
  if (user && user.role !== 'owner') S.applySubscription(user, order.plan, order.billing, sourceLabel + ':' + order.reference);
  M.recordEvent(db, 'order_verified', order.source);
  // Referral reward, once, on the referred user's first verified payment.
  if (user && user.referredBy && !user.referralRewardedAt) {
    const referrer = Object.values(db.users).find(u => u.referralCode === user.referredBy && u.id !== user.id);
    if (referrer) {
      user.referralRewardedAt = new Date().toISOString();
      if (user.role !== 'owner') S.applySubscriptionDays(user, order.plan, M.REFERRAL_REWARD_DAYS, 'referral_bonus');
      if (referrer.role !== 'owner') {
        const refView = S.subscriptionView(referrer, env);
        S.applySubscriptionDays(referrer, refView.active ? refView.plan : 'radar', M.REFERRAL_REWARD_DAYS, 'referral_reward');
      }
      S.audit(db, actor, 'referral_rewarded', user.id, user.referredBy + ' +' + M.REFERRAL_REWARD_DAYS + 'd both', { ip });
    }
  }
  // Receipt snapshot frozen at activation (stacking expiry at this moment).
  order.receipt = Checkout.buildReceipt(order, user, env);
  S.audit(db, actor, 'order_verified', order.id, order.reference, { before: 'awaiting_payment', after: 'verified', ip });
  return { alreadyVerified: false, user: user || null, receipt: order.receipt };
}

// ---- Branded checkout + receipts ----
function getCheckout(res, env, me, orderId, db0) {
  const order = db0.orders[orderId];
  if (!order || order.userId !== me.id) return send(res, 404, { error: 'order_not_found' });
  const view = Checkout.checkoutView({
    order, user: me, env,
    instructions: S.paymentInstructions(order.currency, order.reference, env),
    squadConfigured: Squad.isConfigured(env),
    squadMode: Squad.squadConfig(env).mode,
  });
  return send(res, 200, { ok: true, order: S.publicOrder(order), checkout: view,
    subscription: S.subscriptionView(me, env) });
}
function getReceipt(res, env, me, orderId, db0) {
  const order = db0.orders[orderId];
  if (!order || order.userId !== me.id) return send(res, 404, { error: 'order_not_found' });
  const receipt = Checkout.buildReceipt(order, me, env);
  if (!receipt) {
    return send(res, 409, { error: 'receipt_not_available',
      checkoutState: Checkout.checkoutState(order),
      message: 'Receipt is issued after verified activation. This order is ' +
        Checkout.STATE_LABELS[Checkout.checkoutState(order)].toLowerCase() + '.' });
  }
  return send(res, 200, { ok: true, receipt, order: S.publicOrder(order) });
}
/**
 * Email the receipt via the existing provider setup (Resend first).
 * Fail-soft: no provider / provider error never blocks activation;
 * the in-app receipt at /checkout/:id remains the source of truth.
 * Marks order.receiptEmailSentAt on success so retries are visible.
 */
async function sendReceiptEmail(env, order, user) {
  try {
    const receipt = Checkout.buildReceipt(order, user, env);
    if (!receipt || !receipt.buyerEmail) return { sent: false, reason: 'no_receipt_or_email' };
    const mail = Checkout.receiptEmail(receipt, env.APP_URL);
    const out = await sendEmail(env, receipt.buyerEmail, mail.subject, mail.text);
    if (out.sent) {
      await transact(db => {
        const o = db.orders[order.id];
        if (o) o.receiptEmailSentAt = new Date().toISOString();
        return { ok: true };
      }, env).catch(() => {});
    }
    return out;
  } catch {
    return { sent: false, reason: 'receipt_email_failed' };
  }
}
async function resendReceipt(res, env, me, orderId) {
  const peek = await readDb(env);
  const order = peek.orders[orderId];
  if (!order || order.userId !== me.id) return send(res, 404, { error: 'order_not_found' });
  if (!Checkout.buildReceipt(order, me, env)) {
    return send(res, 409, { error: 'receipt_not_available', checkoutState: Checkout.checkoutState(order) });
  }
  const out = await sendReceiptEmail(env, order, me);
  return send(res, 200, { ok: true, receiptEmail: out,
    note: out.sent ? 'Receipt emailed to ' + me.email + '.'
      : 'Email is not configured or the provider rejected the send — your receipt above remains valid.' });
}

// ---- Squad NGN checkout (additional option; manual/Grey stays fallback) ----
async function squadCheckout(res, env, me, orderId) {
  if (!Squad.isConfigured(env)) {
    return send(res, 503, { error: 'setup_required', missing: ['SQUAD_SECRET_KEY'],
      message: 'Squad checkout is not configured yet. Use bank transfer + proof submission for this order — do not pay anywhere else.' });
  }
  // Reserve a unique reference on the order first (or reuse the open one
  // so a double-click never creates two payable references).
  const prep = await transact(db => {
    const order = db.orders[orderId];
    if (!order || order.userId !== me.id) return { status: 404, error: 'order_not_found' };
    if (order.currency !== 'NGN') return { status: 400, error: 'squad_ngn_only' };
    if (order.status === 'verified') return { status: 409, error: 'already_verified' };
    if (!['awaiting_payment', 'awaiting_payment_details'].includes(order.status)) {
      return { status: 409, error: 'order_not_open_for_checkout', orderStatus: order.status };
    }
    if (order.squad && order.squad.checkoutUrl && order.squad.status === 'initiated') {
      return { status: 200, order, reused: true };
    }
    let reference = Squad.makeReference(order);
    while (Object.values(db.orders).some(o => o.squad && o.squad.reference === reference)) {
      reference = Squad.makeReference(order);
    }
    order.squad = { reference, amountKobo: Squad.amountKobo(order.plan, order.billing, env),
      status: 'initiating', checkoutUrl: null, mode: Squad.squadConfig(env).mode,
      createdAt: new Date().toISOString() };
    S.audit(db, me.email, 'squad_checkout_started', order.id, reference);
    return { status: 200, order, reused: false };
  }, env);
  if (prep.error) return send(res, prep.status, { error: prep.error, orderStatus: prep.orderStatus || undefined });
  if (prep.reused) {
    return send(res, 200, { ok: true, reused: true, checkoutUrl: prep.order.squad.checkoutUrl,
      reference: prep.order.squad.reference, order: S.publicOrder(prep.order),
      note: 'Existing Squad checkout for this order — complete that payment, do not pay twice. Education only; access buys tools/alerts, never guaranteed returns.' });
  }
  const order = prep.order;
  const appUrl = (env.APP_URL || 'https://sev-radar.vercel.app').replace(/\/+$/, '');
  try {
    const init = await Squad.initiateCheckout({
      env, order, email: me.email, reference: order.squad.reference,
      callbackUrl: appUrl + '/checkout/' + order.id + '?squad_ref=' + encodeURIComponent(order.squad.reference),
    });
    const saved = await transact(db => {
      const o = db.orders[order.id];
      if (o && o.squad && o.squad.reference === init.reference) {
        o.squad.status = 'initiated'; o.squad.checkoutUrl = init.checkoutUrl;
      }
      return o;
    }, env);
    return send(res, 201, { ok: true, checkoutUrl: init.checkoutUrl, reference: init.reference,
      amountKobo: init.amountKobo, order: S.publicOrder(saved || order),
      note: 'Redirecting to Squad hosted checkout. Access activates only after server-side verification. Education only; no profit promises. Manual bank transfer + proof remains available on this order as fallback.' });
  } catch (e) {
    await transact(db => {
      const o = db.orders[order.id];
      if (o && o.squad && o.squad.reference === order.squad.reference) {
        o.squad.status = 'initiate_failed'; o.squad.error = e.code || 'squad_error';
      }
      return { ok: true };
    }, env).catch(() => {});
    return send(res, 502, { error: 'squad_checkout_failed',
      message: 'Squad checkout could not be started. Your order is still open — use bank transfer + proof submission, or retry Squad.' });
  }
}

/**
 * Verify a Squad reference server-side and activate if genuinely paid.
 * Shared by the dashboard callback and the webhook. Idempotent.
 */
async function squadVerifyAndActivate(env, reference, actor) {
  const peek = await readDb(env);
  const order = Object.values(peek.orders).find(o => o.squad && o.squad.reference === reference);
  if (!order) return { status: 404, error: 'squad_reference_not_found' };
  if (order.status === 'verified') return { status: 200, alreadyVerified: true, order };
  const v = await Squad.verifyTransaction({ env, reference });
  const expectedKobo = Math.round(order.amount * 100);
  if (!v.ok) return { status: 200, paid: false, squadStatus: v.status, order };
  if (v.amountKobo !== expectedKobo || (v.currency && v.currency !== 'NGN')) {
    await transact(db => {
      const o = db.orders[order.id];
      if (o && o.squad) { o.squad.status = 'verification_mismatch'; o.squad.verifiedAmountKobo = v.amountKobo; }
      S.audit(db, actor, 'squad_verification_mismatch', order.id,
        reference + ' expected ' + expectedKobo + ' got ' + v.amountKobo);
      return { ok: true };
    }, env);
    return { status: 409, error: 'squad_amount_mismatch', order };
  }
  const out = await transact(db => {
    const o = db.orders[order.id];
    if (!o) return { status: 404, error: 'order_not_found' };
    if (o.squad) { o.squad.status = 'paid'; o.squad.paidAt = new Date().toISOString(); o.squad.channel = Checkout.normalizeChannel(v.channel); }
    const act = activateVerifiedOrder(db, o, env, actor, 'squad_payment');
    return { status: 200, paid: true, alreadyVerified: act.alreadyVerified, order: o, user: act.user, receipt: act.receipt || null };
  }, env);
  if (out.paid && !out.alreadyVerified && out.receipt) {
    out.receiptEmail = await sendReceiptEmail(env, out.order, out.user);
  }
  return out;
}

async function squadVerify(res, env, me, body) {
  if (!Squad.isConfigured(env)) {
    return send(res, 503, { error: 'setup_required', missing: ['SQUAD_SECRET_KEY'] });
  }
  const reference = String(body.reference || '').trim();
  if (!reference) return send(res, 400, { error: 'reference_required' });
  const peek = await readDb(env);
  const order = Object.values(peek.orders).find(o => o.squad && o.squad.reference === reference);
  if (!order || order.userId !== me.id) return send(res, 404, { error: 'squad_reference_not_found' });
  try {
    const out = await squadVerifyAndActivate(env, reference, me.email);
    if (out.error) return send(res, out.status, { error: out.error });
    return send(res, 200, { ok: true, paid: !!out.paid || !!out.alreadyVerified,
      alreadyVerified: !!out.alreadyVerified, squadStatus: out.squadStatus || null,
      order: S.publicOrder(out.order),
      subscription: S.subscriptionView(dbUserOrMe(out, me), env),
      note: out.paid || out.alreadyVerified
        ? 'Payment verified server-side. Renewals stack onto remaining time; no auto-renew.'
        : 'Squad has not confirmed this payment yet. If you just paid, wait a moment and check again — do not pay twice.' });
  } catch (e) {
    return send(res, 502, { error: 'squad_verify_failed',
      message: 'Could not reach Squad to verify. Do not pay again; check back shortly.' });
  }
}
function dbUserOrMe(out, me) { return out.user || me; }

async function squadWebhook(req, res, env, body) {
  const cfg = Squad.squadConfig(env);
  if (!cfg.secretKey) return send(res, 503, { error: 'setup_required', missing: ['SQUAD_SECRET_KEY'] });
  const signature = req.headers['x-squad-encrypted-body'];
  if (!Squad.verifyWebhookSignature(req.rawBody || '', signature, cfg.webhookSecret)) {
    return send(res, 401, { error: 'bad_webhook_signature' });
  }
  const { event, reference } = Squad.parseWebhook(body);
  if (event !== 'charge_successful' || !reference) {
    return send(res, 200, { ok: true, ignored: true, event: event || null });
  }
  try {
    // Never trust the webhook amount: re-verify with Squad before value.
    const out = await squadVerifyAndActivate(env, reference, 'squad-webhook');
    if (out.error === 'squad_reference_not_found') return send(res, 200, { ok: true, ignored: true });
    if (out.error === 'squad_amount_mismatch') return send(res, 200, { ok: true, mismatch: true });
    return send(res, 200, { ok: true, paid: !!out.paid, alreadyVerified: !!out.alreadyVerified });
  } catch (e) {
    // Transient verify failure: 502 so Squad retries the webhook.
    return send(res, 502, { error: 'squad_verify_failed' });
  }
}

/**
 * Selar custom-webhook receiver. Selar publishes no payload/signature
 * spec or verify API, so: fail-closed without SELAR_WEBHOOK_SECRET,
 * shared-secret authenticated, defensive parsing, and auto-activation
 * only when SELAR_WEBHOOK_AUTO_ACTIVATE=true and the event matches
 * exactly one open NGN order (email + amount, + plan/billing when the
 * product is identifiable). Otherwise it files a labelled proof for
 * admin confirmation. Idempotent by Selar order ID.
 */
async function selarWebhook(req, res, env, body) {
  if (!Selar.webhookConfigured(env)) {
    return send(res, 503, { error: 'setup_required', missing: ['SELAR_WEBHOOK_SECRET'] });
  }
  if (!Selar.verifyWebhook(req, env)) return send(res, 401, { error: 'bad_webhook_secret' });
  const ev = Selar.parseEvent(body);
  if (!Selar.isSaleEvent(ev)) return send(res, 200, { ok: true, ignored: true, event: ev.event || null });
  const planKey = Selar.identifyPlan(ev, env);
  const out = await transact(db => {
    const orders = Object.values(db.orders);
    if (ev.selarOrderId) {
      const dup = orders.find(o => o.selar && o.selar.orderId === ev.selarOrderId);
      if (dup) return { status: 200, duplicate: true, alreadyVerified: dup.status === 'verified', order: dup };
    }
    const open = orders.filter(o => o.currency === 'NGN' &&
      ['awaiting_payment', 'awaiting_payment_details', 'proof_submitted'].includes(o.status) &&
      o.email && o.email.toLowerCase() === ev.email);
    const amountMatches = o => ev.amount !== null &&
      (Math.abs(ev.amount - o.amount) < 0.01 || Math.abs(ev.amount / 100 - o.amount) < 0.01);
    let candidates = open.filter(amountMatches);
    if (planKey) candidates = candidates.filter(o => (o.plan + ':' + o.billing) === planKey);
    if (!candidates.length) {
      S.audit(db, 'selar-webhook', 'selar_webhook_unmatched', null,
        (ev.selarOrderId || 'no-id') + ' ' + (ev.email || 'no-email'));
      return { status: 200, ignored: true, unmatched: true };
    }
    const order = candidates[0];
    order.selar = { ...(order.selar || {}), orderId: ev.selarOrderId,
      productName: ev.productName || null, webhookAt: new Date().toISOString(),
      status: candidates.length === 1 && Selar.autoActivate(env) ? 'paid' : 'proof_submitted' };
    if (candidates.length === 1 && Selar.autoActivate(env) && ev.currency === 'NGN') {
      const act = activateVerifiedOrder(db, order, env, 'selar-webhook', 'selar_payment');
      return { status: 200, paid: true, alreadyVerified: act.alreadyVerified, order, user: act.user, receipt: act.receipt || null };
    }
    order.proof = { method: 'selar_webhook', sender_name: ev.email,
      amount_paid: ev.amount, transfer_reference: ev.selarOrderId || '',
      paid_at: null, note: 'Selar webhook — admin confirm against Selar sale' +
        (candidates.length > 1 ? ' (ambiguous: ' + candidates.length + ' open orders match)' : ''),
      submittedAt: new Date().toISOString() };
    order.status = 'proof_submitted';
    S.audit(db, 'selar-webhook', 'selar_webhook_pending_confirm', order.id, ev.selarOrderId || '');
    return { status: 200, pendingAdminConfirm: true, order };
  }, env);
  if (out.paid && !out.alreadyVerified && out.receipt) {
    out.receiptEmail = await sendReceiptEmail(env, out.order, out.user);
  }
  return send(res, 200, { ok: true, paid: !!out.paid, duplicate: !!out.duplicate,
    alreadyVerified: !!out.alreadyVerified, pendingAdminConfirm: !!out.pendingAdminConfirm,
    ignored: !!out.ignored, unmatched: !!out.unmatched });
}

async function submitProof(res, env, me, orderId, body) {
  // Deliberately NO BVN, NO card details — reject if someone sends them.
  if (body.bvn || body.cardNumber || body.card_number) {
    return send(res, 400, { error: 'never_send_bvn_or_card_details' });
  }
  const sender = String(body.sender_name || '').trim();
  const amountPaid = Number(body.amount_paid);
  const transferRef = String(body.transfer_reference || '').trim();
  const paidAt = String(body.paid_at || '').trim();
  if (!sender || sender.length > 120) return send(res, 400, { error: 'sender_name_required' });
  if (!Number.isFinite(amountPaid) || amountPaid <= 0) return send(res, 400, { error: 'amount_paid_invalid' });
  if (!transferRef || transferRef.length > 120) return send(res, 400, { error: 'transfer_reference_required' });
  if (paidAt && isNaN(Date.parse(paidAt))) return send(res, 400, { error: 'paid_at_invalid' });
  const out = await transact(db => {
    const order = db.orders[orderId];
    if (!order || order.userId !== me.id) return { status: 404, error: 'order_not_found' };
    if (['verified', 'rejected'].includes(order.status)) return { status: 409, error: 'order_already_' + order.status };
    const proofMethod = body.payment_method === 'selar' ? 'selar' : 'manual';
    order.proof = {
      method: proofMethod,
      sender_name: sender, amount_paid: amountPaid, transfer_reference: transferRef,
      paid_at: paidAt || null, note: String(body.note || '').slice(0, 500),
      submittedAt: new Date().toISOString(),
    };
    if (proofMethod === 'selar') {
      order.selar = { ...(order.selar || {}), status: 'proof_submitted',
        orderId: transferRef, submittedAt: order.proof.submittedAt };
    }
    order.status = 'proof_submitted';
    S.audit(db, me.email, 'proof_submitted', order.id, order.reference);
    M.recordEvent(db, 'proof_submitted', order.source);
    return { status: 200, order };
  }, env);
  if (out.error) return send(res, out.status, { error: out.error });
  // Notify admins (only if an email provider is configured; never blocks proof).
  for (const to of [...new Set([...ownerEmails(env), ...adminEmails(env)])]) {
    sendEmail(env, to, 'SEV Radar: proof submitted ' + out.order.reference,
      'Order ' + out.order.reference + ' (' + out.order.plan + ' ' + out.order.billing + ', ' +
      out.order.currency + ' ' + out.order.amount + ') has proof submitted by ' + me.email +
      '. Verify against the actual statement in /admin before activating.').catch(() => {});
  }
  return send(res, 200, { ok: true, order: S.publicOrder(out.order),
    note: out.order.proof && out.order.proof.method === 'selar'
      ? 'Selar order ID received. Admin matches it against the Selar sale before activating — no instant fake activation.'
      : 'Proof received. Admin verifies against the bank/Grey statement before activating — no instant fake activation.' });
}

// ---- Telegram ----
async function telegramInvite(res, env, me) {
  const sub = S.subscriptionView(me, env);
  if (!sub.active) return send(res, 403, { error: 'active_subscription_required', subscription: sub });
  const missing = [];
  if (!env.TELEGRAM_BOT_TOKEN) missing.push('TELEGRAM_BOT_TOKEN');
  if (!env.SEV_PRIVATE_CHAT_ID) missing.push('SEV_PRIVATE_CHAT_ID');
  if (missing.length) {
    return send(res, 503, { error: 'setup_required', missing,
      message: 'Private Telegram group is not wired up yet (bot token / private chat id missing). Your subscription is recorded; admin will add you manually meanwhile.' });
  }
  if (!me.telegram) return send(res, 400, { error: 'link_telegram_first' });
  const r = await telegramApi(env, 'createChatInviteLink', {
    chat_id: env.SEV_PRIVATE_CHAT_ID, member_limit: 1,
    expire_date: Math.floor(Date.now() / 1000) + 3600,
    name: 'sev-' + me.id.slice(0, 12),
  });
  if (!r.ok) return send(res, 502, { error: 'telegram_invite_failed', detail: r.description || null });
  return send(res, 200, { ok: true, inviteLink: r.result.invite_link, expiresInMinutes: 60,
    note: 'Single-use link. Do not share it — it only works once.' });
}

async function telegramWebhook(req, res, env, body) {
  if (!env.TELEGRAM_WEBHOOK_SECRET) {
    return send(res, 503, { error: 'setup_required', missing: ['TELEGRAM_WEBHOOK_SECRET'] });
  }
  if (req.headers['x-telegram-bot-api-secret-token'] !== env.TELEGRAM_WEBHOOK_SECRET) {
    return send(res, 401, { error: 'bad_webhook_secret' });
  }
  const msg = body.message || body.edited_message;
  if (!msg || !msg.text || !msg.from) return send(res, 200, { ok: true, ignored: true });
  // Accept /link CODE, /link@BotName CODE, lower case, and codes typed
  // with/without the hyphen or with spaces.
  const m = msg.text.trim().match(/^\/(?:start|link)(?:@[A-Za-z0-9_]+)?\s+([A-Za-z0-9][A-Za-z0-9 -]{5,23})$/);
  const reply = async text => {
    if (env.TELEGRAM_BOT_TOKEN) {
      await telegramApi(env, 'sendMessage', { chat_id: msg.chat.id, text }).catch(() => {});
    }
  };
  if (!m) {
    if (/^\/(start|link)\b/.test(msg.text)) await reply('Send /link CODE with the code from your SEV Radar dashboard to link this Telegram account.');
    return send(res, 200, { ok: true, ignored: true });
  }
  const codeHash = A.hashToken(m[1].toUpperCase().replace(/[^A-Z0-9]/g, ''));
  // A code generated seconds ago must be findable. Consistent Blob reads
  // (cache=0) should guarantee that; still, if it is not visible yet, wait
  // briefly and re-read instead of instantly declaring it invalid.
  for (let attempt = 0; attempt < 4; attempt++) {
    const peek = await readDb(env);
    if (peek.linkCodes && peek.linkCodes[codeHash]) break;
    if (attempt < 3) await new Promise(r => setTimeout(r, 800 * (attempt + 1)));
  }
  const out = await transact(db => {
    const rec = db.linkCodes && db.linkCodes[codeHash];
    // __skipSave: a failed attempt must not rewrite the whole DB document
    // (a stale rewrite could erase a code saved moments earlier).
    if (!rec || rec.used || rec.expiresAt < Date.now()) return { ok: false, __skipSave: true };
    const user = db.users[rec.userId];
    if (!user) return { ok: false, __skipSave: true };
    // One Telegram account per SEV account, and vice versa.
    const clash = Object.values(db.users).find(u => u.id !== user.id && u.telegram && u.telegram.id === msg.from.id);
    if (clash) return { ok: false, clash: true, __skipSave: true };
    rec.used = true;
    user.telegram = { id: msg.from.id, username: msg.from.username || null, linkedAt: new Date().toISOString() };
    S.audit(db, user.email, 'telegram_linked', user.id, msg.from.username || String(msg.from.id));
    return { ok: true, email: user.email };
  }, env);
  await reply(out.ok
    ? '✅ Telegram linked to your SEV Radar account. If your subscription is active, grab your private-group invite from the dashboard.'
    : out.clash
      ? '❌ This Telegram account is already linked to a different SEV Radar account. Log in with that account, or ask admin to unlink it first.'
      : '❌ That code is invalid, expired, or already used. Generate a fresh one on your dashboard and send it within 15 minutes.');
  return send(res, 200, { ok: true, linked: out.ok });
}

async function cronExpire(req, res, env) {
  if (!env.CRON_SECRET) return send(res, 503, { error: 'setup_required', missing: ['CRON_SECRET'] });
  const auth = req.headers.authorization || '';
  if (req.headers['x-cron-secret'] !== env.CRON_SECRET && auth !== 'Bearer ' + env.CRON_SECRET) {
    return send(res, 401, { error: 'bad_cron_secret' });
  }
  const now = Date.now();
  let ordersExpired = 0;
  const reminders = [];
  const expired = await transact(db => {
    for (const o of Object.values(db.orders)) {
      if (['awaiting_payment', 'awaiting_payment_details'].includes(o.status) &&
          o.expiresAt && new Date(o.expiresAt).getTime() < now) {
        o.status = 'expired'; ordersExpired += 1;
        S.audit(db, 'cron', 'order_expired_unpaid', o.id, o.reference);
      }
    }
    for (const user of Object.values(db.users)) {
      if (user.role === 'owner' || !user.subscription || !user.subscription.expiresAt) continue;
      const exp = new Date(user.subscription.expiresAt).getTime();
      if (exp > now && exp - now <= 3 * 86400000 && user.subscription.reminderForExpiry !== user.subscription.expiresAt) {
        user.subscription.reminderForExpiry = user.subscription.expiresAt;
        reminders.push({ email: user.email, plan: user.subscription.plan,
          billing: user.subscription.billing || 'monthly', expiresAt: user.subscription.expiresAt });
      }
    }
    const list = [];
    for (const user of Object.values(db.users)) {
      if (user.role === 'owner') continue; // lifetime, never expires
      const view = S.subscriptionView(user, env, now);
      if (user.subscription && view.status === 'expired' && !user.subscription.expiredMarkedAt) {
        user.subscription.expiredMarkedAt = new Date(now).toISOString();
        S.audit(db, 'cron', 'subscription_expired', user.id, view.plan);
        list.push({ id: user.id, email: user.email, telegramId: user.telegram && user.telegram.id });
      }
    }
    return list;
  }, env);
  let removed = 0; const failures = [];
  if (env.TELEGRAM_BOT_TOKEN && env.SEV_PRIVATE_CHAT_ID) {
    for (const u of expired) {
      if (!u.telegramId) continue;
      const ban = await telegramApi(env, 'banChatMember', { chat_id: env.SEV_PRIVATE_CHAT_ID, user_id: u.telegramId });
      // Unban immediately so a future renewal can rejoin via a fresh invite.
      await telegramApi(env, 'unbanChatMember', { chat_id: env.SEV_PRIVATE_CHAT_ID, user_id: u.telegramId, only_if_banned: true });
      if (ban.ok) removed += 1; else failures.push(u.email);
    }
  }
  let remindersSent = 0;
  for (const r of reminders) {
    const mail = await sendEmail(env, r.email, 'Your SEV Radar ' + r.plan + ' access expires soon',
      'Your SEV Radar ' + r.plan + ' access expires on ' + new Date(r.expiresAt).toUTCString() +
      '. There is no auto-renew and no card on file. Renew at SEV Radar checkout: ' +
      (env.APP_URL || 'https://sev-radar.vercel.app') + '/checkout?plan=' + r.plan +
      '&billing=' + (r.billing || 'monthly') + '&currency=NGN — renewals stack onto your remaining time.');
    if (mail.sent) remindersSent += 1;
  }
  return send(res, 200, { ok: true, expired: expired.length, ordersExpired, renewalReminders: reminders.length, remindersSent, removedFromPrivateChat: removed, failures,
    telegramConfigured: !!(env.TELEGRAM_BOT_TOKEN && env.SEV_PRIVATE_CHAT_ID) });
}

// ---- Activation codes ----
function activationCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const part = () => { let s = ''; for (const b of require('crypto').randomBytes(4)) s += alphabet[b % alphabet.length]; return s; };
  return `SEV-${part()}-${part()}-${part()}`;
}
function codeStatus(rec, now = Date.now()) {
  if (rec.revoked) return 'revoked';
  if (rec.expiresAt && new Date(rec.expiresAt).getTime() < now && rec.uses < rec.maxUses) return 'expired';
  if (rec.uses >= rec.maxUses) return 'redeemed';
  return 'unused';
}
function publicCode(rec) {
  return { id: rec.id, plan: rec.plan, days: rec.days, maxUses: rec.maxUses, uses: rec.uses,
    status: codeStatus(rec), expiresAt: rec.expiresAt, createdAt: rec.createdAt, createdBy: rec.createdBy,
    redeemedBy: rec.redeemedBy || [] };
}

async function redeemCode(res, env, me, body) {
  const raw = String(body.code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!/^SEV-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(raw)) return send(res, 400, { error: 'invalid_code_format' });
  if (me.role === 'owner') return send(res, 200, { ok: true, note: 'Owner account already has lifetime Pro — code not consumed.', subscription: S.subscriptionView(me, env) });
  const hash = A.hashToken(raw);
  const out = await transact(db => {
    if (!rateCheck(db, 'redeem:' + me.id, 10, 3600000)) return { status: 429, error: 'rate_limited' };
    db.codes = db.codes || {};
    const rec = db.codes[hash];
    if (!rec) return { status: 404, error: 'code_not_found' };
    // Constant-time confirmation of the stored hash (lookup itself is by hash).
    const crypto = require('crypto');
    const a = Buffer.from(rec.hash || hash), b = Buffer.from(hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { status: 404, error: 'code_not_found' };
    const status = codeStatus(rec);
    if (status === 'revoked') return { status: 410, error: 'code_revoked' };
    if (status === 'expired') return { status: 410, error: 'code_expired' };
    if (status === 'redeemed') return { status: 409, error: 'code_already_redeemed' };
    const user = db.users[me.id];
    rec.uses += 1;
    rec.redeemedBy = rec.redeemedBy || [];
    rec.redeemedBy.push({ userId: me.id, email: me.email, at: new Date().toISOString() });
    S.applySubscriptionDays(user, rec.plan, rec.days, 'activation_code');
    S.audit(db, me.email, 'code_redeemed', rec.id, rec.plan + ' ' + rec.days + 'd');
    return { status: 200, user, plan: rec.plan, days: rec.days };
  }, env);
  if (out.error) return send(res, out.status, { error: out.error });
  return send(res, 200, { ok: true, plan: out.plan, daysAdded: out.days, subscription: S.subscriptionView(out.user, env) });
}

// ---- Admin ----
async function admin(req, res, env, me, p, method, body, db0) {
  const ip = clientIp(req);
  const permFor = () => {
    if (p === '/api/admin/overview' || p === '/api/admin/audit') return 'stats';
    if (p.startsWith('/api/admin/orders')) return 'payments';
    if (p.startsWith('/api/admin/codes')) return 'codes';
    if (p.startsWith('/api/admin/telegram')) return 'telegram';
    if (p.startsWith('/api/admin/users')) return 'users';
    return null;
  };
  const needed = permFor();
  if (needed && !S.hasPermission(me, needed)) {
    return send(res, 403, { error: 'missing_permission', permission: needed });
  }
  const url = new URL(req.url, 'http://localhost');
  if (p === '/api/admin/overview' && method === 'GET') {
    return send(res, 200, M.revenueSummary(db0, env));
  }
  if (p === '/api/admin/orders' && method === 'GET') {
    const orders = Object.values(db0.orders).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(o => Object.assign(S.publicOrder(o), { email: o.email }));
    return send(res, 200, { orders });
  }
  const review = p.match(/^\/api\/admin\/orders\/([^/]+)\/(verify|reject)$/);
  if (review && method === 'POST') {
    const [, orderId, action] = review;
    const out = await transact(db => {
      const order = db.orders[orderId];
      if (!order) return { status: 404, error: 'order_not_found' };
      if (order.status === 'verified') return { status: 409, error: 'already_verified' };
      const user = db.users[order.userId];
      order.reviewNote = String(body.note || '').slice(0, 500) || null;
      order.reviewedAt = new Date().toISOString();
      order.reviewedBy = me.email;
      if (action === 'disable') {
        if (user.role === 'owner') return { status: 403, error: 'owner_cannot_be_disabled' };
        if (user.id === me.id) return { status: 400, error: 'cannot_disable_self' };
        const before = !!user.disabled;
        user.disabled = body.disabled === true;
        S.audit(db, me.email, user.disabled ? 'user_disabled' : 'user_enabled', user.id, user.email, { before, after: user.disabled, ip });
      } else if (action === 'permissions') {
        if (me.role !== 'owner') return { status: 403, error: 'only_owner_manages_permissions' };
        if (user.role !== 'admin') return { status: 400, error: 'permissions_apply_to_admins' };
        if (!Array.isArray(body.permissions) || body.permissions.some(x => !S.PERMISSIONS.includes(x))) {
          return { status: 400, error: 'invalid_permissions', allowed: S.PERMISSIONS };
        }
        const before = S.userPermissions(user);
        user.permissions = [...new Set(body.permissions)];
        S.audit(db, me.email, 'permissions_change', user.id, user.email, { before, after: user.permissions, ip });
      } else if (action === 'verify') {
        activateVerifiedOrder(db, order, env, me.email,
          (order.proof && String(order.proof.method || '').startsWith('selar')) || order.selar ? 'selar_payment' : 'manual_payment', ip);
      } else {
        order.status = 'rejected';
        S.audit(db, me.email, 'order_rejected', order.id, order.reference, { after: 'rejected', ip });
      }
      return { status: 200, order, user };
    }, env);
    if (out.error) return send(res, out.status, { error: out.error });
    let receiptEmail = null;
    if (action === 'verify' && out.order.status === 'verified') {
      receiptEmail = await sendReceiptEmail(env, out.order, out.user);
    }
    return send(res, 200, { ok: true, order: S.publicOrder(out.order), receiptEmail,
      subscription: out.user ? S.subscriptionView(out.user, env) : null });
  }
  if (p === '/api/admin/users' && method === 'GET') {
    return send(res, 200, { users: Object.values(db0.users).map(u => S.publicUser(u, env)) });
  }
  const userAction = p.match(/^\/api\/admin\/users\/([^/]+)\/(verify|role|subscription|disable|permissions)$/);
  if (userAction && method === 'POST') {
    const [, userId, action] = userAction;
    const out = await transact(db => {
      const user = db.users[userId];
      if (!user) return { status: 404, error: 'user_not_found' };
      if (action === 'disable') {
        if (user.role === 'owner') return { status: 403, error: 'owner_cannot_be_disabled' };
        if (user.id === me.id) return { status: 400, error: 'cannot_disable_self' };
        const before = !!user.disabled;
        user.disabled = body.disabled === true;
        S.audit(db, me.email, user.disabled ? 'user_disabled' : 'user_enabled', user.id, user.email, { before, after: user.disabled, ip });
      } else if (action === 'permissions') {
        if (me.role !== 'owner') return { status: 403, error: 'only_owner_manages_permissions' };
        if (user.role !== 'admin') return { status: 400, error: 'permissions_apply_to_admins' };
        if (!Array.isArray(body.permissions) || body.permissions.some(x => !S.PERMISSIONS.includes(x))) {
          return { status: 400, error: 'invalid_permissions', allowed: S.PERMISSIONS };
        }
        const before = S.userPermissions(user);
        user.permissions = [...new Set(body.permissions)];
        S.audit(db, me.email, 'permissions_change', user.id, user.email, { before, after: user.permissions, ip });
      } else if (action === 'verify') {
        user.verified = true; clearVerification(user);
        S.audit(db, me.email, 'admin_verify_user', user.id, user.email);
      } else if (action === 'role') {
        if (me.role !== 'owner') return { status: 403, error: 'only_owner_manages_roles' };
        if (user.role === 'owner') return { status: 403, error: 'owner_cannot_be_downgraded' };
        if (!['user', 'admin', 'owner'].includes(body.role)) return { status: 400, error: 'role_must_be_user_admin_or_owner' };
        const before = user.role;
        user.role = body.role;
        if (body.role === 'admin' && !Array.isArray(user.permissions)) user.permissions = [...S.PERMISSIONS];
        S.audit(db, me.email, 'role_change', user.id, body.role, { before, after: body.role, ip });
      } else {
        if (user.role === 'owner') return { status: 403, error: 'owner_lifetime_cannot_be_revoked' };
        if (body.action === 'revoke') {
          user.subscription = null;
          S.audit(db, me.email, 'subscription_revoked', user.id, user.email, { ip });
        } else if (body.action === 'grant') {
          const plan = findPlan(String(body.plan || ''), env);
          if (!plan || plan.id === 'free') return { status: 400, error: 'choose_a_paid_plan' };
          const days = Math.min(3650, Math.max(1, parseInt(body.days, 10) || 30));
          S.applySubscriptionDays(user, plan.id, days, 'admin_grant');
          S.audit(db, me.email, 'subscription_granted', user.id, plan.id + ' ' + days + 'd', { after: user.subscription, ip });
        } else return { status: 400, error: 'action_must_be_grant_or_revoke' };
      }
      return { status: 200, user };
    }, env);
    if (out.error) return send(res, out.status, { error: out.error });
    return send(res, 200, { ok: true, user: S.publicUser(out.user, env) });
  }
  // Activation codes
  if (p === '/api/admin/codes' && method === 'POST') {
    const plan = findPlan(String(body.plan || ''), env);
    if (!plan || plan.id === 'free') return send(res, 400, { error: 'choose_a_paid_plan' });
    const days = parseInt(body.days, 10);
    const count = parseInt(body.count, 10) || 1;
    const maxUses = parseInt(body.maxUses, 10) || 1;
    if (!Number.isFinite(days) || days < 1 || days > 3650) return send(res, 400, { error: 'days_1_to_3650' });
    if (count < 1 || count > 100) return send(res, 400, { error: 'count_1_to_100' });
    if (maxUses < 1 || maxUses > 1000) return send(res, 400, { error: 'maxUses_1_to_1000' });
    let expiresAt = null;
    if (body.expiresAt) {
      if (isNaN(Date.parse(body.expiresAt))) return send(res, 400, { error: 'expiresAt_invalid' });
      expiresAt = new Date(body.expiresAt).toISOString();
    }
    const codes = [];
    await transact(db => {
      db.codes = db.codes || {};
      for (let i = 0; i < count; i++) {
        let code = activationCode();
        while (db.codes[A.hashToken(code)]) code = activationCode();
        db.codes[A.hashToken(code)] = {
          id: A.newId('code'), hash: A.hashToken(code), plan: plan.id, days, maxUses, uses: 0,
          expiresAt, revoked: false, createdBy: me.email,
          createdAt: new Date().toISOString(), redeemedBy: [],
        };
        codes.push(code);
      }
      S.audit(db, me.email, 'codes_generated', null, count + 'x ' + plan.id + ' ' + days + 'd', { ip });
      return { ok: true };
    }, env);
    return send(res, 201, { ok: true, codes, plan: plan.id, days, maxUses, expiresAt,
      warning: 'Codes are shown once and stored hashed only. Copy them now.' });
  }
  if (p === '/api/admin/codes' && method === 'GET') {
    const codes = Object.values(db0.codes || {}).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(publicCode);
    return send(res, 200, { codes });
  }
  const revokeCode = p.match(/^\/api\/admin\/codes\/([^/]+)\/revoke$/);
  if (revokeCode && method === 'POST') {
    const out = await transact(db => {
      db.codes = db.codes || {};
      const rec = Object.values(db.codes).find(c => c.id === revokeCode[1]);
      if (!rec) return { status: 404, error: 'code_not_found' };
      if (rec.uses >= rec.maxUses) return { status: 409, error: 'code_already_redeemed' };
      rec.revoked = true;
      S.audit(db, me.email, 'code_revoked', rec.id, null, { before: 'unused', after: 'revoked', ip });
      return { status: 200, rec };
    }, env);
    if (out.error) return send(res, out.status, { error: out.error });
    return send(res, 200, { ok: true, code: publicCode(out.rec) });
  }
  if (p === '/api/admin/telegram/users' && method === 'GET') {
    const users = Object.values(db0.users).filter(u => u.telegram).map(u => ({
      id: u.id, email: u.email, telegramUsername: u.telegram.username,
      telegramId: u.telegram.id, subscription: S.subscriptionView(u, env),
    }));
    return send(res, 200, { users });
  }
  if (p === '/api/admin/telegram/revoke' && method === 'POST') {
    const user = db0.users[String(body.userId || '')];
    if (!user) return send(res, 404, { error: 'user_not_found' });
    if (user.role === 'owner') return send(res, 403, { error: 'owner_cannot_be_revoked' });
    const missing = [];
    if (!env.TELEGRAM_BOT_TOKEN) missing.push('TELEGRAM_BOT_TOKEN');
    if (!env.SEV_PRIVATE_CHAT_ID) missing.push('SEV_PRIVATE_CHAT_ID');
    if (missing.length) return send(res, 503, { error: 'setup_required', missing });
    if (!user.telegram) return send(res, 400, { error: 'user_has_no_linked_telegram' });
    const ban = await telegramApi(env, 'banChatMember', { chat_id: env.SEV_PRIVATE_CHAT_ID, user_id: user.telegram.id });
    await telegramApi(env, 'unbanChatMember', { chat_id: env.SEV_PRIVATE_CHAT_ID, user_id: user.telegram.id, only_if_banned: true });
    await transact(db => { S.audit(db, me.email, 'telegram_revoked', user.id, user.email); return { ok: true }; }, env);
    return send(res, ban.ok ? 200 : 502, { ok: ban.ok, detail: ban.description || null });
  }
  if (p === '/api/admin/audit' && method === 'GET') {
    const fAction = url.searchParams.get('action'), fActor = url.searchParams.get('actor'), fTarget = url.searchParams.get('target');
    let entries = (db0.audit || []).slice().reverse();
    if (fAction) entries = entries.filter(x => x.action.includes(fAction));
    if (fActor) entries = entries.filter(x => (x.actor || '').includes(fActor));
    if (fTarget) entries = entries.filter(x => (x.target || '').includes(fTarget) || (x.detail || '').includes(fTarget));
    return send(res, 200, { audit: entries.slice(0, 200) });
  }
  return send(res, 404, { error: 'not_found' });
}

module.exports = { handler, validateChartPreferences, CHART_PREF_LIMITS };
