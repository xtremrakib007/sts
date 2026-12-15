// ═══════════════ VAN STOCK (pure rules) ═══════════════
// A van is a warehouse (stsb_warehouses, type 'van') assigned to one rep or
// driver. Its stock lives on the inventory records like any warehouse
// (byWarehouse) and the server mirrors it to van_stock/{vanId} for the app.
//
//   Morning   the warehouse loads the van in the ERP (stsb_van_loads):
//             a transfer main → van; the rep confirms receipt in the app.
//   Day       van sale: the rep sells from the van, the order is delivered
//             at once and the stock comes off the van. Pre-orders the van's
//             driver delivers also come off the van.
//   Evening   the rep counts what is left (van_counts); the warehouse checks
//             it and receives it: differences are booked as a stock count
//             on the van, then everything goes back to the main warehouse.
//
// One file for the app (js/) and the server (functions/van-stock.js is an
// exact copy). Tested in tests/van-stock.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const round2 = (v) => Math.round(num(v) * 100) / 100;
  // Same matching as functions/order-controls.js (orderStockLines).
  const key = (s) => String(s || '').toLowerCase().trim();
  const MAX_LINES = 200;

  const isVan = (w) => !!w && w.type === 'van';

  /** The active van assigned to this person, or null. */
  function vanFor(warehouses, uid) {
    if (!uid) return null;
    return (warehouses || []).find((w) => isVan(w) && w.active !== false && w.assignedTo === uid) || null;
  }

  /** The van's stock item an order line takes (by SKU, then by name). */
  function matchItem(line, vanItems) {
    const entries = Object.entries(vanItems || {});
    const sku = key(line && line.sku);
    if (sku) { const hit = entries.find(([, v]) => key(v.sku) === sku); if (hit) return hit[0]; }
    const name = key(line && (line.name || line.productName));
    if (name) { const hit = entries.find(([, v]) => key(v.name) === name); if (hit) return hit[0]; }
    return null;
  }

  /**
   * What a van sale would need that the van does not have.
   * @param {object[]} items Order lines ({name, sku, qty}).
   * @param {object} vanItems {invId: {name, sku, qty}}.
   * @return {{name:string, need:number, have:number}[]}
   */
  function shortfall(items, vanItems) {
    const need = {};
    const missing = [];
    (items || []).forEach((it) => {
      const q = num(it.qty);
      if (q <= 0) return;
      const id = matchItem(it, vanItems);
      if (!id) { missing.push({ name: it.name || it.sku || '?', need: q, have: 0 }); return; }
      need[id] = round2(num(need[id]) + q);
    });
    const short = Object.entries(need)
      .filter(([id, q]) => q > num(vanItems[id].qty) + 1e-9)
      .map(([id, q]) => ({ name: vanItems[id].name || id, need: q, have: num(vanItems[id].qty) }));
    return [...missing, ...short];
  }

  /** Checks a load before it is sent (ERP) and again on the server. */
  function validateLoad(load) {
    if (!load || !load.vanId) return { error: 'Choose a van' };
    const lines = (load.lines || []).filter((l) => num(l.qty) > 0);
    if (!lines.length) return { error: 'Enter a quantity for at least one item' };
    if (lines.length > MAX_LINES) return { error: 'Too many items in one load' };
    const seen = new Set();
    for (const l of lines) {
      if (!l.invId) return { error: 'Every line needs a stock item' };
      if (seen.has(l.invId)) return { error: `${l.name || l.invId} is listed twice` };
      seen.add(l.invId);
    }
    return { lines: lines.map((l) => ({ invId: l.invId, name: l.name || '', qty: round2(l.qty) })) };
  }

  /**
   * The evening count against what the van should hold. Items not counted
   * count as 0 (the rep saw none left).
   * @param {object} vanItems {invId: {name, sku, qty}}.
   * @param {object} counted {invId: qty}.
   * @return {{lines: object[], short: number, over: number}}
   */
  function countResult(vanItems, counted) {
    const ids = new Set([...Object.keys(vanItems || {}), ...Object.keys(counted || {})]);
    const lines = [...ids].map((id) => {
      const v = (vanItems || {})[id] || {};
      const expected = round2(v.qty);
      const got = round2((counted || {})[id]);
      return { invId: id, name: v.name || id, sku: v.sku || '', expected, counted: got, diff: round2(got - expected) };
    }).filter((l) => l.expected !== 0 || l.counted !== 0)
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return {
      lines,
      short: lines.filter((l) => l.diff < 0).length,
      over: lines.filter((l) => l.diff > 0).length,
    };
  }

  /** Checks a count before it is sent. */
  function validateCount(c) {
    if (!c || !c.vanId) return { error: 'No van' };
    const counted = c.counted || {};
    const ids = Object.keys(counted);
    if (ids.length > MAX_LINES) return { error: 'Too many items' };
    for (const id of ids) {
      const q = counted[id];
      if (q === '' || q == null || !Number.isFinite(Number(q)) || Number(q) < 0) return { error: 'Enter a count of 0 or more for every item' };
    }
    return { counted: Object.fromEntries(ids.map((id) => [id, round2(counted[id])])) };
  }

  /** What the rep sees for loads and counts. */
  function statusLabel(s) {
    return ({
      requested: { text: 'Loading…', cls: 'bdg-ylw' },
      posted: { text: 'Loaded', cls: 'bdg-grn' },
      submitted: { text: 'Sent to the warehouse', cls: 'bdg-ylw' },
      pending_receipt: { text: 'Waiting for the warehouse', cls: 'bdg-ylw' },
      received: { text: 'Unloading…', cls: 'bdg-blu' },
      done: { text: 'Unloaded', cls: 'bdg-grn' },
      rejected: { text: 'Count again', cls: 'bdg-red' },
      failed: { text: 'Failed', cls: 'bdg-red' },
    })[s] || { text: String(s || ''), cls: 'bdg-gry' };
  }

  const api = { MAX_LINES, isVan, vanFor, matchItem, shortfall, validateLoad, countResult, validateCount, statusLabel };
  root.VanStock = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
