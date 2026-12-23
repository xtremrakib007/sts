// Urgent delivery by rented transport (docs §75): the DIC quotes the charge,
// the customer agrees or says no on their page, and only an agreed charge
// is owed: on the order's amount due everywhere and as an invoice line.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const U = require('../js/urgent-delivery.js');
const erp = require('../functions/erp-sync.js');
const shop = require('../functions/shop-sync.js');
const wa = require('../functions/whatsapp.js');
const portal = require('../functions/customer-portal.js');
const dues = require('../functions/dues-reminder.js');
const acct = require('../js/outlet-account.js');
const R = require('../js/roles.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the browser and server copies are the same', () => {
  assert.equal(read('js/urgent-delivery.js'), read('functions/urgent-delivery.js'));
  assert.equal(read('js/outlet-account.js'), read('functions/outlet-account.js'));
});

test('what is urgent, where it is, what is owed', () => {
  assert.equal(U.isUrgent({ urgent: true }), true);
  assert.equal(U.isUrgent({ deliveryMethod: 'URGENT DELIVERY' }), true, 'the website\'s method');
  assert.equal(U.isUrgent({ deliveryMethod: 'STANDARD' }), false);
  assert.equal(U.stateOf({ urgent: true }), 'requested');
  assert.equal(U.stateOf({ urgent: true, urgentState: 'nonsense' }), 'requested');
  assert.equal(U.stateOf({}), '');
  const o = (st, charge = 80) => ({ urgent: true, urgentState: st, urgentCharge: charge });
  for (const st of ['requested', 'quoted', 'declined', 'withdrawn']) assert.equal(U.chargeOf(o(st)), 0, st);
  assert.equal(U.chargeOf(o('accepted')), 80);
  assert.equal(U.chargeOf(o('sent')), 80);
  assert.equal(U.chargeOf({ urgentState: 'accepted', urgentCharge: 80 }), 0, 'not urgent: nothing');
  assert.equal(U.withCharge(100, o('accepted')), 180);
});

test('request, quote, transport: what is checked', () => {
  assert.match(U.validateRequest({}).error, /urgent/);
  assert.deepEqual(U.validateRequest({ reason: ' Shop opening ', neededBy: '2026-12-22T09:00' }).value, { urgent: true, urgentReason: 'Shop opening', urgentNeededBy: '2026-12-22T09:00' });
  assert.match(U.validateRequest({ reason: 'x', neededBy: 'tomorrow' }).error, /When/);

  assert.match(U.validateQuote({ transporter: 'Lori A' }).error, /charge/);
  assert.match(U.validateQuote({ charge: 20000, transporter: 'Lori A' }).error, /more than/);
  assert.match(U.validateQuote({ charge: 80 }).error, /transporter/);
  assert.match(U.validateQuote({ charge: 80, transporter: 'A', cost: -1 }).error, /negative/);
  const q = U.validateQuote({ charge: '80.456', transporter: ' Lori A ', vehicle: 'WXY 1', cost: '' });
  assert.deepEqual(q.value, { urgentState: 'quoted', urgentCharge: 80.46, urgentTransporter: 'Lori A', urgentVehicle: 'WXY 1', urgentCost: null, urgentNote: '' });
  assert.equal(q.below, false);
  assert.equal(U.validateQuote({ charge: 50, transporter: 'A', cost: 70 }).below, true, 'a loss is warned about');

  assert.match(U.validateSent({ transporter: 'A' }).error, /rental cost/);
  assert.deepEqual(U.validateSent({ transporter: 'A', cost: '60' }).value, { urgentState: 'sent', urgentTransporter: 'A', urgentVehicle: '', urgentCost: 60 });

  const o = (st) => ({ urgent: true, urgentState: st, urgentCharge: 80 });
  assert.deepEqual(U.actions(o('requested')), ['quote', 'withdraw']);
  assert.deepEqual(U.actions(o('quoted')), ['quote', 'withdraw']);
  assert.deepEqual(U.actions(o('accepted')), ['sent', 'withdraw']);
  assert.deepEqual(U.actions(o('declined')), ['quote']);
  assert.deepEqual(U.actions(o('sent')), []);
});

