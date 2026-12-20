#!/usr/bin/env node
// ═══════════════ SaaS: which companies to deploy ═══════════════
//   node saas/tenants.js deployable [--only <id>]   → JSON list of company ids
//
// A company is deployed (on every merge, and its Android app built) when its
// profile (saas/tenants/<id>.json) has "status": "ready" or "live" and its
// Firebase settings are filled in (saas/provision.js). "setup", "trial",
// "paused" and "closed" are left alone; Sairah deploys from this repository
// as it is, by its own workflows.
'use strict';
const fs = require('fs');
const path = require('path');
const { missing } = require('./deploy.js');
const { validId, hasShop } = require('./provision.js');

const DIR = path.join(__dirname, 'tenants');
const LIVE = new Set(['ready', 'live']);

/** Every company profile except Sairah's. */
function all() {
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5))
    .filter((id) => id !== 'sairah')
    .map((id) => ({ id, ...JSON.parse(fs.readFileSync(path.join(DIR, `${id}.json`), 'utf8')) }));
}

/** Ids to deploy: live, valid id, settings complete for the part asked (app / shop / both).
 *  A company without the website has no shop project: it is never in the shop list, and
 *  "all" needs only its app. part 'apk': companies with the Sales App (their Android app). */
function deployable(part = 'all', only) {
  return all().filter((t) => validId(t.id) && LIVE.has(t.status) && (!only || t.id === only)
    && (part === 'shop' || !missing(t, 'app').length)
    && (part === 'shop' ? hasShop(t) && !missing(t, 'shop').length : part === 'app' || part === 'apk' || !hasShop(t) || !missing(t, 'shop').length)
    && (part !== 'apk' || !Array.isArray(t.modules) || t.modules.includes('sales')))
    .map((t) => t.id).sort();
}

module.exports = { all, deployable, LIVE };

if (require.main === module) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (k) => { const i = rest.indexOf(`--${k}`); return i >= 0 ? rest[i + 1] : undefined; };
  if (cmd === 'deployable') process.stdout.write(JSON.stringify(deployable(opt('part') || 'all', opt('only'))));
  else { console.log('Usage: node saas/tenants.js deployable [--part app|shop|apk|all] [--only <id>]'); process.exit(1); }
}
