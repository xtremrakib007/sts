// Driver cash handover (js/cash-handover.js): the cash a driver holds, the
// handover check, the cashier's count, the summary, and how the app,
// server, rules and ERP use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const H = require('../js/cash-handover.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the server uses the same rules file', () => {
  assert.equal(read('functions/cash-handover.js'), read('js/cash-handover.js'));
});

const cols = [
  { id: 'c1', createdBy: 'd1', date: '2026-12-15', mode: 'Cash', amount: 120.5, outletId: 'o1', orderId: 'ORD-1', source: 'delivery' },
  { id: 'c2', createdBy: 'd1', date: '2026-12-15', mode: 'cash', amount: 80, outletId: 'o2' },
  { id: 'c3', createdBy: 'd1', date: '2026-12-15', mode: 'Cheque', amount: 500, outletId: 'o3' },
  { id: 'c4', createdBy: 'd2', date: '2026-12-15', mode: 'Cash', amount: 60, outletId: 'o4' },
  { id: 'c5', createdBy: 'd1', date: '2026-12-14', mode: 'Cash', amount: 70, outletId: 'o5' },
  { id: 'c6', createdBy: 'd1', date: '2026-12-15', mode: 'Cash', amount: 30, outletId: 'o6', status: 'rejected' },
];

test('the cash a driver holds: their cash that day, not yet handed over', () => {
  const c = H.cashFor(cols, 'd1', '2026-12-15');
  assert.deepEqual(c.lines.map((l) => l.id), ['c1', 'c2']);
  assert.equal(c.total, 200.5);
  const after = H.cashFor(cols, 'd1', '2026-12-15', H.handedIds([{ lines: [{ id: 'c1' }] }]));
  assert.deepEqual(after.lines.map((l) => l.id), ['c2']);
  assert.equal(after.total, 80);
});

test('the handover check', () => {
  const lines = H.cashFor(cols, 'd1', '2026-12-15').lines;
  const base = { date: '2026-12-15', lines, expenses: [{ kind: 'fuel', amount: '20.50' }, { kind: 'toll', amount: '' }], declared: '180' };
  const ok = H.validate(base).rec;
  assert.equal(ok.collected, 200.5);
  assert.deepEqual(ok.expenses, [{ kind: 'fuel', amount: 20.5, note: '' }], 'blank lines dropped');
  assert.equal(ok.expected, 180);
  assert.equal(ok.declared, 180);
  assert.equal(H.validate({ ...base, declared: '' }).error, 'Enter the cash you are handing over');
  assert.equal(H.validate({ ...base, declared: '170' }).error, 'The amount is different from what you should hold — say why');
  assert.equal(H.validate({ ...base, declared: '170', note: 'gave change' }).rec.declared, 170);
  assert.equal(H.validate({ ...base, expenses: [{ kind: 'other', amount: 5 }] }).error, 'Say what the other expense was');
  assert.equal(H.validate({ ...base, expenses: [{ kind: 'fuel', amount: 5000 }] }).error, 'An expense over 1000 needs the office');
  assert.equal(H.validate({ ...base, expenses: [{ kind: 'repair', amount: 300 }] }).error, 'Expenses are more than the cash collected');
  assert.equal(H.validate({ ...base, lines: [], expenses: [], declared: 0 }).error, 'No cash to hand over today');
  assert.equal(H.validate({ ...base, date: 'x' }).error, 'No date');
});

test('the cashier\'s count', () => {
  assert.deepEqual(H.confirm(180, 180), { diff: 0, status: 'ok' });
  assert.deepEqual(H.confirm(180, 170), { diff: -10, status: 'short' });
  assert.deepEqual(H.confirm(180, 180.5), { diff: 0.5, status: 'over' });
  assert.equal(H.expectedOf({ expected: 180, server: { expected: 150 } }), 150, 'the server\'s figure wins');
  assert.equal(H.expectedOf({ expected: 180 }), 180);
});

test('summary and the shortage alert', () => {
  const S = H.summary([
    { by: 'd1', byName: 'Ali', status: 'submitted', declared: 100 },
    { by: 'd1', byName: 'Ali', status: 'short', received: 90, diff: -10 },
    { by: 'd2', byName: 'Abu', status: 'resolved', received: 50, diff: -5 },
    { by: 'd2', byName: 'Abu', status: 'over', received: 61, diff: 1 },
  ]);
  assert.equal(S.waiting, 1);
  assert.equal(S.waitingAmount, 100);
  assert.equal(S.openShort, 1);
  assert.equal(S.openShortAmount, 10);
  assert.equal(S.received, 201);
  assert.deepEqual(S.people.map((p) => [p.name, p.short, p.open]), [['Ali', 10, 10], ['Abu', 5, 0]]);
  const t = H.alertText({ byName: 'Ali', date: '2026-12-15', expected: 180, received: 170, diff: -10 });
  assert.equal(t.title, '💵 Cash short: Ali');
  assert.equal(t.body, '2026-12-15 · expected 180.00, received 170.00 (short 10.00)');
});

test('wired into the app, server, rules and ERP', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('src="js/cash-handover.js"') > 0 && html.indexOf('src="js/cash-handover.js"') < html.indexOf('src="js/cash-handover-ui.js"'));
  assert.match(html, /<div id="cashBar"><\/div>/);
  assert.match(read('js/deliveries.js'), /cashHandoverBar\(\)/);
  const build = read('build.js');
  assert.match(build, /'js\/cash-handover\.js': 'vendor\/cash-handover\.js'/);
  assert.match(build, /\|cash-handover\|cash-handover-ui\|/);
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.cashHandoverCreated = functions\.firestore\.document\('cashHandovers\/\{id\}'\)\.onCreate/);
  assert.match(fn, /exports\.cashHandoverUpdated = functions\.firestore\.document\('cashHandovers\/\{id\}'\)\.onUpdate/);
  assert.match(read('firestore.rules'), /match \/cashHandovers\/\{id\}/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/cash-handover\.js"><\/script>/);
  assert.match(portal, /cashier: \['collections', 'cashHandover'/);
  assert.match(portal, /cashHandover: \(\) => window\.cashHandover\(\)/);
});
