const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../functions/stock-levels.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('stock-only copy: no cost or value fields', () => {
  const inv = { sku: 'T1', name: 'Tea', unit: 'ctn', qty: 30, reservedQty: 5, minStock: 4, ctnSize: 24,
    costPrice: 1.2, avgCost: 1.1, sellingPrice: 2, reservations: { a: 1 }, supplier: 'X' };
  const d = S.stockLevelDoc(inv, '2026-11-02T00:00:00Z');
  assert.deepEqual(d, { sku: 'T1', name: 'Tea', unit: 'ctn', qty: 30, reservedQty: 5, minStock: 4, ctnSize: 24, updatedAt: '2026-11-02T00:00:00Z' });
  assert.equal(S.stockLevelChanged(inv, { ...inv, costPrice: 9 }), false, 'cost-only edit: no write');
  assert.equal(S.stockLevelChanged(inv, { ...inv, reservedQty: 6 }), true);
  assert.equal(S.stockLevelChanged(null, inv), true);
});

test('wiring: kept in step + rebuilt; every staff role reads it; the app reads it first', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.stockLevelOnWrite = functions\.firestore\.document\(`\$\{erp\.erpCol\('inventory'\)\}\/\{invId\}`\)\.onWrite/);
  assert.match(idx, /exports\.stockLevelsRebuild = functions\.pubsub\.schedule\('every 6 hours'\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stockLevels\/\{invId\} \{\s*allow read: if isSignedIn\(\) && \(_isAdminOrSub\(ud\(\)\) \|\| _isFieldUser\(ud\(\)\) \|\| isStsbStaff\(\)\);\s*allow write: if false;/);
  assert.match(rules, /match \/stsb_inventory\/\{itemId\} \{\s*allow read: if isStsbStaff\(\) \|\| isStsbDirector\(\) \|\| isStsbSalesHead\(\);/, 'ERP records (with costs) stay ERP-only');
  assert.match(read('js/orders.js'), /collection\(window\.__SF\.db, 'stockLevels'\)/);
  assert.doesNotMatch(read('js/catalogue.js'), /!_stockLoaded && isAdmin\(\)/, 'not admins only any more');
});
