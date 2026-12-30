#!/usr/bin/env node
// ═══════════════ SAAS: MAKE A COMPANY'S COPY ═══════════════
// The source code is Sairah Trading's copy (company #1, saas/tenants/sairah.json),
// so Sairah's build is exactly what it always was. For any other company this
// copies the repository and swaps every Sairah value for that company's:
// Firebase settings, project IDs, domains, names, Android app ID, Firebase
// Android file and pictures. It then checks that no Sairah value is left.
//
//   node saas/rebrand.js <tenant-id> <output-folder>
//
// Then in the output folder: npm ci && npm run build (and cap sync / deploy).
// Pictures: saas/tenants/<id>/files/ mirrors repository paths and is copied
// over the copy (icon-192.png, icon-512.png, favicon.png, assets/…, android/…).
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['.git', 'node_modules', '.next', 'out', 'coverage', 'saas', 'tests', 'emulator-tests', 'STSB-ERP', 'android-config', '.github', 'docs', 'rssmart-site']); // rssmart-site: RsSmart's own website (demo requests, owner console), never in a company's copy
const SKIP_PATHS = [/^public\/(package(-lock)?\.json|functions\/|\.well-known\/)/, /^public\/(js|min|vendor)\//, /^www\//, /^public\/[^/]+\.(js|map)$/, /^android\/app\/build\//, /^android\/\.gradle\//, /^android\/build\//, /^android\/app\/src\/main\/assets\/public\//,
  // The shop's Android app and its website link are Sairah's own (Play Store listing).
  /^android-twa\//, /^scripts\/assetlinks\.mjs$/];
const TEXT = /\.(js|mjs|cjs|ts|tsx|json|html|css|xml|gradle|md|txt|yml|yaml|rules|properties|webmanifest|svg|reference)$|^\.firebaserc$|^[^.]+$/;

const Countries = require('../js/countries.js');
// Files where "RM" is not money (Regional Manager) or the country list itself.
const NO_CURRENCY_SWAP = new Set(['js/roles.js']);
const isCountryList = (rel) => /(^|\/)countries\.js$/.test(rel);

const loadTenant = (id) => {
  const f = path.join(__dirname, 'tenants', `${id}.json`);
  if (!fs.existsSync(f)) throw new Error(`No company profile: saas/tenants/${id}.json`);
  return JSON.parse(fs.readFileSync(f, 'utf8'));
};
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/**
 * Text swaps from Sairah's values to a company's, longest first, so a full
 * value (e.g. the storage bucket) is swapped before a part of it (the project ID).
 * @return {{from: string, to: string, word?: boolean}[]}
 */
function swaps(src, dst) {
  const out = [];
  const add = (from, to, word) => {
    if (!from || from === to) return;
    if (to == null || to === '') throw new Error(`Company profile is missing a value for "${from}"`);
    out.push({ from, to, word });
    // Same value written inside a regular expression (dots escaped).
    if (from.includes('.')) out.push({ from: from.replace(/\./g, '\\.'), to: to.replace(/\./g, '\\.'), word });
  };
  const a = src.firebase.app, b = dst.firebase.app;
  for (const k of ['webAppId', 'androidAppId', 'apiKey', 'androidApiKey', 'storageBucket', 'authDomain']) add(a[k], b[k]);
  // A project made without Google Analytics has no measurement ID: a stand-in, as the demo has.
  add(a.measurementId, b.measurementId || 'G-NONE000000');
  add(`${a.projectId}.web.app`, `${b.projectId}.web.app`);
  add(`${a.projectId}.firebaseapp.com`, `${b.projectId}.firebaseapp.com`);
  add(a.messagingSenderId, b.messagingSenderId);
  add(a.projectNumber, b.projectNumber);
  for (const k of ['customerEmail', 'sales', 'erp', 'shop', 'root']) add(src.domains[k], dst.domains[k]);
  // A company without the website has no shop project: Sairah's shop values become
  // harmless stand-ins (the plan keeps every shop feature off).
  const pid = `${(dst.firebase.app.projectId || 'x-app').replace(/-app$/, '')}-shop`;
  const sa = src.firebase.shop, sb = dst.firebase.shop || { projectId: pid, apiKey: 'no-website', webAppId: 'no-website', storageBucket: `${pid}.appspot.com`, authDomain: `${pid}.firebaseapp.com`, messagingSenderId: '0' };
  for (const k of ['webAppId', 'apiKey', 'storageBucket', 'authDomain']) add(sa[k], sb[k]);
  add(`${sa.projectId}.web.app`, `${sb.projectId}.web.app`);
  add(sa.messagingSenderId, sb.messagingSenderId);
  add(sa.projectId, sb.projectId);
  add(a.projectId, b.projectId);
  const c = src.company, d = dst.company;
  // Names also appear in capitals (e.g. "SAIRAH TRADING" in the top bar).
  for (const k of ['legalName', 'shopName', 'name']) {
    add(c[k], d[k]);
    add(c[k].toUpperCase(), d[k].toUpperCase());
  }
  // Where the company is: "Perak, Malaysia" on the shop's pages, "in Perak".
  // A company that gave no place (most sign-ups) is shown by its country.
  if (c.place) {
    const country = Countries.make((dst.locale || {}).country || 'MY').name;
    add(c.place, d.place || country);
    for (const f of ['in %s', ', %s:', 'closest to %s']) add(f.replace('%s', c.region), f.replace('%s', d.region || country));
  }
  // "STSB Trading Sdn Bhd" (the ERP sign-in screen) is the legal name, not short name + "Trading".
  if (dst.id !== src.id) add(`${c.shortName} Trading Sdn Bhd`, d.legalName);
  add(c.nameWord.toUpperCase(), d.nameWord.toUpperCase(), true);
  // An older Android package name in old files and the build guide.
  for (const old of src.android.oldAppIds || []) add(old, dst.android.appId);
  add(c.nameWord, d.nameWord, true);
  add(c.shortName, d.shortName, true);
  // The app's top bar and side bar write it in two colours: ST<span>SB</span>.
  const split = (x) => `${x.slice(0, 2)}<span>${x.slice(2)}</span>`;
  // company.brandStyle "logo": coloured like the company's logo (app.css .brand-logo-a / -b).
  const styled = d.brandStyle === 'logo' ? `<b class="brand-logo-a">${d.shortName.slice(0, 2)}</b><span class="brand-logo-b">${d.shortName.slice(2)}</span>` : split(d.shortName);
  add(split(c.shortName), styled);
  for (const alias of c.shortAliases || []) add(alias, d.shortName, true);
  return out.sort((x, y) => y.from.length - x.from.length);
}

/** Apply the swaps to one file's text. Whole words only where marked (STSB, Sairah). */
function swapText(text, list) {
  let s = text;
  for (const w of list) {
    if (!s.includes(w.from)) continue;
    s = w.word
      // Whole word, but not inside a setting name (NEXT_PUBLIC_STSB_…, STSB_ORDER_PING_URL).
      ? s.replace(new RegExp(`(?<![A-Za-z0-9_])${escRe(w.from)}(?![a-z0-9])(?!_[A-Z0-9]+(?:_|\\b))`, 'g'), w.to)
      : s.split(w.from).join(w.to);
  }
  return s;
}

/**
 * The shop's company address and map link (src/lib/company.ts), from the
 * profile; blank when it has none. A company that signed up online has its
 * address under contact (saas/provision.js), so that is used when company has none.
 */
const isCompanyFile = (rel) => /(^|\/)src\/lib\/company\.ts$/.test(rel);
function setCompany(rel, text, dst) {
  if (!isCompanyFile(rel)) return text;
  const c = dst.company || {};
  return text
    .replace(/export const ADDRESS =\s*[^;]*;/, `export const ADDRESS = ${JSON.stringify(c.address || (dst.contact || {}).address || '')};`)
    .replace(/export const MAP_URL =\s*[^;]*;/, `export const MAP_URL = ${JSON.stringify(/^https:\/\//.test(c.mapUrl || '') ? c.mapUrl : '')};`)
    .replace(/export const CAREERS_URL =\s*[^;]*;/, `export const CAREERS_URL = ${JSON.stringify(/^https:\/\//.test(c.careersUrl || '') ? c.careersUrl : '')};`);
}

/** The company's country settings, written into countries.js (BUILD). */
function setCountry(rel, text, dst) {
  if (!isCountryList(rel)) return text;
  const loc = dst.locale || { country: 'MY' };
  return text.replace(/const BUILD = \{[^\n]*\};/, `const BUILD = ${JSON.stringify(loc).replace(/"([a-zA-Z_]+)":/g, '$1: ').replace(/,/g, ', ')};`);
}

/** Currency in labels and texts ("Price (RM)", "RM 0.00", "food RM10 a day") → the company's symbol. */
function swapCurrency(rel, text, src, dst) {
  const from = Countries.make((src.locale || {}).country || 'MY').symbol;
  const to = Countries.make((dst.locale || {}).country || 'MY', dst.locale).symbol;
  if (NO_CURRENCY_SWAP.has(rel) || isCountryList(rel)) return text;
  // The time zone too (e.g. the WhatsApp sender's quiet hours and log times).
  const tzFrom = Countries.make((src.locale || {}).country || 'MY').timeZone;
  const tzTo = Countries.make((dst.locale || {}).country || 'MY', dst.locale).timeZone;
  if (tzFrom !== tzTo) text = text.split(tzFrom).join(tzTo);
  if (from === to) return text;
  return text.replace(new RegExp(`(?<![A-Za-z0-9_$])${escRe(from)}(?![A-Za-z])(?<!Manager \\(RM)`, 'g'), to);
}

/** Files whose Sairah values are kept on purpose (Java package / class names). */
const KEEP = [
  /^android\/app\/src\/main\/java\//,
];
const KEEP_LINES = [/namespace "com\.sairah\.stfm"/, /android:name="com\.sairah\.stfm\.MainActivity"/];

/** The Android app ID is swapped only where it is the app's ID (the Java package stays). */
function swapAppId(rel, text, src, dst) {
  if (src.android.appId === dst.android.appId) return text;
  const from = escRe(src.android.appId), to = dst.android.appId;
  if (rel === 'android/app/build.gradle' || rel === 'android/app/build.gradle.stfm-reference') return text.replace(new RegExp(`applicationId "${from}"`, 'g'), `applicationId "${to}"`);
  if (rel === 'capacitor.config.json') return text.replace(new RegExp(`"appId": "${from}"`), `"appId": "${to}"`);
  if (rel === 'android/app/src/main/res/values/strings.xml') return text.replace(new RegExp(`>${from}<`, 'g'), `>${to}<`);
  // Anywhere else (comments, docs): swap it, except the Java package / class lines.
  return text.split('\n').map((l) => (KEEP_LINES.some((re) => re.test(l)) ? l : l.split(src.android.appId).join(to))).join('\n');
}

/**
 * The invoice's default company details (used until the company fills in
 * ERP → Settings → Company profile): the company's own, never Sairah's
 * address, bank account or logo.
 */
function invoiceDefaults(text, dst) {
  const start = text.indexOf('var DEFAULT_COMPANY = {');
  if (start < 0) return text;
  const end = text.indexOf('\n  };', start);
  const i = dst.invoice || {};
  const v = (k, d = '') => JSON.stringify(String(i[k] != null ? i[k] : d)).replace(/^"|"$/g, '').replace(/'/g, "\\'");
  const block = `var DEFAULT_COMPANY = {
    name: '${v('name', dst.company.legalName.toUpperCase())}',
    branchName: '${v('branchName')}',
    address: '${v('address')}',
    phone: '${v('phone')}',
    email: '${v('email')}',
    chequePayee: '${v('chequePayee', dst.company.legalName.toUpperCase())}',
    bankAcc: '${v('bankAcc')}',
    bankName: '${v('bankName')}',
    regNo: '${v('regNo')}',
    terms: '${v('terms', 'Goods sold are neither returnable nor refundable.')}',
    logo: '',`;
  return text.slice(0, start) + block + text.slice(end);
}

/** The privacy policy's contact block: the company's own email and address. */
function privacyContact(text, dst) {
  const c = dst.contact || {};
  const e = (x) => String(x || '').replace(/[<&>]/g, '');
  return text.replace(/(<h2>7\. Contact<\/h2>\s*<p>)[\s\S]*?(<\/p>)/, `$1
        Email: ${e(c.email)}<br>
        Company: ${e(dst.company.legalName)}<br>
        Address: ${e(c.address)}
      $2`);
}

/** google-services.json for the company's Android app (Firebase push notifications). */
function googleServices(t) {
  const a = t.firebase.app;
  return JSON.stringify({
    project_info: { project_number: a.projectNumber, project_id: a.projectId, storage_bucket: a.storageBucket },
    client: [{
      client_info: { mobilesdk_app_id: a.androidAppId, android_client_info: { package_name: t.android.appId } },
      oauth_client: [],
      api_key: [{ current_key: a.androidApiKey }],
      services: { appinvite_service: { other_platform_oauth_client: [] } },
    }],
    configuration_version: '1',
  }, null, 2) + '\n';
}

// The live demo company only (profile "demo"): one-click demo sign-in and the
// "Demo company" banner (saas/demo/demo-mode.js), in the Sales App and the ERP.
const DEMO_PAGES = new Set(['index.html', 'public/portal/index.html']);
function demoMode(rel, text, dst) {
  if (!dst.demo || !DEMO_PAGES.has(rel) || !text.includes('</head>')) return text;
  const { ACCOUNTS, PASSWORD } = require('./demo/data.js');
  const cfg = {
    password: PASSWORD, site: dst.demo.site || 'https://rssmart.org',
    accounts: ACCOUNTS.map(({ key, email, title, what, app }) => ({ key, email, title, what, app })),
  };
  const js = fs.readFileSync(path.join(__dirname, 'demo', 'demo-mode.js'), 'utf8');
  const tag = `<script>window.RS_DEMO_CONFIG=${JSON.stringify(cfg).replace(/</g, '\\u003c')};</script>\n<script>${js.replace(/<\/script/gi, '<\\/script')}</script>\n`;
  return text.replace('</head>', `${tag}</head>`);
}

function walk(dir, rel = '') {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) && !rel) continue;
      if (e.name === 'node_modules' || e.name === '.git') continue;
      out.push(...walk(path.join(dir, e.name), r));
    } else out.push(r);
  }
  return out;
}

