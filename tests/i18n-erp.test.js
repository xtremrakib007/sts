// Languages in the ERP: the engine (js/i18n.js), the Sales App's lists and the
// ERP's own lists (js/i18n/erp/<lang>.js), loaded only in the chosen language.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const I = require('../js/i18n.js');
const CODES = fs.readdirSync(path.join(ROOT, 'js/i18n')).filter((f) => /^[a-z]{2}\.js$/.test(f)).map((f) => f.slice(0, 2));
const ERP = fs.readdirSync(path.join(ROOT, 'js/i18n/erp')).filter((f) => /^[a-z]{2}\.js$/.test(f)).map((f) => f.slice(0, 2));
for (const c of CODES) require(`../js/i18n/${c}.js`);
const salesKeys = new Set(I.keys('ms'));
for (const c of ERP) require(`../js/i18n/erp/${c}.js`);

test('every language has an ERP list; Malay and Bangla have the same entries, all filled in', () => {
  assert.deepEqual(ERP.sort(), CODES.sort());
  const erpKeys = (code) => {
    const out = [];
    for (const [, k, v] of read(`js/i18n/erp/${code}.js`).matchAll(/^ {4}'((?:[^'\\]|\\.)+)':\s*'((?:[^'\\]|\\.)*)',$/gm)) out.push([k, v]);
    return out;
  };
  const base = erpKeys('ms').map(([k]) => k);
  assert.ok(base.length > 400, 'the ERP pages are covered');
  for (const code of ERP) {
    const list = erpKeys(code);
    // Malay and Bangla cover every entry; the others may lag behind (English shows until they catch up).
    if (code === 'bn') assert.deepEqual(list.map(([k]) => k), base, `${code}: same entries, same order as the Malay ERP list`);
    else { const known = new Set(base); assert.deepEqual(list.map(([k]) => k).filter((k) => !known.has(k)), [], `${code}: only entries the Malay list has`); }
    for (const [k, v] of list) {
      assert.ok(v.trim(), `${code}: empty translation for "${k}"`);
      const parts = (s) => (s.match(/\{[a-z0-9_]+\}/gi) || []).sort().join();
      assert.equal(parts(v), parts(k), `${code}: "${k}" keeps its {parts}`);
      for (const keep of ['RM', 'ERP', 'CSV', 'QR', 'SKU', 'STSB', 'LHDN', 'EPF', 'SOCSO', 'EIS', 'PCB', 'COD']) if (new RegExp(`\\b${keep}\\b`).test(k)) assert.ok(v.includes(keep), `${code}: "${k}" keeps ${keep}`);
    }
  }
  // Nothing in an ERP list repeats the Sales App's (the ERP loads both)
  assert.deepEqual(base.filter((k) => salesKeys.has(k.replace(/\\'/g, "'"))), []);
});

test('the ERP pages read in each language', () => {
  const tr = (x, c) => I.translate(x, c);
  assert.equal(tr('📦 Inventory', 'ms'), '📦 Inventori');
  assert.equal(tr('🧾 Claims & Overtime', 'bn'), '🧾 দাবি ও ওভারটাইম');
  assert.equal(tr('Active (2)', 'hi'), 'सक्रिय (2)');
  assert.equal(tr('Credit 30 Days', 'ms'), 'Kredit 30 hari');
  assert.equal(tr('Salary ÷ 22', 'ur'), 'تنخواہ ÷ 22');
  assert.equal(tr('Welcome back, MD 👋', 'th'), 'ยินดีต้อนรับกลับ MD 👋');
  for (const c of ERP) for (const x of ['Sales Orders', 'Delivery Planner', 'Payroll', 'HR Settings', 'Stock Movements', 'Returns & Credit Notes', 'Company Details', 'Reorder Suggestions']) assert.ok(tr(x, c), `${c}: ${x}`);
});

test('the ERP dialogs and settings tabs read in each language', () => {
  const tr = (x, c) => I.translate(x, c);
  assert.equal(tr('Count reference *', 'ms'), 'Rujukan kiraan *');
  assert.equal(tr('Update 12 prices', 'bn'), '12টি দাম হালনাগাদ করুন');
  assert.equal(tr('🧾 RsPOS (outlet till)', 'hi'), '🧾 RsPOS (दुकान का काउंटर)');
  assert.equal(tr('🛍️ WhatsApp orders — catalogue and cart', 'th'), '🛍️ คำสั่งซื้อทาง WhatsApp — แคตตาล็อกและตะกร้า');
  assert.equal(tr('Credit 14 days', 'ne'), 'उधारो 14 दिन');
  assert.equal(tr('. Use a separate number, not your main business WhatsApp.', 'ur'), '. الگ نمبر استعمال کریں، اپنا مرکزی کاروباری WhatsApp نہیں۔');
});
test('the picker lists languages that are not loaded yet (the ERP loads only the chosen one)', () => {
  const fresh = require('node:vm');
  const ctx = { console };
  fresh.runInNewContext(read('js/i18n.js').replace(/typeof module === 'object' && module\.exports/, 'false'), ctx);
  const plain = (x) => JSON.parse(JSON.stringify(x));
  const choices = (...a) => plain(ctx.I18N.choices(...a));
  assert.deepEqual(choices(['bn'], false, ['ms', 'bn', 'ur']).map((l) => l.code), ['en', 'bn']);
  assert.deepEqual(choices([], true, ['ms', 'bn']).map((l) => [l.code, l.checked]), [['en', true], ['ms', false], ['bn', false]]);
  assert.deepEqual(choices(['bn'], false).map((l) => l.code), ['en'], 'without the list of available ones: only what is loaded');
});

test('the ERP loads the engine always and a language only when chosen; it has a picker', () => {
  const portal = read('public/portal/index.html');
  const loader = portal.match(/<script>\(function\(\)\{var l='en';[^<]*<\/script>/);
  assert.ok(loader, 'loader in the ERP');
  assert.match(loader[0], /'\/vendor\/i18n\.js(?:\?v=\w+)?'/);
  assert.match(loader[0], /l!=='en'\)f\.push\('\/vendor\/i18n\/'\+l\+'\.js(?:\?v=\w+)?','\/vendor\/i18n\/erp-'\+l\+'\.js(?:\?v=\w+)?'\)/);
  assert.match(loader[0], /e\.async=false/, 'in order: the engine before the lists');
  assert.match(portal, /id="erpLang"[^>]*onchange="_erpLangPick\(this\.value\)"/, 'the choice is kept on the person\'s account');
  assert.match(portal, /I18N\.choices\(langs, admin, APP_LANGS\.map\(\(x\) => x\[0\]\)\)/, 'English, checked languages, and the rest for admins');
  assert.match(portal, /if \(!langs\.length && I18N\.lang === 'en'\) return;/, 'no picker until a language is turned on (Sairah unchanged)');
  assert.match(portal, /Review the ERP in a language:/, 'admins can review from Settings');
  const build = read('build.js');
  assert.match(build, /'js\/i18n\.js': 'vendor\/i18n\.js'/);
  assert.match(build, /vendor\/i18n\/erp-\$\{f\}/);
  // A list that arrives after the page started is applied
  assert.match(read('js/i18n.js'), /if \(started && code === lang && root\.document && root\.document\.body\) apply\(root\.document\.body\);/);
});

test('the language to open in: the person, then this browser, then the company', () => {
  const av = ['ms', 'bn'];
  assert.equal(I.startLang({ mine: 'bn', device: 'ms', company: 'ms', available: av }), 'bn');
  assert.equal(I.startLang({ mine: '', device: 'ms', company: 'bn', available: av }), 'ms');
  assert.equal(I.startLang({ device: 'en', company: 'bn', available: av }), 'en', 'English picked on this browser stays');
  assert.equal(I.startLang({ device: null, company: 'bn', available: av }), 'bn', 'new staff start in the company default');
  assert.equal(I.startLang({ mine: 'xx', device: null, company: '', available: av }), 'en', 'unknown: English');
  assert.equal(I.startLang({}), 'en', 'Sairah: nothing set, English');
  assert.deepEqual(['BD', 'np', 'TH', 'PK', 'MY', 'SG', 'IN', ''].map(I.forCountry), ['bn', 'ne', 'th', 'ur', 'en', 'en', 'en', 'en']);
});

test('the ERP keeps each person\'s choice and the company default', () => {
  const portal = read('public/portal/index.html');
  const rules = read('firestore.rules');
  assert.match(portal, /window\._erpLangPick = async function\(code\) \{[\s\S]{0,300}setDoc\(doc\(_db, C\('user_prefs'\), _user\.uid\), \{ lang: code/);
  assert.match(portal, /I18N\.startLang\(\{ mine, device, company: company \|\| window\.__PLAN_LANG \|\| '', available: APP_LANGS\.map/);
  assert.match(portal, /defaultLanguage: document\.getElementById\('setCoDefLang'\)\?\.value \|\| 'en'/);
  assert.match(rules, /match \/stsb_user_prefs\/\{uid\} \{\s+allow read: if isSignedIn\(\) && request\.auth\.uid == uid;\s+allow create, update: if isSignedIn\(\) && request\.auth\.uid == uid\s+&& request\.resource\.data\.keys\(\)\.hasOnly\(\['lang', 'updatedAt'\]\)/);
  const SP = require('../saas/plan.js');
  assert.equal(SP.subscriptionOf({ locale: { country: 'BD' } }).language, 'bn', 'set at sign-up by country');
  assert.equal(SP.subscriptionOf({ locale: { country: 'MY' } }).language, 'en');
  assert.equal(SP.subscriptionOf({ locale: { country: 'MY', language: 'ms' } }).language, 'ms', 'or as chosen');
});

test('invoices and receipts print in the customer\'s language', () => {
  const T = require('../js/invoice-template.js');
  const inv = { company: { name: 'X' }, number: 'INV-1', date: '2026-12-01', customer: { name: 'Kedai A' }, items: [{ name: 'Ikan', qty: 2, price: 5, unit: 'PCS' }], total: 10, paid: 0 };
  const en = T.renderSalesInvoice(inv);
  assert.match(en, /Customer Name:/); assert.match(en, />Sub Total</);
  const ms = T.renderSalesInvoice({ ...inv, lang: 'ms' });
  assert.match(ms, /Nama Pelanggan:/); assert.match(ms, />Jumlah Kecil</); assert.match(ms, /Invois Jualan/);
  const bn = T.renderThermalReceipt({ ...inv, lang: 'bn' }, 58);
  assert.match(bn, /ধন্যবাদ!/); assert.match(bn, /উপমোট/);
  assert.doesNotMatch(bn, /Thank you!/);
  assert.doesNotMatch(ms, /In Word:/, 'the amount in words is English only');
  assert.match(en, /In Word:/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /v\._printLang = await _printLang\(v\.outletId\);/);
  assert.match(portal, /lang: v\._printLang \|\| '',/);
  assert.match(read('firestore.rules'), /configId == 'customerLanguages' && \(isStsbFinance\(\)/);
});
