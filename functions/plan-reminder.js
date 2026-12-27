// ═══════════════ SaaS: REMINDERS BEFORE A PAYMENT (in the company's own backend) ═══════════════
// Every morning (planReminder in functions/index.js), the company's plan
// (config/subscription, js/plan.js) is checked. 7 days and 1 day before the
// due date (the end of a free trial, or the next payment), on the day, and
// the day before the app locks, the owner and the admins get a push
// notification, and the owner and Directors a WhatsApp (when WhatsApp is set
// up), with the "Pay now" link. Each one is sent once per due date
// (planReminders/{dueDate}_{tag}). Nothing for a company without a due date
// (Sairah) or already locked. Pure logic. Tests: tests/plan-reminder.test.js.
'use strict';
const Plan = require('./plan');

const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

/** What to send today, or null: { tag: 'd7'|'d1'|'d0'|'lock', days, lockDay }. */
function due(plan, today) {
  const p = plan || Plan.of(null);
  if (!p.dueDate || p.status === 'suspended') return null;
  const s = Plan.standing(p, today);
  if (s.state === 'suspended') return null;
  const n = days(today, p.dueDate);
  const lockDay = addDays(p.dueDate, p.graceDays);
  if (n === 7) return { tag: 'd7', days: n, lockDay };
  if (n === 1) return { tag: 'd1', days: n, lockDay };
  if (n === 0) return { tag: 'd0', days: n, lockDay };
  if (n < 0 && today === lockDay) return { tag: 'lock', days: n, lockDay };
  return null;
}

const MS_MONTHS = ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'];
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (d, lang) => { const [y, m, day] = d.split('-').map(Number); return `${day} ${(lang === 'ms' ? MS_MONTHS : EN_MONTHS)[m - 1]} ${y}`; };

/** The push and the WhatsApp text. o: { lang, company, trial (bool) } → { title, body, text } */
function message(plan, r, o = {}) {
  const ms = o.lang === 'ms';
  const pay = /^https:\/\/\S+$/.test(String(plan.payUrl || '')) ? plan.payUrl : '';
  const due = longDate(plan.dueDate, ms ? 'ms' : 'en'), lock = longDate(r.lockDay, ms ? 'ms' : 'en');
  const what = o.trial ? (ms ? 'Percubaan percuma RsSmart anda' : 'Your RsSmart free trial') : (ms ? 'Langganan RsSmart anda' : 'Your RsSmart subscription');
  const head = ms
    ? { d7: `${what} tamat dalam 7 hari (${due}).`, d1: `${what} tamat esok (${due}).`, d0: `${what} tamat hari ini.`, lock: `Bayaran RsSmart anda belum diterima. Aplikasi akan dikunci esok jika tidak dibayar.` }[r.tag]
    : { d7: `${what} ends in 7 days (${due}).`, d1: `${what} ends tomorrow (${due}).`, d0: `${what} ends today.`, lock: `Your RsSmart payment has not been received. The app locks tomorrow if it is not paid.` }[r.tag];
  const title = ms ? (r.tag === 'lock' ? '⚠️ Aplikasi dikunci esok' : '💳 Pembayaran RsSmart') : (r.tag === 'lock' ? '⚠️ The app locks tomorrow' : '💳 RsSmart payment');
  const act = pay ? (ms ? `Bayar di sini: ${pay}` : `Pay here: ${pay}`) : (ms ? 'Hubungi kami untuk bil anda: support@rssmart.org' : 'Contact us for your bill: support@rssmart.org');
  const after = r.tag === 'lock' ? '' : (ms ? ` Jika belum dibayar, aplikasi dikunci pada ${lock}.` : ` If it is not paid, the app locks on ${lock}.`);
  const text = [`${o.company ? `*${o.company}*\n` : ''}${head}${after}`, ms ? 'Data anda kekal selamat.' : 'Your data stays safe.', act, '— RsSmart'].join('\n');
  return { title, body: `${head} ${pay ? (ms ? 'Ketik untuk membayar.' : 'Tap to pay.') : ''}`.trim(), text, payUrl: pay };
}

module.exports = { due, message };
