// Every text the ERP shows must have a Malay and a Bangla translation.
// The texts are read from the page source: words between tags, placeholders,
// titles, and the first text of showToast / confirm / alert / prompt.
// tests/i18n-erp-untranslated.json lists the older long texts not yet done:
// that list may only shrink. New text without a translation fails here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ROOT = path.join(__dirname, '..');
const I = require('../js/i18n.js');
for (const c of ['ms', 'bn']) { require(`../js/i18n/${c}.js`); require(`../js/i18n/erp/${c}.js`); }
const OPEN = require('./i18n-erp-untranslated.json');

function screenTexts(src) {
  const out = new Set();
  const add = (t) => {
    t = t.replace(/\s+/g, ' ').trim();
    if (!t || !/[A-Za-z]{2}/.test(t)) return;
    if (/^[\w.$-]+$/.test(t) && !/^[A-Z][a-z]/.test(t)) return;
    if (/^(var|const|let|function|return|if|else|https?:|\/|#|\.|data:|rgba?\(|[a-z]+\(|[a-z]+[A-Z]\w*$)/.test(t)) return;
    if (/[{};=]|=>|\(\)|\|\||&&/.test(t)) return;
    if (/^[a-z0-9_-]+$/.test(t)) return;
    if (/^(px|em|pt|var|solid|none|flex|auto|bold|center|left|right|block|inline|hidden|nowrap|pointer)\b/.test(t)) return;
    out.add(t);
  };
  for (const m of src.matchAll(/>([^<>`]+)</g)) {
    for (const part of m[1].split(/\$\{[^}]*\}/)) add(part.replace(/&amp;/g, '&').replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·'));
  }
  for (const m of src.matchAll(/\b(?:placeholder|title|aria-label)="([^"$]+)"/g)) add(m[1].replace(/&amp;/g, '&'));
  for (const m of src.matchAll(/\b(?:showToast|confirm|alert|prompt)\(\s*(['`])((?:\\.|(?!\1).)*)\1/g)) {
    for (const part of m[2].split(/\$\{[^}]*\}/)) add(part.replace(/\\'/g, "'").replace(/\\n/g, ' '));
  }
  return [...out];
}

const texts = screenTexts(fs.readFileSync(path.join(ROOT, 'public/portal/index.html'), 'utf8'));
const missing = (code) => texts.filter((t) => I.translate(t, code) == null);

test('the ERP texts are found in the page', () => {
  assert.ok(texts.length > 2000, `${texts.length} texts`);
  assert.ok(texts.includes('Supplier Bills & Payments'));
});

for (const code of ['ms', 'bn']) {
  test(`every new ERP text has a ${code === 'ms' ? 'Malay' : 'Bangla'} translation`, () => {
    const open = new Set(OPEN);
    const fresh = missing(code).filter((t) => !open.has(t));
    assert.deepEqual(fresh, [], `add these to js/i18n/erp/${code}.js (and the other language lists)`);
  });
}

test('the list of older texts still to translate only shrinks', () => {
  assert.ok(OPEN.length <= 576, 'no new entries in the list');
  const still = new Set([...missing('ms'), ...missing('bn')]);
  const done = OPEN.filter((t) => !still.has(t));
  assert.deepEqual(done, [], 'translated or gone now: take these out of tests/i18n-erp-untranslated.json');
});

test('the menu and common buttons read in Malay and Bangla', () => {
  assert.equal(I.translate('🧾 Supplier Bills & Payments', 'ms'), '🧾 Bil & Bayaran Pembekal');
  assert.equal(I.translate('Save changes', 'bn'), 'পরিবর্তন সংরক্ষণ করুন');
  assert.equal(I.translate('💱 Exchange rates', 'ms'), '💱 Kadar pertukaran');
  assert.equal(I.translate('Not scheduled', 'ms'), 'Belum dijadualkan');
  assert.equal(I.translate('not scheduled', 'ms'), 'belum dijadualkan');
});
