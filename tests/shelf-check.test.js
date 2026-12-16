// Shelf & competitor check (js/shelf-check.js): which products to check,
// the checks before saving, the report, and how the app, the check-out,
// the rules and the ERP use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SC = require('../js/shelf-check.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const PRODUCTS = [{ id: 'oil', name: 'Oil 1L', price: 8 }, { id: 'rice', name: 'Rice 5kg', price: 20 }, { id: 'salt', name: 'Salt', price: 2 }];

test('products to check: what the outlet ordered in the last 90 days, most often first', () => {
  const orders = [
    { date: '2026-12-01', items: [{ pid: 'rice' }, { pid: 'oil' }] },
    { date: '2026-11-20', items: [{ pid: 'oil' }, { pid: 'salt', free: true }] },
    { date: '2026-06-01', items: [{ pid: 'salt' }] },           // too old
    { date: '2026-12-02', status: 'Cancelled', items: [{ pid: 'salt' }] },
    { date: '2026-12-03', items: [{ pid: 'gone' }] },           // no longer a product
  ];
  assert.deepEqual(SC.productsForOutlet(orders, PRODUCTS, '2026-12-15'), [{ pid: 'oil', name: 'Oil 1L' }, { pid: 'rice', name: 'Rice 5kg' }]);
  assert.deepEqual(SC.productsForOutlet([], PRODUCTS, '2026-12-15'), []);
});

test('checks before saving', () => {
  const ok = { outletId: 'o1', items: [{ pid: 'oil', name: 'Oil 1L', status: 'on_shelf', price: '8.90', facings: '3', listPrice: 8 },
    { pid: 'rice', name: 'Rice 5kg', status: 'oos' }],
  competitors: [{ brand: 'Acme', product: 'Oil 1L', price: '7.5', promo: ' Buy 2 free 1 ', isNew: true }, { brand: '', product: '' }], note: ' busy ' };
  assert.match(SC.validate(ok, 0).error, /shelf photo/);
  const r = SC.validate(ok, 2);
  assert.ok(r.check, r.error);
  assert.deepEqual(r.check.items, [{ pid: 'oil', name: 'Oil 1L', status: 'on_shelf', listPrice: 8, price: 8.9, facings: 3 }, { pid: 'rice', name: 'Rice 5kg', status: 'oos' }]);
  assert.deepEqual(r.check.competitors, [{ brand: 'Acme', product: 'Oil 1L', price: 7.5, promo: 'Buy 2 free 1', isNew: true }]);
  assert.equal(r.check.note, 'busy');
  const bad = (patch) => SC.validate({ ...ok, ...patch }, 1).error;
  assert.match(bad({ items: [] }), /at least one/);
  assert.match(bad({ items: [{ pid: 'oil', name: 'Oil 1L', status: '' }] }), /on shelf, out of stock/);
  assert.match(bad({ items: [{ pid: 'oil', name: 'Oil 1L', status: 'on_shelf', facings: 2 }] }), /shelf price/);
  assert.match(bad({ items: [{ pid: 'oil', name: 'Oil 1L', status: 'on_shelf', price: 8, facings: 0 }] }), /facings/);
  assert.match(bad({ items: [{ pid: 'oil', status: 'oos' }, { pid: 'oil', status: 'oos' }] }), /twice/);
  assert.match(bad({ competitors: [{ brand: '', product: 'X' }] }), /brand/);
  assert.match(bad({ competitors: [{ brand: 'Acme', product: 'X', price: '-1' }] }), /not valid/);
  assert.match(SC.validate(ok, 9).error, /Up to/);
});

test('shop closed: a photo and a reason are enough', () => {
  assert.match(SC.validate({ outletId: 'o1', closed: true, note: 'Closed' }, 0).error, /photo of the shop/);
  assert.match(SC.validate({ outletId: 'o1', closed: true, note: '' }, 1).error, /why/);
  assert.deepEqual(SC.validate({ outletId: 'o1', closed: true, note: 'Closed for Friday prayers', items: [{ pid: 'x' }] }, 1).check,
    { closed: true, items: [], competitors: [], note: 'Closed for Friday prayers' });
});

