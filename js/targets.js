// ═══════════════ SALES TARGETS: progress and pace ═══════════════
// Monthly targets live in targets/{userId}-{YYYY-MM} ({amount}); the
// overall team target is targets/__all__-{YYYY-MM}. Sales are the month's
// orders by order date, not cancelled. Pace compares what is done with the
// share of the month gone (today counts as a selling day).
// Used by js/dashboard.js and tests/targets.test.js.
(function (root) {
  'use strict';
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(v * 100) / 100;
  const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
  const sale = (o, month, uid) => o && o.status !== 'Cancelled' && String(o.date || '').startsWith(month) && (!uid || o.createdBy === uid);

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

  const api = { progress, team, daysIn };
  root.SalesTargets = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
