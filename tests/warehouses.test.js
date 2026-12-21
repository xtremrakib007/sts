// Stock per warehouse (functions/stock-ledger.js) and its wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sl = require('../functions/stock-ledger.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const post = (request, inventory, config) => sl.computePosting({ request: { invId: 'x', ...request }, inventory, config, nowIso: 't' });

test('one warehouse: everything is in main, postings as before', () => {
  const inv = { qty: 10, avgCost: 2 };
  assert.deepEqual(sl.warehouseStock(inv), { main: 10 });
  const p = post({ type: 'receipt', qty: 5, unitCost: 2 }, inv);
  assert.deepEqual(p.inventoryPatch, { qty: 15, avgCost: 2, lastMovementAt: 't' }, 'no byWarehouse written');
  assert.equal(p.entry.warehouseId, 'main');
  assert.equal(post({ type: 'count', countedQty: 7, reason: 'c' }, inv).inventoryPatch.qty, 7);
});

test('the main warehouse has the total less the others', () => {
  const inv = { qty: 100, byWarehouse: { kl: 30, pg: 10 } };
  assert.deepEqual(sl.warehouseStock(inv), { kl: 30, pg: 10, main: 60 });
  assert.equal(sl.whQty(inv, 'kl'), 30);
  assert.equal(sl.whQty(inv, ''), 60);
  assert.equal(sl.whQty(inv, 'none'), 0);
});

test('movements in another warehouse change it and the total', () => {
  const inv = { qty: 100, avgCost: 2, byWarehouse: { kl: 30 } };
  const r = post({ type: 'receipt', qty: 20, unitCost: 2, warehouseId: 'kl' }, inv);
  assert.equal(r.inventoryPatch.qty, 120);
  assert.deepEqual(r.inventoryPatch.byWarehouse, { kl: 50 });
  assert.equal(r.entry.warehouseId, 'kl');
  // A count in KL compares with KL's stock, not the total
  const c = post({ type: 'count', countedQty: 25, reason: 'count', warehouseId: 'kl' }, inv);
  assert.equal(c.entry.qty, -5); assert.equal(c.inventoryPatch.qty, 95); assert.deepEqual(c.inventoryPatch.byWarehouse, { kl: 25 });
  assert.equal(sl.movementDelta({ type: 'count', countedQty: 25, warehouseId: 'kl' }, inv), -5);
  // Not more than the warehouse holds, even when the total has enough
  assert.match(post({ type: 'damage', qty: 40, reason: 'x', warehouseId: 'kl' }, inv).error, /Not enough stock in this warehouse: 30/);
  assert.match(post({ type: 'damage', qty: 80, reason: 'x' }, inv).error, /Not enough stock in this warehouse: 70/);
  // Emptying a warehouse removes it from the map
  assert.deepEqual(post({ type: 'damage', qty: 30, reason: 'x', warehouseId: 'kl' }, inv).inventoryPatch.byWarehouse, {});
});

test('transfers move stock; the total, cost and value stay', () => {
  const inv = { qty: 100, avgCost: 2, byWarehouse: { kl: 30 } };
  const t = post({ type: 'transfer', qty: 50, warehouseId: 'main', toWarehouseId: 'kl' }, inv);
  assert.deepEqual(t.inventoryPatch, { byWarehouse: { kl: 80 }, lastMovementAt: 't' });
  assert.deepEqual([t.entry.qty, t.entry.transferQty, t.entry.value, t.entry.qtyAfter], [0, 50, 0, 100]);
  const back = post({ type: 'transfer', qty: 30, warehouseId: 'kl', toWarehouseId: 'pg' }, inv);
  assert.deepEqual(back.inventoryPatch.byWarehouse, { pg: 30 });
  assert.deepEqual(post({ type: 'transfer', qty: 30, warehouseId: 'kl', toWarehouseId: 'main' }, inv).inventoryPatch.byWarehouse, {});
  assert.match(post({ type: 'transfer', qty: 31, warehouseId: 'kl', toWarehouseId: 'main' }, inv).error, /Not enough stock in the warehouse it leaves: 30/);
  assert.equal(sl.validateRequest({ type: 'transfer', invId: 'x', qty: 1, warehouseId: 'kl', toWarehouseId: 'kl' }), 'Choose two different warehouses');
  assert.equal(sl.validateRequest({ type: 'transfer', invId: 'x', qty: 1, toWarehouseId: 'kl' }), null);
  assert.equal(sl.needsApproval({ type: 'transfer', qty: 1000, toWarehouseId: 'kl' }, inv), false);
});

test('deliveries take stock from the order\'s warehouse', () => {
  const inv = { qty: 100, byWarehouse: { kl: 30 } };
  assert.deepEqual(sl.warehousePatch(inv, 'kl', -5), { kl: 25 });
  assert.equal(sl.warehousePatch(inv, 'main', -5), null);
  const fn = read('functions/index.js');
  assert.match(fn, /async function _reconcileStock\(status, items, ordId, eventTime, nowIso, warehouseId = sl\.MAIN_WH\)/);
  assert.match(fn, /const byWh = sl\.warehousePatch\(v, wh, d\.qty\);/);
  assert.match(fn, /cur\.deducted \|\| \{\}\)\.length && cur\.warehouseId \? cur\.warehouseId/, 'stock already taken stays with its warehouse');
  assert.match(fn, /_reconcileStock\(after\.status, stockItems, ordId, eventTime, nowIso, await _orderWarehouse\(after, zid\)\)/);
  assert.match(fn, /x\.zoneIds\.includes\(z\)/);
  assert.match(fn, /exports\.auditTrailWarehouses = _auditTrigger\('Warehouses'\);/);
});

test('rules and ERP screens', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_warehouses\/\{whId\}/);
  assert.match(rules, /'lastMovementAt', 'byWarehouse'\]\)/, 'browsers cannot set stock per warehouse');
  assert.match(rules, /'return_in', 'transfer'\]/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /warehouses: \(\) => window\.warehouses\(\)/);
  assert.match(portal, /warehouse: \['myJobs', (?:'approvals', )?'inventory', 'stockTake', 'warehouses'/);
  assert.match(portal, /type: 'transfer', invId: document\.getElementById\('trItem'\)\.value/);
  assert.match(portal, /warehouseId: _whVal\('smWh'\)/);
  assert.match(portal, /warehouseId: _whVal\('scWh'\)/);
  assert.match(portal, /warehouseId: _whVal\('grnWh'\)/);
  assert.match(portal, /erpSetOrderWarehouse/);
  // One warehouse: the pickers are not shown
  assert.match(portal, /function _whSelect\(id, selected, label = 'Warehouse', onchange = ''\) \{\s*if \(!_whMany\(\)\) return '';/);
});
