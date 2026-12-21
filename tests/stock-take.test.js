// Stock take (js/stock-take.js): building a count sheet, counts, the
// differences and their value, the adjustments a sheet posts, recount,
// and how the ERP and rules use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ST = require('../js/stock-take.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const inv = [
  { id: 'i1', name: 'Chicken nugget 1kg', sku: 'CN1', category: 'Frozen', unit: 'pkt', qty: 50, byWarehouse: { w2: 20 }, avgCost: 10, storage: 'frozen' },
  { id: 'i2', name: 'Fish ball 500g', sku: 'FB5', category: 'Frozen', unit: 'pkt', qty: 0, costPrice: 4, storage: 'frozen' },
  { id: 'i3', name: 'Rice 5kg', sku: 'R5', category: 'Dry', unit: 'bag', qty: 12, avgCost: 20, storage: 'other' },
  { id: 'i4', name: 'Old item', category: 'Dry', qty: 3, active: false },
];

test('book stock per warehouse', () => {
  assert.equal(ST.whQty(inv[0], 'main'), 30);
  assert.equal(ST.whQty(inv[0], ''), 30);
  assert.equal(ST.whQty(inv[0], 'w2'), 20);
  assert.equal(ST.whQty(inv[2], 'w2'), 0);
});

test('a count sheet: which items, book figure and cost fixed at the start', () => {
  const all = ST.buildLines(inv, 'main', {}).lines;
  assert.deepEqual(all.map((l) => l.invId), ['i3', 'i1', 'i2'], 'by category then name; inactive left out');
  assert.deepEqual(all[1], { invId: 'i1', name: 'Chicken nugget 1kg', sku: 'CN1', unit: 'pkt', category: 'Frozen', book: 30, unitCost: 10, counted: null, note: '' });
  assert.deepEqual(ST.buildLines(inv, 'main', { category: 'Frozen', withStockOnly: true }).lines.map((l) => l.invId), ['i1']);
  assert.deepEqual(ST.buildLines(inv, 'main', { storage: 'other' }).lines.map((l) => l.invId), ['i3']);
  assert.deepEqual(ST.buildLines(inv, 'main', { search: 'fb5' }).lines.map((l) => l.invId), ['i2']);
  assert.equal(ST.buildLines(inv, 'main', { search: 'zzz' }).error, 'No items match');
  const many = Array.from({ length: ST.MAX_LINES + 1 }, (_, i) => ({ id: 'x' + i, name: 'x' + i, qty: 1 }));
  assert.match(ST.buildLines(many, 'main', {}).error, /split the count/);
});

test('counts typed on the phone', () => {
  assert.deepEqual(ST.parseCount(''), { counted: null });
  assert.deepEqual(ST.parseCount('12,5'), { counted: 12.5 });
  assert.deepEqual(ST.parseCount('0'), { counted: 0 });
  assert.equal(ST.parseCount('-1').error, 'Count must be 0 or more');
  assert.equal(ST.parseCount('abc').error, 'Count must be 0 or more');
});

test('differences, value, summary; not counted is not zero', () => {
  const lines = [
    { invId: 'i1', book: 30, unitCost: 10, counted: 27 },
    { invId: 'i2', book: 0, unitCost: 4, counted: 5 },
    { invId: 'i3', book: 12, unitCost: 20, counted: 12 },
    { invId: 'i5', book: 8, unitCost: 2, counted: null },
  ];
  const V = ST.variances(lines);
  assert.deepEqual(V.map((l) => [l.diff, l.value]), [[-3, -30], [5, 20], [0, 0], [null, null]]);
  assert.deepEqual(ST.summary(lines), { lines: 4, counted: 3, notCounted: 1, progress: 75, matched: 1, differences: 2,
    shortValue: 30, excessValue: 20, netValue: -10, accuracy: 33 });
  assert.equal(ST.canSubmit({ lines: [{ book: 1, counted: null }] }).error, 'Count at least one item');
  assert.deepEqual(ST.canSubmit({ lines }), { ok: true, notCounted: 1 });
});

test('posting: one adjustment per difference, in the sheet\'s warehouse', () => {
  const take = { no: 'ST-20261216-AB12', warehouseId: 'w2', lines: [
    { invId: 'i1', book: 30, counted: 27, note: 'torn packs' },
    { invId: 'i2', book: 0, counted: 5 },
    { invId: 'i3', book: 12, counted: 12 },
    { invId: 'i5', book: 8, counted: null },
  ] };
  assert.deepEqual(ST.requestsFor(take, 'doc1'), [
    { type: 'adjust_out', invId: 'i1', qty: 3, warehouseId: 'w2', reason: 'Stock take ST-20261216-AB12: counted 27, book 30 — torn packs', stockTakeId: 'doc1' },
    { type: 'adjust_in', invId: 'i2', qty: 5, warehouseId: 'w2', reason: 'Stock take ST-20261216-AB12: counted 5, book 0', stockTakeId: 'doc1' },
  ]);
  assert.equal(ST.requestsFor({ ...take, warehouseId: '' }, 'd')[0].warehouseId, 'main');
  // The server's own check accepts them (functions/stock-ledger.js).
  const sl = require('../functions/stock-ledger.js');
  for (const r of ST.requestsFor(take, 'doc1')) assert.equal(sl.validateRequest(r), null);
});

test('recount and sheet numbers', () => {
  const lines = [{ invId: 'a', counted: 3 }, { invId: 'b', counted: 4 }];
  assert.deepEqual(ST.recount(lines, ['b']), [{ invId: 'a', counted: 3 }, { invId: 'b', counted: null, recount: true }]);
  assert.equal(ST.sheetNo('2026-12-16', 'ab12'), 'ST-20261216-AB12');
  assert.match(ST.sheetNo('2026-12-16'), /^ST-20261216-[A-Z0-9]{4}$/);
});

test('wired into the ERP, roles and rules', () => {
  assert.match(read('build.js'), /'js\/stock-take\.js': 'vendor\/stock-take\.js'/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/stock-take\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /stockTake: \(\) => window\.stockTake\(\)/);
  assert.match(portal, /warehouse: \['myJobs', (?:'approvals', )?'inventory', 'stockTake'/);
  assert.match(portal, /window\.postStockTake = async[\s\S]{0,600}requestStockMovement\(r\)/);
  const R = require('../js/roles.js');
  assert.ok(R.PORTAL_MODES.storeman.pages.includes('stockTake'));
  assert.ok(R.PORTAL_MODES.warehouse_manager.pages.includes('stockTake'));
  assert.match(read('firestore.rules'), /match \/stsb_stock_takes\/\{id\}/);
});
