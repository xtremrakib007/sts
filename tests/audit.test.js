// Audit trail entries (functions/audit.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../functions/audit.js');
const W = (k) => A.WATCH.find((w) => w.kind === k);

test('a price change: who, from → to, ignoring timestamps', () => {
  const e = A.entry(W('product'), 'products/p1', 'p1', { name: 'Milo', price: 20, updatedBy: 'u1', updatedAt: 'a' }, { name: 'Milo', price: 22, updatedBy: 'u2', updatedAt: 'b' });
  assert.deepEqual(e.changes, { price: { from: 20, to: 22 } });
  assert.equal(e.action, 'price change');
  assert.equal(e.by, 'u2');
  assert.equal(e.ref, 'Milo');
  assert.equal(e.source, 'sales_app');
  assert.equal(A.entry(W('product'), 'products/p1', 'p1', { price: 20, updatedAt: 'a' }, { price: 20, updatedAt: 'b', views: 9 }), null, 'nothing that matters changed');
});

test('invoices: status changes, cancellation by its approver, server-applied payments', () => {
  const inv = { invoiceNo: 'INV-9', status: 'issued', total: 100, createdBy: 'u1' };
  const cancel = A.entry(W('invoice'), 'stsb_invoices/INV-9', 'INV-9', { ...inv, cancelRequest: { status: 'pending', by: 'u3' } },
    { ...inv, status: 'void', voidedBy: 'u4', cancelRequest: { status: 'approved', by: 'u3', decidedBy: 'u4' } });
  assert.equal(cancel.action, 'status: issued → void');
  assert.equal(cancel.by, 'u4');
  assert.equal(cancel.source, 'erp');
  const paid = A.entry(W('invoice'), 'stsb_invoices/INV-9', 'INV-9', inv, { ...inv, status: 'partial', paidAmount: 40, balance: 60, legacyPaid: 0 });
  assert.equal(paid.action, 'status: issued → partial');
  assert.equal(paid.by, '', 'no person: the server applied a payment');
  const pure = A.entry(W('invoice'), 'stsb_invoices/INV-9', 'INV-9', { ...inv, paidAmount: 40, balance: 60 }, { ...inv, paidAmount: 50, balance: 50 });
  assert.equal(pure.source, 'server');
  const created = A.entry(W('invoice'), 'stsb_invoices/INV-9', 'INV-9', null, inv);
  assert.deepEqual([created.action, created.by, created.changes.total.to], ['create', 'u1', 100]);
  const gone = A.entry(W('invoice'), 'stsb_invoices/INV-9', 'INV-9', inv, null);
  assert.equal(gone.action, 'delete');
});

test('users: role changes are permission changes; location pings are not recorded', () => {
  assert.equal(A.entry(W('user'), 'users/x', 'x', { role: 'sales_rep', lastLat: 1 }, { role: 'sales_rep', lastLat: 2, lastSeen: 'now' }), null);
  const e = A.entry(W('user'), 'users/x', 'x', { role: 'sales_rep', name: 'Ali' }, { role: 'sub_admin', name: 'Ali', updatedBy: 'boss' });
  assert.equal(e.action, 'permission change');
  assert.equal(e.by, 'boss');
  const ol = A.entry(W('outlet'), 'outlets/o1', 'o1', { name: 'K', creditLimit: 500 }, { name: 'K', creditLimit: 2000 });
  assert.equal(ol.action, 'credit limit change');
});

test('long values are cut; sources: website, whatsapp, sales app', () => {
  const big = 'x'.repeat(2000);
  assert.ok(A.short(big).length < 700);
  assert.ok(A.short({ a: big }).endsWith('…'));
  assert.equal(A.sourceOf('stsb_orders/1', null, { source: 'shop' }, { a: 1 }), 'website');
  assert.equal(A.sourceOf('orders/1', null, { source: 'whatsapp' }, { a: 1 }), 'whatsapp');
  assert.equal(A.sourceOf('stsb_orders/1', null, { _syncedFromSales: true }, { a: 1 }), 'sales_app');
});

test('wiring: one named export per watched collection, written once by event id', () => {
  const fn = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'functions', 'index.js'), 'utf8');
  for (const w of A.WATCH) assert.match(fn, new RegExp(`exports\\.auditTrail${w.name} = _auditTrigger\\('${w.name}'\\);`), w.name);
  assert.match(fn, /db\(\)\.doc\(`audit_trail\/\$\{ctx\.eventId\}`\)\.create\(/);
  const rules = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'firestore.rules'), 'utf8');
  // Owner and ERP admins read it all; the Director only staff role and access changes (Who has access).
  assert.match(rules, /match \/audit_trail\/\{entryId\} \{\n      allow read: if isSignedIn\(\) && \(_isOwner\(ud\(\)\) \|\| isStsbERPAdmin\(\)\n.*\n        \|\| \(isStsbDirector\(\) && resource\.data\.get\('kind', ''\) in \['user', 'erp_user'\]\)\);\n      allow write: if false;/);
});
