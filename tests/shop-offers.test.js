// Shop offers (functions/shop-offers.js, /vendor/shop-offers.js): quantity
// steps and mix and match for the online shop, set in ERP → 🎁 Shop offers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const SO = require('../functions/shop-offers.js');
const S = require('../functions/shop-sync.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const good = { name: 'Frozen mix', kind: 'mix', pids: ['p1', 'p2'], unit: 'CTN', steps: [{ minQty: 10, pct: 2 }, { minQty: 5, off: 5 }], tiers: [] };

test('what an offer needs', () => {
  assert.equal(SO.problem(good), '');
  assert.match(SO.problem({ ...good, name: '' }), /name/);
  assert.match(SO.problem({ ...good, kind: 'x' }), /one product or mix/);
  assert.match(SO.problem({ ...good, kind: 'single' }), /Choose the product/);
  assert.match(SO.problem({ ...good, pids: ['p1'] }), /at least 2/);
  assert.match(SO.problem({ ...good, pids: ['p1', 'p1'] }), /twice/);
  assert.match(SO.problem({ ...good, unit: 'BOX' }), /cartons or pieces/);
  assert.match(SO.problem({ ...good, steps: [] }), /at least one step/);
  assert.match(SO.problem({ ...good, steps: [{ minQty: 5, pct: 60 }] }), /1 to 50%/);
  assert.match(SO.problem({ ...good, steps: [{ minQty: 5, pct: 2 }, { minQty: 5, off: 3 }] }), /no repeats/);
  assert.match(SO.problem({ ...good, steps: [1, 2, 3, 4, 5, 6].map((q) => ({ minQty: q, pct: 1 })) }), /At most 5/);
  assert.match(SO.problem({ ...good, tiers: ['staff'] }), /customer type/);
  assert.match(SO.problem({ ...good, startDate: '2027-02-01', endDate: '2027-01-01' }), /before the start/);
  assert.equal(SO.problem({ ...good, kind: 'single', pids: ['p1'] }), '');
});

test('who sets an offer live, who sends it for approval, who approves', () => {
  assert.equal(SO.startStatus({ role: 'director' }), 'live');
  assert.equal(SO.startStatus({ role: 'admin', erpAdmin: true }), 'live');
  assert.equal(SO.startStatus({ role: 'head_of_sales' }), 'pending');
  assert.equal(SO.startStatus({ role: 'finance' }), '');
  assert.equal(SO.canApprove({ role: 'director' }), true);
  assert.equal(SO.canApprove({ role: 'admin', isOwner: true }), true);
  assert.equal(SO.canApprove({ role: 'head_of_sales' }), false);
  assert.equal(SO.canApprove({ role: 'admin' }), false);
});

test('texts and the shop copy', () => {
  assert.equal(SO.stepsText(good, 'RM'), '5 CTN: RM5.00 off · 10 CTN: 2% off');
  assert.equal(SO.runsOn({ ...good, status: 'live', endDate: '2027-01-01' }, '2027-01-02'), false);
  assert.equal(SO.runsOn({ ...good, status: 'pending' }, '2027-01-01'), false);
  assert.deepEqual(SO.shopDoc({ ...good, status: 'live', tiers: ['member'] }, { p1: 'FB', p2: 'NUG', p3: 'X' }), {
    name: 'Frozen mix', kind: 'mix', skus: ['FB', 'NUG'], unit: 'CTN',
    steps: [{ minQty: 5, off: 5 }, { minQty: 10, pct: 2 }], tiers: ['member'], startDate: '', endDate: '', active: true,
  });
  assert.equal(SO.shopDoc({ ...good, status: 'pending' }, { p1: 'FB' }), null, 'only live ones');
  assert.equal(SO.shopDoc({ ...good, status: 'live' }, {}), null, 'none of the products on the shop');
  assert.match(SO.approvalText({ ...good, createdByName: 'Aminah' }, 'RM').body, /^Aminah: Frozen mix — 5 CTN: RM5\.00 off/);
});

test('a shop order with offers comes into the ERP with the discount', () => {
  const order = { customer: { name: 'A', phone: '0123456789' }, method: 'SELF PICKUP', delivery: {}, items: [{ sku: 'FB', name: 'Fish ball', unit: 'PKT', qty: 10, price: 10 }] };
  const o = S.appOrderFromShop({ shopOrderId: 'x', order: { ...order, subtotal: 100, total: 95, offers: { amount: 5, applied: [{ id: 'o1', name: 'Deal', label: 'RM5.00 off', amount: 5 }] } }, nowMs: 0 });
  assert.deepEqual([o.subtotal, o.total, o.discount.type, o.discount.amount, o.discount.status], [100, 95, 'shop_offer', 5, 'approved']);
  assert.match(o.notes, /Shop offer Deal \(RM5\.00 off\): -5\.00/);
  const both = S.appOrderFromShop({ shopOrderId: 'x', order: { ...order, subtotal: 100, total: 85.5, discount: { code: 'W10', amount: 9.5, label: '10% off' }, offers: { amount: 5, applied: [] } }, nowMs: 0 });
  assert.deepEqual([both.total, both.discount.type, both.discount.amount, both.discount.voucherAmount, both.discount.offerAmount], [85.5, 'voucher+offer', 14.5, 9.5, 5]);
});

test('wiring: rules, server, the ERP page', () => {
  const r = read('firestore.rules');
  assert.match(r, /function _offerSetter\(\) \{ return isStsbERPAdmin\(\) \|\| isStsbDirector\(\); \}/);
  assert.match(r, /match \/stsb_shop_offers\/\{id\} \{/);
  assert.match(r, /request\.resource\.data\.status == 'pending' && !\('approvedBy' in request\.resource\.data\)/);
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.shopOfferWritten = functions\.firestore\.document\(`\$\{erp\.erpCol\('shop_offers'\)\}\/\{id\}`\)\.onWrite\(/);
  assert.match(idx, /if \(before && after && before\.status === after\.status\) return null;/, 'its own sync fields do not loop');
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/shop-offers\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /window\.shopOffersPage = async function\(\)/);
  assert.match(p, /shopOffers: \(\) => window\.shopOffersPage\(\),/);
  assert.match(read('build.js'), /'functions\/shop-offers\.js': 'vendor\/shop-offers\.js',/);
  const roles = read('js/roles.js');
  assert.match(roles, /director: \{ mode: 'director', pages: \[[^\]]*'shopOffers'/);
  assert.match(roles, /head_of_sales: \{ mode: 'saleshead', pages: \[[^\]]*'shopOffers'/);
});
