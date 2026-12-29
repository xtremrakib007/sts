#!/usr/bin/env node
// ═══════════════ RSSMART: PLAY STORE APPS ═══════════════
// RS SMART SOLUTIONS' own Android apps, one per product: RsSmart Sales, ERP,
// POS and Shop (saas/store-apps/apps.json). Every customer company installs the
// same app from the Play Store; each company's data stays in its own database.
// Sales and ERP are full apps like STSB: the first screen asks company ID, email
// and password, downloads that company's complete system once from its own
// https://<id>-app.web.app/ota/ (the package STSB's own updates use), switches to
// it and signs in. From then on the app opens straight to it, runs it from the
// phone and updates it by itself; "Change company" on its sign-in screen goes back.
//   Shop  → https://<id>-shop.web.app/       POS  → <RSPOS_APP_URL>/login?c=<id>
// (Each company can still have its own branded app: saas-apk.yml.)
//
//   node saas/store-app.js <sales|erp|pos|shop> <output-folder>
//
// Then in the output folder: npm ci && npx cap sync android && cd android &&
// ./gradlew bundleRelease. Environment: VERSION_CODE (the build number, must go
// up for every Play Store upload), RSPOS_APP_URL (for the POS app).
// The copy is the Sales App's Android project with the RsSmart name, app id,
// icons and a small first screen (saas/store-apps/door.*) in place of the app;
// no Sairah value is left (checked), no Firebase file, no background location.
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(__dirname, 'store-apps');
const CONF = JSON.parse(fs.readFileSync(path.join(DIR, 'apps.json'), 'utf8'));
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s"'<>]*)?$/i.test(String(u || '')) ? String(u).replace(/\/+$/, '') : '');

/** The first screen (www/index.html) for app key. */
function door(key, { pos = '', demo = CONF.demo } = {}) {
  const a = CONF.apps[key];
  if (!a) throw new Error(`Unknown app "${key}": ${Object.keys(CONF.apps).join(', ')}`);
  const demoId = /^[a-z][a-z0-9-]{2,19}$/.test(String(demo || '')) && key !== 'pos' ? demo : '';
  const config = { key, name: a.name, en: a.en, ms: a.ms, pos: key === 'pos' ? pos : '', demo: demoId, full: !!a.full };
  // Sales and ERP: a full app like STSB, signed in here with email and
  // password; the company is found from the email (rssmart.org staff directory),
  // the company ID box only when it is not found.
  const idField = (hidden) => `    <div id="coBox"${hidden ? ' hidden' : ''}>
    <label for="id" id="lbl"${hidden ? ' class="lbl2"' : ''}>Your company ID</label>
    <input id="id" autocomplete="organization" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="e.g. satulink" enterkeyhint="${hidden ? 'go' : 'next'}">
    </div>
`;
  const fields = a.full ? `    <label for="em" id="lem">Email address</label>
    <input id="em" type="email" inputmode="email" autocomplete="username" autocapitalize="none" placeholder="you@company.com" enterkeyhint="next">
    <label for="pw" id="lpw" class="lbl2">Password</label>
    <input id="pw" type="password" autocomplete="current-password" placeholder="Enter your password" enterkeyhint="go">
${idField(true)}` : idField(false);
  const hint = a.full ? 'Use the email and password your company gave you.' : 'It is in your welcome message from RS SMART SOLUTIONS: your system\'s address without “-app.web.app”.';
  return fs.readFileSync(path.join(DIR, 'door.html'), 'utf8')
    .replace(/\{\{NAME\}\}/g, esc(a.name))
    .replace(/\{\{SHORT\}\}/g, esc(a.name.replace(/^RsSmart /, '')))
    .replace(/\{\{KEY\}\}/g, esc(key))
    .replace(/\{\{EN\}\}/g, esc(a.en))
    .replace('{{FIELDS}}', fields)
    .replace('{{HINT}}', esc(hint))
    .replace('{{GO}}', a.full ? 'Sign in →' : esc('Open ' + a.name))
    .replace('{{DEMO}}', demoId ? '<a class="alt" href="#" id="demo">▶ Try the demo</a><p class="hint" id="demoHint">No account yet? A sample company with every feature, wiped every night.</p>' : '')
    .replace('{{CONFIG}}', JSON.stringify(config).replace(/</g, '\\u003c'));
}

