// Receipts (js/receipts.js): payment receipts, handover ("collection
// received") receipts, the signed invoice copy rule, and their WhatsApp
// outbox messages; plus the wiring in the app, the ERP, the server and rules.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const R = require('../js/receipts.js');

test('the server copy is the same file', () => {
  assert.equal(read('functions/receipts.js'), read('js/receipts.js'));
});

test('amount in words', () => {
  assert.equal(R.words(0), 'Zero Only');
  assert.equal(R.words(5), 'Five Only');
  assert.equal(R.words(21), 'Twenty-One Only');
  assert.equal(R.words(1250.5), 'One Thousand Two Hundred Fifty and 50/100');
  assert.equal(R.words(1000000), 'One Million Only');
  assert.equal(R.words(310.07), 'Three Hundred Ten and 07/100');
});

const company = { name: 'Sairah Trading Sdn Bhd', phone: '03-1234 5678' };
const col = { id: 'COL-AB12CD', outletId: 'o1', amount: 500, mode: 'Cash', date: '2026-12-23', createdByName: 'Ali',
  createdAt: '2026-12-23T06:05:00Z', notes: 'Delivery ORD-9', orderId: 'ORD-9' };

test('payment receipt: number, amount, words, who', () => {
  const r = R.paymentReceipt(col, { company, outletName: 'Kedai Ah Seng', balance: 120 });
  assert.equal(r.no, 'COL-AB12CD');
  assert.equal(r.customer, 'Kedai Ah Seng');
  assert.equal(r.amount, 500);
  assert.equal(r.words, 'Five Hundred Only');
  assert.equal(r.by, 'Ali');
  assert.equal(r.balance, 120);
  assert.equal(r.clearing, false);
  assert.equal(r.cancelled, '');
  const t = R.paymentText(r, 'https://x/customer?t=abc&rcpt=d1');
  for (const s of ['Payment receipt COL-AB12CD', 'Kedai Ah Seng', '500.00', 'Five Hundred Only', 'Collected by: Ali', 'Balance still due', 'View or print: https://x/customer?t=abc&rcpt=d1', 'For: ORD-9'])
    assert.ok(t.includes(s), s);
  const h = R.paymentHtml(r);
  assert.ok(h.startsWith('<!DOCTYPE html>'));
  assert.ok(h.includes('OFFICIAL RECEIPT') && h.includes('COL-AB12CD') && h.includes('Kedai Ah Seng'));
});

test('payment receipt: cheque and QR count once cleared; void ones say so; text is escaped', () => {
  const chq = R.paymentReceipt({ ...col, mode: 'Cheque', paymentRef: '001234', chequeBank: 'Maybank', chequeDate: '2026-12-30' }, { company });
  assert.equal(chq.clearing, true);
  assert.ok(R.paymentText(chq).includes('ref 001234 · Maybank · dated 2026-12-30'));
  assert.ok(R.paymentText(chq).includes('counts once it reaches our bank'));
  assert.equal(R.paymentReceipt({ ...col, mode: 'DuitNow QR', awaitConfirm: true }, {}).clearing, true);
  const v = R.paymentReceipt({ ...col, erpStatus: 'void' }, { company });
  assert.equal(v.cancelled, 'void');
  assert.ok(R.paymentHtml(v).includes('VOID'));
  assert.ok(R.paymentText(v).includes('voided'));
  const x = R.paymentHtml(R.paymentReceipt(col, { company: { name: '<b>X</b>' }, outletName: 'A & "B"' }));
  assert.ok(!x.includes('<b>X</b>') && x.includes('&lt;b&gt;X&lt;/b&gt;') && x.includes('A &amp; &quot;B&quot;'));
});

const ho = { id: 'abcDEF123456', by: 'u1', byName: 'Rahim', date: '2026-12-23', collected: 1200, expensesTotal: 50, expected: 1150,
  declared: 1150, received: 1140, diff: -10, status: 'short', confirmedByName: 'Cashier Lim', confirmedAt: '2026-12-23T10:00:00Z',
  lines: [{ id: 'COL-1', outletId: 'o1', amount: 700 }, { id: 'COL-2', outletId: 'o2', amount: 500, orderId: 'ORD-2' }] };

