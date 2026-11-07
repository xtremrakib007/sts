const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The report calculations run in the ERP portal; load the exact block from
// the page so the tests exercise the shipped code.
const html = fs.readFileSync(path.join(__dirname, '..', 'public/portal/index.html'), 'utf8');
const src = html.slice(html.indexOf('// <reports-core>'), html.indexOf('// </reports-core>'));
const R = new Function(src + '; return ReportsCore;')();

const orders = [
  {orderId: 'A', date: '2026-10-01', status: 'delivered', total: 90, deliveredAt: '2026-10-02', deliveryDate: '2026-10-02', repId: 'r1', repName: 'Rep 1',
    customer: 'Shop X', outletId: 'o1', outletRoute: 'R1', payTerms: 'COD',
    items: [{name: 'Tea', sku: 'T1', qty: 10, price: 10, total: 100}]},
  {orderId: 'B', date: '2026-10-03', status: 'delivered', total: 50, deliveredTotal: 25, partial: true, deliveryStatus: 'partially_delivered',
    deliveredAt: '2026-10-06', deliveryDate: '2026-10-05', repId: 'r2', repName: 'Rep 2', customer: 'Shop Y', outletId: 'o2', payTerms: 'Credit',
    items: [{name: 'Sugar', sku: 'S1', qty: 10, price: 5, total: 50}], deliveredItems: [{qty: 5}]},
  {orderId: 'C', date: '2026-10-04', status: 'processing', total: 40, deliveryDate: '2026-10-05', repId: 'r1', customer: 'Shop X', outletId: 'o1', items: []},
  {orderId: 'D', date: '2026-10-04', status: 'cancelled', total: 999, repId: 'r1', customer: 'Shop X', outletId: 'o1', items: []},
  {orderId: 'E', date: '2026-09-01', status: 'delivered', total: 70, deliveredAt: '2026-09-02', customer: 'Shop X', outletId: 'o1', items: []},
];
const creditNotes = [{orderId: 'A', amount: 9, createdAt: '2026-10-10T01:00:00Z', customer: 'Shop X', outletId: 'o1', reason: 'Expired',
  lines: [{name: 'Tea', sku: 'T1', qty: 1, amount: 9}]}];
const ledger = [
  {type: 'sale', ref: 'A', sku: 'T1', name: 'Tea', value: -60, invId: 'tea', at: '2026-10-02'},
  {type: 'sale', ref: 'B', sku: 'S1', name: 'Sugar', value: -10, invId: 'sugar', at: '2026-10-06'},
  {type: 'receipt', invId: 'tea', qty: 50, value: 100, at: '2026-10-01'},
];

test('sales totals: ordered, delivered (partial at delivered value), returns, net and margin', () => {
  const {totals} = R.sales({orders, creditNotes, ledger, from: '2026-10-01', to: '2026-10-31', groupBy: 'salesman'});
  assert.deepEqual(
      [totals.orders, totals.ordered, totals.delivered, totals.returns, totals.net, totals.cogs, totals.margin],
      [3, 180, 115, 9, 106, 70, 36], 'cancelled and out-of-range orders excluded');
  assert.equal(totals.marginPct, 34);
});

test('sales by salesman and by product, with order discounts shared across lines', () => {
  const bySm = R.sales({orders, creditNotes, ledger, from: '2026-10-01', to: '2026-10-31', groupBy: 'salesman'}).rows;
  const r1 = bySm.find((r) => r.key === 'r1');
  assert.deepEqual([r1.orders, r1.delivered, r1.returns, r1.net, r1.cogs], [2, 90, 9, 81, 60]);
  const byProd = R.sales({orders, creditNotes, ledger, from: '2026-10-01', to: '2026-10-31', groupBy: 'product'}).rows;
  const tea = byProd.find((r) => r.key === 't1');
  assert.deepEqual([tea.qty, tea.ordered, tea.delivered, tea.returns, tea.cogs], [10, 90, 90, 9, 60], '10% order discount applied');
  const sugar = byProd.find((r) => r.key === 's1');
  assert.deepEqual([sugar.qty, sugar.delivered], [5, 25], 'partial delivery counts delivered qty');
});

test('sales by day puts returns on the credit-note day', () => {
  const rows = R.sales({orders, creditNotes, ledger, from: '2026-10-01', to: '2026-10-31', groupBy: 'day'}).rows;
  assert.deepEqual(rows.map((r) => r.key), ['2026-10-01', '2026-10-03', '2026-10-04', '2026-10-10']);
  assert.equal(rows.find((r) => r.key === '2026-10-10').returns, 9);
});

