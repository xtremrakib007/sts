const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const T = require('../js/targets.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const orders = [
  { createdBy: 'ali', date: '2026-11-02', total: 3000, status: 'Confirmed' },
  { createdBy: 'ali', date: '2026-11-10', total: 1500, status: 'Delivered' },
  { createdBy: 'ali', date: '2026-11-10', total: 999, status: 'Cancelled' },
  { createdBy: 'ali', date: '2026-10-30', total: 8000, status: 'Delivered' },  // last month
  { createdBy: 'bob', date: '2026-11-05', total: 1000, status: 'Pending' },
];

test('a rep\'s month: only this month, only theirs, cancelled left out', () => {
  const p = T.progress({ orders, target: 15000, month: '2026-11', today: '2026-11-10', uid: 'ali' });
  assert.deepEqual([p.achieved, p.todaySales, p.orders, p.pct], [4500, 1500, 2, 30]);
  assert.deepEqual([p.daysInMonth, p.daysLeft, p.remaining], [30, 21, 10500]);
  assert.equal(p.perDay, 500, '10,500 over 21 days');
  assert.equal(p.expected, 5000, '10 of 30 days gone');
  assert.equal(p.gap, -500);
  assert.equal(p.pace, 'behind');
  assert.equal(p.projected, 13500);
});

test('pace: on track, done, no target; the whole team for admins', () => {
  assert.equal(T.progress({ orders, target: 13600, month: '2026-11', today: '2026-11-10', uid: 'ali' }).pace, 'on_track', 'within 2% of plan');
  assert.equal(T.progress({ orders, target: 4000, month: '2026-11', today: '2026-11-10', uid: 'ali' }).pace, 'done');
  const none = T.progress({ orders, target: null, month: '2026-11', today: '2026-11-10', uid: 'ali' });
  assert.deepEqual([none.pct, none.pace, none.achieved], [null, 'none', 4500]);
  assert.equal(T.progress({ orders, target: 10000, month: '2026-11', today: '2026-11-10' }).achieved, 5500, 'team: every rep');
  const rows = T.team({ orders, targets: { ali: 9000 }, reps: [{ uid: 'ali' }, { uid: 'bob' }, { uid: 'cat' }], month: '2026-11', today: '2026-11-10' });
  assert.deepEqual(rows.map((r) => [r.rep.uid, r.pct]), [['ali', 50], ['bob', null]], 'reps with neither target nor sales left out');
  assert.equal(T.daysIn('2026-02'), 28);
  assert.equal(T.progress({ orders, target: 9000, month: '2026-10', today: '2026-11-10', uid: 'ali' }).daysLeft, 0, 'a past month');
});

test('dashboard card uses each rep\'s own target and this month\'s sales', () => {
  const misc = read('js/misc.js');
  assert.doesNotMatch(misc + read('js/dashboard.js'), /MONTHLY_TARGET_DYNAMIC|500000/, 'no made-up default target');
  assert.match(misc, /const target=isAdmin\(\)\?_targets\.all:_targets\.byUser\[CU\.uid\];/);
  assert.match(misc, /sfGet\('targets',\[where\('month','==',m\)\]\)/);
  assert.match(read('js/dashboard.js'), /_targetOrders=ordDocs\.map\(d=>d\.data\(\)\);\s*_renderTargetCard\(\);/);
  const html = read('index.html');
  assert.match(html, /<div id="rPace"/);
  assert.match(html, /<div id="rTeam"><\/div>/);
  assert.ok(html.indexOf('js/targets.js') < html.indexOf('js/dashboard.js'));
});
