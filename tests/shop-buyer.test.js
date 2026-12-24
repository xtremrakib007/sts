// The shop's business buyers: who ordered goes on the imported order's notes.
const test = require('node:test');
const assert = require('node:assert/strict');
const shop = require('../functions/shop-sync.js');

test('a buyer\'s order says who ordered it, and whether the owner approved it', () => {
  assert.equal(shop.shopBuyerNote({}), '');
  assert.equal(shop.shopBuyerNote({buyer: {name: 'Siti', phone: '60122'}}), 'Ordered by buyer: Siti (60122)');
  assert.equal(
    shop.shopBuyerNote({buyer: {name: '', phone: '60122'}, approvalId: 'a1'}),
    'Ordered by buyer: 60122, approved by the owner',
  );
  const app = shop.appOrderFromShop({
    shopOrderId: 'S1',
    order: {
      items: [{sku: 'A', name: 'A', qty: 1, price: 5}],
      customer: {name: 'Kedai Ali', phone: '60111'},
      method: 'STANDARD DELIVERY',
      buyer: {name: 'Siti', phone: '60122'},
      approvalId: 'a1',
      createdAt: Date.UTC(2026, 0, 1),
      total: 5,
    },
    nowMs: Date.UTC(2026, 0, 1),
  });
  assert.match(app.notes, /Ordered by buyer: Siti \(60122\), approved by the owner/);
});
