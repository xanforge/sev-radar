'use strict';
(async () => {
  const { esc, api, showMsg, handleError, fmtMoney, track, attribution, copyText } = window.SEV;
  const msg = document.getElementById('msg');
  const me = await api('/api/auth/me');
  if (!me.ok) {
    if (me.data.error === 'setup_required') { showMsg(msg, window.SEV.setupMessage(me.data), 'warn'); document.getElementById('who').textContent = ''; return; }
    location.href = '/login'; return;
  }
  const user = me.data.user;
  const isOwner = user.role === 'owner';
  document.getElementById('who').textContent = user.email + (user.verified ? ' · email verified' : ' · email not verified yet') + (user.role !== 'user' ? ' · ' + user.role : '');
  if (user.role === 'admin' || isOwner) document.getElementById('admin-link').style.display = '';
  if (isOwner) {
    // Owner has lifetime Pro free: no buy/renew or code redemption UI.
    document.getElementById('buy-section').style.display = 'none';
    document.getElementById('redeem-section').style.display = 'none';
  }
  if (!user.verified) {
    const box = document.createElement('div');
    box.className = 'card'; box.style.margin = '14px 0';
    box.innerHTML = '<h3>Verify your email</h3><p class="small">Enter the 6-digit code sent to your email, or request a new code.</p>' +
      '<div class="row" style="max-width:560px"><input id="verify-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="123456" aria-label="Email verification code">' +
      '<button class="btn" id="verify-email-code" style="flex:0 0 auto">Verify</button>' +
      '<button class="btn ghost" id="resend-verification" style="flex:0 0 auto">Resend code</button></div>';
    document.getElementById('who').after(box);
    box.querySelector('#verify-email-code').onclick = async () => {
      const code = box.querySelector('#verify-code').value.replace(/\D/g, '');
      const r = await api('/api/auth/verify', { method: 'POST', body: { email: user.email, code } });
      if (r.ok) { showMsg(msg, 'Email verified.', 'ok'); setTimeout(() => location.reload(), 700); }
      else handleError(msg, r);
    };
    box.querySelector('#resend-verification').onclick = async () => {
      const r = await api('/api/auth/resend-verification', { method: 'POST', body: {} });
      if (r.ok) showMsg(msg, r.data.verificationNote || 'Done.', r.data.verification === 'email_sent' ? 'ok' : 'warn');
      else handleError(msg, r);
    };
  }
  const sub = user.subscription;
  document.getElementById('sub').innerHTML = isOwner || sub.status === 'lifetime'
    ? '<strong>👑 Owner — Lifetime Pro</strong><p class="small">Free forever, never expires. Full admin access.</p>' +
      '<p><a class="btn" href="/admin">Open Admin</a></p>'
    : sub.active
      ? `<strong>${esc(sub.plan)}</strong> · ${esc(sub.status)}<p class="small">Expires ${esc(new Date(sub.expiresAt).toLocaleDateString())} · ${sub.daysLeft} day(s) left${sub.status === 'grace' ? ' · in grace period' : ''}</p>`
      : `<strong>Free</strong><p class="small">${sub.status === 'expired' ? 'Your subscription expired — renew below.' : 'Public proof group access. Upgrade below for real-time private alerts.'}</p>`;

  // Trial + referral
  if (!isOwner && !user.trialUsed && !sub.active) {
    document.getElementById('trial-section').style.display = '';
    document.getElementById('start-trial').onclick = async () => {
      track('trial_click');
      const r = await api('/api/trial/start', { method: 'POST', body: {} });
      if (r.ok) { showMsg(msg, r.data.note, 'ok'); setTimeout(() => location.reload(), 1200); }
      else handleError(msg, r);
    };
  }
  const ref = await api('/api/referral');
  if (ref.ok) {
    const d = ref.data.referral;
    const link = location.origin + d.link;
    document.getElementById('referral-link').value = link;
    document.getElementById('referral-rule').textContent = d.rule;
    document.getElementById('referral-stats').textContent =
      d.referredCount + ' registered with your link · ' + d.rewardedCount + ' paid · ' + d.daysEarned + ' bonus day(s) earned.';
    document.getElementById('copy-referral').onclick = e => { copyText(link, e.target); track('share_click'); };
  }

  // Telegram card
  const tg = document.getElementById('tg');
  tg.innerHTML = (user.telegram.linked
    ? `<p>Linked${user.telegram.username ? ' as @' + esc(user.telegram.username) : ''}.</p>`
    : '<p>Not linked yet. Generate a code, then send it to @BlxkheartedSEVRadarBot.</p>') +
    '<button class="btn ghost" id="link-code">Generate link code</button> ' +
    '<button class="btn" id="invite">Get private group invite</button><div id="tg-result"></div>';
  document.getElementById('link-code').onclick = async () => {
    const r = await api('/api/telegram/link-code', { method: 'POST', body: {} });
    const el = document.getElementById('tg-result');
    if (r.ok) el.innerHTML = `<p>Send this to <a href="https://t.me/BlxkheartedSEVRadarBot" target="_blank" rel="noopener">@BlxkheartedSEVRadarBot</a> within ${r.data.expiresInMinutes} minutes:</p><pre>/link ${esc(r.data.code)}</pre>`;
    else handleError(msg, r);
  };
  document.getElementById('invite').onclick = async () => {
    const r = await api('/api/telegram/invite', { method: 'POST', body: {} });
    const el = document.getElementById('tg-result');
    if (r.ok) el.innerHTML = `<p><a class="btn" href="${esc(r.data.inviteLink)}" target="_blank" rel="noopener">Join private group</a></p><p class="small">${esc(r.data.note)}</p>`;
    else if (r.data.error === 'setup_required') showMsg(msg, r.data.message, 'warn');
    else handleError(msg, r);
  };

  // Plans preview + order creation
  const params = new URLSearchParams(location.search);
  if (params.get('plan')) document.getElementById('plan').value = params.get('plan');
  if (params.get('billing')) document.getElementById('billing').value = params.get('billing');
  if (params.get('currency')) document.getElementById('currency').value = params.get('currency');
  let plans = [];
  const preview = () => {
    const p = plans.find(x => x.id === document.getElementById('plan').value);
    if (!p) return;
    const cur = document.getElementById('currency').value, b = document.getElementById('billing').value;
    document.getElementById('price-preview').textContent = `Launch price: ${fmtMoney(p.prices[b][cur], cur)} / ${b === 'monthly' ? 'month' : 'quarter'}`;
  };
  const pr = await api('/api/plans');
  let squadConfigured = false;
  if (pr.ok) { plans = pr.data.plans; squadConfigured = !!pr.data.squadConfigured; preview(); }
  // Squad hosted-checkout callback: verify server-side before trusting it.
  if (params.get('squad_ref')) {
    const vr = await api('/api/payments/squad/verify', { method: 'POST', body: { reference: params.get('squad_ref') } });
    if (vr.ok && vr.data.paid) { showMsg(msg, 'Squad payment verified — subscription active. Reloading…', 'ok'); setTimeout(() => location.href = '/dashboard', 1200); }
    else if (vr.ok) showMsg(msg, vr.data.note || 'Payment not confirmed yet — do not pay twice.', 'warn');
    else handleError(msg, vr);
  }
  ['plan', 'billing', 'currency'].forEach(id => document.getElementById(id).addEventListener('change', preview));

  const loadOrders = async () => {
    const r = await api('/api/orders');
    const el = document.getElementById('orders');
    if (!r.ok) { el.textContent = 'Could not load orders.'; return; }
    if (!r.data.orders.length) { el.innerHTML = '<p class="small">No orders yet.</p>'; return; }
    el.innerHTML = r.data.orders.map(o => `
      <div class="card" style="margin:10px 0"><strong>${esc(o.reference)}</strong> · ${esc(o.plan)} ${esc(o.billing)} ·
      ${fmtMoney(o.amount, o.currency)} · <span class="pill wait">${esc(o.checkoutState || o.status)}</span>
      <span class="small">${esc(new Date(o.createdAt).toLocaleString())}</span>
      <p><a class="btn ghost" href="${esc(o.checkoutPath || ('/checkout/' + o.id))}">${o.receiptAvailable ? 'View receipt' : 'Open checkout'}</a></p>
      ${o.reviewNote ? `<p class="small">Admin note: ${esc(o.reviewNote)}</p>` : ''}
      ${['awaiting_payment', 'awaiting_payment_details'].includes(o.status) && o.currency === 'NGN' ? `
      <p><button class="btn squad-pay" data-id="${esc(o.id)}" ${squadConfigured ? '' : 'disabled'}>Pay with Squad (card / transfer / USSD)</button>
      <span class="small">${squadConfigured ? 'Hosted checkout; access activates after server-side verification. Education only, no profit promises.' : 'Squad checkout not configured yet — use bank transfer + proof below.'}</span></p>` : ''}
      ${['awaiting_payment', 'awaiting_payment_details', 'proof_submitted'].includes(o.status) ? `
      <form class="proof-form" data-id="${esc(o.id)}">
        <div class="row">
          <label>Sender name (as on transfer)<input name="sender_name" required value="${esc(o.proof?.sender_name || '')}"></label>
          <label>Amount paid<input name="amount_paid" type="number" step="any" required value="${esc(o.proof?.amount_paid || o.amount)}"></label>
        </div>
        <div class="row">
          <label>Transfer reference / session ID<input name="transfer_reference" required value="${esc(o.proof?.transfer_reference || '')}"></label>
          <label>Paid at<input name="paid_at" type="datetime-local" value="${esc(o.proof?.paid_at ? o.proof.paid_at.slice(0, 16) : '')}"></label>
        </div>
        <label>Note (optional)<input name="note" value="${esc(o.proof?.note || '')}"></label>
        <button class="btn" type="submit">${o.proof ? 'Update proof' : 'Submit proof of payment'}</button>
        <p class="small">Never enter BVN or card details here.</p>
      </form>` : ''}
      </div>`).join('');
    el.querySelectorAll('.squad-pay').forEach(b => b.onclick = async () => {
      b.disabled = true;
      const r2 = await api('/api/orders/' + b.dataset.id + '/squad-checkout', { method: 'POST', body: {} });
      if (r2.ok && r2.data.checkoutUrl) { location.href = r2.data.checkoutUrl; }
      else { b.disabled = false; handleError(msg, r2); }
    });
    el.querySelectorAll('.proof-form').forEach(f => f.addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(f);
      const r2 = await api('/api/orders/' + f.dataset.id + '/proof', { method: 'POST', body: {
        sender_name: fd.get('sender_name'), amount_paid: Number(fd.get('amount_paid')),
        transfer_reference: fd.get('transfer_reference'),
        paid_at: fd.get('paid_at') ? new Date(fd.get('paid_at')).toISOString() : '',
        note: fd.get('note'),
      } });
      if (r2.ok) { showMsg(msg, r2.data.note, 'ok'); loadOrders(); } else handleError(msg, r2);
    }));
  };
  if (!isOwner) loadOrders();

  document.getElementById('create-order').onclick = async () => {
    const r = await api('/api/orders', { method: 'POST', body: {
      plan: document.getElementById('plan').value,
      billing: document.getElementById('billing').value,
      currency: document.getElementById('currency').value,
      source: attribution().source,
    } });
    const el = document.getElementById('order-result');
    if (!r.ok) return handleError(msg, r);
    const i = r.data.paymentInstructions, o = r.data.order;
    track('order_created');
    const fields = i.ready ? [
      ['Method', i.method], ['Bank', i.bank], ['Account name', i.accountName],
      ['Account number', i.accountNumber], ['IBAN', i.iban], ['Sort code', i.sortCode],
      ['SWIFT/BIC', i.swift], ['Account type', i.accountType],
      ['ACH routing', i.achRouting], ['Wire routing', i.wireRouting],
      ['Bank address', i.bankAddress], ['Narration / reference (use exactly)', i.narration],
    ].filter(([, v]) => v) : [];
    el.innerHTML = `<div class="msg ${i.ready ? 'ok' : 'warn'}">
      <strong>Order ${esc(o.reference)}</strong> — ${fmtMoney(o.amount, o.currency)}${o.expiresAt ? ' · pay by ' + esc(new Date(o.expiresAt).toLocaleString()) : ''}<br>
      ${i.ready
        ? fields.map(([k, v]) => `${esc(k)}: <code>${esc(v)}</code> <button class="btn ghost" data-copy="${esc(v)}" style="padding:2px 10px">Copy</button>`).join('<br>') +
          `<br>${esc(i.note)}<br><strong>Safety:</strong> only pay the details shown here for this order. We never ask for BVN, card details or payment to a personal chat.`
        : esc(i.note)}
      <br>${esc(r.data.next)}<br><a class="btn" href="${esc(r.data.checkoutPath || ('/checkout/' + o.id))}">Open SEV Radar checkout</a></div>`;
    el.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy, b));
    loadOrders();
  };

  document.getElementById('redeem').onclick = async () => {
    const r = await api('/api/codes/redeem', { method: 'POST', body: { code: document.getElementById('code').value } });
    if (r.ok) { showMsg(msg, r.data.note || `Code redeemed: ${r.data.plan} +${r.data.daysAdded} days. Reloading…`, 'ok'); setTimeout(() => location.reload(), 1200); }
    else handleError(msg, r);
  };

  // Preferences
  const prefs = await api('/api/preferences');
  if (prefs.ok) {
    const p = prefs.data.preferences;
    document.getElementById('pref-markets').value = p.markets.join(', ');
    document.getElementById('pref-categories').value = p.categories.join(', ');
    document.getElementById('pref-grade').value = p.minGrade;
    document.getElementById('pref-rr').value = p.minRR;
    document.getElementById('pref-buy').checked = p.directions.includes('buy');
    document.getElementById('pref-sell').checked = p.directions.includes('sell');
    document.getElementById('pref-tg').checked = p.telegramAlerts;
    document.getElementById('pref-quiet').checked = p.quietHours.enabled;
    document.getElementById('pref-qstart').value = p.quietHours.start;
    document.getElementById('pref-qend').value = p.quietHours.end;
    document.getElementById('pref-tz').value = p.quietHours.timezone;
  }
  document.getElementById('prefs-form').addEventListener('submit', async e => {
    e.preventDefault();
    const list = id => document.getElementById(id).value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const directions = [];
    if (document.getElementById('pref-buy').checked) directions.push('buy');
    if (document.getElementById('pref-sell').checked) directions.push('sell');
    const r = await api('/api/preferences', { method: 'PUT', body: { preferences: {
      markets: list('pref-markets'),
      categories: document.getElementById('pref-categories').value.split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
      minGrade: document.getElementById('pref-grade').value,
      minRR: Number(document.getElementById('pref-rr').value),
      directions, telegramAlerts: document.getElementById('pref-tg').checked,
      quietHours: { enabled: document.getElementById('pref-quiet').checked,
        start: document.getElementById('pref-qstart').value, end: document.getElementById('pref-qend').value,
        timezone: document.getElementById('pref-tz').value },
    } } });
    if (r.ok) showMsg(msg, 'Preferences saved.', 'ok'); else handleError(msg, r);
  });

  document.getElementById('logout').onclick = async e => {
    e.preventDefault();
    await api('/api/auth/logout', { method: 'POST', body: {} });
    location.href = '/';
  };
})();
