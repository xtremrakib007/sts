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

test('today\'s outlets: planned routes first, then what was opened for today only', () => {
  const opened = { routeIds: ['west'], outletIds: ['e1'] };
  // "today": North is planned on Monday; West and E1 were opened by an admin
  const t = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali', grants: opened });
  const line = (l) => l.map((x) => x.outlet.id + (x.temp ? '+' : ''));
  assert.deepEqual(line(A.todayList(t, opened)), ['n1', 'w1+', 'w2+', 'e1+']);
  assert.equal(A.todayList(t).find((x) => x.outlet.id === 'w1').route.id, 'west', 'each outlet keeps its route');
  assert.equal(A.todayList(t).find((x) => x.outlet.id === 'e1').route, null, 'a single outlet opened has no route card');
  // "mine": West is Bob's, so the admin's grant marks it opened. "all": every
  // route is shown anyway, so an approved request counts only through extra.
  for (const mode of ['mine', 'all']) {
    const v = A.view({ mode, restricted: true, routes, outlets, date, repId: 'ali', grants: opened });
    assert.deepEqual(line(A.todayList(v)), mode === 'mine' ? ['n1', 'w1+', 'w2+', 'e1+'] : ['n1'], mode + ' without extras');
    assert.deepEqual(line(A.todayList(v, opened)), ['n1', 'w1+', 'w2+', 'e1+'], mode + ' with extras');
  }
  // "mine": the rep's own South route, opened on a Monday, joins today's list
  const m = A.view({ mode: 'mine', restricted: true, routes, outlets, date, repId: 'ali' });
  assert.deepEqual(line(A.todayList(m, { routeIds: ['south'], outletIds: ['x1'] })), ['n1', 's1+', 'x1+']);
  // A planned outlet stays "today's route" even when it is also opened
  assert.deepEqual(line(A.todayList(m, { routeIds: ['north'], outletIds: ['n1'] })), ['n1']);
});

test('today\'s outlets list only what the rep may order for', () => {
  const v = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali' });
  // West and E1 are not open in "today" without a grant: extras cannot add them
  assert.deepEqual(A.todayList(v, { routeIds: ['west'], outletIds: ['e1', 'w1', 'nope'] }).map((x) => x.outlet.id), ['n1']);
  // Visited lately is open, so an outlet checked in at today can join
  const r = A.view({ mode: 'today', restricted: true, routes, outlets, date, repId: 'ali', recent: { s1: date } });
  assert.deepEqual(A.todayList(r, { outletIds: ['s1'] }).map((x) => x.outlet.id + (x.temp ? '+' : '')), ['n1', 's1+']);
  // Deleted outlets never show; nothing planned and nothing opened: empty
  assert.ok(!A.todayList(v).some((x) => x.outlet.id === 'n2'));
  assert.deepEqual(A.todayList(A.view({ mode: 'today', restricted: true, routes, outlets, date: '2026-11-11', repId: 'ali' })), []);
  assert.deepEqual(A.todayList(null), []);
});

test('what the rep opens is kept for that day only', () => {
  let saved = A.addToday(null, date, { routeId: 'south' });
  saved = A.addToday(saved, date, { outletId: 'x1' });
  saved = A.addToday(saved, date, { outletId: 'x1' }); // twice is once
  assert.deepEqual(saved, { date, routeIds: ['south'], outletIds: ['x1'] });
  assert.deepEqual(A.addedFor(saved, date), { routeIds: ['south'], outletIds: ['x1'] });
  // The next day it is gone, and a new day starts empty
  assert.deepEqual(A.addedFor(saved, '2026-11-10'), { routeIds: [], outletIds: [] });
  assert.deepEqual(A.addToday(saved, '2026-11-10', { outletId: 'n1' }), { date: '2026-11-10', routeIds: [], outletIds: ['n1'] });
  // ✕ takes one off
  assert.deepEqual(A.removeToday(saved, date, { routeId: 'south' }), { date, routeIds: [], outletIds: ['x1'] });
  assert.deepEqual(A.removeToday(saved, date, { outletId: 'x1' }), { date, routeIds: ['south'], outletIds: [] });
  // Bad saves count as nothing; the list is capped
  assert.deepEqual(A.addedFor({ date, routeIds: 'south', outletIds: [1, '', 'ok'] }, date), { routeIds: [], outletIds: ['ok'] });
  let many = null;
  for (let i = 0; i < 60; i++) many = A.addToday(many, date, { outletId: 'o' + i });
  assert.equal(many.outletIds.length, 50);
  assert.equal(many.outletIds[49], 'o59', 'the newest are kept');
});

