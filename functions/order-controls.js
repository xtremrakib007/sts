// ═══════════════════════════════════════════════════════════════
// Order controls — stock reservation and outlet credit limits
//
// Pure helpers used by the erpBridge functions. No Firebase dependency,
// so the rules can be unit-tested with plain Node.
// ═══════════════════════════════════════════════════════════════

// An agreed urgent delivery charge is owed like the goods (functions/urgent-delivery.js).
const URG = require('./urgent-delivery');
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const key = (s) => String(s || '').toLowerCase().trim();

// ── STOCK ─────────────────────────────────────────────────────

/**
 * Builds a lookup of ERP inventory keyed by SKU and by name, the same
 * matching the Sales App catalogue uses (SKU first, name as fallback).
 * @param {Array<{id: string, sku?: string, name?: string}>} inventory
 * @return {{bySku: object, byName: object}}
 */
function inventoryIndex(inventory) {
  const bySku = {};
  const byName = {};
  (inventory || []).forEach((inv) => {
    if (key(inv.sku)) bySku[key(inv.sku)] = inv.id;
    if (key(inv.name)) byName[key(inv.name)] = inv.id;
  });
  return {bySku, byName};
}

/**
 * Totals an order's pcs quantity per inventory record.
 * @param {Array<object>} items Sales App order lines (qty is total pcs).
 * @param {{bySku: object, byName: object}} index
 * @return {{lines: object, unmatched: string[]}}
 */
function orderStockLines(items, index) {
  const lines = {};
  const unmatched = [];
  (items || []).forEach((it) => {
    const qty = num(it.qty);
    if (qty <= 0) return;
    const invId = index.bySku[key(it.sku)] || index.byName[key(it.name)];
    if (!invId) { unmatched.push(it.name || it.sku || '?'); return; }
    lines[invId] = (lines[invId] || 0) + qty;
  });
  return {lines, unmatched};
}

/**
 * The stock an order should hold for its current state.
 *   active (Pending … Failed) → reserved
 *   Delivered                 → deducted from on-hand qty
 *   Cancelled / deleted       → nothing reserved
 * A deduction is never reversed automatically: goods that left the
 * warehouse come back only through a return, not by editing the order.
 * @param {string|null} status App order status, null when deleted.
 * @param {object} lines {invId: qty} for the order's current items.
 * @param {{reserved?: object, deducted?: object}} current Ledger state.
 * @return {{reserved: object, deducted: object}}
 */
function desiredStock(status, lines, current = {}) {
  const deducted = {...(current.deducted || {})};
  if (status === null || status === 'Cancelled') return {reserved: {}, deducted};
  if (status === 'Delivered') {
    return {reserved: {}, deducted: Object.keys(deducted).length ? deducted : {...lines}};
  }
  return {reserved: {...lines}, deducted};
}

/**
 * Per-inventory changes needed to move from the current ledger state to
 * the desired one. Only records whose numbers change are returned.
 * @param {{reserved?: object, deducted?: object}} current
 * @param {{reserved: object, deducted: object}} desired
 * @return {Object<string, {reserved: number, qty: number}>}
 */
function stockDeltas(current, desired) {
  const cur = {reserved: current.reserved || {}, deducted: current.deducted || {}};
  const ids = new Set([
    ...Object.keys(cur.reserved), ...Object.keys(cur.deducted),
    ...Object.keys(desired.reserved), ...Object.keys(desired.deducted),
  ]);
  const out = {};
  ids.forEach((id) => {
    const reserved = num(desired.reserved[id]) - num(cur.reserved[id]);
    const qty = num(cur.deducted[id]) - num(desired.deducted[id]);
    if (reserved || qty) out[id] = {reserved, qty};
  });
  return out;
}

// ── CREDIT LIMIT ──────────────────────────────────────────────

/**
 * Outstanding balance of an outlet: non-cancelled orders (at their
 * delivered value after a partial delivery) − collections − credit notes
 * + approved opening balance.
 * @param {object} p
 * @param {Array<object>} p.orders Orders for the outlet.
 * @param {Array<object>} p.collections Collections for the outlet.
 * @param {object} p.outlet
 * @param {string} [p.excludeOrderId] Order being evaluated.
 * @param {Array<object>} [p.creditNotes] Credit notes issued to the outlet.
 * @return {number}
 */
function outletOutstanding({orders, collections, outlet, excludeOrderId, creditNotes}) {
  const ordered = (orders || [])
      .filter((o) => o.status !== 'Cancelled' && o.id !== excludeOrderId)
      .reduce((s, o) => s + num(o.deliveredTotal != null ? o.deliveredTotal : o.total) + URG.chargeOf(o), 0);
  // A payment the ERP rejected or voided does not count (js/payment-controls.js).
  const paid = (collections || []).filter((c) => c && !c._deleted && !['rejected', 'void'].includes(String(c.erpStatus || c.status || '')))
      .reduce((s, c) => s + num(c.amount), 0);
  const credited = (creditNotes || []).reduce((s, c) => s + num(c.amount), 0);
  const opening = outlet && outlet.balanceStatus === 'approved' ? num(outlet.openingBalance) : 0;
  const writtenOff = outlet ? num(outlet.writtenOff) : 0; // bad debt written off with approval (js/write-offs.js)
  return Math.max(0, ordered - paid - credited + opening - writtenOff);
}

/**
 * Decides whether a new order is held for credit: it takes the outlet past
 * its credit limit, or the outlet has bills past its credit term (overdue,
 * from outlet-account.js overdue()). Only credit outlets are checked.
 * @param {object} p
 * @param {object} p.outlet
 * @param {number} p.outstanding Balance before this order.
 * @param {number} p.orderTotal
 * @param {object|null} [p.overdue] Bills past the term, or null.
 * @return {object|null} creditHold record, or null when neither applies.
 */
function creditCheck({outlet, outstanding, orderTotal, overdue, slipping, broken}) {
  if (!outlet || outlet.paymentType !== 'credit') return null;
  const limit = num(outlet.creditLimit);
  const after = num(outstanding) + num(orderTotal);
  const over = limit > 0 && after > limit;
  if (!over && !overdue && !slipping && !broken) return null;
  const hold = {
    status: 'pending',
    limit,
    outstanding: Math.round(num(outstanding) * 100) / 100,
    orderTotal: num(orderTotal),
    exceededBy: over ? Math.round((after - limit) * 100) / 100 : 0,
  };
  if (overdue) {
    Object.assign(hold, {
      reason: over ? 'limit+overdue' : 'overdue',
      termDays: num(overdue.termDays),
      overdueDays: num(overdue.overdueDays),
      overdueAmount: num(overdue.overdueAmount),
    });
  }
  // Paying later than usual (functions/late-payers.js, with "hold" on).
  if (slipping) Object.assign(hold, { slipping: true, usualLate: num(slipping.usual), recentLate: num(slipping.recent) });
  // Broken payment promises (functions/promises.js, with "hold" on).
  if (broken) Object.assign(hold, { promisesBroken: num(broken.broken) });
  return hold;
}

const isCreditHeld = (o) => !!(o && o.creditHold && o.creditHold.status === 'pending');

module.exports = {
  inventoryIndex,
  orderStockLines,
  desiredStock,
  stockDeltas,
  outletOutstanding,
  creditCheck,
  isCreditHeld,
};
