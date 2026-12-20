const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../js/delivery-status.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('delivery progress from the order status the ERP copies back', () => {
  const k = (o) => { const d = D.deliveryInfo(o, '2026-11-02'); return [d.key, d.step, d.label]; };
  assert.deepEqual(k({ status: 'Pending' }), ['pending', 0, 'Placed']);
  assert.deepEqual(k({ status: 'Pending', erpHeld: true }), ['pending', 0, 'Waiting for approval']);
  assert.deepEqual(k({ status: 'Confirmed' }), ['approved', 1, 'Approved, waiting to pack']);
  assert.deepEqual(k({ status: 'Confirmed', pickStatus: 'picking' }), ['picking', 2, 'Being packed']);
  assert.deepEqual(k({ status: 'Confirmed', pickStatus: 'packed' }), ['packed', 2, 'Packed']);
  assert.deepEqual(k({ status: 'Assigned' }), ['assigned', 3, 'With driver']);
  assert.deepEqual(k({ status: 'In Transit' }), ['in_transit', 4, 'On the way']);
  assert.deepEqual(k({ status: 'Delivered' }), ['delivered', 5, 'Delivered']);
  assert.deepEqual(k({ status: 'Delivered', partial: true }), ['partial', 5, 'Partly delivered']);
  assert.deepEqual(k({ status: 'Failed' }), ['failed', 4, 'Delivery failed']);
  assert.deepEqual(k({ status: 'Cancelled' }), ['cancelled', -1, 'Cancelled']);
});

test('driver, delivery date, delivered day, failure reason and late flag', () => {
  const d = D.deliveryInfo({ status: 'Assigned', deliveryManName: 'Ali', deliveryDate: '2026-11-01' }, '2026-11-02');
  assert.deepEqual([d.driver, d.date, d.late], ['Ali', '2026-11-01', true]);
  assert.equal(D.deliveryInfo({ status: 'Assigned', deliveryDate: '2026-11-02' }, '2026-11-02').late, false);
  const done = D.deliveryInfo({ status: 'Delivered', deliveryDate: '2026-10-01', deliveredAt: '2026-10-03T04:00:00Z' }, '2026-11-02');
  assert.deepEqual([done.deliveredOn, done.late], ['2026-10-03', false]);
  assert.equal(D.deliveryInfo({ status: 'Failed', failureReason: 'Shop closed' }, '').reason, 'Shop closed');
});

test('orders list and order details show it; loaded in the app bundle', () => {
  const js = read('js/orders.js');
  assert.match(js, /<td>\$\{_deliveryCell\(o,today\)\}<\/td>/);
  assert.match(js, /\$\{statusBar\}(\$\{discPanel\})?(\$\{_signoffPanel\(o\)\})?\$\{_deliveryTracker\(o\)\}/);
  assert.match(read('index.html'), /<script src="js\/delivery-status\.js"><\/script>/);
  assert.match(read('build.js'), /'js\/delivery-status\.js',/);
});

test('Delivery Management: every delivery opens its invoice (print, PDF, share)', () => {
  assert.match(read('js/deliveries.js'), /return`<tr onclick="viewOrder\('\$\{o\._docId\}'\)" style="cursor:pointer"/);
  const html = read('index.html');
  const modal = html.slice(html.indexOf('id="mOrderDetail"'), html.indexOf('id="mOrdDetBody"'));
  for (const fn of ['printInvoice()', 'downloadInvoicePDF()', 'shareInvoice()']) assert.ok(modal.includes(fn), fn);
});
