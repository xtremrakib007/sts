#!/usr/bin/env node
// ═══════════════ SaaS stage 8: RsPOS shops (repository rspos) ═══════════════
// RsPOS runs every shop in one Firebase project. Its payApi/platform endpoint
// (rspos: RsPOS2/functions/payments.js) lets the platform list the shops and
// change their plans, with the shared secret RSPOS_PLATFORM_SECRET.
//
//   node saas/pos.js list
//   node saas/pos.js <shop id> --op extendTrial [--days 14]
//   node saas/pos.js <shop id> --op recordPayment --months 1 [--plan starter]
//   node saas/pos.js <shop id> --op suspend | reactivate
//
// Needs RSPOS_API_URL (https://us-central1-<rspos project>.cloudfunctions.net/payApi)
// and RSPOS_PLATFORM_SECRET. The "SaaS: RsPOS plan" workflow runs it for the
// owner console's buttons; "SaaS: status" uses list() for the console's numbers.
'use strict';

const OPS = ['extendTrial', 'recordPayment', 'suspend', 'reactivate'];
const SHOP = /^[\w-]{6,64}$/;

/** The platform call for a console button, checked; throws a message for the person. */
function setBody(id, v) {
  if (!SHOP.test(String(id || ''))) throw new Error('RsPOS shop id missing or malformed');
  const op = String(v.op || '');
  if (!OPS.includes(op)) throw new Error(`Choose one of: ${OPS.join(', ')}`);
  const body = { action: 'set', companyId: id, op };
  if (op === 'extendTrial') {
    const days = v.days == null || v.days === '' ? 14 : Number(v.days);
    if (!(Number.isInteger(days) && days >= 1 && days <= 90)) throw new Error('Days: 1–90');
    body.days = days;
  }
  if (op === 'recordPayment') {
    const months = Number(v.months);
    if (!(Number.isInteger(months) && months >= 1 && months <= 36)) throw new Error('Months paid: 1–36');
    body.months = months;
    if (v.plan) { if (!/^[a-z]{3,20}$/.test(v.plan)) throw new Error('Plan like starter'); body.plan = v.plan; }
  }
  return body;
}

/** POST to RsPOS's payApi/platform. */
async function call(body, { env = process.env, fetchFn = globalThis.fetch } = {}) {
  const url = env.RSPOS_API_URL || '';
  const secret = env.RSPOS_PLATFORM_SECRET || '';
  if (!/^https:\/\//.test(url) || secret.length < 24) throw new Error('RSPOS_API_URL and RSPOS_PLATFORM_SECRET are not set (see saas/README.md, stage 8)');
  const r = await fetchFn(`${url.replace(/\/$/, '')}/platform`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-rspos-platform-secret': secret }, body: JSON.stringify(body) });
  let json = null;
  try { json = await r.json(); } catch (e) { /* not JSON */ }
  if (!r.ok) throw new Error(`RsPOS answered ${r.status}${json && json.error ? ': ' + json.error : ''}`);
  return json || {};
}

/** Every RsPOS shop for the console; never throws (the error goes in the result). */
async function list(opts) {
  try { return { shops: (await call({ action: 'list' }, opts)).companies || [] }; } catch (e) { return { shops: [], error: e.message }; }
}

module.exports = { OPS, setBody, call, list };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
  (async () => {
    if (argv[0] === 'list') { console.log(JSON.stringify(await call({ action: 'list' }), null, 2)); return; }
    const body = setBody(argv[0], { op: opt('op'), days: opt('days'), months: opt('months'), plan: opt('plan') });
    const r = await call(body);
    const c = r.company || {};
    const sub = c.subscription || {};
    console.log(`${c.name || argv[0]}: ${sub.status || '?'} · ${sub.plan || ''} · ${sub.status === 'trial' ? 'trial until ' + (sub.trialEndsAt || '').slice(0, 10) : sub.paidUntil ? 'paid until ' + sub.paidUntil.slice(0, 10) : ''}`);
  })().catch((e) => { console.error(`::error::${e.message}`); process.exit(1); });
}
