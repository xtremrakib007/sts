// Purchase Manager (js/roles.js) and departments: their own pages, their own
// purchase-order limit (js/approval-matrix.js OWN_LIMITS), the rules and the ERP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const R = require('../js/roles.js');
const AM = require('../js/approval-matrix.js');

test('the Purchase Manager is a role of its own, in Purchasing', () => {
  assert.equal(R.label('purchase_manager', { withShort: true }), 'Purchase Manager (PM)');
  assert.equal(R.department('purchase_manager'), 'Purchasing');
  assert.equal(R.department('warehouse_manager'), 'Warehouse');
  assert.equal(R.PORTAL_MODES.purchase_manager.home, 'hqOrders');
  for (const p of ['suppliers', 'hqOrders', 'reorder', 'supplierPrices']) assert.ok(R.PORTAL_MODES.purchase_manager.pages.includes(p), p);
  for (const p of ['purchaseBills', 'paymentRun', 'stockTake', 'picking']) assert.ok(!R.PORTAL_MODES.purchase_manager.pages.includes(p), `${p} stays with its department`);
  assert.ok(R.assignable('admin', true).includes('purchase_manager'));
  assert.ok(R.OWNER_ONLY.includes('purchase_manager'));
  assert.ok(!R.assignable('sub_admin').includes('purchase_manager'));
});

test('every staff role is in one department, and the picker groups them', () => {
  const all = Object.keys(R.ROLES);
  for (const r of all) assert.ok(R.department(r), `${r} has a department`);
  const seen = Object.values(R.DEPARTMENTS).flat();
  assert.equal(seen.length, new Set(seen).size, 'no role in two departments');
  const html = R.options(['sales_rep', 'purchase_manager', 'finance'], 'purchase_manager');
  assert.match(html, /<optgroup label="Purchasing"><option value="purchase_manager" selected>Purchase Manager \(PM\)<\/option><\/optgroup>/);
  assert.match(R.options(['dic'], 'dic'), /^<option value="dic" selected>/, 'one department: no groups');
});

test('purchase orders: the Purchase Manager places their own up to their limit', () => {
  const pm = { uid: 'p', role: 'purchase_manager', status: 'active', name: 'P' };
  assert.equal(AM.needsApproval({}, 'purchase_order', 10, pm), true, 'no limit set: every one waits');
  const cfg = { purchase_order: { limits: { finance: 1000, purchase_manager: 500 } } };
  assert.equal(AM.needsApproval(cfg, 'purchase_order', 500, pm), false);
  assert.equal(AM.needsApproval(cfg, 'purchase_order', 500.01, pm), true);
  assert.equal(AM.pending(pm, 'now', 'purchase_order').atRole, 'finance', 'above it: Finance decides');
  assert.equal(AM.mayApprove(cfg, 'purchase_order', { amount: 10, requestedBy: 'x', atRole: 'finance' }, pm), false, 'never decides');
  assert.equal(AM.needsApproval(cfg, 'supplier_bill', 10, pm), true, 'only purchase orders');
  const v = AM.validate({ purchase_order: { limits: { finance: 1000, purchase_manager: 300 } } });
  assert.deepEqual(v.errors, []);
  assert.equal(v.cfg.purchase_order.limits.purchase_manager, 300, 'kept when saved');
  assert.ok(AM.describe(cfg, 'purchase_order').some((l) => /purchase_manager \(outside the chain\): places up to 500/.test(l)));
  assert.equal(read('js/approval-matrix.js'), read('functions/approval-matrix.js'));
});

test('the ERP and the rules', () => {
  const portal = read('public/portal/index.html');
  const rules = read('firestore.rules');
  const mp = portal.match(/purchasing: \[([^\]]+)\],\n\};/);
  assert.ok(mp, 'MODE_PAGES.purchasing');
  assert.deepEqual(mp[1].split(',').map((s) => s.trim().replace(/'/g, '')), R.PORTAL_MODES.purchase_manager.pages, 'same pages as js/roles.js');
  assert.match(portal, /head_of_sales: 'saleshead', purchase_manager: 'purchasing' \};/);
  assert.match(portal, /'warehouse_manager', 'purchase_manager'\]\.includes\(_user\?\.role\)/, 'places orders');
  assert.match(portal, /AM\.limitRoles\(kind\)\.concat\(AM\.ownRoles\(kind\)\)/, 'the limit is saved');
  assert.match(rules, /function isStsbPurchaseMgr\(\) \{ return stsbActive\('purchase_manager'\); \}/);
  assert.match(rules, /function _apDirectOk\(kind, amt\) \{\s+return !isStsbAcctAsst\(\) && \(_chCovers\(kind, _chRole\(\), amt\) \|\| _apOwnOk\(kind, amt\)\);/);
  assert.match(rules, /get\('purchase_manager', 0\);\s+return kind == 'purchase_order' && _chRole\(\) == 'purchase_manager'/);
  assert.match(rules, /allow create, update: if isStsbPurchaseMgr\(\);/, 'suppliers');
  assert.match(rules, /'warehouse_manager', 'purchase_manager', 'head_of_sales', 'director'\]\)/, 'only the owner gives the role');
  assert.match(read('index.html'), /'warehouse_manager','purchase_manager','director'/, 'Sales App');
  assert.match(read('functions/index.js'), /'head_of_sales', 'purchase_manager'\];\nfunction _chatEntry/, 'staff chat');
});
