const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../js/supplier-prices.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const po = (supplier, grns, extra = {}) => ({ id: supplier + grns[0].at, supplier, status: 'received', grns, ...extra });
const grn = (at, lines) => ({ at, lines });
const L = (invId, unitCost, qty = 10, name = invId.toUpperCase()) => ({ invId, name, unitCost, qty });
const orders = [
  po('Ayam Co', [grn('2026-09-01T02:00:00Z', [L('chk', 10), L('egg', 0.4, 300)])]),
  po('Ayam Co', [grn('2026-11-01T02:00:00Z', [L('chk', 11.5, 30)])]),
  po('Farm Fresh', [grn('2026-10-15T02:00:00Z', [L('chk', 10.8, 20)])]),
  po('Farm Fresh', [grn('2026-12-01T02:00:00Z', [L('chk', 11), L('x', 0), L('', 5)])]),
  po('Gone', [grn('2026-12-01T02:00:00Z', [L('chk', 1)])], { status: 'cancelled' }),
];

test('received lines with a cost, oldest first; cancelled orders and empty lines left out', () => {
  const p = S.purchases(orders);
  assert.equal(p.length, 5);
  assert.deepEqual(p.map((x) => x.day), ['2026-09-01', '2026-09-01', '2026-10-15', '2026-11-01', '2026-12-01']);
});

test('per item: each supplier\'s last, low, high and average; cheapest on the last price first', () => {
  const [chk] = S.compare(S.purchases(orders)).filter((x) => x.invId === 'chk');
  assert.equal(chk.best, 'Farm Fresh');
  assert.equal(chk.bestPrice, 11);
  const ayam = chk.suppliers.find((s) => s.supplier === 'Ayam Co');
  assert.deepEqual([ayam.last, ayam.min, ayam.max, ayam.avg, ayam.count, ayam.changePct], [11.5, 10, 11.5, 11.13, 2, 15]);
  assert.equal(chk.spreadPct, 4.55);
});

test('price rises: dearer than the last from the same supplier by more than the percentage', () => {
  const p = S.purchases(orders);
  const r = S.rises(p, { pct: 5 });
  assert.equal(r.length, 1, 'Farm Fresh 10.8 → 11 is under 5%');
  assert.deepEqual([r[0].supplier, r[0].before, r[0].unitCost, r[0].risePct], ['Ayam Co', 10, 11.5, 15]);
  assert.equal(S.rises(p, { pct: 1 }).length, 2);
  assert.equal(S.rises(p, { pct: 5, since: '2026-11-02' }).length, 0);
});

test('a new receipt is checked against that supplier\'s last price', () => {
  const p = S.purchases(orders);
  const r = S.checkReceipt(p, 'ayam co', [L('chk', 12.5), L('egg', 0.41), L('new', 99)]);
  assert.deepEqual(r.map((x) => [x.invId, x.before, x.risePct]), [['chk', 11.5, 8.7]]);
});

test('wiring: ERP page, receipt warning, vendor file, finance can read HQ orders', () => {
  const erp = read('public/portal/index.html');
  assert.match(erp, /window\.supplierPricesPage = async function/);
  assert.match(erp, /SP\.checkReceipt\(/);
  assert.match(erp, /<script defer src="\/vendor\/supplier-prices\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/supplier-prices\.js': 'vendor\/supplier-prices\.js'/);
  assert.match(read('firestore.rules'), /match \/stsb_hq_orders\/\{orderId\} \{[\s\S]*?allow read: if isStsbFinance\(\);/);
  assert.match(read('js/roles.js'), /'hqOrders', 'supplierPrices'/);
});
