// SaaS stage 2: setting up a new company's Firebase projects (saas/provision.js)
// and deploying its copy (saas/deploy.js). Commands go to a fake runner.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../saas/provision.js');
const D = require('../saas/deploy.js');

const TENANTS = path.join(__dirname, '..', 'saas', 'tenants');
const ID = 'zztest-co';
const cleanup = () => fs.rmSync(path.join(TENANTS, `${ID}.json`), { force: true });

/** A fake gcloud / firebase: nothing exists yet, creating works, apps return their settings. */
function fakeCloud({ exists = false } = {}) {
  const calls = [];
  const run = (cmd, args, o = {}) => {
    const line = [cmd, ...args].join(' ');
    calls.push(line);
    const has = (s) => line.includes(s);
    if (has('auth print-access-token')) return 'TOKEN';
    if (has('projects describe') || has('databases describe') || has('buckets describe')) return exists ? 'yes' : (o.allowFail ? false : '');
    if (has('apps:list')) {
      const pid = args[args.indexOf('--project') + 1];
      const list = exists ? [{ platform: 'WEB', appId: `1:111:web:${pid}` }, ...(pid.endsWith('-app') ? [{ platform: 'ANDROID', appId: `1:111:android:${pid}` }] : [])] : [];
      return o.json ? { result: list } : (exists ? 'list' : false);
    }
    if (has('apps:create WEB')) return { result: { appId: `1:111:web:${args[args.indexOf('--project') + 1]}` } };
    if (has('apps:create ANDROID')) return { result: { appId: `1:111:android:${args[args.indexOf('--project') + 1]}` } };
    if (has('apps:sdkconfig WEB')) {
      const pid = args[args.indexOf('--project') + 1];
      return { result: { sdkConfig: { apiKey: `AIzaKEY-${pid}`, authDomain: `${pid}.firebaseapp.com`, projectId: pid, storageBucket: `${pid}.firebasestorage.app`, messagingSenderId: '111', appId: `1:111:web:${pid}` } } };
    }
    if (has('apps:sdkconfig ANDROID')) return { result: { fileContents: JSON.stringify({ client: [{ client_info: { mobilesdk_app_id: '1:111:android:x' }, api_key: [{ current_key: 'AIzaANDROID' }] }] }) } };
    return o.json ? {} : 'ok';
  };
  return { run, calls };
}

test('a new company profile: valid id, names, domains, country, projects', () => {
  cleanup();
  assert.throws(() => P.newTenant('Bad Id', { name: 'X', short: 'X' }), /lower-case/);
  assert.throws(() => P.newTenant(ID, {}), /--name/);
  const t = P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'rtl', country: 'bd', domain: 'rahman.com.bd' });
  try {
    assert.equal(t.company.name, 'Rahman Traders');
    assert.equal(t.company.shortName, 'RTL');
    assert.equal(t.locale.country, 'BD');
    assert.equal(t.android.appId, 'com.zztestco.sales');
    assert.deepEqual([t.firebase.app.projectId, t.firebase.shop.projectId], [`${ID}-app`, `${ID}-shop`]);
    assert.equal(t.domains.erp, 'erp.rahman.com.bd');
    assert.throws(() => P.newTenant(ID, { name: 'X', short: 'X' }), /already exists/);
  } finally { cleanup(); }
});

test('provision --only shop: the shop project alone; the company stays in set-up until its app project is made', () => {
  cleanup();
  P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', plan: 'business' });
  try {
    const { run, calls } = fakeCloud();
    P.provision(ID, { only: 'shop', run, billing: 'B', log: () => {} });
    assert.ok(calls.some((c) => c.includes(`projects create ${ID}-shop`)));
    assert.ok(!calls.some((c) => c.includes(`${ID}-app`)), 'the app project is left alone');
    const saved = JSON.parse(fs.readFileSync(path.join(TENANTS, `${ID}.json`), 'utf8'));
    assert.equal(saved.firebase.shop.webAppId, `1:111:web:${ID}-shop`);
    assert.equal(saved.status, 'setup', 'not deployed on merges yet');
    assert.throws(() => P.provision(ID, { only: 'pos', run, billing: 'B', log: () => {} }), /--only is app or shop/);
  } finally { cleanup(); }
});

