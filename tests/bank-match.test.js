// Money in the bank → which outlet paid (js/bank-match.js) and wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const BM = require('../js/bank-match.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const outlets = [
  { id: 'o1', name: 'Kedai Runcit Ali Maju', phone: '012-3456789', assignedRepId: 'r1', assignedRepName: 'Rep' },
  { id: 'o2', name: 'Restoran Siti' },
  { id: 'o3', name: 'Maju Jaya Sdn Bhd' },
  { id: 'o4', name: 'Gone', deleted: true },
];
const invoices = [
  { id: 'i1', outletId: 'o1', invoiceNo: 'INV-1042', date: '2026-11-01', balance: 120 },
  { id: 'i2', outletId: 'o1', invoiceNo: 'INV-1050', date: '2026-11-10', balance: 80 },
  { id: 'i3', outletId: 'o2', invoiceNo: 'INV-1060', date: '2026-11-12', balance: 200 },
  { id: 'i4', outletId: 'o2', invoiceNo: 'INV-0999', date: '2026-10-12', balance: 0 },
];

test('open bills, oldest first', () => {
  const b = BM.openBills(invoices);
  assert.deepEqual(Object.keys(b).sort(), ['o1', 'o2']);
  assert.deepEqual(b.o1.map((x) => x.id), ['i1', 'i2']);
  assert.deepEqual(BM.words('Kedai Runcit Ali Maju Sdn Bhd 22'), ['RUNCIT', 'ALI', 'MAJU']);
});

test('how well an outlet fits', () => {
  const b = BM.openBills(invoices);
  const f1 = BM.fit({ amount: 200, desc: 'DUITNOW INV1060', ref: '' }, outlets[1], b.o2);
  assert.equal(f1.score, 85);
  assert.deepEqual(f1.bills, ['i3']);
  const f2 = BM.fit({ amount: 200, desc: 'IBG CR RUNCIT ALI MAJU', ref: '' }, outlets[0], b.o1);
  assert.equal(f2.score, 70, 'whole name + the oldest two bills');
  assert.deepEqual(f2.bills, ['i1', 'i2']);
  assert.equal(BM.fit({ amount: 50, desc: 'TRF 0123456789', ref: '' }, outlets[0], b.o1).score, 35, 'phone, within what it owes');
  assert.equal(BM.fit({ amount: 900, desc: 'RUNCIT ALI MAJU', ref: '' }, outlets[0], b.o1).score, 30, 'more than it owes');
  assert.equal(BM.fit({ amount: 200, desc: 'MAJU', ref: '' }, outlets[2], []).score, 5, 'one word, owes nothing');
});

test('suggestions: sure, to check, nothing', () => {
  const lines = [
    { key: 'a', date: '2026-12-02', amount: 200, desc: 'IBG CR RUNCIT ALI MAJU', ref: '' },
    { key: 'b', date: '2026-12-01', amount: 200, desc: 'DUITNOW', ref: 'INV1060' },
    { key: 'c', date: '2026-12-03', amount: 55, desc: 'CASH DEPOSIT', ref: '' },
    { key: 'd', date: '2026-12-03', amount: -10, desc: 'SERVICE CHARGE', ref: '' },
    { key: 'e', date: '2026-12-03', amount: 80, desc: 'X', ref: '', status: 'matched' },
    { key: 'f', date: '2026-12-04', amount: 80, desc: 'MAJU', ref: '' },
  ];
  const S = BM.suggest(lines, outlets, invoices);
  assert.deepEqual(S.map((s) => [s.line.key, s.sure, s.best.map((b) => b.outletId)]),
    [['b', true, ['o2']], ['a', true, ['o1']], ['f', false, ['o1']], ['c', false, []]]);
});

test('the payment recorded', () => {
  const p = BM.payment({ key: 'L1', date: '2026-12-02', amount: 200.004, desc: 'IBG CR RUNCIT ALI MAJU', ref: 'REF77' }, outlets[0], { uid: 'f1', name: 'Fin' }, 'T');
  assert.deepEqual(p, { outletId: 'o1', customer: 'Kedai Runcit Ali Maju', amount: 200, method: 'transfer', ref: 'REF77', date: '2026-12-02',
    notes: 'From the bank statement: IBG CR RUNCIT ALI MAJU', bankLineId: 'L1', repId: 'r1', repName: 'Rep', submittedBy: 'f1', submittedByName: 'Fin',
    source: 'bank_match', status: 'pending_erp', createdAt: 'T' });
  assert.equal(BM.payment({ amount: 5, desc: 'only desc' }, outlets[1], {}, 'T').ref, 'only desc');
});

test('wiring', () => {
  assert.match(read('build.js'), /'js\/bank-match\.js': 'vendor\/bank-match\.js'/);
  assert.match(read('firestore.rules'), /'matchedBy', 'matchedByName', 'matchedAt', 'paymentId', 'outletId'\]\)/);
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/bank-match\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /bankMatch: \(\) => window\.bankMatchPage\(\),/);
  const roles = require('../js/roles.js');
  for (const r of ['finance', 'head_of_accounts']) assert.ok(roles.PORTAL_MODES[r].pages.includes('bankMatch'), r);
});
