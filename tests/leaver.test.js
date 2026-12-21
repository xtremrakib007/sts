// Leaver checklist: what a leaving person still holds or owes (js/leaver.js =
// functions/leaver.js), and its wiring in the server, rules and ERP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const LV = require('../js/leaver.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('days left, leaving, reminder and close dates', () => {
  assert.equal(LV.daysLeft('2026-12-24', '2026-12-21'), 3);
  assert.equal(LV.daysLeft('2026-12-20', '2026-12-21'), -1);
  assert.equal(LV.daysLeft('', '2026-12-21'), null);
  assert.ok(LV.isLeaving({ status: 'notice', leaveDate: '2026-12-31' }));
  assert.ok(!LV.isLeaving({ status: 'active', leaveDate: '2026-12-31' }));
  assert.ok(!LV.isLeaving({ status: 'notice' }));
  const e = { status: 'notice', leaveDate: '2026-12-24' };
  assert.ok(!LV.remindToday(e, '2026-12-20', {}), '4 days before: not yet');
  assert.ok(LV.remindToday(e, '2026-12-21', {}), '3 days before');
  assert.ok(!LV.remindToday(e, '2026-12-22', { remindedFor: '2026-12-24' }), 'once');
  assert.ok(LV.remindToday(e, '2026-12-22', { remindedFor: '2026-12-10' }), 'again when the last day moved');
  assert.ok(!LV.closeToday(e, '2026-12-24', {}), 'not on the last day itself');
  assert.ok(LV.closeToday(e, '2026-12-25', {}), 'the day after');
  assert.ok(!LV.closeToday(e, '2026-12-26', { closedFor: '2026-12-24' }), 'once');
  assert.ok(!LV.closeToday({ status: 'left', leaveDate: '2026-01-31' }, '2026-12-21', {}), 'not people who left long ago');
});

test('open orders and cash not handed over', () => {
  assert.ok(LV.isOpenOrder({ status: 'Pending' }));
  assert.ok(LV.isOpenOrder({ status: 'approved', deliveryStatus: 'out_for_delivery' }));
  for (const o of [{ status: 'delivered' }, { status: 'Cancelled' }, { status: 'rejected' }, { status: 'approved', deliveryStatus: 'partially_delivered' }, { status: 'pending', appDeleted: true }]) assert.ok(!LV.isOpenOrder(o), JSON.stringify(o));
  const cols = [
    { id: 'c1', createdBy: 'u', mode: 'cash', amount: 100, date: '2026-12-01' },
    { id: 'c2', createdBy: 'u', mode: 'Cash', amount: 50.5, date: '2026-12-03' },
    { id: 'c3', createdBy: 'u', mode: 'cash', amount: 70, date: '2026-12-02', status: 'rejected' },
    { id: 'c4', createdBy: 'u', mode: 'cheque', amount: 900, date: '2026-12-02' },
    { id: 'c5', createdBy: 'x', mode: 'cash', amount: 10, date: '2026-12-02' },
  ];
  assert.deepEqual(LV.cashNotHanded(cols, [], 'u'), { amount: 150.5, count: 2, days: ['2026-12-01', '2026-12-03'] });
  assert.deepEqual(LV.cashNotHanded(cols, [{ lines: [{ id: 'c1' }] }], 'u'), { amount: 50.5, count: 1, days: ['2026-12-03'] });
  assert.equal(LV.advanceOwed({ status: 'active', approvedAmount: 600, repayments: [{ amount: 100 }, { amount: 50 }] }), 450);
  assert.equal(LV.advanceOwed({ status: 'settled', amount: 600 }), 0);
  assert.equal(LV.advanceOwed({ status: 'pending', amount: 600 }), 0, 'not paid out yet');
});

