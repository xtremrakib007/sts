const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../functions/shop-sso.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('who is logged in to the shop: active sales reps, sub-admins and admins', () => {
  assert.equal(S.canUseShopSso({ role: 'sales_rep', status: 'active' }), true);
  assert.equal(S.canUseShopSso({ role: 'sub_admin' }), true);
  assert.equal(S.canUseShopSso({ role: 'admin', isOwner: true }), true);
  assert.equal(S.canUseShopSso({ role: 'delivery_man', status: 'active' }), false);
  assert.equal(S.canUseShopSso({ role: 'storeman' }), false);
  assert.equal(S.canUseShopSso({ role: 'sales_rep', status: 'disabled' }), false);
  assert.equal(S.canUseShopSso(null), false);
});

test('tickets: random 64-hex, 2-minute life; only the Sales App may ask', () => {
  const a = S.newTicket(), b = S.newTicket();
  assert.ok(S.isTicket(a) && a !== b);
  const d = S.ticketDoc('u1', { name: 'Rubel', email: 'r@x', role: 'sales_rep' }, 1000);
  assert.deepEqual(d, { stsbUid: 'u1', name: 'Rubel', email: 'r@x', stsbRole: 'sales_rep', expiresAtMs: 121000, createdAtMs: 1000 });
  for (const o of ['https://localhost', 'https://stfm-sales.web.app', 'https://sales.stfreshmart.my', 'https://stfreshmart.my']) assert.ok(S.allowedOrigin(o), o);
  for (const o of ['https://evil.com', 'https://stfreshmart.my.evil.com', 'http://localhost', '']) assert.ok(!S.allowedOrigin(o), o);
});

test('endpoint: verified ID token, role check, ticket written to the shop; app sends it in the URL fragment', () => {
  const idx = read('functions/index.js'), fn = idx.slice(idx.indexOf('exports.shopSso'));
  assert.match(fn, /admin\.auth\(\)\.verifyIdToken\(m\[1\], true\)/);
  assert.match(fn, /if \(!sso\.canUseShopSso\(u\)\)/);
  assert.match(fn, /_shopDb\(cfg\.projectId\)\.doc\(`ssoTickets\/\$\{ticket\}`\)\.set\(sso\.ticketDoc/);
  assert.ok(JSON.parse(read('firebase.json')).hosting.rewrites.some((r) => r.source === '/api/shop-sso' && r.function === 'shopSso'));
  const ui = read('js/ui.js');
  assert.match(ui, /f\.src=t\?url\+'#sso='\+t:url/, 'fragment: never sent to a server');
  assert.match(ui, /const _CATALOGUE_SSO_ROLES=\['sales_rep','sub_admin','admin','super_admin'\];/);
});
