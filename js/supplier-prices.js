// ═══════════════ SUPPLIER PRICE COMPARISON ═══════════════
// What each supplier charged for the same stock item over time, from the
// goods received on HQ orders (stsb_hq_orders grns: unit cost per line),
// and the price rises: a receipt dearer than the last one from the same
// supplier by more than the set percentage.
// ERP → Purchasing → 💹 Supplier Prices, and a warning when goods are
// received. Used by public/portal/index.html (/vendor/supplier-prices.js)
// and tests/supplier-prices.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SupplierPrices = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const str = (v) => (v == null ? '' : String(v));
  const keyOf = (s) => str(s).trim().toLowerCase();

  /** Every received line with a cost, oldest first: {invId, name, supplier, day, at, unitCost, qty, ref, orderId}. */
  function purchases(orders) {
    const out = [];
    for (const o of orders || []) {
      if (!o || o._deleted || o.status === 'cancelled') continue;
      for (const g of o.grns || []) {
        for (const l of g.lines || []) {
          if (!l || !l.invId || !(num(l.unitCost) > 0) || !(num(l.qty) > 0)) continue;
          out.push({ invId: str(l.invId), name: str(l.name), supplier: str(o.supplier).trim() || 'Unknown supplier', day: str(g.at).slice(0, 10), at: str(g.at),
            unitCost: r2(l.unitCost), qty: num(l.qty), ref: str(o.ref || g.ref), orderId: str(o.id) });
        }
      }
    }
    return out.sort((a, b) => a.at.localeCompare(b.at));
  }

  /**
   * Per stock item: each supplier's last, lowest, highest and average
   * (by quantity) price, and who is cheapest on the last price.
   */
  function compare(list) {
    const items = {};
    for (const p of list || []) {
      const it = items[p.invId] = items[p.invId] || { invId: p.invId, name: p.name, suppliers: {}, lastAt: '' };
      if (p.name) it.name = p.name;
      const s = it.suppliers[keyOf(p.supplier)] = it.suppliers[keyOf(p.supplier)] || { supplier: p.supplier, count: 0, qty: 0, spend: 0, min: Infinity, max: 0, last: 0, lastAt: '', first: 0 };
      if (!s.count) s.first = p.unitCost;
      s.count++; s.qty += p.qty; s.spend = r2(s.spend + p.qty * p.unitCost);
      s.min = Math.min(s.min, p.unitCost); s.max = Math.max(s.max, p.unitCost);
      if (p.at >= s.lastAt) { s.last = p.unitCost; s.lastAt = p.at; }
      if (p.at > it.lastAt) it.lastAt = p.at;
    }
    return Object.values(items).map((it) => {
      const sups = Object.values(it.suppliers).map((s) => ({ ...s, avg: s.qty ? r2(s.spend / s.qty) : 0, changePct: s.first ? r2(((s.last - s.first) / s.first) * 100) : 0 }))
        .sort((a, b) => a.last - b.last || a.supplier.localeCompare(b.supplier));
      const best = sups[0];
      const worst = sups[sups.length - 1];
      return { invId: it.invId, name: it.name, lastAt: it.lastAt, suppliers: sups, best: best ? best.supplier : '', bestPrice: best ? best.last : 0,
        spreadPct: sups.length > 1 && best.last ? r2(((worst.last - best.last) / best.last) * 100) : 0 };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Receipts dearer than the previous one from the same supplier for the
   * same item by more than pct %. `since` (a day) keeps only recent ones.
   */
  function rises(list, opts = {}) {
    const pct = opts.pct != null ? num(opts.pct) : 5;
    const prev = {};
    const out = [];
    for (const p of list || []) {
      const k = `${p.invId}|${keyOf(p.supplier)}`;
      const before = prev[k];
      if (before && p.unitCost > before.unitCost * (1 + pct / 100) && (!opts.since || p.day >= opts.since)) {
        out.push({ ...p, before: before.unitCost, beforeDay: before.day, risePct: r2(((p.unitCost - before.unitCost) / before.unitCost) * 100) });
      }
      prev[k] = p;
    }
    return out.reverse();
  }

  /**
   * Check new received lines against the last price from that supplier.
   * @param {object[]} history purchases() before this receipt
   * @param {string} supplier
   * @param {{invId:string, name?:string, unitCost:number}[]} lines
   */
  function checkReceipt(history, supplier, lines, pct = 5) {
    const last = {};
    for (const p of history || []) if (keyOf(p.supplier) === keyOf(supplier)) last[p.invId] = p;
    return (lines || []).filter((l) => l && last[l.invId] && num(l.unitCost) > last[l.invId].unitCost * (1 + pct / 100))
      .map((l) => ({ invId: l.invId, name: str(l.name) || last[l.invId].name, unitCost: r2(l.unitCost), before: last[l.invId].unitCost, beforeDay: last[l.invId].day,
        risePct: r2(((num(l.unitCost) - last[l.invId].unitCost) / last[l.invId].unitCost) * 100) }));
  }

  return { purchases, compare, rises, checkReceipt };
});
