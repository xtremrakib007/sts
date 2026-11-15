const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/payslip.js');

const att = (present, extra = {}) => ({ present, totalMins: present * 480, fullDays: present, missedOut: 0, ...extra });

test('pay settings: only monthly or daily with a rate; defaults', () => {
  assert.equal(P.payProfile({}), null);
  assert.equal(P.payProfile({ pay: { type: 'weekly', rate: 100 } }), null);
  assert.equal(P.payProfile({ pay: { type: 'monthly', rate: 0 } }), null);
  assert.deepEqual(P.payProfile({ pay: { type: 'monthly', rate: '1800', allowance: 200 } }),
    { type: 'monthly', rate: 1800, allowance: 200, proRate: false, workDays: 26 });
  assert.equal(P.payProfile({ pay: { type: 'daily', rate: 70, proRate: true } }).proRate, false, 'pro-rate is for monthly pay');
  assert.equal(P.payProfile({ pay: { type: 'monthly', rate: 1, workDays: 40 } }).workDays, 26);
});

test('monthly salary, with allowance and an advance instalment', () => {
  const profile = P.payProfile({ pay: { type: 'monthly', rate: 1800, allowance: 200 } });
  const s = P.build({ month: '2026-11', attendance: att(20), profile, deductions: [{ label: 'Salary advance', amount: 300 }] });
  assert.deepEqual(s.earnings, [{ label: 'Basic salary', amount: 1800 }, { label: 'Allowance', amount: 200 }]);
  assert.equal(s.gross, 2000);
  assert.equal(s.totalDeductions, 300);
  assert.equal(s.net, 1700);
});

test('monthly salary cut for days not present (pro-rate)', () => {
  const profile = P.payProfile({ pay: { type: 'monthly', rate: 2600, proRate: true, workDays: 26 } });
  assert.equal(P.build({ month: 'm', attendance: att(13), profile }).gross, 1300);
  assert.equal(P.build({ month: 'm', attendance: att(30), profile }).gross, 2600, 'never above the salary');
  assert.equal(P.build({ month: 'm', attendance: att(13), profile }).earnings[0].label, 'Basic salary (13 of 26 days)');
});

test('daily pay: rate × days present', () => {
  const profile = P.payProfile({ pay: { type: 'daily', rate: 75.5 } });
  const s = P.build({ month: 'm', attendance: att(3), profile });
  assert.equal(s.gross, 226.5);
  assert.match(s.earnings[0].label, /3 days × 75.50/);
});

test('no pay set, or deductions above pay', () => {
  const s = P.build({ month: 'm', attendance: att(5), profile: null, deductions: [{ amount: 50 }] });
  assert.equal(s.gross, 0);
  assert.equal(s.net, 0, 'never negative');
  assert.match(s.note, /No pay set/);
});

test('advance instalments become deduction lines', () => {
  const rows = [
    { advance: { type: 'salary' }, entry: { month: '2026-11', amount: 200 }, overdue: false },
    { advance: { type: 'loan' }, entry: { month: '2026-10', amount: 100 }, overdue: true },
  ];
  assert.deepEqual(P.advanceDeductions(rows), [
    { label: 'Salary advance', amount: 200 },
    { label: 'Staff loan (from 2026-10)', amount: 100 },
  ]);
});

test('attendance CSV: header, quoting, no formulas', () => {
  const csv = P.attendanceCsv([{ date: '2026-11-15', name: 'Ali, Bin', checkInTime: '09:00', checkOutTime: '', hours: '', status: 'Working' },
    { date: '2026-11-14', name: '=HYPERLINK("x")', checkInTime: '08:55', checkOutTime: '18:00', hours: '9h 5m', status: 'Present' }]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'Date,Staff,Check in,Check out,Hours,Status');
  assert.equal(lines[1], '2026-11-15,"Ali, Bin",09:00,,,Working');
  assert.match(lines[2], /^2026-11-14,"'=HYPERLINK\(""x""\)",/);
});
