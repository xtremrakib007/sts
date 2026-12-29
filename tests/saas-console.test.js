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

test('rows: Sairah (company #1) first, then locked, payment due; numbers from the daily status', () => {
  const tenants = [t('ok-co', { status: 'live' }), t('due-co', { status: 'live', plan: { status: 'due', dueDate: '2026-12-01', userLimit: 10 } }),
    t('locked-co', { status: 'live' }), t('new-co', { status: 'setup' }), { id: 'sairah', company: { legalName: 'Sairah' } }];
  tenants.forEach((x) => { x.company = { ...x.company, legalName: x.id }; });
  const status = { companies: [{ id: 'locked-co', standing: 'suspended', staff: 4, orders: 90 }, { id: 'due-co', standing: 'due', lockDay: '2026-12-08', staff: 9, orders: 12 }, { id: 'sairah', standing: 'active', staff: 48, orders: 5120 }] };
  const all = C.rows(tenants, status);
  assert.equal(all[0].id, 'sairah');
  assert.equal(all[0].own, true);
  assert.equal(C.badge(all[0]).text, 'Company #1 · everything included');
  assert.equal(C.staffText(all[0]), '48 staff', 'no limit');
  const r = all.slice(1);
  assert.deepEqual(r.map((x) => x.id), ['locked-co', 'due-co', 'ok-co', 'new-co']);
  assert.ok(r.every((x) => !x.own));
  assert.deepEqual(r.map((x) => C.badge(x).tone), ['red', 'amber', 'green', 'grey']);
  assert.equal(C.badge(r[1]).text, 'Payment due 2026-12-01');
  assert.equal(C.staffText(r[1]), '9 / 10 staff');
  assert.equal(C.staffText(r[2]), 'limit 30 staff', 'no numbers yet: shows the limit');
  assert.equal(r[1].lockDay, '2026-12-08');
  // Sairah never gets a plan, even if its profile had one
  assert.equal(C.rows([{ id: 'sairah', plan: { status: 'due', userLimit: 3 } }], null)[0].payment, 'active');
});

