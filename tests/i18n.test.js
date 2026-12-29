// Languages (js/i18n.js and js/i18n/<lang>.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const I = require('../js/i18n.js');
require('../js/i18n/ms.js');
const LISTS = fs.readdirSync(path.join(__dirname, '..', 'js/i18n')).filter((f) => f.endsWith('.js')).map((f) => f.replace('.js', ''));
for (const code of LISTS) require(`../js/i18n/${code}.js`);

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const ms = (x) => I.translate(x, 'ms');

test('English is the default and changes nothing', () => {
  assert.equal(I.lang, 'en');
  assert.equal(I.t('Save'), 'Save');
  assert.equal(I.t('{n} days', { n: 3 }), '3 days');
});

test('matching: exact, emoji and endings kept, {parts}, numbers only where named n', () => {
  assert.equal(ms('Orders'), 'Pesanan');
  assert.equal(ms('📦 New Order'), '📦 Pesanan baharu');
  assert.equal(ms('Amount (RM) *'), 'Amaun (RM) *');
  assert.equal(ms('Outlet Name *'), 'Nama kedai *');
  assert.equal(ms('Good evening, RAJU 👋'), 'Selamat petang, RAJU 👋', 'names stay');
  assert.equal(ms('Annual leave · 2 days'), 'Cuti tahunan · 2 hari');
  assert.equal(ms('📈 Last 7 days'), '📈 7 hari lepas', 'not "{n} days" with n = "Last 7"');
  assert.equal(ms('📍 Finding your location…'), '📍 Mencari lokasi anda…');
  assert.equal(ms('Could not save: network down'), 'Tidak dapat menyimpan: network down');
  assert.equal(ms('RAJU KUMAR'), null, 'data is never translated');
  assert.equal(ms('Kedai'), null);
});

test('every language with a list is in the picker data and the ERP settings', () => {
  const files = fs.readdirSync(path.join(ROOT, 'js/i18n')).filter((f) => f.endsWith('.js')).map((f) => f.replace('.js', ''));
  for (const code of files) assert.ok(I.LANGS[code], code);
  const portal = read('public/portal/index.html');
  const m = portal.match(/const APP_LANGS = (\[.*\]);/);
  assert.ok(m, 'APP_LANGS in the ERP');
  assert.deepEqual(eval(m[1]).map((x) => x[0]).sort(), files.sort(), 'ERP → Settings lists exactly the languages that have a list');
  // Every list is bundled into the Sales App
  const build = read('build.js');
  for (const code of files) assert.match(build, new RegExp(`'js/i18n/${code}\\.js'`));
  const html = read('index.html');
  assert.ok(html.indexOf('js/i18n.js') > html.indexOf('js/countries.js'));
  for (const code of files) assert.ok(html.includes(`js/i18n/${code}.js`), code);
});

test('the picker: English always, a language only when the company checked it (admins see all)', () => {
  assert.deepEqual(I.choices([], false).map((l) => l.code), ['en']);
  assert.deepEqual(I.choices(['ms'], false).map((l) => l.code), ['en', 'ms']);
  const admin = I.choices([], true);
  assert.deepEqual(admin.map((l) => [l.code, l.checked]), [['en', true], ...['ms', 'bn', 'hi', 'ur', 'ne', 'th', 'ar'].filter((c) => LISTS.includes(c)).map((c) => [c, false])]);
  assert.deepEqual(I.choices(['bn'], false).map((l) => l.code), ['en', 'bn']);
});

test('Bahasa Melayu covers the field staff screens', () => {
  // The words on the home screen, menus and forms field staff use every day.
  const must = ['Attendance', 'Orders', 'Outlets', 'Collection', 'My Deliveries', 'My Trips', 'My HR', 'My Advances', 'Catalogue',
    'Check In', 'Check Out', 'Take Selfie', 'New Order', 'Add Outlet', 'Record Collection', 'Place Order', 'Review Cart', 'Add to Cart',
    'Search products...', 'Select outlet...', 'Outlet Name *', 'Contact Person *', 'Phone *', 'Payment Type *', 'Cash', 'Credit', 'Cheque',
    'Bank Transfer', 'Amount (RM) *', 'Apply for leave', 'Claim an expense', 'Request an Advance', 'Payslip', 'Net pay', 'Gross pay',
    'Save', 'Cancel', 'Close', 'Logout', 'Sign In', 'Welcome back', 'My Profile', 'Language', 'Delivered', 'Not delivered', 'Pending',
    'You must check in first before placing an order.', 'Location pinned ✅', 'Order confirmed ✅', 'Synced ✅ — everything is up to date'];
  const missing = must.filter((x) => ms(x) == null);
  assert.deepEqual(missing, []);
  // Every translation is filled in and keeps the {parts} of its English text.
  const src = read('js/i18n/ms.js');
  for (const [, k, v] of src.matchAll(/'((?:[^'\\]|\\.)+)':\s*'((?:[^'\\]|\\.)*)'/g)) {
    assert.ok(v.trim(), `empty translation for "${k}"`);
    const parts = (s) => (s.match(/\{[a-z0-9_]+\}/gi) || []).sort().join();
    assert.equal(parts(v), parts(k), `"${k}" keeps its {parts}`);
  }
});

