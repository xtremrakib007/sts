// Security hardening: the company's policy (js/security.js = functions/security.js),
// sign-in records, idle sign-out, office addresses, App Check, headers, data region.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../js/security.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('addresses: IPv4 and IPv6, single or a range', () => {
  assert.ok(S.inRange('203.0.113.9', '203.0.113.0/24'));
  assert.ok(!S.inRange('203.0.114.9', '203.0.113.0/24'));
  assert.ok(S.inRange('198.51.100.7', '198.51.100.7'));
  assert.ok(!S.inRange('198.51.100.8', '198.51.100.7'));
  assert.ok(S.inRange('10.1.2.3', '10.0.0.0/8'));
  assert.ok(S.inRange('::ffff:10.1.2.3', '10.0.0.0/8'), 'IPv4 written as IPv6');
  assert.ok(S.inRange('2001:db8:abcd::1', '2001:db8::/32'));
  assert.ok(!S.inRange('2001:db9::1', '2001:db8::/32'));
  assert.ok(!S.inRange('10.0.0.1', '2001:db8::/32'), 'v4 never inside a v6 range');
  assert.ok(S.inRange('1.2.3.4', '0.0.0.0/0'));
  for (const bad of ['1.2.3.4/33', '256.1.1.1', '1.2.3', 'abc', '1.2.3.4/', '1.2.3.4/8/1', '2001:db8::1::2', '']) assert.equal(S.cidr(bad), null, bad);
  assert.equal(S.ipAllowed({ ipAllow: [] }, '9.9.9.9'), true, 'no list: anywhere');
  assert.equal(S.ipAllowed({ ipAllow: ['203.0.113.0/24'] }, '9.9.9.9'), false);
  assert.equal(S.ipAllowed({ ipAllow: ['203.0.113.0/24'] }, ''), false, 'no address: refused');
});

test('the policy: defaults, the owner\'s form checked, lock-out warning', () => {
  assert.deepEqual(S.of(null), { idleMinutes: 0, adminOtp: false, minPasswordLength: 8, ipAllow: [] }, 'no policy: nothing changes');
  assert.deepEqual(S.of({ idleMinutes: 7, minPasswordLength: 3, adminOtp: 'yes', ipAllow: ['x', '1.2.3.4'] }), { idleMinutes: 0, adminOtp: false, minPasswordLength: 8, ipAllow: ['1.2.3.4'] });
  assert.deepEqual(S.check({ idleMinutes: '30', minPasswordLength: '12', adminOtp: 'on', ipAllow: '203.0.113.0/24\n203.0.113.0/24, 198.51.100.7' }),
    { idleMinutes: 30, adminOtp: true, minPasswordLength: 12, ipAllow: ['203.0.113.0/24', '198.51.100.7'] });
  assert.throws(() => S.check({ idleMinutes: 7, minPasswordLength: 10 }), /Sign out after/);
  assert.throws(() => S.check({ idleMinutes: 0, minPasswordLength: 6 }), /8 to 64/);
  assert.throws(() => S.check({ idleMinutes: 0, minPasswordLength: 10, ipAllow: 'office' }), /Not an address/);
  assert.throws(() => S.check({ idleMinutes: 0, minPasswordLength: 10, ipAllow: Array.from({ length: 51 }, (_, i) => `10.0.0.${i}`) }), /At most 50/);
  assert.equal(S.lockoutWarning([], '1.2.3.4'), '');
  assert.equal(S.lockoutWarning(['1.2.3.0/24'], '1.2.3.4'), '');
  assert.match(S.lockoutWarning(['5.5.5.5'], '1.2.3.4'), /lock you out/);
  assert.match(S.lockoutWarning(['5.5.5.5'], ''), /could not be checked/);
});