test('the customer answers a quote once', () => {
  assert.equal(U.canRespond({ urgent: true, urgentState: 'quoted', urgentCharge: 80 }), true);
  assert.equal(U.canRespond({ urgent: true, urgentState: 'quoted', urgentCharge: 0 }), false);
  assert.equal(U.canRespond({ urgent: true, urgentState: 'accepted', urgentCharge: 80 }), false);
  assert.deepEqual(U.respond('accept', 'x', 'T').patch, { urgentState: 'accepted', urgentRespondedAt: 'T', urgentDeclineReason: '' });
  assert.deepEqual(U.respond('decline', ' Too dear ', 'T').patch, { urgentState: 'declined', urgentRespondedAt: 'T', urgentDeclineReason: 'Too dear' });
  assert.match(U.respond('maybe').error, /yes or no/);
  const a = U.answerAlert({ orderId: 'ORD-1', customer: 'Kedai A', urgentState: 'accepted', urgent: true, urgentCharge: 80 });
  assert.equal(a.title, '✅ Urgent delivery agreed: ORD-1');
  assert.match(a.body, /Kedai A agreed to 80\.00\. Book the transport\./);
  assert.match(U.answerAlert({ orderId: 'X', urgent: true, urgentState: 'declined', urgentDeclineReason: 'Too dear' }).body, /normal schedule\. “Too dear”/);
});

test('an agreed charge is owed everywhere the amount due is worked out', () => {
  const base = { status: 'Delivered', total: 100, deliveredTotal: 100, returnedTotal: 10, urgent: true, urgentCharge: 50, outletId: 'o', date: '2026-12-20' };
  assert.equal(dues.orderAmountDue({ ...base, urgentState: 'accepted' }), 140);
  assert.equal(dues.orderAmountDue({ ...base, urgentState: 'quoted' }), 90);
  const p = portal.buildCustomerPortal({ outlet: {}, orders: [{ ...base, _docId: 'a', id: 'A', urgentState: 'sent', urgentVehicle: 'WXY 1' }], collections: [] });
  assert.equal(p.balance, 140);
  assert.deepEqual(p.orders[0].urgent, { id: 'a', state: 'sent', charge: 50, neededBy: '', transporter: 'WXY 1' });
  const q = portal.buildCustomerPortal({ outlet: {}, orders: [{ ...base, _docId: 'a', id: 'A', urgentState: 'quoted' }], collections: [] });
  assert.equal(q.balance, 90, 'not until they agree');
  assert.equal(q.orders[0].urgent.state, 'quoted');
  for (const f of ['js/collections.js', 'js/outlets.js']) assert.match(read(f), /UrgentDelivery\.chargeOf\(o\)/, f);
  assert.match(read('js/outlet-account.js'), /\+ urgentCharge\(o\);/);
  assert.match(read('functions/order-controls.js'), /\+ URG\.chargeOf\(o\), 0\)/, 'credit limit');
  assert.match(read('functions/tax-report.js'), /require\('\.\/urgent-delivery'\)\.chargeOf\(o\)/);
  assert.ok(acct);
});

test('the invoice: its own line, no product', () => {
  const line = U.invoiceLine({ urgent: true, urgentState: 'accepted', urgentCharge: 75 });
  assert.deepEqual([line.productId, line.qty, line.price, line.total, line.charge], ['', 1, 75, 75, true]);
  const p = read('public/portal/index.html');
  const fn = p.slice(p.indexOf('function _invoiceFromOrder'), p.indexOf('async function _invFxFor'));
  assert.match(fn, /if \(urgent > 0\) items\.push\(\.\.\.UrgentDelivery\.invoiceLines\(o\)\);/);
  assert.match(fn, /\+ urgent\) \* 100\) \/ 100;/);
});

