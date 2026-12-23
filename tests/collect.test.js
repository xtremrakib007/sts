// Record payment and the collection list (js/collect.js, js/collections.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../js/collect.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const counts = (c) => !['rejected', 'void'].includes(c.erpStatus || c.status || '') && !(c.awaitConfirm === true && (c.erpStatus || c.status) !== 'accepted');

test('what a customer owes, invoice by invoice, oldest first', () => {
  const orders = [
    { _docId: 'd2', id: 'ORD-2', date: '2026-12-10', total: 200 },
    { _docId: 'd1', id: 'ORD-1', date: '2026-11-01', total: 100 },
    { _docId: 'd3', id: 'ORD-3', date: '2026-12-20', total: 50, status: 'Cancelled' },
    { _docId: 'd4', id: 'ORD-4', date: '2026-12-21', total: 80 },
  ];
  // 60 pays the oldest; 80 marked for ORD-4 pays it; a voided one does not count.
  const payments = [{ amount: 60 }, { amount: 80, orderId: 'ORD-4' }, { amount: 500, erpStatus: 'void' }];
  const r = C.openInvoices({ orders, payments, outlet: { balanceStatus: 'approved', openingBalance: 30 }, counts, today: '2026-12-23' });
  assert.deepEqual(r.lines.map((l) => [l.no, l.left, l.paid, l.days]), [['ORD-1', 70, 30, 52], ['ORD-2', 200, 0, 13]]);
  assert.equal(r.total, 270);
  assert.equal(r.credit, 0);
  // The opening balance is the oldest line; written-off debt comes off the oldest too.
  const w = C.openInvoices({ orders, payments: [], outlet: { balanceStatus: 'approved', openingBalance: 30, writtenOff: 40 }, counts, today: '2026-12-23' });
  assert.deepEqual(w.lines.map((l) => [l.key, l.left]), [['d1', 90], ['d2', 200], ['d4', 80]]);
  // Paid more than owed: the rest is paid in advance.
  const adv = C.openInvoices({ orders: [orders[1]], payments: [{ amount: 150 }], counts, today: '2026-12-23' });
  assert.deepEqual([adv.lines.length, adv.total, adv.credit], [0, 0, 50]);
  // A payment for an order paid by its doc id.
  const byDoc = C.openInvoices({ orders, payments: [{ amount: 200, orderDocId: 'd2' }], counts, today: '2026-12-23' });
  assert.deepEqual(byDoc.lines.map((l) => l.no), ['ORD-1', 'ORD-4']);
});

test('ticking invoices fills the amount; how an amount pays them', () => {
  const lines = [{ key: 'a', no: 'ORD-1', left: 70 }, { key: 'b', no: 'ORD-2', left: 200 }, { key: 'c', no: 'ORD-3', left: 30 }];
  assert.equal(C.pickedTotal(lines, ['b', 'c']), 230);
  assert.equal(C.pickedTotal(lines, []), 0);
  // Picked first, then the oldest.
  assert.deepEqual(C.spread(250, lines, ['c']), { lines: [{ key: 'c', no: 'ORD-3', pay: 30, full: true }, { key: 'a', no: 'ORD-1', pay: 70, full: true }, { key: 'b', no: 'ORD-2', pay: 150, full: false }], extra: 0 });
  assert.deepEqual(C.spread(350, lines, []).extra, 50);
  assert.deepEqual(C.spread(20, lines, []).lines, [{ key: 'a', no: 'ORD-1', pay: 20, full: false }]);
});

test('the form: what is missing, per payment method', () => {
  const ok = { outletId: 'o1', amount: 100, method: 'cash', date: '2026-12-23', today: '2026-12-23' };
  assert.equal(C.problem(ok), '');
  assert.equal(C.problem({ ...ok, outletId: '' }), 'Choose the customer');
  assert.equal(C.problem({ ...ok, amount: 0 }), 'Enter the amount received');
  assert.equal(C.problem({ ...ok, method: 'gold' }), 'Choose how the customer paid');
  assert.equal(C.problem({ ...ok, method: 'transfer' }), 'Enter the transfer reference');
  assert.equal(C.problem({ ...ok, method: 'duitnow', ref: 'DN123' }), '');
  assert.equal(C.problem({ ...ok, method: 'cheque', ref: '001234' }), 'Enter the cheque\'s bank');
  assert.equal(C.problem({ ...ok, method: 'cheque', ref: '001234', chequeBank: 'Maybank' }), 'Enter the date on the cheque');
  assert.equal(C.problem({ ...ok, method: 'cheque', ref: '001234', chequeBank: 'Maybank', chequeDate: '2027-01-05' }), '', 'a cheque may be dated ahead');
  assert.equal(C.problem({ ...ok, date: '2026-12-24' }), 'The payment date cannot be in the future');
  assert.match(C.problem({ ...ok, method: 'tng', ref: 'x'.repeat(41) }), /too long/);
});

