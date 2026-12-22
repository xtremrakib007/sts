// ═══════════════ THE REP'S DAY ON A MAP ═══════════════
// Today's plan (js/routes.js) in a sensible visiting order: from where the
// rep is now, nearest next and then untangled (js/load-order.js plan), with
// the distance, the driving and visiting time and when the last visit ends.
// A small map (an SVG drawn here, no map service needed) shows the stops
// numbered and coloured by what happened; "🧭 Whole route" opens Google
// Maps with the stops as waypoints (9 per leg). Outlets the rep visited
// that were not on the plan are listed too.
// Used by js/routes.js; tested in tests/day-route.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./load-order.js'));
  else root.DayRoute = factory(root.LoadOrder);
})(typeof self !== 'undefined' ? self : this, function (LoadOrder) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const SPEED_KMH = 30, STOP_MIN = 15, WAYPOINTS = 9;
  const COLOURS = { todo: '#64748b', ordered: '#16a34a', no_order: '#d97706', collected: '#2563eb', checked_in: '#16a34a' };

  /**
   * The visiting order for the stops still to visit; visited ones keep their place at the start.
   * stops: [{outlet, state}] from RoutePlan.planFor; here: {lat, lng} or null.
   * @return {{order: [outletId], todoKm: number, noLocation: [outletId], stopNo: {outletId: n}}}
   */
  function order(stops, here) {
    const todo = (stops || []).filter((s) => s.state === 'todo');
    const done = (stops || []).filter((s) => s.state !== 'todo');
    const start = here ? LoadOrder.point(here.lat, here.lng) : null;
    const p = LoadOrder.plan(todo.map((s) => ({ id: s.outlet.id, name: s.outlet.name, at: LoadOrder.point(s.outlet.lat, s.outlet.lng) })), start);
    const ids = [...done.map((s) => s.outlet.id), ...p.order];
    const stopNo = {};
    p.order.forEach((id, i) => { stopNo[id] = i + 1; });
    return { order: ids, todoKm: p.km, noLocation: p.noLocation, stopNo };
  }

  /** Driving and visiting time for what is left, and the time the last visit ends ('HH:MM'). */
  function timing(km, stopsLeft, now, opts) {
    const o = opts || {};
    const drive = Math.round((num(km) / (num(o.speed) || SPEED_KMH)) * 60);
    const visit = Math.max(0, Math.floor(num(stopsLeft))) * (o.stopMin == null ? STOP_MIN : num(o.stopMin));
    const mins = drive + visit;
    let ends = '';
    const m = /^(\d{1,2}):(\d{2})/.exec(String(now || ''));
    if (m) { const t = Number(m[1]) * 60 + Number(m[2]) + mins; ends = t >= 1440 ? 'after midnight' : `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; }
    return { drive, visit, mins, ends };
  }
  const hm = (mins) => (mins >= 60 ? `${Math.floor(mins / 60)} h ${mins % 60} min` : `${mins} min`);

  /** Google Maps directions for the stops in order: one link per leg of up to 9 waypoints. */
  function mapsLinks(here, points) {
    const pts = (points || []).filter((p) => p && LoadOrder.point(p.lat, p.lng));
    const ll = (p) => `${Number(p.lat)},${Number(p.lng)}`;
    const out = [];
    let from = here && LoadOrder.point(here.lat, here.lng) ? here : null;
    for (let i = 0; i < pts.length; i += WAYPOINTS + 1) {
      const leg = pts.slice(i, i + WAYPOINTS + 1);
      const dest = leg[leg.length - 1], way = leg.slice(0, -1);
      let u = `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${ll(dest)}`;
      if (from) u += `&origin=${ll(from)}`;
      if (way.length) u += `&waypoints=${way.map(ll).join('%7C')}`;
      out.push(u);
      from = dest;
    }
    return out;
  }

  /**
   * The map: stops numbered in visiting order, coloured by state, the path between them, and "you" when known.
   * pins: [{id, lat, lng, n, state, name}] in order.
   */
  function svg(pins, here, opts) {
    const W = (opts && opts.width) || 320, H = (opts && opts.height) || 220, pad = 18;
    const pts = (pins || []).filter((p) => LoadOrder.point(p.lat, p.lng));
    const me = here && LoadOrder.point(here.lat, here.lng);
    const all = me ? [...pts, me] : pts;
    if (!all.length) return '';
    const lats = all.map((p) => Number(p.lat)), lngs = all.map((p) => Number(p.lng));
    const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
    const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180); // longitude is shorter away from the equator
    const spanX = Math.max((maxLng - minLng) * k, 1e-4), spanY = Math.max(maxLat - minLat, 1e-4);
    const scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
    const offX = (W - spanX * scale) / 2, offY = (H - spanY * scale) / 2;
    const xy = (p) => [Math.round((offX + (Number(p.lng) - minLng) * k * scale) * 10) / 10, Math.round((H - offY - (Number(p.lat) - minLat) * scale) * 10) / 10];
    const todo = pts.filter((p) => p.state === 'todo');
    const path = (me ? [me, ...todo] : todo).map(xy).map((q) => q.join(',')).join(' ');
    const dots = pts.map((p) => {
      const [x, y] = xy(p);
      return `<g><title>${esc(p.name)}</title><circle cx="${x}" cy="${y}" r="9" fill="${COLOURS[p.state] || COLOURS.todo}" stroke="#fff" stroke-width="1.5"/>`
        + `<text x="${x}" y="${y + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="#fff">${p.n ? p.n : '✓'}</text></g>`;
    }).join('');
    const you = me ? (() => { const [x, y] = xy(me); return `<circle cx="${x}" cy="${y}" r="6" fill="#7c3aed" stroke="#fff" stroke-width="2"><title>You</title></circle>`; })() : '';
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-width:${W * 1.6}px;background:var(--s2,#f1f5f9);border-radius:10px" role="img" aria-label="Map of today's stops">`
      + (todo.length + (me ? 1 : 0) > 1 ? `<polyline points="${path}" fill="none" stroke="#7c3aed" stroke-width="2" stroke-dasharray="5 4" opacity=".7"/>` : '')
      + dots + you + '</svg>';
  }

  /** Outlets the rep visited today that were not on the plan: [outletId]. */
  function offPlan(activity, plannedIds, uid) {
    const planned = new Set(plannedIds || []);
    return Object.entries(activity || {}).filter(([id, a]) => !planned.has(id) && a && a.by && (a.by.has ? a.by.has(uid) : (a.by || []).includes(uid))).map(([id]) => id);
  }

  return { SPEED_KMH, STOP_MIN, WAYPOINTS, order, timing, hm, mapsLinks, svg, offPlan };
});
