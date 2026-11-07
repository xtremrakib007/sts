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
    assert.match(b, /affectedKeys\(\)\s*\.hasOnly\(\['checkOutTime', 'checkOutPhoto', 'checkOutTimestamp'\]\)/);
  }
});
