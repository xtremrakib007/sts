// POS books: the RsPOS tills' money for a day as one balanced journal
// (functions/pos-books.js), and how it reaches the ERP's books.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const B = require('../functions/pos-books.js');
const A = require('../functions/accounting.js');
const DC = require('../functions/daily-close.js');

const date = '2026-12-17';
const dayOf = (ms) => (ms ? new Date(ms + 8 * 3600e3).toISOString().slice(0, 10) : '');
const at = (h) => new Date(Date.parse(`${date}T00:00:00+08:00`) + h * 3600e3).toISOString();
const ts = (h) => ({ toMillis: () => Date.parse(at(h)) });
const net = (lines) => Object.fromEntries(Object.entries(A.netByAccount(lines)).map(([k, v]) => [k, v]));

test('a till sale: money per method in, sales and SST out', () => {
  const sales = [
    { id: 's1', status: 'completed', createdAt: ts(10), total: 106, tax: 6, paymentMethod: 'cash' },
    { id: 's2', status: 'completed', createdAt: ts(11), total: 53, tax: 3, paymentMethod: 'split', splits: [{ method: 'card', amount: 33 }, { method: 'giftcard', amount: 20, code: 'GC-AAAA-2222' }] },
    { id: 's3', status: 'completed', createdAt: ts(12), total: 10, tax: 0, paymentMethod: 'layby', laybyId: 'L1' },
    { id: 's4', status: 'completed', createdAt: ts(13), total: 40, tax: 0, paymentMethod: 'credit' },
    { id: 'old', status: 'completed', createdAt: ts(-30), total: 99, tax: 0, paymentMethod: 'cash' },
    { id: 'held', status: 'held', createdAt: ts(9), total: 5, paymentMethod: 'cash' },
  ];
  const r = B.dayBooks({ date, dayOf, sales });
  assert.ok(B.balanced(r.lines));
  const n = net(r.lines);
  assert.equal(n[1000], 106, 'cash');
  assert.equal(n[1010], 33, 'card into the bank');
  assert.equal(n[2600], 30, 'gift card spent and layby collected: owed no more');
  assert.equal(n[1150], 40, 'on a POS account');
  assert.equal(n[4000], -200, 'sales net of SST');
  assert.equal(n[2500], -9, 'SST payable');
  assert.equal(r.summary.sales, 4);
});

test('refunds: back by the way they were given, SST back in proportion, store credit owed', () => {
  const sale = { id: 's1', status: 'completed', createdAt: ts(-20), total: 106, tax: 6, paymentMethod: 'cash',
    refunds: [{ at: at(15), amount: 53, byMethod: { store_credit: 53 } }, { at: at(-10), amount: 10, byMethod: { cash: 10 } }] };
  const r = B.dayBooks({ date, dayOf, refundSales: [sale] });
  const n = net(r.lines);
  assert.ok(B.balanced(r.lines));
  assert.equal(n[4100], 50); assert.equal(n[2500], 3); assert.equal(n[2600], -53);
  assert.equal(r.summary.refunds, 1, 'only the refund given that day');
  // The old way: a whole sale refunded, no breakdown
  const whole = { id: 's9', status: 'refunded', createdAt: ts(-40), refundedAt: ts(9), total: 20, tax: 0, paymentMethod: 'ewallet' };
  assert.equal(net(B.dayBooks({ date, dayOf, refundSales: [whole] }).lines)[1010], -20);
});

test('gift cards: sold, goodwill and cancelled; store-credit issues are not counted twice', () => {
  const giftMoves = [
    { type: 'issue', amount: 50, method: 'cash', createdAt: ts(9) },
    { type: 'topup', amount: 20, method: 'card', createdAt: ts(10) },
    { type: 'issue', amount: 15, method: 'goodwill', createdAt: ts(11) },
    { type: 'issue', amount: 30, createdAt: ts(12), saleId: 's1' }, // refund as store credit: in the refund
    { type: 'spend', amount: -10, createdAt: ts(13) }, // in the sale
    { type: 'void', amount: -12, createdAt: ts(14) },
  ];
  const r = B.dayBooks({ date, dayOf, giftMoves });
  const n = net(r.lines);
  assert.ok(B.balanced(r.lines));
  assert.equal(n[1000], 50); assert.equal(n[1010], 20); assert.equal(n[6400], 15);
  assert.equal(n[2600], -73, '50 + 20 + 15 owed, 12 cancelled');
  assert.equal(n[4900], -12, 'a cancelled card is income');
  assert.equal(r.summary.giftCardsSold, 70); assert.equal(r.summary.giftCardsGoodwill, 15);
});

