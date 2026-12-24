const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const LP = require('../functions/late-payers.js');
const ctl = require('../functions/order-controls.js');
const NM = require('../functions/notify-messages.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const TODAY = '2026-12-20';
const day = (n) => { const d = new Date(Date.UTC(2026, 11, 20) + n * 864e5); return d.toISOString().slice(0, 10); };
let seq = 0;
// An invoice due `dueAgo` days ago; paid `late` days after the due date, or still open.
const inv = (outlet, dueAgo, late, extra = {}) => ({ id: 'i' + (++seq), v: {
  outletId: outlet, customer: 'Kedai ' + outlet, repId: 'rep-' + outlet, repName: 'Rep ' + outlet, total: 1000,
  date: day(-dueAgo - 30), dueDate: day(-dueAgo),
  ...(late === null ? { status: 'unpaid', balance: 1000 } : { status: 'paid', balance: 0, paidAt: day(-dueAgo + late) + 'T10:00:00' }),
  ...extra } });

const INVOICES = [
  // A: usually 5 days late, lately 25+ (two paid late and one open) -> slipping
  inv('A', 120, 5), inv('A', 90, 5), inv('A', 150, 5),
  inv('A', 60, 25), inv('A', 45, 27), inv('A', 30, null),
  // B: always on time -> ok
  inv('B', 120, 0), inv('B', 100, 0), inv('B', 60, 0), inv('B', 40, 1), inv('B', 10, null),
  // C: usually 2 days, lately 10 -> watch (gap 8, half of 14 is 7)
  inv('C', 140, 2), inv('C', 110, 2), inv('C', 40, 10), inv('C', 30, 10), inv('C', 20, 10),
  // void ones never count
  inv('B', 20, null, { status: 'void' }),
];

test('analyse: usual vs recent days late, levels, slipping first', () => {
  const L = LP.analyse(INVOICES, { today: TODAY });
  const by = Object.fromEntries(L.map((h) => [h.outletId, h]));
  assert.deepEqual(L.map((h) => h.outletId), ['A', 'C', 'B']);
  assert.equal(by.A.usual, 5);
  assert.equal(by.A.recent, Math.round((25 + 27 + 30) / 3), 'open overdue invoice counts the days so far');
  assert.equal(by.A.level, 'slipping');
  assert.deepEqual([by.A.overdue, by.A.lateNow, by.A.oldestDue], [1000, 30, day(-30)]);
  assert.equal(by.A.repName, 'Rep A');
  assert.equal(by.B.level, 'ok');
  assert.deepEqual([by.B.open, by.B.overdue], [1000, 1000]);
  assert.equal(by.C.level, 'watch');
  // a bigger margin makes A only "watch"
  assert.equal(LP.analyse(INVOICES, { today: TODAY, extraDays: 40 }).find((h) => h.outletId === 'A').level, 'watch');
});

test('levelOf: one late paid invoice is not enough; one unpaid is', () => {
  assert.equal(LP.levelOf(0, 30, 1, 0, 14), 'watch');
  assert.equal(LP.levelOf(0, 30, 1, 1, 14), 'slipping');
  assert.equal(LP.levelOf(0, 30, 2, 0, 14), 'slipping');
  assert.equal(LP.levelOf(5, 8, 3, 0, 14), 'ok');
  assert.equal(LP.levelOf(5, null, 0, 0, 14), 'ok');
});

test('analyse: a new outlet without history uses the company average', () => {
  const L = LP.analyse([...INVOICES, inv('N', 20, 40), inv('N', 10, null)], { today: TODAY });
  const n = L.find((h) => h.outletId === 'N');
  assert.equal(n.usualKnown, false);
  assert.ok(n.usual >= 0 && n.usual < 10);
  assert.equal(n.level, 'slipping');
});

test('settings: defaults and limits', () => {
  assert.deepEqual(LP.settings(), LP.DEFAULTS);
  assert.equal(LP.settings({ extraDays: 1 }).extraDays, 14);
  assert.equal(LP.settings({ extraDays: 21, holdOrders: true }).holdOrders, true);
  assert.equal(LP.settingsError({ extraDays: 2 }) !== '', true);
  assert.equal(LP.settingsError({ extraDays: 10 }), '');
});

test('habitDoc: since kept while slipping, hold only when on and asked', () => {
  const a = LP.analyse(INVOICES, { today: TODAY }).find((h) => h.outletId === 'A');
  const d1 = LP.habitDoc(a, {}, null, TODAY, 'now');
  assert.deepEqual([d1.level, d1.since, d1.hold], ['slipping', TODAY, false]);
  const d2 = LP.habitDoc(a, { holdOrders: true }, { level: 'slipping', since: '2026-12-01' }, TODAY, 'now');
  assert.deepEqual([d2.since, d2.hold], ['2026-12-01', true]);
  assert.equal(LP.habitDoc(a, { holdOrders: true, on: false }, null, TODAY, 'now').hold, false);
  const b = LP.analyse(INVOICES, { today: TODAY }).find((h) => h.outletId === 'B');
  assert.deepEqual([LP.habitDoc(b, { holdOrders: true }, { level: 'slipping', since: 'x' }, TODAY, 'now').since, LP.habitDoc(b, { holdOrders: true }, null, TODAY, 'now').hold], ['', false]);
});

test('newlySlipping and the messages', () => {
  const L = LP.analyse(INVOICES, { today: TODAY });
  assert.deepEqual(LP.newlySlipping(L, {}).map((h) => h.outletId), ['A']);
  assert.deepEqual(LP.newlySlipping(L, { A: { level: 'slipping' } }), []);
  const a = L[0];
  assert.equal(LP.habitText(a), 'usually pays 5 days late, lately 27 days');
  const m = LP.repMessage(a, (n) => 'RM ' + n);
  assert.match(m.title, /Kedai A is paying later than usual/);
  assert.match(m.body, /RM 1000 overdue, oldest 30 days/);
  assert.deepEqual(m.data, { type: 'late_payer', outletId: 'A' });
  const h = LP.headSummary(L, (n) => 'RM ' + n);
  assert.match(h.title, /1 outlet paying later than usual/);
  assert.match(h.body, /Kedai A \(27 vs 5 d, Rep A\)/);
  assert.equal(LP.headSummary(L.filter((x) => x.level !== 'slipping')), null);
  assert.equal(LP.badge(a), '⚠️ Paying later than usual');
  assert.equal(LP.badge({ level: 'ok' }), '');
});

test('credit hold: a slipping outlet waits for approval, with the reason', () => {
  const outlet = { paymentType: 'credit', creditLimit: 0 };
  assert.equal(ctl.creditCheck({ outlet, outstanding: 0, orderTotal: 100 }), null);
  const hold = ctl.creditCheck({ outlet, outstanding: 0, orderTotal: 100, slipping: { usual: 5, recent: 27 } });
  assert.deepEqual([hold.status, hold.slipping, hold.usualLate, hold.recentLate, hold.exceededBy], ['pending', true, 5, 27, 0]);
  assert.equal(ctl.creditCheck({ outlet: { paymentType: 'cash' }, outstanding: 0, orderTotal: 100, slipping: { usual: 1, recent: 9 } }), null);
  const msg = NM.orderCreated({ id: 'o1', orderNo: 'ORD-1', createdByName: 'Ali', creditHold: hold }, 'o1');
  assert.equal(msg.title, '💳 Late Payer: Approval Needed');
  assert.match(msg.body, /paying later than usual \(27 days vs 5\)/);
  const over = NM.orderCreated({ id: 'o1', orderNo: 'ORD-1', creditHold: { ...hold, exceededBy: 50 } }, 'o1');
  assert.equal(over.title, '💳 Credit Limit Approval Needed', 'over the limit still wins the title');
});

test('wiring: server job, rules, Sales App, ERP', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.latePayersDaily = /);
  assert.match(idx, /exports\.latePayersSettings = /);
  assert.match(idx, /pay_habits'\)\}\/\$\{outletId\}/);
  assert.match(idx, /const \{ slipping, broken \} = await _payFlags\(order\.outletId\);/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_pay_habits\/\{outletId\} \{[\s\S]*?allow write: if false;/);
  assert.match(rules, /configId (?:== 'latePayers'|in \['latePayers')/);
  const outlets = read('js/outlets.js'), orders = read('js/orders.js');
  assert.match(outlets, /async function loadPayHabits/);
  assert.match(outlets, /payHabitBadge\(o\.id\)/);
  assert.match(orders, /habit: \(await loadPayHabits\(\)\)\[outletId\]/);
  assert.match(orders, /slipping:true,usualLate/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/late-payers\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /window\.lpSave = async function/);
  assert.match(portal, /Only paying later than usual/);
  assert.match(read('build.js'), /'functions\/late-payers\.js': 'vendor\/late-payers\.js'/);
});
