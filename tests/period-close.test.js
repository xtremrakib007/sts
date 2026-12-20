const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../functions/period-close.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('months: next, previous, labels and days', () => {
  assert.equal(P.nextMonth('2026-12'), '2027-01');
  assert.equal(P.prevMonth('2026-01'), '2025-12');
  assert.equal(P.addMonths('2026-11', -13), '2025-10');
  assert.equal(P.label('2026-11'), 'November 2026');
  assert.equal(P.daysIn('2028-02'), 29);
  assert.equal(P.daysOf('2026-11').length, 30);
  assert.equal(P.isMonth('2026-13'), false);
  assert.equal(P.monthOf('2026-11-30'), '2026-11');
});

test('closed: a date in or before the closed-through month', () => {
  assert.equal(P.isClosed('2026-11-30', '2026-11'), true);
  assert.equal(P.isClosed('2025-03-01', '2026-11'), true);
  assert.equal(P.isClosed('2026-12-01', '2026-11'), false);
  assert.equal(P.isClosed('2026-11-30', ''), false, 'nothing closed');
  assert.equal(P.isClosed('', '2026-11'), false, 'an unknown date is open');
  assert.equal(P.through({ through: '2026-11' }), '2026-11');
  assert.equal(P.through(null), '');
});

test('postings: into a closed month go to today, keeping the date they would have had', () => {
  assert.deepEqual(P.postingDate('2026-11-14', '2026-11', '2026-12-20'), { date: '2026-12-20', movedFrom: '2026-11-14' });
  assert.deepEqual(P.postingDate('2026-12-02', '2026-11', '2026-12-20'), { date: '2026-12-02', movedFrom: '' });
  assert.deepEqual(P.postingDate('', '2026-11', '2026-12-20'), { date: '2026-12-20', movedFrom: '' });
  assert.deepEqual(P.postingDate('2026-11-14', '', '2026-12-20'), { date: '2026-11-14', movedFrom: '' });
});

