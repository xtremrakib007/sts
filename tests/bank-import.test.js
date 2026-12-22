const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../functions/bank-import.js');
const P = require('../functions/period-close.js');
const acc = require('../functions/accounting.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('dates: day first as Malaysian banks print them, ISO, month names, Excel', () => {
  assert.equal(B.parseDate('31/12/2026'), '2026-12-31');
  assert.equal(B.parseDate('05-01-26'), '2026-01-05');
  assert.equal(B.parseDate('5.1.2026'), '2026-01-05');
  assert.equal(B.parseDate('2026-12-31'), '2026-12-31');
  assert.equal(B.parseDate('03 Dec 2026'), '2026-12-03');
  assert.equal(B.parseDate('03-DEC-26'), '2026-12-03');
  assert.equal(B.parseDate('3 Ogos 2026'), '2026-08-03', 'Malay month');
  assert.equal(B.parseDate('31122026'), '2026-12-31');
  assert.equal(B.parseDate(new Date(Date.UTC(2026, 11, 3))), '2026-12-03', 'read from Excel: midnight UTC');
  assert.equal(B.parseDate(46359), '2026-12-03', 'an Excel day number');
  assert.equal(B.parseDate('31/02/2026'), '', 'no such day');
  assert.equal(B.parseDate('Total'), '');
  assert.equal(B.parseDate(''), '');
});

test('amounts: commas, RM, brackets, minus, DR / CR', () => {
  assert.equal(B.parseAmount('1,234.56'), 1234.56);
  assert.equal(B.parseAmount('RM 1,234.50'), 1234.5);
  assert.equal(B.parseAmount('(250.00)'), -250);
  assert.equal(B.parseAmount('-80'), -80);
  assert.equal(B.parseAmount('80.00-'), -80, 'trailing minus');
  assert.equal(B.parseAmount('1,000.00 DR'), -1000);
  assert.equal(B.parseAmount('1,000.00CR'), 1000);
  assert.equal(B.parseAmount(12.345), 12.35);
  assert.ok(Number.isNaN(B.parseAmount('')));
  assert.ok(Number.isNaN(B.parseAmount('-')));
  assert.ok(Number.isNaN(B.parseAmount('abc')));
});

const MAYBANK = [
  ['Account Number', '5141 2345 6789'], ['Statement Period', '01/12/2026 - 31/12/2026'], [],
  ['Entry Date', 'Transaction Description', 'Transaction Amount', 'Statement Balance'],
  ['01/12/2026', 'BEGINNING BALANCE', '', '10,000.00'],
  ['02/12/2026', 'IBG CREDIT ABC TRADING INV-1001', '1,500.00', '11,500.00'],
  ['03/12/2026', 'SERVICE CHARGE', '2.00-', '11,498.00'],
  ['03/12/2026', 'CHQ 004512', '800.00-', '10,698.00'],
  ['', 'ENDING BALANCE', '', '10,698.00'],
];
const CIMB = [
  ['Date', 'Description', 'Description 2', 'Cheque / Ref No', 'Withdrawal', 'Deposit', 'Balance'],
  ['04-12-2026', 'DUITNOW TRF', 'KEDAI RAHMAN', 'DN88123', '', '320.00', '11,018.00'],
  ['05-12-2026', 'INTEREST', '', '', '', '1.25', '11,019.25'],
  ['05-12-2026', 'JOMPAY TNB', '', '', '450.00', '', '10,569.25'],
];

