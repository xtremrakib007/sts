// ═══════════════ REPS' MONDAY LEADERBOARD (WhatsApp to each rep) ═══════════════
// Monday morning (repBoard in functions/index.js; ERP → Director Dashboard →
// 🏆 Reps' leaderboard), each active sales rep with a mobile number gets
// their own WhatsApp: their place last week (by sales, orders not cancelled),
// what they sold, the top rep and the top three, and this month's target so
// far (functions/targets.js = js/targets.js) with what is left per day.
// Pure logic. Tests: tests/rep-board.test.js.
'use strict';
const T = require('./targets');

const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
/** Last week, Monday to Sunday, for a day. */
function lastWeek(today) {
  const back = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const mon = addDays(today, -back);
  return { from: addDays(mon, -7), to: addDays(mon, -1) };
}
const ACTIVE = (u) => u && u.role === 'sales_rep' && u.active !== false && !['inactive', 'disabled', 'deleted', 'left', 'over_limit'].includes(u.status);
const sold = (o) => o && !/^cancel/i.test(String(o.status || ''));
const r2 = (v) => Math.round(v * 100) / 100;

/**
 * d: { today, users, orders (from the start of last week or of the month, whichever is earlier), targets: { [uid]: amount } }
 * → { week, rows: [{ uid, name, phone, rank, sales, orders }], top }  (ranked by sales, ties by name)
 */
function board(d) {
  const week = lastWeek(d.today);
  const reps = (d.users || []).filter(ACTIVE);
  const rows = reps.map((u) => {
    const uid = u.uid || u.id;
    const mine = (d.orders || []).filter((o) => sold(o) && (o.createdBy || o.repId) === uid && o.date >= week.from && o.date <= week.to);
    return { uid, name: u.name || u.email || uid, phone: u.phone || '', sales: r2(mine.reduce((s, o) => s + (Number(o.total) || 0), 0)), orders: mine.length };
  }).sort((a, b) => b.sales - a.sales || a.name.localeCompare(b.name));
  let rank = 0, prev = null;
  rows.forEach((r, i) => { if (r.sales !== prev) { rank = i + 1; prev = r.sales; } r.rank = rank; });
  return { week, rows, top: rows.find((r) => r.sales > 0) || null };
}

const MEDAL = ['🥇', '🥈', '🥉'];
const TEXT = {
  en: { title: 'Your week', place: (n, of) => `You came *#${n}* of ${of}`, sold: (v, n) => `Sold ${v} in ${n} order${n === 1 ? '' : 's'}`,
    top: 'Top 3 last week', month: 'This month', target: (a, t, p) => `${a} of ${t} (${p}%)`, left: (v, d) => `${v} a day to go, ${d} day${d === 1 ? '' : 's'} left`,
    done: 'Target reached — well done! 🎉', none: 'No target set this month', zero: 'No sales last week — a fresh start today! 💪', best: 'You were the top rep — great work! 🏆', go: 'Good selling this week!' },
  ms: { title: 'Minggu anda', place: (n, of) => `Anda di tempat *#${n}* daripada ${of}`, sold: (v, n) => `Jualan ${v} dalam ${n} pesanan`,
    top: '3 teratas minggu lepas', month: 'Bulan ini', target: (a, t, p) => `${a} daripada ${t} (${p}%)`, left: (v, d) => `${v} sehari lagi, tinggal ${d} hari`,
    done: 'Sasaran dicapai — syabas! 🎉', none: 'Tiada sasaran bulan ini', zero: 'Tiada jualan minggu lepas — mula baharu hari ini! 💪', best: 'Anda wakil terbaik — kerja hebat! 🏆', go: 'Selamat menjual minggu ini!' },
};
const MONTHS = { en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'], ms: ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'] };
const short = (d, lang) => `${Number(d.slice(8, 10))} ${MONTHS[lang][Number(d.slice(5, 7)) - 1]}`;

/** One rep's message. o: { lang, fmt, company } */
function message(b, row, d, o = {}) {
  const lang = o.lang === 'ms' ? 'ms' : 'en';
  const L = TEXT[lang], fmt = o.fmt || ((v) => 'RM ' + Number(v).toFixed(2));
  const month = d.today.slice(0, 7);
  const p = T.progress({ orders: d.orders, target: (d.targets || {})[row.uid], month, today: d.today, uid: row.uid });
  const lines = [`🏆 *${L.title}* · ${short(b.week.from, lang)}–${short(b.week.to, lang)}${o.company ? ` · ${o.company}` : ''}`, ''];
  lines.push(`${L.place(row.rank, b.rows.length)}${row.rank <= 3 && row.sales > 0 ? ' ' + MEDAL[row.rank - 1] : ''}`);
  lines.push(row.sales > 0 ? L.sold(fmt(row.sales), row.orders) : L.zero);
  const top3 = b.rows.filter((r) => r.sales > 0).slice(0, 3);
  if (top3.length) { lines.push('', `*${L.top}*`); top3.forEach((r) => lines.push(`${MEDAL[r.rank - 1] || '•'} ${r.name} — ${fmt(r.sales)}`)); }
  lines.push('', `*${L.month}*`);
  if (p.target) {
    lines.push(L.target(fmt(p.achieved), fmt(p.target), p.pct));
    lines.push(p.pace === 'done' ? L.done : L.left(fmt(p.perDay || 0), p.daysLeft));
  } else lines.push(`${fmt(p.achieved)} · ${L.none}`);
  lines.push('', b.top && b.top.uid === row.uid ? L.best : L.go);
  return lines.join('\n');
}

/** Settings from config/directorDigest: { on, lang }. */
const settings = (c) => ({ on: !!(c && c.board === true), lang: c && c.boardLang === 'ms' ? 'ms' : 'en' });

module.exports = { board, message, lastWeek, settings };
