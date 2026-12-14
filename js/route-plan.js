// ═══════════════ ROUTE PLAN: who visits which outlets today ═══════════════
// A route can be given visit days (route.days: 1 = Monday … 7 = Sunday).
// On those days its rep should visit every outlet on it. An outlet counts as
// visited when, that day, it got an order (not cancelled), a no-order visit,
// a collection or a check-in (js/outlet-visits.js). Used by js/routes.js (Today's plan for reps, compliance
// for admins) and tests/route-plan.test.js.
(function (root) {
  'use strict';
  const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  // 'YYYY-MM-DD' → 1 (Monday) … 7 (Sunday)
  function weekday(date) {
    const d = new Date(date + 'T00:00:00Z').getUTCDay();
    return d === 0 ? 7 : d;
  }
  const routeRep = (r) => r.repId || '';
  const routeDays = (r) => (Array.isArray(r.days) ? r.days.map(Number).filter((d) => d >= 1 && d <= 7) : []);

  function routesOn(routes, date, repId) {
    const wd = weekday(date);
    return (routes || []).filter((r) => routeDays(r).includes(wd) && (!repId || routeRep(r) === repId));
  }

  // What happened at each outlet on the day.
  function dayActivity({ orders = [], visits = [], collections = [], checkins = [], date }) {
    const m = {};
    const at = (id) => (m[id] = m[id] || { ordered: 0, orderValue: 0, noOrder: '', collected: 0, checkedIn: 0, by: new Set() });
    orders.forEach((o) => {
      if (!o.outletId || o.date !== date || o.status === 'Cancelled') return;
      const a = at(o.outletId); a.ordered++; a.orderValue += Number(o.total) || 0; if (o.createdBy) a.by.add(o.createdBy);
    });
    visits.forEach((v) => {
      if (!v.outletId || v.date !== date) return;
      const a = at(v.outletId); a.noOrder = a.noOrder || v.reason || 'Visited'; if (v.createdBy) a.by.add(v.createdBy);
    });
    collections.forEach((c) => {
      if (!c.outletId || c.date !== date) return;
      const a = at(c.outletId); a.collected += Number(c.amount) || 0; if (c.createdBy) a.by.add(c.createdBy);
    });
    // Outlet check-ins (js/outlet-visits.js)
    checkins.forEach((v) => {
      if (!v.outletId || v.date !== date) return;
      const a = at(v.outletId); a.checkedIn++; if (v.createdBy) a.by.add(v.createdBy);
    });
    return m;
  }
  const visited = (a) => !!(a && (a.ordered || a.noOrder || a.collected || a.checkedIn));
  const stateOf = (a) => (!a ? 'todo' : a.ordered ? 'ordered' : a.noOrder ? 'no_order' : a.collected ? 'collected' : a.checkedIn ? 'checked_in' : 'todo');

  /**
   * One rep's plan for a day.
   * @return {{routes: object[], stops: object[], planned: number, visited: number, ordered: number}}
   */
  function planFor({ routes, outlets, activity, date, repId }) {
    const today = routesOn(routes, date, repId);
    const ids = new Set(today.map((r) => r.id));
    const name = Object.fromEntries(today.map((r) => [r.id, r.name || '']));
    const stops = (outlets || []).filter((o) => o.routeId && ids.has(o.routeId) && o.status !== 'inactive' && !o.deleted)
      .map((o) => ({ outlet: o, route: name[o.routeId], state: stateOf(activity[o.id]), act: activity[o.id] || null }));
    return { routes: today, stops, planned: stops.length,
      visited: stops.filter((s) => s.state !== 'todo').length,
      ordered: stops.filter((s) => s.state === 'ordered').length };
  }

  /**
   * Every rep's plan for a day, for admins: planned outlets, visited,
   * orders, compliance (visited ÷ planned) and visits off the plan.
   */
  function compliance({ routes, outlets, reps, orders, visits, collections, checkins, date }) {
    const activity = dayActivity({ orders, visits, collections, checkins, date });
    return (reps || []).map((u) => {
      const p = planFor({ routes, outlets, activity, date, repId: u.uid });
      const plannedIds = new Set(p.stops.map((s) => s.outlet.id));
      const offPlan = Object.entries(activity).filter(([id, a]) => !plannedIds.has(id) && a.by.has(u.uid)).length;
      const orderCount = (orders || []).filter((o) => o.date === date && o.status !== 'Cancelled' && o.createdBy === u.uid).length;
      return { rep: u, routes: p.routes, planned: p.planned, visited: p.visited, missed: p.stops.filter((s) => s.state === 'todo'),
        orders: orderCount, offPlan, pct: p.planned ? Math.round((p.visited / p.planned) * 100) : null };
    }).filter((r) => r.planned || r.orders || r.offPlan)
      .sort((a, b) => (a.pct == null) - (b.pct == null) || (a.pct ?? 0) - (b.pct ?? 0));
  }

  /** Every date from `from` to `to` ('YYYY-MM-DD', both included; at most 366). */
  function eachDay(from, to) {
    const out = [];
    let t = Date.parse(from + 'T00:00:00Z');
    const end = Date.parse(to + 'T00:00:00Z');
    while (Number.isFinite(t) && t <= end && out.length < 366) {
      const d = new Date(t); // UTC midnight of a calendar date: its UTC parts are that date
      out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`);
      t += 86400000;
    }
    return out;
  }

  /**
   * Each route over a period: the days it was planned, outlet visits
   * planned (outlets × planned days), how many of those were visited,
   * orders and sales at its outlets, and compliance (visited ÷ planned).
   * Weakest compliance first, routes never planned last.
   */
  function routePerformance({ routes, outlets, orders = [], visits = [], collections = [], from, to }) {
    const days = eachDay(from, to);
    const live = (outlets || []).filter((o) => o.routeId && o.status !== 'inactive' && !o.deleted);
    const byRoute = {};
    live.forEach((o) => { (byRoute[o.routeId] = byRoute[o.routeId] || []).push(o); });
    const act = Object.fromEntries(days.map((d) => [d, dayActivity({ orders, visits, collections, date: d })]));
    return (routes || []).map((r) => {
      const outs = byRoute[r.id] || [];
      const ids = new Set(outs.map((o) => o.id));
      const planDays = days.filter((d) => routeDays(r).includes(weekday(d)));
      let planned = 0, done = 0;
      planDays.forEach((d) => outs.forEach((o) => { planned++; if (visited(act[d][o.id])) done++; }));
      const ord = orders.filter((o) => ids.has(o.outletId) && o.date >= from && o.date <= to && o.status !== 'Cancelled');
      return {
        route: r, outlets: outs.length, planDays: planDays.length, planned, visited: done,
        orders: ord.length, sales: Math.round(ord.reduce((s, o) => s + (Number(o.total) || 0), 0) * 100) / 100,
        pct: planned ? Math.round((done / planned) * 100) : null,
      };
    }).sort((a, b) => (a.pct == null) - (b.pct == null) || (a.pct ?? 0) - (b.pct ?? 0) || String(a.route.name || '').localeCompare(String(b.route.name || '')));
  }

  /**
   * Visit compliance day by day for each rep (newest day first): a grid of
   * the rep's planned / visited / % per day, from compliance().
   */
  function complianceHistory({ routes, outlets, reps, orders = [], visits = [], collections = [], from, to }) {
    return eachDay(from, to).reverse().map((date) => {
      const rows = compliance({ routes, outlets, reps, orders, visits, collections, date });
      return { date, byRep: Object.fromEntries(rows.map((r) => [r.rep.uid, { planned: r.planned, visited: r.visited, orders: r.orders, pct: r.pct }])) };
    });
  }

  const api = { DAY_NAMES, weekday, routeDays, routesOn, dayActivity, visited, planFor, compliance, eachDay, routePerformance, complianceHistory };
  root.RoutePlan = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
