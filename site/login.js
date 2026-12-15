'use strict';
(() => {
  const { api, showMsg, handleError, track, attribution } = window.SEV;
  const msg = document.getElementById('msg');
  const params = new URLSearchParams(location.search);
  let mode = params.get('mode') === 'register' || location.pathname === '/register' ? 'register' : 'login';
  const renderMode = () => {
    document.getElementById('title').textContent = mode === 'login' ? 'Log in' : 'Create account';
    document.getElementById('submit').textContent = mode === 'login' ? 'Log in' : 'Register';
    document.getElementById('toggle').textContent = mode === 'login' ? 'No account? Register' : 'Already registered? Log in';
    document.getElementById('password').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  };
  renderMode();
  let pendingEmail = '';
  const showVerify = email => {
    pendingEmail = email;
    document.getElementById('verify-email').textContent = email;
    document.getElementById('auth-form').style.display = 'none';
    document.getElementById('verify-form').style.display = 'block';
    document.getElementById('title').textContent = 'Verify your email';
    setTimeout(() => document.getElementById('verify-code').focus(), 50);
  };
  document.getElementById('verify-form').addEventListener('submit', async e => {
    e.preventDefault();
    const code = document.getElementById('verify-code').value.replace(/\D/g, '');
    const r = await api('/api/auth/verify', { method: 'POST', body: { email: pendingEmail, code } });
    if (r.ok) { showMsg(msg, 'Email verified. Opening your dashboard…', 'ok'); setTimeout(() => location.href = '/dashboard', 700); }
    else handleError(msg, r);
  });
  document.getElementById('resend-code').addEventListener('click', async () => {
    const r = await api('/api/auth/resend-verification', { method: 'POST', body: {} });
    if (r.ok) showMsg(msg, r.data.verificationNote || 'A new code was requested.', r.data.verification === 'email_sent' ? 'ok' : 'warn');
    else handleError(msg, r);
  });

  if (params.get('verify')) {
    api('/api/auth/verify', { method: 'POST', body: { token: params.get('verify') } }).then(r => {
      if (r.ok) showMsg(msg, 'Email verified. Log in to continue.', 'ok');
      else handleError(msg, r);
    });
  }
  if (params.get('reset')) {
    document.getElementById('auth-form').style.display = 'none';
    document.getElementById('reset-form').style.display = 'block';
    document.getElementById('title').textContent = 'Reset password';
  }
  document.getElementById('reset-form').addEventListener('submit', async e => {
    e.preventDefault();
    const r = await api('/api/auth/reset', { method: 'POST', body: { token: params.get('reset'), password: document.getElementById('new-password').value } });
    if (r.ok) { showMsg(msg, 'Password reset. Log in with your new password.', 'ok'); setTimeout(() => location.href = '/login', 1200); }
    else handleError(msg, r);
  });

  document.getElementById('toggle').addEventListener('click', e => {
    e.preventDefault();
    mode = mode === 'login' ? 'register' : 'login';
    renderMode();
  });
  document.getElementById('forgot').addEventListener('click', async e => {
    e.preventDefault();
    const email = document.getElementById('email').value.trim();
    if (!email) return showMsg(msg, 'Enter your email first, then tap Forgot password.', 'warn');
    const r = await api('/api/auth/reset-request', { method: 'POST', body: { email } });
    if (r.ok) showMsg(msg, r.data.note, 'ok'); else handleError(msg, r);
  });

  document.getElementById('auth-form').addEventListener('submit', async e => {
    e.preventDefault();
    const a = attribution();
    const body = { email: document.getElementById('email').value.trim(), password: document.getElementById('password').value, ref: a.ref, source: a.source };
    if (mode === 'register') track('register_click');
    const r = await api('/api/auth/' + mode, { method: 'POST', body });
    if (r.ok) {
      if (mode === 'register') {
        showMsg(msg, 'Account created. ' + (r.data.verificationNote || 'Enter the verification code sent to your email.'), r.data.verification === 'email_sent' ? 'ok' : 'warn');
        showVerify(body.email);
      } else location.href = '/dashboard';
    } else handleError(msg, r);
  });
})();
