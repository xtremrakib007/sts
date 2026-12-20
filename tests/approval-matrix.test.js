const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AM = require('../functions/approval-matrix.js');
const Payables = require('../js/payables.js');
const acc = require('../functions/accounting.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const fin = { uid: 'f', role: 'finance' };
const hoa = { uid: 'h', role: 'head_of_accounts' };
const aa = { uid: 'a', role: 'accounts_assistant' };
const dir = { uid: 'd', role: 'director' };
const owner = { uid: 'o', role: 'admin', isOwner: true };
const sa = { uid: 's', role: 'super_admin' };

const store = { uid: 'st', role: 'storeman' };
const wm = { uid: 'w', role: 'warehouse_manager' };
const hos = { uid: 'hs', role: 'head_of_sales' };
const rm = { uid: 'r', role: 'sub_admin' };

test('the chains of command, bottom to top', () => {
  assert.deepEqual(AM.CHAINS.finance, ['accounts_assistant', 'finance', 'head_of_accounts', 'director', 'super_admin']);
  assert.deepEqual(AM.CHAINS.sales, ['sales_rep', 'sub_admin', 'head_of_sales', 'director', 'super_admin']);
  assert.deepEqual(AM.CHAINS.warehouse, ['storeman', 'warehouse_manager', 'director', 'super_admin']);
  for (const k of [...AM.FINANCE_KINDS, 'write_off']) assert.equal(AM.KINDS[k].chain, 'finance', k);
  assert.equal(AM.KINDS.discount.chain, 'sales');
  assert.equal(AM.KINDS.stock.chain, 'warehouse');
  assert.equal(AM.startRole('supplier_bill', 'accounts_assistant'), 'finance', 'an assistant\'s entry goes to Finance');
  assert.equal(AM.startRole('supplier_bill', 'finance'), 'head_of_accounts', 'Finance\'s goes to the Head of Accounts');
  assert.equal(AM.startRole('supplier_bill', 'head_of_accounts'), 'director');
  assert.equal(AM.startRole('supplier_bill', 'director'), 'super_admin');
  assert.equal(AM.startRole('discount', 'sales_rep'), 'sub_admin', 'a rep\'s discount goes to the Regional Manager');
  assert.equal(AM.startRole('stock', 'storeman'), 'warehouse_manager');
  assert.equal(AM.nextRole('stock', 'warehouse_manager'), 'director');
  assert.equal(AM.nextRole('stock', 'super_admin'), '', 'nobody above the owner');
  assert.throws(() => AM.limits({}, 'nope'), /Unknown approval kind/);
});

test('no limits set: what happened before (Finance posts; the first step finalises; write-offs reach the owner)', () => {
  for (const k of AM.FINANCE_KINDS) {
    assert.equal(AM.needsApproval({}, k, 1e9, fin), false, k);
    assert.equal(AM.needsApproval({}, k, 1, aa), true, `${k}: an assistant always waits`);
    assert.equal(AM.finalises({}, k, { amount: 1e9, atRole: 'finance' }, fin), true, `${k}: Finance decides an assistant's`);
  }
  assert.deepEqual(AM.limits({}, 'write_off'), { finance: 0, head_of_accounts: 0, director: 0 });
  assert.equal(AM.finalises({}, 'write_off', { amount: 5, atRole: 'head_of_accounts' }, hoa), false, 'passes up to the owner');
  assert.equal(AM.finalises({}, 'stock', { amount: 1e6, atRole: 'warehouse_manager' }, wm), true);
  assert.equal(AM.finalises({}, 'discount', { amount: 1e6, atRole: 'sub_admin' }, rm), true, 'the Regional Manager decides, as before');
});

test('limits: each step finalises within its own limit, else passes up; nobody is skipped', () => {
  const cfg = { supplier_bill: { limits: { finance: 5000, head_of_accounts: 20000, director: -1 } } };
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 5000, fin), false, 'inclusive');
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 5000.01, fin), true);
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 20000, hoa), false);
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 90000, owner), false, 'the owner');
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 90000, sa), false, 'an ERP super admin');
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 1, hos), true, 'not in the finance chain');
  // RM 30,000 from an Accounts Assistant: Finance → Head of Accounts → Director
  let a = AM.pending({ uid: 'a', name: 'Aina', role: 'accounts_assistant' }, 't0', 'supplier_bill');
  assert.deepEqual(a, { status: 'pending', requestedBy: 'a', requestedByName: 'Aina', requestedAt: 't0', atRole: 'finance', steps: [] });
  const item = () => ({ amount: 30000, requestedBy: 'a', atRole: a.atRole });
  assert.equal(AM.mayApprove(cfg, 'supplier_bill', item(), hoa), false, 'not the Head of Accounts\' step yet');
  assert.equal(AM.mayApprove(cfg, 'supplier_bill', item(), fin), true);
  a = AM.decide(cfg, 'supplier_bill', a, 30000, { ...fin, name: 'Farah' }, true, '', 't1');
  assert.deepEqual([a.status, a.atRole, a.steps.length, a.steps[0].name], ['pending', 'head_of_accounts', 1, 'Farah']);
  a = AM.decide(cfg, 'supplier_bill', a, 30000, { ...hoa, name: 'Hana' }, true, 'ok', 't2');
  assert.deepEqual([a.status, a.atRole, a.steps.map((x) => x.role)], ['pending', 'director', ['finance', 'head_of_accounts']]);
  assert.equal(a.steps[1].note, 'ok');
  a = AM.decide(cfg, 'supplier_bill', a, 30000, { ...dir, name: 'Dato' }, true, '', 't3');
  assert.deepEqual([a.status, a.decidedBy, a.decidedByName, a.steps.length], ['approved', 'd', 'Dato', 2]);
  assert.deepEqual(AM.trail(a), ['finance Farah ✔ passed up', 'head_of_accounts Hana ✔ passed up (ok)', '✅ Approved by Dato']);
  // A no at any step ends it
  const no = AM.decide(cfg, 'supplier_bill', AM.pending(aa, 't', 'supplier_bill'), 30000, fin, false, 'Wrong price', 't1');
  assert.deepEqual([no.status, no.note, no.atRole], ['rejected', 'Wrong price', 'finance']);
});

