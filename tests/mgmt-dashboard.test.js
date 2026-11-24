// Business overview figures (js/mgmt-dashboard.js), worked by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/mgmt-dashboard.js');

test('periods: today, week from Monday, this and last month, the period before', () => {
  assert.deepEqual(M.period('week', '2026-11-26'), { from: '2026-11-23', to: '2026-11-26' }); // Thursday
  assert.deepEqual(M.period('month', '2026-11-26'), { from: '2026-11-01', to: '2026-11-26' });
  assert.deepEqual(M.period('prevMonth', '2026-03-10'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(M.previous({ from: '2026-11-24', to: '2026-11-24' }), { from: '2026-11-23', to: '2026-11-23' });
  assert.deepEqual(M.previous({ from: '2026-11-01', to: '2026-11-10' }), { from: '2026-10-22', to: '2026-10-31' });
});

const data = {
  inventory: [
    { id: 'i1', v: { sku: 'MILO', name: 'Milo 1kg', category: 'Drinks', qty: 10, avgCost: 15, minStock: 12 } },
    { id: 'i2', v: { sku: 'RICE', name: 'Rice 10kg', category: 'Grocery', qty: 4, costPrice: 30, minStock: 0 } },
  ],
  outlets: { o1: { zoneId: 'z1' }, o2: { zoneId: 'z2' } },
  invoices: [
    { id: 'A', v: { date: '2026-11-24', dueDate: '2026-11-24', status: 'issued', repId: 'r1', repName: 'Ali', outletId: 'o1', customer: 'Kedai A', total: 90, discount: 10,
      items: [{ sku: 'MILO', name: 'Milo 1kg', qty: 4, price: 20, total: 80 }, { name: 'Rice 10kg', qty: 1, price: 20, total: 20 }] } },
    { id: 'B', v: { date: '2026-11-24', dueDate: '2026-12-24', status: 'paid', paidAmount: 50, balance: 0, repId: 'r2', repName: 'Bala', outletId: 'o2', customer: 'Kedai B', total: 50,
      items: [{ sku: 'MILO', qty: 2, price: 25, total: 50 }] } },
    { id: 'C', v: { date: '2026-11-23', status: 'issued', repId: 'r1', outletId: 'o1', customer: 'Kedai A', total: 40, items: [{ sku: 'RICE', qty: 1, price: 40, total: 40 }] } },
    { id: 'V', v: { date: '2026-11-24', status: 'void', total: 999, items: [] } },
  ],
  collections: [
    { id: 'c1', v: { date: '2026-11-24', status: 'accepted', amount: 50, repId: 'r2', outletId: 'o2' } },
    { id: 'c2', v: { date: '2026-11-24', status: 'pending_erp', amount: 70, repId: 'r1' } },
  ],
  creditNotes: [{ id: 'n1', day: '2026-11-24', v: { amount: 5, outletId: 'o1', repId: 'r1' } }],
  orders: [
    { id: 'o1', day: '2026-11-24', v: { status: 'pending', repId: 'r1', outletId: 'o1' } },
    { id: 'o2', day: '2026-11-24', v: { status: 'processing', repId: 'r2', outletId: 'o2' } },
    { id: 'o3', day: '2026-11-20', v: { status: 'delivered', repId: 'r1', outletId: 'o1' } },
  ],
};

test('today: sales, discount, credit notes, profit, collections, owed', () => {
  const s = M.summarize(data, { from: '2026-11-24', to: '2026-11-24', today: '2026-11-24' });
  // A: lines 80 + 20 = 100, invoice total 90 after a 10 discount; B: 50. Void ignored.
  assert.deepEqual([s.sales.gross, s.sales.invoices, s.sales.discount, s.sales.creditNotes, s.sales.net, s.sales.count], [150, 140, 10, 5, 135, 2]);
  assert.equal(s.sales.prevNet, 40, 'yesterday: C');
  assert.equal(s.sales.growth, 237.5);
  // cost: Milo 4×15 + rice 1×30 + Milo 2×15 = 120; profit 140 − 120
  assert.deepEqual([s.profit.cost, s.profit.gross, s.profit.costCoverage], [120, 20, 100]);
  assert.equal(s.collected, 50, 'accepted only');
  assert.deepEqual([s.receivable, s.overdue], [130, 40], 'A 90 not yet due today; C 40 overdue; B paid');
  assert.deepEqual(s.orders, { inPeriod: 2, pending: 1, pendingDeliveries: 1 });
  assert.equal(s.stock.value, 270, '10×15 + 4×30');
  assert.deepEqual(s.stock.low.map((x) => x.name), ['Milo 1kg']);
  assert.deepEqual(s.top.reps.map((r) => [r.name, r.net, r.collected]), [['Ali', 90, 0], ['Bala', 50, 50]]);
  assert.deepEqual(s.top.products[0], { key: 'MILO', name: 'Milo 1kg', qty: 6, amount: 130 });
  assert.deepEqual(s.top.customers.map((c) => c.name), ['Kedai A', 'Kedai B']);
});

test('filters: rep, outlet, zone, category', () => {
  const f = { from: '2026-11-24', to: '2026-11-24', today: '2026-11-24' };
  assert.equal(M.summarize(data, { ...f, rep: 'r2' }).sales.net, 50);
  assert.equal(M.summarize(data, { ...f, zone: 'z1' }).sales.net, 85, 'A 90 − credit 5');
  assert.equal(M.summarize(data, { ...f, outlet: 'o2' }).collected, 50);
  const drinks = M.summarize(data, { ...f, category: 'Drinks' });
  assert.deepEqual([drinks.sales.invoices, drinks.sales.net, drinks.stock.value, drinks.profit.cost], [130, 130, 150, 90], 'Milo lines only');
});

test('month to date vs the same days last month', () => {
  const d = { invoices: [
    { id: 1, v: { date: '2026-11-03', status: 'issued', total: 100, items: [] } },
    { id: 2, v: { date: '2026-10-02', status: 'issued', total: 50, items: [] } },
    { id: 3, v: { date: '2026-10-20', status: 'issued', total: 70, items: [] } },
  ] };
  const s = M.summarize(d, { from: '2026-11-01', to: '2026-11-05', today: '2026-11-05' });
  assert.deepEqual(s.month, { now: 100, lastSameDays: 50, lastFull: 120, growth: 100 });
});
