// ═══════════════ REPS' END OF DAY: one WhatsApp for the supervisor ═══════════════
// Each evening (ERP → Director Dashboard → 🌙 Reps' end of day), the people
// named there get one message: which reps closed their day (checked out, after
// the "Your day" summary in the Sales App), with their orders, collections,
// cash and outlets; who is still checked in; who did not check in at all;
// and the totals. Each rep's figures come from their own records
// (functions/day-summary.js = js/day-summary.js), not from what the phone
// sent, so a rep who never closed is still counted. Pure logic; the job is
// repDayReport in functions/index.js. Tests: tests/rep-day.test.js.
'use strict';
const DS = require('./day-summary');

const TEXT = {
  en: { title: "Reps' day", closed: 'Closed their day', open: 'Checked in, not closed', none: 'No check-in', total: 'Total',
    orders: (n) => `${n} order${n === 1 ? '' : 's'}`, collected: 'collected', cash: 'cash', outlets: (n) => `${n} outlet${n === 1 ? '' : 's'}`,
    plan: 'plan', inAt: 'in', stillIn: 'still at an outlet', quiet: 'No sales reps checked in or sold today.', stop: 'Reply STOP ALL to stop these messages.' },
  ms: { title: 'Hari wakil jualan', closed: 'Sudah tutup hari', open: 'Daftar masuk, belum tutup', none: 'Tiada daftar masuk', total: 'Jumlah',
    orders: (n) => `${n} pesanan`, collected: 'kutipan', cash: 'tunai', outlets: (n) => `${n} kedai`,
    plan: 'pelan', inAt: 'masuk', stillIn: 'masih di kedai', quiet: 'Tiada wakil jualan mendaftar masuk atau menjual hari ini.', stop: 'Balas STOP ALL untuk berhenti menerima mesej ini.' },
};
const DAYS = { en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], ms: ['Ahd', 'Isn', 'Sel', 'Rab', 'Kha', 'Jum', 'Sab'] };
const MONTHS = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], ms: ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'] };
const ACTIVE = (u) => u && u.role === 'sales_rep' && u.active !== false && !['inactive', 'disabled', 'deleted', 'left', 'over_limit'].includes(u.status);

