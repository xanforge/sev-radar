'use strict';
/* SEV Radar Everywhere: installable PWA for iOS / Windows / Linux / Android. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
const pngSize = p => {
  const b = fs.readFileSync(path.join(ROOT, p));
  assert.strictEqual(b.toString('ascii', 1, 4), 'PNG', p + ' is a PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

test('manifest is valid and installable', () => {
  const m = JSON.parse(read('site/manifest.webmanifest'));
  assert.strictEqual(m.name, 'SEV Radar');
  assert.strictEqual(m.short_name, 'SEV Radar');
  assert.strictEqual(m.display, 'standalone');
  assert.strictEqual(m.scope, '/');
  assert.ok(m.start_url.startsWith('/'));
  assert.strictEqual(m.theme_color, '#0b0e14');
  assert.strictEqual(m.background_color, '#0b0e14');
  const sizes = m.icons.map(i => i.sizes + ':' + i.purpose);
  for (const want of ['192x192:any', '512x512:any', '192x192:maskable', '512x512:maskable']) {
    assert.ok(sizes.includes(want), 'icon ' + want);
  }
  for (const icon of m.icons) {
    const [w, h] = pngSize('site' + icon.src);
    assert.strictEqual(w + 'x' + h, icon.sizes, icon.src + ' real dimensions');
  }
  assert.ok(m.screenshots.length >= 2);
  for (const shot of m.screenshots) {
    const [w, h] = pngSize('site' + shot.src);
    assert.strictEqual(w + 'x' + h, shot.sizes);
  }
  assert.ok(m.shortcuts.some(s => s.url.startsWith('/chart')));
});

test('apple touch icons and splash screens exist at declared sizes', () => {
  for (const s of [120, 152, 167, 180]) {
    assert.deepStrictEqual(pngSize(`site/icons/apple-touch-icon-${s}.png`), [s, s]);
  }
  for (const [w, h] of [[750, 1334], [1170, 2532], [1290, 2796], [1536, 2048], [2048, 2732]]) {
    assert.deepStrictEqual(pngSize(`site/icons/splash-${w}x${h}.png`), [w, h]);
  }
});

test('every page carries manifest, iOS meta and install script', () => {
  for (const page of ['index', 'chart', 'dashboard', 'login', 'admin', 'proof', 'checkout', 'download']) {
    const html = read(`site/${page}.html`);
    assert.ok(html.includes('rel="manifest" href="/manifest.webmanifest"'), page + ' manifest');
    assert.ok(html.includes('apple-mobile-web-app-capable'), page + ' ios capable');
    assert.ok(html.includes('apple-mobile-web-app-title" content="SEV Radar"'), page + ' ios title');
    assert.ok(html.includes('apple-touch-icon'), page + ' touch icon');
    assert.ok(html.includes('/pwa.js'), page + ' pwa script');
  }
});

test('service worker never caches API/prices and has offline fallback', () => {
  const sw = read('site/sw.js');
  assert.ok(sw.includes("url.pathname.startsWith('/api/')"), 'api guard');
  assert.ok(sw.includes('network-only'), 'api documented network-only');
  assert.ok(sw.includes('/offline.html'), 'offline fallback precached');
  assert.ok(sw.includes("request.mode === 'navigate'"), 'network-first navigations');
  assert.ok(!/caches\.(?:open|match)[^;]*api/.test(sw), 'no api cache writes');
  const offline = read('site/offline.html');
  assert.ok(/nothing here is live/i.test(offline), 'offline page is honest about prices');
});

test('install logic: prompt capture, iOS guidance, remembered dismissal', () => {
  const pwa = read('site/pwa.js');
  assert.ok(pwa.includes('beforeinstallprompt'));
  assert.ok(pwa.includes('sev-install-dismissed-at'));
  assert.ok(pwa.includes('Add to Home Screen'));
  assert.ok(pwa.includes("serviceWorker.register('/sw.js'"));
  assert.ok(pwa.includes('Offline —'), 'honest offline banner');
  assert.ok(!/Godbless|Niboro/.test(pwa), 'no real name in install layer');
});

test('download page covers all platforms without claiming native apps', () => {
  const html = read('site/download.html');
  for (const id of ['id="ios"', 'id="windows"', 'id="linux"', 'id="android"']) {
    assert.ok(html.includes(id), id);
  }
  assert.ok(html.includes('Add to Home Screen'));
  assert.ok(/not a native App Store/.test(html), 'honest about native apps');
  assert.ok(/unproven below the 30-alert/.test(html), 'proof gate honesty kept');
  assert.ok(!/Godbless|Niboro|built on a phone|phone-built/i.test(html));
});

test('routing and headers for download, sw and manifest', () => {
  const v = JSON.parse(read('vercel.json'));
  assert.ok(v.rewrites.some(r => r.source === '/download' && r.destination === '/download.html'));
  const sw = v.headers.find(h => h.source === '/sw.js');
  assert.ok(sw && sw.headers.some(h => h.key === 'Service-Worker-Allowed'));
  const mf = v.headers.find(h => h.source === '/manifest.webmanifest');
  assert.ok(mf && mf.headers.some(h => /manifest\+json/.test(h.value)));
  assert.ok(read('lib/dev-server.js').includes("'/download': 'download.html'"));
});
