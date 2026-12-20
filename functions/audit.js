'use strict';
// ═══════════════ AUDIT TRAIL ═══════════════
// Server-written record of critical changes (PRD §3.10): who, what record,
// which fields from → to, when, from which app. Written by Cloud Function
// triggers (functions/index.js, auditTrail*), so an app cannot skip or
// edit it; nobody can write audit_trail from a browser.
// Used by functions/index.js and tests/audit.test.js.

/** What is watched, and which fields matter (null: every field but the noise). */
const WATCH = [
  { name: 'Products', path: 'products/{id}', kind: 'product', fields: ['name', 'price', 'ctnPrice', 'cost', 'minPrice', 'tierPrices', 'status', 'active', 'stockStatus'] },
  { name: 'ZonePrices', path: 'zones/{zone}/productOverrides/{id}', kind: 'zone_price', fields: ['price', 'ctnPrice', 'active'] },
  { name: 'MinPrices', path: 'productMinPrices/{id}', kind: 'min_price', fields: ['minPrice'] },
  { name: 'ErpProducts', path: 'stsb_products/{id}', kind: 'erp_product', fields: ['name', 'price', 'ctnPrice', 'cost', 'minPrice', 'status', 'active', 'wholesalePrice'] },
  { name: 'Invoices', path: 'stsb_invoices/{id}', kind: 'invoice', fields: null },
  { name: 'ErpOrders', path: 'stsb_orders/{id}', kind: 'erp_order', fields: ['status', 'total', 'subtotal', 'discount', 'items', 'invoiceId', 'deliveryStatus', 'cancelReason', 'priceHold', 'outletId'] },
  { name: 'Orders', path: 'orders/{id}', kind: 'order', fields: ['status', 'total', 'discount', 'items', 'cancelReason', 'outletId'] },
  { name: 'StockLedger', path: 'stsb_stock_ledger/{id}', kind: 'stock', fields: null },
  { name: 'Warehouses', path: 'stsb_warehouses/{id}', kind: 'warehouse', fields: null },
  { name: 'StockRequests', path: 'stsb_stock_requests/{id}', kind: 'stock_request', fields: ['status', 'type', 'items', 'qty', 'reason'] },
  { name: 'Payments', path: 'stsb_collections/{id}', kind: 'payment', fields: ['amount', 'status', 'method', 'ref', 'invoiceId', 'orderRef', 'outletId'] },
  { name: 'CreditNotes', path: 'stsb_credit_notes/{id}', kind: 'credit_note', fields: null },
  { name: 'WriteOffs', path: 'stsb_writeoffs/{id}', kind: 'write_off', fields: null },
  { name: 'Assets', path: 'stsb_assets/{id}', kind: 'fixed_asset', fields: null },
  { name: 'PurchaseOrders', path: 'stsb_hq_orders/{id}', kind: 'purchase_order', fields: ['status', 'supplier', 'items', 'approvedBy', 'grns'] },
  { name: 'SupplierBills', path: 'stsb_purchase_invoices/{id}', kind: 'supplier_bill', fields: null },
  { name: 'SupplierPayments', path: 'stsb_supplier_payments/{id}', kind: 'supplier_payment', fields: null },
  { name: 'SupplierReturns', path: 'stsb_supplier_returns/{id}', kind: 'supplier_return', fields: null },
  { name: 'Expenses', path: 'stsb_expenses/{id}', kind: 'expense', fields: null },
  { name: 'JournalEntries', path: 'stsb_journal_requests/{id}', kind: 'journal_entry', fields: ['date', 'memo', 'lines', 'status', 'error'] },
  { name: 'DayCloses', path: 'stsb_day_closes/{id}', kind: 'day_close', fields: null },
  { name: 'PriceLists', path: 'stsb_price_lists/{id}', kind: 'price_list', fields: null },
  { name: 'Outlets', path: 'outlets/{id}', kind: 'outlet', fields: ['name', 'creditLimit', 'payTerms', 'status', 'priceGroup', 'repId', 'routeId'] },
  { name: 'Employees', path: 'stsb_hr_employees/{id}', kind: 'employee', fields: null },
  { name: 'Users', path: 'users/{id}', kind: 'user', fields: ['role', 'status', 'zoneId', 'isOwner', 'permissions', 'name', 'email', 'jobTitle', 'active'] },
  { name: 'ErpUsers', path: 'stsb_users/{id}', kind: 'erp_user', fields: ['role', 'status', 'permissions', 'name', 'email', 'jobTitle', 'active'] },
  { name: 'Settings', path: 'stsb_config/{id}', kind: 'settings', fields: null },
];

