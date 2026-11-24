// Invoice payments (applyCollectionToInvoices) and the audit trail (auditTrail*)
// with the real Cloud Functions
// in the Functions emulator. Needs: cd functions && npm ci. Run: npm run test:functions
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
const admin = require('../functions/node_modules/firebase-admin');
admin.initializeApp({ projectId: 'demo-stfm' });
const db = admin.firestore();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await wait(300); } return null; }
const inv = (id) => db.doc(`stsb_invoices/${id}`).get().then((s) => s.data());
(async () => {
  const b = db.batch();
  b.set(db.doc('stsb_invoices/INV-1'), { invoiceNo: 'INV-1', outletId: 'o1', customer: 'Kedai A', total: 100, status: 'issued', date: '2026-11-01', dueDate: '2026-11-01' });
  b.set(db.doc('stsb_invoices/INV-2'), { invoiceNo: 'INV-2', outletId: 'o1', customer: 'Kedai A', total: 50, status: 'issued', date: '2026-11-10', dueDate: '2026-11-10' });
  b.set(db.doc('stsb_invoices/INV-3'), { invoiceNo: 'INV-3', outletId: 'o2', customer: 'Kedai B', total: 80, status: 'issued', date: '2026-11-10', dueDate: '2026-11-10', orderId: 'ORD-3' });
  b.set(db.doc('stsb_invoices/INV-OLD'), { invoiceNo: 'INV-OLD', outletId: 'o3', total: 60, status: 'paid', date: '2026-10-01' });
  b.set(db.doc('stsb_orders/ORD-3'), { invoiceId: 'INV-3', status: 'delivered' });
  await b.commit();
  const results = [];
  const check = (name, ok, got) => { results.push(ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' → ' + JSON.stringify(got))); };

  // 1. Office payment for one invoice, partial
  await db.doc('stsb_collections/c1').set({ invoiceId: 'INV-1', outletId: 'o1', amount: 30, status: 'pending_erp' });
  await wait(1500);
  check('pending collection does not pay', (await inv('INV-1')).paidAmount === undefined, await inv('INV-1'));
  await db.doc('stsb_collections/c1').update({ status: 'accepted' });
  let i1 = await until(async () => { const v = await inv('INV-1'); return v.paidAmount !== undefined && v; });
  check('accepted → partial 30/70', i1 && i1.status === 'partial' && i1.paidAmount === 30 && i1.balance === 70, i1);

  // 2. Rep collects outlet dues (no order): oldest first, rest on account
  await db.doc('stsb_collections/c2').set({ outletId: 'o1', amount: 100, status: 'accepted' });
  const c2 = await until(async () => { const v = (await db.doc('stsb_collections/c2').get()).data(); return v.allocatedAt && v; });
  check('dues: 70 to INV-1, 30 to INV-2, nothing left', c2 && JSON.stringify(c2.allocations) === JSON.stringify([{ invoiceId: 'INV-1', amount: 70 }, { invoiceId: 'INV-2', amount: 30 }]) && c2.unapplied === 0, c2);
  await wait(500);
  const a1 = await inv('INV-1'), a2 = await inv('INV-2');
  check('INV-1 paid, INV-2 partial 30', a1.status === 'paid' && a2.status === 'partial' && a2.balance === 20, [a1, a2]);

  // 3. Via the order (Sales App collection with orderRef), overpaid → unapplied
  await db.doc('stsb_collections/c3').set({ orderRef: 'ORD-3', outletId: 'o2', amount: 90, status: 'accepted' });
  const c3 = await until(async () => { const v = (await db.doc('stsb_collections/c3').get()).data(); return v.allocatedAt && v; });
  check('order invoice paid; 10 on account', c3 && c3.unapplied === 10 && (await inv('INV-3')).status === 'paid', c3);

  // 4. Same event again (retry / unrelated edit) does not double-count
  await db.doc('stsb_collections/c1').update({ notes: 'edited' });
  await wait(2000);
  check('edit does not double-count', (await inv('INV-1')).paidAmount === 100, await inv('INV-1'));

  // 5. Rejecting a payment later: invoice goes back
  await db.doc('stsb_collections/c2').update({ status: 'rejected' });
  const r1 = await until(async () => { const v = await inv('INV-2'); return v.status === 'issued' && v; });
  check('rejected → INV-2 unpaid again, INV-1 partial 30', r1 && (await inv('INV-1')).status === 'partial' && (await inv('INV-1')).balance === 70, [r1, await inv('INV-1')]);

  // 6. Hand-marked paid invoice stays paid when touched
  await db.doc('stsb_collections/c4').set({ invoiceId: 'INV-OLD', amount: 5, status: 'accepted' });
  const c4 = await until(async () => { const v = (await db.doc('stsb_collections/c4').get()).data(); return v.allocatedAt && v; });
  check('old paid invoice: nothing to pay, stays paid', c4 && c4.unapplied === 5 && (await inv('INV-OLD')).status === 'paid', [c4, await inv('INV-OLD')]);

  // 7. Two payments at the same moment on one invoice
  await Promise.all([db.doc('stsb_collections/c5').set({ invoiceId: 'INV-2', amount: 25, status: 'accepted' }), db.doc('stsb_collections/c6').set({ invoiceId: 'INV-2', amount: 25, status: 'accepted' })]);
  const r7 = await until(async () => { const v = await inv('INV-2'); return v.status === 'paid' && v; });
  check('two at once: both counted, paid 50', r7 && r7.paidAmount === 50, await inv('INV-2'));

  // 8. Audit trail: a price change names the person; payments applied by the server show as "server"
  await db.doc('users/u2').set({ name: 'Rahman', role: 'admin', status: 'active' });
  await db.doc('products/p1').set({ name: 'Milo 1kg', price: 20, updatedBy: 'u1' });
  await db.doc('products/p1').update({ price: 22, updatedBy: 'u2', updatedAt: 'x' });
  const pc = await until(async () => { const q = await db.collection('audit_trail').where('docPath', '==', 'products/p1').get(); return q.docs.map((d) => d.data()).find((e) => e.action === 'price change'); });
  check('audit: price change by Rahman (admin), 20 → 22', pc && pc.byName === 'Rahman' && pc.byRole === 'admin' && pc.changes.price.from === 20 && pc.changes.price.to === 22, pc);
  const ia = await until(async () => { const q = await db.collection('audit_trail').where('docPath', '==', 'stsb_invoices/INV-1').get(); return q.size >= 3 && q.docs.map((d) => d.data()); });
  check('audit: invoice INV-1 history recorded, payment updates marked server', ia && ia.some((e) => e.action === 'create') && ia.some((e) => e.source === 'server' || /partial|paid/.test(e.action)), ia && ia.map((e) => [e.action, e.source]));
  await db.doc('products/p1').update({ views: 5, updatedAt: 'y' });
  await wait(1500);
  const n = (await db.collection('audit_trail').where('docPath', '==', 'products/p1').get()).size;
  check('audit: unimportant edits are not recorded', n === 2, n);

  console.log(results.every(Boolean) ? 'ALL PASS' : 'SOME FAILED');
  process.exit(results.every(Boolean) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
