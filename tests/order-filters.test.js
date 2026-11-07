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
  assert.match(html, /<script defer src="\/vendor\/order-filters\.js"><\/script>/);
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
