// ═══════════════ APPROVAL ALERTS ═══════════════
// Tells the right people when something waits under the Approval Rules
// (functions/approval-matrix.js), reminds them while it keeps waiting, and
// tells the person who asked once it is decided.
//
//   waiting  → a push (and, if switched on, a WhatsApp) to everyone who
//              holds the role the item waits for in the chain of command
//              (its step: approval.atRole / atRole / discountAtRole), never
//              the person who asked. A Regional Manager's step goes to the
//              Regional Managers of the order's zone. Nobody holds the role?
//              The server passes it one step up (chainSkip).
//   step     → passed up a step: the next role is told, as for waiting.
//   reminder → the same people again every remindHours (default 24), at
//              most maxReminders times (default 3). With escalateAfter set,
//              a step left waiting after that many reminders is passed up.
//   decided  → the person who asked: approved, or turned down with the note.
//
// Settings: stsb_config/approvalAlerts { push, whatsapp, remindHours,
// maxReminders } (ERP → Approval Rules). Progress per item:
// stsb_approval_alerts/{kind}_{id} (server only).
//
// No Firebase here, so tests/approval-alerts.test.js runs in Node.
'use strict';
const AM = require('./approval-matrix');
const ACT = require('./acting');

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v) => String(v == null ? '' : v).trim();
const ap = (d) => (d && d.approval) || {};

