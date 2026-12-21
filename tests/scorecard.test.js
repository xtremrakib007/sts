// 📏 Scorecards: each department's measures for the month, graded against
// its targets (functions/scorecard.js), on ERP → ✅ My jobs, the Monday push and the rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const S = require('../functions/scorecard');
const J = require('../functions/my-jobs');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const TODAY = '2026-12-21';
const val = (b, d, id) => b.cards[d].measures.find((m) => m.id === id);

test('every scorecard department has a job list and a head', () => {
  for (const d of S.DEPTS) assert.ok(J.DEPARTMENTS[d] && J.DEPARTMENTS[d].head.length, d);
  assert.equal(S.prevMonth('2027-01'), '2026-12');
  assert.equal(S.monthEnd('2026-02'), '2026-02-28');
});

test('grading: green on target, amber within 10%, red beyond, none without a target', () => {
  assert.equal(S.grade(95, 90, 'higher'), 'green');
  assert.equal(S.grade(82, 90, 'higher'), 'amber');
  assert.equal(S.grade(70, 90, 'higher'), 'red');
  assert.equal(S.grade(40, 45, 'lower'), 'green');
  assert.equal(S.grade(49, 45, 'lower'), 'amber');
  assert.equal(S.grade(60, 45, 'lower'), 'red');
  assert.equal(S.grade(1, 0, 'lower'), 'amber', 'one over a zero target is close');
  assert.equal(S.grade(3, 0, 'lower'), 'red');
  assert.equal(S.grade(5, null, 'higher'), 'none');
  assert.equal(S.grade(null, 90, 'higher'), 'none');
});

test('sales and distribution', () => {
  const b = S.build({
    invoices: [
      { date: '2026-12-03', total: 400, balance: 0, customerId: 'a' },
      { date: '2026-12-10', total: 300, balance: 300, customerId: 'b' },
      { date: '2026-12-11', total: 999, status: 'void', customerId: 'c' },
      { date: '2026-11-20', total: 500, balance: 0, customerId: 'a' },
    ],
    outlets: [{ createdAt: '2026-12-02T10:00:00Z' }, { createdAt: { toDate: () => new Date(2026, 10, 5) } }],
    orders: [
      { deliveredAt: '2026-12-05T10:00:00', deliveryDate: '2026-12-05' },
      { deliveredAt: { toDate: () => new Date(2026, 11, 8, 9) }, deliveryDate: '2026-12-06' },
      { deliveredAt: '2026-11-08', deliveryDate: '2026-11-08' },
    ],
    returns: [{ createdAt: '2026-12-09' }, { createdAt: '2026-12-09', status: 'rejected' }],
  }, '2026-12', TODAY, { sales: { sales: 1000 }, distribution: { onTime: 90 } });
  const s = val(b, 'sales', 'sales');
  assert.deepEqual([s.value, s.target, s.pace, s.status], [700, 1000, 677.42, 'green'], 'on pace on the 21st');
  assert.equal(val(b, 'sales', 'avgInvoice').value, 350);
  assert.equal(val(b, 'sales', 'activeCustomers').value, 2);
  assert.equal(val(b, 'sales', 'newOutlets').value, 1);
  assert.deepEqual([val(b, 'distribution', 'onTime').value, val(b, 'distribution', 'onTime').status], [50, 'red']);
  assert.equal(val(b, 'distribution', 'returns').value, 1);
  const past = S.build({ invoices: [{ date: '2026-11-20', total: 500 }] }, '2026-11', TODAY, { sales: { sales: 1000 } });
  assert.deepEqual([val(past, 'sales', 'sales').pace, val(past, 'sales', 'sales').status], [null, 'red'], 'a month that is over: the whole target');
});

