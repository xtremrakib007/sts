// Push notifications on every device (js/push-devices.js): a token per
// device, which tokens a push goes to, dead tokens, what a browser needs
// (iPhone: Home Screen), and how the app, the ERP portal and the server use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PD = require('../js/push-devices.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const NOW = Date.parse('2026-12-15T10:00:00Z');
const day = 86400000;
const iso = (t) => new Date(t).toISOString();

test('the server uses the same file', () => {
  assert.equal(read('functions/push-devices.js'), read('js/push-devices.js'));
});

test('a device key per app, kept on the device', () => {
  const mem = {}; const store = { getItem: (k) => mem[k] || null, setItem: (k, v) => { mem[k] = v; } };
  const a = PD.deviceKey('web', store);
  assert.match(a, /^web_[a-z0-9]{8,32}$/);
  assert.equal(PD.deviceKey('web', store), a, 'same device, same key');
  assert.equal(PD.deviceKey('portal', store), a.replace('web_', 'portal_'), 'the ERP on the same browser is its own entry');
  assert.match(PD.deviceKey('bogus', null), /^web_/);
});

test('adding a device keeps the others (phone and browser both get notifications)', () => {
  let d = PD.addDevice({}, 'apk_1', { token: 'tA', app: 'apk' }, NOW - 2 * day);
  d = PD.addDevice(d, 'web_2', { token: 'tW', app: 'web' }, NOW - day);
  d = PD.addDevice(d, 'portal_2', { token: 'tP', app: 'portal' }, NOW);
  assert.deepEqual(Object.keys(d).sort(), ['apk_1', 'portal_2', 'web_2']);
  // A new token on the same device replaces its old one.
  d = PD.addDevice(d, 'apk_1', { token: 'tA2', app: 'apk' }, NOW);
  assert.equal(d.apk_1.token, 'tA2');
  // The same token under another key (reinstall): only once.
  d = PD.addDevice(d, 'apk_9', { token: 'tA2', app: 'apk' }, NOW);
  assert.equal(Object.values(d).filter((x) => x.token === 'tA2').length, 1);
  // Not seen for 90 days: dropped.
  const old = PD.addDevice({ web_old: { token: 'tO', at: iso(NOW - 91 * day) } }, 'web_new', { token: 'tN' }, NOW);
  assert.deepEqual(Object.keys(old), ['web_new']);
  // At most 8, the newest kept.
  let many = {};
  for (let i = 0; i < 12; i++) many = PD.addDevice(many, 'web_' + i, { token: 't' + i }, NOW + i);
  assert.equal(Object.keys(many).length, PD.MAX_DEVICES);
  assert.ok(many.web_11 && !many.web_0);
});

test('tokens a push goes to, and dead ones removed device by device', () => {
  const doc = { token: 'tP', devices: { apk_1: { token: 'tA', at: iso(NOW - day) }, portal_2: { token: 'tP', at: iso(NOW) } } };
  assert.deepEqual(PD.tokensOf(doc).sort(), ['tA', 'tP']);
  assert.deepEqual(PD.tokensOf({ token: 'old' }), ['old'], 'tokens saved before this change still work');
  assert.deepEqual(PD.tokensOf(null), []);
  assert.equal(PD.withoutBad(doc, new Set(['x'])), null);
  assert.deepEqual(PD.withoutBad(doc, new Set(['tP'])), { devices: { apk_1: doc.devices.apk_1 }, token: 'tA' }, 'the phone keeps getting them');
  assert.deepEqual(PD.withoutBad(doc, new Set(['tA'])), { devices: { portal_2: doc.devices.portal_2 }, token: 'tP' });
  assert.equal(PD.withoutBad(doc, new Set(['tA', 'tP'])), 'delete');
  assert.equal(PD.withoutBad({ token: 'old' }, new Set(['old'])), 'delete');
});

test('what each browser needs: iPhone from the Home Screen, iOS 16.4+', () => {
  const ok = { hasNotification: true, hasServiceWorker: true, hasPush: true };
  const iphone = (v, extra = {}) => PD.webSupport({ ua: `Mozilla/5.0 (iPhone; CPU iPhone OS ${v} like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1`, ...extra });
  assert.equal(iphone('17_2'), 'home_screen', 'in Safari: add to the Home Screen first');
  assert.equal(iphone('17_2', { standalone: true, ...ok }), 'ok');
  assert.equal(iphone('16_3', { standalone: true, ...ok }), 'old_ios');
  assert.equal(iphone('16_4', { standalone: true, ...ok }), 'ok');
  assert.equal(PD.webSupport({ ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', touch: true }), 'home_screen', 'iPad shows as a Mac');
  assert.equal(PD.webSupport({ ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120', ...ok }), 'ok');
  assert.equal(PD.webSupport({ ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120', hasNotification: false }), 'unsupported');
  assert.match(PD.HELP.home_screen, /Add to Home Screen/);
});

test('wiring: app, ERP portal, service worker, server, rules', () => {
  const fcm = read('js/fcm.js');
  assert.match(fcm, /PushDevices\.addDevice\(devices, PushDevices\.deviceKey\(app \|\| 'web'/);
  assert.match(fcm, /_saveTokenToFirestore\(token\.value, 'apk'\)/);
  assert.match(fcm, /_saveTokenToFirestore\(token, 'web'\)/);
  assert.match(fcm, /function enablePushNotifications\(\)/);
  assert.match(fcm, /'config', 'webPush'/);
  const html = read('index.html');
  assert.match(html, /<script src="js\/push-devices\.js"><\/script>\n    <script src="js\/fcm\.js"><\/script>/);
  assert.match(html, /id="pushNav"[^>]*onclick="enablePushNotifications\(\)/);
  const build = read('build.js');
  assert.match(build, /'js\/push-devices\.js',/);
  assert.match(build, /\|push-devices\|/);
  assert.match(build, /'js\/push-devices\.js': 'vendor\/push-devices\.js'/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/push-devices\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /id="sbPush"[^>]*onclick="_portalPush\(true\)"/);
  assert.match(portal, /serviceWorker\.register\('\/firebase-messaging-sw\.js', \{ scope: '\/portal\/' \}\)/);
  assert.match(portal, /PushDevices\.deviceKey\('portal'/);
  assert.match(portal, /window\._portalPush\(false\)/);
  const sw = read('firebase-messaging-sw.js');
  assert.ok(sw.indexOf("addEventListener('notificationclick'") < sw.indexOf('firebase.messaging()'), 'tap handler before the SDK adds its own');
  assert.match(sw, /if \(payload\.notification\) return undefined;/, 'no second notification in the browser');
  assert.match(sw, /raw\.FCM_MSG/);
  const fn = read('functions/index.js');
  assert.match(fn, /const pushDev = require\('\.\/push-devices'\);/);
  assert.match(fn, /pushDev\.tokensOf\(t\.data\(\)\)/);
  assert.match(fn, /pushDev\.withoutBad\(d\.data\(\), badSet\)/);
  assert.match(fn, /i \+= 500/);
  assert.match(fn, /webpush: \{ notification:/);
  assert.match(read('firestore.rules'), /docId == 'webPush'/);
  assert.match(read('docs/OPERATIONS.md'), /Notifications on every device/);
});
