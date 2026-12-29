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
    for (const p of ['@capacitor/push-notifications', '@capacitor-community/background-geolocation', '@capgo/capacitor-updater']) assert.ok(!a.plugins.includes(p), `${k}: ${p}`);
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
  assert.ok(!cap.plugins.CapacitorUpdater);
  const html = read(out, 'www/index.html');
  assert.match(html, /<h1>Rs<b>Smart<\/b> ERP<\/h1>/);
  assert.doesNotMatch(html, /sairah|stsb|st fresh/i);
  assert.ok(fs.existsSync(path.join(out, 'www/door.js')) && fs.existsSync(path.join(out, 'www/logo.png')));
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
  const js = fs.readFileSync(path.join(__dirname, '..', 'saas/store-apps/door.js'), 'utf8');
  const run = (app, value, { lang = 'en', online = true } = {}) => {
    const els = {}, store = {}, loc = { href: '' };
    for (const id of ['lead', 'lbl', 'go', 'hint', 'help', 'privacy', 'terms', 'demo', 'demoHint', 'id', 'err', 'f']) els[id] = { textContent: '', value: '', hidden: true, focus() {}, addEventListener(e, f) { this.on = f; } };
    if (!app.demo) els.demo = null;
    new Function('window', 'document', 'location', 'localStorage', 'navigator', js)(
      { APP: app }, { getElementById: (id) => els[id] }, loc, { getItem: (k) => store[k], setItem: (k, v) => { store[k] = v; } }, { language: lang, onLine: online });
    els.id.value = value; els.f.on({ preventDefault() {} });
    return { href: loc.href, loc, err: els.err, els, store };
  };
  const A = (key, extra = {}) => ({ key, name: 'RsSmart X', en: 'e', ms: 'm', pos: '', demo: '', ...extra });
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
});
