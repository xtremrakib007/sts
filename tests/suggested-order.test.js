// Suggested order at the outlet (js/suggested-order.js) and its wiring.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const S = require('../js/suggested-order.js');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const products = {
  ice: { id: 'ice', name: 'Ice cream', ctnSize: 24 },
  cone: { id: 'cone', name: 'Cone', ctnSize: 12 },
  stick: { id: 'stick', name: 'Stick', ctnSize: 1 },
  old: { id: 'old', name: 'Old flavour', ctnSize: 10 },
};
const find = (pid) => products[pid] || null;
const ord = (date, items, status = 'Delivered') => ({ date, status, items });
const ctn = (pid, c, size) => ({ pid, name: (products[pid] || {}).name || pid, ctnQty: c, pcsQty: 0, ctnSize: size, qty: c * size });
const pcs = (pid, q) => ({ pid, name: (products[pid] || {}).name || pid, qty: q });

test('no orders: empty plan', () => {
  const r = S.plan([], { today: '2026-12-16', findProduct: find });
  assert.deepStrictEqual(r.add, []);
  assert.strictEqual(r.basis.orders, 0);
  assert.strictEqual(S.basisText(r.basis), 'No earlier orders');
});

test('one order: same products and quantities', () => {
  const r = S.plan([ord('2026-12-10', [ctn('ice', 2, 24), pcs('stick', 5)])], { today: '2026-12-16', findProduct: find });
  assert.strictEqual(r.add.length, 2);
  const ice = r.add.find((x) => x.product.id === 'ice');
  assert.strictEqual(ice.ctnQty, 2); assert.strictEqual(ice.pcsQty, 0);
  assert.strictEqual(r.add.find((x) => x.product.id === 'stick').pcsQty, 5);
  assert.strictEqual(r.basis.factor, 1);
});

test('regular products averaged and scaled by the time since the last order', () => {
  // Every 7 days; last one 14 days ago → 2× clamps to 1.5×.
  const orders = [
    ord('2026-11-18', [ctn('ice', 2, 24)]),
    ord('2026-11-25', [ctn('ice', 2, 24)]),
    ord('2026-12-02', [ctn('ice', 2, 24), pcs('stick', 4)]),
  ];
  const r = S.plan(orders, { today: '2026-12-16', findProduct: find });
  assert.strictEqual(r.basis.gapDays, 7);
  assert.strictEqual(r.basis.daysSince, 14);
  assert.strictEqual(r.basis.factor, 1.5);
  assert.strictEqual(r.add.find((x) => x.product.id === 'ice').ctnQty, 3);
  assert.strictEqual(r.add.find((x) => x.product.id === 'stick').pcsQty, 6);
  assert.match(S.basisText(r.basis), /last 3 orders · usually every 7 days · last 14 days ago/);
});

test('ordered again soon: quantities go down, never below one', () => {
  const orders = [ord('2026-12-02', [ctn('ice', 4, 24), pcs('stick', 1)]), ord('2026-12-16', [ctn('ice', 4, 24), pcs('stick', 1)])];
  const r = S.plan(orders, { today: '2026-12-16', findProduct: find });
  assert.strictEqual(r.basis.factor, 0.5);
  assert.strictEqual(r.add.find((x) => x.product.id === 'ice').ctnQty, 2);
  assert.strictEqual(r.add.find((x) => x.product.id === 'stick').pcsQty, 1);
});

test('occasional products left out unless in the last order', () => {
  const orders = [
    ord('2026-11-04', [ctn('ice', 1, 24), pcs('cone', 3)]),
    ord('2026-11-11', [ctn('ice', 1, 24)]),
    ord('2026-11-18', [ctn('ice', 1, 24)]),
    ord('2026-11-25', [ctn('ice', 1, 24), pcs('stick', 2)]),
  ];
  const ids = S.plan(orders, { today: '2026-12-02', findProduct: find }).add.map((x) => x.product.id);
  assert.ok(ids.includes('ice'));
  assert.ok(ids.includes('stick'), 'in the last order');
  assert.ok(!ids.includes('cone'), 'once in four orders, long ago');
});

test('stopped buying: listed as lapsed, not added', () => {
  const orders = [
    ord('2026-11-04', [ctn('ice', 1, 24), pcs('cone', 6)]),
    ord('2026-11-11', [ctn('ice', 1, 24), pcs('cone', 6)]),
    ord('2026-11-18', [ctn('ice', 1, 24)]),
    ord('2026-11-25', [ctn('ice', 1, 24)]),
  ];
  const r = S.plan(orders, { today: '2026-12-02', findProduct: find });
  assert.ok(!r.add.some((x) => x.product.id === 'cone'));
  assert.deepStrictEqual(r.lapsed.map((x) => x.pid), ['cone']);
});

test('cancelled orders ignored; gone and out-of-stock split out', () => {
  const orders = [
    ord('2026-12-10', [ctn('ice', 9, 24)], 'Cancelled'),
    ord('2026-12-09', [ctn('ice', 1, 24), pcs('gone1', 3), ctn('cone', 1, 12)]),
  ];
  const r = S.plan(orders, { today: '2026-12-16', findProduct: find, isOut: (p) => p.id === 'cone' });
  assert.strictEqual(r.basis.orders, 1);
  assert.strictEqual(r.add.find((x) => x.product.id === 'ice').ctnQty, 1);
  assert.deepStrictEqual(r.request.map((x) => x.product.id), ['cone']);
  assert.deepStrictEqual(r.gone, ['gone1']);
});

test('pieces bought past a carton are split; old orders outside the window dropped', () => {
  const orders = [ord('2025-01-01', [pcs('cone', 50)]), ord('2026-12-01', [pcs('cone', 30)])];
  const r = S.plan(orders, { today: '2026-12-16', findProduct: find });
  assert.strictEqual(r.basis.orders, 1);
  const cone = r.add[0];
  assert.strictEqual(cone.ctnQty, 2); assert.strictEqual(cone.pcsQty, 6);
});

test('cartons of a changed size: rounded to today\'s carton', () => {
  const r = S.plan([ord('2026-12-10', [ctn('ice', 3, 12)])], { today: '2026-12-16', findProduct: find });
  assert.strictEqual(r.add[0].ctnQty, 2); // 36 pcs ≈ 1.5 ctn of 24 → 2
});

test('only the last orders count, and only within the window', () => {
  const many = [];
  for (let i = 1; i <= 10; i++) many.push(ord(`2026-11-${String(i * 2).padStart(2, '0')}`, [pcs('stick', i)]));
  assert.strictEqual(S.recentOrders(many, '2026-12-01').length, S.MAX_ORDERS);
  // Every order older than the window: the newest one is still used.
  assert.strictEqual(S.recentOrders([ord('2024-01-01', [pcs('stick', 1)]), ord('2024-02-01', [pcs('stick', 1)])], '2026-12-16').length, 1);
  assert.strictEqual(S.usualGap(['2026-12-01']), null);
  assert.strictEqual(S.factorFor(null, 30), 1);
});

test('wired into the app: script, bundle, order screen', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('js/suggested-order.js') > 0 && html.indexOf('js/suggested-order.js') < html.indexOf('js/orders.js'));
  const build = read('build.js');
  assert.ok(build.includes("'js/suggested-order.js'"));
  assert.match(build, /\|suggested-order\|/);
  const orders = read('js/orders.js');
  assert.match(orders, /function ocSuggestedOrder\(/);
  assert.match(orders, /SuggestedOrder\.plan\(/);
  assert.match(orders, /onclick="ocSuggestedOrder\(\)"/);
});
