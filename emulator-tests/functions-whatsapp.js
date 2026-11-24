// WhatsApp with the real Cloud Functions (waCloudWebhook, waOutboxSend,
// waOutboxToInbox, waRequest, waPaymentReceived, waCampaignRun) in the
// emulator. Needs: cd functions && npm ci. Run: npm run test:whatsapp
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const crypto = require('crypto');
const admin = require('../functions/node_modules/firebase-admin');
admin.initializeApp({ projectId: 'demo-stfm' });
const db = admin.firestore();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await wait(300); } return null; }
const results = [];
const check = (n, ok, got) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' → ' + JSON.stringify(got))); };
const SECRET = 'test-app-secret';
async function webhook(body) {
  const raw = JSON.stringify(body);
  const sig = 'sha256=' + crypto.createHmac('sha256', SECRET).update(raw).digest('hex');
  const r = await fetch('http://127.0.0.1:5001/demo-stfm/us-central1/waCloudWebhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
  return r.status;
}
const outbox = async (id) => (await db.doc(`waOutbox/${id}`).get()).data();
(async () => {
  await db.doc('stsb_wa_keys/cloud').set({ token: 'test-token', appSecret: SECRET, verifyToken: 'v' });
  await db.doc('stsb_config/whatsapp').set({ enabled: true, sender: 'web', senderName: 'SAIRAH' });
  await db.doc('outlets/o1').set({ name: 'Kedai Ah Seng', phone: '0123456789', status: 'active', zoneId: 'z1', category: 'Retail', portalToken: 'a'.repeat(32) });
  await db.doc('outlets/o2').set({ name: 'Kedai Bala', phone: '0198765432', status: 'active', zoneId: 'z1', category: 'Retail' });
  await db.doc('outlets/o3').set({ name: 'Kedai Chong', phone: '0111111111', status: 'active', zoneId: 'z1', category: 'Retail', waPromoConsent: true });

  // 1. Incoming message → inbox; a bad signature is refused
  const now = Math.floor(Date.now() / 1000);
  const inbound = (id, text) => ({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '60123456789', profile: { name: 'Ah Seng' } }], messages: [{ id, from: '60123456789', type: 'text', text: { body: text }, timestamp: String(now) }] } }] }] });
  const bad = await fetch('http://127.0.0.1:5001/demo-stfm/us-central1/waCloudWebhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=00' }, body: '{}' });
  check('webhook refuses a bad signature', bad.status === 401, bad.status);
  check('webhook accepts Meta\'s signature', await webhook(inbound('wamid.in1', 'Ada stok Milo?')) === 200, null);
  const conv = await until(async () => (await db.doc('waConversations/60123456789').get()).data());
  check('inbox: conversation with the message, unread 1', conv && conv.unread === 1 && conv.lastText === 'Ada stok Milo?' && conv.name === 'Ah Seng', conv);
  await webhook(inbound('wamid.in1', 'Ada stok Milo?'));
  await wait(1500);
  check('inbox: the same message sent twice is kept once', (await db.collection('waConversations/60123456789/messages').get()).size === 1 && (await db.doc('waConversations/60123456789').get()).data().unread === 1, null);
  check('contact: last message time kept (24-hour window)', !!(await db.doc('waContacts/60123456789').get()).data().lastInboundAt, null);

  // 1b. A photo through the sender program reaches the inbox with its file
  await db.doc('waInbox/text_PHOTO1').set({ kind: 'text', from: '60123456789', jid: '60123456789@s.whatsapp.net', name: 'Ah Seng', waId: 'PHOTO1', at: new Date().toISOString(), status: 'new', note: 'Rosak', mediaPath: 'wa_media/60123456789/PHOTO1.jpg', mime: 'image/jpeg', mediaType: 'image' });
  const ph = await until(async () => (await db.doc('waConversations/60123456789/messages/in_PHOTO1').get()).data());
  check('inbox: a photo from the sender program shows with its file', ph && ph.mediaPath === 'wa_media/60123456789/PHOTO1.jpg' && ph.mime === 'image/jpeg' && ph.type === 'image' && ph.text === 'Rosak', ph);

  // 2. Staff reply → outbox (web sender) → shown as sent once wa-sender sends it
  await db.collection('stsb_wa_requests').doc('r1').set({ kind: 'reply', phone: '60123456789', text: 'Yes, 40 cartons.', by: 'u1', byName: 'Aminah', at: new Date().toISOString() });
  const rep = await until(async () => outbox('reply_r1'));
  check('reply: queued for the sender, waiting (web mode)', rep && rep.status === 'pending' && rep.text === 'Yes, 40 cartons.', rep);
  await db.doc('waOutbox/reply_r1').update({ status: 'sent', sentAt: new Date().toISOString(), waId: 'wamid.out1' });
  const shown = await until(async () => { const m = (await db.doc('waConversations/60123456789/messages/out_reply_r1').get()).data(); return m && m.status === 'sent' && m; });
  check('reply: shown in the conversation as sent, by Aminah', shown && shown.by === 'Aminah', shown);
  // Delivery status from Meta
  await webhook({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.out1', status: 'read', timestamp: String(now) }] } }] }] });
  const read = await until(async () => { const m = (await db.doc('waConversations/60123456789/messages/out_reply_r1').get()).data(); return m.status === 'read' && m; });
  check('status: "read" from Meta reaches the message', !!read, null);

  // 3. STOP: offers stop, order updates still go; confirmation sent
  await webhook(inbound('wamid.in2', 'STOP'));
  const ct = await until(async () => { const c = (await db.doc('waContacts/60123456789').get()).data(); return c.promoOptOut && c; });
  check('STOP: offers stopped', ct && ct.promoOptOut === true && ct.optIn === false, ct);
  const conf = await until(async () => (await db.collection('waOutbox').where('event', '==', 'consent').get()).docs[0]);
  check('STOP: confirmation queued', conf && /not get offers/.test(conf.data().text), conf && conf.data());

  // 4. Invoice sharing and payment confirmation
  await db.doc('stsb_invoices/INV-9').set({ invoiceNo: 'INV-9', outletId: 'o1', customer: 'Kedai Ah Seng', total: 120, balance: 70, status: 'partial', date: '2026-11-24', dueDate: '2026-12-24' });
  await db.collection('stsb_wa_requests').doc('r2').set({ kind: 'invoice', invoiceId: 'INV-9', phone: '', by: 'u1', byName: 'Aminah', at: new Date().toISOString() });
  const inv = await until(async () => outbox('inv_r2'));
  check('invoice: message with total, balance and the customer page link', inv && /INV-9/.test(inv.text) && /Balance RM 70\.00/.test(inv.text) && /customer\?t=a{32}/.test(inv.text) && inv.to === '60123456789', inv);
  await db.doc('stsb_collections/pc1').set({ outletId: 'o1', amount: 50, status: 'pending_erp', date: '2026-11-24' });
  await db.doc('stsb_collections/pc1').update({ status: 'accepted' });
  const pay = await until(async () => outbox('pay_pc1'));
  check('payment: "payment received" queued', pay && /Payment received: \*RM 50\.00\*/.test(pay.text), pay);

  // 5. Campaign: approved → sent only to customers who agreed
  await db.doc('waContacts/60198765432').set({ optIn: true });
  await db.doc('stsb_wa_campaigns/c1').set({ name: 'Raya', text: 'Hi {name}, Milo RM 27!', segment: { zone: 'z1' }, scheduledAt: new Date(Date.now() - 60000).toISOString(), status: 'approved', createdBy: 'u1', approvedBy: 'u2' });
  // The emulator makes one topic per scheduled function; find waCampaignRun's
  const topics = await (await fetch('http://127.0.0.1:8085/v1/projects/demo-stfm/topics')).json().catch(() => ({}));
  const topic = ((topics.topics || []).map((t) => t.name).find((n) => /waCampaignRun/.test(n)) || '').split('/').pop();
  if (!topic) console.log('topics:', JSON.stringify(topics).slice(0, 500));
  const pub = await fetch(`http://127.0.0.1:8085/v1/projects/demo-stfm/topics/${topic}:publish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: [{ data: Buffer.from('{}').toString('base64') }] }) });
  const camp = await until(async () => { const c = (await db.doc('stsb_wa_campaigns/c1').get()).data(); return c.status === 'done' && c; }, 30000);
  check('campaign: ran (scheduler)', !!camp, { publish: pub.status, c: (await db.doc('stsb_wa_campaigns/c1').get()).data() });
  if (camp) {
    const q = (await db.collection('waOutbox').where('campaignId', '==', 'c1').get()).docs.map((d) => d.data());
    check('campaign: Bala (said START) and Chong (consent on file) only; Ah Seng said STOP', camp.counts.queued === 2 && camp.counts.noConsent === 1 && q.every((m) => /Reply STOP/.test(m.text)) && q.some((m) => /Hi Kedai Bala/.test(m.text)), { counts: camp.counts, to: q.map((m) => m.to) });
  }

  // 5b. A WhatsApp cart from an outlet on a price list: its own lower price
  await db.doc('stsb_config/waOrders').set({ enabled: true, mode: 'web', markupPct: 10 });
  await db.doc('products/rice').set({ name: 'Rice 5kg', sku: 'RICE5', category: 'Grocery', price: 20, unit: 'pcs' });
  await db.doc('products/oil').set({ name: 'Oil 1L', sku: 'OIL1', category: 'Grocery', price: 10, unit: 'pcs' });
  await db.doc('productMinPrices/oil').set({ minPrice: 9.5 });
  await db.doc('stsb_price_lists/gold').set({ name: 'Gold', active: true, outletIds: ['o2'], items: { rice: { price: 17 } }, rules: [{ category: '', pct: 20 }] });
  await db.doc('waInbox/order_CART1').set({ kind: 'order', from: '60198765432', jid: '60198765432@s.whatsapp.net', name: 'Bala', waId: 'CART1', at: new Date().toISOString(), status: 'new',
    lines: [{ retailerId: 'RICE5', qty: 2 }, { retailerId: 'OIL1', qty: 1 }] });
  const wo = await until(async () => (await db.doc('orders/wa_CART1').get()).data(), 20000);
  const px = wo && Object.fromEntries(wo.items.map((i) => [i.pid, i.price]));
  check('WhatsApp order: list price 17 (not 22), 20% off oil held at its minimum 9.5', px && px.rice === 17 && px.oil === 9.5 && wo.total === 43.5 && wo.items[0].priceList === 'Gold', wo && wo.items);
  // The Sales App price check accepts the list price (no price hold), and still holds a lower one
  const synced = await until(async () => { const o = (await db.doc('orders/wa_CART1').get()).data(); return (o.erpSynced || o.erpHeld || o.priceHold) && o; }, 20000);
  check('price check: the list price is not held', synced && !synced.priceHold, synced && synced.priceHold);
  await db.doc('orders/rep_LOW').set({ id: 'ORD-LOW', outletId: 'o2', zoneId: 'z1', createdBy: 'nobody', status: 'Pending', date: '2026-11-24',
    items: [{ pid: 'rice', name: 'Rice 5kg', price: 16, qty: 1, _lineTotal: 16 }], subtotal: 16, total: 16 });
  const low = await until(async () => { const o = (await db.doc('orders/rep_LOW').get()).data(); return o.priceHold && o; }, 20000);
  check('price check: below the list price is held', low && low.priceHold.status === 'pending' && low.priceHold.expectedSubtotal === 17, low && low.priceHold);
  await db.doc('waInbox/order_CART2').set({ kind: 'order', from: '60123456789', jid: '60123456789@s.whatsapp.net', name: 'Ah Seng', waId: 'CART2', at: new Date().toISOString(), status: 'new',
    lines: [{ retailerId: 'RICE5', qty: 1 }] });
  const wo2 = await until(async () => (await db.doc('orders/wa_CART2').get()).data(), 20000);
  check('WhatsApp order: an outlet on no list pays the WhatsApp price', wo2 && wo2.items[0].price === 22, wo2 && wo2.items);

  // 6. Cloud mode: the server sends; when Meta can't be reached it tries again later
  await db.doc('stsb_config/whatsapp').set({ sender: 'cloud', cloudPhoneNumberId: '123', cloudTemplate: { name: 'business_update', lang: 'en' } }, { merge: true });
  const mode = await until(async () => { const s = (await db.doc('waStatus/outbox').get()).data(); return s && s.sender === 'cloud' && s; });
  check('cloud: wa-sender told to pause', !!mode, null);
  await db.doc('waOutbox/t1').set({ to: '60198765432', text: 'Order ORD-1 is on the way', event: 'dispatched', status: 'pending', attempts: 0, createdAt: new Date().toISOString() });
  const t1 = await until(async () => { const m = await outbox('t1'); return m.via === 'cloud' && m.status !== 'sending' && m; }, 30000);
  check('cloud: claimed and tried; Meta not reachable here → retry later (or sent)', t1 && (t1.status === 'retry' || t1.status === 'sent') && (t1.status !== 'retry' || (t1.attempts === 1 && !!t1.nextAttemptAt)), t1);
  await db.doc('waOutbox/t2').set({ to: '60123456789', text: 'Hi, offer!', event: 'promo', status: 'pending', attempts: 0, createdAt: new Date().toISOString() });
  const t2 = await until(async () => { const m = await outbox('t2'); return m.status === 'opted_out' && m; });
  check('consent: an offer to someone who said STOP is not sent', !!t2, await outbox('t2'));

  console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
