const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const N = require('../js/notif-target.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const admin = { role: 'admin', admin: true, hasPage: () => true };
const rep = { role: 'sales_rep', admin: false, hasPage: () => true };
const dm = { role: 'delivery_man', admin: false, hasPage: () => true };
const r = (d, c) => { const t = N.resolveNotifTarget(d, c); return [t.page, t.action, t.id]; };

test('a tap opens the exact record: order, outlet, device requests', () => {
  assert.deepEqual(r({ screen: 'orders', type: 'order_update', orderId: 'abc' }, rep), ['orders', 'order', 'abc']);
  assert.deepEqual(r({ screen: 'orders', orderId: 'abc' }, dm), ['delivery', 'order', 'abc']);
  assert.deepEqual(r({ screen: 'outlets', type: 'outlet', outletId: 'o1' }, admin), ['outlets', 'outlet', 'o1']);
  assert.deepEqual(r({ screen: 'users', type: 'device_request' }, admin), ['users', 'deviceRequests', '']);
  assert.deepEqual(r({ screen: 'collection', type: 'collection', collectionId: 'c1' }, rep), ['collection', '', '']);
});

test('pages the app does not have, or the role may not open, go somewhere real', () => {
  assert.deepEqual(r({ screen: 'inventory', type: 'low_stock' }, admin), ['products', '', '']);
  assert.deepEqual(r({ screen: 'inventory' }, rep), ['dashboard', '', '']);
  assert.deepEqual(r({ screen: 'monitoring', type: 'visit', outletId: 'o1' }, rep), ['dashboard', '', '']);
  assert.deepEqual(r({ screen: 'deliveries' }, dm), ['delivery', '', '']);
  assert.deepEqual(r({ screen: 'nowhere' }, { ...rep, hasPage: (p) => p !== 'nowhere' }), ['dashboard', '', '']);
  assert.deepEqual(r({}, rep), ['dashboard', '', '']);
  assert.deepEqual(N.notifParams({ screen: 'orders', orderId: 'x', title: 'no', empty: '' }), { screen: 'orders', orderId: 'x' });
});

test('every tap path uses openNotifTarget; taps during start-up wait for boot', () => {
  const fcm = read('js/fcm.js');
  assert.match(fcm, /addListener\('pushNotificationActionPerformed'[\s\S]*?openNotifTarget\(data\);/);
  assert.match(fcm, /openNotifTarget\(event\.data\.data \|\| \{ screen: event\.data\.screen \}\)/);
  assert.match(fcm, /wrap\.addEventListener\('click'[\s\S]*?openNotifTarget\(data\);/);
  assert.match(fcm, /if \(!\(typeof CU !== 'undefined' && CU && window\.__bootDone\)\) \{ _pendingNotif = data; return; \}/);
  assert.match(read('js/boot.js'), /window\.__bootDone = true;\s*if \(typeof _flushPendingNotif === 'function'\) _flushPendingNotif\(\);/);
  const sw = read('firebase-messaging-sw.js');
  assert.match(sw, /data:    target,/);
  assert.match(sw, /\?notif=\$\{encodeURIComponent\(JSON\.stringify\(target\)\)\}/);
});

test('server pushes carry the record and collapse root + zone copies', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /\{ screen: 'orders', type: 'new_order', orderId: snap\.id, notifId: `order_new_\$\{snap\.id\}` \}/);
  assert.match(idx, /orderId: change\.after\.id, notifId: `order_\$\{change\.after\.id\}_\$\{after\.status\}`/);
  assert.match(idx, /outletId: snap\.id, notifId: `outlet_\$\{snap\.id\}`/);
  assert.match(idx, /tag: payload\.notifId\.slice\(0, 120\)/);
  const orders = read('js/orders.js');
  assert.match(orders, /\{tag:'discount-decision',screen:'orders',orderId:id\}/);
  assert.match(orders, /\{tag:'order-cancelled',screen:'orders',orderId:docId\}/);
  assert.match(orders, /orderId:_newOrdRef&&_newOrdRef\.id/);
});
