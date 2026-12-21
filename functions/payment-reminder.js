'use strict';
// ═══════════════════════════════════════════════════════════════
// WhatsApp payment reminders to customers for overdue bills.
//
// Settings: ERP → Settings → 🔔 Dues reminder → "WhatsApp payment reminders
// to customers" (stsb_config/paymentReminders). Once a day, at the set hour
// (company time), every credit outlet with bills past its credit term
// (functions/outlet-account.js overdue) by at least `afterDays` days and at
// least `minAmount` gets a WhatsApp message, then again every `everyDays`
// while it stays overdue, at most `maxPerBill` times for the same oldest
// bill. With `steps` (for example [3, 7, 14]) the reminders go instead on
// those days past due, once each for the same oldest bill, and get firmer:
// friendly, a second reminder, then a final one saying supply may stop
// (functions/supply-stop.js). Messages go through waOutbox like the order updates (the Cloud API
// or the wa-sender); "STOP ALL" and the outlet's WhatsApp opt-out are kept.
// Pure logic, tested in tests/payment-reminder.test.js; the job is in
// functions/index.js (paymentRemindersHourly).
// ═══════════════════════════════════════════════════════════════
const OA = require('./outlet-account');
const { LOC } = require('./countries');

const EVENT = 'payment_reminder';
const DEFAULTS = { enabled: false, hour: 10, afterDays: 1, everyDays: 7, minAmount: 10, maxPerBill: 3, lang: 'en' };
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const money = (v) => LOC.money(n(v));
const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400e3);
const phoneOf = (raw) => LOC.phone(raw); // the company's country (functions/countries.js)

/** Reminder days past due, e.g. '3, 7, 14' or [3, 7, 14] → [3, 7, 14] (at most 6). */
function parseSteps(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/);
  return [...new Set(list.filter((x) => x !== '' && x != null).map((x) => Math.floor(Number(x))).filter((x) => Number.isFinite(x) && x >= 0 && x <= 365))].sort((a, b) => a - b).slice(0, 6);
}

/** How firm reminder number `count` (1-based) of `of` is. */
const toneOf = (count, of) => (of > 1 && count >= of ? 'final' : count > 1 ? 'second' : 'friendly');

function config(cfg) {
  const c = { ...DEFAULTS, ...(cfg || {}) };
  return { ...c, steps: parseSteps(c.steps), hour: Math.min(23, Math.max(0, Math.floor(n(c.hour)))), afterDays: Math.max(0, Math.floor(n(c.afterDays))),
    everyDays: Math.max(1, Math.floor(n(c.everyDays) || 1)), minAmount: Math.max(0, n(c.minAmount)),
    maxPerBill: Math.max(1, Math.floor(n(c.maxPerBill) || 1)), lang: c.lang === 'ms' ? 'ms' : c.lang === 'both' ? 'both' : 'en' };
}

/** Run today? Once a day, at or after the hour. local: {day, hour} in company time. */
function runDue(cfg, local) {
  const c = config(cfg);
  return !!c.enabled && local.hour >= c.hour && c.lastRunDay !== local.day;
}

/**
 * Whether this outlet gets a reminder today, given what was sent before.
 * @param {{overdueDays:number, overdueAmount:number, oldest:string}} od OA.overdue result
 * @param {{lastDay?:string, oldest?:string, count?:number}|null} last the outlet's reminder record
 * @return {{send: boolean, why: string, count?: number}}
 */
function decide(od, last, cfg, today) {
  const c = config(cfg);
  if (!od) return { send: false, why: 'not_overdue' };
  if (!c.steps.length && od.overdueDays < c.afterDays) return { send: false, why: 'too_soon' };
  if (od.overdueAmount < c.minAmount) return { send: false, why: 'small' };
  const l = last || {};
  const sameBill = !!l.oldest && l.oldest === od.oldest;
  const count = sameBill ? n(l.count) : 0;
  if (c.steps.length) {
    if (od.overdueAmount < c.minAmount) return { send: false, why: 'small' };
    if (count >= c.steps.length) return { send: false, why: 'max_reached' };
    if (od.overdueDays < c.steps[count]) return { send: false, why: 'too_soon' };
    if (l.lastDay === today) return { send: false, why: 'sent_recently' };
    return { send: true, why: 'due', count: count + 1, tone: toneOf(count + 1, c.steps.length) };
  }
  if (count >= c.maxPerBill) return { send: false, why: 'max_reached' };
  if (l.lastDay && days(l.lastDay, today) < c.everyDays) return { send: false, why: 'sent_recently' };
  return { send: true, why: 'due', count: count + 1 };
}