test('passwords, sign-in codes, masked emails, devices, many failures', () => {
  assert.equal(S.passwordProblem(null, 'abcdefgh'), '');
  assert.match(S.passwordProblem({ minPasswordLength: 12 }, 'abcdefgh'), /At least 12/);
  assert.match(S.passwordProblem(null, 'aaaaaaaaaa'), /repeated/);
  assert.match(S.passwordProblem(null, '12345678901'), /guess/);
  assert.equal(S.otpRequired(null, null), false);
  assert.equal(S.otpRequired({ adminOtp: true }, null), true, 'the plan');
  assert.equal(S.otpRequired(null, { adminOtp: true }), true, 'the company\'s own policy');
  assert.equal(S.maskEmail('Boss@Kedai.my'), 'b***@kedai.my');
  assert.equal(S.maskEmail('x'), 'x***');
  assert.equal(S.device('Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit Chrome/120 Safari/537'), 'Chrome on Windows');
  assert.equal(S.device('Mozilla/5.0 (Linux; Android 14; wv) AppleWebKit Version/4.0 Chrome/120 Mobile Safari'), 'Chrome on Android');
  const now = Date.parse('2026-12-21T10:00:00Z');
  const fails = [...Array(12)].map((_, i) => ({ at: now - i * 60e3, ip: '9.9.9.9', email: 'a***@x.my' })).concat([{ at: now - 7200e3, ip: '1.1.1.1', email: 'b***@x.my' }]);
  assert.deepEqual(S.suspicious(fails, now), { ips: [{ key: '9.9.9.9', n: 12 }], emails: [{ key: 'a***@x.my', n: 12 }] });
  assert.deepEqual(S.suspicious(fails.slice(0, 3), now), { ips: [], emails: [] });
});

test('idle sign-out: a warning a minute before, then out; use resets it; another tab counts', () => {
  const handlers = {};
  let t = 0, timerFn = null;
  const store = {};
  const win = {
    addEventListener: (e, f) => { (handlers[e] = handlers[e] || []).push(f); },
    removeEventListener: (e, f) => { handlers[e] = (handlers[e] || []).filter((x) => x !== f); },
    setInterval: (f) => { timerFn = f; return 1; }, clearInterval: () => { timerFn = null; },
    localStorage: { setItem: (k, v) => { store[k] = v; } },
  };
  const log = [];
  const stop = S.idleWatch({ minutes: 5, win, now: () => t, onWarn: () => log.push('warn@' + t / 60e3), onIdle: () => log.push('out@' + t / 60e3) });
  t = 3 * 60e3; timerFn();
  handlers.keydown[0](); // used at minute 3
  t = 7 * 60e3; timerFn();
  assert.deepEqual(log, ['warn@7']);
  handlers.storage[0]({ key: 'stsb_last_use', newValue: String(7.5 * 60e3) }); // another tab in use
  t = 9 * 60e3; timerFn();
  assert.deepEqual(log, ['warn@7'], 'not out: the other tab was used');
  t = 12.5 * 60e3; timerFn();
  assert.deepEqual(log, ['warn@7', 'out@12.5']);
  assert.equal(timerFn, null, 'stopped after signing out');
  assert.ok(store.stsb_last_use, 'shares its last use with other tabs');
  assert.equal(typeof stop, 'function');
  assert.equal(S.idleWatch({ minutes: 0, win, onIdle: () => {} }).length, 0, 'never: nothing watched');
});

test('the copies agree: functions, vendor, the rules\' choices', () => {
  assert.equal(read('functions/security.js'), read('js/security.js'));
  const build = read('build.js');
  assert.match(build, /'js\/security\.js': 'vendor\/security\.js'/);
  assert.match(build, /\|plan\|security\|i18n\|/);
  const rules = read('firestore.rules');
  const m = /d\.idleMinutes in \[([^\]]+)\]/.exec(rules);
  assert.deepEqual(m[1].split(',').map(Number), S.IDLE_CHOICES, 'the rules allow the same choices');
  assert.match(rules, /d\.ipAllow is list && d\.ipAllow\.size\(\) <= 50/);
  assert.equal(S.MAX_IPS, 50);
});

