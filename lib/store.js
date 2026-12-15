'use strict';
/**
 * Persistent store adapter.
 * Production: Supabase REST, single table sev_radar_kv(key text pk, value jsonb).
 *   The whole app state is one JSON document under key "sev_radar_db_v1";
 *   optimistic versioning via the `_v` field inside the jsonb value.
 * Dev/test: local JSON file when SEV_STORE=file (path SEV_STORE_PATH).
 * Otherwise: fail closed with SetupError -> API returns 503 setup_required.
 * Never fakes persistence.
 */
const fs = require('fs');
const path = require('path');

const DB_KEY = 'sev_radar_db_v1';

class SetupError extends Error {
  constructor(missing) {
    super('setup_required: ' + missing.join(', '));
    this.code = 'setup_required';
    this.missing = missing;
  }
}
class ConflictError extends Error {
  constructor() { super('version_conflict'); this.code = 'version_conflict'; }
}

function emptyDb() {
  return {
    _v: 0, users: {}, waitlist: [], orders: {}, audit: [],
    rate: {}, linkCodes: {}, codes: {}, alerts: {}, alertHistory: [],
    journal: {}, scripts: {}, copyAlerts: {}, copyFollows: {}, events: { total: {}, byDay: {}, sources: {} }, createdAt: new Date().toISOString(),
  };
}

function missingConfig(env) {
  const missing = [];
  if (env.SEV_STORE === 'file') return missing;
  const hasStore = env.BLOB_READ_WRITE_TOKEN || (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY);
  if (!hasStore) missing.push('BLOB_READ_WRITE_TOKEN or SUPABASE_URL+SUPABASE_SERVICE_ROLE_KEY');
  if (!env.AUTH_SECRET) missing.push('AUTH_SECRET');
  return missing;
}

/** Which backend is configured: 'supabase' | 'file' | null */
function backend(env = process.env) {
  if (env.SEV_STORE === 'file') return 'file';
  if (env.BLOB_READ_WRITE_TOKEN) return 'blob';
  if (env.SUPABASE_URL && env.SUPABASE_SERVICE_ROLE_KEY) return 'supabase';
  return null;
}

class FileStore {
  constructor(file) {
    this.file = file;
    this.queue = Promise.resolve();
  }
  async load() {
    try {
      const raw = await fs.promises.readFile(this.file, 'utf8');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object') return emptyDb();
      return Object.assign(emptyDb(), data);
    } catch (e) {
      if (e.code === 'ENOENT') return emptyDb();
      throw e;
    }
  }
  async save(data, expectedVersion) {
    const run = async () => {
      const current = await this.load();
      if (current._v !== expectedVersion) throw new ConflictError();
      data._v = expectedVersion + 1;
      await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp-' + process.pid;
      await fs.promises.writeFile(tmp, JSON.stringify(data), 'utf8');
      await fs.promises.rename(tmp, this.file);
      return data._v;
    };
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }
}

class SupabaseStore {
  constructor(env) {
    this.base = env.SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/sev_radar_kv';
    this.key = env.SUPABASE_SERVICE_ROLE_KEY;
  }
  headers(extra) {
    return Object.assign({
      apikey: this.key,
      Authorization: 'Bearer ' + this.key,
      'Content-Type': 'application/json',
    }, extra || {});
  }
  async load() {
    const res = await fetch(this.base + '?key=eq.' + DB_KEY + '&select=value', { headers: this.headers() });
    if (!res.ok) throw new Error('supabase_load_failed_' + res.status);
    const rows = await res.json();
    if (!rows.length) return emptyDb();
    return Object.assign(emptyDb(), rows[0].value);
  }
  async save(data, expectedVersion) {
    data._v = expectedVersion + 1;
    if (expectedVersion === 0) {
      // First write: insert; if a concurrent writer won, conflict -> retry.
      const res = await fetch(this.base, {
        method: 'POST',
        headers: this.headers({ Prefer: 'return=representation' }),
        body: JSON.stringify({ key: DB_KEY, value: data }),
      });
      if (res.status === 409) throw new ConflictError();
      if (!res.ok) throw new Error('supabase_save_failed_' + res.status);
      return data._v;
    }
    // Optimistic update: only matches if stored _v is still expectedVersion.
    const url = this.base + '?key=eq.' + DB_KEY + '&value->>_v=eq.' + expectedVersion;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: this.headers({ Prefer: 'return=representation' }),
      body: JSON.stringify({ value: data }),
    });
    if (!res.ok) throw new Error('supabase_save_failed_' + res.status);
    const rows = await res.json();
    if (!rows.length) throw new ConflictError();
    return data._v;
  }
}

