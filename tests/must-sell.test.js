const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../js/must-sell.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const cfg = {
  items: [
    { pid: 'cola', name: 'Cola', minQty: 12 },                                      // every outlet
    { pid: 'chips', name: 'Chips', types: ['mini_market', 'supermarket'] },         // groceries only
    { pid: 'newtea', name: 'New Tea', from: '2026-12-01', to: '2026-12-31', note: 'Launch' },
    { pid: 'cola', name: 'Cola again' },                                            // duplicate: dropped
    { name: 'no product' },                                                         // junk: dropped
  ],
};
const shop = { id: 'o1', category: 'mini_market' };
const cafe = { id: 'o2', category: 'restaurant' };

test('the list: one entry per product, minimum at least 1, dates kept only when valid', () => {
  const c = M.clean(cfg);
  assert.deepEqual(c.items.map((x) => [x.pid, x.minQty]), [['cola', 12], ['chips', 1], ['newtea', 1]]);
  assert.deepEqual(c.items[1].types, ['mini_market', 'supermarket']);
  assert.equal(c.items[2].note, 'Launch');
  assert.equal(M.clean({ items: [{ pid: 'a', from: 'soon' }] }).items[0].from, undefined);
  assert.deepEqual(M.clean(null), { items: [] });
  assert.equal(M.clean({ items: Array.from({ length: 60 }, (_, i) => ({ pid: 'p' + i })) }).items.length, M.MAX_ITEMS);
});

test('editor checks', () => {
  assert.equal(M.itemError({ minQty: 1 }), 'Choose a product');
  assert.match(M.itemError({ pid: 'a', minQty: 0 }), /at least 1/);
  assert.match(M.itemError({ pid: 'a', minQty: 1, from: '2026-12-10', to: '2026-12-01' }), /before the start/);
  assert.equal(M.itemError({ pid: 'a', minQty: 2, from: '2026-12-01', to: '2026-12-10' }), '');
});

test('which items apply: outlet type and dates', () => {
  assert.deepEqual(M.forOutlet(cfg, shop, '2026-12-20').map((x) => x.pid), ['cola', 'chips', 'newtea']);
  assert.deepEqual(M.forOutlet(cfg, cafe, '2026-12-20').map((x) => x.pid), ['cola', 'newtea']);
  assert.deepEqual(M.forOutlet(cfg, cafe, '2027-01-02').map((x) => x.pid), ['cola']);
  // The legacy "type" field counts too
  assert.deepEqual(M.forOutlet(cfg, { type: 'supermarket' }, '2027-01-02').map((x) => x.pid), ['cola', 'chips']);
});

test('order status, the bar and what the order keeps', () => {
  const list = M.forOutlet(cfg, shop, '2026-12-20');
  const items = [{ pid: 'cola', qty: 6 }, { pid: 'chips', qty: 3 }, { pid: 'cola', qty: 6, free: true }];
  const st = M.status(list, items, [{ pid: 'newtea' }]);
  // Cola: 6 of 12 (free pieces do not count) · Chips met · New Tea only requested
  assert.deepEqual(st.rows.map((r) => [r.pid, r.qty, r.met, r.requested]), [['cola', 6, false, false], ['chips', 3, true, false], ['newtea', 0, false, true]]);
  assert.equal(M.barText(st), '⭐ Must-sell 1/3');
  assert.deepEqual(st.missing.map((r) => r.pid), ['cola']);
  assert.deepEqual(M.unexplained(st, {}).map((r) => r.pid), ['cola']);
  assert.deepEqual(M.unexplained(st, { cola: 'no_space' }), []);
  assert.deepEqual(M.unexplained(st, { cola: 'made-up' }).map((r) => r.pid), ['cola']);
  assert.deepEqual(M.record(st, { cola: 'no_space', chips: 'price' }), {
    due: [{ pid: 'cola', name: 'Cola', min: 12 }, { pid: 'chips', name: 'Chips', min: 1 }, { pid: 'newtea', name: 'New Tea', min: 1 }],
    met: ['chips'], requested: ['newtea'], skipped: [{ pid: 'cola', reason: 'no_space' }],
  });
  assert.equal(M.record(M.status([], items), {}), null);
  assert.equal(M.barText(M.status([], items)), '');
});

