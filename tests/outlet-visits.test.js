const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../js/visit-proof.js'); // sets globalThis.VisitProof, used by rowsHtml
const OV = require('../js/outlet-visits.js');
const RP = require('../js/route-plan.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const SHOP = { id: 'o1', lat: 3.139, lng: 101.6869 };
const north = (m) => ({ lat: SHOP.lat + m / 111320, lng: SHOP.lng });

test('time spent', () => {
  assert.equal(OV.durationMin('2026-12-14T09:00:00Z', '2026-12-14T09:14:40Z'), 15);
  assert.equal(OV.durationMin('2026-12-14T09:00:00Z', '2026-12-14T08:00:00Z'), null, 'out before in');
  assert.equal(OV.durationMin('', '2026-12-14T08:00:00Z'), null);
  assert.equal(OV.fmtDuration(14), '14 min');
  assert.equal(OV.fmtDuration(65), '1 h 05 min');
  assert.equal(OV.fmtDuration(120), '2 h');
  assert.equal(OV.fmtDuration(null), '—');
});

test('check-out fields: only what the rules allow the rep to add', () => {
  const visit = { checkInAt: '2026-12-14T09:00:00Z' };
  const proof = { gps: { ...north(40), acc: 10, at: 'x', src: 'fresh' }, outletDistM: 40 };
  const f = OV.closeFields(visit, '2026-12-14T09:20:00Z', proof, '');
  assert.deepEqual(Object.keys(f).sort(), [...OV.OUT_FIELDS].sort());
  assert.equal(f.status, 'closed');
  assert.equal(f.durationMin, 20);
  assert.equal(f.outDistM, 40);
  assert.deepEqual(Object.keys(OV.autoCloseFields()).sort(), [...OV.OUT_FIELDS].sort());
  assert.equal(OV.autoCloseFields().status, 'auto_closed');
  const noGps = OV.closeFields(visit, '2026-12-14T09:20:00Z', { gps: null, gpsError: 'denied', outletDistM: null });
  assert.equal(noGps.outGps, null);
  assert.equal(noGps.outGpsError, 'denied');
  // The same fields the rules list.
  const rules = read('firestore.rules');
  const listed = rules.match(/function _outletVisitCheckOut\(\)[\s\S]*?\.hasOnly\(\[([^\]]+)\]\)/)[1].match(/'([^']+)'/g).map((x) => x.slice(1, -1));
  assert.deepEqual(listed.sort(), [...OV.OUT_FIELDS].sort());
});

test('check-out proof is judged like the check-in', () => {
  const VP = globalThis.VisitProof;
  const closed = { status: 'closed', ...OV.closeFields({ checkInAt: '2026-12-14T09:00:00Z' }, '2026-12-14T09:10:00Z', { gps: { ...north(3000), acc: 10 }, outletDistM: 3000 }) };
  assert.equal(VP.verdict(OV.outProofRec(closed), SHOP).status, 'away');
  assert.equal(OV.outProofRec({ status: 'open' }), null);
  assert.equal(VP.verdict(OV.outProofRec({ status: 'closed', outGps: null, outGpsError: 'x' }), SHOP).status, 'no_gps');
});

test('a visit left open from an earlier day is stale', () => {
  assert.equal(OV.isStale({ status: 'open', date: '2026-12-13' }, '2026-12-14'), true);
  assert.equal(OV.isStale({ status: 'open', date: '2026-12-14' }, '2026-12-14'), false);
  assert.equal(OV.isStale({ status: 'closed', date: '2026-12-13' }, '2026-12-14'), false);
});

test('summary per rep', () => {
  const s = OV.summary([
    { status: 'closed', durationMin: 10 }, { status: 'closed', durationMin: 30 },
    { status: 'auto_closed' }, { status: 'open' },
  ]);
  assert.deepEqual(s, { visits: 4, closed: 2, open: 1, notOut: 1, totalMin: 40, avgMin: 20 });
  assert.equal(OV.summary([]).avgMin, null);
});

test('admin table rows: times, badges, not checked out, escaping', () => {
  const html = OV.rowsHtml([
    { date: '2026-12-14', createdByName: 'Ali <b>', outletName: 'Kedai', outletId: 'o1', checkInAt: '2026-12-14T01:00:00Z',
      gps: { ...north(30), acc: 10 }, outletDistM: 30, status: 'closed', checkOutAt: '2026-12-14T01:25:00Z', durationMin: 25,
      outGps: { ...north(2000), acc: 10 }, outDistM: 2000 },
    { date: '2026-12-13', createdByName: 'Ali', outletName: 'Kedai', outletId: 'o1', checkInAt: '2026-12-13T01:00:00Z', gps: null, status: 'auto_closed' },
  ], () => SHOP);
  assert.match(html, /At outlet/);
  assert.match(html, /2\.0 km away/);
  assert.match(html, /25 min/);
  assert.match(html, /Not checked out/);
  assert.match(html, /No GPS/);
  assert.doesNotMatch(html, /<b>/);
});