/** Sairah values that must not appear in another company's copy. */
function leftovers(text, src, rel, dst) {
  const abroad = dst && (dst.locale || {}).country && dst.locale.country !== ((src.locale || {}).country || 'MY');
  const words = [src.firebase.app.projectId, src.firebase.app.apiKey, src.firebase.app.androidApiKey, src.firebase.app.projectNumber,
    src.firebase.shop.apiKey, src.firebase.shop.projectNumber,
    src.domains.root, src.firebase.shop.projectId, src.company.legalName, src.company.name, src.company.shopName, src.company.place,
    src.company.address, src.company.mapUrl].filter(Boolean);
  const found = new Set();
  for (const line of text.split('\n')) {
    if (KEEP_LINES.some((re) => re.test(line))) continue;
    for (const w of words) if (line.includes(w)) found.add(w);
    // Any spelling of the company name (Sairah, SAIRAH, sairahtrading…).
    if (/sairah/i.test(line.replace(/com\.sairah\.stfm(\.MainActivity)?/g, ''))) found.add('sairah');
    if (/ST Fresh|ST FRESH/.test(line)) found.add('ST Fresh');
    // Another country: no Malaysian time zone or ringgit left outside the country list.
    if (abroad && !NO_CURRENCY_SWAP.has(rel) && !isCountryList(rel)) {
      if (line.includes('Kuala_Lumpur')) found.add('Asia/Kuala_Lumpur');
      if (/(?<![A-Za-z0-9_$])RM(?![A-Za-z])/.test(line) && !/Manager \(RM\)/.test(line)) found.add('RM');
    }
    // Sairah's own business details (address, phone, bank account, email).
    for (const w of src.private || []) if (line.includes(w)) found.add(w);
    if (line.includes(src.android.appId) && !/\.java$/.test(rel)) found.add(src.android.appId);
  }
  return [...found];
}

