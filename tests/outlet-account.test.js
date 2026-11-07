const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../js/outlet-account.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const today = '2026-11-08';
const orders = [
  { id: 'O1', date: '2026-07-01', total: 100, status: 'Delivered' },               // 130 days
  { id: 'O2', date: '2026-09-20', total: 200, deliveredTotal: 180, returnedTotal: 30, status: 'Delivered' }, // 150, 49 days
  { id: 'O3', date: '2026-11-01', total: 300, status: 'Confirmed', items: [{ pid: 'a', name: 'Rice', qty: 2 }] }, // 7 days
  { id: 'OX', date: '2026-11-05', total: 999, status: 'Cancelled', items: [{ pid: 'a' }] },
];

test('dues: payments clear the oldest bills first; the rest is aged', () => {
  const d = A.outletDues({ orders, collections: [{ amount: 120, date: '2026-10-01' }, { amount: 30, date: '2026-10-20', mode: 'cash' }], outlet: {}, today });
  assert.equal(d.due, 400);                 // 100 + 150 + 300 − 150
  assert.equal(d.oldestUnpaid, '2026-09-20', 'O1 is paid; O2 is partly paid');
  assert.equal(d.unpaidDays, 49);
  assert.deepEqual({ ...d.buckets }, { d0_30: 300, d31_60: 100, d61_90: 0, d90: 0 });
  assert.equal(d.unpaidBills, 2);
  assert.deepEqual({ ...d.lastPayment }, { date: '2026-10-20', amount: 30, mode: 'cash' });
  assert.equal(d.available, null, 'not a credit outlet');
});

test('dues: opening balance counts first; credit limit left; nothing owed', () => {
  const outlet = { balanceStatus: 'approved', openingBalance: 50, createdAt: '2026-01-10T00:00:00Z', paymentType: 'credit', creditLimit: 500 };
  const d = A.outletDues({ orders, collections: [], outlet, today });
  assert.equal(d.due, 600);
  assert.equal(d.oldestUnpaid, '2026-01-10');
  assert.equal(d.buckets.d90, 150, 'opening 50 + O1 100');
  assert.equal(d.available, 0);
  assert.equal(A.outletDues({ orders, collections: [], outlet: { ...outlet, balanceStatus: 'pending' }, today }).due, 550, 'opening only once approved');
  const none = A.outletDues({ orders, collections: [{ amount: 700 }], outlet: { paymentType: 'credit', creditLimit: 500 }, today });
  assert.deepEqual([none.due, none.unpaidDays, none.oldestUnpaid, none.available], [0, null, '', 500]);
});

test('last order: newest non-cancelled order with products', () => {
  assert.equal(A.lastOrder(orders).id, 'O3');
  assert.equal(A.lastOrder([{ id: 'X', date: '2026-11-01', items: [] }]), null);
  const same = [{ id: 'early', date: '2026-11-02', items: [1], createdAt: '2026-11-02T01:00:00Z' }, { id: 'late', date: '2026-11-02', items: [1], createdAt: '2026-11-02T05:00:00Z' }];
  assert.equal(A.lastOrder(same).id, 'late');
});

test('repeat: same quantities at today\'s products; out of stock becomes a request; gone products listed', () => {
  const products = { rice: { id: 'rice', name: 'Rice', price: 20 }, oil: { id: 'oil', name: 'Oil', ctnSize: 12 },
    soap: { id: 'soap', name: 'Soap', ctnSize: 24, out: true }, salt: { id: 'salt', name: 'Salt', ctnSize: 10 } };
  const last = { items: [
    { pid: 'rice', name: 'Rice', qty: 3, pcsQty: 3, ctnQty: 0, discount: { type: 'percent', value: 10, amount: 6 } },
    { pid: 'oil', name: 'Oil', ctnQty: 2, pcsQty: 5, ctnSize: 12, qty: 29 },
    { pid: 'soap', name: 'Soap', ctnQty: 1, pcsQty: 0, ctnSize: 24, qty: 24 },
    { pid: 'salt', name: 'Salt', ctnQty: 1, pcsQty: 0, ctnSize: 6, qty: 6 },   // carton size changed since
    { pid: 'gold', name: 'Gold bar', qty: 1 },
  ] };
  const plan = A.repeatPlan(last, (id) => products[id], (p) => !!p.out);
  assert.deepEqual(plan.add.map((x) => [x.product.id, x.ctnQty, x.pcsQty]), [['rice', 0, 3], ['oil', 2, 5], ['salt', 0, 6]]);
  assert.deepEqual(plan.request.map((x) => [x.product.id, x.ctnQty, x.pcsQty]), [['soap', 1, 0]]);
  assert.deepEqual(plan.gone, ['Gold bar']);
  assert.ok(plan.add.every((x) => !('discount' in x)), 'discounts are not copied');
});

test('New Order screen: account panel, banner and Repeat are wired in', () => {
  const html = read('index.html');
  assert.match(html, /<select id="ordOutlet" class="finp"\s+style="[^"]*" onchange="ocOutletChanged\(\)">/);
  assert.match(html, /<div id="ocOutletInfo"><\/div>/);
  assert.match(html, /<div id="ocOutletBanner"><\/div>/);
  assert.ok(html.indexOf('js/outlet-account.js') < html.indexOf('js/orders.js'));
  assert.match(read('build.js'), /'js\/outlet-account\.js',\s*'js\/orders\.js'/);
  const js = read('js/orders.js');
  assert.match(js, /async function ocRepeatLastOrder\(\)/);
  assert.match(js, /plan\.add\.forEach\(x => _ocSetItem\(x\.product, x\.ctnQty, x\.pcsQty, null\)\)/);
});
