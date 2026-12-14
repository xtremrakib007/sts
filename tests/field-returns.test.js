// Returns from the field (js/field-returns.js): who can raise one, what is
// left to return, the checks, the statuses, and how the app, the server,
// the rules and the ERP use them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const FR = require('../js/field-returns.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const order = (extra = {}) => ({
  status: 'Delivered', createdBy: 'rep1', deliveryManId: 'drv1',
  items: [{ name: 'Oil 1L', qty: 12 }, { name: 'Rice 5kg', qty: 4 }, { name: 'Oil 1L', qty: 1, free: true }],
  ...extra,
});

test('the server uses the same rules file', () => {
  assert.equal(read('functions/field-returns.js'), read('js/field-returns.js'));
});

test('only delivered orders, by their rep, their driver or an admin', () => {
  assert.equal(FR.isDelivered(order()), true);
  assert.equal(FR.isDelivered(order({ status: 'delivered' })), true, 'the ERP spelling');
  assert.equal(FR.isDelivered(order({ status: 'In Transit' })), false);
  assert.equal(FR.isDelivered(order({ status: 'x', deliveryStatus: 'partially_delivered' })), true);
  assert.equal(FR.canRaise(order(), 'rep1', 'sales_rep'), true);
  assert.equal(FR.canRaise(order(), 'drv1', 'delivery_man'), true);
  assert.equal(FR.canRaise(order(), 'rep2', 'sales_rep'), false, 'another rep');
  for (const r of ['admin', 'sub_admin', 'super_admin', 'owner']) assert.equal(FR.canRaise(order(), 'boss', r), true, r);
  assert.equal(FR.canRaise(order(), '', 'admin'), false);
});

test('what is left: delivered, less returned, less requests still open', () => {
  const o = order({ deliveredItems: [{ qty: 10 }, { qty: 4 }, { qty: 1 }], returnedQty: { 1: 1 } });
  const pending = [
    { status: 'pending_approval', lines: [{ line: 0, qty: 3 }] },
    { status: 'submitted', lines: [{ line: 0, qty: 2 }] },
    { status: 'rejected', lines: [{ line: 0, qty: 9 }] },
    { status: 'posted', lines: [{ line: 1, qty: 1 }] }, // already in returnedQty
  ];
  const rows = FR.returnable(o, pending);
  assert.deepEqual(rows.map((r) => [r.delivered, r.left]), [[10, 5], [4, 3], [1, 1]]);
  assert.equal(rows[2].free, true);
});

test('checks before sending', () => {
  const ok = FR.validate({ reason: 'Expired', lines: [{ line: 0, qty: 2, condition: 'damaged' }, { line: 1, qty: 0, condition: 'damaged' }] }, order(), []);
  assert.deepEqual(ok, { lines: [{ line: 0, qty: 2, condition: 'damaged', name: 'Oil 1L' }] });
  const err = (req, o = order(), p = []) => FR.validate(req, o, p).error;
  assert.match(err({ reason: 'x', lines: [{ line: 0, qty: 1, condition: 'damaged' }] }, order({ status: 'Pending' })), /delivered/);
  assert.match(err({ reason: ' ', lines: [{ line: 0, qty: 1, condition: 'damaged' }] }), /reason/);
  assert.match(err({ reason: 'x', lines: [] }), /at least one/);
  assert.match(err({ reason: 'x', lines: [{ line: 0, qty: 13, condition: 'damaged' }] }), /only 12/);
  assert.match(err({ reason: 'x', lines: [{ line: 0, qty: 8, condition: 'damaged' }] }, order(), [{ status: 'pending_approval', lines: [{ line: 0, qty: 5 }] }]), /only 7/);
  assert.match(err({ reason: 'x', lines: [{ line: 7, qty: 1, condition: 'damaged' }] }), /not on the order/);
  assert.match(err({ reason: 'x', lines: [{ line: 0, qty: 1, condition: 'lost' }] }), /resellable or damaged/);
  assert.match(err({ reason: 'x', lines: [{ line: 0, qty: 1, condition: 'damaged' }, { line: 0, qty: 1, condition: 'resellable' }] }), /twice/);
  assert.match(err({ reason: 'x', photo: 'x'.repeat(FR.MAX_PHOTO + 1), lines: [{ line: 0, qty: 1, condition: 'damaged' }] }), /too large/);
});

test('statuses the rep sees, and the ERP decision copied back', () => {
  assert.equal(FR.statusLabel({ status: 'pending_approval' }).text, 'Waiting for approval');
  assert.equal(FR.statusLabel({ status: 'posted', creditNoteNo: 'CN-000007' }).text, 'Approved · CN-000007');
  assert.equal(FR.statusLabel({ status: 'rejected' }).cls, 'bdg-red');
  assert.deepEqual(FR.mirror({ status: 'posted', amount: 12.5, creditNoteNo: 'CN-1', approvedByName: 'Ali', lines: [], requestedBy: 'x' }),
    { status: 'posted', amount: 12.5, creditNoteNo: 'CN-1', decidedByName: 'Ali' });
  assert.deepEqual(FR.mirror({ status: 'rejected', decisionNote: 'Not ours' }), { status: 'rejected', decisionNote: 'Not ours' });
});

test('wiring: app screens, server, rules, ERP', () => {
  const html = read('index.html');
  assert.match(html, /<script src="js\/field-returns\.js"><\/script>\s*<script src="js\/field-return-ui\.js"><\/script>/);
  assert.match(html, /onclick="openMyReturns\(\),closeSidebar\(\)"><span class="nico">↩️<\/span> My Returns/);
  const b = read('build.js');
  assert.match(b, /'js\/field-returns\.js',/); assert.match(b, /'js\/field-return-ui\.js',/);
  assert.match(b, /\|field-returns\|field-return-ui\|/);
  const orders = read('js/orders.js');
  assert.match(orders, /const frBar=typeof fieldReturnBar==='function'\?fieldReturnBar\(o\):'';/);
  assert.match(orders, /fieldReturnStatusFor\(o\)/);
  const ui = read('js/field-return-ui.js');
  assert.match(ui, /FieldReturns\.validate\(req, o, pending\)/);
  assert.match(ui, /SF\.collection\(SF\.db, 'field_returns'\)/);
  assert.match(ui, /status: 'submitted'/);
  const fn = read('functions/index.js');
  assert.match(fn, /const FR = require\('\.\/field-returns'\);/);
  assert.match(fn, /exports\.fieldReturn = functions\.firestore\s*\.document\('field_returns\/\{id\}'\)\s*\.onCreate/);
  assert.match(fn, /FR\.canRaise\(appOrder, req\.requestedBy/);
  assert.match(fn, /FR\.validate\(req, order, pend\.docs/);
  assert.match(fn, /doc\(`FR-\$\{ctx\.params\.id\}`\)/);
  assert.match(fn, /source: 'field', fieldReturnId: ctx\.params\.id/);
  assert.match(fn, /exports\.fieldReturnStatus = functions\.firestore[\s\S]{0,120}\.onUpdate/);
  // the app order learns the returned quantities when a credit note is posted
  assert.match(fn, /returnedQty\[l\.line\] = _num\(returnedQty\[l\.line\]\) \+ _num\(l\.qty\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/field_returns\/\{id\} \{[\s\S]{0,1500}allow update, delete: if false;/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /r\.source === 'field'/);
  assert.match(portal, /window\.viewFieldReturnPhoto = async function/);
  assert.match(portal, /\/\^data:image\\\/jpeg;base64,\/\.test\(f\.photo\)/);
});
