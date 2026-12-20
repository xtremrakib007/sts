const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('../functions/three-way-match.js');
const AM = require('../functions/approval-matrix.js');
const A = require('../js/approvals.js');
const H = require('../functions/approval-history.js');
const AA = require('../functions/approval-alerts.js');
const PR = require('../functions/payment-run.js');
const P = require('../js/payables.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const po = {
  ref: 'ORD-0007', supplier: 'ABC Trading', expectedDelivery: '2026-12-10', createdAt: '2026-12-01T02:00:00Z', status: 'received',
  items: [
    { product: 'Milo 1kg', invId: 'milo', qty: 10, unitCost: 20, receivedQty: 10, unit: 'pcs' },
    { product: 'Sugar', invId: 'sugar', qty: 5, unitCost: 4, receivedQty: 5, unit: 'kg' },
  ],
};
const lines = [
  { invId: 'milo', name: 'Milo 1kg', qty: 10, unitCost: 20, amount: 200 },
  { invId: 'sugar', name: 'Sugar', qty: 5, unitCost: 4, amount: 20 },
];

test('settings: defaults and limits', () => {
  assert.deepEqual(T.settings(), { pricePct: 2, amount: 5, requirePo: false });
  assert.deepEqual(T.settings({ pricePct: 80, amount: -1, requirePo: 'yes' }), { pricePct: 2, amount: 5, requirePo: false });
  assert.deepEqual(T.settings({ pricePct: 0, amount: 0, requirePo: true }), { pricePct: 0, amount: 0, requirePo: true });
});

test('totals: ordered quantity × agreed price', () => {
  assert.equal(T.total(po.items), 220);
  assert.equal(T.total([{ qty: 3, unitCost: 1.115 }]), 3.35);
  assert.equal(T.total([{ qty: 3 }]), 0, 'no price yet');
});

test('check: a bill that matches, within the tolerance', () => {
  const r = T.check(po, { total: 236.5, extras: 13.2, lines });
  assert.equal(r.status, 'matched');
  assert.equal(r.hold, false);
  assert.equal(r.expected, 220);
  assert.equal(r.billed, 223.3);
  assert.equal(r.diff, 3.3, 'under RM 5');
  assert.equal(T.check(po, { total: 200, lines }).status, 'matched', 'billed less is fine');
});

test('check: billed above the received value is held', () => {
  const r = T.check(po, { total: 240, lines });
  assert.equal(r.status, 'mismatch');
  assert.equal(r.hold, true);
  assert.equal(r.diff, 20);
  assert.equal(r.diffPct, 9.1);
  assert.equal(r.issues[0].type, 'total');
  assert.equal(T.check(po, { total: 240, lines }, { pricePct: 10, amount: 0 }).status, 'matched', 'a wider tolerance lets it through');
});

test('check: received dearer than ordered, beyond what was ordered, or not ordered', () => {
  const dear = [{ ...lines[0], unitCost: 21, amount: 210 }, lines[1]];
  const r = T.check(po, { total: 230, lines: dear });
  assert.deepEqual(r.issues.map((i) => i.type), ['price', 'total'], 'billed at the higher price is also above the received value at the order price');
  assert.equal(r.issues[0].pct, 5);
  assert.equal(r.expected, 220, 'expected at the order price');
  assert.equal(r.received, 230);
  assert.equal(T.check(po, { total: 220.4, lines: [{ ...lines[0], unitCost: 20.4, amount: 204 }, lines[1]] }).status, 'matched', '2% price tolerance');
  const over = { ...po, items: [{ ...po.items[0], receivedQty: 12 }, po.items[1]] };
  assert.deepEqual(T.check(over, { total: 220, lines }).issues.map((i) => i.type), ['over_received']);
  const extra = T.check(po, { total: 230, lines: [...lines, { name: 'Free mug', qty: 1, unitCost: 10, amount: 10 }] });
  assert.ok(extra.issues.some((i) => i.type === 'not_ordered'));
  assert.equal(extra.expected, 230, 'an item not ordered counts at its received cost');
  // No price on the order: checked against the received cost.
  const unpriced = { ...po, items: po.items.map((it) => ({ ...it, unitCost: 0 })) };
  assert.equal(T.check(unpriced, { total: 220, lines }).status, 'matched');
  // Matched by name when the order line has no stock item.
  assert.ok(T.lineFor({ items: [{ product: '  milo 1KG ' }] }, { name: 'Milo 1kg' }));
});

test('check: a bill without an order', () => {
  assert.deepEqual(T.check(null, { total: 50 }), { status: 'no_po', hold: false, expected: 0, received: 0, billed: 50, diff: 0, diffPct: null, issues: [] });
  const r = T.check(null, { total: 50 }, { requirePo: true });
  assert.equal(r.hold, true);
  assert.equal(r.issues[0].type, 'no_po');
});