test('New Order opens on today\'s outlets for sales reps', () => {
  const js = read('js/orders.js');
  assert.match(js, /let _ocPick=\{route:null,q:'',mode:'today'\};/);
  assert.match(js, /_ocPick=\{route:null,q:'',mode:'today'\};\n  _ocShowPick\(true\);/, 'each new order opens on today');
  assert.match(js, /else if\(_ocPick\.mode!=='routes'&&\(list=_ocTodayList\(v\)\.filter\(x=>ok\(x\.outlet\)\)\)\.length\)\{\n    html=_ocTodayHtml\(list\);/);
  assert.match(js, /if\(!_ocRestricted\(\)\|\|!v\)return\[\];/, 'admins keep the route cards');
  assert.ok(js.includes('RouteAccess.todayList(v,{routeIds:[...g.routeIds,...a.routeIds],outletIds:[...g.outletIds,...a.outletIds,...visited]})'));
  assert.ok(js.includes('<div class="ol-grid">${rows.map(_ocTodayCard).join(\'\')}</div>'), 'outlet cards');
  assert.match(js, /return outletCardHtml\(o,\{due:_ocDueOf\(o\.id\),km,temp:x\.temp,onCard:'',/, 'the Outlets page card; tapping it does not start an order');
  // Opening a route or an outlet adds it for today
  assert.match(js, /onclick="ocOpenRoute\('\$\{escH\(c\.route\.id\)\}'\)"/);
  assert.match(js, /if\(c&&!c\.planned\)_ocAddToday\(\{routeId:id\}\);/);
  assert.match(js, /if\(!_ocTodayList\(_ocAccess\)\.some\(x=>x\.outlet\.id===id\)\)_ocAddToday\(\{outletId:id\}\);/);
  assert.match(js, /RouteAccess\.addToday\(_ocAddedSaved\(\),todayStr\(\),add\)/);
  assert.match(js, /RouteAccess\.addedFor\(_ocAddedSaved\(\),todayStr\(\)\)/, 'read back for today only');
  assert.ok(js.includes("_ocViewSeg('today')") && js.includes("_ocViewSeg('routes')"), 'switch between today and all routes');
});

test('New Order: only the Order button starts an order; a photo opens full screen', () => {
  const js = read('js/orders.js');
  const tile = js.slice(js.indexOf('function _ocTodayCard('), js.indexOf('let _ocDue='));
  const row = js.slice(js.indexOf('function _ocOutletCard('), js.indexOf('function _ocPickCss('));
  for (const [name, src] of [['today card', tile], ['route outlet row', row]]) {
    assert.equal((src.match(/ocPickOutlet\(/g) || []).length, 1, name + ': one way to order');
    assert.match(src, /<button[^>]*onclick="ocPickOutlet\(/, name + ': on the Order button');
  }
  assert.match(row, /onclick="openOutletPhoto\(/, 'route outlet row: photo opens full screen');
  const card = read('js/outlets.js');
  const shared = card.slice(card.indexOf('function outletCardHtml('), card.indexOf('function _inOutletZone('));
  assert.match(shared, /onclick="event\.stopPropagation\(\);openOutletPhoto\('\$\{id\}','\$\{which\}'\)"/, 'card photos open full screen');
  assert.match(shared, /opt\.onCard\?` onclick="\$\{opt\.onCard\}"`:' style="cursor:default"'/, 'the card is tapped only when asked');
  assert.ok(/^function openOutletPhoto\(id,which\)\{/m.test(read('js/outlets.js')), 'the photo viewer of the Outlets page');
});

test('one outlet card for the Outlets page and New Order', () => {
  const outlets = read('js/outlets.js'), js = read('js/orders.js'), css = read('app.css');
  assert.match(outlets, /return outletCardHtml\(o,\{due:outletDue\(o,orders,cols\),/, 'Outlets page');
  assert.match(outlets, /onCard:`viewOutlet\('\$\{escH\(o\.id\)\}'\)`/, 'tapping an Outlets page card opens the details');
  assert.ok(js.includes('_ocDue.map=Object.fromEntries(outs.map(o=>[o.id,outletDue(o,orders,cols)]));'), 'New Order shows the same due');
  assert.match(js, /SF\.where\('outletId','in',ids\)/, 'dues read 30 outlets at a time');
  assert.match(js, /\$\{isDeliveryMan\(\)\|\|OutletVisits\.canUse\(\)\?'':`<button class="olx-btn np"/, 'NP visit on New Order too');
  // The name sits below the photo, never under it
  assert.ok(css.includes('.olx-head{display:flex;align-items:flex-start;gap:12px;padding:0 14px;margin-top:-28px;position:relative;z-index:1}'));
  assert.ok(css.includes('.olx-title{flex:1;min-width:0;padding-top:34px}'));
  assert.ok(css.includes('-webkit-line-clamp:2'), 'long names wrap to two lines');
});

test('outlet due: orders less payments, plus an approved opening balance, less write-offs', () => {
  const src = read('js/outlets.js');
  const fn = src.slice(src.indexOf('function outletDue('), src.indexOf('// One outlet card'));
  const outletDue = new Function('payCounts', 'outletWrittenOff', fn + 'return outletDue;')(
    (c) => !['rejected', 'void'].includes(String(c.status || '')), (o) => Number(o.writtenOff) || 0);
  const orders = [{ outletId: 'a', total: 100 }, { outletId: 'a', total: 50, status: 'Cancelled' }, { outletId: 'b', total: 70 }];
  const cols = [{ outletId: 'a', amount: 30 }, { outletId: 'a', amount: 40, status: 'rejected' }];
  assert.equal(outletDue({ id: 'a' }, orders, cols), 70);
  assert.equal(outletDue({ id: 'a', balanceStatus: 'approved', openingBalance: 20, writtenOff: 10 }, orders, cols), 80);
  assert.equal(outletDue({ id: 'a', balanceStatus: 'pending', openingBalance: 20 }, orders, cols), 70);
  assert.equal(outletDue({ id: 'b' }, orders, [{ outletId: 'b', amount: 99 }]), 0, 'never below zero');
});
