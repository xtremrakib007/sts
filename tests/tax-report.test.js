const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('../functions/tax-report.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const P = T.period('2026-01_2026-02');
const dayOf = (t) => (t ? new Date(t + 8 * 3600e3).toISOString().slice(0, 10) : ''); // Malaysia day, for the tests
const at = (day) => Date.parse(`${day}T04:00:00Z`);
const line = (o = {}) => ({ qty: 2, lineTotal: 100, promoDiscount: 0, taxCategory: 'sales', taxRate: 10, taxAmount: 10, ...o });
const sale = (o = {}) => ({ id: 's' + Math.random(), status: 'completed', createdAt: at('2026-01-10'), lines: [line()], ...o });

test('periods: the id gives the first and last day; at most 12 months', () => {
  assert.deepEqual(P, { id: '2026-01_2026-02', from: '2026-01', to: '2026-02', firstDay: '2026-01-01', lastDay: '2026-02-28', months: 2 });
  assert.equal(T.period('2024-01_2024-02').lastDay, '2024-02-29', 'leap year');
  assert.equal(T.period('2026-11_2027-02').months, 4);
  assert.equal(T.period('2026-03_2026-02'), null);
  assert.equal(T.period('2026-01_2027-01'), null);
  assert.equal(T.period('2026-13_2026-13'), null);
  assert.equal(T.period('nope'), null);
});

test('the default period is the last finished two-month block', () => {
  assert.equal(T.lastPeriod('2026-12-17'), '2026-09_2026-10');
  assert.equal(T.lastPeriod('2026-03-01'), '2026-01_2026-02');
  assert.equal(T.lastPeriod('2026-02-10'), '2025-11_2025-12');
});

test('till sales are grouped by tax and rate; outside the period and open sales are left out', () => {
  const r = T.posTax({ period: P, dayOf, sales: [
    sale(),
    sale({ lines: [line({ taxCategory: 'service', taxRate: 8, taxAmount: 4, lineTotal: 50 }), line({ taxRate: 0, taxAmount: 0, lineTotal: 30 })] }),
    sale({ lines: [line({ promoDiscount: 20, taxAmount: 8 })] }),
    sale({ createdAt: at('2026-03-01') }),
    sale({ status: 'open' }),
  ] });
  assert.equal(r.sales, 3);
  assert.deepEqual(Object.keys(r.groups).sort(), ['exempt', 'sales:10', 'service:8']);
  assert.equal(r.groups['sales:10'].netValue, 180, 'value is after the promo discount');
  assert.equal(r.groups['sales:10'].netTax, 18);
  assert.equal(r.groups['service:8'].netTax, 4);
  assert.equal(r.groups.exempt.netValue, 30);
});

test('refunds in the period take back their share, line by line, also on older sales', () => {
  const older = sale({ createdAt: at('2025-12-20'), refunds: [{ at: at('2026-01-05'), lines: [{ index: 0, qty: 1 }] }] });
  const later = sale({ refunds: [{ at: at('2026-03-02'), lines: [{ index: 0, qty: 2 }] }] });
  const oldStyle = sale({ status: 'refunded', refundedAt: at('2026-02-01') });
  const r = T.posTax({ period: P, dayOf, sales: [later, oldStyle], refundSales: [older, oldStyle] });
  const g = r.groups['sales:10'];
  assert.equal(r.sales, 2);
  assert.equal(r.refundCount, 2, 'the refund in March is not this period');
  assert.equal(g.refundValue, 150);
  assert.equal(g.refundTax, 15);
  assert.equal(g.netTax, 5);
});

test('an unlinked or unreadable till is reported, not counted as zero sales', () => {
  assert.equal(T.posTax({ period: P, dayOf, linked: false }).linked, false);
  const rep = T.build({ period: P, pos: T.posTax({ period: P, dayOf, error: 'boom' }), erp: T.erpSales({ period: P, dayOf, channelOf: () => 'app' }), company: { sstNo: 'W10' } });
  assert.ok(rep.checks.some((c) => /could not be read/.test(c)));
});

test('ERP: invoices with and without SST, credit notes only for invoiced orders, orders without an invoice net of returns', () => {
  const e = T.erpSales({ period: P, dayOf, channelOf: (o) => o.channel,
    invoices: [
      { orderId: 'o1', date: '2026-01-15', total: 110, sst: 10 },
      { orderId: 'o2', date: '2026-02-01', total: 200 },
      { orderId: 'o3', date: '2026-01-20', total: 500, status: 'void' },
      { orderId: 'o4', date: '2025-12-31', total: 70 },
    ],
    creditNotes: [
      { orderId: 'o2', date: '2026-02-10', amount: 20 },
      { orderId: 'o9', date: '2026-02-10', amount: 15 },
      { orderId: 'o1', date: '2026-03-10', amount: 5 },
    ],
    orders: [
      { id: 'o1', status: 'Delivered', deliveredAt: '2026-01-10T03:00:00Z', total: 110 },
      { id: 'o9', status: 'Delivered', deliveredAt: '2026-01-11T03:00:00Z', total: 80, returnedTotal: 15, channel: 'app' },
      { id: 'o10', status: 'Delivered', deliveredAt: '2026-02-11T03:00:00Z', total: 40, deliveredTotal: 35, channel: 'website' },
      { id: 'o11', status: 'Pending', total: 99, channel: 'app' },
      { id: 'o12', status: 'Delivered', deliveredAt: '2026-03-01T03:00:00Z', total: 99, channel: 'app' },
    ] });
  assert.deepEqual(e.invoices, { count: 2, value: 310, sst: 10, withSst: 1, taxedValue: 100, valueNoSst: 200 });
  assert.deepEqual(e.creditNotes, { count: 1, value: 20, sst: 0 });
  assert.deepEqual(e.orders, { app: { count: 1, value: 65 }, website: { count: 1, value: 35 } });
});

test('the report adds up the return and says what to check', () => {
  const pos = T.posTax({ period: P, dayOf, sales: [sale(), sale({ lines: [line({ taxCategory: 'service', taxRate: 8, taxAmount: 8 })] })] });
  const erp = T.erpSales({ period: P, dayOf, channelOf: () => 'app',
    invoices: [{ orderId: 'a', date: '2026-01-02', total: 300 }],
    orders: [{ id: 'b', status: 'Delivered', deliveredAt: '2026-01-03T03:00:00Z', total: 50 }] });
  const rep = T.build({ period: P, pos, erp, company: { name: 'Sairah' } });
  assert.deepEqual(rep.totals, { salesTax: 10, serviceTax: 8, tax: 18, taxableValue: 200, exemptValue: 350 });
  assert.deepEqual(rep.lines.map((l) => l.label), ['Sales Tax 10%', 'Service Tax 8%']);
  assert.ok(rep.checks.some((c) => /SST registration number/.test(c)));
  assert.ok(rep.checks.some((c) => /Wholesale invoices and orders carried no SST/.test(c)));
  const rows = T.rows(rep);
  assert.deepEqual(rows[0], ['Source', 'Tax and rate', 'Sales (net of refunds)', 'Tax']);
  assert.deepEqual(rows[rows.length - 1], ['', 'Total SST payable', null, 18]);
});

test('wiring: trigger, rules, ERP page and finance access', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.taxReportRefresh = /);
  assert.match(idx, /require\('\.\/tax-report'\)/);
  const rules = read('firestore.rules');
  const block = rules.slice(rules.indexOf('match /stsb_tax_reports/{periodId}'), rules.indexOf('// Bank lines ticked'));
  assert.match(block, /allow read: if isStsbFinanceAdmin\(\)/);
  assert.match(block, /hasOnly\(\['refreshAt', 'refreshBy'\]\)/, 'the client cannot write the report');
  assert.match(block, /allow delete: if false/);
  const erp = read('public/portal/index.html');
  assert.match(erp, /window\.taxReportPage = async function/);
  assert.match(erp, /data-page="taxReport"/);
  assert.match(erp, /taxReport: \(\) => window\.taxReportPage\(\)/);
  assert.match(erp, /'dailyClose', 'taxReport'/);
  assert.match(read('js/roles.js'), /'dailyClose', 'taxReport'/);
});
