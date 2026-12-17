'use strict';
(async () => {
  const { esc, api, showMsg, handleError, fmtMoney, track, attribution, copyText } = window.SEV;
  const msg = document.getElementById('msg');
  const params = new URLSearchParams(location.search);
  const pathMatch = location.pathname.match(/^\/checkout\/([^/]+)$/);
  const orderId = pathMatch ? decodeURIComponent(pathMatch[1]) : params.get('order');

  const me = await api('/api/auth/me');
  if (!me.ok) {
    if (me.data.error === 'setup_required') { showMsg(msg, window.SEV.setupMessage(me.data), 'warn'); return; }
    location.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
    return;
  }

  // ---- No order yet: buy/renew selector (renewal reminders land here) ----
  if (!orderId) {
    document.getElementById('subtitle').textContent =
      'Choose a plan to create your order. You pay on the next step — Selar hosted checkout for NGN when configured, or manual transfer + proof.';
    document.getElementById('create-box').style.display = '';
    if (params.get('plan')) document.getElementById('plan').value = params.get('plan');
    if (params.get('billing')) document.getElementById('billing').value = params.get('billing');
    if (params.get('currency')) document.getElementById('currency').value = params.get('currency');
    let plans = [];
    const preview = () => {
      const p = plans.find(x => x.id === document.getElementById('plan').value);
      if (!p) return;
      const cur = document.getElementById('currency').value, b = document.getElementById('billing').value;
      document.getElementById('price-preview').textContent =
        `Launch price: ${fmtMoney(p.prices[b][cur], cur)} / ${b === 'monthly' ? 'month (30 days)' : 'quarter (90 days)'}`;
    };
    const pr = await api('/api/plans');
    if (pr.ok) { plans = pr.data.plans; preview(); }
    ['plan', 'billing', 'currency'].forEach(id => document.getElementById(id).addEventListener('change', preview));
    document.getElementById('create-order').onclick = async () => {
      const r = await api('/api/orders', { method: 'POST', body: {
        plan: document.getElementById('plan').value,
        billing: document.getElementById('billing').value,
        currency: document.getElementById('currency').value,
        source: attribution().source,
      } });
      if (!r.ok) return handleError(msg, r);
      track('order_created');
      location.href = r.data.checkoutPath || ('/checkout/' + r.data.order.id);
    };
    return;
  }

  // ---- Squad callback: verify server-side before trusting the return ----
  if (params.get('squad_ref')) {
    const vr = await api('/api/payments/squad/verify', { method: 'POST', body: { reference: params.get('squad_ref') } });
    if (vr.ok && vr.data.paid) showMsg(msg, 'Squad payment verified — access activated. Your receipt is below.', 'ok');
    else if (vr.ok) showMsg(msg, vr.data.note || 'Payment not confirmed yet — do not pay twice.', 'warn');
    else handleError(msg, vr);
    history.replaceState(null, '', location.pathname);
  }

  const statePill = state => ({
    pending: 'wait', processing: 'wait', paid: 'buy', failed: 'sell', expired: 'sell',
  }[state] || 'wait');

  const load = async () => {
    const r = await api('/api/orders/' + encodeURIComponent(orderId) + '/checkout');
    if (!r.ok) {
      document.getElementById('subtitle').textContent = 'Order not found.';
      handleError(msg, r);
      return;
    }
    const o = r.data.order, c = r.data.checkout, s = c.summary;
    document.getElementById('order-box').style.display = '';
    document.getElementById('title').textContent =
      c.state === 'paid' ? 'Payment complete' : 'Complete your payment';
    document.getElementById('subtitle').innerHTML =
      `Order <strong>${esc(s.orderReference)}</strong> · <span class="pill ${statePill(c.state)}">${esc(c.stateLabel)}</span>`;

    document.getElementById('summary-card').innerHTML = `
      <h3>Order summary</h3>
      <div class="price">${fmtMoney(s.amount, s.currency)}</div>
      <table><tbody>
      <tr><td>Plan</td><td><strong>${esc(s.planName)}</strong>${s.tagline ? ' — ' + esc(s.tagline) : ''}</td></tr>
      <tr><td>Period</td><td>${esc(s.billing)} · ${s.periodDays} days</td></tr>
      <tr><td>Buyer</td><td>${esc(c.buyerEmail || '')}</td></tr>
      <tr><td>Order reference</td><td><code>${esc(s.orderReference)}</code></td></tr>
      ${s.payBy && c.state !== 'paid' ? `<tr><td>Pay by</td><td>${esc(new Date(s.payBy).toLocaleString())}</td></tr>` : ''}
      <tr><td>Status</td><td><span class="pill ${statePill(c.state)}">${esc(c.stateLabel)}</span></td></tr>
      </tbody></table>
      <p class="small">${esc(c.copy.noAutoRenew)}</p>`;

    // Receipt (paid only)
    const receiptCard = document.getElementById('receipt-card');
    if (c.receipt) {
      const rc = c.receipt;
      receiptCard.style.display = '';
      receiptCard.innerHTML = `
        <h3>Receipt ${esc(rc.receiptId)}</h3>
        <table><tbody>
        <tr><td>Plan</td><td>${esc(rc.planName)} (${esc(rc.billing)}, ${rc.periodDays} days)</td></tr>
        <tr><td>Amount</td><td>${fmtMoney(rc.amount, rc.currency)}</td></tr>
        <tr><td>Method</td><td>${esc(rc.methodLabel)}</td></tr>
        ${rc.squadReference ? `<tr><td>Squad reference</td><td><code>${esc(rc.squadReference)}</code></td></tr>` : ''}
        ${rc.selarReference ? `<tr><td>Selar order</td><td><code>${esc(rc.selarReference)}</code></td></tr>` : ''}
        ${rc.activatedAt ? `<tr><td>Activated</td><td>${esc(new Date(rc.activatedAt).toLocaleString())}</td></tr>` : ''}
        ${rc.subscriptionExpiresAt ? `<tr><td>Access expires</td><td>${esc(new Date(rc.subscriptionExpiresAt).toLocaleString())}</td></tr>` : ''}
        </tbody></table>
        <p class="small">${esc(rc.note)}</p>
        <div class="row">
          <a class="btn" href="/dashboard">Go to dashboard</a>
          <button class="btn ghost" id="email-receipt">Email me this receipt</button>
        </div>`;
      receiptCard.querySelector('#email-receipt').onclick = async e => {
        e.target.disabled = true;
        const r2 = await api('/api/orders/' + encodeURIComponent(orderId) + '/receipt/email', { method: 'POST', body: {} });
        e.target.disabled = false;
        if (r2.ok) showMsg(msg, r2.data.note, r2.data.receiptEmail.sent ? 'ok' : 'warn');
        else handleError(msg, r2);
      };
    } else receiptCard.style.display = 'none';

    // Payment methods
    const selar = c.methods.find(m => m.id === 'selar');
    const squad = c.methods.find(m => m.id === 'squad');
    const manual = c.methods.find(m => m.id === 'manual');
    const i = manual.instructions || {};
    const fields = i.ready ? [
      ['Method', i.method], ['Bank', i.bank], ['Account name', i.accountName],
      ['Account number', i.accountNumber], ['IBAN', i.iban], ['Sort code', i.sortCode],
      ['SWIFT/BIC', i.swift], ['Account type', i.accountType],
      ['ACH routing', i.achRouting], ['Wire routing', i.wireRouting],
      ['Bank address', i.bankAddress], ['Narration / reference (use exactly)', i.narration],
    ].filter(([, v]) => v) : [];
    const open = ['pending', 'processing'].includes(c.state);
    document.getElementById('methods-card').innerHTML = `
      <h3>Payment method</h3>
      ${c.state === 'paid' ? '<p class="small">This order is paid and activated. Do not pay again.</p>' : ''}
      ${c.state === 'expired' ? '<p class="small">This order expired unpaid. Create a fresh order from your dashboard — do not pay this reference.</p><p><a class="btn" href="/checkout">Start a new order</a></p>' : ''}
      ${c.state === 'failed' ? '<p class="small">This order failed or was rejected. If money left your account, contact admin with the order reference before paying again.</p>' : ''}
      ${open ? `
      <div class="method-box">
        <strong>${esc(selar.label)}</strong>
        <p class="small">${esc(selar.note)}</p>
        ${selar.available && selar.checkoutUrl
          ? `<a class="btn" href="${esc(selar.checkoutUrl)}" target="_blank" rel="noopener">Pay ${fmtMoney(s.amount, s.currency)} with Selar</a>`
          : `<button class="btn" disabled>Pay ${fmtMoney(s.amount, s.currency)} with Selar</button>`}
      </div>
      <div class="method-box">
        <strong>${esc(squad.label)}</strong>
        <p class="small">${esc(squad.note)}</p>
        <button class="btn" id="squad-pay" ${squad.available ? '' : 'disabled'}>Pay ${fmtMoney(s.amount, s.currency)} with Squad</button>
        ${squad.configured && squad.mode !== 'live' ? '<p class="small">Squad is in sandbox/test mode.</p>' : ''}
      </div>
      <div class="method-box">
        <strong>${esc(manual.label)}</strong>
        <p class="small">${esc(manual.note)}</p>
        ${i.ready
          ? fields.map(([k, v]) => `${esc(k)}: <code>${esc(v)}</code> <button class="btn ghost" data-copy="${esc(v)}" style="padding:2px 10px">Copy</button>`).join('<br>') +
            `<br><span class="small">${esc(i.note || '')} Safety: only pay the details shown here for this order. We never ask for BVN, card details or payment to a personal chat.</span>`
          : `<span class="small">${esc(i.note || 'Payment details pending setup.')}</span>`}
      </div>` : ''}`;
    const squadBtn = document.getElementById('squad-pay');
    if (squadBtn) squadBtn.onclick = async () => {
      squadBtn.disabled = true;
      const r2 = await api('/api/orders/' + encodeURIComponent(orderId) + '/squad-checkout', { method: 'POST', body: {} });
      if (r2.ok && r2.data.checkoutUrl) location.href = r2.data.checkoutUrl;
      else { squadBtn.disabled = false; handleError(msg, r2); }
    };
    document.querySelectorAll('[data-copy]').forEach(b => b.onclick = () => copyText(b.dataset.copy, b));

    // Manual proof form
    const proofCard = document.getElementById('proof-card');
    if (open) {
      proofCard.style.display = '';
      proofCard.innerHTML = `
        <h3>${o.proof ? 'Update payment proof' : 'Submit payment proof'}</h3>
        <p class="small">Paid on Selar? Choose Selar and enter your Selar order ID. Manual transfer? Admin verifies against the actual bank/Grey statement before activating.</p>
        <form id="proof-form">
          <label>Payment method<select name="payment_method">
            <option value="selar" ${o.proof?.method?.startsWith('selar') ? 'selected' : ''}>Selar hosted checkout</option>
            <option value="manual" ${o.proof && !o.proof.method?.startsWith('selar') ? 'selected' : ''}>Manual bank / Grey transfer</option>
          </select></label>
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
        </form>`;
      proofCard.querySelector('#proof-form').addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(e.target);
        const r2 = await api('/api/orders/' + encodeURIComponent(orderId) + '/proof', { method: 'POST', body: {
          payment_method: fd.get('payment_method'),
          sender_name: fd.get('sender_name'), amount_paid: Number(fd.get('amount_paid')),
          transfer_reference: fd.get('transfer_reference'),
          paid_at: fd.get('paid_at') ? new Date(fd.get('paid_at')).toISOString() : '',
          note: fd.get('note'),
        } });
        if (r2.ok) { showMsg(msg, r2.data.note, 'ok'); load(); } else handleError(msg, r2);
      });
    } else proofCard.style.display = 'none';
  };
  await load();
})();
