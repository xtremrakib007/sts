// Batch numbers and expiry (js/batches.js): which lots are on the shelf,
// first-expiry-first-out picking across orders, recall, and how the ERP,
// the goods-received note and the rules use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../js/batches.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const lots = [
  { invId: 'i1', batchNo: 'A', expiryDate: '2027-01-10', qty: 10, receivedAt: '2026-11-01' },
  { invId: 'i1', batchNo: 'B', expiryDate: '2026-12-20', qty: 10, receivedAt: '2026-12-01' },
  { invId: 'i1', batchNo: 'C', expiryDate: '', qty: 10, receivedAt: '2026-12-10' },
];

test('on the shelf: what left is counted from the oldest receipts; earliest expiry first', () => {
  const s = B.onShelf(lots, 15);
  assert.deepEqual(s.map((l) => [l.batchNo, l.qty]), [['B', 5], ['C', 10]]);
  const all = B.onShelf(lots, 35);
  assert.deepEqual(all.map((l) => [l.batchNo, l.qty, !!l.untracked]), [['B', 10, false], ['A', 10, false], ['C', 10, false], ['', 5, true]]);
  assert.deepEqual(B.onShelf(lots, 0), []);
});

test('take: FEFO, and what is short', () => {
  const s = B.onShelf(lots, 30);
  const r = B.take(s, 14);
  assert.deepEqual(r.picks.map((p) => [p.batchNo, p.qty]), [['B', 10], ['A', 4]]);
  assert.equal(r.short, 0);
  assert.equal(B.take(s, 100).short, 84);
});

test('plan: two orders never get the same cartons; packed orders keep theirs; stock out with drivers goes first', () => {
  const inv = [{ id: 'i1', name: 'Fish balls', sku: 'FB1', qty: 30 }];
  const orders = [
    { _id: 'o1', items: [{ name: 'Fish balls', qty: 8 }] },
    { _id: 'o2', items: [{ sku: 'fb1', name: 'x', qty: 8 }, { name: 'Unknown', qty: 2 }] },
  ];
  const p = B.plan(orders, inv, lots);
  assert.deepEqual(p.o1[0].picks.map((x) => [x.batchNo, x.qty]), [['B', 8]]);
  assert.deepEqual(p.o2[0].picks.map((x) => [x.batchNo, x.qty]), [['B', 2], ['A', 6]]);
  assert.equal(p.o2[1].invId, '');
  const packed = [{ _id: 'o0', pickStatus: 'packed', pickBatches: [{ i: 0, invId: 'i1', picks: [{ batchNo: 'B', expiryDate: '2026-12-20', qty: 10 }] }] }, orders[0]];
  assert.deepEqual(B.plan(packed, inv, lots).o1[0].picks.map((x) => x.batchNo), ['A']);
  const away = [{ ...inv[0], reservations: { o9: 10, o1: 8 } }];
  assert.deepEqual(B.plan([orders[0]], away, lots).o1[0].picks.map((x) => x.batchNo), ['A'], 'o9 is out with a driver');
});

test('expiry status, labels and recall', () => {
  assert.equal(B.status('2026-12-01', '2026-12-16'), 'expired');
  assert.equal(B.status('2027-01-10', '2026-12-16'), 'soon');
  assert.equal(B.status('2027-06-01', '2026-12-16'), 'ok');
  assert.equal(B.status('', '2026-12-16'), '');
  assert.equal(B.label({ batchNo: 'B1', expiryDate: '2027-01-01' }), 'Batch B1 · exp 2027-01-01');
  assert.equal(B.label({ untracked: true }), 'No batch recorded');
  const pb = [{ i: 0, invId: 'i1', picks: [{ batchNo: 'Ab1', expiryDate: '2027-01-01', qty: 3 }, { batchNo: '', expiryDate: '2027-02-01', qty: 2 }] }];
  assert.deepEqual(B.searchKeys(pb), ['ab1', 'exp:i1:2027-02-01']);
  const orders = [{ _id: 'x', orderId: 'ORD-1', customer: 'Kedai A', items: [{ name: 'Fish balls' }], pickBatches: pb }];
  assert.deepEqual(B.recallRows(orders, 'AB1').map((r) => [r.customer, r.item, r.qty]), [['Kedai A', 'Fish balls', 3]]);
  assert.equal(B.recallRows(orders, '', 'i1', '2027-02-01')[0].qty, 2);
  assert.equal(B.validate({ invId: 'i1', qty: 1 }), 'Enter a batch number or an expiry date');
  assert.equal(B.validate({ invId: 'i1', qty: 1, batchNo: 'X' }), '');
});

test('the ERP: goods-received note, picking, recall and rules', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /class="finp grn-batch"/);
  assert.match(portal, /addDoc\(collection\(_db, C\('batches'\)\)/);
  assert.match(portal, /patch\.pickBatches = lines; patch\.batchNos = window\.Batches\.searchKeys\(lines\)/);
  assert.match(portal, /where\('batchNos', 'array-contains', k\)/);
  assert.match(portal, /<script defer src="\/vendor\/batches\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/batches\.js': 'vendor\/batches\.js'/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_batches\/\{batchId\}/);
  assert.match(rules, /'pickNote', 'pickBatches', 'batchNos', 'updatedAt'/);
});
