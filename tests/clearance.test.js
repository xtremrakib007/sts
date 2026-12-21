// Expiry clearance (js/clearance.js = functions/clearance.js) and its wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CL = require('../js/clearance.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('tiers and days', () => {
  assert.deepEqual(CL.config({}).tiers, [{ days: 30, pct: 15 }, { days: 14, pct: 30 }, { days: 7, pct: 50 }]);
  assert.deepEqual(CL.cleanTiers([{ days: 7, pct: 40 }, { days: 0, pct: 10 }, { days: 20, pct: 95 }, { days: 21, pct: '20' }, { days: 7, pct: 60 }]),
    [{ days: 21, pct: 20 }, { days: 7, pct: 40 }], 'sorted, nonsense and repeats dropped');
  assert.equal(CL.config({ auto: 1 }).auto, true);
  assert.equal(CL.daysTo('2027-01-10', '2026-12-31'), 10);
  assert.equal(CL.daysTo('', '2026-12-31'), null);
  const t = CL.config({}).tiers;
  assert.equal(CL.pctFor(31, t), 0, 'not yet');
  assert.equal(CL.pctFor(30, t), 15);
  assert.equal(CL.pctFor(10, t), 30);
  assert.equal(CL.pctFor(0, t), 50, 'last day');
  assert.equal(CL.pctFor(-1, t), null, 'expired: a write-off, not a clearance');
});

test('candidates from what is left of each batch', () => {
  const inventory = [{ id: 'i1', name: 'Fish ball', sku: 'FB1', qty: 50, avgCost: 6, sellingPrice: 9 }, { id: 'i2', name: 'Prawn', qty: 5, costPrice: 20 }];
  const batches = [
    { invId: 'i1', batchNo: 'A', expiryDate: '2027-01-05', qty: 40, receivedAt: '2026-11-01' }, // oldest: 30 already sold
    { invId: 'i1', batchNo: 'B', expiryDate: '2027-03-01', qty: 40, receivedAt: '2026-12-01' },
    { invId: 'i2', batchNo: 'P', expiryDate: '2027-01-02', qty: 5, receivedAt: '2026-12-01' },
  ];
  const products = [{ id: 'p1', name: 'Fish Ball', sku: 'fb1', price: 10 }, { id: 'p2', name: 'prawn', price: 22 }];
  const list = CL.candidates({ inventory, batches, products, today: '2026-12-26', cfg: {} });
  assert.deepEqual(list.map((c) => [c.invId, c.batchNo, c.qty, c.days, c.pct, c.productId]), [['i2', 'P', 5, 7, 50, 'p2'], ['i1', 'A', 10, 10, 30, 'p1']]);
  const fb = list[1];
  assert.equal(fb.price, 10, 'the Sales App price');
  assert.equal(fb.clearPrice, 7);
  assert.equal(fb.belowCost, false);
  assert.equal(list[0].clearPrice, 11);
  assert.equal(list[0].belowCost, true, 'below the cost of 20');
  assert.equal(fb.id, 'i1__A');
  assert.equal(CL.idOf('i9', '', '2027-01-01'), 'i9__exp-2027-01-01');
  assert.deepEqual(CL.candidates({ inventory, batches, products, today: '2026-11-01', cfg: {} }), [], 'nothing near expiry');
});

test('what to do each morning', () => {
  const c = { pct: 30, productId: 'p1' };
  assert.equal(CL.next(null, c, {}), 'propose');
  assert.equal(CL.next(null, c, { auto: true }), 'start');
  assert.equal(CL.next(null, { pct: 30, productId: '' }, { auto: true }), 'propose', 'no product to discount');
  assert.equal(CL.next(null, null, {}), '');
  assert.equal(CL.next({ status: 'live', pct: 15 }, c, {}), 'bump');
  assert.equal(CL.next({ status: 'live', pct: 30 }, c, {}), '');
  assert.equal(CL.next({ status: 'live', pct: 30 }, null, {}), 'end', 'sold or expired');
  assert.equal(CL.next({ status: 'proposed' }, null, {}), 'end');
  assert.equal(CL.next({ status: 'proposed' }, c, { auto: true }), 'start');
  assert.equal(CL.next({ status: 'dismissed' }, c, { auto: true }), '');
});

test('the promotion, the shop price and the message', () => {
  const p = CL.promotion({ id: 'i1__A', name: 'Fish ball', batchNo: 'A', productId: 'p1', expiryDate: '2027-01-05' }, 30, '2026-12-26', { uid: 'w', name: 'Wan' });
  assert.equal(p.type, 'discount');
  assert.equal(p.buyPid, 'p1');
  assert.equal(p.buyQty, 1);
  assert.equal(p.pct, 30);
  assert.equal(p.startDate, '2026-12-26');
  assert.equal(p.endDate, '2027-01-04', 'the day before expiry');
  assert.equal(p.active, true);
  assert.equal(p.clearanceId, 'i1__A');
  assert.match(p.name, /Clearance: Fish ball \(batch A\)/);
  assert.equal(CL.promotion({ expiryDate: '2026-12-26', productId: 'x' }, 50, '2026-12-26', {}).endDate, '2026-12-26', 'never before today');
  assert.equal(CL.promotion({ productId: 'x' }, 200, '2026-12-26', {}).pct, 90);
  // promotions.js accepts it
  const PR = require('../js/promotions.js');
  assert.deepEqual(PR.validate(p), []);
  assert.equal(CL.shopPromo(10, 0, 30), 7);
  assert.equal(CL.shopPromo(10, 6, 30), null, 'a lower promo stays');
  assert.equal(CL.shopPromo(10, 8, 30), 7);
  assert.equal(CL.shopPromo(0, 0, 30), null);
  assert.match(CL.pushText({ name: 'Fish ball', qty: 10, expiryDate: '2027-01-05' }, 30).title, /Fish ball 30% off/);
});

test('wiring: copies, server, rules, ERP', () => {
  assert.equal(read('functions/clearance.js'), read('js/clearance.js'));
  assert.match(read('build.js'), /'js\/clearance\.js': 'vendor\/clearance\.js'/);
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.clearanceDaily = functions\.pubsub\.schedule\('20 6 \* \* \*'\)/);
  assert.match(idx, /exports\.clearanceAction = functions\.firestore\.document\(`\$\{erp\.erpCol\('clearance'\)\}\/\{id\}`\)\.onUpdate/);
  assert.match(idx, /db\(\)\.collection\('promotions'\)\.add\(CL\.promotion\(c, pct, _todayLocal\(\), by\)\)/);
  assert.match(idx, /'director', 'head_of_sales', 'warehouse_manager'\]\.includes\(p\.role\)/);
  const r = read('firestore.rules');
  assert.match(r, /match \/stsb_clearance\/\{id\} \{\s*allow read: if _clearer\(\);\s*allow create, delete: if false;/);
  assert.match(r, /affectedKeys\(\)\.hasOnly\(\['action', 'actionBy', 'actionAt', 'actionPct'\]\)/);
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/clearance\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /clearance: \(\) => window\.clearancePage\(\),/);
  const roles = require('../js/roles.js');
  for (const r2 of ['director', 'head_of_sales', 'warehouse_manager']) assert.ok(roles.PORTAL_MODES[r2].pages.includes('clearance'), r2);
});
