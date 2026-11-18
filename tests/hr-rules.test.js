// Payroll outside Malaysia: the company's own contribution and tax rules (js/hr-rules.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../js/hr-rules.js');
const P = require('../js/hr-payroll.js');
const C = require('../js/countries.js');

const emp = (rate, more = {}) => ({ uid: 'u1', name: 'A', staffNo: 'S1', dob: '1990-06-01', citizenship: 'citizen', pay: { type: 'monthly', rate }, ...more });
const slip = (code, e, more = {}) => P.build({ month: '2026-11', emp: e, settings: { payroll: 'custom', rules: R.preset(code) }, ...more });
const ded = (s) => Object.fromEntries(s.deductions.map((d) => [d.label, d.amount]));
const er = (s) => Object.fromEntries(s.employer.map((d) => [d.label, d.amount]));

test('contributions: %, ceiling, floor, only-up-to, fixed, bands, age, citizens only', () => {
  const earn = [{ kind: 'basic', amount: 20000, epf: true, pcb: true }, { kind: 'allowance', amount: 5000, epf: false, pcb: true }, { kind: 'claim', amount: 999, epf: false }];
  assert.equal(R.wageFor('basic', earn), 20000);
  assert.equal(R.wageFor('wages', earn), 20000, 'allowance not ticked');
  assert.equal(R.wageFor('gross', earn), 25000, 'claims never count');
  assert.deepEqual(R.contribution({ eePct: 12, erPct: 12, wageMax: 15000, base: 'basic' }, earn), { ee: 1800, er: 1800, wage: 20000 });
  assert.equal(R.contribution({ eePct: 0.75, erPct: 3.25, onlyUpTo: 21000, base: 'gross' }, earn).ee, 0, 'gross above 21,000: no ESI');
  assert.equal(R.contribution({ eePct: 5, wageMin: 30000, base: 'gross' }, earn).ee, 0, 'below the floor');
  assert.deepEqual(R.contribution({ eeFixed: 370, erFixed: 1850 }, earn), { ee: 370, er: 1850, wage: 20000 });
  assert.equal(R.contribution({ base: 'gross', bands: [{ upTo: 7500, ee: 0 }, { upTo: 10000, ee: 175 }, { ee: 200 }] }, earn).ee, 200);
  assert.equal(R.contribution({ base: 'gross', bands: [{ upTo: 7500, ee: 0 }, { upTo: 30000, ee: 175 }, { ee: 200 }] }, earn).ee, 175);
  const cpf = { base: 'wages', ageRates: [{ upToAge: 55, eePct: 20, erPct: 17 }, { upToAge: 60, eePct: 18, erPct: 16 }, { eePct: 5, erPct: 7.5 }] };
  assert.equal(R.contribution(cpf, earn, { dob: '1990-01-01' }, '2026-11').ee, 4000, '36: 20%');
  assert.equal(R.contribution(cpf, earn, { dob: '1968-01-01' }, '2026-11').ee, 3600, '58: 18%');
  assert.equal(R.contribution(cpf, earn, { dob: '1950-01-01' }, '2026-11').ee, 1000, '76: 5%');
  assert.equal(R.contribution({ eePct: 10, localOnly: true }, earn, { citizenship: 'foreign' }).ee, 0);
  assert.equal(R.contribution({ eePct: 10, ageMax: 59 }, earn, { dob: '1960-01-01' }, '2026-11').ee, 0, '66: past the age limit');
  assert.equal(R.contribution({ id: 'x', eePct: 10 }, earn, { exempt: ['x'] }).ee, 0, 'employee not covered');
  assert.equal(R.contribution({ eePct: 1, erPct: 0.25, wageMax: 4500, erMin: 2 }, [{ kind: 'basic', amount: 500, epf: true }]).er, 2, 'at least 2');
});

