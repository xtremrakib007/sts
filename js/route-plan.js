// ═══════════════ ROUTE PLAN: who visits which outlets today ═══════════════
// A route can be given visit days (route.days: 1 = Monday … 7 = Sunday).
// On those days its rep should visit every outlet on it. An outlet counts as
// visited when, that day, it got an order (not cancelled), a no-order visit
// or a collection. Used by js/routes.js (Today's plan for reps, compliance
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
  function dayActivity({ orders = [], visits = [], collections = [], date }) {
    const m = {};
    const at = (id) => (m[id] = m[id] || { ordered: 0, orderValue: 0, noOrder: '', collected: 0, by: new Set() });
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
    return m;
  }
  const visited = (a) => !!(a && (a.ordered || a.noOrder || a.collected));
  const stateOf = (a) => (!a ? 'todo' : a.ordered ? 'ordered' : a.noOrder ? 'no_order' : a.collected ? 'collected' : 'todo');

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
  function compliance({ routes, outlets, reps, orders, visits, collections, date }) {
    const activity = dayActivity({ orders, visits, collections, date });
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

  const api = { DAY_NAMES, weekday, routeDays, routesOn, dayActivity, visited, planFor, compliance };
  root.RoutePlan = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
