const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../js/approvals.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const r = (id, data) => ({ id, data });

test('every approval waiting in the ERP has a source, a page that decides it and a query', () => {
  const keys = A.SOURCES.map((s) => s.key);
  assert.deepEqual(keys, ['discount', 'stock', 'stockTake', 'payment', 'void', 'writeOff', 'advance', 'leave', 'claim', 'freeGoods', 'cash', 'cashShort', 'vanCount', 'bill', 'supplierPay', 'payRun', 'expense', 'journal', 'creditChange', 'purchaseOrder']);
  const erp = read('public/portal/index.html');
  const router = erp.slice(erp.indexOf('dashboard, inventory, salesOrders'), erp.indexOf('dashboard, inventory, salesOrders') + 6000);
  for (const s of A.SOURCES) {
    assert.match(router, new RegExp(`\\b${s.page}(: \\(\\) =>|,)`), `${s.key}: the ERP has the page ${s.page}`);
    assert.equal(s.where.length, 3, s.key);
    assert.equal(s.where[1], '==', s.key);
  }
});

test('rows from each kind of record: what, for whom, how much, who asked, why, since when', () => {
  const it = (key, d) => A.toItem(key, 'x', d);
  assert.deepEqual(
    (({ title, detail, amount, who, by, why }) => ({ title, detail, amount, who, by, why }))(it('discount', { customer: 'Kedai A', total: 200, discount: 15, repName: 'Siti', repId: 'rep', discountReason: 'Bulk' })),
    { title: 'Kedai A', detail: 'on an order of 200.00', amount: 15, who: 'Siti', by: 'rep', why: 'Bulk' });
  const v = it('void', { customer: 'Kedai A', amount: 50, method: 'Cash', voidRequest: { status: 'pending', byName: 'Fin', by: 'fin', reason: 'Twice', at: '2026-12-17T02:00:00Z' } });
  assert.deepEqual([v.title, v.amount, v.who, v.by, v.why, v.atMs], ['Kedai A', 50, 'Fin', 'fin', 'Twice', Date.parse('2026-12-17T02:00:00Z')]);
  assert.equal(it('writeOff', { customer: 'B', invoiceNo: 'INV-9', amount: 80, requestedByName: 'Fin', reason: 'Closed' }).detail, 'invoice INV-9');
  assert.equal(it('writeOff', { customer: 'B', amount: 80 }).detail, 'outlet balance');
  assert.equal(it('cashShort', { byName: 'Ali', diff: -12.5, date: '2026-12-16' }).amount, 12.5);
  assert.equal(it('cash', { byName: 'Ali', declared: 340 }).amount, 340);
  const lv = it('leave', { staffName: 'Mei', type: 'Annual', from: '2026-12-20', to: '2026-12-22', days: 3 });
  assert.equal(lv.detail, 'Annual · 2026-12-20 → 2026-12-22');
  assert.equal(lv.amount, 3);
  assert.equal(lv.unit, 'day(s)');
  assert.equal(it('stock', { name: 'Ice cream 1L', estimatedValue: 99.456, requestedByName: 'WM', reason: 'Damaged' }).amount, 99.46);
  assert.equal(it('stockTake', { no: 'ST-1', warehouseName: 'Main', lines: [1, 2] }).title, 'ST-1 · Main');
  assert.equal(it('vanCount', { vanId: 'VAN-2', countedByName: 'Driver D' }).who, 'Driver D');
  assert.equal(it('nope', {}), null);
});

test('times from ISO text, a plain date, a Firestore Timestamp or {seconds}', () => {
  assert.equal(A.atMs('2026-12-17T00:00:00Z'), Date.parse('2026-12-17T00:00:00Z'));
  assert.equal(A.atMs('2026-12-17'), new Date(2026, 11, 17).getTime(), 'a date is local midnight');
  assert.equal(A.atMs({ toMillis: () => 5 }), 5);
  assert.equal(A.atMs({ seconds: 2 }), 2000);
  assert.equal(A.atMs(null), 0);
  assert.equal(A.atMs('not a date'), 0);
});

test('the inbox: oldest first, unknown times last, a payment with a void request shown once, deleted ones left out', () => {
  const items = A.build({
    payment: [r('p1', { customer: 'A', amount: 5, createdAt: '2026-12-17T05:00:00Z' }), r('p2', { customer: 'B', amount: 9, createdAt: '2026-12-17T01:00:00Z' }),
      r('p3', { customer: 'C', amount: 1, _deleted: true })],
    void: [r('p1', { customer: 'A', amount: 5, voidRequest: { status: 'pending', at: '2026-12-17T03:00:00Z' } })],
    leave: [r('l1', { staffName: 'Mei' })],
    writeOff: [r('w1', { customer: 'D', amount: 50, requestedAt: '2026-12-10T00:00:00Z' })],
  });
  assert.deepEqual(items.map((i) => `${i.key}:${i.id}`), ['writeOff:w1', 'payment:p2', 'void:p1', 'leave:l1']);
  const S = A.summary(items, Date.parse('2026-12-17T06:00:00Z'));
  assert.deepEqual(S, { total: 4, per: { writeOff: 1, payment: 1, void: 1, leave: 1 }, overADay: 1 });
  assert.deepEqual(A.build({}), []);
});

