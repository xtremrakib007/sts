const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AA = require('../functions/approval-alerts.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const staff = [
  { uid: 'own', role: 'super_admin', isOwner: true },
  { uid: 'sa', role: 'super_admin' },
  { uid: 'hoa', role: 'head_of_accounts' },
  { uid: 'dir', role: 'director' },
  { uid: 'aa', role: 'accounts_assistant' },
  { uid: 'old', role: 'head_of_accounts', status: 'inactive' },
  { uid: 'adm', role: 'admin' },
];
// Bills: up to 5,000 the Head of Accounts, above that the Director.
const cfg = { supplier_bill: { upTo1: 5000, roles1: ['head_of_accounts'], roles3: ['director'] } };
const bill = (total, status = 'pending', by = 'aa') => ({ total, supplierName: 'ABC Sdn Bhd', billNo: 'B-1',
  approval: { status, requestedBy: by, requestedByName: 'Aina', decidedByName: 'Hafiz', note: status === 'rejected' ? 'wrong price' : '' } });

test('change: newly waiting, and decided only after waiting', () => {
  assert.equal(AA.change('supplier_bill', null, bill(100)), 'waiting');
  assert.equal(AA.change('supplier_bill', bill(100), bill(100)), '', 'no repeat while it waits');
  assert.equal(AA.change('supplier_bill', bill(100), bill(100, 'approved')), 'approved');
  assert.equal(AA.change('supplier_bill', bill(100), bill(100, 'rejected')), 'rejected');
  assert.equal(AA.change('supplier_bill', null, { total: 100 }), '', 'no approval needed: nothing to tell');
  assert.equal(AA.change('supplier_bill', bill(100), null), '', 'deleted');
  // Write-offs wait once the server has checked them
  assert.equal(AA.change('write_off', null, { status: 'pending' }), '');
  assert.equal(AA.change('write_off', { status: 'pending' }, { status: 'pending', checkedAt: 'x' }), 'waiting');
  assert.equal(AA.change('write_off', { status: 'pending', checkedAt: 'x' }, { status: 'refused', checkedAt: 'x' }), '');
  // Stock: approved then posted is one decision
  assert.equal(AA.change('stock', { status: 'requested' }, { status: 'pending_approval' }), 'waiting');
  assert.equal(AA.change('stock', { status: 'pending_approval' }, { status: 'approved', approvedBy: 'sa' }), 'approved');
  assert.equal(AA.change('stock', { status: 'approved', approvedBy: 'sa' }, { status: 'posted', approvedBy: 'sa' }), '');
  assert.equal(AA.change('stock', { status: 'requested' }, { status: 'posted' }), '', 'posted straight away: no decision');
  assert.equal(AA.change('discount', null, { discountStatus: 'pending', discount: 20 }), 'waiting');
  assert.equal(AA.change('discount', { discountStatus: 'pending' }, { discountStatus: 'approved' }), 'approved');
});

