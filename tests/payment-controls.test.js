const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../js/payment-controls.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('rejected and voided payments stop counting; waiting and accepted ones count', () => {
  assert.equal(P.counts({ amount: 5 }), true, 'a new app payment');
  assert.equal(P.counts({ amount: 5, erpStatus: 'pending_erp' }), true);
  assert.equal(P.counts({ amount: 5, erpStatus: 'accepted' }), true);
  assert.equal(P.counts({ amount: 5, erpStatus: 'rejected' }), false, 'app copy, rejected by the ERP');
  assert.equal(P.counts({ amount: 5, status: 'void' }), false, 'ERP record, voided');
  assert.equal(P.counts({ amount: 5, status: 'accepted', _deleted: true }), false);
  assert.equal(P.amountOf({ amount: 5, erpStatus: 'void' }), 0);
});

test('the same payment twice: same reference, or same outlet, amount, method and day', () => {
  const a = { id: 'a', outletId: 'o1', amount: 100, method: 'Cash', date: '2026-12-17', status: 'accepted' };
  const others = [
    a,
    { id: 'b', outletId: 'o1', amount: 100, mode: 'cash', date: '2026-12-17' },                 // same, typed in the app
    { id: 'c', outletId: 'o1', amount: 100, method: 'Cash', date: '2026-12-16' },               // another day
    { id: 'd', outletId: 'o2', amount: 100, method: 'Cash', date: '2026-12-17' },               // another outlet
    { id: 'e', outletId: 'o1', amount: 100, method: 'Cash', date: '2026-12-17', status: 'rejected' }, // rejected: not a twin
    { id: 'f', outletId: 'o1', amount: 250, method: 'Cheque', date: '2026-12-01', ref: 'MBB 123-456' },
  ];
  assert.deepEqual(P.duplicatesOf(a, others), [{ id: 'b', why: 'same amount, method and day' }]);
  const chq = { id: 'g', outletId: 'o1', amount: 99, method: 'Cheque', date: '2026-12-17', ref: 'mbb123456' };
  assert.deepEqual(P.duplicatesOf(chq, others), [{ id: 'f', why: 'same reference MBB123456' }], 'the same cheque, whatever the amount');
  assert.deepEqual(P.duplicatesOf({ id: 'h', customer: 'Walk-in Ali', amount: 10, method: 'Cash', date: 'x' },
    [{ id: 'i', customer: 'walk-in ali', amount: 10, method: 'cash', date: 'x' }]).map((d) => d.id), ['i'], 'no outlet: by name');
  assert.deepEqual(P.duplicatesOf({ id: 'j', amount: 10, date: 'x' }, others), [], 'no customer: nothing to compare');
  assert.equal(P.modeOf({ mode: 'Online Transfer' }), 'online');
  assert.equal(P.modeOf({ method: 'Bank Transfer' }), 'online');
});

test('after the ERP decides, a Sales App change cannot move the money', () => {
  const erp = { status: 'accepted', amount: 100, method: 'Cash', date: '2026-12-17', outletId: 'o1', orderRef: 'ORD-1', notes: 'a' };
  const r = P.lockPatch(erp, { amount: 10, method: 'Cash', date: '2026-12-01', outletId: 'o1', orderRef: 'ORD-1', notes: 'b', updatedAt: 't' });
  assert.deepEqual(r.payload, { notes: 'b', updatedAt: 't' }, 'notes still come through');
  assert.deepEqual(r.blocked, { amount: { from: 100, to: 10 }, date: { from: '2026-12-17', to: '2026-12-01' } });
  assert.equal(P.lockPatch(erp, { amount: 100.001, notes: 'c' }).blocked, null, 'the same amount is no change');
  const waiting = P.lockPatch({ status: 'pending_erp', amount: 100 }, { amount: 90 });
  assert.deepEqual([waiting.payload.amount, waiting.blocked], [90, null], 'not decided yet: the app copy leads');
  assert.deepEqual(P.lockPatch(null, { amount: 5 }).payload, { amount: 5 }, 'new payment');
});