test('the stored check: a release stays while the figures are the same', () => {
  const r = T.check(po, { total: 240, lines });
  const first = T.matchDoc(r, null, 'now');
  assert.equal(first.matchHold, true);
  assert.equal(first.match.status, 'mismatch');
  assert.ok(first.match.issues[0].startsWith('Billed 240.00'));
  assert.equal(T.changed(null, first), true);
  assert.equal(T.changed(first.match, T.matchDoc(r, first.match, 'later')), false, 'no write when nothing changed');
  const released = { ...first.match, released: { by: 'hoa', note: 'agreed' } };
  const again = T.matchDoc(r, released, 'later');
  assert.equal(again.matchHold, false);
  assert.deepEqual(again.match.released, { by: 'hoa', note: 'agreed' });
  assert.equal(T.changed(released, again), false);
  const dearer = T.matchDoc(T.check(po, { total: 260, lines }), released, 'later');
  assert.equal(dearer.matchHold, true, 'a new total needs a new approval');
  assert.equal(dearer.match.released, undefined);
});

test('who approves the difference', () => {
  assert.deepEqual(T.RELEASERS, ['head_of_accounts', 'director', 'super_admin']);
  assert.equal(T.mayRelease('head_of_accounts', { createdBy: 'fin' }, 'hoa'), true);
  assert.equal(T.mayRelease('head_of_accounts', { createdBy: 'hoa' }, 'hoa'), false, 'not on a bill they entered');
  assert.equal(T.mayRelease('finance', { createdBy: 'aa' }, 'fin'), false);
});

test('held bills are not paid and stay out of the payment run', () => {
  const bills = [
    { id: 'b1', billNo: 'B1', balance: 100, status: 'unpaid', dueDate: '2026-12-01', matchHold: true },
    { id: 'b2', billNo: 'B2', balance: 50, status: 'unpaid', dueDate: '2026-12-02' },
  ];
  assert.deepEqual(AM.allocate(120, bills).allocations.map((a) => a.billId), ['b2']);
  assert.deepEqual(P.allocate(120, bills).allocations.map((a) => a.billId), ['b2']);
  assert.deepEqual(PR.candidates(bills.map((v) => ({ id: v.id, v })), { payDate: '2026-12-20' }).map((c) => c.billId), ['b2']);
  assert.equal(read('js/approval-matrix.js'), read('functions/approval-matrix.js'), 'the Sales App copy is the same');
});

test('orders: open, late, received but not billed; summary', () => {
  const pos = [
    { id: 'a', ref: 'ORD-1', supplier: 'ABC', status: 'partially_received', expectedDelivery: '2026-12-10',
      items: [{ product: 'Milo', qty: 10, unitCost: 20, receivedQty: 4 }], grns: [{ at: '2026-12-09T03:00:00Z', lines: [{ name: 'Milo', qty: 4, unitCost: 20, amount: 80 }], billId: '' }] },
    { id: 'b', ref: 'ORD-2', supplier: 'XYZ', status: 'pending_approval', total: 500, items: [{ product: 'Tea', qty: 50, unitCost: 10 }] },
    { id: 'c', ref: 'ORD-3', supplier: 'XYZ', status: 'received', expectedDelivery: '2026-12-01', items: [{ product: 'Tea', qty: 5, unitCost: 10, receivedQty: 5 }],
      grns: [{ at: '2026-12-02T03:00:00Z', lines: [{ name: 'Tea', qty: 5, unitCost: 10, amount: 50 }], billId: 'bill1' }] },
  ];
  const rows = T.orderRows(pos, '2026-12-20');
  const a = rows.find((r) => r.id === 'a');
  assert.deepEqual([a.ordered, a.received, a.notBilled, a.toCome, a.late, a.daysLate, a.open], [200, 80, 80, 120, true, 10, true]);
  assert.equal(rows.find((r) => r.id === 'c').late, false, 'received: not late');
  const S = T.summary(rows, [{ balance: 40 }, { total: 15 }]);
  assert.deepEqual(S, { open: 1, openValue: 120, late: 1, waiting: 1, waitingValue: 500, notBilled: 80, notBilledCount: 1, held: 2, heldValue: 55 });
});

test('supplier record: on time, in full, days to deliver', () => {
  const pos = [
    { supplier: 'ABC', expectedDelivery: '2026-12-05', createdAt: '2026-12-01T00:00:00Z', items: [{ invId: 'm', product: 'Milo', qty: 10 }],
      grns: [{ at: '2026-12-04T00:00:00Z', lines: [{ invId: 'm', qty: 10 }] }] },
    { supplier: 'ABC', expectedDelivery: '2026-12-05', createdAt: '2026-12-01T00:00:00Z', items: [{ invId: 'm', product: 'Milo', qty: 10 }],
      grns: [{ at: '2026-12-09T00:00:00Z', lines: [{ invId: 'm', qty: 6 }] }, { at: '2026-12-12T00:00:00Z', lines: [{ invId: 'm', qty: 4 }] }] },
    { supplier: 'XYZ', items: [{ product: 'Tea', qty: 1 }], grns: [] },
  ];
  const s = T.supplierScores(pos);
  assert.equal(s.length, 1, 'only suppliers with deliveries');
  assert.deepEqual(s[0], { supplier: 'ABC', orders: 2, onTimePct: 50, inFullPct: 50, leadDays: 5.5 });
});

