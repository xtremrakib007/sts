// Payments core (docs §73): the company's merchant settings, QR payments that
// wait for finance, the payment audit log, and failed subscription payments.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const M = require('../js/merchant.js');
const PC = require('../js/payment-controls.js');
const PA = require('../functions/payment-audit.js');
const { buildErpCollection } = require('../functions/erp-sync.js');
const B = require('../saas/billing/billing.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

test('the browser and server copies are the same', () => {
  assert.equal(read('js/merchant.js'), read('functions/merchant.js'));
  assert.equal(read('js/payment-controls.js'), read('functions/payment-controls.js'));
});

test('merchant settings: defaults and cleaning', () => {
  const c = M.config(null);
  assert.equal(c.status, 'not_started');
  assert.equal(c.qrName, 'DuitNow QR');
  assert.deepEqual(c.methods, []);
  const d = M.config({ status: 'weird', provider: 'x', methods: ['qr', 'qr', 'cash'], qrImage: 'javascript:alert(1)', settlementLast4: '12ab' });
  assert.equal(d.status, 'not_started');
  assert.equal(d.provider, '');
  assert.deepEqual(d.methods, ['qr']);
  assert.equal(d.qrImage, '', 'only pictures');
  assert.equal(d.settlementLast4, '');
  assert.equal(M.config({ qrImage: 'data:image/png;base64,' + 'A'.repeat(M.MAX_IMAGE) }).qrImage, '', 'too big');
});

test('merchant settings: what is checked before saving', () => {
  const ok = M.validate({ status: 'approved', provider: 'bank_qr', methods: ['qr'], qrImage: PNG, settlementLast4: '4321' });
  assert.equal(ok.ok, true, ok.errors.join());
  const bad = (x) => M.validate(x).errors.join(' | ');
  assert.match(bad({ settlementLast4: '12x' }), /4 digits|last 4/i);
  assert.match(bad({ status: 'approved', methods: [] }), /provider/i);
  assert.match(bad({ status: 'approved', provider: 'n2tap', methods: ['card'] }), /merchant id/i);
  assert.match(bad({ status: 'approved', provider: 'bank_qr', methods: ['qr'] }), /picture|image|QR/i);
  assert.match(bad({ provider: 'bank_qr', methods: ['card'] }), /card|n2tap/i);
  assert.match(bad({ status: 'approved', provider: 'n2tap', merchantId: '123456789012', methods: ['card'] }), /account/i);
});

test('QR is offered only when approved with a picture; card and wallet are not live yet', () => {
  assert.equal(M.qrReady({ status: 'approved', provider: 'bank_qr', methods: ['qr'], qrImage: PNG }), true);
  assert.equal(M.qrReady({ status: 'submitted', provider: 'bank_qr', methods: ['qr'], qrImage: PNG }), false);
  assert.equal(M.qrReady({ status: 'approved', provider: 'bank_qr', methods: ['qr'] }), false);
  assert.deepEqual(M.liveMethods({ status: 'approved', provider: 'n2tap', merchantId: 'N2T-77', methods: ['qr', 'card', 'wallet'], qrImage: PNG }), ['qr']);
  assert.deepEqual(M.LIVE_METHODS, ['qr']);
});

test('changes: ids masked, pictures not copied into the log', () => {
  const ch = M.changes({ merchantId: 'N2T-00001234' }, { merchantId: 'N2T-00005678', qrImage: PNG, status: 'approved' });
  const by = Object.fromEntries(ch.map((c) => [c.field, c]));
  assert.equal(by.merchantId.to, '••••5678');
  assert.ok(!JSON.stringify(ch).includes('N2T-0000'));
  assert.equal(by.qrImage.from, 'none');
  assert.equal(by.qrImage.to, 'a picture');
  assert.ok(!JSON.stringify(ch).includes('base64'));
  assert.equal(by.status.to, 'approved');
  assert.deepEqual(M.changes({ note: 'x' }, { note: 'x' }), []);
});

test('a QR payment is not paid until finance confirms', () => {
  const qr = { amount: 50, awaitConfirm: true, status: 'pending_erp' };
  assert.equal(PC.awaiting(qr), true);
  assert.equal(PC.counts(qr), false);
  assert.equal(PC.amountOf(qr), 0);
  assert.equal(PC.counts({ ...qr, status: 'accepted' }), true);
  assert.equal(PC.awaiting({ ...qr, status: 'rejected' }), false, 'rejected: not waiting, just not counted');
  assert.equal(PC.counts({ ...qr, status: 'rejected' }), false);
  assert.equal(PC.counts({ amount: 50, status: 'pending_erp' }), true, 'cash still counts as before');

  // The Sales App and customer page use the same rule.
  const core = read('js/core.js');
  const fn = core.slice(core.indexOf('function payCounts('), core.indexOf('async function sfAdd'));
  const payCounts = new Function(fn + '; return payCounts;')();
  assert.equal(payCounts(qr), false);
  assert.equal(payCounts({ ...qr, erpStatus: 'accepted' }), true);
  assert.equal(payCounts({ amount: 5 }), true);
  assert.equal(payCounts({ amount: 5, erpStatus: 'void' }), false);
  assert.match(read('functions/customer-portal.js'), /c\.awaitConfirm === true && String\(c\.erpStatus \|\| c\.status \|\| ''\) !== 'accepted'/);
});

test('the flag reaches the ERP copy and cannot be edited away', () => {
  const e = buildErpCollection({ collection: { id: 'p1', amount: 50, mode: 'DuitNow QR', awaitConfirm: true, payChannel: 'qr' }, docId: 'p1', nowIso: '2026-12-21T00:00:00Z' });
  assert.equal(e.awaitConfirm, true);
  assert.equal(e.payChannel, 'qr');
  const cash = buildErpCollection({ collection: { id: 'p2', amount: 5, mode: 'Cash' }, docId: 'p2', nowIso: '2026-12-21T00:00:00Z' });
  assert.ok(!('awaitConfirm' in cash));
  assert.match(read('firestore.rules'), /_payMoneyKeys\(\) \{ return \[[^\]]*'awaitConfirm', 'payChannel'\]/);
});

test('audit: merchant changes and payment decisions', () => {
  assert.equal(PA.merchantEvent({ note: 'a' }, { note: 'a', updatedBy: 'u1' }), null);
  const m = PA.merchantEvent(null, { status: 'submitted', provider: 'n2tap', updatedBy: 'u1', updatedByName: 'Aina' });
  assert.equal(m.action, 'created');
  assert.equal(m.byName, 'Aina');
  assert.ok(m.changes.some((c) => c.field === 'provider'));

  const p = { amount: 50, method: 'DuitNow QR', outletId: 'o1', customer: 'Kedai A', awaitConfirm: true, status: 'pending_erp', repId: 'r1', repName: 'Ali' };
  const a = PA.collectionEvent(null, p, 'p1');
  assert.equal(a.action, 'entered');
  assert.equal(a.qr, true);
  assert.equal(a.byName, 'Ali');
  const ok = PA.collectionEvent(p, { ...p, status: 'accepted', acceptedBy: 'f1' }, 'p1');
  assert.deepEqual([ok.action, ok.from, ok.to, ok.by], ['accepted', 'pending_erp', 'accepted', 'f1']);
  const no = PA.collectionEvent(p, { ...p, status: 'rejected', rejectedBy: 'f1', rejectReason: 'Not in the bank' }, 'p1');
  assert.equal(no.reason, 'Not in the bank');
  assert.equal(PA.collectionEvent(p, { ...p, appDeletedAt: 'x' }, 'p1').action, 'deleted_in_app');
  assert.equal(PA.collectionEvent(p, { ...p, notes: 'typo' }, 'p1'), null, 'other edits are not logged');
  assert.equal(PA.collectionEvent(p, null, 'p1'), null);
});

test('server: one audit entry per event, and nobody can write the log', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.paymentAuditMerchant = functions\.firestore\.document\(`\$\{erp\.erpCol\('config'\)\}\/merchant`\)/);
  assert.match(idx, /exports\.paymentAuditCollection = functions\.firestore\.document\(`\$\{erp\.erpCol\('collections'\)\}\/\{id\}`\)/);
  const fn = idx.slice(idx.indexOf('async function _payAudit'), idx.indexOf('exports.paymentAuditMerchant'));
  assert.match(fn, /\.doc\(`\$\{erp\.erpCol\('payment_audit'\)\}\/\$\{eventId\}`\)\s*\.create\(/);
  assert.match(fn, /already exists/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_payment_audit\/\{id\} \{\s*allow read: if isStsbFinance\(\) \|\| isStsbDirector\(\) \|\| isStsbERPAdmin\(\);\s*allow write: if false;/);
  assert.match(rules, /configId == 'merchant' && \(isStsbDirector\(\) \|\| stsbActive\('head_of_accounts'\)\)/);
  assert.match(rules, /request\.resource\.data\.get\('qrImage', ''\)\.size\(\) <= 400000/);
});

test('delivery: QR shows the company picture, needs a reference and waits for finance', () => {
  const d = read('js/deliveries.js');
  assert.match(d, /rootDocRef\('stsb_config','merchant'\)/);
  assert.match(d, /Merchant\.qrReady\(/);
  assert.match(d, /m==='qr'\?'to_confirm'/);
  assert.match(d, /awaitConfirm:true,payChannel:'qr'/);
  assert.match(d, /id="cdQrRef"/);
  assert.match(read('js/delivery-report.js'), /qr: 'QR \(finance confirms\)'/);
  assert.match(read('build.js'), /'js\/merchant\.js': 'vendor\/merchant\.js'/);
  assert.match(read('index.html'), /<script src="js\/merchant\.js(?:\?v=\w+)?"><\/script>/);
});

test('ERP: merchant card, QR payments waiting, audit list', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/merchant\.js(?:\?v=\w+)?"><\/script>/);
  for (const s of ['window.mcEdit = function', 'window.mcSave = async function', 'function _merchantCard', 'function _payAuditCard', '_mcQrAlert(', "_soft(() => null, 'Merchant settings')"]) assert.ok(p.includes(s), s);
  assert.match(p, /orderBy\('at', ?'desc'\), ?limit\(60\)/);
});

test('subscriptions: a failed card payment tells the company and the owner', () => {
  assert.equal(B.failureNote({ attempts: 2, nextTry: '2026-12-24', amount: 49, currency: 'USD' }),
    'The card payment of USD 49.00 failed (try 2). It is tried again on 2026-12-24, or pay now with the link.');
  assert.equal(B.failureNote({}), 'The card payment failed. It will not be tried again: pay now with the link.');
  assert.equal(read('saas/billing/billing.js'), read('saas/platform/functions/billing.js'));
  assert.match(read('saas/status.js'), /message: plan\.message \|\| ''/);
  assert.match(read('saas/console/lib.js'), /payNote: \(s\.plan && s\.plan\.message\) \|\| ''/);
  assert.match(read('saas/console/index.html'), /r\.payNote/);
});
