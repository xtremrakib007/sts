// ═══════════════ MY EARNINGS THIS MONTH ═══════════════
// A rep's pay so far this month, before deductions: salary, allowances,
// commission on the month's sales (same rule as the payroll,
// js/hr-payroll.js commission()), approved claims waiting for the next
// salary, how much more sales reach the next commission slab, and the month
// end at the current pace. An estimate: the payslip from the ERP is final.
// Used by the Sales App home screen (js/misc.js) and tests/earnings.test.js.
(function (root) {
  'use strict';
  const P = root.HrPayroll || (typeof require === 'function' ? require('./hr-payroll.js') : null);
  const RR = root.RepReports || (typeof require === 'function' ? require('./rep-reports.js') : null);
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const rm = (v) => Math.round(num(v) * 100) / 100;
  const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

  /** Days passed in the month (today counts), all days for a past month. */
  function elapsedDays(month, today) {
    if (today.slice(0, 7) === month) return Number(today.slice(8, 10));
    return today.slice(0, 7) > month ? daysIn(month) : 0;
  }

  /** The next slab above the base: {from, pct, need, gain} or null. */
  function nextSlab(rule, base) {
    if (!rule) return null;
    const slabs = [...(rule.slabs || [])].sort((a, b) => num(a.from) - num(b.from));
    const now = P.commission(rule, { sales: base, delivered: base, collected: base });
    const s = slabs.find((x) => num(x.from) > base && num(x.pct) > now.pct);
    if (!s) return null;
    const at = P.commission(rule, { sales: num(s.from), delivered: num(s.from), collected: num(s.from) });
    return { from: num(s.from), pct: num(s.pct), need: rm(num(s.from) - base), gain: rm(at.amount - now.amount) };
  }

  const BASIS = { sales: 'sales', delivered: 'delivered sales', collected: 'collections' };

  /**
   * @param {{uid, emp, orders, collections, daysWorked, claims, month, today}} p
   *   emp: stsb_hr_employees doc (pay); daysWorked: days checked in this month;
   *   claims: the rep's claims (approved, not yet on a payslip, count).
   */
  function estimate({ uid, emp, orders = [], collections = [], daysWorked = 0, claims = [], month, today }) {
    const pay = (emp && emp.pay) || {};
    const rule = pay.commission && pay.commission.basis ? pay.commission : null;
    const from = `${month}-01`, to = `${month}-${String(daysIn(month)).padStart(2, '0')}`;
    const perf = RR.performance({ reps: [{ uid }], orders, collections, from, to })[0];
    const c = rule ? P.commission(rule, perf) : { base: 0, pct: 0, amount: 0 };
    const days = num(daysWorked);
    const basic = pay.type === 'daily' ? rm(num(pay.rate) * days) : rm(pay.rate);
    const allowances = rm((pay.allowances || []).reduce((s, a) => s + (a.per === 'day' ? num(a.amount) * days : num(a.amount)), 0));
    const claimsDue = rm(claims.filter((x) => x.status === 'approved' && !x.payrollMonth && x.kind !== 'overtime')
      .reduce((s, x) => s + num(x.approvedAmount ?? x.amount), 0));
    const el = elapsedDays(month, today), total = daysIn(month);
    const projectedBase = el ? rm((c.base / el) * total) : c.base;
    const projected = rule ? P.commission(rule, { sales: projectedBase, delivered: projectedBase, collected: projectedBase }) : { amount: 0, pct: 0 };
    const sofar = rm(basic + allowances + c.amount + claimsDue);
    // Month end: monthly pay is fixed; daily pay grows with the days still to work.
    const dailyLeft = pay.type === 'daily' && el ? rm((num(pay.rate) + (pay.allowances || []).filter((a) => a.per === 'day').reduce((s, a) => s + num(a.amount), 0)) * days / el * (total - el)) : 0;
    return {
      hasPay: !!(emp && emp.pay && (num(pay.rate) || rule)),
      hasRule: !!rule,
      basis: rule ? rule.basis : '', basisLabel: rule ? BASIS[rule.basis] || 'sales' : '',
      base: c.base, pct: c.pct, commission: c.amount,
      next: rule ? nextSlab(rule, c.base) : null,
      basic, allowances, claimsDue, daysWorked: days,
      soFar: sofar,
      projectedBase, projectedCommission: projected.amount, projectedPct: projected.pct,
      projectedTotal: rm(sofar - c.amount + projected.amount + dailyLeft),
      daysLeft: Math.max(0, total - el),
    };
  }

  const api = { estimate, nextSlab, elapsedDays };
  root.MyEarnings = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