/** Hosts the app may open inside itself (anything else opens in the browser). */
function hosts(key, pos) {
  if (key === 'shop') return ['*.web.app'];
  if (key === 'pos') return [new URL(pos).host];
  return ['*.web.app', '*.firebaseapp.com'];
}

const COPY = ['package.json', 'package-lock.json', 'android'];
const SKIP = [/^android\/app\/build\//, /^android\/\.gradle\//, /^android\/build\//, /^android\/app\/src\/main\/assets\/public\//,
  /^android\/app\/google-services\.json$/, /^android\/app\/build\.gradle\.stfm-reference$/, /^android\/capacitor-cordova-android-plugins\/build\//];

function copyTree(rel, out) {
  const src = path.join(ROOT, rel);
  if (SKIP.some((re) => re.test(rel.replace(/\\/g, '/') + (fs.statSync(src).isDirectory() ? '/' : '')))) return;
  if (fs.statSync(src).isDirectory()) { for (const f of fs.readdirSync(src)) copyTree(path.join(rel, f), out); return; }
  const to = path.join(out, rel);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(src, to);
}

function edit(file, pairs) {
  let s = fs.readFileSync(file, 'utf8');
  for (const [re, to] of pairs) {
    if (!re.test(s)) throw new Error(`${path.basename(file)}: cannot find ${re}`);
    s = s.replace(re, to);
  }
  fs.writeFileSync(file, s);
}

/** Make the copy of app key in out. @return {{appId: string, name: string, versionCode: number, versionName: string}} */
function make(key, out, env = process.env) {
  const a = CONF.apps[key];
  if (!a) throw new Error(`Unknown app "${key}": ${Object.keys(CONF.apps).join(', ')}`);
  const pos = safeUrl(env.RSPOS_APP_URL);
  if (key === 'pos' && !pos) throw new Error('The POS app needs RSPOS_APP_URL, the RsPOS web app address (e.g. https://rspos.web.app)');
  const versionCode = parseInt(env.VERSION_CODE || '1', 10);
  if (!(versionCode >= 1 && versionCode < 2100000000)) throw new Error('VERSION_CODE: a whole number from 1');
  const versionName = String(CONF.version);
  fs.rmSync(out, { recursive: true, force: true });
  for (const rel of COPY) copyTree(rel, out);

  // The app's own first screen, logo and Capacitor settings.
  const www = path.join(out, 'www');
  fs.mkdirSync(www, { recursive: true });
  fs.writeFileSync(path.join(www, 'index.html'), door(key, { pos }));
  fs.copyFileSync(path.join(DIR, 'door.js'), path.join(www, 'door.js'));
  fs.copyFileSync(path.join(DIR, 'door-words.js'), path.join(www, 'door-words.js'));
  fs.copyFileSync(path.join(ROOT, 'rssmart-site', 'src', 'img', 'logo-192.png'), path.join(www, 'logo.png'));
  const cap = {
    appId: a.appId, appName: a.name, webDir: 'www',
    includePlugins: a.plugins,
    server: { androidScheme: 'https', cleartext: false, allowNavigation: hosts(key, pos) },
    android: { allowMixedContent: false, captureInput: true, webContentsDebuggingEnabled: false },
    plugins: { SplashScreen: { launchShowDuration: 500, backgroundColor: '#ffffff', showSpinner: false, launchAutoHide: true, androidScaleType: 'CENTER_CROP' } },
  };
  // Full apps hold the company's system on the phone and keep it up to date
  // (the same updater as STSB; js/boot.js checks the company's own /ota/).
  if (a.full) cap.plugins.CapacitorUpdater = { autoUpdate: false, statsUrl: '', appReadyTimeout: 15000, resetWhenUpdate: true };
  fs.writeFileSync(path.join(out, 'capacitor.config.json'), JSON.stringify(cap, null, 2) + '\n');

  // Android: app id, version, name; no background location (not needed: no Play Store declaration).
  edit(path.join(out, 'android/app/build.gradle'), [
    [/applicationId "[^"]+"/, `applicationId "${a.appId}"`],
    [/versionCode \d+/, `versionCode ${versionCode}`],
    [/versionName "[^"]+"/, `versionName "${versionName}"`],
    // The signing settings' names: RSSMART_KEYSTORE_FILE, RSSMART_KEYSTORE_PASSWORD, RSSMART_KEY_ALIAS, RSSMART_KEY_PASSWORD.
    [/STFM_KEY/g, 'RSSMART_KEY'],
    [/\(project stfm-sales\) and replace android\/app\/google-services\.json\./, 'and add android/app/google-services.json.'],
  ]);
  edit(path.join(out, 'android/app/src/main/res/values/strings.xml'), [
    [/<string name="app_name">[^<]*<\/string>/, `<string name="app_name">${esc(a.name)}</string>`],
    [/<string name="title_activity_main">[^<]*<\/string>/, `<string name="title_activity_main">${esc(a.name)}</string>`],
    [/<string name="package_name">[^<]*<\/string>/, `<string name="package_name">${a.appId}</string>`],
    [/<string name="custom_url_scheme">[^<]*<\/string>/, `<string name="custom_url_scheme">${a.appId}</string>`],
  ]);
  const manifest = path.join(out, 'android/app/src/main/AndroidManifest.xml');
  let m = fs.readFileSync(manifest, 'utf8')
    .replace(/\s*<uses-permission android:name="android\.permission\.ACCESS_BACKGROUND_LOCATION" \/>/, '')
    .replace(/\s*<!-- FCM Service -->\s*<service[\s\S]*?<\/service>/, '');
  if (key !== 'sales') m = m.replace(/\s*<uses-permission android:name="android\.permission\.ACCESS_(FINE|COARSE)_LOCATION" \/>/g, '');
  fs.writeFileSync(manifest, m);

  // RsSmart pictures (launcher icons, splash) made by: node saas/store-app.js icons
  const files = path.join(DIR, 'files');
  const pics = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pics(path.join(d, e.name)) : [path.join(d, e.name)]));
  if (fs.existsSync(files)) for (const f of pics(files)) { const to = path.join(out, path.relative(files, f)); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(f, to); }

  check(out);
  return { appId: a.appId, name: a.name, versionCode, versionName };
}

