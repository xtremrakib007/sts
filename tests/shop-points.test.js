// Loyalty points spent on the online shop (stfreshmart functions/loyalty.js)
// come into the ERP as part of the order's approved discount.
const test = require('node:test');
const assert = require('node:assert/strict');
const shop = require('../functions/shop-sync.js');
const erp = require('../functions/erp-sync.js');

const NOW = '2026-12-23T10:00:00.000Z';
const base = { customer: { name: 'Ali', phone: '0123' }, method: 'STANDARD DELIVERY', delivery: { address: 'A' },
  items: [{ sku: 'X', name: 'X', qty: 2, price: 20 }], payment: { method: 'cod' } };

test('points alone: the goods are the subtotal, the points an approved discount', () => {
  const app = shop.appOrderFromShop({ shopOrderId: 'p1', nowMs: Date.parse(NOW),
    order: { ...base, subtotal: 40, total: 35, points: { used: 500, value: 5 } } });
  assert.equal(app.subtotal, 40);
  assert.equal(app.total, 35);
  assert.equal(app.discount.type, 'points');
  assert.equal(app.discount.amount, 5);
  assert.equal(app.discount.status, 'approved');
  assert.equal(app.discount.pointsUsed, 500);
  assert.equal(app.discount.label, '500 loyalty points');
  assert.match(app.notes, /Loyalty points: 500 points = -5\.00/);
  assert.equal(erp.isHeldFromErp(app), false, 'goes straight to the ERP, no approval needed');
  const e = erp.buildErpOrder({ order: app, docId: 'shop_p1', zoneId: null, outlet: {}, nowIso: NOW });
  assert.equal(e.total, 35, 'the ERP bills what the customer pays');
});

test('with a voucher and an offer: one discount, each part named', () => {
  const app = shop.appOrderFromShop({ shopOrderId: 'p2', nowMs: Date.parse(NOW),
    order: { ...base, subtotal: 40, total: 27, discount: { code: 'HI', label: '10%', amount: 4 },
      offers: { amount: 4, applied: [{ name: 'Mix', label: '2 for' }] }, points: { used: 500, value: 5 } } });
  assert.equal(app.total, 27);
  assert.equal(app.discount.type, 'voucher+offer+points');
  assert.equal(app.discount.amount, 13);
  assert.deepEqual([app.discount.voucherAmount, app.discount.offerAmount, app.discount.pointsAmount], [4, 4, 5]);
});

test('no points: the order is as before', () => {
  const app = shop.appOrderFromShop({ shopOrderId: 'p3', nowMs: Date.parse(NOW), order: { ...base, total: 40 } });
  assert.equal(app.total, 40);
  assert.equal(app.discount, null);
  const v = shop.appOrderFromShop({ shopOrderId: 'p4', nowMs: Date.parse(NOW),
    order: { ...base, subtotal: 40, total: 36, discount: { code: 'HI', amount: 4 } } });
  assert.equal(v.discount.type, 'voucher');
  assert.equal(v.discount.pointsUsed, undefined);
});