test('sync: the request goes to the ERP, the quote comes back', () => {
  const e = erp.buildErpOrder({ order: { id: 'ORD-1', urgent: true, urgentReason: 'Opening', urgentNeededBy: '2026-12-22T09:00', urgentState: 'accepted', urgentCharge: 1, items: [] }, docId: 'd1', nowIso: 'now' });
  assert.equal(e.urgent, true);
  assert.equal(e.urgentReason, 'Opening');
  assert.equal(e.urgentNeededBy, '2026-12-22T09:00');
  assert.ok(!('urgentState' in e) && !('urgentCharge' in e), 'the quote is never sent from the app');
  assert.ok(!('urgent' in erp.buildErpOrder({ order: { id: 'X', items: [] }, docId: 'x', nowIso: 'now' })));
  const patch = erp.appPatchFromErp({ urgent: true, status: 'processing' }, { urgent: true, status: 'processing', urgentState: 'quoted', urgentCharge: 80, urgentTransporter: 'Lori A', urgentCost: null }, 'Confirmed');
  assert.equal(patch.urgentState, 'quoted');
  assert.equal(patch.urgentCharge, 80);
  assert.equal(patch.urgentCost, null);
  assert.equal(erp.appPatchFromErp({ urgentState: 'quoted', status: 'processing' }, { urgentState: 'quoted', status: 'processing' }, 'Confirmed'), null);

  const s = shop.appOrderFromShop({ shopOrderId: 'abc', order: { method: 'URGENT DELIVERY', delivery: { date: '2026-12-22', time: '09:30', reason: 'Event' }, items: [], total: 10 }, nowMs: Date.parse('2026-12-21T00:00:00Z') });
  assert.deepEqual([s.urgent, s.urgentReason, s.urgentNeededBy], [true, 'Event', '2026-12-22T09:30']);
  assert.ok(!('urgent' in shop.appOrderFromShop({ shopOrderId: 'abc', order: { method: 'STANDARD', delivery: {}, items: [], total: 10 }, nowMs: 0 })));
});

test('WhatsApp: the quote, once per amount, with the link to agree', () => {
  const before = { status: 'Confirmed', urgent: true, urgentState: 'requested' };
  const after = { ...before, urgentState: 'quoted', urgentCharge: 80 };
  assert.equal(wa.eventFor(before, after), 'urgentQuote');
  assert.equal(wa.eventFor(after, { ...after }), null, 'nothing new');
  assert.equal(wa.eventFor(after, { ...after, urgentCharge: 90 }), 'urgentQuote', 'a new amount');
  const plan = wa.outboxPlan({ cfg: { enabled: true, portalBase: 'https://x/customer?t=' }, event: 'urgentQuote', orderId: 'abc',
    order: { id: 'ORD-1', urgent: true, urgentState: 'quoted', urgentCharge: 80, urgentNeededBy: '2026-12-22T09:00', outletId: 'o' }, outlet: { name: 'Kedai', phone: '0123456789', portalToken: 'a'.repeat(32) }, company: 'Co' });
  assert.ok(plan.doc, plan.reason);
  assert.match(plan.doc.text, /urgent delivery of order \*ORD-1\*\.\nNeeded by: 2026-12-22 09:00/);
  assert.match(plan.doc.text, /The charge is \*.*80\.00\*, added to your bill\./);
  assert.match(plan.doc.text, /normal delivery schedule at no extra charge/);
  assert.match(plan.doc.text, /Agree or say no here:\nhttps:\/\/x\/customer\?t=a{32}&urgent=abc/);
  assert.match(read('functions/index.js'), /if \(event === 'urgentQuote'\) await db\(\)\.doc\(`waOutbox\/\$\{wa\.outboxId\(orderId, event\)\}_\$\{Math\.round\(Number\(after\.urgentCharge\) \* 100\)\}`\)/);
});

test('server: the customer\'s answer changes the ERP order, checked in a transaction', () => {
  const idx = read('functions/index.js');
  const fn = idx.slice(idx.indexOf('async function _urgentAnswer'), idx.indexOf('exports.customerPortal'));
  assert.match(fn, /ord\.outletId !== od\.id/);
  assert.match(fn, /where\('appDocId', '==', oid\)/);
  assert.match(fn, /runTransaction/);
  assert.match(fn, /URGD\.canRespond\(e\)/);
  assert.match(fn, /The charge has changed/);
  assert.match(fn, /screen: 'urgentDeliveries'/);
  assert.match(idx, /req\.body\.action === 'urgent'\) \{ await _urgentAnswer\(req, res, od, zid\); return; \}/);
});

