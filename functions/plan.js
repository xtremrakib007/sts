// ═══════════════ SaaS: THE COMPANY'S PLAN ═══════════════
// What a company pays for, read from its own Firestore: config/subscription
// (written only by the platform: saas/plan.js; companies can read it, not
// change it). Used by the Sales App, the ERP (/vendor/plan.js) and the
// functions (functions/plan.js, an exact copy).
//
//   config/subscription = {
//     modules: ['sales', 'erp', 'hr', 'shop', 'pos', 'whatsapp'],  what is included
//                                               (any mix: a company may buy one product or all five)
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
    erp: 'ERP portal (stock, invoices, purchasing, accounts, reports)',
    hr: 'HR & payroll (leave, claims, payslips)',
    shop: 'Online shop (website)',
    pos: 'RsPOS tills for the shop counter',
    whatsapp: 'WhatsApp automation (order updates, reminders, campaigns, inbox)',
  };
  // The five products a company buys (any one, any mix, or all) and the modules each switches on.
  const PRODUCTS = {
    sales: { name: 'Sales App', icon: '📱', modules: ['sales'] },
    erp: { name: 'ERP', icon: '🏢', modules: ['erp', 'hr'] },
    shop: { name: 'Website', icon: '🛒', modules: ['shop'] },
    pos: { name: 'POS', icon: '🧾', modules: ['pos'] },
    whatsapp: { name: 'WhatsApp automation', icon: '💬', modules: ['whatsapp'] },
  };
  /** The modules of a list of products (unknown ones are ignored). */
  const modulesOf = (products) => [...new Set((products || []).flatMap((p) => (PRODUCTS[p] ? PRODUCTS[p].modules : [])))];
  /** The products a list of modules adds up to (ERP counts with or without HR). */
  const productsOf = (modules) => Object.keys(PRODUCTS).filter((p) => (modules || []).includes(PRODUCTS[p].modules[0]));

  // Sales App pages and ERP pages that belong to a module (the rest are "sales" / "erp").
  const APP_PAGES = { myhr: 'hr', shopChats: 'shop' };
  const ERP_PAGES = { hrEmployees: 'hr', hrPayroll: 'hr', hrLeave: 'hr', hrClaims: 'hr', hrSettings: 'hr', hrCashPay: 'hr', shopChats: 'shop', waInbox: 'whatsapp', waCampaigns: 'whatsapp' };
  // Without the Sales App, its admin pages stay (staff accounts, products, zones, logs),
  // so a company that bought only the ERP, the website, POS or WhatsApp can still run its team.
  const APP_CORE = new Set(['users', 'products', 'catalogue', 'zones', 'staffChat', 'auditLog', 'dataExport', 'errorLog', 'myhr', 'shopChats']);
  // Without the ERP, its back office stays for the website, POS and WhatsApp:
  // products, stock, orders, settings and the security pages.
  const ERP_CORE = new Set(['dashboard', 'products', 'inventory', 'salesOrders', 'settings', 'auditTrail', 'accessReview', 'security', 'group', 'syncMonitor', 'staffChat', 'shopChats', 'waInbox', 'waCampaigns']);
  const BACK_OFFICE = ['erp', 'shop', 'pos', 'whatsapp'];
  const STAFF_SKIP = new Set(['customer']);
  const INACTIVE = new Set(['inactive', 'disabled', 'deleted', 'left', 'over_limit']);

  /** The plan from config/subscription (missing → everything, unlimited). */
  function of(doc) {
    if (!doc || typeof doc !== 'object') return { modules: Object.keys(MODULES), userLimit: Infinity, status: 'active', unlimited: true };
    const limit = Number(doc.userLimit);
    return {
      modules: Array.isArray(doc.modules) && doc.modules.some((m) => MODULES[m]) ? [...new Set(doc.modules.filter((m) => MODULES[m]))] : Object.keys(MODULES),
      userLimit: Number.isFinite(limit) && limit > 0 ? limit : Infinity,
      status: ['active', 'due', 'suspended'].includes(doc.status) ? doc.status : 'active',
      dueDate: doc.dueDate || '',
      graceDays: Number.isFinite(Number(doc.graceDays)) ? Number(doc.graceDays) : 7,
      message: String(doc.message || ''),
      payUrl: /^https:\/\/[^\s"'<>]+$/.test(String(doc.payUrl || '')) ? String(doc.payUrl) : '',
    };
  }

  const has = (plan, module) => (plan || of(null)).modules.includes(module);
  const appPageAllowed = (plan, page) => (APP_PAGES[page] ? has(plan, APP_PAGES[page]) : has(plan, 'sales') || APP_CORE.has(page));
  const erpPageAllowed = (plan, page) => (ERP_PAGES[page] ? has(plan, ERP_PAGES[page]) : has(plan, 'erp') || ERP_CORE.has(page));
  /** Can the ERP portal open at all? With the ERP, or as the back office of the website, POS or WhatsApp. */
  const erpOpens = (plan) => BACK_OFFICE.some((m) => has(plan, m));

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
  const SOON_DAYS = 7;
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
    // A week before the due date (the end of a free trial, or the next payment): admins only.
    if (s.state === 'active' && isAdmin && p.dueDate && today < p.dueDate) {
      const days = Math.round((Date.parse(p.dueDate + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 864e5);
      if (days <= SOON_DAYS) {
        return { kind: 'soon', days, title: days === 1 ? 'Your plan renews tomorrow' : `Your plan renews in ${days} days`,
          text: `Payment is due on ${p.dueDate}. Pay before then to keep the app running without a break.${p.message ? ' ' + p.message : ''}`, ...pay };
      }
    }
    return null;
  }

  const api = { MODULES, PRODUCTS, modulesOf, productsOf, APP_PAGES, ERP_PAGES, APP_CORE, ERP_CORE, of, has, appPageAllowed, erpPageAllowed, erpOpens, standing, staffCount, canAddStaff, notice };
  root.Plan = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
