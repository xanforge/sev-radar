'use strict';
/* SEV Radar install layer: service worker registration, beforeinstallprompt
   capture (Windows/Linux/Android Chrome & Edge), iOS Add to Home Screen
   guidance (Safari has no install prompt API), honest offline banner.
   Dismissal is remembered for 14 days — no nagging. */
window.SEVInstall = (() => {
  const DISMISS_KEY = 'sev-install-dismissed-at';
  const DISMISS_DAYS = 14;
  let deferredPrompt = null;

  const isStandalone = () =>
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true;
  const isIOS = () =>
    /iphone|ipad|ipod/i.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isIOSSafari = () => isIOS() && /safari/i.test(navigator.userAgent) &&
    !/crios|fxios|edgios/i.test(navigator.userAgent);
  const dismissedRecently = () => {
    try {
      const at = Number(localStorage.getItem(DISMISS_KEY) || 0);
      return at > 0 && (Date.now() - at) < DISMISS_DAYS * 24 * 60 * 60 * 1000;
    } catch { return false; }
  };
  const rememberDismissal = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* private mode */ }
  };

  if ('serviceWorker' in navigator &&
      (location.protocol === 'https:' || location.hostname === 'localhost')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
        /* install is an enhancement; the site works without it */
      });
    });
  }

  function banner() {
    if (document.getElementById('sev-install-banner')) return null;
    const el = document.createElement('div');
    el.id = 'sev-install-banner';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Install SEV Radar');
    el.innerHTML =
      '<img src="/icons/icon-192.png" alt="" width="40" height="40">' +
      '<div class="sev-install-text"><b>Install SEV Radar</b>' +
      '<span id="sev-install-sub">Full-screen app, same account and plan.</span></div>' +
      '<button type="button" id="sev-install-btn">Install</button>' +
      '<a id="sev-install-help" href="/download">How</a>' +
      '<button type="button" id="sev-install-close" aria-label="Dismiss install banner">✕</button>';
    const style = document.createElement('style');
    style.textContent =
      '#sev-install-banner{position:fixed;left:12px;right:12px;bottom:calc(12px + env(safe-area-inset-bottom));z-index:1250;max-width:520px;margin:0 auto;display:flex;align-items:center;gap:12px;background:rgba(16,20,30,.97);color:#e8ecf4;border:1px solid rgba(255,255,255,.16);border-radius:16px;padding:12px 14px;box-shadow:0 16px 48px rgba(0,0,0,.55);font:14px system-ui}' +
      '#sev-install-banner img{border-radius:10px;flex:0 0 auto}' +
      '.sev-install-text{flex:1;min-width:0;display:flex;flex-direction:column}' +
      '.sev-install-text span{color:#9aa7bd;font-size:12.5px}' +
      '#sev-install-btn{background:#ff3355;color:#fff;border:0;border-radius:999px;padding:10px 18px;font-weight:800;cursor:pointer;min-height:44px}' +
      '#sev-install-help{color:#9aa7bd;font-weight:700;text-decoration:none;padding:10px 4px}' +
      '#sev-install-close{background:transparent;border:0;color:#9aa7bd;font-size:16px;cursor:pointer;min-width:40px;min-height:44px}' +
      '#sev-offline-banner{position:fixed;top:0;left:0;right:0;z-index:1260;background:#5a4a1f;color:#ffe9a8;text-align:center;padding:calc(8px + env(safe-area-inset-top)) 12px 8px;font:600 13px system-ui}' +
      '@media (min-width:900px){#sev-install-banner{left:auto;right:18px;margin:0}}';
    document.head.appendChild(style);
    document.body.appendChild(el);
    el.querySelector('#sev-install-close').addEventListener('click', () => {
      rememberDismissal(); el.remove();
    });
    return el;
  }

  function showBanner(mode) {
    if (isStandalone() || dismissedRecently()) return;
    if (/^\/(admin|checkout)/.test(location.pathname)) return;
    const el = banner();
    if (!el) return;
    const btn = el.querySelector('#sev-install-btn');
    const sub = el.querySelector('#sev-install-sub');
    if (mode === 'ios') {
      sub.textContent = 'Tap Share, then “Add to Home Screen”.';
      btn.textContent = 'Show me';
      btn.addEventListener('click', () => { location.href = '/download#ios'; });
    } else {
      btn.addEventListener('click', async () => {
        if (!deferredPrompt) { location.href = '/download'; return; }
        deferredPrompt.prompt();
        try {
          const choice = await deferredPrompt.userChoice;
          if (choice && choice.outcome !== 'accepted') rememberDismissal();
        } catch { /* prompt dismissed */ }
        deferredPrompt = null;
        el.remove();
      });
    }
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event;
    setTimeout(() => showBanner('prompt'), 3500);
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    const el = document.getElementById('sev-install-banner');
    if (el) el.remove();
    try { localStorage.removeItem(DISMISS_KEY); } catch { /* ignore */ }
    if (window.SEV && window.SEV.track) window.SEV.track('pwa_installed');
  });

  function init() {
    // iOS Safari: no prompt API — guide, once, without nagging.
    if (isIOSSafari() && !isStandalone()) setTimeout(() => showBanner('ios'), 3500);
    // Honest offline state: cached shell may load, prices are not live.
    const setOffline = offline => {
      let bar = document.getElementById('sev-offline-banner');
      if (offline && !bar) {
        bar = document.createElement('div');
        bar.id = 'sev-offline-banner';
        bar.setAttribute('role', 'status');
        bar.textContent = 'Offline — showing the saved app shell. Prices and alerts are paused, not live.';
        document.body.appendChild(bar);
      } else if (!offline && bar) bar.remove();
    };
    window.addEventListener('offline', () => setOffline(true));
    window.addEventListener('online', () => setOffline(false));
    if (!navigator.onLine) setOffline(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  return {
    isStandalone, isIOS, isIOSSafari,
    canPrompt: () => !!deferredPrompt,
    prompt: async () => {
      if (!deferredPrompt) return { outcome: 'unavailable' };
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      deferredPrompt = null;
      return choice;
    },
  };
})();