test('SatuLink\'s shop is MYMart, in the project mymart-satulink', () => {
  const t = JSON.parse(fs.readFileSync(path.join(TENANTS, 'satulink.json'), 'utf8'));
  assert.equal(t.firebase.shop.projectId, 'mymart-satulink');
  assert.equal(t.company.shopName, 'MYMart', 'as on its flyer');
  assert.match(t.company.address, /39010 Cameron Highlands/);
  assert.match(t.company.mapUrl, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=.*Cameron%20Highlands/);
  for (const f of ['logo.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png']) assert.ok(fs.existsSync(path.join(TENANTS, 'satulink', 'shop-files', 'public', f)), `the shop's ${f}: SatuLink's logo`);
});

test('provision: both projects set up in order, settings saved; a second run creates nothing', () => {
  cleanup();
  P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', plan: 'business' });
  try {
    const { run, calls } = fakeCloud();
    const t = P.provision(ID, { run, billing: '0X0X0X-0X0X0X-0X0X0X', log: () => {} });
    const idx = (s) => calls.findIndex((c) => c.includes(s));
    for (const kind of ['app', 'shop']) {
      const pid = `${ID}-${kind}`;
      const order = [`projects create ${pid}`, `billing projects link ${pid}`, `services enable`, `projects:addfirebase ${pid}`, `firestore databases create --location=asia-southeast1 --project=${pid}`,
        `projects/${pid}/identityPlatform:initializeAuth`, `buckets create gs://${pid}.firebasestorage.app`, `apps:create WEB`].map((s) => calls.findIndex((c) => c.includes(s) && c.includes(pid)));
      for (let i = 1; i < order.length; i++) assert.ok(order[i] > order[i - 1] && order[i - 1] >= 0, `${kind}: step ${i} in order (${order})`);
    }
    assert.ok(idx(`apps:create ANDROID`) >= 0 && calls[idx('apps:create ANDROID')].includes('--package-name com.zztestco.sales'));
    assert.ok(!calls.some((c) => c.includes('apps:create ANDROID') && c.includes('-shop')), 'no Android app for the shop');
    assert.ok(calls.some((c) => c.includes('signIn.email') && c.includes('"passwordRequired":true')), 'email + password sign-in on');
    for (const api of ['firestore.googleapis.com', 'cloudfunctions.googleapis.com', 'cloudscheduler.googleapis.com', 'identitytoolkit.googleapis.com']) assert.ok(calls[idx('services enable')].includes(api), api);
    const saved = JSON.parse(fs.readFileSync(path.join(TENANTS, `${ID}.json`), 'utf8'));
    assert.equal(saved.status, 'ready');
    assert.deepEqual(saved.firebase.app, t.firebase.app);
    assert.equal(saved.firebase.app.apiKey, `AIzaKEY-${ID}-app`);
    assert.equal(saved.firebase.app.androidApiKey, 'AIzaANDROID');
    assert.equal(saved.firebase.shop.webAppId, `1:111:web:${ID}-shop`);
    assert.deepEqual(D.missing(saved, 'app'), []);
    // Again: everything exists already
    const again = fakeCloud({ exists: true });
    P.provision(ID, { run: again.run, billing: 'B', log: () => {} });
    assert.ok(!again.calls.some((c) => / projects create | databases create | buckets create |apps:create|addfirebase/.test(c)), 'nothing created twice');
  } finally { cleanup(); }
});

test('provision refuses Sairah, a missing profile and a missing billing account', () => {
  assert.throws(() => P.provision('sairah', { run: () => '', billing: 'B', log: () => {} }), /already has its projects/);
  assert.throws(() => P.provision('../etc/passwd', { run: () => '', billing: 'B', log: () => {} }), /Not a company id/);
  assert.throws(() => D.deploy('../x', { dryRun: true, log: () => {} }), /Not a company id/);
  assert.throws(() => P.provision('nobody-here', { run: () => '', billing: 'B', log: () => {} }), /No company profile/);
  const was = process.env.SAAS_BILLING_ACCOUNT; delete process.env.SAAS_BILLING_ACCOUNT;
  try { assert.throws(() => P.provision('demo', { run: () => '', log: () => {} }), /SAAS_BILLING_ACCOUNT/); } finally { if (was) process.env.SAAS_BILLING_ACCOUNT = was; }
});

test('provision --dry-run prints the commands and changes nothing', () => {
  const lines = [];
  const before = fs.readFileSync(path.join(TENANTS, 'demo.json'), 'utf8');
  P.provision('demo', { dryRun: true, log: (l) => lines.push(l) });
  assert.equal(fs.readFileSync(path.join(TENANTS, 'demo.json'), 'utf8'), before);
  assert.ok(lines.some((l) => l.includes('$ gcloud projects create demo-niaga-app')));
  assert.ok(lines.some((l) => l.includes('dry run')));
});

