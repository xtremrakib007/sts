'use strict';
// Supplier bills and payments in a foreign currency (js/fx.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const FX = require('../js/fx.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const rates = [
  { currency: 'USD', date: '2026-12-01', rate: 4.45 },
  { currency: 'USD', date: '2026-12-15', rate: 4.5 },
  { currency: 'EUR', date: '2026-12-10', rate: 4.9 },
  { currency: 'USD', date: '2026-12-31', rate: 9 },
];

test('rates: the latest on or before the day', () => {
  assert.deepEqual(FX.rateOn(rates, 'USD', '2026-12-20'), { rate: 4.5, date: '2026-12-15' });
  assert.deepEqual(FX.rateOn(rates, 'USD', '2026-12-01'), { rate: 4.45, date: '2026-12-01' });
  assert.equal(FX.rateOn(rates, 'USD', '2026-11-30'), null, 'none yet');
  assert.equal(FX.rateOn(rates, 'GBP', '2026-12-20'), null);
  assert.equal(FX.rateId('USD', '2026-12-20'), 'USD_2026-12-20');
  assert.equal(FX.rateProblem(0), 'Enter the exchange rate');
  assert.equal(FX.rateProblem('x'), 'Enter the exchange rate');
  assert.equal(FX.rateProblem(4.4), '');
  const who = { uid: 'f1', name: 'Fin', at: 'now' };
  assert.deepEqual(FX.rateDoc('USD', '2026-12-20', 4.4512345678, 'MYR', who), { currency: 'USD', date: '2026-12-20', rate: 4.451235, by: 'f1', byName: 'Fin', at: 'now' });
  assert.throws(() => FX.rateDoc('MYR', '2026-12-20', 1, 'MYR', who), /own currency/);
  assert.throws(() => FX.rateDoc('XYZ', '2026-12-20', 1, 'MYR', who), /currency/);
  assert.throws(() => FX.rateDoc('USD', '20-12-2026', 1, 'MYR', who), /date/);
  assert.throws(() => FX.rateDoc('USD', '2026-12-20', -1, 'MYR', who), /rate/);
});

test('a bill: the supplier\'s amount, the rate, the value at home', () => {
  assert.deepEqual(FX.billFields('USD', 1000, 4.45), { currency: 'USD', fxTotal: 1000, fxRate: 4.45, total: 4450 });
  assert.deepEqual(FX.billFields('JPY', 123456, 0.0301234567), { currency: 'JPY', fxTotal: 123456, fxRate: 0.030123, total: 3718.87 });
  assert.equal(FX.foreign({ currency: 'USD' }, 'MYR'), true);
  assert.equal(FX.foreign({ currency: 'MYR' }, 'MYR'), false);
  assert.equal(FX.foreign({}, 'MYR'), false);
  const bill = { ...FX.billFields('USD', 1000, 4.45), balance: 4450 };
  assert.equal(FX.fxBalance(bill), 1000);
  assert.equal(FX.fxBalance({ ...bill, balance: 2225 }), 500);
  assert.equal(FX.fxBalance({ ...bill, balance: 0 }), 0);
});

