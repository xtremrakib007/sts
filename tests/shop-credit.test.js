// Account credit on the online shop (functions/shop-credit.js): the ERP
// works it out from the statement and keeps the shop's copy; shop orders
// paid from credit carry it into the ERP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SCR = require('../functions/shop-credit.js');
const STMT = require('../functions/statement.js');
const shop = require('../functions/shop-sync.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const NOW = '2026-12-23T08:00:00.000Z';

const orders = [
  { orderId: 'INV-1', status: 'delivered', total: 100, date: '2026-12-01' },
  { orderId: 'WEB-A', shopOrderId: 'a', status: 'confirmed', total: 40, creditApplied: 15, date: '2026-12-22' },
  { orderId: 'WEB-B', shopOrderId: 'b', status: 'cancelled', total: 40, creditApplied: 10, date: '2026-12-22' },
];
const collections = [{ amount: 100, date: '2026-12-02', status: 'approved' }];
const creditNotes = [{ number: 'CN-000042', amount: 25, orderId: 'INV-1', reason: 'Damaged', createdAt: '2026-12-10T03:00:00Z' }];

test('credit is the statement advance less credit on orders not delivered yet', () => {
  const statement = STMT.build({ orders, collections, creditNotes, outlet: {}, from: '2026-12-23', to: '2026-12-23' });
  assert.equal(statement.advance, 25, 'paid 100 for a bill of 100, then credited 25');
  const doc = SCR.creditDoc({ statement, orders, creditNotes, nowIso: NOW });
  assert.equal(doc.available, 10, '15 is already used on WEB-A; the cancelled WEB-B uses nothing');
  assert.deepEqual(doc.entries.map((e) => [e.ref, e.amount]), [['WEB-A', -15], ['CN-000042', 25]]);
  assert.equal(SCR.creditDoc({ statement: { advance: 5 }, orders, nowIso: NOW }).available, 0, 'never below 0');
  // Once WEB-A is delivered it is a bill in the statement: the credit is spent there.
  const delivered = orders.map((o) => (o.orderId === 'WEB-A' ? { ...o, status: 'delivered' } : o));
  const s2 = STMT.build({ orders: delivered, collections: [...collections, { amount: 25, date: '2026-12-23' }], creditNotes, outlet: {}, from: '2026-12-23', to: '2026-12-23' });
  assert.equal(SCR.creditDoc({ statement: s2, orders: delivered, creditNotes, nowIso: NOW }).available, 10);
});

test('credit the shop holds is let go once the ERP has the order', () => {
  assert.deepEqual(SCR.stillPending({ a: 15, c: 5, d: 0 }, orders), { c: 5 });
  assert.deepEqual(SCR.stillPending(null, orders), {});
});

test('only changes that can move the credit mark the outlet', () => {
  assert.equal(SCR.orderMoves(null, { outletId: 'o1' }), true);
  assert.equal(SCR.orderMoves({ outletId: 'o1', status: 'confirmed' }, { outletId: 'o1', status: 'confirmed', notes: 'x' }), false);
  assert.equal(SCR.orderMoves({ outletId: 'o1', status: 'confirmed' }, { outletId: 'o1', status: 'delivered' }), true);
  assert.equal(SCR.orderMoves({ status: 'a' }, { status: 'b' }), false, 'no outlet, no account');
});

test('a shop order paid from credit tells the ERP what is left to collect', () => {
  const o = { customer: { name: 'Ali', phone: '0123' }, method: 'STANDARD DELIVERY', delivery: { address: 'A' },
    items: [{ sku: 'X', name: 'X', qty: 2, price: 20 }], total: 40, creditApplied: 15, toPay: 25,
    payment: { method: 'cod' } };
  const app = shop.appOrderFromShop({ shopOrderId: 'abc', order: o, nowMs: Date.parse(NOW) });
  assert.equal(app.creditApplied, 15);
  assert.equal(app.toPay, 25);
  assert.match(app.notes, /Paid from account credit: 15\.00 · collect 25\.00/);
  const full = shop.appOrderFromShop({ shopOrderId: 'abd', order: { ...o, creditApplied: 40, toPay: 0, payment: { method: 'credit', status: 'paid' } }, nowMs: Date.parse(NOW) });
  assert.match(full.notes, /paid in full from account credit.*nothing to collect/);
  assert.equal(shop.appOrderFromShop({ shopOrderId: 'abe', order: { ...o, creditApplied: 0 }, nowMs: Date.parse(NOW) }).creditApplied, undefined);
});

test('wiring: marks, the 2-minute publish, the daily sweep, the ERP order', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /\['credit', _publishShopCredits\]/);
  for (const t of ['shopCreditFromNotes', 'shopCreditFromPayments', 'shopCreditFromWriteOffs', 'shopCreditFromOrders']) assert.match(idx, new RegExp(`exports\\.${t} = `));
  assert.match(idx, /tx\.set\(ref, \{ \.\.\.out, outletId, pending: SCR\.stillPending\(/);
  assert.match(idx, /Date\.now\(\) - 24 \* 3600e3/);
  assert.match(read('functions/erp-sync.js'), /creditApplied: num\(o\.creditApplied\) > 0 \? num\(o\.creditApplied\) : undefined/);
});