test('recipients: whoever holds the step it waits at, never the asker; nobody → passed up; the owner\'s step → the owners', () => {
  const at = (total, atRole, by = 'aa') => ({ ...bill(total, 'pending', by), approval: { ...bill(total, 'pending', by).approval, atRole, steps: [] } });
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', at(900, 'head_of_accounts'), staff), ['hoa'], 'inactive head of accounts left out');
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', at(9000, 'director'), staff), ['dir']);
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', at(900, 'finance'), staff), [], 'nobody is Finance: the server passes it up');
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', at(900, 'super_admin', 'dir'), staff).sort(), ['own', 'sa'], 'the owner\'s step: the owner and ERP super admins');
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', at(900, 'head_of_accounts', 'hoa'), staff), [], 'never the asker');
  // Before the chain (no step): anyone who decides in it
  assert.deepEqual(AA.recipients({}, 'expense', { amount: 50, approval: { status: 'pending', requestedBy: 'aa' } }, staff).sort(), ['dir', 'hoa', 'own', 'sa']);
  // A Regional Manager's step: only the Regional Managers of the order's zone
  const rms = [...staff, { uid: 'rm1', role: 'sub_admin', zoneId: 'z1' }, { uid: 'rm2', role: 'sub_admin', zoneId: 'z2' }];
  assert.deepEqual(AA.recipients({}, 'discount', { discountStatus: 'pending', discount: 20, zoneId: 'z1', repId: 'rep', discountAtRole: 'sub_admin' }, rms), ['rm1']);
  // Passing up without a person
  const up = AA.passUp('supplier_bill', at(900, 'finance'), 'nobody', 'now');
  assert.deepEqual(up, { next: 'head_of_accounts', step: { role: 'finance', by: 'system', name: 'Nobody holds this role', at: 'now', auto: 'nobody' } });
  assert.equal(AA.passUp('supplier_bill', at(900, 'super_admin'), 'nobody', 'now'), null, 'nobody above the owner');
  assert.deepEqual(AA.stepFields('write_off'), { at: 'atRole', steps: 'steps' });
  assert.deepEqual(AA.stepFields('discount'), { at: 'discountAtRole', steps: 'discountSteps' });
  assert.deepEqual(AA.stepFields('pay_run'), { at: 'approval.atRole', steps: 'approval.steps' });
  // A step passed up: the next role is told
  assert.equal(AA.change('supplier_bill', at(9000, 'finance'), at(9000, 'head_of_accounts')), 'step');
  assert.equal(AA.change('supplier_bill', at(9000, 'finance'), at(9000, 'finance')), '');
});

test('messages: who asked, what, the amount; a decision tells the asker with the note', () => {
  const w = AA.waitingMessage('supplier_bill', 'b1', bill(1234.5), null, null);
  assert.match(w.title, /Approval needed: Supplier bill 1234\.50/);
  assert.match(w.body, /^Aina: ABC Sdn Bhd · bill B-1\. Open ERP → Approvals\.$/);
  assert.deepEqual(w.data, { screen: 'approvals', type: 'approval', kind: 'supplier_bill', id: 'b1', notifId: 'apr_supplier_bill_b1' });
  const r = AA.waitingMessage('supplier_bill', 'b1', bill(10), null, { hours: 26 });
  assert.match(r.title, /^⏰ Still waiting: Supplier bill 10\.00/);
  assert.match(r.body, /^Aina \(26 h\):/);
  const no = AA.decisionMessage('supplier_bill', 'b1', bill(10, 'rejected'), 'rejected', null);
  assert.match(no.title, /^❌ Turned down: Supplier bill 10\.00/);
  assert.match(no.body, /by Hafiz\. Note: wrong price$/);
  assert.equal(no.data.screen, 'purchaseBills');
  assert.match(AA.decisionMessage('supplier_bill', 'b1', bill(10, 'approved'), 'approved', null).title, /^✅ Approved/);
  const t = AA.waText('supplier_bill', bill(10), null, null);
  assert.match(t, /\*Approval needed\*\nSupplier bill: \*10\.00\*\nABC Sdn Bhd · bill B-1\nAsked by: Aina\n\nOpen the ERP → Approvals/);
});

