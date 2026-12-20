const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../functions/approval-delays.js');
const H = require('../functions/approval-history.js');
const AM = require('../functions/approval-matrix.js');
const DD = require('../functions/director-dash.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const base = Date.parse('2026-12-01T00:00:00Z');
const t = (h) => new Date(base + h * 3600e3).toISOString();

// A supplier bill: asked at 0, Finance passed up at 2, the Head of Accounts
// left it (waited too long) at 30, the Director's stand-in approved at 34.
const bill = H.row('supplier_bill', 'b1', { total: 9000, supplierName: 'ABC', approval: {
  status: 'approved', requestedBy: 'aa', requestedByName: 'Aina', requestedAt: t(0), atRole: 'director',
  decidedBy: 'ali', decidedByName: 'Ali for Siti', decidedAt: t(34),
  steps: [{ role: 'finance', by: 'fin', name: 'Farah', at: t(2) }, { role: 'head_of_accounts', by: 'system', name: 'Waited too long', at: t(30), auto: 'waited' }],
} });
// An expense Farah decided herself in an hour.
const exp = H.row('expense', 'e1', { amount: 50, payee: 'Shell', approval: {
  status: 'rejected', requestedBy: 'aa', requestedAt: t(10), atRole: 'finance', decidedBy: 'fin', decidedByName: 'Farah', decidedAt: t(11), steps: [] } });
// An order discount: nobody in the RM role, the Head of Sales approved.
const disc = H.row('discount', 'o1', { discount: 30, customer: 'Kedai A', discountStatus: 'approved', repId: 'rep', createdAt: t(0), discountAtRole: 'head_of_sales',
  discountReviewedBy: 'hos', discountReviewedByName: 'Hana', discountReviewedAt: t(6), discountSteps: [{ role: 'sub_admin', by: 'system', name: 'Nobody holds this role', at: t(0), auto: 'nobody' }] });
// Last month: a leave a line manager decided in 4 h.
const leave = H.row('leave', 'l1', { status: 'approved', uid: 'rep', staffName: 'Rafi', days: 2, createdAt: new Date(base - 10 * 864e5).toISOString(), atRole: 'manager',
  decidedBy: 'rm', decidedByName: 'Rosli', decidedAt: new Date(base - 10 * 864e5 + 4 * 3600e3).toISOString() });

test('history rows carry each step with its time and the step decided at', () => {
  assert.equal(bill.finalRole, 'director');
  assert.equal(bill.steps.length, 2);
  assert.deepEqual(bill.steps[1], { role: 'head_of_accounts', by: 'system', name: 'Waited too long', at: t(30), auto: 'waited' });
  assert.equal(exp.finalRole, 'finance');
  assert.equal(disc.finalRole, 'head_of_sales');
  assert.equal(leave.finalRole, 'manager');
});

test('every chain kind of the rules has its chain', () => {
  for (const [k, v] of Object.entries(AM.KINDS)) assert.equal(D.CHAIN_OF[k], v.chain, k);
  assert.equal(D.CHAIN_OF.pay_run, undefined, 'not a chain kind');
  assert.deepEqual(D.stages({ kind: 'pay_run', askedMs: 1, decidedMs: 2 }), []);
});

test('stages: each step timed; passed up, on its own, decided, by a stand-in', () => {
  const s = D.stages(bill);
  assert.deepEqual(s.map((x) => [x.role, x.how, x.hours]), [['finance', 'passed', 2], ['head_of_accounts', 'auto', 28], ['director', 'decided', 4]]);
  assert.equal(s[1].auto, 'waited');
  assert.equal(s[1].by, '', 'nobody acted');
  assert.equal(s[2].acting, true);
  assert.equal(s[2].name, 'Ali', 'the stand-in is the person');
  assert.equal(s[2].outcome, 'approved');
  const d = D.stages(disc);
  assert.equal(d[0].auto, 'nobody');
  assert.equal(d[0].hours, 0);
  assert.equal(d[1].hours, 6);
});

test('analyse: per step, per person, per chain against the period before', () => {
  const P = D.months('2026-12-20');
  const R = D.analyse([bill, exp, disc, leave], P);
  assert.equal(R.requests, 3, 'the leave was last month');
  assert.equal(R.avgHours, Math.round(((34 + 1 + 6) / 3) * 10) / 10);
  assert.equal(R.auto, 2);
  assert.equal(R.nobody, 1);
  assert.equal(R.waited, 1);
  assert.equal(R.acting, 1);
  const hoa = R.byRole.find((g) => g.role === 'head_of_accounts');
  assert.deepEqual([hoa.count, hoa.auto, hoa.decided, hoa.avgHours, hoa.overDay], [1, 1, 0, 28, 1]);
  const fin = R.byRole.find((g) => g.chain === 'finance' && g.role === 'finance');
  assert.deepEqual([fin.count, fin.passed, fin.decided, fin.avgHours, fin.longestHours], [2, 1, 1, 1.5, 2]);
  assert.equal(R.slowest.role, 'head_of_sales', 'slowest step someone acted at (the Head of Accounts only let it pass)');
  const farah = R.byPerson.find((p) => p.uid === 'fin');
  assert.deepEqual([farah.count, farah.passed, farah.decided, farah.avgHours], [2, 1, 1, 1.5]);
  assert.deepEqual(farah.roles, ['Finance']);
  assert.ok(!R.byPerson.some((p) => p.uid === 'system'), 'no person for steps passed up on their own');
  assert.equal(R.byPerson.find((p) => p.uid === 'ali').acting, 1);
  const hr = R.byChain.find((c) => c.chain === 'hr');
  assert.deepEqual([hr.count, hr.prevCount, hr.prevAvgHours, hr.change], [0, 1, 4, null]);
  const finance = R.byChain.find((c) => c.chain === 'finance');
  assert.deepEqual([finance.count, finance.avgHours, finance.longestHours], [2, 17.5, 34]);
  // Last month: only the leave.
  const L = D.analyse([bill, exp, disc, leave], { fromMs: P.prevFromMs, toMs: P.prevToMs });
  assert.equal(L.requests, 1);
  assert.equal(L.byRole[0].label, 'Line manager');
});

test('waiting now: per step, the oldest since it reached the step', () => {
  const now = base + 50 * 3600e3;
  const W = D.waitingNow([
    { key: 'bill', label: 'Supplier bill', title: 'ABC', amount: 100, atMs: base, atRole: 'head_of_accounts', steps: [{ role: 'finance', at: t(40) }] },
    { key: 'expense', label: 'Expense', title: 'Shell', amount: 20, atMs: base + 20 * 3600e3, atRole: 'finance', steps: [] },
    { key: 'expense', label: 'Expense', title: 'Petronas', amount: 5, atMs: base + 45 * 3600e3, atRole: 'finance', steps: [] },
    { key: 'payment', label: 'Payment', title: 'x', amount: 1, atMs: base + 49 * 3600e3, atRole: '' },
  ], now);
  assert.deepEqual(W.map((g) => [g.role, g.count, g.oldestHours]), [['finance', 2, 30], ['head_of_accounts', 1, 10], ['', 1, 1]]);
  assert.equal(W[0].overDay, 1);
  assert.equal(W[0].amount, 25);
  assert.equal(W[0].oldest.title, 'Shell');
  assert.equal(W[1].oldest.passedUp, 1);
  assert.equal(W[1].label, 'Head of Accounts');
});

test('the Monday line: waiting, the oldest step, the average', () => {
  const now = base + 80 * 3600e3;
  const L = D.digestLine([{ atRole: 'head_of_accounts', sentAt: t(8) }, { atRole: 'finance', sentAt: t(70) }],
    [{ firstAt: t(0), sentAt: t(5), decidedAt: t(6) }, { sentAt: t(10), decidedAt: t(18) }], now);
  assert.equal(L.text, '2 waiting for approval, oldest 3 days at Head of Accounts · approvals took 7 h on average');
  assert.equal(L.overDay, 1);
  assert.equal(D.digestLine([], [], now).text, 'nothing waiting for approval');
  const w = DD.weekly({ invoices: [], collections: [] }, '2026-12-21');
  assert.match(DD.digest(w, { cash: 0, bank: 0 }, L, 0).body, /2 waiting for approval, oldest 3 days at Head of Accounts/);
  assert.match(DD.digest(w, { cash: 0, bank: 0 }, { count: 3, overDay: 1 }, 0).body, /3 waiting for approval \(1 over a day\)/, 'the older shape still works');
});

test('months, text and the export', () => {
  const M = D.months('2026-01-15');
  assert.equal(new Date(M.fromMs).getMonth(), 0);
  assert.equal(new Date(M.prevFromMs).getFullYear(), 2025);
  assert.equal(new Date(M.prevFromMs).getMonth(), 11);
  assert.equal(M.prevToMs, M.fromMs - 1);
  assert.equal(D.hoursText(0.5), '30 min');
  assert.equal(D.hoursText(7), '7 h');
  assert.equal(D.hoursText(72), '3 days');
  assert.equal(D.hoursText(null), '—');
  const S = D.sheets(D.analyse([bill, exp], D.months('2026-12-20')));
  assert.deepEqual(S.steps[0], D.SHEET_HEADER);
  assert.deepEqual(S.people[0], D.PEOPLE_HEADER);
  assert.ok(S.steps.slice(1).some((r) => r[1] === 'Head of Accounts' && r[5] === 1));
});

test('wiring: page, menus, vendor copy, dashboard card, Monday summary', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/approval-delays\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /approvalDelays: \(\) => window\.approvalDelaysPage\(\),/);
  assert.match(p, /data-page="approvalDelays" onclick="goPage\('approvalDelays'\)"/);
  for (const mode of ['finance', 'accounts', 'director']) assert.match(p, new RegExp(`\\n  ${mode}: \\[[^\\]]*'approvalHistory', 'approvalDelays'`), mode);
  for (const role of ['finance', 'head_of_accounts', 'director']) {
    assert.match(read('js/roles.js'), new RegExp(`\\n    ${role}: \\{ mode: '\\w+', pages: \\[[^\\]]*'approvalDelays'`), role);
  }
  assert.match(read('build.js'), /'functions\/approval-delays\.js': 'vendor\/approval-delays\.js'/);
  assert.match(p, /async function _ahLoadRows\(\)/, 'one reader shared with Approval History');
  assert.match(p, /\$\{adCard\}/);
  assert.match(p, /'approvalDelays'\);\n    \}\)\(\);/);
  const fn = read('functions/index.js');
  assert.match(fn, /const ADL = require\('\.\/approval-delays'\);/);
  assert.match(fn, /const wait = ADL\.digestLine\(/);
  assert.match(fn, /firstAt: when it first waited/);
  assert.match(fn, /tx\.set\(ref, \{ kind, id: String\(id\), status: 'waiting', sentAt: nowIso, lastSentAt: nowIso, reminders: 0, firstAt,/);
});
