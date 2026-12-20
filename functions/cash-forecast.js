// ═══════════════ CASH-FLOW FORECAST (13 weeks) ═══════════════
// Will there be enough money in the bank in week 6? Week by week for 13
// weeks, from what the books already hold:
//
//   Money in   open invoices, on their due date moved by how late that
//              customer usually pays (invoices over 90 days late are left
//              out as doubtful); and new sales at the last 3 months' rate,
//              collected after the usual time from invoice to payment.
//   Money out  open supplier bills on their due date; new purchases at the
//              last 3 months' rate, paid after the usual supplier terms;
//              payroll (salaries + employer EPF/SOCSO/EIS in the books) on
//              pay day; day-to-day expenses at the last 3 months' rate.
//   Plan       items Finance adds: one-off (a big stock buy, a tax payment)
//              or repeating weekly or monthly (rent, a loan).
//
// Week 1 runs from today to Sunday; weeks 2–13 are Monday to Sunday. The
// starting point is cash + bank in the books today.
//
// Plan:      stsb_cash_plan/main { minBalance, payDay, newSales, newPurchases,
//            items: [{ id, label, dir: 'in'|'out', amount, date, repeat }],
//            updatedBy, updatedByName, updatedAt }
// Snapshots: stsb_cash_snaps/{Monday} { weekStart, at, by, opening, weeks }
//            the forecast as first seen in a week, to compare with what
//            really happened (how accurate the forecast is).
//
// Shared by the ERP portal (/vendor/cash-forecast.js) and
// tests/cash-forecast.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const WEEKS = 13;
  const MAX_ITEMS = 60;
  const MAX_AMOUNT = 1e9;
  const DEFAULT_PAY_DAY = 7; // Malaysia: wages within 7 days after the month
  const HISTORY_MONTHS = 3;
  const DOUBTFUL_DAYS = 90;
  const MAX_LATE = 120;
  const DEFAULT_SALES_LAG = 30;
  const DEFAULT_BILL_LAG = 30;
  const PAYROLL_ACCOUNTS = [6000, 6010];
  const REPEATS = ['once', 'weekly', 'monthly'];

  // ── Dates (days since 1970, UTC, so no time zone shifts) ──
  const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s)) && !Number.isNaN(dayNum(s));
  function dayNum(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
    if (!m) return NaN;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 ? d.getTime() / 864e5 : NaN;
  }
  function dayStr(n) { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; }
  const addDays = (s, n) => dayStr(dayNum(s) + n);
  const weekday = (s) => (new Date(dayNum(s) * 864e5).getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  const mondayOf = (s) => addDays(s, -weekday(s));
  const day = (v) => str(v).slice(0, 10);
  const monthOf = (s) => str(s).slice(0, 7);
  function lastDayOfMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); } // m 1-based
  function prevMonths(today, n) {
    const out = [];
    let [y, m] = today.split('-').map(Number);
    for (let i = 0; i < n; i++) { m--; if (m < 1) { m = 12; y--; } out.push(`${y}-${pad(m)}`); }
    return out;
  }

  /** The 13 weeks: [{ n, from, to, days }]. Week 1 is today to Sunday. */
  function weeks(today, n) {
    const count = n || WEEKS;
    const out = [];
    let from = today;
    for (let i = 1; i <= count; i++) {
      const to = addDays(from, 6 - weekday(from));
      out.push({ n: i, from, to, days: dayNum(to) - dayNum(from) + 1 });
      from = addDays(to, 1);
    }
    return out;
  }
  /** Index of the week a day falls in (days before the first week: week 1); -1 after the last. */
  function weekIndex(W, d) {
    if (!W.length) return -1;
    if (d <= W[0].to) return 0;
    for (let i = 1; i < W.length; i++) if (d <= W[i].to) return i;
    return -1;
  }

  // ── What the books say about the past ──
  const liveInvoice = (v) => v && !['void', 'cancelled'].includes(v.status);
  function balanceOf(v) {
    if (!liveInvoice(v)) return 0;
    if (v.balance !== undefined) return r2(v.balance);
    return v.status === 'paid' ? 0 : r2(v.total);
  }
  // Waiting for approval or turned down: not in the books yet (as js/payables.js counts).
  const counts = (v) => !(v && v.approval && ['pending', 'rejected'].includes(v.approval.status));

  /**
   * How late customers pay, from invoices paid in the last 6 months:
   * per outlet and overall, days after the due date (weighted by amount),
   * and the overall days from invoice to payment (for new sales).
   */
  function payHabits(invoices, today) {
    const since = addDays(today, -183);
    const per = {}; let lateW = 0, lateSum = 0, lagW = 0, lagSum = 0;
    for (const { v } of invoices || []) {
      if (!v || v.status !== 'paid' || !v.paidAt || !liveInvoice(v)) continue;
      const paid = day(v.paidAt);
      if (!isDay(paid) || paid < since) continue;
      const w = Math.max(0, num(v.total));
      if (!w) continue;
      const due = day(v.dueDate || v.date), date = day(v.date || v.dueDate);
      if (isDay(due)) {
        const late = Math.min(MAX_LATE, Math.max(0, dayNum(paid) - dayNum(due)));
        const k = v.outletId || 'name:' + str(v.customer);
        const p = per[k] = per[k] || { w: 0, s: 0, n: 0 };
        p.w += w; p.s += late * w; p.n++;
        lateW += w; lateSum += late * w;
      }
      if (isDay(date)) { lagW += w; lagSum += Math.min(MAX_LATE + 60, Math.max(0, dayNum(paid) - dayNum(date))) * w; }
    }
    const byOutlet = {};
    for (const [k, p] of Object.entries(per)) byOutlet[k] = { days: Math.round(p.s / p.w), paid: p.n };
    return {
      byOutlet,
      late: lateW ? Math.round(lateSum / lateW) : 0,
      lag: lagW ? Math.round(lagSum / lagW) : DEFAULT_SALES_LAG,
      known: lateW > 0,
    };
  }

  /** Average month of the last 3 complete months: sales, purchases, expenses, payroll; and supplier terms. */
  function averages({ invoices, bills, expenses, monthsNet, today }) {
    const months = prevMonths(today, HISTORY_MONTHS);
    const inM = new Set(months);
    const sum = (list, val, when) => (list || []).reduce((s, x) => (inM.has(monthOf(when(x))) ? s + val(x) : s), 0);
    const sales = sum(invoices, ({ v }) => (liveInvoice(v) ? num(v.total) : 0), ({ v }) => day(v && v.date));
    const okBill = (v) => v && v.status !== 'void' && counts(v);
    const purchases = sum(bills, ({ v }) => (okBill(v) ? num(v.total) : 0), ({ v }) => day(v && v.date));
    const spent = sum(expenses, ({ v }) => (v && v.status !== 'void' && counts(v) ? num(v.amount) : 0), ({ v }) => day(v && v.date));
    let payroll = 0;
    for (const m of months) for (const a of PAYROLL_ACCOUNTS) payroll += num(monthsNet && monthsNet[m] && monthsNet[m][a]) / 100;
    // Supplier terms: bill date → due date, weighted by amount
    let tw = 0, ts = 0;
    for (const { v } of bills || []) {
      if (!okBill(v) || !isDay(day(v.date)) || !isDay(day(v.dueDate))) continue;
      const t = dayNum(day(v.dueDate)) - dayNum(day(v.date));
      if (t < 0 || t > 180) continue;
      const w = Math.max(0, num(v.total)); tw += w; ts += t * w;
    }
    const n = months.length;
    return {
      months: months.slice().reverse(),
      sales: r2(sales / n), purchases: r2(purchases / n), expenses: r2(spent / n), payroll: r2(Math.max(0, payroll) / n),
      billLag: tw ? Math.round(ts / tw) : DEFAULT_BILL_LAG,
    };
  }

  // ── The plan ──
  function cleanItem(x) {
    const it = x || {};
    return { id: str(it.id).slice(0, 40), label: str(it.label).slice(0, 80), dir: it.dir === 'in' ? 'in' : 'out',
      amount: r2(it.amount), date: day(it.date), repeat: REPEATS.includes(it.repeat) ? it.repeat : 'once' };
  }
  /** Why an item can't be saved ('' when fine). */
  function itemError(x) {
    const it = cleanItem(x);
    if (!it.label) return 'Give it a name, for example "Rent" or "Tax payment".';
    if (!(it.amount > 0)) return 'The amount must be more than zero.';
    if (it.amount > MAX_AMOUNT) return 'The amount is too large.';
    if (!isDay(it.date)) return 'Choose a date.';
    return '';
  }
  function cleanPlan(p) {
    const x = p || {};
    const payDay = Math.round(num(x.payDay));
    return {
      minBalance: Math.max(0, r2(x.minBalance)),
      payDay: payDay >= 1 && payDay <= 31 ? payDay : DEFAULT_PAY_DAY,
      newSales: x.newSales !== false,
      newPurchases: x.newPurchases !== false,
      items: (Array.isArray(x.items) ? x.items : []).map(cleanItem).filter((it) => !itemError(it)).slice(0, MAX_ITEMS),
    };
  }
  function planError(p) {
    const x = p || {};
    if (num(x.minBalance) < 0) return 'The minimum balance cannot be below zero.';
    if (num(x.minBalance) > MAX_AMOUNT) return 'The minimum balance is too large.';
    const pd = Math.round(num(x.payDay));
    if (x.payDay !== undefined && (pd < 1 || pd > 31)) return 'Pay day must be a day of the month (1–31).';
    const items = Array.isArray(x.items) ? x.items : [];
    if (items.length > MAX_ITEMS) return `At most ${MAX_ITEMS} planned items.`;
    for (const it of items) { const e = itemError(it); if (e) return `${str(it.label) || 'An item'}: ${e}`; }
    return '';
  }
  /** The days an item falls on between from and to. */
  function itemDays(it, from, to) {
    const out = [];
    if (!isDay(it.date)) return out;
    // once: on its day; a date already passed (not paid yet) counts today
    if (it.repeat === 'once') { if (it.date <= to) out.push(it.date < from ? from : it.date); return out; }
    if (it.repeat === 'weekly') {
      let d = it.date;
      if (d < from) d = addDays(d, Math.ceil((dayNum(from) - dayNum(d)) / 7) * 7);
      for (; d <= to; d = addDays(d, 7)) out.push(d);
      return out;
    }
    // monthly: the same day each month (the last day in shorter months)
    const want = Number(it.date.slice(8, 10));
    let [y, m] = from.split('-').map(Number);
    for (let i = 0; i < 5; i++) {
      const d = `${y}-${pad(m)}-${pad(Math.min(want, lastDayOfMonth(y, m)))}`;
      if (d >= from && d <= to && d >= it.date) out.push(d);
      m++; if (m > 12) { m = 1; y++; }
    }
    return out;
  }

  /**
   * The forecast.
   * @param {object} a { today, opening: {cash, bank}, invoices, bills, expenses, monthsNet, plan }
   *   invoices / bills / expenses: [{ id, v }] as read from stsb_invoices,
   *   stsb_purchase_invoices and stsb_expenses; monthsNet: { 'YYYY-MM': { account: cents } }.
   */
  function build(a) {
    const today = a.today;
    const plan = cleanPlan(a.plan);
    const W = weeks(today, WEEKS);
    const end = W[W.length - 1].to;
    const rows = W.map((w) => ({ ...w, customers: 0, newSales: 0, otherIn: 0, suppliers: 0, newPurchases: 0, payroll: 0, expenses: 0, otherOut: 0 }));
    const put = (d, key, amt) => { const i = weekIndex(W, d); if (i >= 0 && amt) rows[i][key] = rows[i][key] + amt; return i; };
    const habits = payHabits(a.invoices, today);
    const avg = averages({ ...a, today });
    const receipts = [], payments = [];
    let doubtful = 0, doubtfulCount = 0, laterIn = 0, laterOut = 0;

    // Open invoices
    for (const { id, v } of a.invoices || []) {
      const bal = balanceOf(v);
      if (bal <= 0.005) continue;
      const due = day(v.dueDate || v.date) || today;
      const k = v.outletId || 'name:' + str(v.customer);
      const h = habits.byOutlet[k];
      const late = h ? h.days : habits.late;
      if (isDay(due) && dayNum(today) - dayNum(due) > DOUBTFUL_DAYS) { doubtful += bal; doubtfulCount++; continue; }
      let when = isDay(due) ? addDays(due, late) : today;
      if (when < today) when = today;
      const i = put(when, 'customers', bal);
      if (i < 0) { laterIn += bal; continue; }
      receipts.push({ id, no: str(v.invoiceNo || id), who: str(v.customer) || '—', due, when, week: i + 1, amount: r2(bal), late, overdue: due < today });
    }
    // Open supplier bills (approved, not void)
    for (const { id, v } of a.bills || []) {
      if (!v || v.status === 'void' || !counts(v)) continue;
      const bal = r2(v.balance !== undefined ? v.balance : v.total);
      if (bal <= 0.005) continue;
      const due = day(v.dueDate || v.date) || today;
      const when = !isDay(due) || due < today ? today : due;
      const i = put(when, 'suppliers', bal);
      if (i < 0) { laterOut += bal; continue; }
      payments.push({ id, no: str(v.billNo || id), who: str(v.supplierName) || '—', due, when, week: i + 1, amount: bal, overdue: isDay(due) && due < today });
    }
    // New sales and purchases at the recent rate: one day's worth each day,
    // collected / paid after the usual number of days.
    const perDay = (m) => (m * 12) / 365;
    const daysAhead = dayNum(end) - dayNum(today);
    for (let k = 1; k <= daysAhead; k++) {
      const d = addDays(today, k);
      if (plan.newSales && avg.sales > 0) put(addDays(d, habits.lag), 'newSales', perDay(avg.sales));
      if (plan.newPurchases && avg.purchases > 0) put(addDays(d, avg.billLag), 'newPurchases', perDay(avg.purchases));
      if (avg.expenses > 0) put(d, 'expenses', perDay(avg.expenses));
    }
    // Payroll on pay day each month
    const paydays = [];
    if (avg.payroll > 0) {
      let [y, m] = today.split('-').map(Number);
      for (let i = 0; i < 5; i++) {
        const d = `${y}-${pad(m)}-${pad(Math.min(plan.payDay, lastDayOfMonth(y, m)))}`;
        if (d >= today && d <= end) { put(d, 'payroll', avg.payroll); paydays.push(d); }
        m++; if (m > 12) { m = 1; y++; }
      }
    }
    // Planned items
    const planned = [];
    for (const it of plan.items) {
      for (const d of itemDays(it, today, end)) {
        const i = put(d, it.dir === 'in' ? 'otherIn' : 'otherOut', it.amount);
        if (i >= 0) planned.push({ ...it, when: d, week: i + 1 });
      }
    }

    // Running balance
    const opening = r2(num(a.opening && a.opening.cash) + num(a.opening && a.opening.bank));
    let bal = opening, lowest = null, firstLow = null;
    for (const r of rows) {
      for (const k of ['customers', 'newSales', 'otherIn', 'suppliers', 'newPurchases', 'payroll', 'expenses', 'otherOut']) r[k] = r2(r[k]);
      r.in = r2(r.customers + r.newSales + r.otherIn);
      r.out = r2(r.suppliers + r.newPurchases + r.payroll + r.expenses + r.otherOut);
      r.open = r2(bal);
      bal = r2(bal + r.in - r.out);
      r.close = bal;
      r.net = r2(r.in - r.out);
      r.low = bal < plan.minBalance;
      if (!lowest || bal < lowest.close) lowest = { week: r.n, from: r.from, close: bal };
      if (r.low && !firstLow) firstLow = { week: r.n, from: r.from, close: bal };
    }
    receipts.sort((x, y) => x.when.localeCompare(y.when) || y.amount - x.amount);
    payments.sort((x, y) => x.when.localeCompare(y.when) || y.amount - x.amount);
    planned.sort((x, y) => x.when.localeCompare(y.when));
    return {
      today, end, opening, plan, weeks: rows, closing: bal,
      totalIn: r2(rows.reduce((s, r) => s + r.in, 0)), totalOut: r2(rows.reduce((s, r) => s + r.out, 0)),
      lowest, firstLow, lowWeeks: rows.filter((r) => r.low).length,
      receipts, payments, planned, paydays,
      doubtful: r2(doubtful), doubtfulCount, laterIn: r2(laterIn), laterOut: r2(laterOut),
      habits: { late: habits.late, lag: habits.lag, known: habits.known, outlets: Object.keys(habits.byOutlet).length },
      averages: avg,
    };
  }

  // ── How accurate it was ──
  /** The forecast to keep for the week (only what is needed to compare later). */
  function snapshot(F, by, at) {
    return {
      weekStart: mondayOf(F.today), at: str(at), by: str(by), opening: F.opening,
      weeks: F.weeks.map((w) => ({ from: w.from, to: w.to, in: w.in, out: w.out, close: w.close })),
    };
  }
  /**
   * Money that really came in and went out of cash and bank between two days,
   * from journal entries ({ date, lines: [{ account, debit, credit }] }).
   * Moves between cash and bank cancel out within an entry.
   */
  function actual(entries, from, to, accounts) {
    const acc = new Set((accounts || [1000, 1010]).map(Number));
    let inn = 0, out = 0;
    for (const e of entries || []) {
      const d = day(e.date);
      if (!d || d < from || d > to || e.void || e.reversed === true) continue;
      let net = 0;
      for (const l of e.lines || []) if (acc.has(Number(l.account))) net += num(l.debit) - num(l.credit);
      if (net > 0) inn += net; else out -= net;
    }
    return { in: r2(inn), out: r2(out), net: r2(inn - out) };
  }
  /** Forecast against what happened for a past week of a snapshot. */
  function compare(snapWeek, act) {
    const pin = num(snapWeek.in), pout = num(snapWeek.out);
    const miss = (p, x) => (p > 0 ? Math.round(((x - p) / p) * 1000) / 10 : null);
    return {
      from: snapWeek.from, to: snapWeek.to,
      forecastIn: r2(pin), actualIn: act.in, inDiff: r2(act.in - pin), inPct: miss(pin, act.in),
      forecastOut: r2(pout), actualOut: act.out, outDiff: r2(act.out - pout), outPct: miss(pout, act.out),
      forecastNet: r2(pin - pout), actualNet: act.net,
    };
  }

  /** Rows for the Excel download. */
  function sheet(F) {
    const head = ['Week', 'From', 'To', 'Opening', 'Customers (open invoices)', 'New sales', 'Other in', 'Money in',
      'Suppliers (open bills)', 'New purchases', 'Payroll', 'Expenses', 'Other out', 'Money out', 'Closing', `Below ${F.plan.minBalance}`];
    const body = F.weeks.map((w) => [w.n, w.from, w.to, w.open, w.customers, w.newSales, w.otherIn, w.in,
      w.suppliers, w.newPurchases, w.payroll, w.expenses, w.otherOut, w.out, w.close, w.low ? 'Yes' : '']);
    return { head, body };
  }

  const api = {
    WEEKS, MAX_ITEMS, MAX_AMOUNT, DEFAULT_PAY_DAY, HISTORY_MONTHS, DOUBTFUL_DAYS, PAYROLL_ACCOUNTS, REPEATS,
    dayNum, addDays, mondayOf, weekday, weeks, weekIndex, prevMonths,
    balanceOf, payHabits, averages, cleanItem, itemError, cleanPlan, planError, itemDays,
    build, snapshot, actual, compare, sheet,
  };
  root.CashForecast = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
