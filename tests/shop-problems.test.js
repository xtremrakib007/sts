// Problems customers report on online-shop orders, in the ERP
// (functions/shop-problems.js): fetched from the shop, accepted as a credit
// (a return for a second admin) or free replacements, or turned down.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SP = require('../functions/shop-problems.js');
const RT = require('../functions/returns.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const NOW = '2026-12-23T02:00:00.000Z';

const shopDoc = {
  orderId: 'abc123xyz9', orderRef: 'WEB-ABC123XYZ9', erpOrderId: 'WEB-ABC123XYZ9',
  customer: { name: 'Kedai Ali', phone: '012-3456789' },
  lines: [
    { sku: 'FB-1', name: 'Fish ball 1kg', unit: 'PKT', qty: 2, pieces: 2, price: 12.5, reason: 'damaged' },
    { sku: 'FB-1', name: 'Fish ball 1kg', unit: 'CTN', byCarton: true, qty: 1, pieces: 12, price: 140, reason: 'expired' },
    { sku: 'ERP-P9', name: 'Prawn', unit: 'PKT', qty: 1, pieces: 1, price: 40, reason: 'missing' },
  ],
  resolution: 'refund', note: 'Box was wet', value: 205,
  photos: [{ path: 'problems/a.jpg', url: 'https://firebasestorage.googleapis.com/x' }, { url: 'javascript:alert(1)' }],
  status: 'new',
};
const erpOrder = {
  orderId: 'WEB-ABC123XYZ9', status: 'delivered', outletId: 'o1', customer: 'Kedai Ali',
  items: [
    { name: 'Fish ball 1kg', sku: 'fb-1', productId: 'p1', qty: 30, price: 12.5, total: 375 },
    { name: 'Prawn', sku: '', productId: 'p9', qty: 3, price: 40, total: 120 },
  ],
};

test('the ERP copy keeps the report, only https photo links, status open', () => {
  const p = SP.erpProblemDoc(shopDoc, 'P1', NOW);
  assert.equal(p.status, 'open');
  assert.equal(p.erpOrderId, 'WEB-ABC123XYZ9');
  assert.deepEqual(p.photos, ['https://firebasestorage.googleapis.com/x']);
  assert.equal(p.lines[1].pieces, 12);
  assert.equal(SP.erpProblemDoc({ ...shopDoc, resolution: 'cash' }, 'P1', NOW).resolution, 'refund');
});

test('a credit: one return line per ERP line, in pieces, written off; priced by the returns rules', () => {
  const p = SP.erpProblemDoc(shopDoc, 'P1', NOW);
  const r = SP.returnLines(p, erpOrder);
  assert.deepEqual(r.lines, [
    { line: 0, qty: 14, condition: 'damaged' },
    { line: 1, qty: 1, condition: 'damaged' },
  ]);
  const priced = RT.priceReturn({ ret: { lines: r.lines, reason: SP.returnReason(p) }, order: erpOrder });
  assert.equal(priced.error, undefined);
  assert.equal(priced.amount, 14 * 12.5 + 40);
  assert.match(SP.returnReason(p), /WEB-ABC123XYZ9: Fish ball 1kg 2 PKT: Damaged; .* — Box was wet/);
  assert.match(SP.returnLines({ ...p, lines: [{ sku: 'NOPE', name: 'Nope', qty: 1 }] }, erpOrder).error, /Nope is not on order/);
  assert.match(SP.returnLines(p, null).error, /not in the ERP/);
});

test('replacements: a free order on the same customer, not tied to the original shop order', () => {
  const p = SP.erpProblemDoc({ ...shopDoc, resolution: 'replace' }, 'P1abcdefghij', NOW);
  const appOrder = { id: 'WEB-ABC123XYZ9', shopOrderId: 'abc123xyz9', outletId: 'o1', outletName: 'Kedai Ali', zoneId: 'z1',
    customer: { name: 'Kedai Ali', phone: '012-3456789' }, deliveryAddress: '1 Jalan A', deliveryMethod: 'STANDARD DELIVERY',
    items: [{ pid: 'p1', name: 'Fish ball 1kg', sku: 'fb-1', qty: 30, price: 12.5, ctnSize: 12 }, { pid: 'p9', name: 'Prawn', qty: 3, price: 40 }] };
  const o = SP.replacementAppOrder({ appOrder, problem: p, problemId: 'P1abcdefghij', lines: SP.returnLines(p, erpOrder).lines,
    by: { uid: 'a1', name: 'Siti' }, day: '2026-12-23', nowIso: NOW });
  assert.equal(o.id, 'RPL-P1ABCDEFGH');
  assert.equal(o.source, 'shop_replacement');
  assert.equal(o.shopOrderId, undefined, 'a status change must not reach the original shop order');
  assert.equal(o.total, 0);
  assert.deepEqual(o.items.map((i) => [i.name, i.qty, i.price]), [['Fish ball 1kg', 14, 0], ['Prawn', 1, 0]]);
  assert.equal(o.outletId, 'o1');
  assert.equal(o.approvedByName, 'Siti');
  assert.ok(!Object.values(o).includes(undefined));
});

test('each ERP state shows on the shop; the customer hears the decision', () => {
  const p = SP.erpProblemDoc(shopDoc, 'P1', NOW);
  assert.deepEqual(SP.shopPatch(p, { status: 'new' }), { status: 'received' });
  assert.equal(SP.shopPatch(p, { status: 'received' }), null);
  const done = { ...p, status: 'done', creditNoteNo: 'CN-000042', creditAmount: 215 };
  assert.deepEqual(SP.shopPatch(done, { status: 'accepted' }), { status: 'done', creditNoteNo: 'CN-000042', creditAmount: 215 });
  assert.match(SP.customerMessage(done, 'Sairah Trading', (v) => 'RM ' + v.toFixed(2)), /credited RM 215\.00 .*CN-000042/);
  const rej = { ...p, status: 'rejected', decisionNote: 'Photo shows a different product' };
  assert.equal(SP.shopPatch(rej, {}).decisionNote, 'Photo shows a different product');
  assert.match(SP.customerMessage(rej, 'Sairah'), /could not accept it: Photo shows a different product/);
  assert.match(SP.customerMessage({ ...p, status: 'done', replacementOrderNo: 'RPL-1' }, 'Sairah'), /replacements at no charge \(order RPL-1\)/);
  assert.equal(SP.customerMessage({ ...p, status: 'accepted' }, 'Sairah'), '');
});

test('the return settles the report: credit note, turned down, failed', () => {
  assert.deepEqual(SP.fromReturn({ status: 'posted', creditNoteNo: 'CN-1', amount: 9.999 }), { status: 'done', creditNoteNo: 'CN-1', creditAmount: 10 });
  assert.equal(SP.fromReturn({ status: 'rejected', decisionNote: 'No' }).status, 'rejected');
  assert.match(SP.fromReturn({ status: 'failed', error: 'Only delivered orders can be returned' }).error, /delivered/);
  assert.equal(SP.fromReturn({ status: 'approved' }), null);
});

test('wiring: fetched with the shop extras, decided in ERP → Returns, rules', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /\['problems', _importShopProblems\]/);
  assert.match(idx, /exports\.shopProblemDecision = functions\.firestore\.document\(`\$\{erp\.erpCol\('shop_problems'\)\}\/\{id\}`\)\.onUpdate/);
  assert.match(idx, /exports\.shopProblemReturn = /);
  // A credit goes through the two-admin returns flow; replacements skip the price check.
  assert.match(idx, /source: 'shop', shopProblemId: id/);
  assert.match(idx, /const shopPriced = after\.source === 'shop' \|\| after\.source === 'shop_replacement';/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /Problems reported on the online shop/);
  assert.match(portal, /window\.decideShopProblem = async function/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_shop_problems\/\{id\} \{/);
  assert.match(read('firestore.deploy.rules'), /stsb_shop_problems/);
});
