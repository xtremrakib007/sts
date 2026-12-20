const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const X = require('../functions/access-conflicts.js');
const AR = require('../functions/access-review.js');
const AM = require('../functions/approval-matrix.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const TODAY = '2026-12-20';
const modes = {
  limited: { finance: 'finance', head_of_accounts: 'finance', cashier: 'cashier', hr_manager: 'hr', warehouse_manager: 'warehouse', director: 'director', head_of_sales: 'saleshead' },
  pages: {
    finance: ['approvals', 'invoices', 'collections', 'purchaseBills', 'expenses', 'cashbook', 'journal', 'priceLists'],
    cashier: ['approvals', 'collections', 'cashHandover', 'invoices'],
    hr: ['hrEmployees', 'hrPayroll', 'hrLeave'],
    warehouse: ['inventory', 'stockTake', 'stockApprovals'],
    director: ['directorDash', 'approvals', 'finReports'],
    saleshead: ['approvals', 'discounts', 'salesOrders'],
  },
};
const capOf = (cfg) => (p) => X.capabilities(p, AR.pagesFor(p.role, modes), AR.approvalLimits(cfg, p, AM));
const run = (staff, cfg = {}, allows = {}) => X.find(staff, capOf(cfg), { allows, today: TODAY, isOff: AR.isOff, isOwner: AR.isOwner });
const ids = (list) => list.map((c) => `${c.uid}:${c.rule}`);

test('every rule names two known duties, with a reason and a fix', () => {
  for (const r of X.RULES) {
    assert.ok(X.DUTIES[r.a] && X.DUTIES[r.b], r.id);
    assert.ok(['high', 'medium'].includes(r.level), r.id);
    assert.ok(r.why.length > 10 && r.fix.length > 10, r.id);
  }
  assert.equal(new Set(X.RULES.map((r) => r.id)).size, X.RULES.length);
});

test('finance staff who enter bills and (by default) approve them are flagged', () => {
  // With no Approval Rules set, finance approves supplier bills, payments, expenses and journals.
  const R = run([{ uid: 'fin', name: 'Farah', role: 'finance', status: 'active' }]);
  assert.deepEqual(ids(R.open).sort(), ['fin:bill_approval', 'fin:bill_payment', 'fin:cash_bank', 'fin:expense', 'fin:journal'].sort());
  assert.equal(R.counts.high, 3);
  assert.equal(R.counts.people, 1);
  assert.equal(R.open[0].level, 'high'); // high first
});

test('moving the approvals up the chain (Finance checks and passes up) clears them', () => {
  const lv = { limits: { finance: 0, head_of_accounts: -1, director: -1 } };
  const cfg = { supplier_bill: lv, supplier_payment: lv, expense: lv, journal: lv };
  const R = run([{ uid: 'fin', name: 'Farah', role: 'finance', status: 'active' }, { uid: 'hoa', name: 'Hana', role: 'head_of_accounts', status: 'active' }], cfg);
  // Farah: only the cash / bank pair is left. Hana now finalises and has the same pages.
  assert.deepEqual(ids(R.open.filter((c) => c.uid === 'fin')), ['fin:cash_bank']);
  assert.ok(ids(R.open).includes('hoa:bill_payment'));
});

test('collecting money or selling, and approving write-offs or discounts', () => {
  const cfg = { write_off: { limits: { finance: -1 } }, discount: { limits: { sub_admin: 0, head_of_sales: 500, director: -1 } } };
  // Finance opens Collections; now it also finalises write-offs. Discounts are not in its chain.
  const R = run([{ uid: 'fin', name: 'Farah', role: 'finance', status: 'active' }], cfg);
  assert.ok(ids(R.open).includes('fin:collect_writeoff'));
  assert.ok(!ids(R.open).includes('fin:discount'), 'not in the sales chain');
  // Head of Sales who also sells in the Sales App (appRole sales_rep) and finalises discounts
  const H = run([{ uid: 'hos', name: 'Hamid', role: 'head_of_sales', appRole: 'sales_rep', status: 'active' }], cfg);
  assert.deepEqual(ids(H.open), ['hos:discount']);
  // Only passing up: no conflict
  assert.deepEqual(ids(run([{ uid: 'hos', name: 'Hamid', role: 'head_of_sales', appRole: 'sales_rep', status: 'active' }], { discount: { limits: { sub_admin: 0, head_of_sales: 0 } } }).open), []);
  // Write-offs by default climb to the owner: Finance only checks
  assert.ok(!ids(run([{ uid: 'fin', name: 'Farah', role: 'finance', status: 'active' }]).open).includes('fin:collect_writeoff'));
});

test('HR and the warehouse', () => {
  const R = run([{ uid: 'hr', name: 'Hui', role: 'hr_manager', status: 'active' }, { uid: 'wm', name: 'Wan', role: 'warehouse_manager', status: 'active' }]);
  assert.deepEqual(ids(R.open), ['hr:staff_payroll', 'wm:stock']);
});

test('owners and switched-off accounts are left out', () => {
  const R = run([
    { uid: 'own', name: 'Owner', role: 'super_admin', status: 'active' },
    { uid: 'gone', name: 'Gone', role: 'finance', status: 'disabled' },
    { uid: 'dir', name: 'Dee', role: 'director', status: 'active' },
  ]);
  assert.deepEqual(R.open, []);
});

test('allowed for a while, with a reason; then open again', () => {
  const staff = [{ uid: 'hr', name: 'Hui', role: 'hr_manager', status: 'active' }];
  const allow = (until) => ({ [X.key('hr', 'staff_payroll')]: { reason: 'Only HR person', until, byName: 'Dee' } });
  let R = run(staff, {}, allow('2027-03-31'));
  assert.deepEqual(R.open, []);
  assert.deepEqual(ids(R.allowed), ['hr:staff_payroll']);
  assert.equal(R.allowed[0].allow.byName, 'Dee');
  R = run(staff, {}, allow('2026-12-19'));
  assert.deepEqual(ids(R.open), ['hr:staff_payroll']);
  assert.equal(R.open[0].allowExpired, '2026-12-19');
  assert.deepEqual(ids(R.expired), ['hr:staff_payroll']);
  // The sheet
  const sh = X.sheet(R);
  assert.equal(sh[0][0], 'Status');
  assert.equal(sh[1][0], 'Allowance ended');
  assert.equal(sh[1][2], 'Hui');
});

test('allowing: a reason, a date within a year, never your own', () => {
  const ok = { reason: 'Only one accountant', until: '2027-03-31', today: TODAY, uid: 'a', me: 'b' };
  assert.equal(X.allowError(ok), '');
  assert.match(X.allowError({ ...ok, me: 'a' }), /your own/);
  assert.match(X.allowError({ ...ok, reason: 'ok' }), /why/);
  assert.match(X.allowError({ ...ok, until: '2026-12-01' }), /past/);
  assert.match(X.allowError({ ...ok, until: '2028-06-01' }), /a year/);
  assert.match(X.allowError({ ...ok, until: 'soon' }), /until when/);
});

test('wiring: ERP page, Director dashboard, rules, build', () => {
  const portal = read('public/portal/index.html');
  const rules = read('firestore.rules');
  assert.match(read('build.js'), /'functions\/access-conflicts\.js': 'vendor\/access-conflicts\.js'/);
  assert.match(portal, /<script defer src="\/vendor\/access-conflicts\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /const CF = _arConflicts\(D, staff, modes\);/);
  assert.match(portal, /\$\{cfCard\}\n\s*\$\{bvCard\}/);
  // Director writes need the view-only wrapper lifted
  assert.match(portal, /window\.arAllow = async function[\s\S]{0,1200}window\.__apDeciding = true;/);
  assert.match(rules, /match \/stsb_access_conflicts\/\{id\} \{[\s\S]{0,900}request\.resource\.data\.uid != request\.auth\.uid/);
  assert.match(rules, /match \/stsb_access_conflicts\/\{id\} \{[\s\S]{0,1400}allow delete: if \(isStsbDirector\(\) \|\| \(isSignedIn\(\) && _isOwner\(ud\(\)\)\)\)\s*&& resource\.data\.uid != request\.auth\.uid;/);
});