test('handover receipt', () => {
  assert.equal(R.handoverNo('abcDEF123456'), 'HO-ABCDEF12');
  assert.equal(R.handoverDone(ho), true);
  assert.equal(R.handoverDone({ ...ho, status: 'submitted' }), false);
  const r = R.handoverReceipt(ho, { company, outletName: (id) => ({ o1: 'Kedai A', o2: 'Kedai B' })[id] });
  assert.equal(r.no, 'HO-ABCDEF12');
  assert.equal(r.from, 'Rahim');
  assert.equal(r.receivedBy, 'Cashier Lim');
  assert.equal(r.received, 1140);
  assert.deepEqual(r.lines.map((l) => l.customer), ['Kedai A', 'Kedai B']);
  const t = R.handoverText(r);
  for (const s of ['Collection received HO-ABCDEF12', 'From: *Rahim*', '1,140.00', 'Short by', '10.00', 'Payments: 2', 'Received by: Cashier Lim']) assert.ok(t.includes(s), s);
  const h = R.handoverHtml(r);
  assert.ok(h.includes('COLLECTION RECEIVED') && h.includes('Kedai B') && h.includes('ORD-2'));
  assert.ok(R.handoverText(R.handoverReceipt({ ...ho, status: 'ok', diff: 0 }, {})).includes('✅ Received in full'));
});

test('signed copy: needed on credit, not when paid in full or not delivered', () => {
  assert.equal(R.signedCopyNeeded({ outcome: 'full', method: 'pending', paid: 0, due: 100 }), true);
  assert.equal(R.signedCopyNeeded({ outcome: 'partial', method: 'cash', paid: 40, due: 100 }), true, 'part paid');
  assert.equal(R.signedCopyNeeded({ outcome: 'full', method: 'cash', paid: 100, due: 100 }), false);
  assert.equal(R.signedCopyNeeded({ outcome: 'full', method: 'cheque', paid: 100, due: 100 }), false);
  assert.equal(R.signedCopyNeeded({ outcome: 'failed', method: 'pending', paid: 0, due: 100 }), false);
});

test('signed copy: what is wrong, and its two documents', () => {
  const jpg = 'data:image/jpeg;base64,' + 'A'.repeat(200);
  assert.equal(R.signedCopyProblem({ needed: false }), '');
  assert.match(R.signedCopyProblem({ needed: true, photo: '' }), /chop and signature/);
  assert.match(R.signedCopyProblem({ needed: true, missing: true, reason: '' }), /why/);
  assert.equal(R.signedCopyProblem({ needed: true, missing: true, reason: 'Customer refused to sign' }), '');
  assert.equal(R.signedCopyProblem({ needed: true, photo: jpg }), '');
  assert.match(R.signedCopyProblem({ needed: true, photo: 'data:text/html,x' }), /not a picture/);
  assert.match(R.signedCopyProblem({ needed: true, photo: 'data:image/jpeg;base64,' + 'A'.repeat(R.MAX_PHOTO) }), /too large/);
  const order = { id: 'ORD-9', outletId: 'o1', outletName: 'Kedai A', total: 300, zoneId: 'z1' };
  const a = R.signedCopyDocs({ order, orderDocId: 'doc9', photo: jpg, due: 300, by: 'u1', byName: 'Driver', at: '2026-12-23T01:00:00Z', lat: 3.1, lng: 101.6 });
  assert.equal(a.meta.missing, false);
  assert.equal(a.meta.orderId, 'ORD-9');
  assert.equal(a.meta.orderDocId, 'doc9');
  assert.equal(a.meta.reason, '');
  assert.equal(a.meta.lat, 3.1);
  assert.ok(!('photo' in a.meta), 'the photo is its own document');
  assert.deepEqual(a.file, { photo: jpg, by: 'u1', at: '2026-12-23T01:00:00Z' });
  const b = R.signedCopyDocs({ order, orderDocId: 'doc9', missing: true, reason: 'Customer has no chop with them', by: 'u1', at: 'x' });
  assert.equal(b.meta.missing, true);
  assert.equal(b.meta.reason, 'Customer has no chop with them');
  assert.equal(b.file, null);
  assert.ok(!('lat' in b.meta));
  assert.equal(R.signedCopyDocs({ order, orderDocId: 'd', photo: jpg, source: 'office' }).meta.source, 'office');
});

