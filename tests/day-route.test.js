// The rep's day on a map (js/day-route.js) and Today's plan wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const DR = require('../js/day-route.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const o = (id, lat, lng) => ({ id, name: id.toUpperCase(), lat, lng });
const stops = [
  { outlet: o('far', 3.3, 101.9), state: 'todo' },
  { outlet: o('done', 3.1, 101.6), state: 'ordered' },
  { outlet: o('near', 3.11, 101.61), state: 'todo' },
  { outlet: o('mid', 3.2, 101.75), state: 'todo' },
  { outlet: o('nopin', '', ''), state: 'todo' },
];

test('visiting order from where the rep is', () => {
  const r = DR.order(stops, { lat: 3.1, lng: 101.6 });
  assert.deepEqual(r.order, ['done', 'near', 'mid', 'far', 'nopin']);
  assert.deepEqual(r.stopNo, { near: 1, mid: 2, far: 3, nopin: 4 }, 'no pin: last');
  assert.deepEqual(r.noLocation, ['nopin']);
  assert.ok(r.todoKm > 40 && r.todoKm < 50, String(r.todoKm));
  assert.deepEqual(DR.order([], null).order, []);
});

test('time for what is left', () => {
  assert.deepEqual(DR.timing(30, 4, '14:10'), { drive: 60, visit: 60, mins: 120, ends: '16:10' });
  assert.equal(DR.timing(15, 0, '').ends, '');
  assert.equal(DR.timing(300, 20, '22:00').ends, 'after midnight');
  assert.equal(DR.timing(10, 2, '08:00', { speed: 60, stopMin: 5 }).mins, 20);
  assert.equal(DR.hm(125), '2 h 5 min');
  assert.equal(DR.hm(40), '40 min');
});

test('Google Maps legs of up to 9 waypoints', () => {
  const pts = Array.from({ length: 12 }, (_, i) => ({ lat: 3 + i / 100, lng: 101 }));
  const l = DR.mapsLinks({ lat: 2.9, lng: 101 }, pts);
  assert.equal(l.length, 2);
  assert.match(l[0], /origin=2\.9,101&waypoints=3,101%7C3\.01,101/);
  assert.match(l[0], /destination=3\.09,101/);
  assert.equal((l[0].match(/%7C/g) || []).length, 8, '9 waypoints');
  assert.match(l[1], /destination=3\.11,101&origin=3\.09,101&waypoints=3\.1,101$/);
  assert.deepEqual(DR.mapsLinks(null, [{ lat: '', lng: '' }]), []);
});

test('the map and visits off the plan', () => {
  const pins = [{ id: 'a', lat: 3.1, lng: 101.6, n: 1, state: 'todo', name: 'A <b>' }, { id: 'b', lat: 3.2, lng: 101.7, n: 0, state: 'ordered', name: 'B' }, { id: 'c', lat: '', lng: '' }];
  const s = DR.svg(pins, { lat: 3.0, lng: 101.5 });
  assert.match(s, /^<svg /);
  assert.equal((s.match(/<circle /g) || []).length, 3, 'two stops and you');
  assert.match(s, /A &lt;b&gt;/);
  assert.match(s, /#16a34a/);
  assert.match(s, /<polyline/);
  assert.equal(DR.svg([], null), '');
  const act = { x: { by: new Set(['u1']) }, y: { by: new Set(['u2']) }, a: { by: new Set(['u1']) } };
  assert.deepEqual(DR.offPlan(act, ['a'], 'u1'), ['x']);
});

test('wiring', () => {
  const r = read('js/routes.js');
  assert.match(r, /const dr=typeof DayRoute!=='undefined'\?DayRoute\.order\(p\.stops,here\):null;/);
  assert.match(r, /Visited off the plan/);
  const html = read('index.html');
  assert.ok(html.indexOf('js/day-route.js') > html.indexOf('js/load-order.js'));
  assert.match(read('build.js'), /'js\/day-route\.js',/);
});
