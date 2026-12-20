const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AR = require('../functions/access-review.js');
const AM = require('../functions/approval-matrix.js');
const audit = require('../functions/audit.js');
const roles = require('../js/roles.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const NOW = Date.parse('2026-12-20T03:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();

test('last activity: the later of the last sign-in and the last activity in the app', () => {
  assert.equal(AR.lastActive({ lastSignIn: daysAgo(10), lastSeen: daysAgo(2) }), daysAgo(2));
  assert.equal(AR.lastActive({ lastSignIn: daysAgo(1), lastSeen: daysAgo(40) }), daysAgo(1));
  assert.equal(AR.lastActive({}), '');
  assert.equal(AR.lastActive({ lastSeen: { seconds: (NOW - 86400000) / 1000 } }), daysAgo(1), 'a Firestore Timestamp');
  assert.equal(AR.daysSince(daysAgo(31), NOW), 31);
  assert.equal(AR.daysSince('', NOW), 0);
});

test('inactive: 30 days or more without use; never signed in counts from when the account was made', () => {
  assert.equal(AR.inactive({ role: 'sales_rep', lastSeen: daysAgo(30) }, NOW), true);
  assert.equal(AR.inactive({ role: 'sales_rep', lastSeen: daysAgo(29) }, NOW), false);
  assert.equal(AR.inactive({ role: 'finance', createdAt: daysAgo(45) }, NOW), true, 'never signed in, made 45 days ago');
  assert.equal(AR.inactive({ role: 'finance', createdAt: daysAgo(5) }, NOW), false, 'new account');
  assert.equal(AR.inactive({ role: 'finance' }, NOW), false, 'no dates at all: nothing to go by');
  assert.equal(AR.inactive({ role: 'sales_rep', status: 'disabled', lastSeen: daysAgo(90) }, NOW), false, 'already off');
  assert.equal(AR.inactive({ role: 'admin', isOwner: true, lastSeen: daysAgo(90) }, NOW), false, 'the owner is never flagged');
  assert.equal(AR.inactive({ role: 'director', lastSeen: daysAgo(10) }, NOW, 7), true, 'another limit');
});

test('switched off: disabled, inactive, over the staff limit, or active false', () => {
  for (const s of ['disabled', 'inactive', 'over_limit', 'left', 'deleted']) assert.equal(AR.isOff({ status: s }), true, s);
  assert.equal(AR.isOff({ status: 'active' }), false);
  assert.equal(AR.isOff({}), false);
  assert.equal(AR.isOff({ active: false }), true);
});

const MODES = { limited: { finance: 'finance', director: 'director', storeman: 'store' },
  pages: { finance: ['approvals', 'journal'], director: ['directorDash', 'accessReview'], store: ['picking'] } };

test('ERP pages: all for admins, the mode pages for the PRD roles, none for Sales App roles', () => {
  for (const r of ['admin', 'super_admin', 'sub_admin', 'erp_user']) assert.equal(AR.pagesFor(r, MODES), 'all', r);
  assert.deepEqual(AR.pagesFor('finance', MODES), ['approvals', 'journal']);
  assert.deepEqual(AR.pagesFor('storeman', MODES), ['picking']);
  assert.deepEqual(AR.pagesFor('sales_rep', MODES), []);
  assert.deepEqual(AR.pagesFor('', MODES), []);
  const list = AR.pagesFor('finance', MODES); list.push('x');
  assert.deepEqual(MODES.pages.finance, ['approvals', 'journal'], 'a copy, not the portal list');
});

const CFG = {
  expense: { limits: { finance: 500, head_of_accounts: 5000, director: -1 } },
  discount: { limits: { sub_admin: 0, head_of_sales: 50, director: -1 } },
};

test('approval limits (chain of command): what each role finalises at its step; 0 = checks and passes up', () => {
  const fin = AR.approvalLimits(CFG, { role: 'finance', status: 'active' }, AM);
  const exp = fin.filter((l) => l.kind === 'expense');
  assert.deepEqual(exp.map((l) => [l.over, l.upTo]), [[0, 500]]);
  assert.equal(AR.limitText(exp[0]), 'Up to 500.00');
  assert.ok(fin.some((l) => l.kind === 'supplier_bill' && l.upTo === -1), 'no limit set: any amount');
  assert.ok(!fin.some((l) => l.kind === 'discount' || l.kind === 'stock'), 'only their own chain');

  const hoa = AR.approvalLimits(CFG, { role: 'head_of_accounts' }, AM).filter((l) => l.kind === 'expense');
  assert.equal(AR.limitText(hoa[0], (n) => 'RM ' + n), 'Up to RM 5000');

  const dir = AR.approvalLimits(CFG, { role: 'director' }, AM);
  assert.equal(AR.limitText(dir.find((l) => l.kind === 'expense')), 'Any amount');
  assert.ok(dir.some((l) => l.kind === 'discount'));
  assert.equal(AR.limitText(AR.approvalLimits({}, { role: 'head_of_accounts' }, AM).find((l) => l.kind === 'write_off')), 'Checks and passes up');

  const hos = AR.approvalLimits(CFG, { role: 'head_of_sales' }, AM);
  assert.deepEqual(hos.map((l) => l.kind), ['discount']);
  assert.equal(AR.limitText(hos[0]), 'Up to 50.00');
  assert.equal(AR.limitText(AR.approvalLimits(CFG, { role: 'sub_admin' }, AM)[0]), 'Checks and passes up');
});

test('approval limits: the owner approves everything; a rep, or someone switched off, nothing', () => {
  const own = AR.approvalLimits(CFG, { role: 'admin', isOwner: true }, AM);
  assert.equal(own.length, Object.keys(AM.KINDS).length);
  assert.ok(own.every((l) => AR.limitText(l) === 'Any amount'));
  assert.deepEqual(AR.approvalLimits(CFG, { role: 'sales_rep' }, AM), []);
  assert.deepEqual(AR.approvalLimits(CFG, { role: 'director', status: 'disabled' }, AM), []);
  assert.deepEqual(AR.approvalLimits(CFG, { role: 'director' }, null), []);
  // No rules saved: today's defaults (warehouse manager approves stock).
  assert.ok(AR.approvalLimits({}, { role: 'warehouse_manager' }, AM).some((l) => l.kind === 'stock' && l.upTo === -1));
});

test('two-step sign-in: on when set up; missing only for the roles that need it', () => {
  assert.equal(AR.twoStep({ role: 'admin', twoStep: true }), 'on');
  assert.equal(AR.twoStep({ role: 'admin' }), 'off');
  assert.equal(AR.twoStep({ role: 'super_admin' }), 'off');
  assert.equal(AR.twoStep({ role: 'finance', appRole: 'admin' }), 'off', 'an admin in the Sales App');
  assert.equal(AR.twoStep({ role: 'sales_rep' }), 'n/a');
  assert.deepEqual(AR.TWO_STEP_ROLES, ['admin', 'super_admin'], 'the same roles as functions/otp.js');
  assert.match(read('functions/otp.js'), /OTP_ROLES = \['admin', 'super_admin'\]/);
});

test('build: one row per person, the ERP profile wins, both roles shown when they differ', () => {
  const app = {
    a: { name: 'Aina', email: 'a@x', role: 'sales_rep', lastSeen: daysAgo(3), zoneName: 'KL', createdAt: daysAgo(100) },
    b: { name: 'Badrul', role: 'admin', status: 'active' },
    c: { name: 'Chong', role: 'admin', isOwner: true },
  };
  const erp = { b: { name: 'Badrul H.', role: 'finance', jobTitle: 'Accountant' }, d: { name: 'Dina', role: 'director' } };
  const auth = { a: { lastSignIn: 'Sat, 05 Dec 2026 01:00:00 GMT' }, d: { disabled: true, created: daysAgo(60) } };
  const staff = AR.build(app, erp, auth, { c: true });
  assert.deepEqual(staff.map((p) => p.uid), ['a', 'b', 'c', 'd'], 'sorted by name');
  const [a, b, c, d] = staff;
  assert.equal(a.role, 'sales_rep');
  assert.equal(a.lastSignIn, '2026-12-05T01:00:00.000Z');
  assert.equal(a.zoneName, 'KL');
  assert.equal(b.role, 'finance');
  assert.equal(b.name, 'Badrul H.');
  assert.equal(b.jobTitle, 'Accountant');
  assert.equal(b.appRole, 'admin');
  assert.equal(c.isOwner, true);
  assert.equal(c.twoStep, true);
  assert.equal(d.signInBlocked, true);
  assert.equal(d.createdAt, daysAgo(60));
  assert.equal(d.status, 'active');
  assert.ok(!('appRole' in a));
});

test('summary and who may be switched off', () => {
  const staff = [
    { uid: '1', role: 'admin', isOwner: true, lastSeen: daysAgo(1) },
    { uid: '2', role: 'admin', lastSeen: daysAgo(40) },
    { uid: '3', role: 'sales_rep', status: 'disabled' },
    { uid: '4', role: 'finance', lastSeen: daysAgo(2) },
  ];
  assert.deepEqual(AR.summary(staff, NOW), { total: 4, active: 3, off: 1, inactive: 1, twoStepMissing: 2, owners: 1 });
  assert.match(AR.switchProblem(staff[0], { uid: '9' }), /owner/);
  assert.match(AR.switchProblem({ uid: '9', role: 'super_admin' }, { uid: '1' }), /owner/);
  assert.match(AR.switchProblem(staff[1], { uid: '2' }), /your own/);
  assert.equal(AR.switchProblem(staff[1], { uid: '1' }), '');
  assert.ok(AR.switchProblem(null, { uid: '1' }));
});

test('change log text: role, status, owner flag, zone and job title', () => {
  const label = (r) => roles.label(r);
  assert.equal(AR.changeText({ action: 'permission change', changes: { role: { from: 'sales_rep', to: 'finance' } } }, label),
    `role: ${roles.label('sales_rep')} → ${roles.label('finance')}`);
  assert.equal(AR.changeText({ action: 'status: active → disabled', changes: { status: { from: 'active', to: 'disabled' } } }), 'status: active → disabled');
  assert.equal(AR.changeText({ changes: { jobTitle: { from: null, to: 'CEO' }, isOwner: { from: false, to: true } } }), 'job title: — → CEO · owner: false → true');
  assert.equal(AR.changeText({ action: 'create', changes: {} }), 'Account made');
  assert.equal(AR.changeText({ action: 'update', changes: { phone: { from: 1, to: 2 } } }), 'update');
});

test('the audit trail records role and access changes with who did it', () => {
  const w = audit.WATCH.find((x) => x.name === 'Users');
  for (const f of ['role', 'status', 'isOwner', 'zoneId', 'jobTitle']) assert.ok(w.fields.includes(f), f);
  assert.ok(audit.WATCH.find((x) => x.name === 'ErpUsers').fields.includes('jobTitle'));
  const e = audit.entry(w, 'users/u1', 'u1', { role: 'sales_rep', updatedBy: 'x' }, { role: 'finance', updatedBy: 'owner1' });
  assert.equal(e.by, 'owner1');
  assert.equal(e.action, 'permission change');
  assert.equal(audit.entry(w, 'users/u1', 'u1', { lastSeen: 1 }, { lastSeen: 2 }), null, 'sign-in pings are not changes');
  // The Sales App stamps who disabled someone or moved their zone.
  assert.match(read('js/users.js'), /\{status:newStatus,updatedBy:CU\.uid\}/);
  assert.match(read('js/misc.js'), /\{zoneId:newZoneId,zoneName:newZoneName,updatedBy:CU\.uid\}/);
});

test('server: snapshot, on-request rebuild and the owner switch', () => {
  const src = read('functions/index.js');
  assert.match(src, /exports\.accessReviewDaily = functions\.pubsub\.schedule/);
  assert.match(src, /exports\.accessReviewNow = functions\.firestore\.document\(`\$\{erp\.erpCol\('access_review'\)\}\/request`\)/);
  assert.match(src, /exports\.accessSwitch = functions\.firestore\.document\(`\$\{erp\.erpCol\('access_switch'\)\}\/\{uid\}`\)/);
  const sw = src.slice(src.indexOf('exports.accessSwitch'), src.indexOf('exports.accessSwitch') + 2200);
  assert.match(sw, /a\.requestedAt === b\.requestedAt/, 'its own result does not run it again');
  assert.match(sw, /AR\.switchProblem/, 'the owner account is refused on the server too');
  assert.match(sw, /updatedBy: a\.by/, 'audit_trail records who');
  assert.match(sw, /updateUser\(uid, \{ disabled: !on \}\)/);
  assert.match(sw, /revokeRefreshTokens\(uid\)/);
  assert.match(src, /db\(\)\.collection\('otpSecrets'\)\.get\(\)/);
});

test('rules: Director and owner read the list; only the owner switches; stamps are honest', () => {
  const r = read('firestore.rules');
  const ar = r.slice(r.indexOf('match /stsb_access_review/{docId}'), r.indexOf('match /stsb_access_switch/{uid}'));
  assert.match(ar, /allow read: if isStsbERPAdmin\(\) \|\| isStsbDirector\(\);/);
  assert.match(ar, /docId == 'request'/);
  assert.match(ar, /hasOnly\(\['requestedAt', 'by'\]\)/);
  const sw = r.slice(r.indexOf('match /stsb_access_switch/{uid}'), r.indexOf('match /stsb_budget_alerts'));
  assert.match(sw, /allow create, update: if isStsbERPAdmin\(\)/);
  assert.match(sw, /uid != request\.auth\.uid/);
  assert.match(sw, /allow delete: if false;/);
  const au = r.slice(r.indexOf('match /audit_trail/{entryId}'), r.indexOf('match /audit_log/{entryId}'));
  assert.match(au, /isStsbDirector\(\) && resource\.data\.get\('kind', ''\) in \['user', 'erp_user'\]/);
  assert.match(au, /allow write: if false;/);
  const us = r.slice(r.indexOf('match /users/{uid} {'), r.indexOf('allow delete', r.indexOf('match /users/{uid} {')));
  assert.match(us, /request\.resource\.data\.get\('updatedBy', ''\) == request\.auth\.uid/);
  const idx = JSON.parse(read('firestore.indexes.json')).indexes;
  assert.ok(idx.some((i) => i.collectionGroup === 'audit_trail' && i.fields.map((f) => f.fieldPath).join() === 'kind,at'));
});

test('portal: the page is registered, the Director has it, the module is loaded', () => {
  const h = read('public/portal/index.html');
  assert.match(h, /<script defer src="\/vendor\/access-review\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'functions\/access-review\.js': 'vendor\/access-review\.js'/);
  assert.match(h, /data-page="accessReview"/);
  assert.match(h, /accessReview: +\{title:'Who has access'/);
  assert.match(h, /accessReview: \(\) => window\.accessReviewPage\(\)/);
  const dir = h.match(/\n  director: \[([^\]]+)\]/)[1];
  assert.ok(dir.includes("'accessReview'"));
  assert.ok(roles.PORTAL_MODES.director.pages.includes('accessReview'));
  // The Director's only write here is asking for a fresh list.
  const rb = h.slice(h.indexOf('window.arRebuild'), h.indexOf('window.arSwitch'));
  assert.match(rb, /window\.__apDeciding = true/);
  assert.match(rb, /finally \{ window\.__apDeciding = false; \}/);
  // Only the owner sees the switch.
  assert.match(h, /const _arOwner = \(\) => _appRole === 'erp' && \(_user\?\.role === 'super_admin' \|\| \(_user\?\.role === 'admin' && _user\?\.isOwner === true\)\)/);
});
