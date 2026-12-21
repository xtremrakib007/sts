// ═══════════════ STOP ORDER AND LOADING SEQUENCE ═══════════════
// The Distribution In-charge plans a delivery man's day in ERP → Delivery
// Planner → 🗺️ Stops & loading: the stops are put in driving order from the
// depot (nearest next, then improved by swapping legs), and can be moved by
// hand. The order is saved on each ERP order (stopNo). The load sheet lists
// the same stops backwards: the last stop is loaded first, so the first
// stop's goods are at the door. The driver's My Trips shows the stops in
// this order.
//
// One file for the ERP (/vendor/load-order.js), the Sales App and the tests
// (tests/load-order.test.js).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LoadOrder = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (v === '' || v == null || typeof v === 'boolean' ? NaN : Number.isFinite(Number(v)) ? Number(v) : NaN);
  const str = (v) => (v == null ? '' : String(v));

  /** A {lat, lng} point, or null when the numbers are missing or impossible. */
  function point(lat, lng) {
    const a = num(lat), b = num(lng);
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a) > 90 || Math.abs(b) > 180 || (a === 0 && b === 0)) return null;
    return { lat: a, lng: b };
  }

  /** Straight-line distance in km. */
  function km(a, b) {
    if (!a || !b) return 0;
    const R = 6371, rad = (x) => (x * Math.PI) / 180;
    const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  const pathKm = (start, pts) => {
    let t = 0, prev = start;
    for (const p of pts) { if (prev) t += km(prev, p); prev = p; }
    return t;
  };

  /**
   * Driving order for the stops. stops: [{id, name, at: {lat,lng}|null}].
   * Nearest next from the depot (or from the stop nearest the others when
   * there is no depot), then 2-opt swaps while they shorten the trip. Stops
   * without a location go last, by name. Several orders for the same outlet
   * stay together.
   * @return {{order: [id], km: number, noLocation: [id]}}
   */
  function plan(stops, depot) {
    const list = (stops || []).filter(Boolean);
    const withAt = list.filter((s) => s.at), without = list.filter((s) => !s.at)
      .sort((a, b) => str(a.name).localeCompare(str(b.name)) || str(a.id).localeCompare(str(b.id)));
    // One visit per place: orders for the same outlet (same point) share it.
    const places = [];
    for (const s of withAt) {
      const p = places.find((x) => x.at.lat === s.at.lat && x.at.lng === s.at.lng);
      if (p) p.ids.push(s.id); else places.push({ at: s.at, ids: [s.id], name: s.name });
    }
    let route = [];
    if (places.length) {
      const left = places.slice();
      let cur = depot || null;
      if (!cur) { // no depot: start at the place with the largest distance to the middle (an end of the line)
        const mid = { lat: left.reduce((t, p) => t + p.at.lat, 0) / left.length, lng: left.reduce((t, p) => t + p.at.lng, 0) / left.length };
        left.sort((a, b) => km(b.at, mid) - km(a.at, mid));
        route.push(left.shift()); cur = route[0].at;
      }
      while (left.length) {
        let best = 0;
        for (let i = 1; i < left.length; i++) if (km(cur, left[i].at) < km(cur, left[best].at)) best = i;
        cur = left[best].at; route.push(left.splice(best, 1)[0]);
      }
      // 2-opt: reverse a stretch while that shortens the trip (open path from the depot).
      const start = depot || null;
      let better = true, guard = 0;
      while (better && guard++ < 50) {
        better = false;
        for (let i = start ? 0 : 1; i < route.length - 1; i++) {
          for (let k = i + 1; k < route.length; k++) {
            const cand = route.slice(0, i).concat(route.slice(i, k + 1).reverse(), route.slice(k + 1));
            if (pathKm(start, cand.map((p) => p.at)) + 1e-9 < pathKm(start, route.map((p) => p.at))) { route = cand; better = true; }
          }
        }
      }
    }
    const order = route.flatMap((p) => p.ids).concat(without.map((s) => s.id));
    return { order, km: Math.round(pathKm(depot || null, route.map((p) => p.at)) * 10) / 10, noLocation: without.map((s) => s.id) };
  }

  /** Move one id up (-1) or down (+1) in the order. */
  function move(order, id, dir) {
    const o = (order || []).slice(), i = o.indexOf(id), j = i + dir;
    if (i < 0 || j < 0 || j >= o.length) return o;
    [o[i], o[j]] = [o[j], o[i]];
    return o;
  }

  /**
   * The load sheet: the stops backwards (load the last stop first).
   * orders: [{id, customer, items: [{name, qty, unit}]}] in stop order.
   * @return {{stops: [{loadNo, stopNo, id, customer, lines: [{name, qty, unit}]}], totals: [{name, unit, qty}]}}
   */
  function loadSheet(orders) {
    const list = (orders || []).map((o, i) => ({ stopNo: i + 1, id: o.id, customer: str(o.customer || o.outletName),
      lines: (o.items || []).filter((it) => num(it.qty) > 0).map((it) => ({ name: str(it.name || it.productName), qty: num(it.qty), unit: str(it.unit || '') })) }));
    const stops = list.slice().reverse().map((s, i) => ({ loadNo: i + 1, ...s }));
    const tot = new Map();
    for (const s of list) for (const l of s.lines) {
      const k = l.name + '|' + l.unit;
      tot.set(k, { name: l.name, unit: l.unit, qty: (tot.get(k) || { qty: 0 }).qty + l.qty });
    }
    return { stops, totals: [...tot.values()].sort((a, b) => a.name.localeCompare(b.name)) };
  }

  /** Stop number for sorting (orders without one go last). */
  const stopKey = (o) => (Number.isInteger(o && o.stopNo) && o.stopNo > 0 ? o.stopNo : 9999);

  return { point, km, plan, move, loadSheet, stopKey };
});
