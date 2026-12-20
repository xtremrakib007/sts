const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CR = require('../functions/credit-review.js');
const AM = require('../functions/approval-matrix.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const TODAY = '2026-12-20';
let n = 0;
const inv = (outletId, date, total, x = {}) => ({ id: 'i' + (++n), v: { outletId, date, dueDate: date, total, status: 'unpaid', balance: total, ...x } });
const paid = (outletId, date, total, paidAt) => inv(outletId, date, total, { status: 'paid', balance: 0, paidAt });
const outlet = (id, x = {}) => ({ id, name: 'Kedai ' + id, paymentType: 'credit', creditLimit: 5000, creditTerm: '30', assignedRepId: 'rep-' + id, zoneId: 'z1', ...x });

// G: a good payer near its limit at month-ends (bills dated late in the month, paid early next month)
const G = ['2026-06-25', '2026-07-25', '2026-08-25', '2026-09-25', '2026-10-25', '2026-11-25'].map((d) => paid('G', d, 4800, d.slice(0, 8) + '28').v)
  .map((v, i) => ({ id: 'g' + i, v: { ...v, paidAt: (['2026-07-03', '2026-08-03', '2026-09-03', '2026-10-03', '2026-11-03', '2026-12-03'])[i] } }));

test('monthEnds and usage: owed at each of the last 6 month-ends', () => {
  assert.deepEqual(CR.monthEnds(TODAY, 3), ['2026-11-30', '2026-10-31', '2026-09-30']);
  const u = CR.usage(G, TODAY).G;
  assert.equal(u.owedAt.filter((x) => x >= 4800).length, 6);
  assert.equal(u.monthly, 4800);
});

test('suggest: raise, lower, cash and nothing', () => {
  const invoices = [...G,
    inv('C', '2026-08-01', 3000), // 141 days past due
    inv('L', '2026-10-01', 1000), // 80 days past due -> lower
    paid('N', '2026-11-01', 500, '2026-11-05'), // small, on time, far from the limit -> nothing
  ];
  const habits = [{ outletId: 'G', usual: 2, recent: 3, level: 'ok', lateNow: 0, overdue: 0 }, { outletId: 'C', usual: 10, recent: 141, level: 'slipping', lateNow: 141, overdue: 3000 },
    { outletId: 'L', usual: 5, recent: 30, level: 'watch', lateNow: 80, overdue: 1000 }, { outletId: 'N', usual: 0, recent: 4, level: 'ok', lateNow: 0, overdue: 0 }];
  const promises = [{ outletId: 'B', status: 'broken', brokenOn: '2026-12-01' }, { outletId: 'B', status: 'broken', brokenOn: '2026-11-15' }, { outletId: 'G', status: 'kept' }];
  const outlets = [outlet('G'), outlet('C'), outlet('L', { creditLimit: 3000 }), outlet('N'), outlet('B', { creditLimit: 2000, creditTerm: '30' }), outlet('X', { paymentType: 'cash' })];
  const S = CR.suggest({ outlets, invoices, habits, promises, today: TODAY });
  const by = Object.fromEntries(S.map((s) => [s.outletId, s]));
  assert.deepEqual(S.map((s) => s.action), ['cash', 'lower', 'lower', 'raise']);
  assert.deepEqual(by.C.to, { paymentType: 'cash', creditLimit: 0, creditTerm: '', creditCustomDays: 0 });
  assert.match(by.C.reasons[0], /141 days past due/);
  assert.equal(by.L.to.creditLimit, 2300, '25 % less, to the nearest 100');
  assert.equal(by.L.to.creditTerm, '30', 'term kept without broken promises');
  assert.deepEqual([by.B.to.creditLimit, by.B.to.creditTerm], [1500, '14'], 'broken promises: lower and a shorter term');
  assert.match(by.B.reasons.join(' '), /2 broken payment promises/);
  assert.equal(by.G.to.creditLimit, 6500, '25 % more, rounded up (6,250 → 6,500: steps of 500 from RM 5,000)');
  assert.match(by.G.reasons[0], /90% of the limit at 6 of the last 6/);
  assert.equal(by.N, undefined);
  assert.equal(by.X, undefined, 'cash outlets are not reviewed');
  // a broken promise stops a raise
  const S2 = CR.suggest({ outlets: [outlet('G')], invoices: G, habits, promises: [{ outletId: 'G', status: 'broken', brokenOn: '2026-12-10' }], today: TODAY });
  assert.deepEqual(S2, []);
  // settings change the size
  assert.equal(CR.suggest({ outlets: [outlet('G')], invoices: G, habits, promises: [], today: TODAY, settings: { raisePct: 50 } })[0].to.creditLimit, 7500);
});

test('terms, rounding and settings', () => {
  assert.equal(CR.shorterTerm({ creditTerm: '60' }), '45');
  assert.equal(CR.shorterTerm({ creditTerm: '7' }), 'bill_to_bill');
  assert.equal(CR.shorterTerm({ creditTerm: 'custom', creditCustomDays: 21 }), '14');
  assert.equal(CR.shorterTerm({ creditTerm: 'bill_to_bill' }), null);
  assert.equal(CR.roundLimit(6250, true), 6500, 'from RM 5,000 in steps of 500');
  assert.equal(CR.roundLimit(2250), 2300);
  assert.deepEqual(CR.settings(), CR.DEFAULTS);
  assert.equal(CR.settings({ raisePct: 500 }).raisePct, 25);
  assert.match(CR.settingsError({ raisePct: 25, lowerPct: 95, cashDays: 90 }), /Lower/);
  assert.equal(CR.settingsError({ raisePct: 25, lowerPct: 25, cashDays: 90 }), '');
});

test('changes: text, increase, errors and the record', () => {
  const from = { paymentType: 'credit', creditLimit: 5000, creditTerm: '30', creditCustomDays: 0 };
  const m = (x) => Number(x).toFixed(2);
  assert.equal(CR.changeText(from, { ...from, creditLimit: 6300 }, m), 'limit 5000.00 → 6300.00');
  assert.equal(CR.changeText(from, { ...from, creditLimit: 4000, creditTerm: '14' }, m), 'limit 5000.00 → 4000.00 · term 30 days → 14 days');
  assert.equal(CR.changeText(from, { paymentType: 'cash' }, m), 'credit (limit 5000.00) → cash only');
  assert.equal(CR.increase(from, { ...from, creditLimit: 6300 }), 1300);
  assert.equal(CR.increase(from, { ...from, creditLimit: 4000 }), 0);
  assert.equal(CR.increase(from, { paymentType: 'cash', creditLimit: 0 }), 0);
  assert.match(CR.changeError(from, { ...from }), /Nothing would change/);
  assert.match(CR.changeError(from, { ...from, creditLimit: 0 }), /limit/);
  assert.match(CR.changeError(from, { ...from, creditLimit: 6000, creditTerm: '90' }), /term/);
  assert.equal(CR.changeError(from, { ...from, creditLimit: 6000 }), '');
  const s = { outletId: 'G', outletName: 'Kedai G', zoneId: 'z1', repId: 'rep', action: 'raise', from, to: { ...from, creditLimit: 6300 }, reasons: ['a', 'b'] };
  const d = CR.changeDoc(s, { ...from, creditLimit: 6300 }, { uid: 'fin', name: 'Fin' }, 'now', { status: 'pending', requestedBy: 'fin' }, '');
  assert.deepEqual([d.action, d.suggested, d.increase, d.status, d.approval.status], ['raise', true, 1300, 'submitted', 'pending']);
  assert.deepEqual(Object.keys(d).sort(), ['action', 'approval', 'createdAt', 'createdBy', 'createdByName', 'from', 'increase', 'note', 'outletId', 'outletName', 'reasons', 'repId', 'status', 'suggested', 'to', 'zoneId'].sort());
  const d2 = CR.changeDoc(s, { ...from, creditLimit: 5800 }, { uid: 'fin', name: 'Fin' }, 'now', null, 'met the owner');
  assert.deepEqual([d2.action, d2.suggested, d2.increase, 'approval' in d2], ['custom', false, 800, false]);
  assert.equal(CR.readyToApply(d2), true);
  assert.equal(CR.readyToApply(d), false, 'waits for approval');
  assert.equal(CR.readyToApply({ ...d, approval: { status: 'approved' } }), true);
  assert.equal(CR.readyToApply({ ...d2, appliedAt: 'x' }), false);
  const p = CR.outletPatch({ ...d2, id: 'c1' }, 'now', 'fin');
  assert.deepEqual([p.creditLimit, p.creditStatus, p.creditChangeId, p.updatedBy], [5800, 'approved', 'c1', 'fin']);
  assert.equal(CR.outletPatch({ ...d2, to: { paymentType: 'cash', creditLimit: 0, creditTerm: '', creditCustomDays: 0 } }, 'now', 'fin').creditStatus, 'none');
  assert.match(CR.repMessage(d2, m).body, /limit 5000.00 → 5800.00/);
});

test('summary: credit given vs used', () => {
  const S = CR.summary([outlet('A', { creditLimit: 1000 }), outlet('B', { creditLimit: 3000 }), outlet('X', { paymentType: 'cash' })],
    [inv('A', '2026-12-01', 500), inv('B', '2026-12-01', 1500), inv('X', '2026-12-01', 900), paid('A', '2026-11-01', 400, '2026-11-02')], [{ action: 'raise' }, { action: 'cash' }]);
  assert.deepEqual([S.outlets, S.given, S.used, S.pct, S.suggestions, S.raise, S.cash, S.lower], [2, 4000, 2000, 50, 2, 1, 1, 0]);
});

test('Approval Rules: credit limit changes, on the increase, no approval unless set', () => {
  assert.ok(AM.KINDS.credit_limit);
  assert.ok(AM.isFinanceKind('credit_limit'));
  const me = { uid: 'f', role: 'finance' };
  assert.equal(AM.needsApproval({}, 'credit_limit', 5000, me), false, 'nothing set: no approval');
  const cfg = { credit_limit: { limits: { finance: 2000, head_of_accounts: 2000, director: -1 } } };
  assert.equal(AM.needsApproval(cfg, 'credit_limit', 1500, me), false);
  assert.equal(AM.needsApproval(cfg, 'credit_limit', 2500, me), true);
  assert.equal(AM.pending(me, 't', 'credit_limit').atRole, 'head_of_accounts', 'Finance\'s raise starts with the Head of Accounts');
  assert.equal(AM.finalises(cfg, 'credit_limit', { amount: 2500, atRole: 'head_of_accounts' }, { uid: 'h', role: 'head_of_accounts' }), false, 'then the Director');
  assert.equal(AM.needsApproval(cfg, 'credit_limit', 0, { uid: 'a', role: 'accounts_assistant' }), true, 'an Accounts Assistant always waits');
});

test('wiring: server, rules, approvals, portal', () => {
  const idx = read('functions/index.js');
  for (const f of ['creditChangeApply', 'creditReviewMonthly', 'creditReviewRequest', 'approvalAlertCreditLimit']) assert.match(idx, new RegExp(`exports\\.${f} = `));
  assert.match(idx, /credit limit changed since this was asked/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_credit_changes\/\{changeId\} \{[\s\S]*?_apCreateOk\('credit_limit', request\.resource\.data\.increase\)[\s\S]*?allow delete: if false;/);
  assert.match(rules, /from\.creditLimit == get\(\/databases\/\$\(database\)\/documents\/outlets\//);
  assert.match(rules, /_apFinanceKind\(kind\) \{ return kind in \[[^\]]*'credit_limit'[^\]]*\]/);
  assert.match(rules, /configId in \['latePayers', 'promises', 'creditReview'\]/);
  assert.ok(require('../js/approvals.js').SOURCES.find((s) => s.key === 'creditChange' && s.matrix === 'credit_limit'));
  assert.ok(require('../functions/approval-alerts.js').KINDS.credit_limit);
  assert.ok(require('../functions/approval-history.js').KINDS.credit_limit);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/credit-review\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /creditReview: \(\) => window\.creditReviewPage\(\)/);
  assert.match(portal, /data-page="creditReview"/);
  assert.match(portal, /\$\{crCard\}\n\s*\$\{cfoCard\}/);
  assert.match(portal, /\['bill', 'expense', 'payRun', 'creditChange'\]\.includes\(key\)/);
  assert.match(read('build.js'), /'functions\/credit-review\.js': 'vendor\/credit-review\.js'/);
  const roles = read('js/roles.js');
  assert.equal((roles.match(/'receivables', 'creditReview'/g) || []).length, 3, 'Finance, the Head of Accounts and the Director (not the Accounts Assistant)');
});
