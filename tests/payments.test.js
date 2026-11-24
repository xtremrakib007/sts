// Invoice payments (functions/payments.js): allocation and invoice state.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../functions/payments.js');

test('a payment fills the oldest invoices first; extra stays on account', () => {
  const open = [{ id: 'B', dueDate: '2026-11-20', total: 50 }, { id: 'A', dueDate: '2026-11-01', total: 100 }]
    .sort(P.oldestFirst).map((i) => ({ id: i.id, balance: i.total }));
  assert.deepEqual(open.map((x) => x.id), ['A', 'B']);
  assert.deepEqual(P.allocate(120, open), { allocations: [{ invoiceId: 'A', amount: 100 }, { invoiceId: 'B', amount: 20 }], unapplied: 0 });
  assert.deepEqual(P.allocate(200, open), { allocations: [{ invoiceId: 'A', amount: 100 }, { invoiceId: 'B', amount: 50 }], unapplied: 50 });
  assert.deepEqual(P.allocate(0.1 + 0.2, [{ id: 'A', balance: 0.3 }]).allocations, [{ invoiceId: 'A', amount: 0.3 }], 'no float dust');
  assert.deepEqual(P.allocate(10, []), { allocations: [], unapplied: 10 });
});

test('invoice state: issued → partial → paid; void stays void; hand-marked paid stays paid', () => {
  const inv = { total: 100, status: 'issued' };
  assert.deepEqual(P.invoiceState(inv, 0), { paidAmount: 0, balance: 100, status: 'issued', legacyPaid: 0 });
  assert.equal(P.invoiceState(inv, 40).status, 'partial');
  assert.equal(P.invoiceState(inv, 40).balance, 60);
  assert.equal(P.invoiceState(inv, 100).status, 'paid');
  assert.equal(P.invoiceState(inv, 130).paidAmount, 100, 'never more than the total');
  assert.equal(P.invoiceState({ total: 100, status: 'void' }, 50).status, 'void');
  const legacy = P.invoiceState({ total: 80, status: 'paid' }, 0);
  assert.deepEqual([legacy.status, legacy.paidAmount, legacy.legacyPaid], ['paid', 80, 80]);
  // once recorded, legacyPaid is kept even after paidAmount exists
  assert.equal(P.invoiceState({ total: 80, status: 'paid', paidAmount: 80, legacyPaid: 80 }, 0).status, 'paid');
  // a collection later rejected: back to unpaid
  assert.equal(P.invoiceState({ total: 80, status: 'paid', paidAmount: 80, legacyPaid: 0 }, 0).status, 'issued');
});

test('only accepted, not deleted collections count, and only their share for this invoice', () => {
  const cs = [
    { status: 'accepted', allocations: [{ invoiceId: 'A', amount: 30 }, { invoiceId: 'B', amount: 5 }] },
    { status: 'pending_erp', allocations: [{ invoiceId: 'A', amount: 99 }] },
    { status: 'accepted', _deleted: true, allocations: [{ invoiceId: 'A', amount: 99 }] },
    { status: 'accepted', allocations: [{ invoiceId: 'A', amount: 12.5 }] },
  ];
  assert.equal(P.allocatedTo('A', cs), 42.5);
  assert.equal(P.allocatedTo('B', cs), 5);
});

test('wiring: the trigger allocates once, in a transaction, and recalculates on reject/delete', () => {
  const fn = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'functions', 'index.js'), 'utf8');
  const blk = fn.slice(fn.indexOf('async function _allocateCollection'));
  assert.match(blk, /if \(!_payLive\(c\) \|\| c\.allocatedAt\) return;/, 'once only');
  assert.match(blk, /await db\(\)\.runTransaction\(async \(tx\) => \{/);
  assert.match(blk, /exports\.applyCollectionToInvoices = functions\.firestore\.document\(`\$\{erp\.erpCol\('collections'\)\}\/\{id\}`\)\.onWrite/);
  assert.match(blk, /if \(_payLive\(after\) !== _payLive\(before\)\)/);
});
