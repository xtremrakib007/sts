// Route profit: what each delivery route earns against what it costs to
// deliver (js/route-profit.js = functions/route-profit.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../js/route-profit.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const order = (id, route, dm, day, total, extra = {}) => ({
  id, orderId: id, outletId: 'out-' + id, outletRoute: route, deliveryManId: dm,
  status: 'delivered', deliveredAt: day + 'T03:00:00.000Z', total, ...extra,
});
const facts = () => ({
  month: '2026-12',
  orders: [
    order('A', 'North', 'd1', '2026-12-02', 100),
    order('B', 'North', 'd1', '2026-12-02', 200),
    order('C', 'South', 'd1', '2026-12-03', 50),
    order('D', 'South', 'd2', '2026-12-03', 40, { urgentState: 'sent', urgentCharge: 60, urgentCost: 45 }),
    order('E', 'North', 'd1', '2026-11-30', 999), // last month
    order('F', 'North', 'd1', '2026-12-04', 500, { status: 'cancelled' }),
    order('G', 'North', 'd1', '2026-12-04', 500, { status: 'dispatched' }),
  ],
  ledger: [
    { type: 'sale', ref: 'A', value: -70 }, { type: 'sale', ref: 'B', value: -140 },
    { type: 'sale', ref: 'C', value: -35 }, { type: 'sale', ref: 'D', value: -28 }, { type: 'receive', ref: 'A', value: 500 },
  ],
  handovers: [{ by: 'd1', date: '2026-12-02', expenses: [{ kind: 'fuel', amount: 30 }] }],
  expenses: [
    { date: '2026-12-05', amount: 40, account: 6300 },
    { date: '2026-12-05', amount: 99, account: 6200 },
    { date: '2026-12-05', amount: 10, account: 6300, status: 'void' },
    { date: '2026-12-05', amount: 10, account: 6300, approval: { status: 'pending' } },
  ],
  payslips: [{ uid: 'd1', month: '2026-12', employerCost: 300 }, { uid: 'office', month: '2026-12', employerCost: 1000 }],
});

