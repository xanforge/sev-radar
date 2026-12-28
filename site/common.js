'use strict';
/* Shared helpers: API fetch with CSRF, setup_required handling, escaping. */
window.SEV = (() => {
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function csrf() {
    const m = document.cookie.match(/(?:^|;\s*)sev_csrf=([^;]+)/);
    return m ? decodeURIComponent(m[1]) : '';
  }
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      method: opts.method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json', 'X-CSRF-Token': csrf() }, opts.headers || {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = {};
    try { data = await res.json(); } catch { /* non-json */ }
    return { status: res.status, ok: res.ok, data };
  }
  function setupMessage(data) {
    return 'Server setup is not finished yet (missing: ' + (data.missing || []).join(', ') +
      '). Nothing was saved or charged. This is an honest setup state — check back shortly or message admin in the public Telegram group.';
  }
  function showMsg(el, text, kind) {
    el.className = 'msg ' + (kind || '');
    el.textContent = text;
    el.style.display = 'block';
  }
  function handleError(el, r) {
    if (r.data && r.data.error === 'setup_required') showMsg(el, setupMessage(r.data), 'warn');
    else showMsg(el, (r.data && (r.data.message || r.data.error)) || ('Request failed (' + r.status + ')'), 'err');
  }
  const fmtMoney = (amount, currency) => {
    const sym = { NGN: '₦', USD: '$', EUR: '€', GBP: '£' }[currency] || (currency + ' ');
    return sym + Number(amount).toLocaleString('en-US');
  };
  /* Attribution + privacy-first funnel events (aggregate server counts,
     no third-party tracker, no fingerprint). ?ref=BX-XXXXXX and
     ?utm_source=... are remembered locally for register/order/waitlist. */
  function attribution() {
    try {
      const q = new URLSearchParams(location.search);
      const ref = (q.get('ref') || '').toUpperCase();
      if (/^BX-[A-Z0-9]{6}$/.test(ref)) localStorage.setItem('sev_ref', ref);
      const src = (q.get('utm_source') || q.get('source') || '').toLowerCase();
      if (/^[a-z0-9][a-z0-9_-]{0,39}$/.test(src)) localStorage.setItem('sev_source', src);
      return { ref: localStorage.getItem('sev_ref') || null, source: localStorage.getItem('sev_source') || null };
    } catch { return { ref: null, source: null }; }
  }
  function track(name) {
    try {
      const a = attribution();
      fetch('/api/events', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, source: a.source }), keepalive: true }).catch(() => {});
    } catch { /* analytics must never break the page */ }
  }
  async function copyText(text, btn) {
    try { await navigator.clipboard.writeText(text); if (btn) { const o = btn.textContent; btn.textContent = 'Copied'; setTimeout(() => { btn.textContent = o; }, 1500); } }
    catch { if (btn) btn.textContent = 'Copy failed — long-press to copy'; }
  }
  const eyeSvg = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
  const eyeOffSvg = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.2A9.8 9.8 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 3.9M6.6 6.9C3.4 8.8 2 12 2 12s3.5 7 10 7c1.5 0 2.9-.4 4.1-1"/><path d="M9.9 9.9a3 3 0 1 0 4.2 4.2"/></svg>';
  function addPasswordToggles(root = document) {
    root.querySelectorAll('input[type="password"]:not([data-eye-toggle])').forEach(input => {
      input.dataset.eyeToggle = '1';
      const wrap = document.createElement('span');
      wrap.className = 'password-wrap';
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'password-eye';
      button.innerHTML = eyeSvg;
      button.setAttribute('aria-label', 'Show password');
      button.setAttribute('aria-pressed', 'false');
      button.title = 'Show password';
      button.addEventListener('click', () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        button.innerHTML = show ? eyeOffSvg : eyeSvg;
        button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
        button.setAttribute('aria-pressed', String(show));
        button.title = show ? 'Hide password' : 'Show password';
        input.focus({ preventScroll: true });
      });
      wrap.appendChild(button);
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => addPasswordToggles());
  else addPasswordToggles();
  new MutationObserver(() => addPasswordToggles()).observe(document.documentElement, { childList: true, subtree: true });

  /* ---- Global hamburger navigation (every page) ----
   * Interlinks Home / Chart / Dashboard / Pricing / Proof / Admin /
   * Login / Register. Admin only renders for admin/owner sessions;
   * Login/Register swap to Log out when signed in. */
  function initNav() {
    if (document.getElementById('sev-burger')) return;
    const style = document.createElement('style');
    style.textContent =
      '#sev-burger{position:fixed;top:calc(10px + env(safe-area-inset-top));right:calc(12px + env(safe-area-inset-right));z-index:1200;width:44px;height:44px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(16,20,30,.92);color:#e8ecf4;font-size:22px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 6px 24px rgba(0,0,0,.45)}' +
      '#sev-burger:focus-visible{outline:2px solid #ff3355;outline-offset:2px}' +
      '#sev-nav-backdrop{position:fixed;inset:0;background:rgba(4,6,10,.62);z-index:1201;opacity:0;pointer-events:none;transition:opacity .2s}' +
      '#sev-nav-backdrop.open{opacity:1;pointer-events:auto}' +
      '#sev-nav-drawer{position:fixed;top:0;right:0;height:100dvh;width:min(320px,86vw);z-index:1202;background:#10141e;color:#e8ecf4;border-left:1px solid rgba(255,255,255,.12);transform:translateX(105%);transition:transform .24s ease;display:flex;flex-direction:column;padding:calc(16px + env(safe-area-inset-top)) 18px calc(18px + env(safe-area-inset-bottom));box-shadow:-18px 0 48px rgba(0,0,0,.5)}' +
      '#sev-nav-drawer.open{transform:translateX(0)}' +
      '#sev-nav-drawer .sev-nav-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:14px}' +
      '#sev-nav-drawer .sev-nav-logo{font-weight:800;letter-spacing:.06em}' +
      '#sev-nav-drawer .sev-nav-logo span{color:#ff3355}' +
      '#sev-nav-close{width:44px;height:44px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:transparent;color:inherit;font-size:20px;cursor:pointer}' +
      '#sev-nav-drawer nav{display:flex;flex-direction:column;gap:6px;overflow-y:auto}' +
      '#sev-nav-drawer nav a{display:flex;align-items:center;gap:10px;padding:13px 14px;border-radius:12px;color:#e8ecf4;text-decoration:none;font-size:16px;border:1px solid transparent}' +
      '#sev-nav-drawer nav a:hover,#sev-nav-drawer nav a:focus-visible{background:rgba(255,255,255,.07)}' +
      '#sev-nav-drawer nav a.active{background:rgba(255,51,85,.14);border-color:rgba(255,51,85,.45)}' +
      '#sev-nav-drawer .sev-nav-foot{margin-top:auto;padding-top:14px;border-top:1px solid rgba(255,255,255,.1);font-size:12px;color:#9aa4b5}' +
      '@media (min-width:861px){#sev-burger{display:none}}' +
      '@media (prefers-reduced-motion:reduce){#sev-nav-drawer,#sev-nav-backdrop{transition:none}}';
    document.head.appendChild(style);

    const here = location.pathname.replace(/\/+$/, '') || '/';
    const links = [
      ['/', 'Home'], ['/chart', 'Chart'], ['/dashboard', 'Dashboard'],
      ['/#pricing', 'Pricing'], ['/#proof', 'Proof'], ['/download', 'Install app'],
    ];
    const burger = document.createElement('button');
    burger.id = 'sev-burger'; burger.type = 'button';
    burger.setAttribute('aria-label', 'Open navigation menu');
    burger.setAttribute('aria-haspopup', 'true');
    burger.setAttribute('aria-expanded', 'false');
    burger.setAttribute('aria-controls', 'sev-nav-drawer');
    burger.textContent = '☰';
    const backdrop = document.createElement('div');
    backdrop.id = 'sev-nav-backdrop';
    const drawer = document.createElement('aside');
    drawer.id = 'sev-nav-drawer';
    drawer.setAttribute('aria-label', 'Site navigation');
    drawer.innerHTML =
      '<div class="sev-nav-head"><div class="sev-nav-logo">SEV<span>●</span>RADAR</div>' +
      '<button id="sev-nav-close" type="button" aria-label="Close navigation menu">✕</button></div>' +
      '<nav>' + links.map(([href, label]) =>
        `<a href="${href}"${href === here ? ' class="active" aria-current="page"' : ''}>${label}</a>`).join('') +
      '<a href="/admin" id="sev-nav-admin" style="display:none">Admin</a>' +
      '<a href="/login" id="sev-nav-login">Login</a>' +
      '<a href="/login?mode=register" id="sev-nav-register">Register</a>' +
      '<a href="#" id="sev-nav-logout" style="display:none">Log out</a>' +
      '</nav><div class="sev-nav-foot">SEV Radar by Blxkhearted Xvn · Education only — not financial advice.</div>';
    document.body.append(burger, backdrop, drawer);

    const setOpen = open => {
      drawer.classList.toggle('open', open);
      backdrop.classList.toggle('open', open);
      burger.setAttribute('aria-expanded', String(open));
      burger.textContent = open ? '✕' : '☰';
      if (open) drawer.querySelector('#sev-nav-close').focus({ preventScroll: true });
    };
    burger.addEventListener('click', () => setOpen(!drawer.classList.contains('open')));
    backdrop.addEventListener('click', () => setOpen(false));
    drawer.querySelector('#sev-nav-close').addEventListener('click', () => setOpen(false));
    drawer.querySelectorAll('nav a').forEach(a => a.addEventListener('click', () => setOpen(false)));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });

    // Role-aware links; failure (logged out) keeps Login/Register.
    api('/api/auth/me').then(r => {
      if (!r.ok || !r.data.user) return;
      const u = r.data.user;
      if (u.role === 'admin' || u.role === 'owner') {
        document.getElementById('sev-nav-admin').style.display = '';
      }
      document.getElementById('sev-nav-login').style.display = 'none';
      document.getElementById('sev-nav-register').style.display = 'none';
      const out = document.getElementById('sev-nav-logout');
      out.style.display = '';
      out.addEventListener('click', async e => {
        e.preventDefault();
        await api('/api/auth/logout', { method: 'POST', body: {} });
        location.href = '/';
      });
    }).catch(() => {});
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initNav);
  else initNav();


  /* ---- Timezone dropdowns: every IANA zone the browser knows ---- */
  function allTimeZones() {
    try {
      if (typeof Intl.supportedValuesOf === 'function') {
        const zones = Intl.supportedValuesOf('timeZone');
        if (zones && zones.length > 100) return zones.slice().sort();
      }
    } catch { /* fall through */ }
    return ['UTC', 'Africa/Lagos', 'Europe/London', 'America/New_York', 'Asia/Tokyo'];
  }
  function tzOffsetLabel(zone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' }).formatToParts(new Date());
      const off = (parts.find(p => p.type === 'timeZoneName') || {}).value || '';
      return off ? ' (' + off.replace('GMT', 'UTC') + ')' : '';
    } catch { return ''; }
  }
  function populateTimeZones(root = document) {
    root.querySelectorAll('select[data-timezone-select]:not([data-tz-filled])').forEach(sel => {
      const current = sel.value || sel.dataset.default || 'UTC';
      sel.dataset.tzFilled = '1';
      sel.innerHTML = '';
      const add = (parent, value, label) => {
        const o = document.createElement('option');
        o.value = value; o.textContent = label; parent.appendChild(o); return o;
      };
      if (sel.dataset.includeLocal) {
        let local = '';
        try { local = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* ignore */ }
        add(sel, 'local', 'Browser local' + (local ? ' — ' + local : ''));
      }
      add(sel, 'UTC', 'UTC' + tzOffsetLabel('UTC'));
      const groups = {};
      allTimeZones().forEach(zone => {
        if (zone === 'UTC') return;
        const region = zone.includes('/') ? zone.split('/')[0] : 'Other';
        (groups[region] = groups[region] || []).push(zone);
      });
      Object.keys(groups).sort().forEach(region => {
        const g = document.createElement('optgroup');
        g.label = region;
        groups[region].forEach(zone => add(g, zone, zone.replace(/_/g, ' ') + tzOffsetLabel(zone)));
        sel.appendChild(g);
      });
      // Preserve a saved value even if this browser lists it under an alias.
      if (![...sel.options].some(o => o.value === current)) add(sel, current, current.replace(/_/g, ' '));
      sel.value = current;
    });
  }
  populateTimeZones();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => populateTimeZones());
  new MutationObserver(() => populateTimeZones()).observe(document.documentElement, { childList: true, subtree: true });


  /* ---- Wide colour picker: palette, gradients, opacity, recent, hex ----
   * Enhances EVERY input[type=color] on every page. Full value (incl.
   * #RRGGBBAA opacity / linear-gradient) lives in dataset.sevColor;
   * input.value keeps the base #RRGGBB for native compatibility. */
  const RECENT_KEY = 'sev-recent-colors';
  function recentColors() {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; }
  }
  function pushRecent(v) {
    const list = [v, ...recentColors().filter(x => x !== v)].slice(0, 18);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch {}
  }
  function baseHex(v) {
    const m = String(v || '').match(/#[0-9a-fA-F]{6}/);
    return m ? m[0].toLowerCase() : '#e8b64c';
  }
  function alphaOf(v) {
    const m = String(v || '').match(/^#([0-9a-fA-F]{8})$/);
    return m ? parseInt(m[1].slice(6), 16) / 255 : 1;
  }
  function withAlpha(hex, a) {
    const base = baseHex(hex);
    if (a >= 0.999) return base;
    return base + Math.round(a * 255).toString(16).padStart(2, '0');
  }
  function setColorValue(input, value, fire = true) {
    input.dataset.sevColor = value;
    input.value = baseHex(value);
    const sw = input.parentElement && input.parentElement.querySelector('.sev-color-swatch');
    if (sw) sw.style.background = value;
    if (fire) {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  function hslHex(h, s, l) {
    const c = document.createElement('canvas').getContext('2d');
    c.fillStyle = `hsl(${h},${s}%,${l}%)`;
    return c.fillStyle;
  }
  let pickerEl = null, pickerInput = null;
  function closePicker() { if (pickerEl) pickerEl.remove(); pickerEl = null; pickerInput = null; }
  function openPicker(input) {
    closePicker(); pickerInput = input;
    const current = input.dataset.sevColor || input.value || '#e8b64c';
    const el = document.createElement('div');
    el.className = 'sev-color-picker'; el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'Colour picker');
    let palette = '';
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 14; col++) {
        const c = col === 13 ? hslHex(0, 0, 96 - row * 13)
          : hslHex(col * 27, 85, 88 - row * 10);
        palette += `<button type="button" class="sev-sw" data-c="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`;
      }
    }
    const gradients = [
      'linear-gradient(90deg,#f23645,#e8b64c)', 'linear-gradient(90deg,#2962ff,#35d99a)',
      'linear-gradient(90deg,#b78bff,#ff3b57)', 'linear-gradient(90deg,#089981,#2962ff)',
      'linear-gradient(90deg,#e8b64c,#35d99a)', 'linear-gradient(90deg,#131722,#5aa7ff)',
      'linear-gradient(90deg,#ff9f43,#b78bff)', 'linear-gradient(90deg,#35d99a,#e8b64c,#f23645)',
      'linear-gradient(90deg,#5aa7ff,#b78bff,#ff3b57)', 'linear-gradient(90deg,#000000,#787b86,#ffffff)'];
    el.innerHTML =
      '<div class="sev-cp-head"><b>Colour</b><span class="sev-cp-preview"></span>' +
      '<button type="button" class="sev-cp-close" aria-label="Close">✕</button></div>' +
      '<div class="sev-cp-grid">' + palette + '</div>' +
      '<div class="sev-cp-label">Gradients</div><div class="sev-cp-grads">' +
      gradients.map(g => `<button type="button" class="sev-grad" data-c="${g}" style="background:${g}" title="${g}" aria-label="Gradient"></button>`).join('') + '</div>' +
      '<div class="sev-cp-label">Recent</div><div class="sev-cp-recent">' +
      (recentColors().length ? recentColors().map(c => `<button type="button" class="sev-sw" data-c="${c}" style="background:${c}" title="${c}" aria-label="${c}"></button>`).join('') : '<span class="sev-cp-none">No recent colours yet</span>') + '</div>' +
      '<label class="sev-cp-row">Opacity <input type="range" class="sev-cp-opacity" min="5" max="100" value="' + Math.round(alphaOf(current) * 100) + '"><span class="sev-cp-opval"></span></label>' +
      '<div class="sev-cp-row"><input type="text" class="sev-cp-hex" value="' + esc(current) + '" aria-label="Custom hex or gradient" spellcheck="false">' +
      '<button type="button" class="sev-cp-apply">Apply</button>' +
      '<button type="button" class="sev-cp-native">Custom…</button></div>';
    document.body.appendChild(el); pickerEl = el;
    const r = input.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, r.left)) + 'px';
    el.style.top = (r.bottom + el.offsetHeight + 10 > innerHeight
      ? Math.max(8, r.top - el.offsetHeight - 8) : r.bottom + 8) + 'px';
    const preview = el.querySelector('.sev-cp-preview');
    const hexBox = el.querySelector('.sev-cp-hex');
    const op = el.querySelector('.sev-cp-opacity');
    const opVal = el.querySelector('.sev-cp-opval');
    const show = v => { preview.style.background = v; hexBox.value = v; opVal.textContent = Math.round(alphaOf(v) * 100) + '%'; };
    show(current);
    const choose = v => { setColorValue(input, v); pushRecent(v); show(v); };
    el.addEventListener('click', e => {
      const b = e.target.closest('[data-c]');
      if (b) { choose(b.dataset.c); return; }
      if (e.target.closest('.sev-cp-close')) closePicker();
      if (e.target.closest('.sev-cp-apply')) {
        let v = hexBox.value.trim();
        if (/^[0-9a-fA-F]{3,8}$/.test(v)) v = '#' + v;
        if (/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(v) ||
            /^rgba?\([^)]+\)$/.test(v) || /^linear-gradient\(.+\)$/.test(v)) choose(v);
        else hexBox.setAttribute('aria-invalid', 'true');
      }
      if (e.target.closest('.sev-cp-native')) { closePicker(); input.showPicker ? input.showPicker() : input.click(); }
    });
    op.addEventListener('input', () => {
      const v = withAlpha(input.dataset.sevColor || input.value, op.value / 100);
      setColorValue(input, v); show(v);
    });
    op.addEventListener('change', () => pushRecent(input.dataset.sevColor));
    hexBox.addEventListener('keydown', e => { if (e.key === 'Enter') el.querySelector('.sev-cp-apply').click(); });
  }
  document.addEventListener('pointerdown', e => {
    if (pickerEl && !pickerEl.contains(e.target) && e.target !== pickerInput &&
        !e.target.closest('.sev-color-wrap')) closePicker();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closePicker(); });
  function enhanceColors(root = document) {
    root.querySelectorAll('input[type="color"]:not([data-sev-picker])').forEach(input => {
      input.dataset.sevPicker = '1';
      if (!input.dataset.sevColor) input.dataset.sevColor = input.value;
      const wrap = document.createElement('span');
      wrap.className = 'sev-color-wrap';
      input.parentNode.insertBefore(wrap, input); wrap.appendChild(input);
      const sw = document.createElement('span');
      sw.className = 'sev-color-swatch'; sw.style.background = input.dataset.sevColor;
      wrap.appendChild(sw);
      input.addEventListener('click', e => { e.preventDefault(); openPicker(input); });
      input.addEventListener('input', () => {
        if (pickerInput !== input) { input.dataset.sevColor = input.value; sw.style.background = input.value; }
      });
    });
  }
  const cpStyle = document.createElement('style');
  cpStyle.textContent =
    '.sev-color-wrap{position:relative;display:inline-flex;flex:0 0 auto}' +
    '.sev-color-wrap input[type=color]{opacity:0;position:absolute;inset:0;width:100%;height:100%;cursor:pointer}' +
    '.sev-color-swatch{display:block;width:40px;height:32px;border-radius:6px;border:1px solid rgba(255,255,255,.25);pointer-events:none}' +
    '.drawing-toolbar .sev-color-swatch{width:38px;height:38px}' +
    '.sev-color-picker{position:fixed;z-index:1300;width:min(340px,calc(100vw - 16px));max-height:calc(100dvh - 16px);overflow:auto;background:#1e222d;color:#d1d4dc;border:1px solid #363a45;border-radius:10px;box-shadow:0 16px 48px rgba(0,0,0,.55);padding:12px;font:13px system-ui}' +
    '.sev-cp-head{display:flex;align-items:center;gap:10px;margin-bottom:10px}.sev-cp-preview{flex:1;height:26px;border-radius:6px;border:1px solid #363a45}' +
    '.sev-cp-close{background:transparent;border:0;color:#d1d4dc;font-size:16px;cursor:pointer;min-width:36px;min-height:36px}' +
    '.sev-cp-grid{display:grid;grid-template-columns:repeat(14,1fr);gap:3px}' +
    '.sev-sw{aspect-ratio:1;border:1px solid rgba(255,255,255,.14);border-radius:4px;cursor:pointer;padding:0;min-height:18px}' +
    '.sev-cp-label{color:#787b86;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;margin:12px 0 6px}' +
    '.sev-cp-grads{display:grid;grid-template-columns:repeat(5,1fr);gap:5px}.sev-grad{height:26px;border:1px solid rgba(255,255,255,.16);border-radius:6px;cursor:pointer}' +
    '.sev-cp-recent{display:flex;flex-wrap:wrap;gap:5px}.sev-cp-recent .sev-sw{width:26px;height:26px}.sev-cp-none{color:#787b86}' +
    '.sev-cp-row{display:flex;align-items:center;gap:8px;margin-top:12px}.sev-cp-row input[type=range]{flex:1;accent-color:#2962ff}' +
    '.sev-cp-hex{flex:1;min-width:0;background:#2a2e39;border:1px solid #363a45;border-radius:6px;color:#d1d4dc;padding:8px}' +
    '.sev-cp-apply,.sev-cp-native{background:#2962ff;color:#fff;border:0;border-radius:6px;padding:8px 11px;cursor:pointer;font-weight:600}.sev-cp-native{background:#2a2e39}';
  document.head.appendChild(cpStyle);
  enhanceColors();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => enhanceColors());
  new MutationObserver(() => enhanceColors()).observe(document.documentElement, { childList: true, subtree: true });

  return { esc, api, setColorValue, enhanceColors, populateTimeZones, allTimeZones, showMsg, handleError, setupMessage, fmtMoney, addPasswordToggles, initNav, track, attribution, copyText };
})();