test('the checklist', () => {
  const empty = LV.build({ uid: 'u' });
  assert.equal(empty.open, 0);
  assert.equal(empty.items.length, LV.ITEMS.length);
  assert.ok(empty.items.every((i) => !i.has));
  const l = LV.build({
    uid: 'u', cash: { amount: 150.5, count: 2, days: ['2026-12-01', '2026-12-03'] },
    shortages: [{ date: '2026-12-02', status: 'short', diff: -20 }, { status: 'resolved', diff: -9 }, { status: 'ok', diff: 0 }],
    advances: [{ status: 'active', type: 'salary', approvedAmount: 300, repayments: [{ amount: 100 }] }],
    outlets: [{ id: 'o1', name: 'Kedai A' }, { id: 'o2', name: 'Kedai B' }], routes: [{ id: 'r1', name: 'North' }],
    orders: [{ status: 'pending', total: 80, outletName: 'Kedai A', date: '2026-12-20' }, { status: 'delivered', total: 999 }],
    van: { id: 'v1', name: 'Van 1' }, vanStock: [{ name: 'Ice', qty: 3 }, { name: 'X', qty: 0 }],
    approvals: { count: 4, onlyThem: 1 }, assets: [{ id: 'a1', name: 'Phone', serialNo: 'S1' }, { id: 'a2', name: 'Old', status: 'disposed' }],
    ticks: { advance: { by: 'h', byName: 'Hana', at: 'T', note: 'From the final pay' } },
  });
  const it = Object.fromEntries(l.items.map((i) => [i.key, i]));
  assert.equal(it.cash.amount, 150.5);
  assert.equal(it.shortage.amount, 20);
  assert.equal(it.shortage.count, 1);
  assert.equal(it.advance.amount, 200);
  assert.ok(it.advance.has && !it.advance.open, 'ticked: settled');
  assert.deepEqual(it.outlets.ids, ['o1', 'o2']);
  assert.equal(it.orders.count, 1);
  assert.equal(it.orders.amount, 80);
  assert.match(it.van.lines[0], /Van 1: 1 product\(s\) still on the van/);
  assert.match(it.approvals.lines[0], /4 waiting, 1 with nobody else/);
  assert.deepEqual(it.assets.ids, ['a1']);
  assert.equal(l.open, 8);
  assert.equal(l.owed, 370.5, 'cash + shortages + advances');
  const t = LV.reminderText('Ali', '2026-12-24', l.items.filter((i) => i.open));
  assert.match(t.title, /Ali leaves on 2026-12-24/);
  assert.match(t.body, /8 thing\(s\) still to hand back: cash not handed over/);
});

test('handing over and ticking', () => {
  const from = { uid: 'u' };
  assert.equal(LV.handoverProblem('outlets', from, { uid: 'r', role: 'sales_rep', status: 'active' }), '');
  assert.equal(LV.handoverProblem('assets', from, { uid: 'f', role: 'finance' }), '', 'anyone can hold an asset');
  assert.match(LV.handoverProblem('outlets', from, { uid: 'f', role: 'finance' }), /rep, delivery man/);
  assert.match(LV.handoverProblem('van', from, { uid: 'f', role: 'storeman' }), /rep, delivery man/);
  assert.match(LV.handoverProblem('routes', from, { uid: 'u', role: 'sales_rep' }), /someone else/);
  assert.match(LV.handoverProblem('outlets', from, { uid: 'r', role: 'sales_rep', status: 'disabled' }), /not working/);
  assert.match(LV.handoverProblem('outlets', from, null), /Choose who/);
  assert.match(LV.handoverProblem('cash', from, { uid: 'r', role: 'sales_rep' }), /cannot be handed over/);
  assert.equal(LV.tickProblem('advance', 'Taken from the final pay'), '');
  assert.match(LV.tickProblem('advance', ''), /how it was settled/);
  assert.match(LV.tickProblem('nope', 'note'), /Unknown/);
  assert.match(LV.tickProblem('cash', 'x'.repeat(201)), /At most/);
});

test('wiring: copies, server, rules, ERP', () => {
  assert.equal(read('functions/leaver.js'), read('js/leaver.js'));
  assert.match(read('build.js'), /'js\/leaver\.js': 'vendor\/leaver\.js'/);
  const idx = read('functions/index.js');
  assert.match(idx, /const LV = require\('\.\/leaver'\);/);
  assert.match(idx, /exports\.leaverDaily = functions\.pubsub\.schedule\('10 7 \* \* \*'\)/);
  assert.match(idx, /const leaver = \/\\\/leaver\(\\\/handover\|\\\/tick\|\\\/list\)\?\\\/\?\$\/\.test\(req\.path\);/);
  assert.match(idx, /if \(leaver\) \{ await _lvApi\(req, res, p\); return; \}/);
  assert.match(idx, /const _LV_ROLES = \['admin', 'super_admin', 'director', 'hr_manager'\];/);
  assert.match(idx, /await admin\.auth\(\)\.updateUser\(uid, \{ disabled: true \}\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_leavers\/\{uid\} \{\s*allow read: if isStsbERPAdmin\(\) \|\| isStsbDirector\(\) \|\| isStsbHr\(\) \|\| _isOwner\(ud\(\)\);\s*allow write: if false;/);
  assert.equal((rules.match(/'vanId', 'heldBy', 'heldByName', 'supplier'/g) || []).length, 3, 'assets can say who holds them');
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/leaver\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(p, /window\.leaversPage = async function\(\)/);
  assert.match(p, /leavers: \(\) => window\.leaversPage\(\),/);
  assert.match(p, /data-page="leavers" onclick="goPage\('leavers'\)"/);
  assert.match(p, /heldBy: v\('faHeld'\)/);
  const roles = require('../js/roles.js');
  for (const r of ['director', 'hr_manager']) assert.ok(roles.PORTAL_MODES[r].pages.includes('leavers'), r);
});
