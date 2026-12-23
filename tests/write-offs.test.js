const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const W = require('../js/write-offs.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const applied = (extra = {}) => ({ status: 'approved', appliedAt: 't', outletId: 'O', amount: 40, ...extra });

test('a request needs a customer or an invoice, an amount and a reason', () => {
  const ok = { outletId: 'O', amount: 10, reason: 'Shop closed' };
  assert.equal(W.requestProblem(ok), '');
  assert.equal(W.requestProblem({ invoiceId: 'i', amount: 10, reason: 'x' }), '', 'an invoice is enough');
  assert.match(W.requestProblem({ ...ok, outletId: '' }), /customer/);
  assert.match(W.requestProblem({ ...ok, amount: 0 }), /amount/);
  assert.match(W.requestProblem({ ...ok, reason: '  ' }), /reason/);
  assert.match(W.requestProblem({ ...ok, reason: 'x'.repeat(201) }), /200/);
});

test('only approved write-offs the server has applied count; reversed, refused and waiting ones do not', () => {
  const list = [applied(), applied({ amount: 10, invoiceId: 'i1' }), applied({ status: 'reversed' }), { ...applied(), appliedAt: undefined },
    applied({ status: 'pending' }), applied({ status: 'refused' }), applied({ outletId: 'P', amount: 99 })];
  assert.equal(W.forOutlet('O', list), 50);
  assert.equal(W.forInvoice('i1', list), 10);
  assert.equal(W.forInvoice('', list), 0);
});

test('never more than is owed', () => {
  assert.equal(W.amountProblem(50, 50), '');
  assert.equal(W.amountProblem(50.004, 50), '', 'rounding');
  assert.match(W.amountProblem(60, 50), /Only 50\.00 is owed/);
  assert.match(W.amountProblem(10, 0), /Nothing is owed/);
  assert.match(W.amountProblem(0, 10), /Nothing to write off/);
});

test('approval: a pending request, not by the person who asked, unless the owner', () => {
  const w = { status: 'pending', requestedBy: 'fin' };
  assert.equal(W.mayApprove(w, 'boss', false), true);
  assert.equal(W.mayApprove(w, 'fin', false), false);
  assert.equal(W.mayApprove({ ...w, requestedBy: 'own' }, 'own', true), true);
  assert.equal(W.mayApprove({ ...w, status: 'approved' }, 'boss', false), false);
});

test('the invoice owes the written-off amount no more: balance and status', () => {
  const pay = require('../functions/payments.js');
  const inv = { total: 100, status: 'issued' };
  assert.deepEqual(pay.invoiceState({ ...inv, writtenOff: 100 }, 0), { paidAmount: 0, balance: 0, status: 'written_off', legacyPaid: 0 });
  assert.deepEqual(pay.invoiceState({ ...inv, writtenOff: 30 }, 70), { paidAmount: 70, balance: 0, status: 'written_off', legacyPaid: 0 });
  assert.deepEqual(pay.invoiceState({ ...inv, writtenOff: 20 }, 50), { paidAmount: 50, balance: 30, status: 'partial', legacyPaid: 0 });
  assert.equal(pay.invoiceState({ ...inv, writtenOff: 20 }, 100).status, 'paid', 'paid in full after all: the write-off takes nothing');
  assert.equal(pay.invoiceState({ ...inv, writtenOff: 0 }, 100).status, 'paid');
  assert.equal(pay.invoiceState({ ...inv, status: 'void', writtenOff: 100 }, 0).status, 'void');
});

test('the books: Dr 6960 Bad debts, Cr 1100 Receivable, once applied; a reversal takes it back', () => {
  const acc = require('../functions/accounting.js');
  assert.deepEqual(acc.CHART[6960], ['Bad debts written off', 'expense']);
  const p = acc.postingsFor('bad_debt', applied({ date: '2026-12-17', customer: 'Kedai A', reason: 'Closed', invoiceNo: 'INV-9' }));
  assert.equal(p.date, '2026-12-17');
  assert.equal(p.ref, 'INV-9');
  assert.deepEqual(p.lines, [{ account: 6960, debit: 40, credit: 0 }, { account: 1100, debit: 0, credit: 40 }]);
  assert.deepEqual(acc.postingsFor('bad_debt', { ...applied(), appliedAt: undefined }).lines, [], 'not before the server has checked it');
  const rev = acc.journalDelta(p.lines, acc.postingsFor('bad_debt', applied({ status: 'reversed' })).lines);
  assert.deepEqual(rev, [{ account: 1100, debit: 40, credit: 0 }, { account: 6960, debit: 0, credit: 40 }]);
});

test('the outlet owes the written-off total no more, wherever its balance is worked out', () => {
  const OA = require('../js/outlet-account.js');
  const ctl = require('../functions/order-controls.js');
  const dues = require('../functions/dues-reminder.js');
  const cp = require('../functions/customer-portal.js');
  const outlet = { id: 'O', writtenOff: 60, paymentType: 'credit', creditTerm: '30', creditLimit: 500 };
  const orders = [{ id: 'a', outletId: 'O', date: '2026-09-01', total: 60, status: 'Delivered' }, { id: 'b', outletId: 'O', date: '2026-12-10', total: 40, status: 'Delivered' }];
  const collections = [];
  const d = OA.outletDues({ orders, collections, outlet, today: '2026-12-17' });
  assert.equal(d.due, 40);
  assert.equal(d.oldestUnpaid, '2026-12-10', 'the oldest bill is the one written off');
  assert.equal(OA.overdue({ orders, collections, outlet, today: '2026-12-17' }), null, 'no credit hold for a written-off bill');
  assert.equal(ctl.outletOutstanding({ orders, collections, outlet }), 40);
  assert.equal(dues.computeOutletDues({ outlets: [outlet], orders, collections })[0].due, 40);
  const portal = cp.buildCustomerPortal({ outlet, orders, collections: [{ amount: 5, erpStatus: 'void' }] });
  assert.deepEqual([portal.balance, portal.writtenOff], [40, 60], 'the customer\'s statement too, without voided payments');
  assert.equal(read('functions/outlet-account.js'), read('js/outlet-account.js'));
  // The Sales App's own totals use outletWrittenOff (js/core.js)
  assert.match(read('js/core.js'), /function outletWrittenOff\(o\) \{ return Math\.max\(0, Number\(o && o\.writtenOff\) \|\| 0\); \}/);
  for (const f of ['js/dashboard.js', 'js/orders.js', 'js/outlets.js']) assert.match(read(f), /outletWrittenOff\(/, f);
  // The Collection page's dues list: js/followup.js through OutletAccount.unpaidBills (outlet.writtenOff, above)
  assert.match(read('js/collections.js'), /FollowUp\.list\(/);
  assert.match(read('js/followup.js'), /A\.unpaidBills\(/);
  assert.match(read('js/outlets.js'), /outletLedger\(oOrders,oCols,approvedBalance,outletWrittenOff\(o\)\)/);
});

test('wired in: server copy, trigger, books, audit, rules, ERP screens', () => {
  assert.equal(read('functions/write-offs.js'), read('js/write-offs.js'), 'functions/write-offs.js is an identical copy');
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.writeOffControls = functions\.firestore\.document\(`\$\{erp\.erpCol\('writeoffs'\)\}\/\{id\}`\)\.onWrite/);
  assert.match(idx, /WO\.amountProblem\(after\.amount, balance\)/, 'checked against what is owed');
  assert.match(idx, /exports\.ledgerFromWriteOffs = _ledgerTrigger\(`\$\{erp\.erpCol\('writeoffs'\)\}\/\{id\}`, 'bad_debt'\);/);
  assert.match(idx, /\['writeoffs', 'bad_debt'\][\],]/, 'the ledger rebuild includes write-offs');
  assert.match(idx, /exports\.auditTrailWriteOffs = _auditTrigger\('WriteOffs'\);/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_writeoffs\/\{woId\} \{[\s\S]*?allow delete: if false;/);
  assert.equal((rules.match(/\) && _outletWriteOffKept\(\);/g) || []).length, 2, 'root and zone outlets');
  assert.match(rules, /!\(subCol in \['productOverrides', 'collections', 'outlets'\]\)/);
  const erp = read('public/portal/index.html');
  for (const fn of ['writeOffsPage', 'writeOffInvoice', 'writeOffDecide', 'writeOffReverse']) assert.match(erp, new RegExp(`window\\.${fn} = async function`));
  assert.match(erp, /<script defer src="\/vendor\/write-offs\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(erp, /writeOffs: \(\) => window\.writeOffsPage\(\)/);
  assert.match(read('build.js'), /'js\/write-offs\.js': 'vendor\/write-offs\.js'/);
  assert.match(read('js/roles.js'), /'dailyClose', (?:'\w+', )*'writeOffs', 'journal'/);
});
