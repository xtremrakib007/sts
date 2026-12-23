// firestore.deploy.rules: the copy of firestore.rules Firebase gets, under
// Google's 256,000-byte compiled limit (scripts/compact-rules.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const C = require('../scripts/compact-rules.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('firestore.deploy.rules is firestore.rules compacted (run npm run rules after changing the rules)', () => {
  assert.equal(read('firestore.deploy.rules'), C.compact(read('firestore.rules')), 'firestore.deploy.rules is out of date: run npm run rules');
});

test('Firebase and the emulator tests use the compact copy', () => {
  assert.equal(JSON.parse(read('firebase.json')).firestore.rules, 'firestore.deploy.rules');
  for (const f of ['emulator-tests/rules.test.js', 'emulator-tests/staff-chat.test.js']) assert.ok(read(f).includes("path.join(root, 'firestore.deploy.rules')"), f);
  assert.ok(read('.github/workflows/firebase-backend-deploy.yml').includes("- 'firestore.deploy.rules'"));
});

test('the compact copy: the same rules, the long repeated expressions as helper calls, well under the limit', () => {
  const src = read('firestore.rules'), out = read('firestore.deploy.rules');
  for (const h of C.HELPERS) assert.ok(out.includes(h), h);
  const body = out.split('\n').filter((l) => !C.HELPERS.includes(l)).join('\n');
  assert.doesNotMatch(body, /request\.resource\.data|(^|[^.\w])resource\.data|request\.auth\.uid/, 'every use goes through the helpers');
  const rest = out.split('\n').slice(1).join('\n');
  assert.equal(C.stripComments(rest), rest, 'no comments left');
  const code = C.stripComments(src).replace(/\s+/g, '').length;
  assert.ok(C.stripComments(out).replace(/\s+/g, '').length < code * 0.88, 'at least 12% less code than firestore.rules');
  // Every match block and function kept
  const count = (s, re) => (s.match(re) || []).length;
  assert.equal(count(out, /\bmatch \//g), count(C.stripComments(src), /\bmatch \//g));
  assert.equal(count(out, /\ballow\b/g), count(C.stripComments(src), /\ballow\b/g));
  assert.equal(count(out, /\bfunction \w+\(/g), count(C.stripComments(src), /\bfunction \w+\(/g) + C.HELPERS.length);
});

test('the compactor: comments and replacements only outside strings', () => {
  const src = "rules_version = '2';\n// top\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    // c\n    match /x/{id} { allow read: if resource.data.url.matches('https://a//b') && request.auth.uid == 'request.auth.uid'; // end\n      allow update: if request.resource.data.diff(resource.data).affectedKeys().hasOnly(['a']) && request.resource.data.a is string; }\n  }\n}\n";
  const out = C.compact(src);
  assert.match(out, /allow read: if od\(\)\.url\.matches\('https:\/\/a\/\/b'\) && me\(\) == 'request\.auth\.uid';/);
  assert.match(out, /allow update: if chg\(\)\.hasOnly\(\['a'\]\) && nd\(\)\.a is string; \}/);
  assert.doesNotMatch(out, /top|\/\/ c|\/\/ end/);
  assert.throws(() => C.compact(src.replace('match /x', 'function nd() { return 1; }\nmatch /x')), /already has a function nd/);
});
