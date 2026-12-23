const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../functions/price-check.js');
const N = require('../functions/notify-messages.js');
const E = require('../functions/erp-sync.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const products = {
  rice: { name: 'Rice', price: 20 },
  oil: { name: 'Oil', price: 5, ctnSize: 12, ctnPrice: 55 },
  soap: { name: 'Soap', price: 2, ctnSize: 24 }, // no carton price: 24 x pcs price
};
// Lines exactly as the Sales App cart builds them.
const cart = () => [
  { pid: 'rice', name: 'Rice', price: 20, qty: 3, ctnQty: 0, pcsQty: 3, ctnSize: 1, ctnPrice: 20, _lineTotal: 60 },
  { pid: 'oil', name: 'Oil', price: 5, ctnPrice: 55, ctnSize: 12, qty: 14, ctnQty: 1, pcsQty: 2, _lineTotal: 65 },
  { pid: 'soap', name: 'Soap', price: 2, ctnPrice: 48, ctnSize: 24, qty: 24, ctnQty: 1, pcsQty: 0, _lineTotal: 48 },
];
const order = (items, extra = {}) => ({ items, subtotal: 173, total: 173, ...extra });
const problems = (r) => r.issues.map((x) => x.name + ': ' + x.problem);

test('an order built by the app at catalog prices passes', () => {
  const r = P.checkOrderPrices(order(cart()), products);
  assert.equal(r.ok, true, problems(r).join('; '));
  assert.equal(r.expectedSubtotal, 173);
  // a requested (pending) discount does not change the total yet
  assert.equal(P.checkOrderPrices(order(cart(), { discount: { status: 'pending', amount: 10 } }), products).ok, true);
  // an approved discount lowers the total
  assert.equal(P.checkOrderPrices(order(cart(), { total: 163, discount: { status: 'approved', amount: 10 } }), products).ok, true);
  // a price above the catalog is not a problem
  const up = cart(); up[0].price = 25; up[0]._lineTotal = 75;
  assert.equal(P.checkOrderPrices(order(up, { subtotal: 188, total: 188 }), products).ok, true);
});

test('the zone price override is the catalog price', () => {
  const items = cart(); items[0].price = 18; items[0]._lineTotal = 54;
  assert.equal(P.checkOrderPrices(order(items, { subtotal: 167, total: 167 }), products, { rice: { price: 18 } }).ok, true);
  assert.equal(P.checkOrderPrices(order(items, { subtotal: 167, total: 167 }), products).ok, false);
});

test('tampered prices, carton sizes, quantities and totals are caught', () => {
  const cheap = cart(); cheap[0].price = 1; cheap[0]._lineTotal = 3;
  let r = P.checkOrderPrices(order(cheap, { subtotal: 116, total: 116 }), products);
  assert.equal(r.ok, false);
  assert.match(problems(r).join('\n'), /Rice: Price 1 is below the catalog price 20/);
  assert.match(problems(r).join('\n'), /Order total: Total 116 should be 173/);

  const ctn = cart(); ctn[1].ctnPrice = 10; ctn[1]._lineTotal = 20;
  assert.match(problems(P.checkOrderPrices(order(ctn), products)).join('\n'), /Oil: Carton price 10 is below the catalog price 55/);

  const size = cart(); size[1].ctnSize = 100; size[1].qty = 102;
  r = P.checkOrderPrices(order(size), products);
  assert.match(problems(r).join('\n'), /Oil: Carton size 100 should be 12/);
  assert.match(problems(r).join('\n'), /Oil: Quantity 102 pcs should be 14 pcs/);

  const tot = P.checkOrderPrices(order(cart(), { total: 50 }), products);
  assert.deepEqual(problems(tot), ['Order total: Total 50 should be 173']);

  const unknown = [...cart(), { pid: 'gold', name: 'Gold', price: 1, qty: 1 }];
  assert.match(problems(P.checkOrderPrices(order(unknown, { subtotal: 174, total: 174 }), products)).join(), /Gold: Product not in the catalog/);
});

