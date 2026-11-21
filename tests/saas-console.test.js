// SaaS stage 5: the owner console's logic (saas/console/lib.js) and the
// daily numbers (saas/status.js, against a stand-in for Firestore).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../saas/console/lib.js');
const ST = require('../saas/status.js');

const ROOT = path.join(__dirname, '..');
const demo = JSON.parse(fs.readFileSync(path.join(ROOT, 'saas/tenants/demo.json'), 'utf8'));
const t = (id, extra) => ({ ...JSON.parse(JSON.stringify(demo)), id, ...extra });

test('rows: one per company (never Sairah), locked first, then payment due; numbers from the daily status', () => {
  const tenants = [t('ok-co', { status: 'live' }), t('due-co', { status: 'live', plan: { status: 'due', dueDate: '2026-12-01', userLimit: 10 } }),
    t('locked-co', { status: 'live' }), t('new-co', { status: 'setup' }), { id: 'sairah', company: { legalName: 'Sairah' } }];
  tenants.forEach((x) => { x.company = { ...x.company, legalName: x.id }; });
  const status = { companies: [{ id: 'locked-co', standing: 'suspended', staff: 4, orders: 90 }, { id: 'due-co', standing: 'due', lockDay: '2026-12-08', staff: 9, orders: 12 }] };
  const r = C.rows(tenants, status);
  assert.deepEqual(r.map((x) => x.id), ['locked-co', 'due-co', 'ok-co', 'new-co']);
  assert.deepEqual(r.map((x) => C.badge(x).tone), ['red', 'amber', 'green', 'grey']);
  assert.equal(C.badge(r[1]).text, 'Payment due 2026-12-01');
  assert.equal(C.staffText(r[1]), '9 / 10 staff');
  assert.equal(C.staffText(r[2]), 'limit 30 staff', 'no numbers yet: shows the limit');
  assert.equal(r[1].lockDay, '2026-12-08');
});

test('buttons: the workflow and its inputs, checked', () => {
  const d = C.dispatch('o/r', 'plan', { id: 'due-co', status: 'due', due: '2026-12-01', users: '25', modules: ['erp', 'hr'], message: 'Inv 7' });
  assert.equal(d.path, '/repos/o/r/actions/workflows/saas-set-plan.yml/dispatches');
  assert.deepEqual(d.body, { ref: 'main', inputs: { id: 'due-co', status: 'due', due: '2026-12-01', users: '25', modules: 'sales,erp,hr', message: 'Inv 7' } });
  assert.deepEqual(C.inputs('plan', { id: 'x-co', status: 'active', users: '', modules: '' }), { id: 'x-co', status: 'active' }, 'blank = keep');
  assert.throws(() => C.inputs('plan', { id: 'x-co', status: 'due' }), /due date/);
  assert.throws(() => C.inputs('plan', { id: 'x-co', users: '2.5' }), /whole number/);
  assert.throws(() => C.inputs('plan', { id: 'X Co' }), /lower-case/);
  assert.throws(() => C.inputs('plan', { id: 'x-co', modules: 'erp,crm' }), /Unknown module/);
  assert.deepEqual(C.inputs('deploy', { id: 'x-co', part: 'app' }), { id: 'x-co', part: 'app' });
  assert.deepEqual(C.inputs('apk', { id: 'x-co' }), { only: 'x-co' });
  assert.deepEqual(C.inputs('create', { id: 'rahman', name: 'Rahman Traders Ltd', short: 'rtl', country: 'bd', domain: 'Rahman.com.bd' }), { id: 'rahman', name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', domain: 'rahman.com.bd' });
  assert.throws(() => C.inputs('create', { id: 'rahman', name: 'R', short: 'TOO-LONG-NAME' }), /2–8/);
  assert.deepEqual(C.dispatch('o/r', 'status', {}).body, { ref: 'main', inputs: {} });
  // Every workflow the console starts exists and takes those inputs
  for (const [kind, file] of Object.entries(C.WORKFLOWS)) {
    const y = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
    assert.match(y, /workflow_dispatch:/, file);
    const sample = { plan: { id: 'a-co', status: 'due', due: '2026-01-01', users: '3', modules: 'hr', message: 'm' }, deploy: { id: 'a-co', part: 'all' }, apk: { id: 'a-co' }, create: { id: 'a-co', name: 'A Ltd', short: 'AL', domain: 'a.com' }, status: {} }[kind];
    for (const k of Object.keys(C.inputs(kind, sample))) assert.match(y, new RegExp(`\\n      ${k}:`), `${file} has input ${k}`);
  }
});

test('decode GitHub file content (UTF-8)', () => {
  assert.equal(C.decode(Buffer.from('{"name":"রহমান"}').toString('base64')), '{"name":"রহমান"}');
});

test('recent work: only the SaaS workflows', () => {
  const r = C.saasRuns([{ name: 'SaaS: set plan', path: '.github/workflows/saas-set-plan.yml', status: 'completed', conclusion: 'success', created_at: 'x', html_url: 'u' }, { name: 'Android APK', path: '.github/workflows/android-apk.yml' }]);
  assert.deepEqual(r.map((x) => x.name), ['SaaS: set plan']);
});

test('daily numbers: plan, active staff, orders and standing from each company\'s Firestore', () => {
  const run = (cmd, args, o = {}) => {
    const line = args.join(' ');
    if (cmd === 'gcloud') return 'TOKEN';
    if (line.includes('/config/subscription')) return { fields: { status: { stringValue: 'due' }, dueDate: { stringValue: '2026-12-01' }, userLimit: { integerValue: '5' }, modules: { arrayValue: { values: [{ stringValue: 'erp' }] } } } };
    if (line.includes('/users?')) return { documents: [{ fields: { role: { stringValue: 'admin' } } }, { fields: { role: { stringValue: 'sales_rep' } } }, { fields: { role: { stringValue: 'customer' } } }, { fields: { role: { stringValue: 'driver' }, status: { stringValue: 'inactive' } } }] };
    if (line.includes(':runAggregationQuery')) return [{ result: { aggregateFields: { n: { integerValue: '42' } } } }];
    return o.json ? null : '';
  };
  const s = ST.companyStatus({ ...demo, id: 'demo' }, run, '2026-12-10');
  assert.deepEqual([s.plan.status, s.plan.userLimit, s.plan.modules.join(), s.staff, s.orders, s.standing], ['due', 5, 'sales,erp', 2, 42, 'suspended']);
  assert.equal(s.lockDay, '2026-12-08');
  const none = ST.companyStatus({ ...demo, id: 'demo' }, (c) => (c === 'gcloud' ? 'T' : null), '2026-12-10');
  assert.equal(none.plan.status, 'active');
  assert.match(none.warning, /no plan in the app yet/);
  assert.match(ST.companyStatus({ id: 'x', firebase: { app: { projectId: 'x-app' } } }, run, '2026-12-10').error, /not set up/);
});

test('the console is served only from the platform project, never with Sairah\'s or a company\'s copy', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github/workflows/saas-platform.yml'), 'utf8');
  assert.match(y, /--project "\$PROJECT"/);
  assert.match(y, /vars\.SAAS_CONSOLE_PROJECT/);
  assert.match(y, /connect-src 'self' https:\/\/api\.github\.com/);
  assert.match(fs.readFileSync(path.join(ROOT, 'saas/rebrand.js'), 'utf8'), /'saas'/, 'saas/ is left out of company copies');
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/saas')), 'not in Sairah\'s hosting');
});
