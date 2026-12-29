// RsSmart staff directory (rssmart.org/api/directory, rssmart-site/worker/api.js).
// Staff sign in to the RsSmart Play Store apps with only their email and
// password: the app asks rssmart.org which company the email belongs to.
// This company's system sends its whole staff list there, as hashes of the
// emails (never the emails), whenever staff change and once a day, signed in
// with Google as its own Cloud Functions account (no shared password or key).
// One email, one company: an email another company listed first stays
// theirs; those are kept in config/directory (taken) for the Staff page.
// Only RsSmart companies (Firebase project "<id>-app") take part.
'use strict';
const crypto = require('crypto');

const URL_SYNC = 'https://rssmart.org/api/directory/sync';
const AUDIENCE = 'https://rssmart.org/api/directory';

/** The hash kept for a staff email: the same as emailHash in the worker and the app. */
const emailHash = (email) => crypto.createHash('sha256').update('rssmart-directory:' + String(email || '').trim().toLowerCase()).digest('hex');

/** The company id of this project ("satulink-app" → "satulink"), or '' for a project that is not an RsSmart company. */
const companyOf = (project) => { const m = /^([a-z][a-z0-9-]{2,19})-app$/.exec(String(project || '')); return m ? m[1] : ''; };

/** Hashes of the staff who can sign in (not disabled), each once. */
const hashesOf = (users) => [...new Set((users || []).filter((u) => u && u.email && u.status !== 'disabled').map((u) => emailHash(u.email)))];

/** A Google ID token for this function's own account, for rssmart.org. */
async function idToken(fetchFn = fetch) {
  const r = await fetchFn(`http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity?audience=${encodeURIComponent(AUDIENCE)}`, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) throw new Error(`no ID token (${r.status})`);
  return (await r.text()).trim();
}

/**
 * Send the staff list. users: the users/ documents' data.
 * @return {Promise<{ok: boolean, staff?: number, taken?: string[], skipped?: string}>}
 */
async function sync(users, { project = process.env.GCLOUD_PROJECT, fetchFn = fetch } = {}) {
  if (!companyOf(project)) return { ok: true, skipped: 'not an RsSmart company' };
  const token = await idToken(fetchFn);
  const r = await fetchFn(URL_SYNC, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ hashes: hashesOf(users) }) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.ok) throw new Error(`rssmart.org: ${r.status} ${out.error || ''}`.trim());
  return { ok: true, staff: out.staff, taken: out.taken || [] };
}

module.exports = { URL_SYNC, AUDIENCE, emailHash, companyOf, hashesOf, idToken, sync };