test('reading a statement: finds the header, skips opening and closing rows, signs the amounts', () => {
  const p = B.parse(MAYBANK);
  assert.equal(p.ok, true);
  assert.equal(p.headerRow, 4);
  assert.deepEqual(p.lines.map((l) => [l.date, l.amount]), [['2026-12-02', 1500], ['2026-12-03', -2], ['2026-12-03', -800]]);
  assert.equal(p.from, '2026-12-02');
  assert.equal(p.to, '2026-12-03');
  assert.equal(p.moneyIn, 1500);
  assert.equal(p.moneyOut, 802);
  assert.equal(p.closingBalance, 10698);
  assert.deepEqual(p.skipped.map((s) => s.why), ['opening balance', 'total or balance line']);

  const c = B.parse(CIMB);
  assert.deepEqual(c.lines.map((l) => l.amount), [320, 1.25, -450]);
  assert.equal(c.lines[0].desc, 'DUITNOW TRF · KEDAI RAHMAN');
  assert.equal(c.lines[0].ref, 'DN88123');
  assert.equal(c.closingBalance, 10569.25);

  // One amount column with a DR / CR column
  const s = B.parse([['Txn Date', 'Particulars', 'Amount', 'DR/CR'], ['2026-12-06', 'Cash deposit', '900.00', 'CR'], ['2026-12-06', 'ATM', '100.00', 'DR']]);
  assert.deepEqual(s.lines.map((l) => l.amount), [900, -100]);

  assert.equal(B.parse([['Name', 'Phone'], ['a', 'b']]).ok, false);
  assert.match(B.parse([['Name', 'Phone']]).error, /header/);
});

test('newest-first statements: the closing balance is the latest line\'s', () => {
  const p = B.parse([['Date', 'Description', 'Debit', 'Credit', 'Balance'],
    ['05/12/2026', 'B', '50.00', '', '950.00'], ['05/12/2026', 'A', '', '100.00', '1,000.00'], ['04/12/2026', 'X', '', '900.00', '900.00']]);
  assert.equal(p.closingBalance, 950);
  assert.equal(p.to, '2026-12-05');
});

test('line keys: the same line uploaded twice gets the same key; two equal lines on a day stay two', () => {
  const a = B.parse(MAYBANK).lines.map((l) => l.key);
  const b = B.parse(MAYBANK.slice()).lines.map((l) => l.key);
  assert.deepEqual(a, b);
  assert.equal(new Set(a).size, a.length);
  const twice = B.parse([['Date', 'Description', 'Amount'], ['01/12/2026', 'FEE', '-1.00'], ['01/12/2026', 'FEE', '-1.00']]).lines;
  assert.equal(twice.length, 2);
  assert.notEqual(twice[0].key, twice[1].key);
  assert.match(twice[0].key, /^20261201_[a-z0-9]+$/);
  for (const k of [...a, ...twice.map((l) => l.key)]) assert.ok(!k.includes('/') && k.length < 40, 'a usable document id');
});

const book = (id, date, amount, ref = '', memo = '') => ({ id, date, ref, memo, debit: amount > 0 ? amount : 0, credit: amount < 0 ? -amount : 0 });

test('matching: reference first, then the only pair, then suggestions; a book line is used once', () => {
  const lines = B.parse(MAYBANK).lines.concat(B.parse(CIMB).lines);
  const books = [
    book('e1', '2026-12-01', 1500, 'INV-1001', 'Payment ABC Trading'),
    book('e2', '2026-12-02', -800, 'PV-9', 'Cheque 004512 to supplier'),
    book('e3', '2026-12-04', 320, 'COL-7', 'Kedai Rahman'),
    book('e4', '2026-12-04', -450, 'EXP-1', 'Electricity'),
    book('e5', '2026-12-05', -450, 'EXP-2', 'Electricity (second meter)'),
    book('e6', '2026-11-20', -300, 'PV-5', 'Cheque 004400'), // not yet cleared
  ];
  const m = B.match(lines, books);
  const pair = (x) => [x.line.desc.split(' ·')[0], x.entries.map((e) => e.id).join('+')];
  assert.deepEqual(m.sure.map(pair), [
    ['IBG CREDIT ABC TRADING INV-1001', 'e1'],
    ['CHQ 004512', 'e2'],
    ['DUITNOW TRF', 'e3'],
  ]);
  assert.match(m.sure[0].why, /reference/);
  assert.match(m.sure[2].why, /same amount/);
  assert.deepEqual(m.likely.map(pair), [['JOMPAY TNB', 'e5']], 'two of 450: the closest date is only suggested');
  assert.deepEqual(m.lines.map((l) => l.desc), ['SERVICE CHARGE', 'INTEREST']);
  assert.deepEqual(m.books.map((b) => b.id).sort(), ['e4', 'e6']);
});

