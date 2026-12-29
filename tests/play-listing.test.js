// The Play Store listing kit (saas/store-apps/listing): texts in every app language,
// within the Play Console's limits. make.js turns them into the upload folders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../saas/store-apps/listing/make.js');

const APP_LANGS = { en: 'en-US', ms: 'ms-MY', hi: 'hi-IN', bn: 'bn-BD', ur: 'ur', ne: 'ne-NP', ar: 'ar', th: 'th' };

test('a listing in every app language, under the Play Console\'s language codes', () => {
  assert.deepEqual(L.locales(), Object.values(APP_LANGS).sort());
  // the same languages as the apps (js/i18n.js)
  const i18n = fs.readFileSync(path.join(__dirname, '..', 'js', 'i18n.js'), 'utf8');
  for (const code of Object.keys(APP_LANGS)) assert.match(i18n, new RegExp(`\\b${code}: \\{`), code);
});

test('every app, within the limits, with a caption for each screenshot', () => {
  assert.deepEqual(Object.keys(L.SHOTS), ['sales', 'erp', 'pos', 'shop']);
  for (const loc of L.locales()) {
    const t = L.texts(loc);
    assert.deepEqual(L.check(loc, t), [], loc);
    for (const app of Object.keys(L.SHOTS)) {
      const a = t[app];
      assert.equal(a.title, { sales: 'RsSmart Sales', erp: 'RsSmart ERP', pos: 'RsSmart POS', shop: 'RsSmart Shop' }[app]);
      assert.match(a.full, /support@rssmart\.org/, `${loc} ${app}: help address`);
      assert.match(a.full, /RS SMART SOLUTIONS/, `${loc} ${app}: who makes it`);
      // Play rules: no prices, rankings or "best/#1" claims in the listing
      assert.doesNotMatch(a.short + a.full, /\b(RM|USD)\s?\d|#1|best|free download/i, `${loc} ${app}`);
    }
    // Sales and ERP: sign in with the email, no company ID (js/staff-invite.js says the same)
    assert.match(t.sales.full + t.erp.full, /rssmart\.org/);
  }
  const en = L.texts('en-US');
  assert.match(en.sales.full, /signs in with the email/);
  assert.match(en.erp.full, /Sign in with the email/);
});

test('a check that catches a description over the limit', () => {
  const t = L.texts('en-US');
  const bad = JSON.parse(JSON.stringify(t));
  bad.sales.short = 'x'.repeat(81);
  bad.pos.shots.pop();
  assert.deepEqual(L.check('en-US', bad), ['en-US sales: short description over 80 (81)', 'en-US pos: needs 3 captions']);
});
