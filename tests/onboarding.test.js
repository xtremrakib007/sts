// New outlet credit application (js/onboarding.js = functions/onboarding.js) and its wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ON = require('../js/onboarding.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const good = { company: 'Kedai Ali Sdn Bhd', regNo: '202301012345', ownerIc: '850101-14-5678', requestedLimit: 5000, requestedTerm: '30', yearsTrading: 6,
  businessType: 'grocery', ownership: 'owned', photos: { shop: 'u1', ssm: 'u2', ic: 'u3' } };

test('what an application needs', () => {
  assert.equal(ON.problem(good), '');
  assert.match(ON.problem({ ...good, company: '' }), /business name/);
  assert.match(ON.problem({ ...good, regNo: '12' }), /SSM/);
  assert.match(ON.problem({ ...good, ownerIc: '8501011' }), /IC/);
  assert.match(ON.problem({ ...good, requestedLimit: 50 }), /100 to 200000/);
  assert.match(ON.problem({ ...good, requestedTerm: '90' }), /term/);
  assert.match(ON.problem({ ...good, photos: { shop: 'u1' } }), /ssm certificate, owner's ic/);
});

test('the same business elsewhere', () => {
  const outlets = [{ id: 'me', regNo: '202301012345' }, { id: 'a', regNo: '2023 0101 2345' }, { id: 'b', ownerIc: '850101145678' }, { id: 'c', phone: '012-345 6789' }, { id: 'd', phone: '0199999999' }];
  assert.deepEqual(ON.sameBusiness({ ...good, phone: '+60123456789' }, outlets, 'me').map((o) => o.id), ['a', 'b', 'c']);
  assert.deepEqual(ON.sameBusiness({ company: 'x' }, outlets, 'me'), []);
});

test('score and recommended limit', () => {
  const s = ON.score(good, { outlets: 0 });
  assert.equal(s.score, 80);
  assert.equal(s.band, 'good');
  assert.equal(s.recommendedLimit, 5000, '1.5 × 5000 capped at what was asked');
  assert.equal(s.recommendedTerm, '30');
  const young = ON.score({ ...good, yearsTrading: 1, ownership: 'rented', requestedLimit: 9000 }, {});
  assert.equal(young.score, 40);
  assert.equal(young.recommendedLimit, 2500);
  assert.equal(young.recommendedTerm, '14', 'a shorter term when the score is only fair');
  const bad = ON.score(good, { outlets: 1, overdue: 800, writtenOff: 1200 });
  assert.equal(bad.score, 15);
  assert.equal(bad.band, 'poor');
  assert.equal(bad.recommendedLimit, 0);
  assert.equal(bad.recommendedTerm, 'bill_to_bill');
  assert.ok(bad.why.some((w) => /written off/.test(w)));
  assert.equal(ON.score(good, { outlets: 2, owes: 100, overdue: 0 }).score, 90, 'up to date elsewhere');
  assert.equal(ON.score(good, { outlets: 1, writtenOff: 500 }).score, 40, 'a write-off elsewhere is never up to date');
});

test('decisions, the outlet change and the order hold', () => {
  assert.equal(ON.decisionProblem({ decision: 'approve', limit: 3000, term: '14' }), '');
  assert.match(ON.decisionProblem({ decision: 'approve', limit: 0, term: '14' }), /limit/);
  assert.match(ON.decisionProblem({ decision: 'cash', note: '' }), /why/);
  assert.match(ON.decisionProblem({}), /Choose/);
  assert.deepEqual(ON.outletPatch({ decision: 'approve', limit: 3000.4, term: '14' }, 'f1', 'T'),
    { creditDecidedBy: 'f1', creditDecidedAt: 'T', creditApplication: 'approve', paymentType: 'credit', creditStatus: 'approved', creditApprovedBy: 'f1', creditLimit: 3000, creditTerm: '14' });
  assert.equal(ON.outletPatch({ decision: 'reject', note: 'bad history' }, 'f1', 'T').paymentType, 'cash');
  assert.equal(ON.pendingHold({ paymentType: 'credit', creditStatus: 'approved' }, 10), null);
  assert.equal(ON.pendingHold({ paymentType: 'cash', creditStatus: 'pending' }, 10), null);
  const h = ON.pendingHold({ paymentType: 'credit', creditStatus: 'pending', creditLimit: 2000 }, 350, 'T');
  assert.deepEqual(h, { status: 'pending', reason: 'not_approved', limit: 2000, outstanding: 0, orderTotal: 350, exceededBy: 0, at: 'T' });
});

test('wiring: copies, server, rules, apps', () => {
  assert.equal(read('functions/onboarding.js'), read('js/onboarding.js'));
  const idx = read('functions/index.js');
  assert.match(idx, /const notYet = ONB\.pendingHold\(outlet, order\.total\);\s*if \(notYet\) return notYet;/);
  assert.match(idx, /exports\.creditApplicationNew = functions\.firestore\.document\(`\$\{erp\.erpCol\('credit_applications'\)\}\/\{outletId\}`\)\.onCreate/);
  assert.match(idx, /exports\.creditApplicationDecided = /);
  const r = read('firestore.rules');
  assert.match(r, /match \/stsb_credit_applications\/\{outletId\} \{/);
  assert.match(r, /affectedKeys\(\)\.hasOnly\(\['decision', 'decisionLimit', 'decisionTerm', 'decisionNote', 'decidedBy', 'decidedAt'\]\)/);
  assert.match(read('storage.rules'), /match \/credit_docs\/\{outletId\}\/\{file\} \{/);
  const html = read('index.html');
  assert.ok(html.indexOf('js/onboarding.js') > html.indexOf('js/load-order.js') && html.indexOf('js/credit-app.js') > html.indexOf('js/onboarding.js'));
  assert.match(read('js/orders.js'), /h\.reason==='not_approved'/);
  assert.match(read('js/outlets.js'), /openCreditApp\(newRef\.id,data\)/);
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/onboarding\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /creditApps: \(\) => window\.creditAppsPage\(\),/);
  const roles = require('../js/roles.js');
  for (const r2 of ['finance', 'head_of_accounts', 'director']) assert.ok(roles.PORTAL_MODES[r2].pages.includes('creditApps'), r2);
});