test('rules: only the ERP quotes; the DIC moves it on, never to agreed', () => {
  const r = read('firestore.rules');
  assert.match(r, /\(to == 'quoted' && from in \['', 'requested', 'quoted', 'declined', 'withdrawn'\]\)/);
  assert.match(r, /\(to == 'sent' && from == 'accepted'\)/);
  assert.doesNotMatch(r.slice(r.indexOf('function _urgentMoveOk'), r.indexOf('function _urgentDicOk')), /'accepted' \)|to == 'accepted'/);
  assert.match(r, /\|\| _urgentDicOk\(\)/);
  assert.equal((r.match(/&& _noUrgentQuote\(\)/g) || []).length, 2, 'root and zone order create');
  for (const k of U.QUOTE_FIELDS) assert.ok(r.slice(r.indexOf('function _noUrgentQuote'), r.indexOf('function _noUrgentQuote') + 600).includes(`'${k}'`), k);
});

test('apps: ERP page, Sales App option, customer page', () => {
  const p = read('public/portal/index.html');
  for (const s of ['window.urgentDeliveries = async function', 'window.ugQuoteSave = async function', 'window.ugSentSave = async function', 'window.ugWithdraw = async function',
    "urgentDeliveries: () => window.urgentDeliveries()", "where('urgent', '==', true)", "['urgentQuote', '⚡ Urgent delivery"]) assert.ok(p.includes(s), s);
  assert.match(p, /<script defer src="\/vendor\/urgent-delivery\.js(?:\?v=\w+)?"><\/script>/);
  assert.ok(R.PORTAL_MODES.dic.pages.includes('urgentDeliveries'));
  assert.ok(R.PORTAL_MODES.director.pages.includes('urgentDeliveries'));
  assert.match(read('index.html'), /<script src="js\/urgent-delivery\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('index.html'), /id="ordUrgent"/);
  assert.match(read('build.js'), /'js\/urgent-delivery\.js': 'vendor\/urgent-delivery\.js'/);
  assert.match(read('js/orders.js'), /\.\.\.\(urgentReq&&!vanSale\?urgentReq:\{\}\)/);
  const c = read('public/customer.html');
  assert.match(c, /urgentId = idOk\(qs\.get\('urgent'\)\)/);
  assert.match(c, /body: JSON\.stringify\(\{action: 'urgent', order: id, answer, charge, reason\}\)/);
  assert.equal((c.match(/ugQuoted: \(c\) =>/g) || []).length, 2, 'English and Malay');
});

test('the urgent quote is copied to the shop order (Track your order, shop admin)', () => {
  const S = require('../functions/shop-sync');
  const app = {source: 'shop', deliveryMethod: 'URGENT DELIVERY', urgent: true, urgentState: 'quoted', urgentCharge: 45, urgentTransporter: 'Lori Ali', urgentCost: 30, urgentQuotedAt: '2026-12-21T02:00:00.000Z'};
  const p = S.shopUrgentPatch(app, {});
  assert.deepEqual(p, {urgent: {state: 'quoted', charge: 45, transporter: 'Lori Ali', at: '2026-12-21T02:00:00.000Z'}});
  assert.ok(!('cost' in p.urgent), 'the rental cost never goes to the shop');
  assert.equal(S.shopUrgentPatch(app, {urgent: p.urgent}), null, 'nothing changed');
  assert.equal(S.shopUrgentPatch({...app, urgentState: 'accepted'}, {urgent: p.urgent}).urgent.state, 'accepted');
  assert.equal(S.shopUrgentPatch({status: 'Confirmed'}, {}), null, 'normal order');
  assert.equal(S.shopNeedsUpdate({status: 'Confirmed'}, {status: 'Confirmed'}), false);
  assert.equal(S.shopNeedsUpdate({status: 'Confirmed'}, {status: 'Assigned'}), true);
  assert.equal(S.shopNeedsUpdate({urgentState: 'requested'}, {urgentState: 'quoted'}), true);
  assert.equal(S.shopNeedsUpdate({urgentCharge: 40}, {urgentCharge: 45}), true);
  const idx = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
  assert.match(idx, /!shop\.shopNeedsUpdate\(before, after\)\) return null;/);
  assert.match(idx, /tx\.update\(ref, \{ \.\.\.\(patch \|\| \{\}\), \.\.\.\(urgent \|\| \{\}\) \}\);/);
});