const T = {
  en: {
    hi: (who) => `Hi ${who},`,
    lead: { friendly: (c) => `This is a friendly reminder from ${c}.`, second: (c) => `This is a second reminder from ${c}.`,
      final: (c) => `This is a final reminder from ${c}. Please pay now: supply may be stopped until the overdue bills are paid.` },
    body: (o) => `${o.lead}\n\n💳 Overdue: *${money(o.amount)}*\n${o.bills} bill${o.bills === 1 ? '' : 's'} past your ${o.term === 0 ? 'Bill to Bill term' : o.term + '-day credit term'}, the oldest from ${o.oldest} (${o.days} days ago).${o.total > o.amount ? `\nTotal balance: ${money(o.total)}` : ''}`,
    link: (u) => `\n\n📋 Your bills and payments:\n${u}`,
    paid: '\n\nIf you have already paid, thank you, and please ignore this message.',
  },
  ms: {
    hi: (who) => `Salam ${who},`,
    lead: { friendly: (c) => `Ini peringatan mesra daripada ${c}.`, second: (c) => `Ini peringatan kedua daripada ${c}.`,
      final: (c) => `Ini peringatan terakhir daripada ${c}. Sila bayar sekarang: bekalan mungkin dihentikan sehingga bil tertunggak dibayar.` },
    body: (o) => `${o.lead}\n\n💳 Tertunggak: *${money(o.amount)}*\n${o.bills} bil melebihi ${o.term === 0 ? 'terma Bil ke Bil' : 'terma kredit ' + o.term + ' hari'} anda, yang paling lama dari ${o.oldest} (${o.days} hari lalu).${o.total > o.amount ? `\nJumlah baki: ${money(o.total)}` : ''}`,
    link: (u) => `\n\n📋 Bil dan bayaran anda:\n${u}`,
    paid: '\n\nJika anda sudah membayar, terima kasih, dan sila abaikan mesej ini.',
  },
};

/** The message text. */
function buildText({ outlet, od, total, company, sign, portalUrl, lang, tone }) {
  const who = String(outlet.contact || outlet.ownerName || outlet.name || '').trim() || 'there';
  const o = { company, amount: od.overdueAmount, bills: od.overdueBills, term: od.termDays, oldest: od.oldest || '—', days: od.overdueDays, total: n(total) };
  const t = T.en.lead[tone] ? tone : 'friendly';
  const one = (L) => `${L.hi(who)}\n\n${L.body({ ...o, lead: L.lead[t](company) })}${portalUrl ? L.link(portalUrl) : ''}${L.paid}`;
  const text = lang === 'ms' ? one(T.ms) : lang === 'both' ? `${one(T.en)}\n\n—\n\n${one(T.ms)}` : one(T.en);
  return `${text}\n\n— ${sign || company}`;
}

/**
 * The day's reminders for every credit outlet.
 * @param {{outlets: object[], orders: object[], collections: object[], creditNotes?: object[],
 *   reminders: Object<string, object>, cfg: object, today: string, company: string, sign?: string,
 *   portalBase?: string, now?: string}} p
 *   reminders: outletId → the outlet's reminder record (lastDay, oldest, count)
 * @return {{send: {outletId, to, doc, record}[], skipped: Object<string, number>, overdue: number, amount: number}}
 */
function plan(p) {
  const c = config(p.cfg);
  const by = (rows) => { const m = {}; (rows || []).forEach((r) => { if (r && r.outletId) (m[r.outletId] = m[r.outletId] || []).push(r); }); return m; };
  const ords = by(p.orders), cols = by(p.collections), cns = by(p.creditNotes);
  const send = [], skipped = {};
  let overdue = 0, amount = 0;
  const skip = (why) => { skipped[why] = (skipped[why] || 0) + 1; };
  for (const outlet of p.outlets || []) {
    if (!outlet || !outlet.id || outlet.paymentType !== 'credit' || outlet.status === 'inactive' || outlet.deleted) continue;
    const a = { outlet, orders: ords[outlet.id] || [], collections: cols[outlet.id] || [], creditNotes: cns[outlet.id] || [], today: p.today };
    const od = OA.overdue(a);
    if (!od) continue;
    overdue++; amount += od.overdueAmount;
    const d = decide(od, (p.reminders || {})[outlet.id], c, p.today);
    if (!d.send) { skip(d.why); continue; }
    if (outlet.whatsappOptOut || outlet.payReminderOff) { skip('opted_out'); continue; }
    const to = phoneOf(outlet.whatsapp || outlet.phone);
    if (!to) { skip('no_mobile'); continue; }
    const total = OA.outletDues(a).due;
    const portalUrl = /^[a-f0-9]{32}$/.test(outlet.portalToken || '') && p.portalBase ? p.portalBase + outlet.portalToken : '';
    const text = buildText({ outlet, od, total, company: p.company, sign: p.sign, portalUrl, lang: c.lang, tone: d.tone || 'friendly' });
    const now = p.now || new Date().toISOString();
    send.push({
      outletId: outlet.id, to,
      id: `payrem_${String(outlet.id).replace(/[^A-Za-z0-9_-]/g, '')}_${p.today}`.slice(0, 200),
      doc: { to, text, event: EVENT, orderId: '', orderNo: '', outletId: outlet.id, outletName: String(outlet.name || '').slice(0, 80),
        overdueAmount: od.overdueAmount, status: 'pending', attempts: 0, createdAt: now },
      record: { lastDay: p.today, oldest: od.oldest || '', count: d.count, ...(d.tone ? { tone: d.tone } : {}), lastAmount: od.overdueAmount, lastTo: to, at: now },
    });
  }
  return { send, skipped, overdue, amount: Math.round(amount * 100) / 100 };
}

module.exports = { EVENT, DEFAULTS, config, parseSteps, toneOf, runDue, decide, buildText, plan, phoneOf };
