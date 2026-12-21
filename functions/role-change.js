// ═══════════════ CHANGING A STAFF MEMBER'S ROLE ═══════════════
// The owner, a Director, the HR Manager and admins change a person's role
// (ERP → 👥 Staff roles; Sales App → Users → 🔁 Role). They ask with a
// reason (stsb_role_changes/{id}); the server checks the request again with
// these rules, sets the role on the Sales App profile (users/{uid}) and the
// ERP profile (stsb_users/{uid}), signs the person out everywhere so the new
// role takes effect at their next sign-in, and keeps the request as the log.
//
// Who may give what:
//   owner (and the super admin)  every role, admin included
//   director, admin              every staff role except admin, super admin
//                                and director; never someone who holds one
//   hr_manager                   the same, and not HR Manager either
//   admin (zone)                 only people in their zone (or with none)
// Nobody changes their own role, and the owner account never changes.
// Field roles (Regional Manager, reps, delivery, DIC, cashier) need a zone.
//
// One file for the app (js/), the server (functions/role-change.js is an
// exact copy) and the ERP (vendor copy). Tested in tests/role-change.test.js.
(function (root) {
  'use strict';

  const str = (v) => String(v == null ? '' : v).trim();
  const ALL = ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'storeman', 'finance', 'head_of_accounts', 'accounts_assistant',
    'hr_manager', 'support', 'warehouse_manager', 'purchase_manager', 'head_of_sales', 'director', 'sub_admin', 'admin'];
  // Only the owner gives or takes these.
  const OWNER_ONLY = ['admin', 'super_admin', 'director'];
  // Roles that work in a zone.
  const ZONE_ROLES = ['sub_admin', 'sales_rep', 'delivery_man', 'driver', 'dic', 'cashier'];
  const CHANGERS = ['director', 'hr_manager', 'admin'];
  const MIN_REASON = 5;

  const isOwner = (p) => !!p && (p.isOwner === true || p.role === 'super_admin');
  const active = (p) => !!p && (p.status === undefined || p.status === '' || p.status === 'active');

  /** Whether this person may change roles at all. */
  const canChange = (p) => active(p) && (isOwner(p) || CHANGERS.includes(p.role));

  /** The roles this person may give. */
  function grantable(p) {
    if (!canChange(p)) return [];
    if (isOwner(p)) return ALL.slice();
    const off = p.role === 'hr_manager' ? OWNER_ONLY.concat(['hr_manager']) : OWNER_ONLY;
    return ALL.filter((r) => !off.includes(r));
  }

  /**
   * Why this change cannot be made ('' when it can).
   * @param {object} by the person asking {uid, role, isOwner, status, zoneId}
   * @param {object} target the person {uid, role, isOwner, zoneId} (Sales App and ERP profiles merged)
   * @param {string} role the new role
   * @param {object} [opts] {reason, zoneId}
   * @return {string}
   */
  function problem(by, target, role, opts = {}) {
    if (!canChange(by)) return 'Only the owner, a Director, the HR Manager or an admin can change roles.';
    if (!target || !target.uid) return 'No such staff member.';
    if (target.uid === by.uid) return 'You cannot change your own role.';
    if (isOwner(target)) return 'The owner account keeps its role.';
    if (!ALL.includes(role)) return 'Choose a role.';
    if (role === target.role) return 'They already have this role.';
    if (str(opts.reason).length < MIN_REASON) return `Give a reason (at least ${MIN_REASON} characters).`;
    if (!grantable(by).includes(role)) return `Only the owner can give the ${role.replace(/_/g, ' ')} role.`;
    if (!isOwner(by)) {
      if (OWNER_ONLY.includes(target.role)) return 'Only the owner can change an admin\'s or a Director\'s role.';
      if (by.role === 'hr_manager' && target.role === 'hr_manager') return 'Only the owner, a Director or an admin can change the HR Manager\'s role.';
      if (by.role === 'admin' && str(by.zoneId) && str(target.zoneId) && str(target.zoneId) !== str(by.zoneId)) return 'An admin changes roles only in their own zone.';
    }
    if (ZONE_ROLES.includes(role) && !str(target.zoneId) && !str(opts.zoneId)) return 'Choose the zone they work in.';
    return '';
  }

  /**
   * What the server writes to the person's profiles.
   * @return {{users: object, erp: object}}
   */
  function patch(by, target, role, opts, nowIso) {
    const zone = ZONE_ROLES.includes(role) && !str(target.zoneId) && str(opts.zoneId) ? { zoneId: str(opts.zoneId) } : {};
    const common = { role, updatedBy: by.uid, roleChangedAt: nowIso, roleChangedBy: by.uid, previousRole: str(target.role) };
    return { users: { ...common, ...zone }, erp: common };
  }

  const api = { ALL, OWNER_ONLY, ZONE_ROLES, CHANGERS, MIN_REASON, isOwner, canChange, grantable, problem, patch };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RoleChange = api;
})(typeof window !== 'undefined' ? window : globalThis);