test('WhatsApp: the receipt to the customer, and why not', () => {
  const cfg = { enabled: true };
  const outlet = { name: 'Kedai A', phone: '012-345 6789' };
  const phoneOf = (p) => String(p || '').replace(/\D/g, '').replace(/^0/, '60');
  const p = R.receiptOutbox({ cfg, collection: col, outlet, company, link: 'L', phoneOf, now: 'T' });
  assert.equal(p.reason, 'queued');
  assert.equal(p.doc.to, '60123456789');
  assert.equal(p.doc.event, 'paymentReceipt');
  assert.equal(p.doc.status, 'pending');
  assert.ok(p.doc.text.includes('COL-AB12CD') && p.doc.text.includes('View or print: L'));
  assert.equal(R.receiptOutbox({ cfg: { enabled: false }, collection: col, outlet, phoneOf }).reason, 'off');
  assert.equal(R.receiptOutbox({ cfg: { enabled: true, events: { paymentReceipt: false } }, collection: col, outlet, phoneOf }).reason, 'off');
  assert.equal(R.receiptOutbox({ cfg, collection: col, outlet: { ...outlet, whatsappOptOut: true }, phoneOf }).reason, 'opted_out');
  assert.equal(R.receiptOutbox({ cfg, collection: col, outlet: { name: 'x' }, phoneOf }).reason, 'no_mobile');
  assert.equal(R.receiptOutbox({ cfg, collection: { ...col, amount: 0 }, outlet, phoneOf }).reason, 'no_amount');
  assert.equal(R.receiptOutbox({ cfg, collection: col, outlet: null, phoneOf }).reason, 'no_outlet');
  // signed with the sender name of the WhatsApp settings
  assert.ok(R.receiptOutbox({ cfg: { enabled: true, senderName: 'ST FRESH' }, collection: col, outlet, phoneOf }).doc.text.includes('ST FRESH'));
});

test('WhatsApp: the handover receipt to the person who handed over', () => {
  const phoneOf = (p) => String(p || '').replace(/\D/g, '').replace(/^0/, '60');
  const p = R.handoverOutbox({ cfg: { enabled: true }, handover: ho, person: { phone: '019-888 7777' }, company, phoneOf });
  assert.equal(p.reason, 'queued');
  assert.equal(p.doc.to, '60198887777');
  assert.equal(p.doc.event, 'handoverReceipt');
  assert.equal(R.handoverOutbox({ cfg: { enabled: true }, handover: { ...ho, status: 'submitted' }, person: { phone: '0198887777' }, phoneOf }).reason, 'not_counted');
  assert.equal(R.handoverOutbox({ cfg: { enabled: true, events: { handoverReceipt: false } }, handover: ho, person: { phone: '0198887777' }, phoneOf }).reason, 'off');
  assert.equal(R.handoverOutbox({ cfg: { enabled: true }, handover: ho, person: {}, phoneOf }).reason, 'no_mobile');
});

