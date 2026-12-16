/**
 * Suggested order — what an outlet usually buys, sized for today.
 *
 * Pure logic, no Firebase. Used by the New Order screen (js/orders.js):
 * "🛒 Suggested order" fills the cart from the outlet's recent orders.
 *
 *  - Looks at the outlet's last orders (not cancelled), at most MAX_ORDERS
 *    within WINDOW_DAYS.
 *  - A product is suggested when it was in at least half of those orders,
 *    or in the last one. Its quantity is the average it was bought in,
 *    scaled by how long it has been since the last order compared with the
 *    outlet's usual gap between orders (between 0.5× and 1.5×).
 *  - Bought in cartons before → rounded to whole cartons.
 *  - "Stopped buying": in 2+ of the older orders but in none of the last 2.
 *    Not added; listed so the rep can ask about it.
 *
 * The result has the same shape as OutletAccount.repeatPlan
 * ({ add, request, gone }) plus lapsed, lines and basis.
 */
(function (root) {
  'use strict';

  const MAX_ORDERS = 6;
  const WINDOW_DAYS = 120;
  const MIN_FACTOR = 0.5;
  const MAX_FACTOR = 1.5;

  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };

  function day(v) {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    const d = typeof v.toDate === 'function' ? v.toDate() : typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : v instanceof Date ? v : null;
    if (!d || isNaN(d)) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function daysBetween(a, b) {
    const t1 = Date.parse(a + 'T00:00:00Z'), t2 = Date.parse(b + 'T00:00:00Z');
    if (isNaN(t1) || isNaN(t2)) return null;
    return Math.round((t2 - t1) / 86400000);
  }

  const live = (o) => o && String(o.status || '').toLowerCase() !== 'cancelled' && Array.isArray(o.items) && o.items.length;
  const dateOf = (o) => o.date ? String(o.date).slice(0, 10) : day(o.createdAt);

  /** Pieces in one order line. */
  function piecesOf(it) {
    const size = n(it.ctnSize) || 1;
    const ctn = Math.max(0, n(it.ctnQty)), pcs = Math.max(0, n(it.pcsQty));
    if (ctn || pcs) return ctn * size + pcs;
    return Math.max(0, n(it.qty));
  }

  /** The orders the suggestion is based on, newest first. */
  function recentOrders(orders, today) {
    const list = (orders || []).filter(live).map((o) => ({ o, d: dateOf(o) })).filter((x) => x.d)
      .sort((a, b) => b.d.localeCompare(a.d));
    const inWindow = list.filter((x) => { const g = daysBetween(x.d, today); return g == null || g <= WINDOW_DAYS; });
    return (inWindow.length ? inWindow : list.slice(0, 1)).slice(0, MAX_ORDERS);
  }

  /** Average days between the outlet's orders (null with fewer than 2 dates). */
  function usualGap(dates) {
    const uniq = [...new Set(dates)].sort();
    if (uniq.length < 2) return null;
    const gaps = [];
    for (let i = 1; i < uniq.length; i++) gaps.push(daysBetween(uniq[i - 1], uniq[i]));
    const g = gaps.filter((x) => x > 0);
    return g.length ? g.reduce((s, x) => s + x, 0) / g.length : null;
  }

  function factorFor(gap, since) {
    if (!gap || since == null) return 1;
    return Math.min(MAX_FACTOR, Math.max(MIN_FACTOR, since / gap));
  }

  /**
   * @param {object[]} orders       the outlet's orders
   * @param {object}   o
   * @param {string}   o.today      'YYYY-MM-DD'
   * @param {Function} o.findProduct pid → product or null (not sold any more)
   * @param {Function} [o.isOut]    product → true when out of stock
   */
  function plan(orders, { today, findProduct, isOut } = {}) {
    const find = findProduct || (() => null);
    const out = isOut || (() => false);
    const recent = recentOrders(orders, today);
    const result = { add: [], request: [], gone: [], lapsed: [], lines: [],
      basis: { orders: recent.length, gapDays: null, daysSince: null, factor: 1, lastDate: recent[0] ? recent[0].d : '' } };
    if (!recent.length) return result;

    const gap = usualGap(recent.map((x) => x.d));
    const since = today ? daysBetween(recent[0].d, today) : null;
    const factor = factorFor(gap, since);
    result.basis.gapDays = gap == null ? null : Math.round(gap);
    result.basis.daysSince = since;
    result.basis.factor = Math.round(factor * 100) / 100;

    // Per product: in which orders, pieces each time, cartons or pieces.
    const stats = new Map();
    recent.forEach((x, idx) => {
      const seen = new Set();
      x.o.items.forEach((it) => {
        const pid = it.pid || it.productId;
        if (!pid) return;
        const pcs = piecesOf(it);
        if (pcs <= 0) return;
        let s = stats.get(pid);
        if (!s) { s = { pid, name: it.name || pid, orders: new Set(), pcs: 0, cartons: false, pcsOnly: false }; stats.set(pid, s); }
        s.pcs += pcs;
        if (n(it.ctnQty) > 0) s.cartons = true;
        if (it.pcsOnly) s.pcsOnly = true;
        if (!seen.has(pid)) { s.orders.add(idx); seen.add(pid); }
      });
    });

    const total = recent.length;
    stats.forEach((s) => {
      const count = s.orders.size;
      const inLastTwo = s.orders.has(0) || s.orders.has(1);
      const olderCount = [...s.orders].filter((i) => i >= 2).length;
      if (total >= 4 && !inLastTwo && olderCount >= 2) {
        result.lapsed.push({ pid: s.pid, name: s.name, orders: count });
        return;
      }
      if (!(s.orders.has(0) || count * 2 >= total)) return;
      const p = find(s.pid);
      if (!p) { result.gone.push(s.name); return; }
      const size = n(p.ctnSize != null ? p.ctnSize : p.ctn_size) || 1;
      const avg = s.pcs / count;
      let want = Math.max(1, Math.round(avg * factor));
      let ctnQty = 0, pcsQty = want;
      if (size > 1 && s.cartons && !s.pcsOnly) {
        ctnQty = Math.max(1, Math.round(want / size));
        pcsQty = 0;
        want = ctnQty * size;
      } else if (size > 1 && !s.pcsOnly && pcsQty >= size) {
        ctnQty = Math.floor(pcsQty / size); pcsQty %= size;
      }
      const line = { product: p, ctnQty, pcsQty, pieces: ctnQty * size + pcsQty, timesBought: count, ofOrders: total, avgPieces: Math.round(avg * 10) / 10 };
      (out(p) ? result.request : result.add).push(line);
      result.lines.push(line);
    });
    // Most regular first, then by name.
    const byFreq = (a, b) => b.timesBought - a.timesBought || String(a.product.name || '').localeCompare(String(b.product.name || ''));
    result.add.sort(byFreq); result.request.sort(byFreq); result.lines.sort(byFreq);
    result.lapsed.sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name));
    return result;
  }

  /** One line explaining the suggestion, for a toast or banner. */
  function basisText(b) {
    if (!b || !b.orders) return 'No earlier orders';
    const parts = [`Based on the last ${b.orders} order${b.orders === 1 ? '' : 's'}`];
    if (b.gapDays) parts.push(`usually every ${b.gapDays} day${b.gapDays === 1 ? '' : 's'}`);
    if (b.daysSince != null) parts.push(`last ${b.daysSince} day${b.daysSince === 1 ? '' : 's'} ago`);
    return parts.join(' · ');
  }

  const api = { plan, basisText, piecesOf, usualGap, factorFor, recentOrders, MAX_ORDERS, WINDOW_DAYS };
  root.SuggestedOrder = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
