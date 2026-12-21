const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../functions/whatsapp.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('which update an order change means', () => {
  assert.equal(W.eventFor(null, { status: 'Confirmed' }), 'confirmed', 'auto-confirmed at creation');
  assert.equal(W.eventFor(null, { status: 'Pending' }), null);
  assert.equal(W.eventFor({ status: 'Pending' }, { status: 'Confirmed' }), 'confirmed');
  assert.equal(W.eventFor({ status: 'Confirmed' }, { status: 'Assigned' }), 'outForDelivery');
  assert.equal(W.eventFor({ status: 'Assigned' }, { status: 'In Transit' }), 'onTheWay', 'the driver set off: the live tracking link (its own switch)');
  assert.equal(W.eventFor({ status: 'In Transit' }, { status: 'In Transit' }), null);
  assert.equal(W.eventFor({ status: 'Confirmed' }, { status: 'In Transit' }), 'outForDelivery');
  assert.equal(W.eventFor({ status: 'In Transit' }, { status: 'Delivered' }), 'delivered');
  assert.equal(W.eventFor({ status: 'Pending' }, { status: 'Cancelled' }), 'cancelled');
  assert.equal(W.eventFor({ status: 'In Transit' }, { status: 'Failed' }), 'cancelled');
  assert.equal(W.eventFor({ status: 'Failed' }, { status: 'Confirmed' }), 'confirmed');
  assert.equal(W.eventFor({ status: 'Assigned' }, { status: 'Confirmed' }), null, 'rescheduled back to the queue');
  assert.equal(W.eventFor({ status: 'Confirmed' }, { status: 'Confirmed' }), null);
});

test('Malaysian mobile numbers', () => {
  assert.equal(W.normPhone('012-345 6789'), '60123456789');
  assert.equal(W.normPhone('0113 7258 129'), '601137258129');
  assert.equal(W.normPhone('+60 12 345 6789'), '60123456789');
  assert.equal(W.normPhone('123456789'), '60123456789');
  assert.equal(W.normPhone('05-2541234'), '', 'landline');
  assert.equal(W.normPhone(''), '');
});

test('outbox message: only when on, chosen, with a mobile number and not opted out', () => {
  const order = { id: 'ORD-1', status: 'Confirmed', total: 309.35, outletId: 'o1', deliveryDate: '2026-11-03' };
  const outlet = { name: 'RESTORAN AL SAKIN', contact: 'Ali', phone: '0142746992', portalToken: 'a'.repeat(32) };
  const base = { event: 'confirmed', orderId: 'doc1', order, outlet, company: 'ST Fresh Mart', now: '2026-11-01T10:00:00Z' };
  assert.equal(W.outboxDoc({ ...base, cfg: {} }), null, 'off by default');
  const d = W.outboxDoc({ ...base, cfg: { enabled: true } });
  assert.equal(d.to, '60142746992');
  assert.equal(d.status, 'pending');
  assert.match(d.text, /^Hi Ali,/);
  assert.match(d.text, /\*ORD-1\* is confirmed\.\nTotal: \*RM 309\.35\*\nDelivery date: 2026-11-03/);
  assert.match(d.text, /📋 Your orders, delivery and balance:\nhttps:\/\/sales\.stfreshmart\.my\/customer\?t=[a-f0-9]{32}\n\n— SAIRAH TRADING SDN BHD$/, 'signed with the company name by default');
  assert.match(W.outboxDoc({ ...base, cfg: { enabled: true, senderName: 'ST FRESH MART' } }).text, /— ST FRESH MART$/, 'name set in ERP');
  assert.equal(W.outboxDoc({ ...base, cfg: { enabled: true, events: { confirmed: false } } }), null);
  assert.equal(W.outboxDoc({ ...base, cfg: { enabled: true }, outlet: { ...outlet, whatsappOptOut: true } }), null);
  assert.equal(W.outboxDoc({ ...base, cfg: { enabled: true }, outlet: { ...outlet, phone: '05-2541234' } }), null);
  assert.equal(W.outboxId('doc/1', 'delivered'), 'doc1_delivered');
});

