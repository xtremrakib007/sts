// ═══════════════════════════════════════════════════════════════
// Access conflicts (ERP → Who has access → ⚠️ Conflicts): one person who can
// both do something and approve or check it — enter a supplier bill and
// approve its payment, collect money and write the debt off, run payroll and
// manage staff. Each is a fraud risk the owner should know about.
//
// What a person can do comes from their role's ERP pages (MODE_PAGES), their
// Sales App role, and what the Approval Rules let them approve
// (functions/approval-matrix.js via AccessReview.approvalLimits). Owners are
// left out (they can do everything by design). The Director can allow a
// conflict for a while, with a reason (stsb_access_conflicts/{uid}__{rule}).
//
// Pure helpers for the ERP page (/vendor/access-conflicts.js) and the
// Director dashboard — tests/access-conflicts.test.js.
// ═══════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const MAX_ALLOW_DAYS = 366;

  // What someone can do. Each test gets { pages: 'all'|[ids], approves: {kind: true}, appRoles: [roles] }.
  const page = (...ids) => (c) => c.pages === 'all' || ids.some((id) => c.pages.includes(id));
  const approves = (kind) => (c) => !!c.approves[kind];
  const appRole = (...roles) => (c) => roles.some((r) => c.appRoles.includes(r));
  const any = (...tests) => (c) => tests.some((t) => t(c));

  const DUTIES = {
    enter_bills: { label: 'Enters supplier bills', test: page('purchaseBills') },
    approve_bills: { label: 'Approves supplier bills', test: approves('supplier_bill') },
    approve_payments: { label: 'Approves payments to suppliers', test: approves('supplier_payment') },
    enter_expenses: { label: 'Enters expenses', test: page('expenses') },
    approve_expenses: { label: 'Approves expenses', test: approves('expense') },
    post_journals: { label: 'Posts journal entries', test: page('journal') },
    approve_journals: { label: 'Approves journal entries', test: approves('journal') },
    collect: { label: 'Collects money from outlets', test: any(appRole('sales_rep', 'delivery_man', 'cashier'), page('collections', 'cashHandover')) },
    approve_writeoffs: { label: 'Approves bad-debt write-offs', test: approves('write_off') },
    give_discounts: { label: 'Gives discounts or sets prices', test: any(appRole('sales_rep'), page('priceLists')) },
    approve_discounts: { label: 'Approves order discounts', test: approves('discount') },
    count_stock: { label: 'Counts or adjusts stock', test: page('stockTake', 'inventory') },
    approve_stock: { label: 'Approves stock adjustments', test: approves('stock') },
    manage_staff: { label: 'Adds and changes staff', test: page('hrEmployees') },
    run_payroll: { label: 'Runs payroll', test: page('hrPayroll') },
    handle_cash: { label: 'Records cash received', test: page('collections', 'cashHandover') },
    reconcile_bank: { label: 'Reconciles the bank', test: page('cashbook') },
  };

  // Pairs of duties one person should not hold. high: money can leave the
  // company unseen; medium: a loss can be hidden.
  const RULES = [
    { id: 'bill_payment', a: 'enter_bills', b: 'approve_payments', level: 'high',
      why: 'Could enter a false supplier bill and approve paying it.', fix: 'Take Purchase Bills off this role, or move supplier payment approval to someone else.' },
    { id: 'bill_approval', a: 'enter_bills', b: 'approve_bills', level: 'high',
      why: 'Could enter a supplier bill and approve it themselves.', fix: 'Approval Rules → Supplier bills: give the approval to another role.' },
    { id: 'journal', a: 'post_journals', b: 'approve_journals', level: 'high',
      why: 'Could post a journal entry that moves money between accounts and approve it.', fix: 'Approval Rules → Manual journal entries: give the approval to another role.' },
    { id: 'collect_writeoff', a: 'collect', b: 'approve_writeoffs', level: 'high',
      why: 'Could keep cash collected from an outlet and write the debt off.', fix: 'Approval Rules → Bad-debt write-offs: give the approval to someone who does not collect.' },
    { id: 'staff_payroll', a: 'manage_staff', b: 'run_payroll', level: 'high',
      why: 'Could add a ghost employee and pay them.', fix: 'Split HR records and payroll between two people.' },
    { id: 'expense', a: 'enter_expenses', b: 'approve_expenses', level: 'medium',
      why: 'Could claim an expense and approve it.', fix: 'Approval Rules → Expenses: give the approval to another role.' },
    { id: 'discount', a: 'give_discounts', b: 'approve_discounts', level: 'medium',
      why: 'Could give a friendly outlet a discount and approve it.', fix: 'Approval Rules → Order discounts: give the approval to someone who does not sell or set prices.' },
    { id: 'stock', a: 'count_stock', b: 'approve_stock', level: 'medium',
      why: 'Could take stock and approve the adjustment that hides it.', fix: 'Approval Rules → Stock adjustments: give the approval to someone who does not count.' },
    { id: 'cash_bank', a: 'handle_cash', b: 'reconcile_bank', level: 'medium',
      why: 'Could keep cash received and make the bank reconciliation look right.', fix: 'Let someone who does not handle cash reconcile the bank.' },
  ];
  const RULE = Object.fromEntries(RULES.map((r) => [r.id, r]));

  /**
   * What a person can do. pages: AccessReview.pagesFor(role); limits:
   * AccessReview.approvalLimits(...) entries ({kind}).
   */
  function capabilities(person, pages, limits) {
    const p = person || {};
    const approvesMap = {};
    // Chain of command: a role that only checks and passes up (limit 0)
    // never decides alone, so it does not count as approving.
    (limits || []).forEach((l) => { if (l && l.kind && !l.passUp) approvesMap[l.kind] = true; });
    const appRoles = [p.appRole, p.role].filter(Boolean).map(String);
    return { pages: pages === 'all' ? 'all' : Array.isArray(pages) ? pages : [], approves: approvesMap, appRoles };
  }

  const dutiesOf = (cap) => Object.keys(DUTIES).filter((k) => DUTIES[k].test(cap));

  const key = (uid, rule) => `${uid}__${rule}`;

  /** Is this allowance still in force on this day? */
  const allowed = (a, today) => !!a && DAY.test(String(a.until || '')) && String(a.until) >= today;

  /**
   * The conflicts across staff. capOf(person) → capabilities. allows:
   * { 'uid__rule': {reason, until, byName, at} }. Owners and switched-off
   * accounts (isOff) are left out.
   * @return {{open: object[], allowed: object[], expired: object[], counts: {high, medium, people}}}
   */
  function find(staff, capOf, { allows, today, isOff, isOwner } = {}) {
    const open = [], ok = [], expired = [];
    const A = allows || {};
    for (const p of staff || []) {
      if (!p || (isOwner && isOwner(p)) || (isOff && isOff(p))) continue;
      const cap = capOf(p);
      const has = new Set(dutiesOf(cap));
      for (const r of RULES) {
        if (!has.has(r.a) || !has.has(r.b)) continue;
        const c = { uid: p.uid, name: p.name || p.uid, role: p.role || '', rule: r.id, level: r.level,
          a: DUTIES[r.a].label, b: DUTIES[r.b].label, why: r.why, fix: r.fix };
        const al = A[key(p.uid, r.id)];
        if (allowed(al, today)) ok.push({ ...c, allow: al });
        else if (al) { expired.push({ ...c, allow: al }); open.push({ ...c, allowExpired: al.until }); }
        else open.push(c);
      }
    }
    const rank = { high: 0, medium: 1 };
    const sort = (x, y) => rank[x.level] - rank[y.level] || String(x.name).localeCompare(String(y.name)) || x.rule.localeCompare(y.rule);
    open.sort(sort); ok.sort(sort); expired.sort(sort);
    return { open, allowed: ok, expired,
      counts: { high: open.filter((c) => c.level === 'high').length, medium: open.filter((c) => c.level === 'medium').length,
        people: new Set(open.map((c) => c.uid)).size } };
  }

  /** An allowance to save, or an error. */
  function allowError({ reason, until, today, uid, me }) {
    if (uid && me && uid === me) return 'You cannot allow a conflict on your own account.';
    const why = String(reason || '').trim();
    if (why.length < 5) return 'Say why this person needs both (at least a few words).';
    if (why.length > 200) return 'The reason is too long (200 characters at most).';
    if (!DAY.test(String(until || ''))) return 'Choose until when it is allowed.';
    if (until < today) return 'The date is in the past.';
    const d = (Date.parse(until + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000;
    if (d > MAX_ALLOW_DAYS) return 'At most a year: look at it again then.';
    return '';
  }

  /** Rows for Excel / CSV: header first. */
  function sheet(result) {
    const rows = [['Status', 'Level', 'Staff', 'Role', 'Can', 'And can', 'Risk', 'How to fix', 'Allowed until', 'Allowed because', 'Allowed by']];
    const add = (c, st) => rows.push([st, c.level, c.name, c.role, c.a, c.b, c.why, c.fix,
      c.allow ? c.allow.until : c.allowExpired || '', c.allow ? c.allow.reason || '' : '', c.allow ? c.allow.byName || '' : '']);
    (result.open || []).forEach((c) => add(c, c.allowExpired ? 'Allowance ended' : 'Open'));
    (result.allowed || []).forEach((c) => add(c, 'Allowed'));
    return rows;
  }

  const api = { DUTIES, RULES, RULE, MAX_ALLOW_DAYS, capabilities, dutiesOf, key, allowed, find, allowError, sheet };
  root.AccessConflicts = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
