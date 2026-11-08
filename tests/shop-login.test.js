const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const L = require('../functions/shop-login.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('codes: 6 digits, stored only as a salted hash the shop can check', () => {
  for (let i = 0; i < 50; i++) assert.match(L.newCode(), /^\d{6}$/);
  const d = L.codeDoc({ digits: '60123456789', code: '042517', salt: 'abc', now: 1000, sent: [] });
  assert.equal(d.hash, crypto.createHash('sha256').update('abc:60123456789:042517').digest('hex'), 'same formula as the shop\'s verifyLoginCode');
  assert.ok(!JSON.stringify(d).includes('042517'), 'the code itself is not stored');
  assert.deepEqual([d.expiresAtMs, d.attempts, d.sentAtMs], [1000 + 600000, 0, [1000]]);
  // The shop's verifyLoginCode (repo stfreshmart) uses this exact formula: sha256(`${salt}:${digits}:${code}`).
});

test('limits: one code a minute, five a day per number', () => {
  const H = 3600e3;
  assert.equal(L.canSend(null, 0).ok, true);
  assert.equal(L.canSend({ sentAtMs: [100000] }, 130000).reason, 'wait');
  assert.equal(L.canSend({ sentAtMs: [100000] }, 170000).ok, true);
  const five = [1, 2, 3, 4, 5].map((i) => i * H);
  assert.equal(L.canSend({ sentAtMs: five }, 6 * H).reason, 'daily_limit');
  const later = L.canSend({ sentAtMs: five }, 26 * H);
  assert.equal(later.ok, true, 'a day later');
  assert.deepEqual(later.sent, [3 * H, 4 * H, 5 * H], 'older sends are dropped');
});

test('the WhatsApp message and queue entry', () => {
  const m = L.outboxDoc('60123456789', '042517', '2026-11-08T01:00:00Z');
  assert.equal(m.event, 'login_code');
  assert.equal(m.to, '60123456789');
  assert.match(m.text, /login code is 042517/);
  assert.match(m.text, /never ask you for it/);
  assert.equal(m.status, 'pending');
  assert.ok(L.randomPassword().length >= 30);
});

test('wiring: endpoint, no shared password, accounts moved off ST1234, sender sends codes first', async () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.shopLoginCode = functions\.https\.onRequest/);
  assert.match(idx, /password: shopLogin\.randomPassword\(\), displayName/);
  assert.doesNotMatch(read('functions/shop-sync.js'), /ST1234|DEFAULT_PASSWORD =/);
  assert.match(idx, /async function _removeSharedPasswords\(cfg\)/);
  assert.match(idx, /if \(cfg\.registerCustomers\) await _registerAllShopCustomers\(cfg\);\s*await _removeSharedPasswords\(cfg\);/);
  assert.match(idx, /if \(!u\.exists \|\| u\.data\(\)\.role !== 'customer' \|\| u\.data\(\)\.active !== true\) \{ res\.json\(generic\); return; \}/, 'same answer for unknown numbers');
  assert.match(read('firebase.json'), /"source": "\/api\/shop-login-code",\s*"function": "shopLoginCode"/);
  const lib = await import('../wa-sender/lib.js');
  assert.equal(lib.isUrgent({ event: 'login_code' }), true);
  assert.equal(lib.isUrgent({ event: 'confirmed' }), false);
  assert.equal(lib.maxAgeHoursFor({ event: 'login_code' }, 24) * 60, 10, 'a code expires in 10 minutes');
  assert.equal(lib.maxAgeHoursFor({ event: 'delivered' }, 24), 24);
  assert.match(read('wa-sender/index.js'), /tests = entries\.filter\(\(\[, x\]\) => isUrgent\(x\)\)/);
});
