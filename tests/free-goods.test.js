// Free samples and display gifts (js/free-goods.js): value, allowance,
// checks before saving, ERP totals, and how the app, ERP, rules, stock and
// accounts use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../js/free-goods.js');
const SL = require('../functions/stock-ledger.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('value at selling price and the monthly allowance', () => {
  assert.equal(F.value([{ qty: 2, unitPrice: 4.5 }, { qty: 1, unitPrice: 10 }]), 19);
  const recs = [
    { by: 'r1', date: '2026-12-01', value: 100, status: 'approved' },
    { by: 'r1', date: '2026-12-05', value: 150, status: 'submitted' },
    { by: 'r1', date: '2026-12-06', value: 500, status: 'rejected' },
    { by: 'r1', date: '2026-11-30', value: 999, status: 'approved' },
    { by: 'r2', date: '2026-12-02', value: 80, status: 'approved' },
  ];
  assert.deepEqual(F.allowance(recs, 'r1', '2026-12', {}, 40), { used: 250, budget: 300, left: 50, after: 290, over: false });
  assert.equal(F.allowance(recs, 'r1', '2026-12', { monthlyPerRep: 200 }, 0).over, true);
  assert.equal(F.allowance([], 'r1', '2026-12', { monthlyPerRep: 0 }, 5).over, true, 'no allowance: everything goes to the office');
  assert.equal(F.budgetOf({ monthlyPerRep: '' }), F.DEFAULT_BUDGET);
});

test('checks before saving', () => {
  const ok = { outletId: 'o1', type: 'sample', lines: [{ pid: 'p1', name: 'Nuggets', qty: 2, unitPrice: 5 }] };
  assert.equal(F.validate({ ...ok, outletId: '' }).error, 'Choose the outlet');
  assert.equal(F.validate({ ...ok, type: 'bribe' }).error, 'Choose what kind of free goods');
  assert.equal(F.validate({ ...ok, lines: [] }).error, 'Add at least one product and quantity');
  assert.equal(F.validate({ ...ok, lines: [{ pid: 'p1', qty: 1.5, unitPrice: 1 }] }).error, 'Quantities must be whole pieces');
  assert.equal(F.validate({ ...ok, type: 'display' }, 0).error, 'Take a photo of the display');
  const r = F.validate({ ...ok, note: ' try it ' }).rec;
  assert.deepEqual(r, { outletId: 'o1', type: 'sample', lines: [{ pid: 'p1', name: 'Nuggets', qty: 2, unitPrice: 5 }], value: 10, note: 'try it' });
});

test('ERP totals: rejected ones do not count', () => {
  const S = F.summary([
    { by: 'r1', byName: 'Ali', outletId: 'o1', outletName: 'Kedai A', type: 'sample', value: 10, status: 'approved' },
    { by: 'r1', byName: 'Ali', outletId: 'o2', outletName: 'Kedai B', type: 'display', value: 30, status: 'submitted' },
    { by: 'r2', byName: 'Siti', outletId: 'o1', outletName: 'Kedai A', type: 'sample', value: 99, status: 'rejected' },
  ]);
  assert.equal(S.total, 40);
  assert.equal(S.waiting, 1);
  assert.deepEqual(S.reps.map((x) => [x.name, x.value, x.count]), [['Ali', 40, 2]]);
  assert.deepEqual(S.outlets.map((x) => x.name), ['Kedai B', 'Kedai A']);
  assert.equal(F.label('display'), '🏷️ Display gift');
});

test('stock and accounts: a stock-out booked to Marketing', () => {
  assert.equal(SL.MOVEMENT_TYPES.free_goods.sign, -1);
  assert.match(read('functions/accounting.js'), /free_goods: 6400/);
  assert.match(read('public/portal/index.html'), /free_goods:\{label:'Free samples \/ gifts',sign:-1,reason:true\}/);
});

test('the app, the ERP and the rules', () => {
  const html = read('index.html');
  assert.match(html, /id="freeNav"/);
  assert.ok(html.indexOf('js/free-goods.js') < html.indexOf('js/free-goods-ui.js'));
  assert.match(read('js/outlets.js'), /openFreeGoods\('\$\{o\.id\}'\)/);
  assert.match(read('build.js'), /\|free-goods\|free-goods-ui\|/);
  assert.match(read('build.js'), /'js\/free-goods\.js': 'vendor\/free-goods\.js'/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/free-goods\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /data-page="freeGoods"/);
  assert.match(portal, /requestStockMovement\(\{ type: 'free_goods'/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/freeGoods\/\{id\}/);
  assert.match(rules, /resource\.data\.by != request\.auth\.uid/);
});
