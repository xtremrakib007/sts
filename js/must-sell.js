/**
 * Must-sell items — products every outlet (or every outlet of a type)
 * should carry.
 *
 * Pure logic, no Firebase. Used by:
 *  - the Sales App (js/orders.js): the list is in config/mustSell
 *    { items: [{ pid, name, types, minQty, from, to, note }] }, set by admins
 *    (⭐ Must-sell beside 🎁 Promotions on Products). New Order shows ⭐ on
 *    those products, "Must-sell 3/5" on the running bar, and the review lists
 *    what is missing with Add and a reason to skip. The order keeps
 *    mustSell: { due: [{pid, name, min}], met: [pid], skipped: [{pid, reason}] };
 *  - the ERP (⭐ Must-sell report): coverage by rep, route and product, and
 *    why reps skipped (the order reaches stsb_orders with mustSell).
 * Tested in tests/must-sell.test.js.
 */
(function (root) {
  'use strict';

  const MAX_ITEMS = 40;
  const REASONS = {
    has_stock: 'Outlet still has stock',
    no_space: 'No shelf space',
    refused: 'Owner refused',
    price: 'Price too high',
    other: 'Other',
  };
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  const DAY = /^\d{4}-\d{2}-\d{2}$/;

  /** The outlet's type, as the outlet form saves it. */
  const typeOf = (o) => String((o && (o.category || o.type)) || '').trim();

  /** A tidy list, whatever was saved: known fields only, one entry per product. */
  function clean(cfg) {
    const seen = new Set();
    const items = [];
    for (const x of (cfg && Array.isArray(cfg.items) ? cfg.items : [])) {
      if (!x || !x.pid || seen.has(x.pid)) continue;
      seen.add(x.pid);
      const it = { pid: String(x.pid), name: String(x.name || '').slice(0, 120), types: [], minQty: Math.max(1, Math.floor(n(x.minQty)) || 1) };
      if (Array.isArray(x.types)) it.types = [...new Set(x.types.map(String).filter(Boolean))];
      if (DAY.test(String(x.from || ''))) it.from = x.from;
      if (DAY.test(String(x.to || ''))) it.to = x.to;
      if (x.note) it.note = String(x.note).slice(0, 140);
      items.push(it);
      if (items.length >= MAX_ITEMS) break;
    }
    return { items };
  }

  /** An error for the editor, or ''. */
  function itemError(x) {
    if (!x || !x.pid) return 'Choose a product';
    if (!(Math.floor(n(x.minQty)) >= 1)) return 'The minimum is at least 1 piece';
    if (x.from && !DAY.test(x.from)) return 'Check the start date';
    if (x.to && !DAY.test(x.to)) return 'Check the end date';
    if (x.from && x.to && x.to < x.from) return 'The end date is before the start date';
    return '';
  }

  /** Is the item running on this day? */
  const live = (it, date) => (!it.from || date >= it.from) && (!it.to || date <= it.to);

  /** The must-sell items for this outlet on this day. */
  function forOutlet(cfg, outlet, date) {
    const t = typeOf(outlet);
    return clean(cfg).items.filter((it) => live(it, date) && (!it.types.length || it.types.includes(t)));
  }

  /**
   * Where the order stands. items/requests: the order's lines (qty in pieces).
   * A product only requested (out of stock) is not met, but needs no reason.
   * @return {{rows: {pid, name, min, qty, met, requested}[], met: number, total: number, missing: object[]}}
   */
  function status(list, items, requests) {
    const qty = {};
    (items || []).forEach((x) => { if (x && x.pid && !x.free) qty[x.pid] = (qty[x.pid] || 0) + n(x.qty); });
    const req = new Set((requests || []).map((x) => x && x.pid).filter(Boolean));
    const rows = (list || []).map((it) => {
      const q = qty[it.pid] || 0;
      return { pid: it.pid, name: it.name, min: it.minQty || 1, qty: q, met: q >= (it.minQty || 1), requested: !q && req.has(it.pid) };
    });
    return { rows, met: rows.filter((r) => r.met).length, total: rows.length, missing: rows.filter((r) => !r.met && !r.requested) };
  }

  /** "⭐ Must-sell 3/5" for the running bar ('' when there are none). */
  const barText = (st) => (st && st.total ? `⭐ Must-sell ${st.met}/${st.total}` : '');

  /**
   * What the order keeps. reasons: { pid: reason } chosen on the review.
   * Null when no must-sell item applied.
   */
  function record(st, reasons) {
    if (!st || !st.total) return null;
    const r = reasons || {};
    return {
      due: st.rows.map((x) => ({ pid: x.pid, name: x.name, min: x.min })),
      met: st.rows.filter((x) => x.met).map((x) => x.pid),
      requested: st.rows.filter((x) => x.requested).map((x) => x.pid),
      skipped: st.missing.filter((x) => REASONS[r[x.pid]]).map((x) => ({ pid: x.pid, reason: r[x.pid] })),
    };
  }

  /** Missing items with no reason chosen. */
  const unexplained = (st, reasons) => (st ? st.missing.filter((x) => !REASONS[(reasons || {})[x.pid]]) : []);

  /**
   * The report over orders (ERP stsb_orders or app orders) that carry mustSell.
   * Cancelled orders do not count.
   * @return {{orders, due, met, pct, reps: object[], routes: object[], products: object[], reasons: object[]}}
   */
  function report(orders) {
    const bucket = () => ({ orders: 0, due: 0, met: 0 });
    const reps = {}, routes = {}, products = {}, reasons = {};
    const tot = bucket();
    for (const o of orders || []) {
      const m = o && o.mustSell;
      if (!m || !Array.isArray(m.due) || !m.due.length) continue;
      if (/cancel/i.test(String(o.status || o.appStatus || ''))) continue;
      const met = new Set(Array.isArray(m.met) ? m.met : []);
      const add = (map, key, label) => {
        const b = map[key] || (map[key] = { key, label, ...bucket() });
        b.orders++; b.due += m.due.length; b.met += m.due.filter((d) => met.has(d.pid)).length;
      };
      tot.orders++; tot.due += m.due.length; tot.met += m.due.filter((d) => met.has(d.pid)).length;
      add(reps, o.repId || o.createdBy || '?', o.repName || o.createdByName || 'Unknown rep');
      add(routes, o.outletRoute || o.route || '—', o.outletRoute || o.route || 'No route');
      m.due.forEach((d) => {
        const p = products[d.pid] || (products[d.pid] = { key: d.pid, label: d.name || d.pid, due: 0, met: 0, reasons: {} });
        p.due++;
        if (met.has(d.pid)) p.met++;
      });
      (Array.isArray(m.skipped) ? m.skipped : []).forEach((s) => {
        if (!REASONS[s.reason]) return;
        reasons[s.reason] = (reasons[s.reason] || 0) + 1;
        const p = products[s.pid];
        if (p) p.reasons[s.reason] = (p.reasons[s.reason] || 0) + 1;
      });
    }
    const pct = (b) => (b.due ? Math.round((b.met / b.due) * 100) : null);
    const list = (map) => Object.values(map).map((b) => ({ ...b, pct: pct(b) })).sort((a, b) => (a.pct ?? 101) - (b.pct ?? 101) || b.due - a.due);
    return {
      ...tot, pct: pct(tot),
      reps: list(reps), routes: list(routes),
      products: list(products).map((p) => ({ ...p, topReason: Object.entries(p.reasons).sort((a, b) => b[1] - a[1]).map(([k]) => REASONS[k])[0] || '' })),
      reasons: Object.entries(reasons).sort((a, b) => b[1] - a[1]).map(([k, c]) => ({ key: k, label: REASONS[k], count: c })),
    };
  }

  const api = { MAX_ITEMS, REASONS, typeOf, clean, itemError, live, forOutlet, status, barText, record, unexplained, report };
  root.MustSell = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
