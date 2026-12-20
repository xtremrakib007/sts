const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const AM = require('../functions/approval-matrix.js');
const AA = require('../functions/approval-alerts.js');
const A = require('../js/approvals.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const NOW = '2026-12-20T09:00:00.000Z';
const P = (uid, role, x = {}) => ({ uid, name: uid, role, status: 'active', ...x });

test('HR kinds: their chain, units and defaults', () => {
  assert.deepEqual(AM.HR_KINDS, ['leave', 'claim', 'overtime', 'advance']);
  assert.deepEqual(AM.CHAINS.hr, ['staff', 'manager', 'hr_manager', 'director', 'super_admin']);
  assert.equal(AM.KINDS.leave.unit, 'days');
  assert.equal(AM.KINDS.overtime.unit, 'hours');
  assert.deepEqual(AM.limits({}, 'advance'), { manager: 0, hr_manager: -1, director: -1 });
  assert.deepEqual(AM.limits({}, 'leave'), { manager: -1, hr_manager: -1, director: -1 });
  assert.ok(AM.APPROVER_ROLES.includes('hr_manager'));
});

test('the first step is the requester\'s line manager', () => {
  const s = (role) => AM.startRole('leave', role);
  assert.equal(s('sales_rep'), 'sub_admin');
  assert.equal(s('driver'), 'sub_admin');
  assert.equal(s('storeman'), 'warehouse_manager');
  assert.equal(s('finance'), 'head_of_accounts');
  assert.equal(s('accounts_assistant'), 'head_of_accounts');
  assert.equal(s('sub_admin'), 'head_of_sales');
  assert.equal(s('support'), 'hr_manager', 'no line manager: the HR Manager');
  assert.equal(s('head_of_sales'), 'hr_manager');
  assert.equal(s('hr_manager'), 'director');
  assert.equal(s('director'), 'super_admin');
  for (const m of AM.LINE_MANAGERS) assert.equal(AM.nextRole('leave', m), 'hr_manager', m);
  assert.equal(AM.nextRole('leave', 'hr_manager'), 'director');
  assert.equal(AM.nextRole('leave', 'director'), 'super_admin');
});

test('a storeman\'s 6 days: Warehouse Manager (limit 2) → HR Manager (limit 5) → Director', () => {
  const cfg = { leave: { limits: { manager: 2, hr_manager: 5, director: -1 } } };
  let a = AM.pending(P('st', 'storeman'), NOW, 'leave');
  assert.equal(a.atRole, 'warehouse_manager');
  assert.equal(AM.mayApprove(cfg, 'leave', { amount: 6, requestedBy: 'st', atRole: a.atRole }, P('hr', 'hr_manager')), false, 'no skipping');
  a = AM.decide(cfg, 'leave', a, 6, P('wm', 'warehouse_manager'), true, '', NOW);
  assert.equal(a.atRole, 'hr_manager');
  a = AM.decide(cfg, 'leave', a, 6, P('hr', 'hr_manager'), true, 'long trip', NOW);
  assert.equal(a.atRole, 'director');
  assert.deepEqual(a.steps.map((x) => x.role), ['warehouse_manager', 'hr_manager']);
  a = AM.decide(cfg, 'leave', a, 6, P('d', 'director'), true, '', NOW);
  assert.equal(a.status, 'approved');
  // 2 days: the Warehouse Manager finalises.
  const b = AM.decide(cfg, 'leave', AM.pending(P('st', 'storeman'), NOW, 'leave'), 2, P('wm', 'warehouse_manager'), true, '', NOW);
  assert.equal(b.status, 'approved');
});

test('a Regional Manager decides only their own zone, never their own request', () => {
  const item = { amount: 1, requestedBy: 'rep', atRole: 'sub_admin', zoneId: 'z1' };
  assert.equal(AM.mayApprove({}, 'claim', item, P('s1', 'sub_admin', { zoneId: 'z1' })), true);
  assert.equal(AM.mayApprove({}, 'claim', item, P('s2', 'sub_admin', { zoneId: 'z2' })), false);
  assert.equal(AM.mayApprove({}, 'claim', { ...item, requestedBy: 's1' }, P('s1', 'sub_admin', { zoneId: 'z1' })), false);
});

test('validate keeps the HR limits in order up the chain', () => {
  assert.deepEqual(AM.validate({ overtime: { limits: { manager: 8, hr_manager: 4 } } }).errors.length, 1);
  assert.deepEqual(AM.validate({ overtime: { limits: { manager: 4, hr_manager: 8 } } }).errors, []);
  assert.match(AM.describe({ leave: { limits: { manager: 2 } } }, 'leave').join('\n'), /Line manager: finalises up to 2 days/);
});

test('alerts: an older app\'s request gets its first step; waits once it has one; days and hours, not RM', () => {
  assert.equal(AA.startStep('leave', { status: 'pending' }, 'sales_rep'), 'sub_admin');
  assert.equal(AA.startStep('advance', { status: 'pending', staffRole: 'storeman' }, ''), 'warehouse_manager');
  assert.equal(AA.startStep('claim', { status: 'pending', kind: 'overtime' }, 'sales_rep'), '', 'overtime is its own kind');
  assert.equal(AA.startStep('overtime', { status: 'pending', kind: 'overtime' }, 'sales_rep'), 'sub_admin');
  assert.equal(AA.startStep('leave', { status: 'pending', atRole: 'sub_admin' }, 'sales_rep'), '', 'already has one');
  assert.equal(AA.change('leave', { status: 'pending' }, { status: 'pending', atRole: 'sub_admin' }), 'waiting');
  assert.equal(AA.change('leave', { status: 'pending', atRole: 'sub_admin' }, { status: 'pending', atRole: 'hr_manager' }), 'step');
  assert.equal(AA.change('leave', { status: 'pending', atRole: 'hr_manager' }, { status: 'approved', atRole: 'hr_manager', decidedBy: 'h' }), 'approved');
  assert.equal(AA.change('claim', null, { status: 'pending', kind: 'overtime', atRole: 'sub_admin' }), '');
  const m = AA.waitingMessage('leave', 'l1', { staffName: 'Ali', days: 3, type: 'annual', from: '2026-12-01', to: '2026-12-03', atRole: 'sub_admin' });
  assert.match(m.title, /3 day\(s\)/);
  assert.match(m.body, /My HR → Team/);
  const staff = [P('s1', 'sub_admin', { zoneId: 'z1' }), P('s2', 'sub_admin', { zoneId: 'z2' }), P('hr', 'hr_manager')];
  assert.deepEqual(AA.holders({}, 'advance', { uid: 'rep', zoneId: 'z1', status: 'pending', atRole: 'sub_admin', amount: 500 }, staff), ['s1']);
  assert.deepEqual(AA.holders({}, 'advance', { uid: 'rep', status: 'pending', atRole: 'hr_manager', amount: 500 }, staff), ['hr']);
});

test('the inbox: HR requests at a step are decided there; older ones open their page', () => {
  const lv = A.toItem('leave', 'l1', { staffName: 'Ali', uid: 'rep', days: 3, zoneId: 'z1', atRole: 'sub_admin', steps: [] });
  const info = A.decideInfo(lv, {}, P('s1', 'sub_admin', { zoneId: 'z1' }), AM);
  assert.equal(info.mine, true);
  assert.equal(info.inbox, true);
  assert.equal(A.decideInfo(lv, {}, P('hr', 'hr_manager'), AM).mine, false, 'waits for the Regional Manager');
  const ot = A.toItem('claim', 'c1', { staffName: 'Ali', uid: 'rep', kind: 'overtime', hours: 6, atRole: 'hr_manager' });
  assert.equal(ot.matrix, 'overtime');
  assert.equal(ot.amount, 6);
  assert.equal(ot.unit, 'h');
  const old = A.toItem('advance', 'a1', { staffName: 'Ali', uid: 'rep', amount: 300 });
  assert.equal(A.decideInfo(old, {}, P('hr', 'hr_manager'), AM).inbox, false);
});

test('wiring: rules, server, Sales App and ERP', () => {
  const rules = read('firestore.rules');
  for (const f of ['_hrStart', '_hrNewStep', '_hrMe', '_hrMay', '_hrAtMe', '_hrCovers', '_hrStepOk', '_hrQuietEdit', '_hrUpdateOk']) assert.match(rules, new RegExp(`function ${f}\\(`), f);
  assert.match(rules, /'storeman': 'warehouse_manager', 'finance': 'head_of_accounts', 'accounts_assistant': 'head_of_accounts',\s*'sub_admin': 'head_of_sales', 'hr_manager': 'director', 'director': 'super_admin'\}\.get\(role, 'hr_manager'\)/, 'the same line managers as the module');
  for (const [k, v] of Object.entries(AM.LINE_MANAGER)) assert.match(rules, new RegExp(`'${k}': '${v}'`), k);
  assert.match(rules, /_hrUpdateOk\('leave'/);
  assert.match(rules, /_hrUpdateOk\('advance'/);
  const idx = read('functions/index.js');
  for (const k of ['Leave', 'Claim', 'Overtime', 'Advance']) assert.match(idx, new RegExp(`exports\\.approvalAlert${k} = _aaTrigger\\('${k.toLowerCase()}'\\)`), k);
  assert.match(idx, /AA\.startStep\(kind, after/);
  assert.match(read('js/my-hr.js'), /\.\.\._hrFirstStep\('leave'\)/);
  assert.match(read('js/my-hr.js'), /_hrFirstStep\(kind === 'overtime' \? 'overtime' : 'claim'\)/);
  assert.match(read('js/advances.js'), /ApprovalMatrix\.startRole\('advance', CU\.role/);
  const erp = read('public/portal/index.html');
  assert.match(erp, /window\._hrChain = async function/);
  assert.match(erp, /if \(s && s\.hr\) return _hrInboxDecide\(s, id, ok\);/);
  assert.match(erp, /window\.openAdvPlan = function/);
  assert.match(read('js/hr-portal.js'), /window\._hrChain\('hr_leave', 'leave'/);
  assert.match(read('package.json'), /npm run test:hr-chain/);
  assert.equal(read('js/approval-matrix.js'), read('functions/approval-matrix.js'));
});