function dayLabel(date, lang) {
  const [y, m, d] = String(date).split('-').map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAYS[lang][wd]} ${d} ${MONTHS[lang][m - 1]} ${y}`;
}

/**
 * @param {object} d  { date, users, attendance, orders, collections, visits, checkins, zones? }
 *   users: staff (only active sales reps are reported); attendance: that day's records;
 *   orders, collections, visits (no-order), checkins (outletVisits): that day's records.
 * @param {object} o  { company, lang ('en'|'ms'), fmt (number → 'RM 1.00'), link }
 * @returns {{ text, rows, totals }}
 */
function report(d, o = {}) {
  const lang = o.lang === 'ms' ? 'ms' : 'en';
  const T = TEXT[lang];
  const fmt = o.fmt || ((v) => 'RM ' + (Number(v) || 0).toFixed(2));
  const date = d.date;
  const zoneName = Object.fromEntries((d.zones || []).map((z) => [z.id, z.name || z.id]));
  const reps = (d.users || []).filter(ACTIVE);
  const multiZone = new Set(reps.map((u) => u.zoneId || '')).size > 1;
  const att = {};
  for (const a of d.attendance || []) if (a && a.date === date && a.userId) att[a.userId] = att[a.userId] && att[a.userId].checkOutTime ? att[a.userId] : a;

  const rows = reps.map((u) => {
    const uid = u.uid || u.id;
    const s = DS.summarize({ date, uid, orders: d.orders, collections: d.collections, visits: d.visits, checkins: d.checkins });
    const a = att[uid];
    const state = a && a.checkOutTime ? 'closed' : a && a.checkInTime ? 'open' : 'none';
    const plan = a && a.daySummary && a.daySummary.plan && a.daySummary.plan.planned ? a.daySummary.plan : null;
    return { uid, name: u.name || u.email || uid, zone: multiZone ? (zoneName[u.zoneId] || u.zoneId || '') : '', state,
      in: (a && a.checkInTime) || '', out: (a && a.checkOutTime) || '',
      orders: s.orders.count, value: s.orders.value, collected: s.collections.total, cash: s.collections.cash,
      outlets: s.outlets.visited, strike: s.outlets.strikeRate, openVisit: s.checkins.open > 0, plan };
  });
  // Someone who sold without being a listed rep (e.g. a supervisor taking orders) is not added: the report is about the reps.
  const busy = (r) => r.orders || r.collected || r.outlets;
  const by = (st) => rows.filter((r) => r.state === st).sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const totals = rows.reduce((t, r) => ({ orders: t.orders + r.orders, value: t.value + r.value, collected: t.collected + r.collected, cash: t.cash + r.cash }),
    { orders: 0, value: 0, collected: 0, cash: 0 });
  for (const k of ['value', 'collected', 'cash']) totals[k] = Math.round(totals[k] * 100) / 100;

  const who = (r) => `${r.name}${r.zone ? ` (${r.zone})` : ''}`;
  const figures = (r) => [
    `${T.orders(r.orders)} ${fmt(r.value)}`,
    r.collected ? `${T.collected} ${fmt(r.collected)}${r.cash ? ` (${T.cash} ${fmt(r.cash)})` : ''}` : '',
    r.outlets ? `${T.outlets(r.outlets)}${r.strike != null ? ` (${r.strike}%)` : ''}` : '',
    r.plan ? `${T.plan} ${r.plan.visited}/${r.plan.planned}` : '',
  ].filter(Boolean).join(' · ');
  const L = [`🌙 *${T.title}* · ${dayLabel(date, lang)}`];
  if (o.company) L.push(o.company);
  const closed = by('closed'), open = by('open'), none = by('none');
  if (!rows.some((r) => r.state !== 'none' || busy(r))) {
    L.push('', T.quiet);
  } else {
    if (closed.length) { L.push('', `✅ *${T.closed} (${closed.length})*`); closed.forEach((r) => L.push(`• ${who(r)} — ${figures(r)}`)); }
    if (open.length) {
      L.push('', `⏳ *${T.open} (${open.length})*`);
      open.forEach((r) => L.push(`• ${who(r)} — ${T.inAt} ${r.in}${r.openVisit ? `, ${T.stillIn}` : ''}${busy(r) ? ` · ${figures(r)}` : ''}`));
    }
    if (none.length) { L.push('', `❌ *${T.none} (${none.length})*`); none.forEach((r) => L.push(`• ${who(r)}${busy(r) ? ` — ${figures(r)}` : ''}`)); }
    L.push('', `*${T.total}:* ${T.orders(totals.orders)} · ${fmt(totals.value)} · ${T.collected} ${fmt(totals.collected)}${totals.cash ? ` (${T.cash} ${fmt(totals.cash)})` : ''}`);
  }
  if (o.link) L.push('', o.link);
  L.push('', `_${T.stop}_`);
  return { text: L.join('\n'), rows, totals };
}

/** Settings from config/directorDigest: { on, hour (0–23, default 20), lang, waTo }. */
function settings(cfg) {
  const c = cfg || {};
  const h = Number(c.eodHour);
  return { on: c.eod === true, hour: Number.isInteger(h) && h >= 0 && h <= 23 ? h : 20, lang: c.eodLang === 'ms' ? 'ms' : 'en',
    waTo: Array.isArray(c.eodTo) ? c.eodTo : [] };
}

/** What the phone keeps on the attendance record at check-out (the plan is worked out only there). */
function checkoutSummary(s) {
  if (!s) return null;
  return { orders: s.orders.count, value: s.orders.value, collected: s.collections.total,
    ...(s.plan ? { plan: { planned: s.plan.planned, visited: s.plan.visited, pct: s.plan.pct } } : {}) };
}

module.exports = { report, settings, checkoutSummary, dayLabel, TEXT };
