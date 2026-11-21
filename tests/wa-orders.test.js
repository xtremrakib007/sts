// WhatsApp orders: catalogue + cart → Sales App order (functions/wa-orders.js)
// and the unofficial sender's side (wa-sender/lib.js, orders.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../functions/wa-orders.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const cfg = W.waConfig({ enabled: true, markupPct: 10, catalogPhone: '+60 12-345 6789' });
const rice = { id: 'p1', sku: 'rice-5', name: 'Beras 5kg', price: 20, unit: 'PCS', category: 'Grains', photo: 'https://img/rice.jpg' };
const sugar = { id: 'p2', sku: '', name: 'Gula 2kg', price: 4.5, waPrice: 5 };
const products = { 'RICE-5': rice, 'ERP-P2': sugar };

test('settings: connection, markup and the catalogue number', () => {
  assert.equal(W.waConfig({}).mode, 'web');
  assert.equal(W.waConfig({ mode: 'nonsense' }).mode, 'web');
  assert.equal(cfg.catalogPhone, '60123456789');
  assert.ok(W.usesWeb(cfg) && !W.usesCloud(cfg));
  const both = W.waConfig({ enabled: true, mode: 'both' });
  assert.ok(W.usesWeb(both) && W.usesCloud(both));
  assert.ok(!W.usesWeb(W.waConfig({ enabled: false, mode: 'web' })));
});

test('catalogue: same ids as the online shop, ERP price + markup, in stock only when the ERP can sell it', () => {
  assert.equal(W.retailerId(rice), 'RICE-5');
  assert.equal(W.retailerId(sugar), 'ERP-P2');
  const it = W.catalogItem(rice, 28, cfg);
  assert.deepEqual([it.retailerId, it.price, it.currency, it.available, it.imageUrl, it.erpProductId], ['RICE-5', 22, 'MYR', true, 'https://img/rice.jpg', 'p1']);
  assert.equal(W.catalogItem(rice, 0, cfg).available, false, 'out of stock');
  assert.equal(W.catalogItem({ ...rice, waHidden: true }, 9, cfg).available, false, 'hidden from WhatsApp');
  assert.equal(W.catalogItem(sugar, 5, cfg).price, 5, 'the product\'s own WhatsApp price wins');
  assert.ok(W.sameItem({ ...it, webProductId: '9' }, it));
  assert.ok(!W.sameItem({ ...it, available: false }, it));
  const req = W.cloudBatchRequest(it, 'Sairah Trading');
  assert.deepEqual([req.method, req.data.id, req.data.price, req.data.availability, req.data.image_link], ['UPDATE', 'RICE-5', '22.00 MYR', 'in stock', 'https://img/rice.jpg']);
});

test('a cart becomes an order at the ERP\'s prices, on the outlet\'s account', () => {
  const outlet = { id: 'o1', name: 'KEDAI AH SENG', zoneId: 'z1', paymentType: 'credit' };
  const { order, unmatched } = W.cartToOrder({
    channel: 'web', waOrderId: '1234567890123', phone: '012-345 6789', name: 'Ah Seng', note: 'Before 10am',
    lines: [{ retailerId: 'rice-5', qty: 2, price: 1 }, { retailerId: 'RICE-5', qty: 1 }, { retailerId: 'ERP-P2', qty: 3 }, { retailerId: 'GONE', qty: 1 }, { retailerId: 'ERP-P2', qty: 0 }],
    productsByRetailerId: products, outlet, salesman: { id: 'rep1', name: 'Rasel' }, cfg, nowMs: Date.UTC(2026, 10, 21, 3),
  });
  assert.deepEqual(unmatched, ['GONE']);
  assert.equal(order.id, 'WA-4567890123');
  assert.deepEqual(order.items.map((i) => [i.name, i.qty, i.price, i._lineTotal]), [['Beras 5kg', 3, 22, 66], ['Gula 2kg', 3, 5, 15]], 'the price the customer saw is ignored');
  assert.deepEqual([order.total, order.source, order.status, order.payTerms, order.outletId, order.zoneId, order.outletRepId, order.waPhone],
    [81, 'whatsapp', 'Confirmed', 'Credit', 'o1', 'z1', 'rep1', '60123456789']);
  assert.match(order.notes, /Before 10am/);
  assert.match(order.notes, /Not sold any more: GONE/);
  assert.equal(order.newCustomer, undefined);
});

