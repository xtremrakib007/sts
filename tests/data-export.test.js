// Download all our data: the company's records as one Excel workbook (docs §72).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../functions/data-export.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('every kind the company asked for is a sheet', () => {
  const keys = E.SETS.map((s) => s.key);
  for (const k of ['customers', 'products', 'orders', 'invoices', 'payments', 'stock', 'staff']) assert.ok(keys.includes(k), k);
  for (const s of E.SETS) {
    assert.ok(s.sheet.length <= 31, 'Excel sheet names are at most 31 characters');
    for (const src of s.src) assert.match(src, /^(erp|root):[a-z_]+$/);
  }
  assert.deepEqual(E.SETS.find((s) => s.key === 'staff').src, ['root:users', 'erp:users'], 'Sales App and ERP-only staff');
  assert.deepEqual(E.SETS.find((s) => s.key === 'customers').src, ['root:outlets']);
});

test('cells: numbers, text, dates, nested values; no formulas', () => {
  assert.equal(E.cell(12.5), 12.5);
  assert.equal(E.cell(NaN), '');
  assert.equal(E.cell(null), '');
  assert.equal(E.cell(true), 'yes');
  assert.equal(E.cell('Kedai A'), 'Kedai A');
  assert.equal(E.cell('=HYPERLINK("x")'), '\'=HYPERLINK("x")', 'formula is text');
  assert.equal(E.cell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(E.cell('+60 12-345 6789'), '+60 12-345 6789', 'phone numbers stay');
  assert.equal(E.cell('-5'), '-5');
  const ts = { toDate: () => new Date('2026-12-21T02:00:00Z') };
  assert.equal(E.cell(ts), '2026-12-21T02:00:00.000Z', 'Firestore time');
  assert.equal(E.cell({ a: 1, at: ts, fcmToken: 'x' }), '{"a":1,"at":"2026-12-21T02:00:00.000Z"}', 'nested, secrets dropped');
  assert.equal(E.cell('data:image/jpeg;base64,AAAA'), '[picture]');
  assert.equal(E.cell({ photo: 'data:image/png;base64,AA' }), '{"photo":"[picture]"}');
  const long = E.cell('x'.repeat(40000));
  assert.ok(long.length <= E.MAX + 1, 'fits an Excel cell');
});

test('table: id, known columns first, the rest A–Z, secrets never', () => {
  const rows = E.table([
    { id: 'b', name: 'Beta', phone: '011', zeta: 1, fcmToken: 'T', password: 'p' },
    { id: 'a', name: 'Alpha', alpha: true, pushTokens: ['t'] },
  ], ['name', 'phone', 'missing']);
  assert.deepEqual(rows[0], ['id', 'name', 'phone', 'alpha', 'zeta']);
  assert.deepEqual(rows[1], ['a', 'Alpha', '', 'yes', '']);
  assert.deepEqual(rows[2], ['b', 'Beta', '011', '', 1]);
  for (const k of ['fcmToken', 'password', 'pushTokens', 'pin', 'apiKey', 'otpCode', 'pinHash']) assert.ok(E.SECRET.test(k), k);
  for (const k of ['name', 'phone', 'pinned', 'total', 'shopName']) assert.equal(E.SECRET.test(k), false, k);
});

test('merge by id, first source winning', () => {
  const m = E.merge([[{ id: '1', name: 'root' }], [{ id: '1', name: 'erp' }, { id: '2', name: 'erp only' }], null]);
  assert.deepEqual(m.map((d) => d.name), ['root', 'erp only']);
});

test('order lines, one row each', () => {
  const rows = E.orderLines([
    { id: 'o2', date: '2026-12-02', invoiceNo: 'INV-2', customerName: 'B', status: 'Delivered', items: [{ productId: 'p1', name: 'Milk', qty: 2, price: 5, total: 10 }] },
    { id: 'o1', date: '2026-12-01', outletName: 'A', status: 'Pending', items: [{ pid: 'p2', qty: 1, price: 3, _lineTotal: 2.5, discount: { type: 'amount', value: 0.5, amount: 0.5 } }, { pid: 'p3', qty: 1, free: true }, null] },
    { id: 'o3', items: 'bad' },
  ]);
  assert.equal(rows[0][0], 'orderId');
  assert.equal(rows.length, 4);
  assert.deepEqual(rows[1].slice(0, 6), ['o1', '', '2026-12-01', 'A', 'Pending', 'p2']);
  assert.equal(rows[1][10], 0.5);
  assert.equal(rows[1][11], 2.5);
  assert.equal(rows[2][12], 'yes', 'free goods marked');
  assert.equal(rows[3][11], 10);
});

test('file name', () => {
  assert.equal(E.fileName('Sairah Trading Sdn Bhd', '2026-12-21'), 'sairah-trading-sdn-bhd-data-2026-12-21');
  assert.equal(E.fileName('', '2026-12-21'), 'company-data-2026-12-21');
});

test('ERP Settings: the button, the vendor copy, and what could not be read', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/data-export\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'functions\/data-export\.js': 'vendor\/data-export\.js'/);
  assert.match(portal, /onclick="exportAllData\(\)"/);
  assert.match(portal, /window\.exportAllData = async function/);
  assert.match(portal, /Promise\.allSettled\(set\.src\.map\(_exRead\)\)/, 'a sheet the user cannot read is left out, not the whole file');
  assert.match(portal, /Not included \(you cannot open them\)/);
  assert.match(portal, /E\.orderLines\(docs\)/);
});
