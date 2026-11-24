const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/receivables.js');

test('aging buckets by days past due', () => {
  assert.equal(R.bucketOf('2026-11-30', '2026-11-24'), 'current');
  assert.equal(R.bucketOf('2026-11-24', '2026-11-24'), 'current', 'due today is not late');
  assert.equal(R.bucketOf('2026-11-23', '2026-11-24'), 'd30');
  assert.equal(R.bucketOf('2026-09-25', '2026-11-24'), 'd60');
  assert.equal(R.bucketOf('2026-08-26', '2026-11-24'), 'd90');
  assert.equal(R.bucketOf('2026-01-01', '2026-11-24'), 'd90p');
});

test('open balances only, grouped by customer, filtered by rep and search', () => {
  const inv = [
    { id: 'I1', v: { invoiceNo: 'INV-1', customer: 'Kedai A', outletId: 'o1', total: 100, balance: 40, status: 'partial', dueDate: '2026-11-01', repId: 'r1' } },
    { id: 'I2', v: { invoiceNo: 'INV-2', customer: 'Kedai A', outletId: 'o1', total: 50, status: 'issued', dueDate: '2026-12-01', repId: 'r1' } },
    { id: 'I3', v: { invoiceNo: 'INV-3', customer: 'Kedai B', outletId: 'o2', total: 70, status: 'paid', dueDate: '2026-10-01' } },
    { id: 'I4', v: { invoiceNo: 'INV-4', customer: 'Kedai B', outletId: 'o2', total: 30, status: 'void', dueDate: '2026-10-01' } },
    { id: 'I5', v: { invoiceNo: 'INV-5', customer: 'Walk-in', total: 20, balance: 20, status: 'issued', dueDate: '2026-06-01' } },
  ];
  const a = R.aging(inv, { today: '2026-11-24' });
  assert.deepEqual(a.total, { current: 50, d30: 40, d60: 0, d90: 0, d90p: 20, all: 110, count: 3 });
  assert.deepEqual(a.customers.map((c) => [c.name, c.all]), [['Kedai A', 90], ['Walk-in', 20]]);
  assert.equal(a.customers[0].invoices[0].no, 'INV-1', 'most overdue first');
  assert.equal(a.customers[0].invoices[0].daysLate, 23);
  assert.equal(R.aging(inv, { today: '2026-11-24', rep: 'r1' }).total.all, 90);
  assert.equal(R.aging(inv, { today: '2026-11-24', rep: '-' }).total.all, 20, 'no rep');
  assert.equal(R.aging(inv, { today: '2026-11-24', q: 'inv-5' }).total.all, 20);
});
