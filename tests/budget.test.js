const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../functions/budget.js');
const acc = require('../functions/accounting.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const nm = (a) => acc.nameOf(Number(a));

// Rent 3000 a month; utilities 500 (more in the hot months); transport 1000.
const BUD = { year: '2026', alertAt: 90, lines: {
  6100: B.sameEveryMonth(3000),
  6200: [500, 500, 500, 600, 600, 600, 500, 500, 500, 500, 500, 500],
  6300: B.sameEveryMonth(1000),
} };

test('budgetable: expense and cost-of-sales accounts only', () => {
  assert.equal(B.budgetable(6100, acc.CHART), true);
  assert.equal(B.budgetable(5100, acc.CHART), true);
  assert.equal(B.budgetable(5000, acc.CHART), true);
  assert.equal(B.budgetable(4000, acc.CHART), false, 'sales');
  assert.equal(B.budgetable(1000, acc.CHART), false, 'cash');
  assert.equal(B.budgetable(6123, acc.CHART), true, 'a custom expense account');
  assert.equal(B.budgetable('x', acc.CHART), false);
});

test('budget for a month, and spending from the month totals (cents, debit − credit)', () => {
  assert.equal(B.budgetFor(BUD, 6200, '2026-05'), 600);
  assert.equal(B.budgetFor(BUD, 6200, '2026-11'), 500);
  assert.equal(B.budgetFor(BUD, 6900, '2026-11'), 0, 'no budget');
  assert.equal(B.budgetFor(null, 6100, '2026-11'), 0);
  assert.equal(B.actualFrom({ 6100: 300050 }, 6100), 3000.5);
  assert.equal(B.actualFrom({}, 6100), 0);
});

test('compare: per account, the share used, the level, and what was spent with no budget', () => {
  const net = { 6100: 300000, 6200: 46000, 6300: 125000, 6900: 20000, 4000: -900000, 1000: 50000 };
  const R = B.compare(BUD, '2026-11', net, nm, { chart: acc.CHART, today: '2026-11-15' });
  assert.deepEqual(R.rows.map((r) => [r.account, r.budget, r.actual, r.left, r.pct, r.level]), [
    [6900, 0, 200, -200, null, 'none'], // spent with no budget: listed first
    [6300, 1000, 1250, -250, 125, 'over'],
    [6100, 3000, 3000, 0, 100, 'over'],
    [6200, 500, 460, 40, 92, 'near'],
  ]);
  assert.deepEqual(R.total, { budget: 4500, actual: 4710, left: -210, pct: 104.7, level: 'over' });
  assert.equal(R.unbudgeted, 200);
  assert.equal(R.elapsed, 0.5);
  assert.equal(R.rows.find((r) => r.account === 6200).ahead, true, '92% used, half the month gone');
  assert.equal(R.rows[0].name, 'Other expenses');
});

test('compare: pace is 1 once the month has ended, null before it starts; nothing set → nothing listed', () => {
  assert.equal(B.compare(BUD, '2026-10', {}, nm, { today: '2026-11-15' }).elapsed, 1);
  assert.equal(B.compare(BUD, '2026-12', {}, nm, { today: '2026-11-15' }).elapsed, null);
  const E = B.compare(null, '2026-11', {}, nm, {});
  assert.deepEqual(E.rows, []);
  assert.deepEqual(E.total, { budget: 0, actual: 0, left: 0, pct: null, level: 'ok' });
});

test('year view: per month, and the year to date', () => {
  const months = { '2026-01': { 6100: 300000, 6200: 40000 }, '2026-02': { 6100: 300000, 6200: 70000 }, '2026-03': { 6100: 300000, 6400: 10000 } };
  const Y = B.yearView(BUD, '2026', months, nm, '2026-02', { chart: acc.CHART });
  assert.deepEqual(Y.months, ['2026-01', '2026-02']);
  const rent = Y.rows.find((r) => r.account === 6100);
  assert.deepEqual([rent.budget, rent.actual, rent.left], [6000, 6000, 0]);
  const util = Y.rows.find((r) => r.account === 6200);
  assert.deepEqual(util.cells.map((c) => [c.budget, c.actual]), [[500, 400], [500, 700]]);
  assert.equal(Y.rows.find((r) => r.account === 6400), undefined, 'March is after upTo');
  assert.deepEqual(Y.total, { budget: 9000, actual: 7100, left: 1900, pct: 78.9, level: 'ok' });
});

test('clean: what was typed becomes 12 amounts per account', () => {
  assert.deepEqual(B.clean({ 6100: ['3000', '3000.456', '', null, 0, 0, 0, 0, 0, 0, 0, 0], 6200: Array(12).fill('') }, acc.CHART),
    { lines: { 6100: [3000, 3000.46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, error: '' });
  assert.match(B.clean({ 4000: B.sameEveryMonth(10) }, acc.CHART).error, /can't have a budget/);
  assert.match(B.clean({ 6100: [-5] }, acc.CHART).error, /0 or more/);
  assert.match(B.clean({ 6100: ['abc'] }, acc.CHART).error, /0 or more/);
});

test('alerts: once at the alert level, once over 100 %, never twice', () => {
  const net = { 6100: 280000, 6200: 30000, 6300: 105000 };
  const R = B.compare(BUD, '2026-11', net, nm, { chart: acc.CHART });
  const due = B.alertsDue(R, '2026-11', B.alertAtOf(BUD), []);
  assert.deepEqual(due.map((a) => [a.key, a.kind]), [['2026-11_6300_over', 'over'], ['2026-11_6100_near', 'near']]);
  assert.deepEqual(B.alertsDue(R, '2026-11', 90, ['2026-11_6300_over', '2026-11_6100_near']), []);
  assert.deepEqual(B.alertsDue(R, '2026-11', 95, []).map((a) => a.key), ['2026-11_6300_over'], '93% is under a 95% level');
  assert.equal(B.alertAtOf({ alertAt: 75 }), 75);
  assert.equal(B.alertAtOf({ alertAt: 10 }), 90, 'out of range: the default');
  assert.equal(B.alertAtOf(null), 90);
  const money = (n) => `RM ${n.toFixed(2)}`;
  assert.deepEqual(B.alertMessage(due[0], '2026-11', money), { title: '🔴 Over budget: Transport & fuel', body: '2026-11: spent RM 1050.00 of a RM 1000.00 budget (RM 50.00 over).',
    data: { type: 'budget_alert', page: 'budgets', month: '2026-11', account: '6300' } });
  assert.equal(B.alertMessage(due[1], '2026-11', money).title, '🟠 93% of budget used: Rent');
});

test('recipients: Finance, the Head of Accounts, the Directors and the owner — active only', () => {
  const staff = [{ uid: 'f', role: 'finance' }, { uid: 'h', role: 'head_of_accounts' }, { uid: 'd', role: 'director' }, { uid: 'o', role: 'admin', isOwner: true },
    { uid: 'aa', role: 'accounts_assistant' }, { uid: 'hs', role: 'head_of_sales' }, { uid: 'x', role: 'director', status: 'inactive' }];
  assert.deepEqual(B.recipients(staff), ['f', 'h', 'd', 'o']);
});

test('server: alerts every 3 hours, each claimed once before it is sent', () => {
  const src = read('functions/index.js');
  assert.match(src, /exports\.budgetAlerts = functions\.pubsub\.schedule\('every 3 hours'\)/);
  assert.match(src, /db\(\)\.doc\(`\$\{erp\.erpCol\('budget_alerts'\)\}\/\$\{a\.key\}`\)\.create\(/);
  assert.match(src, /if \(!fresh \|\| !uids\.length\) continue;/);
  assert.match(src, /if \(b\.whatsapp === true\) await _aaWhatsApp\(/);
});

test('rules: Finance and the Head of Accounts set budgets; the alerts are the server\'s', () => {
  const r = read('firestore.rules');
  const block = r.slice(r.indexOf('match /stsb_budgets/{year}'), r.indexOf('match /stsb_budget_alerts/'));
  assert.match(block, /allow read: if isStsbFinanceAdmin\(\) \|\| isStsbDirector\(\);/);
  assert.match(block, /allow create, update: if \(isStsbERPAdmin\(\) \|\| stsbActive\('finance'\) \|\| stsbActive\('head_of_accounts'\)\)/);
  assert.match(block, /allow delete: if false;/);
  assert.match(r, /match \/stsb_budget_alerts\/\{alertId\} \{\s*allow read: if isStsbFinanceAdmin\(\) \|\| isStsbDirector\(\);\s*allow write: if false;/);
});

test('ERP: the page, for the finance roles and the Director, and the dashboard card', () => {
  const html = read('public/portal/index.html');
  assert.match(html, /<script defer src="\/vendor\/budget\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /data-page="budgets"/);
  assert.match(html, /budgets: \(\) => window\.budgetsPage\(\)/);
  const modes = html.slice(html.indexOf('const MODE_PAGES'), html.indexOf('const MODE_HOME'));
  assert.match(modes, /finance: \[[^\]]*'budgets'/);
  assert.match(modes, /director: \[[^\]]*'budgets'/);
  const roles = read('js/roles.js');
  for (const role of ['finance', 'head_of_accounts', 'accounts_assistant', 'director']) {
    assert.match(roles, new RegExp(`${role}: \\{ mode: '\\w+', pages: \\[[^\\]]*'budgets'`), role);
  }
  assert.match(html, /\$\{bvCard\}\n\s*\$\{card\(`📥 Waiting for approval/);
  assert.match(read('build.js'), /'functions\/budget\.js': 'vendor\/budget\.js'/);
});
