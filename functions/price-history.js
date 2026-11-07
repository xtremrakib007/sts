// ═══════════════════════════════════════════════════════════════
// Price and discount history — built on the server only.
//
// Cloud Functions watch the catalog (products/{id}), zone prices
// (zones/{z}/productOverrides/{id}) and minimum prices
// (productMinPrices/{id}) and write one priceHistory record per change;
// discount decisions (Sales App orders and ERP orders) go to discountLog.
// The rules make the writer stamp updatedBy with their own uid whenever a
// price field changes, so "who" is the person who saved. Pure helpers here;
// tests/price-history.test.js runs them in Node.
// ═══════════════════════════════════════════════════════════════
const num = (v) => (v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);

const FIELDS = {
  catalog: ['price', 'ctnPrice', 'cost'],
  zone: ['price', 'ctnPrice', 'cost'],
  min: ['minPrice'],
};

/**
 * What changed between two versions of a price document.
 * @param {object|null} before
 * @param {object|null} after
 * @param {string} scope 'catalog' | 'zone' | 'min'
 * @return {{kind: string, changes: object[]}|null} null when no price moved
 */
function priceChange(before, after, scope) {
  const fields = FIELDS[scope] || [];
  const kind = !before ? 'created' : !after ? 'removed' : 'changed';
  const changes = fields.map((f) => ({ field: f, from: kind === 'created' ? null : num(before[f]), to: kind === 'removed' ? null : num(after[f]) }))
    .filter((c) => (kind === 'removed' ? c.from !== null : c.to !== null && c.from !== c.to));
  return changes.length ? { kind, changes } : null;
}

// The history record for one change (who is filled in by the caller).
function priceRecord({ scope, productId, zoneId, before, after, change }) {
  const doc = after || before || {};
  return {
    scope, productId, zoneId: zoneId || null,
    productName: doc.name || '', sku: doc.sku || '',
    kind: change.kind, changes: change.changes,
    by: (after && after.updatedBy) || '', note: (after && (after.priceRule || (after.source && after.source !== 'app' ? 'from ' + after.source : ''))) || '',
  };
}

// A Sales App order's discount was decided (pending → approved/rejected).
function appDiscountDecision(before, after) {
  const b = before && before.discount, a = after && after.discount;
  if (!b || !a || b.status !== 'pending' || !['approved', 'rejected'].includes(a.status)) return null;
  const lines = (after.items || []).filter((it) => it.discount && Number(it.discount.amount) > 0)
    .map((it) => ({ name: it.name || '', type: it.discount.type || '', value: num(it.discount.value) || 0, amount: num(it.discount.amount) || 0 }));
  return { source: 'app', orderId: after.id || '', status: a.status, amount: num(a.amount) || 0, lines,
    outletId: after.outletId || '', repId: after.createdBy || '', repName: after.createdByName || '',
    by: a.decidedBy || '', decidedAt: a.decidedAt || '', orderTotal: num(after.subtotal != null ? after.subtotal : after.total) || 0 };
}

// An ERP order's discount was decided in the ERP (Discount Approvals).
function erpDiscountDecision(before, after) {
  if (!after || !after.discountReviewedBy || (before && before.discountReviewedAt && JSON.stringify(before.discountReviewedAt) === JSON.stringify(after.discountReviewedAt))) return null;
  if (!['approved', 'rejected'].includes(after.discountStatus)) return null;
  return { source: 'erp', orderId: after.orderId || '', status: after.discountStatus, amount: num(after.discount) || 0,
    lines: (after.items || []).filter((it) => num(it.discount) > 0).map((it) => ({ name: it.name || '', type: it.discountType || '', value: num(it.discountValue) || 0, amount: num(it.discount) })),
    outletId: after.outletId || '', customer: after.customer || '', repId: after.repId || '', repName: after.repName || '',
    by: after.discountReviewedBy, comment: after.discountComment || '', orderTotal: num(after.subtotal) || 0 };
}

module.exports = { FIELDS, priceChange, priceRecord, appDiscountDecision, erpDiscountDecision };
