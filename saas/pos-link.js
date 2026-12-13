#!/usr/bin/env node
// ═══════════════ SaaS stage 9: link a company's ERP to its RsPOS shop by itself ═══════════════
//   node saas/pos-link.js <id> [--dry-run]       (deploy.js runs it after each app deploy)
//
// A company that bought RsPOS with its plan has `rspos: { companyId, username }`
// in its profile (written at set-up). Then:
//   1. the RsPOS project lets the company's ERP functions in: its account
//      <id>-app@appspot.gserviceaccount.com gets "Cloud Datastore User" on
//      RSPOS_PROJECT (what ERP_LINK.md asks for by hand);
//   2. the ERP's link settings (stsb_config/rsposLink in the company's
//      Firestore) are switched on with the shop's id, the RsPOS project and
//      RsPOS's web address (RSPOS_APP_URL, for "Open RsPOS" = one login).
// Writing the settings starts the ERP's first full sync (rsposSyncConfig), so
// they are written only when something changed. A link the company switched
// off itself (enabled false, saved by a person) is left off.
//
// Needs RSPOS_PROJECT, RSPOS_APP_URL, and the platform account allowed to
// change RSPOS_PROJECT's IAM ("Project IAM Admin" there; see saas/README.md).
'use strict';
const { makeRunner } = require('./provision.js');
const { toFields } = require('./plan.js');
const { fields: plainFields } = require('./status.js');

const ROLE = 'roles/datastore.user';

/** What the ERP's link settings should be, or null when this company has no RsPOS shop. */
function wanted(t, env = process.env) {
  const companyId = String((t.rspos && t.rspos.companyId) || '');
  if (!/^[\w-]{6,128}$/.test(companyId)) return null;
  const appUrl = String(env.RSPOS_APP_URL || '').replace(/\/$/, '');
  return { enabled: true, companyId, projectId: String(env.RSPOS_PROJECT || ''), appUrl: /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(appUrl) ? appUrl : '' };
}

/** Whether the settings must be written: true when anything we own differs, false when equal or switched off by a person. */
function needsWrite(cur, want) {
  if (!cur) return true;
  if (cur.enabled === false && cur.updatedBy && cur.updatedBy !== 'saas') return false;
  return ['enabled', 'companyId', 'projectId', 'appUrl'].some((k) => (cur[k] == null ? '' : cur[k]) !== want[k]);
}

function link(t, { dryRun = false, log = console.log, run = makeRunner({ dryRun, log }), env = process.env } = {}) {
  const want = wanted(t, env);
  if (!want) return 'no RsPOS shop';
  const warn = (m) => { log(env.GITHUB_ACTIONS ? `::warning title=RsPOS link::${m}` : `⚠ ${m}`); return m; };
  if (!/^[a-z][a-z0-9-]{4,29}$/.test(want.projectId)) return warn(`${t.id}: RsPOS is not linked — set the variable RSPOS_PROJECT (see saas/README.md, stage 9)`);
  if (!want.appUrl) warn(`${t.id}: RSPOS_APP_URL is not set — the ERP links, but "Open RsPOS" (one login) stays hidden`);
  const pid = t.firebase.app.projectId;

  // 1. Let the ERP's functions into the RsPOS project (adding a binding twice changes nothing).
  const iam = run('gcloud', ['projects', 'add-iam-policy-binding', want.projectId, `--member=serviceAccount:${pid}@appspot.gserviceaccount.com`, `--role=${ROLE}`, '--condition=None', '--quiet', '--format=none'], { allowFail: true });
  if (iam === false) return warn(`${t.id}: could not give ${pid} access to ${want.projectId} — give the platform service account "Project IAM Admin" on ${want.projectId}`);

  // 2. The ERP's link settings.
  const token = String(run('gcloud', ['auth', 'print-access-token']) || '').trim();
  const url = `https://firestore.googleapis.com/v1/projects/${pid}/databases/(default)/documents/stsb_config/rsposLink`;
  const auth = ['-H', `Authorization: Bearer ${token || '$TOKEN'}`, '-H', 'Content-Type: application/json'];
  const got = run('curl', ['-sS', '-f', url, ...auth], { allowFail: true, json: true });
  const cur = got && got.fields ? plainFields(got.fields) : null;
  if (!dryRun && !needsWrite(cur, want)) { log(`✔ ${t.id}: RsPOS already linked (${want.companyId})`); return 'unchanged'; }
  const doc = { ...want, updatedBy: 'saas', updatedAt: new Date().toISOString() };
  const mask = Object.keys(doc).map((k) => `updateMask.fieldPaths=${k}`).join('&');
  const ok = run('curl', ['-sS', '-f', '-X', 'PATCH', `${url}?${mask}`, ...auth, '--data', JSON.stringify({ fields: toFields(doc) })], { allowFail: true });
  if (ok === false && !dryRun) return warn(`${t.id}: could not write the ERP's RsPOS settings in ${pid}`);
  log(`${dryRun ? '(dry run) ' : '✔ '}${t.id}: ERP linked to RsPOS shop ${want.companyId} (${want.projectId})${want.appUrl ? ' · Open RsPOS → ' + want.appUrl : ''}`);
  return 'linked';
}

module.exports = { wanted, needsWrite, link, ROLE };

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (!argv[0]) { console.log('Usage: node saas/pos-link.js <id> [--dry-run]'); process.exit(0); }
  try { link(require('./rebrand.js').loadTenant(argv[0]), { dryRun: argv.includes('--dry-run') }); }
  catch (e) { console.error('✖ ' + e.message); process.exit(1); }
}