test('settings and reminders', () => {
  assert.deepEqual(AA.settings(undefined), { push: true, whatsapp: false, remindHours: 24, maxReminders: 3, escalateAfter: 0 });
  assert.deepEqual(AA.settings({ push: false, whatsapp: true, remindHours: 999, maxReminders: -2, escalateAfter: 2 }), { push: false, whatsapp: true, remindHours: 168, maxReminders: 0, escalateAfter: 2 });
  const w = { approval: { status: 'pending', atRole: 'finance' } };
  assert.equal(AA.escalateDue('supplier_bill', w, { reminders: 1 }, { escalateAfter: 2 }), false);
  assert.equal(AA.escalateDue('supplier_bill', w, { reminders: 2 }, { escalateAfter: 2 }), true, 'left waiting: passed up');
  assert.equal(AA.escalateDue('supplier_bill', w, { reminders: 9 }, {}), false, 'off by default');
  assert.equal(AA.escalateDue('supplier_bill', { approval: { status: 'pending', atRole: 'super_admin' } }, { reminders: 9 }, { escalateAfter: 1 }), false, 'nobody above the owner');
  const t0 = Date.parse('2026-12-20T00:00:00Z');
  const rec = { status: 'waiting', sentAt: '2026-12-20T00:00:00Z', lastSentAt: '2026-12-20T00:00:00Z', reminders: 0 };
  assert.equal(AA.reminderDue(rec, {}, t0 + 23 * 3600e3), false);
  assert.equal(AA.reminderDue(rec, {}, t0 + 24 * 3600e3), true);
  assert.equal(AA.reminderDue({ ...rec, reminders: 3 }, {}, t0 + 99 * 3600e3), false, 'at most maxReminders');
  assert.equal(AA.reminderDue({ ...rec, status: 'approved' }, {}, t0 + 99 * 3600e3), false);
  assert.equal(AA.reminderDue(rec, { remindHours: 0 }, t0 + 99 * 3600e3), false, '0 = no reminders');
  assert.equal(AA.hoursSince('2026-12-20T00:00:00Z', t0 + 26.5 * 3600e3), 26);
  assert.equal(AA.recordId('stock', 'a/b c'), 'stock_abc');
});

test('wiring: triggers per kind, hourly reminders, old duplicate pushes gone, settings card', () => {
  const fn = read('functions/index.js');
  for (const [name, kind] of [['Bill', 'supplier_bill'], ['SupplierPay', 'supplier_payment'], ['Expense', 'expense'], ['Journal', 'journal'],
    ['WriteOff', 'write_off'], ['Discount', 'discount'], ['Stock', 'stock']]) {
    assert.ok(fn.includes(`exports.approvalAlert${name} = _aaTrigger('${kind}');`), name);
  }
  assert.match(fn, /exports\.approvalAlertReminders = functions\.pubsub\.schedule\('every 60 minutes'\)/);
  assert.doesNotMatch(fn, /'📦 Stock approval needed'/, 'stock approvals now told by the rules');
  assert.doesNotMatch(fn, /Write-off asked/, 'write-offs now told by the rules');
  assert.match(fn, /if \(cur\.exists && cur\.data\(\)\.status === 'waiting' && String\(cur\.data\(\)\.atRole \|\| ''\) === at\) return false;/, 'told once per step it waits at');
  assert.match(fn, /if \(AA\.stepOf\(kind, d\)\) await _chainPass\(kind, id, 'nobody'\);/, 'nobody holds the role: one step up');
  assert.match(fn, /AA\.escalateDue\(r\.kind, item\.data\(\), r, conf\) && await _chainPass\(r\.kind, r\.id, 'escalated'\)/);
  assert.match(fn, /exports\.discountChainAlert = functions\.firestore\.document\('orders\/\{id\}'\)\.onWrite/);
  // Every kind matches a collection the matrix and the inbox know
  const AM = require('../functions/approval-matrix.js');
  assert.deepEqual(Object.keys(AA.KINDS).filter((k) => !AA.KINDS[k].matrix).sort(), Object.keys(AM.KINDS).sort());
  for (const k of Object.values(AA.KINDS)) if (k.matrix) assert.ok(AM.KINDS[k.matrix], 'a kind decided under another kind\'s rules names a real one');
  const p = read('public/portal/index.html');
  assert.match(p, /\$\{canEdit \? await _apAlertsCard\(\) : ''\}/, 'only the owner and super admins see the settings');
  assert.match(p, /setDoc\(doc\(_db, C\('config'\), 'approvalAlerts'\)/);
  // Server-only progress records: no rule opens stsb_approval_alerts
  assert.doesNotMatch(read('firestore.rules'), /stsb_approval_alerts/);
});