test('what each person sees: the pages they can open; voids only for the owner / super admins; the rest by the Approval Rules', () => {
  const finance = ['approvals', 'collections', 'writeOffs', 'receivables'];
  assert.deepEqual(A.sourcesFor((p) => finance.includes(p), 'finance').map((s) => s.key), ['payment', 'writeOff']);
  assert.deepEqual(A.sourcesFor(() => true, 'erp').length, A.SOURCES.length);
  const hr = ['hrLeave', 'hrClaims', 'staffAdvances'];
  assert.deepEqual(A.sourcesFor((p) => hr.includes(p), 'hr').map((s) => s.key), ['advance', 'leave', 'claim']);
  assert.equal(A.ownRequest({ by: 'u1' }, 'u1'), true);
  assert.equal(A.ownRequest({ by: '' }, ''), false);
});

test('waiting time in words', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.equal(A.age(now - 5 * 60000, now), '5 min');
  assert.equal(A.age(now - 3 * 3600000, now), '3 h');
  assert.equal(A.age(now - 2 * 864e5, now), '2 d');
  assert.equal(A.age(0, now), '');
});

test('wired in: ERP page, sidebars, roles, badge, push alerts', () => {
  const erp = read('public/portal/index.html');
  assert.match(erp, /window\.approvalsPage = async function/);
  assert.match(erp, /approvals: \(\) => window\.approvalsPage\(\)/);
  assert.match(erp, /<script defer src="\/vendor\/approvals\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/approvals\.js': 'vendor\/approvals\.js'/);
  assert.equal((erp.match(/id="badgeApprovals"/g) || []).length, 2, 'the owner\'s and the cashier\'s sidebars (the other modes get it from MODE_PAGES)');
  assert.match(erp, /approvals: 'badgeApprovals'/);
  assert.match(erp, /_approvalsBadge\(\);\n\s+if \(_appRole === 'cashier'\)/, 'counted with the other badges');
  assert.match(erp, /A\.sourcesFor\(_apCanOpen, _appRole\)/);
  for (const mode of ['cashier', 'finance', 'hr', 'warehouse']) assert.match(erp, new RegExp(`\\n  ${mode}: \\['myJobs', 'approvals', `), `${mode} has the inbox`);
  const roles = read('js/roles.js');
  for (const role of ['cashier', 'finance', 'hr_manager', 'warehouse_manager']) assert.match(roles, new RegExp(`${role}: \\{ mode: '\\w+', pages: \\['myJobs', 'approvals', `), role);
  const idx = read('functions/index.js');
  assert.match(idx, /async function _approvalAlert\(title, body, notifId\)/);
  assert.match(idx, /_approvalAlert\(`🚫 Void asked/);
  // Write-offs: told by the Approval Rules (functions/approval-alerts.js)
  assert.match(idx, /exports\.approvalAlertWriteOff = _aaTrigger\('write_off'\);/);
});

test('under the chain of command: mine to decide at my step, or waiting for someone else', () => {
  const AM = require('../functions/approval-matrix.js');
  const cfg = { supplier_bill: { limits: { finance: 1000, head_of_accounts: 20000, director: -1 } } };
  const ap = (atRole, steps = []) => ({ status: 'pending', requestedBy: 'aa', requestedByName: 'Aina', requestedAt: '2026-12-18T01:00:00Z', atRole, steps });
  const it = A.build({ bill: [r('b1', { supplierName: 'S', billNo: 'X', total: 5000, approval: ap('finance') })] })[0];
  assert.deepEqual([it.title, it.amount, it.who, it.by, it.detail, it.atRole], ['S', 5000, 'Aina', 'aa', 'bill X', 'finance']);
  assert.deepEqual(A.decideInfo(it, cfg, { uid: 'h', role: 'head_of_accounts' }, AM), { mine: false, waitsFor: ['finance'], inbox: true, final: true, next: 'head_of_accounts' }, 'not skipped to the Head of Accounts');
  assert.deepEqual(A.decideInfo(it, cfg, { uid: 'f', role: 'finance' }, AM), { mine: true, waitsFor: ['finance'], inbox: true, final: false, next: 'head_of_accounts' }, 'over Finance\'s limit: passes up');
  const up = A.build({ bill: [r('b1', { supplierName: 'S', total: 5000, approval: ap('head_of_accounts', [{ role: 'finance', by: 'f', name: 'Farah' }]) })] })[0];
  assert.equal(up.steps.length, 1);
  assert.deepEqual(A.decideInfo(up, cfg, { uid: 'h', role: 'head_of_accounts' }, AM).final, true, 'within the Head of Accounts\' limit');
  assert.equal(A.decideInfo(up, cfg, { uid: 'aa', role: 'head_of_accounts' }, AM).mine, false, 'not their own');
  assert.equal(A.decideInfo(up, cfg, { uid: 'o', role: 'admin', isOwner: true }, AM).mine, true, 'the owner, at any step');
  assert.deepEqual(A.decideInfo(A.toItem('leave', 'l', { staffName: 'M' }), cfg, {}, AM), { mine: true, waitsFor: [], inbox: false, final: true }, 'not under the rules');
  const old = A.build({ bill: [r('b2', { supplierName: 'S', total: 5000, approval: { status: 'pending', requestedBy: 'aa' } })] })[0];
  assert.deepEqual(A.decideInfo(old, cfg, { uid: 'd', role: 'director' }, AM).waitsFor, ['finance', 'head_of_accounts', 'director', 'super_admin'], 'asked before the chain: any of them');
  for (const s of A.SOURCES.filter((x) => x.inbox)) assert.deepEqual(s.where, ['approval.status', '==', 'pending'], s.key);
});
