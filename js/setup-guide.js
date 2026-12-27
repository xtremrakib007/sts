// ═══════════════ GETTING STARTED: A NEW COMPANY'S SETUP LIST ═══════════════
// The owner of a new company sees "Getting started" on the Sales App's
// dashboard: the steps from an empty app to the first invoice, each ticked
// by itself as the data appears (products added, shops imported, an order
// taken …), with a button that goes where the step is done.
// Some steps can be skipped (opening balances, warehouse stock); a few are
// ticked by hand (the staff's phones). The list hides when everything is
// done, or when the owner closes it; Settings → Getting started opens it again.
//
// Saved in config/setup: { skipped: {key: true}, done: {key: true}, hidden, finishedAt }.
// Pure logic here (tests/setup-guide.test.js); the card is js/setup-guide-ui.js.
(function (root) {
  'use strict';

  /**
   * The steps, in order. check(facts) → true when done by the data.
   * optional: may be skipped. manual: ticked by hand ("Mark done").
   * needs: a module of the plan (js/plan.js) the step belongs to.
   */
  const STEPS = [
    { key: 'company', icon: '🏢', title: 'Company details', hint: 'Name, address, phone and bank account, printed on every invoice.',
      action: 'Open company settings', check: (f) => !!(f.company && f.company.name && (f.company.addr1 || f.company.address) && f.company.phone) },
    { key: 'zone', icon: '🗺️', title: 'Your first zone', hint: 'A branch or area. Staff, routes and shops belong to a zone.',
      action: 'Add a zone', check: (f) => f.zones > 0 },
    { key: 'products', icon: '📦', title: 'Products and prices', hint: 'Add them one by one, or import your price list from Excel in the ERP.',
      action: 'Add products', check: (f) => f.products > 0 },
    { key: 'routes', icon: '🛣️', title: 'Routes', hint: 'The areas your reps visit, and on which days.',
      action: 'Create routes', check: (f) => f.routes > 0 },
    { key: 'staff', icon: '👥', title: 'Staff accounts', hint: 'Sales reps, drivers and the office. Import them from a sheet if you have many.',
      action: 'Add staff', check: (f) => f.staff > 0 },
    { key: 'outlets', icon: '🏪', title: 'Your shops (customers)', hint: 'Import them all from an Excel sheet: name, route, phone, address, credit terms.',
      action: 'Import shops', check: (f) => f.outlets > 0 },
    { key: 'opening', icon: '🧾', title: 'What shops owe today', hint: 'Opening balances from your old system, so statements and reminders are right from day one.',
      action: 'Import with balances', optional: true, check: (f) => f.openingBalances > 0 },
    { key: 'stock', icon: '🏬', title: 'Warehouse stock', hint: 'Count what is on the shelves and enter it in the ERP as opening stock.',
      action: 'Open ERP stock', optional: true, needs: 'erp', check: (f) => f.stockItems > 0 },
    { key: 'order', icon: '🛒', title: 'Your first order', hint: 'Take a test order for one of your shops, as a rep would.',
      action: 'New order', check: (f) => f.orders > 0 },
    { key: 'invoice', icon: '🖨️', title: 'Deliver and print the invoice', hint: 'Mark the order delivered and print or WhatsApp its invoice: check your details look right.',
      action: 'Open orders', check: (f) => f.delivered > 0 },
    { key: 'phones', icon: '📱', title: "Staff's phones", hint: 'Send your staff the app link. Each signs in with the email you gave them.',
      action: 'Share the app link', manual: true, check: () => false },
  ];

  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  /** The steps for this company's plan (modules), each with done / skipped. */
  function steps(facts = {}, state = {}, { modules } = {}) {
    const has = (m) => !modules || modules.includes(m);
    const f = {
      ...facts,
      zones: n(facts.zones), products: n(facts.products), routes: n(facts.routes), staff: n(facts.staff),
      outlets: n(facts.outlets), openingBalances: n(facts.openingBalances), stockItems: n(facts.stockItems),
      orders: n(facts.orders), delivered: n(facts.delivered),
    };
    const skipped = (state && state.skipped) || {};
    const ticked = (state && state.done) || {};
    return STEPS.filter((s) => !s.needs || has(s.needs)).map((s) => {
      const auto = !!s.check(f);
      const done = auto || !!ticked[s.key];
      return {
        key: s.key, icon: s.icon, title: s.title, hint: s.hint, action: s.action,
        optional: !!s.optional, manual: !!s.manual,
        done, auto, skipped: !done && !!(s.optional && skipped[s.key]),
      };
    });
  }

  /** How far along: { done, total, pct, next } (skipped steps count as finished). */
  function progress(list) {
    const total = list.length;
    const done = list.filter((s) => s.done || s.skipped).length;
    const next = list.find((s) => !s.done && !s.skipped) || null;
    return { done, total, pct: total ? Math.round((done / total) * 100) : 100, next: next ? next.key : '' };
  }

  /**
   * Show the card? Only to the owner, until every step is done or skipped,
   * and not after "Hide" (Settings → Getting started brings it back).
   */
  function visible(list, state = {}, { isOwner } = {}) {
    if (!isOwner) return false;
    if (state && state.hidden) return false;
    return progress(list).next !== '';
  }

  /** The new config/setup after a tap: skip / unskip / done / undone / hide / show. */
  function apply(state, what, key, nowIso) {
    const s = { skipped: { ...((state && state.skipped) || {}) }, done: { ...((state && state.done) || {}) }, hidden: !!(state && state.hidden) };
    if (state && state.finishedAt) s.finishedAt = state.finishedAt;
    const step = STEPS.find((x) => x.key === key);
    if (what === 'skip' && step && step.optional) s.skipped[key] = true;
    if (what === 'unskip') delete s.skipped[key];
    if (what === 'done' && step && (step.manual || step.optional)) s.done[key] = true;
    if (what === 'undone') delete s.done[key];
    if (what === 'hide') s.hidden = true;
    if (what === 'show') s.hidden = false;
    s.updatedAt = nowIso || new Date().toISOString();
    return s;
  }

  /** The message staff get with the app link (WhatsApp). */
  function inviteText(company, url) {
    const who = String(company || '').trim() || 'our company';
    return `Hi! ${who} now uses this app for orders, deliveries and payments.\n\n` +
      `1. Open ${url} on your phone\n2. Sign in with the email I gave you (check your email for the password link)\n` +
      `3. Tap "Add to Home screen" so it opens like an app.\n\nAsk me if you get stuck.`;
  }

  // ❓ Help (Sales App sidebar, ERP): the page you are on → its topic in the help
  // centre (rssmart.org/help/, rssmart-site/src/help.html). The ERP has the same list.
  const HELP_TOPICS = {
    dashboard: 'start', zones: 'start', routes: 'start', users: 'staff', products: 'products', catalogue: 'products',
    outlets: 'products', orders: 'invoice', deliveries: 'invoice', delivery: 'invoice', collection: 'invoice',
    attendance: 'day', myDay: 'day', reports: 'day',
    // ERP pages
    settings: 'whatsapp', invoices: 'printer', inventory: 'products', directorDash: 'day',
  };
  /** The help centre's address for a page, in English or Bahasa Melayu. */
  function helpUrl(page, lang) {
    const topic = HELP_TOPICS[page] || '';
    return `https://rssmart.org/${lang === 'ms' ? 'ms/' : ''}help/${topic ? '#' + topic : ''}`;
  }

  const api = { STEPS, steps, progress, visible, apply, inviteText, HELP_TOPICS, helpUrl };
  root.SetupGuide = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
