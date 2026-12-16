// Customer price lists (js/price-lists.js) and how the Sales App check and
// WhatsApp orders use them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PL = require('../js/price-lists.js');
const pc = require('../functions/price-check.js');
const wao = require('../functions/wa-orders.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const rice = { id: 'rice', name: 'Rice 5kg', category: 'Grocery', price: 20, ctnPrice: 220, ctnSize: 12 };
const oil = { id: 'oil', name: 'Oil 1L', category: 'Grocery', price: 10, ctnSize: 6 };
const soap = { id: 'soap', name: 'Soap', category: 'Household', price: 4 };
const gold = { id: 'gold', name: 'Gold customers', active: true, outletIds: ['o1', 'o2'],
  items: { rice: { price: 18 } }, rules: [{ category: '', pct: 5 }, { category: 'grocery', pct: 10 }] };
const extra = { id: 'extra', name: 'Extra', active: true, outletIds: ['o1'], items: { oil: { price: 8.5, ctnPrice: 48 } }, rules: [] };

test('the functions copy is the same file', () => {
  assert.equal(read('functions/price-lists.js'), read('js/price-lists.js'));
});

test('a fixed price beats the % rules; the biggest matching % wins', () => {
  assert.deepEqual(PL.listPrice(gold, rice), { price: 18, ctnPrice: 216, how: 'fixed' });
  assert.deepEqual(PL.listPrice(gold, oil), { price: 9, ctnPrice: 54, how: '10% off' });
  assert.deepEqual(PL.listPrice(gold, soap), { price: 3.8, ctnPrice: 3.8, how: '5% off' });
  assert.equal(PL.listPrice({ ...gold, active: false }, rice), null);
  assert.equal(PL.listPrice({ id: 'x', items: {}, rules: [] }, rice), null);
});

test('only the outlet\'s active lists count', () => {
  assert.deepEqual(PL.listsFor([gold, extra], 'o1').map((l) => l.id), ['gold', 'extra']);
  assert.deepEqual(PL.listsFor([gold, extra], 'o2').map((l) => l.id), ['gold']);
  assert.deepEqual(PL.listsFor([gold, { ...extra, active: false }], 'o1').map((l) => l.id), ['gold']);
  assert.deepEqual(PL.listsFor([gold], ''), []);
});

test('lowest price wins: lists against each other and against a promotion', () => {
  const o1 = PL.customerPrice({ lists: [gold, extra], outletId: 'o1', product: oil });
  assert.equal(o1.price, 8.5); assert.equal(o1.ctnPrice, 48); assert.equal(o1.listId, 'extra');
  // A promotion already cheaper than the list: the promotion stays
  const promo = PL.customerPrice({ lists: [gold], outletId: 'o2', product: rice, base: { price: 17, ctnPrice: 200 } });
  assert.equal(promo.price, 17); assert.equal(promo.ctnPrice, 200); assert.equal(promo.listId, '');
  // Not on any list: the normal price
  const none = PL.customerPrice({ lists: [gold], outletId: 'o9', product: rice });
  assert.deepEqual([none.price, none.ctnPrice, none.listId], [20, 220, '']);
  // A list price above the normal price never raises it
  const high = PL.customerPrice({ lists: [{ ...gold, items: { rice: { price: 25 } }, rules: [] }], outletId: 'o1', product: rice });
  assert.equal(high.price, 20);
});

test('the minimum price is a floor', () => {
  const cp = PL.customerPrice({ lists: [gold], outletId: 'o1', product: oil, minPrice: 9.5 });
  assert.equal(cp.price, 9.5); assert.equal(cp.ctnPrice, 57); assert.equal(cp.listId, 'gold');
  const at = PL.customerPrice({ lists: [gold], outletId: 'o1', product: soap, minPrice: 4 });
  assert.equal(at.price, 4); assert.equal(at.listId, '');
});

test('prices for a whole catalogue and a priced product', () => {
  const m = PL.pricesFor([gold, extra], 'o1', [rice, oil, soap], { soap: 4 });
  assert.deepEqual(Object.keys(m).sort(), ['oil', 'rice']);
  const p = PL.priced(rice, m);
  assert.equal(p.price, 18); assert.equal(p.listPrice.was, 20); assert.equal(p.listPrice.name, 'Gold customers');
  assert.equal(PL.priced(soap, m), soap);
  assert.deepEqual(PL.pricesFor([gold], 'nobody', [rice]), {});
});

test('cleaning a list from the ERP editor', () => {
  assert.match(PL.cleanList({ name: ' ' }).error, /name/);
  assert.match(PL.cleanList({ name: 'A', rules: [{ pct: 100 }] }).error, /less than 100/);
  assert.match(PL.cleanList({ name: 'A', rules: [{ category: 'X', pct: 5 }, { category: 'x', pct: 6 }] }).error, /two % rules/);
  assert.match(PL.cleanList({ name: 'A', items: { rice: { price: 15 } } }, { products: [rice], minPrices: { rice: 16 } }).error, /below its minimum/);
  const ok = PL.cleanList({ name: ' Gold ', outletIds: ['o1', 'o1', ''], items: { rice: { price: '18.004' }, oil: { price: 0 } }, rules: [{ category: '', pct: '5' }] },
    { products: [rice, oil, soap], minPrices: { soap: 3.9 } });
  assert.deepEqual(ok.list, { name: 'Gold', active: true, outletIds: ['o1'], items: { rice: { price: 18 } }, rules: [{ category: '', pct: 5 }], notes: '' });
  assert.deepEqual(ok.belowMin.map((x) => x.id), ['soap']);
  assert.equal(ok.warnings.length, 1);
  const hi = PL.cleanList({ name: 'A', items: { rice: { price: 30 } } }, { products: [rice] });
  assert.match(hi.warnings[0], /higher than the normal price/);
});

test('Sales App server check: a list price is not "below the catalog"', () => {
  const order = { items: [{ pid: 'rice', name: 'Rice', price: 18, qty: 2, _lineTotal: 36 }], subtotal: 36, total: 36 };
  assert.equal(pc.checkOrderPrices(order, { rice }, {}).ok, false);
  const cp = PL.pricesFor([gold], 'o1', [rice]);
  const res = pc.checkOrderPrices(order, { rice }, {}, cp);
  assert.equal(res.ok, true, JSON.stringify(res.issues));
  // Below the list price is still held
  const cheap = { items: [{ pid: 'rice', name: 'Rice', price: 15, qty: 2, _lineTotal: 30 }], subtotal: 30, total: 30 };
  assert.equal(pc.checkOrderPrices(cheap, { rice }, {}, cp).ok, false);
  // Cartons at the list's carton price
  const ctn = { items: [{ pid: 'rice', name: 'Rice', price: 18, ctnPrice: 216, ctnSize: 12, ctnQty: 1, pcsQty: 0, qty: 12, _lineTotal: 216 }], subtotal: 216, total: 216 };
  assert.equal(pc.checkOrderPrices(ctn, { rice }, {}, cp).ok, true);
});

test('WhatsApp orders use the customer\'s price when it is lower', () => {
  const cfg = wao.waConfig({ enabled: true, markupPct: 10 });
  const byRid = { [wao.retailerId({ ...rice, sku: 'RICE' })]: { ...rice, sku: 'RICE' } };
  const base = { channel: 'web', waOrderId: 'abc', lines: [{ retailerId: 'RICE', qty: 2 }], phone: '60123', name: 'Ali', productsByRetailerId: byRid,
    outlet: { id: 'o1', name: 'Kedai' }, salesman: null, cfg, nowMs: Date.parse('2026-11-24T03:00:00Z') };
  assert.equal(wao.cartToOrder(base).order.items[0].price, 22);
  const withList = wao.cartToOrder({ ...base, customerPrices: PL.pricesFor([gold], 'o1', [rice]) }).order;
  assert.equal(withList.items[0].price, 18); assert.equal(withList.total, 36); assert.equal(withList.items[0].priceList, 'Gold customers');
});

test('wired into the ERP, the Sales App, the audit trail and the website push', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/price-lists\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/price-lists\.js': 'vendor\/price-lists\.js'/);
  assert.match(portal, /finance: \[[^\]]*'priceLists'/);
  assert.match(portal, /priceLists: \(\) => window\.priceLists\(\)/);
  assert.match(portal, /data-page="priceLists"/);
  assert.match(portal, /PriceLists\.cleanList\(e, \{ products: st\.products, minPrices: st\.mins \}\)/);
  assert.match(portal, /updatedBy: uid\(\)/);
  assert.match(read('index.html'), /<script src="js\/price-lists\.js"><\/script>/);
  const orders = read('js/orders.js');
  for (const f of ['function ocProductCard', 'function _ocBuildItem', 'function openQtyPicker']) assert.match(orders, new RegExp(f + '\\([^)]*\\)\\s*\\{\\s*(p = _ocP\\(p\\)|const p=_ocP\\()'), f);
  assert.match(orders, /where\('outletIds', 'array-contains', id\)/);
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.auditTrailPriceLists = _auditTrigger\('PriceLists'\);/);
  assert.match(fn, /exports\.shopSyncPriceList = /);
  assert.match(fn, /pc\.checkOrderPrices\(order, products, overrides, customer(, promo)?\)/);
  assert.match(fn, /wao\.cartToOrder\(\{[^}]*customerPrices/);
  assert.match(read('firestore.rules'), /match \/stsb_price_lists\/\{listId\}/);
});
