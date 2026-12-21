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
  assert.deepEqual(R.PORTAL_MODES.cashier.pages, ['myJobs', 'approvals', 'collections', 'cashHandover', 'invoices', 'hrCashPay']);
  assert.ok(R.PORTAL_MODES.dic.pages.includes('deliveryPlanner'));
  const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  for (const r of ['dic', 'cashier', 'driver']) assert.match(rules, new RegExp(`'${r}'`), r);
});

test('location: every staff role except admins is tracked every 5 minutes and shown on Live Locations', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const tr = read('js/tracking.js');
  assert.match(tr, /const LOC_PING_MS = 5 \* 60 \* 1000;/);
  assert.match(tr, /StaffRoles\.TRACKED\.includes\(CU\.role\)/);
  assert.deepEqual(R.TRACKED, ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'sub_admin']);
  const html = read('index.html');
  assert.match(html, /const FULL_REFRESH = 5 \* 60 \* 1000;/);
  assert.match(html, /llSetTab\('driver',this\)/);
  // GPS is required only for staff whose location is followed
  assert.match(read('js/boot.js'), /if\(!gpsOk && StaffRoles\.TRACKED\.includes\(CU\.role\)\)/);
});

test('cashier and driver see only what they need; admin menu hides for non-admins', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.deepEqual(R.APP_PAGES.cashier, ['attendance', 'collection', 'advances']);
  assert.deepEqual(R.APP_PAGES.driver, ['attendance', 'mytrips', 'advances']);
  const boot = read('js/boot.js');
  assert.match(boot, /querySelectorAll\('\.admin-only'\)\.forEach\(e => e\.style\.display = adminNav \? 'flex' : 'none'\)/);
  const html = read('index.html');
  assert.doesNotMatch(html.match(/page:'outlets'[^\n]*/)[0], /R_CASH/);
  assert.doesNotMatch(html.match(/page:'catalogue'[^\n]*/)[0], /R_ALL|R_CASH|R_DRIVER/);
});

test('My HR is hidden from staff: admins and regional managers only', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  for (const [role, pages] of Object.entries(R.APP_PAGES)) assert.ok(!pages.includes('myhr'), role);
  const html = read('index.html');
  assert.match(html, /\{ page:'myhr',[^\n]*roles:\[\.\.\.R_ADMIN\],/, 'home tile');
  assert.match(html, /<div class="nitem admin-only" style="display:none" onclick='goPage\("myhr"\),closeSidebar\(\)'>/, 'menu item');
  assert.match(read('js/ui.js'), /if\(pg==='myhr'&&!\(isAdmin\(\)\|\|CU\?\.role==='super_admin'\)\)\{showToast\('Access denied','error'\);return;\}/, 'page guard');
});