test('buttons: the workflow and its inputs, checked', () => {
  const d = C.dispatch('o/r', 'plan', { id: 'due-co', status: 'due', due: '2026-12-01', users: '25', modules: ['erp', 'hr'], message: 'Inv 7' });
  assert.equal(d.path, '/repos/o/r/actions/workflows/saas-set-plan.yml/dispatches');
  assert.deepEqual(d.body, { ref: 'main', inputs: { id: 'due-co', status: 'due', due: '2026-12-01', users: '25', modules: 'erp,hr', message: 'Inv 7' } });
  assert.deepEqual(C.inputs('plan', { id: 'x-co', status: 'active', users: '', modules: '' }), { id: 'x-co', status: 'active' }, 'blank = keep');
  assert.throws(() => C.inputs('plan', { id: 'x-co', status: 'due' }), /due date/);
  assert.throws(() => C.inputs('plan', { id: 'x-co', users: '2.5' }), /whole number/);
  assert.throws(() => C.inputs('plan', { id: 'X Co' }), /lower-case/);
  assert.throws(() => C.inputs('plan', { id: 'x-co', modules: 'erp,crm' }), /Unknown module/);
  assert.throws(() => C.inputs('plan', { id: 'x-co', modules: ',' }), /at least one/);
  assert.deepEqual(C.inputs('deploy', { id: 'x-co', part: 'app' }), { id: 'x-co', part: 'app' });
  assert.deepEqual(C.inputs('apk', { id: 'x-co' }), { only: 'x-co' });
  assert.deepEqual(C.inputs('create', { id: 'rahman', name: 'Rahman Traders Ltd', short: 'rtl', country: 'bd', domain: 'Rahman.com.bd' }), { id: 'rahman', name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', domain: 'rahman.com.bd' });
  assert.throws(() => C.inputs('create', { id: 'rahman', name: 'R', short: 'TOO-LONG-NAME' }), /2–8/);
  assert.deepEqual(C.dispatch('o/r', 'status', {}).body, { ref: 'main', inputs: {} });
  // Sairah's buttons start Sairah's own workflows (its own keys), never the SaaS ones
  assert.equal(C.dispatch('o/r', 'sairahSite', { id: 'sairah' }).path, '/repos/o/r/actions/workflows/deploy.yaml/dispatches');
  assert.equal(C.dispatch('o/r', 'sairahBackend', { id: 'sairah' }).path, '/repos/o/r/actions/workflows/firebase-backend-deploy.yml/dispatches');
  assert.equal(C.dispatch('o/r', 'sairahApk', { id: 'sairah' }).path, '/repos/o/r/actions/workflows/android-apk.yml/dispatches');
  // Every workflow the console starts exists and takes those inputs
  for (const [kind, file] of Object.entries(C.WORKFLOWS)) {
    const y = fs.readFileSync(path.join(ROOT, '.github/workflows', file), 'utf8');
    assert.match(y, /workflow_dispatch:/, file);
    const sample = { plan: { id: 'a-co', status: 'due', due: '2026-01-01', users: '3', modules: 'hr', message: 'm' }, deploy: { id: 'a-co', part: 'all' }, apk: { id: 'a-co' }, create: { id: 'a-co', name: 'A Ltd', short: 'AL', domain: 'a.com' }, status: {}, pos: { shop: 'aaaaaa1', op: 'recordPayment', months: '2', plan: 'starter' }, sairahSite: { id: 'sairah' }, sairahBackend: { id: 'sairah' }, sairahApk: { id: 'sairah' } }[kind];
    for (const k of Object.keys(C.inputs(kind, sample))) assert.match(y, new RegExp(`\\n      ${k}:`), `${file} has input ${k}`);
  }
});

test('decode GitHub file content (UTF-8)', () => {
  assert.equal(C.decode(Buffer.from('{"name":"রহমান"}').toString('base64')), '{"name":"রহমান"}');
});

test('recent work: the workflows the console starts', () => {
  const r = C.saasRuns([{ name: 'SaaS: set plan', path: '.github/workflows/saas-set-plan.yml', status: 'completed', conclusion: 'success', created_at: 'x', html_url: 'u' }, { name: 'Android APK', path: '.github/workflows/android-apk.yml' }, { name: 'Vercel', path: '.github/workflows/other.yml' }]);
  assert.deepEqual(r.map((x) => x.name), ['SaaS: set plan', 'Android APK']);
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
  assert.deepEqual([s.plan.status, s.plan.userLimit, s.plan.modules.join(), s.staff, s.orders, s.standing], ['due', 5, 'erp', 2, 42, 'suspended']);
  assert.equal(s.lockDay, '2026-12-08');
  const noPlan = (c, a) => (c === 'gcloud' ? 'T' : a.join(' ').includes('/users?') ? { documents: [] } : null);
  const none = ST.companyStatus({ ...demo, id: 'demo' }, noPlan, '2026-12-10');
  assert.equal(none.plan.status, 'active');
  assert.match(none.warning, /no plan in the app yet/);
  assert.match(ST.companyStatus({ ...demo, id: 'demo' }, (c) => (c === 'gcloud' ? 'T' : null), '2026-12-10').error, /could not read its Firestore/);
  assert.match(ST.companyStatus({ id: 'x', firebase: { app: { projectId: 'x-app' } } }, run, '2026-12-10').error, /not set up/);
});

test('daily numbers: Sairah is read with its own account (when given) and has no plan warning', () => {
  const sairah = JSON.parse(fs.readFileSync(path.join(ROOT, 'saas/tenants/sairah.json'), 'utf8'));
  const tokens = [];
  const run = (cmd, args) => {
    if (cmd === 'gcloud') { tokens.push(args.slice(2).join(' ')); return 'T'; }
    return args.join(' ').includes('/users?') ? { documents: [{ fields: { role: { stringValue: 'sales_rep' } } }] } : null;
  };
  const without = ST.collect({ run, sairahAccount: '', tenants: [sairah, { ...demo, id: 'demo' }] });
  assert.deepEqual(without.companies.map((c) => c.id), ['demo'], 'no Sairah account: Sairah left out');
  tokens.length = 0;
  const withIt = ST.collect({ run, sairahAccount: 'gh-deploy@stfm-sales.iam.gserviceaccount.com', tenants: [sairah, { ...demo, id: 'demo' }] });
  assert.deepEqual(withIt.companies.map((c) => c.id), ['sairah', 'demo']);
  assert.deepEqual(tokens, ['gh-deploy@stfm-sales.iam.gserviceaccount.com', ''], 'Sairah with its own account, companies with the platform\'s');
  const s = withIt.companies[0];
  assert.deepEqual([s.project, s.plan.userLimit, s.standing, s.staff, s.warning], ['stfm-sales', null, 'active', 1, undefined]);
  const onlySairah = ST.collect({ run, sairahAccount: 'a@b', platform: false, tenants: [sairah, { ...demo, id: 'demo' }] });
  assert.deepEqual(onlySairah.companies.map((c) => c.id), ['sairah']);
});

test('the console is served only from the platform project, never with Sairah\'s or a company\'s copy', () => {
  const y = fs.readFileSync(path.join(ROOT, '.github/workflows/saas-platform.yml'), 'utf8');
  assert.match(y, /--project "\$PROJECT"/);
  assert.match(y, /vars\.SAAS_CONSOLE_PROJECT/);
  assert.match(y, /connect-src 'self' https:\/\/api\.github\.com/);
  assert.match(fs.readFileSync(path.join(ROOT, 'saas/rebrand.js'), 'utf8'), /'saas'/, 'saas/ is left out of company copies');
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/saas')), 'not in Sairah\'s hosting');
});

test('new company: package, email and first payment date checked; a link from the Demo requests page fills the form', () => {
  const base = { id: 'kedaimaju', name: 'Kedai Maju Sdn Bhd', short: 'kmsb', country: 'MY' };
  const out = C.inputs('create', { ...base, plan: 'Sales+ERP+WhatsApp:30', email: 'a@b.my', due: '2027-01-10' });
  assert.deepEqual(out, { id: 'kedaimaju', name: 'Kedai Maju Sdn Bhd', short: 'KMSB', country: 'MY', plan: 'sales+erp+whatsapp:30', email: 'a@b.my', due: '2027-01-10' });
  assert.equal(C.inputs('create', { ...base, plan: 'pro' }).plan, 'pro');
  assert.equal(C.inputs('create', base).plan, undefined, 'blank: the workflow default');
  for (const plan of ['sales+bogus', 'pro+sales', 'sales:0', 'sales:abc']) assert.throws(() => C.inputs('create', { ...base, plan }), /Package/, plan);
  assert.throws(() => C.inputs('create', { ...base, email: 'nope' }), /email/);
  assert.throws(() => C.inputs('create', { ...base, due: '10/01/2027' }), /First payment/);
  assert.equal(C.dispatch('o/r', 'create', { ...base, plan: 'sales' }).body.inputs.plan, 'sales');

  const link = '#new?id=kedaimaju&name=' + encodeURIComponent('Kedai Maju Sdn Bhd') + '&short=KMSB&country=MY&plan=' + encodeURIComponent('sales+erp:20') + '&due=2027-01-10&lead=12&evil=1';
  assert.deepEqual(C.prefill(link), { id: 'kedaimaju', name: 'Kedai Maju Sdn Bhd', short: 'KMSB', country: 'MY', plan: 'sales+erp:20', due: '2027-01-10', lead: 12 });
  assert.equal(C.prefill('#new?plan=sales+erp').plan, 'sales+erp', 'a + typed into the address stays a +');
  assert.deepEqual(C.prefill('#new'), {});
  assert.equal(C.prefill('#new?id=kedaimaju&branding=true').branding, true, 'own branding is shown when setting up');
  assert.equal(C.prefill('#other'), null);
  assert.equal(C.prefill('#new?lead=abc').lead, undefined);
  const page = fs.readFileSync(path.join(ROOT, 'saas/console/index.html'), 'utf8');
  assert.match(page, /fetch\(`\/api\/leads\/\$\{fromLead\}`[^\n]*status: 'won'/, 'the request is marked Signed up');
  assert.match(page, /function show\(\) \{[^\n]*fromLink\(\)/, 'the form opens after signing in');
});

test('welcome and payment reminder: texts from the profile, WhatsApp and email links, the newest Android app', () => {
  const co = t('kedaimaju', { company: { legalName: 'Kedai Maju Sdn Bhd', shortName: 'KMSB' }, locale: { country: 'MY', language: 'en' },
    firebase: { app: { projectId: 'kedaimaju-app' } }, plan: { status: 'active', dueDate: '2027-01-10', graceDays: 7, payUrl: 'https://pay.rssmart.org/k' },
    contact: { email: 'aiman@kedaimaju.my', phone: '012-345 6789' } });
  const w = C.welcome(co, { apkUrl: 'https://github.com/o/r/releases/download/x/app.apk' });
  assert.equal(w.subject, 'Welcome to RsSmart, Kedai Maju Sdn Bhd');
  assert.match(w.text, /📱 Sales App: https:\/\/kedaimaju-app\.web\.app\n🏢 ERP: https:\/\/kedaimaju-app\.web\.app\/portal\/\n🤖 Android app: https:\/\/github\.com/);
  assert.match(w.text, /first person to open it becomes the owner/);
  assert.match(w.text, /Your free trial runs until 10 January 2027\./);
  assert.match(C.welcome(co, { lang: 'ms' }).text, /Percubaan percuma anda sehingga 10 Januari 2027\./);
  assert.ok(!/\n\n\n/.test(C.welcome(co).text), 'no app link: no empty gap');

  const r = C.reminder(co, { today: '2027-01-07', amount: 'RM 448.20 a month' });
  assert.equal(r.days, 3);
  assert.match(r.text, /^Hi KMSB team 👋\nYour RsSmart free trial ends on 10 January 2027 \(in 3 days\)\.\nTo keep using it without a break \(your plan: RM 448\.20 a month\): pay here https:\/\/pay\.rssmart\.org\/k\./);
  assert.match(C.reminder(co, { today: '2027-01-10', kind: 'payment' }).text, /next RsSmart payment is due on 10 January 2027 \(today\)/);
  assert.match(C.reminder(co, { today: '2027-01-12' }).text, /was due on 10 January 2027\. The app locks on 17 January 2027/);
  assert.match(C.reminder(co, { today: '2027-01-07', lang: 'ms' }).text, /tamat pada 10 Januari 2027 \(dalam 3 hari\)/);
  assert.match(C.reminder({ ...co, plan: { dueDate: '2027-01-10' } }, { today: '2027-01-09' }).text, /reply to this message and we will send your bill/);

  assert.equal(C.waLink('012-345 6789', 'hi there', 'MY'), 'https://wa.me/60123456789?text=hi%20there');
  assert.equal(C.waLink('01712 345678', 'x', 'BD'), 'https://wa.me/8801712345678?text=x');
  assert.equal(C.waLink('+65 9123 4567', 'x', 'SG'), 'https://wa.me/6591234567?text=x');
  assert.equal(C.waLink('', 'x', 'MY'), '');
  assert.match(C.mailLink('a@b.my', { subject: 'S 1', text: 'T\n2' }), /^mailto:a@b\.my\?subject=S%201&body=T%0A2$/);
  assert.equal(C.mailLink('nope', { subject: '', text: '' }), '');
  const rel = [
    { tag_name: 'apk-kedaimaju-v1-3', created_at: '2027-01-02', assets: [{ name: 'k.apk', browser_download_url: 'https://dl/new.apk' }] },
    { tag_name: 'apk-kedaimaju-v1-2', created_at: '2027-01-01', assets: [{ name: 'k.apk', browser_download_url: 'https://dl/old.apk' }] },
    { tag_name: 'apk-other-v1-9', created_at: '2027-02-01', assets: [{ name: 'o.apk', browser_download_url: 'https://dl/other.apk' }] },
  ];
  assert.equal(C.apkUrl(rel, 'kedaimaju'), 'https://dl/new.apk');
  assert.equal(C.apkUrl(rel, 'none'), '');

  assert.equal(C.inputs('create', { id: 'kedaimaju', name: 'K', short: 'km', country: 'MY', phone: '012-345 6789' }).phone, '012-345 6789');
  assert.throws(() => C.inputs('create', { id: 'kedaimaju', name: 'K', short: 'km', country: 'MY', phone: 'call me' }), /Mobile/);
  const row = C.rows([co], { companies: [{ id: 'kedaimaju', plan: { dueDate: '2027-02-10' } }] })[0];
  assert.deepEqual([row.phone, row.email, row.tenant.plan.dueDate], ['012-345 6789', 'aiman@kedaimaju.my', '2027-02-10'], 'the live due date');
  const page = fs.readFileSync(path.join(ROOT, 'saas/console/index.html'), 'utf8');
  assert.match(page, /data-act="welcome"/);
  assert.match(page, /data-act="remind"/);
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/saas-new-company.yml'), 'utf8');
  assert.match(wf, /\[ -n "\$PHONE" \] && args\+=\(--phone "\$PHONE"\)/);
});

test('health: usage numbers from the status, "needs a call", due this week', () => {
  const run = (cmd, args) => {
    if (cmd === 'gcloud') return 'T';
    const url = args.find((a) => /^https:/.test(a)) || '';
    const body = args.includes('--data') ? JSON.parse(args[args.indexOf('--data') + 1]) : null;
    if (/config\/subscription$/.test(url)) return { fields: { status: { stringValue: 'active' }, dueDate: { stringValue: '2026-12-15' } } };
    if (/config\/setup$/.test(url)) return { fields: { progress: { mapValue: { fields: { done: { integerValue: '3' }, total: { integerValue: '10' }, pct: { integerValue: '30' } } } } } };
    if (/\/users\?/.test(url)) return { documents: [{ fields: { role: { stringValue: 'sales_rep' } } }] };
    if (/:runQuery$/.test(url)) return [{ document: { fields: { at: { stringValue: '2026-12-01T09:00:00Z' } } } }];
    if (/:runAggregationQuery$/.test(url)) {
      const q = body.structuredAggregationQuery.structuredQuery;
      if (q.where) { assert.equal(q.where.fieldFilter.value.stringValue, '2026-12-03'); return q.from[0].allDescendants ? [{ result: { aggregateFields: { n: { integerValue: '0' } } } }] : null; }
      return [{ result: { aggregateFields: { n: { integerValue: '40' } } } }];
    }
    return null;
  };
  const s = ST.companyStatus({ ...demo, id: 'demo' }, run, '2026-12-10');
  assert.deepEqual([s.orders, s.ordersWeek, s.lastSignin, s.setup], [40, 0, '2026-12-01T09:00:00Z', { done: 3, total: 10, pct: 30 }]);

  const today = '2026-12-10';
  const [row] = C.rows([t('demo', { status: 'trial', plan: { status: 'active', dueDate: '2026-12-15' } })], { companies: [s] });
  const h = C.health(row, today);
  assert.deepEqual(h, { flags: ['No sign-in for 9 days', 'No orders this week', 'Getting started 30%'], call: true, daysToDue: 5 });
  const busy = { ...row, lastSignin: '2026-12-10T08:00:00Z', ordersWeek: 12, setup: { done: 10, total: 10, pct: 100 } };
  assert.deepEqual(C.health(busy, today), { flags: [], call: false, daysToDue: 5 });
  const farQuiet = { ...row, tenant: { ...row.tenant, plan: { dueDate: '2027-03-01' } }, lastSignin: '2026-11-20T00:00:00Z' };
  assert.equal(C.health(farQuiet, today).call, true, '14+ days without a sign-in, whatever the date');
  assert.equal(C.health({ ...farQuiet, lastSignin: '2026-12-01T00:00:00Z' }, today).call, false, 'quiet but the payment is far off');
  assert.equal(C.health({ ...row, own: true }, today).call, false);
  const soon = C.dueSoon([row, busy, farQuiet, { ...row, id: 'x', standing: 'suspended' }], today);
  assert.deepEqual(soon.map((x) => x.h.daysToDue), [5, 5]);
  const page = fs.readFileSync(path.join(ROOT, 'saas/console/index.html'), 'utf8');
  assert.match(page, /\['call', '📞 Needs a call'\]/);
  assert.match(page, /⏰ Due this week/);
  assert.match(fs.readFileSync(path.join(ROOT, 'js/setup-guide-ui.js'), 'utf8'), /setDoc\(window\.__SF\.doc\(window\.__SF\.db, 'config', 'setup'\), \{ progress \}, \{ merge: true \}\)/);
});

test('referrals: the code, who it belongs to, a free month; the ERP card for RsSmart companies only', () => {
  const rahman = t('rahman', { firebase: { app: { projectId: 'rahman-app' } }, plan: { status: 'active', dueDate: '2027-01-20' } });
  const rows = C.rows([rahman], null);
  assert.equal(C.refCode(rahman), 'rahman');
  assert.equal(C.referrer(rows, 'rahman').id, 'rahman');
  assert.equal(C.referrer(rows, 'nobody'), null);
  assert.deepEqual(C.freeMonth(rows[0], '2027-01-05'), { id: 'rahman', status: 'keep', due: '2027-02-19' }, 'onto the due date');
  assert.equal(C.freeMonth({ ...rows[0], tenant: { plan: { dueDate: '2026-12-01' } } }, '2027-01-05').due, '2027-02-04', 'onto today when already past');
  assert.deepEqual(C.inputs('plan', C.freeMonth(rows[0], '2027-01-05')), { id: 'rahman', status: 'keep', due: '2027-02-19' });
  assert.equal(C.prefill('#new?id=k&ref=rahman').ref, 'rahman');
  const page = fs.readFileSync(path.join(ROOT, 'saas/console/index.html'), 'utf8');
  assert.match(page, /data-act="freeMonth"/);
  assert.match(page, /🎁 Referred by/);
  const erpPage = fs.readFileSync(path.join(ROOT, 'public/portal/index.html'), 'utf8');
  assert.match(erpPage, /window\.__PLAN && !window\.__PLAN\.unlimited \? card\('🎁 Refer a business'/);
  assert.match(erpPage, /https:\/\/rssmart\.org\/signup\/\?ref=\$\{encodeURIComponent\(String\(SHARED_CONFIG\.projectId \|\| ''\)\.replace\(\/-app\$\/, ''\)\)\}/);
});

test('new company: an optional shop and WhatsApp name is passed to the set-up', () => {
  const v = { id: 'satulink', name: 'SATULINK SOLUTIONS SDN BHD', short: 'SLS', country: 'MY' };
  assert.equal(C.inputs('create', { ...v, shopName: ' MYMART ' }).shop_name, 'MYMART');
  assert.equal('shop_name' in C.inputs('create', v), false);
  assert.throws(() => C.inputs('create', { ...v, shopName: 'x'.repeat(41) }), /Shop name/);
  assert.throws(() => C.inputs('create', { ...v, shopName: 'A<b>' }), /Shop name/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'saas/console/index.html'), 'utf8'), /shopName: \$\('nShopName'\)\.value/);
});
