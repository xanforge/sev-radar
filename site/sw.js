'use strict';
/* SEV Radar service worker.
   Rules that matter:
   - /api/* is NEVER cached: prices, auth, gating and orders are network-only,
     so stale prices can never be served as live.
   - Navigations are network-first; cache/offline page only when offline.
   - Static assets are stale-while-revalidate. */
const VERSION = 'sev-radar-v1.2.0';
const SHELL = VERSION + '-shell';
const RUNTIME = VERSION + '-runtime';
const PRECACHE = [
  '/', '/chart', '/download', '/offline.html',
  '/style.css', '/css/chart.css', '/common.js', '/pwa.js', '/home.js',
  '/js/sev-engine.js', '/js/sev-features.js', '/js/chart-app.js', '/js/features-app.js',
  '/manifest.webmanifest', '/favicon.svg',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(SHELL)
      .then(cache => Promise.allSettled(PRECACHE.map(url => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => !k.startsWith(VERSION)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

function isApi(url) { return url.pathname.startsWith('/api/'); }
function isStatic(url) {
  return /\.(?:css|js|png|jpg|jpeg|svg|webp|ico|woff2?)$/.test(url.pathname);
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // providers/CDNs: untouched
  if (isApi(url)) return; // network-only, never cached

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(res => {
          const copy = res.clone();
          caches.open(SHELL).then(c => c.put(request, copy)).catch(() => {});
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(request, { ignoreSearch: true });
          if (cached) return cached;
          const offline = await caches.match('/offline.html');
          return offline || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain' } });
        })
    );
    return;
  }

  if (isStatic(url)) {
    event.respondWith(
      caches.match(request).then(cached => {
        const network = fetch(request).then(res => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME).then(c => c.put(request, copy)).catch(() => {});
          }
          return res;
        }).catch(() => cached);
        return cached || network;
      })
    );
  }
  // Everything else (stats json, etc.): network, no caching.
});
