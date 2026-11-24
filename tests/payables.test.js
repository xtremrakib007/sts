const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/payables.js');

test('bill state: unpaid, partial (payments and returns), paid, void', () => {
  assert.deepEqual(P.billState({ total: 1000 }, 0, 0), { paidAmount: 0, returnedAmount: 0, balance: 1000, status: 'unpaid' });
  assert.deepEqual(P.billState({ total: 1000 }, 400, 100), { paidAmount: 400, returnedAmount: 100, balance: 500, status: 'partial' });
  assert.equal(P.billState({ total: 1000 }, 900, 100).status, 'paid');
  assert.equal(P.billState({ total: 1000, status: 'void' }, 0, 0).status, 'void');
});

test('paying a supplier: oldest due first, extra kept as an advance', () => {
  const bills = [
    { id: 'b2', billNo: 'S-2', dueDate: '2026-12-01', balance: 300 },
    { id: 'b1', billNo: 'S-1', dueDate: '2026-11-01', balance: 200 },
    { id: 'b3', billNo: 'S-3', dueDate: '2026-10-01', balance: 0 },
    { id: 'bv', billNo: 'S-V', dueDate: '2026-09-01', balance: 50, status: 'void' },
  ];
  assert.deepEqual(P.allocate(350, bills), { allocations: [{ billId: 'b1', billNo: 'S-1', amount: 200 }, { billId: 'b2', billNo: 'S-2', amount: 150 }], unapplied: 0 });
  assert.equal(P.allocate(600, bills).unapplied, 100);
});

test('supplier balances and overdue', () => {
  const s = P.supplierBalances([
    { supplierId: 's1', supplierName: 'Nestle', total: 500, balance: 500, dueDate: '2026-11-01' },
    { supplierId: 's1', supplierName: 'Nestle', total: 300, balance: 100, dueDate: '2026-12-30' },
    { supplierId: 's2', supplierName: 'FFM', total: 90, balance: 0, dueDate: '2026-10-01' },
    { supplierId: 's2', supplierName: 'FFM', total: 70, status: 'void' },
  ], '2026-11-24');
  assert.deepEqual(s.s1, { name: 'Nestle', bills: 2, total: 800, outstanding: 600, overdue: 500 });
  assert.deepEqual(s.s2, { name: 'FFM', bills: 1, total: 90, outstanding: 0, overdue: 0 });
});

test('expiry watch from goods received; stock value by category', () => {
  const hq = [{ id: 'h1', v: { ref: 'PO-1', supplier: 'Nestle', grns: [{ at: '2026-11-01T00:00:00Z', lines: [
    { name: 'Milo', qty: 10, expiryDate: '2026-12-10' }, { name: 'Rice', qty: 5, expiryDate: '2027-06-01' }, { name: 'Milk', qty: 3, expiryDate: '2026-11-20' }, { name: 'Salt', qty: 1 }] }] } }];
  const w = P.expiryWatch(hq, '2026-11-24', 30);
  assert.deepEqual(w.map((x) => [x.name, x.expired]), [['Milk', true], ['Milo', false]]);
  const v = P.valuation([{ v: { category: 'Drinks', qty: 10, avgCost: 15 } }, { v: { category: 'Drinks', qty: -2, avgCost: 15 } }, { v: { category: 'Grocery', qty: 4, costPrice: 30 } }, { v: { qty: 5 } }]);
  assert.equal(v.total, 270);
  assert.equal(v.noCost, 1);
  assert.deepEqual(v.categories.map((c) => [c.name, c.value]), [['Drinks', 150], ['Grocery', 120], ['Other', 0]]);
});
