const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const N = require('../functions/notify-messages.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('new order: admins are told what needs approval', () => {
  assert.equal(N.orderCreated({ id: 'ORD-1', createdByName: 'Ali' }, 'd1').title, '📦 New Order');
  const c = N.orderCreated({ id: 'ORD-1', createdByName: 'Ali', creditHold: { status: 'pending', exceededBy: 120 } }, 'd1');
  assert.equal(c.title, '💳 Credit Limit Approval Needed');
  assert.match(c.body, /Ali placed ORD-1 — RM 120\.00 over/);
  const d = N.orderCreated({ id: 'ORD-1', discount: { status: 'pending', amount: 5 } }, 'd1');
  assert.equal(d.title, '🏷️ Discount Approval Needed');
  assert.equal(d.to, 'admins');
});

test('order updates: the rep hears about decisions and status, admins about rep cancels', () => {
  const t = (b, a) => N.orderUpdated(b, a, 'd1').map((m) => m.to + ':' + m.title);
  assert.deepEqual(t({ status: 'Pending' }, { status: 'Pending' }), []);
  assert.deepEqual(t({ status: 'Pending', creditHold: { status: 'pending' } }, { status: 'Confirmed', creditHold: { status: 'approved' } }),
    ['rep:✅ Credit Approved', 'rep:✅ Order Confirmed']);
  assert.deepEqual(t({ status: 'Pending', discount: { status: 'pending' } }, { status: 'Pending', discount: { status: 'rejected' } }),
    ['rep:❌ Discount Rejected']);
  assert.deepEqual(t({ status: 'Confirmed' }, { status: 'Cancelled', createdBy: 'r1', cancelledBy: 'r1' }),
    ['rep:❌ Order Cancelled', 'admins:❌ Order Cancelled']);
  assert.deepEqual(t({ status: 'Confirmed' }, { status: 'Cancelled', createdBy: 'r1', cancelledBy: 'admin' }), ['rep:❌ Order Cancelled']);
});

test('attendance, outlets and advance requests', () => {
  const a = N.attendance({ userName: 'Ali', checkInTime: '09:05' }, 'x', 'in');
  assert.equal(a.body, 'Ali checked in at 09:05');
  assert.equal(N.attendance({ userName: 'Ali', checkOutTime: '18:00' }, 'x', 'out').title, '🏁 Check-Out');
  assert.equal(N.checkedOut({ checkOutTime: '' }, { checkOutTime: '18:00' }), true);
  assert.equal(N.checkedOut({ checkOutTime: '18:00' }, { checkOutTime: '18:00' }), false);
  assert.equal(N.outletCreated({ name: 'K', paymentType: 'credit', creditStatus: 'pending' }, 'o').title, '🏦 Credit Approval Needed');
  assert.equal(N.outletCreated({ name: 'K', paymentType: 'cash' }, 'o').title, '🏪 New Outlet');
  assert.match(N.advanceRequested({ staffName: 'Dan', amount: 200 }, 'a').body, /Dan asked for RM 200\.00/);
});

test('the server sends every push; the app holds no FCM key and sends none', () => {
  const fcm = read('js/fcm.js');
  assert.doesNotMatch(fcm, /fcmServerKey|sendPushToUsers|pushQueue/);
  const app = ['index.html', ...fs.readdirSync(path.join(__dirname, '..', 'js')).filter((f) => f.endsWith('.js') && f !== 'app.min.js').map((f) => 'js/' + f)];
  for (const f of app) {
    const src = read(f);
    assert.doesNotMatch(src, /fcmServerKey|fcm\.googleapis\.com|notifyAdmins\(|notifyRep\(|notifyUser\(/, f);
  }
  const fn = read('functions/index.js');
  for (const name of ['onOrderCreatedRoot', 'onOrderUpdatedZone', 'onAttendanceUpdatedRoot', 'onAttendanceUpdatedZone', 'onAdvanceRequested', 'onOutletCreatedZone']) {
    assert.match(fn, new RegExp('exports\\.' + name + ' = '), name);
  }
});

test('reps cannot write ERP orders directly', () => {
  const rules = read('firestore.rules');
  const i = rules.indexOf('match /stsb_orders/{orderId} {');
  const block = rules.slice(i, rules.indexOf('match /', i + 10));
  assert.match(block, /allow create: if isStsbERPAdmin\(\);/);
  assert.doesNotMatch(block, /allow create:[^;]*sales_rep/);
});

test('credit hold for overdue bills says so', () => {
  const nm = require('../functions/notify-messages');
  const h = {status: 'pending', exceededBy: 0, overdueDays: 40, overdueAmount: 250, termDays: 30};
  const m = nm.orderCreated({id: 'ORD-1', createdByName: 'Ali', creditHold: h}, 'd1');
  assert.equal(m.title, '💳 Overdue Bills: Approval Needed');
  assert.match(m.body, /Ali placed ORD-1 — RM ?250\.00 overdue \(40 days\)/);
  const rej = nm.orderUpdated({creditHold: h}, {id: 'ORD-1', creditHold: {...h, status: 'rejected'}}, 'd1');
  assert.match(rej[0].body, /rejected: bills overdue/);
});

test('route requests: admins hear of it, the rep hears the answer', () => {
  const nmr = require('../functions/notify-messages');
  const q = { repName: 'Ali', date: '2026-12-17', routeName: 'West', outletIds: [], reason: 'Covering for Bob', status: 'pending' };
  const a = nmr.routeRequested(q, 'r1');
  assert.equal(a.to, 'admins');
  assert.match(a.body, /Ali asks to open West for 2026-12-17: Covering for Bob/);
  assert.equal(a.data.screen, 'routeAccess');
  assert.equal(nmr.routeRequested({ ...q, status: 'approved' }, 'r1'), null);
  const ok = nmr.routeDecided(q, { ...q, status: 'approved', outletIds: ['o1', 'o2'] }, 'r1');
  assert.equal(ok.to, 'rep');
  assert.match(ok.body, /2 outlets on West is open for you on 2026-12-17/);
  const no = nmr.routeDecided(q, { ...q, status: 'rejected', decidedByName: 'Boss', note: 'Not today', outletIds: ['o1'], outletNames: ['Kedai A'] }, 'r1');
  assert.match(no.body, /Kedai A: Boss declined \(Not today\)/);
  assert.equal(nmr.routeDecided({ ...q, status: 'approved' }, { ...q, status: 'approved' }, 'r1'), null, 'only once');
});
