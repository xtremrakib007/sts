const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const AM = require('../functions/approval-matrix.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NOW = '2026-12-20T09:00:00.000Z';

test('js/approval-matrix.js is an identical copy of the server one', () => {
  assert.equal(read('js/approval-matrix.js'), read('functions/approval-matrix.js'));
});

test('wiring: build list, script tags, home tile, notification, order flow', () => {
  const build = read('build.js'), html = read('index.html');
  assert.match(build, /'js\/approval-matrix\.js', 'js\/discount-chain\.js'/);
  assert.match(html, /<script src="js\/approval-matrix\.js(?:\?v=\w+)?"><\/script>\s*<script src="js\/discount-chain\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(html, /page:'discountChain'[^\n]*roles:\['sub_admin','head_of_sales','director'\][^\n]*action:'openDiscountChain'/);
  assert.match(read('js/fcm.js'), /data\.screen === 'discountChain'/);
  const orders = read('js/orders.js');
  assert.match(orders, /atRole:'sub_admin', steps:\[\]/);
  assert.match(orders, /discountPatch\(o,true,''\)/);
  assert.match(read('functions/index.js'), /exports\.discountChainAlert/);
  assert.match(read('package.json'), /npm run test:chain-of-command/);
});

test('finance: RM 30,000: Finance and HoA pass up, the Director decides (the AA only enters, never approves)', () => {
  const cfg = { supplier_payment: { limits: { accounts_assistant: 0, finance: 5000, head_of_accounts: 20000, director: -1 } } };
  const rm = { uid: 'rm', role: 'sub_admin', status: 'active' };
  let a = AM.pending(rm, NOW, 'supplier_payment');
  assert.equal(a.atRole, 'finance');
  assert.equal(AM.mayApprove(cfg, 'supplier_payment', { amount: 30000, requestedBy: 'rm', atRole: 'finance' }, { uid: 'aa', role: 'accounts_assistant', status: 'active' }), false);
  const people = {
    accounts_assistant: { uid: 'aa', name: 'Aisyah', role: 'accounts_assistant', status: 'active' },
    finance: { uid: 'fin', name: 'Farid', role: 'finance', status: 'active' },
    head_of_accounts: { uid: 'hoa', name: 'Hana', role: 'head_of_accounts', status: 'active' },
    director: { uid: 'dir', name: 'Danial', role: 'director', status: 'active' },
  };
  for (const r of ['finance', 'head_of_accounts']) {
    // Nobody else may decide at this step; the requester never.
    assert.equal(AM.mayApprove(cfg, 'supplier_payment', { amount: 30000, requestedBy: 'rm', atRole: a.atRole }, people.director), r === 'director');
    assert.equal(AM.mayApprove(cfg, 'supplier_payment', { amount: 30000, requestedBy: 'rm', atRole: a.atRole }, rm), false);
    a = AM.decide(cfg, 'supplier_payment', a, 30000, people[r], true, '', NOW);
    assert.equal(a.status, 'pending');
  }
  assert.equal(a.atRole, 'director');
  assert.deepEqual(a.steps.map((s) => s.role), ['finance', 'head_of_accounts']);
  a = AM.decide(cfg, 'supplier_payment', a, 30000, people.director, true, '', NOW);
  assert.equal(a.status, 'approved');
  assert.equal(a.decidedBy, 'dir');
});

function sandbox(user, cfg) {
  const ctx = { console, ApprovalMatrix: AM, CU: user, window: {}, module: { exports: {} } };
  vm.createContext(ctx);
  vm.runInContext(read('js/discount-chain.js') + `\n;_dcCfg=${JSON.stringify(cfg)};_dcCfgAt=Date.now();`, ctx);
  return ctx;
}
const order = (x = {}) => ({ id: 'ORD-1', subtotal: 1000, total: 1000, createdBy: 'rep',
  discount: { type: 'multi', amount: 300, status: 'pending', requestedBy: 'rep', atRole: 'sub_admin', steps: [], ...x } });

test('Sales App discount: RM above their limit passes up, the Head of Sales finalises', () => {
  const cfg = { discount: { limits: { sub_admin: 100, head_of_sales: 500, director: -1 } } };
  const rm = sandbox({ uid: 'rm', name: 'Rina', role: 'sub_admin', zoneId: 'z1' }, cfg);
  const o = order();
  assert.equal(rm.discountMine(o), true);
  const p1 = rm.discountPatch(o, true, '');
  assert.equal(p1._passedTo, 'head_of_sales');
  assert.deepEqual(Object.keys(p1).sort(), ['_passedTo', 'discount', 'updatedAt']);
  assert.equal(p1.discount.status, 'pending');
  assert.equal(p1.discount.steps.length, 1);
  assert.equal(p1.discount.steps[0].role, 'sub_admin');
  const o2 = { ...o, discount: p1.discount };
  assert.equal(rm.discountMine(o2), false);
  const hos = sandbox({ uid: 'hos', name: 'Hakim', role: 'head_of_sales' }, cfg);
  assert.equal(hos.discountMine(o2), true);
  const p2 = hos.discountPatch(o2, true, '');
  assert.equal(p2.discount.status, 'approved');
  assert.equal(p2.discount.decidedBy, 'hos');
  assert.equal(p2.total, 700);
  assert.equal(p2.status, 'Confirmed');
  assert.equal(p2.erpHeld, false);
  // Only the fields the root orders rule allows.
  for (const k of Object.keys(p2)) assert.ok(['discount', 'status', 'total', 'erpHeld', 'approvedBy', 'approvedAt', 'approvedByName', 'updatedAt'].includes(k), k);
});

test('Sales App discount: rejection is final at full price; other zones and own orders are not mine', () => {
  const cfg = { discount: { limits: { sub_admin: 100 } } };
  const rm = sandbox({ uid: 'rm', role: 'sub_admin', zoneId: 'z1' }, cfg);
  const p = rm.discountPatch(order(), false, 'too much');
  assert.equal(p.discount.status, 'rejected');
  assert.equal(p.total, 1000);
  assert.equal(rm.discountMine({ ...order(), zoneId: 'z2' }), false);
  const rep = sandbox({ uid: 'rep', role: 'sub_admin' }, cfg);
  assert.equal(rep.discountMine(order()), false);
  // The Sales App admin sits at the top: decides at any step.
  const admin = sandbox({ uid: 'ad', role: 'admin' }, cfg);
  assert.equal(admin.discountPatch(order({ atRole: 'head_of_sales' }), true, '').discount.status, 'approved');
});

test('Sales App discount: defaults keep the old behaviour (the RM finalises)', () => {
  const rm = sandbox({ uid: 'rm', role: 'sub_admin' }, {});
  assert.equal(rm.discountPatch(order({ amount: 99999 }), true, '').discount.status, 'approved');
});
