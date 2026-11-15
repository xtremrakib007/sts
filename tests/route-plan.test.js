const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../js/route-plan.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const date = '2026-11-09'; // a Monday
const routes = [
  { id: 'north', name: 'North', repId: 'ali', days: [1, 4] },
  { id: 'south', name: 'South', repId: 'ali', days: [2] },
  { id: 'east', name: 'East', repId: 'bob', days: ['1'] },
  { id: 'west', name: 'West', repId: 'bob' },                 // no visit days
];
const outlets = [
  { id: 'a1', name: 'A1', routeId: 'north' }, { id: 'a2', name: 'A2', routeId: 'north' },
  { id: 'a3', name: 'A3', routeId: 'north' }, { id: 'a4', name: 'A4', routeId: 'north', deleted: true },
  { id: 's1', name: 'S1', routeId: 'south' },
  { id: 'e1', name: 'E1', routeId: 'east' }, { id: 'e2', name: 'E2', routeId: 'east' },
  { id: 'w1', name: 'W1', routeId: 'west' },
];
const day = {
  orders: [
    { outletId: 'a1', date, status: 'Confirmed', total: 120, createdBy: 'ali' },
    { outletId: 'a2', date, status: 'Cancelled', total: 50, createdBy: 'ali' },
    { outletId: 's1', date, status: 'Pending', total: 30, createdBy: 'ali' },     // off plan today
    { outletId: 'a3', date: '2026-11-08', status: 'Confirmed', createdBy: 'ali' }, // another day
  ],
  visits: [{ outletId: 'a2', date, reason: 'Shop closed', createdBy: 'ali' }],
  collections: [{ outletId: 'e1', date, amount: 80, createdBy: 'bob' }],
};

test('weekdays and routes planned for a day', () => {
  assert.equal(P.weekday('2026-11-09'), 1);
  assert.equal(P.weekday('2026-11-08'), 7);
  assert.deepEqual(P.routesOn(routes, date).map((r) => r.id), ['north', 'east']);
  assert.deepEqual(P.routesOn(routes, date, 'ali').map((r) => r.id), ['north']);
  assert.deepEqual(P.routeDays({ days: [1, 9, '3', 0] }), [1, 3]);
});

test('a rep\'s plan: what happened at each outlet today', () => {
  const p = P.planFor({ routes, outlets, activity: P.dayActivity({ ...day, date }), date, repId: 'ali' });
  assert.deepEqual(p.stops.map((s) => [s.outlet.id, s.state]), [['a1', 'ordered'], ['a2', 'no_order'], ['a3', 'todo']], 'deleted outlet left out');
  assert.deepEqual([p.planned, p.visited, p.ordered], [3, 2, 1]);
  assert.equal(p.stops[0].act.orderValue, 120);
  assert.equal(p.stops[1].act.noOrder, 'Shop closed');
});

test('compliance per rep for admins', () => {
  const rows = P.compliance({ routes, outlets, reps: [{ uid: 'ali', name: 'Ali' }, { uid: 'bob', name: 'Bob' }, { uid: 'cat', name: 'Cat' }], ...day, date });
  const r = Object.fromEntries(rows.map((x) => [x.rep.uid, x]));
  assert.deepEqual([r.ali.planned, r.ali.visited, r.ali.orders, r.ali.offPlan, r.ali.pct], [3, 2, 2, 1, 67]);
  assert.deepEqual(r.ali.missed.map((s) => s.outlet.id), ['a3']);
  assert.deepEqual([r.bob.planned, r.bob.visited, r.bob.pct], [2, 1, 50], 'a collection counts as a visit');
  assert.equal(r.cat, undefined, 'reps with no plan and no visits are left out');
  assert.deepEqual(rows.map((x) => x.rep.uid), ['bob', 'ali'], 'lowest compliance first');
});

test('wiring: visit days on routes, plan on the Routes page', () => {
  const html = read('index.html');
  assert.match(html, /<div id="routePlan"><\/div>/);
  assert.match(html, /<div id="rDays"/);
  assert.ok(html.indexOf('js/route-plan.js') < html.indexOf('js/routes.js'));
  assert.match(read('build.js'), /'js\/route-plan\.js',\s*'js\/routes\.js'/);
  const js = read('js/routes.js');
  assert.match(js, /days:_routeDaysPicked\(\),/);
  assert.match(js, /data\.repId=repIdVal\|\|null;/, 'a rep\'s new route is theirs');
  assert.match(js, /isAdmin\(\)\?_complianceHtml\(date,data\):_todayPlanHtml\(date,data\)/);
  assert.equal((read('firestore.rules').match(/hasOnly\(\['name','description','days','updatedAt'\]\)/g) || []).length, 2);
});

test('route performance over a period: planned outlet visits, visited, orders, compliance', () => {
  // 2026-11-16 is a Monday, 2026-11-18 a Wednesday.
  const routes = [{ id: 'r1', name: 'Mon route', repId: 'a', days: [1] }, { id: 'r2', name: 'Wed route', repId: 'a', days: [3] }, { id: 'r3', name: 'No days', repId: 'b' }];
  const outlets = [{ id: 'o1', routeId: 'r1' }, { id: 'o2', routeId: 'r1' }, { id: 'o3', routeId: 'r2' }, { id: 'o4', routeId: 'r1', status: 'inactive' }];
  const orders = [
    { outletId: 'o1', date: '2026-11-16', total: 100, status: 'Delivered', createdBy: 'a' },
    { outletId: 'o1', date: '2026-11-17', total: 40, status: 'Pending', createdBy: 'a' }, // not a planned day: sales count, visit does not
    { outletId: 'o2', date: '2026-11-16', total: 999, status: 'Cancelled', createdBy: 'a' },
  ];
  const visits = [{ outletId: 'o3', date: '2026-11-18', reason: 'Closed', createdBy: 'a' }];
  const rows = P.routePerformance({ routes, outlets, orders, visits, from: '2026-11-16', to: '2026-11-22' });
  const by = Object.fromEntries(rows.map((r) => [r.route.id, r]));
  assert.deepEqual([by.r1.outlets, by.r1.planDays, by.r1.planned, by.r1.visited, by.r1.orders, by.r1.sales, by.r1.pct], [2, 1, 2, 1, 2, 140, 50]);
  assert.deepEqual([by.r2.planned, by.r2.visited, by.r2.pct], [1, 1, 100]);
  assert.equal(by.r3.pct, null);
  assert.deepEqual(rows.map((r) => r.route.id), ['r1', 'r2', 'r3'], 'weakest first, never planned last');
});

test('compliance history: one row per day, newest first, per rep', () => {
  const routes = [{ id: 'r1', repId: 'a', days: [1] }];
  const outlets = [{ id: 'o1', routeId: 'r1' }, { id: 'o2', routeId: 'r1' }];
  const orders = [{ outletId: 'o1', date: '2026-11-16', total: 1, createdBy: 'a' }];
  const h = P.complianceHistory({ routes, outlets, reps: [{ uid: 'a' }], orders, from: '2026-11-16', to: '2026-11-17' });
  assert.deepEqual(h.map((d) => d.date), ['2026-11-17', '2026-11-16']);
  assert.deepEqual(h[1].byRep.a, { planned: 2, visited: 1, orders: 1, pct: 50 });
  assert.equal(h[0].byRep.a, undefined, 'no plan and no activity on Tuesday');
  assert.deepEqual(P.eachDay('2026-12-30', '2027-01-02'), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
});