test('anyone can order: a new number waits for staff; or only outlets', () => {
  const base = { channel: 'cloud', waOrderId: 'wamid.ABC', phone: '60199999999', name: 'Siti', lines: [{ retailerId: 'RICE-5', qty: 1 }], productsByRetailerId: products, outlet: null, salesman: null, nowMs: Date.now() };
  const r = W.cartToOrder({ ...base, cfg });
  assert.deepEqual([r.order.status, r.order.newCustomer, r.order.payTerms, r.order.outletName], ['Pending', true, 'COD', '💬 Siti']);
  assert.match(W.orderReply(r.order), /call you to confirm your address/);
  const only = W.cartToOrder({ ...base, cfg: W.waConfig({ ...cfg, anyone: false }) });
  assert.equal(only.order, null);
  assert.equal(only.reason, 'not a customer');
  assert.equal(W.cartToOrder({ ...base, lines: [{ retailerId: 'GONE', qty: 1 }], cfg }).reason, 'none of the items is sold any more');
  assert.equal(W.cartToOrder({ ...base, lines: [], cfg }).reason, 'empty cart');
});

test('replies: order confirmation, welcome with the catalogue link, once a day', () => {
  const { order } = W.cartToOrder({ channel: 'web', waOrderId: 'X1', phone: '60123456789', name: '', lines: [{ retailerId: 'RICE-5', qty: 2 }], productsByRetailerId: products, outlet: { id: 'o1', name: 'A' }, salesman: null, cfg, nowMs: Date.now() });
  const text = W.orderReply(order, ['GONE']);
  assert.match(text, /✅ Order WA-X1 received/);
  assert.match(text, /2 × Beras 5kg — RM 44\.00/);
  assert.match(text, /Total: RM 44\.00 \(cash on delivery\)/);
  assert.match(text, /left out: GONE/);
  assert.match(W.welcomeReply(cfg), /https:\/\/wa\.me\/c\/60123456789$/);
  assert.ok(W.welcomeDue('', Date.now()));
  assert.ok(!W.welcomeDue(new Date(Date.now() - 3600e3).toISOString(), Date.now()));
  assert.ok(W.welcomeDue(new Date(Date.now() - 21 * 3600e3).toISOString(), Date.now()));
});

test('official Cloud API: signed webhooks only; carts and messages read from the body', () => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: {
    contacts: [{ wa_id: '60123456789', profile: { name: 'Ah Seng' } }],
    messages: [
      { from: '60123456789', id: 'wamid.1', type: 'order', order: { catalog_id: 'C1', text: 'pls', product_items: [{ product_retailer_id: 'RICE-5', quantity: 2, item_price: 1, currency: 'MYR' }] } },
      { from: '60123456789', id: 'wamid.2', type: 'text', text: { body: 'hi' } },
    ],
    statuses: [{ id: 'x', status: 'read' }],
  } }] }] });
  const sig = 'sha256=' + crypto.createHmac('sha256', 'appsecret').update(body).digest('hex');
  assert.ok(W.cloudSignatureOk(body, sig, 'appsecret'));
  assert.ok(!W.cloudSignatureOk(body + ' ', sig, 'appsecret'));
  assert.ok(!W.cloudSignatureOk(body, sig, ''));
  const msgs = W.cloudMessages(JSON.parse(body));
  assert.deepEqual(msgs.map((m) => [m.kind, m.from, m.name, m.waId]), [['order', '60123456789', 'Ah Seng', 'wamid.1'], ['text', '60123456789', 'Ah Seng', 'wamid.2']]);
  assert.deepEqual(msgs[0].lines, [{ retailerId: 'RICE-5', qty: 2, price: 1 }]);
  assert.equal(msgs[0].note, 'pls');
});

