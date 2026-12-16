// Frozen / fresh / others (js/product-storage.js): the storage type on a
// product, the guess for products without one, the top sheet's three groups,
// and where the product forms, the import and the top sheet use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PS = require('../js/product-storage.js');
const PI = require('../js/product-import.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('storage type: set on the product, else guessed from its name and category', () => {
  assert.equal(PS.storageOf({ name: 'Chicken Wings', storage: 'frozen' }), 'frozen');
  assert.equal(PS.storageOf({ name: 'Frozen Nuggets 1kg', storage: 'other' }), 'other', 'what was set wins');
  assert.equal(PS.storageOf({ name: 'Frozen Nuggets 1kg' }), 'frozen');
  assert.equal(PS.storageOf({ name: 'Ayam Beku' }), 'frozen');
  assert.equal(PS.storageOf({ name: 'Ice Cream Cone' }), 'frozen');
  assert.equal(PS.storageOf({ name: 'Yoghurt', category: 'Chilled' }), 'fresh');
  assert.equal(PS.storageOf({ name: 'Fresh Milk 1L' }), 'fresh');
  assert.equal(PS.storageOf({ name: 'UHT Milk 1L' }), 'other', 'UHT milk is not guessed as fresh');
  assert.equal(PS.storageOf({ name: 'Rice 5kg' }), 'other');
  assert.equal(PS.storageOf(null), 'other');
  assert.equal(PS.normalize('Chilled'), 'fresh'); assert.equal(PS.normalize('DRY'), 'other'); assert.equal(PS.normalize('x'), '');
});

test('top sheet groups: frozen, fresh, others, in that order; empty groups left out', () => {
  const lines = [{ name: 'Rice', storage: 'other' }, { name: 'Nuggets', storage: 'frozen' }, { name: 'Sugar', storage: '' }, { name: 'Wings', storage: 'frozen' }];
  const g = PS.groupLoad(lines, (l) => l.storage);
  assert.deepEqual(g.map((x) => [x.type, x.lines.map((l) => l.name)]), [['frozen', ['Nuggets', 'Wings']], ['other', ['Rice', 'Sugar']]]);
  assert.equal(g[0].print, 'FROZEN');
  assert.deepEqual(PS.groupLoad([], () => 'x'), []);
  assert.match(PS.optionsHtml('fresh'), /value="fresh" selected/);
});

test('import: a Storage column sets it; blank keeps the product\'s', () => {
  assert.equal(PI.productField('Storage (frozen/fresh/other)'), 'storage');
  assert.equal(PI.productField('Storage'), 'storage');
  const existing = [{ id: 'p1', name: 'Nuggets', sku: 'N1', storage: 'frozen', price: 10 }, { id: 'p2', name: 'Rice', sku: 'R1', price: 20 }];
  const rows = [
    ['Name', 'SKU', 'Price (RM)', 'Storage (frozen/fresh/other)'],
    ['Nuggets', 'N1', 10, ''],
    ['Rice', 'R1', 20, 'Dry'],
    ['Fish Fillet', 'F1', 15, 'Beku'],
  ];
  const plan = PI.buildImportPlan(rows, existing).plan;
  assert.deepEqual(plan.map((p) => [p.data.name, p.data.storage]), [['Nuggets', 'frozen'], ['Rice', 'other'], ['Fish Fillet', 'frozen']]);
});

test('top sheet: products to load in three groups, on screen and printed', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/product-storage\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /_loadingList\(orders\.filter\(v => v\.status !== 'delivered'\), sizeOf, storeOf\)/);
  assert.match(portal, /_loadingList\(orders, t\.sizeOf, t\.storeOf\)/);
  const pr = portal.slice(portal.indexOf('window.printTopSheet'), portal.indexOf('window.reloadTopSheet = async function() {\n  const date'));
  assert.match(pr, /_loadGroups\(load\)\.map\(g => `<div class="grp"><div class="gh">\$\{g\.print\}/);
  // The loading list carries each product's storage type.
  const src = portal.slice(portal.indexOf('const _prodKey ='), portal.indexOf('const _qtyText ='));
  const _n = (v) => Number(v) || 0;
  const load = new Function('_n', src + '; return _loadingList;')(_n);
  const orders = [{ items: [{ name: 'Nuggets', qty: 2 }, { name: 'Rice', qty: 1 }] }, { items: [{ name: 'Nuggets', qty: 3 }] }];
  const out = load(orders, () => 0, (it) => (it.name === 'Nuggets' ? 'frozen' : 'other'));
  assert.deepEqual(out.map((l) => [l.name, l.qty, l.storage]), [['Nuggets', 5, 'frozen'], ['Rice', 1, 'other']]);
});

test('wiring: product forms in the ERP and the app, export, build', () => {
  const portal = read('public/portal/index.html');
  assert.match(portal, /id="productStorage"/);
  assert.match(portal, /storage: document\.getElementById\('productStorage'\)\.value/);
  assert.match(portal, /category: data\.category, storage: data\.storage, unit: data\.unit/, 'the Sales App catalogue gets it too');
  assert.match(portal, /\['storage', 'Storage \(frozen\/fresh\/other\)'\]/);
  assert.match(read('index.html'), /<script src="js\/product-storage\.js"><\/script>\n    <script src="js\/products\.js"><\/script>/);
  assert.match(read('index.html'), /id="pStorage"/);
  assert.match(read('js/products.js'), /storage:\(document\.getElementById\('pStorage'\)\?\.value\)\|\|''/);
  const build = read('build.js');
  assert.match(build, /'js\/product-storage\.js',/); assert.match(build, /\|product-storage\|/);
  assert.match(build, /'js\/product-storage\.js': 'vendor\/product-storage\.js'/);
});
