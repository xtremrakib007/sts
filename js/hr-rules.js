// ═══════════════ HR: DEDUCTION RULES FOR ANY COUNTRY ═══════════════
// Companies outside Malaysia set their own contributions and income tax in
// HR Settings (config/hr → rules); Malaysia keeps the exact EPF / SOCSO /
// EIS / PCB of js/hr-statutory.js. Ready-made presets fill in the rules for
// Bangladesh, India, Singapore, Nepal, Pakistan and Thailand: they are
// starting points, to be checked against the official rates each year.
// Used by js/hr-payroll.js; tested in tests/hr-rules.test.js.
//
// rules = {
//   contributions: [{
//     id, name,                      e.g. 'pf', 'Provident fund'
//     base: 'basic'|'wages'|'gross', what counts: basic pay only; pay that counts
//                                    for contributions (allowances ticked, not
//                                    overtime or claims); everything except claims
//     eePct, erPct,                  employee / employer % of that wage
//     wageMax,                       wage ceiling (contribution on at most this)
//     wageMin,                       wage floor (contribution on at least this)
//     onlyUpTo,                      only when the wage is at most this (India's ESI)
//     ageRates: [{ upToAge, eePct, erPct }],  rates by age (Singapore's CPF)
//     bands: [{ upTo, ee, er }],     a fixed amount by wage band instead of % (professional tax)
//     eeFixed, erFixed,              a fixed amount every month (Pakistan's EOBI)
//     erMin,                         employer's least amount (Singapore's SDL)
//     ageMin, ageMax,                who pays: age limits
//     localOnly,                     citizens and permanent residents only
//     taxDeductible,                 the employee's share lowers taxable pay
//   }],
//   tax: {
//     name,                          e.g. 'Income tax (TDS)'
//     bands: [{ upTo, pct }],        yearly bands; the last one has no upTo
//     reliefFixed,                   yearly allowance taken off
//     reliefPct, reliefMax,          plus a share of income, at most reliefMax
//     rebateUpTo,                    no tax when yearly taxable pay is at most this
//     cessPct,                       added on top of the tax (India's 4% cess)
//     localOnly,
//   } | null
// }
// Tax is worked out on the year: this month's taxable pay × 12, less reliefs,
// through the bands, then ÷ 12. Additional pay (bonus) adds its own tax on top.
(function (root) {
  'use strict';
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;

  const PRESETS = {
    BD: {
      note: 'Bangladesh, income year 2025–26: tax-free 350,000; salary exemption ⅓ of income up to 450,000. Provident fund only if the company has one.',
      contributions: [
        { id: 'pf', name: 'Provident fund', base: 'basic', eePct: 10, erPct: 10, taxDeductible: false, off: true },
      ],
      tax: {
        name: 'Income tax (TDS)', reliefPct: 100 / 3, reliefMax: 450000,
        bands: [{ upTo: 350000, pct: 0 }, { upTo: 450000, pct: 5 }, { upTo: 850000, pct: 10 }, { upTo: 1350000, pct: 15 },
          { upTo: 1850000, pct: 20 }, { upTo: 3850000, pct: 25 }, { pct: 30 }],
      },
    },
    IN: {
      note: 'India, FY 2025–26 new regime: standard deduction 75,000, no tax up to 12 lakh (rebate), 4% cess. EPF on basic up to 15,000; ESI when gross pay is 21,000 or less. Professional tax: Maharashtra slabs — set your state\'s.',
      contributions: [
        { id: 'epf', name: 'EPF', base: 'basic', eePct: 12, erPct: 12, wageMax: 15000 },
        { id: 'esi', name: 'ESI', base: 'gross', eePct: 0.75, erPct: 3.25, onlyUpTo: 21000 },
        { id: 'pt', name: 'Professional tax', base: 'gross', bands: [{ upTo: 7500, ee: 0 }, { upTo: 10000, ee: 175 }, { ee: 200 }] },
      ],
      tax: {
        name: 'Income tax (TDS)', reliefFixed: 75000, rebateUpTo: 1200000, cessPct: 4,
        bands: [{ upTo: 400000, pct: 0 }, { upTo: 800000, pct: 5 }, { upTo: 1200000, pct: 10 }, { upTo: 1600000, pct: 15 },
          { upTo: 2000000, pct: 20 }, { upTo: 2400000, pct: 25 }, { pct: 30 }],
      },
    },
    SG: {
      note: 'Singapore, 2026: CPF for citizens and PRs by age, ordinary wage ceiling 8,000; SDL 0.25% (at least 2) on the first 4,500. Income tax is not deducted from salary.',
      contributions: [
        { id: 'cpf', name: 'CPF', base: 'wages', wageMax: 8000, localOnly: true, wageMin: 50.01,
          ageRates: [{ upToAge: 55, eePct: 20, erPct: 17 }, { upToAge: 60, eePct: 18, erPct: 16 }, { upToAge: 65, eePct: 12.5, erPct: 12.5 },
            { upToAge: 70, eePct: 7.5, erPct: 9 }, { eePct: 5, erPct: 7.5 }] },
        { id: 'sdl', name: 'SDL', base: 'gross', eePct: 0, erPct: 0.25, wageMax: 4500, erMin: 2 },
      ],
      tax: null,
    },
    NP: {
      note: 'Nepal, FY 2082/83: SSF 11% employee + 20% employer on basic; income tax for a single person (first band 1%).',
      contributions: [
        { id: 'ssf', name: 'Social Security Fund', base: 'basic', eePct: 11, erPct: 20, taxDeductible: true },
      ],
      tax: {
        name: 'Income tax',
        bands: [{ upTo: 500000, pct: 1 }, { upTo: 700000, pct: 10 }, { upTo: 1000000, pct: 20 }, { upTo: 2000000, pct: 30 },
          { upTo: 5000000, pct: 36 }, { pct: 39 }],
      },
    },
    PK: {
      note: 'Pakistan, tax year 2026 salaried slabs; EOBI on the minimum wage (37,000): employee 1%, employer 5%.',
      contributions: [
        { id: 'eobi', name: 'EOBI', base: 'gross', eeFixed: 370, erFixed: 1850 },
      ],
      tax: {
        name: 'Income tax',
        bands: [{ upTo: 600000, pct: 0 }, { upTo: 1200000, pct: 1 }, { upTo: 2200000, pct: 11 }, { upTo: 3200000, pct: 23 },
          { upTo: 4100000, pct: 30 }, { pct: 35 }],
      },
    },
    TH: {
      note: 'Thailand, 2026: Social Security 5% + 5% on wages 1,650–17,500; income tax with 50% expenses (up to 100,000) and the 60,000 personal allowance.',
      contributions: [
        { id: 'sso', name: 'Social Security', base: 'wages', eePct: 5, erPct: 5, wageMin: 1650, wageMax: 17500, taxDeductible: true },
      ],
      tax: {
        name: 'Withholding tax', reliefFixed: 60000, reliefPct: 50, reliefMax: 100000,
        bands: [{ upTo: 150000, pct: 0 }, { upTo: 300000, pct: 5 }, { upTo: 500000, pct: 10 }, { upTo: 750000, pct: 15 },
          { upTo: 1000000, pct: 20 }, { upTo: 2000000, pct: 25 }, { upTo: 5000000, pct: 30 }, { pct: 35 }],
      },
    },
  };

  /** A copy of the country's preset, or empty rules. */
  function preset(code) {
    const p = PRESETS[code];
    return JSON.parse(JSON.stringify(p ? { contributions: p.contributions, tax: p.tax, note: p.note, country: code } : { contributions: [], tax: null }));
  }

  /** Age in whole years at the end of the month ('YYYY-MM'). */
  function ageAt(dob, month) {
    if (!dob || !month) return null;
    const [y, m] = month.split('-').map(Number);
    const [by, bm] = String(dob).split('-').map(Number);
    if (!by) return null;
    return y - by - (m < (bm || 1) ? 1 : 0);
  }
  const isLocal = (emp) => (emp.citizenship || 'citizen') !== 'foreign';

  /** The wage a contribution is worked out on. */
  function wageFor(base, earnings) {
    const list = (earnings || []).filter((e) => e.kind !== 'claim' && (base === 'gross' || (base === 'basic' ? e.kind === 'basic' : e.epf)));
    return r2(list.reduce((s, e) => s + num(e.amount), 0));
  }

  /** One contribution for one employee and month: { ee, er, wage }. */
  function contribution(rule, earnings, emp = {}, month) {
    const none = { ee: 0, er: 0, wage: 0 };
    if (!rule || rule.off) return none;
    if ((emp.exempt || []).includes(rule.id)) return none;
    if (rule.localOnly && !isLocal(emp)) return none;
    const age = ageAt(emp.dob, month);
    if (age != null && ((rule.ageMin && age < num(rule.ageMin)) || (rule.ageMax && age > num(rule.ageMax)))) return none;
    const wage = wageFor(rule.base || 'wages', earnings);
    if (wage <= 0) return none;
    if (rule.onlyUpTo && wage > num(rule.onlyUpTo)) return { ...none, wage };
    if (rule.wageMin && wage < num(rule.wageMin)) return { ...none, wage };
    if (rule.eeFixed || rule.erFixed) return { ee: r2(rule.eeFixed), er: r2(rule.erFixed), wage };
    if (Array.isArray(rule.bands) && rule.bands.length) {
      const b = rule.bands.find((x) => x.upTo == null || x.upTo === '' || wage <= num(x.upTo)) || rule.bands[rule.bands.length - 1];
      return { ee: r2(b.ee), er: r2(b.er), wage };
    }
    let ee = num(rule.eePct), er = num(rule.erPct);
    if (Array.isArray(rule.ageRates) && rule.ageRates.length) {
      const a = age == null ? 0 : age;
      const band = rule.ageRates.find((x) => x.upToAge == null || x.upToAge === '' || a <= num(x.upToAge)) || rule.ageRates[rule.ageRates.length - 1];
      ee = num(band.eePct); er = num(band.erPct);
    }
    const on = rule.wageMax ? Math.min(wage, num(rule.wageMax)) : wage;
    let erAmt = r2(on * er / 100);
    if (rule.erMin && erAmt < num(rule.erMin)) erAmt = r2(rule.erMin);
    return { ee: r2(on * ee / 100), er: erAmt, wage };
  }

  /** Tax on a year's taxable income through the bands (cess and rebate included). */
  function yearlyTax(tax, income) {
    if (!tax || !Array.isArray(tax.bands)) return 0;
    let relief = num(tax.reliefFixed);
    if (tax.reliefPct) relief += Math.min(income * num(tax.reliefPct) / 100, tax.reliefMax ? num(tax.reliefMax) : Infinity);
    const taxable = Math.max(0, income - relief);
    if (tax.rebateUpTo && taxable <= num(tax.rebateUpTo)) return 0;
    let t = 0, from = 0;
    for (const b of tax.bands) {
      const top = b.upTo == null || b.upTo === '' ? Infinity : num(b.upTo);
      if (taxable > from) t += (Math.min(taxable, top) - from) * num(b.pct) / 100;
      from = top;
      if (taxable <= top) break;
    }
    return t * (1 + num(tax.cessPct) / 100);
  }

  /**
   * Monthly tax: normal taxable pay × 12 through the year's bands, ÷ 12;
   * additional pay (bonus) is taxed at the extra it adds to the year.
   */
  function monthlyTax(tax, normal, additional = 0) {
    if (!tax) return 0;
    const year = num(normal) * 12;
    const base = yearlyTax(tax, year) / 12;
    const extra = additional ? yearlyTax(tax, year + num(additional)) - yearlyTax(tax, year) : 0;
    return r2(Math.max(0, base + extra));
  }

  /**
   * Every rule for one payslip.
   * @returns {{ contributions: [{id, name, ee, er, wage}], tax: {name, amount, taxable} }}
   */
  function apply(rules, earnings, emp = {}, month) {
    const R = rules || {};
    const contributions = (R.contributions || []).filter((c) => !c.off).map((c) => ({ id: c.id, name: c.name || c.id, ...contribution(c, earnings, emp, month), taxDeductible: !!c.taxDeductible }));
    const taxRule = R.tax && Array.isArray(R.tax.bands) && R.tax.bands.length ? R.tax : null;
    let amount = 0, taxable = 0;
    if (taxRule && !(taxRule.localOnly && !isLocal(emp)) && !(emp.exempt || []).includes('tax')) {
      const sumOf = (f) => (earnings || []).filter((e) => e.pcb && f(e)).reduce((s, e) => s + num(e.amount), 0);
      const lower = contributions.filter((c) => c.taxDeductible).reduce((s, c) => s + c.ee, 0);
      taxable = r2(Math.max(0, sumOf((e) => !e.additional) - lower));
      amount = monthlyTax(taxRule, taxable, sumOf((e) => e.additional));
    }
    return { contributions, tax: { name: taxRule ? (taxRule.name || 'Income tax') : '', amount, taxable } };
  }

  /** Malaysia uses its own statutory pack; any other country uses the company's rules. */
  function usesRules(cfg, LOC) {
    const pack = (cfg && cfg.payroll) || (LOC && LOC.payroll) || 'MY';
    return pack !== 'MY';
  }

  const api = { PRESETS, preset, ageAt, wageFor, contribution, yearlyTax, monthlyTax, apply, usesRules };
  root.HrRules = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