test('the payment record: method fields only, one invoice → for that order', () => {
  const lines = [{ key: 'opening', no: 'Opening balance', left: 30 }, { key: 'd1', docId: 'd1', no: 'ORD-1', left: 70 }, { key: 'd2', docId: 'd2', no: 'ORD-2', left: 200 }];
  const cash = C.record({ outletId: 'o1', amount: '70', method: 'cash', ref: 'ignored', chequeBank: 'x', date: '2026-12-23', picked: ['d1'], lines });
  assert.deepEqual(cash, { outletId: 'o1', amount: 70, mode: 'Cash', date: '2026-12-23', paymentRef: '', chequeBank: '', chequeDate: '', notes: '', orderId: 'ORD-1', orderDocId: 'd1' });
  const chq = C.record({ outletId: 'o1', amount: 270, method: 'cheque', ref: ' 001234 ', chequeBank: 'Maybank', chequeDate: '2027-01-05', date: '2026-12-23', picked: ['d1', 'd2', 'opening'], lines });
  assert.equal(chq.mode, 'Cheque');
  assert.equal(chq.paymentRef, '001234');
  assert.deepEqual(chq.invoices, ['ORD-1', 'ORD-2']);
  assert.equal(chq.notes, 'For ORD-1, ORD-2');
  assert.equal(chq.orderId, undefined, 'several invoices: the office pays the oldest first');
  assert.equal(C.record({ outletId: 'o1', amount: 5, method: 'tng', ref: 'T1', picked: ['opening'], lines }).orderId, undefined);
  // Every mode is one the rest of the system knows.
  assert.deepEqual(Object.values(C.METHODS).map((m) => m.mode), ['Cash', 'Bank Transfer', 'DuitNow', 'TNG', 'Cheque']);
  for (const [k, m] of Object.entries(C.METHODS)) assert.equal(C.methodOf(m.mode), k);
  assert.equal(C.methodOf('Online Transfer'), 'transfer', 'the delivery screen\'s name');
  assert.equal(C.methodOf('DuitNow QR'), 'duitnow');
});

test('a payment entered twice is caught', () => {
  const rec = { outletId: 'o1', amount: 100, date: '2026-12-23', mode: 'Bank Transfer', paymentRef: 'ab-1234' };
  const others = [
    { id: 'COL-1', outletId: 'o2', amount: 5, date: '2026-12-01', mode: 'Cheque', paymentRef: 'AB1234' },
    { id: 'COL-2', outletId: 'o1', amount: 100, date: '2026-12-23', mode: 'Online Transfer' },
    { id: 'COL-3', outletId: 'o1', amount: 100, date: '2026-12-23', mode: 'Cash' },
    { id: 'COL-4', outletId: 'o1', amount: 100, date: '2026-12-23', mode: 'Bank Transfer', erpStatus: 'void' },
  ];
  assert.deepEqual(C.duplicates(rec, others, counts).map((d) => [d.c.id, d.why]), [['COL-1', 'same reference ab-1234'], ['COL-2', 'same customer, amount and day']]);
  assert.deepEqual(C.duplicates({ ...rec, paymentRef: '12' }, [{ paymentRef: '12' }], counts), [], 'short references are not compared');
});

