// ═══════════════ MY DAY: a rep's end-of-day summary ═══════════════
// One screen before the rep checks out (Attendance → Check Out) and on the
// home tile "📋 My day": orders, collections and the cash to hand in, outlet
// check-ins and time spent, no-order visits with their reasons, today's route
// plan (js/route-plan.js) and what is still open. Pure logic, tested in
// tests/day-summary.test.js; the screen is in js/attendance.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(v * 100) / 100;
  const cancelled = (o) => String(o.status || '').toLowerCase() === 'cancelled';

  /**
   * @param {{date:string, uid:string, orders?:object[], collections?:object[], visits?:object[],
   *          checkins?:object[], routes?:object[], outlets?:object[], queued?:number}} p
   *   orders, collections, visits (no-order), checkins (outletVisits): this rep's records;
   *   others' and other days' are left out here too. queued: writes waiting to send.
   */
  function summarize(p) {
    const { date, uid } = p;
    const mine = (x) => x && x.date === date && (!x.createdBy || x.createdBy === uid);
    const orders = (p.orders || []).filter(mine);
    const live = orders.filter((o) => !cancelled(o));
    // A payment the ERP rejected or voided does not count (js/payment-controls.js).
    const cols = (p.collections || []).filter(mine).filter((c) => !['rejected', 'void'].includes(String(c.erpStatus || c.status || '')));
    const np = (p.visits || []).filter(mine);
    const ci = (p.checkins || []).filter(mine);
    const names = Object.fromEntries((p.outlets || []).map((o) => [o.id, o.name || '']));
    const nameOf = (x) => x.outletName || names[x.outletId] || '';

    const byMode = {};
    cols.forEach((c) => { const m = c.mode || 'Other'; byMode[m] = r2((byMode[m] || 0) + num(c.amount)); });
    const reasons = {};
    np.forEach((v) => { const r = v.reason || 'No reason'; reasons[r] = (reasons[r] || 0) + 1; });

    const timed = ci.filter((v) => typeof v.durationMin === 'number');
    const minutes = timed.reduce((s, v) => s + v.durationMin, 0);
    const open = ci.filter((v) => v.status === 'open');

    // Outlets where something happened, and where an order was taken.
    const touched = new Set([...live, ...cols, ...np, ...ci].map((x) => x.outletId).filter(Boolean));
    const ordered = new Set(live.map((o) => o.outletId).filter(Boolean));

    let plan = null;
    const RP = root.RoutePlan;
    if (RP && (p.routes || []).length) {
      const activity = RP.dayActivity({ orders: live, visits: np, collections: cols, checkins: ci, date });
      const pl = RP.planFor({ routes: p.routes, outlets: p.outlets || [], activity, date, repId: uid });
      if (pl.planned) {
        plan = { routes: pl.routes.map((r) => r.name || ''), planned: pl.planned, visited: pl.visited,
          pct: Math.round((pl.visited / pl.planned) * 100),
          missed: pl.stops.filter((s) => s.state === 'todo').map((s) => s.outlet.name || '') };
      }
    }

    const value = r2(live.reduce((s, o) => s + num(o.total), 0));
    const collected = r2(cols.reduce((s, c) => s + num(c.amount), 0));
    const cash = r2(byMode.Cash || 0);
    const held = live.filter((o) => String(o.status || '') === 'Pending').length;

    const todo = [];
    open.forEach((v) => todo.push({ kind: 'open_visit', text: `Still checked in at ${nameOf(v) || 'an outlet'}: check out there first` }));
    if (num(p.queued) > 0) todo.push({ kind: 'queued', text: `${num(p.queued)} change${num(p.queued) === 1 ? '' : 's'} waiting to send: get online before you leave` });
    if (plan && plan.missed.length) todo.push({ kind: 'missed', text: `${plan.missed.length} planned outlet${plan.missed.length === 1 ? '' : 's'} not visited` });
    if (held) todo.push({ kind: 'held', text: `${held} order${held === 1 ? '' : 's'} waiting for approval` });
    if (cash > 0) todo.push({ kind: 'cash', text: `Hand in the cash you collected` });

    return {
      date,
      orders: { count: live.length, value, cancelled: orders.length - live.length, held,
        avg: live.length ? r2(value / live.length) : 0,
        list: live.map((o) => ({ outlet: nameOf(o), total: r2(num(o.total)), status: o.status || '', van: !!o.vanSale }))
          .sort((a, b) => b.total - a.total) },
      collections: { count: cols.length, total: collected, cash, byMode },
      noOrder: { count: np.length, reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]) },
      checkins: { count: ci.length, outlets: new Set(ci.map((v) => v.outletId)).size, minutes,
        avgMin: timed.length ? Math.round(minutes / timed.length) : null, open: open.length },
      outlets: { visited: touched.size, ordered: ordered.size,
        strikeRate: touched.size ? Math.round((ordered.size / touched.size) * 100) : null },
      plan,
      todo,
    };
  }

  /** Plain text to share (WhatsApp to the manager). money: number → 'RM 1.00'. */
  function text(s, who, money) {
    const m = money || ((v) => 'RM ' + num(v).toFixed(2));
    const L = [`📋 ${who ? who + ' · ' : ''}${s.date}`,
      `📦 Orders: ${s.orders.count} · ${m(s.orders.value)}${s.orders.held ? ` (${s.orders.held} waiting approval)` : ''}`,
      `💰 Collected: ${m(s.collections.total)}${s.collections.count ? ' · ' + Object.entries(s.collections.byMode).map(([k, v]) => `${k} ${m(v)}`).join(', ') : ''}`,
      `🏪 Outlets: ${s.outlets.visited} visited, ${s.outlets.ordered} ordered${s.outlets.strikeRate != null ? ` (${s.outlets.strikeRate}%)` : ''}`];
    if (s.checkins.count) L.push(`📍 Check-ins: ${s.checkins.count}${s.checkins.avgMin != null ? ` · avg ${s.checkins.avgMin} min` : ''}`);
    if (s.noOrder.count) L.push(`📝 No order: ${s.noOrder.count} (${s.noOrder.reasons.map(([r, n]) => `${r} ${n}`).join(', ')})`);
    if (s.plan) L.push(`🗺️ Plan: ${s.plan.visited}/${s.plan.planned} (${s.plan.pct}%)${s.plan.missed.length ? ' · missed ' + s.plan.missed.join(', ') : ''}`);
    return L.join('\n');
  }

  const api = { summarize, text };
  root.DaySummary = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