test('messages for each update', () => {
  const m = (e, o) => W.buildMessage(e, o, { company: 'X', customer: 'Ali' });
  assert.match(m('outForDelivery', { id: 'A', status: 'In Transit', deliveryManName: 'Raju', total: 10 }), /\*A\* is on the way with Raju\./);
  assert.match(m('outForDelivery', { id: 'A', status: 'Assigned', deliveryDate: '2026-11-03', total: 10 }), /scheduled for delivery on 2026-11-03/);
  assert.match(m('delivered', { id: 'A', total: 50, deliveredTotal: 40, partial: true }), /delivered \(part of the order\)\.\nAmount: \*RM 40\.00\*/);
  assert.match(m('cancelled', { id: 'A', status: 'Failed', failureReason: 'Shop closed' }), /could not deliver your order \*A\*\.\nReason: Shop closed/);
  assert.match(m('cancelled', { id: 'A', status: 'Cancelled' }), /cancelled your order \*A\*\./);
});

test('sender helpers: night hours (MYT), stale messages, random gap', async () => {
  const L = await import('../wa-sender/lib.js');
  assert.equal(L.isQuiet(new Date('2026-11-01T13:30:00Z')), true, '21:30 MYT');
  assert.equal(L.isQuiet(new Date('2026-11-01T23:59:00Z')), true, '07:59 MYT');
  assert.equal(L.isQuiet(new Date('2026-11-02T00:00:00Z')), false, '08:00 MYT');
  assert.equal(L.isQuiet(new Date('2026-11-01T12:59:00Z')), false, '20:59 MYT');
  assert.equal(L.isStale('2026-11-01T00:00:00Z', new Date('2026-11-02T01:00:00Z'), 24), true);
  assert.equal(L.isStale('2026-11-01T00:00:00Z', new Date('2026-11-01T20:00:00Z'), 24), false);
  assert.equal(L.gapMs(8, 20, () => 0), 8000);
  assert.equal(L.gapMs(8, 20, () => 1), 20000);
  assert.equal(L.jidFor('60123456789'), '60123456789@s.whatsapp.net');
});

