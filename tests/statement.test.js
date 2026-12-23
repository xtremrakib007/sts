// Statement of account (js/statement.js, functions/statement.js): the lines,
// running balance, ageing, printing, the WhatsApp text and the monthly run;
// and where it shows (customer page, ERP, Sales App, server).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../js/statement.js');
require('../js/receipts.js'); // amount in words

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const data = {
  outlet: { name: 'Kedai A', balanceStatus: 'approved', openingBalance: 50, balanceApprovedAt: '2026-07-01', phone: '012-345 6789', portalToken: 'a'.repeat(32) },
  orders: [
    { orderId: 'O1', invoiceNo: 'INV-1', status: 'delivered', total: 100, deliveredAt: '2026-08-10T02:00:00Z', appDocId: 'a1' },
    { orderId: 'O2', invoiceNo: 'INV-2', status: 'delivered', total: 300, deliveredTotal: 250, deliveredAt: '2026-10-05', appDocId: 'a2' },
    { orderId: 'O3', status: 'cancelled', total: 999, deliveredAt: '2026-10-06' },
    { orderId: 'O4', status: 'processing', total: 80, date: '2026-10-20' },
    { orderId: 'O5', status: 'delivered', total: 40, deliveredAt: '2026-10-21T17:30:00Z', appDeleted: true },
  ],
  collections: [
    { collectionId: 'C1', amount: 60, date: '2026-09-01', method: 'Cash' },
    { collectionId: 'C2', amount: 100, date: '2026-10-15', method: 'Bank', orderRef: 'O2', ref: 'TR9' },
    { collectionId: 'C3', amount: 500, date: '2026-10-16', status: 'rejected' },
    { collectionId: 'C4', amount: 70, date: '2026-10-17', status: 'void' },
  ],
  creditNotes: [{ number: 'CN-1', amount: 20, orderId: 'O2', reason: 'damaged', createdAt: '2026-10-10T03:00:00Z' }],
  writeOffs: [
    { status: 'approved', appliedAt: '2026-10-20T01:00:00Z', amount: 10, invoiceNo: 'INV-1' },
    { status: 'approved', amount: 99 },                       // not applied by the server yet
    { status: 'reversed', appliedAt: '2026-10-20T01:00:00Z', amount: 33 },
  ],
};

test('statement: brought forward, every kind of line, running balance, closing', () => {
  const s = S.build({ ...data, from: '2026-10-01', to: '2026-10-31', signed: new Set(['a1']) });
  assert.equal(s.customer, 'Kedai A');
  assert.equal(s.opening, 90, '50 opening + 100 invoiced − 60 paid before the period');
  assert.deepEqual(s.lines.map((l) => [l.day, l.type, l.ref, l.debit, l.credit, l.balance]), [
    ['2026-10-05', 'invoice', 'INV-2', 250, 0, 340],
    ['2026-10-10', 'credit_note', 'CN-1', 0, 20, 320],
    ['2026-10-15', 'payment', 'C2', 0, 100, 220],
    ['2026-10-20', 'write_off', 'W/O INV-1', 0, 10, 210],
  ]);
  assert.equal(s.lines[2].detail, 'Payment · Bank · ref TR9 · for O2');
  assert.deepEqual([s.billed, s.paid, s.closing, s.due, s.advance], [250, 130, 210, 210, 0]);
  // Oldest bills are paid first: the opening balance and INV-1 are cleared.
  assert.deepEqual(s.unpaid.map((u) => [u.ref, u.left, u.age]), [['INV-2', 210, 26]]);
  assert.deepEqual([s.ageing.current, s.ageing.d31, s.ageing.total], [210, 0, 210]);
});

test('statement: a quiet period carries the balance forward and it gets older', () => {
  const q = S.build({ ...data, from: '2027-01-01', to: '2027-01-31' });
  assert.deepEqual([q.opening, q.lines.length, q.closing], [210, 0, 210]);
  assert.deepEqual([q.ageing.current, q.ageing.d31, q.ageing.d61, q.ageing.d90], [0, 0, 0, 210], 'INV-2 is 118 days old by 31 January');
});