test('deploy: needs the settings; builds and deploys the app and the shop to the company\'s own projects', () => {
  const t = JSON.parse(fs.readFileSync(path.join(TENANTS, 'demo.json'), 'utf8'));
  assert.deepEqual(D.missing({ firebase: { app: { projectId: 'x' }, shop: {} } }, 'app'), ['apiKey', 'webAppId', 'messagingSenderId', 'androidAppId']);
  const env = D.shopEnv(t);
  assert.equal(env.NEXT_PUBLIC_FB_PROJECT_ID, 'demo-niaga-shop');
  assert.equal(env.NEXT_PUBLIC_STSB_LOGIN_CODE_URL, 'https://demo-niaga-app.web.app/api/shop-login-code');
  const calls = [];
  const shop = path.join(__dirname, '..', '..', 'stfreshmart');
  D.deploy('demo', { dryRun: true, only: fs.existsSync(path.join(shop, 'package.json')) ? undefined : 'app', shopRepo: shop, run: (c, a) => { calls.push([c, ...a].join(' ')); return ''; }, log: () => {} });
  assert.ok(calls.some((c) => c.includes('npm run build')));
  assert.ok(calls.some((c) => c.includes('deploy --only hosting --project demo-niaga-app --non-interactive')));
  for (const b of D.backendBatches()) assert.ok(calls.some((c) => c.includes(`deploy --only ${b} --project demo-niaga-app --non-interactive`)));
  assert.ok(calls.some((c) => c.includes('deploy --only firestore:indexes --project demo-niaga-app --non-interactive')));
  assert.ok(calls.some((c) => c.includes('deploy --only storage --project demo-niaga-app --non-interactive')));
  assert.ok(!calls.some((c) => c.includes('--force')), 'a deploy never deletes live functions by itself');
  assert.ok(!calls.some((c) => c.includes('stfm-sales') || c.includes('stfreshperak')), 'never Sairah\'s projects');
  if (calls.some((c) => c.includes('demo-niaga-shop'))) assert.ok(calls.some((c) => c.includes('NEXT_PUBLIC_FB_PROJECT_ID="demo-niaga-shop"') && c.includes('next build')));
});

test('deploy: indexes already in the project are kept (no --force, nothing deleted)', () => {
  const ix = (g, f) => ({ collectionGroup: g, queryScope: 'COLLECTION', fields: f.map((x) => ({ fieldPath: x, order: 'ASCENDING' })) });
  const file = { indexes: [ix('orders', ['status', 'date'])], fieldOverrides: [] };
  const live = { indexes: [ix('orders', ['status', 'date']), ix('collections', ['date', 'createdBy'])], fieldOverrides: [{ collectionGroup: 'chat', fieldPath: 'body', indexes: [] }] };
  const { merged, added } = D.mergeIndexes(file, live);
  assert.equal(added, 2);
  assert.equal(merged.indexes.length, 2, 'the one in both is listed once');
  assert.equal(merged.fieldOverrides.length, 1);
  assert.equal(D.mergeIndexes(merged, live).added, 0, 'nothing new the second time');
  assert.equal(D.mergeIndexes(file, null).added, 0, 'the project could not be read: the file as it is');
  assert.deepEqual(D.liveIndexes('i  something\n{"status":"success","result":' + JSON.stringify(live) + '}').indexes.length, 2);
  assert.equal(D.liveIndexes('not json'), null);
  assert.equal(D.liveIndexes(''), null);
});