test('delivery performance: on time, fill rate, lead time, overdue only when scheduled', () => {
  const f = R.fulfilment({orders: [...orders, {orderId: 'F', date: '2026-10-04', status: 'pending', items: []}],
    from: '2026-10-01', to: '2026-10-31', today: '2026-10-08'});
  assert.deepEqual([f.full, f.partial, f.cancelled, f.open, f.unscheduled], [1, 1, 1, 2, 1]);
  assert.equal(f.onTimePct, 50, 'B delivered a day late');
  assert.equal(f.fillRatePct, 82.1, '115 of 140');
  assert.equal(f.avgLeadDays, 2);
  assert.deepEqual(f.overdue.map((o) => [o.orderId, o.daysLate]), [['C', 3]]);
});

test('receivables ageing applies payments and credit notes to the oldest debts', () => {
  const a = R.ageing({orders, creditNotes,
    collections: [{customer: 'Shop X', amount: 100, date: '2026-10-05'}, {outletId: 'o1', amount: 50, status: 'rejected', date: '2026-10-05'}],
    asOf: '2026-11-15'});
  const x = a.rows.find((r) => r.key === 'o1');
  // Shop X owes 70 (Sep) + 90 (Oct); paid 100 + credit 9 → 51 left, all from the October order.
  assert.deepEqual([x.current, x.d31, x.d61, x.d90, x.total, x.oldestDays], [0, 51, 0, 0, 51, 44]);
  const y = a.rows.find((r) => r.key === 'o2');
  assert.equal(y.total, 25, 'partial delivery owes its delivered value');
  assert.equal(a.totals.total, 76);
});

test('ageing shows overpayment as unapplied credit', () => {
  const a = R.ageing({orders: [orders[4]], creditNotes: [], collections: [{outletId: 'o1', amount: 100, date: '2026-09-05'}], asOf: '2026-10-01'});
  assert.deepEqual([a.rows[0].unapplied, a.rows[0].total], [30, -30]);
});

test('collections vs cash expected from COD deliveries, by salesman and method', () => {
  const c = R.collections({orders, from: '2026-10-01', to: '2026-10-31', collections: [
    {repId: 'r1', amount: 60, method: 'cash', status: 'accepted', date: '2026-10-03'},
    {repId: 'r1', amount: 20, method: 'bank', date: '2026-10-04'},
    {repId: 'r1', amount: 5, method: 'cash', status: 'rejected', date: '2026-10-04'}]});
  const r1 = c.rows.find((r) => r.key === 'r1');
  assert.deepEqual([r1.expected, r1.accepted, r1.pending, r1.rejected, r1.variance], [90, 60, 20, 5, -10]);
  assert.deepEqual(c.byMethod, {cash: 60, bank: 20});
  assert.equal(c.rows.find((r) => r.key === 'r2'), undefined, 'credit-terms orders are not expected cash');
});

test('inventory: valuation by category, movements, reorder and slow movers', () => {
  const v = R.inventory({from: '2026-10-01', to: '2026-10-31', ledger, items: [
    {id: 'tea', name: 'Tea', category: 'Drinks', qty: 40, avgCost: 6, minStock: 50},
    {id: 'coffee', name: 'Coffee', category: 'Drinks', qty: 10, costPrice: 3},
    {id: 'sugar', name: 'Sugar', category: 'Food', qty: 0, avgCost: 2}]});
  assert.deepEqual(v.byCategory[0], {category: 'Drinks', items: 2, qty: 50, value: 270});
  assert.deepEqual(v.low.map((x) => x.id), ['tea']);
  assert.deepEqual(v.slow.map((x) => x.id), ['coffee']);
  assert.equal(v.moves.find((m) => m.type === 'sale').value, -70);
});

test('returns report and return rate', () => {
  const r = R.returnsReport({creditNotes, orders, from: '2026-10-01', to: '2026-10-31'});
  assert.deepEqual([r.total, r.count, r.ratePct], [9, 1, 7.8]);
  assert.equal(r.byProduct[0].qty, 1);
  assert.equal(r.byReason[0].label, 'Expired');
});

