const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../js/order-sheet.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const orders = [
  { date: '2026-12-15', status: 'Delivered', items: [{ pid: 'rice', ctnQty: 2, pcsQty: 0, qty: 20, ctnSize: 10 }, { pid: 'oil', pcsQty: 6, qty: 6 }] },
  { date: '2026-12-01', status: 'Delivered', items: [{ pid: 'rice', ctnQty: 1, pcsQty: 5, qty: 15, ctnSize: 10 }] },
  { date: '2026-11-20', status: 'Cancelled', items: [{ pid: 'sugar', qty: 50 }] },
  { date: '2026-11-10', status: 'Delivered', items: [{ pid: 'rice', qty: 25 }, { pid: 'rice', qty: 99 }, { productId: 'tea', qty: 4 }] },
];

test('history: last order, average and how often, from the outlet\'s orders (not cancelled)', () => {
  const h = S.history(orders);
  assert.deepEqual(h.rice.last, { ctnQty: 2, pcsQty: 0, qty: 20, date: '2026-12-15' });
  assert.equal(h.rice.times, 3);
  assert.equal(h.rice.avg, 20, '(20 + 15 + 25) / 3; a product twice in one order counts once');
  assert.equal(h.rice.orders, 3);
  assert.equal(h.oil.times, 1);
  assert.equal(h.tea.last.qty, 4, 'older orders use productId');
  assert.equal(h.sugar, undefined, 'cancelled orders do not count');
  assert.deepEqual(S.history([]), {});
  // Only the last HISTORY_ORDERS orders
  const many = Array.from({ length: 10 }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, '0')}`, items: [{ pid: 'x', qty: i + 1 }] }));
  assert.equal(S.history(many).x.times, S.HISTORY_ORDERS);
  assert.equal(S.history(many).x.last.qty, 10);
  // Firestore timestamps as dates
  const ts = S.history([{ createdAt: { seconds: Date.UTC(2026, 11, 5, 4) / 1000 }, items: [{ pid: 'x', qty: 1 }] }]);
  assert.match(ts.x.last.date, /^2026-12-0[45]$/);
});

test('quantities as words', () => {
  assert.equal(S.qtyText(25, 10), '2 ctn + 5 pcs');
  assert.equal(S.qtyText(20, 10), '2 ctn');
  assert.equal(S.qtyText(5, 10), '5 pcs');
  assert.equal(S.qtyText(7, 1), '7 pcs');
  assert.equal(S.qtyText(0, 10), '—');
  assert.equal(S.lastText({ ctnQty: 1, pcsQty: 5, qty: 15 }, 10), '1 ctn + 5 pcs', 'as the rep typed it');
  assert.equal(S.lastText({ qty: 25 }, 10), '2 ctn + 5 pcs');
  assert.equal(S.lastText(null, 10), '');
});

test('sheet order: the outlet\'s usual products first (most often), then by category and name, out of stock last', () => {
  const products = [
    { id: 'zinc', name: 'Zinc soap', category: 'Cleaning' },
    { id: 'apple', name: 'Apple juice', category: 'Beverages' },
    { id: 'oil', name: 'Oil', category: 'Oils' },
    { id: 'rice', name: 'Rice', category: 'Grains' },
    { id: 'cola', name: 'Cola', category: 'Beverages' },
    { id: 'tea', name: 'Tea', category: 'Beverages' },
  ];
  const h = S.history(orders);
  const isOut = (p) => p.id === 'cola' || p.id === 'tea';
  assert.deepEqual(S.order(products, h, isOut).map((p) => p.id), ['rice', 'oil', 'tea', 'apple', 'zinc', 'cola']);
  assert.deepEqual(S.order(products, {}, () => false).map((p) => p.id), ['apple', 'cola', 'tea', 'zinc', 'rice', 'oil'], 'no history: category, name');
  assert.equal(products[0].id, 'zinc', 'the list given is not changed');
});

test('suggested quantities from a SuggestedOrder plan', () => {
  const plan = { add: [{ product: { id: 'rice' }, ctnQty: 2, pcsQty: 0 }, { product: { id: 'oil' }, ctnQty: 0, pcsQty: 6 }, { product: { id: 'x' }, ctnQty: 0, pcsQty: 0 }] };
  assert.deepEqual(S.suggestions(plan), { rice: { ctnQty: 2, pcsQty: 0 }, oil: { ctnQty: 0, pcsQty: 6 } });
  assert.deepEqual(S.suggestions(null), {});
  // Works with the real planner
  const SO = require('../js/suggested-order.js');
  const find = (pid) => ({ id: pid, name: pid, price: 1, ctnSize: 10 });
  const real = S.suggestions(SO.plan(orders, { today: '2026-12-20', findProduct: find, isOut: () => false }));
  assert.ok(real.rice && (real.rice.ctnQty || real.rice.pcsQty));
});

test('typed boxes: whole numbers, never negative, empty is 0', () => {
  assert.equal(S.cleanQty('3'), 3);
  assert.equal(S.cleanQty(' 4 '), 4);
  assert.equal(S.cleanQty('2.7'), 2);
  assert.equal(S.cleanQty('-5'), 0);
  assert.equal(S.cleanQty(''), 0);
  assert.equal(S.cleanQty('abc'), 0);
  assert.equal(S.cleanQty(null), 0);
  assert.equal(S.cleanQty('1000000'), 99999);
});

test('running order bar: lines, cartons and pieces, total after discounts, free goods, credit left', () => {
  const items = [
    { pid: 'rice', ctnQty: 2, pcsQty: 5, qty: 25, price: 2, _lineTotal: 48, discount: { amount: 3 } },
    { pid: 'oil', ctnQty: 0, pcsQty: 6, qty: 6, price: 7.5, _lineTotal: 45 },
  ];
  const s = S.summary({ items, requests: [{ pid: 'tea' }], free: [{ qty: 2 }, { qty: 1 }], credit: { limit: 500, available: 80 } });
  assert.deepEqual(s, { lines: 2, ctn: 2, pcs: 11, pieces: 31, gross: 93, discount: 3, total: 90, requested: 1, free: 3,
    creditLimit: 500, creditLeft: -10, overCredit: true });
  assert.equal(S.summaryText(s, (x) => 'RM ' + x.toFixed(2)), '2 lines · 2 ctn + 11 pcs · RM 90.00');
  const ok = S.summary({ items, credit: { limit: 500, available: 300 } });
  assert.equal(ok.creditLeft, 210);
  assert.equal(ok.overCredit, false);
  const nolimit = S.summary({ items, credit: { limit: 0, available: 0 } });
  assert.equal(nolimit.creditLeft, null, 'no credit limit: nothing to warn about');
  assert.equal(S.summaryText(S.summary({})), 'No products yet');
  assert.equal(S.summaryText(S.summary({ items: [{ qty: 1, pcsQty: 1, price: 1 }] })), '1 line · 1 pcs · 1.00');
});

test('the view the rep chose is remembered; grid by default', () => {
  assert.equal(S.viewOf('sheet'), 'sheet');
  assert.equal(S.viewOf('grid'), 'grid');
  assert.equal(S.viewOf(null), 'grid');
  assert.equal(S.viewOf('table'), 'grid');
});

test('wiring: the toggle, the sheet, the bar and the bundle', () => {
  const html = read('index.html');
  assert.match(html, /onclick="ocSetView\('grid'\)"/);
  assert.match(html, /onclick="ocSetView\('sheet'\)"/);
  assert.match(html, /<script src="js\/order-sheet\.js"><\/script>/);
  assert.ok(html.indexOf('js/order-sheet.js') < html.indexOf('js/orders.js'), 'loaded before orders.js');
  assert.match(html, /id="ocBarGo"/);
  const b = read('build.js');
  assert.match(b, /'js\/order-sheet\.js',/);
  assert.match(b, /\|suggested-order\|order-sheet\|/);
  const o = read('js/orders.js');
  assert.match(o, /localStorage\.setItem\('stfm_oc_view', _ocView\)/);
  assert.match(o, /if\(_ocSheetOn\(\)\)\{\n    list\.innerHTML=_ocSheetHtml\(/);
  assert.match(o, /_ocSheetOn\(\) \? _ocSheetHtml\(matches, true\)/);
  assert.match(o, /onchange="ocSheetQty\('\$\{escH\(p\.id\)\}'\)"/);
  assert.match(o, /enterkeyhint="next"/);
  // A typed quantity goes straight into the order through the same cart line as the grid (prices, promotions, price lists).
  const fn = o.slice(o.indexOf('function ocSheetQty'), o.indexOf('function _ocSheetKey'));
  assert.match(fn, /_ocSetItem\(p, ctn, pcs\)/);
  assert.match(fn, /ordRequests/);
  assert.match(o, /OrderSheet\.summary\(\{items:ordItems,requests:ordRequests,free:_ocFreeItems\(\),credit:/);
  assert.match(read('app.css'), /\.oc-sh-row\{/);
});
