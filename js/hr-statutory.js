// ═══════════════ HR: MALAYSIAN STATUTORY DEDUCTIONS ═══════════════
// EPF (KWSP), SOCSO (PERKESO Act 4), EIS (Act 800) and PCB / MTD (LHDN).
// Used by js/hr-payroll.js; tested in tests/hr-statutory.test.js.
//
// Sources:
//  • PCB: LHDN "Specification for MTD Calculations Using Computerized
//    Calculation for 2026" (updated 1 Jan 2026): formula, Table 1 (M, R, B),
//    reliefs D 9,000 / S 4,000 / DU 7,000 / SU 6,000 / Q 2,000 per child,
//    EPF qualifying amount 4,000, truncation to 2 decimals, rounding up to
//    5 sen, under RM10 not deducted. The tests replay its worked examples.
//  • EPF: Third Schedule bands (RM20 to RM5,000, RM100 to RM20,000, exact
//    above); contribution = rate × top of band, rounded up to the ringgit.
//  • SOCSO / EIS: wage ceiling RM6,000 (from Oct 2024); bands of RM100 above
//    RM500 with contribution = rate × middle of band, rounded up to 5 sen —
//    which gives PERKESO's published amounts above the ceiling (Cat 1
//    104.15 + 29.75, Cat 2 74.40, EIS 11.90 + 11.90).
// Every rate is a setting (config/hr → statutory) so a change by KWSP,
// PERKESO or LHDN is a settings edit, not a code change.
(function (root) {
  'use strict';

  const DEFAULTS = {
    epf: {
      eeRate: 11, erRateLow: 13, erRateHigh: 12, erHighAbove: 5000,
      senior: { eeRate: 0, erRate: 4 }, // 60 and above
      foreign: { eeRate: 2, erRate: 2 }, // non-citizens (from Oct 2025)
    },
    socso: {
      ceiling: 6000,
      cat1: { erRate: 1.75, eeRate: 0.5 }, // employment injury + invalidity
      cat2: { erRate: 1.25, eeRate: 0 }, // employment injury only (60+)
      foreignCategory: 1,
    },
    eis: { ceiling: 6000, erRate: 0.2, eeRate: 0.2, maxAge: 60, foreign: false },
    pcb: {
      D: 9000, S: 4000, DU: 7000, SU: 6000, Q: 2000, epfLimit: 4000,
      nonResidentRate: 30,
      // Table 1: [P from, M, R %, B cat 1 & 3, B cat 2]
      table: [
        [5001, 5000, 1, -400, -800],
        [20001, 20000, 3, -250, -650],
        [35001, 35000, 6, 600, 600],
        [50001, 50000, 11, 1500, 1500],
        [70001, 70000, 19, 3700, 3700],
        [100001, 100000, 25, 9400, 9400],
        [400001, 400000, 26, 84400, 84400],
        [600001, 600000, 28, 136400, 136400],
        [2000001, 2000000, 30, 528400, 528400],
      ],
    },
  };

  const merge = (a, b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
    const out = { ...a };
    for (const k of Object.keys(b)) out[k] = a && typeof a[k] === 'object' && !Array.isArray(a[k]) ? merge(a[k], b[k]) : b[k];
    return out;
  };
  /** The statutory settings with defaults filled in. */
  const settings = (s) => merge(DEFAULTS, s || {});

  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const sen = (n) => Math.round(num(n) * 100) / 100;
  /** LHDN: keep two decimals, drop the rest (123.4534 → 123.45). */
  const trunc2 = (n) => {
    const v = num(n);
    return (v < 0 ? -1 : 1) * Math.floor(Math.abs(v) * 100 + 1e-7) / 100;
  };
  /** Round up to the next 5 sen (287.02 → 287.05, 152.06 → 152.10). */
  const up5 = (n) => Math.ceil(Math.round(num(n) * 100) / 5 - 1e-9) * 5 / 100;

  /** Age in completed years on a date 'YYYY-MM-DD'. */
  function ageOn(dob, onDate) {
    const d = String(dob || ''), o = String(onDate || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(d) || !/^\d{4}-\d{2}-\d{2}/.test(o)) return null;
    let a = Number(o.slice(0, 4)) - Number(d.slice(0, 4));
    if (o.slice(5, 10) < d.slice(5, 10)) a--;
    return a;
  }
  /** Age used for a payroll month: as on the 1st of that month. */
  const ageForMonth = (emp, month) => ageOn(emp && emp.dob, `${month}-01`);
  const isForeign = (emp) => (emp && emp.citizenship) === 'foreign';

  // ───────── EPF ─────────
  /** Top of the Third Schedule band a wage falls in (or the wage itself above RM20,000). */
  function epfBandTop(wage) {
    const w = sen(wage);
    if (w <= 10) return 0;
    if (w <= 20) return 20;
    if (w <= 5000) return Math.ceil(w / 20 - 1e-9) * 20;
    if (w <= 20000) return Math.ceil(w / 100 - 1e-9) * 100;
    return w;
  }

  /**
   * EPF for a month's EPF wages.
   * @param {object} emp { citizenship: 'citizen'|'pr'|'foreign', dob, epf: { eeRate?, erRate?, exempt? } }
   * @return {{ee, er, eeRate, erRate, wage}}
   */
  function epf(wage, emp = {}, month = '', s) {
    const st = settings(s).epf;
    const w = sen(wage);
    const own = (emp && emp.epf) || {};
    if (own.exempt || w <= 0) return { ee: 0, er: 0, eeRate: 0, erRate: 0, wage: w };
    const age = month ? ageForMonth(emp, month) : null;
    let eeRate, erRate;
    if (isForeign(emp)) { eeRate = st.foreign.eeRate; erRate = st.foreign.erRate; }
    else if (age != null && age >= 60) { eeRate = st.senior.eeRate; erRate = st.senior.erRate; }
    else { eeRate = st.eeRate; erRate = w <= st.erHighAbove ? st.erRateLow : st.erRateHigh; }
    if (own.eeRate != null && own.eeRate !== '') eeRate = Math.max(eeRate, num(own.eeRate)); // employee chose more
    if (own.erRate != null && own.erRate !== '') erRate = Math.max(erRate, num(own.erRate)); // employer pays more
    const top = epfBandTop(w);
    const calc = (rate) => (top && rate > 0 ? Math.ceil(sen((top * rate) / 100) - 1e-9) : 0);
    return { ee: calc(eeRate), er: calc(erRate), eeRate, erRate, wage: w };
  }

  // ───────── SOCSO and EIS ─────────
  // Bands up to RM500 as PERKESO draws them; RM100 bands after that.
  const LOW_BANDS = [30, 50, 70, 100, 140, 200, 300, 400, 500];
  /** [from, to] of the band a wage falls in, capped at the ceiling's band. */
  function socsoBand(wage, ceiling) {
    const w = Math.min(sen(wage), ceiling);
    let lo = 0;
    for (const hi of LOW_BANDS) { if (w <= hi) return [lo, hi]; lo = hi; }
    const hi = Math.min(ceiling, Math.ceil(w / 100 - 1e-9) * 100);
    return [hi - 100, hi];
  }
  const bandAmount = (band, rate) => (rate ? up5(((band[0] + band[1]) / 2) * rate / 100) : 0);

  /** SOCSO category for a person: 1, 2 or 0 (not covered). */
  function socsoCategory(emp = {}, month = '', s) {
    const st = settings(s).socso;
    if (emp.socsoCategory === 0 || emp.socsoCategory === '0' || emp.socsoCategory === 'none') return 0;
    if (emp.socsoCategory && emp.socsoCategory !== 'auto') return Number(emp.socsoCategory) === 2 ? 2 : 1;
    const age = month ? ageForMonth(emp, month) : null;
    if (isForeign(emp)) return Number(st.foreignCategory) || 0;
    // First registered at 60 or later: injury only. Already covered before 60 keeps Category 1.
    if (age != null && age >= 60 && !emp.socsoBefore60) return 2;
    return 1;
  }

  /** SOCSO for a month's SOCSO wages. */
  function socso(wage, emp = {}, month = '', s) {
    const st = settings(s).socso;
    const cat = socsoCategory(emp, month, s);
    if (!cat || sen(wage) <= 0) return { ee: 0, er: 0, category: cat };
    const band = socsoBand(wage, st.ceiling);
    const r = cat === 2 ? st.cat2 : st.cat1;
    return { ee: bandAmount(band, r.eeRate), er: bandAmount(band, r.erRate), category: cat };
  }

  /** Whether EIS applies (18 – under 60, not a foreign worker, unless set). */
  function eisApplies(emp = {}, month = '', s) {
    const st = settings(s).eis;
    if (emp.eis === false || emp.eis === 'no') return false;
    if (emp.eis === true || emp.eis === 'yes') return true;
    if (isForeign(emp) && !st.foreign) return false;
    const age = month ? ageForMonth(emp, month) : null;
    if (age != null && (age >= st.maxAge || age < 18)) return false;
    return true;
  }

  function eis(wage, emp = {}, month = '', s) {
    const st = settings(s).eis;
    if (!eisApplies(emp, month, s) || sen(wage) <= 0) return { ee: 0, er: 0 };
    const band = socsoBand(wage, st.ceiling);
    return { ee: bandAmount(band, st.eeRate), er: bandAmount(band, st.erRate) };
  }

  // ───────── PCB / MTD ─────────
  /** Tax category: 1 single, 2 married and spouse not working, 3 married and spouse working / divorced / widowed / single with adopted child. */
  function pcbCategory(t = {}) {
    if (t.marital === 'married') return t.spouseWorking ? 3 : 2;
    if (['divorced', 'widowed'].includes(t.marital) || (t.marital === 'single' && num(t.children) > 0)) return 3;
    return 1;
  }

  /** Total tax for a year on chargeable income P: (P − M) × R + B, never below 0. */
  function annualTax(P, category, s) {
    const tbl = settings(s).pcb.table;
    let row = null;
    for (const r of tbl) if (P > r[1]) row = r; // the band whose M the income is above
    if (!row) return 0;
    const B = category === 2 ? row[4] : row[3];
    return Math.max(0, trunc2((P - row[1]) * (row[2] / 100) + B));
  }

  /**
   * PCB for a month — LHDN computerised calculation (normal + additional remuneration).
   * @param {object} a
   *   month      'YYYY-MM'
   *   tax        employee tax profile { resident, marital, spouseWorking, children (qualifying count, disabled/studying counted as LHDN says),
   *              disabled, spouseDisabled }
   *   Y1, K1     this month's normal remuneration (taxable) and its EPF
   *   Yt, Kt     this month's additional remuneration (bonus, arrears, one-off) and its EPF
   *   ytd        { Y, K, X, Z, LP } earlier this year (incl. previous employer): gross, EPF, PCB paid, zakat paid, TP1 reliefs
   *   LP1        TP1 reliefs claimed this month
   *   zakat      zakat deducted this month
   * @return {{pcb, normal, additional, net, P, category}} pcb = amount to deduct (after zakat)
   */
  function pcb(a, s) {
    const st = settings(s).pcb;
    const t = a.tax || {};
    const Y1 = trunc2(a.Y1), Yt = trunc2(a.Yt);
    const zakat = trunc2(a.zakat);
    if (t.resident === false) {
      const v = up5(trunc2(((Y1 + Yt) * st.nonResidentRate) / 100));
      return { pcb: v, normal: v, additional: 0, net: v, P: 0, category: 0 };
    }
    const m = Number(String(a.month || '').slice(5, 7)) || 1;
    const n = 12 - m;
    const ytd = a.ytd || {};
    const lim = st.epfLimit;
    const K = Math.min(lim, trunc2(ytd.K));
    const K1 = Math.min(lim - K, trunc2(a.K1));
    const Kt = Math.min(lim - K - K1, trunc2(a.Kt));
    const Y = trunc2(ytd.Y), X = trunc2(ytd.X), Z = trunc2(ytd.Z);
    const LP = trunc2(ytd.LP) + trunc2(a.LP1);
    const cat = pcbCategory(t);
    const D = st.D, S = cat === 2 ? st.S : 0;
    const DU = t.disabled ? st.DU : 0, SU = cat === 2 && t.spouseDisabled ? st.SU : 0;
    const QC = cat === 1 ? 0 : st.Q * num(t.children);
    const reliefs = D + S + DU + SU + QC + LP;
    const K2For = (Ktx) => (n > 0 ? Math.min(K1, trunc2(Math.max(0, lim - (K + K1 + Ktx)) / n)) : 0);
    const chargeable = (withExtra) => {
      const K2 = K2For(withExtra ? Kt : 0);
      const P = (Y - K) + (Y1 - K1) + (Y1 - K2) * n + (withExtra ? Yt - Kt : 0) - reliefs;
      return Math.max(0, trunc2(P));
    };
    // Step 1: normal remuneration
    const P = chargeable(false);
    let mtd = trunc2((annualTax(P, cat, s) - (Z + X)) / (n + 1));
    if (mtd < 0) mtd = 0;
    mtd = up5(mtd);
    if (mtd < 10) mtd = 0;
    const net = Math.max(0, up5(trunc2(mtd - zakat)));
    let additional = 0;
    let Pall = P;
    if (Yt > 0) {
      // Steps 2 – 4: tax for the year including the additional remuneration,
      // less the year's MTD on normal pay (and zakat paid).
      Pall = chargeable(true);
      const yearMtd = X + mtd * (n + 1);
      additional = trunc2(annualTax(Pall, cat, s) - (yearMtd + Z));
      additional = additional < 10 ? 0 : up5(additional);
    }
    const total = sen(net + additional);
    return { pcb: total, normal: mtd, additional, net, P: Yt > 0 ? Pall : P, category: cat };
  }

  const api = { DEFAULTS, settings, trunc2, up5, ageOn, epfBandTop, epf, socsoBand, socsoCategory, socso, eisApplies, eis, pcbCategory, annualTax, pcb };
  root.HrStatutory = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