test('the list: ranges, method, search, days and totals', () => {
  const list = [
    { id: 'COL-A', outletId: 'o1', amount: 100, mode: 'Cash', date: '2026-12-23', createdAt: { seconds: 2 } },
    { id: 'COL-B', outletId: 'o2', amount: 50, mode: 'Cheque', date: '2026-12-23', paymentRef: 'CHQ9', createdAt: { seconds: 5 } },
    { id: 'COL-C', outletId: 'o1', amount: 70, mode: 'Bank Transfer', date: '2026-12-21', erpStatus: 'accepted' },
    { id: 'COL-D', outletId: 'o1', amount: 40, mode: 'DuitNow QR', date: '2026-12-22', awaitConfirm: true },
    { id: 'COL-E', outletId: 'o2', amount: 999, mode: 'Cash', date: '2026-12-22', erpStatus: 'rejected' },
    { id: 'COL-F', outletId: 'o2', amount: 30, mode: 'Cash', date: '2026-11-30' },
  ];
  const nameOf = (id) => ({ o1: 'Kedai Ah Seng', o2: 'Kedai B' })[id];
  const today = '2026-12-23';
  assert.equal(C.rangeStart('week', today), '2026-12-21', 'weeks start on Monday');
  assert.equal(C.rangeStart('month', today), '2026-12-01');
  assert.deepEqual(C.filter(list, { range: 'today', today }).map((c) => c.id), ['COL-A', 'COL-B']);
  assert.deepEqual(C.filter(list, { range: 'week', today }).map((c) => c.id), ['COL-A', 'COL-B', 'COL-C', 'COL-D', 'COL-E']);
  assert.equal(C.filter(list, { range: 'all', today }).length, 6);
  assert.deepEqual(C.filter(list, { range: 'all', method: 'cash', today }).map((c) => c.id), ['COL-A', 'COL-E', 'COL-F']);
  assert.deepEqual(C.filter(list, { q: 'ah seng', today, nameOf }).map((c) => c.id), ['COL-A', 'COL-C', 'COL-D']);
  assert.deepEqual(C.filter(list, { q: 'chq9', today, nameOf }).map((c) => c.id), ['COL-B']);
  assert.deepEqual(C.filter(list, { from: '2026-12-22', to: '2026-12-22', today }).map((c) => c.id), ['COL-D', 'COL-E']);
  const days = C.byDay(C.filter(list, { range: 'week', today }), counts);
  assert.deepEqual(days.map((g) => [g.date, g.count, g.total, g.items.map((c) => c.id)]), [
    ['2026-12-23', 2, 150, ['COL-B', 'COL-A']], ['2026-12-22', 0, 0, ['COL-D', 'COL-E']], ['2026-12-21', 1, 70, ['COL-C']]]);
  assert.deepEqual(C.summary(list, today, counts), { today: 150, todayCount: 2, month: 220, clearing: 50, clearingCount: 1, waiting: 40, waitingCount: 1 });
  assert.deepEqual(['COL-A', 'COL-C', 'COL-D', 'COL-E'].map((id) => C.statusChip(list.find((c) => c.id === id))[0]), ['With the office', 'Accepted', 'Finance to confirm', 'Rejected']);
});

test('slip photo: images only, under the limit', () => {
  const photo = 'data:image/jpeg;base64,' + 'A'.repeat(200);
  assert.deepEqual(C.slipDoc({ photo, colId: 'COL-1', outletId: 'o1', zoneId: 'z1', by: 'u1', byName: 'Ali', at: 't' }), { photo, colId: 'COL-1', outletId: 'o1', zoneId: 'z1', by: 'u1', byName: 'Ali', at: 't' });
  assert.equal(C.slipDoc({ photo: 'data:text/html,hi', colId: 'x' }), null);
  assert.equal(C.slipDoc({ photo: 'data:image/png;base64,' + 'A'.repeat(C.MAX_SLIP), colId: 'x' }), null);
  assert.equal(C.slipDoc({ photo: '', colId: 'x' }), null);
});

