// ═══════════════ SaaS owner console: the logic (tests/saas-console.test.js) ═══════════════
// Turns the company profiles (saas/tenants/*.json, read through the GitHub
// API) and the daily status (status.json on the saas-status branch) into the
// rows the console shows, and builds the workflow runs its buttons start.
(function (root) {
  'use strict';

  const WORKFLOWS = {
    plan: 'saas-set-plan.yml',
    deploy: 'saas-deploy.yml',
    apk: 'saas-apk.yml',
    create: 'saas-new-company.yml',
    status: 'saas-status.yml',
    pos: 'saas-pos-plan.yml',
    // Sairah (company #1): its own workflows, with its own keys
    sairahSite: 'deploy.yaml',
    sairahBackend: 'firebase-backend-deploy.yml',
    sairahApk: 'android-apk.yml',
  };
  // Any mix: a company may have bought one product or all five (js/plan.js PRODUCTS).
  const MODULES = ['sales', 'erp', 'hr', 'shop', 'pos', 'whatsapp'];
  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  // What "SaaS: new company" takes as a package: products (saas/prices.json) or an older plan id.
  const PRODUCTS = ['sales', 'erp', 'pos', 'shop', 'whatsapp', 'hr'];
  const PLANS = ['starter', 'pro', 'business'];
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  /** Base64 file content from the GitHub API → text (UTF-8). */
  function decode(b64) {
    const bin = (typeof atob === 'function' ? atob : (s) => Buffer.from(s, 'base64').toString('binary'))(String(b64 || '').replace(/\n/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  /** One row per company: Sairah (company #1) first, then locked, payment due, the rest. */
  function rows(tenants, status) {
    const live = {};
    for (const c of (status && status.companies) || []) live[c.id] = c;
    return (tenants || []).filter((t) => t && t.id).map((t) => {
      const s = live[t.id] || {};
      const own = t.id === 'sairah';
      const plan = own ? {} : t.plan || {};
      return {
        id: t.id,
        own,
        name: (t.company || {}).legalName || t.id,
        short: (t.company || {}).shortName || '',
        country: (t.locale || {}).country || 'MY',
        profile: t.status || '',
        project: ((t.firebase || {}).app || {}).projectId || '',
        modules: Array.isArray(t.modules) && t.modules.length ? t.modules : MODULES,
        userLimit: Number(plan.userLimit) || null,
        payment: plan.status || 'active',
        dueDate: plan.dueDate || '',
        standing: s.standing || '',
        lockDay: s.lockDay || '',
        staff: s.staff == null ? null : s.staff,
        orders: s.orders == null ? null : s.orders,
        error: s.error || '',
        warning: s.warning || '',
        // A failed subscription payment, as the company's admins see it (the platform's note).
        payNote: (s.plan && s.plan.message) || '',
      };
    }).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  }
  // Locked first, then payment due, then the rest.
  const order = (r) => (r.own ? -1 : r.standing === 'suspended' || r.payment === 'suspended' ? 0 : r.standing === 'due' || r.payment === 'due' ? 1 : r.profile === 'setup' ? 3 : 2);

  /** The coloured label on a company. */
  function badge(r) {
    if (r.own) return { text: 'Company #1 · everything included', tone: 'green' };
    if (r.profile === 'setup') return { text: 'Being set up', tone: 'grey' };
    if (r.profile === 'paused' || r.profile === 'closed') return { text: r.profile === 'paused' ? 'Updates paused' : 'Closed', tone: 'grey' };
    if (r.standing === 'suspended' || r.payment === 'suspended') return { text: 'Locked', tone: 'red' };
    if (r.standing === 'due' || r.payment === 'due') return { text: r.dueDate ? `Payment due ${r.dueDate}` : 'Payment due', tone: 'amber' };
    if (r.profile === 'trial') return { text: 'Trial', tone: 'blue' };
    return { text: 'Active', tone: 'green' };
  }

  /** "12 / 30 staff" (or what is known). */
  const staffText = (r) => (r.staff == null ? (r.userLimit ? `limit ${r.userLimit} staff` : 'no limit') : r.userLimit ? `${r.staff} / ${r.userLimit} staff` : `${r.staff} staff`);

  // ───────── RsPOS shops (stage 8; status.json → pos) ─────────
  const POS_GRACE_DAYS = 7;
  const DAY = 86400000;
  /** A shop's standing, as RsPOS works it out (RsPOS2/src/lib/subscription.js). */
  function posState(sub, now = Date.now()) {
    if (!sub) return { state: 'active', endsAt: '' };
    if (sub.status === 'suspended') return { state: 'suspended', endsAt: '' };
    const end = sub.status === 'trial' ? sub.trialEndsAt : sub.paidUntil;
    const t = end ? Date.parse(end) : 0;
    if (!t) return { state: 'active', endsAt: '' };
    const endsAt = new Date(t).toISOString().slice(0, 10);
    if (now < t) return { state: sub.status === 'trial' ? 'trial' : 'active', endsAt };
    return { state: now < t + POS_GRACE_DAYS * DAY ? 'grace' : 'expired', endsAt };
  }
  /** One row per RsPOS shop: stopped first, then in grace, then by end date. */
  function posRows(status, now = Date.now()) {
    const rank = { suspended: 0, expired: 1, grace: 2, trial: 3, active: 4 };
    return ((status && status.pos) || []).filter((c) => c && c.id).map((c) => {
      const sub = c.subscription || null;
      const st = posState(sub, now);
      return {
        id: c.id, name: c.name || c.id, currency: c.currency || '', state: st.state, endsAt: st.endsAt,
        plan: (sub && sub.plan) || '', billedBy: (sub && sub.billedBy) || '', platformCompany: c.platformCompany || '',
        username: c.ownerUsername || '', payDue: !!(sub && sub.payUrl), closure: !!c.closureRequested, createdVia: c.createdVia || '',
      };
    }).sort((a, b) => rank[a.state] - rank[b.state] || (a.endsAt || '9').localeCompare(b.endsAt || '9') || a.name.localeCompare(b.name));
  }
  /** The coloured label on an RsPOS shop. */
  function posBadge(r) {
    if (r.state === 'suspended') return { text: 'Locked', tone: 'red' };
    if (r.state === 'expired') return { text: `Selling stopped (ended ${r.endsAt})`, tone: 'red' };
    if (r.state === 'grace') return { text: `Overdue since ${r.endsAt}`, tone: 'amber' };
    if (r.payDue) return { text: 'Payment due', tone: 'amber' };
    if (r.state === 'trial') return { text: r.endsAt ? `Trial until ${r.endsAt}` : 'Trial', tone: 'blue' };
    return { text: r.endsAt ? `Paid until ${r.endsAt}` : 'Active', tone: 'green' };
  }

  /** Workflow inputs for a button, checked; throws a message for the person. */
  function inputs(kind, v) {
    const id = String(v.id || '').trim();
    if (kind !== 'status' && kind !== 'pos' && !ID.test(id)) throw new Error('Company id: 3–20 lower-case letters, digits or dashes, starting with a letter');
    if (kind === 'plan') {
      const out = { id, status: v.status || 'keep' };
      if (!['keep', 'active', 'due', 'suspended'].includes(out.status)) throw new Error('Choose a payment status');
      if (out.status === 'due' && !DATE.test(v.due || '')) throw new Error('Payment due needs a due date');
      if (v.due) { if (!DATE.test(v.due)) throw new Error('Due date like 2026-12-01'); out.due = v.due; }
      if (v.users !== '' && v.users != null) { const u = Number(v.users); if (!(u > 0) || !Number.isInteger(u)) throw new Error('Staff allowed: a whole number above 0'); out.users = String(u); }
      if (v.modules) {
        const m = (Array.isArray(v.modules) ? v.modules : String(v.modules).split(',')).map((x) => x.trim()).filter(Boolean);
        if (m.some((x) => !MODULES.includes(x))) throw new Error('Unknown module');
        if (!m.length) throw new Error('Keep at least one product');
        out.modules = [...new Set(m)].join(',');
      }
      if (v.message) out.message = String(v.message).slice(0, 200);
      return out;
    }
    if (kind === 'deploy') {
      const part = v.part || 'all';
      if (!['all', 'app', 'shop'].includes(part)) throw new Error('Choose what to deploy');
      return { id, part };
    }
    if (kind === 'apk') return { only: id };
    if (kind === 'create') {
      const name = String(v.name || '').trim(), short = String(v.short || '').trim().toUpperCase();
      if (!name || !short) throw new Error('Legal name and short name are needed');
      if (!/^[A-Z0-9]{2,8}$/.test(short)) throw new Error('Short name: 2–8 letters or digits, e.g. RTL');
      const country = String(v.country || 'MY').trim().toUpperCase();
      const out = { id, name, short, country };
      if (v.domain) { if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v.domain)) throw new Error('Domain like rahman.com.bd'); out.domain = String(v.domain).toLowerCase(); }
      // The package (saas/prices.json): a plan id, or products joined by + with the staff after a colon.
      const plan = String(v.plan || '').trim().toLowerCase().replace(/\s+/g, '');
      if (plan) {
        const m = /^([a-z]+(?:\+[a-z]+)*)(?::(\d{1,4}))?$/.exec(plan);
        const ids = m ? m[1].split('+') : [];
        const known = ids.length === 1 && PLANS.includes(ids[0]) || (ids.length && ids.every((x) => PRODUCTS.includes(x)));
        if (!m || !known || (m[2] && !(Number(m[2]) > 0))) throw new Error('Package like sales+erp+whatsapp:30 (products: sales, erp, pos, shop, whatsapp)');
        out.plan = plan;
      }
      const email = String(v.email || '').trim();
      if (email) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check the email address'); out.email = email; }
      if (v.due) { if (!DATE.test(v.due)) throw new Error('First payment due like 2027-01-10'); out.due = v.due; }
      return out;
    }
    if (kind === 'status') return {};
    if (kind === 'pos') {
      const shop = String(v.shop || '');
      if (!/^[\w-]{6,64}$/.test(shop)) throw new Error('RsPOS shop id missing');
      const op = String(v.op || '');
      if (!['extendTrial', 'recordPayment', 'suspend', 'reactivate'].includes(op)) throw new Error('Unknown RsPOS action');
      const out = { shop, op };
      if (op === 'extendTrial') { const d = v.days === '' || v.days == null ? 14 : Number(v.days); if (!(Number.isInteger(d) && d >= 1 && d <= 90)) throw new Error('Days: 1–90'); out.days = String(d); }
      if (op === 'recordPayment') {
        const m = Number(v.months);
        if (!(Number.isInteger(m) && m >= 1 && m <= 36)) throw new Error('Months paid: 1–36');
        out.months = String(m);
        if (v.plan) { if (!/^[a-z]{3,20}$/.test(v.plan)) throw new Error('Plan like starter'); out.plan = v.plan; }
      }
      return out;
    }
    if (kind === 'sairahSite' || kind === 'sairahBackend' || kind === 'sairahApk') return {};
    throw new Error('Unknown action');
  }

  /**
   * A "New company" form filled in from a link, e.g. from a sign-up on the website's
   * Demo requests page: /console/#new?id=kedaimaju&name=…&short=KMSB&country=MY&plan=sales+erp:20&lead=12.
   * Returns null when the link is not one. Only known fields, trimmed to a sane length.
   */
  function prefill(hash) {
    const m = /^#new(?:\?(.*))?$/.exec(String(hash || ''));
    if (!m) return null;
    const q = new URLSearchParams((m[1] || '').replace(/\+/g, '%2B'));
    const out = {};
    for (const k of ['id', 'name', 'short', 'country', 'domain', 'plan', 'email', 'due']) { const v = q.get(k); if (v) out[k] = v.trim().slice(0, 120); }
    const lead = Number(q.get('lead'));
    if (Number.isInteger(lead) && lead > 0) out.lead = lead;
    return out;
  }

  /** The GitHub API call that starts a workflow. */
  function dispatch(repo, kind, v) {
    return {
      method: 'POST',
      path: `/repos/${repo}/actions/workflows/${WORKFLOWS[kind]}/dispatches`,
      body: { ref: 'main', inputs: inputs(kind, v) },
    };
  }

  /** Recent runs of the SaaS workflows only. */
  function saasRuns(runs) {
    const files = new Set(Object.values(WORKFLOWS));
    return (runs || []).filter((r) => files.has(String(r.path || '').split('/').pop()) || /^SaaS:/.test(r.name || ''))
      .map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion, at: r.created_at, url: r.html_url }));
  }

  const api = { WORKFLOWS, MODULES, PRODUCTS, PLANS, prefill, decode, rows, badge, staffText, inputs, dispatch, saasRuns, posState, posRows, posBadge };
  root.SaasConsole = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
