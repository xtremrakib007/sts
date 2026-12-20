/**
 * Quick order sheet — the New Order screen as one compact list.
 *
 * Pure logic, no Firebase. Used by js/orders.js (📋 Sheet view):
 *  - one row per product: price, stock, what this outlet ordered last time
 *    and on average, and CTN / PCS boxes typed straight into (no "Add to
 *    cart" per product: a quantity is in the order);
 *  - this outlet's usual products first, then the rest by category and name,
 *    out of stock last;
 *  - the suggested quantity shown in grey, to accept or change;
 *  - the running order bar: lines, cartons, pieces, total, free goods, and
 *    the outlet's credit left after this order.
 * Tested in tests/order-sheet.test.js.
 */
(function (root) {
  'use strict';

  const HISTORY_ORDERS = 6;
  const VIEWS = ['grid', 'sheet'];
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  const r2 = (x) => Math.round(x * 100) / 100;

  function dayOf(o) {
    const v = o && (o.date || o.createdAt);
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    const d = typeof v.toDate === 'function' ? v.toDate() : typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : null;
    if (!d || isNaN(d)) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  const live = (o) => o && !/^(cancelled|canceled|rejected|void)$/i.test(String(o.status || ''));

  /**
   * What this outlet bought, per product, from its last orders (not
   * cancelled), newest first: { pid: { last: {ctnQty, pcsQty, qty, date},
   * avg (pieces per order it was in), times (orders it was in), orders } }.
   */
  function history(orders, max = HISTORY_ORDERS) {
    const list = (orders || []).filter(live).map((o) => ({ o, d: dayOf(o) }))
      .sort((a, b) => b.d.localeCompare(a.d)).slice(0, max);
    const out = {};
    for (const { o, d } of list) {
      const seen = new Set();
      for (const it of o.items || []) {
        const pid = it.pid || it.productId;
        if (!pid || seen.has(pid)) continue;
        seen.add(pid);
        const h = out[pid] || (out[pid] = { last: null, total: 0, times: 0 });
        const qty = n(it.qty) || n(it.ctnQty) * (n(it.ctnSize) || 1) + n(it.pcsQty);
        if (!h.last) h.last = { ctnQty: n(it.ctnQty), pcsQty: n(it.pcsQty), qty, date: d };
        h.total += qty; h.times += 1;
      }
    }
    for (const pid of Object.keys(out)) {
      const h = out[pid];
      h.avg = h.times ? Math.round(h.total / h.times) : 0;
      h.orders = list.length;
      delete h.total;
    }
    return out;
  }

  /** "2 ctn + 3 pcs" from pieces and the carton size; "5 pcs" with no carton. */
  function qtyText(qty, ctnSize) {
    const q = Math.max(0, Math.round(n(qty))), s = n(ctnSize);
    if (!q) return '—';
    if (s > 1) {
      const c = Math.floor(q / s), p = q - c * s;
      if (c && p) return `${c} ctn + ${p} pcs`;
      if (c) return `${c} ctn`;
    }
    return `${q} pcs`;
  }
  /** A quantity as last ordered: in cartons and pieces as the rep typed it. */
  function lastText(last, ctnSize) {
    if (!last) return '';
    if (last.ctnQty || last.pcsQty) return [last.ctnQty ? `${last.ctnQty} ctn` : '', last.pcsQty ? `${last.pcsQty} pcs` : ''].filter(Boolean).join(' + ');
    return qtyText(last.qty, ctnSize);
  }

  /**
   * The products in sheet order: what this outlet usually buys first (most
   * often, then most recent), then the rest by category and name; out of
   * stock at the end of each group.
   */
  function order(products, hist, isOut) {
    const h = hist || {}, out = isOut || (() => false);
    const usual = (p) => (h[p.id] ? 1 : 0);
    return (products || []).slice().sort((a, b) =>
      (usual(b) - usual(a))
      || (out(a) - out(b))
      || (usual(a) && usual(b) ? (h[b.id].times - h[a.id].times) || String(h[b.id].last.date).localeCompare(String(h[a.id].last.date)) : 0)
      || String(a.category || 'Other').localeCompare(String(b.category || 'Other'))
      || String(a.name || '').localeCompare(String(b.name || '')));
  }

  /** Suggested quantities by product from a SuggestedOrder plan: { pid: {ctnQty, pcsQty} }. */
  function suggestions(plan) {
    const out = {};
    for (const x of (plan && plan.add) || []) {
      const pid = x.product && x.product.id;
      if (pid && (x.ctnQty || x.pcsQty)) out[pid] = { ctnQty: n(x.ctnQty), pcsQty: n(x.pcsQty) };
    }
    return out;
  }

  /** A typed box as a quantity: whole, not negative, '' → 0. */
  function cleanQty(v) {
    const x = Math.floor(Number(String(v === undefined || v === null ? '' : v).trim() || 0));
    return Number.isFinite(x) && x > 0 ? Math.min(x, 99999) : 0;
  }

  /**
   * The running order bar. items: cart lines (js/orders.js _ocBuildItem);
   * requests: out-of-stock lines; free: free-goods lines; credit: the
   * outlet's { limit, available } (limit 0 = no limit).
   */
  function summary({ items, requests, free, credit } = {}) {
    const L = items || [];
    const gross = r2(L.reduce((t, x) => t + n(x._lineTotal !== undefined ? x._lineTotal : n(x.price) * n(x.qty)), 0));
    const discount = r2(L.reduce((t, x) => t + n(x.discount && x.discount.amount), 0));
    const total = r2(gross - discount);
    const out = {
      lines: L.length, ctn: L.reduce((t, x) => t + n(x.ctnQty), 0), pcs: L.reduce((t, x) => t + n(x.pcsQty), 0),
      pieces: L.reduce((t, x) => t + n(x.qty), 0), gross, discount, total,
      requested: (requests || []).length, free: (free || []).reduce((t, f) => t + n(f.qty), 0),
      creditLimit: 0, creditLeft: null, overCredit: false,
    };
    if (credit && n(credit.limit) > 0) {
      out.creditLimit = n(credit.limit);
      out.creditLeft = r2(n(credit.available) - total);
      out.overCredit = out.creditLeft < 0;
    }
    return out;
  }

  /** The bar's words: "5 lines · 12 ctn + 4 pcs · RM 1,234.00". */
  function summaryText(s, money = (x) => x.toFixed(2)) {
    if (!s.lines && !s.requested) return 'No products yet';
    const qty = [s.ctn ? `${s.ctn} ctn` : '', s.pcs ? `${s.pcs} pcs` : ''].filter(Boolean).join(' + ');
    return [`${s.lines} line${s.lines === 1 ? '' : 's'}`, qty, money(s.total)].filter(Boolean).join(' · ');
  }

  /** The view the rep last used ('grid' by default). */
  const viewOf = (v) => (VIEWS.includes(v) ? v : 'grid');

  const api = { HISTORY_ORDERS, VIEWS, history, qtyText, lastText, order, suggestions, cleanQty, summary, summaryText, viewOf };
  root.OrderSheet = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
