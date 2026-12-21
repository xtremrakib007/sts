// ═══════════════ SALES TARGETS: progress and pace ═══════════════
// Monthly targets live in targets/{userId}-{YYYY-MM} ({amount}); the
// overall team target is targets/__all__-{YYYY-MM}. Sales are the month's
// orders by order date, not cancelled. Pace compares what is done with the
// share of the month gone (today counts as a selling day).
// Product lines: a target may also carry lines { [category]: amount }; a
// line's sales are the order lines whose product is in that category
// (lineOf(productId) gives it), after the line's discount. The ERP's
// 🎯 Rep targets page (Head of Sales) ranks the reps with the same maths.
// Used by js/dashboard.js, the ERP portal (/vendor/targets.js) and tests/targets.test.js.
(function (root) {
  'use strict';
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(v * 100) / 100;
  const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
  // App orders (createdBy, status 'Cancelled') or ERP orders (repId, status 'cancelled').
  const sale = (o, month, uid) => o && !/^cancel/i.test(String(o.status || '')) && String(o.date || '').startsWith(month) && (!uid || (o.createdBy || o.repId) === uid);

  /**
   * @param {{orders: object[], target: number|null, month: string, today: string, uid?: string}} p
   */
  function progress({ orders = [], target, month, today, uid }) {
    const mine = orders.filter((o) => sale(o, month, uid));
    const achieved = r2(mine.reduce((s, o) => s + n(o.total), 0));
    const todaySales = r2(mine.filter((o) => o.date === today).reduce((s, o) => s + n(o.total), 0));
    const total = daysIn(month);
    const thisMonth = today.slice(0, 7) === month;
    const elapsed = thisMonth ? Number(today.slice(8, 10)) : today.slice(0, 7) > month ? total : 0;
    const daysLeft = thisMonth ? total - elapsed + 1 : today.slice(0, 7) < month ? total : 0;
    const t = n(target) > 0 ? n(target) : null;
    const out = { achieved, todaySales, orders: mine.length, target: t, daysInMonth: total, daysLeft,
      projected: elapsed ? r2((achieved / elapsed) * total) : 0 };
    if (!t) return { ...out, pct: null, remaining: null, perDay: null, expected: null, gap: null, pace: 'none' };
    const expected = r2((t * elapsed) / total);
    const remaining = r2(Math.max(0, t - achieved));
    const gap = r2(achieved - expected);
    return { ...out, pct: Math.round((achieved / t) * 100), remaining,
      perDay: daysLeft ? r2(remaining / daysLeft) : null, expected, gap,
      pace: achieved >= t ? 'done' : gap >= -t * 0.02 ? 'on_track' : 'behind' };
  }

  // Every rep's progress for admins (reps with a target or with sales).
  function team({ orders = [], targets = {}, reps = [], month, today }) {
    return reps.map((u) => ({ rep: u, ...progress({ orders, target: targets[u.uid], month, today, uid: u.uid }) }))
      .filter((r) => r.target || r.achieved)
      .sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || b.achieved - a.achieved);
  }

  /** An order line's value after its discount (app lines or ERP lines). */
  function lineValue(it) {
    if (!it || it.free) return 0;
    if (it.total != null && it.productId !== undefined) return n(it.total); // ERP line: already net
    const gross = it._lineTotal != null ? n(it._lineTotal) : n(it.price) * n(it.qty);
    const d = it.discount && typeof it.discount === 'object' ? n(it.discount.amount) : n(it.discount);
    return Math.max(0, gross - d);
  }
  const pidOf = (it) => it.pid || it.productId || '';

  /** Pace of an amount against a target for the month (as progress()). */
  function paceOf(achieved, target, month, today) {
    const t = n(target) > 0 ? n(target) : null;
    if (!t) return { target: null, pct: null, pace: 'none', expected: null };
    const total = daysIn(month);
    const thisMonth = today.slice(0, 7) === month;
    const elapsed = thisMonth ? Number(today.slice(8, 10)) : today.slice(0, 7) > month ? total : 0;
    const expected = r2((t * elapsed) / total);
    return { target: t, pct: Math.round((achieved / t) * 100), expected,
      pace: achieved >= t ? 'done' : achieved - expected >= -t * 0.02 ? 'on_track' : 'behind' };
  }

  /**
   * Sales by product line against the line targets, in the targets' order.
   * @param {{orders: object[], lines: Object<string, number>, month: string, today: string,
   *   uid?: string, lineOf: function(string): string}} p
   */
  function byLine({ orders = [], lines = {}, month, today, uid, lineOf }) {
    const names = Object.keys(lines || {}).filter((k) => n(lines[k]) > 0);
    if (!names.length) return [];
    const sold = {};
    for (const o of orders) {
      if (!sale(o, month, uid)) continue;
      for (const it of o.items || []) {
        const line = lineOf ? lineOf(pidOf(it)) : '';
        if (line && names.includes(line)) sold[line] = (sold[line] || 0) + lineValue(it);
      }
    }
    return names.map((line) => { const achieved = r2(sold[line] || 0); return { line, achieved, ...paceOf(achieved, lines[line], month, today) }; });
  }

  const api = { progress, team, daysIn, byLine, paceOf, lineValue };
  root.SalesTargets = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
