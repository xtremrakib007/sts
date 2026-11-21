// ═══════════════ SaaS: THE COMPANY'S PLAN ═══════════════
// What a company pays for, read from its own Firestore: config/subscription
// (written only by the platform: saas/plan.js; companies can read it, not
// change it). Used by the Sales App, the ERP (/vendor/plan.js) and the
// functions (functions/plan.js, an exact copy).
//
//   config/subscription = {
//     modules: ['sales', 'erp', 'hr', 'shop'],  what is included
//     userLimit: 30,                            active staff accounts allowed
//     status: 'active' | 'due' | 'suspended',
//     dueDate: '2026-12-01',                    payment due (status 'due')
//     graceDays: 7,                             after the due date, then suspended
//     message: '',                              optional note shown with the notice
//     payUrl: 'https://…'                       optional: admins get a "Pay now" button
//   }
//
// No document (Sairah Trading, company #1) means everything is included,
// no limit, never suspended.
(function (root) {
  'use strict';

  const MODULES = {
    sales: 'Sales App (orders, outlets, collection, deliveries, attendance)',
    erp: 'ERP portal (stock, invoices, purchasing, reports)',
    hr: 'HR & payroll (leave, claims, payslips)',
    shop: 'Online shop',
  };
  // Sales App pages and ERP pages that belong to a module (the rest are "sales" / "erp").
  const APP_PAGES = { myhr: 'hr' };
  const ERP_PAGES = { hrEmployees: 'hr', hrPayroll: 'hr', hrLeave: 'hr', hrClaims: 'hr', hrSettings: 'hr', hrCashPay: 'hr' };
  const STAFF_SKIP = new Set(['customer']);
  const INACTIVE = new Set(['inactive', 'disabled', 'deleted', 'left', 'over_limit']);

  /** The plan from config/subscription (missing → everything, unlimited). */
  function of(doc) {
    if (!doc || typeof doc !== 'object') return { modules: Object.keys(MODULES), userLimit: Infinity, status: 'active', unlimited: true };
    const limit = Number(doc.userLimit);
    return {
      modules: Array.isArray(doc.modules) && doc.modules.length ? [...new Set(['sales', ...doc.modules])] : Object.keys(MODULES),
      userLimit: Number.isFinite(limit) && limit > 0 ? limit : Infinity,
      status: ['active', 'due', 'suspended'].includes(doc.status) ? doc.status : 'active',
      dueDate: doc.dueDate || '',
      graceDays: Number.isFinite(Number(doc.graceDays)) ? Number(doc.graceDays) : 7,
      message: String(doc.message || ''),
      payUrl: /^https:\/\/[^\s"'<>]+$/.test(String(doc.payUrl || '')) ? String(doc.payUrl) : '',
    };
  }

  const has = (plan, module) => (plan || of(null)).modules.includes(module);
  const appPageAllowed = (plan, page) => !APP_PAGES[page] || has(plan, APP_PAGES[page]);
  const erpPageAllowed = (plan, page) => !ERP_PAGES[page] || has(plan, ERP_PAGES[page]);

  /** 'YYYY-MM-DD' + n days (calendar arithmetic only, no clock). */
  const addDays = (ymd, n) => {
    const [y, m, d] = String(ymd).split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    const p2 = (x) => String(x).padStart(2, '0');
    return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}`;
  };

  /**
   * Where the company stands today ('YYYY-MM-DD'):
   *   { state: 'active' | 'due' | 'suspended', lastDay }  (lastDay: the day before it locks)
   * A payment due date that has passed by more than the grace days locks the app
   * by itself, without anyone having to set 'suspended'.
   */
  function standing(plan, today) {
    const p = plan || of(null);
    if (p.status === 'suspended') return { state: 'suspended' };
    if (p.status === 'due' || p.dueDate) {
      if (!p.dueDate) return { state: p.status === 'due' ? 'due' : 'active' };
      const lastDay = addDays(p.dueDate, p.graceDays);
      if (today > lastDay) return { state: 'suspended', lastDay };
      if (p.status === 'due' || today >= p.dueDate) return { state: 'due', lastDay };
    }
    return { state: 'active' };
  }

  /** Active staff accounts (not customers, not inactive / left / over the limit). */
  function staffCount(users) {
    return (users || []).filter((u) => u && !STAFF_SKIP.has(u.role) && !u.portalUser && u.active !== false && !INACTIVE.has(u.status)).length;
  }
  /** Can n more staff accounts be added? { ok, used, limit, left } */
  function canAddStaff(plan, users, n = 1) {
    const p = plan || of(null);
    const used = staffCount(users);
    const left = p.userLimit === Infinity ? Infinity : Math.max(0, p.userLimit - used);
    return { ok: n <= left, used, limit: p.userLimit, left };
  }

  /** The notice to show, or null. Payment notices go to admins only until the app locks.
   *  payUrl (admins only, when the plan has one): where the "Pay now" button goes. */
  function notice(plan, today, isAdmin) {
    const s = standing(plan, today);
    const p = plan || of(null);
    const pay = isAdmin && p.payUrl ? { payUrl: p.payUrl } : {};
    if (s.state === 'suspended') {
      return { kind: 'suspended', title: 'This account is paused', text: (p.message ? p.message + ' ' : '') + (isAdmin ? (p.payUrl ? 'Payment is overdue. Pay your subscription to continue.' : 'Payment is overdue. Please pay your subscription to continue — contact your system provider.') : 'Please ask your company\'s admin to contact the system provider.'), ...pay };
    }
    if (s.state === 'due' && isAdmin) {
      return { kind: 'due', title: 'Subscription payment due', text: `Payment is due${p.dueDate ? ' on ' + p.dueDate : ''}. The app locks after ${s.lastDay || 'the grace period'} if it is not paid.${p.message ? ' ' + p.message : ''}`, ...pay };
    }
    return null;
  }

  const api = { MODULES, APP_PAGES, ERP_PAGES, of, has, appPageAllowed, erpPageAllowed, standing, staffCount, canAddStaff, notice };
  root.Plan = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
