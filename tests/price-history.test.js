const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../functions/price-history.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('price changes: what moved, new and removed prices; other edits ignored', () => {
  const p = { name: 'Rice', sku: 'R1', price: 20, ctnPrice: 220, cost: 15, stockStatus: 'in_stock', updatedBy: 'u1' };
  assert.deepEqual(H.priceChange(p, { ...p, price: 18, updatedBy: 'u2' }, 'catalog'),
    { kind: 'changed', changes: [{ field: 'price', from: 20, to: 18 }] });
  assert.equal(H.priceChange(p, { ...p, stockStatus: 'out_of_stock', photo: 'x' }, 'catalog'), null, 'not a price change');
  assert.equal(H.priceChange(p, { ...p, price: '20' }, 'catalog'), null, 'same value as text');
  assert.deepEqual(H.priceChange(null, p, 'catalog').changes.map((c) => c.field), ['price', 'ctnPrice', 'cost']);
  assert.deepEqual(H.priceChange({ price: 18, cost: 14 }, null, 'zone'), { kind: 'removed', changes: [{ field: 'price', from: 18, to: null }, { field: 'cost', from: 14, to: null }] });
  assert.deepEqual(H.priceChange({ minPrice: 0 }, { minPrice: 17.5 }, 'min').changes, [{ field: 'minPrice', from: 0, to: 17.5 }]);
  assert.deepEqual(H.priceChange({ price: 5 }, { price: 5, ctnPrice: 55 }, 'catalog').changes, [{ field: 'ctnPrice', from: null, to: 55 }]);
  const rec = H.priceRecord({ scope: 'catalog', productId: 'p1', before: p, after: { ...p, price: 22, updatedBy: 'u2', priceRule: 'increase 10%' }, change: H.priceChange(p, { ...p, price: 22 }, 'catalog') });
  assert.deepEqual([rec.productName, rec.by, rec.note, rec.kind], ['Rice', 'u2', 'increase 10%', 'changed']);
  assert.equal(H.priceRecord({ scope: 'catalog', productId: 'p1', before: null, after: { ...p, source: 'import' }, change: { kind: 'created', changes: [] } }).note, 'from import');
});

test('discount decisions from the Sales App and from the ERP', () => {
  const items = [{ name: 'Rice', discount: { type: 'percent', value: 10, amount: 6 } }, { name: 'Salt' }];
  const before = { id: 'ORD-1', outletId: 'o1', createdBy: 'ali', createdByName: 'Ali', subtotal: 64, items, discount: { status: 'pending', amount: 6 } };
  const d = H.appDiscountDecision(before, { ...before, discount: { status: 'approved', amount: 6, decidedBy: 'boss', decidedAt: '2026-11-10T02:00:00Z' } });
  assert.deepEqual([d.source, d.orderId, d.status, d.amount, d.by, d.repName, d.orderTotal], ['app', 'ORD-1', 'approved', 6, 'boss', 'Ali', 64]);
  assert.deepEqual(d.lines, [{ name: 'Rice', type: 'percent', value: 10, amount: 6 }]);
  assert.equal(H.appDiscountDecision(before, { ...before, notes: 'x' }), null, 'still pending');
  assert.equal(H.appDiscountDecision({ ...before, discount: { status: 'approved' } }, { ...before, discount: { status: 'approved' } }), null, 'already decided');
  const erp = { orderId: 'E1', customer: 'Kedai A', discount: 5, discountStatus: 'pending', items: [{ name: 'Oil', discount: 5, discountType: 'fixed', discountValue: 5 }] };
  const e = H.erpDiscountDecision(erp, { ...erp, discountStatus: 'rejected', discountReviewedBy: 'boss', discountReviewedAt: 't1', discountComment: 'too much' });
  assert.deepEqual([e.source, e.status, e.by, e.comment, e.lines.length], ['erp', 'rejected', 'boss', 'too much', 1]);
  assert.equal(H.erpDiscountDecision({ ...erp, discountReviewedAt: 't1' }, { ...erp, discountReviewedBy: 'boss', discountReviewedAt: 't1', discountStatus: 'rejected' }), null, 'no new review');
  assert.equal(H.erpDiscountDecision(erp, { ...erp, discountStatus: 'approved' }), null, 'synced from the app, not decided in the ERP');
});

test('wiring: server triggers, stamped prices, admin-only history, ERP page', () => {
  const idx = read('functions/index.js');
  for (const t of ['priceHistoryCatalog', 'priceHistoryZone', 'priceHistoryMin', 'discountLogErp']) assert.match(idx, new RegExp('exports\\.' + t + ' = '));
  assert.match(idx, /const disc = ph\.appDiscountDecision\(before, after\);/);
  const rules = read('firestore.rules');
  assert.match(rules, /function _priceStamped\(fields\)/);
  assert.equal((rules.match(/_priceStamped\(\['price', 'ctnPrice', 'cost'\]\)/g) || []).length, 2, 'catalog and zone prices');
  assert.match(rules, /_priceStamped\(\['minPrice'\]\)/);
  assert.match(rules, /match \/priceHistory\/\{id\} \{[\s\S]*?allow write: if false;/);
  assert.match(rules, /match \/discountLog\/\{id\} \{[\s\S]*?allow write: if false;/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /data-page="priceHistory"/);
  assert.match(portal, /salesmanOrdersReport, priceHistory,/);
  assert.match(read('js/products.js'), /mergedFrom: dup\.id, mergedAt: now, updatedAt: now, updatedBy: CU\.uid/);
});
