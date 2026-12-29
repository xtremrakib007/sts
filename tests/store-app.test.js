// RS SMART SOLUTIONS' own Play Store apps (saas/store-app.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const S = require('../saas/store-app.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rs-store-'));
const read = (d, rel) => fs.readFileSync(path.join(d, rel), 'utf8');

test('four RsSmart apps: Sales, ERP, POS and Shop, all named RsSmart, under org.rssmart', () => {
  assert.deepEqual(Object.keys(S.CONF.apps), ['sales', 'erp', 'pos', 'shop']);
  for (const [k, a] of Object.entries(S.CONF.apps)) {
    assert.match(a.name, /^RsSmart (Sales|ERP|POS|Shop)$/, k);
    assert.equal(a.appId, `org.rssmart.${k}`);
    for (const p of ['@capacitor/push-notifications', '@capacitor-community/background-geolocation']) assert.ok(!a.plugins.includes(p), `${k}: ${p}`);
    // Sales and ERP are full apps like STSB (the company's system on the phone, kept up to date)
    assert.equal(a.plugins.includes('@capgo/capacitor-updater'), !!a.full, k);
    assert.equal(!!a.full, k === 'sales' || k === 'erp', k);
  }
  const wf = read(path.join(__dirname, '..'), '.github/workflows/rssmart-store-apps.yml');
  assert.match(wf, /app: \[sales, erp, pos, shop\]/);
  assert.match(wf, /VERSION_CODE: \$\{\{ github\.run_number \}\}/);
  // RsSmart's own Play Store key only, never STSB's
  assert.doesNotMatch(wf, /STFM_|SAAS_KEYSTORE/);
  assert.match(wf, /KEY_B64: \$\{\{ secrets\.RSSMART_KEYSTORE_BASE64 \}\}/);
  const key = read(path.join(__dirname, '..'), '.github/workflows/rssmart-upload-key.yml');
  assert.match(key, /::add-mask::\$pass/);
  assert.match(key, /gh secret set RSSMART_KEYSTORE_BASE64/);
  assert.doesNotMatch(key, /upload-artifact|echo "\$pass"/);
});