test('wiring: order triggers queue once per event; rules; ERP settings; secrets not committed', () => {
  const idx = read('functions/index.js');
  assert.equal((idx.match(/await _queueWhatsApp\(/g) || []).length, 2, 'once in the create and once in the update helper');
  assert.match(idx, /async function _onOrderCreated\(snap, zoneId\) \{[^}]*await _queueWhatsApp\(snap\.id, null, d, zoneId\)/);
  assert.match(idx, /if \(before\.status !== after\.status\) await _queueWhatsApp\(change\.after\.id, before, after, zoneId\)/);
  for (const t of ['onOrderCreatedRoot', 'onOrderCreatedZone']) assert.match(idx, new RegExp('exports\\.' + t + '[\\s\\S]{0,120}_onOrderCreated\\('));
  for (const t of ['onOrderUpdatedRoot', 'onOrderUpdatedZone']) assert.match(idx, new RegExp('exports\\.' + t + '[\\s\\S]{0,120}_onOrderUpdated\\('));
  assert.match(idx, /db\(\)\.doc\(`waOutbox\/\$\{wa\.outboxId\(orderId, event\)\}`\)\.create\(plan\.doc\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/waOutbox\/\{msgId\}[\s\S]*?allow delete: if false;/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(\['status', 'sentAt', 'error', 'attempts', 'lockedAt', 'waId'\]\)/);
  assert.match(read('public/portal/index.html'), /setDoc\(doc\(_db, C\('config'\), 'whatsapp'\)/);
  const gi = read('wa-sender/.gitignore');
  assert.match(gi, /config\.json/); assert.match(gi, /wa-auth\//);
  assert.ok(!fs.existsSync(path.join(__dirname, '..', 'wa-sender/config.json')));
});

test('every update carries the customer portal link; the server makes one when the outlet has none', () => {
  const url = 'https://sales.stfreshmart.my/customer?t=' + 'b'.repeat(32);
  const o = { id: 'A', status: 'In Transit', total: 10, failureReason: 'x' };
  for (const e of W.EVENTS) {
    const st = e === 'cancelled' ? { ...o, status: 'Failed' } : o;
    assert.ok(W.buildMessage(e, st, { company: 'X', customer: 'Ali', portalUrl: url }).includes('\n' + url + '\n'), e);
  }
  const d = W.outboxDoc({ cfg: { enabled: true }, event: 'delivered', orderId: 'd', order: o, outlet: { phone: '0123456789', portalToken: 'not-a-token' } });
  assert.doesNotMatch(d.text, /customer\?t=/, 'never a broken link');
  const idx = read('functions/index.js');
  assert.match(idx, /if \(outlet && !portal\.isValidToken\(outlet\.portalToken\)\) \{\s*const token = require\('crypto'\)\.randomBytes\(16\)\.toString\('hex'\);/);
  assert.match(idx, /refs\.map\(\(ref\) => ref\.update\(stamp\)/, 'on the root and zone copies');
});

test('sender keeps a steady connection: no history sync, backoff, one copy only', async () => {
  const L = await import('../wa-sender/lib.js');
  assert.deepEqual([0, 1, 2, 3, 4, 10].map(L.reconnectDelayMs), [5000, 5000, 10000, 20000, 30000, 30000]);
  const js = read('wa-sender/index.js');
  assert.match(js, /shouldSyncHistoryMessage: \(\) => false/);
  assert.match(js, /fetchLatestWaWebVersion\(\)/);
  assert.match(js, /The sender is already running/);
  assert.match(read('wa-sender/.gitignore'), /sender\.lock/);
});

test('ERP test message: admins may queue only a test; the sender sends it first, even at night', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /msgId\.matches\('test_\[A-Za-z0-9_-\]\{6,60\}'\)/);
  assert.match(rules, /request\.resource\.data\.event == 'test' && request\.resource\.data\.status == 'pending'/);
  assert.match(rules, /request\.resource\.data\.to\.matches\('601\[0-9\]\{8,9\}'\)/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /onclick="sendWhatsAppTest\(\)">📤 Send test<\/button>/);
  assert.match(portal, /setDoc\(doc\(_db, 'waOutbox', id\), \{\s*to, event: 'test', status: 'pending', attempts: 0/);
  assert.match(portal, /onSnapshot\(doc\(_db, 'waOutbox', id\)/, 'shows the result live');
  const js = read('wa-sender/index.js');
  assert.match(js, /const pool = tests\.length \? tests : \(quiet \|\| capped \? \[\] : entries\);/);
});

test('ERP settings: every tab opens its own panel (the WhatsApp tab was blank)', () => {
  const portal = read('public/portal/index.html');
  const sw = portal.slice(portal.indexOf('  window.switchTab = function'), portal.indexOf("    if (showId==='settCompany')"));
  assert.match(sw, /match\(\/switchTab\\\(\'\(\[\^\'\]\+\)\'\/\)/, 'panels come from the tabs themselves');
  const tabs = [...portal.matchAll(/onclick="switchTab\('([^']+)','settTabs'/g)].map((m) => m[1]);
  assert.ok(tabs.includes('settWa'));
  for (const id of tabs) assert.match(portal, new RegExp(`<div id="${id}"`), id + ' panel exists');
});

test('server records why an order update was or was not queued (shown in ERP)', () => {
  const order = { id: 'ORD-1', status: 'Confirmed', total: 1, outletId: 'o1' };
  const outlet = { name: 'Kedai', phone: '0123456789' };
  const p = (cfg, ol, event = 'confirmed') => W.outboxPlan({ cfg, event, orderId: 'd', order, outlet: ol });
  assert.equal(p({}, outlet).reason, 'off');
  assert.equal(p({ enabled: true, events: { confirmed: false } }, outlet).reason, 'event_off');
  assert.equal(p({ enabled: true }, null).reason, 'no_outlet');
  assert.equal(p({ enabled: true }, { ...outlet, whatsappOptOut: true }).reason, 'opted_out');
  assert.deepEqual([p({ enabled: true }, { ...outlet, phone: '05-2541234' }).reason, p({ enabled: true }, { ...outlet, phone: '05-2541234' }).phone], ['no_mobile', '05-2541234']);
  const ok = p({ enabled: true }, outlet);
  assert.equal(ok.reason, 'queued'); assert.equal(ok.doc.to, '60123456789');
  const idx = read('functions/index.js');
  assert.match(idx, /if \(!cfg\.enabled\) \{ await _waTrace\(orderId, after, event, 'off'\); return; \}/);
  assert.match(idx, /await _waTrace\(orderId, after, event, 'queued', plan\.doc\.to\);/);
  assert.match(read('public/portal/index.html'), /Server — last order checks/);
});

test('website guest orders: updates go to the checkout mobile number', () => {
  const W2 = require('../functions/whatsapp.js');
  const cfg = { enabled: true };
  const order = { id: 'SO-1', source: 'shop', outletId: '', total: 25, status: 'Confirmed', customer: { name: 'Aminah', phone: '012-345 6789' } };
  const plan = W2.outboxPlan({ cfg, event: 'confirmed', orderId: 'shop_x', order, outlet: null, company: 'ST' });
  assert.equal(plan.reason, 'queued');
  assert.equal(plan.doc.to, '60123456789');
  assert.match(plan.doc.text, /Hi Aminah/);
  assert.doesNotMatch(plan.doc.text, /portal|balance/i, 'guests have no portal link');
  assert.doesNotMatch(plan.doc.text, /Track your order/, 'no tracking link without a WEB- order number');
  const web = W2.outboxPlan({ cfg, event: 'confirmed', orderId: 'shop_x', order: { ...order, id: 'WEB-AB12CD34EF' }, outlet: null });
  assert.match(web.doc.text, /📦 Track your order:\nhttps:\/\/sairahtrading\.my\/track\?ref=WEB-AB12CD34EF/);
  const c = W2.outboxPlan({ cfg, event: 'cancelled', orderId: 'shop_x', order: { ...order, status: 'Cancelled' }, outlet: null });
  assert.match(c.doc.text, /contact us/);
  // Not a website order, or no number: still nothing.
  assert.equal(W2.outboxPlan({ cfg, event: 'confirmed', orderId: 'o', order: { ...order, source: 'app' }, outlet: null }).reason, 'no_outlet');
  assert.equal(W2.outboxPlan({ cfg, event: 'confirmed', orderId: 'o', order: { ...order, customer: {} }, outlet: null }).reason, 'no_outlet');
  assert.equal(W2.outboxPlan({ cfg, event: 'confirmed', orderId: 'o', order: { ...order, customer: { phone: '1234' } }, outlet: null }).reason, 'no_mobile');
});

test('new website order alerts to staff: only shop orders, only when on, valid numbers once each', () => {
  const order = { id: 'WEB-ABC123', source: 'shop', outletId: '', outletName: '🛒 Ali', status: 'Confirmed',
    customer: { name: 'Ali', phone: '012-345 6789', company: 'Kedai Ali' }, deliveryMethod: 'DELIVERY', deliveryDate: '2026-11-15',
    items: [{}, {}, {}], total: 123.4 };
  const on = { staffAlerts: { enabled: true, to: ['0123456789', '012-345 6789', '05-2541234', '0198765432'] } };
  const plan = W.staffAlertPlan({ cfg: on, orderId: 'shop_x', order, now: '2026-11-14T10:00:00Z' });
  assert.deepEqual(plan.map((p) => p.doc.to), ['60123456789', '60198765432'], 'landline dropped, repeat dropped');
  assert.deepEqual(plan.map((p) => p.id), ['shop_x_staff_60123456789', 'shop_x_staff_60198765432'], 'one per order and number');
  const d = plan[0].doc;
  assert.equal(d.event, 'new_shop_order'); assert.equal(d.status, 'pending'); assert.equal(d.attempts, 0);
  assert.match(d.text, /New website order \*WEB-ABC123\*/);
  assert.match(d.text, /Ali · Kedai Ali \(012-345 6789\)/);
  assert.match(d.text, /guest order/);
  assert.match(d.text, /Items: 3 · Total: \*RM 123\.40\*/);
  assert.match(W.buildStaffAlert({ ...order, outletId: 'o1', outletName: 'RESTORAN AL SAKIN', outletRepName: 'Hafiz' }), /Outlet: RESTORAN AL SAKIN\nSalesman: Hafiz/);
  // Off, no numbers, not a website order, or deleted: nothing.
  assert.deepEqual(W.staffAlertPlan({ cfg: {}, orderId: 'shop_x', order }), []);
  assert.deepEqual(W.staffAlertPlan({ cfg: { staffAlerts: { enabled: false, to: ['0123456789'] } }, orderId: 'shop_x', order }), []);
  assert.deepEqual(W.staffAlertPlan({ cfg: { staffAlerts: { enabled: true, to: [] } }, orderId: 'shop_x', order }), []);
  assert.deepEqual(W.staffAlertPlan({ cfg: on, orderId: 'o', order: { ...order, source: 'app' } }), []);
  assert.deepEqual(W.staffAlertPlan({ cfg: on, orderId: 'o', order: { ...order, appDeleted: true } }), []);
  assert.equal(W.staffAlertNumbers({ staffAlerts: { enabled: true, to: Array(8).fill(0).map((_, i) => '01234567' + (10 + i)) } }).length, 5, 'at most 5');
  // Independent of the customer updates switch.
  assert.equal(W.staffAlertPlan({ cfg: { ...on, enabled: false }, orderId: 'shop_x', order }).length, 2);
});

test('staff alerts are queued when an order is created and shown in ERP settings', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /async function _onOrderCreated\(snap, zoneId\) \{\s*const d = snap\.data\(\);\s*await _queueStaffAlerts\(snap\.id, d\);/);
  assert.match(idx, /db\(\)\.doc\(`waOutbox\/\$\{id\}`\)\.create\(doc\)/, 'create(): root and zone copies queue once');
  const portal = read('public/portal/index.html');
  assert.match(portal, /id="waStaffOn"/);
  assert.match(portal, /staffAlerts: \{ enabled: staffOn, to: staffTo \}/);
  assert.match(portal, /\['new_shop_order', '🛒 New website order \(staff alert\)'\]/);
});

test('sender: urgent first, then staff alerts, then customer updates', async () => {
  const L = await import('../wa-sender/lib.js');
  assert.equal(L.sendRank({ event: 'login_code' }), 0);
  assert.equal(L.sendRank({ event: 'new_shop_order' }), 1);
  assert.equal(L.sendRank({ event: 'confirmed' }), 2);
  assert.equal(L.isUrgent({ event: 'new_shop_order' }), false, 'held at night like other messages');
  assert.match(read('wa-sender/index.js'), /sendRank\(a\[1\]\) - sendRank\(b\[1\]\)/);
});

test('back in stock: one message per Notify me request, only when WhatsApp is on', () => {
  const W3 = require('../functions/whatsapp.js');
  const alerts = [
    { id: 'a1', sku: 'MILO-1', name: 'Ali', phone: '012-345 6789' },
    { id: 'a2', sku: 'MILO-1', name: '', phone: '12' },
    { id: 'a3', sku: 'GONE', name: 'Siti', phone: '0123456780' },
  ];
  const names = { 'MILO-1': 'Milo Can 240ml' };
  assert.deepEqual(W3.backInStockDocs({ cfg: { enabled: false }, alerts, names, now: 't' }), []);
  const out = W3.backInStockDocs({ cfg: { enabled: true, senderName: 'SAIRAH' }, alerts, names, now: 't' });
  assert.equal(out.length, 1, 'bad numbers and unknown products are left out');
  assert.equal(out[0].id, 'stock_a1');
  assert.equal(out[0].doc.to, '60123456789');
  assert.equal(out[0].doc.event, 'back_in_stock');
  assert.match(out[0].doc.text, /Hi Ali,[\s\S]*\*Milo Can 240ml\* is back in stock\.[\s\S]*https:\/\/sairahtrading\.my\/product\?id=MILO-1[\s\S]*— SAIRAH/);
});