/** No Sairah / STSB value in what users see or what identifies the app (the Java package name is kept, as in saas/rebrand.js). */
function check(out) {
  const found = [];
  const look = ['capacitor.config.json', 'www/index.html', 'android/app/src/main/res/values/strings.xml', 'android/app/src/main/AndroidManifest.xml', 'android/app/build.gradle'];
  for (const rel of look) {
    const lines = fs.readFileSync(path.join(out, rel), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const l = line.replace(/com\.sairah\.stfm(\.MainActivity)?/g, '');
      if (/sairah|stsb|st fresh|stfm/i.test(l)) found.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  if (fs.existsSync(path.join(out, 'android/app/google-services.json'))) found.push('android/app/google-services.json');
  if (found.length) throw new Error('Sairah values left in the RsSmart app:\n' + found.join('\n'));
}

/** Launcher icons and splash screens from the RsSmart logo into saas/store-apps/files/. */
async function icons() {
  const { PICTURES, makeIconsFor } = require('./icons.js');
  const t = { company: { name: 'RsSmart', shortName: 'RS', color: '#030b1f', logoFill: true } };
  return makeIconsFor(t, path.join(ROOT, 'rssmart-site', 'src', 'img', 'logo-512.png'), path.join(DIR, 'files'), PICTURES.filter((p) => p.startsWith('android/')));
}

module.exports = { CONF, door, hosts, make, check, icons };

if (require.main === module) {
  const [key, out] = process.argv.slice(2);
  if (key === 'icons') {
    icons().then((m) => console.log(`✔ ${m.length} pictures in saas/store-apps/files/`)).catch((e) => { console.error('✖ ' + e.message); process.exit(1); });
  } else if (!key || !out) {
    console.error(`Usage: node saas/store-app.js <${Object.keys(CONF.apps).join('|')}> <output-folder>\n       node saas/store-app.js icons`);
    process.exit(2);
  } else {
    try { const r = make(key, path.resolve(out)); console.log(`✔ ${r.name} (${r.appId}) ${r.versionName} (${r.versionCode}) in ${out}`); } catch (e) { console.error('✖ ' + e.message); process.exit(1); }
  }
}
