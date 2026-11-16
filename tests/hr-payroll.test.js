const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../js/hr-payroll.js');

const emp = {
  uid: 'u1', name: 'Ali', staffNo: 'S001', ic: '900510-10-1234', citizenship: 'citizen', dob: '1990-05-10', joinDate: '2024-01-01',
  pay: { type: 'monthly', rate: 2600, allowances: [{ label: 'Transport', amount: 200 }, { label: 'Phone', amount: 50, epf: false, socso: false }] },
  payMethod: 'bank', bank: { name: 'Maybank', account: '1234567890' },
  tax: { resident: true, marital: 'single' },
};

test('overtime: Employment Act rates', () => {
  const pay = { type: 'monthly', rate: 2600 }; // ORP 100, hourly 12.50
  assert.deepEqual(P.rates(pay), { orp: 100, hrp: 12.5, hours: 8 });
  assert.equal(P.overtimePay({ dayType: 'normal', hours: 2 }, pay), 37.5, '2 h × 12.50 × 1.5');
  assert.equal(P.overtimePay({ dayType: 'rest', hours: 3 }, pay), 50, 'up to half a day: ½ day');
  assert.equal(P.overtimePay({ dayType: 'rest', hours: 8 }, pay), 100, 'full day: 1 day');
  assert.equal(P.overtimePay({ dayType: 'rest', hours: 10 }, pay), 150, '+ 2 h × 12.50 × 2');
  assert.equal(P.overtimePay({ dayType: 'holiday', hours: 8 }, pay), 200, '2 days');
  assert.equal(P.overtimePay({ dayType: 'holiday', hours: 9 }, pay), 237.5, '+ 1 h × 12.50 × 3');
  assert.equal(P.overtimePay({ dayType: 'rest', hours: 8 }, { type: 'daily', rate: 80 }), 160, 'daily-paid rest day: 2 days');
  assert.equal(P.overtimePay({ dayType: 'holiday', hours: 4 }, pay, { otMethod: 'simple' }), 150, 'simple: hours × 3');
});

test('commission: flat and slabs', () => {
  const perf = { sales: 30000, delivered: 25000, collected: 20000 };
  assert.deepEqual(P.commission({ basis: 'sales', pct: 1 }, perf), { base: 30000, pct: 1, amount: 300 });
  assert.equal(P.commission({ basis: 'collected', pct: 2 }, perf).amount, 400);
  assert.equal(P.commission({ basis: 'delivered', pct: 1, slabs: [{ from: 20000, pct: 1.5 }, { from: 50000, pct: 2 }] }, perf).amount, 375);
  assert.equal(P.commission(null, perf).amount, 0);
});

test('a full payslip: allowances, OT, commission, statutory, advance', () => {
  const s = P.build({
    month: '2026-11', emp, settings: {},
    overtime: [{ dayType: 'normal', hours: 4 }], commission: 300,
    advances: [{ label: 'Salary advance', amount: 200 }],
  });
  assert.equal(s.gross, 2600 + 200 + 50 + 75 + 300);
  // EPF on basic + transport + commission = 3,100 (not phone allowance, not OT)
  assert.equal(s.wages.epf, 3100);
  assert.equal(s.statutory.epfEe, 341);
  assert.equal(s.statutory.epfEr, 403);
  // SOCSO / EIS on 3,175 (OT counts, phone allowance does not)
  assert.equal(s.wages.socso, 3175);
  assert.equal(s.statutory.socsoEe, 15.75);
  assert.equal(s.statutory.eisEe, 6.3);
  assert.ok(s.statutory.pcb >= 0);
  assert.equal(s.net, Math.round((s.gross - s.totalDeductions) * 100) / 100);
  assert.ok(s.deductions.find((d) => d.code === 'advance' && d.amount === 200));
  assert.equal(s.employerCost, Math.round((s.gross + s.statutory.epfEr + s.statutory.socsoEr + s.statutory.eisEr) * 100) / 100);
});

