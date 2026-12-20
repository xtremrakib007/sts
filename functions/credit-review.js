// ═══════════════ CREDIT LIMIT REVIEW ═══════════════
// Keep each credit outlet's limit and terms in line with how it actually
// buys and pays. For every credit outlet (outlets: paymentType 'credit',
// creditLimit, creditTerm '7'|'14'|...|'bill_to_bill'|'custom',
// creditCustomDays) from the ERP invoices, the late payer analysis
// (functions/late-payers.js) and broken payment promises (functions/promises.js):
//
//   ⛔ cash    oldest unpaid bill at least `cashDays` (90) days past due
//   ⬇️ lower   paying later than usual, 2+ broken promises in 90 days, or
//              a bill 60+ days past due: limit down `lowerPct` (25 %); with
//              broken promises also the term one step shorter
//   ⬆️ raise   paid on time (usually ≤ 3 days late, lately no worse), no bill
//              more than 7 days past due, no broken promise, and the balance
//              reached `nearPct` (90 %) of the limit at 2+ of the last 6
//              month-ends: limit up `raisePct` (25 %)
//   anything else: no change (not listed)
//
// Finance accepts (or adjusts, or skips) a suggestion in ERP → Credit review:
// that saves stsb_credit_changes/{id}. A raise goes through the Approval
// Rules (kind 'credit_limit', on the increase); once approved, or when no
// approval is needed, the server (creditChangeApply) changes the outlet,
// tells the rep and records who decided.
//
// Settings: stsb_config/creditReview { raisePct, lowerPct, cashDays }.
// Shared by functions/index.js, the ERP portal (/vendor/credit-review.js)
// and tests/credit-review.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const DEFAULTS = { raisePct: 25, lowerPct: 25, cashDays: 90 };
  const NEAR_PCT = 90, NEAR_MONTHS = 2, MONTHS = 6, LOWER_DAYS = 60, RAISE_MAX_LATE = 3, RAISE_MAX_OVERDUE = 7;
  const TERMS = ['bill_to_bill', '7', '14', '30', '45', '60'];

  function dayNum(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
    if (!m) return NaN;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 ? d.getTime() / 864e5 : NaN;
  }
  const live = (v) => v && !['void', 'cancelled'].includes(v.status);

  function settings(raw) {
    const x = raw || {};
    const p = (v, d, lo, hi) => { const n = Math.round(num(v)); return v !== undefined && v !== null && v !== '' && n >= lo && n <= hi ? n : d; };
    return { raisePct: p(x.raisePct, DEFAULTS.raisePct, 5, 100), lowerPct: p(x.lowerPct, DEFAULTS.lowerPct, 5, 90), cashDays: p(x.cashDays, DEFAULTS.cashDays, 30, 365) };
  }
  function settingsError(x) {
    const n = (v) => Math.round(num(v));
    if (!(n(x.raisePct) >= 5 && n(x.raisePct) <= 100)) return 'Raise by must be between 5 and 100 %.';
    if (!(n(x.lowerPct) >= 5 && n(x.lowerPct) <= 90)) return 'Lower by must be between 5 and 90 %.';
    if (!(n(x.cashDays) >= 30 && n(x.cashDays) <= 365)) return 'Move to cash after must be between 30 and 365 days.';
    return '';
  }

  /** The term as days (bill to bill 0, none null), like js/outlet-account.js termDays. */
  function termDays(o) {
    const t = str(o && o.creditTerm);
    if (t === 'bill_to_bill') return 0;
    if (t === 'custom') return num(o.creditCustomDays) > 0 ? Math.round(num(o.creditCustomDays)) : null;
    return /^\d+$/.test(t) && Number(t) > 0 ? Number(t) : null;
  }
  function termLabel(t, custom) {
    if (t === 'bill_to_bill') return 'bill to bill';
    if (t === 'custom') return `${num(custom)} days`;
    if (!t) return 'no term';
    return `${t} days`;
  }
  /** One step shorter: 60 → 45 → 30 → 14 → 7 → bill to bill. */
  function shorterTerm(o) {
    const d = termDays(o);
    if (d === null || d === 0) return null;
    const steps = [0, 7, 14, 30, 45, 60];
    const lower = steps.filter((s) => s < d);
    const s = lower[lower.length - 1];
    return s === 0 ? 'bill_to_bill' : String(s);
  }
  /** Round a limit: to 100 below RM 5,000, else to 500. */
  const roundLimit = (n, up) => { const step = n < 5000 ? 100 : 500; return (up ? Math.ceil : Math.round)(num(n) / step) * step; };

  function monthEnds(today, n) {
    const [y, m] = today.split('-').map(Number);
    const out = [];
    for (let i = 1; i <= n; i++) {
      const d = new Date(Date.UTC(y, m - 1 - i + 1, 0)); // last day of the month i months back
      out.push(`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`);
    }
    return out;
  }

  /**
   * Per outlet: what it bought and owed at each of the last 6 month-ends.
   * A bill counts as owed at a month-end when dated on or before it and not
   * paid by then (paidAt), or still unpaid.
   */
  function usage(invoices, today) {
    const ends = monthEnds(today, MONTHS);
    const from = dayNum(ends[ends.length - 1]) - 31, t = dayNum(today);
    const by = {};
    for (const { v } of invoices || []) {
      if (!live(v) || !v.outletId) continue;
      const d = dayNum(v.date);
      if (Number.isNaN(d)) continue;
      const u = by[v.outletId] || (by[v.outletId] = { bought: 0, owedAt: ends.map(() => 0) });
      if (d > from && d <= t) u.bought = r2(u.bought + num(v.total));
      const paid = v.status === 'paid' && v.paidAt ? dayNum(v.paidAt) : NaN;
      const bal = v.balance !== undefined ? num(v.balance) : v.status === 'paid' ? 0 : num(v.total);
      ends.forEach((e, i) => {
        const ed = dayNum(e);
        if (d > ed) return;
        if (!Number.isNaN(paid)) { if (paid > ed) u.owedAt[i] = r2(u.owedAt[i] + num(v.total)); }
        else if (bal > 0.005) u.owedAt[i] = r2(u.owedAt[i] + (v.status === 'paid' ? 0 : num(v.total)));
      });
    }
    for (const u of Object.values(by)) u.monthly = r2(u.bought / MONTHS);
    return by;
  }

  /**
   * Suggestions for the credit outlets.
   * @param {{outlets:object[], invoices:{id,v}[], habits:object[], promises:object[], today:string, settings?:object}} o
   *   habits: LatePayers.analyse rows; promises: stsb_promises records
   * @return {object[]} rows with action 'cash' | 'lower' | 'raise', biggest first
   */
  function suggest(o) {
    const cfg = settings(o.settings), today = o.today, t = dayNum(today);
    const use = usage(o.invoices, today);
    const habit = Object.fromEntries((o.habits || []).filter((h) => h.outletId).map((h) => [h.outletId, h]));
    const broken = {};
    for (const p of o.promises || []) {
      if (p.status !== 'broken' || !p.outletId) continue;
      const d = dayNum(p.brokenOn || p.dueDate);
      if (!Number.isNaN(d) && t - d <= 90) broken[p.outletId] = (broken[p.outletId] || 0) + 1;
    }
    const out = [];
    for (const ol of o.outlets || []) {
      if (!ol || ol.paymentType !== 'credit' || ol.status === 'inactive' || ol._deleted) continue;
      const id = ol.id || ol._docId;
      if (!id) continue;
      const limit = num(ol.creditLimit), h = habit[id] || {}, u = use[id] || { bought: 0, monthly: 0, owedAt: [] };
      const lateNow = num(h.lateNow), b = broken[id] || 0;
      const near = limit > 0 ? u.owedAt.filter((x) => x >= limit * NEAR_PCT / 100).length : 0;
      const peak = Math.max(0, ...u.owedAt);
      const facts = { limit, term: str(ol.creditTerm), termDays: termDays(ol), monthly: u.monthly, peak, near, usual: h.usual ?? null, recent: h.recent ?? null,
        level: h.level || 'ok', lateNow, overdue: num(h.overdue), broken: b };
      const reasons = [];
      const row = (action, to) => out.push({ outletId: id, outletName: str(ol.name) || '—', zoneId: ol._zoneId || ol.zoneId || '', repId: str(ol.assignedRepId || ol.createdBy),
        action, from: { paymentType: 'credit', creditLimit: limit, creditTerm: str(ol.creditTerm), creditCustomDays: num(ol.creditCustomDays) }, to, reasons: reasons.slice(), facts });
      const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
      if (lateNow >= cfg.cashDays) {
        reasons.push(`oldest unpaid bill is ${days(lateNow)} past due`);
        if (facts.overdue > 0) reasons.push(`${r2(facts.overdue).toFixed(2)} overdue`);
        row('cash', { paymentType: 'cash', creditLimit: 0, creditTerm: '', creditCustomDays: 0 });
        continue;
      }
      if (facts.level === 'slipping' || b >= 2 || lateNow >= LOWER_DAYS) {
        if (facts.level === 'slipping') reasons.push(`paying later than usual (lately ${days(num(h.recent))}, usually ${num(h.usual)})`);
        if (b >= 2) reasons.push(`${b} broken payment promises in 90 days`);
        if (lateNow >= LOWER_DAYS) reasons.push(`a bill is ${days(lateNow)} past due`);
        const newLimit = limit > 0 ? Math.max(0, roundLimit(limit * (1 - cfg.lowerPct / 100))) : 0;
        const term = b >= 2 ? shorterTerm(ol) : null;
        if (newLimit === limit && !term) continue;
        row('lower', { paymentType: 'credit', creditLimit: newLimit, creditTerm: term || str(ol.creditTerm), creditCustomDays: term ? 0 : num(ol.creditCustomDays) });
        continue;
      }
      const onTime = h.usual === undefined || h.usual === null ? true : num(h.usual) <= RAISE_MAX_LATE && (h.recent === null || h.recent === undefined || num(h.recent) <= num(h.usual) + RAISE_MAX_LATE);
      if (limit > 0 && near >= NEAR_MONTHS && onTime && lateNow <= RAISE_MAX_OVERDUE && b === 0 && h.level !== 'watch') {
        reasons.push(`balance reached ${NEAR_PCT}% of the limit at ${near} of the last ${MONTHS} month-ends`);
        reasons.push(h.usual === undefined || h.usual === null ? 'no late payments' : `pays ${num(h.usual) > 0 ? days(num(h.usual)) + ' late on average' : 'on time'}`);
        if (u.monthly > 0) reasons.push(`buys about ${u.monthly.toFixed(2)} a month`);
        row('raise', { paymentType: 'credit', creditLimit: roundLimit(limit * (1 + cfg.raisePct / 100), true), creditTerm: str(ol.creditTerm), creditCustomDays: num(ol.creditCustomDays) });
      }
    }
    const rank = { cash: 0, lower: 1, raise: 2 };
    return out.sort((a, b) => rank[a.action] - rank[b.action] || b.facts.overdue - a.facts.overdue || b.facts.limit - a.facts.limit);
  }

  const ACTIONS = { cash: '⛔ Move to cash', lower: '⬇️ Lower', raise: '⬆️ Raise', custom: '✏️ Change' };
  /** "Limit 5,000.00 → 6,300.00 · term 30 days → 14 days" */
  function changeText(from, to, money) {
    const m = money || ((n) => num(n).toFixed(2));
    if (to.paymentType === 'cash') return `credit (limit ${m(from.creditLimit)}) → cash only`;
    const parts = [];
    if (num(to.creditLimit) !== num(from.creditLimit)) parts.push(`limit ${m(from.creditLimit)} → ${m(to.creditLimit)}`);
    if (str(to.creditTerm) !== str(from.creditTerm) || num(to.creditCustomDays) !== num(from.creditCustomDays)) parts.push(`term ${termLabel(from.creditTerm, from.creditCustomDays)} → ${termLabel(to.creditTerm, to.creditCustomDays)}`);
    return parts.join(' · ') || 'no change';
  }
  /** The amount the Approval Rules compare: how much more credit (0 for a cut). */
  const increase = (from, to) => (to.paymentType === 'cash' ? 0 : Math.max(0, r2(num(to.creditLimit) - num(from.creditLimit))));

  /** What is wrong with a change Finance is about to save ('' when fine). */
  function changeError(from, to) {
    if (!to || !['credit', 'cash'].includes(to.paymentType)) return 'Choose credit or cash.';
    if (to.paymentType === 'credit') {
      if (!(num(to.creditLimit) > 0)) return 'Enter the new credit limit.';
      if (num(to.creditLimit) > 10000000) return 'That limit is too large.';
      if (!TERMS.includes(str(to.creditTerm)) && !(str(to.creditTerm) === 'custom' && num(to.creditCustomDays) >= 1 && num(to.creditCustomDays) <= 180)) return 'Choose the credit term.';
    }
    if (changeText(from, to) === 'no change') return 'Nothing would change.';
    return '';
  }

  /** The record for stsb_credit_changes. */
  function changeDoc(s, to, who, nowIso, approval, note) {
    const from = s.from;
    const t = to.paymentType === 'cash' ? { paymentType: 'cash', creditLimit: 0, creditTerm: '', creditCustomDays: 0 }
      : { paymentType: 'credit', creditLimit: r2(to.creditLimit), creditTerm: str(to.creditTerm), creditCustomDays: str(to.creditTerm) === 'custom' ? Math.round(num(to.creditCustomDays)) : 0 };
    const same = s.to && num(s.to.creditLimit) === t.creditLimit && str(s.to.creditTerm) === t.creditTerm && s.to.paymentType === t.paymentType;
    const d = {
      outletId: s.outletId, outletName: str(s.outletName).slice(0, 120), zoneId: str(s.zoneId), repId: str(s.repId),
      action: s.action && same ? s.action : 'custom', suggested: !!(s.action && same), from, to: t,
      increase: increase(from, t), reasons: (s.reasons || []).slice(0, 6).map((x) => str(x).slice(0, 160)), note: str(note).slice(0, 200),
      status: 'submitted', createdBy: who.uid, createdByName: str(who.name).slice(0, 80), createdAt: nowIso,
    };
    if (approval) d.approval = approval;
    return d;
  }
  /** Ready for the server to apply: submitted, approved or never needed approval, not done yet. */
  const readyToApply = (d) => !!d && d.status === 'submitted' && !d.appliedAt && (!d.approval || d.approval.status === 'approved');

  /** The fields the server writes on the outlet. */
  function outletPatch(d, nowIso, by) {
    const t = d.to;
    return {
      paymentType: t.paymentType, creditLimit: t.creditLimit, creditTerm: t.creditTerm, creditCustomDays: t.creditCustomDays,
      creditStatus: t.paymentType === 'credit' ? 'approved' : 'none', creditApprovedBy: by, creditReviewedAt: nowIso, creditChangeId: d.id || '',
      updatedBy: by, updatedAt: nowIso,
    };
  }
  /** The push to the rep. */
  function repMessage(d, money) {
    return {
      title: `💳 Credit changed: ${d.outletName}`,
      body: `${changeText(d.from, d.to, money)}.${d.to.paymentType === 'cash' ? ' Take cash for new orders.' : ''}`,
      data: { type: 'credit_change', outletId: d.outletId },
    };
  }
  /** Credit given vs used for the Director's card. */
  function summary(outlets, invoices, suggestions) {
    let given = 0, used = 0, count = 0;
    const owed = {};
    for (const { v } of invoices || []) {
      if (!live(v) || !v.outletId) continue;
      const bal = v.balance !== undefined ? num(v.balance) : v.status === 'paid' ? 0 : num(v.total);
      if (bal > 0.005) owed[v.outletId] = r2((owed[v.outletId] || 0) + bal);
    }
    for (const o of outlets || []) {
      if (!o || o.paymentType !== 'credit' || o._deleted) continue;
      count++; given = r2(given + num(o.creditLimit)); used = r2(used + (owed[o.id || o._docId] || 0));
    }
    const by = { cash: 0, lower: 0, raise: 0 };
    (suggestions || []).forEach((s) => { by[s.action] = (by[s.action] || 0) + 1; });
    return { outlets: count, given, used, pct: given > 0 ? Math.round((used / given) * 100) : null, suggestions: (suggestions || []).length, ...by };
  }

  const api = {
    DEFAULTS, ACTIONS, TERMS, settings, settingsError, termDays, termLabel, shorterTerm, roundLimit, monthEnds, usage, suggest,
    changeText, increase, changeError, changeDoc, readyToApply, outletPatch, repMessage, summary,
  };
  root.CreditReview = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
