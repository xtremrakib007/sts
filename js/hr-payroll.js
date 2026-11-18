// ═══════════════ HR: PAYROLL ═══════════════
// One employee's payslip for a month, overtime, commission, and the files
// a payroll run gives (bank list, register, EPF / SOCSO / PCB summaries,
// EA form). Used by the ERP portal (HR → Payroll) and the Sales App (My HR);
// tested in tests/hr-payroll.test.js. Statutory amounts: js/hr-statutory.js.
//
// Employee: stsb_hr_employees/{uid}
//   name, staffNo, ic, citizenship 'citizen'|'pr'|'foreign', dob, gender,
//   joinDate, leaveDate, position, department,
//   pay: { type 'monthly'|'daily', rate, normalHours, allowances: [{label, amount, per 'month'|'day', epf, socso, pcb}],
//          commission: { basis 'sales'|'delivered'|'collected', pct, slabs: [{from, pct}] } }
//   payMethod 'bank'|'cash', bank: { name, account, holder }
//   epf: { no, eeRate, erRate, exempt }, socsoNo, socsoCategory, eis,
//   tax: { no, resident, marital, spouseWorking, children, disabled, spouseDisabled, zakat, lp }
(function (root) {
  'use strict';
  // The company's country: money, dates, time zone (js/countries.js).
  const LOC = root.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);
  const St = root.HrStatutory || (typeof require === 'function' ? require('./hr-statutory.js') : null);
  // Any other country: the company's own contribution and tax rules (js/hr-rules.js).
  const Ru = root.HrRules || (typeof require === 'function' ? require('./hr-rules.js') : null);

  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const rm = (n) => Math.round(num(n) * 100) / 100;
  const sum = (rows, f = (r) => r.amount) => rm((rows || []).reduce((s, r) => s + num(f(r)), 0));

  // What each kind of pay is subject to (EPF Act, SOCSO Act, ITA):
  //   overtime: no EPF; bonus: no SOCSO / EIS and taxed as additional remuneration;
  //   claims are reimbursements: nothing.
  const KINDS = {
    basic: { epf: true, socso: true, pcb: true },
    allowance: { epf: true, socso: true, pcb: true },
    overtime: { epf: false, socso: true, pcb: true },
    commission: { epf: true, socso: true, pcb: true },
    bonus: { epf: true, socso: false, pcb: true, additional: true },
    claim: { epf: false, socso: false, pcb: false },
    other: { epf: true, socso: true, pcb: true },
  };

  // ───────── Overtime (Employment Act s.60) ─────────
  const OT_DAY = { normal: 'Normal day', rest: 'Rest day', holiday: 'Public holiday' };

  /** Ordinary rate of pay (a day) and hourly rate. */
  function rates(pay = {}) {
    const hours = num(pay.normalHours) || 8;
    const orp = pay.type === 'daily' ? num(pay.rate) : num(pay.rate) / 26;
    return { orp: rm(orp), hrp: rm(orp / hours), hours };
  }

  /**
   * Pay for one overtime entry { dayType, hours }.
   *  normal day:     each OT hour × hourly rate × 1.5
   *  rest day:       up to half the normal hours ½ day's pay (1 day for daily-paid),
   *                  up to the normal hours 1 day (2 days for daily-paid),
   *                  each hour beyond × hourly × 2
   *  public holiday: up to the normal hours 2 days' pay, each hour beyond × hourly × 3
   * With policy.otMethod 'simple': hours × hourly × 1.5 / 2 / 3.
   */
  function overtimePay(entry, pay = {}, policy = {}) {
    const { orp, hrp, hours: normal } = rates(pay);
    const h = Math.max(0, num(entry.hours));
    const type = entry.dayType || 'normal';
    const mult = { normal: num(policy.otNormal) || 1.5, rest: num(policy.otRest) || 2, holiday: num(policy.otHoliday) || 3 };
    // Outside Malaysia the plain hours × rate is the default (the Employment Act is Malaysian).
    const method = policy.otMethod || (Ru && Ru.usesRules(policy, LOC) ? 'simple' : 'act');
    if (method === 'simple' || type === 'normal') return rm(h * hrp * mult[type]);
    const daily = pay.type === 'daily';
    const beyond = Math.max(0, h - normal);
    if (type === 'rest') {
      const dayPart = h <= 0 ? 0 : h <= normal / 2 ? (daily ? 1 : 0.5) : (daily ? 2 : 1);
      return rm(dayPart * orp + beyond * hrp * mult.rest);
    }
    return rm((h > 0 ? 2 * orp : 0) + beyond * hrp * mult.holiday);
  }

  // ───────── Commission ─────────
  /**
   * Commission for a month from a rep's figures (RepReports.performance row).
   * The rate is the highest slab the base reaches (or the flat pct).
   */
  function commission(rule, perf) {
    if (!rule || !perf) return { base: 0, pct: 0, amount: 0 };
    const base = rm(rule.basis === 'collected' ? perf.collected : rule.basis === 'delivered' ? perf.delivered : perf.sales);
    let pct = num(rule.pct);
    for (const s of [...(rule.slabs || [])].sort((a, b) => num(a.from) - num(b.from))) if (base >= num(s.from)) pct = num(s.pct);
    return { base, pct, amount: rm((base * pct) / 100) };
  }

  // ───────── Payslip ─────────
  const daysIn = (month) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

  const restDaysOf = (cfg) => {
    const r = cfg && cfg.leavePolicy && cfg.leavePolicy.restDays;
    return Array.isArray(r) ? r : ((LOC && LOC.restDays) || [0]); // the country's (Malaysia: Sunday)
  };
  /** Working days from..to (inclusive): every day except rest days (Sunday by default). */
  function workDaysBetween(from, to, restDays = [0]) {
    let n = 0;
    for (let t = Date.parse(from + 'T00:00:00Z'), end = Date.parse(to + 'T00:00:00Z'); t <= end; t += 86400000) {
      if (!restDays.includes(new Date(t).getUTCDay())) n++;
    }
    return n;
  }
  /** Working days in a month 'YYYY-MM' (Nov 2026: 30 days − 5 Sundays = 25). */
  const monthWorkDays = (month, restDays = [0]) => workDaysBetween(`${month}-01`, `${month}-${String(daysIn(month)).padStart(2, '0')}`, restDays);

  /**
   * The part of the month a person was employed (joined or left mid-month),
   * counted in working days: { days, of, share }.
   */
  function employedShare(emp, month, restDays = [0]) {
    const last = `${month}-${String(daysIn(month)).padStart(2, '0')}`;
    const from = emp.joinDate && emp.joinDate > `${month}-01` ? emp.joinDate : `${month}-01`;
    const to = emp.leaveDate && emp.leaveDate < last ? emp.leaveDate : last;
    const of = monthWorkDays(month, restDays);
    const days = from > to ? 0 : workDaysBetween(from, to, restDays);
    return { days, of, share: of ? days / of : 0 };
  }

  /**
   * A monthly salary's day rate: salary ÷ 26 (default), ÷ 30 / ÷ 22, or ÷ the
   * month's working days (except rest days) when HR Settings say so.
   */
  function dayRate(rate, month, cfg = {}) {
    // Default: a monthly salary is for 26 days, however many working days the
    // month has (24, 25, 26 or 27). HR Settings can choose ÷ 30 / ÷ 22, or
    // the month's own working days ('workdays').
    const d = cfg.unpaidDivisor;
    const days = d === 'workdays' ? (monthWorkDays(month, restDaysOf(cfg)) || 26) : (num(d) || 26);
    return { rate: num(rate) / days, days };
  }

  /**
   * Build a payslip.
   * @param {object} a
   *   month, emp, settings (config/hr: statutory, unpaidDivisor, otMethod …)
   *   present (days worked, for daily pay), leave: { paid, unpaid }, absentDays,
   *   overtime: [{date, dayType, hours}], commission: number, bonus: number,
   *   claims: [{label, amount, id}], advances: [{label, amount}],
   *   extraEarnings: [{label, amount, kind}], extraDeductions: [{label, amount}],
   *   ytd: { Y, K, X, Z, LP }, LP1, zakat
   */
  function build(a) {
    const emp = a.emp || {};
    const pay = emp.pay || {};
    const cfg = a.settings || {};
    const st = cfg.statutory;
    const month = a.month;
    const earnings = [];
    const add = (kind, label, amount, flags) => { const v = rm(amount); if (v) earnings.push({ kind, label, amount: v, ...KINDS[kind], ...(flags || {}) }); };
    const notes = [];

    // Basic
    const rate = num(pay.rate);
    const leave = a.leave || { paid: 0, unpaid: 0 };
    const absent = num(a.absentDays);
    if (pay.type === 'daily') {
      const days = num(a.present) + num(leave.paid);
      add('basic', `Basic pay (${days} day${days === 1 ? '' : 's'} × ${rate.toFixed(2)})`, days * rate);
    } else if (rate) {
      // Full month: the full salary, whatever the month's working days.
      // Joined or left mid-month: day rate × working days employed (never above the salary).
      const emp_ = employedShare(emp, month, restDaysOf(cfg));
      const dr0 = dayRate(rate, month, cfg);
      const basic = emp_.share < 1 ? Math.min(rate, dr0.rate * emp_.days) : rate;
      if (emp_.share < 1) notes.push(`Paid for ${emp_.days} working days (joined or left this month)`);
      add('basic', emp_.share < 1 ? `Basic salary (${emp_.days} days × ${rm(dr0.rate).toFixed(2)})` : 'Basic salary', basic);
      const unpaidDays = num(leave.unpaid) + absent;
      if (unpaidDays) {
        const dr = dayRate(rate, month, cfg);
        add('basic', `Unpaid leave / absence (${unpaidDays} day${unpaidDays === 1 ? '' : 's'} × ${dr.rate.toFixed(2)})`, -Math.min(basic, dr.rate * unpaidDays));
      }
    }
    if (!rate) notes.push('No pay rate set for this employee');
    // Working on a rest day (Sunday): not part of the normal salary or the
    // per-day allowances; paid extra only if the employee's pay says so.
    const restWorked = num(a.restDaysWorked);
    const rx = restDayExtra(pay, restWorked, month, cfg);
    if (rx.amount) add('overtime', rx.label, rx.amount);
    // Allowances: a fixed amount a month, or a rate for each day worked
    // (attendance on working days, e.g. food RM10 a day, motor fuel by days worked).
    const worked = num(a.present);
    for (const al of pay.allowances || []) {
      const flags = { epf: al.epf !== false, socso: al.socso !== false, pcb: al.pcb !== false };
      const label = al.label || 'Allowance';
      if (al.per === 'day') add('allowance', `${label} (${worked} day${worked === 1 ? '' : 's'} × ${num(al.amount).toFixed(2)})`, worked * num(al.amount), flags);
      else add('allowance', label, al.amount, flags);
    }

    // Overtime
    const ot = (a.overtime || []).map((e) => ({ ...e, amount: overtimePay(e, pay, cfg) }));
    for (const type of Object.keys(OT_DAY)) {
      const rows = ot.filter((e) => (e.dayType || 'normal') === type);
      if (rows.length) add('overtime', `Overtime — ${OT_DAY[type].toLowerCase()} (${rm(sum(rows, (r) => r.hours))} h)`, sum(rows));
    }
    if (num(a.commission)) add('commission', 'Sales commission', a.commission);
    if (num(a.bonus)) add('bonus', 'Bonus', a.bonus);
    for (const x of a.extraEarnings || []) add(KINDS[x.kind] ? x.kind : 'other', x.label || 'Other earning', x.amount);
    for (const c of a.claims || []) add('claim', `Claim: ${c.label || 'expense'}`, c.amount);

    if (Ru.usesRules(cfg, LOC)) return buildWithRules(a, { emp, cfg, month, earnings, notes, ot });

    // Statutory
    const wage = (f, extra) => rm(earnings.filter((e) => e[f] && (extra == null || !!e.additional === extra)).reduce((s, e) => s + e.amount, 0));
    const epfWage = wage('epf');
    const epfNormal = wage('epf', false);
    const socsoWage = wage('socso');
    const Y1 = wage('pcb', false), Yt = wage('pcb', true);
    const epfAll = St.epf(epfWage, emp, month, st);
    const K1 = St.epf(epfNormal, emp, month, st).ee;
    const so = St.socso(socsoWage, emp, month, st);
    const ei = St.eis(socsoWage, emp, month, st);
    const tax = emp.tax || {};
    const zakat = rm(a.zakat != null ? a.zakat : tax.zakat);
    const p = St.pcb({
      month, tax: { resident: tax.resident !== false, ...tax }, Y1, K1, Yt, Kt: Math.max(0, epfAll.ee - K1),
      ytd: a.ytd, LP1: a.LP1 != null ? a.LP1 : tax.lp, zakat,
    }, st);

    const deductions = [];
    const ded = (code, label, amount) => { const v = rm(amount); if (v) deductions.push({ code, label, amount: v }); };
    ded('epf', 'EPF (KWSP)', epfAll.ee);
    ded('socso', 'SOCSO (PERKESO)', so.ee);
    ded('eis', 'EIS (SIP)', ei.ee);
    ded('pcb', 'Income tax (PCB)', p.pcb);
    ded('zakat', 'Zakat', zakat);
    for (const x of a.advances || []) ded('advance', x.label || 'Advance repayment', x.amount);
    for (const x of a.extraDeductions || []) ded('other', x.label || 'Deduction', x.amount);

    const employer = [];
    const er = (code, label, amount) => { const v = rm(amount); if (v) employer.push({ code, label, amount: v }); };
    er('epf', 'EPF (KWSP)', epfAll.er);
    er('socso', 'SOCSO (PERKESO)', so.er);
    er('eis', 'EIS (SIP)', ei.er);

    const gross = sum(earnings);
    const totalDeductions = sum(deductions);
    let net = rm(gross - totalDeductions);
    if (net < 0) { notes.push(`Deductions are ${(-net).toFixed(2)} more than pay`); net = 0; }
    const ytd = a.ytd || {};
    return {
      month, uid: emp.uid || '', name: emp.name || '', staffNo: emp.staffNo || '',
      earnings, deductions, employer, notes, overtime: ot,
      gross, totalDeductions, net,
      employerCost: rm(gross + sum(employer)),
      wages: { epf: epfWage, socso: socsoWage, pcbNormal: Y1, pcbAdditional: Yt },
      statutory: { epfEe: epfAll.ee, epfEr: epfAll.er, socsoEe: so.ee, socsoEr: so.er, socsoCategory: so.category, eisEe: ei.ee, eisEr: ei.er, pcb: p.pcb, pcbCategory: p.category, zakat },
      ytdAfter: {
        Y: rm(num(ytd.Y) + Y1 + Yt), K: rm(num(ytd.K) + epfAll.ee), X: rm(num(ytd.X) + p.pcb),
        Z: rm(num(ytd.Z) + zakat), LP: rm(num(ytd.LP) + num(a.LP1 != null ? a.LP1 : tax.lp)),
      },
      payMethod: emp.payMethod === 'cash' ? 'cash' : 'bank',
    };
  }

  /** The rest of a payslip outside Malaysia: the company's rules (HR Settings). */
  function buildWithRules(a, { emp, cfg, month, earnings, notes, ot }) {
    const R = Ru.apply(cfg.rules, earnings, emp, month);
    const deductions = [];
    const ded = (code, label, amount, extra) => { const v = rm(amount); if (v) deductions.push({ code, label, amount: v, ...(extra || {}) }); };
    for (const c of R.contributions) ded('contrib', c.name, c.ee, { rule: c.id });
    ded('tax', R.tax.name || 'Income tax', R.tax.amount);
    for (const x of a.advances || []) ded('advance', x.label || 'Advance repayment', x.amount);
    for (const x of a.extraDeductions || []) ded('other', x.label || 'Deduction', x.amount);
    const employer = [];
    for (const c of R.contributions) { const v = rm(c.er); if (v) employer.push({ code: 'contrib', label: c.name, amount: v, rule: c.id }); }
    if (!(cfg.rules && ((cfg.rules.contributions || []).length || cfg.rules.tax))) notes.push('No deduction rules set: HR Settings → Deductions');
    const gross = sum(earnings);
    const totalDeductions = sum(deductions);
    let net = rm(gross - totalDeductions);
    if (net < 0) { notes.push(`Deductions are ${(-net).toFixed(2)} more than pay`); net = 0; }
    const ytd = a.ytd || {};
    const eeAll = sum(R.contributions, (c) => c.ee);
    return {
      month, uid: emp.uid || '', name: emp.name || '', staffNo: emp.staffNo || '',
      earnings, deductions, employer, notes, overtime: ot,
      gross, totalDeductions, net,
      employerCost: rm(gross + sum(employer)),
      wages: { taxable: R.tax.taxable },
      // Malaysian fields stay (zero) so every screen and file can read any slip.
      statutory: { epfEe: 0, epfEr: 0, socsoEe: 0, socsoEr: 0, eisEe: 0, eisEr: 0, pcb: 0, zakat: 0 },
      contributions: R.contributions.map((c) => ({ id: c.id, name: c.name, ee: c.ee, er: c.er, wage: c.wage })),
      tax: { name: R.tax.name, amount: R.tax.amount },
      ytdAfter: { Y: rm(num(ytd.Y) + sum(earnings.filter((e) => e.pcb))), K: rm(num(ytd.K) + eeAll), X: rm(num(ytd.X) + R.tax.amount), Z: 0, LP: 0 },
      payMethod: emp.payMethod === 'cash' ? 'cash' : 'bank',
    };
  }

  /**
   * Extra pay for working on rest days (Sunday): pay.sundayPay =
   *   { mode: 'none' }                  no extra (default)
   *   { mode: 'days', mult: 1 | 1.5 | 2 } mult × the day rate for each rest day worked
   *   { mode: 'fixed', amount }          a fixed RM for each rest day worked
   */
  function restDayExtra(pay = {}, days, month, cfg = {}) {
    const sp = pay.sundayPay || {};
    const n = num(days);
    if (!n || !sp.mode || sp.mode === 'none') return { amount: 0, label: '' };
    const s = n === 1 ? '' : 's';
    if (sp.mode === 'fixed') return { amount: rm(n * num(sp.amount)), label: `Sunday / rest day work (${n} day${s} × ${num(sp.amount).toFixed(2)})` };
    const mult = num(sp.mult) || 1;
    const day = pay.type === 'daily' ? num(pay.rate) : dayRate(pay.rate, month, cfg).rate;
    return { amount: rm(n * day * mult), label: `Sunday / rest day work (${n} day${s} × ${rm(day).toFixed(2)}${mult !== 1 ? ' × ' + mult : ''})` };
  }

  /**
   * What a pay setting works out to in a month, for the employee form:
   * working days, day rate, hourly overtime rate, and the month's basic.
   */
  function payPreview(pay = {}, month, cfg = {}) {
    const rate = num(pay.rate);
    const days = monthWorkDays(month, restDaysOf(cfg));
    const dr = pay.type === 'daily' ? { rate, days } : dayRate(rate, month, cfg);
    const r = rates(pay);
    return { workDays: days, divisor: dr.days, dayRate: rm(dr.rate), hourly: r.hrp, basic: rm(pay.type === 'daily' ? rate * days : rate) };
  }

  /** Year-to-date before a month, from the year's earlier approved slips (+ previous employer from TP3). */
  function ytdBefore(slips, month, prevEmployer) {
    const y = String(month).slice(0, 4);
    const prev = prevEmployer || {};
    const out = { Y: num(prev.Y), K: num(prev.K), X: num(prev.X), Z: num(prev.Z), LP: num(prev.LP) };
    for (const s of slips || []) {
      if (String(s.month).slice(0, 4) !== y || s.month >= month) continue;
      out.Y += num(s.wages && s.wages.pcbNormal) + num(s.wages && s.wages.pcbAdditional);
      out.K += num(s.statutory && s.statutory.epfEe);
      out.X += num(s.statutory && s.statutory.pcb);
      out.Z += num(s.statutory && s.statutory.zakat);
    }
    for (const k of Object.keys(out)) out[k] = rm(out[k]);
    return out;
  }

  // ───────── Files ─────────
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; // no spreadsheet formulas
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\r\n');
  const m2 = (n) => rm(n).toFixed(2);
  const byKind = (s, kind) => rm((s.earnings || []).filter((e) => e.kind === kind).reduce((t, e) => t + e.amount, 0));

  /** Bank transfer list for bank-paid staff. */
  function bankCsv(slips, emps, ref) {
    const e = (uid) => (emps || []).find((x) => x.uid === uid) || {};
    return csv([['Name', 'Bank', 'Account number', 'Amount', 'Reference', LOC.idLabel],
      ...slips.filter((s) => s.payMethod !== 'cash' && s.net > 0).map((s) => { const x = e(s.uid); const b = x.bank || {};
        return [b.holder || s.name, b.name || '', b.account || '', m2(s.net), ref || `Salary ${s.month}`, x.ic || '']; })]);
  }

  /** Staff paid in cash. */
  const cashList = (slips) => slips.filter((s) => s.payMethod === 'cash' && s.net > 0).map((s) => ({ name: s.name, staffNo: s.staffNo, amount: s.net }));

  /** The payroll register: one line per person, every column. */
  /** Slips made with the company's own rules (outside Malaysia). */
  const ruleSlips = (slips) => (slips || []).some((s) => Array.isArray(s.contributions));
  /** Each contribution's name in the order first seen, and the tax name. */
  function ruleNames(slips) {
    const names = [];
    for (const s of slips || []) for (const c of s.contributions || []) if (!names.some((n) => n.id === c.id)) names.push({ id: c.id, name: c.name });
    const tax = ((slips || []).find((s) => s.tax && s.tax.name) || {}).tax;
    return { contributions: names, tax: tax ? tax.name : '' };
  }
  const contribOf = (s, id) => (s.contributions || []).find((c) => c.id === id) || { ee: 0, er: 0, wage: 0 };
  const taxOf = (s) => num(s.tax && s.tax.amount);

  /** Totals of each rule for the month (outside Malaysia). */
  function ruleTotals(slips) {
    const { contributions, tax } = ruleNames(slips);
    const t = (f) => rm((slips || []).reduce((s, x) => s + num(f(x)), 0));
    return {
      contributions: contributions.map((c) => ({ ...c, ee: t((s) => contribOf(s, c.id).ee), er: t((s) => contribOf(s, c.id).er),
        people: (slips || []).filter((s) => contribOf(s, c.id).ee || contribOf(s, c.id).er).length })),
      tax: { name: tax, amount: t(taxOf), people: (slips || []).filter((s) => taxOf(s)).length },
    };
  }

  /** One file with every contribution and the tax, a line per person (outside Malaysia). */
  function contributionsCsv(slips, emps) {
    const e = (uid) => (emps || []).find((x) => x.uid === uid) || {};
    const { contributions, tax } = ruleNames(slips);
    const head = ['Staff no', LOC.idLabel, 'Tax no', 'Name', ...contributions.flatMap((c) => [`${c.name} wage`, `${c.name} (employee)`, `${c.name} (employer)`]), ...(tax ? [tax] : [])];
    const lines = (slips || []).map((s) => { const x = e(s.uid);
      return [s.staffNo, x.ic || '', (x.tax || {}).no || '', s.name, ...contributions.flatMap((c) => { const v = contribOf(s, c.id); return [m2(v.wage), m2(v.ee), m2(v.er)]; }), ...(tax ? [m2(taxOf(s))] : [])]; });
    return csv([head, ...lines]);
  }

  function registerCsv(slips) {
    if (ruleSlips(slips)) return registerCsvRules(slips);
    const head = ['Staff no', 'Name', 'Basic', 'Allowances', 'Overtime', 'Commission', 'Bonus', 'Claims', 'Other', 'Gross',
      'EPF (employee)', 'SOCSO (employee)', 'EIS (employee)', 'PCB', 'Zakat', 'Advances', 'Other deductions', 'Net pay',
      'EPF (employer)', 'SOCSO (employer)', 'EIS (employer)', 'Employer cost', 'Paid by'];
    const d = (s, code) => rm((s.deductions || []).filter((x) => x.code === code).reduce((t, x) => t + x.amount, 0));
    const lines = slips.map((s) => [s.staffNo, s.name, m2(byKind(s, 'basic')), m2(byKind(s, 'allowance')), m2(byKind(s, 'overtime')), m2(byKind(s, 'commission')),
      m2(byKind(s, 'bonus')), m2(byKind(s, 'claim')), m2(byKind(s, 'other')), m2(s.gross),
      m2(s.statutory.epfEe), m2(s.statutory.socsoEe), m2(s.statutory.eisEe), m2(s.statutory.pcb), m2(s.statutory.zakat), m2(d(s, 'advance')), m2(d(s, 'other')), m2(s.net),
      m2(s.statutory.epfEr), m2(s.statutory.socsoEr), m2(s.statutory.eisEr), m2(s.employerCost), s.payMethod === 'cash' ? 'Cash' : 'Bank']);
    return csv([head, ...lines]);
  }

  function registerCsvRules(slips) {
    const { contributions, tax } = ruleNames(slips);
    const head = ['Staff no', 'Name', 'Basic', 'Allowances', 'Overtime', 'Commission', 'Bonus', 'Claims', 'Other', 'Gross',
      ...contributions.map((c) => `${c.name} (employee)`), ...(tax ? [tax] : []), 'Advances', 'Other deductions', 'Net pay',
      ...contributions.map((c) => `${c.name} (employer)`), 'Employer cost', 'Paid by'];
    const d = (s, code) => rm((s.deductions || []).filter((x) => x.code === code).reduce((t, x) => t + x.amount, 0));
    const lines = slips.map((s) => [s.staffNo, s.name, m2(byKind(s, 'basic')), m2(byKind(s, 'allowance')), m2(byKind(s, 'overtime')), m2(byKind(s, 'commission')),
      m2(byKind(s, 'bonus')), m2(byKind(s, 'claim')), m2(byKind(s, 'other')), m2(s.gross),
      ...contributions.map((c) => m2(contribOf(s, c.id).ee)), ...(tax ? [m2(taxOf(s))] : []), m2(d(s, 'advance')), m2(d(s, 'other')), m2(s.net),
      ...contributions.map((c) => m2(contribOf(s, c.id).er)), m2(s.employerCost), s.payMethod === 'cash' ? 'Cash' : 'Bank']);
    return csv([head, ...lines]);
  }

  /** Monthly totals to submit: EPF, SOCSO + EIS, PCB. */
  function statutoryTotals(slips) {
    const t = (f) => rm(slips.reduce((s, x) => s + num(f(x)), 0));
    return {
      epf: { ee: t((s) => s.statutory.epfEe), er: t((s) => s.statutory.epfEr), people: slips.filter((s) => s.statutory.epfEe || s.statutory.epfEr).length },
      socso: { ee: t((s) => s.statutory.socsoEe), er: t((s) => s.statutory.socsoEr), people: slips.filter((s) => s.statutory.socsoEr).length },
      eis: { ee: t((s) => s.statutory.eisEe), er: t((s) => s.statutory.eisEr), people: slips.filter((s) => s.statutory.eisEr).length },
      pcb: { amount: t((s) => s.statutory.pcb), zakat: t((s) => s.statutory.zakat), people: slips.filter((s) => s.statutory.pcb).length },
    };
  }

  /** One statutory body's monthly list. which: 'epf' | 'socso' | 'pcb' */
  function statutoryCsv(which, slips, emps) {
    const e = (uid) => (emps || []).find((x) => x.uid === uid) || {};
    if (which === 'epf') {
      return csv([['EPF member no', 'IC / Passport', 'Name', 'Wages', 'Employee share', 'Employer share', 'Total'],
        ...slips.filter((s) => s.statutory.epfEe || s.statutory.epfEr).map((s) => { const x = e(s.uid);
          return [(x.epf || {}).no || '', x.ic || '', s.name, m2(s.wages.epf), m2(s.statutory.epfEe), m2(s.statutory.epfEr), m2(s.statutory.epfEe + s.statutory.epfEr)]; })]);
    }
    if (which === 'socso') {
      return csv([['IC / Passport', 'SOCSO no', 'Name', 'Wages', 'Category', 'SOCSO employee', 'SOCSO employer', 'EIS employee', 'EIS employer'],
        ...slips.filter((s) => s.statutory.socsoEr || s.statutory.eisEr).map((s) => { const x = e(s.uid);
          return [x.ic || '', x.socsoNo || '', s.name, m2(s.wages.socso), s.statutory.socsoCategory || '', m2(s.statutory.socsoEe), m2(s.statutory.socsoEr), m2(s.statutory.eisEe), m2(s.statutory.eisEr)]; })]);
    }
    return csv([['Income tax no', 'IC / Passport', 'Name', 'PCB', 'Zakat'],
      ...slips.filter((s) => s.statutory.pcb || s.statutory.zakat).map((s) => { const x = e(s.uid);
        return [(x.tax || {}).no || '', x.ic || '', s.name, m2(s.statutory.pcb), m2(s.statutory.zakat)]; })]);
  }

  /** EA form figures for a person's year from that year's slips. */
  function eaForm(year, slips, emp = {}) {
    const mine = (slips || []).filter((s) => String(s.month).slice(0, 4) === String(year) && (!emp.uid || s.uid === emp.uid));
    const t = (f) => rm(mine.reduce((s, x) => s + num(f(x)), 0));
    const salary = t((s) => byKind(s, 'basic') + byKind(s, 'overtime') + byKind(s, 'other'));
    const commissionTotal = t((s) => byKind(s, 'commission'));
    const bonus = t((s) => byKind(s, 'bonus'));
    const allowances = t((s) => byKind(s, 'allowance'));
    return {
      year: Number(year), months: mine.length,
      salary, commission: commissionTotal, bonus, allowances,
      grossTotal: rm(salary + commissionTotal + bonus + allowances),
      epf: t((s) => s.statutory.epfEe), socso: t((s) => s.statutory.socsoEe), eis: t((s) => s.statutory.eisEe),
      pcb: t((s) => s.statutory.pcb), zakat: t((s) => s.statutory.zakat),
      claims: t((s) => byKind(s, 'claim')),
      // Outside Malaysia: each contribution and the tax for the year
      contributions: ruleNames(mine).contributions.map((c) => ({ ...c, ee: t((s) => contribOf(s, c.id).ee), er: t((s) => contribOf(s, c.id).er) })),
      tax: { name: ruleNames(mine).tax, amount: t(taxOf) },
      rules: ruleSlips(mine),
    };
  }

  // ───────── Printable payslip and EA statement (HTML) ─────────
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const monthLabel = (ym) => {
    const [y, m] = String(ym).split('-').map(Number);
    return ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1] + ' ' + y;
  };
  const SLIP_CSS = `body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:24px;font-size:12px}
    .slip{max-width:760px;margin:0 auto 28px;border:1px solid #ccc;border-radius:6px;padding:20px;page-break-after:always}
    .slip:last-child{page-break-after:auto}
    h1{font-size:17px;margin:0}.muted{color:#666}.hdr{display:flex;justify-content:space-between;border-bottom:2px solid #111;padding-bottom:8px;margin-bottom:10px}
    .info{display:grid;grid-template-columns:1fr 1fr;gap:2px 18px;margin-bottom:12px}
    .cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
    table{width:100%;border-collapse:collapse}th,td{padding:4px 6px;text-align:left;border-bottom:1px solid #eee}
    th{background:#f3f4f6;font-size:11px;text-transform:uppercase}td.r,th.r{text-align:right}
    .tot td{font-weight:bold;border-top:1px solid #999}.net{margin-top:12px;padding:10px;background:#f3f4f6;display:flex;justify-content:space-between;font-size:15px;font-weight:bold}
    .foot{margin-top:12px;font-size:10px;color:#666}
    @media(max-width:560px){.cols,.info{grid-template-columns:1fr}}
    @media print{body{padding:0}.slip{border:none}}`;

  /** A payslip as HTML (one .slip block). */
  function slipHtml(s, ctx = {}) {
    const co = ctx.company || {};
    const emp = ctx.employee || {};
    const row = (l, a) => `<tr><td>${esc(l)}</td><td class="r">${m2(a)}</td></tr>`;
    const info = (k, v) => (v ? `<div><span class="muted">${esc(k)}:</span> ${esc(v)}</div>` : '');
    return `<div class="slip">
      <div class="hdr"><div><h1>${esc(co.name || 'Payslip')}</h1><div class="muted">${esc([co.reg, co.address].filter(Boolean).join(' · '))}</div></div>
        <div style="text-align:right"><strong>PAYSLIP</strong><div>${esc(monthLabel(s.month))}</div>${s.status === 'draft' ? '<div style="color:#b45309">DRAFT</div>' : ''}</div></div>
      <div class="info">${info('Name', s.name)}${info('Staff no', s.staffNo)}${info(LOC.idLabel, emp.ic)}${info('Position', emp.position)}
        ${Array.isArray(s.contributions) ? info('Member no', emp.memberNo) : info('EPF no', (emp.epf || {}).no) + info('SOCSO no', emp.socsoNo)}${info('Tax no', (emp.tax || {}).no)}
        ${info('Paid by', s.payMethod === 'cash' ? 'Cash' : [(emp.bank || {}).name, (emp.bank || {}).account ? '••••' + String(emp.bank.account).slice(-4) : ''].filter(Boolean).join(' ') || 'Bank transfer')}</div>
      <div class="cols">
        <table><thead><tr><th>Earnings</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>${(s.earnings || []).map((e) => row(e.label, e.amount)).join('')}
          <tr class="tot"><td>Gross pay</td><td class="r">${m2(s.gross)}</td></tr></tbody></table>
        <table><thead><tr><th>Deductions</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>${(s.deductions || []).map((d) => row(d.label, d.amount)).join('') || '<tr><td class="muted">None</td><td></td></tr>'}
          <tr class="tot"><td>Total deductions</td><td class="r">${m2(s.totalDeductions)}</td></tr></tbody></table>
      </div>
      <div class="net"><span>NET PAY</span><span>${esc(LOC.money(s.net, { group: false }))}</span></div>
      <table style="margin-top:12px"><thead><tr><th>Employer contributions</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>${(s.employer || []).map((e) => row(e.label, e.amount)).join('') || '<tr><td class="muted">None</td><td></td></tr>'}</tbody></table>
      ${(s.notes || []).length ? `<div class="foot">${s.notes.map(esc).join('<br>')}</div>` : ''}
      <div class="foot">${esc(ctx.footer || 'This payslip is computer generated; no signature is required.')}</div>
    </div>`;
  }

  /** Statement of remuneration for the year (EA form figures) as HTML. */
  function eaHtml(ea, ctx = {}) {
    const co = ctx.company || {};
    const emp = ctx.employee || {};
    const row = (l, a) => `<tr><td>${esc(l)}</td><td class="r">${m2(a)}</td></tr>`;
    // Outside Malaysia: a yearly pay statement with the company's own deductions.
    if (ea.rules) return `<div class="slip">
      <div class="hdr"><div><h1>${esc(co.name || '')}</h1></div><div style="text-align:right"><strong>YEARLY PAY STATEMENT</strong><div>Year ${esc(ea.year)}</div></div></div>
      <div class="info"><div><span class="muted">Name:</span> ${esc(emp.name)}</div><div><span class="muted">${esc(LOC.idLabel)}:</span> ${esc(emp.ic || '')}</div>
        <div><span class="muted">Tax no:</span> ${esc((emp.tax || {}).no || '')}</div><div><span class="muted">Months paid:</span> ${ea.months}</div></div>
      <table><thead><tr><th>Pay</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>
        ${row('Salary, wages, overtime', ea.salary)}${row('Commission', ea.commission)}${row('Bonus', ea.bonus)}${row('Allowances', ea.allowances)}
        <tr class="tot"><td>Total</td><td class="r">${m2(ea.grossTotal)}</td></tr></tbody></table>
      <table style="margin-top:12px"><thead><tr><th>Deducted</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>
        ${(ea.contributions || []).map((c) => row(`${c.name} — employee share`, c.ee)).join('')}${ea.tax && ea.tax.name ? row(ea.tax.name, ea.tax.amount) : ''}</tbody></table>
      <table style="margin-top:12px"><thead><tr><th>Paid by the employer</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>
        ${(ea.contributions || []).filter((c) => c.er).map((c) => row(c.name, c.er)).join('') || '<tr><td class="muted">None</td><td></td></tr>'}</tbody></table>
    </div>`;
    return `<div class="slip">
      <div class="hdr"><div><h1>${esc(co.name || '')}</h1><div class="muted">Employer no (E): ${esc(co.eNo || '—')}</div></div>
        <div style="text-align:right"><strong>EA STATEMENT</strong><div>Year ${esc(ea.year)}</div></div></div>
      <div class="info"><div><span class="muted">Name:</span> ${esc(emp.name)}</div><div><span class="muted">IC / Passport:</span> ${esc(emp.ic || '')}</div>
        <div><span class="muted">Tax no:</span> ${esc((emp.tax || {}).no || '')}</div><div><span class="muted">EPF no:</span> ${esc((emp.epf || {}).no || '')}</div>
        <div><span class="muted">Position:</span> ${esc(emp.position || '')}</div><div><span class="muted">Months paid:</span> ${ea.months}</div></div>
      <table><thead><tr><th>B. Employment income</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>
        ${row('Gross salary, wages, overtime', ea.salary)}${row('Commission', ea.commission)}${row('Bonus', ea.bonus)}${row('Allowances', ea.allowances)}
        <tr class="tot"><td>Total</td><td class="r">${m2(ea.grossTotal)}</td></tr></tbody></table>
      <table style="margin-top:12px"><thead><tr><th>D / E. Deductions and contributions</th><th class="r">${esc(LOC.symbol)}</th></tr></thead><tbody>
        ${row('Monthly tax deductions (PCB) paid', ea.pcb)}${row('Zakat paid through salary', ea.zakat)}
        ${row('EPF — employee share', ea.epf)}${row('SOCSO — employee share', ea.socso)}${row('EIS — employee share', ea.eis)}</tbody></table>
      <div class="foot">Figures for Form EA (Borang EA). Copy them to the official LHDN form, or give this statement with it.</div>
    </div>`;
  }

  /** A whole printable document around slip / EA blocks. */
  const printDoc = (title, blocks) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${SLIP_CSS}</style></head><body>${blocks}</body></html>`;

  const api = { ruleSlips, ruleTotals, contributionsCsv, KINDS, OT_DAY, rates, overtimePay, commission, employedShare, workDaysBetween, monthWorkDays, dayRate, restDayExtra, payPreview, build, ytdBefore, csv, bankCsv, cashList, registerCsv, statutoryTotals, statutoryCsv, eaForm, slipHtml, eaHtml, printDoc, monthLabel, SLIP_CSS };
  root.HrPayroll = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
