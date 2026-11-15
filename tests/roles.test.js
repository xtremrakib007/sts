const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../js/roles.js');

test('role names: Sub Admin is shown as Regional Manager; new roles', () => {
  assert.equal(R.label('sub_admin'), 'Regional Manager');
  assert.equal(R.label('sub_admin', { withShort: true }), 'Regional Manager (RM)');
  assert.equal(R.label('dic', { withShort: true }), 'Distribution In-charge (DIC)');
  assert.equal(R.label('cashier'), 'Cashier');
  assert.equal(R.label('driver'), 'Driver');
  assert.equal(R.label('delivery_man'), 'Delivery Man');
  assert.equal(R.label('admin', { owner: true }), 'Owner / Super Admin');
  assert.equal(R.label('weird_role'), 'weird role');
});

test('who may give which role', () => {
  assert.deepEqual(R.assignable('sub_admin'), ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier']);
  assert.ok(R.assignable('admin').includes('sub_admin'));
  assert.deepEqual(R.assignable('sales_rep'), []);
  assert.match(R.options(['dic'], 'dic'), /<option value="dic" selected>Distribution In-charge \(DIC\)<\/option>/);
});

test('portal pages per role; rules know the new roles', () => {
  assert.deepEqual(R.PORTAL_MODES.cashier.pages, ['collections', 'invoices', 'hrCashPay']);
  assert.ok(R.PORTAL_MODES.dic.pages.includes('deliveryPlanner'));
  const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  for (const r of ['dic', 'cashier', 'driver']) assert.match(rules, new RegExp(`'${r}'`), r);
});
