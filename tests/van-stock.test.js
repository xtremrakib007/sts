// Van stock (js/van-stock.js): which van is whose, van sale stock checks,
// loads, the evening count, and how the app, server, rules and ERP use them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const V = require('../js/van-stock.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const VAN_ITEMS = {
  i1: { name: 'Minyak Masak 1L', sku: 'OIL-1', qty: 24 },
  i2: { name: 'Beras Wangi 5kg', sku: '', qty: 3 },
  i3: { name: 'Gula 1kg', sku: 'SUG-1', qty: 0 },
};

test('the server uses the same rules file', () => {
  assert.equal(read('functions/van-stock.js'), read('js/van-stock.js'));
});

test('a van belongs to one active rep or driver', () => {
  const whs = [{ id: 'main', name: 'Main' }, { id: 'v1', type: 'van', assignedTo: 'rep1' },
    { id: 'v2', type: 'van', assignedTo: 'drv1', active: false }, { id: 'w2', assignedTo: 'rep2' }];
  assert.equal(V.vanFor(whs, 'rep1').id, 'v1');
  assert.equal(V.vanFor(whs, 'drv1'), null, 'switched off');
  assert.equal(V.vanFor(whs, 'rep2'), null, 'not a van');
  assert.equal(V.vanFor(whs, ''), null);
  assert.equal(V.isVan({ type: 'van' }), true);
});

test('van sale: lines match the van by SKU, then by name', () => {
  assert.equal(V.matchItem({ sku: 'oil-1 ', name: 'x' }, VAN_ITEMS), 'i1');
  assert.equal(V.matchItem({ name: ' beras wangi 5KG' }, VAN_ITEMS), 'i2');
  assert.equal(V.matchItem({ name: 'Kopi' }, VAN_ITEMS), null);
  assert.deepEqual(V.shortfall([{ sku: 'OIL-1', qty: 12 }, { name: 'Minyak Masak 1L', qty: 12, free: true }], VAN_ITEMS), [], 'exactly enough, free lines count');
  assert.deepEqual(V.shortfall([{ sku: 'OIL-1', qty: 20 }, { name: 'Minyak Masak 1L', qty: 5 }], VAN_ITEMS),
    [{ name: 'Minyak Masak 1L', need: 25, have: 24 }]);
  assert.deepEqual(V.shortfall([{ name: 'Kopi', qty: 1 }, { sku: 'SUG-1', qty: 1 }], VAN_ITEMS),
    [{ name: 'Kopi', need: 1, have: 0 }, { name: 'Gula 1kg', need: 1, have: 0 }]);
});

test('loads: a van, items, quantities, no duplicates', () => {
  assert.deepEqual(V.validateLoad({ vanId: 'v1', lines: [{ invId: 'i1', name: 'Oil', qty: '12' }, { invId: 'i2', qty: 0 }] }),
    { lines: [{ invId: 'i1', name: 'Oil', qty: 12 }] });
  assert.match(V.validateLoad({ lines: [{ invId: 'i1', qty: 1 }] }).error, /van/);
  assert.match(V.validateLoad({ vanId: 'v1', lines: [] }).error, /at least one/);
  assert.match(V.validateLoad({ vanId: 'v1', lines: [{ qty: 1 }] }).error, /stock item/);
  assert.match(V.validateLoad({ vanId: 'v1', lines: [{ invId: 'i1', qty: 1 }, { invId: 'i1', qty: 2 }] }).error, /twice/);
});

