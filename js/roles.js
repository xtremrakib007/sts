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
  };

  /** Roles a Regional Manager may give in their zone (an admin may give any). */
  const ZONE_STAFF = ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier'];
  /** Staff whose location the office follows (Live Locations). Admins / the owner are not. */
  const TRACKED = ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'sub_admin'];
  /** Roles that do their main work in the ERP portal, with their pages. */
  const PORTAL_MODES = {
    storeman: { mode: 'store', pages: ['picking', 'coldChain', 'inventory', 'stockTake', 'storeRequests', 'stockLedger'], home: 'picking' },
    dic: { mode: 'dic', pages: ['deliveryPlanner', 'dispatch', 'deliveryReport', 'picking', 'inventory', 'stockLedger'], home: 'deliveryPlanner' },
    cashier: { mode: 'cashier', pages: ['approvals', 'collections', 'cashHandover', 'invoices', 'hrCashPay'], home: 'collections' },
    finance: { mode: 'finance', pages: ['approvals', 'businessOverview', 'invoices', 'receivables', 'collections', 'purchaseBills', 'supplierPrices', 'expenses', 'cashbook', 'dailyClose', 'taxReport', 'fixedAssets', 'writeOffs', 'journal', 'finReports', 'staffChat'], home: 'receivables' },
    hr_manager: { mode: 'hr', pages: ['approvals', 'hrEmployees', 'hrPayroll', 'hrLeave', 'hrClaims', 'hrCashPay', 'hrSettings', 'staffAdvances', 'staffChat'], home: 'hrEmployees' },
    support: { mode: 'support', pages: ['waInbox', 'shopChats', 'staffChat'], home: 'waInbox' },
    warehouse_manager: { mode: 'warehouse', pages: ['approvals', 'inventory', 'stockTake', 'picking', 'storeRequests', 'stockApprovals', 'stockLedger', 'hqOrders', 'supplierPrices', 'stockValue', 'staffChat'], home: 'inventory' },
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
  };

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
    if (isOwner || creatorRole === 'admin' || creatorRole === 'super_admin') return ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'storeman', 'finance', 'hr_manager', 'support', 'warehouse_manager', 'sub_admin', 'admin'];
    if (creatorRole === 'sub_admin') return ZONE_STAFF.slice();
    return [];
  }

  /** <option> list for a role picker. */
  const options = (roles, selected) => roles.map((r) => `<option value="${r}"${r === selected ? ' selected' : ''}>${label(r, { withShort: true })}</option>`).join('');

  const api = { ROLES, ZONE_STAFF, TRACKED, PORTAL_MODES, APP_PAGES, label, icon, color, assignable, options };
  root.StaffRoles = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
