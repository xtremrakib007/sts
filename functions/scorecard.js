// ═══════════════ SCORECARDS: how each department did this month ═══════════════
// The server (functions/index.js scorecardRefresh, every 3 hours, and
// myJobsApi /scorecard on demand) works out each department's measures for
// the month from what is already in the system, grades them against the
// targets in stsb_config/scorecard, and writes stsb_scorecards/{department}
// /months/{YYYY-MM}. ERP → ✅ My jobs shows a department's scorecard under
// its jobs; the Director and the owner see every department side by side.
// On Monday each department head gets a push with their scorecard.
//
// facts (read by the server, plain objects):
//   invoices      sales invoices (date, total, balance, status, customerId)
//   orders        orders delivered or packed lately (deliveryDate, deliveredAt, packedAt, date)
//   returns       returns (createdAt, status)
//   inventory     stock items
//   hqOrders      purchase orders (expectedDelivery, receivedAt, status)
//   dayCloses     daily closes ({ id: 'YYYY-MM-DD', closedAt })
//   bills         supplier bills not paid (dueDate, balance, status)
//   decided       HR leave, claims and advances decided ({ createdAt, decidedAt })
//   payroll       this month's payroll run, or null
//   outlets       outlets (createdAt)
//   feedback      delivery ratings from customers ({ at, rating }, functions/delivery-feedback.js)
//   openCases     customer problems still open ({ dept })
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r1 = (n) => Math.round(num(n) * 10) / 10;
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => (v == null ? '' : String(v));
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  /** 'YYYY-MM-DD' of a string, Date or Firestore Timestamp ('' if none). */
  const day = (v) => {
    if (!v) return '';
    if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '';
    if (typeof v.toDate === 'function') v = v.toDate();
    if (v instanceof Date && !isNaN(v)) return ymd(v);
    if (typeof v._seconds === 'number' || typeof v.seconds === 'number') return day(new Date((v._seconds ?? v.seconds) * 1000));
    return '';
  };
  const ms = (d) => Date.parse(`${d}T00:00:00Z`);
  const daysBetween = (a, b) => Math.round((ms(b) - ms(a)) / 864e5);
  const pct = (part, whole) => (whole > 0 ? r1((part / whole) * 100) : null);
  const avg = (list) => (list.length ? r1(list.reduce((s, x) => s + x, 0) / list.length) : null);
  /** The month before 'YYYY-MM'. */
  const prevMonth = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 1 ? `${y - 1}-12` : `${y}-${pad(mo - 1)}`; };
  /** The last day of 'YYYY-MM'. */
  const monthEnd = (m) => { const [y, mo] = m.split('-').map(Number); return ymd(new Date(y, mo, 0)); };
  const inMonth = (d, m) => !!d && d.slice(0, 7) === m;

  /**
   * The measures of each department. better: which way is good; target:
   * the default (null: none until someone sets one); unit: '%', 'days',
   * 'money', 'count' or 'stars'; cumulative: it grows through the month, so a
   * month not yet over is graded against its share of the target (pace).
   */
  const MEASURES = {
    sales: [
      { id: 'sales', label: 'Sales this month', unit: 'money', better: 'higher', target: null, cumulative: true },
      { id: 'avgInvoice', label: 'Average invoice', unit: 'money', better: 'higher', target: null },
      { id: 'activeCustomers', label: 'Customers who bought', unit: 'count', better: 'higher', target: null, cumulative: true },
      { id: 'newOutlets', label: 'New outlets', unit: 'count', better: 'higher', target: null, cumulative: true },
    ],
    distribution: [
      { id: 'onTime', label: 'Deliveries on time', unit: '%', better: 'higher', target: 90 },
      { id: 'returns', label: 'Returns', unit: 'count', better: 'lower', target: null, cumulative: true },
      { id: 'rating', label: 'Customer delivery rating', unit: 'stars', better: 'higher', target: 4.5 },
      { id: 'problemsOpen', label: 'Customer problems open now', unit: 'count', better: 'lower', target: 0 },
    ],
    warehouse: [
      { id: 'packedInTime', label: 'Orders packed in time', unit: '%', better: 'higher', target: 95 },
      { id: 'stockOuts', label: 'Items out of stock', unit: 'count', better: 'lower', target: 0 },
      { id: 'problemsOpen', label: 'Customer problems open now', unit: 'count', better: 'lower', target: 0 },
    ],
    purchasing: [
      { id: 'supplierOnTime', label: 'Supplier deliveries on time', unit: '%', better: 'higher', target: 90 },
      { id: 'supplierLate', label: 'Supplier deliveries late now', unit: 'count', better: 'lower', target: 0 },
    ],
    finance: [
      { id: 'dso', label: 'Days to collect (DSO)', unit: 'days', better: 'lower', target: 45 },
      { id: 'closeLag', label: 'Days to close each day', unit: 'days', better: 'lower', target: 1 },
      { id: 'billsOverdue', label: 'Supplier bills overdue', unit: 'count', better: 'lower', target: 0 },
      { id: 'problemsOpen', label: 'Customer problems open now', unit: 'count', better: 'lower', target: 0 },
    ],
    hr: [
      { id: 'decidedFast', label: 'Requests decided within 2 days', unit: '%', better: 'higher', target: 90 },
      { id: 'payrollOnTime', label: 'Payroll approved by the 28th', unit: '%', better: 'higher', target: 100 },
    ],
  };
  const DEPTS = Object.keys(MEASURES);

  const liveInvoice = (v) => v && !['void', 'cancelled', 'draft'].includes(str(v.status));

  /**
   * The values of every measure for a month: { dept: { id: value|null } }.
   * today: 'YYYY-MM-DD' (counts "now" use it; past months use their last day).
   */
  function compute(facts, month, today) {
    const f = facts || {};
    const asOf = today && today.slice(0, 7) === month ? today : monthEnd(month);
    const current = asOf === today;
    const out = {};

    // ── Sales: invoices dated this month
    const inv = (f.invoices || []).filter((v) => liveInvoice(v) && inMonth(day(v.date), month));
    const sales = r2(inv.reduce((s, v) => s + num(v.total), 0));
    out.sales = {
      sales,
      avgInvoice: inv.length ? r2(sales / inv.length) : null,
      activeCustomers: new Set(inv.map((v) => str(v.customerId || v.outletId || v.customerName)).filter(Boolean)).size,
      newOutlets: (f.outlets || []).filter((o) => inMonth(day(o.createdAt), month)).length,
    };

    // ── Distribution: delivered this month, on or before the delivery date
    const delivered = (f.orders || []).filter((o) => inMonth(day(o.deliveredAt), month) && day(o.deliveryDate));
    out.distribution = {
      onTime: pct(delivered.filter((o) => day(o.deliveredAt) <= day(o.deliveryDate)).length, delivered.length),
      returns: (f.returns || []).filter((r) => inMonth(day(r.createdAt), month) && !['rejected', 'cancelled'].includes(str(r.status))).length,
      rating: avg((f.feedback || []).filter((x) => inMonth(day(x.at), month) && num(x.rating) >= 1).map((x) => num(x.rating))),
    };
    // Customer problems open now, in the department that fixes them (only for the current month).
    const openIn = (dept) => (current ? (f.openCases || []).filter((c) => str(c.status || 'open') === 'open' && str(c.dept) === dept).length : null);
    out.distribution.problemsOpen = openIn('distribution');

    // ── Warehouse: packed this month by the delivery date (or the order's own day)
    const packed = (f.orders || []).filter((o) => inMonth(day(o.packedAt), month));
    const due = (o) => day(o.deliveryDate) || day(o.date) || day(o.createdAt);
    out.warehouse = {
      packedInTime: pct(packed.filter((o) => due(o) && day(o.packedAt) <= due(o)).length, packed.length),
      stockOuts: current ? (f.inventory || []).filter((v) => !v.archived && !v.inactive && num(v.minStock) > 0 && num(v.qty) - num(v.reservedQty) <= 0).length : null,
    };
    out.warehouse.problemsOpen = openIn('warehouse');

    // ── Purchasing: purchase orders received this month by the expected date
    const po = f.hqOrders || [];
    const received = po.filter((o) => inMonth(day(o.receivedAt), month) && day(o.expectedDelivery));
    out.purchasing = {
      supplierOnTime: pct(received.filter((o) => day(o.receivedAt) <= day(o.expectedDelivery)).length, received.length),
      supplierLate: current ? po.filter((o) => ['ordered', 'partially_received'].includes(str(o.status)) && day(o.expectedDelivery) && day(o.expectedDelivery) < asOf).length : null,
    };

    // ── Finance
    let receivable = 0;
    for (const v of f.invoices || []) {
      if (!liveInvoice(v)) continue;
      receivable += v.balance !== undefined ? num(v.balance) : str(v.status) === 'paid' ? 0 : num(v.total);
    }
    const from30 = new Date(ms(asOf) - 29 * 864e5).toISOString().slice(0, 10);
    const sales30 = (f.invoices || []).filter((v) => liveInvoice(v) && day(v.date) >= from30 && day(v.date) <= asOf).reduce((s, v) => s + num(v.total), 0);
    const lags = (f.dayCloses || []).filter((c) => inMonth(str(c.id), month) && day(c.closedAt)).map((c) => Math.max(0, daysBetween(str(c.id), day(c.closedAt))));
    out.finance = {
      dso: current ? (sales30 > 0 ? r1(receivable / (sales30 / 30)) : null) : null,
      closeLag: avg(lags),
      billsOverdue: current ? (f.bills || []).filter((b) => ['unpaid', 'partial'].includes(str(b.status)) && num(b.balance) > 0.005 && day(b.dueDate) && day(b.dueDate) < asOf).length : null,
    };
    out.finance.problemsOpen = openIn('finance');

    // ── HR: decided this month within 2 days; payroll approved by the 28th
    const decided = (f.decided || []).filter((x) => inMonth(day(x.decidedAt), month) && day(x.createdAt));
    const pr = f.payroll;
    const prDay = pr ? day(pr.approvedAt) || day(pr.paidAt) : '';
    const by28 = `${month}-28`;
    let payroll = null;
    if (prDay && ['approved', 'paid'].includes(str(pr.status))) payroll = prDay <= by28 ? 100 : 0;
    else if (asOf > by28) payroll = 0;
    out.hr = {
      decidedFast: pct(decided.filter((x) => daysBetween(day(x.createdAt), day(x.decidedAt)) <= 2).length, decided.length),
      payrollOnTime: payroll,
    };
    return out;
  }

  /** 'green' | 'amber' | 'red' | 'none' for a value against its target. */
  function grade(value, target, better) {
    if (value == null || target == null || target === '' || !Number.isFinite(Number(target))) return 'none';
    const v = Number(value), t = Number(target);
    if (better === 'lower') {
      if (v <= t) return 'green';
      return v <= t + Math.max(1, Math.abs(t) * 0.1) ? 'amber' : 'red';
    }
    if (v >= t) return 'green';
    return v >= t - Math.abs(t) * 0.1 ? 'amber' : 'red';
  }

  /** The target of a measure: the company's own, else the default. */
  const targetOf = (targets, dept, m) => {
    const t = targets && targets[dept] && targets[dept][m.id];
    return t === undefined || t === '' ? m.target : t === null ? null : Number(t);
  };

  /**
   * One department's scorecard: { dept, month, measures: [{ id, label,
   * unit, better, value, target, pace, last, status }], counts: { green, amber, red } }.
   * share: how much of the month has passed (1 for a month that is over).
   */
  function card(dept, month, values, lastValues, targets, share = 1) {
    const v = (values && values[dept]) || {};
    const lv = (lastValues && lastValues[dept]) || {};
    const counts = { green: 0, amber: 0, red: 0 };
    const measures = MEASURES[dept].map((m) => {
      const target = targetOf(targets, dept, m);
      const pace = m.cumulative && target != null && share < 1 ? r2(target * share) : null;
      const status = grade(v[m.id], pace != null ? pace : target, m.better);
      if (counts[status] !== undefined) counts[status] += 1;
      return { id: m.id, label: m.label, unit: m.unit, better: m.better, value: v[m.id] ?? null, target, pace, last: lv[m.id] ?? null, status };
    });
    return { dept, month, measures, counts };
  }

  /** Every department's scorecard for a month. */
  function build(facts, month, today, targets, lastValues) {
    const values = compute(facts, month, today);
    const share = today && today.slice(0, 7) === month ? Number(today.slice(8, 10)) / Number(monthEnd(month).slice(8, 10)) : 1;
    const out = {};
    for (const d of DEPTS) out[d] = card(d, month, values, lastValues, targets, share);
    return { values, cards: out };
  }

  /** A value as text ('—' when none). money: a formatter for amounts. */
  function show(value, unit, money) {
    if (value == null) return '—';
    if (unit === '%') return `${r1(value)}%`;
    if (unit === 'days') return `${r1(value)} day${r1(value) === 1 ? '' : 's'}`;
    if (unit === 'money') return money ? money(value) : r2(value).toFixed(2);
    return String(value);
  }

  /** The Monday push for a department ('' when no measure has a value). */
  function weeklyLine(c, money) {
    const has = c.measures.filter((m) => m.value != null);
    if (!has.length) return '';
    const worst = has.filter((m) => m.status === 'red').concat(has.filter((m) => m.status === 'amber'))[0];
    const head = `${c.counts.green} on target · ${c.counts.amber} close · ${c.counts.red} off target`;
    return worst ? `${head}. Watch: ${worst.label} ${show(worst.value, worst.unit, money)} (target ${show(worst.target, worst.unit, money)})` : `${head}.`;
  }

  const api = { MEASURES, DEPTS, compute, grade, card, build, show, weeklyLine, prevMonth, monthEnd, day };
  root.Scorecard = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
