const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../js/reorder.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const today = '2026-11-10';
const sale = (invId, qty, at) => ({ invId, type: 'sale', qty: -qty, at });
const items = [
  { id: 'rice', name: 'Rice 5kg', sku: 'R5', qty: 40, reservedQty: 10, minStock: 20, ctnSize: 4, supplier: 'Beras Sdn Bhd', avgCost: 18 },
  { id: 'oil', name: 'Oil 1L', sku: 'O1', qty: 200, reservedQty: 0, minStock: 24, ctnSize: 12, supplier: 'Minyak Co', costPrice: 5 },
  { id: 'salt', name: 'Salt', sku: 'S1', qty: 0, minStock: 10, supplier: '' },
  { id: 'tea', name: 'Tea', sku: 'T1', qty: 5, minStock: 0 },                // no sales, no reorder level
  { id: 'gula', name: 'Sugar', sku: 'G1', qty: 10, minStock: 0, maxStock: 50, ctnSize: 1, supplier: 'Beras Sdn Bhd' },
];
const ledger = [
  sale('rice', 60, '2026-11-01T03:00:00Z'), sale('rice', 40, '2026-11-09T03:00:00Z'),
  { invId: 'rice', type: 'return_in', qty: 10, at: '2026-11-05T03:00:00Z' },       // net 90 in 30 days = 3/day
  sale('rice', 500, '2026-09-01T03:00:00Z'),                                        // before the period
  { invId: 'rice', type: 'receipt', qty: 100, at: '2026-11-02T03:00:00Z' },         // not a sale
  sale('oil', 30, '2026-11-03T03:00:00Z'),                                          // 1/day
  sale('gula', 300, '2026-11-08T03:00:00Z'),                                        // 10/day, capped by max stock
];

test('sales rate, days left and how much to buy', () => {
  const rows = R.suggest({ items, ledger, today, days: 30, leadDays: 7, coverDays: 14 });
  const r = Object.fromEntries(rows.map((x) => [x.id, x]));
  // rice: 3/day × 21 days = 63; available 30 → 33 short → 9 cartons of 4 = 36
  assert.deepEqual([r.rice.perDay, r.rice.available, r.rice.daysLeft, r.rice.target, r.rice.qty, r.rice.cartons], [3, 30, 10, 63, 36, 9]);
  assert.equal(r.rice.urgency, 'ok');
  assert.equal(r.oil, undefined, '200 on hand covers 21 days at 1/day');
  assert.deepEqual([r.salt.urgency, r.salt.qty, r.salt.reason], ['out', 10, 'Out of stock'], 'reorder level with no sales');
  assert.equal(r.tea, undefined, 'nothing sold and no reorder level');
  assert.deepEqual([r.gula.target, r.gula.qty, r.gula.urgency], [50, 40, 'urgent'], 'capped at the maximum stock; 1 day left');
  assert.deepEqual(rows.map((x) => x.id), ['salt', 'gula', 'rice'], 'out of stock, then urgent, then the rest');
});

test('stock already on open purchase orders counts', () => {
  const hq = [
    { status: 'ordered', items: [{ invId: 'rice', product: 'Rice 5kg', qty: 20, receivedQty: 4 }] },        // 16 to come
    { status: 'draft', items: [{ product: 'S1', qty: 4, unit: 'pcs' }] },                                     // matched by SKU
    { status: 'received', items: [{ invId: 'rice', qty: 1000 }] },                                            // closed
  ];
  assert.deepEqual(R.onOrder(items, hq), { rice: 16, salt: 4 });
  const r = Object.fromEntries(R.suggest({ items, ledger, hqOrders: hq, today }).map((x) => [x.id, x]));
  assert.deepEqual([r.rice.incoming, r.rice.qty], [16, 20], '63 − 30 − 16 = 17 → 5 cartons');
  assert.equal(r.salt.qty, 6);
});

test('draft purchase orders: one per supplier, in the stock unit with cartons noted', () => {
  const rows = R.suggest({ items, ledger, today });
  const drafts = R.draftOrders(rows);
  assert.deepEqual(drafts.map((d) => [d.supplier, d.items.map((i) => [i.invId, i.qty, i.unit, i.cartons])]), [
    ['', [['salt', 10, 'pcs', null]]],
    ['Beras Sdn Bhd', [['gula', 40, 'pcs', null], ['rice', 36, 'pcs', 9]]],
  ]);
});

test('ERP: Reorder Suggestions page, drafts on HQ Orders, GRN by stock item', () => {
  const html = read('public/portal/index.html');
  assert.match(html, /<script defer src="\/vendor\/reorder\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/reorder\.js': 'vendor\/reorder\.js'/);
  assert.match(html, /data-page="reorder"/);
  assert.match(html, /priceHistory, reorder,/);
  assert.match(html, /async function reorder\(\)/);
  assert.match(html, /status: 'draft',/);
  assert.match(html, /v\.status === 'draft' \? btn\('btn-ghost', '👁 View', `viewHQDraft\(/);
  assert.match(html, /const match = \(it\.invId && items\.find\(x => x\.id === it\.invId\)\) \|\| _matchInventory\(items, it\.product\);/);
});