test('paying at a different rate: gain or loss, and nothing left behind', () => {
  const bill = { currency: 'USD', fxTotal: 1000, fxRate: 4.45, total: 4450, balance: 4450 };
  // the ringgit got stronger: fewer ringgit for the same dollars — a gain
  assert.deepEqual(FX.payment(bill, 1000, 4.4), { amount: 4450, cashAmount: 4400, fxGainLoss: 50, error: '' });
  // weaker: a loss
  assert.deepEqual(FX.payment(bill, 400, 4.5), { amount: 1780, cashAmount: 1800, fxGainLoss: -20, error: '' });
  // the rest after a part payment clears exactly what is left
  const part = { ...bill, balance: 2670.01 };
  const r = FX.payment(part, FX.fxBalance(part), 4.45);
  assert.equal(r.amount, 2670.01);
  assert.match(FX.payment(bill, 1000.5, 4.4).error, /More than the bill's balance \(USD 1000\.00\)/);
  assert.equal(FX.payment(bill, 0, 4.4).error, 'Enter the amount');
  assert.equal(FX.payment(bill, 10, 0).error, 'Enter the exchange rate');
});

test('revaluation: foreign bills still owed at today\'s rates', () => {
  const bills = [
    { id: 'a', v: { billNo: 'A1', supplierName: 'US Co', currency: 'USD', fxTotal: 1000, fxRate: 4.45, total: 4450, balance: 4450, status: 'unpaid' } },
    { id: 'b', v: { billNo: 'B1', supplierName: 'EU Co', currency: 'EUR', fxTotal: 100, fxRate: 5, total: 500, balance: 250, status: 'partial' } },
    { id: 'c', v: { billNo: 'C1', currency: 'GBP', fxTotal: 10, fxRate: 6, total: 60, balance: 60, status: 'unpaid' } },
    { id: 'd', v: { billNo: 'D1', total: 99, balance: 99, status: 'unpaid' } },
    { id: 'e', v: { billNo: 'E1', currency: 'USD', fxTotal: 1, fxRate: 4, total: 4, balance: 4, status: 'void' } },
    { id: 'f', v: { billNo: 'F1', currency: 'USD', fxTotal: 1, fxRate: 4, total: 4, balance: 4, status: 'unpaid', approval: { status: 'pending' } } },
    { id: 'g', v: { billNo: 'G1', currency: 'USD', fxTotal: 1, fxRate: 4, total: 4, balance: 0, status: 'paid' } },
  ];
  const R = FX.revaluation(bills, rates, '2026-12-20', 'MYR');
  assert.deepEqual(R.rows.map((r) => r.billNo), ['B1', 'C1', 'A1']);
  const a = R.rows.find((r) => r.billNo === 'A1');
  assert.deepEqual([a.fxBalance, a.booked, a.rate, a.today, a.diff], [1000, 4450, 4.5, 4500, -50], 'the dollar rose: we owe more — a loss');
  const b = R.rows.find((r) => r.billNo === 'B1');
  assert.deepEqual([b.fxBalance, b.booked, b.today, b.diff], [50, 250, 245, 5]);
  const c = R.rows.find((r) => r.billNo === 'C1');
  assert.equal(c.rate, null, 'no GBP rate: shown, not counted');
  assert.equal(R.total, -45);
  assert.equal(R.byCurrency.find((x) => x.currency === 'GBP').missing, 1);
});

test('the books: realised gain or loss on account 6980; payables never mix currencies', () => {
  assert.equal(read('functions/fx.js'), read('js/fx.js'), 'the functions use an exact copy');
  const A = require('../functions/accounting.js');
  const net = (lines) => { const o = {}; for (const l of lines) o[l.account] = Math.round(((o[l.account] || 0) + l.debit - l.credit) * 100) / 100; return o; };
  const gain = A.postingsFor('supplier_payment', { amount: 4450, unapplied: 0, method: 'transfer', cashAmount: 4400, fxGainLoss: 50, date: '2026-12-20' });
  assert.deepEqual(net(gain.lines), { 2000: 4450, 1010: -4400, 6980: -50 });
  const loss = A.postingsFor('supplier_payment', { amount: 1780, unapplied: 0, method: 'cash', cashAmount: 1800, fxGainLoss: -20, date: '2026-12-20' });
  assert.deepEqual(net(loss.lines), { 2000: 1780, 1000: -1800, 6980: 20 });
  const home = A.postingsFor('supplier_payment', { amount: 100, unapplied: 0, method: 'transfer', date: '2026-12-20' });
  assert.deepEqual(net(home.lines), { 2000: 100, 1010: -100 });
  for (const lines of [gain.lines, loss.lines]) assert.equal(Math.round(lines.reduce((t, l) => t + l.debit - l.credit, 0) * 100), 0, 'balanced');
  assert.match(read('functions/accounting.js'), /6980: \['Foreign exchange gains & losses', 'expense'\]/);
  // a payment in ringgit never lands on a dollar bill, and the other way round
  const bills = [{ id: 'u', billNo: 'U', balance: 445, total: 445, currency: 'USD', dueDate: '2026-01-01' }, { id: 'm', billNo: 'M', balance: 100, total: 100, dueDate: '2026-02-01' }];
  for (const P of [require('../js/payables.js'), require('../functions/approval-matrix.js')]) {
    assert.deepEqual(P.allocate(500, bills).allocations.map((x) => x.billId), ['m']);
    assert.deepEqual(P.allocate(445, bills, 'USD').allocations.map((x) => x.billId), ['u']);
  }
  assert.match(read('functions/index.js'), /AM\.allocate\(cur\.amount, list, cur\.currency \|\| ''\)/);
  const PR = require('../functions/payment-run.js');
  const c = PR.candidates([{ id: 'u', v: { billNo: 'U', balance: 445, total: 445, currency: 'USD', dueDate: '2026-12-01' } }, { id: 'm', v: { billNo: 'M', balance: 100, total: 100, dueDate: '2026-12-01' } }], { payDate: '2026-12-20' });
  assert.deepEqual(c.map((x) => x.billId), ['m'], 'payment runs leave foreign bills out');
});

test('wired in: ERP, rules', () => {
  const p = read('public/portal/index.html');
  assert.ok(p.indexOf('/vendor/fx.js') > 0);
  assert.match(read('build.js'), /'js\/fx\.js': 'vendor\/fx\.js'/);
  assert.match(p, /id="supCurrency"/);
  assert.match(p, /currency: document\.getElementById\('supCurrency'\)\?\.value \|\| ''/);
  assert.match(p, /\.\.\.\(fx \? \{ currency: fx\.currency, fxTotal: fx\.fxTotal, fxRate: fx\.fxRate \} : \{\}\)/);
  assert.match(p, /window\.Payables\.allocate\(amount, bills, fx \? fx\.currency : ''\)/);
  assert.match(p, /window\.fxRatesOpen = async function/);
  assert.match(p, /onclick="fxRatesOpen\(\)"/);
  const r = read('firestore.rules');
  assert.match(r, /match \/stsb_fx_rates\/\{id\}/);
  assert.match(r, /_mhCreateOk\(\) && _fxBillOk\(request\.resource\.data\)/);
  assert.match(r, /_mhSame\(\) && _fxSame\(\)/);
  assert.match(r, /_booksOpen\(request\.resource\.data\.get\('date', null\)\) && _fxPayOk\(request\.resource\.data\)/);
});

test('sales invoices in the customer\'s currency: priced at home, collected in theirs', () => {
  assert.deepEqual(FX.invoiceFields(4450, 'USD', 4.45), { currency: 'USD', fxRate: 4.45, fxTotal: 1000 });
  assert.deepEqual(FX.invoiceFields(100, 'SGD', 3.3), { currency: 'SGD', fxRate: 3.3, fxTotal: 30.3 });
  const cfg = { map: { o1: 'USD', o2: 'MYR', o3: 'XXX' } };
  assert.equal(FX.customerCurrency(cfg, 'o1', 'MYR'), 'USD');
  assert.equal(FX.customerCurrency(cfg, 'o2', 'MYR'), '', 'our own currency');
  assert.equal(FX.customerCurrency(cfg, 'o3', 'MYR'), '', 'not a currency');
  assert.equal(FX.customerCurrency(cfg, 'o9', 'MYR'), '');
  assert.equal(FX.customerCurrency(null, 'o1', 'MYR'), '');
  const inv = { currency: 'USD', fxTotal: 1000, fxRate: 4.45, total: 4450, balance: 4450 };
  // the dollar rose: we receive more ringgit — a gain
  assert.deepEqual(FX.receipt(inv, 1000, 4.5), { amount: 4450, cashAmount: 4500, fxGainLoss: 50, error: '' });
  assert.deepEqual(FX.receipt(inv, 400, 4.4), { amount: 1780, cashAmount: 1760, fxGainLoss: -20, error: '' });
  // an invoice whose dollar amount was rounded still clears to the cent
  const odd = { currency: 'SGD', fxTotal: 30.3, fxRate: 3.3, total: 100, balance: 100 };
  assert.equal(FX.receipt(odd, 30.3, 3.3).amount, 100);
  assert.match(FX.receipt(inv, 2000, 4.5).error, /More than/);
  // revaluation of what customers owe: a higher rate is a gain
  const R = FX.revaluation([{ id: 'i', v: { invoiceNo: 'INV-1', customer: 'US Buyer', ...inv, status: 'issued' } }], [{ currency: 'USD', date: '2026-12-20', rate: 4.5 }], '2026-12-20', 'MYR', { receivable: true });
  assert.deepEqual([R.rows[0].billNo, R.rows[0].supplierName, R.rows[0].diff, R.total], ['INV-1', 'US Buyer', 50, 50]);
});

test('the books and the server: customer payments in another currency', () => {
  const A = require('../functions/accounting.js');
  const net = (lines) => { const o = {}; for (const l of lines) o[l.account] = Math.round(((o[l.account] || 0) + l.debit - l.credit) * 100) / 100; return o; };
  const gain = A.postingsFor('collection', { status: 'accepted', amount: 4450, method: 'transfer', cashAmount: 4500, fxGainLoss: 50, date: '2026-12-20' });
  assert.deepEqual(net(gain.lines), { 1010: 4500, 1100: -4450, 6980: -50 });
  const loss = A.postingsFor('collection', { status: 'accepted', amount: 1780, method: 'cash', cashAmount: 1760, fxGainLoss: -20, date: '2026-12-20' });
  assert.deepEqual(net(loss.lines), { 1000: 1760, 1100: -1780, 6980: 20 });
  assert.deepEqual(net(A.postingsFor('collection', { status: 'accepted', amount: 50, method: 'cash', date: '2026-12-20' }).lines), { 1000: 50, 1100: -50 });
  assert.match(read('functions/index.js'), /\.filter\(\(x\) => x\.balance > 0\.005 && \(target \|\| \(x\.currency \|\| ''\) === \(c\.currency \|\| ''\)\)\)/);
});

test('wired in: invoices, payments, printing, rules', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /async function _invFxFor\(outletId, date, total\)/);
  assert.match(p, /\.\.\.\(fxInv \|\| \{\}\)/, 'manual invoices');
  assert.match(p, /window\.FX\.invoiceFields\(invData\.total, fxInv\.currency, fxInv\.fxRate\)/, 'invoices from orders');
  assert.match(p, /\.\.\.\(fx \? \{ currency: fx\.currency, fxAmount: fx\.fxAmount, fxRate: fx\.fxRate, cashAmount: fx\.cashAmount, fxGainLoss: fx\.fxGainLoss \} : \{\}\),\n    \}\);/);
  assert.match(p, /\.\.\._invoiceFxArgs\(v\),/);
  assert.match(p, /window\.fxCustSet = async function/);
  assert.match(p, /id="ipFx"/);
  const T = read('js/invoice-template.js');
  global.window = global.window || {};
  const tpl = require('../js/invoice-template.js');
  const html = (tpl.renderSalesInvoice || global.renderSalesInvoice || window.renderSalesInvoice)({ company: {}, number: 'INV-1', date: '2026-12-20', customer: { name: 'US Buyer' },
    items: [{ name: 'Oil', qty: 10, price: 100, total: 1000, unit: 'pcs' }], total: 1000, paid: 0, currency: { code: 'USD', rate: 4.45, home: 'MYR', homeTotal: 4450 } });
  assert.match(html, /Total \(USD\)/);
  assert.match(html, /Amounts in USD\.<\/strong> Equivalent to MYR 4,450\.00 at 1 USD = 4\.45 MYR\./);
  assert.doesNotMatch(html, /In Word/, 'the words are for our own currency');
  assert.match(T, /lr\(T\('TOTAL'\) \+ ' \(' \+ \(fx \? esc\(fx\.code\) : LOC\.symbol\) \+ '\)'/);
  const r = read('firestore.rules');
  assert.match(r, /allow create: if isStsbERPAdmin\(\) && _fxInvOk\(request\.resource\.data\);/);
  assert.match(r, /allow update: if \(isStsbERPAdmin\(\) && _fxSame\(\)\)/);
  assert.match(r, /'allocInvoiceIds', 'allocatedAt'\]\)\n        && _fxColOk\(request\.resource\.data\);/);
  assert.match(r, /configId == 'customerCurrencies' && \(isStsbFinance\(\) \|\| isStsbDirector\(\)\)/);
});
