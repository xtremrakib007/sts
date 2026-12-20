const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../functions/approval-history.js');
const AM = require('../functions/approval-matrix.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const t = (h) => new Date(Date.parse('2026-12-01T00:00:00Z') + h * 3600e3).toISOString();
const fin = (status, extra = {}) => ({ status, requestedBy: 'aa', requestedByName: 'Aina', requestedAt: t(0), decidedBy: 'hoa', decidedByName: 'Hafiz', decidedAt: t(5), note: '', ...extra });

test('rows: every kind read the same way; only decisions count', () => {
  assert.deepEqual(Object.keys(H.KINDS).filter((k) => !H.KINDS[k].extra).sort(), Object.keys(AM.KINDS).sort(), 'every kind under the rules');
  const bill = H.row('supplier_bill', 'b1', { total: 1200, supplierName: 'ABC', billNo: 'B-7', approval: fin('approved') });
  assert.equal(bill.outcome, 'approved');
  assert.equal(bill.amount, 1200);
  assert.equal(bill.what, 'ABC · bill B-7');
  assert.equal(bill.askedByName, 'Aina');
  assert.equal(bill.decidedByName, 'Hafiz');
  assert.equal(bill.waitHours, 5);
  assert.equal(H.row('supplier_bill', 'b2', { total: 1, approval: fin('pending') }), null, 'still waiting');
  assert.equal(H.row('supplier_bill', 'b3', { total: 1 }), null, 'never needed approval');
  assert.equal(H.row('expense', 'e1', { amount: 9, approval: fin('approved'), _deleted: true }), null);
  const wo = H.row('write_off', 'w1', { status: 'rejected', amount: 50, customer: 'Kedai A', invoiceNo: 'INV-1', requestedBy: 'f', requestedByName: 'Fin',
    requestedAt: t(0), decidedBy: 'own', decidedByName: 'Owner', decidedAt: t(30), decisionNote: 'still paying' });
  assert.deepEqual([wo.outcome, wo.what, wo.note, wo.waitHours], ['rejected', 'Kedai A · invoice INV-1', 'still paying', 30]);
  // Discounts: the decision time is a Firestore Timestamp; the name comes from the staff list when not stored
  const disc = H.row('discount', 'o1', { discountStatus: 'approved', discount: 20, total: 400, customer: 'Kedai B', orderId: 'ORD-9', repId: 'rep', repName: 'Ravi',
    createdAt: t(0), discountReviewedBy: 'hos', discountReviewedAt: { seconds: Date.parse(t(2)) / 1000, nanoseconds: 0 } }, { hos: 'Siti' });
  assert.deepEqual([disc.what, disc.decidedByName, disc.waitHours], ['Kedai B · ORD-9 · order 400.00', 'Siti', 2]);
  // Stock: approved then posted is still approved; posted with no approver is not a decision
  assert.equal(H.row('stock', 's1', { status: 'posted', approvedBy: 'wm', approvedByName: 'Wan', estimatedValue: 80, createdAt: t(0), decidedAt: t(1) }).outcome, 'approved');
  assert.equal(H.row('stock', 's2', { status: 'posted', estimatedValue: 80 }), null);
  assert.equal(H.row('stock', 's3', { status: 'failed', approvedBy: 'wm', decidedAt: t(1) }).outcome, 'approved');
  // No times: the wait is unknown
  assert.equal(H.row('journal', 'j1', { total: 5, approval: { status: 'approved', decidedBy: 'x' } }).waitHours, null);
  assert.equal(H.row('journal', 'j1', { total: 5, approval: { status: 'approved', decidedBy: 'x' } }).decidedByName, 'Unknown');
});

test('build, filter, totals, per approver', () => {
  const rows = H.build({
    supplier_bill: [{ id: 'b1', data: { total: 1000, supplierName: 'ABC', approval: fin('approved') } },
      { id: 'b2', data: { total: 300, supplierName: 'XYZ', approval: fin('rejected', { decidedAt: t(49), note: 'duplicate' }) } }],
    expense: [{ id: 'e1', data: { amount: 40, payee: 'Petrol', approval: fin('approved', { decidedBy: 'dir', decidedByName: 'Dato', decidedAt: t(1) }) } }],
  });
  assert.deepEqual(rows.map((r) => r.id), ['b2', 'b1', 'e1'], 'newest decision first');
  assert.deepEqual(H.summary(rows), { count: 3, approved: 2, rejected: 1, amountApproved: 1040, amountRejected: 300, avgWait: 18.33, medianWait: 5, longestWait: 49 });
  assert.deepEqual(H.byApprover(rows).map((p) => [p.name, p.count, p.approved, p.rejected, p.avgWait]), [['Hafiz', 2, 1, 1, 27], ['Dato', 1, 1, 0, 1]]);
  assert.equal(H.filter(rows, { kind: 'expense' }).length, 1);
  assert.equal(H.filter(rows, { approver: 'hoa' }).length, 2);
  assert.equal(H.filter(rows, { outcome: 'rejected' })[0].id, 'b2');
  assert.equal(H.filter(rows, { q: 'duplic' })[0].id, 'b2', 'search finds the note');
  const day = rows[0].day;
  assert.equal(H.filter(rows, { from: day, to: day }).length, 1);
  assert.deepEqual(H.summary([]), { count: 0, approved: 0, rejected: 0, amountApproved: 0, amountRejected: 0, avgWait: null, medianWait: null, longestWait: null });
  assert.equal(H.waitText(0.25), '15 min');
  assert.equal(H.waitText(5.04), '5 h');
  assert.equal(H.waitText(60), '2.5 days');
  assert.equal(H.waitText(null), '—');
  const sheet = H.sheet(rows);
  assert.deepEqual(sheet[0], H.SHEET_HEADER);
  assert.deepEqual(sheet[1].slice(1, 6), ['Supplier bill', 'XYZ', 300, 'Turned down', 'Aina']);
  assert.equal(sheet[1][9], 49);
  assert.equal(sheet[1][10], 'duplicate');
});

test('wiring: page, menus, vendor copy, the discount approver\'s name', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/approval-history\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /approvalHistory: \(\) => window\.approvalHistoryPage\(\),/);
  assert.match(p, /data-page="approvalHistory" onclick="goPage\('approvalHistory'\)"/);
  assert.match(p, /\n  finance: \[[^\]]*'approvalRules', 'approvalHistory'/);
  assert.match(p, /\n  director: \['directorDash'[^\]]*'approvalRules', 'approvalHistory'/);
  for (const role of ['finance', 'head_of_accounts', 'accounts_assistant', 'director']) {
    assert.match(read('js/roles.js'), new RegExp(`\\n    ${role}: \\{ mode: '\\w+', pages: \\[[^\\]]*'approvalHistory'`), role);
  }
  assert.match(read('build.js'), /'functions\/approval-history\.js': 'vendor\/approval-history\.js'/);
  assert.match(p, /getDocs\(query\(collection\(_db, C\(k\.col\)\), where\(k\.where\[0\], k\.where\[1\], k\.where\[2\]\)\)\)/);
  assert.match(p, /typeof v === 'string' \? _xlSafe\(v\) : v/, 'no formulas in the export');
  assert.match(p, /discountReviewedByName: _user\?\.name \|\| _user\?\.email \|\| '',/);
  assert.match(read('firestore.rules'), /'discountReviewedBy', 'discountReviewedByName', 'discountReviewedAt'/);
});
