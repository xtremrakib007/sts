const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../js/hr-leave.js');

const pol = { restDays: [0], holidays: ['2026-12-25'] };

test('entitlement by years of service (Employment Act)', () => {
  const e = (join) => ({ joinDate: join });
  assert.equal(L.entitlement('annual', e('2025-01-01'), 2026), 8);
  assert.equal(L.entitlement('annual', e('2023-06-01'), 2026), 12, '3 years by year end');
  assert.equal(L.entitlement('annual', e('2018-01-01'), 2026), 16);
  assert.equal(L.entitlement('sick', e('2018-01-01'), 2026), 22);
  assert.equal(L.entitlement('hospital', e('2025-01-01'), 2026), 60);
  assert.equal(L.entitlement('unpaid', e('2025-01-01'), 2026), null);
  assert.equal(L.entitlement('maternity', { ...e('2020-01-01'), gender: 'male' }, 2026), 0);
  assert.equal(L.entitlement('paternity', { ...e('2020-01-01'), gender: 'male' }, 2026), 7);
});

test('annual leave pro-rated in the joining year', () => {
  assert.equal(L.entitlement('annual', { joinDate: '2026-07-01' }, 2026), 4, '6 months of 8 days');
  assert.equal(L.entitlement('annual', { joinDate: '2026-10-15' }, 2026), 2, '3 months: 2 days');
  assert.equal(L.entitlement('annual', { joinDate: '2027-01-05' }, 2026), 0);
});

test('day count skips rest days and public holidays; half days', () => {
  // 21 Dec 2026 (Mon) – 27 Dec (Sun): 25th is Christmas, 27th Sunday
  assert.equal(L.countDays({ type: 'annual', from: '2026-12-21', to: '2026-12-27' }, pol), 5);
  assert.equal(L.countDays({ type: 'annual', from: '2026-12-22', to: '2026-12-22', half: 'am' }, pol), 0.5);
  assert.equal(L.countDays({ type: 'annual', from: '2026-12-26', to: '2026-12-26' }, { ...pol, halfDayDays: [6] }), 0.5, 'Saturday half day');
  assert.equal(L.countDays({ type: 'maternity', from: '2026-12-01', to: '2026-12-10' }, pol), 10, 'calendar days');
  assert.equal(L.workingDays('2026-11', pol), 25, 'Nov 2026 has 5 Sundays');
});

test('balances with carry forward, taken and pending', () => {
  const emp = { uid: 'a', joinDate: '2020-01-01' };
  const reqs = [
    { uid: 'a', type: 'annual', from: '2025-03-02', to: '2025-03-02', days: 10, status: 'approved' },
    { uid: 'a', type: 'annual', from: '2026-02-02', days: 3, status: 'approved' },
    { uid: 'a', type: 'annual', from: '2026-05-04', days: 2, status: 'pending' },
    { uid: 'a', type: 'sick', from: '2026-03-03', days: 2, status: 'approved' },
    { uid: 'a', type: 'annual', from: '2026-06-01', days: 4, status: 'rejected' },
  ];
  const b = L.balances(emp, reqs, 2026, pol);
  assert.deepEqual(b.annual, { entitled: 16, carried: 5, taken: 3, pending: 2, balance: 18 });
  assert.equal(b.sick.balance, 20);
  assert.equal(L.balances({ ...emp, carryForward: { 2026: 2 } }, reqs, 2026, pol).annual.carried, 2, 'set by admin');
});

test('validation: dates, clashes, not enough leave', () => {
  const emp = { uid: 'a', joinDate: '2026-01-01' };
  const existing = [{ uid: 'a', type: 'annual', from: '2026-03-02', to: '2026-03-03', days: 2, status: 'approved' }];
  assert.equal(L.validate({ uid: 'a', type: 'annual', from: '2026-03-03' }, emp, existing, pol).startsWith('You already have'), true);
  assert.equal(L.validate({ uid: 'a', type: 'annual', from: '2026-03-10', to: '2026-03-09' }, emp, existing, pol), 'The last day is before the first day');
  assert.match(L.validate({ uid: 'a', type: 'annual', from: '2026-04-01', to: '2026-04-30' }, emp, existing, pol), /Not enough annual leave: 6 day/);
  assert.equal(L.validate({ uid: 'a', type: 'annual', from: '2026-04-01', to: '2026-04-02' }, emp, existing, pol), '');
  assert.equal(L.validate({ uid: 'a', type: 'unpaid', from: '2026-04-01', to: '2026-04-30' }, emp, existing, pol), '', 'unpaid: no limit');
  assert.match(L.validate({ uid: 'a', type: 'annual', from: '2026-12-27', to: '2026-12-27' }, emp, existing, pol), /rest days/);
});

test('leave in a payroll month, across months', () => {
  const reqs = [
    { type: 'unpaid', from: '2026-10-29', to: '2026-11-03', status: 'approved' }, // Thu – Tue: Nov 2 – 3 + Nov 1 is Sunday
    { type: 'annual', from: '2026-11-10', to: '2026-11-11', status: 'approved' },
    { type: 'sick', from: '2026-11-12', status: 'pending' },
  ];
  assert.deepEqual(L.monthLeave(reqs, '2026-11', pol), { paid: 2, unpaid: 2 });
  assert.deepEqual(L.monthLeave(reqs, '2026-10', pol), { paid: 0, unpaid: 3 }, '29, 30, 31 Oct');
  const cal = L.calendar(reqs, '2026-11');
  assert.equal(cal['2026-11-12'].length, 1);
  assert.equal(Object.keys(cal).length, 30);
});