test('closing: only a month that has ended and is not closed yet', () => {
  assert.equal(P.closeProblem('2026-11', '', '2026-12-20'), '');
  assert.equal(P.closeProblem('2026-11', '2026-10', '2026-12-20'), '');
  assert.match(P.closeProblem('2026-12', '2026-11', '2026-12-20'), /hasn't ended/);
  assert.match(P.closeProblem('2026-10', '2026-11', '2026-12-20'), /already closed/);
  assert.match(P.closeProblem('', '', '2026-12-20'), /Choose/);
  // Closing several months at once is allowed: everything up to it closes
  assert.equal(P.closeProblem('2026-11', '2026-08', '2026-12-20'), '');
});

test('reopening: a closed month, with a reason; later months reopen too', () => {
  assert.equal(P.reopenProblem('2026-11', '2026-11', 'Supplier bill arrived late'), '');
  assert.equal(P.reopenProblem('2026-09', '2026-11', 'Wrong rent account in September'), '');
  assert.match(P.reopenProblem('2026-12', '2026-11', 'Long enough reason'), /isn't closed/);
  assert.match(P.reopenProblem('2026-11', '2026-11', 'late'), /at least 10/);
  assert.equal(P.afterReopen('2026-09'), '2026-08');
});

test('who: the Head of Accounts closes (Finance prepares); Director and Head of Accounts reopen', () => {
  assert.equal(P.mayClose({ role: 'finance' }), false, 'chain of command: Finance prepares, the Head of Accounts closes');
  assert.equal(P.mayClose({ role: 'head_of_accounts' }), true);
  assert.equal(P.mayClose({ role: 'accounts_assistant' }), false, 'an assistant enters, does not close');
  assert.equal(P.mayClose({ role: 'director' }), false);
  assert.equal(P.mayReopen({ role: 'director' }), true);
  assert.equal(P.mayReopen({ role: 'head_of_accounts' }), true);
  assert.equal(P.mayReopen({ role: 'finance' }), false);
  assert.equal(P.mayClose({ role: 'admin', erpAdmin: true }), true);
  assert.equal(P.mayReopen({ role: 'super_admin', erpAdmin: true }), true);
});

test('change: the state and its log entry agree', () => {
  const who = { uid: 'u1', name: 'Aisha', role: 'head_of_accounts' };
  const c = P.change('close', '2026-11', '2026-10', who, '', '2026-12-20T02:00:00.000Z', 'L1');
  assert.deepEqual(c.state, { through: '2026-11', prev: '2026-10', action: 'close', month: '2026-11', by: 'u1', byName: 'Aisha', byRole: 'head_of_accounts', at: '2026-12-20T02:00:00.000Z', logId: 'L1' });
  assert.deepEqual(c.log, { action: 'close', month: '2026-11', from: '2026-10', to: '2026-11', by: 'u1', byName: 'Aisha', byRole: 'head_of_accounts', at: '2026-12-20T02:00:00.000Z' });
  const r = P.change('reopen', '2026-11', '2026-11', { uid: 'd1', name: 'Dato', role: 'director' }, '  Late supplier bill  ', 'T', 'L2');
  assert.equal(r.state.through, '2026-10');
  assert.equal(r.state.prev, '2026-11');
  assert.equal(r.state.reason, 'Late supplier bill');
  assert.equal(r.log.to, '2026-10');
  assert.equal(r.log.reason, 'Late supplier bill');
});

test('checklist: what still waits in the months being closed, and days without a day close', () => {
  const pending = [
    { label: 'Expenses', date: '2026-11-03', page: 'expenses' },
    { label: 'Expenses', date: '2026-10-28', page: 'expenses' },
    { label: 'Expenses', date: '2026-12-02', page: 'expenses' }, // later month: not in scope
    { label: 'Supplier bills', date: '2026-09-10', page: 'purchaseBills' }, // already closed: not in scope
    { label: 'Journal entries', date: '', page: 'journal' }, // no date: not counted
  ];
  const days = P.daysOf('2026-11').filter((d) => d !== '2026-11-08' && d !== '2026-11-15');
  const c = P.checklist({ month: '2026-11', thru: '2026-09', pending, closedDays: days });
  assert.deepEqual(c.items.map((i) => [i.label, i.count, i.ok]), [
    ['Expenses still waiting', 2, false],
    ['Days of November 2026 without a day close', 2, false],
  ]);
  assert.equal(c.items[1].detail, '8, 15 — fine if there was no trading.');
  assert.equal(c.open, 2);
  const clear = P.checklist({ month: '2026-11', thru: '2026-10', pending: [], closedDays: P.daysOf('2026-11') });
  assert.deepEqual(clear.items.map((i) => i.ok), [true]);
  assert.equal(clear.open, 0);
});

test('messages for the page and the forms', () => {
  assert.equal(P.statusText('2026-11'), 'Books closed up to and including November 2026');
  assert.equal(P.statusText(''), 'No month is closed yet');
  assert.match(P.dateProblem('2026-11-30', '2026-11'), /closed up to November 2026\. Use a date in December 2026 or later/);
  assert.equal(P.dateProblem('2026-12-01', '2026-11'), '');
});

test('server: no posting lands in a closed month; manual entries into one are refused', () => {
  const src = read('functions/index.js');
  assert.match(src, /const PC = require\('\.\/period-close'\);/);
  assert.match(src, /const closed = PC\.through\(\(await tx\.get\(_PCSTATE\(\)\)\)\.data\(\)\);\n\s*const when = PC\.postingDate\(/);
  assert.match(src, /date: when\.date, \.\.\.\(when\.movedFrom \? \{ movedFrom: when\.movedFrom \} : \{\}\)/);
  assert.match(src, /const closedErr = PC\.dateProblem\(r\.date, PC\.through\(\(await tx\.get\(_PCSTATE\(\)\)\)\.data\(\)\)\);\n\s*if \(closedErr\) \{ tx\.update\(ref0, \{ status: 'refused', error: closedErr \}\); return; \}/);
});

test('rules: dated finance entries are refused in a closed month; state and log are checked together', () => {
  const r = read('firestore.rules');
  for (const col of ['purchase_invoices', 'supplier_payments', 'supplier_returns', 'journal_requests', 'expenses']) {
    const block = r.slice(r.indexOf(`match /stsb_${col}/`), r.indexOf('}', r.indexOf(`match /stsb_${col}/`) + 600) + 1);
    assert.match(block, /_booksOpen\(request\.resource\.data\.get\('date', null\)\)/, `${col}: create checks the date`);
  }
  assert.match(r, /_apEditOk\('supplier_bill', 'total'\) && _pcEditOk\(\)/);
  assert.match(r, /_apEditOk\('expense', 'amount'\) && _pcEditOk\(\)/);
  // The locked fields in the rules are PeriodClose.LOCKED_FIELDS
  const locked = r.match(/function _pcEditOk\(\) \{[\s\S]*?affectedKeys\(\)\.hasAny\((\[[^\]]+\])\)/)[1];
  assert.deepEqual(JSON.parse(locked.replace(/'/g, '"')), P.LOCKED_FIELDS);
  assert.match(r, /match \/stsb_period_close\/\{docId\}/);
  assert.match(r, /match \/stsb_period_close_log\/\{logId\} \{[\s\S]*?allow update, delete: if false;/);
  assert.match(r, /function _pcMayClose\(\) \{ return isStsbERPAdmin\(\) \|\| stsbActive\('head_of_accounts'\); \}/, 'chain of command: the Head of Accounts closes');
  assert.match(r, /function _pcMayReopen\(\) \{ return isStsbERPAdmin\(\) \|\| isStsbDirector\(\) \|\| stsbActive\('head_of_accounts'\); \}/);
});

test('ERP: the page, its place for finance and directors, and the form checks', () => {
  const html = read('public/portal/index.html');
  assert.match(html, /<script defer src="\/vendor\/period-close\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /data-page="monthClose"/);
  assert.match(html, /monthClose: \(\) => window\.monthClosePage\(\)/);
  assert.match(html, /monthClose:\s+\{title:'Month-end Close'/);
  const modes = html.slice(html.indexOf('const MODE_PAGES'), html.indexOf('const MODE_HOME'));
  assert.match(modes, /finance: \[[^\]]*'monthClose'/);
  assert.match(modes, /director: \[[^\]]*'monthClose'/);
  const roles = read('js/roles.js');
  for (const role of ['finance', 'head_of_accounts', 'director']) {
    assert.match(roles, new RegExp(`${role}: \\{ mode: '\\w+', pages: \\[[^\\]]*'monthClose'`), role);
  }
  assert.equal((html.match(/await _pcDateProblem\(/g) || []).length, 7, 'bills, supplier payments, payment runs, expenses, day close, journal, bank statement lines');
  assert.match(read('build.js'), /'functions\/period-close\.js': 'vendor\/period-close\.js'/);
});

test('approval history shows a reopened month', () => {
  const H = require('../functions/approval-history.js');
  const rows = H.build({ books_reopen: [{ id: 'L2', data: { action: 'reopen', month: '2026-11', to: '2026-10', by: 'd1', byName: 'Dato', at: '2026-12-20T03:00:00.000Z', reason: 'Late supplier bill' } },
    { id: 'L1', data: { action: 'close', month: '2026-11', to: '2026-11', by: 'u1', at: '2026-12-01T03:00:00.000Z' } }] }, {});
  assert.equal(rows.length, 1);
  assert.equal(rows[0].label, 'Books reopened');
  assert.equal(rows[0].note, 'Late supplier bill');
  assert.equal(rows[0].decidedByName, 'Dato');
});
