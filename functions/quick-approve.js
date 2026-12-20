// ═══════════════ ONE-TAP APPROVALS ═══════════════
// An approval alert (functions/approval-alerts.js) can carry an ✅ Approve
// button: the push holds a single-use token for that person and that step;
// the tap sends it to the server (quickDecision), which checks everything
// again under the chain of command (functions/approval-matrix.js: the
// person's limit, never their own request, stand-ins) and records the
// decision in their name: final within their limit, else passed one step
// up. Turning down needs a reason, so it opens the request in the ERP.
// Only finance entries kept on an approval (bills, payments, payment runs,
// expenses, journal entries, credit limits, purchase orders) up to an
// amount (stsb_config/quickApprove maxAmount); above it the tap opens the
// request to decide there.
//
// Also the 8 am summary to each approver of what waits for them.
//
// Shared by the server (functions/index.js) and tests/quick-approve.test.js.
'use strict';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const str = (v) => String(v == null ? '' : v).trim();

/** stsb_config/quickApprove: buttons on, the largest amount, the 8 am summary. */
const DEFAULTS = { on: true, maxAmount: 5000, morning: true };
function settings(raw) {
  const s = raw || {};
  const max = Number(s.maxAmount);
  return { on: s.on !== false, maxAmount: Number.isFinite(max) && max >= 0 ? max : DEFAULTS.maxAmount, morning: s.morning !== false };
}

/** Alert kinds kept on an approval object, which a tap may approve. */
const KINDS = ['supplier_bill', 'supplier_payment', 'pay_run', 'expense', 'journal', 'credit_limit', 'purchase_order'];
/** Turned down, these are cancelled like a void (as ERP → Approvals does). */
const VOID_ON_REJECT = ['supplier_bill', 'expense', 'pay_run', 'credit_limit'];

/** May this alert carry an Approve button? */
const eligible = (cfg, kind, amount) => {
  const c = settings(cfg);
  return c.on && KINDS.includes(kind) && num(amount) <= c.maxAmount;
};

/** A token lasts two days, for one person, one request, one step. */
const TTL_MS = 48 * 3600e3;
function tokenDoc(t) {
  const now = num(t.nowMs);
  return { uid: str(t.uid), kind: str(t.kind), id: str(t.id), atRole: str(t.atRole), amount: num(t.amount), createdMs: now, expiresMs: now + TTL_MS };
}
/** Why a token cannot be used now ('' when it can). */
function tokenProblem(tok, nowMs) {
  if (!tok) return 'This button is no longer valid. Open the ERP to decide.';
  if (tok.usedAt) return 'Already used: this request was decided from this alert.';
  if (num(tok.expiresMs) < nowMs) return 'This alert is more than two days old. Open the ERP to decide.';
  return '';
}

/**
 * Why the person may not approve the request now with this token ('' when
 * they may). phase: the alert phase ('waiting' …); at: the step it waits at.
 */
function itemProblem(tok, phase, at, mayApprove) {
  if (phase !== 'waiting') return 'Already decided.';
  if (str(at) !== str(tok.atRole)) return 'It has moved on to another step since this alert.';
  if (!mayApprove) return 'The Approval Rules do not let you decide it now.';
  return '';
}

/** The update for a decision (n: the new approval from ApprovalMatrix.decide). */
function patch(kind, n, ok) {
  const p = n.status === 'pending'
    ? { 'approval.atRole': n.atRole, 'approval.steps': n.steps }
    : { 'approval.status': n.status, 'approval.decidedBy': n.decidedBy, 'approval.decidedByName': n.decidedByName, 'approval.decidedAt': n.decidedAt, 'approval.note': n.note || '' };
  if (!ok && VOID_ON_REJECT.includes(kind)) p.status = 'void';
  if (kind === 'purchase_order' && n.status !== 'pending') p.status = ok ? 'ordered' : 'cancelled';
  return p;
}

/** What the person sees after the tap. */
function resultText(n, label, amountText, roleLabel) {
  const rl = roleLabel || ((r) => r);
  if (n.status === 'pending') return { title: `⬆️ Passed up to ${rl(n.atRole)}`, body: `${label} ${amountText}: above your limit, now with ${rl(n.atRole)}.` };
  return { title: `✅ Approved: ${label}`, body: `${label} ${amountText} approved in your name.` };
}

/**
 * The 8 am summary: per person, how many wait for them and the oldest.
 * waiting: [{ uids, hours }] (who may decide each item, how long it has
 * waited at its step).
 */
function morning(waiting) {
  const by = new Map();
  for (const w of waiting || []) {
    for (const u of w.uids || []) {
      const g = by.get(u) || { uid: u, count: 0, oldestHours: 0 };
      g.count++; g.oldestHours = Math.max(g.oldestHours, num(w.hours));
      by.set(u, g);
    }
  }
  return [...by.values()];
}
const ageText = (h) => (h >= 48 ? `${Math.floor(h / 24)} days` : h >= 1 ? `${Math.floor(h)} h` : 'under 1 h');
function morningMessage(g, today) {
  return {
    title: `📥 ${g.count} waiting for you`,
    body: `${g.count === 1 ? 'One request waits' : `${g.count} requests wait`} for your decision · oldest ${ageText(g.oldestHours)}. Tap to open ERP → Approvals.`,
    data: { screen: 'approvals', type: 'approval_morning', notifId: `apm_${g.uid}_${today}` },
  };
}

module.exports = { DEFAULTS, settings, KINDS, VOID_ON_REJECT, eligible, TTL_MS, tokenDoc, tokenProblem, itemProblem, patch, resultText, morning, ageText, morningMessage };