test('who may decide: only at their step; never their own, except the owner; the owner at any step', () => {
  const cfg = { write_off: { limits: { finance: 0, head_of_accounts: 100, director: -1 } } };
  const w = (atRole, requestedBy = 'f') => ({ amount: 80, requestedBy, atRole });
  assert.equal(AM.mayApprove(cfg, 'write_off', w('head_of_accounts'), hoa), true);
  assert.equal(AM.finalises(cfg, 'write_off', w('head_of_accounts'), hoa), true);
  assert.equal(AM.finalises(cfg, 'write_off', { ...w('head_of_accounts'), amount: 800 }, hoa), false);
  assert.equal(AM.mayApprove(cfg, 'write_off', w('head_of_accounts'), dir), false, 'not the Director\'s step');
  assert.equal(AM.mayApprove(cfg, 'write_off', w('director', 'd'), dir), false, 'own request');
  assert.equal(AM.mayApprove(cfg, 'write_off', w('finance', 'o'), owner), true, 'the owner, even their own, at any step');
  assert.equal(AM.finalises(cfg, 'write_off', { ...w('finance'), amount: 1e6 }, owner), true, 'and with no limit');
  assert.equal(AM.mayApprove(cfg, 'write_off', w('finance'), sa), true, 'ERP super admins at any step');
  assert.equal(AM.mayApprove({}, 'expense', w('head_of_accounts', 'a'), { ...hoa, status: 'disabled' }), false, 'a disabled account');
  assert.equal(AM.mayApprove({}, 'expense', w('finance', 'a'), aa), false, 'an assistant never decides');
  assert.equal(AM.mayApprove({}, 'stock', w('warehouse_manager', 'st'), store), false, 'a storeman never decides');
  // Asked before the chain (no step): any approver of the chain, once
  assert.equal(AM.mayApprove({}, 'expense', { amount: 5, requestedBy: 'a' }, hoa), true);
  assert.equal(AM.finalises({}, 'expense', { amount: 5, requestedBy: 'a' }, hoa), true);
  assert.equal(AM.roleOf(owner), 'super_admin');
  assert.equal(AM.roleOf({ role: 'admin' }), 'admin', 'a Sales App admin is not an ERP super admin');
});