// Each kind: its ERP collection (without the stsb_ prefix), where its page
// is, and how to read one record.
//   phase(d)   'waiting' | 'approved' | 'rejected' | ''
//   amount(d)  what the Approval Rules compare
//   by(d)      uid of the person who asked; byName(d) their name
//   what(d)    a short description
//   decider(d) / note(d) after the decision
//   at         where its step is kept: 'approval' (approval.atRole /
//              approval.steps), 'top' (atRole / steps) or 'discount'
//              (discountAtRole / discountSteps)
const STEP = {
  approval: { at: (d) => ap(d).atRole || '', steps: (d) => ap(d).steps || [], atField: 'approval.atRole', stepsField: 'approval.steps' },
  top: { at: (d) => (d && d.atRole) || '', steps: (d) => (d && d.steps) || [], atField: 'atRole', stepsField: 'steps' },
  discount: { at: (d) => (d && d.discountAtRole) || '', steps: (d) => (d && d.discountSteps) || [], atField: 'discountAtRole', stepsField: 'discountSteps' },
};
const KINDS = {
  supplier_bill: {
    at: 'approval', col: 'purchase_invoices', label: 'Supplier bill', icon: '📑', page: 'purchaseBills',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.total), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.supplierName, d.billNo && `bill ${d.billNo}`].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  supplier_payment: {
    at: 'approval', col: 'supplier_payments', label: 'Payment to a supplier', icon: '💸', page: 'purchaseBills',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.amount), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.supplierName, d.billNo && `bill ${d.billNo}`, d.method].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  // A supplier payment run: one decision for the run's total, under the
  // supplier-payment rules (matrix).
  pay_run: {
    at: 'approval', col: 'pay_runs', label: 'Supplier payment run', icon: '💸', page: 'paymentRun', matrix: 'supplier_payment',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.total), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.no, d.count ? `${d.count} bill(s)` : '', d.suppliers ? `${d.suppliers} supplier(s)` : '', d.payDate && `pay ${d.payDate}`].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  expense: {
    at: 'approval', col: 'expenses', label: 'Expense', icon: '🧾', page: 'expenses',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.amount), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.payee, d.description].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  journal: {
    at: 'approval', col: 'journal_requests', label: 'Journal entry', icon: '📒', page: 'journal',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.total), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.memo, d.ref].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  // A customer's credit limit or terms (functions/credit-review.js): on the increase.
  credit_limit: {
    at: 'approval', col: 'credit_changes', label: 'Credit limit change', icon: '💳', page: 'creditReview',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.increase), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.outletName, d.to && d.to.paymentType === 'cash' ? 'to cash' : d.to && `limit ${num(d.from && d.from.creditLimit).toFixed(2)} → ${num(d.to.creditLimit).toFixed(2)}`].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  // A purchase order to a supplier (functions/three-way-match.js): placed once approved.
  purchase_order: {
    at: 'approval', col: 'hq_orders', label: 'Purchase order', icon: '🛒', page: 'hqOrders',
    phase: (d) => ({ pending: 'waiting', approved: 'approved', rejected: 'rejected' })[AM.state(d)] || '',
    amount: (d) => num(d.total), by: (d) => ap(d).requestedBy, byName: (d) => ap(d).requestedByName,
    what: (d) => [d.ref, d.supplier, Array.isArray(d.items) ? `${d.items.length} item(s)` : ''].filter(Boolean).join(' · '),
    decider: (d) => ap(d).decidedByName, note: (d) => ap(d).note,
  },
  // A write-off waits once the server has checked it (checkedAt).
  write_off: {
    at: 'top', col: 'writeoffs', label: 'Bad-debt write-off', icon: '✂️', page: 'writeOffs',
    phase: (d) => (d.status === 'pending' ? (d.checkedAt ? 'waiting' : '') : ['approved', 'rejected'].includes(d.status) ? d.status : ''),
    amount: (d) => num(d.amount), by: (d) => d.requestedBy, byName: (d) => d.requestedByName,
    what: (d) => [d.customer, d.invoiceNo ? `invoice ${d.invoiceNo}` : ''].filter(Boolean).join(' · '),
    decider: (d) => d.decidedByName, note: (d) => d.decisionNote,
  },
  discount: {
    at: 'discount', col: 'orders', label: 'Order discount', icon: '🏷️', page: 'discounts',
    phase: (d) => (d.discountStatus === 'pending' ? 'waiting' : ['approved', 'rejected'].includes(d.discountStatus) ? d.discountStatus : ''),
    amount: (d) => num(d.discount || d.discountAmount), by: (d) => d.repId || d.createdBy, byName: (d) => d.repName || d.createdByName,
    what: (d) => [d.customer || d.outletName, d.orderId || d.id, d.total ? `order ${num(d.total).toFixed(2)}` : ''].filter(Boolean).join(' · '),
    decider: (d) => d.discountReviewedByName, note: (d) => d.discountComment,
  },
  // Stock: approved is followed by posted (or failed) by erpStockRequest.
  stock: {
    at: 'top', col: 'stock_requests', label: 'Stock adjustment', icon: '📦', page: 'stockApprovals',
    phase: (d) => (d.status === 'pending_approval' ? 'waiting' : d.status === 'rejected' ? 'rejected'
      : ['approved', 'posted'].includes(d.status) && d.approvedBy ? 'approved' : ''),
    amount: (d) => num(d.estimatedValue), by: (d) => d.requestedBy, byName: (d) => d.requestedByName,
    what: (d) => [d.itemName || d.name || d.invId, d.type, d.qty != null ? `qty ${d.qty}` : ''].filter(Boolean).join(' · '),
    decider: (d) => d.approvedByName, note: (d) => d.decisionNote,
  },
  // HR (chain of command: line manager → HR Manager → Director → Owner).
  // A request from an older app gets its first step from the server
  // (start: true), which makes it wait.
  leave: {
    at: 'top', col: 'hr_leave', label: 'Leave', icon: '🌴', page: 'hrLeave', start: true, unit: 'day(s)', open: 'Sales App → My HR → Team, or ERP → Approvals',
    phase: (d) => hrPhase(d, true), amount: (d) => num(d.days), by: (d) => d.uid, byName: (d) => d.staffName,
    what: (d) => [d.type && `${d.type} leave`, d.from && (d.to && d.to !== d.from ? `${d.from} → ${d.to}` : d.from)].filter(Boolean).join(' · '),
    decider: (d) => d.decidedByName, note: (d) => d.note,
  },
  claim: {
    at: 'top', col: 'hr_claims', label: 'Expense claim', icon: '🧾', page: 'hrClaims', start: true, open: 'Sales App → My HR → Team, or ERP → Approvals',
    phase: (d) => hrPhase(d, d.kind !== 'overtime'), amount: (d) => num(d.amount), by: (d) => d.uid, byName: (d) => d.staffName,
    what: (d) => [d.claimType || 'Claim', d.date, d.description].filter(Boolean).join(' · '),
    decider: (d) => d.decidedByName, note: (d) => d.note,
  },
  overtime: {
    at: 'top', col: 'hr_claims', label: 'Overtime', icon: '⏱️', page: 'hrClaims', start: true, unit: 'h', open: 'Sales App → My HR → Team, or ERP → Approvals',
    phase: (d) => hrPhase(d, d.kind === 'overtime'), amount: (d) => num(d.hours), by: (d) => d.uid, byName: (d) => d.staffName,
    what: (d) => [d.dayType && `${d.dayType} day`, d.date, d.description].filter(Boolean).join(' · '),
    decider: (d) => d.decidedByName, note: (d) => d.note,
  },
  advance: {
    at: 'top', col: 'staff_advances', label: 'Staff advance', icon: '💵', page: 'staffAdvances', start: true, open: 'Sales App → My HR → Team, or ERP → Approvals',
    phase: (d) => hrPhase(d, true), amount: (d) => num(d.amount), by: (d) => d.uid, byName: (d) => d.staffName,
    what: (d) => [d.type && `${d.type} advance`, d.instalments ? `repay over ${d.instalments} month(s)` : '', d.reason].filter(Boolean).join(' · '),
    decider: (d) => d.decidedByName, note: (d) => d.adminNote || d.note,
  },
};
// An HR request waits once it has its step (atRole); decided ones only
// count when they went through the chain.
function hrPhase(d, mine) {
  if (!mine || !d || !d.atRole) return '';
  if (d.status === 'pending') return 'waiting';
  if (['approved', 'active', 'settled', 'paid'].includes(d.status) && d.decidedBy) return 'approved';
  return d.status === 'rejected' ? 'rejected' : '';
}
/** HR: the first step of a request from an older app (none set yet), or ''. role: the requester's. */
function startStep(kind, d, role) {
  const k = KINDS[kind];
  if (!k || !k.start || !d || d.atRole || d.status !== 'pending') return '';
  if (kind === 'claim' && d.kind === 'overtime') return '';
  if (kind === 'overtime' && d.kind !== 'overtime') return '';
  return AM.startRole(kind, String(role || d.staffRole || ''));
}
/** An amount as the kind counts it: RM, or days / hours. */
const qty = (k, m, n) => (k.unit ? `${num(n)} ${k.unit}` : m(n));

