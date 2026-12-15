// ═══════════════ WHO CAN USE A FEATURE (pure rules) ═══════════════
// The admin chooses who gets the temperature check and free samples /
// gifts: whole roles, plus named people added or left out
// (config/featureAccess, ERP → 🌡️ Cold Chain / 🎁 Free Goods → 👥 Who can use).
//   config/featureAccess = { coldChain: {roles: [...], users: [uid], blocked: [uid]}, freeGoods: {...} }
// Without a setting, the defaults below apply. firestore.rules checks the
// same thing (featureOk) when a temperature check or free goods are saved.
//
// Used by the Sales App, the ERP (vendor copy) and tests/feature-access.test.js.
(function (root) {
  'use strict';

  const FEATURES = {
    // The store / warehouse team checks the lorry before it leaves.
    coldChain: { label: '🌡️ Temperature check', roles: ['storeman', 'warehouse_manager'] },
    freeGoods: { label: '🎁 Free samples & gifts', roles: ['sales_rep', 'sub_admin', 'admin'] },
  };
  /** Roles the admin can tick (Sales App and ERP staff). */
  const ROLES = {
    storeman: 'Storeman', warehouse_manager: 'Warehouse Manager', dic: 'Distribution In-charge',
    driver: 'Driver', delivery_man: 'Delivery Man', sales_rep: 'Sales Rep', sub_admin: 'Regional Manager', admin: 'Admin',
  };
  const MAX_USERS = 200;

  const list = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x) : []);

  /** The setting for one feature, with the defaults filled in. */
  function settingsOf(cfg, feature) {
    const s = (cfg && cfg[feature]) || null;
    const def = FEATURES[feature] ? FEATURES[feature].roles : [];
    return {
      roles: s && Array.isArray(s.roles) ? list(s.roles).filter((r) => ROLES[r]) : [...def],
      users: s ? list(s.users) : [],
      blocked: s ? list(s.blocked) : [],
      custom: !!s,
    };
  }

  /** May this person use the feature? user: {uid, role}. */
  function can(cfg, feature, user) {
    if (!user || !user.uid || !FEATURES[feature]) return false;
    const s = settingsOf(cfg, feature);
    if (s.blocked.includes(user.uid)) return false;
    return s.users.includes(user.uid) || s.roles.includes(user.role);
  }

  /**
   * A clean setting to save: known roles, each person either added or left
   * out (not both), at most MAX_USERS.
   */
  function clean(s) {
    const roles = [...new Set(list(s && s.roles).filter((r) => ROLES[r]))];
    const blocked = [...new Set(list(s && s.blocked))].slice(0, MAX_USERS);
    const users = [...new Set(list(s && s.users))].filter((u) => !blocked.includes(u)).slice(0, MAX_USERS);
    return { roles, users, blocked };
  }

  /** For one person: 'role' (from their role), 'added', 'left_out' or 'no'. */
  function stateOf(cfg, feature, user) {
    const s = settingsOf(cfg, feature);
    if (s.blocked.includes(user.uid)) return 'left_out';
    if (s.users.includes(user.uid)) return 'added';
    return s.roles.includes(user.role) ? 'role' : 'no';
  }

  /** Short summary: "Storeman, Warehouse Manager + 2 people · 1 left out". */
  function describe(cfg, feature) {
    const s = settingsOf(cfg, feature);
    const parts = [s.roles.map((r) => ROLES[r]).join(', ') || 'No role'];
    if (s.users.length) parts[0] += ` + ${s.users.length} ${s.users.length === 1 ? 'person' : 'people'}`;
    if (s.blocked.length) parts.push(`${s.blocked.length} left out`);
    return parts.join(' · ');
  }

  const api = { FEATURES, ROLES, MAX_USERS, settingsOf, can, clean, stateOf, describe };
  root.FeatureAccess = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
