'use strict';
const crypto = require('crypto');
const { SetupError } = require('./store');

function authSecret(env = process.env) {
  if (env.AUTH_SECRET) return env.AUTH_SECRET;
  // Dev fallback ONLY with the local file store; production fails closed.
  if (env.SEV_STORE === 'file') return 'dev-only-insecure-secret-change-me';
  throw new SetupError(['AUTH_SECRET']);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, expectedHex) {
  const hash = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  return hash.length === expected.length && crypto.timingSafeEqual(hash, expected);
}

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function signSession(payload, env) {
  const body = b64u(JSON.stringify(payload));
  const sig = crypto.createHmac('sha256', authSecret(env)).update(body).digest('base64url');
  return body + '.' + sig;
}
function verifySession(token, env) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', authSecret(env)).update(body).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch { return null; }
}

function randomToken(bytes = 32) { return crypto.randomBytes(bytes).toString('base64url'); }
function hashToken(token) { return crypto.createHash('sha256').update(String(token)).digest('hex'); }
function verificationCode() { return String(crypto.randomInt(0, 1000000)).padStart(6, '0'); }
function hashVerificationCode(email, code, env) {
  return crypto.createHmac('sha256', authSecret(env))
    .update('email-verify:' + String(email).trim().toLowerCase() + ':' + String(code)).digest('hex');
}
function verifyVerificationCode(email, code, expectedHex, env) {
  if (!expectedHex) return false;
  const actual = Buffer.from(hashVerificationCode(email, code, env), 'hex');
  const expected = Buffer.from(String(expectedHex), 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function newId(prefix) { return prefix + '_' + crypto.randomBytes(9).toString('base64url'); }
function orderReference() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  const bytes = crypto.randomBytes(6);
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return 'SEV-' + s;
}
function linkCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  const bytes = crypto.randomBytes(8);
  for (const b of bytes) s += alphabet[b % alphabet.length];
  return s.slice(0, 4) + '-' + s.slice(4);
}

function parseCookies(req) {
  const out = {};
  const header = req.headers && req.headers.cookie;
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const SESSION_COOKIE = 'sev_session';
const CSRF_COOKIE = 'sev_csrf';

function sessionCookie(token, env) {
  const secure = env.SEV_STORE === 'file' && env.NODE_ENV !== 'production' ? '' : '; Secure';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secure}`;
}
function clearSessionCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
function csrfCookie(token, env) {
  const secure = env.SEV_STORE === 'file' && env.NODE_ENV !== 'production' ? '' : '; Secure';
  return `${CSRF_COOKIE}=${encodeURIComponent(token)}; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secure}`;
}

module.exports = {
  authSecret, hashPassword, verifyPassword, signSession, verifySession,
  randomToken, hashToken, verificationCode, hashVerificationCode, verifyVerificationCode, newId, orderReference, linkCode,
  parseCookies, SESSION_COOKIE, CSRF_COOKIE, sessionCookie, clearSessionCookie, csrfCookie,
};
