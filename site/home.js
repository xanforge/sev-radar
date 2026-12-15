'use strict';
(async () => {
  const { esc, api, fmtMoney } = window.SEV;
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
    document.getElementById('plans').innerHTML = plans.map(p => `
      <div class="card"><h3>${esc(p.name)}</h3>
      <div class="price">${p.prices[billing][cur] === 0 ? fmtMoney(0, cur) : fmtMoney(p.prices[billing][cur], cur)}</div>
      <p class="small">${esc(p.tagline)} · per ${billing === 'monthly' ? 'month' : 'quarter'}</p>
      <ul>${p.features.map(f => `<li>${esc(f)}</li>`).join('')}</ul>
      ${p.id === 'free'
        ? '<a class="btn ghost" href="https://t.me/BlxkheartedSEV" target="_blank" rel="noopener">Join public group</a>'
        : `<a class="btn" href="/dashboard?plan=${esc(p.id)}&billing=${billing}&currency=${cur}">Choose ${esc(p.name)}</a>`}
      </div>`).join('');
  };
  const pr = await api('/api/plans');
  if (pr.ok) {
    plans = pr.data.plans;
    document.getElementById('pricing-note').textContent =
      (pr.data.launchPricing ? 'Launch pricing. ' : '') + pr.data.note + ' ' + pr.data.payment;
    renderPlans();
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
    const r = await api('/api/waitlist', { method: 'POST', body: { contact } });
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