test('wiring: app, ERP, server, rules, customer page', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('src="js/receipts.js"') > html.indexOf('src="js/cash-handover-ui.js"'));
  assert.ok(html.indexOf('src="js/receipts-ui.js"') > html.indexOf('src="js/receipts.js"'));
  assert.ok(html.includes('id="cashBarCol"'), 'reps hand over cash from Collection');
  const build = read('build.js');
  assert.ok(build.includes("'js/receipts.js': 'vendor/receipts.js'") && build.includes("'js/receipts-ui.js',"));
  const col = read('js/collections.js');
  assert.ok(col.includes('showPaymentReceipt({...rec,createdAt:new Date()},left)'), 'receipt after a payment');
  assert.ok(col.includes("onclick=\"showPaymentReceipt((window.__colRows||{})['${c._docId}'])\""), 'receipt from the list');
  const del = read('js/deliveries.js');
  assert.ok(del.includes("b.set(SF.doc(SF.db,'signedInvoices',ordDocId),sc.meta)"));
  assert.ok(del.includes("b.set(SF.doc(SF.db,'signedInvoices',ordDocId,'files','photo'),sc.file)"));
  assert.ok(del.includes('Receipts.signedCopyProblem({needed:true,photo:_cdInvPhoto,missing:invMissing,reason:invReason})'));
  assert.ok(del.includes('showPaymentReceipt({...paid,createdAt:new Date(now)},null)'));
  assert.match(read('js/cash-handover-ui.js'), /\['delivery_man', 'sales_rep'\]\.includes\(CU\.role\)/);
  const fn = read('functions/index.js');
  assert.ok(fn.includes("await _queueReceipt(snap.id, d, null);") && fn.includes('await _queueReceipt(snap.id, d, ctx.params.zoneId);'));
  assert.ok(fn.includes('waOutbox/rcpt_') && fn.includes('waOutbox/ho_${change.after.id}'));
  assert.ok(fn.includes("const rcpt = String(req.query.rcpt || '');") && fn.includes("const signedId = String(req.query.signed || '');"));
  const rules = read('firestore.rules');
  assert.ok(rules.includes('match /signedInvoices/{orderDocId}') && rules.includes('match /files/{fileId}'));
  assert.ok(rules.includes('&& (_isDeliveryMan(ud()) || _isSalesRep(ud()))'), 'reps hand over cash');
  assert.ok(rules.includes('allow update: if isSignedIn() && (_isCashier(ud()) || _isDic(ud()) || _isAdmin(ud()) || isStsbERPAdmin())'), 'the DIC counts');
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/receipts\.js(\?v=[0-9a-f]+)?"><\/script>/, 'the build may stamp a version on it');
  for (const s of ['window.handoverReceipt = async function', 'window.viewSignedCopy = async function',
    'window.addSignedCopy = function', '${_signedCell(i)}', "['paymentReceipt', '🧾 Payment receipt", "'stockLedger', 'cashHandover', 'staffChat'"]) assert.ok(portal.includes(s), s);
  assert.ok(read('js/roles.js').includes("'stockLedger', 'cashHandover'], home: 'myJobs'"));
  const cust = read('public/customer.html');
  for (const s of ['data-rcpt=', 'data-signed=', "'&rcpt=' + encodeURIComponent(id)", "'&signed=' + encodeURIComponent(id)"]) assert.ok(cust.includes(s), s);
});

test('customer page: signed copies and payment receipts', () => {
  const P = require('../functions/customer-portal.js');
  const d = P.buildCustomerPortal({
    outlet: { name: 'Kedai A' },
    orders: [{ _docId: 'd1', id: 'ORD-1', total: 100, status: 'Delivered', outletId: 'o1', date: '2026-12-20' },
      { _docId: 'd2', id: 'ORD-2', total: 50, status: 'Delivered', outletId: 'o1', date: '2026-12-21' }],
    collections: [{ _docId: 'c1', id: 'COL-1', outletId: 'o1', amount: 30, mode: 'Cash', date: '2026-12-22' }],
    signed: new Set(['d1']),
  });
  assert.deepEqual(d.orders.map((o) => [o.number, o.signed]).sort(), [['ORD-1', 'd1'], ['ORD-2', '']]);
  assert.equal(d.payments[0].receipt, 'c1');
  assert.equal(P.buildCustomerPortal({ outlet: {}, orders: [{ _docId: 'd1', total: 1 }], collections: [] }).orders[0].signed, '', 'no list, no button');
});
