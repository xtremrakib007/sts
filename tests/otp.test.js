// Admin sign-in codes: the TOTP maths (RFC 6238 test values), recovery
// codes, wrong-code lockout, and how the apps and the rules use them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../functions/otp.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// RFC 6238 Appendix B: SHA1 secret "12345678901234567890", 8 digits.
const RFC = Buffer.from('12345678901234567890');
test('codes match the RFC 6238 test values', () => {
  const cases = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'],
    [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
  for (const [t, want] of cases) assert.equal(O.codeAt(RFC, Math.floor(t / 30), 8), want, String(t));
});

test('base32 round trip and a new secret', () => {
  assert.equal(O.base32Encode(RFC), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(O.base32Decode('GEZD GNBV-GY3TQOJQGEZDGNBVGY3TQOJQ'), RFC);
  const s = O.newSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.notEqual(s, O.newSecret());
  assert.throws(() => O.base32Decode('abc1'));
});

test('verify: the current code, one step either side, never twice', () => {
  const secret = O.base32Encode(RFC);
  const now = 1111111111 * 1000;
  const step = O.stepOf(now);
  const code = O.codeAt(secret, step);
  assert.equal(O.verify(secret, code, now), step);
  assert.equal(O.verify(secret, code.slice(0, 3) + ' ' + code.slice(3), now), step, 'spaces are fine');
  assert.equal(O.verify(secret, O.codeAt(secret, step - 1), now), step - 1, '30 s late');
  assert.equal(O.verify(secret, O.codeAt(secret, step + 1), now), step + 1, '30 s early');
  assert.equal(O.verify(secret, O.codeAt(secret, step - 2), now), -1, 'too old');
  assert.equal(O.verify(secret, code, now, step), -1, 'already used');
  assert.equal(O.verify(secret, '12345', now), -1);
  assert.equal(O.verify(secret, 'abcdef', now), -1);
});

test('otpauth link for the QR code', () => {
  const u = O.otpauthUri('ABC', 'boss@shop.my', 'STSB');
  assert.equal(u, 'otpauth://totp/STSB:boss%40shop.my?secret=ABC&issuer=STSB&algorithm=SHA1&digits=6&period=30');
});

test('recovery codes: shown once, kept as hashes, each works once', () => {
  const r = O.newRecoveryCodes();
  assert.equal(r.codes.length, 8);
  assert.ok(r.codes.every((c) => /^[A-Z2-7]{4}-[A-Z2-7]{4}$/.test(c)));
  assert.ok(r.hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
  assert.ok(!r.hashes.some((h) => r.codes.includes(h)));
  assert.equal(O.matchRecovery(r.codes[3], r.salt, r.hashes), 3);
  assert.equal(O.matchRecovery(r.codes[3].toLowerCase().replace('-', ' '), r.salt, r.hashes), 3, 'any case or spacing');
  assert.equal(O.matchRecovery('AAAA-AAAA', r.salt, r.hashes), -1);
  assert.equal(O.matchRecovery(r.codes[0], 'other-salt', r.hashes), -1);
});

test('five wrong codes lock it for 15 minutes', () => {
  let rec = {};
  const t = 1e12;
  for (let i = 1; i < O.MAX_FAILS; i++) { rec = O.afterFail(rec, t); assert.equal(rec.fails, i); assert.equal(O.lockedUntil(rec, t), 0); }
  rec = O.afterFail(rec, t);
  assert.equal(O.lockedUntil(rec, t), t + O.LOCK_MS);
  assert.equal(O.lockedUntil(rec, t + O.LOCK_MS + 1), 0, 'open again later');
  assert.equal(O.afterFail(rec, t + O.LOCK_MS + 1).fails, 1, 'counting starts again');
});

test('who needs a code, and when a session counts as confirmed', () => {
  assert.equal(O.needsOtp('admin'), true);
  assert.equal(O.needsOtp('super_admin'), true);
  for (const r of ['sub_admin', 'sales_rep', 'finance', '']) assert.equal(O.needsOtp(r), false, r);
  assert.equal(O.sessionVerified({ auth_time: 100, otpAt: 100 }), true);
  assert.equal(O.sessionVerified({ auth_time: 200, otpAt: 100 }), false, 'a new sign-in needs a new code');
  assert.equal(O.sessionVerified({ auth_time: 100 }), false);
  const A = require('../js/admin-otp.js');
  assert.equal(A.needs('admin'), true);
  assert.equal(A.needs('Super_Admin'), true);
  assert.equal(A.needs('sub_admin'), false);
});

test('wiring: server, rules, Sales App, ERP portal, owner reset', () => {
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.adminOtp = functions\.https\.onRequest/);
  assert.match(fn, /verifyIdToken\(m\[1\], true\)/, 'revoked tokens refused');
  assert.match(fn, /await _otpMark\(uid, tok\.auth_time\);/);
  const rules = read('firestore.rules');
  assert.match(rules, /request\.auth\.token\.get\('otpAt', -1\) == request\.auth\.token\.auth_time/);
  assert.match(rules, /function _isAdmin\(u\)\s+\{ return \(u\.get\('role',''\) == 'admin' \|\| u\.get\('role',''\) == 'super_admin'\) && _otpOk\(\); \}/);
  assert.match(rules, /function _isOwner\(u\)[^\n]*&& _otpOk\(\); \}/);
  assert.match(rules, /function _isAdminOrSub\(u\)\s+\{ return u\.get\('role',''\) == 'sub_admin' \|\| _isAdmin\(u\); \}/);
  assert.doesNotMatch(rules, /match \/otpSecrets/, 'secrets fall to the closed default');
  const st = read('storage.rules');
  assert.match(st, /function otpOk\(\)/);
  assert.doesNotMatch(st, /in \['admin', 'sub_admin', 'super_admin'\]/, 'no admin check without the code');
  const boot = read('js/boot.js');
  assert.ok(boot.indexOf('AdminOtp.gate(') > 0 && boot.indexOf('AdminOtp.gate(') < boot.indexOf("if (CU.role === 'super_admin')"), 'before the app loads');
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/admin-otp\.js(?:\?v=\w+)?"><\/script>/);
  assert.equal((portal.match(/if \(!\(await _adminOtpGate\(user, r\.profile\)\)\) return;/g) || []).length, 2, 'both sign-in paths');
  const b = read('build.js');
  assert.match(b, /'js\/admin-otp\.js': 'vendor\/admin-otp\.js'/);
  assert.ok(read('index.html').indexOf('js/admin-otp.js') < read('index.html').indexOf('js/boot.js'));
  assert.match(read('js/users.js'), /resetAdminOtp\(/);
  assert.match(read('index.html'), /connect-src [^;]*https:\/\/\*\.cloudfunctions\.net/, 'the Sales App may call the code check');
});

test('an admin resets their own codes, then is signed out', async () => {
  const A = require('../js/admin-otp.js');
  const calls = [];
  const realFetch = global.fetch;
  global.fetch = async (url, opt) => { calls.push({ url, body: JSON.parse(opt.body) }); return { ok: true, json: async () => ({ ok: true }) }; };
  try {
    const user = { getIdToken: async () => 'tok' };
    let out = 0;
    // says no: nothing happens
    assert.equal(await A.resetSelf({ user, projectId: 'p', signOut: () => { out++; }, confirmFn: () => false, alertFn: () => {} }), false);
    assert.equal(calls.length, 0);
    // says yes: reset of their own account (no uid), then signed out
    assert.equal(await A.resetSelf({ user, projectId: 'p', signOut: () => { out++; }, confirmFn: () => true, alertFn: () => {} }), true);
    assert.deepEqual(calls[0].body, { action: 'reset' });
    assert.match(calls[0].url, /p\.cloudfunctions\.net\/adminOtp$/);
    assert.equal(out, 1);
  } finally { global.fetch = realFetch; }
  // the menu items: Sales App (shown after the code check) and ERP portal
  assert.match(read('index.html'), /id="myOtpNav" style="display:none" onclick="resetMyOtp\(\)/);
  assert.match(read('js/boot.js'), /if \(!ok\) return;\s+const otpNav = document\.getElementById\('myOtpNav'\)/);
  assert.match(read('js/users.js'), /async function resetMyOtp\(\)\{[\s\S]{0,200}AdminOtp\.resetSelf\(/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /id="sbOtpReset" style="display:none" onclick="_resetMyOtp\(\)"/);
  assert.match(portal, /window\._resetMyOtp = async[\s\S]{0,200}AdminOtp\.resetSelf\(/);
  // the server lets a confirmed admin reset their own account
  assert.match(read('functions/index.js'), /else if \(enrolled && !OTP\.sessionVerified\(tok\)\)/);
});

test('sign-in codes are optional, per company (config/subscription.adminOtp)', async () => {
  const A = require('../js/admin-otp.js');
  assert.equal(await A.isOn(async () => null), false, 'no plan (Sairah): off');
  assert.equal(await A.isOn(async () => ({ status: 'active' })), false, 'off by default');
  assert.equal(await A.isOn(async () => ({ adminOtp: true })), true);
  assert.equal(await A.isOn(async () => { throw new Error('offline'); }), null, 'unknown: the server decides');
  const boot = read('js/boot.js');
  assert.ok(boot.indexOf('AdminOtp.isOn(') > 0 && boot.indexOf('AdminOtp.isOn(') < boot.indexOf('AdminOtp.gate('), 'checked before asking');
  assert.match(read('public/portal/index.html'), /AdminOtp\.isOn\([\s\S]{0,200}if \(on === false\) return true;/);
  assert.match(read('functions/index.js'), /required: who\.needs && await _otpOn\(\)/);
  assert.match(read('firestore.rules'), /function _otpRequired\(\)/);
  assert.match(read('storage.rules'), /config\/subscription\)\.data\.get\('adminOtp', false\) == true/);
});
