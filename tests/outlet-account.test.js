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

test('credit term: bills past the term hold a new order (overdue)', () => {
  const credit = (term, extra) => ({ paymentType: 'credit', creditLimit: 5000, creditTerm: term, ...extra });
  assert.equal(A.termDays(credit('30')), 30);
  assert.equal(A.termDays(credit('bill_to_bill')), 0);
  assert.equal(A.termDays(credit('custom', { creditCustomDays: 21 })), 21);
  assert.equal(A.termDays(credit('')), null, 'no term: nothing to enforce');
  assert.equal(A.termDays(credit('custom')), null);

  const bills = [{ id: 'a', date: '2026-10-01', total: 100 }, { id: 'b', date: '2026-11-20', total: 60 }, { id: 'c', date: '2026-12-10', total: 50 }];
  const day = '2026-12-17';
  // 30 days: a (77 days) is late; b (27 days) and c are not. A payment clears the oldest first.
  assert.deepEqual(A.overdue({ orders: bills, collections: [{ amount: 30 }], outlet: credit('30'), today: day }),
    { termDays: 30, overdueDays: 77, overdueAmount: 70, overdueBills: 1, oldest: '2026-10-01' });
  assert.equal(A.overdue({ orders: bills, collections: [{ amount: 100 }], outlet: credit('30'), today: day }), null, 'paid off the late bill');
  // Credit notes count as payments (the server passes them).
  assert.equal(A.overdue({ orders: bills, collections: [{ amount: 60 }], creditNotes: [{ amount: 40 }], outlet: credit('30'), today: day }), null);
  // Bill to Bill: everything but the newest unpaid bill is overdue.
  const b2b = A.overdue({ orders: bills, collections: [], outlet: credit('bill_to_bill'), today: day });
  assert.deepEqual(b2b, { termDays: 0, overdueDays: 77, overdueAmount: 160, overdueBills: 2, oldest: '2026-10-01' });
  assert.equal(A.overdue({ orders: bills.slice(2), collections: [], outlet: credit('bill_to_bill'), today: day }), null, 'one open bill is normal');
  // The order being checked does not count against itself; cancelled orders never count.
  assert.equal(A.overdue({ orders: [{ id: 'x', date: '2026-01-01', total: 9 }], collections: [], outlet: credit('7'), today: day, excludeOrderId: 'x' }), null);
  assert.equal(A.overdue({ orders: [{ id: 'x', date: '2026-01-01', total: 9, status: 'Cancelled' }], collections: [], outlet: credit('7'), today: day }), null);
  // Cash outlets and outlets with no term are never held for this.
  assert.equal(A.overdue({ orders: bills, collections: [], outlet: { paymentType: 'cash', creditTerm: '7' }, today: day }), null);
  assert.equal(A.overdue({ orders: bills, collections: [], outlet: credit(''), today: day }), null);
  // An approved opening balance is the oldest bill.
  const open = A.overdue({ orders: [], collections: [], outlet: credit('30', { balanceStatus: 'approved', openingBalance: 80, balanceApprovedAt: '2026-09-01' }), today: day });
  assert.equal(open.overdueAmount, 80);
  assert.equal(A.termLabel(0), 'Bill to Bill');
  assert.equal(A.termLabel(30), '30-day term');
});

test('credit term: the app and the server use the same rule', () => {
  assert.equal(read('functions/outlet-account.js'), read('js/outlet-account.js'), 'functions/outlet-account.js is an identical copy');
  const idx = read('functions/index.js');
  assert.match(idx, /const OA = require\('\.\/outlet-account'\)/);
  // _owing(): the outstanding amount and the bills past the term, for a new order and for the shop.
  assert.match(idx, /overdue: OA\.overdue\(\{ \.\.\.p, today: LOC\.dayStr\(new Date\(\)\) \}\)/);
  assert.match(idx, /const \{ outstanding, overdue \} = await _owing\(order\.outletId, outlet, order\.id\);/);
  assert.match(idx, /ctl\.creditCheck\(\{ outlet, outstanding, orderTotal: order\.total, overdue(?:, slipping)?(?:, broken)? \}\)/);
  const ord = read('js/orders.js');
  assert.match(ord, /const late=OutletAccount\.overdue\(\{orders,collections:cols,outlet,today:todayStr\(\)\}\);/);
  assert.match(ord, /overdue: OutletAccount\.overdue\(\{ orders, collections: colD\.map/, 'the order screen shows overdue bills');
});

test('a return counts once: its credit note does not clear a bill its order already lost', () => {
  const outlet = { paymentType: 'credit', creditTerm: '30' };
  // A RM 500 bill (RM 100 returned on it) is 60 days old; another RM 100 bill is 40 days old.
  const ords = [
    { id: 'ORD-1', date: '2026-09-09', total: 500, returnedTotal: 100, status: 'Delivered' },
    { id: 'ORD-2', date: '2026-09-29', total: 100, status: 'Delivered' },
  ];
  const cn = [{ number: 'CN-000001', orderId: 'ORD-1', amount: 100 }];
  const od = A.overdue({ orders: ords, collections: [], creditNotes: cn, outlet, today });
  assert.equal(od.overdueAmount, 500, '400 left on ORD-1 and all of ORD-2; the return is not taken off twice');
  assert.equal(od.overdueBills, 2);
  // ERP orders carry their number in orderId.
  const erpOrds = ords.map(({ id, ...o }) => ({ ...o, orderId: id }));
  assert.equal(A.overdue({ orders: erpOrds, collections: [], creditNotes: cn, outlet, today }).overdueAmount, 500);
  // A credit note whose order does not show the return (older records) still counts.
  const old = [{ ...ords[0], returnedTotal: 0 }, ords[1]];
  assert.equal(A.overdue({ orders: old, collections: [], creditNotes: cn, outlet, today }).overdueAmount, 500);
  assert.equal(A.unpaidBills({ orders: ords, collections: [], creditNotes: [{ amount: 50 }], outlet, today })
    .reduce((s, b) => s + b.left, 0), 450, 'a credit note with no order clears the oldest bill');
});