test('matching: dates too far apart are not matched; one deposit for several receipts is suggested', () => {
  const far = B.match([{ key: 'k', date: '2026-12-20', amount: 100, desc: 'X' }], [book('e', '2026-12-01', 100)]);
  assert.equal(far.sure.length + far.likely.length, 0);
  assert.equal(B.sameAmount(far.lines[0], far.books).length, 1, 'but offered when matching by hand');
  const dep = B.match([{ key: 'd', date: '2026-12-10', amount: 1000, desc: 'CASH DEPOSIT' }],
    [book('a', '2026-12-09', 250), book('b', '2026-12-09', 400), book('c', '2026-12-10', 350), book('x', '2026-12-10', 999), book('o', '2026-12-10', -50)]);
  assert.equal(dep.sure.length, 0, 'never ticked without a look');
  assert.deepEqual(dep.likely[0].entries.map((e) => e.id).sort(), ['a', 'b', 'c']);
  assert.match(dep.likely[0].why, /3 entries/);
});

test('posting a line: bank charges and interest are recognised; the entry names the line and then matches it', () => {
  const [ib, sc] = B.parse(MAYBANK).lines;
  const it = B.parse(CIMB).lines[1];
  assert.equal(B.guess(sc).account, 6500);
  assert.equal(B.guess(it).account, 4900);
  assert.equal(B.guess(ib), null);
  assert.equal(B.guess({ desc: 'INTEREST', ref: '', amount: -5 }), null, 'interest going out is not income');
  const e = B.entryFor(sc, 6500);
  assert.deepEqual(e.lines, [{ account: 6500, debit: 2, credit: 0 }, { account: 1010, debit: 0, credit: 2 }]);
  assert.ok(acc.balanced(e.lines));
  assert.equal(e.total, 2);
  assert.equal(e.date, sc.date);
  assert.ok(e.ref.startsWith('BANK-') && e.ref.length <= 60);
  const ei = B.entryFor(it, 4900);
  assert.deepEqual(ei.lines, [{ account: 1010, debit: 1.25, credit: 0 }, { account: 4900, debit: 0, credit: 1.25 }]);
  // Posted and waiting: it matches only its own entry.
  const posted = { ...sc, status: 'posted' };
  const before = B.match([posted], [book('other', sc.date, -2)]);
  assert.equal(before.sure.length + before.likely.length, 0);
  assert.deepEqual(before.lines.map((l) => l.key), [sc.key]);
  const after = B.match([posted], [book('other', sc.date, -2), { ...book('mine', sc.date, -2), ref: e.ref }]);
  assert.deepEqual(after.sure.map((p) => p.entries[0].id), ['mine']);
  assert.equal(B.postable(6500), true);
  assert.equal(B.postable(1010), false, 'not the bank itself');
  assert.equal(B.postable('abc'), false);
});

test('reconciliation sum: book balance − not yet on the statement = statement balance', () => {
  const r = B.reconcile(10398, [book('e6', '2026-11-20', -300)], 10698);
  assert.deepEqual(r, { inTransit: -300, expected: 10698, diff: 0, ok: true });
  assert.equal(B.reconcile(100, [], 90).diff, 10);
  assert.equal(B.reconcile(100, [], NaN).ok, false);
});

test('stored records', () => {
  const p = B.parse(MAYBANK);
  const s = B.statementDoc(p, 'dec.xlsx', { uid: 'u1', name: 'Aina', at: '2026-12-20T02:00:00.000Z' });
  assert.deepEqual(Object.keys(s).sort(), ['closingBalance', 'fileName', 'from', 'importedAt', 'importedBy', 'importedByName', 'lineCount', 'moneyIn', 'moneyOut', 'to']);
  assert.equal(s.lineCount, 3);
  const l = B.lineDoc(p.lines[0], 'st1');
  assert.deepEqual(Object.keys(l).sort(), ['amount', 'balance', 'date', 'desc', 'ref', 'statementId', 'status']);
  assert.equal(l.status, 'open');
  assert.equal(B.lineDoc({ ...p.lines[0], balance: NaN }, 'st1').balance, null);
});

