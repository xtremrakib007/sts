// Promotions and free goods (js/promotions.js): the rules, the server price
// check that allows free lines and promotion prices, the ERP lines and the
// order cart wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PR = require('../js/promotions.js');
const P = require('../functions/price-check.js');
const E = require('../functions/erp-sync.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const D = '2026-12-14';
const ctx = { date: D, outletId: 'o1', zoneId: 'z1' };
const freeOil = { id: 'p1', name: 'Oil 12+1', type: 'free_goods', buyPid: 'oil', buyQty: 12, getQty: 1, repeat: true, active: true };
const riceOff = { id: 'p2', name: 'Rice 10%', type: 'discount', buyPid: 'rice', buyQty: 5, pct: 10, active: true };

test('the functions copy is the same file', () => {
  assert.equal(read('functions/promotions.js'), read('js/promotions.js'));
});

test('validate: what an admin must fill in', () => {
  assert.deepEqual(PR.validate(freeOil), []);
  assert.deepEqual(PR.validate(riceOff), []);
  assert.ok(PR.validate({ ...freeOil, name: ' ' }).length);
  assert.ok(PR.validate({ ...freeOil, buyQty: 0 }).length);
  assert.ok(PR.validate({ ...freeOil, getQty: 0 }).length);
  assert.ok(PR.validate({ ...riceOff, pct: 0 }).length);
  assert.ok(PR.validate({ ...riceOff, pct: 95 }).length);
  assert.ok(PR.validate({ ...freeOil, startDate: '2026-12-20', endDate: '2026-12-01' }).length);
  assert.ok(PR.validate({ ...freeOil, type: 'bogus' }).length);
});

test('isLive: dates, pause, outlets and zones', () => {
  assert.equal(PR.isLive(freeOil, ctx), true);
  assert.equal(PR.isLive({ ...freeOil, active: false }, ctx), false);
  assert.equal(PR.isLive({ ...freeOil, startDate: '2026-12-15' }, ctx), false);
  assert.equal(PR.isLive({ ...freeOil, endDate: '2026-12-13' }, ctx), false);
  assert.equal(PR.isLive({ ...freeOil, startDate: D, endDate: D }, ctx), true, 'both days included');
  assert.equal(PR.isLive({ ...freeOil, outletIds: ['o2'] }, ctx), false);
  assert.equal(PR.isLive({ ...freeOil, outletIds: ['o1', 'o2'] }, ctx), true);
  assert.equal(PR.isLive({ ...freeOil, zoneIds: ['z2'] }, ctx), false);
  assert.equal(PR.isLive({ ...freeOil, zoneIds: ['z1'] }, ctx), true);
  assert.equal(PR.state({ ...freeOil, startDate: '2027-01-01' }, D), 'upcoming');
  assert.equal(PR.state({ ...freeOil, endDate: '2026-01-01' }, D), 'ended');
  assert.equal(PR.state({ ...freeOil, active: false }, D), 'off');
});

test('freeQty: repeat, once only and a cap', () => {
  assert.equal(PR.freeQty(freeOil, 11), 0);
  assert.equal(PR.freeQty(freeOil, 12), 1);
  assert.equal(PR.freeQty(freeOil, 35), 2);
  assert.equal(PR.freeQty({ ...freeOil, repeat: false }, 48), 1);
  assert.equal(PR.freeQty({ ...freeOil, maxFree: 3 }, 120), 3);
  assert.equal(PR.freeQty(riceOff, 100), 0);
});

test('apply: free lines and the best discount; free lines do not earn more', () => {
  const items = [{ pid: 'oil', qty: 24 }, { pid: 'rice', qty: 5 }, { pid: 'oil', qty: 2, free: true }];
  const r = PR.apply([freeOil, riceOff, { ...riceOff, id: 'p3', pct: 15, buyQty: 10 }], items, ctx);
  assert.deepEqual(r.free, [{ promoId: 'p1', promoName: 'Oil 12+1', pid: 'oil', qty: 2 }]);
  assert.deepEqual(r.freeByPid, { oil: 2 });
  assert.deepEqual(r.pct, { rice: { promoId: 'p2', promoName: 'Rice 10%', pct: 10 } }, '15% needs 10 pcs');
  // another product free
  const r2 = PR.apply([{ ...freeOil, getPid: 'soap', getQty: 3 }], [{ pid: 'oil', qty: 12 }], ctx);
  assert.deepEqual(r2.freeByPid, { soap: 3 });
  const lines = PR.freeLines(r2.free, (pid) => ({ soap: { name: 'Soap', sku: 'S1' } })[pid]);
  assert.equal(lines[0].name, 'Soap');
  assert.equal(lines[0].price, 0);
  assert.equal(lines[0]._lineTotal, 0);
  assert.equal(lines[0].free, true);
  assert.equal(lines[0].promoId, 'p1');
  assert.equal(PR.describe(freeOil), 'Buy 12 get 1 free (every time)');
  assert.equal(PR.describe(riceOff), '10% off from 5 pcs');
});

// ── Server price check ──
const products = {
  rice: { name: 'Rice', price: 20 },
  oil: { name: 'Oil', price: 5, ctnSize: 12, ctnPrice: 55 },
  soap: { name: 'Soap', price: 2, ctnSize: 24 },
};
const oilCtn = (n) => ({ pid: 'oil', name: 'Oil', price: 5, ctnPrice: 55, ctnSize: 12, qty: 12 * n, ctnQty: n, pcsQty: 0, _lineTotal: 55 * n });
const freeLine = (pid, qty) => ({ pid, name: pid, price: 0, ctnPrice: 0, qty, ctnQty: 0, pcsQty: qty, ctnSize: 1, _lineTotal: 0, free: true, promoId: 'p1' });
const check = (items, promos, extra = {}) => {
  const sub = items.reduce((s, it) => s + it._lineTotal, 0);
  const order = { items, subtotal: sub, total: sub, date: D, outletId: 'o1', ...extra };
  return P.checkOrderPrices(order, products, {}, {}, PR.apply(promos, items, ctx));
};

test('free goods the promotion gives pass; without a promotion the order is held', () => {
  const items = [oilCtn(2), freeLine('oil', 2)];
  const ok = check(items, [freeOil]);
  assert.equal(ok.ok, true, ok.issues.map((x) => x.problem).join('; '));
  assert.equal(ok.expectedSubtotal, 110);
  const none = check(items, []);
  assert.equal(none.ok, false);
  assert.match(none.issues[0].problem, /no promotion gives this product free/);
  assert.equal(none.fixedItems.length, 1, 'the free line is dropped when an admin fixes the order');
});

test('more free goods than the promotion gives: held, the extra cut', () => {
  const r = check([oilCtn(1), freeLine('oil', 5)], [freeOil]);
  assert.equal(r.ok, false);
  assert.match(r.issues[0].problem, /Free goods 5 pcs, but the promotions give 1 pcs/);
  assert.equal(r.fixedItems[1].qty, 1);
  // a paused or ended promotion gives nothing
  assert.equal(check([oilCtn(1), freeLine('oil', 1)], [{ ...freeOil, active: false }]).ok, false);
  assert.equal(check([oilCtn(1), freeLine('oil', 1)], [{ ...freeOil, endDate: '2026-12-01' }]).ok, false);
});

test('a discount promotion price passes only from its quantity', () => {
  const rice = (qty, price) => ({ pid: 'rice', name: 'Rice', price, qty, ctnQty: 0, pcsQty: qty, ctnSize: 1, ctnPrice: price, _lineTotal: price * qty });
  const ok = check([rice(5, 18)], [riceOff]);
  assert.equal(ok.ok, true, ok.issues.map((x) => x.problem).join('; '));
  assert.equal(ok.expectedSubtotal, 90);
  assert.equal(check([rice(4, 18)], [riceOff]).ok, false, 'below the promotion quantity');
  assert.equal(check([rice(5, 17)], [riceOff]).ok, false, 'below the promotion price');
  // carton prices get the same % off
  const ctnOff = { ...riceOff, buyPid: 'oil', buyQty: 12 };
  const oil = { ...oilCtn(1), price: 4.5, ctnPrice: 49.5, _lineTotal: 49.5 };
  assert.equal(check([oil], [ctnOff]).ok, true);
});

test('orders without promotions are checked as before', () => {
  const r = P.checkOrderPrices({ items: [oilCtn(1)], subtotal: 55, total: 55 }, products);
  assert.equal(r.ok, true);
});

// ── ERP lines ──
test('the ERP line keeps the free mark, and comes back to the free line', () => {
  const m = E.mapItem(freeLine('oil', 2));
  assert.equal(m.free, true);
  assert.equal(m.price, 0);
  assert.equal(m.total, 0);
  assert.equal(m.promoId, 'p1');
  const paid = E.mapItem({ ...oilCtn(1), promo: { id: 'p9', name: 'X', pct: 5 } });
  assert.equal(paid.free, undefined);
  assert.equal(paid.promoId, 'p9');
  assert.equal(paid.promoPct, 5);
  const back = E.appItemsFromErp([E.mapItem(oilCtn(1)), m], [oilCtn(1), freeLine('oil', 2)]);
  assert.equal(back[0].free, undefined);
  assert.equal(back[0].qty, 12);
  assert.equal(back[1].free, true);
  assert.equal(back[1].qty, 2);
});

// ── Wiring ──
test('the cart, the server and the screens use the promotions', () => {
  const ord = read('js/orders.js');
  assert.match(ord, /items:\[\.\.\.ordItems,\.\.\.freeItems\]/, 'free lines are saved with the order');
  assert.match(ord, /_ocPromoPct\(raw\.id, totalPcs\)/, 'promotion price on the cart line');
  assert.match(ord, /filter\(it=>!it\.free\)/, 'editing an order works the free lines out again');
  const fn = read('functions/index.js');
  assert.match(fn, /pc\.checkOrderPrices\(order, products, overrides, customer, promo\)/);
  assert.match(fn, /collection\('promotions'\)\.where\('active', '==', true\)/);
  const html = read('index.html');
  assert.ok(html.indexOf('js/promotions.js') < html.indexOf('js/promo-admin.js'));
  assert.ok(html.indexOf('js/promo-admin.js') < html.indexOf('js/orders.js'));
  assert.match(html, /openPromotions\(\)/);
  const b = read('build.js');
  assert.ok(b.indexOf("'js/promotions.js'") > 0 && b.indexOf("'js/promo-admin.js'") > b.indexOf("'js/promotions.js'"));
  const rules = read('firestore.rules');
  assert.match(rules, /match \/promotions\/\{promoId\}/);
  assert.match(read('js/invoice-template.js'), /it\.free \? ' \(FREE'/);
});
