const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../js/visit-proof.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const SHOP = { lat: 3.139, lng: 101.6869 };
// ~1 m of latitude is 1/111320 degree
const north = (m) => ({ lat: SHOP.lat + m / 111320, lng: SHOP.lng });

test('distance in metres', () => {
  assert.equal(Math.round(V.distanceM(SHOP.lat, SHOP.lng, north(100).lat, SHOP.lng)), 100);
  assert.equal(V.distanceTo(north(250), SHOP), 250);
  assert.equal(V.distanceTo(north(250), { lat: null, lng: null }), null);
  assert.equal(V.distanceTo(north(250), { lat: 0, lng: 0 }), null, '0,0 is not a pin');
  assert.equal(V.distanceTo(north(250), { lat: '3.139', lng: '101.6869' }), 250, 'pins saved as text still work');
});

test('verdict: at, near, away, with GPS error allowed up to 100 m', () => {
  assert.equal(V.verdict({ gps: { ...north(80), acc: 10 } }, SHOP).status, 'at');
  assert.equal(V.verdict({ gps: { ...north(200), acc: 10 } }, SHOP).status, 'near');
  assert.equal(V.verdict({ gps: { ...north(200), acc: 60 } }, SHOP).status, 'at', '200 m with ±60 m accuracy may be at the shop');
  assert.equal(V.verdict({ gps: { ...north(300), acc: 900 } }, SHOP).status, 'near', 'a poor fix adds at most 100 m');
  const far = V.verdict({ gps: { ...north(2400), acc: 15 } }, SHOP);
  assert.equal(far.status, 'away');
  assert.equal(V.label(far), '2.4 km away');
  assert.equal(V.label(V.verdict({ gps: { ...north(350), acc: 5 } }, SHOP)), '350 m away');
});

test('verdict: no proof, no GPS, no outlet pin', () => {
  assert.equal(V.verdict({ total: 5 }, SHOP), null, 'older records and admins get no badge');
  assert.equal(V.badgeHtml(null), '');
  const off = V.verdict({ gps: null, gpsError: 'GPS timeout' }, SHOP);
  assert.equal(off.status, 'no_gps');
  assert.match(V.badgeHtml(off), /No GPS/);
  assert.match(V.title(off), /GPS timeout/);
  assert.equal(V.verdict({ gps: north(50) }, {}).status, 'no_pin');
  assert.equal(V.verdict({ gps: north(700), outletDistM: 700 }, {}).status, 'away', 'saved distance used when the pin is gone');
});

test('the outlet pin as it is now wins over the distance saved then', () => {
  assert.equal(V.verdict({ gps: north(40), outletDistM: 5000 }, SHOP).status, 'at');
});

test('fields saved on a record', () => {
  const f = V.fields({ ...north(120), acc: 12.6, src: 'fresh' }, SHOP);
  assert.equal(f.gps.acc, 13);
  assert.equal(f.gps.src, 'fresh');
  assert.equal(f.outletDistM, 120);
  assert.ok(f.gps.at);
  assert.deepEqual(V.fields(null, SHOP, 'denied'), { gps: null, gpsError: 'denied', outletDistM: null });
  assert.equal(V.fields({ ...north(10), src: 'last' }, SHOP).gps.src, 'last');
  assert.match(V.badgeHtml(V.verdict(V.fields({ ...north(10), src: 'last' }, SHOP), SHOP)), /At outlet ~/, 'last known position is marked');
});

test('badge links to the phone position and escapes text', () => {
  const html = V.badgeHtml(V.verdict({ gps: { ...north(30), acc: 8 } }, SHOP));
  assert.match(html, /href="https:\/\/maps\.google\.com\/\?q=3\.13926/);
  assert.match(html, /bdg-grn/);
  assert.doesNotMatch(V.badgeHtml(V.verdict({ gps: null, gpsError: '<b>' }, SHOP)), /<b>/);
});

test('summary per rep', () => {
  const recs = [
    { outletId: 'a', gps: north(20) }, { outletId: 'a', gps: north(900) },
    { outletId: 'a', gps: null }, { outletId: 'b', gps: north(10) }, { outletId: 'a' },
  ];
  const s = V.summary(recs, (id) => (id === 'a' ? SHOP : null));
  assert.deepEqual(s, { at: 1, near: 0, away: 1, no_gps: 1, no_pin: 1, checked: 4 });
});

test('capture falls back to "no GPS" outside the app and never throws', async () => {
  const f = await V.capture(SHOP);
  assert.equal(f.gps, null);
  assert.ok(f.gpsError);
  assert.deepEqual(await V.proofFor('x'), {}, 'nobody signed in: nothing saved');
});

test('orders, collections and NP visits save the proof; admins see the badges', () => {
  const orders = read('js/orders.js');
  assert.match(orders, /const proof=await VisitProof\.proofFor\(outletId\);[\s\S]{0,500}sfAdd\('orders',\{\n      \.\.\.proof,/);
  assert.match(orders, /\$\{isAdmin\(\)\?VisitProof\.badgeFor\(o\):''\}/);
  assert.match(orders, /VisitProof\.warmUp\(\)/);
  const cols = read('js/collections.js');
  assert.match(cols, /const proof=await VisitProof\.proofFor\(outletId\);[\s\S]{0,120}const rec=\{\n    \.\.\.proof,[\s\S]{0,500}sfAdd\('collections',\{\.\.\.rec,/);
  assert.match(cols, /VisitProof\.badgeFor\(c\)/);
  const misc = read('js/misc.js');
  assert.match(misc, /const proof=await VisitProof\.proofFor\(outletId\);[\s\S]{0,80}const data=\{\n    \.\.\.proof,/);
  assert.match(misc, /VisitProof\.summary\(/);
  assert.match(read('index.html'), /<script src="js\/roles\.js"><\/script>\n    <script src="js\/visit-proof\.js"><\/script>/);
  assert.match(read('build.js'), /'js\/visit-proof\.js',/);
});
