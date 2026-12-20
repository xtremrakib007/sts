// ═══════════════ ROUTE ACCESS: which outlets a rep may order for ═══════════════
// New Order opens on route cards, then the route's outlets (js/orders.js).
// The owner chooses which routes a sales rep sees (config/visitRules.routeAccess):
//   'mine'  (default) — the rep's own routes and outlets
//   'all'   — every route
//   'today' — only the routes planned for the rep today (route visit days,
//             js/route-plan.js)
// On top of that, always:
//   - routes and outlets an admin opened for the rep for the day (a route
//     request the rep sent, approved: routeRequests)
//   - outlets the rep visited in the last few days (RECENT_DAYS), so a
//     follow-up order there needs no new visit.
// Admins, regional managers and the office see every route.
// A sales rep's New Order opens on todayList(): the outlets of the routes
// planned for them today, plus whatever was opened for today only (approved
// requests, routes and outlets the rep opened, outlets checked in at today).
// The rep's own additions are kept for one day (addedFor / addToday).
// Weekly visit counts for managers: weekCounts().
// Tested in tests/route-access.test.js.
(function (root) {
  'use strict';

  const MODES = {
    mine: 'Their own routes and outlets',
    all: 'All routes',
    today: "Only today's routes (route visit days)",
  };
  const RECENT_DAYS = 3;
  const MAX_OUTLETS = 30;
  const MAX_REASON = 200;

  function modeOf(cfg) {
    const m = cfg && cfg.routeAccess;
    return MODES[m] ? m : 'mine';
  }

  // Dates are 'YYYY-MM-DD' day keys (local day, never the UTC clock); the
  // arithmetic below only moves along the calendar.
  const p2 = (x) => String(x).padStart(2, '0');
  function addDays(date, n) {
    const d = new Date(String(date) + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + n);
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
  }
  /** The RECENT_DAYS days before today, newest first. */
  function recentDates(today, n = RECENT_DAYS) {
    return Array.from({ length: n }, (_, i) => addDays(today, -(i + 1)));
  }
  /** Monday of the week the date is in. */
  function weekStart(date) {
    const wd = new Date(String(date) + 'T00:00:00Z').getUTCDay(); // 0 = Sunday
    return addDays(date, -((wd + 6) % 7));
  }

  const routeDays = (r) => (Array.isArray(r.days) ? r.days.map(Number).filter((d) => d >= 1 && d <= 7) : []);
  function weekday(date) {
    const d = new Date(String(date) + 'T00:00:00Z').getUTCDay();
    return d === 0 ? 7 : d;
  }
  const live = (o) => o && o.status !== 'inactive' && !o.deleted;

  /** What an admin opened for this rep on this day (approved route requests). */
  function grantsFor(requests, repId, date) {
    const routeIds = new Set(), outletIds = new Set();
    for (const q of requests || []) {
      if (!q || q.repId !== repId || q.date !== date || q.status !== 'approved') continue;
      if (q.routeId) routeIds.add(q.routeId);
      (Array.isArray(q.outletIds) ? q.outletIds : []).forEach((id) => id && outletIds.add(id));
    }
    return { routeIds: [...routeIds], outletIds: [...outletIds] };
  }

  /**
   * The route cards on New Order.
   * restricted: a sales rep (others see every route).
   * recent: { outletId: 'YYYY-MM-DD' } outlets the rep visited lately.
   * @return {{routes: {route, outlets, opened, planned}[], loose: object[], opened: object[],
   *           recent: object[], ids: Set<string>, mode: string, plannedToday: boolean}}
   *   routes: route cards; loose: the rep's outlets with no route (not in 'today');
   *   opened: single outlets opened for the day; recent: visited lately (any route).
   *   ids: every outlet the person may order for.
   */
  function view({ mode, restricted, routes, outlets, date, repId, grants, recent }) {
    mode = MODES[mode] ? mode : 'mine';
    routes = routes || [];
    const all = (outlets || []).filter(live);
    const g = grants || { routeIds: [], outletIds: [] };
    const byRoute = {};
    all.forEach((o) => { if (o.routeId) (byRoute[o.routeId] = byRoute[o.routeId] || []).push(o); });
    const mineOutlet = (o) => o.createdBy === repId || o.assignedRepId === repId;
    const wd = weekday(date);
    const planned = (r) => r.repId === repId && routeDays(r).includes(wd);
    const grantedRoute = new Set(g.routeIds || []);

    let shown;
    if (!restricted || mode === 'all') shown = routes;
    else if (mode === 'today') shown = routes.filter((r) => planned(r) || grantedRoute.has(r.id));
    else shown = routes.filter((r) => r.repId === repId || grantedRoute.has(r.id) || (byRoute[r.id] || []).some(mineOutlet));

    const cards = shown.map((r) => {
      const own = !restricted || mode !== 'mine' || r.repId === repId || grantedRoute.has(r.id);
      return { route: r, outlets: (byRoute[r.id] || []).filter((o) => own || mineOutlet(o)),
        opened: restricted && grantedRoute.has(r.id) && !(mode === 'today' ? planned(r) : mode === 'all' || r.repId === repId),
        planned: planned(r) };
    }).filter((c) => c.outlets.length || c.opened || c.planned)
      .sort((a, b) => (b.planned - a.planned) || String(a.route.name || '').localeCompare(String(b.route.name || '')));

    const known = new Set(routes.map((r) => r.id));
    const loose = all.filter((o) => (!o.routeId || !known.has(o.routeId)) && (!restricted || (mode !== 'today' && mineOutlet(o))));
    const ids = new Set();
    cards.forEach((c) => c.outlets.forEach((o) => ids.add(o.id)));
    loose.forEach((o) => ids.add(o.id));
    const opened = all.filter((o) => (g.outletIds || []).includes(o.id) && !ids.has(o.id));
    opened.forEach((o) => ids.add(o.id));
    const rec = recent || {};
    const recentList = all.filter((o) => rec[o.id]).sort((a, b) => String(rec[b.id]).localeCompare(String(rec[a.id])));
    recentList.forEach((o) => ids.add(o.id));
    return { routes: cards, loose, opened, recent: recentList, ids, mode, plannedToday: cards.some((c) => c.planned) };
  }

  /** A rep's request to open a route, or some of its outlets, for one day. */
  function requestError(q) {
    if (!q) return 'Nothing to send';
    const outs = Array.isArray(q.outletIds) ? q.outletIds : [];
    if (!q.routeId && !outs.length) return 'Choose a route or at least one outlet';
    if (outs.length > MAX_OUTLETS) return `At most ${MAX_OUTLETS} outlets in one request`;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(q.date || ''))) return 'Choose the day';
    const why = String(q.reason || '').trim();
    if (why.length < 3) return 'Say why you need it';
    if (why.length > MAX_REASON) return 'The reason is too long';
    return '';
  }

  /** Short words for a request: "Route A" / "3 outlets on Route A". */
  function requestLabel(q) {
    const n = Array.isArray(q.outletIds) ? q.outletIds.length : 0;
    const route = q.routeName || 'another route';
    if (!n) return route;
    if (n === 1 && q.outletNames && q.outletNames[0]) return q.outletNames[0] + (q.routeName ? ' (' + q.routeName + ')' : '');
    return `${n} outlets` + (q.routeName ? ' on ' + q.routeName : '');
  }

  /**
   * Visits per outlet in a week: one per rep per day (two check-ins at the
   * same shop on one day are one visit). visits: outletVisits documents.
   * @return {{[outletId]: {visits: number, reps: number, last: string}}}
   */
  function weekCounts(visits, from, to) {
    const seen = new Set(), out = {};
    for (const v of visits || []) {
      if (!v || !v.outletId || !v.date || v.date < from || (to && v.date > to)) continue;
      const k = v.outletId + '|' + (v.createdBy || '') + '|' + v.date;
      if (seen.has(k)) continue;
      seen.add(k);
      const c = (out[v.outletId] = out[v.outletId] || { visits: 0, reps: new Set(), last: '' });
      c.visits++;
      if (v.createdBy) c.reps.add(v.createdBy);
      if (v.date > c.last) c.last = v.date;
    }
    Object.values(out).forEach((c) => { c.reps = c.reps.size; });
    return out;
  }
  /**
   * The requests to send for what the rep ticked on the Route permission
   * page: one per route, and the outlets in groups of MAX_OUTLETS (with the
   * route's name when they are all on one route).
   */
  function buildRequests({ routeIds, outletIds, routes, outlets, base }) {
    const rById = Object.fromEntries((routes || []).map((r) => [r.id, r]));
    const oById = Object.fromEntries((outlets || []).map((o) => [o.id, o]));
    const picked = new Set(routeIds || []);
    const out = [...picked].filter((id) => rById[id]).map((id) => ({ ...base, routeId: id, routeName: rById[id].name || '', outletIds: [], outletNames: [] }));
    // Outlets on a route asked for whole are already in it.
    const outs = [...new Set(outletIds || [])].filter((id) => oById[id] && !picked.has(oById[id].routeId));
    for (let i = 0; i < outs.length; i += MAX_OUTLETS) {
      const part = outs.slice(i, i + MAX_OUTLETS);
      const rIds = new Set(part.map((id) => oById[id].routeId || ''));
      const one = rIds.size === 1 ? rById[[...rIds][0]] : null;
      out.push({ ...base, routeId: '', routeName: one ? one.name || '' : '', outletIds: part, outletNames: part.map((id) => oById[id].name || '') });
    }
    return out;
  }

  /**
   * What a sales rep may ask to open (Route permission): only their own
   * routes (route.repId) and their own outlets (on those routes, or made by
   * or assigned to them). Other reps' routes and outlets are not listed.
   * @return {{routeIds: Set<string>, outletIds: Set<string>}}
   */
  function requestable({ routes, outlets, repId }) {
    const routeIds = new Set((routes || []).filter((r) => r && repId && r.repId === repId).map((r) => r.id));
    const outletIds = new Set((outlets || []).filter((o) => live(o) && repId
      && (routeIds.has(o.routeId) || o.createdBy === repId || o.assignedRepId === repId)).map((o) => o.id));
    return { routeIds, outletIds };
  }

  /**
   * The rep's outlets for today, one list (New Order opens on it as outlet
   * cards): the outlets of today's planned routes, then the extras for today
   * only (temp: true, gone tomorrow): routes an admin opened (v.routes
   * opened), single outlets opened (v.opened), and extra.routeIds /
   * extra.outletIds (approved requests, what the rep opened today, outlets
   * checked in at today). Only outlets the person may order for (v.ids).
   * @return {{outlet, route: object|null, temp: boolean}[]}
   */
  function todayList(v, extra) {
    if (!v) return [];
    const x = extra || {};
    const where = {}, routeOf = {};
    (v.routes || []).forEach((c) => (c.outlets || []).forEach((o) => { where[o.id] = o; routeOf[o.id] = c.route; }));
    [v.loose, v.opened, v.recent].forEach((l) => (l || []).forEach((o) => { if (!where[o.id]) where[o.id] = o; }));
    const out = [], seen = new Set();
    const add = (o, temp) => {
      if (!o || seen.has(o.id) || (v.ids && !v.ids.has(o.id))) return;
      seen.add(o.id);
      out.push({ outlet: o, route: routeOf[o.id] || null, temp: !!temp });
    };
    (v.routes || []).filter((c) => c.planned).forEach((c) => c.outlets.forEach((o) => add(o, false)));
    const extraRoutes = new Set(x.routeIds || []);
    (v.routes || []).filter((c) => c.opened || extraRoutes.has(c.route.id)).forEach((c) => c.outlets.forEach((o) => add(o, true)));
    (v.opened || []).forEach((o) => add(o, true));
    (x.outletIds || []).forEach((id) => add(where[id], true));
    return out;
  }

  // What the rep opened today, saved on the phone as { date, routeIds, outletIds }.
  // A save from another day counts as nothing, so additions drop off overnight.
  const MAX_ADDED = 50;
  const idList = (a) => (Array.isArray(a) ? a.filter((id) => typeof id === 'string' && id) : []);
  function addedFor(saved, date) {
    if (!saved || saved.date !== date) return { routeIds: [], outletIds: [] };
    return { routeIds: idList(saved.routeIds), outletIds: idList(saved.outletIds) };
  }
  function addToday(saved, date, add) {
    const cur = addedFor(saved, date), a = add || {};
    const push = (list, id) => (id && !list.includes(id) ? [...list, id].slice(-MAX_ADDED) : list);
    return { date, routeIds: push(cur.routeIds, a.routeId), outletIds: push(cur.outletIds, a.outletId) };
  }
  function removeToday(saved, date, rm) {
    const cur = addedFor(saved, date), r = rm || {};
    return { date, routeIds: cur.routeIds.filter((id) => id !== r.routeId), outletIds: cur.outletIds.filter((id) => id !== r.outletId) };
  }

  const countLabel = (n) => (n ? `${n} visit${n === 1 ? '' : 's'} this week` : 'Not visited this week');

  const api = { MODES, RECENT_DAYS, MAX_OUTLETS, modeOf, addDays, recentDates, weekStart, grantsFor, view, requestError, requestLabel, buildRequests, requestable, todayList, addedFor, addToday, removeToday, weekCounts, countLabel };
  root.RouteAccess = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
