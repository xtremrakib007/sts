// ═══════════════════════════════════════════════════════════════
// Who has access (ERP → Who has access): every staff member with their
// role, job title, the ERP pages they can open, what they can approve and up
// to what amount, their last sign-in and whether they use two-step sign-in.
// Accounts not used for 30 days or more are flagged, so the owner can switch
// them off from the same page.
//
// The server builds the list (functions/index.js accessReview*: staff
// profiles, sign-in times from Firebase Auth, two-step enrolment from
// otpSecrets, which no app can read) into stsb_access_review/latest. Changes
// to someone's role or access are in audit_trail (kind user / erp_user).
// Pure helpers, shared by the server and the ERP page (/vendor/access-review.js)
// — tests/access-review.test.js.
// ═══════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  const INACTIVE_DAYS = 30;
  const DAY_MS = 86400000;
  /** Roles that open every ERP page (firestore.rules still limit what a sub-admin may change). */
  const FULL_ERP = ['admin', 'super_admin', 'sub_admin', 'erp_user'];
  /** Roles that need two-step sign-in when the company turns it on (functions/otp.js OTP_ROLES). */
  const TWO_STEP_ROLES = ['admin', 'super_admin'];
  /** status values that mean the account is switched off. */
  const OFF = ['disabled', 'inactive', 'deleted', 'left', 'over_limit'];

  const isOff = (p) => !!p && (p.active === false || OFF.includes(String(p.status || '')));
  const isOwner = (p) => !!p && (p.role === 'super_admin' || (p.role === 'admin' && p.isOwner === true));

  /** A date (ISO string, millis, Date or Firestore Timestamp) as millis, or 0. */
  function ms(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (v instanceof Date) return v.getTime();
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v === 'object' && typeof v.seconds === 'number') return v.seconds * 1000;
    const t = Date.parse(String(v));
    return Number.isFinite(t) ? t : 0;
  }

  /** The last time we know the person used an app: their last sign-in or their last activity. */
  function lastActive(p) {
    const t = Math.max(ms(p && p.lastSignIn), ms(p && p.lastSeen));
    return t ? new Date(t).toISOString() : '';
  }

  /** Whole days since a date (0 when none). */
  function daysSince(v, now) {
    const t = ms(v);
    return t ? Math.max(0, Math.floor((ms(now) - t) / DAY_MS)) : 0;
  }

  /**
   * Is this account unused long enough to switch off? Switched-off accounts
   * and owners never are. Someone who has never signed in counts from the
   * day the account was made.
   */
  function inactive(p, now, days = INACTIVE_DAYS) {
    if (!p || isOff(p) || isOwner(p)) return false;
    const last = lastActive(p);
    if (last) return daysSince(last, now) >= days;
    const made = ms(p.createdAt);
    return !!made && daysSince(made, now) >= days;
  }

  /**
   * The ERP pages a role opens: 'all', or a list of page ids. modes is the
   * portal's { limited: role → mode, pages: mode → [page ids] } (LIMITED_MODES
   * and MODE_PAGES in public/portal/index.html). Sales App roles open none.
   */
  function pagesFor(role, modes) {
    const r = String(role || '');
    if (FULL_ERP.includes(r)) return 'all';
    const m = modes && modes.limited && modes.limited[r];
    const list = m && modes.pages && modes.pages[m];
    return Array.isArray(list) ? list.slice() : [];
  }

  /** "RM 1,000.00"-style money for the limits (money(n) from the caller). */
  const plain = (n) => Number(n).toFixed(2);

  /**
   * What a person may approve, per kind of item, and up to what amount.
   * matrix is functions/approval-matrix.js; cfg the stored Approval Rules.
   * Each entry: { kind, label, icon, over, upTo } where over/upTo bound the
   * amounts (upTo -1: no top limit). Merged when the levels touch.
   */
  function approvalLimits(cfg, person, matrix) {
    if (!matrix || !person || isOff(person)) return [];
    const role = matrix.roleOf(person);
    const out = [];
    for (const kind of Object.keys(matrix.KINDS)) {
      const k = matrix.KINDS[kind];
      if (isOwner(person)) { out.push({ kind, label: k.label, icon: k.icon, over: 0, upTo: -1 }); continue; }
      if (!role) continue;
      const l = matrix.levels(cfg, kind);
      const fallback = matrix.isFinanceKind(kind) ? matrix.FINANCE_APPROVERS : k.defaults;
      const eff = (roles) => (roles.length ? roles : fallback);
      const bands = [];
      let floor = 0;
      if (l.upTo1 >= 0) { bands.push({ over: 0, upTo: l.upTo1, roles: eff(l.roles1) }); floor = l.upTo1; }
      if (l.upTo2 >= 0 && l.upTo2 > floor) { bands.push({ over: floor, upTo: l.upTo2, roles: eff(l.roles2) }); floor = l.upTo2; }
      bands.push({ over: floor, upTo: -1, roles: eff(l.roles3) });
      const mine = bands.filter((b) => b.roles.includes(role));
      if (!mine.length) continue;
      const merged = [];
      for (const b of mine) {
        const last = merged[merged.length - 1];
        if (last && last.upTo === b.over) last.upTo = b.upTo;
        else merged.push({ over: b.over, upTo: b.upTo });
      }
      for (const m of merged) out.push({ kind, label: k.label, icon: k.icon, over: m.over, upTo: m.upTo });
    }
    return out;
  }

  /** "Any amount", "Up to RM 5,000.00", "Over RM 5,000.00", "RM 1,000.00 – RM 5,000.00". */
  function limitText(l, money = plain) {
    if (l.upTo < 0) return l.over > 0 ? `Over ${money(l.over)}` : 'Any amount';
    return l.over > 0 ? `${money(l.over)} – ${money(l.upTo)}` : `Up to ${money(l.upTo)}`;
  }

  /**
   * Two-step sign-in for one person: 'on' (an authenticator is set up),
   * 'off' (their role needs it, none set up), or 'n/a'.
   */
  function twoStep(p) {
    if (p && p.twoStep) return 'on';
    const roles = [p && p.role, p && p.appRole].map((r) => String(r || ''));
    return roles.some((r) => TWO_STEP_ROLES.includes(r)) ? 'off' : 'n/a';
  }

  /**
   * One person as the server stores them in stsb_access_review/latest. app:
   * users/{uid}, erp: stsb_users/{uid} (wins, as at ERP sign-in), auth:
   * { lastSignIn, created, disabled } from Firebase Auth, otp: true when an
   * authenticator is set up.
   */
  function person(uid, app, erp, auth, otp) {
    const a = app || {}, e = erp || {}, au = auth || {};
    const p = erp ? e : a;
    const s = (v, n = 80) => String(v || '').slice(0, n);
    const out = {
      uid,
      name: s(p.name || a.name || p.email || a.email || uid),
      email: s(p.email || a.email, 120),
      role: s(p.role || a.role, 40),
      jobTitle: s(p.jobTitle || a.jobTitle, 60),
      status: s(p.status || a.status || 'active', 20),
      isOwner: p.isOwner === true || a.isOwner === true,
      zoneName: s(a.zoneName || p.zoneName, 60),
      lastSignIn: au.lastSignIn ? new Date(ms(au.lastSignIn)).toISOString() : '',
      lastSeen: ms(a.lastSeen || p.lastSeen) ? new Date(ms(a.lastSeen || p.lastSeen)).toISOString() : '',
      createdAt: ms(a.createdAt || p.createdAt || au.created) ? new Date(ms(a.createdAt || p.createdAt || au.created)).toISOString() : '',
      signInBlocked: au.disabled === true,
      twoStep: otp === true,
    };
    // Different roles in the Sales App and the ERP: show both.
    if (erp && app && a.role && a.role !== e.role) out.appRole = s(a.role, 40);
    if (p.active === false) out.active = false;
    return out;
  }

  /** Every staff member from users and stsb_users (by uid). */
  function build(appUsers, erpUsers, auths, otps) {
    const A = appUsers || {}, E = erpUsers || {}, AU = auths || {}, O = otps || {};
    const ids = [...new Set([...Object.keys(A), ...Object.keys(E)])];
    return ids.map((id) => person(id, A[id] || null, E[id] || null, AU[id] || null, O[id] === true))
      .sort((x, y) => x.name.localeCompare(y.name));
  }

  /** The counts at the top of the page. */
  function summary(staff, now) {
    const list = staff || [];
    const on = list.filter((p) => !isOff(p));
    return {
      total: list.length,
      active: on.length,
      off: list.length - on.length,
      inactive: on.filter((p) => inactive(p, now)).length,
      twoStepMissing: on.filter((p) => twoStep(p) === 'off').length,
      owners: on.filter(isOwner).length,
    };
  }

  /** Who may switch an account off from this page: never an owner, never yourself. */
  function switchProblem(target, me) {
    if (!target) return 'Pick someone.';
    if (isOwner(target)) return 'The owner account cannot be switched off.';
    if (me && target.uid === me.uid) return 'You cannot switch off your own account.';
    return '';
  }

  /** A change to someone's access as one line ("role: sales_rep → finance"). */
  function changeText(entry, label = (r) => r) {
    const c = (entry && entry.changes) || {};
    const show = (k, v) => (v === null || v === undefined || v === '' ? '—' : k === 'role' ? label(v) : String(v));
    const parts = Object.keys(c).filter((k) => ['role', 'status', 'isOwner', 'zoneId', 'zoneName', 'jobTitle', 'permissions', 'email', 'name'].includes(k))
      .map((k) => `${k === 'isOwner' ? 'owner' : k === 'jobTitle' ? 'job title' : k === 'zoneId' ? 'zone' : k}: ${show(k, c[k].from)} → ${show(k, c[k].to)}`);
    if (entry && entry.action === 'create') return 'Account made';
    if (entry && entry.action === 'delete') return 'Account removed';
    return parts.join(' · ') || String((entry && entry.action) || 'update');
  }

  const api = { INACTIVE_DAYS, FULL_ERP, TWO_STEP_ROLES, OFF, isOff, isOwner, ms, lastActive, daysSince, inactive, pagesFor,
    approvalLimits, limitText, twoStep, person, build, summary, switchProblem, changeText };
  root.AccessReview = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
