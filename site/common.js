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
  const fmtMoney = (amount, currency) => currency === 'NGN'
    ? '₦' + Number(amount).toLocaleString('en-NG')
    : '$' + Number(amount).toLocaleString('en-US');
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
      '#sev-nav-close{width:40px;height:40px;border-radius:10px;border:1px solid rgba(255,255,255,.16);background:transparent;color:inherit;font-size:20px;cursor:pointer}' +
      '#sev-nav-drawer nav{display:flex;flex-direction:column;gap:6px;overflow-y:auto}' +
      '#sev-nav-drawer nav a{display:flex;align-items:center;gap:10px;padding:13px 14px;border-radius:12px;color:#e8ecf4;text-decoration:none;font-size:16px;border:1px solid transparent}' +
      '#sev-nav-drawer nav a:hover,#sev-nav-drawer nav a:focus-visible{background:rgba(255,255,255,.07)}' +
      '#sev-nav-drawer nav a.active{background:rgba(255,51,85,.14);border-color:rgba(255,51,85,.45)}' +
      '#sev-nav-drawer .sev-nav-foot{margin-top:auto;padding-top:14px;border-top:1px solid rgba(255,255,255,.1);font-size:12px;color:#9aa4b5}' +
      '@media (min-width:900px){#sev-burger{top:14px;right:18px}}';
    document.head.appendChild(style);

    const here = location.pathname.replace(/\/+$/, '') || '/';
    const links = [
      ['/', '🏠 Home'], ['/chart', '📈 Chart'], ['/dashboard', '🧭 Dashboard'],
      ['/#pricing', '💎 Pricing'], ['/#proof', '🧾 Proof'],
    ];
    const burger = document.createElement('button');
    burger.id = 'sev-burger'; burger.type = 'button';
    burger.setAttribute('aria-label', 'Open navigation menu');
    burger.setAttribute('aria-haspopup', 'true');
    burger.setAttribute('aria-expanded', 'false');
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
      '<a href="/admin" id="sev-nav-admin" style="display:none">🛠 Admin</a>' +
      '<a href="/login" id="sev-nav-login">🔐 Login</a>' +
      '<a href="/login?mode=register" id="sev-nav-register">✨ Register</a>' +
      '<a href="#" id="sev-nav-logout" style="display:none">🚪 Log out</a>' +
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

  return { esc, api, populateTimeZones, allTimeZones, showMsg, handleError, setupMessage, fmtMoney, addPasswordToggles, initNav };
})();