test('wired in: app, delivery screen, rules, ERP', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('js/collect.js') > -1 && html.indexOf('js/collect.js') < html.indexOf('js/collections.js'));
  for (const id of ['mColBody', 'mColFoot', 'mColTitle', 'colSummary', 'colList', 'colSrch']) assert.ok(html.includes(`id="${id}"`), id);
  assert.ok(!html.includes('id="colTbody"') && !html.includes('loadOutletPendingBalance'), 'the old table and form are gone');
  const build = read('build.js');
  assert.ok(build.includes("'js/collect.js',") && build.includes('|receipts|receipts-ui|collect|'));
  const col = read('js/collections.js');
  for (const s of ['Collect.openInvoices({', 'Collect.problem({...form,today:todayStr()})', 'Collect.duplicates(_cxRec,_cx.pays,payCounts)', 'id:colId,..._cxRec,',
    "SF.setDoc(SF.doc(SF.db,'collectionSlips',colId),slip)", 'Collect.byDay(cols,payCounts)', 'Collect.byKind(cols,payCounts)']) assert.ok(col.includes(s), s);
  assert.ok(read('js/deliveries.js').includes('Collect.duplicates({paymentRef:ref,'), 'the delivery screen checks the reference');
  assert.ok(read('app.css').includes('.cx-card{'));
  const rules = read('firestore.rules');
  const slip = rules.slice(rules.indexOf('match /collectionSlips/{colId}'));
  assert.match(slip, /hasOnly\(\['photo', 'colId', 'outletId', 'zoneId', 'by', 'byName', 'at'\]\)/);
  assert.match(slip, /photo\.size\(\) <= 450000/);
  assert.match(slip.slice(0, 1200), /allow update, delete: if false;/);
  const sync = read('functions/erp-sync.js');
  assert.ok(sync.includes("slip: c.hasSlip === true ? true : undefined") && sync.includes('chequeBank: c.chequeBank'));
  const erp = read('public/portal/index.html');
  assert.ok(erp.includes('window.viewCollectionSlip = async function(colId)') && erp.includes("onclick=\"viewCollectionSlip('"));
});

test('calendar days', () => {
  assert.equal(C.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(C.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(C.rangeStart('week', '2027-01-01'), '2026-12-28');
  assert.equal(C.addDays('x', 1), '');
});

test('Collection tiles: cash, cheque, online and QR over the dates; a tap lists who submitted it and the invoices', () => {
  const pays = [
    { id: 'C1', mode: 'Cash', amount: 100, date: '2026-12-01', orderId: 'INV-1' },
    { id: 'C2', mode: 'Cheque', amount: 50.5, date: '2026-12-02', invoices: ['INV-2', 'INV-3'] },
    { id: 'C3', mode: 'Bank Transfer', amount: 20, date: '2026-12-03' },
    { id: 'C4', mode: 'DuitNow', amount: 10, date: '2026-12-04' },
    { id: 'C5', mode: 'TNG', amount: 5, date: '2026-12-05' },
    { id: 'C6', mode: 'Cash', amount: 999, date: '2026-12-05', status: 'void' },
    { id: 'C7', mode: 'Cash', amount: 1, date: '2026-12-06', hold: true },
  ];
  assert.deepEqual(Object.keys(C.KINDS), ['cash', 'cheque', 'online', 'qr']);
  const k = C.byKind(pays, (c) => !c.hold);
  assert.deepEqual(Object.fromEntries(Object.entries(k).map(([n, g]) => [n, [g.total, g.count]])), { cash: [100, 1], cheque: [50.5, 1], online: [20, 1], qr: [15, 2] });
  assert.deepEqual(k.qr.items.map((c) => c.id), ['C5', 'C4'], 'newest first');
  assert.deepEqual(C.invoiceRefs(pays[0]), ['INV-1']);
  assert.deepEqual(C.invoiceRefs(pays[1]), ['INV-2', 'INV-3']);
  assert.deepEqual(C.invoiceRefs(pays[2]), []);
  const html = read('index.html');
  const page = html.slice(html.indexOf('id="pageCollection"'), html.indexOf('id="pageReports"'));
  assert.ok(!page.includes('colChips'), 'no quick-filter chips');
  const col = read('js/collections.js');
  assert.ok(!/cx-chip|Collect\.RANGES|Collect\.METHODS\)/.test(col.slice(0, col.indexOf('// ── Record payment'))), 'no range or method chips');
  assert.ok(!/No payments \$\{/.test(col) && !col.slice(0, col.indexOf('// ── Record payment')).includes('cx-empty">No payments ${'), 'no empty-state button');
  assert.match(col, /onclick="colKindOpen\('\$\{k\}'\)"/);
  assert.ok(col.includes('Collect.invoiceRefs(c)') && col.includes("c.createdBy===CU.uid?'you'"));
  assert.ok(read('app.css').includes('#mColKind .ck-row'));
});

test('Collection: every outlet sits in a bordered box', () => {
  const css = read('app.css');
  assert.match(css, /#pageCollection \.dues-row\{border:1\.5px solid var\(--bdr\);border-radius:var\(--r2\)/);
  assert.match(css, /#mColKind \.ck-row\{border:1\.5px solid var\(--bdr\);border-radius:var\(--r2\)/);
});
