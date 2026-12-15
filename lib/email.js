'use strict';
/** Transactional email providers. Credentials come only from server env vars. */

function parseFrom(value) {
  const raw = String(value || 'SEV Radar <onboarding@resend.dev>').trim();
  const match = raw.match(/^(.*?)\s*<([^<>]+)>$/);
  if (match) return { name: match[1].trim() || 'SEV Radar', email: match[2].trim(), raw };
  return { name: 'SEV Radar', email: raw, raw: `SEV Radar <${raw}>` };
}

function emailProvider(env = process.env) {
  if (env.RESEND_API_KEY) return 'resend';
  if (env.SENDGRID_API_KEY) return 'sendgrid';
  if (env.POSTMARK_SERVER_TOKEN) return 'postmark';
  if (env.BREVO_API_KEY) return 'brevo';
  if (env.MAILGUN_API_KEY && env.MAILGUN_DOMAIN) return 'mailgun';
  return null;
}

async function providerFetch(url, options) {
  try {
    const res = await fetch(url, options);
    return { sent: res.ok, reason: res.ok ? null : 'provider_' + res.status };
  } catch {
    return { sent: false, reason: 'provider_unreachable' };
  }
}

async function sendEmail(env, to, subject, text) {
  const provider = emailProvider(env);
  if (!provider) return { sent: false, provider: null, reason: 'no_email_provider' };
  const from = parseFrom(env.EMAIL_FROM);
  let out;
  if (provider === 'resend') {
    out = await providerFetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: from.raw, to, subject, text }),
    });
  } else if (provider === 'sendgrid') {
    out = await providerFetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.SENDGRID_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: { email: from.email, name: from.name },
        subject,
        content: [{ type: 'text/plain', value: text }],
      }),
    });
  } else if (provider === 'postmark') {
    out = await providerFetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json',
        'X-Postmark-Server-Token': env.POSTMARK_SERVER_TOKEN,
      },
      body: JSON.stringify({
        From: from.raw, To: to, Subject: subject, TextBody: text,
        MessageStream: env.POSTMARK_MESSAGE_STREAM || 'outbound',
      }),
    });
  } else if (provider === 'brevo') {
    out = await providerFetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'api-key': env.BREVO_API_KEY },
      body: JSON.stringify({
        sender: { name: from.name, email: from.email },
        to: [{ email: to }], subject, textContent: text,
      }),
    });
  } else {
    const host = env.MAILGUN_REGION === 'eu' ? 'api.eu.mailgun.net' : 'api.mailgun.net';
    const form = new URLSearchParams({ from: from.raw, to, subject, text });
    out = await providerFetch(`https://${host}/v3/${encodeURIComponent(env.MAILGUN_DOMAIN)}/messages`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from('api:' + env.MAILGUN_API_KEY).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
  }
  return { ...out, provider };
}

module.exports = { parseFrom, emailProvider, sendEmail };