test('the report: out of stock, shelf prices against ours, facings, competitors', () => {
  const checks = [
    { id: 'c1', at: '2026-12-10T10:00:00Z', outletId: 'o1', outletName: 'Kedai A', createdBy: 'r1', createdByName: 'Ali', photos: [{}, {}],
      items: [{ pid: 'oil', name: 'Oil 1L', status: 'on_shelf', price: 9, facings: 4 }, { pid: 'rice', name: 'Rice 5kg', status: 'oos' }],
      competitors: [{ brand: 'Acme', product: 'Oil 1L', price: 7.5, promo: 'Buy 2 free 1', isNew: true }], note: 'Wants a rack' },
    { id: 'c2', at: '2026-12-11T10:00:00Z', outletId: 'o2', outletName: 'Kedai B', createdBy: 'r2', createdByName: 'Siti', photos: [{}],
      items: [{ pid: 'oil', name: 'Oil 1L', status: 'on_shelf', price: 10, facings: 2 }, { pid: 'rice', name: 'Rice 5kg', status: 'on_shelf', price: 21, facings: 1, listPrice: 19 }],
      competitors: [{ brand: 'acme ', product: 'oil 1l', price: 8 }] },
    { id: 'c3', at: '2026-12-12T10:00:00Z', outletId: 'o2', outletName: 'Kedai B', createdBy: 'r2', closed: true, items: [], competitors: [], note: 'Closed' },
  ];
  const s = SC.summary(checks, PRODUCTS);
  assert.equal(s.checks, 3); assert.equal(s.outlets, 2); assert.equal(s.reps, 2); assert.equal(s.closed, 1);
  const rice = s.products.find((p) => p.pid === 'rice');
  assert.equal(rice.oosRate, 50); assert.deepEqual(rice.oosOutlets, ['Kedai A']); assert.equal(rice.listPrice, 20);
  const oil = s.products.find((p) => p.pid === 'oil');
  assert.equal(oil.avgPrice, 9.5); assert.equal(oil.minPrice, 9); assert.equal(oil.maxPrice, 10); assert.equal(oil.markupPct, 19); assert.equal(oil.avgFacings, 3);
  assert.equal(s.products[0].pid, 'rice', 'most out of stock first');
  assert.equal(s.competitors.length, 1, 'same brand and product, whatever the case');
  assert.equal(s.competitors[0].avgPrice, 7.75); assert.equal(s.competitors[0].outlets, 2); assert.equal(s.competitors[0].isNew, true);
  assert.equal(s.newProducts.length, 1); assert.equal(s.promos[0].promos[0].text, 'Buy 2 free 1');
  assert.equal(s.recent[0].id, 'c3'); assert.equal(s.recent[2].photos, 2);
  assert.equal(s.notes.length, 2);
  // Our list price kept on the check when the product list does not have it (the ERP).
  assert.equal(SC.summary(checks).products.find((p) => p.pid === 'rice').listPrice, 19);
  const html = SC.reportHtml(s, (x) => String(x).replace(/</g, '&lt;'), (n) => 'RM' + Number(n).toFixed(2));
  assert.match(html, /Kedai A/); assert.match(html, /RM9\.50/); assert.match(html, /NEW/); assert.match(html, /viewShelfPhotos\('c1'\)/); assert.match(html, /1<\/strong> shop closed/);
});

test('wiring: required at check-out, app screens, rules, ERP', () => {
  const ov = read('js/outlet-visits.js');
  assert.match(ov, /if \(!_open\.shelfCheckId && root\.ShelfCheckUI\)/, 'no check-out without a shelf check');
  assert.match(ov, /checkOut\(`Checked in at \$\{outlet\.name\}`, outletId\)/, 'checking in elsewhere asks for it too');
  assert.match(ov, /markShelfDone/);
  const ui = read('js/shelf-check-ui.js');
  assert.match(ui, /OutletVisits\.markShelfDone\(s\.visit\.id, ref\.id\)/);
  assert.match(ui, /'shelfCheckPhotos'/);
  const html = read('index.html');
  assert.match(html, /<script src="js\/shelf-check\.js"><\/script>\n    <script src="js\/shelf-check-ui\.js"><\/script>/);
  assert.match(html, /id="shelfNav"[^>]*onclick="openShelfReport\(\)/);
  const build = read('build.js');
  assert.match(build, /'js\/shelf-check\.js',/); assert.match(build, /'js\/shelf-check-ui\.js',/);
  assert.match(build, /\|shelf-check\|shelf-check-ui\|/);
  assert.match(build, /'js\/shelf-check\.js': 'vendor\/shelf-check\.js'/);
  assert.match(read('js/boot.js'), /shelfNav/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/shelfChecks\/\{id\}/); assert.match(rules, /match \/shelfCheckPhotos\/\{id\}/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/shelf-check\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /data-page="shelfChecks"/);
  assert.match(portal, /shelfChecks: \(\) => window\.shelfChecks\(\)/);
  assert.match(portal, /ShelfCheck\.reportHtml\(ShelfCheck\.summary\(list\)/);
  assert.match(read('docs/OPERATIONS.md'), /Shelf & competitor check/);
});
