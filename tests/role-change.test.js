// Changing a staff member's role: who may give what (js/role-change.js =
// functions/role-change.js), and the wiring in the ERP, the Sales App, the
// server and the rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const RC = require('../js/role-change.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const owner = { uid: 'o', role: 'admin', isOwner: true };
const director = { uid: 'd', role: 'director' };
const hr = { uid: 'h', role: 'hr_manager' };
const admin = { uid: 'a', role: 'admin', zoneId: 'z1' };
const rep = { uid: 'r', role: 'sales_rep', zoneId: 'z1' };
const ok = { reason: 'Promoted from 1 January' };

test('who may change roles, and which roles they may give', () => {
  for (const p of [owner, director, hr, admin, { uid: 's', role: 'super_admin' }]) assert.ok(RC.canChange(p), p.role);
  for (const role of ['sales_rep', 'finance', 'head_of_sales', 'sub_admin', 'storeman']) assert.equal(RC.canChange({ uid: 'x', role }), false, role);
  assert.equal(RC.canChange({ ...director, status: 'disabled' }), false, 'a switched-off Director');
  assert.ok(RC.grantable(owner).includes('admin'));
  assert.ok(RC.grantable(owner).includes('director'));
  for (const p of [director, admin]) {
    const g = RC.grantable(p);
    assert.ok(g.includes('finance') && g.includes('hr_manager') && g.includes('head_of_sales'));
    assert.ok(!g.includes('admin') && !g.includes('director') && !g.includes('super_admin'));
  }
  assert.ok(!RC.grantable(hr).includes('hr_manager'), 'HR does not make more HR Managers');
  assert.ok(RC.grantable(hr).includes('warehouse_manager'));
  assert.deepEqual(RC.grantable(rep), []);
});

test('what is refused', () => {
  assert.equal(RC.problem(director, { uid: 'f', role: 'storeman' }, 'finance', ok), '');
  assert.equal(RC.problem(hr, { uid: 'f', role: 'storeman' }, 'warehouse_manager', ok), '');
  assert.match(RC.problem(rep, { uid: 'f', role: 'storeman' }, 'finance', ok), /Only the owner, a Director/);
  assert.match(RC.problem(director, { ...director }, 'finance', ok), /your own role/);
  assert.match(RC.problem(director, { uid: 'x', role: 'admin', isOwner: true }, 'finance', ok), /owner account/);
  assert.match(RC.problem(director, { uid: 'f', role: 'storeman' }, 'director', ok), /Only the owner can give the director role/);
  assert.match(RC.problem(director, { uid: 'f', role: 'director' }, 'finance', ok), /Only the owner can change an admin/);
  assert.match(RC.problem(admin, { uid: 'f', role: 'admin', zoneId: 'z1' }, 'sales_rep', ok), /Only the owner can change an admin/);
  assert.match(RC.problem(hr, { uid: 'f', role: 'hr_manager' }, 'finance', ok), /HR Manager/);
  assert.equal(RC.problem(director, { uid: 'f', role: 'hr_manager' }, 'finance', ok), '', 'a Director can move the HR Manager');
  assert.match(RC.problem(admin, { uid: 'f', role: 'sales_rep', zoneId: 'z2' }, 'dic', ok), /own zone/);
  assert.equal(RC.problem(admin, { uid: 'f', role: 'sales_rep', zoneId: 'z1' }, 'dic', ok), '');
  assert.match(RC.problem(director, { uid: 'f', role: 'finance' }, 'sales_rep', ok), /zone/);
  assert.equal(RC.problem(director, { uid: 'f', role: 'finance' }, 'sales_rep', { ...ok, zoneId: 'z1' }), '');
  assert.match(RC.problem(director, { uid: 'f', role: 'finance' }, 'finance', ok), /already/);
  assert.match(RC.problem(director, { uid: 'f', role: 'finance' }, 'pilot', ok), /Choose a role/);
  assert.match(RC.problem(director, { uid: 'f', role: 'finance' }, 'storeman', { reason: 'x' }), /reason/);
  assert.equal(RC.problem(owner, { uid: 'f', role: 'director' }, 'admin', ok), '', 'the owner gives anything');
});

test('what the server writes', () => {
  const p = RC.patch(director, { uid: 'f', role: 'finance' }, 'sales_rep', { zoneId: 'z1' }, 'T');
  assert.deepEqual(p.users, { role: 'sales_rep', updatedBy: 'd', roleChangedAt: 'T', roleChangedBy: 'd', previousRole: 'finance', zoneId: 'z1' });
  assert.deepEqual(p.erp, { role: 'sales_rep', updatedBy: 'd', roleChangedAt: 'T', roleChangedBy: 'd', previousRole: 'finance' });
  assert.ok(!('zoneId' in RC.patch(director, { uid: 'f', role: 'finance', zoneId: 'z9' }, 'sales_rep', { zoneId: 'z1' }, 'T').users), 'an existing zone stays');
});

test('the copies, the server and the rules', () => {
  assert.equal(read('functions/role-change.js'), read('js/role-change.js'));
  assert.match(read('build.js'), /'js\/role-change\.js': 'vendor\/role-change\.js'/);
  assert.match(read('index.html'), /<script src="js\/role-change\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('public/portal/index.html'), /<script defer src="\/vendor\/role-change\.js(?:\?v=\w+)?"><\/script>/);
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.roleChange = functions\.firestore\.document\(`\$\{erp\.erpCol\('role_changes'\)\}\/\{id\}`\)\.onCreate/);
  assert.match(idx, /const why = RC\.problem\(by\.merged \|\| \{ uid: r\.by \}, target\.merged, String\(r\.role \|\| ''\), opts\);/);
  assert.match(idx, /await admin\.auth\(\)\.revokeRefreshTokens\(r\.uid\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_role_changes\/\{id\} \{/);
  assert.match(rules, /request\.resource\.data\.uid is string && request\.resource\.data\.uid != request\.auth\.uid/);
  assert.match(rules, /allow update, delete: if false;\s*\}\s*match \/stsb_access_switch/);
});

test('ERP page for the Director and HR, and the Sales App button', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /window\.staffRolesPage = async function\(\)/);
  assert.match(p, /staffRoles: \(\) => window\.staffRolesPage\(\),/);
  assert.match(p, /addDoc\(collection\(_db, C\('role_changes'\)\)/);
  const roles = require('../js/roles.js');
  for (const r of ['director', 'hr_manager']) assert.ok(roles.PORTAL_MODES[r].pages.includes('staffRoles'), r);
  const u = read('js/users.js');
  assert.match(u, /onclick="changeUserRole\('\$\{escH\(u\.uid\)\}'\)"/);
  assert.match(u, /window\.__SF\.collection\(db\(\),'stsb_role_changes'\)/);
});
