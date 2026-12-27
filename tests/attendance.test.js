const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// attendance.js is a browser script; load it into a sandbox for its pure helpers.
const ctx = { document: { addEventListener() {} } };
vm.createContext(ctx);
vm.runInContext(read('js/attendance.js'), ctx);

test('my attendance summary for a month', () => {
  const recs = [
    { date: '2026-11-02', month: '2026-11', checkInTime: '09:00', checkOutTime: '17:30' },
    { date: '2026-11-03', month: '2026-11', checkInTime: '09:30', checkOutTime: '18:00' },
    { date: '2026-11-04', month: '2026-11', checkInTime: '10:00', checkOutTime: '' },      // forgot to check out
    { date: '2026-11-07', month: '2026-11', checkInTime: '08:30', checkOutTime: '' },      // today, still working
    { date: '2026-10-31', month: '2026-10', checkInTime: '09:00', checkOutTime: '17:00' }, // other month
  ];
  const s = ctx.summarizeMyAttendance(recs, '2026-11', '2026-11-07');
  assert.equal(s.present, 4);
  assert.equal(s.daysSoFar, 7);
  assert.equal(s.fullDays, 2);
  assert.equal(s.missedOut, 1);
  assert.equal(s.totalMins, 510 + 510);
  assert.equal(s.avgMins, 510);
  assert.equal(s.avgCheckIn, '09:15');
  assert.deepEqual([...s.rows.map((r) => r.date)], ['2026-11-07', '2026-11-04', '2026-11-03', '2026-11-02'], 'newest first');
  assert.equal(s.rows[0].status, 'Working');
  assert.equal(s.rows[1].status, 'No check-out');
});

test('past month counts all its days; duplicate records count once', () => {
  const s = ctx.summarizeMyAttendance([
    { date: '2026-10-05', checkInTime: '10:00', checkOutTime: '12:00' },
    { date: '2026-10-05', checkInTime: '09:00', checkOutTime: '17:00' },
  ], '2026-10', '2026-11-07');
  assert.equal(s.daysSoFar, 31);
  assert.equal(s.present, 1);
  assert.equal(s.rows[0].checkInTime, '09:00', 'earliest check-in kept');
});

test('every role can check in, admins no longer skip it', () => {
  const js = read('js/attendance.js');
  assert.doesNotMatch(js, /Admins don't need to check in/);
  assert.doesNotMatch(js, /'● Admin'/);
  const html = read('index.html');
  assert.match(html, /id="myAttReport"/);
  assert.match(html, /\{ page:'attendance',\s+ico:'⏰', lbl:'Attendance',\s+roles:\[\.\.\.R_ALL\]/);
  assert.match(read('js/ui.js'), /if\(pg==='attendance'\)\{[^}]*loadMyAttReport\(\)/);
});

test('staff can check out on their own attendance record only', () => {
  const rules = read('firestore.rules');
  const blocks = rules.split('match /attendance/{recordId} {').slice(1).map((b) => b.slice(0, b.indexOf('match /visits')));
  assert.equal(blocks.length, 2, 'zone and root attendance rules');
  for (const b of blocks) {
    assert.match(b, /resource\.data\.userId == request\.auth\.uid\s*&& request\.resource\.data\.userId == resource\.data\.userId/);
    assert.match(b, /affectedKeys\(\)\s*\.hasOnly\(\['checkOutTime', 'checkOutPhoto', 'checkOutTimestamp', 'checkOutPhotoPath', 'checkOutLat', 'checkOutLng', 'checkOutAccuracy', 'daySummary'\]\)/);
  }
});

test('selfies go to Storage; a failed upload keeps the photo on the record', async () => {
  const uploads = [];
  const sandbox = { document: { addEventListener() {} }, fetch, setTimeout, clearTimeout, console: { warn() {} },
    CU: { uid: 'u1' }, todayStr: () => '2026-11-08', _userLat: null, _userLng: null,
    window: { __SF: { storage: {}, storageRef: (_, p) => ({ p }), getDownloadURL: async (r) => 'https://files/' + r.p,
      uploadBytes: async (r, blob, meta) => { uploads.push([r.p, blob.size, meta.contentType]); } } } };
  vm.createContext(sandbox);
  vm.runInContext(read('js/attendance.js'), sandbox);
  const data = 'data:image/jpeg;base64,' + Buffer.from('jpegbytes').toString('base64');
  const ok = await sandbox._saveSelfie('in', data);
  assert.match(ok.path, /^attendance\/u1\/2026-11-08_in_\d+\.jpg$/);
  assert.equal(ok.url, 'https://files/' + ok.path);
  assert.deepEqual(uploads[0].slice(1), [9, 'image/jpeg']);
  sandbox.window.__SF.uploadBytes = async () => { throw new Error('offline'); };
  assert.deepEqual({ ...(await sandbox._saveSelfie('out', data)) }, { url: data, path: '' });
  assert.deepEqual({ ...(await sandbox._saveSelfie('out', '')) }, { url: '', path: '' });
});

test('check-in and check-out save the photo link and location; lists show a map pin', () => {
  const js = read('js/attendance.js');
  assert.match(js, /checkInPhoto:photo\.url,checkInPhotoPath:photo\.path,/);
  assert.match(js, /checkInLat:loc\.lat\?\?null,checkInLng:loc\.lng\?\?null,checkInAccuracy:loc\.accuracy\?\?null,/);
  assert.match(js, /checkOutPhoto:photo\.url,checkOutPhotoPath:photo\.path,checkOutTimestamp:now\.toISOString\(\),\s*checkOutLat:/);
  assert.match(js, /_attMapLink\(r\.checkInLat,r\.checkInLng\)/);
  assert.match(read('js/misc.js'), /_attMapLink\(r\.checkOutLat,r\.checkOutLng\)/);
  assert.doesNotMatch(js + read('js/misc.js'), /viewPhoto\('\$\{src\}'\)/, 'photo links are not pasted into onclick');
  const fb = JSON.parse(read('firebase.json'));
  assert.equal(fb.storage.rules, 'storage.rules');
  const wf = read('.github/workflows/firebase-backend-deploy.yml');
  assert.match(wf, /node saas\/deploy\.js sairah --only backend/, 'the backend deploys through saas/deploy.js');
  // saas/deploy.js: functions and Firestore rules first, Storage rules on their own and only a warning
  const all = require('../saas/deploy.js').appSteps('stfm-sales', ['backend']);
  const steps = all.filter((x) => x.args && !x.batch);
  assert.equal(all[0].args[2].split(',')[0], 'firestore:rules', 'Firestore rules go with the first functions batch');
  assert.deepEqual(steps.map((x) => x.args[2].split(',')[0]), ['firestore:indexes', 'storage'], 'functions and Firestore rules deploy without indexes or Storage');
  // Its own functions by name: other functions in the project (the STSB-ERP bridge) are never offered for deletion
  const targets = all.filter((x) => x.batch).flatMap((x) => x.args[2].split(','));
  assert.ok(targets.includes('functions:shopOrderPing') || targets.filter((x) => x.startsWith('functions:')).length > 20, 'each function named');
  assert.ok(!targets.includes('functions') && !targets.some((x) => /salesOrderCreated|syncUserToErp/.test(x)), 'never all functions, never the bridge');
  assert.ok(steps[0].warnOnly && steps[1].warnOnly, 'indexes and Storage rules deploy separately and cannot block');
});
