const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../functions/promises.js');
const ctl = require('../functions/order-controls.js');
const NM = require('../functions/notify-messages.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const TODAY = '2026-12-20';
const promise = (x = {}) => ({ outletId: 'o1', outletName: 'Kedai Ali', amount: 2000, dueDate: '2026-12-24', madeOn: '2026-12-18', status: 'open', paid: 0, repId: 'rep', repName: 'Rep A', createdAt: '2026-12-18T09:00:00Z', ...x });

test('promiseError: amount, date within 60 days, note length', () => {
  const ok = { outletId: 'o1', amount: 500, dueDate: '2026-12-23', note: '' };
  assert.equal(P.promiseError(ok, TODAY), '');
  assert.match(P.promiseError({ ...ok, outletId: '' }, TODAY), /outlet/);
  assert.match(P.promiseError({ ...ok, amount: 0 }, TODAY), /amount/);
  assert.match(P.promiseError({ ...ok, dueDate: '2026-12-19' }, TODAY), /past/);
  assert.equal(P.promiseError({ ...ok, dueDate: TODAY }, TODAY), '', 'today is fine');
  assert.match(P.promiseError({ ...ok, dueDate: '2027-02-20' }, TODAY), /within 60 days/);
  assert.match(P.promiseError({ ...ok, dueDate: '2026-02-30' }, TODAY), /date/);
  assert.match(P.promiseError({ ...ok, note: 'x'.repeat(201) }, TODAY), /200/);
});

test('promiseDoc: the fields the rules allow, open and unpaid', () => {
  const d = P.promiseDoc({ outletId: 'o1', outletName: 'Kedai Ali', amount: '1500.456', dueDate: '2026-12-24', note: ' cheque ' }, { uid: 'rep', name: 'Rep A' }, TODAY, 'now');
  assert.deepEqual(Object.keys(d).sort(), ['amount', 'createdAt', 'createdBy', 'createdByName', 'dueDate', 'from', 'madeOn', 'note', 'outletId', 'outletName', 'paid', 'repId', 'repName', 'status'].sort());
  assert.deepEqual([d.amount, d.status, d.paid, d.madeOn, d.note, d.repId, d.from], [1500.46, 'open', 0, TODAY, 'cheque', 'rep', 'sales_app']);
  assert.equal(P.promiseDoc({ outletId: 'o1', amount: 1, dueDate: TODAY, repId: 'r2', repName: 'B' }, { uid: 'fin', name: 'F', from: 'erp' }, TODAY, 'now').repId, 'r2', 'Finance can name the rep');
});

test('paidToward: the outlet\'s live payments since the day it was made', () => {
  const pays = [
    { outletId: 'o1', amount: 500, date: '2026-12-17', status: 'accepted' }, // before
    { outletId: 'o1', amount: 700, date: '2026-12-18', status: 'accepted' },
    { outletId: 'o1', amount: 300, date: '2026-12-19', status: 'pending_erp' }, // waiting counts
    { outletId: 'o1', amount: 900, date: '2026-12-19', status: 'rejected' },
    { outletId: 'o1', amount: 900, date: '2026-12-19', status: 'void' },
    { outletId: 'o1', amount: 900, date: '2026-12-19', status: 'accepted', _deleted: true },
    { outletId: 'o2', amount: 900, date: '2026-12-19', status: 'accepted' },
    { outletId: 'o1', amount: 100, createdAt: '2026-12-20T03:00:00Z', status: 'accepted' }, // no date: createdAt
  ];
  assert.equal(P.paidToward(promise(), pays), 1100);
});

test('stateOf: kept as soon as paid, broken after the grace days', () => {
  assert.equal(P.stateOf(promise(), 2000, TODAY, 2), 'kept');
  assert.equal(P.stateOf(promise(), 1999, '2026-12-24', 2), 'open');
  assert.equal(P.stateOf(promise(), 1999, '2026-12-26', 2), 'open', 'still in the grace days');
  assert.equal(P.stateOf(promise(), 1999, '2026-12-27', 2), 'broken');
  assert.equal(P.stateOf(promise(), 0, '2026-12-25', 0), 'broken');
  assert.equal(P.stateOf(promise({ status: 'cancelled' }), 0, '2027-01-30', 2), 'cancelled');
  assert.equal(P.dueToday(promise({ dueDate: TODAY }), TODAY), true);
  assert.equal(P.late(promise({ dueDate: '2026-12-19' }), TODAY), true);
});

test('holds: only with holdOrders on, enough broken promises in 90 days', () => {
  const list = [
    promise({ status: 'broken', brokenOn: '2026-12-01' }), promise({ status: 'broken', brokenOn: '2026-11-01' }),
    promise({ status: 'broken', brokenOn: '2026-08-01' }), // too old
    promise({ outletId: 'o2', status: 'broken', brokenOn: '2026-12-10' }),
    promise({ status: 'kept' }),
  ];
  assert.deepEqual(P.holds(list, {}, TODAY, 'now'), {}, 'off by default');
  const h = P.holds(list, { holdOrders: true }, TODAY, 'now');
  assert.deepEqual(Object.keys(h), ['o1']);
  assert.deepEqual([h.o1.broken, h.o1.hold], [2, true]);
  assert.deepEqual(Object.keys(P.holds(list, { holdOrders: true, holdCount: 1 }, TODAY, 'now')).sort(), ['o1', 'o2']);
  assert.deepEqual(P.holds(list, { holdOrders: true, on: false }, TODAY, 'now'), {});
});

test('repScores, latestByOutlet and settings', () => {
  const list = [promise({ status: 'kept', paid: 2000 }), promise({ status: 'broken', paid: 500 }), promise({ status: 'open' }), promise({ status: 'cancelled' }),
    promise({ repId: 'r2', repName: 'Rep B', status: 'open', outletId: 'o2' })];
  const S = P.repScores(list);
  assert.deepEqual(S.map((r) => [r.repName, r.made, r.kept, r.broken, r.open, r.rate, r.collected]), [['Rep A', 3, 1, 1, 1, 50, 2500], ['Rep B', 1, 0, 0, 1, null, 0]]);
  const L = P.latestByOutlet(list);
  assert.equal(L.o1.status, 'open', 'an open promise first');
  assert.deepEqual(P.settings(), P.DEFAULTS);
  assert.equal(P.settings({ graceDays: 0 }).graceDays, 0);
  assert.equal(P.settings({ holdCount: 50 }).holdCount, 2);
  assert.match(P.settingsError({ graceDays: 20, holdCount: 2 }), /grace/);
  assert.equal(P.settingsError({ graceDays: 3, holdCount: 3 }), '');
});

test('messages and the credit hold', () => {
  const m = (n) => 'RM ' + Number(n).toFixed(2);
  assert.equal(P.promiseText(promise({ paid: 500 }), m), 'RM 2000.00 by 24 Dec (RM 500.00 paid) · promised');
  const due = P.repDueMessage([promise({ paid: 500 }), promise({ outletName: 'Kedai Bee', amount: 300 })], m);
  assert.equal(due.title, '🤝 2 payment promises due today');
  assert.match(due.body, /Kedai Ali RM 1500.00, Kedai Bee RM 300.00/);
  assert.equal(P.repDueMessage([]), null);
  const br = P.brokenMessage([promise({ paid: 500 })], m);
  assert.equal(br.title, '💔 1 payment promise broken');
  assert.match(br.body, /RM 1500.00 not paid as promised. Kedai Ali \(Rep A\)/);
  const outlet = { paymentType: 'credit', creditLimit: 0 };
  const hold = ctl.creditCheck({ outlet, outstanding: 0, orderTotal: 100, broken: { broken: 2 } });
  assert.deepEqual([hold.status, hold.promisesBroken], ['pending', 2]);
  const msg = NM.orderCreated({ id: 'ORD-1', createdByName: 'Ali', creditHold: hold }, 'o1');
  assert.equal(msg.title, '💳 Broken Promises: Approval Needed');
  assert.match(msg.body, /2 broken payment promises/);
});

test('wiring: copies, server, rules, Sales App, ERP', () => {
  assert.equal(read('js/promises.js'), read('functions/promises.js'), 'js/promises.js is an identical copy');
  const idx = read('functions/index.js');
  for (const f of ['promisesDaily', 'promiseKeep', 'promiseCreated', 'promisesSettings']) assert.match(idx, new RegExp(`exports\\.${f} = `));
  assert.match(idx, /ctl\.creditCheck\(\{ outlet, outstanding, orderTotal: order\.total, overdue, slipping, broken \}\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_promises\/\{promiseId\} \{[\s\S]*?allow delete: if false;/);
  assert.match(rules, /match \/stsb_promise_holds\/\{outletId\} \{[\s\S]*?allow write: if false;/);
  assert.match(rules, /configId in \['latePayers', 'promises'\]/);
  const b = read('build.js');
  assert.match(b, /'js\/promises\.js', 'js\/promises-ui\.js'/);
  assert.match(b, /'functions\/promises\.js': 'vendor\/promises\.js'/);
  assert.match(read('index.html'), /<script src="js\/promises-ui\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('js/outlets.js'), /promiseBadge\(o\.id\)/);
  const ord = read('js/orders.js');
  assert.match(ord, /promiseLineHtml\(a\.outletId, d\.due > 0\)/);
  assert.match(ord, /hold\.promisesBroken=Number\(broken\.broken\)/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/promises\.js(?:\?v=\w+)?"><\/script>/);
  for (const f of ['ptpSave', 'ptpNew', 'ptpCancel']) assert.match(portal, new RegExp(`window\\.${f} = async function`));
});
