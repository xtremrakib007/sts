const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const QA = require('../functions/quick-approve.js');
const AA = require('../functions/approval-alerts.js');
const AM = require('../functions/approval-matrix.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('settings: on, up to RM 5,000, morning summary', () => {
  assert.deepEqual(QA.settings(), { on: true, maxAmount: 5000, morning: true });
  assert.deepEqual(QA.settings({ on: false, maxAmount: -3, morning: false }), { on: false, maxAmount: 5000, morning: false });
  assert.equal(QA.settings({ maxAmount: 0 }).maxAmount, 0);
});

test('which alerts carry the Approve button', () => {
  for (const k of QA.KINDS) assert.equal(AA.KINDS[k].at, 'approval', `${k} keeps its step on the approval`);
  assert.equal(QA.eligible({}, 'supplier_bill', 5000), true);
  assert.equal(QA.eligible({}, 'supplier_bill', 5000.01), false, 'above the amount: review in the ERP');
  assert.equal(QA.eligible({ on: false }, 'expense', 10), false);
  for (const k of ['write_off', 'discount', 'stock', 'leave', 'advance']) assert.equal(QA.eligible({}, k, 1), false, k);
});

test('tokens: one person, one request, one step, two days, once', () => {
  const t = QA.tokenDoc({ uid: 'fin', kind: 'expense', id: 'e1', atRole: 'finance', amount: 120, nowMs: 1000 });
  assert.deepEqual(t, { uid: 'fin', kind: 'expense', id: 'e1', atRole: 'finance', amount: 120, createdMs: 1000, expiresMs: 1000 + 48 * 3600e3 });
  assert.equal(QA.tokenProblem(t, 2000), '');
  assert.match(QA.tokenProblem(null, 2000), /no longer valid/);
  assert.match(QA.tokenProblem({ ...t, usedAt: 'x' }, 2000), /Already used/);
  assert.match(QA.tokenProblem(t, t.expiresMs + 1), /two days old/);
  assert.equal(QA.itemProblem(t, 'waiting', 'finance', true), '');
  assert.match(QA.itemProblem(t, 'approved', 'finance', true), /Already decided/);
  assert.match(QA.itemProblem(t, 'waiting', 'head_of_accounts', true), /another step/);
  assert.match(QA.itemProblem(t, 'waiting', 'finance', false), /do not let you/);
});

test('the decision: final within the limit, else passed up; the record changes as in the ERP', () => {
  const cfg = { expense: { limits: { finance: 1000, head_of_accounts: -1, director: -1 } } };
  const approval = AM.pending({ uid: 'aa', name: 'Aina', role: 'accounts_assistant' }, 't0', 'expense');
  const fin = { uid: 'fin', name: 'Farah', role: 'finance' };
  assert.equal(AM.mayApprove(cfg, 'expense', { amount: 500, requestedBy: 'aa', atRole: 'finance' }, fin), true);
  assert.equal(AM.mayApprove(cfg, 'expense', { amount: 500, requestedBy: 'fin', atRole: 'finance' }, fin), false, 'not their own');
  const ok = AM.decide(cfg, 'expense', approval, 500, fin, true, '', 't1');
  assert.deepEqual(QA.patch('expense', ok, true), { 'approval.status': 'approved', 'approval.decidedBy': 'fin', 'approval.decidedByName': 'Farah', 'approval.decidedAt': 't1', 'approval.note': '' });
  const up = AM.decide(cfg, 'expense', approval, 3000, fin, true, '', 't1');
  const p = QA.patch('expense', up, true);
  assert.equal(p['approval.atRole'], 'head_of_accounts');
  assert.equal(p['approval.steps'].length, 1);
  assert.equal(p.status, undefined);
  assert.equal(QA.patch('purchase_order', ok, true).status, 'ordered', 'an approved order is placed');
  assert.equal(QA.patch('purchase_order', up, true).status, undefined, 'still waiting');
  assert.equal(QA.patch('supplier_bill', { ...ok, status: 'rejected' }, false).status, 'void');
  const r = (x) => ({ finance: 'Finance', head_of_accounts: 'Head of Accounts' })[x] || x;
  assert.deepEqual(QA.resultText(ok, 'Expense', 'RM 500.00', r), { title: '✅ Approved: Expense', body: 'Expense RM 500.00 approved in your name.' });
  assert.equal(QA.resultText(up, 'Expense', 'RM 3000.00', r).title, '⬆️ Passed up to Head of Accounts');
});

test('the 8 am summary: per person, how many and the oldest', () => {
  const g = QA.morning([{ uids: ['fin', 'hoa'], hours: 30 }, { uids: ['fin'], hours: 2 }, { uids: [], hours: 99 }]);
  assert.deepEqual(g, [{ uid: 'fin', count: 2, oldestHours: 30 }, { uid: 'hoa', count: 1, oldestHours: 30 }]);
  const m = QA.morningMessage(g[0], '2026-12-21');
  assert.equal(m.title, '📥 2 waiting for you');
  assert.match(m.body, /oldest 30 h/);
  assert.deepEqual(m.data, { screen: 'approvals', type: 'approval_morning', notifId: 'apm_fin_2026-12-21' });
  assert.equal(QA.ageText(50), '2 days');
  assert.equal(QA.ageText(0.5), 'under 1 h');
});

test('wiring: server, service worker, ERP', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.quickDecision = functions\.https\.onRequest/);
  assert.match(idx, /exports\.approvalMorningSummary = functions\.pubsub\.schedule\('0 8 \* \* 1-6'\)\.timeZone\(LOC\.timeZone\)/);
  assert.match(idx, /async function _sendPush\(tokens, title, body, data = \{\}, opts = \{\}\)/);
  assert.match(idx, /QA\.eligible\(qa, kind, AA\.KINDS\[kind\]\.amount\(d\)\)/);
  assert.match(idx, /crypto\.randomBytes\(24\)\.toString\('hex'\)/, 'a 48-character token');
  assert.match(idx, /if \(!\/\^\[0-9a-f\]\{48\}\$\/\.test\(t\)\)/);
  assert.match(idx, /AM\.mayApprove\(cfg, kind, item, person\)/, 'the chain of command checked again');
  assert.match(idx, /acting: ACT\.activeFor\(acting, tok\.uid, nowMs\)/, 'stand-ins count');
  assert.match(idx, /tx\.update\(tokRef, \{ usedAt: nowIso, result:/, 'used once, kept');
  const sw = read('firebase-messaging-sw.js');
  assert.match(sw, /event\.action === 'approve' && data\.qt && \/\^https:/);
  assert.match(sw, /body: JSON\.stringify\(\{ t: data\.qt \}\)/);
  assert.match(sw, /\['screen', 'type', 'orderId', 'outletId', 'collectionId', 'notifId', 'kind', 'id'\]/);
  const p = read('public/portal/index.html');
  assert.match(p, /if \(page === 'approvals' && data\.id\) window\.__apFocus = /);
  assert.match(p, /async function _apFocusCard\(all\)/);
  assert.match(p, /\$\{focusCard\}/);
  assert.match(p, /setDoc\(doc\(_db, C\('config'\), 'quickApprove'\)/);
  assert.doesNotMatch(read('firestore.rules'), /stsb_quick_tokens/, 'tokens are server only (the catch-all denies)');
});
