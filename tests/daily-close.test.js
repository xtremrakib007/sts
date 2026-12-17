const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../functions/daily-close.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const date = '2026-12-17';
// Malaysia: UTC+8
const dayOf = (ms) => (ms ? new Date(ms + 8 * 3600e3).toISOString().slice(0, 10) : '');
const at = (local) => new Date(Date.parse(local + 'Z') - 8 * 3600e3).toISOString(); // 'YYYY-MM-DDTHH:MM' Malaysia time

const orders = [
  { id: 'ORD-1', date, total: 100, payTerms: 'COD', status: 'Delivered', deliveredAt: at('2026-12-17T15:00'), deliveredTotal: 90 },
  { id: 'ORD-2', date, total: 200, payTerms: 'Credit', status: 'Confirmed' },
  { id: 'ORD-3', date, total: 50, status: 'Cancelled' },
  { id: 'ORD-0', date: '2026-12-16', total: 70, status: 'Delivered', deliveredAt: at('2026-12-17T00:30') }, // yesterday's order, delivered today
  { id: 'ORD-9', date: '2026-12-16', total: 70, status: 'Delivered', deliveredAt: at('2026-12-16T23:30') }, // delivered yesterday
  { id: 'ORD-F', date: '2026-12-15', total: 40, status: 'Failed', failedAt: at('2026-12-17T11:00') },
  { id: 'WEB-AB12', source: 'shop', date, total: 35.5, payTerms: 'COD', status: 'Confirmed' },
  { id: 'WA-77', source: 'whatsapp', date, total: 60, payTerms: 'COD', status: 'Pending', stockUnmatched: ['Old Rice 10kg'] },
  { id: 'ORD-E', source: 'erp', date, total: 500, payTerms: 'Credit', status: 'Confirmed', stockSyncError: 'Stock item not found' },
];

test('each order goes to its channel', () => {
  assert.equal(D.channelOf({}), 'app');
  assert.equal(D.channelOf({ source: 'shop' }), 'website');
  assert.equal(D.channelOf({ source: 'online_shop' }), 'website');
  assert.equal(D.channelOf({ source: 'whatsapp' }), 'whatsapp');
  assert.equal(D.channelOf({ id: 'WA-1' }), 'whatsapp', 'the id gives it away when the source was lost');
  assert.equal(D.channelOf({ source: 'erp' }), 'office');
});

test('orders by channel: ordered that day, cancelled apart, delivered and failed on the day they happened', () => {
  const c = D.ordersByChannel(orders, date, dayOf);
  assert.deepEqual(c.app, { orders: 2, value: 300, cod: 100, credit: 200, cancelled: 1, cancelledValue: 50, delivered: 2, deliveredValue: 160, failed: 1 });
  assert.equal(c.website.value, 35.5);
  assert.equal(c.whatsapp.orders, 1);
  assert.deepEqual([c.office.orders, c.office.credit], [1, 500]);
});

test('POS: the day\'s till sales, split payments, refunds that day (also for older sales)', () => {
  const sales = [
    { id: 's1', status: 'completed', createdAt: { seconds: Date.parse(at('2026-12-17T10:00')) / 1000 }, total: 30, paymentMethod: 'cash', branchId: 'b1' },
    { id: 's2', status: 'completed', createdAt: new Date(at('2026-12-17T12:00')), total: 50, paymentMethod: 'split',
      splits: [{ method: 'cash', amount: 20 }, { method: 'duitnow', amount: 30 }], branchId: 'b1',
      refunds: [{ at: at('2026-12-17T13:00'), amount: 10, byMethod: { cash: 10 } }] },
    { id: 's3', status: 'voided', createdAt: at('2026-12-17T12:00'), total: 999, paymentMethod: 'cash' },
    { id: 's4', status: 'completed', createdAt: at('2026-12-16T21:00'), total: 99, paymentMethod: 'card' },
  ];
  const refundSales = [
    { id: 'old', status: 'refunded', createdAt: at('2026-12-10T10:00'), total: 15, paymentMethod: 'card', refundedAt: at('2026-12-17T09:00') },
    sales[1], // also found by the refund query: counted once
  ];
  const p = D.posDay({ sales, refundSales, date, dayOf });
  assert.equal(p.sales, 2);
  assert.equal(p.gross, 80);
  assert.equal(p.refunds, 25);
  assert.equal(p.refundCount, 2);
  assert.equal(p.net, 55);
  assert.deepEqual(p.byMethod, { cash: 40, duitnow: 30, card: -15 });
  assert.deepEqual(p.branches, { b1: 80 });
  assert.equal(D.posDay({ sales, date, dayOf, linked: false }).sales, 0, 'no link: nothing');
});

