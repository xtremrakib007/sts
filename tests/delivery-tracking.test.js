// Live delivery tracking: the driver on a map with an arrival estimate, and
// the delivery photo and receiver in the "delivered" message (docs §71).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ETA = require('../functions/delivery-eta.js');
const W = require('../functions/whatsapp.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const NOW = Date.parse('2026-12-21T10:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const shop = { lat: 3.1390, lng: 101.6869 };            // KL
const driverAt = (lat, lng, min) => ({ name: 'Ali', lastLat: lat, lastLng: lng, lastLocationAt: ago(min) });

test('distance and arrival estimate', () => {
  assert.equal(ETA.km(shop, shop), 0);
  const d = ETA.km({ lat: 3.0738, lng: 101.5183 }, shop); // Shah Alam → KL, about 20 km
  assert.ok(d > 17 && d < 21, String(d));
  assert.equal(ETA.etaMinutes(shop, shop), 5, 'never less than 5 minutes');
  const m = ETA.etaMinutes({ lat: 3.0738, lng: 101.5183 }, shop);
  assert.equal(m % 5, 0, 'steps of 5');
  assert.ok(m >= 45 && m <= 60, String(m));
});

test('what the customer sees, by order state', () => {
  const order = { status: 'In Transit', deliveryManName: 'Ali Driver' };
  assert.equal(ETA.live({ order: { status: 'Delivered', deliveredAt: 'x' }, now: NOW }).state, 'delivered');
  assert.equal(ETA.live({ order: { status: 'Assigned' }, now: NOW }).state, 'not_on_way', 'the driver has not set off');
  assert.equal(ETA.live({ order: { status: 'Confirmed' }, driver: driverAt(3.1, 101.6, 1), now: NOW }).state, 'not_on_way', 'no location before the trip');
  assert.equal(ETA.live({ order, driver: null, outlet: shop, now: NOW }).state, 'no_location');
  assert.equal(ETA.live({ order, driver: driverAt(3.1, 101.6, ETA.FRESH_MIN + 1), outlet: shop, now: NOW }).state, 'no_location', 'old position is not shown');
  assert.equal(ETA.live({ order, driver: driverAt(0, 0, 1), outlet: shop, now: NOW }).state, 'no_location', '0,0 is no fix');
  assert.equal(ETA.live({ order, driver: { lastLat: 3.1, lastLng: 101.6 }, outlet: shop, now: NOW }).state, 'no_location', 'no time');

  const r = ETA.live({ order, driver: driverAt(3.123456789, 101.65, 2), outlet: shop, now: NOW });
  assert.equal(r.state, 'on_way');
  assert.equal(r.driverName, 'Ali Driver', 'the name on the order first');
  assert.equal(r.lat, 3.12346, 'rounded to about a metre');
  assert.ok(r.minutes >= 5 && r.distanceKm > 3 && r.distanceKm < 5, JSON.stringify(r));
  assert.deepEqual(r.dest, shop);
  assert.equal(Object.keys(r).includes('lastLat'), false, 'nothing else from the driver record');

  const noDest = ETA.live({ order, driver: driverAt(3.1, 101.6, 2), outlet: {}, now: NOW });
  assert.equal(noDest.state, 'on_way');
  assert.equal(noDest.minutes, null, 'no shop location: no estimate');
  assert.equal(noDest.dest, null);
});

test('WhatsApp: the live link when the driver sets off, the photo when delivered', () => {
  const tok = 'a'.repeat(32);
  const outlet = { name: 'Kedai A', phone: '0123456789', portalToken: tok };
  const cfg = { enabled: true };
  const plan = (event, order) => W.outboxPlan({ cfg, event, orderId: 'ord_1', order, outlet });
  assert.ok(W.EVENTS.includes('onTheWay'));
  assert.equal(W.DEFAULT_CONFIG.events.onTheWay, true);

  const go = plan('onTheWay', { status: 'In Transit', id: 'INV-1' }).doc;
  assert.match(go.text, /See where your driver is/);
  assert.ok(go.text.includes(`customer?t=${tok}&track=ord_1`), go.text);

  const assigned = plan('outForDelivery', { status: 'Assigned', id: 'INV-1' }).doc;
  assert.doesNotMatch(assigned.text, /See where your driver is/, 'not before the driver leaves');

  const done = plan('delivered', { status: 'Delivered', id: 'INV-1', receiverName: 'Siti' }).doc;
  assert.match(done.text, /Received by: Siti/);
  assert.ok(done.text.includes(`&pod=ord_1`), done.text);

  const noToken = W.outboxPlan({ cfg, event: 'onTheWay', orderId: 'ord_1', order: { status: 'In Transit' }, outlet: { ...outlet, portalToken: '' } }).doc;
  assert.doesNotMatch(noToken.text, /track=/, 'no customer page: no link');

  const off = W.outboxPlan({ cfg: { enabled: true, events: { onTheWay: false } }, event: 'onTheWay', orderId: 'o', order: { status: 'In Transit' }, outlet });
  assert.equal(off.reason, 'event_off', 'the office can switch it off');
});

test('the server answers ?live= only for the outlet’s own order', () => {
  const src = read('functions/index.js');
  assert.match(src, /const ETA = require\('\.\/delivery-eta'\)/);
  const i = src.indexOf("String(req.query.live || '')");
  assert.ok(i > 0);
  const h = src.slice(i, i + 1400);
  assert.match(h, /\/\^\[A-Za-z0-9_-\]\{1,128\}\$\/\.test\(live\)/, 'checks the id');
  assert.match(h, /ord\.outletId !== od\.id/, 'only this outlet');
  assert.match(h, /ord\.status === 'In Transit'/, 'reads the driver only while on the way');
  assert.match(h, /ETA\.live\(/);
});

test('the customer page shows the tracking card and opens the photo', () => {
  const html = read('public/customer.html');
  assert.match(html, /qs\.get\('track'\)/);
  assert.match(html, /qs\.get\('pod'\)/);
  assert.match(html, /&live=' \+ encodeURIComponent\(trackId\)/);
  assert.match(html, /openstreetmap\.org\/export\/embed\.html/);
  assert.match(html, /setTimeout\(loadLive, 30000\)/, 'refreshes every 30 seconds');
  assert.match(html, /if \(podId && !podShown\) \{ podShown = true; showPod\(podId\); \}/);
  assert.match(html, /load\(\); loadLive\(\);/);
  for (const k of ['trk', 'trkAway', 'trkNoLoc', 'trkNotYet', 'trkDone']) {
    assert.equal((html.match(new RegExp(`\\b${k}: `, 'g')) || []).length, 2, `${k} in English and Malay`);
  }
  const portal = read('public/portal/index.html');
  assert.match(portal, /\['onTheWay',/, 'the office can switch the message');
});
