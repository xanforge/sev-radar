'use strict';
// Single API function. Plain Vercel api/[...path].js only matched ONE segment
// (/api/health worked, /api/auth/register 404'd live 2026-12-15), and the
// Hobby plan caps deployments at 12 functions, so explicit per-route files
// cannot deploy either. vercel.json rewrites /api/:path* here with the
// original path in ?__sev_path=, which lib/app.js uses for routing.
const { handler } = require('../lib/app');
module.exports = (req, res) => handler(req, res, process.env);
