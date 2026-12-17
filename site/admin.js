'use strict';
(async () => {
  const { esc, api, showMsg, handleError, fmtMoney } = window.SEV;
  const msg = document.getElementById('msg');
  const me = await api('/api/auth/me');
  if (!me.ok || !['admin', 'owner'].includes(me.data.user.role)) {
    document.getElementById('who').textContent = 'Admin access required.';
    if (me.ok) showMsg(msg, 'Your account is not an admin.', 'err');
    else if (me.data.error === 'setup_required') showMsg(msg, window.SEV.setupMessage(me.data), 'warn');
    else location.href = '/login';
    return;
  }
  const isOwner = me.data.user.role === 'owner';
  document.getElementById('who').textContent = me.data.user.email + ' · ' + me.data.user.role +
    (isOwner ? ' · lifetime Pro' : ' · permissions: ' + (me.data.user.permissions || []).join(', '));

  const ov = await api('/api/admin/overview');
  if (ov.ok) {
    const d = ov.data;
    const rev = Object.entries(d.revenueVerified).map(([c, a]) => fmtMoney(a, c)).join(' + ') || '—';
    document.getElementById('overview').innerHTML = [
      ['Users', d.users], ['Waitlist', d.waitlist], ['Orders pending proof review', d.ordersPending],
      ['Active subs', d.activeSubs], ['Verified revenue', rev], ['Codes issued', d.codes],
      ['MRR estimate (USD list)', '$' + (d.mrrUsdEstimate ?? 0)],
      ['Trials started', d.trialsStarted ?? 0],
      ['Referrals rewarded', (d.referrals || {}).rewarded ?? 0],
    ].map(([k, v]) => `<div class="card"><h3>${esc(k)}</h3><div class="price">${esc(v)}</div></div>`).join('');
    const moneyMap = m => Object.entries(m || {}).map(([c, a]) => fmtMoney(a, c)).join(' + ') || '—';
    const rows = (obj, fmt) => Object.entries(obj || {}).map(([k, v]) =>
      `<tr><td>${esc(k)}</td><td>${esc(fmt ? fmt(v) : v)}</td></tr>`).join('') || '<tr><td colspan="2">—</td></tr>';
    document.getElementById('revenue-detail').innerHTML = `
      <div class="grid">
      <div class="card"><h3>Revenue by plan (verified only)</h3><table><tbody>${rows(d.revenueByPlan, moneyMap)}</tbody></table>
      <p class="small">Pending order value: ${esc(moneyMap(d.pendingValue))} · Verified orders: ${esc(d.verifiedOrders ?? 0)}/${esc(d.ordersTotal)}</p></div>
      <div class="card"><h3>Orders by status</h3><table><tbody>${rows(d.ordersByStatus)}</tbody></table>
      <p class="small">Active by plan: ${esc(Object.entries(d.activeByPlan || {}).map(([k, v]) => k + ' ' + v).join(' · ') || '—')}</p></div>
      <div class="card"><h3>Checkout by method</h3><table><tbody>
      <tr><td>Selar orders (all / verified)</td><td>${esc(d.ordersByMethod?.selar ?? 0)} / ${esc(d.verifiedByMethod?.selar ?? 0)}</td></tr>
      <tr><td>Squad orders (all / verified)</td><td>${esc(d.ordersByMethod?.squad ?? 0)} / ${esc(d.verifiedByMethod?.squad ?? 0)}</td></tr>
      <tr><td>Manual/Grey orders (all / verified)</td><td>${esc(d.ordersByMethod?.manual ?? 0)} / ${esc(d.verifiedByMethod?.manual ?? 0)}</td></tr>
      ${rows(d.ordersByCheckoutState)}
      </tbody></table>
      <p class="small">Buyer states: pending · processing/verifying · paid · failed · expired.</p></div>
      <div class="card"><h3>NGN revenue (verified)</h3><table><tbody>
      <tr><td>Gross NGN</td><td>${esc(fmtMoney(d.ngn?.gross ?? 0, 'NGN'))}</td></tr>
      <tr><td>via Selar</td><td>${esc(fmtMoney(d.ngn?.selarGross ?? 0, 'NGN'))}</td></tr>
      <tr><td>via Squad</td><td>${esc(fmtMoney(d.ngn?.squadGross ?? 0, 'NGN'))}</td></tr>
      <tr><td>via manual/Grey</td><td>${esc(fmtMoney(d.ngn?.manualGross ?? 0, 'NGN'))}</td></tr>
      <tr><td>Estimated Squad fees</td><td>−${esc(fmtMoney(d.ngn?.estimatedSquadFees ?? 0, 'NGN'))}</td></tr>
      <tr><td>Estimated net NGN</td><td><strong>${esc(fmtMoney(d.ngn?.estimatedNet ?? 0, 'NGN'))}</strong></td></tr>
      </tbody></table>
      <p class="small">${esc(d.ngn?.feeBasis || 'Fees are estimates only.')}</p>
      <p class="small">Virtual accounts: ${esc(d.virtualAccounts?.status || 'not_yet_available')} (${esc(d.virtualAccounts?.assigned ?? 0)} assigned). ${esc(d.virtualAccounts?.note || '')}</p></div>
      <div class="card"><h3>Funnel (aggregate, no PII)</h3><table><tbody>${rows(d.funnel)}</tbody></table>
      <p class="small">Pricing→order ${esc(d.conversion?.pricingToOrderPct ?? '—')}% · Order→verified ${esc(d.conversion?.orderToVerifiedPct ?? '—')}% · Register→order ${esc(d.conversion?.registerToOrderPct ?? '—')}%</p></div>
      <div class="card"><h3>Waitlist interest / sources</h3><table><tbody>${rows(d.waitlistInterest)}</tbody></table>
      <p class="small">Sources: ${esc(Object.keys(d.funnelSources || {}).join(', ') || 'none yet — share links with ?utm_source=telegram etc.')}</p></div>
      </div>`;
  } else handleError(msg, ov);

  const loadOrders = async () => {
    const r = await api('/api/admin/orders');
    const el = document.getElementById('orders');
    if (!r.ok) { el.textContent = 'No access to orders (payments permission) or load failed.'; return; }
    el.innerHTML = r.data.orders.length ? r.data.orders.map(o => `
      <div class="card" style="margin:10px 0"><strong>${esc(o.reference)}</strong> · ${esc(o.email)} · ${esc(o.plan)} ${esc(o.billing)} ·
      ${fmtMoney(o.amount, o.currency)} · <span class="pill wait">${esc(o.checkoutState || o.status)}</span>
      ${o.paymentMethod ? '· ' + esc(o.paymentMethod) : ''}${o.squad ? ' · Squad ' + esc(o.squad.status) + (o.squad.channel ? '/' + esc(o.squad.channel) : '') : ''}
      ${o.selar ? ' · Selar ' + esc(o.selar.status) + (o.selar.orderId ? ' ' + esc(o.selar.orderId) : '') : ''}
      ${o.proof ? `<p class="small">Proof${o.proof.method ? ' (' + esc(o.proof.method) + ')' : ''}: ${esc(o.proof.sender_name)} paid ${esc(o.proof.amount_paid)} · ref ${esc(o.proof.transfer_reference)} · ${esc(o.proof.paid_at || '')} ${esc(o.proof.note || '')}</p>` : '<p class="small">No proof submitted yet.</p>'}
      ${o.status !== 'verified' ? `<div class="row"><input placeholder="review note" id="note-${esc(o.id)}">
        <button class="btn" data-verify="${esc(o.id)}">Verify + activate</button>
        <button class="btn ghost" data-reject="${esc(o.id)}">Reject</button></div>` : ''}
      </div>`).join('') : '<p class="small">No orders yet.</p>';
    el.querySelectorAll('[data-verify],[data-reject]').forEach(b => b.onclick = async () => {
      const id = b.dataset.verify || b.dataset.reject;
      const action = b.dataset.verify ? 'verify' : 'reject';
      const r2 = await api(`/api/admin/orders/${id}/${action}`, { method: 'POST', body: { note: document.getElementById('note-' + id).value } });
      if (r2.ok) { showMsg(msg, 'Order ' + action + 'd.', 'ok'); loadOrders(); } else handleError(msg, r2);
    });
  };
  loadOrders();

  const loadCodes = async () => {
    const r = await api('/api/admin/codes');
    const el = document.getElementById('codes');
    if (!r.ok) { el.textContent = 'No access to codes (codes permission) or load failed.'; return; }
    el.innerHTML = r.data.codes.length ? `<table><thead><tr><th>Plan</th><th>Days</th><th>Status</th><th>Uses</th><th>Expires</th><th>Redeemed by</th><th></th></tr></thead><tbody>${
      r.data.codes.map(c => `<tr><td>${esc(c.plan)}</td><td>${c.days}</td><td>${esc(c.status)}</td><td>${c.uses}/${c.maxUses}</td>
        <td>${c.expiresAt ? esc(new Date(c.expiresAt).toLocaleDateString()) : '—'}</td>
        <td>${(c.redeemedBy || []).map(x => esc(x.email) + ' ' + esc(new Date(x.at).toLocaleDateString())).join('<br>') || '—'}</td>
        <td>${c.status === 'unused' ? `<button class="btn ghost" data-revoke-code="${esc(c.id)}">Revoke</button>` : ''}</td></tr>`).join('')
    }</tbody></table>` : '<p class="small">No codes yet.</p>';
    el.querySelectorAll('[data-revoke-code]').forEach(b => b.onclick = async () => {
      const r2 = await api('/api/admin/codes/' + b.dataset.revokeCode + '/revoke', { method: 'POST', body: {} });
      if (r2.ok) { showMsg(msg, 'Code revoked.', 'ok'); loadCodes(); } else handleError(msg, r2);
    });
  };
  loadCodes();
  document.getElementById('gen-codes').onclick = async () => {
    const expires = document.getElementById('code-expires').value;
    const r = await api('/api/admin/codes', { method: 'POST', body: {
      plan: document.getElementById('code-plan').value,
      days: Number(document.getElementById('code-days').value),
      count: Number(document.getElementById('code-count').value),
      maxUses: Number(document.getElementById('code-uses').value),
      expiresAt: expires ? new Date(expires + 'T23:59:59').toISOString() : null,
    } });
    if (!r.ok) return handleError(msg, r);
    document.getElementById('new-codes').innerHTML =
      `<div class="msg warn"><strong>Copy now — shown once, stored hashed only:</strong><pre>${r.data.codes.map(esc).join('\n')}</pre>
       <button class="btn ghost" id="copy-codes">Copy codes</button></div>`;
    document.getElementById('copy-codes').onclick = () =>
      navigator.clipboard.writeText(r.data.codes.join('\n')).then(() => showMsg(msg, 'Codes copied.', 'ok'));
    loadCodes();
  };

  const PERMS = ['payments', 'codes', 'users', 'telegram', 'stats'];
  const loadUsers = async () => {
    const r = await api('/api/admin/users');
    const el = document.getElementById('users');
    if (!r.ok) { el.textContent = 'No access to users (users permission) or load failed.'; return; }
    el.innerHTML = r.data.users.map(u => `
      <div class="card" style="margin:10px 0"><strong>${esc(u.email)}</strong> · ${esc(u.role)}${u.disabled ? ' · <span class="pill sell">DISABLED</span>' : ''}
      · ${u.verified ? 'verified' : 'unverified'} · sub: ${esc(u.subscription.plan)}/${esc(u.subscription.status)}${u.subscription.expiresAt ? ' until ' + esc(new Date(u.subscription.expiresAt).toLocaleDateString()) : ''}
      · telegram: ${u.telegram.linked ? '@' + esc(u.telegram.username || 'linked') : 'not linked'}
      <div class="row" style="margin-top:10px">
        ${!u.verified ? `<button class="btn ghost" data-verify-user="${esc(u.id)}">Verify email</button>` : ''}
        ${u.role !== 'owner' ? `<button class="btn ghost" data-disable="${esc(u.id)}" data-state="${u.disabled ? '0' : '1'}">${u.disabled ? 'Enable' : 'Disable'} account</button>` : '<span class="small">Owner — immutable</span>'}
        ${isOwner && u.role !== 'owner' ? `<select id="role-${esc(u.id)}"><option value="user" ${u.role === 'user' ? 'selected' : ''}>user</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>admin</option><option value="owner">owner</option></select>
        <button class="btn ghost" data-role="${esc(u.id)}">Set role</button>` : ''}
      </div>
      ${isOwner && u.role === 'admin' ? `<div class="row">${PERMS.map(p =>
        `<label class="check"><input type="checkbox" data-perm="${esc(u.id)}:${p}" ${(u.permissions || []).includes(p) ? 'checked' : ''}> ${p}</label>`).join('')}
        <button class="btn ghost" data-perms="${esc(u.id)}">Save permissions</button></div>` : ''}
      ${u.role !== 'owner' ? `<div class="row">
        <select id="grant-plan-${esc(u.id)}"><option value="radar">Radar</option><option value="pro">Pro</option></select>
        <input id="grant-days-${esc(u.id)}" type="number" value="30" min="1" max="3650">
        <button class="btn ghost" data-grant="${esc(u.id)}">Grant days</button>
        <button class="btn ghost" data-revoke-sub="${esc(u.id)}">Revoke sub</button></div>` : ''}
      </div>`).join('');
    const post = async (path, body, okText) => {
      const r2 = await api(path, { method: 'POST', body });
      if (r2.ok) { showMsg(msg, okText, 'ok'); loadUsers(); } else handleError(msg, r2);
    };
    el.querySelectorAll('[data-verify-user]').forEach(b => b.onclick = () => post(`/api/admin/users/${b.dataset.verifyUser}/verify`, {}, 'User verified.'));
    el.querySelectorAll('[data-disable]').forEach(b => b.onclick = () => post(`/api/admin/users/${b.dataset.disable}/disable`, { disabled: b.dataset.state === '1' }, 'Account updated.'));
    el.querySelectorAll('[data-role]').forEach(b => b.onclick = () => post(`/api/admin/users/${b.dataset.role}/role`, { role: document.getElementById('role-' + b.dataset.role).value }, 'Role updated.'));
    el.querySelectorAll('[data-perms]').forEach(b => b.onclick = () => {
      const perms = PERMS.filter(p => el.querySelector(`[data-perm="${b.dataset.perms}:${p}"]`).checked);
      post(`/api/admin/users/${b.dataset.perms}/permissions`, { permissions: perms }, 'Permissions saved.');
    });
    el.querySelectorAll('[data-grant]').forEach(b => b.onclick = () => post(`/api/admin/users/${b.dataset.grant}/subscription`,
      { action: 'grant', plan: document.getElementById('grant-plan-' + b.dataset.grant).value, days: Number(document.getElementById('grant-days-' + b.dataset.grant).value) }, 'Subscription granted.'));
    el.querySelectorAll('[data-revoke-sub]').forEach(b => b.onclick = () => post(`/api/admin/users/${b.dataset.revokeSub}/subscription`, { action: 'revoke' }, 'Subscription revoked.'));
  };
  loadUsers();

  const tg = await api('/api/admin/telegram/users');
  document.getElementById('tg-users').innerHTML = tg.ok
    ? (tg.data.users.length ? tg.data.users.map(u => `<div class="card" style="margin:8px 0">${esc(u.email)} · @${esc(u.telegramUsername || '')} · ${esc(u.subscription.status)}
        <button class="btn ghost" data-tg-revoke="${esc(u.id)}">Remove from private group</button></div>`).join('') : '<p class="small">No linked users.</p>')
    : '<p class="small">No access (telegram permission).</p>';
  document.querySelectorAll('[data-tg-revoke]').forEach(b => b.onclick = async () => {
    const r = await api('/api/admin/telegram/revoke', { method: 'POST', body: { userId: b.dataset.tgRevoke } });
    if (r.ok) showMsg(msg, 'Removed from private group.', 'ok'); else handleError(msg, r);
  });

  const loadAudit = async () => {
    const q = new URLSearchParams();
    const a = document.getElementById('audit-action').value.trim();
    const actor = document.getElementById('audit-actor').value.trim();
    const target = document.getElementById('audit-target').value.trim();
    if (a) q.set('action', a); if (actor) q.set('actor', actor); if (target) q.set('target', target);
    const r = await api('/api/admin/audit?' + q.toString());
    const el = document.getElementById('audit');
    if (!r.ok) { el.textContent = 'No access to audit (stats permission) or load failed.'; return; }
    el.innerHTML = r.data.audit.length ? `<table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Detail / before → after</th><th>IP</th></tr></thead><tbody>${
      r.data.audit.map(x => `<tr><td>${esc(new Date(x.at).toLocaleString())}</td><td>${esc(x.actor)}</td><td>${esc(x.action)}</td><td>${esc(x.target || '')}</td>
        <td>${esc(x.detail || '')}${x.before !== undefined || x.after !== undefined ? `<br><span class="small">${esc(JSON.stringify(x.before ?? null))} → ${esc(JSON.stringify(x.after ?? null))}</span>` : ''}</td>
        <td>${esc(x.ip || '')}</td></tr>`).join('')}</tbody></table>` : '<p class="small">No audit entries match.</p>';
  };
  document.getElementById('audit-load').onclick = loadAudit;
  loadAudit();
})();
