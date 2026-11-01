// ═══════════════════════════════════════════════════════════════
// Stock levels for all staff: stockLevels/{invId}.
// The ERP's stock records (stsb_inventory) also hold costs, so only ERP
// staff may read them. Functions copy just the stock — product, unit,
// on hand, reserved, reorder level, pcs per carton — into stockLevels,
// which sales reps, delivery men and admins can read (Catalogue and the
// order screen show "N left"). Tests: tests/stock-levels.test.js.
// ═══════════════════════════════════════════════════════════════
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * The stock-only copy of an ERP stock record (no cost or value fields).
 * @param {object} v stsb_inventory document
 * @param {string} now ISO time
 * @return {object}
 */
function stockLevelDoc(v, now) {
  return {
    sku: String(v.sku || ''), name: String(v.name || ''), unit: String(v.unit || 'pcs'),
    qty: num(v.qty), reservedQty: num(v.reservedQty), minStock: num(v.minStock), ctnSize: num(v.ctnSize),
    updatedAt: now || new Date().toISOString(),
  };
}

/** Whether a change touched what the copy holds (skip cost-only edits). */
function stockLevelChanged(before, after) {
  if (!before || !after) return true;
  const a = stockLevelDoc(before, 'x'), b = stockLevelDoc(after, 'x');
  return JSON.stringify(a) !== JSON.stringify(b);
}

module.exports = { stockLevelDoc, stockLevelChanged };
