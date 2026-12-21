// ✅ My jobs: what waits for each department today (functions/my-jobs.js),
// the ERP home page of every department, the 08:00 push and the rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const J = require('../functions/my-jobs');
const R = require('../js/roles');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const TODAY = '2026-12-21';
const byId = (jobs) => Object.fromEntries((jobs || []).map((j) => [j.id, j]));

test('departments match js/roles.js', () => {
  const names = { warehouse: 'Warehouse', purchasing: 'Purchasing', finance: 'Finance', sales: 'Sales', distribution: 'Distribution', hr: 'HR' };
  for (const [k, n] of Object.entries(names)) assert.deepEqual(J.DEPARTMENTS[k].roles, R.DEPARTMENTS[n], k);
  assert.equal(J.departmentOf('storeman'), 'warehouse');
  assert.equal(J.departmentOf('director'), 'management');
  assert.equal(J.departmentOf('support'), '');
});

test('warehouse: orders to pick, goods to receive, counts, low stock', () => {
  const all = J.build({
    orders: [
      { status: 'pending', deliveryDate: '2026-12-19' },
      { status: 'processing', deliveryDate: TODAY },
      { status: 'processing', deliveryDate: '2026-12-23' },
      { status: 'processing', deliveryDate: TODAY, pickStatus: 'packed' },
      { status: 'delivered', deliveryDate: '2026-12-01' },
    ],
    hqOrders: [{ status: 'ordered', expectedDelivery: '2026-12-18' }, { status: 'ordered', expectedDelivery: '2026-12-30' }],
    stockTakes: [{ status: 'counting', createdAt: '2026-12-18' }, { status: 'submitted', submittedAt: TODAY }],
    inventory: [{ qty: 2, minStock: 5 }, { qty: 0, minStock: 5 }, { qty: 9, minStock: 5 }, { qty: 0, minStock: 0 }],
  }, TODAY);
  const w = byId(all.warehouse);
  assert.deepEqual([w.pick.count, w.pick.late, w.pick.days], [2, 1, 2], 'one late by two days');
  assert.equal(w.packed.count, 1);
  assert.deepEqual([w.receive.count, w.receive.late], [1, 1]);
  assert.deepEqual([w.counting.count, w.counting.late], [1, 1], 'a count open 3 days is late');
  assert.deepEqual([w.countsToPost.count, w.countsToPost.late], [1, 0]);
  assert.deepEqual([w.low.count, w.low.late], [2, 1], 'out of stock is late');
  const p = byId(all.purchasing);
  assert.equal(p.reorder.count, 2);
  assert.deepEqual([p.lateSupplier.count, p.lateSupplier.days], [1, 3]);
});

test('finance: collections, bills due this week, days to close, handovers', () => {
  const f = byId(J.build({
    collections: [{ date: '2026-12-21' }, { date: '2026-12-17' }],
    bills: [
      { status: 'unpaid', balance: 100, dueDate: '2026-12-20' },
      { status: 'partial', balance: 50, dueDate: '2026-12-27' },
      { status: 'unpaid', balance: 70, dueDate: '2027-01-30' },
      { status: 'paid', balance: 0, dueDate: '2026-12-01' },
      { status: 'unpaid', balance: 10, matchHold: true, date: '2026-12-10' },
    ],
    lastClosedDay: '2026-12-17',
    handovers: [{ at: '2026-12-20T18:00:00Z' }],
  }, TODAY).finance);
  assert.deepEqual([f.collections.count, f.collections.late], [2, 1]);
  assert.deepEqual([f.billsDue.count, f.billsDue.late], [2, 1]);
  assert.deepEqual([f.billsHeld.count, f.billsHeld.late], [1, 1]);
  assert.deepEqual([f.dayClose.count, f.dayClose.oldest], [3, '2026-12-18'], '18th, 19th, 20th');
  assert.equal(f.handovers.count, 1);
});

