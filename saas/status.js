#!/usr/bin/env node
// ═══════════════ SaaS stage 5: every company's live numbers ═══════════════
//   node saas/status.js [--out status.json] [--dry-run]
//
// For each company with a project (saas/tenants/<id>.json): its plan as the
// app sees it (config/subscription), active staff against the limit, and how
// many orders it has. The owner console shows this. The "SaaS: status"
// workflow runs it every day and keeps the result on the saas-status branch.
// Needs gcloud signed in as the platform service account. Sairah (company #1)
// is read with its own service account, when SAIRAH_ACCOUNT names it (an
// account gcloud is signed in with); without it Sairah is left out.
// RsPOS shops (stage 8) are added as "pos" when RSPOS_API_URL and
// RSPOS_PLATFORM_SECRET are set (saas/pos.js).
'use strict';
const fs = require('fs');
const path = require('path');
const { makeRunner } = require('./provision.js');
const { all } = require('./tenants.js');
const Plan = require('../js/plan.js');

/** Firestore REST value → plain JS. */
function plain(v) {
  if (!v || typeof v !== 'object') return v;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(plain);
  if ('mapValue' in v) return fields(v.mapValue.fields || {});
  return null;
}
const fields = (f) => Object.fromEntries(Object.entries(f || {}).map(([k, v]) => [k, plain(v)]));

/** One company's numbers (never throws: errors go into the result). */
function companyStatus(t, run, today, account = '') {
  const pid = (t.firebase && t.firebase.app && t.firebase.app.projectId) || '';
  const out = { id: t.id, name: (t.company || {}).legalName || t.id, country: (t.locale || {}).country || 'MY', profileStatus: t.status || '', project: pid };
  if (!pid || !(t.firebase.app.apiKey)) return { ...out, error: 'not set up yet' };
  const token = String(run('gcloud', ['auth', 'print-access-token', ...(account ? [account] : [])]) || '').trim();
  const base = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents`;
  const get = (url, body) => run('curl', ['-sS', '-f', ...(body ? ['-X', 'POST', '--data', JSON.stringify(body)] : []), url, '-H', `Authorization: Bearer ${token || '$TOKEN'}`, '-H', 'Content-Type: application/json'], { allowFail: true, json: true });
  const sub = get(`${base}/config/subscription`);
  const plan = Plan.of(sub && sub.fields ? fields(sub.fields) : null);
  const users = [];
  let page = '';
  let readable = false;
  for (let i = 0; i < 20; i++) {
    const r = get(`${base}/users?pageSize=300&mask.fieldPaths=role&mask.fieldPaths=status&mask.fieldPaths=active&mask.fieldPaths=portalUser${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
    if (!r) break;
    readable = true;
    (r.documents || []).forEach((d) => users.push(fields(d.fields)));
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  const count = get(`${base}:runAggregationQuery`, { structuredAggregationQuery: { aggregations: [{ alias: 'n', count: {} }], structuredQuery: { from: [{ collectionId: 'orders' }] } } });
  const orders = Array.isArray(count) && count[0] && count[0].result ? plain(count[0].result.aggregateFields.n) : null;
  // Is it being used? Orders in the last 7 days (every zone), the last sign-in
  // (signins/, written by securityApi) and "Getting started" (config/setup.progress).
  const weekFrom = new Date(Date.parse(today + 'T00:00:00Z') - 7 * 864e5).toISOString().slice(0, 10);
  const wk = get(`${base}:runAggregationQuery`, { structuredAggregationQuery: { aggregations: [{ alias: 'n', count: {} }], structuredQuery: {
    from: [{ collectionId: 'orders', allDescendants: true }], where: { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: weekFrom } } } } } });
  let ordersWeek = Array.isArray(wk) && wk[0] && wk[0].result ? plain(wk[0].result.aggregateFields.n) : null;
  if (ordersWeek == null) { // the all-zones index is not built yet: the top level only
    const top = get(`${base}:runAggregationQuery`, { structuredAggregationQuery: { aggregations: [{ alias: 'n', count: {} }], structuredQuery: {
      from: [{ collectionId: 'orders' }], where: { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: weekFrom } } } } } });
    ordersWeek = Array.isArray(top) && top[0] && top[0].result ? plain(top[0].result.aggregateFields.n) : null;
  }
  const si = get(`${base}:runQuery`, { structuredQuery: { from: [{ collectionId: 'signins' }], orderBy: [{ field: { fieldPath: 'at' }, direction: 'DESCENDING' }], limit: 1 } });
  const lastSignin = Array.isArray(si) && si[0] && si[0].document ? String(fields(si[0].document.fields).at || '') : '';
  const setupDoc = get(`${base}/config/setup`);
  const sp = setupDoc && setupDoc.fields ? fields(setupDoc.fields) : {};
  const setup = sp.finishedAt ? { done: 1, total: 1, pct: 100 } : sp.progress ? { done: Number(sp.progress.done) || 0, total: Number(sp.progress.total) || 0, pct: Number(sp.progress.pct) || 0 } : null;
  if (!readable && !sub) return { ...out, error: `could not read its Firestore — give the ${account ? 'Sairah' : 'platform'} service account "Cloud Datastore Viewer" on ${pid}` };
  const standing = Plan.standing(plan, today);
  const sairah = t.id === 'sairah';
  return {
    ...out,
    plan: { modules: plan.modules, userLimit: plan.userLimit === Infinity ? null : plan.userLimit, status: plan.status, dueDate: plan.dueDate || '', graceDays: plan.graceDays, message: plan.message || '' },
    standing: standing.state, lockDay: standing.lastDay || '',
    staff: Plan.staffCount(users), orders, ordersWeek, lastSignin, setup,
    ...(sub || sairah ? {} : { warning: 'no plan in the app yet (deploy it, or run "SaaS: set plan")' }),
  };
}

function collect({ dryRun = false, log = console.log, run = makeRunner({ dryRun, log }), today = new Date().toISOString().slice(0, 10), sairahAccount = process.env.SAIRAH_ACCOUNT || '', platform = process.env.PLATFORM_ACCOUNT !== '0', tenants = [require('./rebrand.js').loadTenant('sairah'), ...all()] } = {}) {
  const companies = tenants.filter((t) => t.firebase && t.firebase.app && t.firebase.app.projectId)
    .filter((t) => (t.id === 'sairah' ? !!sairahAccount : platform));
  return { at: new Date().toISOString(), today, companies: companies.map((t) => companyStatus(t, run, today, t.id === 'sairah' ? sairahAccount : '')) };
}

module.exports = { collect, companyStatus, plain, fields };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const outAt = argv.indexOf('--out');
  (async () => {
    const res = collect({ dryRun: argv.includes('--dry-run') });
    if (process.env.RSPOS_API_URL && !argv.includes('--dry-run')) {
      const pos = await require('./pos.js').list();
      res.pos = pos.shops;
      if (pos.error) res.posError = pos.error;
    }
    const json = JSON.stringify(res, null, 2) + '\n';
    if (outAt >= 0) fs.writeFileSync(path.resolve(argv[outAt + 1]), json); else process.stdout.write(json);
  })().catch((e) => { console.error(e); process.exit(1); });
}
