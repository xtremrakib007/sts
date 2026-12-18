// ═══════════════════════════════════════════════════════════════
// Stock ledger — posting rules for ERP stock movements
//
// Every change to on-hand stock is a movement: a request (written by the
// ERP portal) is validated and posted by the server, which updates the
// inventory record and writes an immutable ledger entry in the same
// transaction. Pure helpers, no Firebase dependency.
// ═══════════════════════════════════════════════════════════════

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (v) => Math.round(num(v) * 100) / 100;

// sign: +1 adds stock, -1 removes it, 0 = count (sets on-hand to a figure).
// approval: may need a second admin above the value threshold.
const MOVEMENT_TYPES = {
  opening: {sign: 1, label: 'Opening stock', cost: true},
  receipt: {sign: 1, label: 'Goods received', cost: true},
  adjust_in: {sign: 1, label: 'Adjustment (+)', reason: true, approval: true},
  adjust_out: {sign: -1, label: 'Adjustment (−)', reason: true, approval: true},
  damage: {sign: -1, label: 'Damaged', reason: true, approval: true},
  expiry: {sign: -1, label: 'Expired', reason: true, approval: true},
  count: {sign: 0, label: 'Stock count', reason: true, approval: true},
  transfer_in: {sign: 1, label: 'Transfer in'},
  transfer_out: {sign: -1, label: 'Transfer out'},
  // Between two of the company's own warehouses: the total stays the same.
  transfer: {sign: 0, label: 'Transfer between warehouses'},
  return_in: {sign: 1, label: 'Customer return', reason: true},
  // Goods sent back to a supplier (with a debit note on their bill).
  supplier_return: {sign: -1, label: 'Returned to supplier', reason: true},
  // Free samples / display gifts approved in the ERP (js/free-goods.js).
  free_goods: {sign: -1, label: 'Free samples / gifts', reason: true},
  // Posted only by the order bridge, never requested from the portal.
  sale: {sign: -1, label: 'Delivered to customer', system: true},
  // Posted only by the RsPOS link (functions/rspos-link.js): the outlet till.
  pos_sale: {sign: -1, label: 'Sold at outlet (POS)', system: true},
  pos_refund: {sign: 1, label: 'Outlet refund (POS)', system: true},
  pos_layby: {sign: -1, label: 'Set aside on layby (POS)', system: true},
  pos_layby_cancel: {sign: 1, label: 'Layby cancelled (POS)', system: true},
  pos_return: {sign: 1, label: 'Returned without a receipt (POS)', system: true},
};

const DEFAULT_CONFIG = {approvalValue: 200, allowNegative: false};

// ── Warehouses ──
// inventory.qty is the item's total stock, as before. inventory.byWarehouse
// holds the stock in every warehouse except the main one ({ whId: qty });
// the main warehouse has the rest. Anything that does not name a warehouse
// (older screens, the website, the POS link) works on the main warehouse,
// so one-warehouse companies see no difference.
const MAIN_WH = 'main';
const whOf = (id) => String(id || '').trim() || MAIN_WH;

/** Stock per warehouse: { main: n, wh2: n, … }. */
function warehouseStock(inv) {
  const out = {};
  let others = 0;
  for (const [k, v] of Object.entries((inv && inv.byWarehouse) || {})) {
    if (k === MAIN_WH) continue;
    out[k] = round2(v);
    others += num(v);
  }
  out[MAIN_WH] = round2(num(inv && inv.qty) - others);
  return out;
}

/** Stock of an item in one warehouse. */
const whQty = (inv, wh) => warehouseStock(inv)[whOf(wh)] || 0;

/**
 * The byWarehouse map after a change of `delta` in one warehouse, or null
 * when only the main warehouse changes (the total carries it).
 */
function warehousePatch(inv, wh, delta) {
  const w = whOf(wh);
  if (w === MAIN_WH) return null;
  const map = {};
  for (const [k, v] of Object.entries((inv && inv.byWarehouse) || {})) if (k !== MAIN_WH) map[k] = round2(v);
  map[w] = round2(num(map[w]) + num(delta));
  if (map[w] === 0) delete map[w];
  return map;
}

/**
 * Checks a portal stock request before anything is posted.
 * @param {object} r Request document.
 * @return {string|null} Error message, or null when valid.
 */
function validateRequest(r) {
  const t = MOVEMENT_TYPES[r && r.type];
  if (!t || t.system) return 'Unknown movement type';
  if (!r.invId) return 'Stock item is required';
  if (r.type === 'transfer' && whOf(r.warehouseId) === whOf(r.toWarehouseId)) return 'Choose two different warehouses';
  if (r.type === 'count') {
    if (!(num(r.countedQty) >= 0) || r.countedQty === '' || r.countedQty == null) return 'Counted quantity is required';
  } else if (!(num(r.qty) > 0)) {
    return 'Quantity must be more than zero';
  }
  if (t.reason && !String(r.reason || '').trim()) return 'A reason is required';
  if (t.cost && r.unitCost != null && num(r.unitCost) < 0) return 'Unit cost cannot be negative';
  return null;
}

/**
 * Signed change to on-hand stock for a request against the current item.
 * @param {object} r
 * @param {object} inv Inventory record.
 * @return {number}
 */
function movementDelta(r, inv) {
  const t = MOVEMENT_TYPES[r.type];
  if (r.type === 'count') return round2(num(r.countedQty) - whQty(inv, r.warehouseId));
  if (r.type === 'transfer') return 0;
  return round2(t.sign * num(r.qty));
}

const unitCostOf = (inv) => num(inv.avgCost) || num(inv.costPrice);