test('Month-end Close: the statement up to the month end, and every line dealt with', () => {
  const days = P.daysOf('2026-11');
  const base = { month: '2026-11', thru: '2026-10', pending: [], closedDays: days };
  assert.equal(P.checklist(base).items.length, 1, 'no bank information: as before');
  const none = P.checklist({ ...base, bank: { open: [], statementTo: '' } });
  assert.deepEqual(none.items.slice(1).map((i) => [i.label, i.ok]), [['No bank statement imported yet', false], ['Every bank statement line is matched', true]]);
  const part = P.checklist({ ...base, bank: { open: [{ date: '2026-11-03', status: 'open' }, { date: '2026-12-01', status: 'open' }], statementTo: '2026-11-20' } });
  assert.deepEqual(part.items.slice(1).map((i) => [i.label, i.count, i.ok]), [
    ['Bank statement imported only up to 2026-11-20', 1, false],
    ['Bank statement lines not matched', 1, false],
  ]);
  const done = P.checklist({ ...base, bank: { open: [], statementTo: '2026-12-05' } });
  assert.equal(done.open, 0);
});

test('rules: Finance imports and matches; the bank\'s amounts never change; nothing is deleted', () => {
  const r = read('firestore.rules');
  const st = r.slice(r.indexOf('match /stsb_bank_statements/{stmtId}'), r.indexOf('match /stsb_bank_lines/{lineId}'));
  assert.match(st, /allow create: if isStsbFinanceAdmin\(\)/);
  assert.match(st, /importedBy == request\.auth\.uid/);
  assert.match(st, /allow update, delete: if false;/);
  const ln = r.slice(r.indexOf('match /stsb_bank_lines/{lineId}'), r.indexOf('match /stsb_bank_recon/{entryId}'));
  assert.match(ln, /status == 'open'/);
  assert.match(ln, /hasOnly\(\['status', 'entryIds', 'how', 'journalRequestId', 'note', 'matchedBy', 'matchedByName', 'matchedAt', 'paymentId', 'outletId'\]\)/);
  assert.match(ln, /exists\(\/databases\/\$\(database\)\/documents\/stsb_bank_statements\//);
  assert.match(ln, /allow delete: if false;/);
});

test('portal: import on the Bank tab, matching panel, module loaded, close checklist reads the lines', () => {
  const h = read('public/portal/index.html');
  assert.match(h, /<script defer src="\/vendor\/bank-import\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'functions\/bank-import\.js': 'vendor\/bank-import\.js'/);
  assert.match(h, /onchange="cbImportStatement\(this\)"/);
  assert.match(h, /\$\{_cbMatchPanel\(\)\}/);
  for (const f of ['cbImportGo', 'cbAcceptSure', 'cbAccept', 'cbPick', 'cbPostLine', 'cbSetAside']) assert.match(h, new RegExp(`window\\.${f} = `), f);
  // Posting goes through the Approval Rules and the closed-month check like any journal entry.
  const post = h.slice(h.indexOf('window.cbPostLine'), h.indexOf('window.cbSetAside'));
  assert.match(post, /_pcDateProblem\(line\.date\)/);
  assert.match(post, /_apNeeds\('journal', e\.total\)/);
  assert.match(h, /P\.checklist\(\{ month: sel, thru, pending, closedDays: dcs\.docs\.map\(d => d\.id\), bank \}\)/);
  // Unticking by hand puts the statement line back.
  const un = h.slice(h.indexOf('window.cbReconcile'), h.indexOf('// ── Bank statement import'));
  assert.match(un, /where\('entryIds', 'array-contains', entryId\)/);
});
