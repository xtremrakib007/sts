// Signed invoice copies in the Sales App: the order's rep and managers open
// them (also a copy the office uploaded in the ERP), from the order and from
// the outlet. js/receipts.js, js/receipts-ui.js, functions/index.js, rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../js/receipts.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the signed copy names the order\'s sales rep', () => {
  const app = R.signedCopyDocs({ order: { id: 'ORD-1', createdBy: 'rep1', outletId: 'o1' }, orderDocId: 'd1', photo: 'data:image/jpeg;base64,AAAA', by: 'drv', at: 'x' });
  assert.equal(app.meta.repId, 'rep1', 'Sales App order: who made it');
  const erp = R.signedCopyDocs({ order: { id: 'SO-9', repId: 'rep2', outletId: 'o1' }, orderDocId: 'd2', photo: 'data:image/jpeg;base64,AAAA', by: 'fin', at: 'x', source: 'office' });
  assert.equal(erp.meta.repId, 'rep2', 'ERP upload: the ERP order\'s rep');
  assert.equal(R.signedCopyDocs({ order: {}, orderDocId: 'd3', missing: true, reason: 'x' }).meta.repId, '');
  assert.equal(read('functions/receipts.js'), read('js/receipts.js'), 'server copy identical');
});

test('rules: the order\'s rep, managers; repId allowed on a new copy', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /\(_isSalesRep\(ud\(\)\) && d\.get\('repId', ''\) == request\.auth\.uid\)/);
  assert.match(rules, /ud\(\)\.get\('role', ''\) in \['head_of_sales', 'director', 'super_admin'\]/);
  assert.match(rules, /'source', 'zoneId', 'lat', 'lng', 'repId'\]\)/);
});

test('server fills in the rep for ERP uploads and older copies', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.signedCopyRep = functions\.firestore\.document\('signedInvoices\/\{orderDocId\}'\)\.onWrite/);
  assert.match(idx, /exports\.signedCopyRepDaily = /);
});

test('Sales App: from the order and from the outlet', () => {
  const ui = read('js/receipts-ui.js');
  assert.match(ui, /async function signedCopySlot\(orderDocId, slotId\)/);
  assert.match(ui, /async function openSignedCopies\(outletId\)/);
  assert.match(ui, /SF\.where\(CU\.role === 'sales_rep' \? 'repId' : 'by', '==', CU\.uid\)/, 'a rep lists only their own');
  assert.match(ui, /async function signedCopyShare\(\)/);
  assert.match(read('js/orders.js'), /signedCopySlot\(o\._docId,'ordSignedSlot'\)/);
  const out = read('js/outlets.js');
  assert.match(out, /\['📄','Signed copies',`openSignedCopies\('\$\{id\}'\)`\]/);
  assert.match(out, /openSignedCopies\('\$\{o\.id\}'\)">📄 Signed copies<\/button>/);
});
