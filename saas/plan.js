#!/usr/bin/env node
// ═══════════════ SaaS stage 4: a company's plan ═══════════════
//   node saas/plan.js <id> [--status active|due|suspended] [--due YYYY-MM-DD] [--grace 7]
//                          [--users 30] [--modules sales,erp,hr,shop,pos,whatsapp] [--message "…"]
//                          [--pay-url https://…] [--admin-otp on|off] [--dry-run]
//
// Changes the company's profile (saas/tenants/<id>.json → modules, plan) and
// writes the plan to its own Firestore: config/subscription (js/plan.js
// reads it; the company cannot change it). With no options it just writes
// what the profile says (saas/deploy.js does this after every deploy).
//
//   payment due:   --status due --due 2026-12-01   (admins see a notice; after
//                  the due date + grace days the app locks by itself)
//   paid:          --status active                 (clears the due date)
//   lock now:      --status suspended
//   pay link:      --pay-url https://…            (admins get a "Pay now" button;
//                  --pay-url "" removes it; --status active clears it)
//   sign-in codes: --admin-otp on                 (the owner and admins confirm each
//                  sign-in with an authenticator app, js/admin-otp.js; off by default)
//
// Needs gcloud signed in as the platform service account.
'use strict';
const fs = require('fs');
const path = require('path');
const { makeRunner, validId } = require('./provision.js');
const Plan = require('../js/plan.js');
const I18N = require('../js/i18n.js');

const TENANTS = path.join(__dirname, 'tenants');

/** The config/subscription document for a profile. */
function subscriptionOf(t) {
  const p = t.plan || {};
  const doc = {
    modules: Array.isArray(t.modules) && t.modules.length ? t.modules : Object.keys(Plan.MODULES),
    userLimit: Number(p.userLimit) > 0 ? Number(p.userLimit) : 0,
    status: p.status || 'active',
    dueDate: p.dueDate || '',
    graceDays: Number.isFinite(Number(p.graceDays)) ? Number(p.graceDays) : 7,
    message: p.message || '',
    planId: p.id || '',
    // Still in the free trial (the profile's status): the reminders say "trial" (functions/plan-reminder.js).
    trial: t.status === 'trial',
    payUrl: p.payUrl || '',
    // Admin sign-in codes (js/admin-otp.js): only for companies that asked.
    adminOtp: p.adminOtp === true,
    // The company's default language (new staff start in it): chosen at sign-up, else by country.
    language: (t.locale && t.locale.language) || I18N.forCountry(t.locale && t.locale.country),
  };
  return doc;
}

/** JSON → Firestore REST fields. */
function toFields(obj) {
  const val = (v) => {
    if (Array.isArray(v)) return { arrayValue: { values: v.map(val) } };
    if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    if (typeof v === 'boolean') return { booleanValue: v };
    if (v == null) return { nullValue: null };
    return { stringValue: String(v) };
  };
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, val(v)]));
}

