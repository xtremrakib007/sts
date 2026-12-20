const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../js/route-access.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const date = '2026-11-09'; // a Monday
const routes = [
  { id: 'north', name: 'North', repId: 'ali', days: [1, 4] },
  { id: 'south', name: 'South', repId: 'ali', days: [2] },
  { id: 'east', name: 'East', repId: 'bob', days: [1] },
  { id: 'west', name: 'West', repId: 'bob' },
];
const outlets = [
  { id: 'n1', name: 'N1', routeId: 'north' }, { id: 'n2', name: 'N2', routeId: 'north', deleted: true },
  { id: 's1', name: 'S1', routeId: 'south' },
  { id: 'e1', name: 'E1', routeId: 'east' }, { id: 'e2', name: 'E2', routeId: 'east', assignedRepId: 'ali' },
  { id: 'w1', name: 'W1', routeId: 'west' }, { id: 'w2', name: 'W2', routeId: 'west' },
  { id: 'x1', name: 'X1', createdBy: 'ali' },          // no route
  { id: 'x2', name: 'X2', createdBy: 'bob' },          // no route, someone else's
];
const ids = (v) => [...v.ids].sort();
const cards = (v) => v.routes.map((c) => c.route.id + ':' + c.outlets.map((o) => o.id).join(','));

test('mode: the owner\'s setting, default "their own routes"', () => {
  assert.equal(A.modeOf(null), 'mine');
  assert.equal(A.modeOf({ routeAccess: 'today' }), 'today');
  assert.equal(A.modeOf({ routeAccess: 'all' }), 'all');
  assert.equal(A.modeOf({ routeAccess: 'nonsense' }), 'mine');
});