// ── Stage 7: Sairah through the same deploy script ──
test('deploy Sairah: this repository as built, its own project, the same steps as today', () => {
  const run = (calls, fail) => (c, a, o = {}) => { const line = [c, ...a].join(' '); calls.push({ line, o }); return fail && line.includes(fail) ? false : ''; };
  const hosting = [];
  D.deploy('sairah', { only: 'hosting', dryRun: true, run: run(hosting), log: () => {} });
  assert.deepEqual(hosting.map((x) => x.line), [`bash -c cd ${JSON.stringify(path.join(__dirname, '..'))} && npx --yes firebase-tools@13.29.1 deploy --only hosting --project stfm-sales --non-interactive`]);
  const backend = [];
  D.deploy('sairah', { only: 'backend', dryRun: true, run: run(backend), log: () => {} });
  // Functions in batches with a pause between (Google's update quota), then indexes and Storage rules.
  const batches = D.backendBatches();
  assert.ok(batches.length > 1 && batches.every((b) => b.split(',').length <= D.FUNCTION_BATCH + 1));
  assert.deepEqual(batches.join(',').split(',').sort(), D.backendTargets().split(',').sort(), 'every function, and the rules, exactly once');
  const expected = [];
  batches.forEach((b, i) => {
    if (i) expected.push(`sleep ${D.BATCH_PAUSE_SECONDS}`);
    expected.push(`npx --yes firebase-tools@13.29.1 deploy --only ${b} --project stfm-sales --non-interactive`);
  });
  expected.push('npx --yes firebase-tools@13.29.1 firestore:indexes --project stfm-sales --json',
    'npx --yes firebase-tools@13.29.1 deploy --only firestore:indexes --project stfm-sales --non-interactive',
    'npx --yes firebase-tools@13.29.1 deploy --only storage --project stfm-sales --non-interactive');
  const n = expected.length;
  assert.deepEqual(backend.slice(0, n).map((x) => x.line.startsWith('sleep') ? x.line : x.line.split('&& ')[1]), expected);
  assert.ok(backend.filter((x) => /deploy --only (firestore:rules|functions:)/.test(x.line)).every((x) => x.o.allowFail), 'a failed batch does not stop the others');
  // Then the bucket's CORS (Staff Chat downloads files in the browser): only a warning if it fails
  assert.equal(backend.length, n + 1);
  assert.match(backend[n].line, /^bash -c (CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE=\S+ )?gcloud storage buckets update gs:\/\/stfm-sales\.firebasestorage\.app --cors-file=".*storage-cors\.json" --quiet$/);
  assert.equal(backend[n].o.allowFail, true);
  // A failed batch: the others still run, then it gets a second try in pieces
  // of RETRY_CHUNK after a longer pause; it fails the deploy only if that fails too.
  const partial = [];
  const retried = [];
  D.deploy('sairah', { only: 'backend', run: run(partial, `--only ${batches[1]} `), log: (m) => retried.push(m) });
  assert.ok(partial.some((x) => x.line.includes(`--only ${batches[batches.length - 1]} `)), 'later batches still deployed');
  const pieces = D.retryChunks(batches[1]);
  assert.ok(pieces.length > 1 && pieces.every((p) => p.split(',').length <= D.RETRY_CHUNK));
  assert.deepEqual(pieces.join(','), batches[1], 'every function of the batch, once, in order');
  const after = partial.map((x) => x.line).slice(partial.findIndex((x) => x.line === `sleep ${D.RETRY_PAUSE_SECONDS}`));
  assert.deepEqual(after.filter((l) => l.includes(' deploy --only ')).map((l) => l.split('--only ')[1].split(' ')[0]), pieces, 'only the failed batch is tried again, in pieces');
  assert.ok(retried.some((m) => /batch 2 deployed on the second try/.test(m)));
  const fn2 = batches[1].split(',')[0];
  assert.throws(() => D.deploy('sairah', { only: 'backend', run: run([], `${fn2},`), log: () => {} }), /Functions batch 2 of \d+ not deployed, even on a second try/);
  const corsLogs = [];
  D.deploy('sairah', { only: 'backend', run: run([], 'gcloud storage buckets'), log: (m) => corsLogs.push(m) });
  assert.ok(corsLogs.some((m) => /Storage CORS not set/.test(m)));
  for (const x of [...hosting, ...backend]) {
    assert.doesNotMatch(x.line, /--force|rebrand|npm run build|demo|config\/subscription/, 'no copy, no rebuild, no plan, never deletes functions');
  }
  // A Storage problem is a warning, like before; a functions problem stops the deploy
  const logs = [];
  D.deploy('sairah', { only: 'backend', run: run([], '--only storage'), log: (m) => logs.push(m) });
  assert.ok(logs.some((m) => /Storage rules not deployed/.test(m)));
  assert.throws(() => D.deploy('sairah', { only: 'backend', run: (c, a, o) => { if (a.join(' ').includes('functions')) throw new Error('permission denied'); return ''; }, log: () => {} }), /permission denied/);
  assert.throws(() => D.deploy('sairah', { only: 'shop', dryRun: true, log: () => {} }), /shop repository's own workflows/);
  assert.throws(() => D.deploy('sairah', { only: 'hosting', root: '/nonexistent', run: () => '', log: () => {} }), /Build first/);
  assert.ok(!TN.deployable('all').includes('sairah'), 'never in "deploy all companies"');
});

test('Sairah\'s workflows: same triggers, secrets and checks; deploy through saas/deploy.js', () => {
  const wf = (f) => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', f), 'utf8');
  const hosting = wf('firebase-hosting-merge.yml');
  assert.match(hosting, /on:\n  push:\n    branches: \[main\]\n/);
  assert.ok(hosting.indexOf('npm run build') < hosting.indexOf('npm test') && hosting.indexOf('npm test') < hosting.indexOf('node saas/deploy.js sairah --only hosting'), 'build → tests → deploy');
  assert.match(hosting, /secrets\.FIREBASE_SERVICE_ACCOUNT_STFM_SALES/);
  assert.match(wf('deploy.yaml'), /node saas\/deploy\.js sairah --only hosting/);
  const backend = wf('firebase-backend-deploy.yml');
  for (const p of ["'functions/**'", "'firestore.rules'", "'storage.rules'", "'firestore.indexes.json'", "'firebase.json'"]) assert.ok(backend.includes(p), `backend still runs on ${p}`);
  assert.ok(backend.indexOf('npm test --prefix emulator-tests') < backend.indexOf('node saas/deploy.js sairah --only backend'), 'rules tests before the deploy');
  for (const f of ['firebase-hosting-merge.yml', 'deploy.yaml', 'firebase-backend-deploy.yml']) {
    const y = wf(f);
    assert.doesNotMatch(y, /SAAS_PLATFORM_SA_KEY|action-hosting-deploy|deploy\.js[^\n]*--force|firebase-tools[^\n]*--force/, f);
    assert.match(y, /rm -f "\$RUNNER_TEMP\/sa\.json"/, `${f}: the key is removed`);
  }
});

// ── Stage 3: which companies are deployed on every merge ──
const TN = require('../saas/tenants.js');
test('a package without the website: no shop project, no shop deploy; without the Sales App: no Android app', () => {
  cleanup();
  const t0 = P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', plan: 'erp+whatsapp:30', color: '#1E40AF' });
  try {
    assert.deepEqual([t0.modules, t0.products, t0.plan.userLimit, t0.company.color], [['erp', 'hr', 'whatsapp'], ['erp', 'whatsapp'], 30, '#1e40af']);
    assert.equal(t0.dataRegion, 'asia-southeast1', 'Bangladesh: Singapore');
    assert.equal(t0.firebase.shop, undefined, 'no shop project in the profile');
    assert.equal(P.hasShop(t0), false);
    const { run, calls } = fakeCloud();
    const t = P.provision(ID, { run, billing: 'B', log: () => {} });
    assert.ok(!calls.some((c) => c.includes(`${ID}-shop`)), 'nothing made for a website');
    assert.ok(calls.some((c) => c.includes(`projects create ${ID}-app`)));
    assert.throws(() => D.deploy(ID, { dryRun: true, only: 'shop', log: () => {} }), /no website in its plan/);
    const deployCalls = [];
    D.deploy(ID, { dryRun: true, run: (c, a) => { deployCalls.push([c, ...a].join(' ')); return ''; }, log: () => {} });
    assert.ok(!deployCalls.some((c) => c.includes(`${ID}-shop`)), 'no shop deploy');
    assert.equal(t.status, 'ready');
    const live = { ...JSON.parse(fs.readFileSync(path.join(TENANTS, `${ID}.json`), 'utf8')), status: 'live' };
    fs.writeFileSync(path.join(TENANTS, `${ID}.json`), JSON.stringify(live));
    assert.ok(TN.deployable('all').includes(ID) && TN.deployable('app').includes(ID), 'deployed without a shop');
    assert.ok(!TN.deployable('shop').includes(ID) && !TN.deployable('apk').includes(ID), 'no shop, no Android Sales App');
  } finally { cleanup(); }
  assert.throws(() => P.newTenant(ID, { name: 'R Ltd', short: 'R', plan: 'crm+erp' }), /products joined by \+/);
  cleanup();
});

test('the brand from the sign-up: colour into the profile, the logo for the pictures', async () => {
  cleanup();
  P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', plan: 'sales' });
  const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(40)]);
  try {
    const got = [];
    const r = await P.fetchBrand(ID, 'https://saas-control.web.app', { fetchFn: async (u) => { got.push(u); return { ok: true, json: async () => ({ color: '#AA0000', logo: 'data:image/png;base64,' + png.toString('base64') }) }; }, log: () => {} });
    assert.deepEqual(got, [`https://saas-control.web.app/api/brand/${ID}`]);
    assert.deepEqual(r, { color: '#aa0000', logo: true, region: 'asia-southeast1' }, 'Bangladesh: Singapore by default');
    assert.equal(JSON.parse(fs.readFileSync(path.join(TENANTS, `${ID}.json`), 'utf8')).company.color, '#aa0000');
    assert.deepEqual(fs.readFileSync(path.join(TENANTS, ID, 'logo.png')), png);
    fs.rmSync(path.join(TENANTS, ID), { recursive: true, force: true });
    const bad = await P.fetchBrand(ID, 'https://saas-control.web.app', { fetchFn: async () => ({ ok: true, json: async () => ({ color: 'red;x', logo: 'data:image/png;base64,PHN2Zz4=' }) }), log: () => {} });
    assert.deepEqual(bad, { color: '#aa0000', logo: false, region: 'asia-southeast1' }, 'not a PNG: left out; a bad colour is ignored');
    assert.ok(!fs.existsSync(path.join(TENANTS, ID, 'logo.png')));
    assert.equal(await P.fetchBrand(ID, '', { log: () => {} }), null, 'no platform: the short name is used');
    assert.equal(await P.fetchBrand(ID, 'https://x.web.app', { fetchFn: async () => ({ ok: false }), log: () => {} }), null);
  } finally { cleanup(); fs.rmSync(path.join(TENANTS, ID), { recursive: true, force: true }); }
});