test('the settings editor: cleaned and checked (limits never go down up the chain)', () => {
  const { cfg, errors } = AM.validate({ expense: { limits: { finance: '500', head_of_accounts: 2000, director: -1 } }, journal: { limits: { finance: 'x' } } });
  assert.deepEqual(errors, []);
  assert.deepEqual(cfg.expense.limits, { finance: 500, head_of_accounts: 2000, director: -1 });
  assert.deepEqual(cfg.journal.limits, { finance: -1, head_of_accounts: -1, director: -1 }, 'nonsense keeps the default');
  assert.deepEqual(AM.validate({ expense: { limits: { finance: 5000, head_of_accounts: 100 } } }).errors, ['Expenses: a role higher up must have at least the limit of the one below it.']);
  assert.deepEqual(AM.validate({ expense: { limits: { finance: -1, head_of_accounts: 100 } } }).errors.length, 1, 'no limit below a limit');
  assert.deepEqual(AM.validate({}).errors, [], 'the defaults are valid');
  const lines = AM.describe({ expense: { limits: { finance: 100, head_of_accounts: 0, director: -1 } } }, 'expense', (r) => r.toUpperCase(), (n) => n.toFixed(0));
  assert.deepEqual(lines, ['Asked by ACCOUNTS_ASSISTANT → starts with FINANCE', 'FINANCE: finalises up to 100, passes up above', 'HEAD_OF_ACCOUNTS: checks and passes it up',
    'DIRECTOR: finalises any amount', 'SUPER_ADMIN: any amount, at any step']);
});

test('waiting and turned-down entries are not owed, paid or in the books', () => {
  const p = AM.pending({ uid: 'a', name: 'Aina' }, 'now');
  assert.deepEqual(p, { status: 'pending', requestedBy: 'a', requestedByName: 'Aina', requestedAt: 'now' }, 'no kind: no step (as before)');
  const bills = [{ id: 'b1', supplierId: 's', supplierName: 'S', total: 100, balance: 100, date: '2026-12-01', status: 'unpaid' },
    { id: 'b2', supplierId: 's', supplierName: 'S', total: 50, balance: 50, date: '2026-11-01', status: 'unpaid', approval: p },
    { id: 'b3', supplierId: 's', supplierName: 'S', total: 70, balance: 70, date: '2026-10-01', status: 'void', approval: { status: 'rejected' } }];
  assert.deepEqual(Payables.allocate(120, bills), { allocations: [{ billId: 'b1', billNo: 'b1', amount: 100 }], unapplied: 20 });
  assert.deepEqual(AM.allocate(120, bills), Payables.allocate(120, bills), 'the server spreads a payment as the ERP does');
  assert.deepEqual(AM.billState(bills[0], 30, 0), Payables.billState(bills[0], 30, 0));
  assert.equal(Payables.supplierBalances(bills, '2026-12-18').s.outstanding, 100);
  assert.equal(AM.counts({ approval: { status: 'approved' } }), true);
  assert.equal(AM.counts({}), true);
  // The books: nothing while waiting, everything once approved.
  const bill = { date: '2026-12-18', billNo: 'B', total: 100 };
  assert.deepEqual(acc.postingsFor('supplier_bill', { ...bill, approval: p }).lines, []);
  assert.equal(acc.postingsFor('supplier_bill', { ...bill, approval: { status: 'approved' } }).lines.length, 2);
  assert.deepEqual(acc.postingsFor('expense', { date: '2026-12-18', amount: 10, approval: { status: 'rejected' } }).lines, []);
  const pay = { date: '2026-12-18', amount: 100, unapplied: 0, method: 'transfer' };
  assert.equal(acc.postingsFor('supplier_payment', pay).lines.length, 2, 'no approval: posts');
  assert.deepEqual(acc.postingsFor('supplier_payment', { ...pay, approval: { status: 'approved' } }).lines, [], 'approved, not yet spread over the bills');
  assert.equal(acc.postingsFor('supplier_payment', { ...pay, approval: { status: 'approved', appliedAt: 'now' } }).lines.length, 2);
});

