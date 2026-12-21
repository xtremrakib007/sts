// ═══════════════ APPROVAL RULES: CHAIN OF COMMAND ═══════════════
// Every request climbs the chain of command one step at a time (ERP →
// Approval Rules, stored in stsb_config/approvals):
//
//   Finance    Accounts Assistant → Finance → Head of Accounts → Director → Owner
//   Sales      Sales Rep → Regional Manager → Head of Sales → Director → Owner
//   Warehouse  Storeman → Warehouse Manager → Director → Owner
//   HR         Staff → their line manager → HR Manager → Director → Owner
//
// HR (leave, claims, overtime, staff advances): the first step is the
// requester's line manager (LINE_MANAGER: a rep's Regional Manager of the
// same zone, a storeman's Warehouse Manager, Finance's Head of Accounts, a
// Regional Manager's Head of Sales); staff with none start with the HR
// Manager. All line managers share one limit ('manager'). Leave is counted
// in days, overtime in hours, claims and advances in RM.
//
// A request starts with the person right above whoever asked (an Accounts
// Assistant's bill goes to Finance; Finance's goes to the Head of Accounts).
// Each approver finalises it when the amount is within their own limit for
// that kind; above it, approving passes it to the next person up. Nobody is
// skipped, every step is kept (approval.steps), a "no" at any step ends it,
// and nobody decides their own request. The owner (and the ERP super
// admins) may decide at any step and have no limit.
//
// Per kind the settings hold each role's limit: cfg[kind].limits[role] is an
// amount, or -1 for no limit. A person also enters an item directly when it
// is within their own limit (an Accounts Assistant never does).
//
// The waiting step is stored on the item: approval.atRole (finance entries),
// atRole (write-offs, stock requests) or discountAtRole (orders). Items asked
// for before the chain have no step: any approver of their chain may decide
// them, once (they stay valid until decided).
//
// firestore.rules (_ch* / _ap* functions) apply the same rules on the
// server; keep both in step. Shared by the server (functions/index.js), the
// ERP portal (/vendor/approval-matrix.js) and tests/approval-matrix.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;

  /** Each chain from the bottom (who asks) to the top (the owner). */
  const CHAINS = {
    finance: ['accounts_assistant', 'finance', 'head_of_accounts', 'director', 'super_admin'],
    sales: ['sales_rep', 'sub_admin', 'head_of_sales', 'director', 'super_admin'],
    warehouse: ['storeman', 'warehouse_manager', 'director', 'super_admin'],
    hr: ['staff', 'manager', 'hr_manager', 'director', 'super_admin'],
  };
  const CHAIN_LABELS = { finance: 'Finance', sales: 'Sales', warehouse: 'Warehouse', hr: 'HR' };
  /** HR: each role's line manager (the first step of their requests). */
  const LINE_MANAGER = {
    sales_rep: 'sub_admin', delivery_man: 'sub_admin', driver: 'sub_admin', dic: 'sub_admin', cashier: 'sub_admin',
    storeman: 'warehouse_manager', finance: 'head_of_accounts', accounts_assistant: 'head_of_accounts', sub_admin: 'head_of_sales',
  };
  const LINE_MANAGERS = ['sub_admin', 'warehouse_manager', 'head_of_accounts', 'head_of_sales'];
  const HR_KINDS = ['leave', 'claim', 'overtime', 'advance'];
  /** Roles that decide somewhere in a chain. 'super_admin' is the owner and the ERP super admins. */
  const APPROVER_ROLES = ['super_admin', 'director', 'head_of_accounts', 'finance', 'head_of_sales', 'sub_admin', 'warehouse_manager', 'hr_manager'];
  const FINANCE_KINDS = ['supplier_bill', 'supplier_payment', 'expense', 'journal', 'credit_limit', 'purchase_order'];
  /**
   * Roles outside a chain with a limit of their own: what they enter within it
   * needs no approval; above it, it starts at the chain's first step. The
   * Purchase Manager places purchase orders up to theirs (default 0: all wait).
   */
  const OWN_LIMITS = { purchase_order: ['purchase_manager'] };
  const ownRoles = (kind) => OWN_LIMITS[kind] || [];

  // field: the amount the limits are compared with. chain: which chain.
  // defaults: each role's limit when nothing is set (-1: no limit, 0: always
  // passes it up). The defaults keep what happened before the chain: Finance
  // posts its own entries and decides an Accounts Assistant's; the Regional
  // Manager decides a rep's discount; the Warehouse Manager decides stock;
  // write-offs (owner only before) climb every step to the owner.
  const KINDS = {
    supplier_bill: { label: 'Supplier bills', icon: '📑', field: 'total', page: 'purchaseBills', chain: 'finance', defaults: { finance: -1, head_of_accounts: -1, director: -1 } },
    supplier_payment: { label: 'Payments to suppliers', icon: '💸', field: 'amount', page: 'purchaseBills', chain: 'finance', defaults: { finance: -1, head_of_accounts: -1, director: -1 } },
    expense: { label: 'Expenses', icon: '🧾', field: 'amount', page: 'expenses', chain: 'finance', defaults: { finance: -1, head_of_accounts: -1, director: -1 } },
    journal: { label: 'Manual journal entries', icon: '📒', field: 'total', page: 'journal', chain: 'finance', defaults: { finance: -1, head_of_accounts: -1, director: -1 } },
    write_off: { label: 'Bad-debt write-offs', icon: '✂️', field: 'amount', page: 'writeOffs', chain: 'finance', defaults: { finance: 0, head_of_accounts: 0, director: 0 } },
    discount: { label: 'Order discounts', icon: '🏷️', field: 'discount', page: 'discounts', chain: 'sales', defaults: { sub_admin: -1, head_of_sales: -1, director: -1 } },
    stock: { label: 'Stock adjustments', icon: '📦', field: 'estimatedValue', page: 'stockApprovals', chain: 'warehouse', defaults: { warehouse_manager: -1, director: -1 } },
    // Credit review (functions/credit-review.js): the amount is how much the limit goes up (0 for a cut).
    credit_limit: { label: 'Customer credit limit changes', icon: '💳', field: 'increase', page: 'creditReview', chain: 'finance', defaults: { finance: -1, head_of_accounts: -1, director: -1 } },
    // Purchase orders to suppliers (functions/three-way-match.js): placed once approved.
    purchase_order: { label: 'Purchase orders', icon: '🛒', field: 'total', page: 'hqOrders', chain: 'finance', defaults: { finance: -1, head_of_accounts: -1, director: -1 } },
    // HR. Before the chain the zone's managers or HR decided leave, claims
    // and overtime (kept: no limit); advances were HR's (the line manager
    // now checks and passes up).
    leave: { label: 'Leave', icon: '🌴', field: 'days', unit: 'days', page: 'hrLeave', chain: 'hr', defaults: { manager: -1, hr_manager: -1, director: -1 } },
    claim: { label: 'Expense claims', icon: '🧾', field: 'amount', page: 'hrClaims', chain: 'hr', defaults: { manager: -1, hr_manager: -1, director: -1 } },
    overtime: { label: 'Overtime', icon: '⏱️', field: 'hours', unit: 'hours', page: 'hrClaims', chain: 'hr', defaults: { manager: -1, hr_manager: -1, director: -1 } },
    advance: { label: 'Staff advances', icon: '💵', field: 'amount', page: 'staffAdvances', chain: 'hr', defaults: { manager: 0, hr_manager: -1, director: -1 } },
  };
  const isHrKind = (kind) => HR_KINDS.includes(kind);
  const isFinanceKind = (kind) => FINANCE_KINDS.includes(kind);
  const kindOf = (kind) => {
    const k = KINDS[kind];
    if (!k) throw new Error(`Unknown approval kind: ${kind}`);
    return k;
  };
  const chainOf = (kind) => CHAINS[kindOf(kind).chain];
  /** The roles that decide in a kind's chain, bottom up (the owner last). HR: every line manager. */
  const deciders = (kind) => {
    const d = chainOf(kind).slice(1);
    return isHrKind(kind) ? LINE_MANAGERS.concat(d.slice(1)) : d;
  };
  /** The roles with a limit to set (everyone who decides but the owner; HR: 'manager' for all line managers). */
  const limitRoles = (kind) => chainOf(kind).slice(1).filter((r) => r !== 'super_admin');
  /** The limit a role uses: in HR every line manager uses 'manager'. */
  const stepKey = (kind, role) => (isHrKind(kind) && LINE_MANAGERS.includes(role) ? 'manager' : role);

  /** One kind's limits, with the defaults filled in: { role: amount | -1 }. */
  function limits(cfg, kind) {
    const k = kindOf(kind);
    const m = (cfg && cfg[kind] && cfg[kind].limits) || {};
    const out = {};
    for (const r of limitRoles(kind)) {
      const v = m[r];
      out[r] = v === -1 || v === '-1' ? -1 : (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0 ? r2(v) : k.defaults[r]);
    }
    for (const r of ownRoles(kind)) {
      const v = m[r];
      out[r] = v === -1 || v === '-1' ? -1 : (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0 ? r2(v) : 0);
    }
    return out;
  }
  /** A role's limit for a kind: -1 no limit; the owner has none; a role outside the chain 0. */
  function limitOf(cfg, kind, role) {
    if (role === 'super_admin') return -1;
    const l = limits(cfg, kind), key = stepKey(kind, role);
    return key in l ? l[key] : 0;
  }
  /** May this role finalise this amount? */
  function covers(cfg, kind, role, amount) {
    const l = limitOf(cfg, kind, role);
    return l === -1 || (l >= 0 && r2(amount) <= l && limitRoles(kind).concat('super_admin').includes(stepKey(kind, role)));
  }
  /** The next role up the chain ('' at the top). */
  function nextRole(kind, role) {
    const c = chainOf(kind), i = c.indexOf(stepKey(kind, role));
    return i >= 0 && i < c.length - 1 ? c[i + 1] : '';
  }
  /** Where a request by someone of this role starts: the role right above them. */
  function startRole(kind, role) {
    if (isHrKind(kind)) return LINE_MANAGER[role] || (role === 'hr_manager' ? 'director' : role === 'director' ? 'super_admin' : 'hr_manager');
    const c = chainOf(kind), i = c.indexOf(role);
    return i >= 0 && i < c.length - 1 ? c[i + 1] : c[1];
  }

  /** The role a person counts as: ERP admins and owners count as super_admin. */
  function roleOf(person) {
    const p = person || {};
    if (p.role === 'super_admin' || (p.role === 'admin' && p.isOwner)) return 'super_admin';
    return p.status && p.status !== 'active' ? '' : String(p.role || '');
  }
  const isOwner = (p) => !!(p && p.isOwner);

  /** Who an item waits for now. item: { amount, requestedBy, atRole }. */
  function waitingFor(cfg, kind, item) {
    const at = item && item.atRole;
    if (at) return [at];
    return deciders(kind); // asked before the chain: any of them
  }

  /**
   * May this person decide this item now? The owner and ERP super admins
   * may at any step (the owner even their own); everyone else only at their
   * own step, and never their own request.
   */
  function mayApprove(cfg, kind, item, person) {
    const p = person || {};
    if (isOwner(p)) return true;
    if (item && item.requestedBy && p.uid && item.requestedBy === p.uid) return false;
    const role = roleOf(p);
    if (!role) return false;
    if (role === 'super_admin') return true;
    // Standing in for someone away at this step (functions/acting.js).
    if (actingAt(p, item)) return true;
    // A Regional Manager decides HR requests of their own zone only.
    if (isHrKind(kind) && role === 'sub_admin' && item && item.zoneId && p.zoneId && item.zoneId !== p.zoneId) return false;
    return waitingFor(cfg, kind, item).includes(role);
  }
  /**
   * Acting approvers: the absence this person covers at the item's step
   * (person.acting: [{ role, zoneId, forName }], those active now), or
   * null. A Regional Manager's stand-in only for that zone.
   */
  function actingAt(person, item) {
    const at = item && item.atRole;
    if (!at || !person || !Array.isArray(person.acting)) return null;
    return person.acting.find((a) => a && a.role === at && (at !== 'sub_admin' || !item.zoneId || !a.zoneId || a.zoneId === item.zoneId)) || null;
  }
  /** The name to keep on a step or decision: "Ali for Siti" when standing in. */
  function actingName(person, item) {
    const p = person || {};
    const base = p.name || p.email || '';
    const a = roleOf(p) === (item && item.atRole) ? null : actingAt(p, item);
    return a && a.forName ? `${base} for ${a.forName}` : base;
  }
  /** Would this person's "approve" be the final one (else it passes up)? */
  function finalises(cfg, kind, item, person) {
    const role = roleOf(person);
    if (isOwner(person) || role === 'super_admin') return true;
    if (!item || !item.atRole) return true; // asked before the chain: one decision
    return covers(cfg, kind, item.atRole, item.amount);
  }

  /**
   * The approval after this person decides. approval: the stored one
   * ({ status, requestedBy, ..., atRole, steps }). ok: approve or turn down.
   * Returns the new approval: approved / rejected (final), or still pending
   * one step up, with the step kept in steps.
   */
  function decide(cfg, kind, approval, amount, person, ok, note, nowIso) {
    const a = approval || {};
    const p = person || {};
    const item = { amount, requestedBy: a.requestedBy, atRole: a.atRole };
    const by = p.uid || '', name = actingName(p, item);
    if (!ok || finalises(cfg, kind, item, p)) {
      const out = { ...a, status: ok ? 'approved' : 'rejected', decidedBy: by, decidedByName: name, decidedAt: nowIso };
      if (note) out.note = String(note);
      return out;
    }
    const step = { role: a.atRole, by, name, at: nowIso };
    if (note) step.note = String(note);
    return { ...a, atRole: nextRole(kind, a.atRole), steps: (a.steps || []).concat([step]) };
  }

  /**
   * Does a new entry made by this person wait for approval? No when the
   * amount is within their own limit (or they are the owner / an ERP super
   * admin). An Accounts Assistant's entries always wait.
   */
  function needsApproval(cfg, kind, amount, person) {
    const p = person || {};
    if (p.role === 'accounts_assistant') return true;
    const role = roleOf(p);
    if (isOwner(p) || role === 'super_admin') return false;
    if (ownRoles(kind).includes(role)) { const own = limits(cfg, kind)[role]; return !(own === -1 || r2(amount) <= own); }
    return !covers(cfg, kind, role, amount);
  }

  /** The approval to store on an entry that waits: it starts right above the person. */
  function pending(person, nowIso, kind) {
    const p = person || {};
    const out = { status: 'pending', requestedBy: p.uid || '', requestedByName: p.name || p.email || '', requestedAt: nowIso };
    if (kind) { out.atRole = startRole(kind, roleOf(p)); out.steps = []; }
    return out;
  }

  /** Is the entry waiting, turned down, or fine to count? */
  const state = (d) => (d && d.approval && d.approval.status) || '';
  const isPending = (d) => state(d) === 'pending';
  const isRejected = (d) => state(d) === 'rejected';
  /** Counts in balances and the books: no approval, or approved. */
  const counts = (d) => !isPending(d) && !isRejected(d);

  /**
   * Clean up settings typed in the editor; returns { cfg, errors }. Limits
   * must not go down as the chain goes up (a higher role finalises at least
   * what the one below does). Reminders and escalation are in the alert
   * settings (functions/approval-alerts.js).
   */
  function validate(input) {
    const cfg = {}, errors = [];
    for (const kind of Object.keys(KINDS)) {
      const l = limits(input, kind);
      const roles = limitRoles(kind);
      let prev = 0;
      for (const r of roles) {
        const v = l[r];
        if (prev === -1 && v !== -1) errors.push(`${KINDS[kind].label}: a role higher up must have at least the limit of the one below it.`);
        else if (prev !== -1 && v !== -1 && v < prev) errors.push(`${KINDS[kind].label}: a role higher up must have at least the limit of the one below it.`);
        prev = v === -1 ? -1 : Math.max(prev, v);
      }
      cfg[kind] = { limits: l };
    }
    return { cfg, errors: [...new Set(errors)] };
  }

  /** One line per step, for the settings page and the inbox. */
  function describe(cfg, kind, label = (r) => r, money = (n) => n.toFixed(2)) {
    const l = limits(cfg, kind);
    const chain = chainOf(kind);
    const unit = KINDS[kind].unit;
    const qty = (n) => (unit ? `${n} ${unit}` : money(n));
    const out = [isHrKind(kind) ? 'Asked by staff → starts with their line manager (none: the HR Manager)' : `Asked by ${label(chain[0])} → starts with ${label(chain[1])}`];
    for (const r of limitRoles(kind)) {
      out.push(`${r === 'manager' ? 'Line manager' : label(r)}: ${l[r] === -1 ? 'finalises any amount' : l[r] === 0 ? 'checks and passes it up' : `finalises up to ${qty(l[r])}, passes up above`}`);
    }
    for (const r of ownRoles(kind)) out.push(`${label(r)} (outside the chain): ${l[r] === -1 ? 'places any amount without approval' : l[r] === 0 ? 'every one waits for approval' : `places up to ${qty(l[r])} without approval`}`);
    out.push(`${label('super_admin')}: any amount, at any step`);
    return out;
  }

  /** The steps an item went through, oldest first, for the inbox and history. */
  function trail(approval, label = (r) => r) {
    const a = approval || {};
    const out = (a.steps || []).map((s) => `${label(s.role)} ${s.name || ''} ✔ passed up${s.note ? ` (${s.note})` : ''}`.replace(/\s+/g, ' ').trim());
    if (a.status === 'pending' && a.atRole) out.push(`Waiting: ${label(a.atRole)}`);
    if (a.status === 'approved' || a.status === 'rejected') out.push(`${a.status === 'approved' ? '✅ Approved' : '❌ Turned down'} by ${a.decidedByName || ''}`.trim());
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
  function allocate(amount, bills, currency) {
    // Only bills in the payment's currency ('' = the company's own; js/fx.js).
    const cur = currency || '';
    let left = r2(amount);
    const allocations = [];
    // A bill held by the three-way match (functions/three-way-match.js) is not paid.
    const open = bills.filter((b) => b.status !== 'void' && counts(b) && !b.matchHold && (b.currency || '') === cur && num(b.balance) > 0.005)
      .sort((a, b) => String(a.dueDate || a.date || '').localeCompare(String(b.dueDate || b.date || '')) || String(a.billNo || '').localeCompare(String(b.billNo || '')));
    for (const b of open) {
      if (left <= 0.005) break;
      const take = r2(Math.min(left, num(b.balance)));
      allocations.push({ billId: b.id, billNo: b.billNo || b.id, amount: take });
      left = r2(left - take);
    }
    return { allocations, unapplied: Math.max(0, left) };
  }

  const api = { KINDS, CHAINS, CHAIN_LABELS, APPROVER_ROLES, FINANCE_KINDS, OWN_LIMITS, ownRoles, isFinanceKind, LINE_MANAGER, LINE_MANAGERS, HR_KINDS, isHrKind, stepKey, chainOf, deciders, limitRoles, limits, limitOf, covers,
    nextRole, startRole, roleOf, waitingFor, mayApprove, actingAt, actingName, finalises, decide, needsApproval, pending, state, isPending, isRejected, counts,
    validate, describe, trail, billState, allocate };
  root.ApprovalMatrix = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
