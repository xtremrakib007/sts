// SaaS stage 4: the company's plan (js/plan.js), the platform's command
// (saas/plan.js), and where the apps and the server use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Plan = require('../js/plan.js');
const SP = require('../saas/plan.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('no plan document (Sairah): everything included, no limit, never locked', () => {
  const p = Plan.of(null);
  assert.deepEqual(p.modules, ['sales', 'erp', 'hr', 'shop', 'pos', 'whatsapp']);
  assert.equal(p.userLimit, Infinity);
  assert.deepEqual(Plan.standing(p, '2030-01-01'), { state: 'active' });
  assert.equal(Plan.notice(p, '2030-01-01', true), null);
  assert.ok(Plan.canAddStaff(p, Array(500).fill({ role: 'sales_rep' }), 10).ok);
  assert.ok(Plan.appPageAllowed(p, 'myhr') && Plan.erpPageAllowed(p, 'hrPayroll'));
});

test('modules: pages of a module not in the plan are closed; any product may be bought alone', () => {
  const p = Plan.of({ modules: ['erp'], userLimit: 10 });
  assert.deepEqual(p.modules, ['erp'], 'the ERP alone, without the Sales App');
  assert.ok(!Plan.has(p, 'hr') && !Plan.has(p, 'shop') && !Plan.has(p, 'sales'));
  assert.ok(!Plan.appPageAllowed(p, 'myhr'));
  assert.ok(!Plan.appPageAllowed(p, 'orders') && !Plan.appPageAllowed(p, 'newOrder'), 'no field sales');
  assert.ok(Plan.appPageAllowed(p, 'users') && Plan.appPageAllowed(p, 'products'), 'staff accounts and products stay');
  assert.ok(Plan.appPageAllowed(Plan.of({ modules: ['sales'] }), 'orders'));
  assert.ok(!Plan.erpPageAllowed(p, 'hrPayroll') && !Plan.erpPageAllowed(p, 'hrCashPay'));
  assert.ok(Plan.erpPageAllowed(p, 'invoices'));
});

test('staff limit: counts active staff only', () => {
  const p = Plan.of({ userLimit: 3 });
  const users = [{ role: 'admin' }, { role: 'sales_rep' }, { role: 'customer' }, { role: 'sales_rep', status: 'inactive' }, { role: 'driver', active: false }, { role: 'cashier', status: 'over_limit' }];
  assert.equal(Plan.staffCount(users), 2);
  assert.deepEqual(Plan.canAddStaff(p, users, 1), { ok: true, used: 2, limit: 3, left: 1 });
  assert.equal(Plan.canAddStaff(p, users, 2).ok, false, 'an import of 2 does not fit');
  assert.equal(Plan.of({ userLimit: 0 }).userLimit, Infinity, '0 = unlimited');
});

