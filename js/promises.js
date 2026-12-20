// ═══════════════ PROMISE TO PAY ═══════════════
// A rep (or Finance) records what a late outlet agrees to pay and by when:
// "RM 2,000 by Friday". Stored in stsb_promises:
//   { outletId, outletName, amount, dueDate, note, madeOn, status, paid,
//     repId, repName, createdBy, createdByName, createdAt, ... }
//
//   status  'open'      waiting (shown to the rep, reminded on the due day)
//           'kept'      payments for the outlet since the promise was made
//                       reached the amount (marked by the server at once)
//           'broken'    not reached `graceDays` (default 2) after the due date
//           'cancelled' withdrawn by whoever made it, while open
//
// Payments that count: Sales App collections (root `collections`) and ERP
// payments (stsb_collections), dated on or after the day the promise was
// made, that are not rejected or void (a payment waiting for ERP acceptance
// counts, so the rep sees it at once).
//
// With holdOrders on, an outlet with `holdCount` (default 2) broken promises
// in the last 90 days gets new credit orders held for approval: the server
// keeps stsb_promise_holds/{outletId} for the Sales App and the credit hold.
//
// Settings: stsb_config/promises { on, graceDays, tellRep, tellHead, holdOrders, holdCount }.
// Shared by functions/index.js, the ERP portal (/vendor/promises.js), the
// Sales App (js/promises.js is an identical copy) and tests/promises.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const DEFAULTS = { on: true, graceDays: 2, tellRep: true, tellHead: true, holdOrders: false, holdCount: 2 };
  const HOLD_WINDOW = 90, MAX_AHEAD = 60, NOTE_MAX = 200;
  const DEAD = ['rejected', 'void', 'cancelled'];

  function dayNum(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
    if (!m) return NaN;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 ? d.getTime() / 864e5 : NaN;
  }
  const dayStr = (n) => { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const addDays = (s, n) => dayStr(dayNum(s) + n);

  function settings(raw) {
    const x = raw || {};
    const g = Math.round(num(x.graceDays)), h = Math.round(num(x.holdCount));
    return {
      on: x.on !== false,
      graceDays: x.graceDays !== undefined && g >= 0 && g <= 14 ? g : DEFAULTS.graceDays,
      tellRep: x.tellRep !== false, tellHead: x.tellHead !== false, holdOrders: x.holdOrders === true,
      holdCount: h >= 1 && h <= 10 ? h : DEFAULTS.holdCount,
    };
  }
  function settingsError(x) {
    const g = Math.round(num(x && x.graceDays)), h = Math.round(num(x && x.holdCount));
    if (!(g >= 0 && g <= 14)) return 'Days of grace must be between 0 and 14.';
    if (!(h >= 1 && h <= 10)) return 'Broken promises before holding must be between 1 and 10.';
    return '';
  }

  /** What is wrong with a new promise ('' when fine). */
  function promiseError(p, today) {
    if (!p || !str(p.outletId)) return 'Choose the outlet.';
    if (!(r2(p.amount) > 0)) return 'Enter the amount promised.';
    if (r2(p.amount) > 10000000) return 'That amount is too large.';
    const d = dayNum(p.dueDate), t = dayNum(today);
    if (Number.isNaN(d)) return 'Choose the date they will pay by.';
    if (d < t) return 'The date can\'t be in the past.';
    if (d > t + MAX_AHEAD) return `Choose a date within ${MAX_AHEAD} days.`;
    if (str(p.note).length > NOTE_MAX) return `The note can be at most ${NOTE_MAX} characters.`;
    return '';
  }

  /** The record to store for a new promise. */
  function promiseDoc(p, who, today, nowIso) {
    return {
      outletId: str(p.outletId), outletName: str(p.outletName).slice(0, 120),
      amount: r2(p.amount), dueDate: str(p.dueDate).slice(0, 10), note: str(p.note).slice(0, NOTE_MAX),
      madeOn: today, status: 'open', paid: 0,
      repId: str(p.repId || who.uid), repName: str(p.repName || who.name).slice(0, 80),
      createdBy: who.uid, createdByName: str(who.name).slice(0, 80), createdAt: nowIso, from: who.from === 'erp' ? 'erp' : 'sales_app',
    };
  }

  const payDay = (c) => str(c.date || (typeof c.createdAt === 'string' ? c.createdAt : '')).slice(0, 10);
  /** Payments for the promise's outlet on or after the day it was made. */
  function paidToward(promise, payments) {
    const from = dayNum(promise.madeOn);
    let s = 0;
    for (const c of payments || []) {
      if (!c || c.outletId !== promise.outletId || DEAD.includes(c.status) || c._deleted) continue;
      const d = dayNum(payDay(c));
      if (Number.isNaN(d) || d < from) continue;
      s += num(c.amount);
    }
    return r2(s);
  }

  /** open / kept / broken for a promise that was open. */
  function stateOf(promise, paid, today, graceDays) {
    if (promise.status !== 'open') return promise.status;
    if (r2(paid) >= r2(promise.amount) - 0.005) return 'kept';
    if (dayNum(today) > dayNum(promise.dueDate) + num(graceDays)) return 'broken';
    return 'open';
  }
  const dueToday = (p, today) => p.status === 'open' && p.dueDate === today;
  const late = (p, today) => p.status === 'open' && dayNum(today) > dayNum(p.dueDate);

  /** Broken promises per outlet in the last 90 days. */
  function brokenByOutlet(promises, today) {
    const t = dayNum(today), out = {};
    for (const p of promises || []) {
      if (p.status !== 'broken' || !p.outletId) continue;
      const d = dayNum(p.brokenOn || p.dueDate);
      if (Number.isNaN(d) || t - d > HOLD_WINDOW) continue;
      const o = out[p.outletId] || (out[p.outletId] = { outletId: p.outletId, outletName: p.outletName || '', count: 0, last: '' });
      o.count++;
      if (p.dueDate > o.last) o.last = p.dueDate;
    }
    return out;
  }
  /** The outlets whose new credit orders wait for approval: {outletId: holdDoc}. */
  function holds(promises, cfg, today, nowIso) {
    const c = settings(cfg);
    if (!c.on || !c.holdOrders) return {};
    const out = {};
    for (const o of Object.values(brokenByOutlet(promises, today))) {
      if (o.count >= c.holdCount) out[o.outletId] = { outletId: o.outletId, outletName: o.outletName, broken: o.count, lastBroken: o.last, hold: true, updatedAt: nowIso };
    }
    return out;
  }

  /** Per rep: made, kept, broken, open, and kept out of the decided ones. */
  function repScores(promises) {
    const by = {};
    for (const p of promises || []) {
      if (p.status === 'cancelled') continue;
      const k = p.repId || '-';
      const r = by[k] || (by[k] = { repId: k, repName: p.repName || '—', made: 0, kept: 0, broken: 0, open: 0, amount: 0, collected: 0 });
      r.made++; r.amount = r2(r.amount + num(p.amount));
      if (p.status === 'kept') r.kept++;
      else if (p.status === 'broken') r.broken++;
      else r.open++;
      r.collected = r2(r.collected + Math.min(num(p.paid), num(p.amount)));
    }
    return Object.values(by).map((r) => ({ ...r, rate: r.kept + r.broken ? Math.round((r.kept / (r.kept + r.broken)) * 100) : null }))
      .sort((a, b) => b.made - a.made || a.repName.localeCompare(b.repName));
  }

  /** The newest promise of each outlet (open first) for lists. */
  function latestByOutlet(promises) {
    const out = {};
    const rank = { open: 0, broken: 1, kept: 2 };
    for (const p of promises || []) {
      if (!p.outletId || p.status === 'cancelled') continue;
      const cur = out[p.outletId];
      if (!cur || (rank[p.status] ?? 3) < (rank[cur.status] ?? 3) || ((rank[p.status] ?? 3) === (rank[cur.status] ?? 3) && str(p.createdAt) > str(cur.createdAt))) out[p.outletId] = p;
    }
    return out;
  }

  const fmtDay = (s) => { const n = dayNum(s); if (Number.isNaN(n)) return str(s); const d = new Date(n * 864e5); return `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}`; };
  /** One line about a promise: "RM 2,000.00 by 26 Dec (RM 500.00 paid)". */
  function promiseText(p, money) {
    const m = money || ((n) => num(n).toFixed(2));
    const paid = num(p.paid) > 0 && p.status !== 'kept' ? ` (${m(p.paid)} paid)` : '';
    const what = { open: 'promised', kept: 'kept', broken: 'broken', cancelled: 'cancelled' }[p.status] || p.status;
    return `${m(p.amount)} by ${fmtDay(p.dueDate)}${paid} · ${what}`;
  }
  /** Due-day push to the rep (one per rep, all their outlets due today). */
  function repDueMessage(list, money) {
    const m = money || ((n) => num(n).toFixed(2));
    if (!list || !list.length) return null;
    const names = list.slice(0, 3).map((p) => `${p.outletName} ${m(r2(num(p.amount) - num(p.paid)))}`).join(', ');
    return {
      title: `🤝 ${list.length} payment promise${list.length === 1 ? '' : 's'} due today`,
      body: `${names}${list.length > 3 ? ` and ${list.length - 3} more` : ''}. Visit or call to collect.`,
      data: { type: 'promise_due', screen: 'outlets' },
    };
  }
  /** Head of Sales: promises that were just broken. */
  function brokenMessage(list, money) {
    const m = money || ((n) => num(n).toFixed(2));
    if (!list || !list.length) return null;
    const short = r2(list.reduce((s, p) => s + Math.max(0, num(p.amount) - num(p.paid)), 0));
    const top = list.slice(0, 4).map((p) => `${p.outletName} (${p.repName || 'no rep'})`).join('; ');
    return {
      title: `💔 ${list.length} payment promise${list.length === 1 ? '' : 's'} broken`,
      body: `${m(short)} not paid as promised. ${top}${list.length > 4 ? ` and ${list.length - 4} more` : ''}.`,
      data: { type: 'promises_broken', page: 'receivables' },
    };
  }

  const api = {
    DEFAULTS, HOLD_WINDOW, MAX_AHEAD, settings, settingsError, promiseError, promiseDoc, paidToward, stateOf, dueToday, late,
    brokenByOutlet, holds, repScores, latestByOutlet, promiseText, repDueMessage, brokenMessage, addDays, fmtDay,
  };
  root.Promises = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