test('the order as text and as a printable page', () => {
  const t = T.orderText(po, 'Sairah Trading', (n) => 'RM ' + n.toFixed(2));
  assert.match(t, /^Purchase order ORD-0007 from Sairah Trading\nDeliver by 2026-12-10/);
  assert.match(t, /1\. Milo 1kg — 10 pcs @ RM 20\.00 = RM 200\.00/);
  assert.match(t, /Total RM 220\.00/);
  assert.doesNotMatch(t, /\n\n\n/);
  const h = T.orderHtml({ ...po, supplier: '<b>x</b>' }, { name: 'Sairah' });
  assert.match(h, /PURCHASE ORDER/);
  assert.match(h, /&lt;b&gt;x&lt;\/b&gt;/, 'escaped');
  assert.match(h, /220\.00/);
});

test('purchase orders are under the Approval Rules (finance chain)', () => {
  assert.equal(AM.KINDS.purchase_order.chain, 'finance');
  assert.equal(AM.KINDS.purchase_order.field, 'total');
  assert.ok(AM.FINANCE_KINDS.includes('purchase_order'));
  const wm = { uid: 'wm', role: 'warehouse_manager' };
  assert.equal(AM.needsApproval({}, 'purchase_order', 100, wm), true, 'the Warehouse Manager always asks');
  assert.equal(AM.pending(wm, 'now', 'purchase_order').atRole, 'finance', 'it starts with Finance');
  assert.equal(AM.needsApproval({}, 'purchase_order', 100, { uid: 'o', role: 'super_admin' }), false);
  const src = A.SOURCES.find((s) => s.key === 'purchaseOrder');
  assert.equal(src.col, 'hq_orders');
  assert.equal(src.matrix, 'purchase_order');
  const it = A.toItem('purchaseOrder', 'p1', { supplier: 'ABC', ref: 'ORD-1', items: [{}, {}], total: 300, approval: { status: 'pending', requestedBy: 'wm', requestedByName: 'Wan', requestedAt: '2026-12-01T00:00:00Z', atRole: 'finance', steps: [] } });
  assert.deepEqual([it.title, it.amount, it.atRole, it.who], ['ABC', 300, 'finance', 'Wan']);
  assert.equal(H.KINDS.purchase_order.col, 'hq_orders');
  assert.equal(AA.KINDS.purchase_order.col, 'hq_orders');
  assert.equal(AA.KINDS.purchase_order.phase({ approval: { status: 'pending' } }), 'waiting');
});

test('wiring: rules, server, ERP', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /function _apFinanceKind\(kind\) \{ return kind in \[[^\]]*'purchase_order'\]; \}/);
  for (const f of ['_mhCreateOk', '_mhSame', '_mhRelease', '_poStatusOk', '_poPlaceOk', '_poUpdateOk', '_poDecision']) assert.match(rules, new RegExp(`function ${f}\\(`), f);
  assert.match(rules, /_chRole\(\) in \['head_of_accounts', 'director', 'super_admin'\]/, 'the same releasers as the module');
  assert.match(rules, /&& _booksOpen\(request\.resource\.data\.get\('date', null\)\) && _mhCreateOk\(\)( && _fxBillOk\(request\.resource\.data\))?;/);
  assert.match(rules, /configId == 'threeWayMatch' && stsbActive\('head_of_accounts'\)/);
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.billMatchCheck = functions\.firestore\.document\(`\$\{erp\.erpCol\('purchase_invoices'\)\}\/\{id\}`\)\.onWrite/);
  assert.match(idx, /exports\.approvalAlertPurchaseOrder = _aaTrigger\('purchase_order'\);/);
  assert.match(read('build.js'), /'functions\/three-way-match\.js': 'vendor\/three-way-match\.js'/);
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/three-way-match\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /const approval = await _apNeeds\('purchase_order', total\);/);
  assert.match(p, /if \(key === 'purchaseOrder' && n\.status !== 'pending'\) patch\.status = ok \? 'ordered' : 'cancelled';/);
  assert.match(p, /\.\.\.\(p\.hqOrderId \? \{ matchHold: true, extras:/);
  assert.match(p, /'match\.released': \{ by: uid\(\)/);
  assert.match(p, /if \(one && one\.matchHold\) return showToast/);
  assert.match(p, /\$\{poCard\}/);
  for (const m of ['finance', 'accounts', 'assistant', 'director']) assert.match(p, new RegExp(`\\n  ${m}: \\[[^\\]]*'purchaseBills', 'hqOrders'`), m);
  assert.match(p, /\n  warehouse: \[[^\]]*'hqOrders', 'reorder'/);
  assert.match(read('js/reorder.js'), /const OPEN_PO = \['draft', 'pending_approval', 'ordered', 'partially_received'\];/);
});
