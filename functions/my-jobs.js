// ═══════════════ MY JOBS: what waits for each department today ═══════════════
// The server (functions/index.js myJobsRefresh, every 30 minutes, and
// myJobsApi on demand) reads what is open and writes one list per department
// to stsb_jobs/{department}. The ERP shows the list on each department's home
// page (ERP → ✅ My jobs); the Director and the owner see every department.
// At 08:00 each department head gets one push with their counts.
//
// facts (read by the server, plain objects):
//   orders        open sales orders (pending / processing / dispatched)
//   inventory     stock items
//   hqOrders      purchase orders not yet received or closed
//   stockTakes    stock counts counting or submitted
//   collections   collections waiting for the ERP (pending_erp)
//   bills         supplier bills not paid (unpaid / partial)
//   lastClosedDay the last day closed in Daily Close ('' if never)
//   handovers     cash handovers waiting to be counted (submitted)
//   leave, claims, advances   HR requests waiting (pending)
//   payroll       this month's payroll run, or null
//   approvals     approval alerts waiting ({ atRole, firstAt, kind })
//   deliveryCases customer problems still open ({ dept, at, dueAt }, functions/delivery-feedback.js)
(function (root) {
  'use strict';

  /** Departments with a job list; roles as in js/roles.js DEPARTMENTS. */
  const DEPARTMENTS = {
    warehouse: { label: 'Warehouse', icon: '🏬', roles: ['warehouse_manager', 'storeman'], head: ['warehouse_manager'] },
    purchasing: { label: 'Purchasing', icon: '🛍️', roles: ['purchase_manager'], head: ['purchase_manager'] },
    finance: { label: 'Finance', icon: '📊', roles: ['head_of_accounts', 'finance', 'accounts_assistant', 'cashier'], head: ['head_of_accounts', 'finance'] },
    sales: { label: 'Sales', icon: '📈', roles: ['head_of_sales', 'sub_admin', 'sales_rep'], head: ['head_of_sales'] },
    distribution: { label: 'Distribution', icon: '🚚', roles: ['dic', 'delivery_man', 'driver'], head: ['dic'] },
    hr: { label: 'HR', icon: '🧑‍💼', roles: ['hr_manager'], head: ['hr_manager'] },
    // What waits for the Director's own approval.
    management: { label: 'Management', icon: '🎩', roles: ['director'], head: ['director'] },
  };
  const ROLE_NAMES = {
    warehouse_manager: 'Warehouse Manager', purchase_manager: 'Purchase Manager', head_of_accounts: 'Head of Accounts',
    finance: 'Finance', head_of_sales: 'Head of Sales', sub_admin: 'Regional Manager', hr_manager: 'HR Manager', director: 'Director',
  };
  /** The department of a role ('' if none). */
  const departmentOf = (role) => Object.keys(DEPARTMENTS).find((k) => DEPARTMENTS[k].roles.includes(role)) || '';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => (v == null ? '' : String(v));
  const day = (v) => {
    if (!v) return '';
    if (typeof v === 'string') return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '';
    if (typeof v.toDate === 'function') v = v.toDate();
    if (v instanceof Date && !isNaN(v)) return `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`;
    if (typeof v._seconds === 'number' || typeof v.seconds === 'number') return day(new Date((v._seconds ?? v.seconds) * 1000));
    return '';
  };
  const ms = (d) => Date.parse(`${d}T00:00:00Z`);
  const daysBetween = (a, b) => (a && b ? Math.round((ms(b) - ms(a)) / 864e5) : 0);
  const addDays = (d, n) => new Date(ms(d) + n * 864e5).toISOString().slice(0, 10);
  const oldestOf = (dates) => dates.filter(Boolean).sort()[0] || '';

  /**
   * One job: count, the oldest date among them, how many days that is, and
   * whether it is overdue (late: overdueAfter days old or more; 0 = any
   * from before today).
   */
  function job(id, label, icon, page, list, dateOf, today, opts = {}) {
    const dates = list.map(dateOf);
    const oldest = oldestOf(dates);
    const age = oldest ? Math.max(0, daysBetween(oldest, today)) : 0;
    const late = opts.late ? list.filter(opts.late).length
      : oldest ? dates.filter((d) => d && daysBetween(d, today) > (opts.overdueAfter || 0)).length : 0;
    return { id, label, icon, page, count: list.length, oldest, days: age, late };
  }

  const openOrder = (o) => !o.appDeleted && ['pending', 'processing', 'dispatched'].includes(str(o.status));
  const dueOf = (o) => day(o.deliveryDate) || day(o.date) || day(o.createdAt);
  const lowItems = (inventory) => (inventory || []).filter((v) => !v.archived && !v.inactive && num(v.minStock) > 0 && num(v.qty) - num(v.reservedQty) <= num(v.minStock));

  /** The job lists of every department: { warehouse: [jobs], … }. Jobs with nothing waiting are left out. */
  function build(facts, today) {
    const f = facts || {};
    const orders = (f.orders || []).filter(openOrder);
    const po = f.hqOrders || [];
    const out = {};
    const add = (dept, j) => { if (j.count > 0) (out[dept] = out[dept] || []).push(j); };

    // ── Warehouse
    const toPick = orders.filter((o) => ['pending', 'processing'].includes(str(o.status)) && str(o.pickStatus) !== 'packed' && dueOf(o) && dueOf(o) <= today);
    add('warehouse', job('pick', 'Orders to pick', '🧺', 'picking', toPick, dueOf, today));
    const packed = orders.filter((o) => str(o.pickStatus) === 'packed' && str(o.status) !== 'dispatched');
    add('warehouse', job('packed', 'Packed, waiting dispatch', '📦', 'picking', packed, dueOf, today));
    const toReceive = po.filter((o) => ['ordered', 'partially_received'].includes(str(o.status)) && day(o.expectedDelivery) && day(o.expectedDelivery) <= today);
    add('warehouse', job('receive', 'Goods to receive (due today or late)', '📥', 'hqOrders', toReceive, (o) => day(o.expectedDelivery), today));
    const counting = (f.stockTakes || []).filter((s) => str(s.status) === 'counting');
    add('warehouse', job('counting', 'Stock counts in progress', '🔢', 'stockTake', counting, (s) => day(s.createdAt), today, { overdueAfter: 1 }));
    const toPost = (f.stockTakes || []).filter((s) => str(s.status) === 'submitted');
    add('warehouse', job('countsToPost', 'Stock counts to review and post', '📋', 'stockTake', toPost, (s) => day(s.submittedAt || s.createdAt), today, { overdueAfter: 1 }));
    const low = lowItems(f.inventory);
    add('warehouse', job('low', 'Items at or below their minimum', '⚠️', 'inventory', low, () => '', today, { late: (v) => num(v.qty) - num(v.reservedQty) <= 0 }));

    // ── Purchasing
    add('purchasing', job('reorder', 'Items to reorder', '🧮', 'reorder', low, () => '', today, { late: (v) => num(v.qty) - num(v.reservedQty) <= 0 }));
    add('purchasing', job('drafts', 'Purchase orders to place', '🛒', 'hqOrders', po.filter((o) => str(o.status) === 'draft'), (o) => day(o.createdAt), today, { overdueAfter: 2 }));
    add('purchasing', job('poWaiting', 'Purchase orders waiting for approval', '⏳', 'hqOrders', po.filter((o) => str(o.status) === 'pending_approval'), (o) => day(o.createdAt), today, { overdueAfter: 1 }));
    const late = po.filter((o) => ['ordered', 'partially_received'].includes(str(o.status)) && day(o.expectedDelivery) && day(o.expectedDelivery) < today);
    add('purchasing', job('lateSupplier', 'Late deliveries from suppliers', '🐢', 'hqOrders', late, (o) => day(o.expectedDelivery), today));

    // ── Finance
    add('finance', job('collections', 'Collections to accept', '💰', 'collections', f.collections || [], (c) => day(c.date) || day(c.createdAt), today, { overdueAfter: 1 }));
    const unpaid = (f.bills || []).filter((b) => ['unpaid', 'partial'].includes(str(b.status)) && num(b.balance) > 0.005 && !b.matchHold);
    const week = addDays(today, 7);
    add('finance', job('billsDue', 'Supplier bills due this week', '📑', 'purchaseBills', unpaid.filter((b) => day(b.dueDate) && day(b.dueDate) <= week), (b) => day(b.dueDate), today, { late: (b) => day(b.dueDate) < today }));
    add('finance', job('billsHeld', 'Bills held by the three-way match', '⚖️', 'purchaseBills', (f.bills || []).filter((b) => b.matchHold && str(b.status) !== 'void'), (b) => day(b.date), today, { overdueAfter: 3 }));
    if (f.lastClosedDay) {
      const yesterday = addDays(today, -1);
      const open = [];
      for (let d = addDays(f.lastClosedDay, 1); d <= yesterday && open.length < 31; d = addDays(d, 1)) open.push(d);
      add('finance', job('dayClose', 'Days to close', '🔒', 'dailyClose', open, (d) => d, today));
    }
    add('finance', job('handovers', 'Cash handovers to count', '💵', 'cashHandover', f.handovers || [], (h) => day(h.at) || day(h.createdAt), today));

    // ── Sales
    add('sales', job('newOrders', 'New orders to accept', '🧾', 'salesOrders', orders.filter((o) => str(o.status) === 'pending'), (o) => day(o.date) || day(o.createdAt), today, { overdueAfter: 1 }));
    add('sales', job('discounts', 'Discounts to review', '🏷️', 'discounts', orders.filter((o) => str(o.discountStatus) === 'pending'), (o) => day(o.date) || day(o.createdAt), today, { overdueAfter: 1 }));

    // ── Distribution
    const notOut = orders.filter((o) => str(o.status) !== 'dispatched');
    add('distribution', job('unscheduled', 'Orders without a delivery date', '🗓️', 'deliveryPlanner', notOut.filter((o) => !o.deliveryDate), (o) => day(o.date) || day(o.createdAt), today, { overdueAfter: 1 }));
    add('distribution', job('unassigned', 'Deliveries due with no delivery man', '🙋', 'deliveryPlanner', notOut.filter((o) => day(o.deliveryDate) && day(o.deliveryDate) <= today && !o.deliveryManId), (o) => day(o.deliveryDate), today));
    add('distribution', job('stillOut', 'Deliveries still out from earlier days', '🚚', 'deliveryReport', orders.filter((o) => str(o.status) === 'dispatched' && day(o.deliveryDate) && day(o.deliveryDate) < today), (o) => day(o.deliveryDate), today));

    // ── HR
    add('hr', job('leave', 'Leave to decide', '🌴', 'hrLeave', f.leave || [], (x) => day(x.createdAt) || day(x.from), today, { overdueAfter: 2 }));
    add('hr', job('claims', 'Claims and overtime to decide', '🧾', 'hrClaims', f.claims || [], (x) => day(x.createdAt) || day(x.date), today, { overdueAfter: 2 }));
    add('hr', job('advances', 'Staff advances to decide', '💵', 'staffAdvances', f.advances || [], (x) => day(x.createdAt), today, { overdueAfter: 2 }));
    // This month's payroll: from the 25th, until it is approved.
    const pr = f.payroll;
    if (Number(today.slice(8, 10)) >= 25 && !(pr && ['approved', 'paid'].includes(str(pr.status)))) {
      add('hr', job('payroll', pr ? 'This month\'s payroll to approve' : 'This month\'s payroll to run', '💼', 'hrPayroll', [{}], () => '', today, { late: () => Number(today.slice(8, 10)) >= 28 }));
    }

    // ── Customer problems from delivery feedback, in the department that fixes them
    const cases = (f.deliveryCases || []).filter((c) => str(c.status) === 'open');
    for (const dept of ['warehouse', 'distribution', 'finance', 'sales']) {
      add(dept, job('customerProblems', 'Customer problems to resolve', '🚚', 'deliveryCases', cases.filter((c) => str(c.dept) === dept), (c) => day(c.at), today,
        { late: (c) => !!day(c.dueAt) && day(c.dueAt) < today }));
    }

    // ── Approvals waiting at each role, in that role's department
    const byRole = {};
    for (const a of f.approvals || []) { const r = str(a.atRole); if (r && r !== 'super_admin') (byRole[r] = byRole[r] || []).push(a); }
    for (const [r, list] of Object.entries(byRole)) {
      const dept = departmentOf(r);
      if (!dept) continue;
      add(dept, job(`approvals_${r}`, `Waiting for approval: ${ROLE_NAMES[r] || r}`, '✅', 'approvals', list, (a) => day(a.firstAt || a.sentAt), today, { overdueAfter: 1 }));
    }
    return out;
  }

  /** The morning push for a department: '' when nothing waits. */
  function morningLine(jobs) {
    const list = (jobs || []).filter((j) => j.count > 0);
    if (!list.length) return '';
    return list.map((j) => `${j.count} ${j.label.charAt(0).toLowerCase()}${j.label.slice(1)}${j.late ? ` (${j.late} late)` : ''}`).join(' · ');
  }

  /** Totals for the Director's view: { dept: { count, late } }. */
  function totals(all) {
    const out = {};
    for (const [d, jobs] of Object.entries(all || {})) out[d] = { count: jobs.reduce((s, j) => s + j.count, 0), late: jobs.reduce((s, j) => s + j.late, 0) };
    return out;
  }

  const api = { DEPARTMENTS, departmentOf, build, morningLine, totals, day };
  root.MyJobs = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
