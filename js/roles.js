// ═══════════════ STAFF ROLES ═══════════════
// One list of the roles, their names and what each may open, shared by the
// Sales App, the ERP portal (/vendor/roles.js) and tests/roles.test.js.
// The stored role id never changes (sub_admin stays sub_admin in the
// database and rules); only the name shown is "Regional Manager".
//
//   admin          Admin / owner: everything
//   sub_admin      Regional Manager (RM): full access in their own zone
//   sales_rep      Sales Rep
//   delivery_man   Delivery Man: delivers orders, takes payment, POD photo
//   driver         Driver: drives the lorry on the trips they are given
//   dic            Distribution In-charge (DIC): plans deliveries and
//                  dispatch, assigns delivery men and drivers (ERP portal)
//   cashier        Cashier: accepts collections, marks invoices paid,
//                  pays cash salaries (ERP portal)
//   storeman       Storeman: warehouse picking and stock (ERP portal)
//   director       Director (MD / CEO): sees every report and the books,
//                  approves what the Approval Rules give them; changes
//                  nothing else (ERP portal, view only)
//   head_of_accounts  Head of Accounts: Finance, and approves finance
//                  entries within the Approval Rules
//   accounts_assistant  Accounts Assistant: enters bills, payments,
//                  expenses and journals, which wait for approval; cannot
//                  close a day
//   head_of_sales  Head of Sales: orders, sales reports, outlets' feedback
//                  and free goods; approves discounts (Approval Rules)
//   purchase_manager  Purchase Manager: suppliers, purchase orders, reorder
//                  suggestions and supplier prices; places purchase orders
//                  on their own up to a limit (Approval Rules), above it
//                  they wait for Finance
//
// Each role belongs to one department (DEPARTMENTS): its own pages and jobs.
//
// A person can also have a job title (users/{uid}.jobTitle, e.g. "CFO"):
// shown with their name; the role decides what they may do.
(function (root) {
  'use strict';
  const ROLES = {
    admin: { label: 'Admin', short: 'Admin', icon: '👑', color: 'var(--acc)' },
    sub_admin: { label: 'Regional Manager', short: 'RM', icon: '🛡️', color: 'var(--pur)' },
    sales_rep: { label: 'Sales Rep', short: 'Rep', icon: '💼', color: 'var(--blu)' },
    delivery_man: { label: 'Delivery Man', short: 'Delivery', icon: '🚚', color: 'var(--grn)' },
    driver: { label: 'Driver', short: 'Driver', icon: '🛻', color: 'var(--grn)' },
    dic: { label: 'Distribution In-charge', short: 'DIC', icon: '🗓️', color: 'var(--ylw)' },
    cashier: { label: 'Cashier', short: 'Cashier', icon: '💳', color: 'var(--ylw)' },
    storeman: { label: 'Storeman', short: 'Store', icon: '📦', color: 'var(--ylw)' },
    finance: { label: 'Finance', short: 'Finance', icon: '📊', color: 'var(--blu)' },
    hr_manager: { label: 'HR Manager', short: 'HR', icon: '🧑‍💼', color: 'var(--pur)' },
    support: { label: 'Support Agent', short: 'Support', icon: '🎧', color: 'var(--blu)' },
    warehouse_manager: { label: 'Warehouse Manager', short: 'WM', icon: '🏬', color: 'var(--ylw)' },
    super_admin: { label: 'Owner / Super Admin', short: 'Owner', icon: '👑', color: 'var(--acc)' },
    director: { label: 'Director (MD / CEO)', short: 'Director', icon: '🎩', color: 'var(--acc)' },
    head_of_accounts: { label: 'Head of Accounts', short: 'HoA', icon: '📒', color: 'var(--blu)' },
    accounts_assistant: { label: 'Accounts Assistant', short: 'AA', icon: '🧮', color: 'var(--blu)' },
    head_of_sales: { label: 'Head of Sales', short: 'HoS', icon: '📈', color: 'var(--pur)' },
    purchase_manager: { label: 'Purchase Manager', short: 'PM', icon: '🛍️', color: 'var(--ylw)' },
  };

  /** Roles a Regional Manager may give in their zone (an admin may give any). */
  const ZONE_STAFF = ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier'];
  /** Staff whose location the office follows (Live Locations). Admins / the owner are not. */
  const TRACKED = ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'sub_admin'];
  /** Roles that do their main work in the ERP portal, with their pages. */
  // Every department opens on ✅ My jobs (functions/my-jobs.js), its own list of what waits today.
  const PORTAL_MODES = {
    storeman: { mode: 'store', pages: ['myJobs', 'picking', 'coldChain', 'inventory', 'stockTake', 'storeRequests', 'stockLedger'], home: 'myJobs' },
    dic: { mode: 'dic', pages: ['myJobs', 'deliveryPlanner', 'urgentDeliveries', 'dispatch', 'deliveryReport', 'routeProfit', 'deliveryCases', 'picking', 'inventory', 'stockLedger', 'cashHandover'], home: 'myJobs' },
    cashier: { mode: 'cashier', pages: ['myJobs', 'approvals', 'collections', 'cashHandover', 'invoices', 'hrCashPay'], home: 'myJobs' },
    finance: { mode: 'finance', pages: ['myJobs', 'approvals', 'businessOverview', 'invoices', 'receivables', 'creditReview', 'creditApps', 'bankMatch', 'collections', 'deliveryCases', 'purchaseBills', 'hqOrders', 'paymentRun', 'supplierPrices', 'expenses', 'cashbook', 'dailyClose', 'taxReport', 'fixedAssets', 'statements', 'writeOffs', 'journal', 'finReports', 'budgets', 'routeProfit', 'cashForecast', 'monthClose', 'approvalRules', 'approvalHistory', 'approvalDelays', 'staffChat'], home: 'myJobs' },
    hr_manager: { mode: 'hr', pages: ['myJobs', 'approvals', 'hrEmployees', 'staffRoles', 'hrPayroll', 'hrLeave', 'hrClaims', 'hrCashPay', 'hrSettings', 'staffAdvances', 'leavers', 'staffChat'], home: 'myJobs' },
    support: { mode: 'support', pages: ['waInbox', 'shopChats', 'staffChat'], home: 'waInbox' },
    // Chain of command: each finance role has its own pages and powers.
    // Head of Accounts: Finance's pages; closes the month, sets budgets and
    // the cash plan, decides what Finance passes up.
    head_of_accounts: { mode: 'accounts', pages: ['myJobs', 'approvals', 'businessOverview', 'invoices', 'receivables', 'creditReview', 'creditApps', 'bankMatch', 'collections', 'deliveryCases', 'purchaseBills', 'hqOrders', 'paymentRun', 'supplierPrices', 'expenses', 'cashbook', 'dailyClose', 'taxReport', 'fixedAssets', 'statements', 'writeOffs', 'journal', 'finReports', 'budgets', 'routeProfit', 'cashForecast', 'monthClose', 'approvalRules', 'approvalHistory', 'approvalDelays', 'staffChat'], home: 'myJobs' },
    // Accounts Assistant: enters bills, expenses, payments, write-off
    // requests and journals, which all wait for Finance; no approving,
    // closing, bank import, budgets or payment runs.
    accounts_assistant: { mode: 'assistant', pages: ['myJobs', 'approvals', 'invoices', 'receivables', 'collections', 'deliveryCases', 'purchaseBills', 'hqOrders', 'supplierPrices', 'expenses', 'cashbook', 'statements', 'writeOffs', 'journal', 'staffChat'], home: 'myJobs' },
    director: { mode: 'director', pages: ['myJobs', 'directorDash', 'approvals', 'businessOverview', 'finReports', 'dailyClose', 'receivables', 'creditReview', 'creditApps', 'invoices', 'collections', 'purchaseBills', 'hqOrders', 'paymentRun', 'expenses', 'cashbook', 'taxReport', 'fixedAssets', 'statements', 'writeOffs', 'journal', 'budgets', 'cashForecast', 'monthClose', 'reports', 'salesOrders', 'discounts', 'stockApprovals', 'stockValue', 'inventory', 'stockLedger', 'approvalRules', 'approvalHistory', 'approvalDelays', 'accessReview', 'security', 'group', 'staffRoles', 'mustSell', 'quietOutlets', 'deliveryCases', 'urgentDeliveries', 'routeProfit', 'repTargets', 'leavers', 'clearance', 'priceChanges', 'shopOffers', 'staffChat'], home: 'myJobs' },
    head_of_sales: { mode: 'saleshead', pages: ['myJobs', 'approvals', 'discounts', 'salesOrders', 'reports', 'repTargets', 'salesmanOrdersReport', 'outletFeedback', 'deliveryCases', 'mustSell', 'quietOutlets', 'freeGoods', 'approvalRules', 'clearance', 'priceChanges', 'shopOffers', 'staffChat'], home: 'myJobs' },
    // Purchasing: suppliers, purchase orders, what to reorder and what suppliers charge.
    purchase_manager: { mode: 'purchasing', pages: ['myJobs', 'approvals', 'suppliers', 'hqOrders', 'reorder', 'supplierPrices', 'inventory', 'stockLedger', 'stockValue', 'staffChat'], home: 'myJobs' },
    warehouse_manager: { mode: 'warehouse', pages: ['myJobs', 'approvals', 'inventory', 'stockTake', 'picking', 'deliveryCases', 'storeRequests', 'stockApprovals', 'stockLedger', 'hqOrders', 'reorder', 'supplierPrices', 'stockValue', 'clearance', 'staffChat'], home: 'myJobs' },
  };
  /** Sales App home tiles each new role sees (existing roles keep theirs). My HR is not one: it is hidden from staff. */
  const APP_PAGES = {
    driver: ['attendance', 'mytrips', 'advances'],
    dic: ['attendance', 'deliveries', 'outlets', 'advances', 'catalogue'],
    cashier: ['attendance', 'collection', 'advances'],
    finance: ['attendance', 'advances'],
    hr_manager: ['attendance', 'advances'],
    support: ['attendance', 'advances'],
    warehouse_manager: ['attendance', 'advances', 'catalogue'],
    director: ['attendance', 'advances'],
    head_of_accounts: ['attendance', 'advances'],
    accounts_assistant: ['attendance', 'advances'],
    head_of_sales: ['attendance', 'advances', 'catalogue'],
    purchase_manager: ['attendance', 'advances', 'catalogue'],
  };

  /** Departments and their roles, head first. Each department has its own pages (PORTAL_MODES). */
  const DEPARTMENTS = {
    Management: ['super_admin', 'admin', 'director'],
    Sales: ['head_of_sales', 'sub_admin', 'sales_rep'],
    Distribution: ['dic', 'delivery_man', 'driver'],
    Warehouse: ['warehouse_manager', 'storeman'],
    Purchasing: ['purchase_manager'],
    Finance: ['head_of_accounts', 'finance', 'accounts_assistant', 'cashier'],
    HR: ['hr_manager'],
    'Customer support': ['support'],
  };
  /** The department a role belongs to ('' when none). */
  const department = (role) => (Object.entries(DEPARTMENTS).find(([, rs]) => rs.includes(role)) || [''])[0];

  const label = (role, opts = {}) => {
    if (role === 'admin' && opts.owner) return 'Owner / Super Admin';
    const r = ROLES[role];
    if (!r) return String(role || '').replace(/_/g, ' ');
    return opts.withShort && r.short !== r.label && /^[A-Z]+$/.test(r.short) ? `${r.label} (${r.short})` : r.label;
  };
  const icon = (role) => (ROLES[role] || {}).icon || '👤';
  const color = (role) => (ROLES[role] || {}).color || 'var(--tx2)';

  /** Roles this person may create or give: admin any staff role, RM their zone's staff roles. */
  function assignable(creatorRole, isOwner) {
    if (isOwner || creatorRole === 'admin' || creatorRole === 'super_admin') return ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'storeman', 'finance', 'head_of_accounts', 'accounts_assistant', 'hr_manager', 'support', 'warehouse_manager', 'purchase_manager', 'head_of_sales', 'director', 'sub_admin', 'admin'];
    if (creatorRole === 'sub_admin') return ZONE_STAFF.slice();
    return [];
  }

  /** Roles only the owner may give: ERP-wide access to stock, money or the books. */
  const OWNER_ONLY = ['storeman', 'finance', 'head_of_accounts', 'accounts_assistant', 'hr_manager', 'support', 'warehouse_manager', 'purchase_manager', 'head_of_sales', 'director', 'super_admin'];

  /** "Name · Job title" when there is a job title. */
  const nameWithTitle = (u) => [u && u.name, u && String(u.jobTitle || '').trim()].filter(Boolean).join(' · ');

  /** <option> list for a role picker, grouped by department when there is more than one. */
  const option = (r, selected) => `<option value="${r}"${r === selected ? ' selected' : ''}>${label(r, { withShort: true })}</option>`;
  const options = (roles, selected) => {
    const groups = [...new Set(roles.map(department))];
    if (groups.length < 2) return roles.map((r) => option(r, selected)).join('');
    return groups.map((g) => `<optgroup label="${g || 'Other'}">${roles.filter((r) => department(r) === g).map((r) => option(r, selected)).join('')}</optgroup>`).join('');
  };

  const api = { ROLES, ZONE_STAFF, TRACKED, PORTAL_MODES, APP_PAGES, OWNER_ONLY, DEPARTMENTS, department, label, icon, color, assignable, options, nameWithTitle };
  root.StaffRoles = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
