// Stock per warehouse with the real Cloud Functions (erpStockRequest and the
// order bridge) in the emulator. Needs: cd functions && npm ci.
// Run: npm run test:warehouses
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const admin = require('../functions/node_modules/firebase-admin');
admin.initializeApp({ projectId: 'demo-stfm' });
const db = admin.firestore();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await wait(300); } return null; }
const results = [];
const check = (n, ok, got) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + n + (ok ? '' : ' → ' + JSON.stringify(got))); };
const inv = async () => (await db.doc('stsb_inventory/rice').get()).data();
const request = async (id, r) => {
  await db.doc(`stsb_stock_requests/${id}`).set({ status: 'requested', requestedBy: 'owner', requestedByName: 'Owner', createdAt: new Date().toISOString(), invId: 'rice', ...r });
  return until(async () => { const x = (await db.doc(`stsb_stock_requests/${id}`).get()).data(); return ['posted', 'failed', 'pending_approval'].includes(x.status) && x; });
};
(async () => {
  await db.doc('users/owner').set({ role: 'admin', isOwner: true, name: 'Owner' });
  await db.doc('stsb_config/stock').set({ approvalValue: 1e9 });
  await db.doc('stsb_inventory/rice').set({ name: 'Rice 5kg', sku: 'RICE5', productId: 'rice', qty: 100, reservedQty: 0, avgCost: 10, unit: 'pcs' });
  await db.doc('stsb_warehouses/kl').set({ name: 'KL store', active: true, zoneIds: ['z2'], updatedBy: 'owner' });

  const t = await request('t1', { type: 'transfer', qty: 40, warehouseId: 'main', toWarehouseId: 'kl', ref: 'TN-1' });
  let v = await inv();
  check('transfer: posted, 40 now in KL, total still 100', t.status === 'posted' && v.qty === 100 && v.byWarehouse.kl === 40, { t, v });
  const led = (await db.doc('stsb_stock_ledger/t1').get()).data();
  check('transfer: one ledger line, no value', led && led.type === 'transfer' && led.transferQty === 40 && led.value === 0, led);

  const r = await request('r1', { type: 'receipt', qty: 10, unitCost: 10, warehouseId: 'kl' });
  v = await inv();
  check('receipt into KL: KL 50, total 110', r.status === 'posted' && v.qty === 110 && v.byWarehouse.kl === 50, v);
  const bad = await request('d1', { type: 'damage', qty: 60, reason: 'wet', warehouseId: 'kl' });
  check('damage of more than KL holds: refused (the total has enough)', bad.status === 'failed' && /this warehouse: 50/.test(bad.error), bad);
  const cnt = await request('c1', { type: 'count', countedQty: 45, reason: 'count', warehouseId: 'kl' });
  v = await inv();
  check('count in KL compares with KL: −5', cnt.status === 'posted' && v.byWarehouse.kl === 45 && v.qty === 105, v);

  // An order from zone z2 is delivered from KL; one from z1 from main
  const order = (id, zoneId, extra = {}) => db.doc(`orders/${id}`).set({ id: id.toUpperCase(), outletId: 'o1', zoneId, createdBy: 'owner', status: 'Confirmed', date: '2026-11-24',
    items: [{ pid: 'rice', name: 'Rice 5kg', sku: 'RICE5', price: 20, qty: 5, _lineTotal: 100 }], subtotal: 100, total: 100, ...extra });
  await order('ord_kl', 'z2');
  await order('ord_main', 'z1');
  await until(async () => (await inv()).reservedQty === 10);
  await db.doc('orders/ord_kl').update({ status: 'Delivered' });
  await db.doc('orders/ord_main').update({ status: 'Delivered' });
  v = await until(async () => { const x = await inv(); return x.qty === 95 && x; });
  check('delivered: KL order took from KL (40), main order from main (55)', v && v.byWarehouse.kl === 40 && v.qty - v.byWarehouse.kl === 55, v || await inv());
  const sale = (await db.collection('stsb_stock_ledger').where('ref', '==', 'ORD_KL').get()).docs.map((d) => d.data());
  check('sale ledger line names its warehouse', sale.length === 1 && sale[0].warehouseId === 'kl', sale);
  // A warehouse chosen on the order wins over the zone
  await order('ord_pick', 'z1', { warehouseId: 'kl' });
  await wait(1500);
  await db.doc('orders/ord_pick').update({ status: 'Delivered' });
  v = await until(async () => { const x = await inv(); return x.qty === 90 && x; });
  check('delivered: the warehouse chosen on the order is used', v && v.byWarehouse.kl === 35, v || await inv());
  // A customer return puts resellable goods back where they were delivered from
  const erpId = (await until(async () => { const q = await db.collection('stsb_orders').where('appDocId', '==', 'ord_kl').get(); return q.docs[0]; }))?.id
    || (await db.collection('stsb_orders').get()).docs.map((d) => d.id).find((id) => /KL/i.test(id) && !/PICK/i.test(id));
  await until(async () => { const o = (await db.doc(`stsb_orders/${erpId}`).get()).data(); return o && o.status === 'delivered' && o; });
  await db.doc('stsb_returns/ret1').set({ orderId: erpId, reason: 'Wrong item', lines: [{ line: 0, qty: 2, condition: 'resellable' }], status: 'pending_approval', requestedBy: 'owner', requestedByName: 'Owner' });
  const priced = await until(async () => { const x = (await db.doc('stsb_returns/ret1').get()).data(); return (x.priced || x.status === 'failed') && x; });
  await db.doc('stsb_returns/ret1').update({ status: 'approved', approvedBy: 'boss' });
  v = await until(async () => { const x = await inv(); return x.qty === 92 && x; });
  check('customer return: back into KL (the warehouse it shipped from)', v && v.byWarehouse.kl === 37, { erpId, priced, v: v || await inv() });

  console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
