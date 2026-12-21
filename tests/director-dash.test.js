const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const DD = require('../functions/director-dash.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('money: cash, bank and unsorted payments from balances or month totals', () => {
  assert.deepEqual(DD.money({ 1000: 120.5, 1010: 5000, 1090: 30, 4000: -999 }), { cash: 120.5, bank: 5000, unsorted: 30, total: 5150.5 });
  assert.deepEqual(DD.money({}), { cash: 0, bank: 0, unsorted: 0, total: 0 });
  // Month totals are in cents; entries without a month add their lines
  const months = { '2026-11': { 1000: 10000, 1010: 250050 }, '2026-12': { 1000: -2500, 4000: -99999 } };
  const odd = [{ lines: [{ account: 1010, debit: 100, credit: 0 }, { account: 4000, debit: 0, credit: 100 }] }];
  assert.deepEqual(DD.moneyFromMonths(months, odd), { cash: 75, bank: 2600.5, unsorted: 0, total: 2675.5 });
});

test('waiting: how many, money, over a day, oldest, per kind', () => {
  const now = Date.parse('2026-12-20T10:00:00Z');
  const h = (n) => now - n * 3600e3;
  const items = [
    { key: 'bill', label: 'Supplier bill', icon: '📑', page: 'purchaseBills', amount: 1000, atMs: h(30) },
    { key: 'bill', label: 'Supplier bill', icon: '📑', page: 'purchaseBills', amount: 500, atMs: h(2) },
    { key: 'leave', label: 'Leave', icon: '🌴', page: 'hrLeave', amount: 0, atMs: h(50) },
    { key: 'expense', label: 'Expense', icon: '🧾', page: 'expenses', amount: 20, atMs: 0 },
  ];
  const w = DD.waiting(items, now);
  assert.equal(w.count, 4);
  assert.equal(w.amount, 1520);
  assert.equal(w.overDay, 2);
  assert.equal(w.oldestHours, 50);
  assert.deepEqual(w.kinds.map((k) => [k.key, k.count, k.amount, k.oldestHours]), [['bill', 2, 1500, 30], ['expense', 1, 20, 0], ['leave', 1, 0, 50]]);
  assert.deepEqual(DD.waiting([], now), { count: 0, amount: 0, overDay: 0, oldestHours: 0, kinds: [] });
  assert.equal(DD.ageText(0.5), 'under 1 h');
  assert.equal(DD.ageText(30), '30 h');
  assert.equal(DD.ageText(50), '2 days');
});

test('expiring: expired or within 30 days, with stock left, soonest first', () => {
  const b = [
    { name: 'Yogurt', batchNo: 'Y1', expiryDate: '2026-12-25', qty: 10 },
    { name: 'Milk', batchNo: 'M0', expiryDate: '2026-12-18', qty: 3 },
    { name: 'Cheese', batchNo: 'C9', expiryDate: '2027-03-01', qty: 5 },
    { name: 'Butter', batchNo: 'B1', expiryDate: '2026-12-21', qty: 0 },
    { name: 'Ice cream', batchNo: 'I1', qty: 9 },
  ];
  const x = DD.expiring(b, '2026-12-20');
  assert.deepEqual(x.map((r) => [r.name, r.daysLeft, r.expired]), [['Milk', -2, true], ['Yogurt', 5, false]]);
  assert.equal(DD.expiring(b, '2026-12-20', 90).length, 3);
});

test('weekly: last Monday to Sunday against the week before; owed and overdue now', () => {
  assert.deepEqual(DD.weeks('2026-12-21'), { last: { from: '2026-12-14', to: '2026-12-20' }, before: { from: '2026-12-07', to: '2026-12-13' } });
  assert.deepEqual(DD.weeks('2026-12-23').last, { from: '2026-12-14', to: '2026-12-20' }, 'any day of this week');
  const d = {
    invoices: [
      { date: '2026-12-15', total: 1000, balance: 0 },
      { date: '2026-12-20', total: 500, balance: 500, dueDate: '2026-12-30' },
      { date: '2026-12-10', total: 800, balance: 300, dueDate: '2026-12-12' },
      { date: '2026-12-16', total: 999, status: 'void' },
    ],
    collections: [
      { date: '2026-12-16', amount: 700, status: 'accepted' },
      { date: '2026-12-17', amount: 50, status: 'pending_erp' },
      { date: '2026-12-18', amount: 60, status: 'accepted', _deleted: true },
    ],
  };
  const w = DD.weekly(d, '2026-12-21');
  assert.deepEqual(w, { week: { from: '2026-12-14', to: '2026-12-20' }, sales: 1500, salesBefore: 800, growth: 87.5, collected: 700, receivable: 800, overdue: 300 });
  assert.equal(DD.weekLabel(w.week), '14–20 Dec');
  assert.equal(DD.weekLabel({ from: '2026-12-28', to: '2027-01-03' }), '28 Dec–3 Jan');
  const m = DD.digest(w, { cash: 100, bank: 900 }, { count: 3, overDay: 1 }, 2, (n) => 'RM' + n);
  assert.equal(m.title, '📊 Weekly summary · 14–20 Dec');
  assert.equal(m.body, 'Sales RM1500 (▲88%) · collected RM700 · overdue RM300 · cash + bank RM1000 · 3 waiting for approval (1 over a day) · 2 items low on stock');
  assert.deepEqual(m.data, { screen: 'directorDash', type: 'weekly_summary', notifId: 'weekly_2026-12-14' });
  assert.match(DD.digest({ ...w, growth: null }, { cash: 0, bank: 0 }, { count: 0 }, 0).body, /^Sales 1500\.00 · .* · nothing waiting for approval$/);
});

test('wiring: page, Director home, sidebar, vendor copy, Monday push, rules', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/director-dash\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /directorDash: \(\) => window\.directorDashPage\(\),/);
  assert.match(p, /director: \['myJobs', 'directorDash', 'approvals', /);
  assert.match(p, /director: 'myJobs', saleshead:/, 'the Director lands on My jobs, one tap from it');
  assert.match(p, /data-page="directorDash" onclick="goPage\('directorDash'\)"><span class="ico">🎩<\/span> Director Dashboard/, 'ERP admins have it too');
  assert.match(p, /setDoc\(doc\(_db, C\('config'\), 'directorDigest'\), \{ weekly: !!on/);
  assert.match(read('js/roles.js'), /director: \{ mode: 'director', pages: \['myJobs', 'directorDash', [^\]]*\], home: 'myJobs' \}/);
  assert.match(read('build.js'), /'functions\/director-dash\.js': 'vendor\/director-dash\.js'/);
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.directorWeeklySummary = functions\.pubsub\.schedule\('0 8 \* \* 1'\)\.timeZone\(LOC\.timeZone\)/);
  assert.match(fn, /if \(cfg\.exists && cfg\.data\(\)\.weekly === false\) return null;/);
  assert.match(fn, /p\.role === 'director' \|\| p\.isOwner/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_batches\/\{batchId\} \{\s*allow read: if isStsbStaff\(\) \|\| isStsbDirector\(\);/);
  assert.match(rules, /configId == 'directorDigest' && isStsbDirector\(\)/);
});
