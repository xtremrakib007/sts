'use strict';
// Reps' Monday leaderboard: functions/rep-board.js, repBoard, the ERP card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const RB = require('../functions/rep-board.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const today = '2026-12-28'; // a Monday
const users = [
  { uid: 'ali', name: 'Ali', role: 'sales_rep', phone: '012-111 1111' },
  { uid: 'siti', name: 'Siti', role: 'sales_rep', phone: '012-222 2222' },
  { uid: 'raju', name: 'Raju', role: 'sales_rep' },
  { uid: 'gone', name: 'Gone', role: 'sales_rep', status: 'left' },
  { uid: 'boss', name: 'Boss', role: 'admin' },
];
const orders = [
  { createdBy: 'ali', date: '2026-12-22', total: 1000 }, { createdBy: 'ali', date: '2026-12-27', total: 500 },
  { createdBy: 'siti', date: '2026-12-23', total: 2000 }, { createdBy: 'siti', date: '2026-12-24', total: 999, status: 'Cancelled' },
  { createdBy: 'ali', date: '2026-12-21', total: 7777 }, // the week before
  { createdBy: 'ali', date: '2026-12-02', total: 3000 }, // this month, earlier
];
const d = { today, users, orders, targets: { ali: 10000 } };
const fmt = (v) => 'RM ' + Number(v).toFixed(2);

test('last week Monday to Sunday; ranked by sales; only active reps; cancelled orders do not count', () => {
  assert.deepEqual(RB.lastWeek(today), { from: '2026-12-21', to: '2026-12-27' });
  assert.deepEqual(RB.lastWeek('2026-12-30'), { from: '2026-12-21', to: '2026-12-27' });
  const b = RB.board(d);
  assert.deepEqual(b.rows.map((r) => [r.name, r.rank, r.sales, r.orders]), [['Ali', 1, 9277, 3], ['Siti', 2, 2000, 1], ['Raju', 3, 0, 0]]);
  assert.equal(b.top.uid, 'ali');
});

test("each rep's message: place, top three, this month's target", () => {
  const dd = { ...d, orders: orders.filter((o) => o.date !== '2026-12-21') };
  const b = RB.board(dd);
  const siti = RB.message(b, b.rows.find((r) => r.uid === 'siti'), dd, { fmt, company: 'Kedai Maju' });
  assert.match(siti, /^🏆 \*Your week\* · 21 Dec–27 Dec · Kedai Maju\n\nYou came \*#1\* of 3 🥇\nSold RM 2000\.00 in 1 order/);
  assert.match(siti, /\*Top 3 last week\*\n🥇 Siti — RM 2000\.00\n🥈 Ali — RM 1500\.00/);
  assert.match(siti, /\*This month\*\nRM 2000\.00 · No target set this month/);
  assert.match(siti, /You were the top rep/);
  const ali = RB.message(b, b.rows.find((r) => r.uid === 'ali'), dd, { fmt });
  assert.match(ali, /RM 4500\.00 of RM 10000\.00 \(45%\)\nRM 1375\.00 a day to go, 4 days left/);
  const raju = RB.message(b, b.rows.find((r) => r.uid === 'raju'), dd, { fmt, lang: 'ms' });
  assert.match(raju, /Anda di tempat \*#3\* daripada 3\nTiada jualan minggu lepas/);
});

test('settings and wiring', () => {
  assert.deepEqual(RB.settings(null), { on: false, lang: 'en' });
  assert.deepEqual(RB.settings({ board: true, boardLang: 'ms' }), { on: true, lang: 'ms' });
  assert.equal(read('functions/targets.js'), read('js/targets.js'), 'the functions use an exact copy');
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.repBoard = functions\.pubsub\.schedule\('30 8 \* \* 1'\)/);
  assert.match(idx, /_waOut\(`rep_board_\$\{week\.from\}_\$\{row\.uid\}`/);
  assert.match(read('public/portal/index.html'), /board: document\.getElementById\('ddBoard'\)\.checked/);
});
