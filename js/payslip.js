// ═══════════════ PAYSLIP: a month's pay from attendance ═══════════════
// Pay settings live on the user's profile (users/{uid}.pay), set by an admin
// in Users → 💰 Pay:
//   { type: 'monthly' | 'daily', rate, allowance, proRate, workDays }
// monthly: the salary for the month; with proRate it is cut for days not
//          present: rate × min(present, workDays) ÷ workDays.
// daily:   rate × days present.
// Allowance is added; staff advance instalments due that month (from
// js/advance-core.js deductionsForMonth) are taken off.
// Used by js/attendance.js and tests/payslip.test.js.
(function (root) {
  'use strict';
  const rm = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const pos = (n) => (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : 0);

  /** Pay settings, cleaned (null when none are set). */
  function payProfile(user) {
    const p = (user && user.pay) || null;
    if (!p || !['monthly', 'daily'].includes(p.type) || !pos(p.rate)) return null;
    const wd = Math.floor(Number(p.workDays));
    return {
      type: p.type,
      rate: rm(p.rate),
      allowance: rm(pos(p.allowance)),
      proRate: p.type === 'monthly' && p.proRate === true,
      workDays: wd >= 1 && wd <= 31 ? wd : 26,
    };
  }

  /**
   * The payslip for one person and month.
   * @param {object} a
   * @param {string} a.month 'YYYY-MM'
   * @param {{present: number, totalMins: number, fullDays: number, missedOut: number}} a.attendance
   *   from summarizeMyAttendance (js/attendance.js)
   * @param {object|null} a.profile from payProfile
   * @param {{label: string, amount: number}[]} [a.deductions]
   * @return {object} earnings, deductions, gross, totalDeductions, net
   */
  function build({ month, attendance, profile, deductions = [] }) {
    const att = attendance || { present: 0, totalMins: 0, fullDays: 0, missedOut: 0 };
    const earnings = [];
    let basicNote = '';
    if (profile) {
      if (profile.type === 'daily') {
        earnings.push({ label: `Daily pay (${att.present} day${att.present === 1 ? '' : 's'} × ${profile.rate.toFixed(2)})`, amount: rm(profile.rate * att.present) });
      } else if (profile.proRate) {
        const days = Math.min(att.present, profile.workDays);
        earnings.push({ label: `Basic salary (${days} of ${profile.workDays} days)`, amount: rm((profile.rate * days) / profile.workDays) });
      } else {
        earnings.push({ label: 'Basic salary', amount: profile.rate });
      }
      if (profile.allowance) earnings.push({ label: 'Allowance', amount: profile.allowance });
    } else {
      basicNote = 'No pay set for this person (Users → 💰 Pay).';
    }
    const ded = (deductions || []).filter((d) => pos(d.amount)).map((d) => ({ label: d.label || 'Deduction', amount: rm(d.amount) }));
    const gross = rm(earnings.reduce((s, e) => s + e.amount, 0));
    const totalDeductions = rm(ded.reduce((s, d) => s + d.amount, 0));
    return {
      month, attendance: att, profile, earnings, deductions: ded, gross, totalDeductions,
      // Never below zero: anything left is carried by the advance schedule.
      net: rm(Math.max(0, gross - totalDeductions)),
      note: basicNote,
    };
  }

  /** Advance instalments due in the month, as payslip deduction lines. */
  function advanceDeductions(rows) {
    const label = { salary: 'Salary advance', cash: 'Cash advance', loan: 'Staff loan' };
    return (rows || []).map((r) => ({
      label: `${label[r.advance && r.advance.type] || 'Advance'}${r.overdue ? ` (from ${r.entry.month})` : ''}`,
      amount: r.entry && r.entry.amount,
    }));
  }

  /** CSV text for attendance rows (Excel opens it; values that look like formulas are quoted). */
  function attendanceCsv(rows) {
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const head = ['Date', 'Staff', 'Check in', 'Check out', 'Hours', 'Status'];
    return [head, ...rows.map((r) => [r.date, r.name, r.checkInTime, r.checkOutTime, r.hours, r.status])]
      .map((line) => line.map(cell).join(',')).join('\r\n');
  }

  const api = { payProfile, build, advanceDeductions, attendanceCsv };
  root.Payslip = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
