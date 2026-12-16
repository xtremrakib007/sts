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

test('every language has an ERP list, with exactly the same entries, all filled in', () => {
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
    assert.deepEqual(list.map(([k]) => k), base, `${code}: same entries, same order as the Malay ERP list`);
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
  assert.match(portal, /id="erpLang"[^>]*onchange="window\.I18N&&I18N\.set\(this\.value\)"/);
  assert.match(portal, /I18N\.choices\(langs, admin, APP_LANGS\.map\(\(x\) => x\[0\]\)\)/, 'English, checked languages, and the rest for admins');
  assert.match(portal, /if \(!langs\.length && I18N\.lang === 'en'\) return;/, 'no picker until a language is turned on (Sairah unchanged)');
  assert.match(portal, /Review the ERP in a language:/, 'admins can review from Settings');
  const build = read('build.js');
  assert.match(build, /'js\/i18n\.js': 'vendor\/i18n\.js'/);
  assert.match(build, /vendor\/i18n\/erp-\$\{f\}/);
  // A list that arrives after the page started is applied
  assert.match(read('js/i18n.js'), /if \(started && code === lang && root\.document && root\.document\.body\) apply\(root\.document\.body\);/);
});
