// RsPOS link: the outlet till sells from the ERP's stock (functions/rspos-link.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../functions/rspos-link.js');
const SL = require('../functions/stock-ledger.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const cfg = L.linkConfig({ enabled: true, companyId: 'acme123', markupPct: 10 });
const index = { bySku: { 'rice-5': 'inv1' }, byName: { 'gula 2kg': 'inv2' } };
const invById = {
  inv1: { id: 'inv1', sku: 'RICE-5', name: 'Beras 5kg', qty: 40, reservedQty: 12, avgCost: 18.5, barcode: '9556001' },
  inv2: { id: 'inv2', sku: '', name: 'Gula 2kg', qty: 3, reservedQty: 0, costPrice: 4.2 },
};

test('settings: defaults, and the link only runs with a company id', () => {
  assert.equal(L.linkConfig({}).projectId, 'rs-pos-sls');
  assert.equal(L.linkProblem(L.linkConfig({})), 'off');
  assert.match(L.linkProblem(L.linkConfig({ enabled: true })), /company id/);
  assert.match(L.linkProblem(L.linkConfig({ enabled: true, companyId: 'a/b' })), /company id/);
  assert.match(L.linkProblem(L.linkConfig({ enabled: true, companyId: 'x', projectId: 'BAD PROJECT' })), /project/);
  assert.equal(L.linkProblem(cfg), '');
  assert.equal(L.linkConfig({ markupPct: -5 }).markupPct, 0);
});

test('ERP → RsPOS: product, barcode, till price and the stock the ERP can still sell', () => {
  const p = { id: 'p1', sku: 'RICE-5', name: 'Beras 5kg', price: 20, category: 'Grains', unit: 'PCS', photo: 'https://x/y.jpg' };
  const inv = invById[L.invFor(p, index)];
  const out = L.posProduct(p, inv, cfg, 'br1', null);
  assert.deepEqual([out.stockQty, out.branchStock, out.price, out.costPrice, out.barcode, out.erpInvId, out.erpLinked, out.isActive],
    [28, { br1: 28 }, 22, 18.5, '9556001', 'inv1', true, true], 'on hand 40 − reserved 12; Sales App price + 10%');
  assert.equal(out.unit, 'pcs');
  assert.equal(out.imageUrl, 'https://x/y.jpg');
  assert.equal(L.posProduct({ ...p, posPrice: 19.9 }, inv, cfg, 'br1', null).price, 19.9, 'the product\'s own till price wins');
  assert.equal('price' in L.posProduct(p, inv, cfg, 'br1', { priceLocked: true }), false, 'a price the outlet locked stays');
  assert.equal(L.posProduct({ ...p, stockStatus: 'out_of_stock' }, inv, cfg, 'br1', null).stockQty, 0);
  assert.equal(L.posProduct({ ...p, price: 0 }, inv, cfg, 'br1', null).isActive, false, 'no price: not sold at the till');
  assert.equal(L.sellable({}, { qty: 2, reservedQty: 5 }), 0, 'never below zero');
  assert.equal(L.posProductId({ id: 'a/b c' }), 'erp_a_b_c');
  assert.ok(L.samePosProduct({ ...out, other: 1 }, out));
  assert.ok(!L.samePosProduct({ ...out, stockQty: 27 }, out));
});

test('RsPOS → ERP: a till sale takes stock off, a refund puts it back, once each', () => {
  const now = '2026-11-21T10:00:00.000Z';
  const sale = L.posPosting({ movement: { type: 'sale', qtyChange: -3, saleId: 'S1', companyId: 'acme123', branchId: 'br1' }, movementId: 'M1', inventory: invById.inv1, cfg, nowIso: now });
  assert.deepEqual(sale.inventoryPatch, { qty: 37, lastMovementAt: now });
  assert.deepEqual([sale.entry.type, sale.entry.label, sale.entry.qty, sale.entry.qtyBefore, sale.entry.qtyAfter, sale.entry.value, sale.entry.ref, sale.entry.source],
    ['pos_sale', 'Sold at outlet (POS)', -3, 40, 37, -55.5, 'S1', 'rspos']);
  const refund = L.posPosting({ movement: { type: 'refund', qtyChange: 1, saleId: 'S1' }, movementId: 'M2', inventory: invById.inv1, cfg, nowIso: now });
  assert.equal(refund.entry.type, 'pos_refund');
  assert.equal(refund.inventoryPatch.qty, 41);
  // The outlet already sold it: recorded even below zero (a shortage to look into)
  assert.equal(L.posPosting({ movement: { type: 'sale', qtyChange: -5 }, movementId: 'M3', inventory: invById.inv2, cfg, nowIso: now }).inventoryPatch.qty, -2);
  // Goods received, adjustments and stock takes are done in the ERP, not taken from RsPOS
  for (const type of ['purchase', 'adjustment', 'purchase_return', 'stock_take']) {
    assert.match(L.posPosting({ movement: { type, qtyChange: 5 }, movementId: 'X', inventory: invById.inv1, cfg, nowIso: now }).skip, /not a till movement the ERP counts/);
  }
  // Layby and returns without a receipt move the ERP's stock too
  const lay = L.posPosting({ movement: { type: 'layby', qtyChange: -2 }, movementId: 'L1', inventory: invById.inv1, cfg, nowIso: now });
  assert.equal(lay.entry.type, 'pos_layby'); assert.equal(lay.entry.qty, -2);
  assert.equal(L.posPosting({ movement: { type: 'layby_cancel', qtyChange: 2 }, movementId: 'L2', inventory: invById.inv1, cfg, nowIso: now }).entry.qty, 2);
  assert.equal(L.posPosting({ movement: { type: 'return_no_receipt', qtyChange: 1 }, movementId: 'R1', inventory: invById.inv1, cfg, nowIso: now }).entry.type, 'pos_return');
  for (const t of ['pos_layby', 'pos_layby_cancel', 'pos_return']) assert.equal(SL.MOVEMENT_TYPES[t].system, true, t);
  assert.match(L.posPosting({ movement: { type: 'sale', qtyChange: -1 }, movementId: 'X', inventory: null, cfg, nowIso: now }).skip, /no matching/);
  assert.match(L.posPosting({ movement: { type: 'sale', qtyChange: -1, companyId: 'other' }, movementId: 'X', inventory: invById.inv1, cfg, nowIso: now }).skip, /another/);
  assert.equal(L.postedId('acme123', 'M1'), 'acme123_M1');
  // The ERP's own lists know both movements and never offer them in the request form
  assert.equal(SL.MOVEMENT_TYPES.pos_sale.system, true);
  assert.equal(SL.MOVEMENT_TYPES.pos_refund.sign, 1);
  assert.equal(SL.validateRequest({ type: 'pos_sale', invId: 'inv1', qty: 1 }), 'Unknown movement type');
});

test('an RsPOS product finds its ERP stock item: its link, else SKU, barcode or name', () => {
  assert.equal(L.invForPosProduct({ erpInvId: 'inv2', sku: 'RICE-5' }, index, invById), 'inv2');
  assert.equal(L.invForPosProduct({ sku: 'rice-5' }, index, invById), 'inv1');
  assert.equal(L.invForPosProduct({ barcode: '9556001' }, index, invById), 'inv1');
  assert.equal(L.invForPosProduct({ name: 'GULA 2KG' }, index, invById), 'inv2');
  assert.equal(L.invForPosProduct({ name: 'Unknown' }, index, invById), '');
  assert.equal(L.invForPosProduct(null, index, invById), '');
});

test('the link secret: compared in constant time, kept server-only', () => {
  assert.ok(L.sameSecret('abc123', 'abc123'));
  assert.ok(!L.sameSecret('abc123', 'abc124'));
  assert.ok(!L.sameSecret('', ''));
  assert.ok(!L.sameSecret('abc', undefined));
  const rules = read('firestore.rules');
  assert.doesNotMatch(rules, /stsb_link_secrets|stsb_pos_posted/, 'no rule opens them: the catch-all denies every browser');
  const idx = read('functions/index.js');
  for (const f of ['rsposMovement', 'rsposPull', 'rsposSyncHourly', 'rsposSyncConfig', 'rsposSyncProduct', 'rsposSyncStock']) assert.match(idx, new RegExp(`exports\\.${f} =`), f);
  assert.match(idx, /rspos\.sameSecret\(req\.get\('x-erp-link-secret'\), secret\)/);
  assert.match(idx, /if \(!cursor\) \{ await RSPOS_CFG\(\)\.set\(\{ cursor: Date\.now\(\) \}/, 'sales from before the link are not taken off');
  assert.match(idx, /if \(done\.exists\) return 'already';/, 'each movement once');
  const portal = read('public/portal/index.html');
  assert.match(portal, /loadRsposLink\(\)">🧾 RsPOS \(outlet till\)/);
  assert.match(portal, /pos_sale:\{label:'Sold at outlet \(POS\)'/);
  assert.doesNotMatch(portal.match(/window\.loadRsposLink = [\s\S]*?\n\};/)[0], /secret/, 'the ERP page never shows the secret');
});