test('statement: ageing buckets by age at the end of the period', () => {
  const orders = [
    { orderId: 'A', status: 'delivered', total: 10, deliveredAt: '2026-06-01' },
    { orderId: 'B', status: 'delivered', total: 20, deliveredAt: '2026-08-15' },
    { orderId: 'C', status: 'delivered', total: 30, deliveredAt: '2026-09-15' },
    { orderId: 'D', status: 'delivered', total: 40, deliveredAt: '2026-10-25' },
  ];
  const s = S.build({ orders, from: '2026-10-01', to: '2026-10-31', outlet: { name: 'X' } });
  assert.deepEqual([s.ageing.current, s.ageing.d31, s.ageing.d61, s.ageing.d90, s.ageing.oldestDays], [40, 30, 20, 10, 152]);
  const paidAhead = S.build({ orders: orders.slice(3), collections: [{ amount: 100, date: '2026-10-26' }], from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual([paidAhead.closing, paidAhead.due, paidAhead.advance, paidAhead.unpaid.length], [-60, 0, 60, 0]);
});

test('statement: periods (a month, a range, the usual one, the limits)', () => {
  assert.deepEqual(S.monthRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.equal(S.monthRange('2026-13'), null);
  assert.equal(S.lastMonth('2026-01-01'), '2025-12');
  assert.deepEqual(S.defaultPeriod('2026-01-15'), { from: '2025-11-01', to: '2026-01-15' });
  assert.deepEqual(S.parsePeriod('2026-12', '2026-12-20'), { from: '2026-12-01', to: '2026-12-20' }, 'not past today');
  assert.deepEqual(S.parsePeriod('2026-01-01_2026-02-03', '2026-12-20'), { from: '2026-01-01', to: '2026-02-03' });
  assert.deepEqual(S.parsePeriod('<script>', '2026-12-20'), S.defaultPeriod('2026-12-20'));
  assert.equal(S.periodParam('2026-11-01', '2026-11-30'), '2026-11');
  assert.equal(S.periodParam('2026-10-01', '2026-12-20'), '2026-10-01_2026-12-20');
  assert.equal(S.periodProblem('2026-10-01', '2026-09-01', '2026-12-01'), 'The start is after the end');
  assert.equal(S.periodProblem('2026-02-30', '2026-03-01', '2026-12-01'), 'Choose the dates');
  assert.equal(S.periodProblem('2024-01-01', '2026-01-01', '2026-12-01'), '24 months at most');
  assert.equal(S.periodProblem('2026-10-01', '2026-10-31', '2026-12-01'), '');
  assert.equal(S.day('2026-10-21T17:30:00Z'), '2026-10-22', 'Malaysian day');
});

test('statement: the printed page and the WhatsApp text', () => {
  const s = S.build({ ...data, from: '2026-10-01', to: '2026-10-31', signed: new Set(['a2']) });
  const company = { name: 'Sairah <Trading>', bankName: 'Maybank', bankAcc: '5123', chequePayee: 'SAIRAH TRADING SDN BHD', phone: '05-1' };
  const html = S.html(s, { company, outlet: data.outlet, printed: '2026-11-01', signedUrl: (id) => 'https://x/customer?t=T&sig=' + id });
  assert.match(html, /STATEMENT OF ACCOUNT/);
  assert.match(html, /Sairah &lt;Trading&gt;/, 'escaped');
  assert.match(html, /Balance brought forward/);
  assert.match(html, /Amount due by age/);
  assert.match(html, /Invoices still unpaid/);
  assert.match(html, /href="https:\/\/x\/customer\?t=T&amp;sig=a2">signed copy/);
  assert.match(html, /Please pay to <strong>SAIRAH TRADING SDN BHD<\/strong>, Maybank 5123/);
  assert.match(html, /Two Hundred Ten/i, 'amount in words');
  const many = S.html([{ s, outlet: {} }, { s, outlet: {} }], { company });
  assert.equal((many.match(/class="st"/g) || []).length, 2, 'one page each');
  const t = S.text(s, { link: 'https://x/customer?t=T&stmt=2026-10', sign: 'SAIRAH' });
  assert.match(t, /\*Amount due: RM 210\.00\*/);
  assert.match(t, /View or print: https:\/\/x\/customer\?t=T&stmt=2026-10/);
});

test('statement: monthly WhatsApp only when switched on, owed, reachable', () => {
  const s = S.build({ ...data, from: '2026-10-01', to: '2026-10-31' });
  const base = { outlet: data.outlet, outletId: 'kA', s, link: 'L', sign: 'S', month: '2026-10', normPhone: (p) => String(p).replace(/\D/g, '').replace(/^0/, '60') };
  assert.equal(S.outbox({ ...base, cfg: { enabled: false, events: { statement: true } } }).skip, 'off');
  assert.equal(S.outbox({ ...base, cfg: { enabled: true, events: {} } }).skip, 'event_off', 'off until turned on');
  const on = { enabled: true, events: { statement: true } };
  assert.equal(S.outbox({ ...base, cfg: on, outlet: { ...data.outlet, whatsappOptOut: true } }).skip, 'opted_out');
  assert.equal(S.outbox({ ...base, cfg: on, outlet: { name: 'X' } }).skip, 'no_mobile');
  assert.equal(S.outbox({ ...base, cfg: on, s: { ...s, due: 0 } }).skip, 'nothing_due');
  const ok = S.outbox({ ...base, cfg: on });
  assert.equal(ok.id, 'stmt_kA_2026-10', 'one per outlet and month');
  assert.deepEqual([ok.doc.to, ok.doc.event, ok.doc.status, ok.doc.amount], ['60123456789', 'statement', 'pending', 210]);
  // Sent by hand from the ERP: not tied to the switch; its own id each time.
  const hand = S.outbox({ ...base, cfg: { enabled: true }, monthly: false });
  assert.match(hand.id, /^stmt_kA_2026-10_/);
});

test('the server copy is identical; server, customer page, ERP and Sales App use it', () => {
  assert.equal(read('functions/statement.js'), read('js/statement.js'));
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.statementApi = /);
  assert.match(idx, /exports\.statementMonthly = .*schedule\('20 9 1 \* \*'\)/);
  assert.match(idx, /if \(req\.query\.stmt != null\)/, 'customer page');
  assert.match(idx, /const mayOutlet = \(o\) => who\.office \|\| _stmtRepOf\(o\) === who\.uid;/, 'a rep sees their own outlets only');
  assert.match(idx, /\(cfg\.events \|\| \{\}\)\.statement !== true/, 'monthly run has its own switch');
  const cp = read('public/customer.html');
  assert.match(cp, /function showStatement\(period\)/);
  assert.match(cp, /qs\.get\('sig'\)/, 'signed copy links from the statement');
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/statement\.js(\?v=[0-9a-f]+)?"><\/script>/);
  assert.match(portal, /window\.stmtOpen = async function\(outletId\)/);
  assert.match(portal, /window\.statementsPage = async function\(\)/);
  assert.match(portal, /statements: \(\) => window\.statementsPage\(\)/);
  assert.match(portal, /\['statement', '📄 Monthly statement of account/);
  assert.match(portal, /stmtOpen\('\$\{_esc\(c\.outletId\)\}'\)/, 'from Receivables');
  assert.match(read('build.js'), /'js\/statement\.js': 'vendor\/statement\.js'/);
  const app = read('js/outlets.js');
  assert.match(app, /async function openStatement\(outletId,which\)/);
  assert.match(app, /\['📄','Statement',`openStatement\('\$\{id\}'\)`\]/);
  assert.match(read('index.html'), /<script src="js\/statement\.js"><\/script>/);
});
