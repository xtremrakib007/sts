// ═══════════════ APPROVAL MATRIX ═══════════════
// Who approves what, by amount, for each kind of item (ERP → Approval Rules,
// stored in stsb_config/approvals). Each kind has up to three levels:
//
//   amount ≤ upTo1  → roles1
//   amount ≤ upTo2  → roles2
//   above           → roles3
//
// An upTo of -1 means the level is not used. For the finance entries
// (supplier bills, payments to suppliers, expenses, manual journals) an
// empty role list means "no approval needed": the entry posts at once.
// Entries made by an Accounts Assistant always wait for approval.
// Whoever is in the level's roles may also enter such an item directly
// (it is within their own limit). Nobody approves their own request,
// except the owner. The owner may always approve.
//
// firestore.rules (_ap* functions) apply the same rules on the server; keep
// both in step. Shared by the server (functions/index.js), the ERP portal
// (/vendor/approval-matrix.js) and tests/approval-matrix.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;

  /** Roles that can be named as approvers. 'super_admin' is the owner and the ERP super admins. */
  const APPROVER_ROLES = ['super_admin', 'director', 'head_of_accounts', 'finance', 'head_of_sales', 'warehouse_manager'];
  /** Who approves an Accounts Assistant's entry when its level needs no approval. */
  const FINANCE_APPROVERS = ['head_of_accounts', 'finance', 'super_admin'];
  const FINANCE_KINDS = ['supplier_bill', 'supplier_payment', 'expense', 'journal', 'credit_limit'];

  // field: the amount the levels are compared with.
  const KINDS = {
    supplier_bill: { label: 'Supplier bills', icon: '📑', field: 'total', page: 'purchaseBills', defaults: [] },
    supplier_payment: { label: 'Payments to suppliers', icon: '💸', field: 'amount', page: 'purchaseBills', defaults: [] },
    expense: { label: 'Expenses', icon: '🧾', field: 'amount', page: 'expenses', defaults: [] },
    journal: { label: 'Manual journal entries', icon: '📒', field: 'total', page: 'journal', defaults: [] },
    write_off: { label: 'Bad-debt write-offs', icon: '✂️', field: 'amount', page: 'writeOffs', defaults: ['super_admin'] },
    discount: { label: 'Order discounts', icon: '🏷️', field: 'discount', page: 'discounts', defaults: ['super_admin'] },
    stock: { label: 'Stock adjustments', icon: '📦', field: 'estimatedValue', page: 'stockApprovals', defaults: ['super_admin', 'warehouse_manager'] },
    // Credit review (functions/credit-review.js): the amount is how much the limit goes up (0 for a cut).
    credit_limit: { label: 'Customer credit limit changes', icon: '💳', field: 'increase', page: 'creditReview', defaults: [] },
  };
  const isFinanceKind = (kind) => FINANCE_KINDS.includes(kind);

  /** One kind's levels as stored, with the defaults (today's behaviour) filled in. */
  function levels(cfg, kind) {
    const k = KINDS[kind];
    if (!k) throw new Error(`Unknown approval kind: ${kind}`);
    const m = (cfg && cfg[kind]) || {};
    const list = (v, d) => (Array.isArray(v) ? v.filter((r) => APPROVER_ROLES.includes(r)) : d);
    const lim = (v) => (Number.isFinite(Number(v)) && Number(v) >= 0 && v !== null && v !== '' ? r2(v) : -1);
    return { upTo1: lim(m.upTo1), roles1: list(m.roles1, []), upTo2: lim(m.upTo2), roles2: list(m.roles2, []), roles3: list(m.roles3, k.defaults.slice()) };
  }

  /** The roles of the level an amount falls in, as set (may be empty). */
  function levelRoles(cfg, kind, amount) {
    const l = levels(cfg, kind), a = r2(amount);
    if (l.upTo1 >= 0 && a <= l.upTo1) return l.roles1;
    if (l.upTo2 >= 0 && a <= l.upTo2) return l.roles2;
    return l.roles3;
  }

  /** True when the amount's level needs nobody's approval (finance entries only). */
  function free(cfg, kind, amount) {
    return isFinanceKind(kind) && levelRoles(cfg, kind, amount).length === 0;
  }

  /** Who may approve an item of this kind and amount (never empty). */
  function approvers(cfg, kind, amount) {
    const r = levelRoles(cfg, kind, amount);
    if (r.length) return r;
    return isFinanceKind(kind) ? FINANCE_APPROVERS.slice() : KINDS[kind].defaults.slice();
  }

  /** The role a person counts as in the matrix: ERP admins and owners count as super_admin. */
  function roleOf(person) {
    const p = person || {};
    if (p.role === 'super_admin' || (p.role === 'admin' && p.isOwner)) return 'super_admin';
    return p.status && p.status !== 'active' ? '' : String(p.role || '');
  }
  const isOwner = (p) => !!(p && p.isOwner);

  /**
   * May this person approve this item? item: { amount, requestedBy }.
   * The owner always may (also their own); nobody else approves their own.
   */
  function mayApprove(cfg, kind, item, person) {
    const p = person || {};
    if (isOwner(p)) return true;
    if (item && item.requestedBy && p.uid && item.requestedBy === p.uid) return false;
    const role = roleOf(p);
    return !!role && approvers(cfg, kind, item ? item.amount : 0).includes(role);
  }

  /**
   * Does a new finance entry made by this person wait for approval?
   * No when the level needs nobody, or the person may approve it themselves.
   * An Accounts Assistant's entries always wait.
   */
  function needsApproval(cfg, kind, amount, person) {
    const p = person || {};
    if (p.role === 'accounts_assistant') return true;
    if (free(cfg, kind, amount)) return false;
    if (isOwner(p)) return false;
    return !approvers(cfg, kind, amount).includes(roleOf(p));
  }

  /** The approval to store on an entry that waits. */
  function pending(person, nowIso) {
    const p = person || {};
    return { status: 'pending', requestedBy: p.uid || '', requestedByName: p.name || p.email || '', requestedAt: nowIso };
  }

  /** Is the entry waiting, turned down, or fine to count? */
  const state = (d) => (d && d.approval && d.approval.status) || '';
  const isPending = (d) => state(d) === 'pending';
  const isRejected = (d) => state(d) === 'rejected';
  /** Counts in balances and the books: no approval, or approved. */
  const counts = (d) => !isPending(d) && !isRejected(d);

  /** Clean up settings typed in the editor; returns { cfg, errors }. */
  function validate(input) {
    const cfg = {}, errors = [];
    for (const kind of Object.keys(KINDS)) {
      const l = levels(input, kind);
      if (l.upTo1 < 0 && l.upTo2 >= 0) { l.upTo1 = l.upTo2; l.roles1 = l.roles2; l.upTo2 = -1; l.roles2 = []; }
      if (l.upTo1 >= 0 && l.upTo2 >= 0 && l.upTo2 <= l.upTo1) errors.push(`${KINDS[kind].label}: the second amount must be more than the first.`);
      if (!isFinanceKind(kind)) {
        for (const [i, r] of [[1, l.roles1], [2, l.roles2], [3, l.roles3]]) {
          const used = i === 3 || (i === 1 ? l.upTo1 >= 0 : l.upTo2 >= 0);
          if (used && !r.length) errors.push(`${KINDS[kind].label}: choose who approves at every level (these always need approval).`);
        }
      }
      if (l.upTo1 < 0) l.roles1 = [];
      if (l.upTo2 < 0) l.roles2 = [];
      cfg[kind] = l;
    }
    return { cfg, errors: [...new Set(errors)] };
  }

  /** One line per level, for the settings page and the inbox. */
  function describe(cfg, kind, label = (r) => r, money = (n) => n.toFixed(2)) {
    const l = levels(cfg, kind);
    const who = (r) => (r.length ? r.map(label).join(' or ') : isFinanceKind(kind) ? 'no approval needed' : KINDS[kind].defaults.map(label).join(' or '));
    const out = [];
    if (l.upTo1 >= 0) out.push(`Up to ${money(l.upTo1)}: ${who(l.roles1)}`);
    if (l.upTo2 >= 0) out.push(`Up to ${money(l.upTo2)}: ${who(l.roles2)}`);
    out.push(`${out.length ? 'Above' : 'Any amount'}: ${who(l.roles3)}`);
    return out;
  }

  // ── A supplier payment approved later: spread over the supplier's bills
  //    (the server does it, js/payables.js does the same in the browser). ──
  function billState(bill, paid, returned) {
    const total = r2(bill.total);
    const p = r2(Math.max(0, paid)), r = r2(Math.max(0, returned));
    const balance = Math.max(0, r2(total - p - r));
    const status = bill.status === 'void' ? 'void' : balance <= 0.005 ? 'paid' : p + r > 0.005 ? 'partial' : 'unpaid';
    return { paidAmount: p, returnedAmount: r, balance, status };
  }
  function allocate(amount, bills) {
    let left = r2(amount);
    const allocations = [];
    const open = bills.filter((b) => b.status !== 'void' && counts(b) && num(b.balance) > 0.005)
      .sort((a, b) => String(a.dueDate || a.date || '').localeCompare(String(b.dueDate || b.date || '')) || String(a.billNo || '').localeCompare(String(b.billNo || '')));
    for (const b of open) {
      if (left <= 0.005) break;
      const take = r2(Math.min(left, num(b.balance)));
      allocations.push({ billId: b.id, billNo: b.billNo || b.id, amount: take });
      left = r2(left - take);
    }
    return { allocations, unapplied: Math.max(0, left) };
  }

  const api = { KINDS, APPROVER_ROLES, FINANCE_APPROVERS, FINANCE_KINDS, isFinanceKind, levels, levelRoles, free, approvers, roleOf, mayApprove,
    needsApproval, pending, state, isPending, isRejected, counts, validate, describe, billState, allocate };
  root.ApprovalMatrix = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