test('without a signed-in rep: no buttons, no links', () => {
  assert.equal(OV.canUse(), false);
  assert.equal(OV.buttonHtml('o1'), '');
  assert.deepEqual(OV.linkFor('o1'), {});
  assert.equal(OV.current(), null);
});

test('route plan: a check-in counts as a visit', () => {
  const routes = [{ id: 'r1', name: 'R1', repId: 'rep', days: [1, 2, 3, 4, 5, 6, 7] }];
  const outlets = [{ id: 'o1', name: 'A', routeId: 'r1' }, { id: 'o2', name: 'B', routeId: 'r1' }];
  const date = '2026-12-14';
  const activity = RP.dayActivity({ checkins: [{ outletId: 'o1', date, createdBy: 'rep' }], date });
  const p = RP.planFor({ routes, outlets, activity, date, repId: 'rep' });
  assert.equal(p.routes.length, 1);
  assert.equal(p.stops.find((s) => s.outlet.id === 'o1').state, 'checked_in');
  assert.equal(p.stops.find((s) => s.outlet.id === 'o2').state, 'todo');
  assert.equal(p.visited, 1);
  const c = RP.compliance({ routes, outlets, reps: [{ uid: 'rep', name: 'Rep' }], orders: [], visits: [], collections: [],
    checkins: [{ outletId: 'o1', date, createdBy: 'rep' }], date });
  assert.equal(c[0].visited, 1);
  assert.equal(RP.visited(activity.o1), true);
  assert.equal(RP.dayActivity({ date }).o1, undefined, 'callers without check-ins still work');
});

test('wired into the app', () => {
  assert.match(read('index.html'), /<script src="js\/visit-proof\.js"><\/script>\n    <script src="js\/outlet-visits\.js"><\/script>/);
  assert.match(read('build.js'), /'js\/outlet-visits\.js',/);
  assert.match(read('js/core.js'), /'outletVisits'\]\);/, 'mirrored to the root copy for admins');
  assert.match(read('js/boot.js'), /OutletVisits\.restore\(\)/);
  assert.match(read('js/outlets.js'), /OutletVisits\.buttonHtml\(o\.id,'card'\)/);
  assert.match(read('js/routes.js'), /OutletVisits\.buttonHtml\(o\.id\)/);
  assert.match(read('js/routes.js'), /sfGet\('outletVisits'/);
  assert.match(read('js/misc.js'), /_monTab==='checkins'/);
  assert.match(read('index.html'), /switchMonTab\("checkins",this\)'>Outlet Visits</);
  assert.match(read('js/visit-proof.js'), /OutletVisits\.linkFor\(outletId\)/, 'orders, collections and NP visits link to the open visit');
  const rules = read('firestore.rules');
  assert.equal((rules.match(/match \/outletVisits\/\{visitId\}/g) || []).length, 2, 'zone and root copies');
});

test('check-out asks why there was no order, unless an order was taken or a reason given', () => {
  assert.equal(OV.needsNoOrderReason({ id: 'v1' }, false), true);
  assert.equal(OV.needsNoOrderReason({ id: 'v1' }, true), false, 'an order found on the server');
  assert.equal(OV.needsNoOrderReason({ id: 'v1', ordered: true }, false), false, 'an order taken here');
  assert.equal(OV.needsNoOrderReason({ id: 'v1', npId: 'n1' }, false), false, 'reason already given');
  assert.equal(OV.needsNoOrderReason(null, false), false);
  const ov = read('js/outlet-visits.js');
  assert.match(ov, /root\.openNPVisit\(v0\.outletId, \{\s*visitId: v0\.id,/);
  assert.match(ov, /where\('createdBy', '==', CU\.uid\), where\('outletVisitId', '==', v\.id\)/, 'orders made elsewhere count');
  assert.match(read('js/orders.js'), /OutletVisits\.markOrdered\(outletId\)/);
  const misc = read('js/misc.js');
  assert.match(misc, /function openNPVisit\(preselectedOutletId=null, opts=null\)/);
  assert.match(misc, /\['npOutlet','npDate'\]\.forEach\([^\n]*_npCheckout\?'none':''/, 'check-out asks only the reason');
  assert.match(misc, /if\(co\)data\.outletVisitId=co\.visitId;/);
  assert.match(misc, /co\.onSaved\(/);
  // The separate NP buttons are gone for people who check in.
  assert.ok(!read('index.html').includes('onclick="openNPVisit(null)"'));
  assert.match(read('js/outlets.js'), /isDeliveryMan\(\)\|\|OutletVisits\.canUse\(\)\?'':`<button class="olx-btn np"/);
  assert.match(read('js/routes.js'), /OutletVisits\.canUse\(\)\?'':`<button class="btn btn-ghost btn-xs" onclick="openNPVisit/);
});

test('the few days before today, by the calendar', () => {
  const OV = require('../js/outlet-visits.js');
  assert.deepEqual(OV.recentDays('2026-03-01', 3), ['2026-02-28', '2026-02-27', '2026-02-26']);
  assert.deepEqual(OV.recentDays('2027-01-01', 2), ['2026-12-31', '2026-12-30']);
});
