// Price changes with notice (js/price-notice.js = functions/price-notice.js) and wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PN = require('../js/price-notice.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const T = '2026-12-21';

test('checks on a planned change', () => {
  const ok = { productId: 'p1', oldPrice: 5, newPrice: 5.5, effectiveDate: '2027-01-05' };
  assert.equal(PN.problem(ok, T), '');
  assert.match(PN.problem({ ...ok, productId: '' }, T), /product/);
  assert.match(PN.problem({ ...ok, newPrice: 0 }, T), /new price/);
  assert.match(PN.problem({ ...ok, newPrice: 5 }, T), /same/);
  assert.match(PN.problem({ ...ok, effectiveDate: T }, T), /after today/);
  assert.match(PN.problem({ ...ok, effectiveDate: '2027-12-01' }, T), /180 days/);
  assert.deepEqual(PN.config({}), { noticeDays: 7, lang: 'en', lookbackDays: 90 });
  assert.equal(PN.config({ noticeDays: 99 }).noticeDays, 30);
});

test('what is due today', () => {
  const ch = [
    { id: 'a', status: 'scheduled', effectiveDate: '2026-12-28' }, // 7 days: notice today
    { id: 'b', status: 'scheduled', effectiveDate: '2026-12-29' }, // 8 days: not yet
    { id: 'c', status: 'scheduled', effectiveDate: '2026-12-25', noticeSentAt: 'x' }, // already told
    { id: 'd', status: 'scheduled', effectiveDate: '2026-12-21' }, // today: change it
    { id: 'e', status: 'scheduled', effectiveDate: '2026-12-23', notify: false }, // no notice wanted
    { id: 'f', status: 'cancelled', effectiveDate: '2026-12-21' },
  ];
  const d = PN.due(ch, T, {});
  assert.deepEqual(d.notify.map((x) => x.id), ['a']);
  assert.deepEqual(d.apply.map((x) => x.id), ['d']);
  assert.deepEqual(PN.due(ch, T, { noticeDays: 0 }).notify, []);
});

test('who to tell and what to say', () => {
  const orders = [
    { outletId: 'o1', date: '2026-12-01', items: [{ pid: 'p1' }, { pid: 'p2' }] },
    { outletId: 'o1', date: '2026-12-10', items: [{ pid: 'p1' }] },
    { outletId: 'o2', date: '2026-08-01', items: [{ pid: 'p1' }] }, // too long ago
    { outletId: 'o3', date: '2026-12-01', status: 'Cancelled', items: [{ pid: 'p1' }] },
    { outletId: 'o4', date: '2026-12-01', items: [{ productId: 'p2' }, { pid: 'p9' }] },
  ];
  assert.deepEqual(PN.buyers(orders, ['p1', 'p2'], T), { o1: ['p1', 'p2'], o4: ['p2'] });
  const list = [{ productName: 'Fish ball 1kg', oldPrice: 9, newPrice: 9.5, unit: 'pkt', effectiveDate: '2027-01-05' }];
  const en = PN.message({ contact: 'Ali' }, list, 'ST Fresh Mart', 'en');
  assert.match(en, /^Hi Ali,/);
  assert.match(en, /• Fish ball 1kg: RM 9\.00 → RM 9\.50 \/ pkt from 5 Jan/);
  assert.match(en, /— ST Fresh Mart$/);
  const ms = PN.message({ name: 'Kedai' }, list, 'X', 'ms');
  assert.match(ms, /Hai Kedai/);
  assert.match(ms, /mulai 5 Jan/);
  assert.match(PN.message({}, list, 'X', 'both'), /Hi there[\s\S]*—[\s\S]*Hai there/);
});

test('the order screen tag', () => {
  const ch = [
    { productId: 'p1', status: 'scheduled', effectiveDate: '2027-01-10', oldPrice: 5, newPrice: 6 },
    { productId: 'p1', status: 'scheduled', effectiveDate: '2027-01-03', oldPrice: 5, newPrice: 5.5 },
    { productId: 'p2', status: 'scheduled', effectiveDate: '2027-02-01', oldPrice: 5, newPrice: 4 },
    { productId: 'p3', status: 'applied', effectiveDate: '2027-02-01', oldPrice: 5, newPrice: 4 },
    { productId: 'p4', status: 'scheduled', effectiveDate: T, oldPrice: 5, newPrice: 4 },
  ];
  const u = PN.upcoming(ch, T);
  assert.deepEqual(Object.keys(u).sort(), ['p1', 'p2']);
  assert.equal(PN.tag(u.p1), '⬆️ RM 5.50 from 3 Jan');
  assert.equal(PN.tag(u.p2), '⬇️ RM 4.00 from 1 Feb');
  assert.equal(PN.tag(null), '');
});

test('wiring', () => {
  assert.equal(read('functions/price-notice.js'), read('js/price-notice.js'));
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.priceChangeDaily = functions\.pubsub\.schedule\('5 7 \* \* \*'\)/);
  assert.match(idx, /db\(\)\.doc\(`waOutbox\/\$\{id\}`\)\.create\(\{ to, text: PN\.message\(o, list, company, cfg\.lang\), event: 'priceNotice'/);
  const r = read('firestore.rules');
  assert.match(r, /match \/stsb_price_changes\/\{id\} \{/);
  assert.match(r, /request\.resource\.data\.status == 'cancelled' && request\.resource\.data\.cancelledBy == request\.auth\.uid;/);
  const o = read('js/orders.js');
  assert.match(o, /\$\{_ocPriceSoonTag\(p\.id\)\}/);
  assert.match(o, /await _ocLoadPriceSoon\(\);/);
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/price-notice\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /priceChanges: \(\) => window\.priceChangesPage\(\),/);
  assert.doesNotMatch(p, /badge-amber/);
  const roles = require('../js/roles.js');
  for (const r2 of ['director', 'head_of_sales']) assert.ok(roles.PORTAL_MODES[r2].pages.includes('priceChanges'), r2);
});
