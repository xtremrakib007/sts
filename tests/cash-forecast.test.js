const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CF = require('../functions/cash-forecast.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const TODAY = '2026-12-16'; // a Wednesday
const inv = (id, v) => ({ id, v: { status: 'issued', ...v } });

test('weeks: week 1 is today to Sunday, then Monday to Sunday; 13 of them', () => {
  const W = CF.weeks(TODAY);
  assert.equal(W.length, 13);
  assert.deepEqual([W[0].from, W[0].to, W[0].days], ['2026-12-16', '2026-12-20', 5]);
  assert.deepEqual([W[1].from, W[1].to, W[1].days], ['2026-12-21', '2026-12-27', 7]);
  assert.equal(W[12].to, '2027-03-14');
  assert.equal(CF.weekIndex(W, '2026-12-01'), 0, 'past days fall in week 1');
  assert.equal(CF.weekIndex(W, '2026-12-28'), 2);
  assert.equal(CF.weekIndex(W, '2027-04-01'), -1, 'after the 13 weeks');
  assert.equal(CF.mondayOf('2026-12-20'), '2026-12-14', 'Sunday belongs to the week that started Monday');
  assert.equal(CF.weeks('2026-12-20')[0].days, 1, 'on a Sunday week 1 is just today');
});

test('pay habits: how late each customer pays, weighted by amount; days from invoice to payment', () => {
  const H = CF.payHabits([
    inv('a', { status: 'paid', outletId: 'o1', total: 1000, date: '2026-10-01', dueDate: '2026-10-31', paidAt: '2026-11-10T09:00:00Z' }), // 10 late, 40 lag
    inv('b', { status: 'paid', outletId: 'o1', total: 3000, date: '2026-11-01', dueDate: '2026-12-01', paidAt: '2026-12-01T09:00:00Z' }), // on time, 30 lag
    inv('c', { status: 'paid', outletId: 'o2', total: 1000, date: '2026-09-01', dueDate: '2026-10-01', paidAt: '2026-09-20T09:00:00Z' }), // early → 0
    inv('old', { status: 'paid', outletId: 'o3', total: 9000, date: '2025-01-01', dueDate: '2025-01-31', paidAt: '2025-03-01T00:00:00Z' }), // too old
    inv('void', { status: 'void', outletId: 'o4', total: 500, paidAt: '2026-12-01' }),
  ], TODAY);
  assert.equal(H.byOutlet.o1.days, 3, '(10×1000 + 0×3000) / 4000 rounds to 3');
  assert.equal(H.byOutlet.o2.days, 0, 'paying early is not negative');
  assert.equal(H.byOutlet.o3, undefined, 'older than 6 months');
  assert.equal(H.late, 2);
  assert.equal(H.lag, 30, '(40×1000 + 30×3000 + 19×1000) / 5000 = 29.8');
  assert.equal(CF.payHabits([], TODAY).lag, 30, 'no history: 30 days');
});

test('averages: last 3 complete months of sales, bills, expenses and payroll (from the books, cents)', () => {
  const A = CF.averages({
    today: TODAY,
    invoices: [inv('1', { total: 30000, date: '2026-11-05' }), inv('2', { total: 30000, date: '2026-09-05' }), inv('3', { total: 99999, date: '2026-12-01' }), inv('4', { status: 'void', total: 5000, date: '2026-10-01' })],
    bills: [{ id: 'b1', v: { total: 9000, date: '2026-10-01', dueDate: '2026-11-15' } }, { id: 'b2', v: { total: 3000, date: '2026-11-01', dueDate: '2026-11-01', approval: { status: 'pending' } } }],
    expenses: [{ id: 'e', v: { amount: 600, date: '2026-10-10' } }, { id: 'x', v: { amount: 900, date: '2026-10-11', status: 'void' } }],
    monthsNet: { '2026-09': { 6000: 900000, 6010: 120000 }, '2026-10': { 6000: 900000, 6010: 120000 }, '2026-11': { 6000: 900000, 6010: 120000 }, '2026-12': { 6000: 5e7 } },
  });
  assert.deepEqual(A.months, ['2026-09', '2026-10', '2026-11']);
  assert.equal(A.sales, 20000, 'December and void invoices are left out');
  assert.equal(A.purchases, 3000, 'a bill waiting for approval does not count');
  assert.equal(A.expenses, 200);
  assert.equal(A.payroll, 10200, 'salaries + employer contributions');
  assert.equal(A.billLag, 45, 'supplier terms from bill date to due date');
  assert.deepEqual(CF.prevMonths('2026-01-10', 2), ['2025-12', '2025-11']);
});

test('forecast: open invoices and bills land in their week; overdue ones now; doubtful debts left out', () => {
  const F = CF.build({
    today: TODAY, opening: { cash: 1000, bank: 9000 },
    plan: { newSales: false, newPurchases: false, minBalance: 5000 },
    invoices: [
      inv('i1', { invoiceNo: 'INV-1', customer: 'Kedai A', outletId: 'o1', total: 2000, balance: 2000, date: '2026-12-01', dueDate: '2026-12-29' }),
      inv('i2', { invoiceNo: 'INV-2', customer: 'Kedai B', outletId: 'o2', total: 500, balance: 500, date: '2026-11-01', dueDate: '2026-12-01' }), // overdue → week 1
      inv('i3', { invoiceNo: 'INV-3', customer: 'Kedai C', outletId: 'o3', total: 800, balance: 800, date: '2026-07-01', dueDate: '2026-08-01' }), // > 90 days late
      inv('i4', { invoiceNo: 'INV-4', customer: 'Kedai D', total: 700, paidAmount: 700, balance: 0, status: 'paid', dueDate: '2026-12-20' }),
      // Kedai A usually pays 10 days late
      inv('h', { status: 'paid', outletId: 'o1', total: 100, date: '2026-10-01', dueDate: '2026-10-31', paidAt: '2026-11-10' }),
    ],
    bills: [
      { id: 'b1', v: { billNo: 'B-1', supplierName: 'Sup', total: 12000, balance: 12000, date: '2026-12-01', dueDate: '2026-12-24' } },
      { id: 'b2', v: { billNo: 'B-2', supplierName: 'Sup', total: 300, balance: 300, dueDate: '2026-12-01' } }, // overdue → week 1
      { id: 'b3', v: { billNo: 'B-3', total: 999, balance: 999, dueDate: '2026-12-24', approval: { status: 'pending' } } },
      { id: 'b4', v: { billNo: 'B-4', total: 999, balance: 999, dueDate: '2026-12-24', status: 'void' } },
    ],
    expenses: [], monthsNet: {},
  });
  assert.equal(F.opening, 10000);
  const r = F.receipts.find((x) => x.no === 'INV-1');
  assert.deepEqual([r.when, r.week, r.late], ['2027-01-08', 4, 10], 'due 29 Dec + 10 days late');
  assert.equal(F.receipts.find((x) => x.no === 'INV-2').week, 1);
  assert.equal(F.doubtful, 800); assert.equal(F.doubtfulCount, 1);
  assert.equal(F.weeks[0].customers, 500); assert.equal(F.weeks[0].suppliers, 300);
  assert.equal(F.weeks[1].suppliers, 12000, 'B-1 due 24 Dec, week 2');
  assert.equal(F.payments.length, 2, 'waiting and void bills are not paid');
  assert.equal(F.weeks[0].close, 10200);
  assert.equal(F.weeks[1].close, -1800);
  assert.equal(F.weeks[1].low, true);
  assert.deepEqual(F.firstLow, { week: 2, from: '2026-12-21', close: -1800 });
  assert.equal(F.lowest.close, -1800);
  assert.equal(F.weeks[3].close, 200, 'INV-1 comes in week 4');
  assert.equal(F.closing, 200);
  assert.equal(F.lowWeeks, 12, 'still under the 5,000 minimum from week 2');
});

test('forecast: new sales and purchases at the recent rate, payroll on pay day, expenses spread daily', () => {
  const months = { '2026-09': { 6000: 1200000 }, '2026-10': { 6000: 1200000 }, '2026-11': { 6000: 1200000 } };
  const F = CF.build({
    today: TODAY, opening: { cash: 0, bank: 100000 }, plan: { payDay: 7 },
    invoices: ['09', '10', '11'].map((m) => inv('s' + m, { total: 36500, date: `2026-${m}-10`, status: 'paid', paidAt: `2026-${m}-20`, dueDate: `2026-${m}-20`, outletId: 'x' })),
    bills: ['09', '10', '11'].map((m) => ({ id: 'p' + m, v: { total: 18250, balance: 0, status: 'paid', date: `2026-${m}-01`, dueDate: `2026-${m}-15` } })),
    expenses: ['09', '10', '11'].map((m) => ({ id: 'e' + m, v: { amount: 3650, date: `2026-${m}-05` } })),
    monthsNet: months,
  });
  assert.equal(F.averages.sales, 36500); assert.equal(F.habits.lag, 10);
  assert.equal(F.averages.billLag, 14);
  // 36,500 a month = 1,200 a day; the first new sale (tomorrow) is collected 10 days later (27 Dec, week 2)
  assert.equal(F.weeks[0].newSales, 0);
  assert.equal(F.weeks[1].newSales, 1200, 'only 27 Dec in week 2');
  assert.equal(F.weeks[2].newSales, 8400);
  // purchases 600 a day, paid 14 days later: first on 31 Dec (week 3)
  assert.equal(F.weeks[1].newPurchases, 0);
  assert.equal(F.weeks[2].newPurchases, 600 * 4, '31 Dec – 3 Jan');
  // expenses 120 a day from tomorrow: 4 days in week 1
  assert.equal(F.weeks[0].expenses, 480);
  assert.equal(F.weeks[1].expenses, 840);
  // payroll 12,000 on the 7th of Jan, Feb and Mar
  assert.deepEqual(F.paydays, ['2027-01-07', '2027-02-07', '2027-03-07']);
  assert.equal(F.weeks[3].payroll, 12000);
  const sumW = F.weeks.reduce((s, w) => s + w.in - w.out, 0);
  assert.ok(Math.abs(F.opening + sumW - F.closing) < 0.05, 'closing = opening + in − out');
  const off = CF.build({ today: TODAY, opening: {}, plan: { newSales: false, newPurchases: false }, invoices: [], bills: [], expenses: [], monthsNet: {} });
  assert.equal(off.totalIn + off.totalOut, 0);
});

test('plan items: one-off, weekly and monthly (last day in short months); checks', () => {
  assert.deepEqual(CF.itemDays({ repeat: 'monthly', date: '2026-10-31' }, TODAY, '2027-03-14'), ['2026-12-31', '2027-01-31', '2027-02-28']);
  assert.deepEqual(CF.itemDays({ repeat: 'monthly', date: '2027-01-15' }, TODAY, '2027-03-14'), ['2027-01-15', '2027-02-15'], 'starts on its date');
  assert.deepEqual(CF.itemDays({ repeat: 'weekly', date: '2026-12-01' }, TODAY, '2027-01-01'), ['2026-12-22', '2026-12-29']);
  assert.deepEqual(CF.itemDays({ repeat: 'once', date: '2026-12-10' }, TODAY, '2027-03-14'), [TODAY], 'a past one-off not done yet counts today');
  assert.deepEqual(CF.itemDays({ repeat: 'once', date: '2027-06-01' }, TODAY, '2027-03-14'), []);
  const F = CF.build({ today: TODAY, opening: { bank: 50000 }, invoices: [], bills: [], expenses: [], monthsNet: {},
    plan: { items: [{ id: 'r', label: 'Rent', dir: 'out', amount: 4000, date: '2026-01-01', repeat: 'monthly' }, { id: 't', label: 'Tax refund', dir: 'in', amount: 2500, date: '2027-02-10', repeat: 'once' }, { label: '', amount: 5 }] } });
  assert.equal(F.planned.filter((p) => p.label === 'Rent').length, 3, 'Jan, Feb, Mar 1st');
  assert.equal(F.weeks.reduce((s, w) => s + w.otherOut, 0), 12000);
  assert.equal(F.weeks.reduce((s, w) => s + w.otherIn, 0), 2500);
  assert.equal(F.plan.items.length, 2, 'an item without a name is dropped');
  assert.match(CF.itemError({ label: 'x', amount: 0, date: TODAY }), /more than zero/);
  assert.match(CF.itemError({ label: 'x', amount: 5, date: '2026-02-30' }), /date/);
  assert.equal(CF.itemError({ label: 'Loan', amount: 5, date: TODAY, repeat: 'monthly' }), '');
  assert.match(CF.planError({ payDay: 40 }), /Pay day/);
  assert.match(CF.planError({ minBalance: -1 }), /below zero/);
  assert.match(CF.planError({ items: Array.from({ length: 61 }, () => ({ label: 'a', amount: 1, date: TODAY })) }), /At most 60/);
  assert.equal(CF.planError({ minBalance: 1000, payDay: 25, items: [] }), '');
  assert.equal(CF.cleanPlan({}).payDay, 7);
});

test('accuracy: actual money in and out of cash and bank; moves between them cancel; compare with the snapshot', () => {
  const E = [
    { date: '2026-12-08', lines: [{ account: 1010, debit: 5000 }, { account: 1100, credit: 5000 }] }, // customer paid
    { date: '2026-12-09', lines: [{ account: 2000, debit: 2000 }, { account: 1010, credit: 2000 }] }, // supplier paid
    { date: '2026-12-10', lines: [{ account: 1010, debit: 800 }, { account: 1000, credit: 800 }] }, // cash banked
    { date: '2026-12-30', lines: [{ account: 1000, debit: 99 }, { account: 4000, credit: 99 }] }, // outside
  ];
  const A = CF.actual(E, '2026-12-07', '2026-12-13');
  assert.deepEqual(A, { in: 5000, out: 2000, net: 3000 });
  const C = CF.compare({ from: '2026-12-07', to: '2026-12-13', in: 4000, out: 2500 }, A);
  assert.equal(C.inDiff, 1000); assert.equal(C.inPct, 25);
  assert.equal(C.outDiff, -500); assert.equal(C.outPct, -20);
  const F = CF.build({ today: TODAY, opening: { bank: 10 }, invoices: [], bills: [], expenses: [], monthsNet: {} });
  const S = CF.snapshot(F, 'u1', '2026-12-16T01:00:00Z');
  assert.equal(S.weekStart, '2026-12-14');
  assert.equal(S.weeks.length, 13);
  assert.deepEqual(Object.keys(S.weeks[0]), ['from', 'to', 'in', 'out', 'close']);
  const X = CF.sheet(F);
  assert.equal(X.body.length, 13); assert.equal(X.head.length, X.body[0].length);
});

test('wired up: vendored for the portal, page, rules, dashboard card, docs', () => {
  assert.match(read('build.js'), /'functions\/cash-forecast\.js': 'vendor\/cash-forecast\.js'/);
  const html = read('public/portal/index.html');
  assert.match(html, /<script defer src="\/vendor\/cash-forecast\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /data-page="cashForecast"/);
  assert.match(html, /cashForecast: \(\) => window\.cashForecastPage\(\)/);
  assert.match(html, /cashForecast:\s*\{title:'Cash forecast'/);
  assert.match(html, /cfoCard/);
  const modes = html.match(/const MODE_PAGES = \{[\s\S]*?\n\};/)[0];
  assert.match(modes.match(/finance: \[[^\]]*\]/)[0], /'cashForecast'/);
  assert.match(modes.match(/director: \[[^\]]*\]/)[0], /'cashForecast'/);
  const roles = read('js/roles.js');
  for (const r of ['finance', 'head_of_accounts', 'accounts_assistant', 'director']) {
    assert.match(roles.match(new RegExp(`\\b${r}: \\{ mode: [^\\n]*`))[0], /'cashForecast'/, r);
  }
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_cash_plan\/\{id\}/);
  assert.match(rules, /match \/stsb_cash_snaps\/\{week\}/);
  assert.match(read('docs/OPERATIONS.md'), /Cash-flow forecast/);
});
