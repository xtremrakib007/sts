// ═══════════════ STOCK TAKE (pure rules) ═══════════════
// A full or part count of one warehouse. The store team starts a count
// sheet in the ERP (📋 Stock Take): the items of that warehouse (all, or a
// category / storage type), with the book quantity at that moment. They
// count on the phone, item by item (a blind count hides the book figure),
// and submit. The warehouse manager or ERP admin sees the differences and
// their value, sends lines back for a recount, and posts: each difference
// becomes a stock adjustment (adjust_in / adjust_out) through the normal
// stock requests, so the usual approval above the value limit still
// applies and the stock ledger and accounts get it.
//
// The difference is counted − book at the time the sheet was made, so a
// delivery picked between counting and posting is not counted twice.
// Items not counted are left alone (not taken as zero).
//
// One file for the ERP (vendor copy). Tested in tests/stock-take.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const MAIN_WH = 'main';
  const MAX_LINES = 1500;

  const STATUS = {
    counting: { label: 'Counting', icon: '📝' },
    submitted: { label: 'Waiting for review', icon: '⏳' },
    posted: { label: 'Posted', icon: '✅' },
    cancelled: { label: 'Cancelled', icon: '✖️' },
  };

  /** An item's stock in one warehouse (as functions/stock-ledger.js). */
  function whQty(inv, wh) {
    const w = str(wh) || MAIN_WH;
    let others = 0;
    for (const [k, v] of Object.entries((inv && inv.byWarehouse) || {})) if (k !== MAIN_WH) others += num(v);
    if (w === MAIN_WH) return r2(num(inv && inv.qty) - others);
    return r2(((inv && inv.byWarehouse) || {})[w]);
  }

  const unitCost = (inv) => r2(num(inv && inv.avgCost) || num(inv && inv.costPrice));

  /**
   * The lines of a new sheet. items: inventory records ({id, name, sku,
   * category, unit, storage, qty, byWarehouse, avgCost}). filter: { category,
   * storage (with storageOf), search, withStockOnly }.
   */
  function buildLines(items, warehouseId, filter, storageOf) {
    const f = filter || {};
    const q = str(f.search).toLowerCase();
    const lines = (items || [])
      .filter((v) => v && v.id && v.active !== false)
      .filter((v) => !f.category || str(v.category) === f.category)
      .filter((v) => !f.storage || (storageOf ? storageOf(v) : v.storage) === f.storage)
      .filter((v) => !q || [v.name, v.sku, v.barcode].some((x) => str(x).toLowerCase().includes(q)))
      .map((v) => ({ invId: v.id, name: str(v.name) || v.id, sku: str(v.sku), unit: str(v.unit), category: str(v.category),
        book: whQty(v, warehouseId), unitCost: unitCost(v), counted: null, note: '' }))
      .filter((l) => !f.withStockOnly || l.book !== 0)
      .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
    if (!lines.length) return { error: 'No items match' };
    if (lines.length > MAX_LINES) return { error: `${lines.length} items — split the count (by category or storage), at most ${MAX_LINES} a sheet` };
    return { lines };
  }

  /** A counted figure typed on the phone: '' → not counted; else a number ≥ 0. */
  function parseCount(v) {
    if (v === '' || v == null) return { counted: null };
    const n = Number(String(v).replace(',', '.'));
    if (!Number.isFinite(n) || n < 0) return { error: 'Count must be 0 or more' };
    return { counted: r2(n) };
  }

  /** Each line with its difference and value. */
  function variances(lines) {
    return (lines || []).map((l) => {
      const counted = l.counted == null ? null : r2(l.counted);
      const diff = counted == null ? null : r2(counted - num(l.book));
      return { ...l, counted, diff, value: diff == null ? null : r2(diff * num(l.unitCost)) };
    });
  }

  /** Totals for the review screen and the list. */
  function summary(lines) {
    const V = variances(lines);
    const counted = V.filter((l) => l.counted != null);
    const off = counted.filter((l) => l.diff !== 0);
    return {
      lines: V.length,
      counted: counted.length,
      notCounted: V.length - counted.length,
      progress: V.length ? Math.round((counted.length / V.length) * 100) : 0,
      matched: counted.length - off.length,
      differences: off.length,
      shortValue: r2(off.filter((l) => l.diff < 0).reduce((s, l) => s - l.value, 0)),
      excessValue: r2(off.filter((l) => l.diff > 0).reduce((s, l) => s + l.value, 0)),
      netValue: r2(off.reduce((s, l) => s + l.value, 0)),
      accuracy: counted.length ? Math.round(((counted.length - off.length) / counted.length) * 100) : null,
    };
  }

  /** Can it be submitted for review? */
  function canSubmit(take) {
    const S = summary(take && take.lines);
    if (!S.counted) return { error: 'Count at least one item' };
    return { ok: true, notCounted: S.notCounted };
  }

  /**
   * The stock requests that post a sheet: one adjustment per line with a
   * difference. Uncounted and matching lines make none.
   */
  function requestsFor(take, id) {
    const no = str(take && take.no) || str(id);
    return variances(take && take.lines).filter((l) => l.diff != null && l.diff !== 0).map((l) => ({
      type: l.diff > 0 ? 'adjust_in' : 'adjust_out',
      invId: l.invId,
      qty: Math.abs(l.diff),
      warehouseId: str(take.warehouseId) || MAIN_WH,
      reason: `Stock take ${no}: counted ${l.counted}, book ${num(l.book)}${l.note ? ' — ' + str(l.note).slice(0, 80) : ''}`,
      stockTakeId: str(id),
    }));
  }

  /** "ST-20261216-4F2K" */
  function sheetNo(date, rand) {
    const d = str(date).replace(/-/g, '');
    const r = str(rand || Math.random().toString(36).slice(2, 6)).toUpperCase().slice(0, 4);
    return `ST-${d}-${r}`;
  }

  /** Lines sent back for a recount: counted again from empty. */
  function recount(lines, invIds) {
    const set = new Set(invIds || []);
    return (lines || []).map((l) => (set.has(l.invId) ? { ...l, counted: null, recount: true } : l));
  }

  const statusLabel = (s) => (STATUS[s] ? `${STATUS[s].icon} ${STATUS[s].label}` : str(s));

  const api = { STATUS, MAX_LINES, whQty, buildLines, parseCount, variances, summary, canSubmit, requestsFor, sheetNo, recount, statusLabel };
  root.StockTake = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