/** Apply changes to the profile (returns the new profile; does not save). */
function change(t, o = {}) {
  const n = JSON.parse(JSON.stringify(t));
  n.plan = { ...(n.plan || {}) };
  if (o.status) {
    if (!['active', 'due', 'suspended'].includes(o.status)) throw new Error('--status is active, due or suspended');
    n.plan.status = o.status;
    if (o.status === 'active') { delete n.plan.dueDate; delete n.plan.message; delete n.plan.payUrl; }
  }
  if (o.due) { if (!/^\d{4}-\d{2}-\d{2}$/.test(o.due)) throw new Error('--due is a date like 2026-12-01'); n.plan.dueDate = o.due; }
  // Paid (active, with the next due date): the free trial is over.
  if (o.status === 'active' && o.due && n.status === 'trial') n.status = 'active';
  if (o.grace != null) n.plan.graceDays = Math.max(0, Number(o.grace) || 0);
  if (o.users != null) { const u = Number(o.users); if (!(u > 0)) throw new Error('--users is a number above 0'); n.plan.userLimit = u; }
  if (o.modules) {
    const m = String(o.modules).split(',').map((x) => x.trim()).filter(Boolean);
    const bad = m.filter((x) => !Plan.MODULES[x]);
    if (bad.length) throw new Error(`Unknown module(s): ${bad.join(', ')} (use ${Object.keys(Plan.MODULES).join(', ')})`);
    if (!m.length) throw new Error('--modules: at least one');
    n.modules = [...new Set(m)];
    n.products = Plan.productsOf(n.modules);
  }
  if (o.message != null) n.plan.message = String(o.message);
  if (o.adminOtp != null) {
    const v = String(o.adminOtp).toLowerCase();
    if (!['on', 'off', 'true', 'false'].includes(v)) throw new Error('--admin-otp is on or off');
    if (v === 'on' || v === 'true') n.plan.adminOtp = true; else delete n.plan.adminOtp;
  }
  if (o.payUrl != null && o.payUrl !== true) {
    if (o.payUrl && !/^https:\/\/[^\s"<>]+$/.test(o.payUrl)) throw new Error('--pay-url is an https:// link');
    if (o.payUrl) n.plan.payUrl = String(o.payUrl); else delete n.plan.payUrl;
  }
  return n;
}

/** Change the profile and write config/subscription to the company's project. */
function setPlan(id, o = {}, { dryRun = false, log = console.log, run = makeRunner({ dryRun, log }), save = true } = {}) {
  if (id === 'sairah') throw new Error('Sairah Trading has no plan (everything included)');
  if (!validId(id)) throw new Error(`Not a company id: "${id}"`);
  const f = path.join(TENANTS, `${id}.json`);
  if (!fs.existsSync(f)) throw new Error(`No company profile: saas/tenants/${id}.json`);
  const t = change(JSON.parse(fs.readFileSync(f, 'utf8')), o);
  const pid = (t.firebase && t.firebase.app && t.firebase.app.projectId) || '';
  if (!pid) throw new Error(`${id} has no app project yet (node saas/provision.js ${id})`);
  const doc = subscriptionOf(t);
  const token = String(run('gcloud', ['auth', 'print-access-token']) || '').trim();
  const url = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/config/subscription`;
  const ok = run('curl', ['-sS', '-f', '-X', 'PATCH', url, '-H', `Authorization: Bearer ${token || '$TOKEN'}`, '-H', 'Content-Type: application/json', '--data', JSON.stringify({ fields: toFields(doc) })], { allowFail: true });
  if (ok === false && !dryRun) throw new Error(`Could not write the plan to ${pid} (is the platform account signed in?)`);
  if (save && !dryRun) fs.writeFileSync(f, JSON.stringify(t, null, 2) + '\n');
  log(`${dryRun ? '(dry run) ' : '✔ '}${id}: ${doc.status}${doc.dueDate ? ' · due ' + doc.dueDate : ''} · ${doc.modules.join(', ')} · ${doc.userLimit || 'unlimited'} staff${doc.adminOtp ? ' · 🔐 sign-in codes on' : ''}`);
  return { profile: t, doc };
}

module.exports = { setPlan, change, subscriptionOf, toFields };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opts = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const eq = a.indexOf('='); const k = eq > 0 ? a.slice(2, eq) : a.slice(2); const v = eq > 0 ? a.slice(eq + 1) : null; opts[k.replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = v != null ? v : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true); }
    else pos.push(a);
  }
  if (!pos[0]) { console.log('Usage: node saas/plan.js <id> [--status active|due|suspended] [--due YYYY-MM-DD] [--grace 7] [--users 30] [--modules sales,erp,hr,shop,pos,whatsapp] [--message "…"] [--pay-url https://…] [--dry-run]'); process.exit(0); }
  try { setPlan(pos[0], opts, { dryRun: !!opts.dryRun }); }
  catch (e) { console.error('✖ ' + e.message); process.exit(1); }
}
