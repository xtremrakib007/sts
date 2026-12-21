// Stop order and load sheet (js/load-order.js) and its wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../js/load-order.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('points and distances', () => {
  assert.deepEqual(L.point('3.1', 101.5), { lat: 3.1, lng: 101.5 });
  assert.equal(L.point(0, 0), null, 'unpinned');
  assert.equal(L.point(95, 1), null);
  assert.equal(L.point('', 1), null);
  assert.equal(L.point(null, 1), null);
  const d = L.km({ lat: 3.139, lng: 101.687 }, { lat: 4.597, lng: 101.090 }); // KL → Ipoh
  assert.ok(d > 165 && d < 180, String(d));
});

test('planning the stops', () => {
  const at = (lat, lng) => ({ lat, lng });
  const stops = [
    { id: 'far', name: 'Far', at: at(3.5, 101.5) }, { id: 'near', name: 'Near', at: at(3.1, 101.1) },
    { id: 'none', name: 'B none', at: null }, { id: 'mid', name: 'Mid', at: at(3.3, 101.3) },
    { id: 'near2', name: 'Near again', at: at(3.1, 101.1) }, { id: 'none2', name: 'A none', at: null },
  ];
  const p = L.plan(stops, at(3.0, 101.0));
  assert.deepEqual(p.order, ['near', 'near2', 'mid', 'far', 'none2', 'none'], 'nearest first, same outlet together, unpinned last by name');
  assert.deepEqual(p.noLocation, ['none2', 'none']);
  assert.ok(p.km > 70 && p.km < 80, String(p.km));
  // 2-opt fixes the zig-zag nearest-next makes
  const zig = [{ id: 'a', at: at(0.1, 1) }, { id: 'b', at: at(0.1, 2.05) }, { id: 'c', at: at(0.1, 0.5) }, { id: 'd', at: at(0.1, 3) }];
  assert.deepEqual(L.plan(zig, at(0.1, 0.9)).order, ['c', 'a', 'b', 'd'], 'back to the near end first, then outwards');
  const best = L.plan(zig, at(0.1, 0.9));
  assert.ok(best.km <= L.plan(zig.slice().reverse(), at(0.1, 0.9)).km + 1e-6, 'same answer whatever the input order');
  assert.deepEqual(L.plan([], null), { order: [], km: 0, noLocation: [] });
  assert.equal(L.plan([{ id: 'x', at: at(1, 1) }, { id: 'y', at: at(1, 2) }], null).order.length, 2, 'works without a depot');
});

test('moving a stop and the load sheet', () => {
  assert.deepEqual(L.move(['a', 'b', 'c'], 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(L.move(['a', 'b', 'c'], 'c', 1), ['a', 'b', 'c'], 'already last');
  assert.deepEqual(L.move(['a'], 'z', 1), ['a']);
  const s = L.loadSheet([
    { id: '1', customer: 'First', items: [{ name: 'Ice', qty: 2, unit: 'bag' }, { name: 'Fish', qty: 0 }] },
    { id: '2', customer: 'Second', items: [{ name: 'Ice', qty: 3, unit: 'bag' }] },
    { id: '3', outletName: 'Third', items: [{ productName: 'Prawn', qty: 1, unit: 'kg' }] },
  ]);
  assert.deepEqual(s.stops.map((x) => [x.loadNo, x.stopNo, x.customer]), [[1, 3, 'Third'], [2, 2, 'Second'], [3, 1, 'First']], 'last stop loaded first');
  assert.deepEqual(s.stops[2].lines, [{ name: 'Ice', qty: 2, unit: 'bag' }], 'nothing of 0');
  assert.deepEqual(s.totals, [{ name: 'Ice', unit: 'bag', qty: 5 }, { name: 'Prawn', unit: 'kg', qty: 1 }]);
  assert.equal(L.stopKey({ stopNo: 2 }), 2);
  assert.equal(L.stopKey({}), 9999);
  assert.equal(L.stopKey({ stopNo: 0 }), 9999);
});

test('wiring: planner, My Trips, rules, bundle', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/load-order\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /onclick="loStops\(\)"/);
  assert.match(p, /stopNo: i \+ 1, stopPlannedAt: now, stopPlannedBy: uid\(\)/);
  assert.match(p, /LoadOrder\.loadSheet\(L\.order\.map\(id => L\.rows\[id\]\)\)/);
  assert.match(read('js/deliveries.js'), /l\.sort\(\(a, b\) => LoadOrder\.stopKey\(a\) - LoadOrder\.stopKey\(b\)\)/);
  assert.match(read('index.html'), /<script src="js\/load-order\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/load-order\.js': 'vendor\/load-order\.js'/);
  const r = read('firestore.rules');
  assert.match(r, /'stopNo', 'stopPlannedAt', 'stopPlannedBy'\]\)/);
  assert.match(r, /configId == 'loadOrder' && isStsbDic\(\)\s*&& request\.resource\.data\.keys\(\)\.hasOnly\(\['depotLat', 'depotLng', 'updatedBy', 'updatedAt'\]\)/);
});
