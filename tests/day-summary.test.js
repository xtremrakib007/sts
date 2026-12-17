const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
require('../js/route-plan.js'); // globalThis.RoutePlan, for the plan part
const D = require('../js/day-summary.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const date = '2026-12-17'; // a Thursday
const routes = [{ id: 'north', name: 'North', repId: 'ali', days: [4] }];
const outlets = [
  { id: 'a', name: 'Kedai A', routeId: 'north' }, { id: 'b', name: 'Kedai B', routeId: 'north' },
  { id: 'c', name: 'Kedai C', routeId: 'north' }, { id: 'x', name: 'Off-plan shop' },
];
const data = {
  date, uid: 'ali', routes, outlets,
  orders: [
    { outletId: 'a', date, createdBy: 'ali', total: 120.5, status: 'Confirmed' },
    { outletId: 'x', date, createdBy: 'ali', total: 80, status: 'Pending', vanSale: true },
    { outletId: 'b', date, createdBy: 'ali', total: 50, status: 'Cancelled' },
    { outletId: 'a', date, createdBy: 'bob', total: 999, status: 'Confirmed' },   // someone else's
    { outletId: 'a', date: '2026-12-16', createdBy: 'ali', total: 999 },          // yesterday
  ],
  collections: [
    { outletId: 'a', date, createdBy: 'ali', amount: 100, mode: 'Cash' },
    { outletId: 'x', date, createdBy: 'ali', amount: 30.25, mode: 'Cash' },
    { outletId: 'b', date, createdBy: 'ali', amount: 40, mode: 'DuitNow' },
  ],
  visits: [
    { outletId: 'b', date, createdBy: 'ali', reason: 'Shop closed' },
    { outletId: 'c', date, createdBy: 'ali', reason: 'Stock enough' },
    { outletId: 'c', date, createdBy: 'ali', reason: 'Shop closed' },
  ],
  checkins: [
    { outletId: 'a', date, createdBy: 'ali', status: 'closed', durationMin: 20 },
    { outletId: 'x', date, createdBy: 'ali', status: 'closed', durationMin: 10 },
    { outletId: 'b', date, createdBy: 'ali', status: 'open', outletName: 'Kedai B' },
  ],
  queued: 2,
};

test('orders, collections and cash to hand in', () => {
  const s = D.summarize(data);
  assert.deepEqual({ ...s.orders, list: undefined }, { count: 2, value: 200.5, cancelled: 1, held: 1, avg: 100.25, list: undefined });
  assert.deepEqual(s.orders.list.map((o) => [o.outlet, o.total, o.van]), [['Kedai A', 120.5, false], ['Off-plan shop', 80, true]]);
  assert.deepEqual(s.collections, { count: 3, total: 170.25, cash: 130.25, byMode: { Cash: 130.25, DuitNow: 40 } });
});

test('visits: check-ins, time at outlets, no-order reasons, strike rate', () => {
  const s = D.summarize(data);
  assert.deepEqual(s.checkins, { count: 3, outlets: 3, minutes: 30, avgMin: 15, open: 1 });
  assert.deepEqual(s.noOrder, { count: 3, reasons: [['Shop closed', 2], ['Stock enough', 1]] });
  assert.deepEqual(s.outlets, { visited: 4, ordered: 2, strikeRate: 50 });
});

test("today's route plan and what is still open", () => {
  const s = D.summarize(data);
  assert.deepEqual(s.plan, { routes: ['North'], planned: 3, visited: 3, pct: 100, missed: [] });
  const t = s.todo.map((x) => x.kind);
  assert.deepEqual(t, ['open_visit', 'queued', 'held', 'cash']);
  assert.match(s.todo[0].text, /Still checked in at Kedai B/);
  assert.match(s.todo[1].text, /2 changes waiting to send/);
  // Nothing done on a planned day
  const e = D.summarize({ date, uid: 'ali', routes, outlets });
  assert.deepEqual(e.plan.missed, ['Kedai A', 'Kedai B', 'Kedai C']);
  assert.equal(e.todo[0].kind, 'missed');
  assert.equal(e.outlets.strikeRate, null);
  assert.equal(e.checkins.avgMin, null);
  // No routes with visit days: no plan
  assert.equal(D.summarize({ date, uid: 'ali', routes: [{ id: 'r', repId: 'ali' }], outlets }).plan, null);
});

test('text to share', () => {
  const t = D.text(D.summarize(data), 'Ali');
  assert.match(t, /📋 Ali · 2026-12-17/);
  assert.match(t, /📦 Orders: 2 · RM 200\.50 \(1 waiting approval\)/);
  assert.match(t, /💰 Collected: RM 170\.25 · Cash RM 130\.25, DuitNow RM 40\.00/);
  assert.match(t, /🏪 Outlets: 4 visited, 2 ordered \(50%\)/);
  assert.match(t, /📝 No order: 3 \(Shop closed 2, Stock enough 1\)/);
  assert.match(t, /🗺️ Plan: 3\/3 \(100%\)/);
});

test('wired into the app: before check-out, and a home tile', () => {
  const html = read('index.html');
  assert.ok(html.includes('<script src="js/day-summary.js"></script>'));
  assert.ok(read('build.js').includes("'js/day-summary.js'"));
  assert.match(html, /page:'myDay', +ico:'📋', lbl:'My day'/);
  const att = read('js/attendance.js');
  assert.ok(att.includes('DaySummary.summarize('));
  assert.match(att, /function startCheckOut\(\)[\s\S]{0,400}_daySummaryFirst\(\)/, 'reps see their day before checking out');
});
