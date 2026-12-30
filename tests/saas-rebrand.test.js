// SaaS stage 1: another company's copy is made from Sairah's code
// (saas/rebrand.js) and must contain none of Sairah's values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../saas/rebrand.js');

const ROOT = path.join(__dirname, '..');
const sairah = R.loadTenant('sairah');
const demo = R.loadTenant('demo');

test('company profiles have every value the rebrand needs', () => {
  for (const t of [sairah, demo]) {
    for (const k of ['projectId', 'projectNumber', 'apiKey', 'authDomain', 'storageBucket', 'messagingSenderId', 'webAppId', 'androidAppId', 'androidApiKey']) assert.ok(t.firebase.app[k], `${t.id} firebase.app.${k}`);
    for (const k of ['projectId', 'apiKey', 'authDomain', 'storageBucket', 'messagingSenderId', 'webAppId']) assert.ok(t.firebase.shop[k], `${t.id} firebase.shop.${k}`);
    for (const k of ['root', 'sales', 'erp', 'shop', 'customerEmail']) assert.ok(t.domains[k], `${t.id} domains.${k}`);
    for (const k of ['legalName', 'name', 'nameWord', 'shortName', 'shopName']) assert.ok(t.company[k], `${t.id} company.${k}`);
    assert.match(t.android.appId, /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/);
  }
});

test('swaps: longest first; names in capitals; setting names kept', () => {
  const list = R.swaps(sairah, demo);
  const iBucket = list.findIndex((w) => w.from === sairah.firebase.app.storageBucket);
  const iProject = list.findIndex((w) => w.from === sairah.firebase.app.projectId);
  assert.ok(iBucket >= 0 && iBucket < iProject, 'the bucket is swapped before the project ID inside it');
  const t = R.swapText;
  assert.equal(t('<B>SAIRAH TRADING</B>', list), '<B>DEMO NIAGA</B>');
  assert.equal(t('Use the STSB app · STFM — Location', list), 'Use the DNSB app · DNSB — Location');
  assert.equal(t('`STSB_Orders_${z}.csv`', list), '`DNSB_Orders_${z}.csv`');
  assert.equal(t('process.env.STSB_ORDER_PING_URL || NEXT_PUBLIC_STSB_LOGIN_CODE_URL', list), 'process.env.STSB_ORDER_PING_URL || NEXT_PUBLIC_STSB_LOGIN_CODE_URL');
  assert.equal(t("collection('stsb_users')", list), "collection('stsb_users')", 'internal collection names never change');
  assert.equal(t('/^https:\\/\\/([a-z0-9-]+\\.)*stfreshmart\\.my$/', list), '/^https:\\/\\/([a-z0-9-]+\\.)*demoniaga\\.my$/', 'domains inside regular expressions');
});

test('the Android app ID changes, the Java package does not', () => {
  const g = fs.readFileSync(path.join(ROOT, 'android/app/build.gradle'), 'utf8');
  const out = R.swapAppId('android/app/build.gradle', g, sairah, demo);
  assert.match(out, /applicationId "com\.demoniaga\.sales"/);
  assert.match(out, /namespace "com\.sairah\.stfm"/);
  const gs = JSON.parse(R.googleServices(demo));
  assert.equal(gs.client[0].client_info.android_client_info.package_name, 'com.demoniaga.sales');
  assert.equal(gs.project_info.project_id, 'demo-niaga-app');
});

test('the invoice never carries Sairah\'s address, bank account or logo', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js/invoice-template.js'), 'utf8');
  const out = R.invoiceDefaults(src, demo);
  assert.match(out, /name: 'DEMO NIAGA SDN BHD'/);
  assert.match(out, /logo: '',/);
  for (const w of sairah.private) assert.ok(!out.includes(w), w);
  new Function('window', out)({}); // still valid JavaScript
});