test('the lists never translate the currency or the app name', () => {
  for (const k of I.keys('ms')) {
    const v = I.lookup(k, 'ms');
    if (v == null) continue;
    for (const keep of ['RM', 'STSB', 'ERP', 'CSV', 'PDF', 'QR', 'GPS']) if (k.includes(keep)) assert.ok(v.includes(keep), `"${k}" keeps ${keep}`);
  }
});

test('every language has exactly the same entries as Bahasa Melayu, all filled in', () => {
  const base = new Set(I.keys('ms'));
  for (const code of LISTS) {
    const keys = new Set(I.keys(code));
    assert.deepEqual([...base].filter((k) => !keys.has(k)), [], `${code} is missing these`);
    assert.deepEqual([...keys].filter((k) => !base.has(k)), [], `${code} has extra entries (add them to every language)`);
    const src = read(`js/i18n/${code}.js`);
    for (const [, k, v] of src.matchAll(/'((?:[^'\\]|\\.)+)':\s*'((?:[^'\\]|\\.)*)'/g)) {
      assert.ok(v.trim(), `${code}: empty translation for "${k}"`);
      const parts = (s) => (s.match(/\{[a-z0-9_]+\}/gi) || []).sort().join();
      assert.equal(parts(v), parts(k), `${code}: "${k}" keeps its {parts}`);
    }
  }
  assert.equal(I.translate('📦 New Order', 'bn'), '📦 নতুন অর্ডার');
  assert.equal(I.translate('Annual leave · 2 days', 'hi'), 'वार्षिक छुट्टी · 2 दिन');
  assert.equal(I.translate('Good evening, RAJU 👋', 'bn'), 'শুভ সন্ধ্যা, RAJU 👋');
});

test('Urdu and Arabic turn the app right to left; Bengali, Hindi, Nepali, Thai and Arabic load their script font', () => {
  assert.equal(I.LANGS.ur.dir, 'rtl');
  assert.equal(I.LANGS.ar.dir, 'rtl');
  for (const c of ['bn', 'hi', 'ur', 'ne', 'th', 'ar']) assert.ok(I.LANGS[c].font, c);
  assert.equal(I.translate('📦 New Order', 'ar'), '📦 طلب جديد');
  assert.equal(I.translate('Good evening, RAJU 👋', 'ar'), 'مساء الخير، RAJU 👋');
  assert.match(read('js/i18n.js'), /dir === 'rtl'\) nv = nv\.replace\(\/\[←→\]\/g/, 'arrows point the other way');
});

test('the admin pages are translated too (Users, Products, Routes, Zones, Reports, Audit, Export)', () => {
  const must = ['Zone Management', 'Add User', 'Bulk Import Staff', 'Device Login Requests', 'Import Products', 'Zone Price Override',
    'Add Route', 'Bulk Assign Outlets', 'Create Zone', 'Set Sales Target', 'Monthly Target (RM) *', 'Sales Rep Locations',
    'No audit entries yet', 'Delete Requests', 'Orders CSV', 'Merge Duplicate Products', 'Team sales this month', 'Low Stock Alert'];
  for (const code of LISTS) assert.deepEqual(must.filter((x) => I.translate(x, code) == null), [], code);
  // Counts and amounts keep the data, translate the words
  assert.equal(ms('Due RM 120.00'), 'Tertunggak RM 120.00');
  assert.equal(ms('4 outlets to collect from'), '4 kedai untuk kutipan');
  assert.equal(ms('MD RAKIBUL ISLAM (me)'), 'MD RAKIBUL ISLAM (saya)');
  // Circled list numbers stay in front; a "{name} …" entry never swallows a longer text
  assert.equal(ms('② Create users and assign them to a zone (in 👥 Users page)'), '② Cipta pengguna dan letakkan mereka dalam zon (di halaman 👥 Pengguna)');
  assert.equal(ms('⏳ Loading the online shop…'), '⏳ Memuatkan kedai dalam talian…');
  assert.equal(ms('— loading users... —'), '— memuatkan pengguna... —');
});
