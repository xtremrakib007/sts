// Double-entry postings and reports (functions/accounting.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../functions/accounting.js');
const bal = (lines) => A.balanced(lines);

test('every record posts balanced lines to the right accounts', () => {
  const cases = {
    invoice: [{ invoiceNo: 'INV-1', total: 100, date: '2026-11-01' }, { 1100: 100, 4000: -100 }],
    collection: [{ status: 'accepted', amount: 60, method: 'cash', date: '2026-11-02' }, { 1000: 60, 1100: -60 }],
    credit_note: [{ amount: 10, createdAt: '2026-11-03T01:00:00Z' }, { 4100: 10, 1100: -10 }],
    supplier_bill: [{ billNo: 'B1', total: 500, date: '2026-11-01' }, { 2050: 500, 2000: -500 }],
    supplier_return: [{ amount: 50, date: '2026-11-05' }, { 2000: 50, 2050: -50 }],
    expense: [{ amount: 120, account: 6200, method: 'transfer', date: '2026-11-05' }, { 6200: 120, 1010: -120 }],
    staff_advance: [{ status: 'active', approvedAmount: 300, paidOutMethod: 'cash', paidOutDate: '2026-11-04' }, { 1400: 300, 1000: -300 }],
  };
  for (const [kind, [rec, want]] of Object.entries(cases)) {
    const p = A.postingsFor(kind, rec);
    assert.ok(bal(p.lines), kind + ' balanced');
    assert.deepEqual(A.netByAccount(p.lines), want, kind);
  }
  // Supplier payment with an advance; stock movements by type
  assert.deepEqual(A.netByAccount(A.postingsFor('supplier_payment', { amount: 520, unapplied: 20, method: 'transfer' }).lines), { 2000: 500, 1010: -520, 1300: 20 });
  assert.deepEqual(A.netByAccount(A.postingsFor('stock', { type: 'sale', value: -80, at: '2026-11-02T00:00:00Z' }).lines), { 5000: 80, 1200: -80 });
  assert.deepEqual(A.netByAccount(A.postingsFor('stock', { type: 'receipt', value: 500 }).lines), { 1200: 500, 2050: -500 });
  assert.deepEqual(A.netByAccount(A.postingsFor('stock', { type: 'damage', value: -15 }).lines), { 5100: 15, 1200: -15 });
  assert.deepEqual(A.netByAccount(A.postingsFor('stock', { type: 'opening', value: 1000 }).lines), { 1200: 1000, 3900: -1000 });
  // Nothing for void / not accepted
  assert.deepEqual(A.postingsFor('invoice', { status: 'void', total: 100 }).lines, []);
  assert.deepEqual(A.postingsFor('collection', { status: 'pending_erp', amount: 5 }).lines, []);
});

test('payroll: cost when approved, money when paid; always balanced', () => {
  const slip = { month: '2026-11', name: 'Ali', gross: 3000, net: 2500, totalDeductions: 500, payMethod: 'bank',
    statutory: { epfEe: 330, socsoEe: 14.75, eisEe: 5.9, pcb: 50, zakat: 0 }, employer: [{ amount: 390 }, { amount: 51.65 }, { amount: 5.9 }] };
  const approved = A.postingsFor('payslip', { ...slip, status: 'approved' });
  assert.ok(bal(approved.lines));
  assert.deepEqual(A.netByAccount(approved.lines), { 6000: 3000, 6010: 447.55, 2400: -2500, 2410: -798.2, 2420: -50, 1400: -99.35 });
  const paid = A.postingsFor('payslip', { ...slip, status: 'paid' });
  assert.ok(bal(paid.lines));
  assert.equal(A.netByAccount(paid.lines)[2400], 0, 'salary payable cleared');
  assert.equal(A.netByAccount(paid.lines)[1010], -2500);
  assert.deepEqual(A.postingsFor('payslip', { ...slip, status: 'draft' }).lines, []);
});

test('changes and cancellations post only the difference', () => {
  const v1 = A.postingsFor('invoice', { total: 100 }).lines;
  assert.deepEqual(A.journalDelta([], v1), v1.slice().sort((a, b) => a.account - b.account));
  assert.deepEqual(A.journalDelta(v1, v1), [], 'already posted: nothing');
  const v2 = A.postingsFor('invoice', { total: 80 }).lines;
  assert.deepEqual(A.journalDelta(v1, v2), [{ account: 1100, debit: 0, credit: 20 }, { account: 4000, debit: 20, credit: 0 }]);
  const voided = A.journalDelta([...v1, ...A.journalDelta(v1, v2)], A.postingsFor('invoice', { total: 80, status: 'void' }).lines);
  assert.deepEqual(A.netByAccount(voided), { 1100: -80, 4000: 80 }, 'void reverses what is left');
});

test('a month of trading: trial balance, P&L, balance sheet, ledger, cash flow', () => {
  const e = (date, kind, rec, id) => ({ id, ...A.postingsFor(kind, rec), date });
  const entries = [
    { id: 'o', date: '2026-11-01', memo: 'Opening', lines: [{ account: 1010, debit: 5000, credit: 0 }, { account: 3000, debit: 0, credit: 5000 }] },
    e('2026-11-01', 'stock', { type: 'receipt', value: 1000 }),
    e('2026-11-01', 'supplier_bill', { total: 1000 }),
    e('2026-11-02', 'invoice', { total: 600 }),
    e('2026-11-02', 'stock', { type: 'sale', value: -400 }),
    e('2026-11-03', 'collection', { status: 'accepted', amount: 600, method: 'cash' }),
    e('2026-11-04', 'supplier_payment', { amount: 1000, method: 'transfer' }),
    e('2026-11-05', 'expense', { amount: 50, account: 6100, method: 'cash' }),
  ];
  const tb = A.trialBalance(entries, '2026-11-30');
  assert.ok(tb.balanced);
  const pl = A.profitAndLoss(entries, '2026-11-01', '2026-11-30');
  assert.deepEqual([pl.revenue, pl.costOfSales, pl.grossProfit, pl.opex, pl.netProfit], [600, 400, 200, 50, 150]);
  const bs = A.balanceSheet(entries, '2026-11-30');
  assert.ok(bs.balanced);
  assert.deepEqual([bs.totalAssets, bs.totalLiabilities, bs.totalEquity], [5150, 0, 5150], 'bank 4000 + cash 550 + stock 600');
  const cash = A.ledger(entries, 1000, '2026-11-04', '2026-11-30');
  assert.deepEqual([cash.opening, cash.closing, cash.rows.length], [600, 550, 1]);
  const cf = A.cashFlow(entries, '2026-11-01', '2026-11-30');
  assert.deepEqual([cf.opening, cf.net, cf.closing], [0, 4550, 4550]);
  assert.equal(cf.financing["Owner's capital"], 5000);
  assert.equal(cf.operating['Accounts receivable (customers)'], 600);
});

test('invoices marked paid by hand before payments: money parked in 1090, nothing left owed', () => {
  assert.deepEqual(A.netByAccount(A.postingsFor('invoice', { total: 60, status: 'paid' }).lines), { 1100: 0, 4000: -60, 1090: 60 });
  assert.deepEqual(A.netByAccount(A.postingsFor('invoice', { total: 60, status: 'paid', paidAmount: 60, legacyPaid: 60 }).lines), { 1100: 0, 4000: -60, 1090: 60 });
  assert.deepEqual(A.netByAccount(A.postingsFor('invoice', { total: 60, status: 'partial', paidAmount: 20, legacyPaid: 0 }).lines), { 1100: 60, 4000: -60 });
});