test('the hold carries the lines at catalog prices for the admin to apply', () => {
  const cheap = cart(); cheap[1].price = 1; cheap[1].ctnPrice = 1; cheap[1]._lineTotal = 3;
  const r = P.checkOrderPrices(order(cheap, { subtotal: 111, total: 111 }), products);
  assert.equal(r.expectedSubtotal, 173);
  assert.deepEqual(r.fixedItems.map((x) => [x.pid, x.price, x.ctnPrice, x.qty, x._lineTotal]),
    [['rice', 20, 20, 3, 60], ['oil', 5, 55, 14, 65], ['soap', 2, 48, 24, 48]]);
  assert.equal(P.checkOrderPrices(order(r.fixedItems), products).ok, true, 'fixed lines pass the check');
});

test('held orders stay out of the ERP and admins / the rep are told', () => {
  assert.equal(E.isHeldFromErp({ status: 'Confirmed', priceHold: { status: 'pending' } }), true);
  assert.equal(E.isHeldFromErp({ status: 'Confirmed', priceHold: { status: 'fixed' } }), false);
  const t = (b, a) => N.orderUpdated(b, a, 'd1').map((m) => m.to + ':' + m.title);
  assert.deepEqual(t({ status: 'Confirmed' }, { status: 'Pending', priceHold: { status: 'pending', issues: [{}, {}] } }),
    ['admins:⚠️ Order Prices Need Checking']);
  assert.deepEqual(t({ status: 'Pending', priceHold: { status: 'pending' } }, { status: 'Confirmed', total: 173, priceHold: { status: 'fixed' } }),
    ['rep:🏷️ Order Prices Corrected', 'rep:✅ Order Confirmed']);
  assert.deepEqual(t({ status: 'Pending', creditHold: null }, { status: 'Pending', creditHold: { status: 'pending', exceededBy: 50 } }),
    ['admins:💳 Credit Limit Approval Needed'], 'credit holds the server adds are announced too');
  assert.equal(P.itemsChanged({ items: [1], total: 1 }, { items: [1], total: 1, notes: 'x' }), false);
  assert.equal(P.itemsChanged({ items: [1], total: 1 }, { items: [2], total: 1 }), true);
});

test('wiring: server checks new orders and app edits; reps cannot edit a held order', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /const price = await _priceCheck\(after, zid\)/, 'new orders');
  // Shop orders (and free replacements for a shop problem report) are priced by the shop.
  assert.match(idx, /const shopPriced = after\.source === 'shop' \|\| after\.source === 'shop_replacement';/);
  assert.match(idx, /if \(!shopPriced && !pc\.isPriceHeld\(after\)\) \{\s*const price = await _priceCheck\(after, zid\)/, 'shop orders are priced by the shop');
  assert.match(idx, /if \(before && !shopPriced && !pc\.isPriceHeld\(after\) && pc\.itemsChanged/);
  assert.match(idx, /pc\.itemsChanged\(before, after\)[\s\S]{0,200}_priceCheck\(after, zid, false\)/, 'app edits, any role');
  const edit = idx.indexOf('_priceCheck(after, zid, false)');
  assert.ok(idx.lastIndexOf('erp.isErpOriginatedWrite(before, after)) return;', edit) > idx.indexOf('async function _bridgeOrder'), 'ERP edits are skipped first');
  const rules = read('firestore.rules');
  assert.equal((rules.match(/resource\.data\.get\('priceHold', null\) == null \|\| resource\.data\.priceHold\.get\('status', ''\) != 'pending'/g) || []).length, 2);
  const app = read('js/orders.js');
  assert.match(app, /async function decidePriceHold\(id, action\)/);
  assert.match(app, /if\(!isAdmin\(\)\)\{showToast\('Only admin can decide','error'\);return;\}/);
});
