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

test('no rules set: today\'s behaviour (finance posts at once, admins decide the rest)', () => {
  for (const k of AM.FINANCE_KINDS) {
    assert.equal(AM.needsApproval({}, k, 1e9, fin), false, k);
    assert.equal(AM.needsApproval({}, k, 1, aa), true, `${k}: an assistant always waits`);
    assert.deepEqual(AM.approvers({}, k, 5), ['head_of_accounts', 'finance', 'super_admin']);
  }
  assert.deepEqual(AM.approvers({}, 'write_off', 50), ['super_admin']);
  assert.deepEqual(AM.approvers({}, 'discount', 50), ['super_admin']);
  assert.deepEqual(AM.approvers({}, 'stock', 50), ['super_admin', 'warehouse_manager']);
  assert.throws(() => AM.levels({}, 'nope'), /Unknown approval kind/);
});

test('levels by amount, inclusive limits; unused levels skipped', () => {
  const cfg = { supplier_payment: { upTo1: 5000, roles1: [], upTo2: 50000, roles2: ['head_of_accounts'], roles3: ['director'] } };
  assert.equal(AM.free(cfg, 'supplier_payment', 5000), true);
  assert.deepEqual(AM.approvers(cfg, 'supplier_payment', 5000.01), ['head_of_accounts']);
  assert.deepEqual(AM.approvers(cfg, 'supplier_payment', 50000), ['head_of_accounts']);
  assert.deepEqual(AM.approvers(cfg, 'supplier_payment', 50001), ['director']);
  assert.equal(AM.needsApproval(cfg, 'supplier_payment', 100, fin), false);
  assert.equal(AM.needsApproval(cfg, 'supplier_payment', 9000, fin), true);
  assert.equal(AM.needsApproval(cfg, 'supplier_payment', 9000, hoa), false, 'within their own level');
  assert.equal(AM.needsApproval(cfg, 'supplier_payment', 90000, hoa), true);
  assert.equal(AM.needsApproval(cfg, 'supplier_payment', 90000, owner), false, 'the owner');
  assert.equal(AM.needsApproval(cfg, 'supplier_payment', 90000, sa), true, 'a super admin is not the Director');
  assert.deepEqual(AM.approvers({ expense: { upTo1: -1, upTo2: 100, roles2: ['finance'], roles3: [] } }, 'expense', 50), ['finance']);
  assert.deepEqual(AM.levels({ journal: { roles3: ['nobody', 'director'] } }, 'journal').roles3, ['director'], 'unknown roles dropped');
});

test('who may decide: by role and level; never their own, except the owner', () => {
  const cfg = { write_off: { upTo1: 100, roles1: ['head_of_accounts'], roles3: ['director'] } };
  assert.equal(AM.mayApprove(cfg, 'write_off', { amount: 80, requestedBy: 'f' }, hoa), true);
  assert.equal(AM.mayApprove(cfg, 'write_off', { amount: 800, requestedBy: 'f' }, hoa), false);
  assert.equal(AM.mayApprove(cfg, 'write_off', { amount: 800, requestedBy: 'f' }, dir), true);
  assert.equal(AM.mayApprove(cfg, 'write_off', { amount: 800, requestedBy: 'd' }, dir), false, 'own request');
  assert.equal(AM.mayApprove(cfg, 'write_off', { amount: 800, requestedBy: 'o' }, owner), true, 'the owner, even their own');
  assert.equal(AM.mayApprove({}, 'write_off', { amount: 1, requestedBy: 'f' }, sa), true, 'super admins by default');
  assert.equal(AM.mayApprove({}, 'expense', { amount: 1, requestedBy: 'a' }, { ...hoa, status: 'disabled' }), false, 'a disabled account');
  assert.equal(AM.roleOf(owner), 'super_admin');
  assert.equal(AM.roleOf({ role: 'admin' }), 'admin', 'a Sales App admin is not an ERP super admin');
});

test('the settings editor: cleaned and checked', () => {
  const { cfg, errors } = AM.validate({
    supplier_bill: { upTo1: '1000', roles1: [], upTo2: '500', roles2: ['director'], roles3: ['director'] },
    discount: { upTo1: -1, roles3: [] },
    stock: { upTo1: -1, upTo2: 200, roles2: ['warehouse_manager'], roles3: ['director'] },
  });
  assert.ok(errors.some((e) => /Supplier bills: the second amount/.test(e)));
  assert.ok(errors.some((e) => /Order discounts: choose who approves/.test(e)));
  assert.deepEqual(cfg.stock, { upTo1: 200, roles1: ['warehouse_manager'], upTo2: -1, roles2: [], roles3: ['director'] }, 'a lone second level moves up');
  assert.deepEqual(AM.validate({}).errors, [], 'the defaults are valid');
  const lines = AM.describe({ expense: { upTo1: 100, roles1: [], roles3: ['head_of_accounts', 'director'] } }, 'expense', (r) => r.toUpperCase(), (n) => n.toFixed(0));
  assert.deepEqual(lines, ['Up to 100: no approval needed', 'Above: HEAD_OF_ACCOUNTS or DIRECTOR']);
  assert.deepEqual(AM.describe({}, 'stock'), ['Any amount: super_admin or warehouse_manager']);
});

test('waiting and turned-down entries are not owed, paid or in the books', () => {
  const p = AM.pending({ uid: 'a', name: 'Aina' }, 'now');
  assert.deepEqual(p, { status: 'pending', requestedBy: 'a', requestedByName: 'Aina', requestedAt: 'now' });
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
  for (const f of ['_apCfg', '_apLevel', '_apApprovers', '_apInRoles', '_apMay', '_apDirectOk', '_apCreateOk', '_apDecision', '_apEditOk']) assert.match(rules, new RegExp(`function ${f}\\(`), f);
  assert.match(rules, /kind == 'stock' \? \['super_admin', 'warehouse_manager'\] : \['super_admin'\]/, 'the same defaults as the module');
  assert.match(rules, /\['head_of_accounts', 'finance', 'super_admin'\]/);
  for (const k of AM.FINANCE_KINDS) assert.match(rules, new RegExp(`_apCreateOk\\('${k}'`), k);
  assert.match(rules, /_apMay\('write_off'/);
  assert.match(rules, /_apMay\('discount'/);
  assert.match(rules, /_apApprovers\('stock'/);
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.supplierPaymentApproved = /);
  assert.match(idx, /exports\.ledgerManualEntryApproved = /);
  assert.match(idx, /AM\.mayApprove\(cfg, 'stock'/);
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