test('income tax: yearly bands, reliefs, rebate, cess, bonus', () => {
  const tax = { bands: [{ upTo: 100000, pct: 0 }, { upTo: 200000, pct: 10 }, { pct: 20 }] };
  assert.equal(R.yearlyTax(tax, 250000), 10000 + 10000);
  assert.equal(R.yearlyTax({ ...tax, reliefFixed: 50000 }, 250000), 10000);
  assert.equal(R.yearlyTax({ ...tax, reliefPct: 50, reliefMax: 20000 }, 250000), 16000, '50% capped at 20,000');
  assert.equal(R.yearlyTax({ ...tax, rebateUpTo: 200000 }, 200000), 0);
  assert.equal(R.yearlyTax({ ...tax, cessPct: 4 }, 250000), 20800);
  assert.equal(R.monthlyTax(tax, 250000 / 12), 1666.67);
  assert.equal(R.monthlyTax(tax, 10000, 50000), 166.67 + 5000, 'bonus adds the extra tax it brings to the year (7,000 − 2,000)');
});

test('Bangladesh preset: ⅓ salary exemption, 350,000 tax-free', () => {
  const s = slip('BD', emp(50000, { pay: { type: 'monthly', rate: 50000, allowances: [{ label: 'House rent', amount: 20000 }] } }));
  // 840,000 a year − 280,000 (⅓) = 560,000: 100,000 × 5% + 110,000 × 10% = 16,000 a year
  assert.deepEqual(ded(s), { 'Income tax (TDS)': 1333.33 });
  assert.deepEqual(s.employer, [], 'provident fund is off until the company turns it on');
  assert.equal(s.net, 70000 - 1333.33);
});

test('India preset: EPF on basic up to 15,000, ESI up to 21,000, professional tax, rebate to 12 lakh', () => {
  const low = slip('IN', emp(18000));
  assert.deepEqual(ded(low), { EPF: 1800, ESI: 135, 'Professional tax': 200 });
  assert.deepEqual(er(low), { EPF: 1800, ESI: 585 });
  const mid = slip('IN', emp(100000)); // 12 lakh − 75,000 = 11.25 lakh: rebate, no tax
  assert.equal(mid.tax.amount, 0);
  const high = slip('IN', emp(200000)); // 24 lakh − 75,000 = 23.25 lakh
  const yearly = (20000 + 40000 + 60000 + 80000 + 81250) * 1.04;
  assert.equal(high.tax.amount, Math.round(yearly / 12 * 100) / 100);
});

test('Singapore preset: CPF by age with the 8,000 ceiling, SDL, no tax', () => {
  const s = slip('SG', emp(10000));
  assert.deepEqual(ded(s), { CPF: 1600 });
  assert.deepEqual(er(s), { CPF: 1360, SDL: 11.25 });
  assert.deepEqual(ded(slip('SG', emp(5000, { dob: '1968-03-01' }))), { CPF: 900 }, '58: 18%');
  assert.deepEqual(ded(slip('SG', emp(5000, { citizenship: 'foreign' }))), {}, 'no CPF for foreigners');
  assert.equal(er(slip('SG', emp(600, { citizenship: 'foreign' }))).SDL, 2, 'SDL at least 2');
});

test('Nepal, Pakistan and Thailand presets', () => {
  const np = slip('NP', emp(50000, { pay: { type: 'monthly', rate: 50000, allowances: [{ label: 'Allowance', amount: 20000 }] } }));
  assert.deepEqual(ded(np), { 'Social Security Fund': 5500, 'Income tax': 3316.67 });
  assert.deepEqual(er(np), { 'Social Security Fund': 10000 });
  const pk = slip('PK', emp(70000));
  assert.deepEqual(ded(pk), { EOBI: 370, 'Income tax': 200 }, '840,000 a year: 1% above 600,000');
  const th = slip('TH', emp(70000));
  assert.deepEqual(ded(th), { 'Social Security': 875, 'Withholding tax': 4410.42 });
});

