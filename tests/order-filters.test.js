const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../js/order-filters.js');
const T = require('../js/invoice-template.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const orders = [
  { orderId: 'A', status: 'pending', repId: 'r1', repName: 'Ali', outletRoute: 'Ipoh North', date: '2026-11-05' },
  { orderId: 'B', status: 'processing', repId: 'r2', repName: 'Badrul', outletRoute: 'Menglembu', date: '2026-11-06',
    deliveryManId: 'd1', deliveryManName: 'Dan', deliveryDate: '2026-11-08', deliveryStatus: 'assigned' },
  { orderId: 'C', status: 'dispatched', repId: 'r1', repName: 'Ali', outletRoute: 'Ipoh North', date: '2026-11-07',
    deliveryManId: 'd1', deliveryStatus: 'in_transit', deliveryDate: '2026-11-07' },
  { orderId: 'D', status: 'delivered', repId: 'r1', repName: 'Ali', outletRoute: 'Menglembu', date: '2026-11-01', deliveryManId: 'd1', deliveryStatus: 'delivered' },
  { orderId: 'E', status: 'cancelled', repId: 'r2', repName: 'Badrul', date: '2026-11-02', deliveryStatus: 'cancelled' },
  { orderId: 'F', status: 'pending', source: 'online_shop', outletRepId: 'r2', outletRepName: 'Badrul', createdAt: '2026-11-07T03:00:00Z' },
];
const ids = (r) => r.rows.map((o) => o.orderId).join('');

test('orders with a delivery man move to the Ready to go folder', () => {
  assert.deepEqual(orders.map(F.orderFolder), ['open', 'ready', 'ready', 'delivered', 'cancelled', 'open']);
  const r = F.filterOrders(orders, { folder: 'ready' });
  assert.equal(ids(r), 'BC');
  assert.deepEqual({ ...r.counts }, { open: 2, ready: 2, delivered: 1, cancelled: 1, all: 6 });
  assert.equal(ids(F.filterOrders(orders, { folder: 'open' })), 'AF');
  assert.equal(ids(F.filterOrders(orders, { folder: 'all' })), 'ABCDEF');
});

test('filter by salesman, route and date; folder counts follow the filters', () => {
  assert.equal(ids(F.filterOrders(orders, { rep: 'r1', folder: 'all' })), 'ACD');
  assert.equal(ids(F.filterOrders(orders, { rep: 'r2', folder: 'open' })), 'F', 'online order counts for the outlet\'s rep');
  assert.equal(ids(F.filterOrders(orders, { route: 'Menglembu', folder: 'all' })), 'BD');
  assert.equal(ids(F.filterOrders(orders, { route: '_none', folder: 'all' })), 'EF');
  assert.equal(ids(F.filterOrders(orders, { from: '2026-11-05', to: '2026-11-06', folder: 'all' })), 'AB');
  assert.equal(ids(F.filterOrders(orders, { dateBy: 'delivery', from: '2026-11-08', to: '2026-11-08', folder: 'all' })), 'B');
  assert.equal(ids(F.filterOrders(orders, { from: '2026-11-07', folder: 'all' })), 'CF', 'createdAt when there is no order date');
  const r = F.filterOrders(orders, { rep: 'r1', route: 'Ipoh North' });
  assert.deepEqual({ ...r.counts }, { open: 1, ready: 1, delivered: 0, cancelled: 0, all: 2 });
});

test('salesman and route dropdown options', () => {
  const o = F.filterOptions(orders);
  assert.deepEqual(o.reps.map((r) => r.id + ':' + r.name), ['r1:Ali', 'r2:Badrul']);
  assert.deepEqual([...o.routes], ['Ipoh North', 'Menglembu']);
});