test('day keys move along the calendar only', () => {
  assert.equal(A.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(A.addDays('2026-12-31', 1), '2027-01-01');
  assert.deepEqual(A.recentDates('2026-11-09'), ['2026-11-08', '2026-11-07', '2026-11-06']);
  assert.equal(A.weekStart('2026-11-09'), '2026-11-09'); // Monday
  assert.equal(A.weekStart('2026-11-15'), '2026-11-09'); // Sunday
  assert.equal(A.weekStart('2026-11-12'), '2026-11-09');
});

test('admins and the office see every route and outlet', () => {
  const v = A.view({ mode: 'today', restricted: false, routes, outlets, date, repId: 'boss' });
  assert.deepEqual(cards(v), ['east:e1,e2', 'north:n1', 'south:s1', 'west:w1,w2']);
  assert.deepEqual(ids(v), ['e1', 'e2', 'n1', 's1', 'w1', 'w2', 'x1', 'x2']);
});

test('"all": a rep sees every route', () => {
  const v = A.view({ mode: 'all', restricted: true, routes, outlets, date, repId: 'ali' });
  assert.equal(v.routes.length, 4);
  assert.ok(v.ids.has('w1') && v.ids.has('e1'));
  // Outlets without a route: only their own
  assert.deepEqual(v.loose.map((o) => o.id), ['x1']);
});

test('"mine": own routes, plus own outlets on other routes', () => {
  const v = A.view({ mode: 'mine', restricted: true, routes, outlets, date, repId: 'ali' });
  assert.deepEqual(cards(v), ['north:n1', 'east:e2', 'south:s1']);
  assert.deepEqual(ids(v), ['e2', 'n1', 's1', 'x1']);
});

test('"today": only the routes planned for the rep today', () => {
  const v = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali' });
  assert.deepEqual(cards(v), ['north:n1']);
  assert.equal(v.plannedToday, true);
  assert.deepEqual(ids(v), ['n1']);
  assert.deepEqual(v.loose, []);
  // Tuesday: South
  const t = A.view({ mode: 'today', restricted: true, routes, outlets, date: '2026-11-10', repId: 'ali' });
  assert.deepEqual(cards(t), ['south:s1']);
  // Nothing planned
  const s = A.view({ mode: 'today', restricted: true, routes, outlets, date: '2026-11-11', repId: 'ali' });
  assert.deepEqual(s.routes, []);
  assert.equal(s.plannedToday, false);
});

test('an approved request opens a route or single outlets for that day only', () => {
  const requests = [
    { repId: 'ali', date, status: 'approved', routeId: 'west' },
    { repId: 'ali', date, status: 'approved', routeId: 'east', outletIds: ['e1'] },
    { repId: 'ali', date, status: 'pending', routeId: 'south' },
    { repId: 'ali', date: '2026-11-08', status: 'approved', routeId: 'south' },
    { repId: 'bob', date, status: 'approved', outletIds: ['s1'] },
  ];
  const g = A.grantsFor(requests, 'ali', date);
  assert.deepEqual(g, { routeIds: ['west', 'east'], outletIds: ['e1'] });
  const v = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali', grants: { routeIds: ['west'], outletIds: ['e1'] } });
  assert.deepEqual(cards(v), ['north:n1', 'west:w1,w2']);
  assert.equal(v.routes.find((c) => c.route.id === 'west').opened, true);
  assert.equal(v.routes.find((c) => c.route.id === 'north').opened, false);
  assert.deepEqual(v.opened.map((o) => o.id), ['e1']);
  assert.deepEqual(ids(v), ['e1', 'n1', 'w1', 'w2']);
});

test('outlets visited lately stay open for orders, newest first', () => {
  const v = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali', recent: { w2: '2026-11-07', s1: '2026-11-08' } });
  assert.deepEqual(v.recent.map((o) => o.id), ['s1', 'w2']);
  assert.ok(v.ids.has('w2') && v.ids.has('s1'));
  assert.ok(!v.ids.has('w1'));
});

test('a route request needs a route or outlets, the day and a reason', () => {
  assert.match(A.requestError({ date, reason: 'Shop called' }), /route or at least one outlet/);
  assert.match(A.requestError({ routeId: 'west', date, reason: '' }), /why/);
  assert.match(A.requestError({ routeId: 'west', date: 'today', reason: 'Shop called' }), /day/);
  assert.match(A.requestError({ outletIds: Array(31).fill('x'), date, reason: 'Many shops' }), /At most 30/);
  assert.match(A.requestError({ routeId: 'west', date, reason: 'x'.repeat(201) }), /too long/);
  assert.equal(A.requestError({ routeId: 'west', date, reason: 'Covering for Bob' }), '');
  assert.equal(A.requestError({ outletIds: ['w1'], date, reason: 'Shop called' }), '');
  assert.equal(A.requestLabel({ routeName: 'West' }), 'West');
  assert.equal(A.requestLabel({ routeName: 'West', outletIds: ['w1'], outletNames: ['W1'] }), 'W1 (West)');
  assert.equal(A.requestLabel({ routeName: 'West', outletIds: ['w1', 'w2'] }), '2 outlets on West');
});

test('what the rep ticks becomes one request per route, and the outlets together', () => {
  const base = { repId: 'ali', date, reason: 'Covering', status: 'pending' };
  const r = A.buildRequests({ routeIds: ['west'], outletIds: ['w1', 'e1', 'e2', 'nope'], routes, outlets, base });
  assert.deepEqual(r.map((q) => [q.routeId, q.routeName, q.outletIds]), [['west', 'West', []], ['', 'East', ['e1', 'e2']]]);
  assert.equal(r[0].reason, 'Covering');
  const mixed = A.buildRequests({ routeIds: [], outletIds: ['e1', 'n1'], routes, outlets, base });
  assert.deepEqual(mixed.map((q) => [q.routeName, q.outletNames]), [['', ['E1', 'N1']]]);
  const many = Array.from({ length: 35 }, (_, i) => ({ id: 'm' + i, name: 'M' + i, routeId: 'west' }));
  assert.deepEqual(A.buildRequests({ outletIds: many.map((o) => o.id), routes, outlets: many, base }).map((q) => q.outletIds.length), [30, 5]);
  assert.equal(A.requestLabel(mixed[0]), '2 outlets');
});

test('weekly visits: one per rep per day per outlet', () => {
  const visits = [
    { outletId: 'n1', createdBy: 'ali', date: '2026-11-09' },
    { outletId: 'n1', createdBy: 'ali', date: '2026-11-09' }, // checked in twice the same day
    { outletId: 'n1', createdBy: 'bob', date: '2026-11-09' },
    { outletId: 'n1', createdBy: 'ali', date: '2026-11-11' },
    { outletId: 'n1', createdBy: 'ali', date: '2026-11-08' }, // last week
    { outletId: 's1', createdBy: 'ali', date: '2026-11-10' },
  ];
  const c = A.weekCounts(visits, '2026-11-09', '2026-11-15');
  assert.deepEqual(c.n1, { visits: 3, reps: 2, last: '2026-11-11' });
  assert.deepEqual(c.s1, { visits: 1, reps: 1, last: '2026-11-10' });
  assert.equal(A.countLabel(1), '1 visit this week');
  assert.equal(A.countLabel(3), '3 visits this week');
  assert.equal(A.countLabel(0), 'Not visited this week');
});

test('wired into the app', () => {
  const html = read('index.html');
  assert.ok(html.includes('<script src="js/route-access.js"></script>'));
  assert.ok(read('build.js').includes("'js/route-access.js'"));
  const orders = read('js/orders.js');
  assert.ok(orders.includes('RouteAccess.view('), 'New Order shows routes');
  const ui = read('js/route-access-ui.js');
  assert.ok(ui.includes("collection(SF.db,'routeRequests')") && ui.includes('RouteAccess.buildRequests('), 'reps can ask for routes and outlets');
  assert.ok(html.includes('<script src="js/route-access-ui.js"></script>') && read('build.js').includes("'js/route-access-ui.js'"));
  assert.match(html, /page:'routeAccess', +ico:'🔐', lbl:'Route permission'/, 'a tile on the home screen');
  assert.ok(html.includes('id="pageRouteAccess"') && read('js/ui.js').includes("if(pg==='routeAccess')loadRoutePermission();"));
  assert.ok(orders.includes('RouteAccess.weekCounts(') && read('js/outlets.js').includes('_outletWeekBadge(o.id)'), 'managers see visits this week');
  assert.ok(read('js/misc.js').includes('routeAccess:'), 'the owner chooses the routes reps see');
  // Rules: a rep sends only their own pending request; managers decide.
  const rules = read('firestore.rules');
  assert.match(rules, /match \/routeRequests\/\{id\}/);
});

test('reps have one Order tile: route → outlet → products, everything else inside it', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'js', 'orders.js'), 'utf8');
  assert.match(html, /page:'newOrder',\s+ico:'🛒', lbl:'Order',\s+roles:\[\.\.\.R_SALES\],\s+badgeId:'pendBadge', action:'openNewOrder'/);
  assert.match(html, /page:'orders',\s+ico:'📦', lbl:'Orders',\s+roles:\[\.\.\.R_ADMIN\],/, 'no separate Orders tile for reps');
  assert.match(html, /page:'routes',\s+ico:'🗺️',\s+lbl:'Routes',\s+roles:\[\.\.\.R_ADMIN\]\s/, 'no separate Routes tile for reps');
  assert.doesNotMatch(html.match(/page:'outlets',[^\n]*/)[0], /R_SALES/, 'no separate Outlets tile for reps');
  assert.match(html, /if \(t\.action && typeof window\[t\.action\] === 'function'\) \{ window\[t\.action\]\(\); return; \}/);
  // Inside the picker: their orders, a new outlet, the route and outlet lists
  assert.match(js, /box\.innerHTML=_ocPickTools\(\)\+search\+html;/);
  for (const s of ["ocLeaveTo('orders')", 'openNewOutlet()', "ocLeaveTo('routes')", "ocLeaveTo('outlets')"]) assert.ok(js.includes(s), s);
  assert.match(js, /function ocLeaveTo\(page\)\{closeOrderCatalog\(\);goPage\(page\);\}/);
  // Each outlet card: details, WhatsApp, directions, order
  assert.match(js, /onclick="viewOutlet\('\$\{escH\(o\.id\)\}'\)" title="Outlet details"/);
});