test('layby: payments taken that day, cancellations refunded or kept', () => {
  const laybys = [
    { id: 'L1', status: 'open', payments: [{ amount: 20, method: 'cash', at: at(-30) }, { amount: 30, method: 'duitnow', at: at(10) }] },
    { id: 'L2', status: 'cancelled', refund: 'cash', refundAmount: 25, cancelledAt: ts(16), payments: [{ amount: 25, method: 'cash', at: at(-50) }] },
    { id: 'L3', status: 'cancelled', refund: 'keep', cancelledAt: ts(17), payments: [{ amount: 15, method: 'cash', at: at(-50) }] },
    { id: 'L4', status: 'cancelled', refund: 'store_credit', cancelledAt: ts(17), payments: [{ amount: 40, method: 'cash', at: at(-50) }] },
  ];
  const r = B.dayBooks({ date, dayOf, laybys });
  const n = net(r.lines);
  assert.ok(B.balanced(r.lines));
  assert.equal(n[1010], 30); assert.equal(n[1000], -25); assert.equal(n[4900], -15);
  assert.equal(n[2600], 10, '30 taken, 25 refunded and 15 kept: owed 10 less; store credit stays owed');
  assert.equal(r.summary.laybyTaken, 30);
});

test('returns without a receipt and payments on POS accounts; adjustments are listed, not posted', () => {
  const r = B.dayBooks({ date, dayOf,
    returns: [{ amount: 18, method: 'cash', createdAt: ts(10) }, { amount: 7, method: 'store_credit', createdAt: ts(11) }],
    creditTx: [{ kind: 'payment', amount: 100, method: 'card', createdAt: ts(12) }, { kind: 'payment', amount: 5, createdAt: ts(12) },
      { kind: 'adjustment', amount: 9, customerName: 'Kedai A', reason: 'opening', createdAt: ts(12) }] });
  const n = net(r.lines);
  assert.ok(B.balanced(r.lines));
  assert.equal(n[4100], 25); assert.equal(n[1000], -13); assert.equal(n[2600], -7);
  assert.equal(n[1010], 100); assert.equal(n[1150], -105);
  assert.equal(r.summary.notPosted.length, 1);
});

test('accounting posts the day as kind pos_day with the new accounts', () => {
  assert.equal(A.CHART[2600][1], 'liability'); assert.equal(A.CHART[1150][1], 'asset');
  const day = B.dayBooks({ date, dayOf, sales: [{ id: 'x', status: 'completed', createdAt: ts(10), total: 10, tax: 0, paymentMethod: 'cash' }] });
  const p = A.postingsFor('pos_day', day);
  assert.equal(p.date, date); assert.equal(p.ref, `POS ${date}`);
  assert.deepEqual(p.lines, day.lines);
  assert.equal(A.postingsFor('pos_day', { date, lines: [] }).lines.length, 0);
  // Layby and no-receipt stock movements are cost of sales like a till sale
  for (const type of ['pos_layby', 'pos_layby_cancel', 'pos_return']) {
    const s = A.postingsFor('stock', { type, value: -5, at: at(10), qty: -1 });
    assert.ok(s.lines.some((l) => l.account === 5000), type);
  }
});

test('the daily close shows the books; the server writes and posts them', () => {
  const pb = B.dayBooks({ date, dayOf, giftMoves: [{ type: 'issue', amount: 50, method: 'cash', createdAt: ts(9) }] });
  const rep = DC.build({ date, dayOf, orders: [], collections: [], handovers: [], inventory: [], posSkipped: [], posBooks: pb });
  assert.equal(rep.posBooks.giftCardsSold, 50);
  assert.match(DC.text(rep), /Gift cards sold 50\.00/);
  assert.ok(DC.build({ date, dayOf, orders: [], collections: [], handovers: [], inventory: [], posBooks: { error: 'boom' } }).checks.some((c) => /not posted to the books: boom/.test(c.text)));
  assert.equal(DC.POS_METHODS.credit, 'On account');
  const src = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
  assert.match(src, /exports\.ledgerFromPosBooks = _ledgerTrigger\(`\$\{erp\.erpCol\('pos_books'\)\}\/\{id\}`, 'pos_day'\)/);
  assert.match(src, /\['pos_books', 'pos_day'\]\]/, 'rebuilt with the books');
  assert.match(src, /exports\.posBooksNightly = /);
  assert.match(src, /const books = await _posBooksSafe\(date, reason\)/, 'worked out with the daily close');
  const portal = fs.readFileSync(path.join(__dirname, '../public/portal/index.html'), 'utf8');
  assert.match(portal, /POS takings in the books/);
});