const DEFAULTS = { push: true, whatsapp: false, remindHours: 24, maxReminders: 3, escalateAfter: 0 };

/** The step an item waits at ('' before the chain) and the steps so far. */
const stepOf = (kind, d) => STEP[KINDS[kind].at].at(d);
const stepsOf = (kind, d) => STEP[KINDS[kind].at].steps(d);
const stepFields = (kind) => ({ at: STEP[KINDS[kind].at].atField, steps: STEP[KINDS[kind].at].stepsField });
const matrixOf = (kind) => KINDS[kind].matrix || kind;

/**
 * Passing an item one step up without a person (nobody holds the role, or
 * it waited too long): the next role and the step to add, or null at the top.
 */
function passUp(kind, d, why, nowIso) {
  const at = stepOf(kind, d);
  if (!at) return null;
  const next = AM.nextRole(matrixOf(kind), at);
  if (!next) return null;
  return { next, step: { role: at, by: 'system', name: why === 'nobody' ? 'Nobody holds this role' : 'Waited too long', at: nowIso, auto: why } };
}

/** The alert settings with defaults filled in and limits applied. */
function settings(raw) {
  const s = raw || {};
  const hours = Math.round(num(s.remindHours));
  const max = Math.round(num(s.maxReminders));
  return {
    push: s.push !== false,
    whatsapp: s.whatsapp === true,
    remindHours: s.remindHours === undefined || s.remindHours === null || s.remindHours === '' ? DEFAULTS.remindHours : Math.min(168, Math.max(0, hours)),
    maxReminders: s.maxReminders === undefined || s.maxReminders === null || s.maxReminders === '' ? DEFAULTS.maxReminders : Math.min(10, Math.max(0, max)),
    // After this many reminders a waiting step is passed up (0: never).
    escalateAfter: Math.min(10, Math.max(0, Math.round(num(s.escalateAfter)))),
  };
}

/**
 * What changed for the alerts: 'waiting' (newly waiting), 'step' (passed
 * one step up, still waiting), 'approved' or 'rejected' (just decided), or
 * '' (nothing to tell).
 */
function change(kind, before, after) {
  const k = KINDS[kind];
  if (!k || !after) return '';
  const was = before ? k.phase(before) : '';
  const now = k.phase(after);
  if (now === 'waiting' && was === 'waiting') return stepOf(kind, after) && stepOf(kind, after) !== stepOf(kind, before) ? 'step' : '';
  if (now === was) return '';
  if (now === 'waiting') return 'waiting';
  if (was === 'waiting' && (now === 'approved' || now === 'rejected')) return now;
  return '';
}

/**
 * Who holds the step an item waits at: uids of the active staff of that
 * role (owners count as super admins; a Regional Manager only for their own
 * zone), never the person who asked. Items from before the chain: anyone
 * who decides in it. Empty when nobody holds the role (the server then
 * passes it up); the owner's step always falls back to the owners.
 * staff: [{ uid, role, status, isOwner, zoneId }]
 */