/**
 * Vercel Blob private store: whole DB as one private JSON blob.
 * Launch-scale persistence (single document, optimistic _v check on save by
 * re-reading before overwrite). Migrate to Supabase/Postgres at scale; the
 * adapter interface is identical. Token format: vercel_blob_rw_<storeId>_...
 * Private read host: https://<storeId>.private.blob.vercel-storage.com/<path>
 */
class BlobStore {
  constructor(env, fetchFn) {
    this.token = env.BLOB_READ_WRITE_TOKEN;
    this.fetch = fetchFn || fetch;
    this.pathname = env.SEV_BLOB_PATH || 'db/sev-radar-db-v1.json';
    const m = /^vercel_blob_rw_([A-Za-z0-9]+)_/.exec(this.token || '');
    this.storeId = (env.BLOB_STORE_ID || (m && m[1]) || '').toLowerCase();
  }
  headers(extra) {
    return Object.assign({ Authorization: 'Bearer ' + this.token }, extra || {});
  }
  async load() {
    if (!this.storeId) throw new Error('blob_store_id_unknown');
    // Consistent read: overwriting the same pathname can serve the previous
    // version from the Blob CDN for up to ~60s. `?cache=0` is the documented
    // useCache:false equivalent and reads origin, so a just-saved link code /
    // session / order is visible to the very next request (e.g. the Telegram
    // webhook seconds after the dashboard generated the code).
    const url = 'https://' + this.storeId + '.private.blob.vercel-storage.com/' + this.pathname + '?cache=0';
    const res = await this.fetch(url, {
      headers: this.headers({ 'Cache-Control': 'no-cache' }), cache: 'no-store',
    });
    if (res.status === 404) return emptyDb();
    if (!res.ok) throw new Error('blob_load_failed_' + res.status);
    const data = await res.json();
    return Object.assign(emptyDb(), data);
  }
  async save(data, expectedVersion) {
    const current = await this.load();
    if ((current._v || 0) !== expectedVersion) throw new ConflictError();
    data._v = expectedVersion + 1;
    const res = await this.fetch('https://blob.vercel-storage.com/' + this.pathname, {
      method: 'PUT',
      headers: this.headers({
        'x-api-version': '7',
        'x-vercel-blob-access': 'private',
        'x-add-random-suffix': '0',
        'x-allow-overwrite': '1',
        'x-content-type': 'application/json',
        'x-cache-control-max-age': '0',
      }),
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error('blob_save_failed_' + res.status);
    return data._v;
  }
}

let cached = null;
function getStore(env = process.env) {
  const kind = backend(env);
  if (!kind) throw new SetupError(missingConfig(env));
  if (kind === 'file') {
    const file = env.SEV_STORE_PATH || path.join(process.cwd(), '.sev-store.json');
    if (!cached || cached.kind !== 'file' || cached.file !== file) {
      cached = { kind, file, store: new FileStore(file) };
    }
    return cached.store;
  }
  if (kind === 'blob') {
    if (!cached || cached.kind !== 'blob') cached = { kind, store: new BlobStore(env) };
    return cached.store;
  }
  if (!cached || cached.kind !== 'supabase') cached = { kind, store: new SupabaseStore(env) };
  return cached.store;
}

/**
 * Read-modify-write with optimistic-version retries.
 * fn(db) may mutate db and return a result; return {skipSave:true,...} to abort write.
 */
async function transact(fn, env = process.env) {
  const store = getStore(env);
  let lastErr;
  for (let attempt = 0; attempt < 6; attempt++) {
    const db = await store.load();
    const version = db._v || 0;
    const result = await fn(db);
    if (result && result.__skipSave) { delete result.__skipSave; return result; }
    try {
      await store.save(db, version);
      return result;
    } catch (e) {
      if (e.code !== 'version_conflict') throw e;
      lastErr = e;
    }
  }
  throw lastErr || new ConflictError();
}

async function readDb(env = process.env) {
  return getStore(env).load();
}

module.exports = { SetupError, ConflictError, emptyDb, missingConfig, backend, getStore, transact, readDb, DB_KEY, FileStore, SupabaseStore, BlobStore };