test('the copy: RsSmart name, app id, version, icons; no Firebase file, no background location, nothing of Sairah', () => {
  const out = tmp();
  const r = S.make('erp', out, { VERSION_CODE: '42' });
  assert.deepEqual(r, { appId: 'org.rssmart.erp', name: 'RsSmart ERP', versionCode: 42, versionName: S.CONF.version });
  const gradle = read(out, 'android/app/build.gradle');
  assert.match(gradle, /applicationId "org\.rssmart\.erp"/);
  assert.match(gradle, /versionCode 42\b/);
  assert.match(gradle, /RSSMART_KEYSTORE_FILE/);
  assert.doesNotMatch(gradle, /STFM_|stfm-sales/);
  // still a valid build file: every string joined with + goes on to another string
  assert.doesNotMatch(gradle, /\+\s*\)/);
  assert.match(gradle, /in the Firebase console " \+\s*"and add android\/app\/google-services\.json\."\)/);
  assert.match(read(out, 'android/app/src/main/res/values/strings.xml'), /<string name="app_name">RsSmart ERP<\/string>/);
  const man = read(out, 'android/app/src/main/AndroidManifest.xml');
  assert.doesNotMatch(man, /LOCATION|FirebaseMessagingService/);
  assert.ok(!fs.existsSync(path.join(out, 'android/app/google-services.json')));
  const cap = JSON.parse(read(out, 'capacitor.config.json'));
  assert.equal(cap.appName, 'RsSmart ERP'); assert.equal(cap.webDir, 'www');
  assert.deepEqual(cap.server.allowNavigation, ['*.web.app', '*.firebaseapp.com']);
  assert.equal(cap.plugins.CapacitorUpdater.autoUpdate, false);
  assert.ok(cap.includePlugins.includes('@capgo/capacitor-updater'));
  const html = read(out, 'www/index.html');
  assert.match(html, /<h1>Rs<b>Smart<\/b> ERP<\/h1>/);
  assert.doesNotMatch(html, /sairah|stsb|st fresh/i);
  assert.ok(fs.existsSync(path.join(out, 'www/door.js')) && fs.existsSync(path.join(out, 'www/door-words.js')) && fs.existsSync(path.join(out, 'www/logo.png')));
  // the RsSmart launcher icon, not Sairah's
  const icon = 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png';
  assert.deepEqual(fs.readFileSync(path.join(out, icon)), fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/files', icon)));
  assert.notDeepEqual(fs.readFileSync(path.join(out, icon)), fs.readFileSync(path.join(__dirname, '..', icon)));
  // Sales keeps the location the reps' check-in needs (foreground only)
  const sales = tmp(); S.make('sales', sales, {});
  const sm = read(sales, 'android/app/src/main/AndroidManifest.xml');
  assert.match(sm, /ACCESS_FINE_LOCATION/); assert.doesNotMatch(sm, /ACCESS_BACKGROUND_LOCATION/);
  // a Sairah value left over is caught
  fs.appendFileSync(path.join(out, 'www/index.html'), '<!-- STSB -->');
  assert.throws(() => S.check(out), /Sairah values left/);
});

test('POS needs the RsPOS address; shop opens only shops; bad version numbers stop', () => {
  assert.throws(() => S.make('pos', tmp(), {}), /RSPOS_APP_URL/);
  assert.throws(() => S.make('pos', tmp(), { RSPOS_APP_URL: 'http://x.web.app' }), /RSPOS_APP_URL/);
  const pos = tmp(); S.make('pos', pos, { RSPOS_APP_URL: 'https://rspos-x.web.app/' });
  assert.deepEqual(JSON.parse(read(pos, 'capacitor.config.json')).server.allowNavigation, ['rspos-x.web.app']);
  assert.match(read(pos, 'www/index.html'), /"pos":"https:\/\/rspos-x\.web\.app"/);
  assert.deepEqual(S.hosts('shop'), ['*.web.app']);
  assert.throws(() => S.make('shop', tmp(), { VERSION_CODE: '0' }), /VERSION_CODE/);
  assert.throws(() => S.make('nope', tmp(), {}), /Unknown app/);
  for (const k of ['sales', 'erp', 'shop']) assert.match(S.door(k, { demo: 'rssmart-demo' }), /id="demo"/, k);
  assert.doesNotMatch(S.door('pos', { demo: 'rssmart-demo' }), /id="demo"/);
  assert.doesNotMatch(S.door('sales', { demo: 'Bad id' }), /id="demo"/);
  // Play Store: no sign-up or payment link inside the app
  assert.doesNotMatch(S.door('sales'), /signup|pricing|trial/i);
});

test('the first screen: the company ID opens only that company\'s own system', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/door-words.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/door.js'), 'utf8');
  const run = (app, value, { lang = 'en', online = true } = {}) => {
    const els = {}, store = {}, loc = { href: '' };
    for (const id of ['lead', 'lbl', 'go', 'hint', 'help', 'privacy', 'terms', 'demo', 'demoHint', 'id', 'err', 'f', 'em', 'pw', 'busy', 'lem', 'lpw']) els[id] = { textContent: '', value: '', hidden: true, focus() {}, addEventListener(e, f) { this.on = f; } };
    if (!app.demo) els.demo = null;
    if (app.full) { els.em.value = 'rep@x.my'; els.pw.value = 'pw'; }
    new Function('window', 'document', 'location', 'localStorage', 'navigator', js)(
      { APP: app }, { getElementById: (id) => els[id] }, loc, { getItem: (k) => store[k], setItem: (k, v) => { store[k] = v; } }, { language: lang, onLine: online });
    els.id.value = value; els.f.on({ preventDefault() {} });
    return { href: loc.href, loc, err: els.err, els, store };
  };
  // the company-ID screen (Shop, POS; Sales/ERP outside the app): full apps are below
  const A = (key, extra = {}) => ({ key, name: 'RsSmart X', en: 'e', ms: 'm', pos: '', demo: '', full: false, ...extra });
  assert.equal(run(A('sales'), 'SatuLink').href, 'https://satulink-app.web.app/');
  assert.equal(run(A('erp'), 'https://satulink-app.web.app/portal/').href, 'https://satulink-app.web.app/portal/');
  assert.equal(run(A('shop'), 'satulink').href, 'https://satulink-shop.web.app/');
  assert.equal(run(A('pos', { pos: 'https://rspos.web.app' }), 'satulink').href, 'https://rspos.web.app/login?c=satulink');
  const bad = run(A('sales'), 'evil.com/x');
  assert.equal(bad.href, ''); assert.equal(bad.err.hidden, false);
  const off = run(A('sales'), 'satulink', { online: false });
  assert.equal(off.href, ''); assert.match(off.err.textContent, /No internet/);
  // the demo button signs in as a sample user
  for (const [k, url] of [['sales', 'https://rssmart-demo-app.web.app/?demo=rep'], ['erp', 'https://rssmart-demo-app.web.app/portal/?demo=owner'], ['shop', 'https://rssmart-demo-shop.web.app/']]) {
    const r = run(A(k, { demo: 'rssmart-demo' }), 'x'); r.els.demo.on({ preventDefault() {} }); assert.equal(r.loc.href, url, k);
  }
  const ms = run(A('erp'), 'satulink', { lang: 'ms-MY' });
  assert.equal(ms.els.go.textContent, 'Buka RsSmart X'); assert.equal(ms.store.rs_company, 'satulink');
  assert.equal(run(A('erp', { full: true }), 'satulink', { lang: 'ms-MY' }).els.go.textContent, 'Log masuk →'); assert.equal(ms.store.rs_company, 'satulink');
  // every app language: the phone's language, or the one chosen before (🌐 / the company's system)
  assert.equal(run(A('erp', { full: true }), 'satulink', { lang: 'bn-BD' }).els.go.textContent, 'সাইন ইন →');
  assert.equal(run(A('erp', { full: true }), 'satulink', { lang: 'ar' }).els.go.textContent, 'تسجيل الدخول ←', 'right to left: the arrow points the other way');
  assert.equal(run(A('shop'), 'satulink', { lang: 'hi-IN' }).els.go.textContent, 'RsSmart X खोलें');
  assert.match(run(A('shop'), 'satulink', { lang: 'ur-PK' }).els.help.href, /^https:\/\/rssmart\.org\/ur\/help\/$/);
  assert.equal(run(A('sales'), 'x', { lang: 'zz' }).els.go.textContent, 'Open RsSmart X', 'other languages: English');
  const W = {}; new Function('window', fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/door-words.js'), 'utf8'))(W);
  const langs = fs.readdirSync(path.join(__dirname, '..', 'js/i18n')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, 2));
  assert.deepEqual(Object.keys(W.DOOR_WORDS).sort(), ['en', ...langs].sort(), 'the first screen speaks every app language');
  for (const [c, w] of Object.entries(W.DOOR_WORDS)) {
    assert.deepEqual(Object.keys(w).filter((k) => k !== 'dir').sort(), Object.keys(W.DOOR_WORDS.en).sort(), `${c}: every word`);
    assert.deepEqual(Object.keys(w.lead).sort(), ['erp', 'pos', 'sales', 'shop'], c);
    assert.match(w.goOpen, /\{name\}/, c);
  }
  assert.equal(W.DOOR_WORDS.ur.dir, 'rtl'); assert.equal(W.DOOR_WORDS.ar.dir, 'rtl');
});

