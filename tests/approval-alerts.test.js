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

test('recipients: the roles the rules name for the amount, never the asker; else the owner', () => {
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', bill(900), staff), ['hoa'], 'inactive head of accounts left out');
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', bill(9000), staff), ['dir']);
  assert.deepEqual(AA.recipients(cfg, 'supplier_bill', bill(900, 'pending', 'hoa'), staff), ['own'], 'the only approver asked: the owner');
  // No rules: an Accounts Assistant's entry goes to Head of Accounts, Finance and super admins (the owner counts as one)
  assert.deepEqual(AA.recipients({}, 'expense', { amount: 50, approval: { status: 'pending', requestedBy: 'aa' } }, staff).sort(), ['hoa', 'own', 'sa']);
  // Write-offs by default: super admins
  assert.deepEqual(AA.recipients({}, 'write_off', { amount: 50, status: 'pending', checkedAt: 'x', requestedBy: 'hoa' }, staff).sort(), ['own', 'sa']);
  assert.ok(!AA.recipients({}, 'write_off', { amount: 50, requestedBy: 'own' }, staff).includes('own'));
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
  assert.deepEqual(AA.settings(undefined), { push: true, whatsapp: false, remindHours: 24, maxReminders: 3 });
  assert.deepEqual(AA.settings({ push: false, whatsapp: true, remindHours: 999, maxReminders: -2 }), { push: false, whatsapp: true, remindHours: 168, maxReminders: 0 });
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
  assert.match(fn, /if \(cur\.exists && cur\.data\(\)\.status === 'waiting'\) return false;/, 'told once per time it waits');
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