function holders(cfg, kind, d, staff, acting, nowMs) {
  const k = KINDS[kind];
  const at = stepOf(kind, d);
  const roles = AM.waitingFor(cfg, matrixOf(kind), { amount: k.amount(d), requestedBy: k.by(d), atRole: at });
  const by = str(k.by(d));
  const zone = str(d && (d.zoneId || d.zone));
  const list = (staff || []).filter((p) => p && p.uid && p.uid !== by && (!p.status || p.status === 'active'));
  const named = list.filter((p) => roles.includes(AM.roleOf(p)) && (AM.roleOf(p) !== 'sub_admin' || !zone || str(p.zoneId) === zone));
  // Acting approvers (functions/acting.js): stand-ins at this step now.
  const standIns = at ? ACT.standIns(acting, at, zone, nowMs || Date.now()).filter((u) => u !== by) : [];
  return [...new Set(named.map((p) => p.uid).concat(standIns))];
}
function recipients(cfg, kind, d, staff, acting, nowMs) {
  const named = holders(cfg, kind, d, staff, acting, nowMs);
  if (named.length) return named;
  const at = stepOf(kind, d);
  if (at && at !== 'super_admin') return [];
  const by = str(KINDS[kind].by(d));
  return [...new Set((staff || []).filter((p) => p && p.uid && p.uid !== by && p.isOwner && AM.roleOf(p)).map((p) => p.uid))];
}

/** Should a reminder pass the item up instead (escalateAfter reached)? */
function escalateDue(kind, d, rec, s) {
  const conf = settings(s);
  const at = stepOf(kind, d);
  return !!(conf.escalateAfter && at && at !== 'super_admin' && num(rec && rec.reminders) >= conf.escalateAfter);
}

/** The push for "waiting" (reminder: n ≥ 1, how many hours it waited). */
function waitingMessage(kind, id, d, money, reminder) {
  const k = KINDS[kind];
  const m = money || ((n) => num(n).toFixed(2));
  const who = str(k.byName(d)) || 'Someone';
  const head = reminder ? `⏰ Still waiting: ${k.label}` : `${k.icon} Approval needed: ${k.label}`;
  const ago = reminder && reminder.hours ? ` (${reminder.hours} h)` : '';
  const passed = stepsOf(kind, d).filter((x) => !x.auto).map((x) => x.name).filter(Boolean);
  const via = passed.length ? ` Passed up by ${passed.join(' → ')}.` : '';
  return {
    title: `${head} ${qty(k, m, k.amount(d))}`.slice(0, 80),
    body: `${who}${ago}: ${k.what(d) || k.label}.${via} Open ${k.open || 'ERP → Approvals'}.`.slice(0, 180),
    data: { screen: 'approvals', type: 'approval', kind, id: String(id), notifId: `apr_${kind}_${id}` },
  };
}

/** The push to the person who asked once it is decided. */
function decisionMessage(kind, id, d, outcome, money) {
  const k = KINDS[kind];
  const m = money || ((n) => num(n).toFixed(2));
  const ok = outcome === 'approved';
  const by = str(k.decider(d));
  const note = str(k.note(d));
  return {
    title: `${ok ? '✅ Approved' : '❌ Turned down'}: ${k.label} ${qty(k, m, k.amount(d))}`.slice(0, 80),
    body: `${k.what(d) || k.label}${by ? ` — by ${by}` : ''}${!ok && note ? `. Note: ${note}` : ''}`.slice(0, 180),
    data: { screen: k.page, type: 'approval_decided', kind, id: String(id), notifId: `apd_${kind}_${id}` },
  };
}

/** The WhatsApp text for a waiting item (plain, no links). */
function waText(kind, d, money, reminder) {
  const k = KINDS[kind];
  const m = money || ((n) => num(n).toFixed(2));
  return [
    reminder ? `⏰ *Still waiting for approval* (${reminder.hours} h)` : `${k.icon} *Approval needed*`,
    `${k.label}: *${qty(k, m, k.amount(d))}*`,
    k.what(d),
    `Asked by: ${str(k.byName(d)) || 'someone'}`,
  ].filter(Boolean).join('\n') + '\n\nOpen the ERP → Approvals to approve or turn it down.';
}

/**
 * Is a reminder due for this alert record? rec: { status, lastSentAt,
 * reminders }. Due when it still waits, remindHours have passed since the
 * last message, and fewer than maxReminders were sent.
 */
function reminderDue(rec, s, nowMs) {
  const conf = settings(s);
  if (!rec || rec.status !== 'waiting' || !conf.remindHours) return false;
  if (num(rec.reminders) >= conf.maxReminders) return false;
  const last = Date.parse(rec.lastSentAt || rec.sentAt || '');
  if (!Number.isFinite(last)) return false;
  return nowMs - last >= conf.remindHours * 3600 * 1000;
}

/** Hours between an ISO time and now, rounded down. */
const hoursSince = (iso, nowMs) => Math.max(0, Math.floor((nowMs - (Date.parse(iso || '') || nowMs)) / 3600000));

/** The alert record id for an item. */
const recordId = (kind, id) => `${kind}_${String(id).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 200);

module.exports = { KINDS, STEP, DEFAULTS, settings, startStep, change, stepOf, stepsOf, stepFields, passUp, holders, recipients, escalateDue,
  waitingMessage, decisionMessage, waText, reminderDue, hoursSince, recordId };
