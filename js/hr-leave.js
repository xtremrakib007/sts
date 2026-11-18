// ═══════════════ HR: LEAVE ═══════════════
// Entitlements, day counts and balances for HR → Leave (ERP portal) and
// My HR (Sales App). Tested in tests/hr-leave.test.js.
//
// Defaults follow the Employment Act 1955 (s.60E annual, s.60F sick and
// hospitalisation, s.37 maternity, s.60FA paternity); every number can be
// changed in HR Settings (config/hr → leavePolicy).
//
// Request: stsb_hr_leave/{id}
//   uid, staffName, type, from 'YYYY-MM-DD', to, half: '' | 'am' | 'pm',
//   days, reason, status: pending | approved | rejected | cancelled,
//   decidedBy, decidedAt, note
(function (root) {
  'use strict';
  const LOC = root.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);

  const LEAVE_TYPES = {
    annual: { label: 'Annual leave', paid: true },
    sick: { label: 'Sick leave (MC)', paid: true },
    hospital: { label: 'Hospitalisation', paid: true },
    maternity: { label: 'Maternity leave', paid: true, calendar: true },
    paternity: { label: 'Paternity leave', paid: true },
    compassionate: { label: 'Compassionate leave', paid: true },
    replacement: { label: 'Replacement leave', paid: true },
    unpaid: { label: 'Unpaid leave', paid: false },
  };

  // Days a year by completed years of service: [< 2 years, 2 – < 5, 5 and more].
  const DEFAULT_POLICY = {
    annual: [8, 12, 16],
    sick: [14, 18, 22],
    hospital: [60, 60, 60],
    maternity: [98, 98, 98],
    paternity: [7, 7, 7],
    compassionate: [3, 3, 3],
    replacement: [0, 0, 0],
    unpaid: [null, null, null], // no limit
    carryForwardMax: 5, // annual leave days that move to next year
    restDays: (LOC && LOC.restDays) || [0], // 0 = Sunday … 6 = Saturday; the country's (js/countries.js)
    halfDayDays: [], // e.g. [6]: Saturday is a half working day
    holidays: [], // public holidays 'YYYY-MM-DD'
  };

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const parse = (s) => Date.parse(String(s || '') + 'T00:00:00Z');

  /** Every date from..to (inclusive), at most two years. */
  function eachDay(from, to) {
    const out = [];
    let t = parse(from);
    const end = parse(to);
    while (Number.isFinite(t) && Number.isFinite(end) && t <= end && out.length < 731) { out.push(ymd(t)); t += 86400000; }
    return out;
  }

  const weekday = (s) => new Date(parse(s)).getUTCDay();

  function policyOf(p) {
    const out = { ...DEFAULT_POLICY, ...(p || {}) };
    for (const k of Object.keys(LEAVE_TYPES)) if (!Array.isArray(out[k])) out[k] = DEFAULT_POLICY[k];
    return out;
  }

  /** Completed years of service on a date. */
  function serviceYears(joinDate, onDate) {
    const j = String(joinDate || ''), o = String(onDate || '');
    if (!/^\d{4}-\d{2}-\d{2}/.test(j) || !/^\d{4}-\d{2}-\d{2}/.test(o)) return 0;
    let y = Number(o.slice(0, 4)) - Number(j.slice(0, 4));
    if (o.slice(5, 10) < j.slice(5, 10)) y--;
    return Math.max(0, y);
  }

  /**
   * Days of leave a person is entitled to in a year (before carry forward).
   * Annual leave is pro-rated by completed months in the joining or leaving
   * year (EA s.60E(1A)); half a day or more rounds up to a day.
   * @return {number|null} null = no limit
   */
  function entitlement(type, emp, year, policy) {
    const pol = policyOf(policy);
    const row = pol[type];
    if (!row) return 0;
    const yearEnd = `${year}-12-31`;
    const yrs = serviceYears(emp.joinDate, yearEnd);
    const days = row[yrs >= 5 ? 2 : yrs >= 2 ? 1 : 0];
    if (days == null) return null;
    if (type === 'paternity' && emp.gender === 'female') return 0;
    if (type === 'maternity' && emp.gender === 'male') return 0;
    if (type !== 'annual') return days;
    const join = String(emp.joinDate || '');
    const leave = String(emp.leaveDate || '');
    const startM = join.slice(0, 4) === String(year) ? Number(join.slice(5, 7)) : 1;
    const endM = leave.slice(0, 4) === String(year) ? Number(leave.slice(5, 7)) : 12;
    if (join && join.slice(0, 4) > String(year)) return 0;
    const months = Math.max(0, endM - startM + 1);
    if (months >= 12) return days;
    return Math.floor((days * months) / 12 + 0.5);
  }

  /**
   * Leave days a request takes: working days only (rest days and public
   * holidays don't count; a half working day counts 0.5), or every calendar
   * day for maternity. A one-day request can be a half day.
   */
  function countDays(req, policy) {
    const pol = policyOf(policy);
    const t = LEAVE_TYPES[req.type] || {};
    const days = eachDay(req.from, req.to || req.from);
    if (!days.length) return 0;
    if (t.calendar) return days.length;
    const hol = new Set(pol.holidays || []);
    let n = 0;
    for (const d of days) {
      const wd = weekday(d);
      if ((pol.restDays || []).includes(wd) || hol.has(d)) continue;
      n += (pol.halfDayDays || []).includes(wd) ? 0.5 : 1;
    }
    if (days.length === 1 && req.half && n > 0) n = 0.5;
    return n;
  }

  /** Days of a request that fall in a month 'YYYY-MM' (for payroll). */
  function daysInMonth(req, month, policy) {
    const from = req.from > `${month}-01` ? req.from : `${month}-01`;
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    const end = `${month}-${pad(last)}`;
    const to = (req.to || req.from) < end ? (req.to || req.from) : end;
    if (from > to) return 0;
    return countDays({ ...req, from, to, half: req.from === (req.to || req.from) ? req.half : '' }, policy);
  }

  const inYear = (r, year) => String(r.from || '').slice(0, 4) === String(year);
  const used = (rows, type, year) => rows.filter((r) => r.type === type && inYear(r, year)).reduce((s, r) => s + (Number(r.days) || 0), 0);

  /**
   * Each leave type's balance for a person in a year.
   * @param {object[]} requests the person's requests (any status)
   * @return {{[type]: {entitled, carried, taken, pending, balance}}} balance null = no limit
   */
  function balances(emp, requests, year, policy) {
    const pol = policyOf(policy);
    const mine = (requests || []).filter((r) => !emp.uid || !r.uid || r.uid === emp.uid);
    const approved = mine.filter((r) => r.status === 'approved');
    const pending = mine.filter((r) => r.status === 'pending');
    const out = {};
    for (const type of Object.keys(LEAVE_TYPES)) {
      const ent = entitlement(type, emp, year, pol);
      let carried = 0;
      if (type === 'annual') {
        if (emp.carryForward && emp.carryForward[year] != null) carried = Number(emp.carryForward[year]) || 0;
        else {
          const prev = entitlement('annual', emp, year - 1, pol);
          if (prev) carried = Math.max(0, Math.min(Number(pol.carryForwardMax) || 0, prev - used(approved, 'annual', year - 1)));
        }
      }
      const taken = used(approved, type, year);
      const pend = used(pending, type, year);
      out[type] = {
        entitled: ent,
        carried,
        taken,
        pending: pend,
        balance: ent == null ? null : Math.round((ent + carried - taken) * 2) / 2,
      };
    }
    return out;
  }

  /** What is wrong with a new request, or '' when it can be submitted. */
  function validate(req, emp, existing, policy) {
    if (!LEAVE_TYPES[req.type]) return 'Choose a leave type';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(req.from || '')) return 'Choose the first day';
    const to = req.to || req.from;
    if (to < req.from) return 'The last day is before the first day';
    if (to.slice(0, 4) !== req.from.slice(0, 4)) return 'Leave across two years: please apply for each year separately';
    const days = countDays({ ...req, to }, policy);
    if (!days) return 'Those days are all rest days or public holidays';
    const clash = (existing || []).find((r) => ['pending', 'approved'].includes(r.status) && r.uid === req.uid && r.from <= to && (r.to || r.from) >= req.from);
    if (clash) return `You already have ${LEAVE_TYPES[clash.type]?.label || 'leave'} on ${clash.from}${clash.to && clash.to !== clash.from ? ' – ' + clash.to : ''}`;
    const b = balances(emp, existing, Number(req.from.slice(0, 4)), policy)[req.type];
    if (b.balance != null && days > b.balance - b.pending) {
      return `Not enough ${LEAVE_TYPES[req.type].label.toLowerCase()}: ${Math.max(0, b.balance - b.pending)} day(s) left, this needs ${days}`;
    }
    return '';
  }

  /**
   * Leave in a payroll month: paid leave days and unpaid leave days.
   * @param {object[]} requests approved requests of one person
   */
  function monthLeave(requests, month, policy) {
    let paid = 0, unpaid = 0;
    for (const r of requests || []) {
      if (r.status !== 'approved') continue;
      const n = daysInMonth(r, month, policy);
      if (!n) continue;
      if (LEAVE_TYPES[r.type] && LEAVE_TYPES[r.type].paid === false) unpaid += n; else paid += n;
    }
    return { paid, unpaid };
  }

  /** Working days in a month by the policy (for daily pay and pro-rating). */
  function workingDays(month, policy) {
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    return countDays({ type: 'annual', from: `${month}-01`, to: `${month}-${pad(last)}` }, policy);
  }

  /** Who is off on each day of a month: { 'YYYY-MM-DD': [request, …] } */
  function calendar(requests, month) {
    const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
    const out = {};
    for (const d of eachDay(`${month}-01`, `${month}-${pad(last)}`)) out[d] = [];
    for (const r of requests || []) {
      if (!['approved', 'pending'].includes(r.status)) continue;
      for (const d of eachDay(r.from, r.to || r.from)) if (out[d]) out[d].push(r);
    }
    return out;
  }

  const api = { LEAVE_TYPES, DEFAULT_POLICY, policyOf, eachDay, serviceYears, entitlement, countDays, daysInMonth, balances, validate, monthLeave, workingDays, calendar };
  root.HrLeave = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
