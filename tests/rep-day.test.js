'use strict';
// Reps' end of day: functions/rep-day.js, the hourly job, check-out and the ERP card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const RD = require('../functions/rep-day.js');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const D = '2026-12-26';
const users = [
  { uid: 'ali', name: 'Ali', role: 'sales_rep', zoneId: 'ipoh' },
  { uid: 'siti', name: 'Siti', role: 'sales_rep', zoneId: 'ipoh' },
  { uid: 'raju', name: 'Raju', role: 'sales_rep', zoneId: 'ipoh' },
  { uid: 'old', name: 'Gone', role: 'sales_rep', status: 'left' },
  { uid: 'boss', name: 'Boss', role: 'admin' },
];
const data = {
  date: D, users,
  attendance: [
    { userId: 'ali', date: D, checkInTime: '08:05', checkOutTime: '17:40', daySummary: { plan: { planned: 10, visited: 9, pct: 90 } } },
    { userId: 'siti', date: D, checkInTime: '08:12' },
  ],
  orders: [
    { createdBy: 'ali', date: D, outletId: 'o1', total: 1200 }, { createdBy: 'ali', date: D, outletId: 'o2', total: 300.5 },
    { createdBy: 'ali', date: D, outletId: 'o3', total: 99, status: 'cancelled' },
    { createdBy: 'siti', date: D, outletId: 'o4', total: 450 },
    { createdBy: 'ali', date: '2026-12-25', outletId: 'o1', total: 999 },
  ],
  collections: [{ createdBy: 'ali', date: D, outletId: 'o1', amount: 800, mode: 'Cash' }, { createdBy: 'ali', date: D, outletId: 'o2', amount: 200, mode: 'Cheque' },
    { createdBy: 'siti', date: D, outletId: 'o4', amount: 50, mode: 'Cash', erpStatus: 'rejected' }],
  visits: [{ createdBy: 'ali', date: D, outletId: 'o5', reason: 'Closed' }],
  checkins: [{ createdBy: 'siti', date: D, outletId: 'o4', status: 'open' }],
};
const fmt = (n) => 'RM ' + n.toFixed(2);

test('closed, still checked in, no check-in; figures from the records; totals', () => {
  const r = RD.report(data, { company: 'Kedai Maju', fmt, link: 'https://x.web.app/portal/' });
  const ali = r.rows.find((x) => x.uid === 'ali');
  assert.deepEqual({ state: ali.state, orders: ali.orders, value: ali.value, collected: ali.collected, cash: ali.cash, outlets: ali.outlets },
    { state: 'closed', orders: 2, value: 1500.5, collected: 1000, cash: 800, outlets: 3 });
  assert.equal(r.rows.find((x) => x.uid === 'siti').state, 'open');
  assert.equal(r.rows.find((x) => x.uid === 'raju').state, 'none');
  assert.ok(!r.rows.some((x) => x.uid === 'old' || x.uid === 'boss'), 'only active sales reps');
  assert.deepEqual(r.totals, { orders: 3, value: 1950.5, collected: 1000, cash: 800 }, 'a rejected payment does not count');
  assert.match(r.text, /^🌙 \*Reps' day\* · Sat 26 Dec 2026\nKedai Maju/);
  assert.match(r.text, /✅ \*Closed their day \(1\)\*\n• Ali — 2 orders RM 1500\.50 · collected RM 1000\.00 \(cash RM 800\.00\) · 3 outlets \(67%\) · plan 9\/10/);
  assert.match(r.text, /⏳ \*Checked in, not closed \(1\)\*\n• Siti — in 08:12, still at an outlet · 1 order RM 450\.00/);
  assert.match(r.text, /❌ \*No check-in \(1\)\*\n• Raju\n/);
  assert.match(r.text, /\*Total:\* 3 orders · RM 1950\.50 · collected RM 1000\.00 \(cash RM 800\.00\)/);
  assert.match(r.text, /https:\/\/x\.web\.app\/portal\/\n\n_Reply STOP ALL/);
});

test('Malay; a quiet day; zone names when reps are in more than one zone', () => {
  const ms = RD.report(data, { lang: 'ms', fmt });
  assert.match(ms.text, /^🌙 \*Hari wakil jualan\* · Sab 26 Dis 2026/);
  assert.match(ms.text, /Sudah tutup hari \(1\)/);
  assert.match(ms.text, /2 pesanan RM 1500\.50 · kutipan RM 1000\.00 \(tunai RM 800\.00\)/);
  const quiet = RD.report({ date: D, users }, { fmt });
  assert.match(quiet.text, /No sales reps checked in or sold today\./);
  const zones = RD.report({ ...data, users: [...users, { uid: 'z', name: 'Zack', role: 'sales_rep', zoneId: 'kl' }], zones: [{ id: 'ipoh', name: 'Ipoh' }, { id: 'kl', name: 'KL' }] }, { fmt });
  assert.match(zones.text, /• Ali \(Ipoh\) —/);
  assert.match(zones.text, /• Zack \(KL\)/);
});

test('settings: off until switched on, 20:00 by default', () => {
  assert.deepEqual(RD.settings(null), { on: false, hour: 20, lang: 'en', waTo: [] });
  assert.deepEqual(RD.settings({ eod: true, eodHour: 19, eodLang: 'ms', eodTo: ['0123456789'] }), { on: true, hour: 19, lang: 'ms', waTo: ['0123456789'] });
  assert.equal(RD.settings({ eod: true, eodHour: 30 }).hour, 20);
});

test('wiring: the hourly job, the copy of the day summary, check-out saves "Your day", the ERP card', () => {
  assert.equal(read('functions/day-summary.js'), read('js/day-summary.js'), 'the functions use an exact copy');
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.repDayReport = functions\.pubsub\.schedule\('0 \* \* \* \*'\)\.timeZone\(LOC\.timeZone\)/);
  assert.match(idx, /if \(hour !== set\.hour\) return null;/);
  assert.match(idx, /_waOut\(`rep_day_\$\{date\}_\$\{to\}`/, 'once per number and day');
  assert.match(idx, /_readDay\('attendance', date\), _readDay\('orders', date\), _readDay\('collections', date\), _readDay\('visits', date\), _readDay\('outletVisits', date\)/);
  assert.match(read('js/attendance.js'), /_myDaySum&&_myDaySum\.date===t\?\{daySummary:/);
  const erpPage = read('public/portal/index.html');
  assert.match(erpPage, /window\.ddSaveEod = async function/);
  assert.match(erpPage, /eod: document\.getElementById\('ddEod'\)\.checked, eodTo, eodHour:/);
});