test('portal exposes functions used by inline handlers (module script)', () => {
  assert.match(html, /Object\.assign\(window, \{ prepModal, myOrders, deliveryPlanner, deliveryReport, reports, _pickRender, einvoiceRequests, staffAdvances \}\)/);
  assert.match(html, /--chart-1:#00b07a/);
  assert.match(html, /--chart-1:#008f62/);
});

test('product-wise report: qty, value, returns, average price, customers, stock and one-product breakdown', () => {
  const items = [{ name: 'Tea', sku: 'T1', qty: 40, reservedQty: 5 }];
  const more = [...orders, {orderId: 'F', date: '2026-10-05', status: 'delivered', total: 40, deliveredAt: '2026-10-06', repId: 'r2', repName: 'Rep 2',
    customer: 'Shop Y', outletId: 'o2', items: [{name: 'Tea', sku: 'T1', qty: 4, price: 10, total: 40}]}];
  const p = R.productReport({orders: more, creditNotes, ledger, items, from: '2026-10-01', to: '2026-10-31'});
  const tea = p.rows.find((r) => r.key === 't1');
  assert.deepEqual([tea.lines, tea.customers, tea.salesmen, tea.qtyOrdered, tea.qtyDelivered, tea.returnQty, tea.ordered, tea.delivered, tea.returns, tea.net, tea.cogs, tea.onHand, tea.lastSold],
      [2, 2, 2, 14, 14, 1, 130, 130, 9, 121, 60, 35, '2026-10-05']);
  assert.equal(tea.avgPrice, 9.29, 'order discount shared into the unit price');
  const sugar = p.rows.find((r) => r.key === 's1');
  assert.deepEqual([sugar.qtyOrdered, sugar.qtyDelivered, sugar.delivered, sugar.onHand], [10, 5, 25, null]);
  assert.equal(p.totals.products, 2);
  assert.equal(p.detail, undefined);
  const d = R.productReport({orders: more, creditNotes, ledger, items, from: '2026-10-01', to: '2026-10-31', product: 't1'}).detail;
  assert.deepEqual(d.byCustomer.map((x) => [x.label, x.qty, x.value]), [['Shop X', 10, 90], ['Shop Y', 4, 40]]);
  assert.deepEqual(d.bySalesman.map((x) => x.label), ['Rep 1', 'Rep 2']);
  assert.deepEqual(d.byDay.map((x) => x.key), ['2026-10-01', '2026-10-05']);
  assert.match(html, /\['products', '🛍️ Products'\]/, 'Products tab in Reports');
});

test('customer statement: brought forward, running balance, ageing at the end', () => {
  const data = {
    orders: [
      { orderId: 'O1', invoiceNo: 'INV-1', customer: 'Kedai A', outletId: 'kA', status: 'delivered', total: 100, deliveredAt: '2026-08-10' },
      { orderId: 'O2', invoiceNo: 'INV-2', customer: 'Kedai A', outletId: 'kA', status: 'delivered', total: 300, deliveredTotal: 250, deliveredAt: '2026-10-05', repName: 'Ali' },
      { orderId: 'O3', customer: 'Kedai A', outletId: 'kA', status: 'cancelled', total: 999, deliveredAt: '2026-10-06' },
      { orderId: 'O4', customer: 'Kedai A', outletId: 'kA', status: 'processing', total: 80, date: '2026-10-20' },   // not delivered: not billed yet
      { orderId: 'O5', customer: 'Kedai B', outletId: 'kB', status: 'delivered', total: 70, deliveredAt: '2026-10-07' },
    ],
    collections: [
      { collectionId: 'C1', outletId: 'kA', amount: 60, date: '2026-09-01', method: 'cash' },
      { collectionId: 'C2', outletId: 'kA', amount: 100, date: '2026-10-15', method: 'bank', orderRef: 'O2' },
      { collectionId: 'C3', outletId: 'kA', amount: 500, date: '2026-10-16', status: 'rejected' },
      { collectionId: 'C4', outletId: 'kB', amount: 70, date: '2026-10-08' },
    ],
    creditNotes: [{ number: 'CN-1', outletId: 'kA', amount: 20, orderId: 'O2', reason: 'damaged', createdAt: '2026-10-10T03:00:00Z' }],
  };
  const s = R.statement({ ...data, key: 'kA', from: '2026-10-01', to: '2026-10-31' });
  assert.equal(s.customer, 'Kedai A');
  assert.equal(s.opening, 40, '100 billed − 60 paid before the period');
  assert.deepEqual(s.lines.map((l) => [l.day, l.type, l.ref, l.debit, l.credit, l.balance]), [
    ['2026-10-05', 'invoice', 'INV-2', 250, 0, 290],
    ['2026-10-10', 'credit_note', 'CN-1', 0, 20, 270],
    ['2026-10-15', 'payment', 'C2', 0, 100, 170],
  ]);
  assert.equal(s.lines[0].detail, 'Order O2');
  assert.equal(s.lines[2].detail, 'Payment · bank · for O2');
  assert.deepEqual([s.billed, s.paid, s.closing], [250, 120, 170]);
  assert.deepEqual([s.ageing.current, s.ageing.d31, s.ageing.total], [170, 0, 170], 'oldest bill paid first');
  // a quiet period still shows what is carried forward
  const q = R.statement({ ...data, key: 'kA', from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual([q.opening, q.lines.length, q.closing], [170, 0, 170]);
  assert.deepEqual(R.customers({ orders: data.orders }).map((c) => c.key), ['kA', 'kB']);
});

test('Receivables tab offers a printable customer statement', () => {
  assert.match(html, /\$\{_statementPicker\(data, st\)\}/);
  assert.match(html, /window\.printStatement = async function\(key, from, to\)/);
  assert.match(html, /<h2>Statement of Account<\/h2>/);
});
