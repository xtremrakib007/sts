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
  assert.match(portal, /<script defer src="\/vendor\/cash-handover\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /cashier: \['myJobs', (?:'approvals', )?'collections', 'cashHandover'/);
  assert.match(portal, /cashHandover: \(\) => window\.cashHandover\(\)/);
});

test('counting notes and coins', () => {
  const c = H.countCash({ '100': 2, '50': '1', '1': 3, '0.5': 3, '0.05': 1, '10': '' });
  assert.equal(c.total, 254.55);
  assert.equal(c.notes, 253);
  assert.equal(c.coins, 1.55);
  assert.equal(c.pieces, 10);
  assert.deepEqual(c.list, [{ v: 100, c: 2 }, { v: 50, c: 1 }, { v: 1, c: 3 }, { v: 0.5, c: 3 }, { v: 0.05, c: 1 }]);
  assert.deepEqual(H.countCash(c.list).total, 254.55, 'reads its own saved list');
  assert.match(H.countCash({ '20': 1.5 }).error, /whole number/);
  assert.match(H.countCash({ '20': -1 }).error, /whole number/);
  assert.match(H.countCash({ '1': H.MAX_PIECES + 1 }).error, /Too many/);
  assert.equal(H.countCash({}).total, 0);
  assert.equal(H.denomLabel(100), 'RM 100');
  assert.equal(H.denomLabel(0.2), '20 sen');
  assert.deepEqual(H.DENOMS, [100, 50, 20, 10, 5, 1, 0.5, 0.2, 0.1, 0.05]);
});

const at = (d, hh = '10') => new Date(`${d}T${hh}:00:00`).toISOString();
const orders = [
  { id: 'ORD-1', status: 'Delivered', deliveredAt: at('2026-12-15'), total: 200, paymentAmount: 120.5, paymentMethod: 'cash', outletId: 'o1' },
  { id: 'ORD-2', status: 'Delivered', partial: true, deliveredAt: at('2026-12-15'), total: 900, deliveredTotal: 600, paymentAmount: 500, paymentMethod: 'cheque' },
  { id: 'ORD-3', status: 'Delivered', deliveredAt: at('2026-12-15'), total: 300, paymentAmount: 0, paymentMethod: 'pending' },
  { id: 'ORD-4', status: 'Failed', failedAt: at('2026-12-15'), total: 50 },
  { id: 'ORD-5', status: 'In Transit', deliveryDate: '2026-12-15', outletId: 'o9' },
  { id: 'ORD-6', status: 'Assigned', deliveryDate: '2026-12-16' },
  { id: 'ORD-7', status: 'Delivered', deliveredAt: at('2026-12-14'), total: 999 },
];
const dayCols = cols.concat([
  { id: 'c7', createdBy: 'd1', date: '2026-12-15', mode: 'Online Transfer', amount: 45, outletId: 'o7' },
]).map((c) => (c.id === 'c3' ? { ...c, paymentRef: 'CHQ-77', chequeBank: 'Maybank' } : c));

test('the driver\'s day: deliveries, money by method, credit and open deliveries', () => {
  const r = H.dayReport({ orders, collections: dayCols, who: 'd1', date: '2026-12-15' });
  assert.deepEqual({ ...r.deliveries, open: r.deliveries.open.map((o) => o.id) },
    { done: 4, full: 2, partial: 1, failed: 1, open: ['ORD-5'], value: 1100 });
  assert.deepEqual(r.pay.cash, { n: 2, amount: 200.5 });
  assert.deepEqual(r.pay.cheque, { n: 1, amount: 500 });
  assert.deepEqual(r.pay.online, { n: 1, amount: 45 });
  // ORD-1 79.50 unpaid, ORD-2 100, ORD-3 300.
  assert.deepEqual(r.pay.credit, { n: 3, amount: 479.5 });
  assert.deepEqual(r.cheques, [{ no: 'CHQ-77', bank: 'Maybank', date: '', amount: 500, outletId: 'o3' }]);
  assert.deepEqual(r.cash, { deliveries: 120.5, other: 80, total: 200.5 });
  const rec = H.reportRec(r);
  assert.equal(rec.deliveries.open, 1);
  assert.deepEqual(rec.pay.credit, { n: 3, amount: 479.5 });
});

test('the handover with a count, the day and open deliveries', () => {
  const lines = H.cashFor(cols, 'd1', '2026-12-15').lines;
  const report = H.dayReport({ orders: orders.filter((o) => o.id !== 'ORD-5'), collections: dayCols, who: 'd1', date: '2026-12-15' });
  const base = { date: '2026-12-15', lines, expenses: [], declared: '200.5', report };
  const ok = H.validate({ ...base, denoms: { '100': 2, '0.5': 1 } });
  assert.deepEqual(ok.rec.denoms, [{ v: 100, c: 2 }, { v: 0.5, c: 1 }]);
  assert.equal(ok.rec.counted, 200.5);
  assert.equal(ok.rec.report.pay.cash.amount, 200.5);
  assert.match(H.validate({ ...base, denoms: { '100': 2 } }).error, /add up to 200\.00, not 200\.50/);
  assert.equal(H.validate({ ...base, denoms: {} }).rec.denoms, undefined, 'no count: not saved');
  assert.match(H.validate({ ...base, openDeliveries: 2 }).error, /Mark 2 open deliveries first/);
  assert.match(H.validate({ ...base, openDeliveries: 1 }).error, /Mark 1 open delivery first/);
});

test('the count, the day and cheques reach the screens and the rules', () => {
  const ui = read('js/cash-handover-ui.js');
  assert.match(ui, /CashHandover\.dayReport\(/);
  assert.match(ui, /function _chDenomHtml\(/);
  assert.match(ui, /Mark these deliveries first/);
  assert.match(ui, /openDeliveries: _chState\.report/);
  assert.match(read('js/deliveries.js'), /pending:'📒 Credit \(not paid\)'/);
  const rules = read('firestore.rules');
  assert.match(rules, /'status', 'at', 'by', 'byName', 'zoneId', 'denoms', 'counted', 'report'\]\)/);
  assert.match(rules, /'confirmedAt', 'receivedDenoms', 'chequesReceived'\]\)/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /window\._chReportLine = function\(h\)/);
  assert.match(portal, /extra\.receivedDenoms = cnt\.list/);
  assert.match(portal, /All \$\{cheques\.length\} cheque/);
});
