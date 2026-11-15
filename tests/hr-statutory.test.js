const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../js/hr-statutory.js');

const citizen = { citizenship: 'citizen', dob: '1990-05-10' };

test('rounding helpers follow LHDN', () => {
  assert.equal(S.trunc2(123.4534), 123.45);
  assert.equal(S.up5(287.02), 287.05);
  assert.equal(S.up5(152.06), 152.1);
  assert.equal(S.up5(110), 110);
  assert.equal(S.up5(108.2), 108.2);
});

test('EPF: Third Schedule bands, rounded up to the ringgit', () => {
  // Matches LHDN's examples: RM5,500 → 605; RM2,400 → 264; RM2,850 → 315; RM6,000 → 660
  assert.equal(S.epf(5500, citizen, '2026-04').ee, 605);
  assert.equal(S.epf(2400, citizen, '2026-04').ee, 264);
  assert.equal(S.epf(2850, citizen, '2026-04').ee, 315);
  assert.equal(S.epf(6000, citizen, '2026-04').ee, 660);
  // employer 13% up to RM5,000, 12% above
  assert.deepEqual([S.epf(5000, citizen).er, S.epf(5000, citizen).ee], [650, 550]);
  assert.deepEqual([S.epf(5000.01, citizen).er, S.epf(5000.01, citizen).ee], [612, 561], 'band 5,000.01 – 5,100');
  assert.equal(S.epfBandTop(1500.01), 1520);
  assert.equal(S.epf(1700, citizen).er, 221);
  assert.equal(S.epf(1700, citizen).ee, 187);
  assert.equal(S.epf(25000.5, citizen).ee, 2751, 'above RM20,000: exact wage, rounded up');
  assert.equal(S.epf(8, citizen).ee, 0, 'up to RM10: nil');
});

test('EPF: 60 and over, foreign workers, voluntary rate, exempt', () => {
  const senior = { citizenship: 'citizen', dob: '1965-03-01' };
  assert.deepEqual([S.epf(3000, senior, '2026-04').ee, S.epf(3000, senior, '2026-04').er], [0, 120]);
  assert.deepEqual([S.epf(3000, senior, '2025-02').ee, S.epf(3000, senior, '2025-02').er], [330, 390], 'still 59');
  const foreign = { citizenship: 'foreign', dob: '1995-01-01' };
  assert.deepEqual([S.epf(2000, foreign, '2026-04').ee, S.epf(2000, foreign, '2026-04').er], [40, 40]);
  assert.equal(S.epf(2000, { ...citizen, epf: { eeRate: 15 } }, '2026-04').ee, 300);
  assert.equal(S.epf(2000, { ...citizen, epf: { exempt: true } }).ee, 0);
});

test('SOCSO and EIS: bands, ceiling RM6,000, categories', () => {
  // Above the ceiling: PERKESO's published maximums
  assert.deepEqual(S.socso(8000, citizen, '2026-04'), { ee: 29.75, er: 104.15, category: 1 });
  assert.deepEqual(S.socso(6000, citizen, '2026-04'), { ee: 29.75, er: 104.15, category: 1 });
  assert.deepEqual(S.eis(8000, citizen, '2026-04'), { ee: 11.9, er: 11.9 });
  // Common wages
  assert.deepEqual(S.socso(1500, citizen, '2026-04'), { ee: 7.25, er: 25.4, category: 1 });
  assert.deepEqual(S.socso(1700, citizen, '2026-04'), { ee: 8.25, er: 28.9, category: 1 });
  assert.deepEqual(S.eis(1500, citizen, '2026-04'), { ee: 2.9, er: 2.9 });
  assert.deepEqual(S.socsoBand(1500.01, 6000), [1500, 1600]);
  // 60+: injury only, employer pays; no EIS
  const senior = { citizenship: 'citizen', dob: '1960-01-01' };
  assert.deepEqual(S.socso(8000, senior, '2026-04'), { ee: 0, er: 74.4, category: 2 });
  assert.deepEqual(S.eis(3000, senior, '2026-04'), { ee: 0, er: 0 });
  assert.equal(S.socsoCategory({ ...senior, socsoBefore60: true }, '2026-04'), 1);
  // foreign worker: SOCSO by setting, no EIS
  const foreign = { citizenship: 'foreign', dob: '1995-01-01' };
  assert.equal(S.socso(2000, foreign, '2026-04').category, 1);
  assert.equal(S.socso(2000, foreign, '2026-04', { socso: { foreignCategory: 2 } }).ee, 0);
  assert.deepEqual(S.eis(2000, foreign, '2026-04'), { ee: 0, er: 0 });
  assert.equal(S.socso(2000, { ...citizen, socsoCategory: 'none' }).er, 0);
});