test('a rules payslip has the same shape every screen reads; files list each rule', () => {
  const cfg = { payroll: 'custom', rules: R.preset('IN') };
  const a = P.build({ month: '2026-11', emp: emp(18000), settings: cfg });
  const b = P.build({ month: '2026-11', emp: emp(60000, { uid: 'u2', name: 'B', staffNo: 'S2' }), settings: cfg });
  assert.equal(a.statutory.epfEe, 0);
  assert.ok(P.ruleSlips([a]));
  assert.ok(!P.ruleSlips([P.build({ month: '2026-11', emp: emp(2600) })]), 'a Malaysian slip');
  const t = P.ruleTotals([a, b]);
  assert.deepEqual(t.contributions.map((c) => [c.name, c.ee, c.er, c.people]), [['EPF', 3600, 3600, 2], ['ESI', 135, 585, 1], ['Professional tax', 400, 0, 2]]);
  const reg = P.registerCsv([a, b]).split('\r\n');
  assert.match(reg[0], /EPF \(employee\),ESI \(employee\),Professional tax \(employee\),Income tax \(TDS\)/);
  assert.match(P.contributionsCsv([a, b], []).split('\r\n')[1], /^S1,.*,1800\.00,1800\.00,18000\.00,135\.00,585\.00/);
  const ea = P.eaForm(2026, [a], emp(18000));
  assert.ok(ea.rules);
  assert.match(P.eaHtml(ea, { company: { name: 'Co' }, employee: emp(18000) }), /YEARLY PAY STATEMENT[\s\S]*EPF — employee share/);
  assert.match(P.slipHtml(a, {}), /Professional tax/);
});

test('no rules set: pay with a reminder; rest days and overtime follow the country', () => {
  const s = P.build({ month: '2026-11', emp: emp(30000), settings: { payroll: 'custom' } });
  assert.equal(s.net, 30000);
  assert.match(s.notes.join(' '), /HR Settings → Deductions/);
  // Outside Malaysia overtime is hours × rate × multiplier by default (no Employment Act day rules)
  assert.equal(P.overtimePay({ dayType: 'rest', hours: 8 }, { type: 'monthly', rate: 2600 }, { payroll: 'custom' }), 200, '8 h × 12.50 × 2');
  assert.equal(P.overtimePay({ dayType: 'rest', hours: 8 }, { type: 'monthly', rate: 2600 }, {}), 100, 'Malaysia: Employment Act, 1 day');
  assert.ok(R.usesRules({}, C.make('BD')));
  assert.ok(!R.usesRules({}, C.make('MY')));
  assert.deepEqual(C.make('BD').restDays, [5], 'Bangladesh rests on Friday');
});

test('every preset is complete and says to check the official rates', () => {
  for (const code of ['BD', 'IN', 'SG', 'NP', 'PK', 'TH']) {
    const p = R.preset(code);
    assert.ok(p.note, code);
    assert.ok(p.contributions.length, code);
    for (const c of p.contributions) assert.ok(c.id && c.name, `${code} ${c.name}`);
    if (p.tax) assert.equal(p.tax.bands[p.tax.bands.length - 1].upTo, undefined, `${code}: the last band has no top`);
  }
  assert.deepEqual(R.preset('KE'), { contributions: [], tax: null }, 'any other country starts empty');
});

test('a rules payslip shows the member number, not EPF / SOCSO', () => {
  const s = slip('IN', emp(18000));
  const html = P.slipHtml(s, { employee: { epf: { no: 'E1' }, socsoNo: 'S9', memberNo: 'UAN-1' } });
  assert.match(html, /Member no:<\/span> UAN-1/);
  assert.doesNotMatch(html, /EPF no|SOCSO no/);
  assert.match(P.slipHtml(P.build({ month: '2026-11', emp: emp(2600) }), { employee: { epf: { no: 'E1' } } }), /EPF no:<\/span> E1/, 'Malaysia unchanged');
});