test('a whole copy for another company has no Sairah value left', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-demo-'));
  try {
    const r = R.rebrand('demo', out);
    assert.deepEqual(r.leftovers, [], 'Sairah values left in the copy');
    assert.ok(r.changed > 40, `rebranded ${r.changed} files`);
    const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
    assert.match(html, /projectId: "demo-niaga-app"/);
    assert.match(html, /<title>DNSB — Demo Niaga Sdn Bhd<\/title>/);
    assert.match(fs.readFileSync(path.join(out, 'js/core.js'), 'utf8'), /const PUBLIC_APP_URL = 'https:\/\/sales\.demoniaga\.my';/);
    assert.match(fs.readFileSync(path.join(out, 'public/portal/index.html'), 'utf8'), /projectId: "demo-niaga-app"/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'capacitor.config.json'), 'utf8')).appId, 'com.demoniaga.sales');
    assert.equal(fs.readFileSync(path.join(out, '.firebaserc'), 'utf8').includes('demo-niaga-app'), true);
    const rules = fs.readFileSync(path.join(out, 'firestore.rules'), 'utf8');
    const code = (x) => x.split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
    assert.equal(code(rules), code(fs.readFileSync(path.join(ROOT, 'firestore.rules'), 'utf8')), 'security rules are the same for every company (only comments differ)');
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, 'tenant.json'), 'utf8')).id, 'demo');
    // Demo Niaga is in Bangladesh: its country, currency labels and time zone.
    for (const f of ['js/countries.js', 'functions/countries.js']) assert.match(fs.readFileSync(path.join(out, f), 'utf8'), /const BUILD = \{country: "BD"\};/, f);
    assert.match(fs.readFileSync(path.join(out, 'js/boot.js'), 'utf8'), /'Total \(৳\)'/);
    assert.match(fs.readFileSync(path.join(out, 'js/roles.js'), 'utf8'), /short: 'RM'/, 'Regional Manager (RM) is not money');
    assert.match(fs.readFileSync(path.join(out, 'wa-sender/lib.js'), 'utf8'), /TIME_ZONE = 'Asia\/Dhaka'/);
    // The demo's pictures replace Sairah's.
    assert.ok(!fs.readFileSync(path.join(out, 'icon-512.png')).equals(fs.readFileSync(path.join(ROOT, 'icon-512.png'))), 'icon replaced');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('the shop copy too (when the shop repository is next to this one)', { skip: !fs.existsSync(path.join(ROOT, '../stfreshmart/src')) }, () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'saas-shop-'));
  try {
    const r = R.rebrand('demo', out, { root: path.join(ROOT, '../stfreshmart') });
    assert.deepEqual(r.leftovers, []);
    assert.match(fs.readFileSync(path.join(out, 'src/app/layout.tsx'), 'utf8'), /Demo Niaga Sdn Bhd/);
    assert.match(fs.readFileSync(path.join(out, '.firebaserc'), 'utf8'), /demo-niaga-shop/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('Sairah stays company #1: its code is the source, nothing but old names would change', () => {
  for (const w of R.swaps(sairah, sairah)) assert.ok(/sairahtrading|^STFM$/.test(w.from), w.from);
});

test("the shop's address and map link: Sairah's own, another company's or none", () => {
  const R = require('../saas/rebrand.js');
  // As the shop's formatter writes it (a long address on its own line).
  const file = "export const ADDRESS =\n  'Block C & D, Lot 1, Ipoh';\nexport const MAP_URL = 'https://maps.app.goo.gl/x';\n";
  const other = R.setCompany('src/lib/company.ts', file, { company: { address: 'Jalan Satu, Dhaka', mapUrl: 'https://maps.app.goo.gl/y' } });
  assert.match(other, /ADDRESS = "Jalan Satu, Dhaka";/);
  assert.match(other, /MAP_URL = "https:\/\/maps\.app\.goo\.gl\/y";/);
  assert.doesNotMatch(other, /Block C/);
  // The shop's real file
  const shopFile = path.join(ROOT, '..', 'stfreshmart', 'src/lib/company.ts');
  if (fs.existsSync(shopFile)) assert.doesNotMatch(R.setCompany('src/lib/company.ts', fs.readFileSync(shopFile, 'utf8'), demo), /Menglembu|K9vY6/);
  const signedUp = R.setCompany('src/lib/company.ts', file, { company: {}, contact: { address: 'House 1, Road 2, Dhaka' } });
  assert.match(signedUp, /ADDRESS = "House 1, Road 2, Dhaka";/, 'the address given at sign-up');
  assert.match(R.setCompany('src/lib/company.ts', file, { company: { address: 'Office' }, contact: { address: 'Other' } }), /ADDRESS = "Office";/, 'the company address first');
  const none = R.setCompany('src/lib/company.ts', file, { company: {} });
  assert.match(none, /ADDRESS = "";/);
  assert.match(none, /MAP_URL = "";/);
  assert.match(R.setCompany('src/lib/company.ts', file, { company: { mapUrl: 'javascript:x' } }), /MAP_URL = "";/, 'https only');
  assert.equal(R.setCompany('src/app/page.tsx', file, { company: {} }), file, 'only that file');
  const sairah = R.loadTenant('sairah');
  assert.match(sairah.company.address, /Menglembu/);
  // The Careers link: each company's own, or none.
  const jobs = "export const CAREERS_URL = 'https://stjobs.pages.dev';\n";
  assert.match(R.setCompany('src/lib/company.ts', jobs, sairah), /CAREERS_URL = "https:\/\/stjobs\.pages\.dev";/);
  assert.match(R.setCompany('src/lib/company.ts', jobs, { company: {} }), /CAREERS_URL = "";/);
  assert.match(R.setCompany('src/lib/company.ts', jobs, { company: { careersUrl: 'https://jobs.example.com' } }), /CAREERS_URL = "https:\/\/jobs\.example\.com";/);
  assert.ok(R.leftovers('Our address: ' + sairah.company.address, sairah, 'x.tsx', R.loadTenant('demo')).length, 'never left in another copy');
});

test('a project without Google Analytics (no measurement ID) still rebrands, with a stand-in', () => {
  const t = R.loadTenant('rssmart');
  assert.ok(!t.firebase.app.measurementId, 'rssmart was made without Analytics');
  const list = R.swaps(sairah, t);
  const m = list.find((w) => w.from === sairah.firebase.app.measurementId);
  assert.equal(m.to, 'G-NONE000000');
  assert.equal(R.swaps(sairah, demo).find((w) => w.from === sairah.firebase.app.measurementId).to, demo.firebase.app.measurementId, 'a real ID is used when there is one');
  assert.ok(!t.company.place, 'rssmart gave no place');
  assert.equal(list.find((w) => w.from === sairah.company.place).to, 'Malaysia', 'no place: the country');
  assert.equal(list.find((w) => w.from === `in ${sairah.company.region}`).to, 'in Malaysia');
});

test('the short name written in two colours (ST<span>SB</span>) becomes the company\'s', () => {
  const t = R.loadTenant('rssmart');
  const list = R.swaps(sairah, t);
  assert.equal(R.swapText('<div class="sb-brand">ST<span>SB</span></div>', list), '<div class="sb-brand"><b class="brand-logo-a">Rs</b><span class="brand-logo-b">Smart</span></div>');
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.doesNotMatch(R.swapText(html, list), /ST<span>SB<\/span>/);
});

test('without brandStyle the short name keeps the two colours of the app (no logo classes)', () => {
  const t = R.loadTenant('rssmart');
  delete t.firebase.shop;
  delete t.company.brandStyle;
  assert.equal(R.swapText('<div class="sb-brand">ST<span>SB</span></div>', R.swaps(sairah, t)), '<div class="sb-brand">Rs<span>Smart</span></div>');
  assert.match(fs.readFileSync(path.join(ROOT, 'app.css'), 'utf8'), /\.brand-logo-a\{color:#fff\}/);
});
