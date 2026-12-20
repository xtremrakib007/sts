// ═══════════════ APPROVAL HISTORY ═══════════════
// Every decision taken under the Approval Rules (functions/approval-matrix.js),
// for the owner, the Directors and auditors (ERP → Approval History): what it
// was, the amount, who asked and when, who decided and when, approved or
// turned down with the note, and how long it waited. Plus totals per
// approver, with how quickly each one decides.
//
// Shared by the ERP portal (/vendor/approval-history.js) and
// tests/approval-history.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');
  const ap = (d) => (d && d.approval) || {};

  /** Milliseconds from an ISO text, a number or a Firestore Timestamp; 0 when unknown. */
  function ms(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return Date.parse(v) || 0;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000 + Math.floor(num(v.nanoseconds) / 1e6);
    return 0;
  }
  /** The local date (YYYY-MM-DD) of a time in ms. */
  const dayOf = (t) => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

  const finance = (amount, what) => (d) => {
    const a = ap(d);
    if (!['approved', 'rejected'].includes(a.status)) return null;
    return { outcome: a.status, amount: amount(d), what: what(d), askedBy: a.requestedBy, askedByName: a.requestedByName, askedAt: a.requestedAt,
      decidedBy: a.decidedBy, decidedByName: a.decidedByName, decidedAt: a.decidedAt, note: a.note, steps: a.steps };
  };
  const decided = ['approved', 'rejected'];
  // An HR request someone decided (records HR entered themselves have no asker step but still count).
  const hrRow = (d, statuses, amount, what) => (statuses.includes(d.status) && d.decidedBy ? {
    outcome: d.status === 'rejected' ? 'rejected' : 'approved', amount, what,
    askedBy: d.uid, askedByName: d.staffName, askedAt: d.createdAt || d.requestedAt, decidedBy: d.decidedBy, decidedByName: d.decidedByName,
    decidedAt: d.decidedAt, note: d.adminNote || d.note, steps: d.steps } : null);

  // Each kind: its ERP collection, the query for decided records, and how
  // to read one into a row (null: not a decision under the rules).
  const KINDS = {
    supplier_bill: { col: 'purchase_invoices', label: 'Supplier bill', icon: '📑', page: 'purchaseBills', where: ['approval.status', 'in', decided],
      row: finance((d) => num(d.total), (d) => [d.supplierName, d.billNo && `bill ${d.billNo}`]) },
    supplier_payment: { col: 'supplier_payments', label: 'Payment to a supplier', icon: '💸', page: 'purchaseBills', where: ['approval.status', 'in', decided],
      row: finance((d) => num(d.amount), (d) => [d.supplierName, d.billNo && `bill ${d.billNo}`, d.method]) },
    expense: { col: 'expenses', label: 'Expense', icon: '🧾', page: 'expenses', where: ['approval.status', 'in', decided],
      row: finance((d) => num(d.amount), (d) => [d.payee, d.description]) },
    journal: { col: 'journal_requests', label: 'Journal entry', icon: '📒', page: 'journal', where: ['approval.status', 'in', decided],
      row: finance((d) => num(d.total), (d) => [d.memo, d.ref]) },
    credit_limit: { col: 'credit_changes', label: 'Credit limit change', icon: '💳', page: 'creditReview', where: ['approval.status', 'in', decided],
      row: finance((d) => num(d.increase), (d) => [d.outletName, d.to && (d.to.paymentType === 'cash' ? 'to cash' : `limit ${num(d.from && d.from.creditLimit).toFixed(2)} → ${num(d.to.creditLimit).toFixed(2)}`)]) },
    purchase_order: { col: 'hq_orders', label: 'Purchase order', icon: '🛒', page: 'hqOrders', where: ['approval.status', 'in', decided],
      row: finance((d) => num(d.total), (d) => [d.supplier, d.ref]) },
    write_off: { col: 'writeoffs', label: 'Bad-debt write-off', icon: '✂️', page: 'writeOffs', where: ['status', 'in', decided],
      row: (d) => (decided.includes(d.status) ? { outcome: d.status, amount: num(d.amount), what: [d.customer, d.invoiceNo && `invoice ${d.invoiceNo}`],
        askedBy: d.requestedBy, askedByName: d.requestedByName, askedAt: d.requestedAt, decidedBy: d.decidedBy, decidedByName: d.decidedByName,
        decidedAt: d.decidedAt, note: d.decisionNote, steps: d.steps } : null) },
    discount: { col: 'orders', label: 'Order discount', icon: '🏷️', page: 'discounts', where: ['discountStatus', 'in', decided],
      row: (d) => (decided.includes(d.discountStatus) ? { outcome: d.discountStatus, amount: num(d.discount || d.discountAmount),
        what: [d.customer || d.outletName, d.orderId, d.total ? `order ${num(d.total).toFixed(2)}` : ''],
        askedBy: d.repId || d.createdBy, askedByName: d.repName || d.createdByName, askedAt: d.createdAt,
        decidedBy: d.discountReviewedBy, decidedByName: d.discountReviewedByName, decidedAt: d.discountReviewedAt, note: d.discountComment, steps: d.discountSteps } : null) },
    // Approved stock requests go on to posted (or failed): still approved.
    stock: { col: 'stock_requests', label: 'Stock adjustment', icon: '📦', page: 'stockApprovals', where: ['status', 'in', ['approved', 'rejected', 'posted', 'failed']],
      row: (d) => (d.approvedBy && ['approved', 'rejected', 'posted', 'failed'].includes(d.status) ? { outcome: d.status === 'rejected' ? 'rejected' : 'approved',
        amount: num(d.estimatedValue), what: [d.itemName || d.name || d.invId, d.type, d.qty != null ? `qty ${d.qty}` : ''],
        askedBy: d.requestedBy, askedByName: d.requestedByName, askedAt: d.createdAt, decidedBy: d.approvedBy, decidedByName: d.approvedByName,
        decidedAt: d.decidedAt, note: d.decisionNote, steps: d.steps } : null) },
    // HR (chain of command: line manager → HR Manager → Director → Owner).
    // amount: days (leave), hours (overtime) or RM. Paid / paid-out ones were approved.
    leave: { col: 'hr_leave', hr: true, label: 'Leave', icon: '🌴', page: 'hrLeave', where: ['status', 'in', ['approved', 'rejected']], unit: 'day(s)',
      row: (d) => hrRow(d, ['approved', 'rejected'], num(d.days), [d.staffName, d.type && `${d.type} leave`, d.from && (d.to && d.to !== d.from ? `${d.from} → ${d.to}` : d.from)]) },
    claim: { col: 'hr_claims', hr: true, label: 'Expense claim', icon: '🧾', page: 'hrClaims', where: ['status', 'in', ['approved', 'rejected', 'paid']],
      row: (d) => (d.kind === 'overtime' ? null : hrRow(d, ['approved', 'rejected', 'paid'], num(d.amount), [d.staffName, d.claimType || 'Claim', d.date])) },
    overtime: { col: 'hr_claims', hr: true, label: 'Overtime', icon: '⏱️', page: 'hrClaims', where: ['status', 'in', ['approved', 'rejected', 'paid']], unit: 'h',
      row: (d) => (d.kind !== 'overtime' ? null : hrRow(d, ['approved', 'rejected', 'paid'], num(d.hours), [d.staffName, d.dayType && `${d.dayType} day`, d.date])) },
    advance: { col: 'staff_advances', hr: true, label: 'Staff advance', icon: '💵', page: 'staffAdvances', where: ['status', 'in', ['approved', 'active', 'settled', 'rejected']],
      row: (d) => hrRow(d, ['approved', 'active', 'settled', 'rejected'], num(d.amount), [d.staffName, d.type && `${d.type} advance`, d.instalments && `over ${d.instalments} month(s)`]) },
    // A supplier payment run: one decision (under the supplier-payment rules) for many bills.
    pay_run: { col: 'pay_runs', label: 'Supplier payment run', icon: '💸', page: 'paymentRun', where: ['approval.status', 'in', decided], extra: true,
      row: finance((d) => num(d.total), (d) => [d.no, d.count && `${d.count} bill(s)`, d.payDate && `pay ${d.payDate}`]) },
    // Not under the Approval Rules, but a decision the auditors look for:
    // a closed month reopened (functions/period-close.js), with the reason.
    books_reopen: { col: 'period_close_log', label: 'Books reopened', icon: '🔓', page: 'monthClose', where: ['action', '==', 'reopen'], extra: true,
      row: (d) => (d.action === 'reopen' ? { outcome: 'approved', amount: 0, what: [`reopened ${d.month || ''}`, d.to ? `closed up to ${d.to} now` : 'nothing closed now'],
        askedBy: d.by, askedByName: d.byName, askedAt: d.at, decidedBy: d.by, decidedByName: d.byName, decidedAt: d.at, note: d.reason } : null) },
  };

  /**
   * One row for a decided record, or null. names: { uid: name } fills in a
   * missing name. waitHours: from asking to deciding (null when unknown).
   */
  function row(kind, id, d, names) {
    const k = KINDS[kind];
    if (!k || !d || d._deleted) return null;
    const x = k.row(d);
    if (!x) return null;
    const n = names || {};
    const askedMs = ms(x.askedAt), decidedMs = ms(x.decidedAt);
    return {
      kind, id: String(id), label: k.label, icon: k.icon, page: k.page,
      outcome: x.outcome, amount: r2(x.amount), what: (x.what || []).map(str).filter(Boolean).join(' · ') || '—',
      askedBy: str(x.askedBy), askedByName: str(x.askedByName) || n[x.askedBy] || '',
      decidedBy: str(x.decidedBy), decidedByName: str(x.decidedByName) || n[x.decidedBy] || (x.decidedBy ? 'Unknown' : ''),
      askedMs, decidedMs, day: dayOf(decidedMs || askedMs),
      waitHours: askedMs && decidedMs && decidedMs >= askedMs ? r2((decidedMs - askedMs) / 3600e3) : null,
      note: str(x.note),
      // Chain of command: who passed it up on the way (oldest first).
      // Approval Delays (functions/approval-delays.js): each step with its
      // time, and the step it was decided at.
      steps: (Array.isArray(x.steps) ? x.steps : []).filter(Boolean).map((s) => ({ role: str(s.role), by: str(s.by), name: str(s.name), at: str(s.at), auto: s.auto || '' })),
      finalRole: str(ap(d).atRole || d.discountAtRole || (d.discount && typeof d.discount === 'object' && d.discount.atRole) || d.atRole),
      via: (Array.isArray(x.steps) ? x.steps : []).map((s) => (s && s.auto ? `${str(s.role)} (${s.auto === 'nobody' ? 'nobody in the role' : 'waited too long'})` : str(s && s.name) || str(s && s.role))).filter(Boolean).join(' → '),
    };
  }

  /** Rows from { kind: [{ id, data }] }, newest decision first. */
  function build(byKind, names) {
    const out = [];
    for (const kind of Object.keys(KINDS)) for (const r of (byKind && byKind[kind]) || []) { const x = r && row(kind, r.id, r.data, names); if (x) out.push(x); }
    return out.sort((a, b) => (b.decidedMs || b.askedMs) - (a.decidedMs || a.askedMs) || a.label.localeCompare(b.label));
  }

  /** Rows decided in [from, to] (dates), of a kind, by an approver, with an outcome, matching a search. */
  function filter(rows, f) {
    const q = str(f && f.q).toLowerCase();
    return (rows || []).filter((r) => (!f.from || r.day >= f.from) && (!f.to || r.day <= f.to)
      && (!f.kind || r.kind === f.kind) && (!f.approver || r.decidedBy === f.approver) && (!f.outcome || r.outcome === f.outcome)
      && (!q || [r.what, r.askedByName, r.decidedByName, r.note, r.label, r.via].join(' ').toLowerCase().includes(q)));
  }

  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); if (!s.length) return null; const m = Math.floor(s.length / 2); return r2(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2); };
  const avg = (xs) => (xs.length ? r2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

  /** Totals: how many, approved / turned down, money approved, average and median wait (hours). */
  function summary(rows) {
    const list = rows || [];
    const waits = list.map((r) => r.waitHours).filter((h) => h !== null);
    return {
      count: list.length,
      approved: list.filter((r) => r.outcome === 'approved').length,
      rejected: list.filter((r) => r.outcome === 'rejected').length,
      amountApproved: r2(list.filter((r) => r.outcome === 'approved').reduce((s, r) => s + r.amount, 0)),
      amountRejected: r2(list.filter((r) => r.outcome === 'rejected').reduce((s, r) => s + r.amount, 0)),
      avgWait: avg(waits), medianWait: median(waits), longestWait: waits.length ? r2(Math.max(...waits)) : null,
    };
  }

  /** Per approver: decisions, approved / turned down, money, how quickly (most decisions first). */
  function byApprover(rows) {
    const by = new Map();
    for (const r of rows || []) {
      const key = r.decidedBy || '?';
      if (!by.has(key)) by.set(key, { uid: key, name: r.decidedByName || 'Unknown', rows: [] });
      by.get(key).rows.push(r);
    }
    return [...by.values()].map((p) => ({ uid: p.uid, name: p.name, ...summary(p.rows) }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  /** "45 min", "5.5 h", "3.2 days"; '—' when unknown. */
  function waitText(h) {
    if (h === null || h === undefined) return '—';
    if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
    if (h < 48) return `${Math.round(h * 10) / 10} h`;
    return `${Math.round((h / 24) * 10) / 10} days`;
  }

  const SHEET_HEADER = ['Decided on', 'Kind', 'What', 'Amount', 'Outcome', 'Asked by', 'Asked at', 'Decided by', 'Decided at', 'Waited (hours)', 'Note'];
  const iso = (t) => (t ? new Date(t).toISOString().replace('T', ' ').slice(0, 16) : '');
  /** Spreadsheet rows (with the header first) for the export. */
  function sheet(rows) {
    return [SHEET_HEADER, ...(rows || []).map((r) => [r.day, r.label, r.what, r.amount, r.outcome === 'approved' ? 'Approved' : 'Turned down',
      r.askedByName, iso(r.askedMs), r.decidedByName, iso(r.decidedMs), r.waitHours === null ? '' : r.waitHours, r.note])];
  }

  const api = { KINDS, ms, dayOf, row, build, filter, summary, byApprover, waitText, sheet, SHEET_HEADER };
  root.ApprovalHistory = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