test('salary: ÷ 26 every month, full salary for a full month whatever its working days', () => {
  // November 2026: 25 working days; December 2026: 27 (31 days − 4 Sundays)
  assert.equal(P.monthWorkDays('2026-11'), 25);
  assert.equal(P.monthWorkDays('2026-12'), 27);
  assert.equal(P.monthWorkDays('2026-02'), 24, 'Feb 2026: 28 − 4 Sundays');
  assert.equal(P.dayRate(2600, '2026-11').rate, 100);
  assert.equal(P.dayRate(2600, '2026-12').rate, 100, '27 working days: still ÷ 26');
  assert.equal(P.build({ month: '2026-12', emp }).earnings[0].amount, 2600, 'full month = full salary');
  const s = P.build({ month: '2026-11', emp, leave: { paid: 1, unpaid: 2 } });
  const basic = s.earnings.filter((e) => e.kind === 'basic').reduce((t, e) => t + e.amount, 0);
  assert.equal(basic, 2400, '2,600 − 2 × 100');
  assert.match(s.earnings[1].label, /2 days × 100\.00/);
  // joined Mon 16 Nov: 13 working days × 100
  const joiner = P.build({ month: '2026-11', emp: { ...emp, joinDate: '2026-11-16' } });
  assert.equal(joiner.earnings[0].amount, 1300);
  assert.match(joiner.earnings[0].label, /13 days × 100\.00/);
  // joined 1 Dec... left 31 Dec is a full month; joined 2 Dec (Wed): 26 working days × 100 = capped at the salary
  assert.equal(P.build({ month: '2026-12', emp: { ...emp, joinDate: '2026-12-02' } }).earnings[0].amount, 2600);
  // other choices in HR Settings
  assert.equal(P.dayRate(2600, '2026-11', { unpaidDivisor: 'workdays' }).rate, 104);
  assert.equal(P.dayRate(3000, '2026-11', { unpaidDivisor: 30 }).rate, 100);
  assert.equal(P.dayRate(2600, '2026-11', { unpaidDivisor: 0 }).rate, 100, 'an old saved 0 means the default ÷ 26');
  assert.equal(P.monthWorkDays('2026-11', [0, 6]), 21);
  // overtime ÷ 26 (Employment Act)
  assert.equal(P.rates({ type: 'monthly', rate: 2600 }).orp, 100);
});

test('daily pay, claims untaxed, bonus as additional pay, never negative', () => {
  const d = P.build({ month: '2026-11', emp: { ...emp, pay: { type: 'daily', rate: 80 } }, present: 20, leave: { paid: 2, unpaid: 0 }, claims: [{ label: 'Fuel', amount: 120 }] });
  assert.equal(d.earnings[0].amount, 1760);
  assert.equal(d.wages.epf, 1760, 'claim not in EPF wages');
  assert.equal(d.gross, 1880);
  const b = P.build({ month: '2026-11', emp, bonus: 5000 });
  assert.equal(b.wages.pcbAdditional, 5000);
  assert.equal(b.wages.socso, 2800, 'no SOCSO on bonus');
  const neg = P.build({ month: '2026-11', emp: { ...emp, pay: { type: 'daily', rate: 10 } }, present: 1, extraDeductions: [{ label: 'Loss', amount: 500 }] });
  assert.equal(neg.net, 0);
  assert.match(neg.notes.join(' '), /more than pay/);
});

test('year to date and EA form from slips', () => {
  const slips = ['2026-01', '2026-02', '2026-03'].map((m) => P.build({ month: m, emp }));
  const ytd = P.ytdBefore(slips, '2026-03');
  assert.equal(ytd.Y, slips[0].wages.pcbNormal * 2);
  assert.equal(ytd.K, slips[0].statutory.epfEe * 2);
  const ea = P.eaForm(2026, slips, emp);
  assert.equal(ea.months, 3);
  assert.equal(ea.salary, 7800);
  assert.equal(ea.allowances, 750);
  assert.equal(ea.epf, slips[0].statutory.epfEe * 3);
});

