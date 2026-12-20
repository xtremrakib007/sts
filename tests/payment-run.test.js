const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PR = require('../functions/payment-run.js');
const CF = require('../functions/cash-forecast.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const PAY = '2026-12-21';
const bill = (id, v) => ({ id, v: { billNo: id.toUpperCase(), supplierId: v.sup || 's1', supplierName: v.name || 'Dairy Co', status: 'unpaid', date: '2026-11-01', ...v } });
const BILLS = [
  bill('b1', { total: 5000, balance: 5000, dueDate: '2026-12-01' }), // 20 d late
  bill('b2', { total: 3000, balance: 1200, dueDate: '2026-12-10', sup: 's2', name: 'Frozen Sdn Bhd' }), // part paid, late
  bill('b3', { total: 2000, balance: 2000, dueDate: '2026-12-26' }), // due within the week
  bill('b4', { total: 9000, balance: 9000, dueDate: '2027-01-30', sup: 's3', name: 'Packaging Ltd' }), // later
  bill('b5', { total: 700, balance: 700, dueDate: '2026-12-24', approval: { status: 'pending' } }), // not approved
  bill('b6', { total: 800, balance: 800, dueDate: '2026-12-02', status: 'void' }),
  bill('b7', { total: 400, balance: 0, dueDate: '2026-12-02', status: 'paid' }),
];

test('candidates: open approved bills, overdue first, then due by the date, then later', () => {
  const C = PR.candidates(BILLS, { payDate: PAY, upTo: '2026-12-28' });
  assert.deepEqual(C.map((c) => c.billId), ['b1', 'b2', 'b3', 'b4']);
  assert.deepEqual([C[0].overdue, C[0].daysLate, C[0].dueNow], [true, 20, true]);
  assert.equal(C[1].balance, 1200, 'what is still owed');
  assert.deepEqual([C[2].overdue, C[2].dueNow], [false, true]);
  assert.equal(C[3].dueNow, false);
  const busy = PR.candidates(BILLS, { payDate: PAY, busy: new Set(['b1']) });
  assert.equal(busy.find((c) => c.billId === 'b1').busy, true, 'already in a run that waits');
  assert.equal(PR.candidates(BILLS, { payDate: PAY }).find((c) => c.billId === 'b3').dueNow, true, 'default: due within 7 days');
});

test('suggest: due bills in order while they fit the room; held suppliers and busy bills left out', () => {
  const C = PR.candidates(BILLS, { payDate: PAY, upTo: '2026-12-28' });
  assert.deepEqual(PR.suggest(C, { room: null }), { picked: ['b1', 'b2', 'b3'], total: 8200, left: null, notFitting: 0 }, 'no forecast: every due bill');
  const s = PR.suggest(C, { room: 4000 });
  assert.deepEqual(s.picked, ['b2', 'b3'], 'b1 (5,000) does not fit; the smaller ones do');
  assert.deepEqual([s.total, s.left, s.notFitting], [3200, 800, 1]);
  assert.deepEqual(PR.suggest(C, { room: 1e6, held: new Set(['s2']) }).picked, ['b1', 'b3']);
  const busy = PR.candidates(BILLS, { payDate: PAY, upTo: '2026-12-28', busy: new Set(['b3']) });
  assert.deepEqual(PR.suggest(busy, { room: 1e6 }).picked, ['b1', 'b2']);
});

test('room: the lowest week from the pay date on, minus the minimum (paying now lowers every later week)', () => {
  const F = { plan: { minBalance: 10000 }, weeks: [
    { to: '2026-12-20', close: 5000 }, { to: '2026-12-27', close: 40000 }, { to: '2027-01-03', close: 25000 }, { to: '2027-01-10', close: 60000 }] };
  assert.equal(PR.room(F, '2026-12-21'), 15000, 'week 1 (before the pay date) does not count');
  assert.equal(PR.lowest(F, '2026-12-21'), 25000);
  assert.equal(PR.room(F, '2026-12-18'), 0, 'already under the minimum');
  assert.equal(PR.room(null, PAY), null);
  // With a real forecast built without the open bills
  const G = CF.build({ today: '2026-12-16', opening: { bank: 50000 }, invoices: [], bills: [], expenses: [], monthsNet: {}, plan: { minBalance: 20000, items: [{ id: 'x', label: 'Tax', dir: 'out', amount: 12000, date: '2027-01-20' }] } });
  assert.equal(PR.room(G, PAY), 18000);
});

test('lines, checks and the run document', () => {
  const C = PR.candidates(BILLS, { payDate: PAY, upTo: '2026-12-28' });
  const lines = PR.linesFrom(C, { b1: 5000, b2: 600, nope: 1 });
  assert.deepEqual(lines.map((l) => [l.billNo, l.amount]), [['B1', 5000], ['B2', 600]], 'unknown bills are dropped; by supplier name');
  const bal = Object.fromEntries(C.map((c) => [c.billId, c.balance]));
  const run = { payDate: PAY, method: 'transfer', lines };
  assert.equal(PR.runError(run, bal, '2026-12-20'), '');
  assert.match(PR.runError({ ...run, lines: [] }, bal), /at least one/);
  assert.match(PR.runError({ ...run, payDate: '2026-12-01' }, bal, '2026-12-20'), /past/);
  assert.match(PR.runError({ ...run, method: 'crypto' }, bal), /how it is paid/);
  assert.match(PR.runError({ ...run, lines: [{ ...lines[1], amount: 1300 }] }, bal), /more than it still owes/);
  assert.match(PR.runError({ ...run, lines: [lines[0], lines[0]] }, bal), /twice/);
  assert.match(PR.runError({ ...run, lines: Array.from({ length: 101 }, (_, i) => ({ ...lines[0], billId: 'x' + i, amount: 1 })) }), /At most 100/);
  assert.match(PR.runNo(new Date(2026, 11, 21, 9, 5)), /^PR-261221-0905$/);
  const D = PR.runDoc({ no: 'PR-1', payDate: PAY, method: 'transfer', note: 'Week 52', lines }, { uid: 'u1', name: 'Farah' }, 'now', null);
  assert.deepEqual([D.total, D.count, D.suppliers, D.status, D.approval], [5600, 2, 2, 'submitted', null]);
  assert.equal(PR.readyToPost(D), true, 'no approval needed: posted at once');
  assert.equal(PR.readyToPost({ ...D, approval: { status: 'pending' } }), false);
  assert.equal(PR.readyToPost({ ...D, approval: { status: 'approved' } }), true);
  assert.equal(PR.readyToPost({ ...D, approval: { status: 'approved' }, postedAt: 'x' }), false, 'once only');
  assert.equal(PR.readyToPost({ ...D, status: 'cancelled' }), false);
});

test('posting: never more than a bill still owes now; paid or voided bills are skipped', () => {
  const run = { no: 'PR-261221-0900', payDate: PAY, method: 'transfer', createdBy: 'u1', createdByName: 'Farah',
    approval: { status: 'approved', requestedBy: 'u1', decidedBy: 'd1', decidedByName: 'Dee', decidedAt: 't' },
    lines: [{ billId: 'b1', billNo: 'B1', amount: 5000 }, { billId: 'b2', billNo: 'B2', amount: 1200 }, { billId: 'b6', billNo: 'B6', amount: 800 }, { billId: 'b7', billNo: 'B7', amount: 400 }, { billId: 'gone', billNo: 'X', amount: 5 }] };
  const now = Object.fromEntries(BILLS.map(({ id, v }) => [id, v]));
  now.b1 = { ...now.b1, balance: 3000 }; // part paid since
  const P = PR.postPlan(run, now);
  assert.deepEqual(P.payments.map((p) => [p.billId, p.amount, p.cut]), [['b1', 3000, true], ['b2', 1200, false]]);
  assert.deepEqual(P.skipped.map((s) => s.why), ['bill voided', 'already paid', 'bill not found']);
  assert.equal(P.paidTotal, 4200);
  const doc = PR.paymentDoc(run, P.payments[0], 'run1', 'now');
  assert.deepEqual(doc.allocations, [{ billId: 'b1', amount: 3000 }]);
  assert.deepEqual([doc.date, doc.ref, doc.payRunId, doc.unapplied, doc.method], [PAY, 'PR-261221-0900', 'run1', 0, 'transfer']);
  assert.equal(doc.approval, undefined, 'the run is the decision: the payment posts at once and is not listed twice');
  assert.equal(doc.runApproval.decidedByName, 'Dee');
  // The books post it straight away
  const AC = require('../functions/accounting.js');
  const j = AC.postingsFor('supplier_payment', doc);
  assert.deepEqual(j.lines.map((l) => [l.account, l.debit || 0, l.credit || 0]), [[2000, 3000, 0], [1010, 0, 3000]], 'suppliers owed down, bank down');
});

test('bank file and payment advices per supplier', () => {
  const run = { no: 'PR-261221-0900', payDate: PAY, method: 'transfer' };
  const lines = [{ billId: 'b1', billNo: 'B1', supplierId: 's1', supplierName: 'Dairy Co', due: '2026-12-01', amount: 5000 },
    { billId: 'b3', billNo: 'B3', supplierId: 's1', supplierName: 'Dairy Co', due: '2026-12-26', amount: 2000 },
    { billId: 'b2', billNo: 'B2', supplierId: 's2', supplierName: 'Frozen', due: '2026-12-10', amount: 1200 }];
  const G = PR.bySupplier(lines, { s1: { name: 'Dairy Co Sdn Bhd', bank: 'Maybank', accNo: '5123', email: 'a@x' }, s2: { name: '=Frozen' } });
  assert.deepEqual(G.map((g) => [g.name, g.amount, g.bills.length]), [['=Frozen', 1200, 1], ['Dairy Co Sdn Bhd', 7000, 2]]);
  const f = PR.bankFile(run, G);
  assert.deepEqual(f.rows[1], ['Dairy Co Sdn Bhd', 'Maybank', '5123', '7000.00', PAY, 'PR-261221-0900', 'a@x', 'B1 B3']);
  assert.equal(f.rows[0][0], "'=Frozen", 'no spreadsheet formulas');
  assert.deepEqual(f.missing, ['=Frozen']);
  const html = PR.adviceHtml(run, G, { name: 'Sairah <Trading>' });
  assert.match(html, /PAYMENT ADVICE/);
  assert.equal((html.match(/<section/g) || []).length, 2, 'one page per supplier');
  assert.match(html, /Sairah &lt;Trading&gt;/);
  assert.match(html, /7000\.00/);
});

test('wired up: page, roles, inbox, alerts, history, rules, server trigger, docs', () => {
  assert.match(read('build.js'), /'functions\/payment-run\.js': 'vendor\/payment-run\.js'/);
  const html = read('public/portal/index.html');
  assert.match(html, /<script defer src="\/vendor\/payment-run\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /data-page="paymentRun"/);
  assert.match(html, /paymentRun: \(\) => window\.paymentRunPage\(\)/);
  assert.match(html, /\['bill', 'expense', 'payRun'(?:, '\w+')*\]\.includes\(key\)/, 'a run turned down is void');
  const modes = html.match(/const MODE_PAGES = \{[\s\S]*?\n\};/)[0];
  for (const m of ['finance', 'director']) assert.match(modes.match(new RegExp(`${m}: \\[[^\\]]*\\]`))[0], /'paymentRun'/, m);
  const roles = read('js/roles.js');
  for (const r of ['finance', 'head_of_accounts', 'accounts_assistant', 'director']) assert.match(roles.match(new RegExp(`\\b${r}: \\{ mode: [^\\n]*`))[0], /'paymentRun'/, r);
  const A = require('../js/approvals.js');
  const src = A.SOURCES.find((s) => s.key === 'payRun');
  assert.deepEqual([src.col, src.matrix, src.inbox, src.page], ['pay_runs', 'supplier_payment', true, 'paymentRun']);
  assert.equal(A.toItem('payRun', 'r1', { no: 'PR-1', total: 99, count: 2, approval: { requestedBy: 'u' } }).amount, 99);
  const AA = require('../functions/approval-alerts.js');
  assert.equal(AA.KINDS.pay_run.matrix, 'supplier_payment');
  const H = require('../functions/approval-history.js');
  assert.equal(H.KINDS.pay_run.col, 'pay_runs');
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.payRunPost = functions\.firestore\.document\(`\$\{erp\.erpCol\('pay_runs'\)\}\/\{id\}`\)\.onWrite/);
  assert.match(fn, /exports\.approvalAlertPayRun = _aaTrigger\('pay_run'\)/);
  const rules = read('firestore.rules');
  const blk = rules.match(/match \/stsb_pay_runs\/\{runId\} \{[\s\S]*?\n    \}/)[0];
  assert.match(blk, /_apCreateOk\('supplier_payment'/);
  assert.match(blk, /_apDecision\('supplier_payment'/);
  assert.match(blk, /_booksOpen\(/);
  assert.match(blk, /allow delete: if false/);
  assert.match(read('docs/OPERATIONS.md'), /Supplier payment run/);
});
