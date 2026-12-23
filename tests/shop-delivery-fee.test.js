// The online shop's delivery fee, time slot and out-of-stock choices reach
// the ERP order (functions/shop-sync.js), and the fee is owed and invoiced
// like an agreed urgent charge (js/urgent-delivery.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const shop = require('../functions/shop-sync.js');
const U = require('../js/urgent-delivery.js');

const base = {
  customer: {name: 'Ali', phone: '0123456789'},
  method: 'STANDARD DELIVERY',
  delivery: {address: '1 Jalan', city: 'KL', state: 'WP', postcode: '50450', date: '2026-12-28', time: '09:00–12:00', slot: '0900-1200'},
  items: [
    {sku: 'FISH', name: 'Fish ball', qty: 2, price: 10, unit: 'PCS', substitute: 'similar'},
    {sku: 'PRAWN', name: 'Prawn', qty: 1, price: 30, unit: 'PCS', substitute: 'refund'},
  ],
};

test('the fee is a charge of its own: goods stay the goods', () => {
  const o = shop.appOrderFromShop({shopOrderId: 'abc123defg99', nowMs: Date.parse('2026-12-23T03:00:00Z'),
    order: {...base, total: 55, deliveryFee: {amount: 5, zone: 'KL'}}});
  assert.equal(o.subtotal, 50);
  assert.equal(o.total, 50);
  assert.equal(o.shopDeliveryFee, 5);
  assert.equal(o.shopDeliveryZone, 'KL');
  assert.equal(o.deliverySlot, '09:00–12:00');
  assert.match(o.notes, /Delivery fee \(KL\): 5\.00/);
  assert.match(o.notes, /If out of stock: Fish ball: replace with similar; Prawn: leave out/);
  assert.match(o.notes, /When: 2026-12-28 09:00–12:00/);
});

test('with a voucher the goods come from the subtotal; free delivery has no charge', () => {
  const o = shop.appOrderFromShop({shopOrderId: 'abc123defg98', nowMs: 0,
    order: {...base, subtotal: 50, total: 48, discount: {code: 'HI', amount: 7, label: '7 off'}, deliveryFee: {amount: 5}}});
  assert.equal(o.subtotal, 50);
  assert.equal(o.total, 43);
  assert.equal(o.shopDeliveryFee, 5);
  const free = shop.appOrderFromShop({shopOrderId: 'abc123defg97', nowMs: 0,
    order: {...base, total: 50, deliveryFee: {amount: 0, free: true}}});
  assert.equal(free.total, 50);
  assert.equal(free.shopDeliveryFee, undefined);
  assert.match(free.notes, /Free delivery/);
  // Older orders: no fee, no slot, no choices.
  const old = shop.appOrderFromShop({shopOrderId: 'abc123defg96', nowMs: 0,
    order: {...base, delivery: {address: 'x', date: '2026-12-28'}, items: [{sku: 'A', qty: 1, price: 3}], total: 3}});
  assert.equal(old.total, 3);
  assert.equal(old.deliverySlot, undefined);
  assert.doesNotMatch(old.notes, /out of stock|Delivery fee/);
});

test('the fee is owed and invoiced, the urgent report is unchanged', () => {
  const o = {status: 'Delivered', shopDeliveryFee: 5, shopDeliveryZone: 'KL', total: 50};
  assert.equal(U.shopFeeOf(o), 5);
  assert.equal(U.chargeOf(o), 5);
  assert.equal(U.withCharge(50, o), 55);
  assert.equal(U.chargeOf({...o, status: 'Cancelled'}), 0);
  const both = {...o, urgent: true, urgentState: 'accepted', urgentCharge: 40};
  assert.equal(U.chargeOf(both), 45);
  assert.equal(U.urgentOf(both), 40);
  assert.deepEqual(U.invoiceLines(both).map((l) => [l.name, l.total]), [
    ['Urgent delivery charge (rented transport)', 40],
    ['Delivery fee (KL)', 5],
  ]);
  assert.equal(U.invoiceLine(both).total, 40);
  assert.equal(U.report([both]).charged, 40);
  assert.deepEqual(U.invoiceLines({total: 1}), []);
});

test('the server copy is the same, and the ERP invoice uses every charge line', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.equal(read('functions/urgent-delivery.js'), read('js/urgent-delivery.js'));
  assert.match(read('public/portal/index.html'), /items\.push\(\.\.\.UrgentDelivery\.invoiceLines\(o\)\)/);
});