test('wired in: rules, server, ERP pages, roles', () => {
  const rules = read('firestore.rules');
  for (const f of ['_apCfg', '_chNextMap', '_chDeciders', '_chRole', '_chStart', '_chCovers', '_chMay', '_chFinal', '_chPassed', '_chDecideOk', '_chPassOk',
    '_apDirectOk', '_apCreateOk', '_apDecision', '_apEditOk']) assert.match(rules, new RegExp(`function ${f}\\(`), f);
  assert.match(rules, /\{'accounts_assistant': 'finance', 'finance': 'head_of_accounts', 'head_of_accounts': 'director', 'director': 'super_admin'\}/, 'the same chains as the module');
  assert.match(rules, /\{'sales_rep': 'sub_admin', 'sub_admin': 'head_of_sales', 'head_of_sales': 'director', 'director': 'super_admin'\}/);
  assert.match(rules, /function _chDefault\(kind\) \{ return kind == 'write_off' \? 0 : -1; \}/, 'the same defaults as the module');
  for (const k of AM.FINANCE_KINDS) assert.match(rules, new RegExp(`_apCreateOk\\('${k}'`), k);
  assert.match(rules, /_chDecideOk\('write_off'/);
  assert.match(rules, /_chDecideOk\('discount'/);
  assert.match(rules, /_chPassOk\('discount'/);
  for (const k of Object.keys(AM.KINDS)) assert.equal(AM.KINDS[k].defaults[AM.limitRoles(k)[0]], k === 'write_off' || k === 'advance' ? 0 : -1, k);
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.supplierPaymentApproved = /);
  assert.match(idx, /exports\.ledgerManualEntryApproved = /);
  assert.match(idx, /AM\.mayApprove\(cfg, 'stock', item, who\) \|\| !AM\.finalises\(cfg, 'stock', item, who\)/);
  assert.match(idx, /atRole: startAt, steps: \[\]/, 'a stock request that waits starts right above whoever asked');
  assert.match(read('build.js'), /'functions\/approval-matrix\.js': 'vendor\/approval-matrix\.js'/);
  const erp = read('public/portal/index.html');
  assert.match(erp, /<script defer src="\/vendor\/approval-matrix\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(erp, /approvalRules: \(\) => window\.approvalRulesPage\(\)/);
  for (const k of ['supplier_bill', 'supplier_payment', 'expense', 'journal']) assert.match(erp, new RegExp(`_apNeeds\\('${k}'`), k);
  assert.match(erp, /const _viewOnly = \(ref\) => _appRole === 'director'/, 'the Director is view only');
  for (const r of ['director', 'head_of_accounts', 'accounts_assistant', 'head_of_sales', 'finance', 'hr_manager', 'support', 'warehouse_manager']) {
    assert.match(erp.slice(erp.indexOf('const PORTAL_ROLES = {'), erp.indexOf('const ROLE_SPELLINGS')), new RegExp(`'${r}'`), `${r} signs in to the ERP`);
  }
});