test('void requests: a reason, in the asker\'s own name, one at a time', () => {
  const vr = { status: 'pending', reason: 'Entered twice', by: 'rep', byName: 'Siti', at: 't1' };
  assert.equal(P.voidRequestProblem(vr, 'rep'), '');
  assert.match(P.voidRequestProblem({ ...vr, reason: ' ' }), /reason/);
  assert.match(P.voidRequestProblem({ ...vr, reason: 'x'.repeat(201) }), /longer/);
  assert.match(P.voidRequestProblem(vr, 'admin'), /someone else/);
  const relayed = P.relayVoidRequest({ voidRequest: vr }, { status: 'accepted' });
  assert.deepEqual(relayed, { ...vr, from: 'sales_app' });
  assert.equal(P.relayVoidRequest({ voidRequest: vr }, { status: 'accepted', voidRequest: { status: 'pending', at: 't0' } }), null, 'one already waiting');
  assert.equal(P.relayVoidRequest({ voidRequest: vr }, { status: 'accepted', voidRequest: { status: 'rejected', at: 't1' } }), null, 'the same request again');
  assert.ok(P.relayVoidRequest({ voidRequest: { ...vr, at: 't2' } }, { status: 'accepted', voidRequest: { status: 'rejected', at: 't1' } }), 'a new request after a refusal');
  assert.equal(P.relayVoidRequest({ voidRequest: vr }, { status: 'void' }), null, 'already void');
});

test('what the Sales App copy shows of the ERP decision', () => {
  assert.deepEqual(P.appStatus({ status: 'pending_erp' }), { erpStatus: 'pending_erp', erpReason: '', voidRequestStatus: '' });
  assert.deepEqual(P.appStatus({ status: 'rejected', rejectReason: 'Not received' }), { erpStatus: 'rejected', erpReason: 'Not received', voidRequestStatus: '' });
  assert.deepEqual(P.appStatus({ status: 'accepted', voidRequest: { status: 'pending' } }), { erpStatus: 'accepted', erpReason: '', voidRequestStatus: 'pending' });
  assert.deepEqual(P.appStatus({ status: 'void', voidReason: 'Twice', voidRequest: { status: 'approved' } }), { erpStatus: 'void', erpReason: 'Twice', voidRequestStatus: '' });
  assert.ok(P.sameAppStatus(P.appStatus({ status: 'accepted', amount: 1 }), P.appStatus({ status: 'accepted', amount: 2 })), 'only the decision matters');
});