test('unofficial sender: which messages count, the customer\'s number, catalogue actions', async () => {
  const L = await import(path.join(ROOT, 'wa-sender/lib.js'));
  const cart = { key: { remoteJid: '123@lid', remoteJidAlt: '60123456789@s.whatsapp.net', id: 'A' }, message: { orderMessage: { orderId: '99', token: 't' } } };
  assert.equal(L.incomingKind(cart), 'order');
  assert.equal(L.senderDigits(cart.key), '60123456789', 'the phone number even when the chat is a privacy id');
  assert.equal(L.senderDigits({ remoteJid: '123@lid' }), '', 'only a privacy id: no number (the reply goes to the chat id)');
  assert.equal(L.incomingKind({ key: { remoteJid: '601@s.whatsapp.net' }, message: { conversation: 'hi' } }), 'text');
  for (const skip of [
    { key: { remoteJid: '601@s.whatsapp.net', fromMe: true }, message: { conversation: 'x' } },
    { key: { remoteJid: '1203@g.us' }, message: { conversation: 'group' } },
    { key: { remoteJid: 'status@broadcast' }, message: { conversation: 'story' } },
    { key: { remoteJid: '601@s.whatsapp.net' }, message: { reactionMessage: {} } },
  ]) assert.equal(L.incomingKind(skip), null);
  assert.equal(L.catalogPrice(12.5), 12500);
  assert.deepEqual(L.catalogAction({ available: true, imageUrl: 'https://x' }), { action: 'create' });
  assert.match(L.catalogAction({ available: true, imageUrl: '' }).why, /photo/);
  assert.equal(L.catalogAction({ available: true, webProductId: '7' }).action, 'update');
  assert.equal(L.catalogAction({ available: false, webProductId: '7' }).action, 'hide');
  assert.equal(L.catalogAction({ removed: true, webProductId: '7' }).action, 'delete');
  assert.equal(L.catalogAction({ available: false }).action, 'skip');
  const p = L.catalogProduct({ name: 'Beras', retailerId: 'RICE-5', price: 22, currency: 'MYR', available: false, imageUrl: 'https://i' });
  assert.deepEqual([p.retailerId, p.price, p.isHidden, p.images[0].url], ['RICE-5', 22000, true, 'https://i']);
  assert.ok(L.isUrgent({ event: 'wa_order' }) && L.isUrgent({ event: 'wa_welcome' }), 'a customer is waiting in the chat');
});

test('wiring: functions, sender, rules and settings', () => {
  const idx = read('functions/index.js');
  for (const f of ['waInboxCreated', 'waCloudWebhook', 'waCatalogHourly', 'waCatalogConfig', 'waCatalogProduct', 'waCatalogStock']) assert.match(idx, new RegExp(`exports\\.${f} =`), f);
  assert.match(idx, /wao\.cloudSignatureOk\(req\.rawBody, req\.get\('x-hub-signature-256'\), keys\.appSecret\)/);
  assert.match(idx, /db\(\)\.doc\(`orders\/wa_\$\{/, 'one order per WhatsApp cart');
  assert.match(idx, /db\(\)\.doc\('waStatus\/orders'\)\.set\(\{ web: wao\.usesWeb\(after\)/);
  const sender = read('wa-sender/index.js');
  assert.match(sender, /orders\.attach\(sock\)/);
  assert.match(read('wa-sender/orders.js'), /getOrderDetails\(om\.orderId, om\.token\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_wa_keys\/\{docId\} \{\s*allow read: if false;/, 'keys are write-only');
  assert.match(rules, /match \/waInbox\/\{msgId\}[\s\S]*?allow update, delete: if false;/);
  assert.match(rules, /match \/waCatalog\/\{itemId\}[\s\S]*?hasOnly\(\['webProductId', 'webDirty', 'webSyncedAt', 'webError'\]\)/);
  assert.match(read('public/portal/index.html'), /loadWaOrders\(\)">🛍️ WhatsApp orders/);
});
