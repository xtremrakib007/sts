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
    // Sairah (company #1): its own workflows, with its own keys
    sairahSite: 'deploy.yaml',
    sairahBackend: 'firebase-backend-deploy.yml',
    sairahApk: 'android-apk.yml',
  };
  const MODULES = ['sales', 'erp', 'hr', 'shop'];
  const ID = /^[a-z][a-z0-9-]{2,19}$/;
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

  /** Workflow inputs for a button, checked; throws a message for the person. */
  function inputs(kind, v) {
    const id = String(v.id || '').trim();
    if (kind !== 'status' && !ID.test(id)) throw new Error('Company id: 3–20 lower-case letters, digits or dashes, starting with a letter');
    if (kind === 'plan') {
      const out = { id, status: v.status || 'keep' };
      if (!['keep', 'active', 'due', 'suspended'].includes(out.status)) throw new Error('Choose a payment status');
      if (out.status === 'due' && !DATE.test(v.due || '')) throw new Error('Payment due needs a due date');
      if (v.due) { if (!DATE.test(v.due)) throw new Error('Due date like 2026-12-01'); out.due = v.due; }
      if (v.users !== '' && v.users != null) { const u = Number(v.users); if (!(u > 0) || !Number.isInteger(u)) throw new Error('Staff allowed: a whole number above 0'); out.users = String(u); }
      if (v.modules) {
        const m = (Array.isArray(v.modules) ? v.modules : String(v.modules).split(',')).map((x) => x.trim()).filter(Boolean);
        if (m.some((x) => !MODULES.includes(x))) throw new Error('Unknown module');
        out.modules = [...new Set(['sales', ...m])].join(',');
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
      return out;
    }
    if (kind === 'status') return {};
    if (kind === 'sairahSite' || kind === 'sairahBackend' || kind === 'sairahApk') return {};
    throw new Error('Unknown action');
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

  const api = { WORKFLOWS, MODULES, decode, rows, badge, staffText, inputs, dispatch, saasRuns };
  root.SaasConsole = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