test('ERP Sales Orders page uses the folders and filters', () => {
  const html = read('public/portal/index.html');
  assert.match(html, /<script defer src="\/vendor\/order-filters\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/order-filters\.js': 'vendor\/order-filters\.js'/);
  for (const id of ['soRep', 'soRoute', 'soFrom', 'soTo', 'soDateBy', 'soFolders']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /OF\.filterOrders\(list, f\)/);
});

test('thermal receipt for 58 mm and 80 mm printers', () => {
  const inv = { number: 'INV-1', date: '2026-11-07', customer: { name: 'Kedai <Ali>' }, salesBy: 'Ali',
    items: [{ name: 'Rice 5kg', qty: 2, price: 20 }, { name: 'Oil', ctnQty: 1, ctnSize: 12, pcsQty: 2, price: 5 }], total: 95, paid: 50 };
  const r58 = T.renderThermalReceipt(inv, 58);
  assert.match(r58, /@page\{size:58mm auto;margin:0\}/);
  assert.match(r58, /width:48mm/);
  assert.match(r58, /Kedai &lt;Ali&gt;/, 'escaped');
  assert.match(r58, /2 PCS x 20\.00/);
  assert.match(r58, /1 CTN x 60\.00/);
  assert.match(r58, /Discount<\/span><span[^>]*>-15\.00/);
  assert.match(r58, /TOTAL \(RM\)<\/span><span[^>]*>95\.00/);
  assert.match(r58, /Due<\/span><span[^>]*>45\.00/);
  assert.match(T.renderThermalReceipt(inv, 80), /@page\{size:80mm auto;margin:0\}[\s\S]*width:72mm/);
  assert.match(T.renderThermalReceipt(inv, 'x'), /size:58mm/, '58 mm by default');
});

test('ERP prints a receipt from orders and invoices', () => {
  const html = read('public/portal/index.html');
  assert.match(html, /window\.printInvoice = async function\(invoiceId, fmt\)/);
  assert.match(html, /window\.renderThermalReceipt\(_invoiceArgs\(v, c, outlet, einvQr, invoiceId\), _receiptMm\(\)\)/);
  assert.ok((html.match(/printReceipt\(/g) || []).length >= 3, 'order list, order view and invoice list');
  assert.match(html, /onchange="setReceiptMm\(this\.value\)"/);
});

test('a salesman\'s discount shows on its product row', () => {
  const items = [
    { name: 'Rice', price: 20, qty: 3, discount: { type: 'percent', value: 10, amount: 6 } },
    { name: 'Oil', price: 5, ctnQty: 1, ctnSize: 12, ctnPrice: 55, pcsQty: 2, qty: 14, discount: { type: 'fixed', value: 5, amount: 5 } },
    { name: 'Salt', price: 1, qty: 4 },
  ];
  const rows = T.invoiceRows(items, 'approved');
  assert.deepEqual(rows.map((r) => [r.desc, r.unit, r.total, r.net, r.disc ? r.disc.amount + r.disc.label : '']),
    [['Rice', 'PCS', 60, 54, '610%'], ['Oil', 'CTN', 55, 55, ''], ['Oil', 'PCS', 10, 5, '5'], ['Salt', 'PCS', 4, 4, '']],
    'carton + pcs line: the discount sits on its last row');
  const html = T.renderSalesInvoice({ number: 'ORD-1', items, total: 118, discountStatus: 'approved' });
  assert.match(html, />Discount<\/th>/);
  assert.match(html, /-6\.00<div style="font-size:6pt">10%<\/div>/);
  assert.match(html, />54\.00<\/td><\/tr>/, 'row total after discount');
  // waiting for approval: shown as requested, not taken off
  const pend = T.renderSalesInvoice({ items, total: 129, discountStatus: 'pending' });
  assert.match(pend, /-6\.00<div style="font-size:6pt">10% · requested<\/div><\/td><td[^>]*>60\.00/);
  // rejected or no discount: no column
  assert.doesNotMatch(T.renderSalesInvoice({ items, total: 129, discountStatus: 'rejected' }), />Discount<\/th>/);
  assert.doesNotMatch(T.renderSalesInvoice({ items: [items[2]], total: 4 }), />Discount<\/th>/);
  // ERP lines: amount as a number with the basis alongside
  assert.equal(T.lineDiscount({ discount: 2, discountType: 'percent', discountValue: 5 }).label, '5%');
  assert.match(T.renderThermalReceipt({ items, total: 118 }, 58), /Disc 10%<\/span><span[^>]*>-6\.00/);
});

test('ERP lines keep the discount basis and drop a rejected discount', () => {
  const E = require('../functions/erp-sync.js');
  const it = { pid: 'p', name: 'Rice', price: 20, qty: 3, _lineTotal: 60, discount: { type: 'percent', value: 10, amount: 6 } };
  const a = E.mapItem(it);
  assert.deepEqual([a.discount, a.discountType, a.discountValue, a.total], [6, 'percent', 10, 54]);
  const r = E.mapItem(it, false);
  assert.deepEqual([r.discount, r.discountType, r.total], [0, '', 60]);
  const base = { id: 'O1', items: [it], subtotal: 60, total: 60, status: 'Confirmed' };
  const erp = (d) => E.buildErpOrder({ order: { ...base, discount: d }, docId: 'O1', nowIso: '2026-11-08T00:00:00Z' }).items[0].total;
  assert.equal(erp({ status: 'rejected', amount: 6 }), 60);
  assert.equal(erp({ status: 'approved', amount: 6 }), 54);
});

test('Sales App cart: the discount shows on the product line and updates as it is typed', () => {
  const src = read('js/orders.js');
  const fn = src.slice(src.indexOf('function _ocCartPriceHtml(item){'), src.indexOf('function _ocRefreshCartPrice('));
  const cartPrice = new Function('fmt', 'escH', fn + '; return _ocCartPriceHtml;')((v) => 'RM ' + Number(v).toFixed(2), String);
  const plain = cartPrice({ qtyDisplay: '3pcs', qty: 3, price: 20, _lineTotal: 60 });
  assert.match(plain, /3pcs × RM 20\.00/);
  assert.doesNotMatch(plain, /off/);
  const pct = cartPrice({ qtyDisplay: '3pcs', qty: 3, price: 20, _lineTotal: 60, discount: { type: 'percent', value: 10, amount: 6 } });
  assert.match(pct, /🏷️ 10% off/);
  assert.match(pct, /−RM 6\.00/);
  assert.match(pct, /RM 18\.00\/pcs/);
  assert.match(pct, /line-through">RM 60\.00<\/span> <span[^>]*>RM 54\.00/);
  assert.match(pct, /needs admin approval/);
  assert.match(cartPrice({ qty: 14, ctnQty: 1, ctnPrice: 55, price: 5, _lineTotal: 65, discount: { type: 'fixed', value: 5, amount: 5 } }), /🏷️ RM 5\.00 off/);
  // typing a discount redraws that line, not only the cart total
  assert.match(src, /function ocItemDiscountValue\(idx,val\)\{[\s\S]*?_ocRefreshCartPrice\(idx\);\s*ocUpdateCartTotals\(\);/);
  assert.match(src, /function ocItemDiscountType\(idx,type\)\{[\s\S]*?_ocRefreshCartPrice\(idx\);\s*ocUpdateCartTotals\(\);/);
  assert.match(src, /<div id="ocCartPrice-\$\{i\}">\$\{_ocCartPriceHtml\(item\)\}<\/div>/);
});

test('ERP Sales Orders list shows the discount amount and the products it is on', () => {
  const html = read('public/portal/index.html');
  const fns = html.slice(html.indexOf('function _soDiscount(v) {'), html.indexOf('// Sales Orders: folders'));
  const fmt = (v) => 'RM ' + Number(v).toFixed(2);
  const badgeStatus = (s) => `[${s}]`;
  const _n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const _qty = (v) => String(_n(v));
  const _esc = (v) => String(v).replace(/</g, '&lt;');
  const { _soDiscount, _soDiscountCell } = new Function('fmt', 'badgeStatus', '_n', '_qty', '_esc',
    fns + '; return { _soDiscount, _soDiscountCell };')(fmt, badgeStatus, _n, _qty, _esc);
  const v = { discountStatus: 'pending', subtotal: 129, total: 129, items: [
    { name: 'Rice', discount: 6, discountType: 'percent', discountValue: 10 },
    { name: 'Oil', discount: 5, discountType: 'fixed', discountValue: 5 },
    { name: 'Salt', discount: 0 },
    { name: 'Sugar', discount: 1, discountType: 'percent', discountValue: 2 },
  ] };
  assert.equal(_soDiscount(v).amount, 12);
  const cell = _soDiscountCell(v);
  assert.match(cell, /\[pending\]/);
  assert.match(cell, /− RM 12\.00/);
  assert.match(cell, /🏷️ Rice <strong>10%<\/strong>, Oil <strong>RM 5\.00<\/strong> \+1 more/);
  assert.match(cell, /title="Rice: 10% = − RM 6\.00\nOil: − RM 5\.00\nSugar: 2% = − RM 1\.00"/);
  assert.match(_soDiscountCell({ ...v, discountStatus: 'rejected' }), /text-decoration:line-through">− RM 12\.00/);
  assert.equal(_soDiscountCell({ discountStatus: 'not_required', items: [{ name: 'Salt' }] }), '[not_required]');
  assert.match(html, /<td>\$\{_soDiscountCell\(v\)\}<\/td>/);
});