test('full apps (Sales, ERP): the company\'s complete system onto the phone from its own address, then signed in', async () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/door-words.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/door.js'), 'utf8');
  const run = async (key, { id = '', found = ['satulink'], findStatus = 200, idShown = false, em = 'rep@x.my', pw = 'secret', latest = { version: '2.1', url: 'pkg-2.1.zip', checksum: 'abc', minNativeBuild: 2 }, build = '5', demo = '' } = {}) => {
    const els = {}, store = {}, sess = {}, calls = [], fetched = [], loc = { href: '' };
    for (const k of ['lead', 'lbl', 'go', 'hint', 'help', 'privacy', 'terms', 'demo', 'demoHint', 'id', 'err', 'f', 'em', 'pw', 'busy', 'lem', 'lpw', 'coBox']) els[k] = { textContent: '', value: '', hidden: true, focus() {}, addEventListener(e, f) { this.on = f; } };
    if (!demo) els.demo = null;
    els.coBox.hidden = !idShown;
    els.id.value = id; els.em.value = em; els.pw.value = pw;
    const U = { download: async (o) => { calls.push(['download', o]); return { id: 'b1' }; }, set: async (o) => { calls.push(['set', o]); } };
    const win = { APP: { key, name: 'RsSmart X', en: 'e', ms: 'm', pos: '', demo, full: true },
      Capacitor: { isNativePlatform: () => true, Plugins: { CapacitorUpdater: U, App: { getInfo: async () => ({ build }) } } } };
    const fetchFn = async (u) => {
      fetched.push(u);
      if (u.startsWith('https://rssmart.org/api/directory/find?h=')) return { ok: findStatus === 200, status: findStatus, json: async () => ({ ok: true, companies: found }) };
      return latest ? { ok: true, json: async () => latest } : { ok: false };
    };
    new Function('window', 'document', 'location', 'localStorage', 'sessionStorage', 'navigator', 'fetch', js)(
      win, { getElementById: (k) => els[k] }, loc,
      { getItem: (k) => store[k], setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
      { setItem: (k, v) => { sess[k] = v; } }, { language: 'en', onLine: true }, fetchFn);
    await els.f.on({ preventDefault() {} });
    return { els, store, sess, calls, fetched, loc, demoClick: async () => { await els.demo.on({ preventDefault() {} }); } };
  };
  const r = await run('sales');
  // the company is found from the email: only a hash of it is sent
  const { emailHash } = await import('../rssmart-site/worker/api.js');
  assert.equal(r.fetched[0], 'https://rssmart.org/api/directory/find?h=' + await emailHash('rep@x.my'));
  assert.ok(!r.fetched[0].includes('rep'));
  assert.match(r.fetched[1], /^https:\/\/satulink-app\.web\.app\/ota\/latest\.json\?t=\d+$/);
  assert.deepEqual(r.calls, [['download', { url: 'https://satulink-app.web.app/ota/pkg-2.1.zip', version: '2.1', checksum: 'abc' }], ['set', { id: 'b1' }]]);
  assert.equal(r.store.rs_company, 'satulink'); assert.equal(r.store.rs_open, undefined);
  const h = JSON.parse(r.sess.stfm_handoff); assert.equal(h.e, 'rep@x.my'); assert.equal(h.p, 'secret');
  assert.equal(r.loc.href, ''); // the app, never the website
  // ERP: the same system, opened at the ERP
  assert.equal((await run('erp')).store.rs_open, 'portal');
  // email and password are needed; nothing downloaded without them
  const noPw = await run('sales', { pw: '' }); assert.equal(noPw.calls.length, 0); assert.match(noPw.els.err.textContent, /email and password/);
  // no such company / app too old for the company's system
  const none = await run('sales', { latest: null }); assert.equal(none.calls.length, 0); assert.match(none.els.err.textContent, /No company has this ID/);
  const old = await run('sales', { build: '1' }); assert.equal(old.calls.length, 0); assert.match(old.els.err.textContent, /Update this app/);
  // only <id>-app.web.app, never another address
  const bad = await run('sales', { found: ['Evil.com'] }); assert.equal(bad.calls.length, 0); assert.equal(bad.els.coBox.hidden, false);
  // not found: the company ID box shows; with it typed, that company
  const nf = await run('sales', { found: [] });
  assert.equal(nf.calls.length, 0); assert.equal(nf.els.coBox.hidden, false); assert.match(nf.els.err.textContent, /could not find your company/);
  const typed = await run('erp', { found: [], idShown: true, id: 'satulink' });
  assert.equal(typed.fetched.filter((u) => u.includes('/directory/')).length, 0); assert.equal(typed.calls.length, 2);
  const slow = await run('sales', { findStatus: 429 }); assert.match(slow.els.err.textContent, /Too many tries/); assert.equal(slow.calls.length, 0);
  // the demo: the sample company's system (its sign-in screen has one-tap demo sign-in)
  const d = await run('erp', { em: '', demo: 'rssmart-demo' }); d.fetched.length = 0; await d.demoClick();
  assert.match(d.fetched[0], /^https:\/\/rssmart-demo-app\.web\.app\/ota\//); assert.equal(d.sess.stfm_handoff, undefined);
  // the screen asks for email and password; the company ID box is hidden
  assert.match(S.door('sales'), /id="em"[\s\S]*id="pw"[\s\S]*<div id="coBox" hidden>/); assert.doesNotMatch(S.door('shop'), /id="pw"|coBox" hidden/);
});

test('inside the company\'s system: sign-in handed over once, "Change company", ERP opens at the ERP', () => {
  const root = path.join(__dirname, '..');
  const auth = fs.readFileSync(path.join(root, 'js/auth.js'), 'utf8');
  assert.match(auth, /_storeAppLogin\(\);\n\}/);
  assert.match(auth, /sessionStorage\.removeItem\('stfm_handoff'\)/);
  assert.match(auth, /U\.reset\(\{toLastSuccessful:false\}\)/);
  assert.match(fs.readFileSync(path.join(root, 'index.html'), 'utf8'), /localStorage\.getItem\('rs_open'\) === 'portal'/);
  assert.match(fs.readFileSync(path.join(root, 'public/portal/index.html'), 'utf8'), /id = 'rsChangeCo'[\s\S]*U\.reset\(\{ toLastSuccessful: false \}\)/);
});