// Never worth an entry: timestamps, sync bookkeeping, device pings.
const NOISE = /^(updatedAt|createdAt|syncedAt|lastSyncAt|lastSeen|fcmToken|fcmUpdatedAt|pushEnabled|lastLat|lastLng|lastLocationAt|lastAccuracy|_.*)$/;
// Changed only by the server (payments applied, stock recalculated): source "server".
const SERVER_FIELDS = new Set(['paidAmount', 'balance', 'legacyPaid', 'paidAt', 'allocations', 'allocInvoiceIds', 'unapplied', 'allocatedAt', 'stockLevel', 'shopSyncedAt', 'writtenOff', 'writtenOffAt', 'checkedAt', 'appliedAt', 'balanceAtRequest', 'balanceAtApproval', 'accumulated', 'bookValue', 'lastDepMonth', 'depreciatedAt']);

const MAX = 600;
function short(v) {
  if (v === undefined) return null;
  if (v && typeof v.toDate === 'function') return v.toDate().toISOString();
  if (v && typeof v === 'object') {
    const s = JSON.stringify(v, (k, x) => (x && typeof x.toDate === 'function' ? x.toDate().toISOString() : x));
    return s.length > MAX ? s.slice(0, MAX) + '…' : s;
  }
  if (typeof v === 'string' && v.length > MAX) return v.slice(0, MAX) + '…';
  return v;
}
const same = (a, b) => JSON.stringify(short(a)) === JSON.stringify(short(b));

/** Changed fields worth recording: { field: { from, to } }. */
function diff(before, after, fields) {
  const b = before || {}, a = after || {};
  const keys = fields || [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !NOISE.test(k));
  const out = {};
  for (const k of keys) {
    if (NOISE.test(k)) continue;
    if (!same(b[k], a[k])) out[k] = { from: short(b[k]), to: short(a[k]) };
  }
  return out;
}

const ACTOR_FIELDS = ['updatedBy', 'editedBy', 'lastEditedBy', 'decidedBy', 'approvedBy', 'acceptedBy', 'rejectedBy', 'voidedBy',
  'cancelledBy', 'postedBy', 'receivedBy', 'adjustedBy', 'pickedBy', 'deliveredBy', 'submittedBy', 'requestedBy', 'createdBy', 'by'];

/**
 * Who did it: a "…By" field this write set or changed (the user stamps
 * their uid when they act), else the creator on a create. '' when the
 * record carries no stamp.
 */
function actorOf(before, after) {
  const a = after || {}, b = before || {};
  const changed = (k) => a[k] && typeof a[k] === 'string' && a[k] !== b[k];
  for (const k of ACTOR_FIELDS) if (changed(k)) return a[k];
  for (const nest of ['cancelRequest', 'priceHold']) {
    const x = a[nest] || {}, y = b[nest] || {};
    for (const k of ['decidedBy', 'by', 'approvedBy', 'requestedBy']) if (x[k] && x[k] !== y[k]) return x[k];
  }
  if (!before) for (const k of ['createdBy', 'submittedBy', 'requestedBy', 'by', 'postedBy']) if (a[k]) return a[k];
  return '';
}

function actionOf(before, after, changes) {
  if (!before) return 'create';
  if (!after) return 'delete';
  if (changes.status) return `status: ${changes.status.from || '—'} → ${changes.status.to || '—'}`;
  if (changes.cancelRequest) return 'cancel request';
  for (const k of ['price', 'ctnPrice', 'minPrice', 'cost']) if (changes[k]) return 'price change';
  if (changes.creditLimit) return 'credit limit change';
  if (changes.role || changes.isOwner || changes.permissions) return 'permission change';
  return 'update';
}

function sourceOf(path, before, after, changes) {
  const d = after || before || {};
  const keys = Object.keys(changes);
  if (keys.length && keys.every((k) => SERVER_FIELDS.has(k))) return 'server';
  if (d.source === 'shop' || d.source === 'website') return 'website';
  if (d.source === 'whatsapp') return 'whatsapp';
  if (d._syncedFromSales || d.source === 'sales_app') return 'sales_app';
  return path.startsWith('stsb_') ? 'erp' : 'sales_app';
}

/** A readable reference for the record (invoice no., order id, name…). */
function refOf(d, id) {
  const x = d || {};
  return String(x.invoiceNo || x.orderId || x.ref || x.name || x.customer || x.sku || id || '').slice(0, 120);
}

/**
 * The audit entry for one write, or null when nothing worth recording changed.
 * @param {{kind:string, fields:string[]|null}} w
 * @param {string} path the document path
 */
function entry(w, path, id, before, after) {
  const changes = diff(before, after, before && after ? w.fields : null);
  if (before && after && !Object.keys(changes).length) return null;
  return {
    kind: w.kind, docPath: path, docId: id, ref: refOf(after || before, id),
    action: actionOf(before, after, changes), changes, by: actorOf(before, after),
    source: sourceOf(path, before, after, changes),
  };
}

module.exports = { WATCH, NOISE, diff, actorOf, actionOf, sourceOf, refOf, entry, short };