test('a rep asks only for their own routes and outlets, never another rep\'s', () => {
  const own = A.requestable({ routes, outlets, repId: 'ali' });
  assert.deepEqual([...own.routeIds].sort(), ['north', 'south']);
  assert.deepEqual([...own.outletIds].sort(), ['e2', 'n1', 's1', 'x1'], 'own routes, assigned to them, or made by them; not deleted');
  const bob = A.requestable({ routes, outlets, repId: 'bob' });
  assert.deepEqual([...bob.routeIds].sort(), ['east', 'west']);
  assert.deepEqual([...bob.outletIds].sort(), ['e1', 'e2', 'w1', 'w2', 'x2']);
  assert.equal(A.requestable({ routes, outlets, repId: '' }).routeIds.size, 0);
  assert.equal(A.requestable({ routes, outlets, repId: 'nobody' }).outletIds.size, 0);
  // The page lists only these, and New Order does not offer to ask for someone else's outlet.
  const ui = read('js/route-access-ui.js');
  assert.match(ui, /const own=RouteAccess\.requestable\(\{routes:allRoutes,outlets:allOutlets,repId:CU\.uid\}\)/);
  assert.match(ui, /allRoutes\.filter\(r=>own\.routeIds\.has\(r\.id\)/);
  assert.match(ui, /allOutlets\.filter\(o=>own\.outletIds\.has\(o\.id\)/);
  assert.match(read('js/orders.js'), /requestable\(\{routes:allRoutes,outlets:allOutlets,repId:CU\.uid\}\)\.outletIds\.has\(id\)/);
});

test('today list: planned routes first, then what was opened for today only', () => {
  const grants = { routeIds: ['west', 'north'], outletIds: ['e1', 'n1'] };
  const expect = { today: ['n1', 'w1+', 'w2+', 'e1+'], mine: ['n1', 'w1+', 'w2+', 'e1+'], all: ['n1', 'w1+', 'w2+', 'e1+'] };
  for (const mode of Object.keys(expect)) {
    const v = A.view({ mode, restricted: true, routes, outlets, date, repId: 'ali', grants });
    assert.deepEqual(A.todayList(v, grants).map((x) => x.outlet.id + (x.temp ? '+' : '')), expect[mode], mode);
  }
  // "mine": the rep's own South route opened on a Monday is added for today
  const own = { routeIds: ['south'], outletIds: [] };
  const m = A.view({ mode: 'mine', restricted: true, routes, outlets, date, repId: 'ali', grants: own });
  assert.deepEqual(A.todayList(m, own).map((x) => x.outlet.id + (x.temp ? '+' : '')), ['n1', 's1+']);
  // Outlets the rep opened from "All routes" today, once, and only if allowed
  assert.deepEqual(A.todayList(m, { added: ['x1', 'n1', 'w1', 'x1'] }).map((x) => x.outlet.id + (x.temp ? '+' : '')), ['n1', 'x1+']);
  // No extras: just the planned route; nothing planned: empty
  assert.deepEqual(A.todayList(A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali' })).map((x) => x.outlet.id), ['n1']);
  assert.deepEqual(A.todayList(A.view({ mode: 'today', restricted: true, routes, outlets, date: '2026-11-11', repId: 'ali' })), []);
  assert.deepEqual(A.todayList(null), []);
  // A route opened today keeps its route on each line
  const v = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali', grants });
  const w1 = A.todayList(v, grants).find((x) => x.outlet.id === 'w1');
  assert.equal(w1.route.id, 'west');
  assert.equal(w1.temp, true);
});