test('deployable: only live companies with their settings; never Sairah, the demo or paused ones', () => {
  const ids = ['zzlive-a', 'zzlive-b', 'zzpaused', 'zznoshop'];
  const write = (id, status, shop = true) => {
    const t = JSON.parse(fs.readFileSync(path.join(TENANTS, 'demo.json'), 'utf8'));
    t.id = id; t.status = status;
    for (const k of ['app', 'shop']) t.firebase[k].projectId = `${id}-${k}`;
    if (!shop) t.firebase.shop = { projectId: `${id}-shop` };
    fs.writeFileSync(path.join(TENANTS, `${id}.json`), JSON.stringify(t));
  };
  try {
    write('zzlive-a', 'live'); write('zzlive-b', 'ready'); write('zzpaused', 'paused'); write('zznoshop', 'live', false);
    // Real companies (e.g. rssmart) may be live too: look only at the ones made here.
    const mine = (list) => list.filter((id) => ids.includes(id));
    assert.deepEqual(mine(TN.deployable('all')), ['zzlive-a', 'zzlive-b']);
    assert.deepEqual(mine(TN.deployable('app')), ['zzlive-a', 'zzlive-b', 'zznoshop'], 'the app part needs only the app settings');
    assert.deepEqual(mine(TN.deployable('shop')), ['zzlive-a', 'zzlive-b']);
    assert.deepEqual(TN.deployable('app', 'zzlive-b'), ['zzlive-b']);
    assert.ok(!TN.all().some((t) => t.id === 'sairah'));
    assert.ok(!TN.deployable('all').includes('demo'), 'the demo company (trial) is never deployed');
  } finally { for (const id of ids) fs.rmSync(path.join(TENANTS, `${id}.json`), { force: true }); }
});