test('month helpers and local days', () => {
  assert.deepEqual(R.monthRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(R.monthRange('2026-2'), null);
  assert.equal(R.prevMonth('2026-01'), '2025-12');
  assert.equal(R.dayOf('2026-12-31T17:00:00.000Z'), '2027-01-01', 'Malaysia time by default');
  assert.equal(R.dayOf('2026-12-31T17:00:00.000Z', 0), '2026-12-31');
  assert.equal(R.routeOf({}), R.NO_ROUTE);
});

test('share keeps the total exactly', () => {
  const s = R.share(100, { a: 1, b: 1, c: 1 });
  assert.equal(Object.values(s).reduce((x, y) => x + y, 0), 100);
  assert.deepEqual(R.share(0, { a: 1 }), {});
  assert.deepEqual(R.share(10, {}), {});
});

test('each route: delivered value, cost of goods and the delivery costs', () => {
  const out = R.build(facts());
  const north = out.routes.find((r) => r.route === 'North');
  const south = out.routes.find((r) => r.route === 'South');
  assert.equal(north.drops, 2, 'only delivered orders in the month');
  assert.equal(north.sales, 300);
  assert.equal(north.cogs, 210);
  assert.equal(north.gross, 90);
  assert.equal(north.costs.road, 30, 'the handover that day went to the route driven that day');
  assert.equal(north.costs.vehicle, 20, '6300 expenses shared by drops; void, pending and other accounts left out');
  assert.equal(north.costs.pay, 200, 'pay shared by that person\'s drops; office staff not counted');
  assert.equal(north.cost, 250);
  assert.equal(north.costPerDrop, 125);
  assert.equal(north.marginPct, 30);
  assert.equal(north.minOrder, 420, 'cost per drop ÷ margin, rounded up to 10');
  assert.equal(north.losing, true);
  assert.equal(south.costs.rental, 45, 'rented transport for urgent orders');
  assert.equal(south.urgentCharges, 60);
  assert.equal(south.profit, 27 + 60 - 165);
  assert.equal(out.totals.drops, 4);
  assert.equal(out.totals.cost, 415);
  assert.deepEqual(out.losing.sort(), ['North', 'South']);
  assert.equal(out.routes[0].profit <= out.routes[1].profit, true, 'worst first');
});

test('costs with nowhere to go, and orders without a cost', () => {
  const f = facts();
  f.handovers.push({ by: 'nobody', date: '2026-12-09', expenses: [{ amount: 12 }] });
  f.expenses.push({ date: '2026-12-06', amount: 8, account: 6300, route: 'South' });
  f.ledger = f.ledger.filter((e) => e.ref !== 'C');
  const out = R.build(f);
  assert.equal(out.unallocated.road, 12);
  const south = out.routes.find((r) => r.route === 'South');
  assert.equal(south.costs.vehicle, 28, 'an expense naming the route goes to it');
  assert.equal(south.noCost, 1);
  const none = R.build({ month: '2026-12', orders: [], expenses: [{ date: '2026-12-01', amount: 5, account: 6300 }] });
  assert.equal(none.unallocated.vehicle, 5);
  assert.equal(none.totals.drops, 0);
  assert.throws(() => R.build({ month: 'x' }));
});

test('minimum orders: the Sales App warning and the saved form', () => {
  const cfg = { minOn: true, minOrders: { North: 420 } };
  assert.equal(R.belowMin(cfg, 'North', 300), 420);
  assert.equal(R.belowMin(cfg, 'North', 420), null);
  assert.equal(R.belowMin(cfg, 'South', 1), null);
  assert.equal(R.belowMin({ ...cfg, minOn: false }, 'North', 1), null);
  assert.equal(R.belowMin(null, 'North', 1), null);
  assert.deepEqual(R.cleanMinOrders({ North: '420', South: '', East: -5, West: 1e9, ' ': 3 }), { North: 420 });
  assert.equal(R.dashLine({ totals: { drops: 0 } }), null);
  assert.match(R.dashLine({ totals: { drops: 4, costPct: 12.5, costPerDrop: 9 }, losing: ['a'] }).text, /12\.5% of sales · 4 drops/);
});

test('the app, the server and the ERP copies are the same file', () => {
  assert.equal(read('functions/route-profit.js'), read('js/route-profit.js'));
  assert.match(read('build.js'), /'js\/route-profit\.js': 'vendor\/route-profit\.js'/);
  assert.match(read('index.html'), /<script src="js\/route-profit\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('public/portal/index.html'), /<script defer src="\/vendor\/route-profit\.js(?:\?v=\w+)?"><\/script>/);
});

test('the server works the month out nightly and on Refresh', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.routeProfitNightly = /);
  assert.match(idx, /await db\(\)\.doc\(`\$\{erp\.erpCol\('route_profit'\)\}\/\$\{month\}`\)\.set\(\{ \.\.\.R, at \}\);/);
  assert.match(idx, /const routes = \/\\\/route-profit\\\/\?\$\/\.test\(req\.path\);/);
  assert.match(idx, /'dic', 'finance', 'head_of_accounts', 'accounts_assistant'\]\.includes\(p\.role\)/);
  assert.match(idx, /col\('hr_payslips'\)\.where\('month', '==', month\)/);
});

test('rules: only the server writes the figures; the Director and Head of Accounts set minimums', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_route_profit\/\{month\} \{\s*allow read: if isStsbERPAdmin\(\) \|\| isStsbDirector\(\) \|\| isStsbFinance\(\) \|\| isStsbDic\(\);\s*allow write: if false;/);
  assert.match(rules, /configId == 'routeProfit' && \(isStfmUser\(\) \|\| isStsbFinance\(\) \|\| isStsbDirector\(\) \|\| isStsbDic\(\)\)/);
  assert.match(rules, /allow create, update: if configId == 'routeProfit' && \(isStsbDirector\(\) \|\| stsbActive\('head_of_accounts'\)\)/);
});

test('ERP page, Director Dashboard and the Sales App warning', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /window\.routeProfit = async function\(month\)/);
  assert.match(p, /routeProfit: \(\) => window\.routeProfit\(\),/);
  assert.equal((p.match(/data-page="routeProfit"/g) || []).length, 2, 'admin and DIC sidebars');
  assert.match(p, /tile\('Delivery cost', /);
  assert.match(p, /myJobsApi\/route-profit/);
  const roles = require('../js/roles.js');
  for (const r of ['dic', 'finance', 'head_of_accounts', 'director']) assert.ok(roles.PORTAL_MODES[r].pages.includes('routeProfit'), r);
  const o = read('js/orders.js');
  assert.match(o, /RouteProfit\.belowMin\(rpCfg,stopOutlet&&stopOutlet\.route,total\)/);
  assert.match(o, /window\.__SF\.doc\(db\(\),'stsb_config','routeProfit'\)/);
});