test('evening count: differences, uncounted items count as 0', () => {
  const r = V.countResult(VAN_ITEMS, { i1: 22, i2: 3, i9: 1 });
  assert.deepEqual(r.lines.map((l) => [l.invId, l.expected, l.counted, l.diff]),
    [['i2', 3, 3, 0], ['i9', 0, 1, 1], ['i1', 24, 22, -2]], 'sorted by name');
  const byId = Object.fromEntries(r.lines.map((l) => [l.invId, l]));
  assert.equal(byId.i1.diff, -2);
  assert.equal(byId.i2.diff, 0);
  assert.equal(byId.i9.diff, 1, 'found on the van but not expected');
  assert.equal(byId.i3, undefined, 'nothing expected, nothing counted');
  assert.equal(r.short, 1); assert.equal(r.over, 1);
  assert.equal(V.countResult({ i1: { name: 'A', qty: 5 } }, {}).lines[0].counted, 0);
  assert.deepEqual(V.validateCount({ vanId: 'v1', counted: { i1: '4' } }), { counted: { i1: 4 } });
  assert.match(V.validateCount({ vanId: 'v1', counted: { i1: -1 } }).error, /0 or more/);
  assert.match(V.validateCount({ vanId: 'v1', counted: { i1: '' } }).error, /0 or more/);
  assert.equal(V.statusLabel('pending_receipt').text, 'Waiting for the warehouse');
});

test('wiring: app, server, rules, ERP', () => {
  const html = read('index.html');
  assert.match(html, /<script src="js\/van-stock\.js"><\/script>\s*<script src="js\/van-ui\.js"><\/script>/);
  assert.match(html, /id="myVanNav" style="display:none" onclick="openMyVan\(\),closeSidebar\(\)"/);
  assert.match(html, /id="ordVanWrap" style="display:none"[\s\S]{0,200}id="ordVanSale"/);
  const b = read('build.js');
  assert.match(b, /'js\/van-stock\.js',/); assert.match(b, /'js\/van-ui\.js',/); assert.match(b, /\|van-stock\|van-ui\|/);
  assert.match(read('js/boot.js'), /if \(typeof loadMyVan === 'function'\) loadMyVan\(\);/);
  const orders = read('js/orders.js');
  assert.match(orders, /if\(typeof vanSaleSetup==='function'\)vanSaleSetup\(\);/);
  assert.match(orders, /const vanSale=typeof vanSaleChecked==='function'&&vanSaleChecked\(\);/);
  assert.match(orders, /vanSaleProblem\(\[\.\.\.ordItems,\.\.\._ocFreeItems\(\)\],held\)/);
  assert.match(orders, /\.\.\.\(vanSale\?\{vanSale:true\}:\{\}\),/);
  const fn = read('functions/index.js');
  assert.match(fn, /const VAN = require\('\.\/van-stock'\);/);
  assert.match(fn, /order\.deliveryManId\) \{\s*const van = VAN\.vanFor\(await _warehouses\(\)\.catch\(\(\) => \[\]\), order\.deliveryManId\);/);
  assert.match(fn, /if \(!before && after\.vanSale && \['Pending', 'Confirmed'\]\.includes\(after\.status\)\)/);
  assert.match(fn, /const van = VAN\.vanFor\(await _warehouses\(\), order\.createdBy\);/);
  assert.match(fn, /status: 'Delivered', warehouseId: van\.id/);
  for (const f of ['vanLoad', 'vanStockMirror', 'vanInfoMirror', 'vanCountCreated', 'vanCountReceived']) assert.match(fn, new RegExp(`exports\\.${f} = functions\\.firestore`), f);
  assert.match(fn, /type: 'count', invId: inv\.id, countedQty: got, warehouseId: c\.vanId/);
  assert.match(fn, /type: 'transfer', invId: inv\.id, qty: got, warehouseId: c\.vanId,\s*toWarehouseId: sl\.MAIN_WH/);
  const rules = read('firestore.rules');
  assert.match(rules, /'type', 'assignedTo', 'assignedName', 'vehicleNo'\]\)/);
  assert.match(rules, /match \/stsb_van_loads\/\{loadId\}/);
  assert.match(rules, /match \/van_stock\/\{vanId\} \{[\s\S]{0,300}allow write: if false;/);
  assert.match(rules, /match \/van_counts\/\{countId\}/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /data-page="vans" onclick="goPage\('vans'\)"/);
  assert.match(portal, /window\.vans = async function/);
  assert.match(portal, /addDoc\(collection\(_db, C\('van_loads'\)\)/);
  assert.match(portal, /updateDoc\(doc\(_db, 'van_counts', id\)/);
  assert.match(portal, /'warehouses', 'vans', 'picking'/);
});
