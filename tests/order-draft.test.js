const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../js/order-draft.js');

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NOW = Date.UTC(2026, 11, 20, 6, 0, 0);
const MIN = 60000;
const items = [
  { pid: 'rice', name: 'Beras 10kg', sku: 'B10', price: 4.5, ctnPrice: 42, qty: 25, ctnQty: 2, pcsQty: 5, qtyDisplay: '2ctn+5pcs', _lineTotal: 106.5 },
  { pid: 'oil', name: 'Minyak 1L', price: 7.5, qty: 6, ctnQty: 0, pcsQty: 6, qtyDisplay: '6pcs', _lineTotal: 45, discount: { type: 'percent', value: 10, amount: 4.5 } },
];
const requests = [{ pid: 'tea', name: 'Teh', qty: 12, ctnQty: 1, pcsQty: 0, qtyDisplay: '1ctn' }];

test('a draft keeps quantities and the rep\'s discounts, not prices', () => {
  const d = D.make({ outletId: 'o1', outletName: 'Kedai Ahmad', items, requests, notes: 'back door', deliveryDate: '2026-12-21', savedAt: NOW });
  assert.deepEqual(d.lines, [
    { pid: 'rice', ctnQty: 2, pcsQty: 5 },
    { pid: 'oil', ctnQty: 0, pcsQty: 6, discount: { type: 'percent', value: 10 } },
  ]);
  assert.deepEqual(d.requests, [{ pid: 'tea', ctnQty: 1, pcsQty: 0 }]);
  assert.equal(d.total, 147); // 106.5 + 45 - 4.5
  assert.equal(d.notes, 'back door');
  assert.equal(d.deliveryDate, '2026-12-21');
  // Nothing to keep
  assert.equal(D.make({ outletId: 'o1', items: [], requests: [] }), null);
  assert.equal(D.make({ outletId: '', items }), null);
  assert.equal(D.make({ outletId: 'o1', items: [{ pid: 'x', ctnQty: 0, pcsQty: 0 }] }), null);
});

test('one draft per outlet, newest kept, old ones expire', () => {
  let st = D.load(null);
  assert.deepEqual(st, { drafts: {} });
  for (let i = 0; i < 7; i++) st = D.put(st, 'o' + i, D.make({ outletId: 'o' + i, outletName: 'O' + i, items, savedAt: NOW - (10 - i) * MIN }));
  assert.equal(Object.keys(st.drafts).length, D.MAX_DRAFTS);
  assert.deepEqual(D.live(st, NOW).map((d) => d.outletId), ['o6', 'o5', 'o4', 'o3', 'o2']);
  // Saving again replaces that outlet's draft; null removes it
  st = D.put(st, 'o2', D.make({ outletId: 'o2', items: [items[0]], savedAt: NOW }));
  assert.equal(D.live(st, NOW)[0].outletId, 'o2');
  assert.equal(D.forOutlet(st, 'o2', NOW).lines.length, 1);
  st = D.put(st, 'o2', null);
  assert.equal(D.forOutlet(st, 'o2', NOW), null);
  // Older than KEEP_DAYS: not offered
  assert.equal(D.live(st, NOW + D.KEEP_DAYS * 86400000).length, 0);
  // Survives JSON, ignores junk
  assert.deepEqual(D.load(JSON.stringify(st)), st);
  assert.deepEqual(D.load('{bad json'), { drafts: {} });
  assert.deepEqual(D.load({ drafts: { a: { outletId: 'b', lines: [] }, c: { outletId: 'c' } } }), { drafts: {} });
});

test('continuing a draft: today\'s catalog decides', () => {
  const d = D.make({ outletId: 'o1', items: [...items, { pid: 'gone', qty: 1, pcsQty: 1, _lineTotal: 1 }], requests, savedAt: NOW });
  const cat = { rice: { id: 'rice' }, oil: { id: 'oil', out: true }, tea: { id: 'tea' } };
  const r = D.restore(d, (pid) => cat[pid] || null, (p) => !!p.out);
  assert.deepEqual(r.items.map((x) => [x.product.id, x.ctnQty, x.pcsQty]), [['rice', 2, 5]]);
  // Out of stock now: requested instead
  assert.deepEqual(r.requests.map((x) => [x.product.id, x.ctnQty, x.pcsQty]), [['oil', 0, 6], ['tea', 1, 0]]);
  assert.deepEqual(r.gone, ['gone']);
  assert.deepEqual(D.restore(null, () => null), { items: [], requests: [], gone: [] });
});

