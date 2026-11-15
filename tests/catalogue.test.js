const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// Load js/catalogue.js with stand-ins for the app's globals.
function load(products, stock, admin) {
  const src = read('js/catalogue.js');
  const env = new Function('allProducts', '_getStock', '_availableQty', 'fmt', 'isAdmin', 'CATALOGUE_URL',
    src + '; return { _catPrices, _catStock, catalogueShareText };');
  return env(products, (p) => stock[p.sku] || null, (s) => Math.max(0, (s.qty || 0) - (s.reservedQty || 0)),
    (v) => 'RM ' + Number(v).toFixed(2), () => !!admin, 'https://www.stfreshmart.my/');
}

test('native catalogue: carton / pcs prices, availability and ERP stock', () => {
  const C = load([], { T1: { qty: 30, reservedQty: 5, unit: 'ctn' }, T2: { qty: 2, minStock: 5 } });
  assert.deepEqual(C._catPrices({ price: 1.9, ctnSize: 24, ctnPrice: 43 }), { main: 43, per: 'ctn', sub: 'RM 1.90 / pcs · 24 pcs per ctn', size: 24 });
  assert.deepEqual(C._catPrices({ price: 5, unit: 'kg' }), { main: 5, per: 'kg', sub: '', size: 0 });
  assert.deepEqual(C._catStock({ sku: 'X', stockStatus: 'out_of_stock' }), { cls: 'out', label: 'Out of stock', out: true });
  assert.deepEqual(C._catStock({ sku: 'NONE' }), { cls: 'ok', label: 'Available', out: false }, 'no ERP stock visible');
  assert.deepEqual(C._catStock({ sku: 'T1' }), { cls: 'ok', label: '25 ctn left', out: false });
  assert.equal(C._catStock({ sku: 'T2' }).cls, 'low');
  assert.equal(C.catalogueShareText({ name: '100PLUS', price: 1.9, ctnSize: 24, ctnPrice: 43 }),
    '*100PLUS*\nRM 1.90 / pcs\nRM 43.00 / carton (24 pcs)\n\nOrder from your salesman or online: https://www.stfreshmart.my/');
});

test('catalogue page: native products first, online shop as a second tab; everyone can read products', () => {
  const html = read('index.html');
  assert.match(html, /data-tab="products" onclick="catalogueTab\('products'\)">📦 Products/);
  assert.match(html, /data-tab="shop" onclick="catalogueTab\('shop'\)">🌐 Online shop/);
  assert.match(html, /<div id="catGrid" class="cat-grid"><\/div>/);
  assert.match(html, /<div class="moverlay" id="mCatItem"/);
  assert.match(html, /<script src="js\/catalogue\.js"><\/script>/);
  assert.match(read('build.js'), /'js\/catalogue\.js',/);
  assert.match(read('js/ui.js'), /function loadShopWeb\(force\)\{/);
  assert.match(read('firestore.rules'), /_isAdminOrSub\(ud\(\)\) \|\| _isFieldUser\(ud\(\)\) \|\| isPortalUser\(\)/);
});
