'use strict';
/**
 * Server side of the feature set. Pure logic lives in
 * site/js/sev-features.js (shared with the browser, no duplication);
 * this module adds the network pieces: public economic-calendar feed
 * with curated fallback, and alert delivery (webhook + Telegram).
 */
const F = require('../site/js/sev-features.js');

const CALENDAR_FEED = 'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
let calendarCache = { at: 0, events: null };

/**
 * Economic calendar: public weekly feed when reachable (labelled
 * source:'public-feed'), otherwise the curated recurring schedule
 * (labelled estimated). Never invents actuals.
 */
async function economicCalendar(env = process.env, fetchFn = fetch, now = Date.now()) {
  const from = now - 86400000;
  const to = now + 14 * 86400000;
  if (calendarCache.events && now - calendarCache.at < 30 * 60000) {
    return { events: calendarCache.events.filter((e) => {
      const at = Date.parse(e.at); return at >= from && at <= to;
    }), source: 'public-feed', cached: true };
  }
  try {
    const res = await fetchFn(CALENDAR_FEED, {
      headers: { 'User-Agent': 'SEV-Radar/1.1 (+https://sev-radar.vercel.app)' },
      signal: AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined,
    });
    if (!res.ok) throw new Error('calendar_feed_' + res.status);
    const rows = await res.json();
    const events = (Array.isArray(rows) ? rows : [])
      .map(F.normalizeCalendarRow).filter(Boolean)
      .sort((a, b) => (a.at < b.at ? -1 : 1));
    if (!events.length) throw new Error('calendar_feed_empty');
    calendarCache = { at: now, events };
    return { events: events.filter((e) => {
      const at = Date.parse(e.at); return at >= from && at <= to;
    }), source: 'public-feed', cached: false };
  } catch (e) {
    return {
      events: F.curatedCalendar(from, to),
      source: 'curated-schedule',
      note: 'Public calendar feed unreachable (' + e.message +
        '); showing the curated recurring schedule — times are estimates, verify before trading.',
    };
  }
}

/**
 * Deliver a fired alert. Webhook: https POST JSON, redirects NOT followed
 * (SSRF), 5s timeout. Telegram: only to the account's own linked Telegram
 * id, via the existing bot token. Returns per-channel results; failures
 * are reported, never faked as delivered.
 */
async function deliverAlert(env, user, alert, price, fetchFn = fetch) {
  const text = '🔔 SEV Radar alert: ' + alert.symbol + ' (' + alert.source +
    ') ' + alert.condition + ' ' + alert.price + ' — now ' + price +
    (alert.note ? '\n' + alert.note : '') +
    '\nEducation only — not financial advice.';
  const results = { inApp: true, webhook: null, telegram: null };
  const delivery = alert.delivery || {};
  const settings = (user && user.alertDelivery) || {};
  if (delivery.webhook && settings.webhookUrl) {
    const check = F.validateWebhookUrl(settings.webhookUrl);
    if (check.error) {
      results.webhook = { ok: false, error: check.error };
    } else {
      try {
        const res = await fetchFn(check.value, {
          method: 'POST', redirect: 'manual',
          headers: { 'Content-Type': 'application/json',
            'User-Agent': 'SEV-Radar-Alerts/1.1' },
          body: JSON.stringify({
            type: 'sev_radar.price_alert', alertId: alert.id,
            source: alert.source, symbol: alert.symbol,
            condition: alert.condition, alertPrice: alert.price,
            price, note: alert.note || null,
            firedAt: new Date().toISOString(), text,
          }),
          signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
        });
        results.webhook = { ok: res.status >= 200 && res.status < 300,
          status: res.status };
      } catch (e) {
        results.webhook = { ok: false, error: String(e.message || e).slice(0, 120) };
      }
    }
  }
  if (delivery.telegram) {
    if (!env.TELEGRAM_BOT_TOKEN) {
      results.telegram = { ok: false, error: 'telegram_bot_not_configured' };
    } else if (!user || !user.telegram || !user.telegram.id) {
      results.telegram = { ok: false, error: 'telegram_not_linked' };
    } else {
      try {
        const res = await fetchFn(
          'https://api.telegram.org/bot' + env.TELEGRAM_BOT_TOKEN + '/sendMessage', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chat_id: user.telegram.id, text }),
            signal: AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined,
          });
        const data = await res.json().catch(() => ({}));
        results.telegram = { ok: !!data.ok,
          error: data.ok ? null : (data.description || 'telegram_send_failed') };
      } catch (e) {
        results.telegram = { ok: false, error: String(e.message || e).slice(0, 120) };
      }
    }
  }
  return results;
}

module.exports = Object.assign({}, F, { economicCalendar, deliverAlert, CALENDAR_FEED });