test('labels for the unfinished-order list', () => {
  const d = D.make({ outletId: 'o1', outletName: 'Kedai Ahmad', items, requests, savedAt: NOW });
  assert.equal(D.label(d, (v) => 'RM ' + v.toFixed(2)), 'Kedai Ahmad · 2 lines · 1 requested · RM 147.00');
  assert.equal(D.ago(NOW - 20000, NOW), 'just now');
  assert.equal(D.ago(NOW - 12 * MIN, NOW), '12 min ago');
  assert.equal(D.ago(NOW - 3 * 60 * MIN, NOW), '3 h ago');
  assert.equal(D.ago(NOW - 30 * 60 * MIN, NOW), 'yesterday');
});

test('sign-off: a signature needs a name; a stamp photo is enough', () => {
  const img = 'data:image/jpeg;base64,' + 'A'.repeat(100);
  assert.deepEqual(D.signoff({}), { ok: true, signoff: null });
  assert.equal(D.signoff({ signature: img }).ok, false);
  assert.match(D.signoff({ signature: img }).error, /name/);
  assert.deepEqual(D.signoff({ signature: img, name: '  Ahmad ', at: 't', by: 'u1' }).signoff, { at: 't', by: 'u1', signature: img, name: 'Ahmad' });
  assert.deepEqual(D.signoff({ stamp: img }).signoff, { at: '', by: '', stamp: img });
  // Too large or not an image
  const big = 'data:image/jpeg;base64,' + 'A'.repeat(D.MAX_IMAGE);
  assert.equal(D.signoff({ signature: big, name: 'A' }).ok, false);
  assert.equal(D.imageOk('javascript:alert(1)'), false);
  assert.equal(D.imageOk(img), true);
});

test('proforma: figures, number and an escaped sheet', () => {
  const f = D.proforma({ items, free: [{ pid: 'cola', name: 'Cola', qty: 2, qtyDisplay: '2pcs' }], requests });
  assert.equal(f.subtotal, 151.5);
  assert.equal(f.discount, 4.5);
  assert.equal(f.total, 147);
  assert.deepEqual(f.rows.map((r) => [r.name, r.qty, r.net]), [['Beras 10kg', '2ctn+5pcs', 106.5], ['Minyak 1L', '6pcs', 40.5]]);
  assert.equal(f.rows[0].ctnPrice, 42);
  assert.equal(f.rows[1].ctnPrice, 0);
  assert.equal(D.proformaNo('outlet-ab12', new Date(2026, 11, 20, 9, 5)), 'PF-AB12-261220-0905');
  const html = D.proformaHtml(f, { company: { name: 'Sairah <Trading>' }, outlet: { name: 'Kedai "A"' }, no: 'PF-1', date: '2026-12-20', discountPending: true });
  assert.match(html, /PROFORMA/);
  assert.match(html, /not a tax invoice/);
  assert.match(html, /Sairah &lt;Trading&gt;/);
  assert.match(html, /Kedai &quot;A&quot;/);
  assert.match(html, /Discount subject to approval/);
  assert.match(html, /Free goods/);
  assert.match(html, /Requested when back in stock/);
  assert.ok(!/<script/i.test(html));
});

test('New Order wiring: autosave, continue, review, sign-off on the order', () => {
  const js = read('js/orders.js');
  const html = read('index.html');
  assert.match(html, /<script src="js\/order-draft\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/order-draft\.js'/);
  // Every cart change saves; leaving the app saves at once
  assert.match(js, /function ocUpdateCartBtn\(\)[\s\S]*?_ocDraftSave\(\);\n\}/);
  assert.match(js, /visibilitychange/);
  // Placed: the draft goes; the sign-off goes on the order
  assert.match(js, /_ocDraftDrop\(outletId\)/);
  assert.match(js, /\.\.\.\(sign\.signoff\?\{signoff:sign\.signoff\}:\{\}\)/);
  // Entering an outlet's products checks for its draft first
  assert.match(js, /async function ocGoProducts\(\)\{[\s\S]{0,200}await _ocDraftCheck\(outletId\)/);
  assert.match(js, /function ocSendProforma\(\)/);
});