/**
 * Whether a request must wait for a second admin's approval.
 * @param {object} r
 * @param {object} inv
 * @param {object} config
 * @return {boolean}
 */
function needsApproval(r, inv, config = DEFAULT_CONFIG) {
  const t = MOVEMENT_TYPES[r.type];
  if (!t || !t.approval) return false;
  // A storeman's adjustment, damage, expiry or count always needs an admin.
  if (r.requestedByRole === 'storeman') return true;
  const value = Math.abs(movementDelta(r, inv)) * unitCostOf(inv);
  return value >= num(config.approvalValue);
}

/**
 * The approver must be a different person from the requester.
 * @param {object} r
 * @param {string} approverUid
 * @return {boolean}
 */
function canApprove(r, approverUid) {
  return !!approverUid && approverUid !== r.requestedBy;
}

/**
 * Works out the posting: new on-hand quantity, weighted average cost and
 * ledger entry. Receipts and opening stock with a unit cost re-average the
 * cost; outflows are valued at the current average.
 * @param {object} p
 * @param {object} p.request
 * @param {object} p.inventory Current inventory record.
 * @param {object} [p.config]
 * @param {string} p.nowIso
 * @return {{error: string}|{inventoryPatch: object, entry: object}}
 */
function computePosting({request: r, inventory: inv, config = DEFAULT_CONFIG, nowIso}) {
  const t = MOVEMENT_TYPES[r.type];
  const wh = whOf(r.warehouseId);
  if (r.type === 'transfer') return transferPosting(r, inv, config, nowIso);
  const delta = movementDelta(r, inv);
  const whBefore = whQty(inv, wh);
  if (round2(whBefore + delta) < 0 && !config.allowNegative) {
    return {error: `Not enough stock in this warehouse: ${whBefore} there, movement needs ${Math.abs(delta)}`};
  }
  const byWarehouse = warehousePatch(inv, wh, delta);
  const qtyBefore = num(inv.qty);
  const qtyAfter = round2(qtyBefore + delta);
  if (qtyAfter < 0 && !config.allowNegative) {
    return {error: `Not enough stock: ${qtyBefore} on hand, movement needs ${Math.abs(delta)}`};
  }
  let avgCost = unitCostOf(inv);
  const unitCost = t.cost && r.unitCost != null && r.unitCost !== '' ? num(r.unitCost) : avgCost;
  if (t.cost && delta > 0) {
    const base = Math.max(0, qtyBefore);
    avgCost = base + delta > 0 ? (base * avgCost + delta * unitCost) / (base + delta) : unitCost;
  }
  avgCost = Math.round(avgCost * 10000) / 10000;
  return {
    inventoryPatch: {qty: qtyAfter, avgCost, lastMovementAt: nowIso, ...(byWarehouse ? {byWarehouse} : {})},
    entry: {
      warehouseId: wh,
      invId: r.invId,
      sku: inv.sku || '',
      name: inv.name || '',
      type: r.type,
      label: t.label,
      qty: delta,
      qtyBefore,
      qtyAfter,
      unitCost: round2(delta > 0 && t.cost ? unitCost : avgCost),
      value: round2(delta * (delta > 0 && t.cost ? unitCost : avgCost)),
      avgCostAfter: avgCost,
      ref: r.ref || '',
      reason: r.reason || '',
      requestedBy: r.requestedBy || '',
      requestedByName: r.requestedByName || '',
      approvedBy: r.approvedBy || '',
      at: nowIso,
    },
  };
}

/** A move between two warehouses: the total and the average cost stay. */
function transferPosting(r, inv, config, nowIso) {
  const from = whOf(r.warehouseId);
  const to = whOf(r.toWarehouseId);
  const qty = round2(r.qty);
  const there = whQty(inv, from);
  if (round2(there - qty) < 0 && !config.allowNegative) {
    return {error: `Not enough stock in the warehouse it leaves: ${there} there, transfer needs ${qty}`};
  }
  const mid = {...inv, byWarehouse: warehousePatch(inv, from, -qty) || inv.byWarehouse};
  const byWarehouse = warehousePatch(mid, to, qty) || mid.byWarehouse || {};
  const total = num(inv.qty);
  const avgCost = unitCostOf(inv);
  return {
    inventoryPatch: {byWarehouse, lastMovementAt: nowIso},
    entry: {
      invId: r.invId, sku: inv.sku || '', name: inv.name || '',
      type: 'transfer', label: MOVEMENT_TYPES.transfer.label,
      qty: 0, transferQty: qty, warehouseId: from, toWarehouseId: to,
      qtyBefore: total, qtyAfter: total,
      unitCost: round2(avgCost), value: 0, avgCostAfter: avgCost,
      ref: r.ref || '', reason: r.reason || '',
      requestedBy: r.requestedBy || '', requestedByName: r.requestedByName || '',
      approvedBy: r.approvedBy || '', at: nowIso,
    },
  };
}

/**
 * True when a posting takes an item from above its reorder level to at
 * or below it — the moment to alert admins once, not on every movement.
 * @param {number} before
 * @param {number} after
 * @param {number} minStock
 * @return {boolean}
 */
function crossedReorderLevel(before, after, minStock) {
  const min = num(minStock);
  return min > 0 && num(before) > min && num(after) <= min;
}

module.exports = {
  MOVEMENT_TYPES,
  DEFAULT_CONFIG,
  validateRequest,
  movementDelta,
  needsApproval,
  canApprove,
  computePosting,
  crossedReorderLevel,
  MAIN_WH,
  whOf,
  warehouseStock,
  whQty,
  warehousePatch,
};
