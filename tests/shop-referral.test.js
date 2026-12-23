// A business that signed up on the online shop with a customer's referral
// link: the ERP's copy of the sign-up says who referred it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const shx = require('../functions/shop-extras.js');

test('the sign-up copy carries who referred it, and nothing when no one did', () => {
  const s = { company: 'Kedai Baru', phone: '60123456789', referredByName: 'Restoran Ali' };
  assert.equal(shx.signupCopy(s, 'm60123456789', '2026-12-23T00:00:00Z').referredByName, 'Restoran Ali');
  assert.equal('referredByName' in shx.signupCopy({ company: 'X' }, 'm1', 'now'), false);
  assert.equal(shx.signupCopy({ referredByName: 'y'.repeat(300) }, 'm1', 'now').referredByName.length, 120);
});

test('Outlets → shop sign-ups shows it', () => {
  const src = fs.readFileSync(path.join(__dirname, '../js/outlets.js'), 'utf8');
  assert.match(src, /x\.referredByName\?`<div class="apv-sub">🤝 Referred by: <span translate="no">\$\{esc\(x\.referredByName\)\}<\/span><\/div>`:''/);
});