test('the SaaS workflows: inputs through env, never Sairah\'s projects, matrix from the live list', () => {
  const wf = (f) => fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', f), 'utf8');
  for (const f of ['saas-new-company.yml', 'saas-deploy.yml', 'saas-deploy-all.yml', 'saas-apk.yml', 'saas-set-plan.yml', 'saas-status.yml', 'saas-platform.yml']) {
    const y = wf(f);
    assert.doesNotMatch(y, /run:[^\n]*\$\{\{\s*(inputs|github\.event)\./, `${f}: inputs go through env, not into run lines`);
    assert.doesNotMatch(y, /stfm-sales|stfreshperak/, `${f}: never Sairah's projects`);
  }
  assert.match(wf('saas-deploy-all.yml'), /node saas\/tenants\.js "\$\{args\[@\]\}"/);
  assert.match(wf('saas-deploy-all.yml'), /fromJSON\(needs\.list\.outputs\.ids\)/);
  assert.match(wf('saas-apk.yml'), /--latest=false/, 'Sairah\'s APK stays the latest release');
});

test('deploy: Firestore rules retried on their own with --debug, so Firebase\'s real answer shows (not only "409 already exists")', () => {
  const D = require('../saas/deploy.js');
  const batches = D.backendBatches();
  assert.equal(batches[0].split(',')[0], 'firestore:rules');
  const pieces = D.retryChunks(batches[0]);
  assert.equal(pieces[0], 'firestore:rules', 'the rules are a piece of their own');
  assert.ok(pieces.slice(1).every((p) => !p.includes('firestore:rules') && p.split(',').length <= D.RETRY_CHUNK));
  assert.deepEqual(pieces.join(',').split(','), batches[0].split(','), 'nothing lost, nothing twice');
  assert.match('HTTP Error: 400, Ruleset exceeds the size limit', D.RULES_DEBUG);
  const run = (calls, fail) => (c, a, o = {}) => { const line = [c, ...a].join(' '); calls.push({ line, o }); return fail.some((f) => line.includes(f)) ? false : ''; };
  // The rules fail both times: the functions still go out; the deploy fails naming the rules.
  const calls = [];
  const logs = [];
  assert.throws(() => D.deploy('sairah', { only: 'backend', run: run(calls, ['firestore:rules']), log: (m) => logs.push(m) }), /Firestore rules not deployed, even on a second try.*The functions were deployed/);
  const retry = calls.map((x) => x.line).slice(calls.findIndex((x) => x.line === `sleep ${D.RETRY_PAUSE_SECONDS}`));
  const rulesTry = retry.find((l) => l.includes('--only firestore:rules '));
  assert.match(rulesTry, /set -o pipefail; .*deploy --only firestore:rules --project stfm-sales --non-interactive --debug 2>&1 \| \{ grep -iE .* \|\| true; \} \| cut -c1-400/);
  assert.ok(retry.filter((l) => /deploy --only functions:/.test(l)).length === pieces.length - 1, 'the functions of batch 1 retried without the rules');
  assert.ok(logs.some((m) => /batch 1 deployed on the second try/.test(m)) && logs.some((m) => /Firestore rules failed again/.test(m)));
  // The rules go through on the second try: no error.
  const ok = [];
  let n = 0;
  const once = (c, a, o = {}) => { const line = [c, ...a].join(' '); ok.push(line); return line.includes('firestore:rules') && !n++ ? false : ''; };
  D.deploy('sairah', { only: 'backend', run: once, log: () => {} });
  assert.ok(ok.some((l) => l.includes('firestore:rules --project stfm-sales --non-interactive --debug')));
});

test('a new company can have its own shop and WhatsApp name (--shop-name), else "<name> Online"', () => {
  try {
    const t = P.newTenant(ID, { name: 'SATULINK SOLUTIONS SDN BHD', short: 'SLS', country: 'MY', shopName: ' MYMART ' });
    assert.equal(t.company.shopName, 'MYMART');
    assert.equal(t.company.legalName, 'SATULINK SOLUTIONS SDN BHD');
    cleanup();
    assert.equal(P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL' }).company.shopName, 'Rahman Traders Online');
  } finally { cleanup(); }
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github/workflows/saas-new-company.yml'), 'utf8');
  assert.match(wf, /shop_name:/);
  assert.match(wf, /args\+=\(--shop-name "\$SHOP_NAME"\)/);
});

test('new projects go under the organisation or folder (SAAS_ORG / SAAS_FOLDER)', () => {
  assert.deepEqual(P.parentArgs({}), []);
  assert.deepEqual(P.parentArgs({ SAAS_ORG: ' 123456789012 ' }), ['--organization=123456789012']);
  assert.deepEqual(P.parentArgs({ SAAS_ORG: '123456789012', SAAS_FOLDER: '998877665544' }), ['--folder=998877665544']);
  assert.throws(() => P.parentArgs({ SAAS_ORG: 'organizations/12' }), /SAAS_ORG/);
  const wf = fs.readFileSync(path.join(__dirname, '..', '.github/workflows/saas-new-company.yml'), 'utf8');
  assert.match(wf, /SAAS_ORG: \$\{\{ vars\.SAAS_ORG \}\}/);
});

test('adding Firebase: when firebase-tools hides why, the Firebase API says why (and what to do)', () => {
  const { addFirebase } = require('../saas/provision.js');
  const fake = (answers) => {
    const calls = [];
    const run = (cmd, args) => {
      calls.push([cmd, ...args].join(' '));
      if (cmd === 'gcloud') return 'tok';
      if (cmd === 'sleep') return '';
      return JSON.stringify(answers.shift() || {});
    };
    return { run, calls };
  };
  // works: an operation that finishes
  const ok = fake([{ name: 'operations/1' }, { name: 'operations/1', done: true, response: {} }]);
  addFirebase(ok.run, 'x-app');
  assert.ok(ok.calls.some((c) => /curl -sS -X POST https:\/\/firebase\.googleapis\.com\/v1beta1\/projects\/x-app:addFirebase/.test(c)));
  assert.ok(ok.calls.some((c) => /GET https:\/\/firebase\.googleapis\.com\/v1beta1\/operations\/1/.test(c)));
  // already a Firebase project: nothing to do
  addFirebase(fake([{ error: { code: 409, status: 'ALREADY_EXISTS', message: 'exists' } }]).run, 'x-app');
  // Google's reason, with what to do
  assert.throws(() => addFirebase(fake([{ error: { code: 403, status: 'PERMISSION_DENIED', message: 'The caller does not have permission' } }]).run, 'x-app'),
    /Firebase could not be added to x-app: PERMISSION_DENIED The caller does not have permission → Give the platform service account the role "Firebase Admin"/);
  assert.throws(() => addFirebase(fake([{ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Firebase Management API has not been used in project 519785565597 before or it is disabled.' } }]).run, 'x-app'),
    /enable "Firebase Management API"/);
  assert.throws(() => addFirebase(fake([{ name: 'operations/2' }, { name: 'operations/2', done: true, error: { code: 7, message: 'denied' } }]).run, 'x-app'), /could not be added to x-app: 7 denied/);
  assert.throws(() => addFirebase(fake([{ name: 'operations/3' }]).run, 'x-app', { tries: 2 }), /still being added/);
});

test('provision: a project that already has billing (linked by hand) keeps it', () => {
  cleanup();
  P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', plan: 'sales' });
  try {
    const { run: base, calls } = fakeCloud({ exists: true });
    const run = (cmd, args, o) => ([cmd, ...args].join(' ').includes('billing projects describe') ? (calls.push('billing projects describe'), 'True') : base(cmd, args, o));
    const logs = [];
    P.provision(ID, { run, billing: 'FULL-ACCOUNT', log: (m) => logs.push(m) });
    assert.ok(!calls.some((c) => c.includes('billing projects link')), 'not linked again');
    assert.ok(logs.some((m) => /already has billing: kept/.test(m)));
    // without billing: linked as before
    const fresh = fakeCloud({ exists: true });
    P.provision(ID, { run: fresh.run, billing: 'B', log: () => {} });
    assert.ok(fresh.calls.some((c) => c.includes('billing projects link') && c.includes('--billing-account=B')));
  } finally { cleanup(); }
});

test('RS SMART SOLUTIONS\' own company: its project rs-smart-official, no shop project yet', () => {
  const t = JSON.parse(fs.readFileSync(path.join(TENANTS, 'rssmart.json'), 'utf8'));
  assert.equal(t.company.legalName, 'RS SMART SOLUTIONS');
  assert.equal(t.firebase.app.projectId, 'rs-smart-official');
  assert.ok(!t.products.includes('shop') && !t.firebase.shop, 'shop later, when Google allows another project');
  assert.equal(t.contact.email, 'info@rssmart.org');
});

test('provision: the storage bucket is asked of Firebase first (gcloud may not make *.firebasestorage.app)', () => {
  cleanup();
  P.newTenant(ID, { name: 'Rahman Traders Ltd', short: 'RTL', country: 'BD', plan: 'sales' });
  try {
    let made = false;
    const { run: base, calls } = fakeCloud();
    const run = (cmd, args, o) => {
      const line = [cmd, ...args].join(' ');
      if (line.includes('/defaultBucket')) { calls.push(line); made = true; return '{}'; }
      if (line.includes('buckets describe') && made) { calls.push(line); return 'yes'; }
      return base(cmd, args, o);
    };
    P.provision(ID, { run, billing: 'B', log: () => {} });
    const pid = `${ID}-app`;
    assert.ok(calls.some((c) => c.includes(`firebasestorage.googleapis.com/v1alpha/projects/${pid}/defaultBucket`) && c.includes('"location":"asia-southeast1"')));
    assert.ok(!calls.some((c) => c.includes('buckets create')), 'no gcloud create once Firebase made it');
  } finally { cleanup(); }
});

test('deploy: a company\'s own sales/ERP address is added to its hosting site (not *.web.app)', () => {
  const D = require('../saas/deploy.js');
  assert.deepEqual(D.customDomains({ domains: { sales: 'sales.rssmart.org', erp: 'rs-smart-official.web.app' } }), ['sales.rssmart.org']);
  assert.deepEqual(D.customDomains({ domains: { sales: 'Sales.X.com', erp: 'sales.x.com' } }), ['sales.x.com'], 'once');
  assert.deepEqual(D.customDomains({ domains: { sales: 'a-app.firebaseapp.com', erp: 'bad host; rm' } }), []);
  assert.equal(P.validId('rssmart'), true);
  const t = JSON.parse(fs.readFileSync(path.join(TENANTS, 'rssmart.json'), 'utf8'));
  assert.equal(t.domains.sales, 'sales.rssmart.org', 'RsSmart\'s own Sales App is at sales.rssmart.org');
});