test('money: payments by method; each person\'s cash against their handovers', () => {
  const collections = [
    { createdBy: 'drv', createdByName: 'Ali', date, mode: 'Cash', amount: 100, orderId: 'ORD-1' },
    { createdBy: 'drv', date, mode: 'Cash', amount: 50 },
    { createdBy: 'rep', createdByName: 'Siti', date, mode: 'Cash', amount: 80 },
    { createdBy: 'rep', date, mode: 'Cheque', amount: 300 },
    { createdBy: 'rep', date, mode: 'Online Transfer', amount: 40 },
    { createdBy: 'rep', date, mode: 'Cash', amount: 999, status: 'rejected' },
    { createdBy: 'boss', date, mode: 'Cash', amount: 25, source: 'erp' },
    { createdBy: 'drv', date: '2026-12-16', mode: 'Cash', amount: 7 },
  ];
  const handovers = [
    { by: 'drv', byName: 'Ali', date, status: 'short', collected: 150, expected: 140, received: 130, server: { collected: 150, expected: 140 } },
    { by: 'rep', byName: 'Siti', date, status: 'submitted', collected: 60, expected: 60 },
  ];
  const m = D.money({ collections, handovers, date });
  assert.deepEqual(m.byMode.cash, { n: 4, amount: 255 });
  assert.deepEqual(m.byMode.cheque, { n: 1, amount: 300 });
  assert.deepEqual(m.byMode.online, { n: 1, amount: 40 });
  assert.equal(m.officeCash, 25);
  const ali = m.people.find((p) => p.id === 'drv');
  assert.deepEqual([ali.name, ali.collected, ali.handed, ali.expected, ali.received, ali.short, ali.notHanded], ['Ali', 150, 150, 140, 130, 10, 0]);
  const siti = m.people.find((p) => p.id === 'rep');
  assert.deepEqual([siti.collected, siti.waiting, siti.notHanded], [80, 60, 20]);
  assert.deepEqual(m.field, { collected: 230, handed: 210, expected: 200, received: 130, waiting: 60, short: 10, over: 0, notHanded: 20 });
});

test('stock problems: unknown items, sync errors, negative and over-reserved stock, skipped till sales', () => {
  const s = D.stockExceptions({ orders, date, inventory: [
    { id: 'i1', name: 'Sugar', qty: -3 }, { id: 'i2', name: 'Flour', qty: 5, reservedQty: 8 }, { id: 'i3', name: 'Salt', qty: 5, reservedQty: 5 },
    { id: 'i4', name: 'Gone', qty: -1, active: false }],
    posSkipped: [{ productId: 'p9', type: 'sale', skipped: 'no matching ERP stock item', saleId: 's1' }] });
  assert.deepEqual(s.unmatched, [{ id: 'WA-77', outlet: '', items: ['Old Rice 10kg'] }]);
  assert.equal(s.syncErrors[0].id, 'ORD-E');
  assert.deepEqual(s.negative.map((x) => x.name), ['Sugar']);
  assert.deepEqual(s.overReserved.map((x) => x.name), ['Flour']);
  assert.equal(s.posSkipped[0].reason, 'no matching ERP stock item');
  assert.equal(s.count, 5);
});

test('the whole day: totals, cash, checks and the shared text', () => {
  const pos = D.posDay({ sales: [{ id: 's1', status: 'completed', createdAt: at('2026-12-17T10:00'), total: 30, paymentMethod: 'cash' }], date, dayOf });
  const rep = D.build({ date, dayOf, orders, pos, inventory: [], posSkipped: [],
    collections: [{ createdBy: 'drv', date, mode: 'Cash', amount: 100 }, { createdBy: 'boss', date, mode: 'Cash', amount: 25, source: 'erp' }],
    handovers: [{ by: 'drv', date, status: 'ok', collected: 100, expected: 100, received: 100 }],
    cashbook: { bookCash: 500, countedCash: 495, difference: -5, byName: 'Cashier' } });
  assert.deepEqual(rep.channels.map((r) => r.key), ['app', 'website', 'whatsapp', 'office', 'pos']);
  assert.equal(rep.total.value, 300 + 35.5 + 60 + 500 + 30);
  assert.equal(rep.total.orders, 6);
  assert.deepEqual([rep.cash.expected, rep.cash.received, rep.cash.pos], [125, 125, 30]);
  assert.ok(rep.checks.some((c) => c.level === 'bad' && /short by 5\.00/.test(c.text)));
  assert.ok(rep.checks.some((c) => /stock problem/.test(c.text)));
  const t = D.text(rep);
  assert.match(t, /^📊 Daily close 2026-12-17/);
  assert.match(t, /🧾 POS \(RsPOS\): 1 · 30\.00/);
  assert.match(t, /Total: 6 · 925\.50/);
  assert.match(t, /💵 Cash expected 125\.00 · received 125\.00/);
  assert.match(t, /Cash at the tills 30\.00/);
  const noPos = D.build({ date, dayOf, orders: [], collections: [], handovers: [], inventory: [] });
  assert.equal(noPos.channels[4].linked, false);
  assert.ok(!/POS/.test(D.text(noPos)), 'no RsPOS link: no POS line');
  assert.ok(noPos.checks.some((c) => /Cashbook/.test(c.text)), 'reminds to count the cash');
});

test('wired in: server job, ERP page, rules', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.dailyCloseRefresh = /);
  assert.match(idx, /exports\.dailyCloseNightly = /);
  const erp = read('public/portal/index.html');
  assert.match(erp, /window\.dailyClosePage = async function/);
  assert.ok(erp.includes("doc(_db, C('daily_close'), "));
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_daily_close\/\{date\}/);
});
