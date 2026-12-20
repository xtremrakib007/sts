// ═══════════════ APPROVALS INBOX ═══════════════
// One list of everything waiting for a decision in the ERP, oldest first:
// discounts, stock adjustments and counts, payments to accept, payment
// voids, bad-debt write-offs, staff advances, leave, claims, free goods,
// cash handovers and shortages, van counts, and the supplier bills,
// payments, expenses and journals waiting under the Approval Rules. Each source keeps its own page,
// rules and approve / reject buttons; the inbox says what is waiting, who
// asked, how much and since when, and opens the page that decides it.
// Shared by the ERP portal (/vendor/approvals.js) and tests/approvals.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => (v == null ? '' : String(v));

  /** Milliseconds from an ISO string, a Firestore Timestamp, {seconds} or a Date (0 when none). */
  function atMs(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'string') { const t = Date.parse(v.length === 10 ? v + 'T00:00:00' : v); return Number.isFinite(t) ? t : 0; }
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    if (v instanceof Date) return v.getTime();
    return 0;
  }

  // col: ERP collection (prefixed by the portal) unless root: true.
  // where: [field, '==', value]. page: the ERP page that decides it.
  // modes: only these portal modes decide it (voids and write-offs: the
  // owner / super admins), when others can open the page too.
  // item(d): { title, detail, amount, who, by, why, at } for one record.
  // step(d): { atRole, steps } — where it waits in the chain of command
  // (functions/approval-matrix.js) and the steps it went through.
  const SOURCES = [
    { key: 'discount', label: 'Discount', icon: '🏷️', page: 'discounts', col: 'orders', matrix: 'discount', where: ['discountStatus', '==', 'pending'],
      step: (d) => ({ atRole: d.discountAtRole || '', steps: d.discountSteps || [] }),
      item: (d) => ({ title: d.customer || d.outletName, detail: d.total ? `on an order of ${num(d.total).toFixed(2)}` : '', amount: num(d.discount || d.discountAmount),
        who: d.repName || d.createdByName, by: d.repId || d.createdBy, why: d.discountReason || d.discountNote, at: d.createdAt || d.date }) },
    { key: 'stock', label: 'Stock adjustment', icon: '📦', page: 'stockApprovals', col: 'stock_requests', matrix: 'stock', where: ['status', '==', 'pending_approval'],
      step: (d) => ({ atRole: d.atRole || '', steps: d.steps || [] }),
      item: (d) => ({ title: d.itemName || d.name || d.invId, detail: str(d.type), amount: num(d.estimatedValue), who: d.requestedByName,
        by: d.requestedBy, why: d.reason, at: d.createdAt }) },
    { key: 'stockTake', label: 'Stock count to post', icon: '📋', page: 'stockTake', col: 'stock_takes', where: ['status', '==', 'submitted'],
      item: (d) => ({ title: [d.no, d.warehouseName || d.warehouseId].filter(Boolean).join(' · ') || 'Stock take',
        detail: [d.scopeLabel, Array.isArray(d.lines) ? `${d.lines.length} item(s)` : ''].filter(Boolean).join(' · '),
        amount: 0, who: d.submittedByName || d.createdByName, by: d.submittedBy || d.createdBy, why: d.note, at: d.submittedAt || d.createdAt }) },
    { key: 'payment', label: 'Payment to accept', icon: '💰', page: 'collections', col: 'collections', where: ['status', '==', 'pending_erp'],
      item: (d) => ({ title: d.customer || d.orderRef, detail: [d.method, d.ref].filter(Boolean).join(' · '), amount: num(d.amount),
        who: d.repName || d.submittedByName || d.createdByName, by: d.submittedBy, why: d.notes, at: d.createdAt || d.submittedAt || d.date }) },
    { key: 'void', label: 'Payment void', icon: '🚫', page: 'collections', col: 'collections', modes: ['erp'], where: ['voidRequest.status', '==', 'pending'],
      item: (d) => { const v = d.voidRequest || {}; return { title: d.customer || d.orderRef, detail: str(d.method), amount: num(d.amount),
        who: v.byName, by: v.by, why: v.reason, at: v.at }; } },
    { key: 'writeOff', label: 'Bad-debt write-off', icon: '✂️', page: 'writeOffs', col: 'writeoffs', matrix: 'write_off', where: ['status', '==', 'pending'],
      step: (d) => ({ atRole: d.atRole || '', steps: d.steps || [] }),
      item: (d) => ({ title: d.customer, detail: d.invoiceNo ? `invoice ${d.invoiceNo}` : 'outlet balance', amount: num(d.amount),
        who: d.requestedByName, by: d.requestedBy, why: d.reason, at: d.requestedAt }) },
    // HR (chain of command: line manager → HR Manager → Director → Owner):
    // decided here in the inbox (hr: true) by whoever's step it is; requests
    // from before the chain open their page.
    { key: 'advance', label: 'Staff advance', icon: '💵', page: 'staffAdvances', col: 'staff_advances', matrix: 'advance', hr: true, where: ['status', '==', 'pending'],
      step: (d) => ({ atRole: d.atRole || '', steps: d.steps || [] }),
      item: (d) => ({ title: d.staffName || d.name, detail: str(d.staffRole || d.type), amount: num(d.amount), who: d.staffName || d.name, by: d.uid,
        why: d.reason, at: d.requestedAt || d.createdAt }) },
    { key: 'leave', label: 'Leave', icon: '🌴', page: 'hrLeave', col: 'hr_leave', matrix: 'leave', hr: true, unit: 'day(s)', where: ['status', '==', 'pending'],
      step: (d) => ({ atRole: d.atRole || '', steps: d.steps || [] }),
      item: (d) => ({ title: d.staffName, detail: [d.type || d.kind, d.from && d.to ? `${d.from} → ${d.to}` : d.from].filter(Boolean).join(' · '),
        amount: num(d.days), who: d.staffName, by: d.uid, why: d.reason, at: d.createdAt }) },
    { key: 'claim', label: 'Claim / overtime', icon: '🧾', page: 'hrClaims', col: 'hr_claims', matrix: 'claim', hr: true, where: ['status', '==', 'pending'],
      kindOf: (d) => (d.kind === 'overtime' ? 'overtime' : 'claim'),
      step: (d) => ({ atRole: d.atRole || '', steps: d.steps || [] }),
      item: (d) => ({ title: d.staffName, detail: [d.kind === 'overtime' ? 'overtime' : d.claimType || d.type || d.kind, d.date].filter(Boolean).join(' · '),
        amount: d.kind === 'overtime' ? num(d.hours) : num(d.amount), unit: d.kind === 'overtime' ? 'h' : '', who: d.staffName, by: d.uid,
        why: d.reason || d.description || d.note, at: d.createdAt || d.date }) },
    { key: 'freeGoods', label: 'Free goods', icon: '🎁', page: 'freeGoods', col: 'freeGoods', root: true, where: ['status', '==', 'submitted'],
      item: (d) => ({ title: d.outletName || d.outletId, detail: str(d.type), amount: num(d.value), who: d.byName, by: d.by, why: d.note, at: d.at || d.date }) },
    { key: 'cash', label: 'Cash to count', icon: '💵', page: 'cashHandover', col: 'cashHandovers', root: true, where: ['status', '==', 'submitted'],
      item: (d) => ({ title: d.byName, detail: d.date ? `for ${d.date}` : '', amount: num(d.declared), who: d.byName, by: d.by, why: d.note, at: d.at }) },
    { key: 'cashShort', label: 'Cash shortage', icon: '⚠️', page: 'cashHandover', col: 'cashHandovers', root: true, where: ['status', '==', 'short'],
      item: (d) => ({ title: d.byName, detail: d.date ? `for ${d.date}` : '', amount: Math.abs(Math.min(0, num(d.diff))), who: d.byName, by: d.by, why: d.note, at: d.at }) },
    { key: 'vanCount', label: 'Van count to receive', icon: '🚚', page: 'vans', col: 'van_counts', root: true, where: ['status', '==', 'pending_receipt'],
      item: (d) => ({ title: d.vanName || d.vanId || 'Van', detail: '', amount: 0, who: d.countedByName, by: d.countedBy, why: d.note, at: d.createdAt }) },
    // Finance entries waiting under the Approval Rules (functions/approval-matrix.js):
    // decided here in the inbox (inbox: true), by whoever the rules name.
    { key: 'bill', label: 'Supplier bill', icon: '📑', page: 'purchaseBills', col: 'purchase_invoices', matrix: 'supplier_bill', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.supplierName, detail: [d.billNo && `bill ${d.billNo}`, d.dueDate && `due ${d.dueDate}`].filter(Boolean).join(' · '), amount: num(d.total),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: d.notes, at: (d.approval || {}).requestedAt || d.createdAt }) },
    { key: 'supplierPay', label: 'Payment to a supplier', icon: '💸', page: 'purchaseBills', col: 'supplier_payments', matrix: 'supplier_payment', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.supplierName, detail: [d.method, d.ref, d.billNo && `bill ${d.billNo}`].filter(Boolean).join(' · '), amount: num(d.amount),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: d.notes, at: (d.approval || {}).requestedAt || d.createdAt }) },
    { key: 'payRun', label: 'Supplier payment run', icon: '💸', page: 'paymentRun', col: 'pay_runs', matrix: 'supplier_payment', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.no || 'Payment run', detail: [d.count && `${d.count} bill(s)`, d.suppliers && `${d.suppliers} supplier(s)`, d.payDate && `pay ${d.payDate}`, d.method].filter(Boolean).join(' · '), amount: num(d.total),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: d.note, at: (d.approval || {}).requestedAt || d.createdAt }) },
    { key: 'expense', label: 'Expense', icon: '🧾', page: 'expenses', col: 'expenses', matrix: 'expense', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.payee || 'Expense', detail: [d.description, d.method, d.date].filter(Boolean).join(' · '), amount: num(d.amount),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: d.ref, at: (d.approval || {}).requestedAt || d.createdAt }) },
    { key: 'journal', label: 'Journal entry', icon: '📒', page: 'journal', col: 'journal_requests', matrix: 'journal', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.memo || 'Journal entry', detail: [d.date, d.ref, Array.isArray(d.lines) ? `${d.lines.length} line(s)` : ''].filter(Boolean).join(' · '), amount: num(d.total),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: '', at: (d.approval || {}).requestedAt || d.createdAt }) },
    { key: 'creditChange', label: 'Credit limit change', icon: '💳', page: 'creditReview', col: 'credit_changes', matrix: 'credit_limit', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.outletName || 'Customer', detail: [d.to && d.to.paymentType === 'cash' ? 'move to cash' : d.to && `limit ${num(d.from && d.from.creditLimit).toFixed(2)} → ${num(d.to.creditLimit).toFixed(2)}`, d.to && d.to.creditTerm && d.from && d.to.creditTerm !== d.from.creditTerm ? `term ${d.from.creditTerm || '—'} → ${d.to.creditTerm}` : ''].filter(Boolean).join(' · '), amount: num(d.increase),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: (d.reasons || []).join('; ') || d.note, at: (d.approval || {}).requestedAt || d.createdAt }) },
    { key: 'purchaseOrder', label: 'Purchase order', icon: '🛒', page: 'hqOrders', col: 'hq_orders', matrix: 'purchase_order', inbox: true, where: ['approval.status', '==', 'pending'],
      item: (d) => ({ title: d.supplier || 'Supplier', detail: [d.ref, Array.isArray(d.items) ? `${d.items.length} item(s)` : '', d.expectedDelivery && `deliver by ${d.expectedDelivery}`].filter(Boolean).join(' · '), amount: num(d.total),
        who: (d.approval || {}).requestedByName, by: (d.approval || {}).requestedBy, why: d.notes, at: (d.approval || {}).requestedAt || d.createdAt }) },
  ];
  // Finance entries keep their step on the approval.
  const apStep = (d) => ({ atRole: (d.approval || {}).atRole || '', steps: (d.approval || {}).steps || [] });
  for (const s of SOURCES) if (s.inbox && !s.step) s.step = apStep;
  const byKey = Object.fromEntries(SOURCES.map((s) => [s.key, s]));

  /**
   * For a kind under the chain of command: may this person decide it now,
   * who does it wait for, and would their "approve" be final (else it
   * passes one step up)? AM: functions/approval-matrix.js; cfg: its settings.
   */
  function decideInfo(it, cfg, person, AM) {
    const s = it && byKey[it.key];
    if (!s || !s.matrix || !AM) return { mine: true, waitsFor: [], inbox: false, final: true };
    // HR requests from before the chain: their page decides them, as before.
    if (s.hr && !it.atRole) return { mine: true, waitsFor: [], inbox: false, final: true };
    const kind = it.matrix || s.matrix;
    const item = { amount: it.amount, requestedBy: it.by, atRole: it.atRole || '', zoneId: it.zoneId || '' };
    const mine = AM.mayApprove(cfg, kind, item, person);
    return { mine, waitsFor: AM.waitingFor(cfg, kind, item), inbox: !!(s.inbox || s.hr), final: !mine || AM.finalises(cfg, kind, item, person),
      next: item.atRole ? AM.nextRole(kind, item.atRole) : '' };
  }

  /** The sources this person may decide: those whose page they can open (and, where set, in their mode). */
  function sourcesFor(canOpen, mode) {
    return SOURCES.filter((s) => (typeof canOpen === 'function' ? canOpen(s.page) : true) && (!s.modes || s.modes.includes(mode)));
  }

  /** One inbox row from a record. */
  function toItem(key, id, d) {
    const s = byKey[key];
    if (!s || !d) return null;
    const x = s.item(d) || {};
    const st = s.step ? s.step(d) : { atRole: '', steps: [] };
    return { key, id, icon: s.icon, label: s.label, page: s.page, title: str(x.title) || '—', detail: str(x.detail),
      amount: Math.round(num(x.amount) * 100) / 100, who: str(x.who), by: str(x.by), why: str(x.why), atMs: atMs(x.at),
      atRole: str(st.atRole), steps: Array.isArray(st.steps) ? st.steps : [],
      matrix: s.kindOf ? s.kindOf(d) : s.matrix || '', unit: str(x.unit != null ? x.unit : s.unit || ''), zoneId: str(d.zoneId || '') };
  }

  /**
   * Inbox rows from the records of each source, oldest first. A payment
   * with a void request shows only as the void (one decision at a time).
   * @param {{[key:string]: {id:string, data:object}[]}} bySource
   */
  function build(bySource) {
    const voids = new Set(((bySource && bySource.void) || []).map((r) => r.id));
    const out = [];
    for (const s of SOURCES) {
      for (const r of (bySource && bySource[s.key]) || []) {
        if (!r || !r.data || r.data._deleted) continue;
        if (s.key === 'payment' && voids.has(r.id)) continue;
        const it = toItem(s.key, r.id, r.data);
        if (it) out.push(it);
      }
    }
    return out.sort((a, b) => (a.atMs || Infinity) - (b.atMs || Infinity) || a.label.localeCompare(b.label));
  }

  /** "12 min", "5 h", "3 d" since a time; '' when unknown. */
  function age(ms, nowMs) {
    if (!ms) return '';
    const m = Math.max(0, Math.floor((nowMs - ms) / 60000));
    return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
  }

  /** Counts per source and in all, and how many have waited over a day. */
  function summary(items, nowMs) {
    const per = {};
    let old = 0;
    for (const it of items || []) {
      per[it.key] = (per[it.key] || 0) + 1;
      if (it.atMs && nowMs - it.atMs > 864e5) old++;
    }
    return { total: (items || []).length, per, overADay: old };
  }

  /** Did this person ask for it themselves (someone else should decide)? */
  const ownRequest = (it, uid) => !!uid && !!it && it.by === uid;

  const api = { SOURCES, atMs, sourcesFor, toItem, build, age, summary, ownRequest, decideInfo };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Approvals = api;
})(typeof self !== 'undefined' ? self : this);
