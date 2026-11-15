const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/rep-reports.js');

const reps = [{ uid: 'a', name: 'Ali' }, { uid: 'b', name: 'Bala' }, { uid: 'c', name: 'Chong' }];
// Times in Malaysia (+08:00), whatever zone the test runs in.
const at = (h, m) => new Date(`2026-11-15T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+08:00`).toISOString();
const orders = [
  { id: 'ORD-1', createdBy: 'a', date: '2026-11-15', total: 100, status: 'Delivered', outletId: 'o1', createdAt: at(10, 5) },
  { id: 'ORD-2', createdBy: 'a', date: '2026-11-15', total: 50, status: 'Pending', outletId: 'o2', createdAt: at(11, 30) },
  { id: 'ORD-3', createdBy: 'a', date: '2026-11-15', total: 999, status: 'Cancelled', outletId: 'o3', createdAt: at(12, 0) },
  { id: 'ORD-4', createdBy: 'b', date: '2026-11-14', total: 300, status: 'Confirmed', outletId: 'o4', createdAt: at(9, 0) },
  { id: 'ORD-5', createdBy: 'b', date: '2026-10-01', total: 5000, status: 'Delivered', outletId: 'o4' }, // outside the period
];
const collections = [{ createdBy: 'a', date: '2026-11-15', amount: 80, mode: 'Cash', outletId: 'o1', createdAt: at(10, 10) }];
const visits = [
  { createdBy: 'a', date: '2026-11-15', reason: 'Owner away', outletId: 'o5', outletName: 'Kedai Lima', createdAt: { seconds: Date.parse(at(9, 40)) / 1000 } },
  { createdBy: 'a', date: '2026-11-15', reason: 'Stock full', outletId: 'o1', createdAt: at(15, 0) },
];
const attendance = [
  { userId: 'a', date: '2026-11-15', checkInTime: '08:55', checkOutTime: '17:30' },
  { userId: 'a', date: '2026-11-14', checkInTime: '09:00' },
  { userId: 'b', date: '2026-11-14', checkInTime: '09:10', checkOutTime: '18:00' },
];

test('rep performance for a period, best sales first', () => {
  const rows = R.performance({ reps, orders, collections, visits, attendance, from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(rows.map((r) => r.rep.uid), ['b', 'a', 'c']);
  const a = rows.find((r) => r.rep.uid === 'a');
  assert.deepEqual(
    { orders: a.orders, cancelled: a.cancelled, sales: a.sales, delivered: a.delivered, avgOrder: a.avgOrder, collected: a.collected,
      noOrderVisits: a.noOrderVisits, outlets: a.outlets, daysWorked: a.daysWorked, strikeRate: a.strikeRate },
    { orders: 2, cancelled: 1, sales: 150, delivered: 100, avgOrder: 75, collected: 80, noOrderVisits: 2, outlets: 3, daysWorked: 2, strikeRate: 50 },
  );
  const c = rows.find((r) => r.rep.uid === 'c');
  assert.equal(c.strikeRate, null, 'no calls: no strike rate');
  assert.equal(rows.find((r) => r.rep.uid === 'b').sales, 300, 'October order not counted');
});

test('a rep\'s day in time order', () => {
  const ev = R.timeline({ uid: 'a', date: '2026-11-15', orders, collections, visits, attendance, outletName: (id) => ({ o1: 'Kedai Satu', o2: 'Kedai Dua', o3: 'Kedai Tiga' })[id] });
  assert.deepEqual(ev.map((e) => [e.time, e.kind, e.title]), [
    ['08:55', 'checkin', 'Checked in'],
    ['09:40', 'visit', 'Kedai Lima'],
    ['10:05', 'order', 'Kedai Satu'],
    ['10:10', 'collection', 'Kedai Satu'],
    ['11:30', 'order', 'Kedai Dua'],
    ['12:00', 'cancelled', 'Kedai Tiga'],
    ['15:00', 'visit', 'Kedai Satu'],
    ['17:30', 'checkout', 'Checked out'],
  ]);
  assert.deepEqual(R.daySummary(ev), { orders: 2, sales: 150, visits: 2, collected: 80, first: '08:55', last: '17:30' });
});

test('events without a time go last; times from any createdAt shape', () => {
  const ev = R.timeline({ uid: 'b', date: '2026-11-14', orders: [{ createdBy: 'b', date: '2026-11-14', total: 1, outletName: 'X' }], attendance });
  assert.deepEqual(ev.map((e) => e.kind), ['checkin', 'checkout', 'order']);
  assert.equal(R.timeOf({}), '');
  assert.equal(R.timeOf({ createdAt: { toMillis: () => Date.parse('2026-01-01T07:05:00+08:00') } }), '07:05');
  assert.equal(R.timeOf({ createdAt: Date.parse('2026-01-01T23:59:00+08:00') }), '23:59');
  assert.equal(R.timeOf({ createdAt: '2026-01-01T16:30:00Z' }), '00:30', 'UTC afternoon is past midnight in Malaysia');
});
