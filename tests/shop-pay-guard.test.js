// The online shop asks to pay now (no cash on delivery) when the ERP would
// hold the order anyway: account standing published with the shop credit.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SCR = require('../functions/shop-credit.js');
const shop = require('../functions/shop-sync.js');

const credit = { paymentType: 'credit', creditLimit: 1000, creditTerm: '30' };

test('a credit account in good standing may pay later, up to the room left', () => {
  const a = SCR.accountStatus({ outlet: credit, outstanding: 650.5 });
  assert.equal(a.payLater, true);
  assert.equal(a.reason, '');
  assert.equal(a.room, 349.5);
  assert.equal(SCR.accountStatus({ outlet: credit, outstanding: 1200 }).room, 0);
  assert.equal(SCR.accountStatus({ outlet: { ...credit, creditLimit: 0 } }).room, null, 'no limit');
  assert.equal(SCR.accountStatus({ outlet: { paymentType: 'cash' } }).payLater, true, 'cash outlets as before');
});

test('overdue bills, broken promises, late paying, not approved, supply stopped: pay now', () => {
  const od = { overdueAmount: 420.456, overdueBills: 2, oldest: '2026-11-01' };
  const a = SCR.accountStatus({ outlet: credit, outstanding: 500, overdue: od });
  assert.deepEqual([a.payLater, a.reason, a.overdueAmount, a.overdueBills, a.oldest], [false, 'overdue', 420.46, 2, '2026-11-01']);
  assert.equal(SCR.accountStatus({ outlet: credit, broken: { broken: 3 } }).reason, 'promises');
  assert.equal(SCR.accountStatus({ outlet: credit, slipping: { usual: 5 } }).reason, 'slipping');
  assert.equal(SCR.accountStatus({ outlet: { ...credit, creditStatus: 'pending' } }).reason, 'not_approved');
  assert.equal(SCR.accountStatus({ outlet: { paymentType: 'cash' }, stopped: true }).reason, 'stopped', 'a stop applies to any outlet');
  assert.equal(SCR.accountStatus({ outlet: { paymentType: 'cash' }, overdue: od }).payLater, true, 'terms are for credit outlets');
});

test('paid before delivery: the ERP credit checks do not hold the order', () => {
  assert.equal(SCR.prepaid({ payment: { method: 'online', status: 'paid' } }), true);
  assert.equal(SCR.prepaid({ payment: { method: 'credit', status: 'paid' } }), true);
  assert.equal(SCR.prepaid({ payment: { method: 'online' } }), false);
  assert.equal(SCR.prepaid({ payment: { method: 'qr', status: 'paid' } }), false, 'a QR receipt is checked by a person');
  const base = { customer: { name: 'A', phone: '1' }, method: 'STANDARD DELIVERY', delivery: { address: 'A' },
    items: [{ sku: 'X', name: 'X', qty: 1, price: 10 }], total: 10 };
  const paid = shop.appOrderFromShop({ shopOrderId: 'g1', nowMs: Date.now(), order: { ...base, payment: { method: 'online', status: 'paid' } } });
  assert.equal(paid.prepaid, true);
  const cod = shop.appOrderFromShop({ shopOrderId: 'g2', nowMs: Date.now(), order: { ...base, payment: { method: 'cod' } } });
  assert.equal(cod.prepaid, undefined);
});

test('what marks the account for a fresh look', () => {
  assert.equal(SCR.holdMoves(null, { hold: true }), true);
  assert.equal(SCR.holdMoves({ hold: true, usual: 3 }, { hold: true, usual: 4 }), false);
  assert.equal(SCR.termsMove({ creditLimit: 1000 }, { creditLimit: 2000 }), true);
  assert.equal(SCR.termsMove({ creditLimit: 1000, name: 'a' }, { creditLimit: 1000, name: 'b' }), false);
});

test('wiring: prepaid skips the credit hold; the shop doc carries the account standing', () => {
  const src = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
  assert.match(src, /if \(order\.prepaid === true\) return null;/);
  assert.match(src, /out\.account = SCR\.accountStatus\(\{ outlet, \.\.\.owing, \.\.\.flags, stopped:/);
  for (const t of ['shopCreditFromStops', 'shopCreditFromPayHabits', 'shopCreditFromPromises', 'shopCreditFromOutlets']) {
    assert.match(src, new RegExp(`exports\\.${t} = `));
  }
});