test('rules: the owner sets the policy; sign-in records are server-only; codes by plan or policy', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /get\(\/databases\/\$\(database\)\/documents\/config\/security\)\.data\.get\('adminOtp', false\) == true/);
  assert.match(rules, /allow write: if isSignedIn\(\) && _isOwner\(ud\(\)\) && !\(docId in \['subscription', 'security'\]\);/);
  assert.match(rules, /docId == 'security' && \(_isOwner\(ud\(\)\) \|\| isStsbERPAdmin\(\)\) && _secPolicyOk\(request\.resource\.data\)/);
  for (const col of ['signins', 'signinFails', 'securityStatus']) assert.match(rules, new RegExp(`match /${col}/\\{id\\} \\{\\n      allow read: if isSignedIn\\(\\) && \\(_isAdmin\\(ud\\(\\)\\) \\|\\| isStsbERPAdmin\\(\\)\\);\\n      allow write: if false;`), col);
});

test('server: sign-ins with the address, failures rate-limited, password policy, clean-up', () => {
  const fx = read('functions/index.js');
  assert.match(fx, /exports\.securityApi = functions\.https\.onRequest/);
  assert.match(fx, /if \(n > 30\) \{ res\.status\(429\)/);
  assert.match(fx, /email: SEC\.maskEmail\(email\)/, 'failed attempts keep no full email');
  assert.match(fx, /verifyIdToken\(m\[1\], true\)/);
  assert.match(fx, /const allowed = app !== 'erp' \|\| SEC\.ipAllowed\(policy, ip\);/);
  assert.match(fx, /db\(\)\.doc\(`signins\/\$\{tok\.uid\}_\$\{tok\.auth_time\}_\$\{app\}`\)/, 'one record per sign-in');
  assert.match(fx, /exports\.securityPolicyApply = functions\.firestore\.document\('config\/security'\)/);
  assert.match(fx, /passwordPolicyConfig: \{ enforcementState: 'ENFORCE'/);
  assert.match(fx, /exports\.securityLogCleanup = functions\.pubsub\.schedule/);
  assert.match(fx, /\['signins', 180\], \['signinFails', 90\]/);
  assert.match(fx, /require\('\.\/security'\)\.otpRequired\(/, 'sign-in codes: plan or policy');
});

test('the apps: idle sign-out, sign-in record, failed attempts, password length, ERP office check', () => {
  const boot = read('js/boot.js');
  assert.match(boot, /_secStart\(\);/);
  assert.match(boot, /window\.Capacitor\?\.isNativePlatform\?\.\(\) \|\| window\.__secIdleStop\) return;/, 'not in the Android app');
  assert.match(boot, /Security\.otpRequired\(sub, pol\)/);
  const auth = read('js/auth.js');
  assert.match(auth, /_secReportFail\(e\)/);
  assert.match(auth, /Security\.passwordProblem\(window\.__SEC_POLICY,newPwd\)/);
  assert.match(read('js/users.js'), /Security\.passwordProblem\(window\.__SEC_POLICY,pwd\)/);
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/security\.js(?:\?v=\w+)?"><\/script>/);
  assert.equal((p.match(/if \(!\(await _secGate\(user\)\)\) return;/g) || []).length, 2, 'both sign-in paths');
  assert.match(p, /if \(P && P\.ipAllow\.length && !\(r && r\.allowed === true\)\)/, 'cannot ask the server: closed');
  assert.match(p, /_secReportFail\(email, ex\.code\);/);
  assert.match(p, /window\.securityPage = async function\(\)/);
  assert.match(p, /data-page="security"/);
  assert.match(p, /security: \(\) => window\.securityPage\(\),/);
  assert.match(read('js/roles.js'), /'accessReview', 'security',/);
  assert.match(read('js/plan.js'), /'accessReview', 'security',/, 'every package has the Security page');
});

test('App Check: from the build\'s site key, never in the Android app', () => {
  assert.match(read('appcheck-config.js'), /window\.STSB_APPCHECK_KEY = window\.STSB_APPCHECK_KEY \|\| '';/);
  const html = read('index.html');
  assert.match(html, /<script src="appcheck-config\.js"><\/script>/);
  assert.match(html, /initializeAppCheck\(app, \{ provider: new ReCaptchaEnterpriseProvider\(window\.STSB_APPCHECK_KEY\)/);
  assert.match(html, /window\.STSB_APPCHECK_KEY && !window\.Capacitor\?\.isNativePlatform\?\.\(\)/);
  assert.match(html, /https:\/\/www\.google\.com\/recaptcha\//, 'the page allows reCAPTCHA');
  const p = read('public/portal/index.html');
  assert.match(p, /<script src="\/appcheck-config\.js"><\/script>/);
  assert.equal((p.match(/_withAppCheck\(initializeApp\(SHARED_CONFIG/g) || []).length, 2);
  const build = read('build.js');
  assert.match(build, /'appcheck-config\.js',/);
  assert.match(build, /process\.env\.APPCHECK_SITE_KEY/);
  assert.match(read('.github/workflows/firebase-hosting-merge.yml'), /APPCHECK_SITE_KEY: \$\{\{ vars\.APPCHECK_SITE_KEY \}\}/);
  assert.match(read('saas/deploy.js'), /APPCHECK_SITE_KEY: acKey/);
});

test('headers: HTTPS only, no sniffing, no framing of the apps by other sites', () => {
  const fb = JSON.parse(read('firebase.json'));
  const h = Array.isArray(fb.hosting) ? fb.hosting[0] : fb.hosting;
  const all = h.headers.find((x) => x.source === '**');
  const keys = Object.fromEntries(all.headers.map((x) => [x.key, x.value]));
  assert.equal(keys['Strict-Transport-Security'], 'max-age=31536000');
  assert.equal(keys['X-Content-Type-Options'], 'nosniff');
  assert.equal(keys['Referrer-Policy'], 'strict-origin-when-cross-origin');
  assert.match(keys['Permissions-Policy'], /camera=\(self\), geolocation=\(self\)/, 'photos and locations still work');
  const pages = h.headers.find((x) => x.regex);
  const re = new RegExp(pages.regex);
  for (const u of ['/', '/index.html', '/portal', '/portal/', '/portal/x']) assert.ok(re.test(u), u);
  assert.ok(!re.test('/customer') && !re.test('/js/app.min.js'), 'the customer portal (framed by the shop) is left alone');
  const pk = Object.fromEntries(pages.headers.map((x) => [x.key, x.value]));
  assert.equal(pk['X-Frame-Options'], 'SAMEORIGIN');
  assert.match(pk['Content-Security-Policy'], /frame-ancestors 'self'; object-src 'none'; base-uri 'self'/);
  const plat = read('.github/workflows/saas-platform.yml');
  assert.match(plat, /Strict-Transport-Security/);
  assert.match(plat, /X-Frame-Options", value: "DENY"/);
});

test('data region: chosen at sign-up, nearest by country, fixed once the project is made', () => {
  const P = require('../saas/provision.js');
  const B = require('../saas/billing/billing.js');
  assert.deepEqual(P.REGIONS, B.DATA_REGIONS, 'the sign-up and the set-up offer the same regions');
  assert.equal(P.regionFor('MY'), 'asia-southeast1');
  assert.equal(P.regionFor('DE'), 'europe-west1');
  assert.equal(P.regionFor('GB'), 'europe-west2');
  assert.equal(P.regionFor('IN'), 'asia-south1');
  assert.equal(P.regionFor('US'), 'us-central1');
  assert.equal(P.regionFor('AE'), 'me-central2');
  assert.equal(P.regionOf({}), 'asia-southeast1', 'older profiles: Singapore, as before');
  const base = { id: 'rahman', name: 'Rahman Traders Ltd', short: 'rtl', country: 'de', email: 'a@r.de', products: ['erp'] };
  assert.equal(B.signupInput({ ...base, region: 'europe-west3' }, require('../saas/prices.json')).region, 'europe-west3');
  assert.throws(() => B.signupInput({ ...base, region: 'mars-1' }, require('../saas/prices.json')), /where your data is kept/);
  const src = read('saas/provision.js');
  assert.match(src, /--location=\$\{regionOf\(t\)\}`, `--project=\$\{pid\}`\]\);/);
  assert.match(src, /if \(REGIONS\[b\.region\] && t\.status === 'setup'\) t\.dataRegion = b\.region;/);
  assert.match(read('saas/signup/index.html'), /<select name="region" id="region"><\/select>/);
});