/**
 * Make a company's copy of the repository.
 * @return {{files: number, changed: number, leftovers: string[], warnings: string[]}}
 */
function rebrand(id, outDir, opts = {}) {
  const src = loadTenant('sairah');
  const dst = loadTenant(id);
  const list = swaps(src, dst);
  const root = opts.root || ROOT; // the Sales App / ERP repo, or the shop repo
  const files = walk(root).filter((r) => !SKIP_PATHS.some((re) => re.test(r)));
  const result = { files: 0, changed: 0, leftovers: [], warnings: [] };
  const only = opts.only ? new Set(opts.only) : null;
  for (const rel of files) {
    if (only && !only.has(rel)) continue;
    const from = path.join(root, rel), to = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    result.files++;
    const base = path.basename(rel);
    if (base === 'google-services.json') { fs.writeFileSync(to, googleServices(dst)); result.changed++; continue; }
    if (!TEXT.test(base) || KEEP.some((re) => re.test(rel))) { fs.copyFileSync(from, to); continue; }
    const before = fs.readFileSync(from, 'utf8');
    if (before.includes('\u0000')) { fs.copyFileSync(from, to); continue; }
    let after = swapCurrency(rel, setCompany(rel, setCountry(rel, swapText(swapAppId(rel, before, src, dst), list), dst), dst), src, dst);
    if (rel === 'js/invoice-template.js') after = invoiceDefaults(after, dst);
    if (rel === 'public/privacy-policy/index.html') after = privacyContact(after, dst);
    after = demoMode(rel, after, dst);
    fs.writeFileSync(to, after);
    if (after !== before) result.changed++;
    for (const w of leftovers(after, src, rel, dst)) result.leftovers.push(`${rel}: ${w}`);
  }
  // The company's own pictures (logo, icons, splash) over Sairah's.
  const filesDir = path.join(__dirname, 'tenants', id, opts.root ? 'shop-files' : 'files');
  if (fs.existsSync(filesDir)) {
    for (const rel of walk(filesDir)) {
      const to = path.join(outDir, rel);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(filesDir, rel), to);
    }
  } else if (id !== 'sairah' && !opts.root) {
    result.warnings.push(`No pictures in saas/tenants/${id}/files/: the app still shows Sairah's logo and icons.`);
  }
  // Settings the company's build and functions read (domains, modules, names).
  fs.writeFileSync(path.join(outDir, 'tenant.json'), JSON.stringify(dst, null, 2) + '\n');
  return result;
}

module.exports = { demoMode, setCompany, setCountry, swapCurrency, swaps, swapText, swapAppId, invoiceDefaults, googleServices, leftovers, rebrand, loadTenant };

if (require.main === module) {
  const [id, out, shopRepo] = process.argv.slice(2);
  if (!id || !out) { console.error('Usage: node saas/rebrand.js <tenant-id> <output-folder> [shop-repo-folder]'); process.exit(2); }
  if (id === 'sairah') { console.log('Sairah is the source code itself: build it in place.'); process.exit(0); }
  const r = rebrand(id, path.resolve(out), shopRepo ? { root: path.resolve(shopRepo) } : {});
  console.log(`✔ ${r.files} files copied, ${r.changed} rebranded for ${id} → ${out}`);
  r.warnings.forEach((w) => console.warn('⚠ ' + w));
  if (r.leftovers.length) {
    console.error(`✖ Sairah values still in the copy:\n  ${r.leftovers.join('\n  ')}`);
    process.exit(1);
  }
}