test('every place that adds up payments leaves out rejected and voided ones', () => {
  const OA = require('../js/outlet-account.js');
  const ctl = require('../functions/order-controls.js');
  const dues = require('../functions/dues-reminder.js');
  const CH = require('../js/cash-handover.js');
  const DS = require('../js/day-summary.js');
  const RR = require('../js/rep-reports.js');
  const orders = [{ id: 'o', outletId: 'O', date: '2026-12-01', total: 100, status: 'Delivered', createdBy: 'rep' }];
  const cols = [
    { id: 'c1', outletId: 'O', amount: 30, mode: 'Cash', date: '2026-12-17', createdBy: 'rep' },
    { id: 'c2', outletId: 'O', amount: 50, mode: 'Cash', date: '2026-12-17', createdBy: 'rep', erpStatus: 'rejected' },
    { id: 'c3', outletId: 'O', amount: 20, mode: 'Cash', date: '2026-12-17', createdBy: 'rep', erpStatus: 'void' },
  ];
  assert.equal(OA.outletDues({ orders, collections: cols, outlet: {}, today: '2026-12-17' }).due, 70);
  assert.equal(ctl.outletOutstanding({ orders, collections: cols, outlet: {} }), 70);
  assert.equal(dues.computeOutletDues({ outlets: [{ id: 'O' }], orders, collections: cols })[0].due, 70);
  assert.equal(CH.cashFor(cols, 'rep', '2026-12-17', []).total, 30);
  assert.equal(CH.dayReport({ orders: [], collections: cols, who: 'rep', date: '2026-12-17' }).cash.total, 30);
  const day = DS.summarize({ date: '2026-12-17', uid: 'rep', orders: [], collections: cols, visits: [], checkins: [], routes: [], outlets: [] });
  assert.deepEqual([day.collections.count, day.collections.total, day.collections.cash], [1, 30, 30]);
  assert.equal(RR.performance({ reps: [{ uid: 'rep' }], orders, collections: cols, from: '2026-12-01', to: '2026-12-31' })[0].collected, 30, 'no commission on a rejected payment');
  const DC = require('../functions/daily-close.js');
  assert.equal(DC.money({ collections: cols, handovers: [], date: '2026-12-17' }).byMode.cash.amount, 30);
  // The Sales App's own totals use payCounts (js/core.js)
  const core = read('js/core.js');
  assert.match(core, /function payCounts\(c\) \{[^}]*if \(!c \|\| \['rejected', 'void'\]\.includes\(st\)\) return false;/);
  for (const f of ['js/collections.js', 'js/outlets.js', 'js/dashboard.js', 'js/orders.js', 'js/reports.js', 'js/misc.js', 'js/products.js']) {
    assert.match(read(f), /payCounts|'rejected','void'/, `${f} leaves out rejected / void payments`);
  }
});

test('wired in: identical server copy, server triggers, rules, ERP and app screens', () => {
  assert.equal(read('functions/payment-controls.js'), read('js/payment-controls.js'), 'functions/payment-controls.js is an identical copy');
  assert.equal(read('functions/outlet-account.js'), read('js/outlet-account.js'));
  assert.equal(read('functions/cash-handover.js'), read('js/cash-handover.js'));
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.collectionControls = /);
  assert.match(idx, /PAYC\.lockPatch\(erpCurrent, built\)/);
  assert.match(idx, /PAYC\.relayVoidRequest\(after, erpCurrent\)/);
  assert.match(idx, /appDeletedAt: nowIso/, 'an accepted payment deleted in the app keeps counting');
  const sync = read('functions/erp-sync.js');
  assert.match(sync, /'erpStatus', 'erpStatusAt', 'erpReason', 'voidRequestStatus'/, 'the write-back does not loop');
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_collections\/\{collectionId\} \{[\s\S]*?allow delete: if false;/);
  assert.match(rules, /!\(subCol in \['productOverrides', 'collections'[^\]]*\]\)/, 'the zone catch-all does not open payments');
  assert.equal((rules.match(/allow delete: if false; \/\/ voided in the ERP, never deleted/g) || []).length, 2, 'root and zone payments');
  const erp = read('public/portal/index.html');
  for (const fn of ['payVoidRequest', 'payVoidDecide']) assert.match(erp, new RegExp(`window\\.${fn} = async function`));
  assert.match(erp, /rejectReason: why\.trim\(\)\.slice\(0, 200\)/);
  assert.match(erp, /dupClearedBy: uid\(\)/);
  assert.match(erp, /PaymentControls\.duplicatesOf\(cand, others\)/);
  assert.match(erp, /<script defer src="\/vendor\/payment-controls\.js(?:\?v=\w+)?"><\/script>/, 'the build adds ?v= to the address');
  assert.match(read('build.js'), /'js\/payment-controls\.js': 'vendor\/payment-controls\.js'/);
  const app = read('js/collections.js');
  assert.match(app, /async function requestCollectionVoid\(docId\)/);
  assert.doesNotMatch(app, /deleteDoc/, 'the app never deletes a payment');
  assert.doesNotMatch(read('js/delete.js').split("case 'collection'")[1].split('case ')[0], /deleteDoc/);
});