test('warehouse, purchasing, finance and HR', () => {
  const b = S.build({
    orders: [{ packedAt: '2026-12-04T09:00', deliveryDate: '2026-12-05' }, { packedAt: '2026-12-07', deliveryDate: '2026-12-06' }],
    inventory: [{ qty: 0, minStock: 5 }, { qty: 3, minStock: 5 }, { qty: 0, minStock: 0 }],
    hqOrders: [
      { receivedAt: '2026-12-10', expectedDelivery: '2026-12-12' },
      { receivedAt: '2026-12-15', expectedDelivery: '2026-12-12' },
      { status: 'ordered', expectedDelivery: '2026-12-18' },
    ],
    invoices: [{ date: '2026-12-10', total: 3000, balance: 1500 }],
    dayCloses: [{ id: '2026-12-01', closedAt: '2026-12-01T20:00:00' }, { id: '2026-12-02', closedAt: '2026-12-04T09:00:00' }],
    bills: [{ status: 'unpaid', balance: 10, dueDate: '2026-12-01' }, { status: 'unpaid', balance: 10, dueDate: '2026-12-30' }],
    decided: [{ createdAt: '2026-12-01', decidedAt: '2026-12-02' }, { createdAt: '2026-12-01', decidedAt: '2026-12-09' }],
    payroll: null,
  }, '2026-12', TODAY, {});
  assert.equal(val(b, 'warehouse', 'packedInTime').value, 50);
  assert.deepEqual([val(b, 'warehouse', 'stockOuts').value, val(b, 'warehouse', 'stockOuts').status], [1, 'amber']);
  assert.equal(val(b, 'purchasing', 'supplierOnTime').value, 50);
  assert.equal(val(b, 'purchasing', 'supplierLate').value, 1);
  assert.deepEqual([val(b, 'finance', 'dso').value, val(b, 'finance', 'dso').status], [15, 'green'], '1500 owed on 3000 in 30 days');
  assert.equal(val(b, 'finance', 'closeLag').value, 1);
  assert.equal(val(b, 'finance', 'billsOverdue').value, 1);
  assert.equal(val(b, 'hr', 'decidedFast').value, 50);
  assert.equal(val(b, 'hr', 'payrollOnTime').value, null, 'not yet the 28th');
  const late = S.build({ payroll: { status: 'draft' } }, '2026-12', '2026-12-29', {});
  assert.deepEqual([val(late, 'hr', 'payrollOnTime').value, val(late, 'hr', 'payrollOnTime').status], [0, 'red']);
  const ok = S.build({ payroll: { status: 'approved', approvedAt: '2026-12-26T10:00:00Z' } }, '2026-12', '2026-12-29', {});
  assert.equal(val(ok, 'hr', 'payrollOnTime').status, 'green');
});

test('targets: the company\'s own, none when cleared; last month beside', () => {
  const b = S.build({}, '2026-12', TODAY, { finance: { dso: 30, closeLag: null } }, { finance: { dso: 50 } });
  const f = Object.fromEntries(b.cards.finance.measures.map((m) => [m.id, m]));
  assert.equal(f.dso.target, 30);
  assert.equal(f.dso.last, 50);
  assert.equal(f.closeLag.target, null);
  assert.equal(f.billsOverdue.target, 0, 'the default');
});

test('the Monday push', () => {
  const c = S.card('finance', '2026-12', { finance: { dso: 60, closeLag: 1, billsOverdue: 0 } }, null, {});
  assert.deepEqual(c.counts, { green: 2, amber: 0, red: 1 });
  assert.equal(S.weeklyLine(c, (n) => `RM ${n}`), '2 on target · 0 close · 1 off target. Watch: Days to collect (DSO) 60 days (target 45 days)');
  assert.equal(S.weeklyLine(S.card('hr', '2026-12', {}, null, {})), '');
});

test('wiring: My jobs page, targets, server, rules, vendor copy', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/scorecard\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'functions\/scorecard\.js': 'vendor\/scorecard\.js'/);
  assert.match(p, /getDoc\(doc\(_db, C\('scorecards'\), dept, 'months', _scMonth\(\)\)\)/);
  assert.match(p, /const score = await _scSection\(show, all\);/);
  assert.match(p, /setDoc\(doc\(_db, C\('config'\), 'scorecard'\), patch, \{ merge: true \}\)/);
  assert.match(p, /cloudfunctions\.net\/myJobsApi\/scorecard/);
  const fn = read('functions/index.js');
  assert.match(fn, /const SC = require\('\.\/scorecard'\);/);
  assert.match(fn, /exports\.scorecardRefresh = functions\.pubsub\.schedule\('every 3 hours'\)/);
  assert.match(fn, /exports\.scorecardWeekly = functions\.pubsub\.schedule\('30 8 \* \* 1'\)\.timeZone\(LOC\.timeZone\)/);
  assert.match(fn, /if \(cfg\.weeklyPush === false\) return null;/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_scorecards\/\{dept\}\/months\/\{month\} \{\s*allow read: if isStsbERPAdmin\(\) \|\| isStsbDirector\(\) \|\| \(isSignedIn\(\) && _jobsMine\(dept\)\);\s*allow write: if false;/);
  assert.match(rules, /configId == 'scorecard' && isStsbDirector\(\)\s*&& request\.resource\.data\.diff/);
});
