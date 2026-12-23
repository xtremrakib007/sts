// 🎯 Targets by product line (js/targets.js byLine), the Sales App target
// card and form, and the ERP's Rep targets ranking for the Head of Sales.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const T = require('../js/targets');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const cat = { p1: 'Drinks', p2: 'Drinks', p3: 'Snacks', p4: 'Frozen' };
const lineOf = (pid) => cat[pid] || '';

test('line value: app lines after their discount, ERP lines as they are, free goods nothing', () => {
  assert.equal(T.lineValue({ pid: 'p1', price: 10, qty: 3 }), 30);
  assert.equal(T.lineValue({ pid: 'p1', _lineTotal: 50, discount: { type: 'percent', value: 10, amount: 5 } }), 45);
  assert.equal(T.lineValue({ pid: 'p1', price: 10, qty: 2, discount: 4 }), 16);
  assert.equal(T.lineValue({ productId: 'p1', price: 10, qty: 3, total: 27 }), 27);
  assert.equal(T.lineValue({ pid: 'p1', price: 10, qty: 3, free: true }), 0);
});

test('sales by product line against the line targets, with pace', () => {
  const orders = [
    { createdBy: 'r1', date: '2026-12-05', status: 'Confirmed', items: [{ pid: 'p1', price: 10, qty: 30 }, { pid: 'p3', price: 5, qty: 20 }] },
    { createdBy: 'r1', date: '2026-12-10', status: 'Delivered', items: [{ pid: 'p2', price: 20, qty: 10 }] },
    { createdBy: 'r1', date: '2026-12-11', status: 'Cancelled', items: [{ pid: 'p1', price: 10, qty: 100 }] },
    { createdBy: 'r2', date: '2026-12-11', status: 'Confirmed', items: [{ pid: 'p1', price: 10, qty: 100 }] },
    { createdBy: 'r1', date: '2026-11-30', status: 'Confirmed', items: [{ pid: 'p1', price: 10, qty: 100 }] },
  ];
  const ls = T.byLine({ orders, lines: { Drinks: 600, Snacks: 1000, Frozen: 0 }, month: '2026-12', today: '2026-12-21', uid: 'r1', lineOf });
  assert.deepEqual(ls.map((l) => [l.line, l.achieved, l.target, l.pct, l.pace]), [['Drinks', 500, 600, 83, 'on_track'], ['Snacks', 100, 1000, 10, 'behind']], 'Frozen has no target');
  assert.deepEqual(T.byLine({ orders, lines: {}, month: '2026-12', today: '2026-12-21', lineOf }), []);
  const team = T.byLine({ orders, lines: { Drinks: 1000 }, month: '2026-12', today: '2026-12-31', lineOf });
  assert.deepEqual([team[0].achieved, team[0].pace], [1500, 'done'], 'the whole team, the month over');
  const erp = [{ repId: 'r1', date: '2026-12-05', status: 'confirmed', total: 80, items: [{ productId: 'p3', total: 80 }] }, { repId: 'r1', date: '2026-12-06', status: 'cancelled', items: [{ productId: 'p3', total: 999 }] }];
  assert.equal(T.byLine({ orders: erp, lines: { Snacks: 100 }, month: '2026-12', today: '2026-12-21', uid: 'r1', lineOf })[0].achieved, 80, 'ERP orders: repId and lower-case cancelled');
  assert.equal(T.progress({ orders: erp, target: 100, month: '2026-12', today: '2026-12-21', uid: 'r1' }).achieved, 80);
});

test('wiring: Sales App form and card, ERP page, roles, rules', () => {
  const html = read('index.html');
  assert.match(html, /<div id="targetLines"/);
  const misc = read('js/misc.js');
  assert.match(misc, /const _tdata=\{userId,month,amount,(collect,)?lines,setBy:CU\.uid/);
  assert.match(misc, /SalesTargets\.byLine\(\{orders:_targetOrders,lines:isAdmin\(\)\?_targets\.allLines:_targets\.linesByUser\[CU\.uid\]/);
  const p = read('public/portal/index.html');
  assert.match(p, /repTargets: \(\) => window\.repTargetsPage\(\),/);
  assert.match(p, /<script defer src="\/vendor\/targets\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/targets\.js': 'vendor\/targets\.js'/);
  assert.match(p, /saleshead: \[[^\]]*'repTargets'/);
  assert.match(p, /await setDoc\(doc\(_db, 'targets', id\), data\);/);
  assert.match(p, /setDoc\(doc\(_db, 'zones', z, 'targets', id\), data\)/, 'zone copy for zoned reps');
  const R = require('../js/roles');
  assert.ok(R.PORTAL_MODES.head_of_sales.pages.includes('repTargets'));
  assert.ok(R.PORTAL_MODES.director.pages.includes('repTargets'));
  const rules = read('firestore.rules');
  assert.match(rules, /\|\| isStsbSalesHead\(\) \|\| isStsbDirector\(\) \|\| isStsbERPAdmin\(\);\s*allow write: if isSignedIn\(\) && _isAdminOrSub\(ud\(\)\) \|\| isStsbSalesHead\(\) \|\| isStsbERPAdmin\(\);/);
});