test('payment: due shows admins a notice; after the due date + grace the app locks by itself', () => {
  const due = Plan.of({ status: 'due', dueDate: '2026-12-01', graceDays: 7 });
  assert.equal(Plan.standing(due, '2026-11-25').state, 'due');
  assert.equal(Plan.notice(due, '2026-11-25', false), null, 'staff see nothing while it is only due');
  assert.match(Plan.notice(due, '2026-11-25', true).text, /due on 2026-12-01.*locks after 2026-12-08/);
  assert.equal(Plan.standing(due, '2026-12-08').state, 'due', 'last day of grace');
  assert.equal(Plan.standing(due, '2026-12-09').state, 'suspended');
  assert.equal(Plan.notice(due, '2026-12-09', false).kind, 'suspended', 'then everyone is locked out');
  // An active plan with a due date coming up says nothing until the day
  const soon = Plan.of({ status: 'active', dueDate: '2026-12-01' });
  assert.equal(Plan.standing(soon, '2026-11-30').state, 'active');
  assert.equal(Plan.standing(soon, '2026-12-02').state, 'due');
  assert.equal(Plan.standing(Plan.of({ status: 'suspended' }), '2020-01-01').state, 'suspended');
  assert.match(Plan.notice(Plan.of({ status: 'suspended', message: 'Invoice #12.' }), '2026-01-01', true).text, /^Invoice #12\. Payment is overdue/);
});

test('the platform command: profile changes, Firestore document, checks', () => {
  const t = JSON.parse(read('saas/tenants/demo.json'));
  const n = SP.change(t, { status: 'due', due: '2026-12-01', users: 12, modules: 'erp,hr', message: 'Inv 7' });
  assert.deepEqual(n.modules, ['erp', 'hr']);
  assert.deepEqual(n.products, ['erp']);
  assert.throws(() => SP.change(t, { modules: ',' }), /at least one/);
  assert.deepEqual([n.plan.status, n.plan.dueDate, n.plan.userLimit, n.plan.message], ['due', '2026-12-01', 12, 'Inv 7']);
  const paid = SP.change(n, { status: 'active' });
  assert.equal(paid.plan.dueDate, undefined, 'paying clears the due date');
  assert.throws(() => SP.change(t, { status: 'maybe' }), /active, due or suspended/);
  assert.throws(() => SP.change(t, { due: '1/12/2026' }), /2026-12-01/);
  assert.throws(() => SP.change(t, { modules: 'erp,crm' }), /Unknown module/);
  const doc = SP.subscriptionOf(n);
  assert.deepEqual(SP.toFields({ a: ['x'], n: 12, s: 'y' }), { a: { arrayValue: { values: [{ stringValue: 'x' }] } }, n: { integerValue: '12' }, s: { stringValue: 'y' } });
  assert.equal(doc.userLimit, 12);
  const calls = [];
  const before = read('saas/tenants/demo.json');
  SP.setPlan('demo', { status: 'suspended' }, { run: (c, a) => { calls.push([c, ...a].join(' ')); return c === 'gcloud' ? 'TOKEN' : 'ok'; }, log: () => {}, save: false });
  assert.ok(calls.some((c) => c.includes('PATCH https://firestore.googleapis.com/v1/projects/demo-niaga-app/databases/(default)/documents/config/subscription') && c.includes('"suspended"')));
  assert.equal(read('saas/tenants/demo.json'), before);
  assert.throws(() => SP.setPlan('sairah', {}, { run: () => '', log: () => {} }), /no plan/);
});

test('wired in: rules, server limit, Sales App and ERP', () => {
  assert.equal(read('functions/plan.js'), read('js/plan.js'), 'the functions use an exact copy');
  assert.match(read('firestore.rules'), /allow write: if isSignedIn\(\) && _isOwner\(ud\(\)\) && !\(docId in \['subscription', 'security'\]\);/);
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.enforceStaffLimit = functions\.firestore\.document\('users\/\{uid\}'\)\s*\.onWrite/);
  assert.match(fn, /status: 'over_limit'/);
  assert.match(fn, /updateUser\(ctx\.params\.uid, \{ disabled: true \}\)/);
  assert.match(read('js/boot.js'), /await _loadPlan\(\);\s*if \(_planBlocked\(\)\) return;/);
  assert.match(read('js/ui.js'), /Plan\.appPageAllowed\(window\.__PLAN,pg\)/);
  assert.match(read('index.html'), /page:'myhr'[^\n]*module:'hr'/);
  assert.match(read('js/users.js'), /if\(!\(await _planStaffRoom\(1\)\)\)return;/);
  assert.match(read('js/users.js'), /if\(!\(await _planStaffRoom\(_uimp\.people\.length\)\)\)return;/);
  const p = read('public/portal/index.html');
  assert.match(p, /if \(await _applyPlan\(\)\) return;/);
  assert.match(p, /window\.Plan\.erpPageAllowed\(window\.__PLAN, page\)/);
  assert.ok(p.indexOf('/vendor/plan.js') > 0);
  assert.match(read('saas/deploy.js'), /require\('\.\/plan\.js'\)\.setPlan\(id, \{\}/);
});

test('admin sign-in codes: off unless the platform turns them on for a company', () => {
  const t = JSON.parse(read('saas/tenants/demo.json'));
  assert.equal(SP.subscriptionOf(t).adminOtp, false, 'off by default');
  const on = SP.change(t, { adminOtp: 'on' });
  assert.equal(SP.subscriptionOf(on).adminOtp, true);
  assert.equal(SP.subscriptionOf(SP.change(on, { status: 'active' })).adminOtp, true, 'paying does not turn it off');
  assert.equal(SP.subscriptionOf(SP.change(on, { adminOtp: 'off' })).adminOtp, false);
  assert.throws(() => SP.change(t, { adminOtp: 'maybe' }), /on or off/);
  assert.deepEqual(SP.toFields({ adminOtp: true }), { adminOtp: { booleanValue: true } });
});

test('a week before the due date, admins see "renews soon" (staff see nothing)', () => {
  const p = Plan.of({ status: 'active', dueDate: '2027-01-10', payUrl: 'https://pay.example/x' });
  assert.equal(Plan.notice(p, '2027-01-02', true), null, 'not yet: 8 days before');
  const n = Plan.notice(p, '2027-01-03', true);
  assert.deepEqual([n.kind, n.days, n.title, n.payUrl], ['soon', 7, 'Your plan renews in 7 days', 'https://pay.example/x']);
  assert.match(n.text, /due on 2027-01-10/);
  assert.equal(Plan.notice(p, '2027-01-09', true).title, 'Your plan renews tomorrow');
  assert.equal(Plan.notice(p, '2027-01-05', false), null);
  assert.equal(Plan.notice(p, '2027-01-10', true).kind, 'due', 'on the day it is due');
  assert.match(read('public/portal/index.html'), /n\.kind === 'due' \|\| n\.kind === 'soon'/, 'the ERP shows it as a bar');
});