test('files: bank list, register, statutory', () => {
  const s1 = P.build({ month: '2026-11', emp });
  const s2 = P.build({ month: '2026-11', emp: { ...emp, uid: 'u2', name: '=cmd', payMethod: 'cash' } });
  const bank = P.bankCsv([s1, s2], [emp]).split('\r\n');
  assert.equal(bank.length, 2, 'cash staff not in the bank list');
  assert.match(bank[1], /^Ali,Maybank,1234567890,/);
  assert.deepEqual(P.cashList([s1, s2]).map((c) => c.name), ['=cmd']);
  const reg = P.registerCsv([s1, s2]).split('\r\n');
  assert.equal(reg.length, 3);
  assert.match(reg[2], /^S001,'=cmd,/, 'formula-safe');
  const t = P.statutoryTotals([s1, s2]);
  assert.equal(t.epf.ee, s1.statutory.epfEe * 2);
  assert.match(P.statutoryCsv('epf', [s1], [emp]), /900510-10-1234/);
  assert.match(P.statutoryCsv('socso', [s1], [emp]).split('\r\n')[0], /Category/);
});

test('per-day allowances: rate × days worked; fuel not in EPF / SOCSO / tax', () => {
  const e = { ...emp, pay: { type: 'monthly', rate: 2000, allowances: [
    { label: 'Food allowance', amount: 10, per: 'day' },
    { label: 'Motor fuel allowance', amount: 8, per: 'day', epf: false, socso: false, pcb: false },
    { label: 'House rent allowance', amount: 300 },
  ] } };
  const s = P.build({ month: '2026-11', emp: e, present: 22 });
  assert.deepEqual(s.earnings.map((x) => [x.label, x.amount]), [
    ['Basic salary', 2000],
    ['Food allowance (22 days × 10.00)', 220],
    ['Motor fuel allowance (22 days × 8.00)', 176],
    ['House rent allowance', 300],
  ]);
  assert.equal(s.gross, 2696);
  assert.equal(s.wages.epf, 2520, 'fuel not EPF wages');
  assert.equal(s.wages.socso, 2520);
  assert.equal(s.wages.pcbNormal, 2520);
  assert.equal(P.build({ month: '2026-11', emp: e, present: 0 }).earnings.length, 2, 'no days worked: no per-day allowance');
});

test('Sundays: not counted for salary or per-day allowances; extra pay only if chosen', () => {
  const pay = { type: 'monthly', rate: 2600, allowances: [{ label: 'Food allowance', amount: 10, per: 'day' }] };
  // 22 working days + 2 Sundays at work, no Sunday pay set
  const plain = P.build({ month: '2026-11', emp: { ...emp, pay }, present: 22, restDaysWorked: 2 });
  assert.deepEqual(plain.earnings.map((x) => [x.label, x.amount]), [['Basic salary', 2600], ['Food allowance (22 days × 10.00)', 220]]);
  // 2 days' pay for each Sunday: 2 × 100 × 2 (day rate = 2,600 ÷ 26)
  const twice = P.build({ month: '2026-11', emp: { ...emp, pay: { ...pay, sundayPay: { mode: 'days', mult: 2 } } }, present: 22, restDaysWorked: 2 });
  const sun = twice.earnings.find((x) => /Sunday/.test(x.label));
  assert.equal(sun.amount, 400);
  assert.equal(sun.label, 'Sunday / rest day work (2 days × 100.00 × 2)');
  assert.equal(sun.epf, false, 'paid like overtime: no EPF');
  // a fixed amount for each Sunday
  assert.equal(P.restDayExtra({ sundayPay: { mode: 'fixed', amount: 50 } }, 3, '2026-11').amount, 150);
  // daily-paid: day rate is the daily rate
  assert.equal(P.restDayExtra({ type: 'daily', rate: 80, sundayPay: { mode: 'days', mult: 1.5 } }, 1, '2026-11').amount, 120);
  assert.equal(P.restDayExtra({}, 4, '2026-11').amount, 0, 'no extra by default');
});

test('pay preview: what a typed salary works out to', () => {
  assert.deepEqual(P.payPreview({ type: 'monthly', rate: 2600 }, '2026-11'), { workDays: 25, divisor: 26, dayRate: 100, hourly: 12.5, basic: 2600 });
  assert.deepEqual(P.payPreview({ type: 'monthly', rate: 2600 }, '2026-11', { unpaidDivisor: 'workdays' }).dayRate, 104);
  assert.deepEqual(P.payPreview({ type: 'daily', rate: 80 }, '2026-11').basic, 2000, '25 working days × 80');
});