test('report: coverage by rep, route and product, and reasons', () => {
  const due = [{ pid: 'cola', name: 'Cola' }, { pid: 'chips', name: 'Chips' }];
  const orders = [
    { repId: 'ali', repName: 'Ali', outletRoute: 'North', mustSell: { due, met: ['cola', 'chips'], skipped: [] } },
    { repId: 'ali', repName: 'Ali', outletRoute: 'North', mustSell: { due, met: ['cola'], skipped: [{ pid: 'chips', reason: 'no_space' }] } },
    { repId: 'bob', repName: 'Bob', outletRoute: 'South', mustSell: { due, met: [], skipped: [{ pid: 'cola', reason: 'price' }, { pid: 'chips', reason: 'no_space' }] } },
    { repId: 'bob', repName: 'Bob', appStatus: 'Cancelled', mustSell: { due, met: [] } },   // cancelled: not counted
    { repId: 'cy', repName: 'Cy' },                                                          // no must-sell
  ];
  const R = M.report(orders);
  assert.equal(R.orders, 3);
  assert.equal(R.due, 6);
  assert.equal(R.met, 3);
  assert.equal(R.pct, 50);
  assert.deepEqual(R.reps.map((b) => [b.label, b.pct]), [['Bob', 0], ['Ali', 75]]);   // worst first
  assert.deepEqual(R.routes.map((b) => [b.label, b.met, b.due]), [['South', 0, 2], ['North', 3, 4]]);
  assert.deepEqual(R.products.map((p) => [p.label, p.met, p.due, p.topReason]), [['Chips', 1, 3, 'No shelf space'], ['Cola', 2, 3, 'Price too high']]);
  assert.deepEqual(R.reasons, [{ key: 'no_space', label: 'No shelf space', count: 2 }, { key: 'price', label: 'Price too high', count: 1 }]);
  assert.equal(M.report([]).pct, null);
});

test('wiring: Sales App, ERP sync, rules and the ERP report', () => {
  const js = read('js/orders.js');
  const html = read('index.html');
  const portal = read('public/portal/index.html');
  const rules = read('firestore.rules');
  assert.match(html, /<script src="js\/must-sell\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /<script src="js\/must-sell-ui\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /onclick="openMustSell\(\)">⭐ Must-sell<\/button>/);
  assert.match(read('build.js'), /'js\/must-sell\.js': 'vendor\/must-sell\.js'/);
  // The order keeps mustSell; missing items without a reason are asked about
  assert.match(js, /\.\.\.\(mustRec\?\{mustSell:mustRec\}:\{\}\)/);
  assert.match(js, /MustSell\.unexplained\(mustSt,_mustWhy\)/);
  // The ERP copy carries it
  const sync = require('../functions/erp-sync.js');
  const ms = { due: [{ pid: 'cola', name: 'Cola', min: 1 }], met: ['cola'], skipped: [] };
  const out = sync.buildErpOrder({ order: { id: 'ORD-1', items: [], mustSell: ms }, docId: 'd1', nowIso: 'now' });
  assert.deepEqual(out.mustSell, ms);
  assert.equal(sync.buildErpOrder({ order: { id: 'ORD-2', items: [] }, docId: 'd2', nowIso: 'now' }).mustSell, undefined);
  // Rules: admins write the list, with its own fields only
  assert.match(rules, /docId == 'mustSell' && \(_isAdmin\(ud\(\)\) \|\| isStsbERPAdmin\(\)\)[\s\S]{0,120}hasOnly\(\['items', 'updatedBy', 'updatedByName', 'updatedAt'\]\)/);
  assert.match(rules, /'subscription', 'mustSell'\]/);
  // ERP page
  assert.match(portal, /<script defer src="\/vendor\/must-sell\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /data-page="mustSell"/);
  assert.match(portal, /mustSell: \(\) => window\.mustSellPage\(\)/);
  assert.match(read('js/roles.js'), /head_of_sales: \{ mode: 'saleshead', pages: \[[^\]]*'mustSell'/);
});
