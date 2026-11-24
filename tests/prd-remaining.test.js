// PRD stage 8 wiring: employee documents and exits, customer groups, backups, operations guide.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('HR: documents in storage (HR and owner only), how and why someone left', () => {
  const hr = read('js/hr-portal.js');
  assert.match(hr, /\['docs', 'Documents'\]/);
  assert.match(hr, /const path = `hr_docs\/\$\{id\}\/\$\{Date\.now\(\)\}_\$\{safe\}`;/);
  assert.match(hr, /\['notice', 'Serving notice'\]/);
  assert.match(hr, /exit: val\('hrEStatus'\) === 'active' \? null : \{ type: val\('hrEExitType'\)/);
  const st = read('storage.rules');
  assert.match(st, /match \/hr_docs\/\{emp\}\/\{file\} \{\n      allow read, delete: if isHrStaff\(\);/);
  assert.match(read('public/portal/index.html'), /put: \(path, file\) => _stUpload\(/);
});

test('customers: groups of outlets, added up in Receivables', () => {
  assert.match(read('index.html'), /id="oGroup" class="finp" list="oGroupList"/);
  assert.match(read('js/outlets.js'), /customerGroup:\(document\.getElementById\('oGroup'\)\?\.value\|\|''\)\.trim\(\)\.slice\(0,80\)/);
  assert.match(read('public/portal/index.html'), /outletId: 'grp:' \+ groups\[v\.outletId\]/);
});

test('backups: nightly export and on demand; guide for restore, staging, releases, live checks', () => {
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.firestoreBackupDaily = functions\.pubsub\.schedule\('every day 02:30'\)/);
  assert.match(fn, /client\.exportDocuments\(\{ name: client\.databasePath\(project, '\(default\)'\), outputUriPrefix: prefix/);
  const ops = read('docs/OPERATIONS.md');
  for (const h of ['## 1. Backups', '## 2. Restoring', '## 3. Staging copy', '## 4. Releasing', '## 5. Live checks after every release', '## 6. Switching on the newer modules']) assert.ok(ops.includes(h), h);
});
