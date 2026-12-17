'use strict';
/** Local dev: serves site/ + /api/* with the file store. Usage: npm start */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { handler } = require('./app');
const candlesHandler = require('../api/candles');

const env = Object.assign({}, process.env, {
  SEV_STORE: process.env.SEV_STORE || 'file',
  SEV_STORE_PATH: process.env.SEV_STORE_PATH || path.join(__dirname, '..', '.sev-store.json'),
});
const SITE = path.join(__dirname, '..', 'site');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.xml': 'application/xml' };
const PAGES = { '/': 'index.html', '/dashboard': 'dashboard.html', '/admin': 'admin.html', '/login': 'login.html', '/register': 'login.html', '/chart': 'chart.html', '/proof': 'proof.html', '/pricing': 'index.html', '/checkout': 'checkout.html', '/download': 'download.html' };

function createServer(serverEnv = env) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/candles') return candlesHandler(req, res, serverEnv);
    if (url.pathname.startsWith('/api/')) return handler(req, res, serverEnv);
    const file = PAGES[url.pathname] || (/^\/checkout\/[^/]+$/.test(url.pathname) ? 'checkout.html' : url.pathname.slice(1));
    const full = path.normalize(path.join(SITE, file));
    if (!full.startsWith(SITE)) { res.writeHead(403); return res.end('forbidden'); }
    fs.readFile(full, (err, data) => {
      if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream' });
      res.end(data);
    });
  });
}

if (require.main === module) {
  const port = process.env.PORT || 3000;
  createServer().listen(port, () => console.log(`SEV Radar dev server http://localhost:${port} (file store: ${env.SEV_STORE_PATH})`));
}
module.exports = { createServer };