test('sales, distribution, HR and approvals at each role', () => {
  const all = J.build({
    orders: [
      { status: 'pending', date: '2026-12-19', discountStatus: 'pending' },
      { status: 'processing', deliveryDate: TODAY },
      { status: 'dispatched', deliveryDate: '2026-12-20' },
    ],
    leave: [{ createdAt: '2026-12-15' }], claims: [], advances: [{ createdAt: TODAY }],
    payroll: null,
    approvals: [{ atRole: 'head_of_accounts', firstAt: '2026-12-18' }, { atRole: 'director', firstAt: TODAY }, { atRole: 'super_admin' }],
  }, TODAY);
  const s = byId(all.sales);
  assert.deepEqual([s.newOrders.count, s.newOrders.late, s.discounts.count], [1, 1, 1]);
  const d = byId(all.distribution);
  assert.deepEqual([d.unscheduled.count, d.unassigned.count, d.stillOut.count], [1, 1, 1]);
  const h = byId(all.hr);
  assert.deepEqual([h.leave.late, h.advances.late], [1, 0]);
  assert.ok(!h.payroll, 'payroll waits from the 25th');
  const pay = (today, payroll) => byId(J.build({ payroll }, today).hr).payroll;
  assert.deepEqual([pay('2026-12-26', null).label, pay('2026-12-26', null).late], ['This month\'s payroll to run', 0]);
  assert.deepEqual([pay('2026-12-28', { status: 'draft' }).label, pay('2026-12-28', { status: 'draft' }).late], ['This month\'s payroll to approve', 1]);
  assert.equal(pay('2026-12-28', { status: 'approved' }), undefined);
  assert.equal(byId(all.finance).approvals_head_of_accounts.late, 1);
  assert.equal(byId(all.management).approvals_director.count, 1);
  assert.ok(!all.hr.find((j) => j.id === 'claims'), 'nothing waiting is left out');
});

test('the morning push and the Director\'s counts', () => {
  const jobs = [{ id: 'pick', label: 'Orders to pick', count: 3, late: 1 }, { id: 'low', label: 'Items at or below their minimum', count: 2, late: 0 }];
  assert.equal(J.morningLine(jobs), '3 orders to pick (1 late) · 2 items at or below their minimum');
  assert.equal(J.morningLine([]), '');
  assert.deepEqual(J.totals({ warehouse: jobs, hr: [] }), { warehouse: { count: 5, late: 1 }, hr: { count: 0, late: 0 } });
  assert.equal(J.day({ toDate: () => new Date(2026, 11, 21, 9) }), TODAY);
  assert.equal(J.day('2026-12-21T23:00:00Z'), TODAY);
});

test('wiring: ERP home of every department, server functions, rules', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /myJobs: \(\) => window\.myJobsPage\(\),/);
  assert.match(p, /myJobs: +\{title:'My jobs', icon:'✅'\}/);
  const modes = p.slice(p.indexOf('const MODE_PAGES'), p.indexOf('const MODE_HOME'));
  for (const line of modes.split('\n').filter((l) => /^  [a-z]+: \[/.test(l))) {
    if (/^  support:/.test(line)) assert.ok(!line.includes('myJobs'), 'Support has no job list');
    else assert.match(line, /^  [a-z]+: \['myJobs', /, line.slice(0, 20));
  }
  assert.match(p, /const MODE_HOME = \{ store: 'myJobs', [^\n]*support: 'waInbox', [^\n]*purchasing: 'myJobs' \};/);
  for (const m of Object.values(R.PORTAL_MODES)) {
    if (m.mode === 'support') continue;
    assert.equal(m.pages[0], 'myJobs', m.mode);
    assert.equal(m.home, 'myJobs', m.mode);
  }
  assert.match(p, /getDoc\(doc\(_db, C\('jobs'\), show\)\)/);
  assert.match(p, /cloudfunctions\.net\/myJobsApi\/refresh/);
  assert.match(p, /setDoc\(doc\(_db, C\('config'\), 'myJobs'\), \{ morningPush: !!on/);
  assert.match(p, /border-left:4px solid var\(--red\)/, 'late jobs in red');
  const fn = read('functions/index.js');
  assert.match(fn, /const JOBS = require\('\.\/my-jobs'\);/);
  assert.match(fn, /exports\.myJobsRefresh = functions\.pubsub\.schedule\('every 30 minutes'\)/);
  assert.match(fn, /exports\.myJobsMorning = functions\.pubsub\.schedule\('0 8 \* \* \*'\)\.timeZone\(LOC\.timeZone\)/);
  assert.match(fn, /morningPush === false\) return null;/);
  assert.match(fn, /exports\.myJobsApi = functions\.https\.onRequest/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_jobs\/\{dept\} \{\s*allow read: if isStsbERPAdmin\(\) \|\| isStsbDirector\(\) \|\| \(isSignedIn\(\) && _jobsMine\(dept\)\);\s*allow write: if false;/);
  for (const [k, d] of Object.entries(J.DEPARTMENTS)) {
    if (k === 'management') continue;
    assert.ok(rules.includes(`dept == '${k}' ? [${d.roles.map((r) => `'${r}'`).join(', ')}]`), `rules list ${k}`);
  }
});