test('PCB: tax table', () => {
  assert.equal(S.annualTax(5000, 1), 0);
  assert.equal(S.annualTax(20000, 1), 0, '150 tax less 400 rebate');
  assert.equal(S.annualTax(47000.07, 3), 1320);
  assert.equal(S.annualTax(54650, 3), 2011.5);
  assert.equal(S.annualTax(150000, 1), 21900);
  assert.equal(S.pcbCategory({ marital: 'single' }), 1);
  assert.equal(S.pcbCategory({ marital: 'married', spouseWorking: false }), 2);
  assert.equal(S.pcbCategory({ marital: 'married', spouseWorking: true }), 3);
});

// LHDN 2026 specification, Exhibit 5: married, wife working, 3 children,
// RM5,500 a month with RM605 EPF, RM8,250 bonus (EPF 908) in April.
const tax = { resident: true, marital: 'married', spouseWorking: true, children: 3 };
test('PCB: LHDN worked example — January to March', () => {
  const jan = S.pcb({ month: '2025-01', tax, Y1: 5500, K1: 605 });
  assert.equal(jan.P, 47000.07);
  assert.equal(jan.pcb, 110);
  const feb = S.pcb({ month: '2025-02', tax, Y1: 5500, K1: 605, ytd: { Y: 5500, K: 605, X: 110 } });
  assert.equal(feb.P, 47000);
  assert.equal(feb.pcb, 110);
  const mar = S.pcb({ month: '2025-03', tax, Y1: 5500, K1: 605, LP1: 300, ytd: { Y: 11000, K: 1210, X: 220 } });
  assert.equal(mar.P, 46700.07);
  assert.equal(mar.pcb, 108.2);
});

test('PCB: LHDN worked example — April with a bonus', () => {
  const apr = S.pcb({ month: '2025-04', tax, Y1: 5500, K1: 605, Yt: 8250, Kt: 908, LP1: 300, ytd: { Y: 16500, K: 1815, X: 328.2, LP: 300 } });
  assert.equal(apr.normal, 106.2);
  assert.equal(apr.P, 54650);
  assert.equal(apr.additional, 727.5);
  assert.equal(apr.pcb, 833.7);
});

test('PCB: small amounts, zakat, non-resident', () => {
  const low = S.pcb({ month: '2026-01', tax: { resident: true, marital: 'single' }, Y1: 1700, K1: 187 });
  assert.equal(low.pcb, 0, 'low pay: no tax');
  const z = S.pcb({ month: '2026-01', tax: { resident: true, marital: 'single' }, Y1: 6000, K1: 660, zakat: 50 });
  const noZ = S.pcb({ month: '2026-01', tax: { resident: true, marital: 'single' }, Y1: 6000, K1: 660 });
  assert.equal(sen(noZ.pcb - z.pcb), 50);
  assert.equal(S.pcb({ month: '2026-01', tax: { resident: false }, Y1: 3000 }).pcb, 900, 'LHDN: 30% for non-residents');
});
const sen = (n) => Math.round(n * 100) / 100;
