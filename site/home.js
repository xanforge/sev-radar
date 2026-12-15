'use strict';
(async () => {
  const { esc, api, fmtMoney, track, attribution } = window.SEV;
  track('page_view');
  document.querySelectorAll('[data-track]').forEach(a => a.addEventListener('click', () => track(a.dataset.track)));
  // Stats
  const stats = await api('/api/stats');
  const d = stats.data;
  document.getElementById('stats-note').textContent = d.note || '';
  const cards = [
    ['Alerts posted', d.alerts ?? 0], ['Wins', d.wins ?? 0], ['Losses', d.losses ?? 0],
    ['Open', d.open ?? 0],
    ['Win rate', d.sample_too_small || d.winRate == null ? 'Not quoted yet' : Math.round(d.winRate * 100) + '%'],
  ];
  document.getElementById('stats-grid').innerHTML = cards.map(([k, v]) =>
    `<div class="card"><h3>${esc(k)}</h3><div class="price">${esc(v)}</div></div>`).join('');

  // Plans
  let plans = [];
  const renderPlans = () => {
    const cur = document.getElementById('currency').value;
    const billing = document.getElementById('billing').value;
    document.getElementById('plans').innerHTML = plans.map(p => {
      const price = p.prices[billing][cur];
      const save = billing === 'quarterly' && p.prices.monthly[cur] > 0
        ? Math.round((1 - price / (p.prices.monthly[cur] * 3)) * 100) : 0;
      const perMonth = billing === 'quarterly' && price > 0
        ? ' · ' + fmtMoney(Math.round(price / 3), cur) + '/mo equivalent' : '';
      return `
      <div class="card"><h3>${esc(p.name)}${p.id === 'radar' ? ' <span class="pill wait">Most popular</span>' : ''}${save ? ` <span class="pill wait">Save ${save}%</span>` : ''}</h3>
      <div class="price">${fmtMoney(price, cur)}</div>
      <p class="small">${esc(p.tagline)} · per ${billing === 'monthly' ? 'month' : 'quarter (90 days)'}${perMonth} · no auto-renew</p>
      <ul>${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      ${p.id === 'free'
        ? '<a class="btn ghost" href="/chart">Open free chart</a> <a class="btn ghost" href="https://t.me/BlxkheartedSEV" target="_blank" rel="noopener">Public proof</a>'
        : `<a class="btn" data-plan="${esc(p.id)}" href="/dashboard?plan=${esc(p.id)}&billing=${billing}&currency=${cur}">Choose ${esc(p.name)}</a>
           <p class="small">Or <a href="/login?mode=register" data-trial="1">start the 7-day free trial</a> first — no card.</p>`}
      </div>`;
    }).join('');
    document.querySelectorAll('[data-plan]').forEach(a => a.addEventListener('click', () => track('plan_click')));
    document.querySelectorAll('[data-trial]').forEach(a => a.addEventListener('click', () => track('trial_click')));
  };
  const pr = await api('/api/plans');
  if (pr.ok) {
    plans = pr.data.plans;
    document.getElementById('pricing-note').textContent =
      (pr.data.launchPricing ? 'Launch pricing. ' : '') + pr.data.note + ' ' + pr.data.payment;
    renderPlans(); track('pricing_view');
    document.getElementById('currency').addEventListener('change', renderPlans);
    document.getElementById('billing').addEventListener('change', renderPlans);
  } else {
    document.getElementById('pricing-note').textContent = 'Pricing could not be loaded right now.';
  }

  // Waitlist
  const count = await api('/api/waitlist');
  if (count.ok) document.getElementById('wlcount').textContent = count.data.count + ' already on the list.';
  document.getElementById('wl').addEventListener('submit', async e => {
    e.preventDefault();
    const msg = document.getElementById('wlmsg');
    const contact = document.getElementById('contact').value.trim();
    const a = attribution();
    const r = await api('/api/waitlist', { method: 'POST', body: { contact, interest: document.getElementById('wl-interest').value, source: a.source, ref: a.ref } });
    if (r.ok) {
      msg.textContent = r.data.alreadyJoined
        ? 'You are already on the waitlist — no duplicate added.'
        : 'You are on the waitlist. Watch the public Telegram group for launch updates.';
      document.getElementById('wlcount').textContent = r.data.count + ' already on the list.';
    } else if (r.data.error === 'setup_required') {
      msg.textContent = window.SEV.setupMessage(r.data);
    } else {
      msg.textContent = 'Could not join: ' + (r.data.error || r.status) + '. Use a valid email or @telegram handle.';
    }
  });
})();
