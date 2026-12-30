#!/usr/bin/env node
// ═══════════════ SaaS: build and deploy one company's copy ═══════════════
//   node saas/deploy.js <id> [--only app|shop|hosting|backend] [--shop-repo ../stfreshmart] [--out ../build] [--dry-run]
//
// app:  rebrand this repository → npm ci → npm run build → firebase deploy to
//       <id>-app: Hosting, then Functions + Firestore rules and indexes, then
//       Storage rules (a Storage problem is a warning and holds nothing back)
//       hosting / backend: only that part of app
// shop: rebrand the shop repository → npm ci → next build (with the company's
//       Firebase web settings) → firebase deploy (Hosting, Functions, rules) to <id>-shop
//
// Sairah Trading (company #1) is this repository itself: no copy is made. Its
// own workflows build and test it first, then run
//   node saas/deploy.js sairah --only hosting    (every merge)
//   node saas/deploy.js sairah --only backend    (when functions or rules change)
// signed in with Sairah's own service account. The same deploy steps as every
// company; the shop is deployed by the shop repository's own workflows.
//
// The company's profile (saas/tenants/<id>.json) must have its Firebase
// settings first: node saas/provision.js <id>. Needs firebase-tools signed in
// (GOOGLE_APPLICATION_CREDENTIALS): the platform service account for
// companies, Sairah's own for Sairah.
'use strict';
const fs = require('fs');
const path = require('path');
const { makeRunner, validId, hasShop, rest } = require('./provision.js');
const { rebrand, loadTenant } = require('./rebrand.js');

const FIREBASE = ['npx', '--yes', 'firebase-tools@13.29.1'];
const ROOT = path.join(__dirname, '..');

/** The shop's build settings (Next.js reads them at build time). */
function shopEnv(t) {
  const s = t.firebase.shop;
  return {
    NEXT_PUBLIC_FB_API_KEY: s.apiKey, NEXT_PUBLIC_FB_AUTH_DOMAIN: s.authDomain, NEXT_PUBLIC_FB_PROJECT_ID: s.projectId,
    NEXT_PUBLIC_FB_STORAGE_BUCKET: s.storageBucket, NEXT_PUBLIC_FB_MESSAGING_SENDER_ID: s.messagingSenderId, NEXT_PUBLIC_FB_APP_ID: s.webAppId,
    NEXT_PUBLIC_STSB_LOGIN_CODE_URL: `https://${t.firebase.app.projectId}.web.app/api/shop-login-code`,
  };
}

/** What must be in the profile before a deploy. */
function missing(t, kind) {
  const need = kind === 'app' ? ['projectId', 'apiKey', 'webAppId', 'messagingSenderId', 'androidAppId'] : ['projectId', 'apiKey', 'webAppId', 'messagingSenderId'];
  return need.filter((k) => !(t.firebase[kind] || {})[k]);
}

/**
 * The Sales App + ERP deploy steps, the same for Sairah and every company.
 * No --force anywhere: if a deploy would delete a live function it stops
 * instead, so nothing is removed without a person deciding to.
 */
/**
 * "firestore:rules" plus each of this repository's own functions by name
 * (functions:<name>). Naming them means the deploy only adds and updates
 * these: other functions in the same project (such as the STSB-ERP bridge,
 * deployed from its own folder) are left alone instead of being offered for
 * deletion, which stopped every deploy.
 * @param {string} root repository folder
 * @return {string}
 */
function functionNames(root = ROOT) {
  const src = fs.readFileSync(path.join(root, 'functions', 'index.js'), 'utf8');
  const names = [...new Set([...src.matchAll(/^exports\.([A-Za-z_$][\w$]*)\s*=/gm)].map((m) => m[1]))];
  if (!names.length) throw new Error('No functions found in functions/index.js');
  return names;
}
function backendTargets(root = ROOT) {
  return ['firestore:rules', ...functionNames(root).map((n) => `functions:${n}`)].join(',');
}

// Google allows only so many function updates a minute ("Quota Exceeded"):
// about 190 functions at once failed most of them. They go in batches, with a
// pause between, and every batch is tried even if one fails.
const FUNCTION_BATCH = 30;
const BATCH_PAUSE_SECONDS = 75;
// A batch can still fail on a passing limit ("Failed to configure trigger",
// "health check failure": a different set of functions each run). Failed
// batches get a second try after a longer pause, in smaller pieces.
const RETRY_PAUSE_SECONDS = 300;
const RETRY_CHUNK = 10;
/**
 * A failed batch's --only list cut into retry pieces of RETRY_CHUNK functions.
 * Firestore rules go on their own first: a rules failure then holds back no
 * function, and the rules try can print Firebase's real answer (RULES_DEBUG).
 */
function retryChunks(only, size = RETRY_CHUNK) {
  const all = only.split(',');
  const items = all.filter((x) => x !== 'firestore:rules');
  const out = all.length > items.length ? ['firestore:rules'] : [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size).join(','));
  return out;
}
/**
 * The --only lists of the batches: Firestore rules with the first.
 * @return {string[]}
 */
// firebase-tools releases the rules by updating the release and, when that
// fails for any reason, by creating it, so every failure reads "409 ... already
// exists". The second try therefore runs with --debug and keeps the lines that
// carry Firebase's own answer (too large, no permission, ...).
const RULES_DEBUG = /firebaserules|HTTP Error|error|exceed|limit|too large|permission|"status"|"message"/i;

function backendBatches(root = ROOT, size = FUNCTION_BATCH) {
  const names = functionNames(root).map((n) => `functions:${n}`);
  const out = [];
  for (let i = 0; i < names.length; i += size) out.push(names.slice(i, i + size));
  out[0].unshift('firestore:rules');
  return out.map((b) => b.join(','));
}

function appSteps(projectId, parts, root = ROOT) {
  const steps = [];
  if (parts.includes('hosting')) steps.push({ args: ['deploy', '--only', 'hosting', '--project', projectId, '--non-interactive'] });
  if (parts.includes('backend')) {
    backendBatches(root).forEach((only, i) => {
      if (i) steps.push({ pause: BATCH_PAUSE_SECONDS });
      steps.push({ args: ['deploy', '--only', only, '--project', projectId, '--non-interactive'], batch: i + 1 });
    });
    // Indexes on their own and only a warning: an index made in the console but
    // missing from firestore.indexes.json makes firebase-tools ask to delete it
    // (never done here: no --force), which must not hold back the functions.
    // So the indexes already in the project are added to the file first
    // (mergeIndexes): nothing is deleted and the new ones still go out.
    steps.push({ mergeIndexes: projectId });
    steps.push({ args: ['deploy', '--only', 'firestore:indexes', '--project', projectId, '--non-interactive'], warnOnly: 'Firestore indexes not deployed — see the log above. If it says an index exists in the project but not in firestore.indexes.json, add that index to the file (npx firebase-tools firestore:indexes --project ' + projectId + ' prints them all). Functions and Firestore rules were deployed.' });
    steps.push({ args: ['deploy', '--only', 'storage', '--project', projectId, '--non-interactive'], warnOnly: 'Storage rules not deployed — see the log above. Functions and Firestore rules were deployed.' });
  }
  return steps;
}

const _indexKey = (x) => JSON.stringify([x.collectionGroup, x.queryScope || 'COLLECTION',
  (x.fields || []).map((f) => [f.fieldPath, f.order || '', f.arrayConfig || '', f.vectorConfig ? 'v' : ''])]);
const _overrideKey = (x) => JSON.stringify([x.collectionGroup, x.fieldPath]);

/**
 * firestore.indexes.json plus every index (and field override) already in the
 * project that the file does not have. The file wins where both have one.
 * @param {{indexes?: object[], fieldOverrides?: object[]}} file
 * @param {{indexes?: object[], fieldOverrides?: object[]}|null} live from `firebase firestore:indexes --json`
 * @return {{merged: object, added: number}}
 */
function mergeIndexes(file, live) {
  const out = { ...(file || {}), indexes: [...((file && file.indexes) || [])], fieldOverrides: [...((file && file.fieldOverrides) || [])] };
  let added = 0;
  const haveI = new Set(out.indexes.map(_indexKey));
  for (const x of (live && live.indexes) || []) {
    if (!x || !x.collectionGroup || haveI.has(_indexKey(x))) continue;
    haveI.add(_indexKey(x)); out.indexes.push(x); added++;
  }
  const haveO = new Set(out.fieldOverrides.map(_overrideKey));
  for (const x of (live && live.fieldOverrides) || []) {
    if (!x || !x.collectionGroup || haveO.has(_overrideKey(x))) continue;
    haveO.add(_overrideKey(x)); out.fieldOverrides.push(x); added++;
  }
  return { merged: out, added };
}

/** The indexes part of `firebase firestore:indexes --json` output, or null. */
function liveIndexes(out) {
  if (!out || typeof out !== 'string') return null;
  try {
    const j = JSON.parse(out.slice(out.indexOf('{')));
    const r = j && j.result ? j.result : j;
    return r && Array.isArray(r.indexes) ? r : null;
  } catch (e) { return null; }
}

/**
 * Sets the bucket's CORS (storage-cors.json). gcloud uses the deploy key when
 * GOOGLE_APPLICATION_CREDENTIALS is set (the workflows), else its own login.
 * @return {string|false} false when it failed
 */
function corsStep(bucket, root, run) {
  const env = process.env.GOOGLE_APPLICATION_CREDENTIALS ? `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE=${JSON.stringify(process.env.GOOGLE_APPLICATION_CREDENTIALS)} ` : '';
  return run('bash', ['-c', `${env}gcloud storage buckets update gs://${bucket} --cors-file=${JSON.stringify(path.join(root, 'storage-cors.json'))} --quiet`], { stream: true, allowFail: true });
}

/** The company's own sales/ERP addresses that are not Firebase's own (*.web.app, *.firebaseapp.com). */
const ownHost = (h) => /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(h) && !/\.(web\.app|firebaseapp\.com)$/.test(h);
function customDomains(t) {
  const d = t.domains || {};
  return [...new Set([d.sales, d.erp].map((h) => String(h || '').toLowerCase().trim()))].filter(ownHost);
}
/** The shop's own address, when it is not the company's main website (the root domain stays where it is). */
function shopDomain(t) {
  const d = t.domains || {};
  const h = String(d.shop || '').toLowerCase().trim();
  return ownHost(h) && h !== String(d.root || '').toLowerCase().trim() && !customDomains(t).includes(h) ? h : '';
}
/** Ask Firebase Hosting to serve host on project pid; it checks the DNS records and issues the certificate itself. */
function addDomain(run, log, pid, host) {
  const r = rest(run, 'POST', `https://firebasehosting.googleapis.com/v1beta1/projects/${pid}/sites/${pid}/customDomains?customDomainId=${host}`, {});
  log(r === false ? `• ${host}: already on ${pid}, or Firebase refused it (Firebase console → Hosting)` : `✔ ${host} added to ${pid}`);
  log(`  DNS for ${host}: A 199.36.158.100 and TXT "hosting-site=${pid}" (no proxy)`);
}

function deploy(id, { only, shopRepo = path.join(__dirname, "..", "..", "stfreshmart"), out = path.join(__dirname, "..", "..", "build"), dryRun = false, log = console.log, run = makeRunner({ dryRun, log }), root = ROOT } = {}) {
  if (!validId(id) && id !== 'sairah') throw new Error(`Not a company id: "${id}"`);
  if (only && !['app', 'shop', 'hosting', 'backend'].includes(only)) throw new Error('--only is app, shop, hosting or backend');
  const t = loadTenant(id);
  const sairah = id === 'sairah';
  const withShop = !sairah && hasShop(t);
  if (only === 'shop' && !sairah && !withShop) throw new Error(`${id} has no website in its plan (add "shop" to its products first)`);
  const kinds = sairah ? ['app'] : only === 'shop' ? ['shop'] : only ? ['app'] : withShop ? ['app', 'shop'] : ['app'];
  if (sairah && only === 'shop') throw new Error('Sairah\'s shop deploys from the shop repository\'s own workflows');
  if (!sairah) {
    for (const kind of kinds) {
      const gaps = missing(t, kind);
      if (gaps.length) throw new Error(`${id}: the profile has no ${kind} Firebase settings yet (${gaps.join(', ')}). Run: node saas/provision.js ${id}`);
    }
  }
  const envPrefix = (env) => (env ? Object.entries(env).map(([k, v]) => `${k}=${JSON.stringify(String(v))}`).join(' ') + ' ' : '');
  const sh = (cmd, cwd, env, opts = {}) => run('bash', ['-c', `cd ${JSON.stringify(cwd)} && ${envPrefix(env)}${cmd}`], { stream: true, ...opts });
  const fb = (args, cwd, opts) => sh([...FIREBASE, ...args].join(' '), cwd, null, opts);
  const warn = (m) => log(process.env.GITHUB_ACTIONS ? `::warning title=Deploy::${m}` : `⚠ ${m}`);

  if (kinds.includes('app')) {
    const pid = t.firebase.app.projectId;
    const parts = only === 'hosting' ? ['hosting'] : only === 'backend' ? ['backend'] : ['hosting', 'backend'];
    let dir;
    if (sairah) {
      // The repository itself, already built and tested by Sairah's workflow.
      dir = root;
      log(`• Sairah: ${parts.join(' + ')} → ${pid} (this repository, as built)`);
      if (parts.includes('hosting') && !dryRun && !fs.existsSync(path.join(dir, 'public', 'js', 'app.min.js'))) throw new Error('Build first (npm run build): public/js/app.min.js is missing');
    } else {
      dir = path.join(out, `${id}-app`);
      log(`• ${id}: Sales App + ERP (${parts.join(' + ')}) → ${pid}`);
      if (!dryRun) {
        fs.rmSync(dir, { recursive: true, force: true });
        const r = rebrand(id, dir);
        if (r.leftovers.length) throw new Error(`Sairah values left in the copy:\n${r.leftovers.join('\n')}`);
        // Never ship a company's app with Sairah's logo: make its pictures first (node saas/icons.js <id>).
        if (r.warnings.some((w) => /No pictures/.test(w))) throw new Error(`${id} has no pictures yet: run node saas/icons.js ${id} (or "SaaS: new company" again) and merge them`);
      } else log(`  $ node saas/rebrand.js ${id} ${dir}`);
      // App Check: the company's own reCAPTCHA Enterprise site key, when it has one (profile security.appCheckSiteKey).
      const acKey = String((t.security && t.security.appCheckSiteKey) || '');
      if (acKey && !/^[A-Za-z0-9_-]{20,64}$/.test(acKey)) throw new Error(`${id}: security.appCheckSiteKey is not a site key`);
      sh('npm ci && npm ci --prefix functions && npm run build', dir, acKey ? { APPCHECK_SITE_KEY: acKey } : undefined);
    }
    const failed = [];
    for (const step of appSteps(pid, parts)) {
      if (step.pause) { run('sleep', [String(step.pause)]); continue; }
      if (step.mergeIndexes) {
        const live = liveIndexes(run('bash', ['-c', `cd ${JSON.stringify(dir)} && ${[...FIREBASE, 'firestore:indexes', '--project', step.mergeIndexes, '--json'].join(' ')}`], { allowFail: true }));
        const file = path.join(dir, 'firestore.indexes.json');
        if (live && !dryRun && fs.existsSync(file)) {
          const { merged, added } = mergeIndexes(JSON.parse(fs.readFileSync(file, 'utf8')), live);
          if (added) { fs.writeFileSync(file, JSON.stringify(merged, null, 2) + '\n'); log(`• Kept ${added} index${added === 1 ? '' : 'es'} already in ${step.mergeIndexes} that firestore.indexes.json does not list (add them to the file to keep them for good).`); }
        }
        continue;
      }
      const ok = fb(step.args, dir, step.warnOnly || step.batch ? { allowFail: true } : {});
      if (ok === false && step.warnOnly) warn(step.warnOnly);
      if (ok === false && step.batch) { failed.push(step); log(`✖ Functions batch ${step.batch} failed — see the log above; carrying on with the rest.`); }
    }
    // Second try for the failed batches, in pieces, after a longer pause.
    const stillFailed = [];
    let rulesFailed = false;
    if (failed.length) {
      log(`• ${failed.length} functions batch${failed.length > 1 ? 'es' : ''} failed; trying again in ${RETRY_PAUSE_SECONDS / 60} minutes, ${RETRY_CHUNK} functions at a time.`);
      run('sleep', [String(RETRY_PAUSE_SECONDS)]);
      let first = true;
      for (const step of failed) {
        let ok = true;
        for (const piece of retryChunks(step.args[2])) {
          if (!first) run('sleep', [String(BATCH_PAUSE_SECONDS)]);
          first = false;
          const args = [...step.args]; args[2] = piece;
          if (piece === 'firestore:rules') {
            const r = sh(`set -o pipefail; ${[...FIREBASE, ...args, '--debug'].join(' ')} 2>&1 | { grep -iE ${JSON.stringify(RULES_DEBUG.source)} || true; } | cut -c1-400`, dir, null, { allowFail: true });
            if (r === false) rulesFailed = true;
            continue;
          }
          if (fb(args, dir, { allowFail: true }) === false) ok = false;
        }
        log(ok ? `✔ Functions batch ${step.batch} deployed on the second try.` : `✖ Functions batch ${step.batch} failed again.`);
        if (rulesFailed && step.batch === 1) log('✖ Firestore rules failed again — Firebase\'s own answer is in the --debug lines above.');
        if (!ok) stillFailed.push(step.batch);
      }
    }
    // The company's own addresses (e.g. sales.rssmart.org) on its hosting site:
    // Firebase checks the DNS records and issues the certificate by itself.
    if (!sairah && parts.includes('hosting')) {
      for (const host of customDomains(t)) addDomain(run, log, pid, host);
    }
    // Staff Chat downloads encrypted files in the browser, which the bucket
    // allows only with a CORS setting (storage-cors.json: GET, any site; the
    // Storage rules still decide who may read).
    if (parts.includes('backend')) {
      const ok = corsStep(t.firebase.app.storageBucket || `${pid}.firebasestorage.app`, root, run);
      if (ok === false) warn(`Storage CORS not set on ${t.firebase.app.storageBucket || pid}: files in Staff Chat may not open in the browser. Give the deploy service account Storage Admin, or run: gcloud storage buckets update gs://${t.firebase.app.storageBucket || pid + '.firebasestorage.app'} --cors-file=storage-cors.json`);
    }
    // The company's plan (modules, staff limit, payment status) → its config/subscription.
    // Sairah has none: everything included.
    if (!sairah) require('./plan.js').setPlan(id, {}, { dryRun, log, run, save: false });
    // RsPOS bought with the plan: link the ERP to its shop (once its functions are live).
    if (!sairah && parts.includes('backend')) require('./pos-link.js').link(t, { dryRun, log, run });
    if (rulesFailed) throw new Error('Firestore rules not deployed, even on a second try: Firebase\'s own answer is in the lines above the "firestore:rules" retry (firebase-tools reports every rules failure as "409 already exists"). ' + (stillFailed.length ? `Functions batch${stillFailed.length > 1 ? 'es' : ''} ${stillFailed.join(', ')} failed too.` : 'The functions were deployed.'));
    if (stillFailed.length) throw new Error(`Functions batch${stillFailed.length > 1 ? 'es' : ''} ${stillFailed.join(', ')} of ${backendBatches(root).length} not deployed, even on a second try (see the log above). The rest were.`);
  }
  if (kinds.includes('shop')) {
    if (!fs.existsSync(path.join(shopRepo, 'package.json'))) throw new Error(`The shop repository is not at ${shopRepo} (--shop-repo)`);
    const dir = path.join(out, `${id}-shop`);
    log(`• ${id}: online shop → ${t.firebase.shop.projectId}`);
    if (!dryRun) {
      fs.rmSync(dir, { recursive: true, force: true });
      const r = rebrand(id, dir, { root: shopRepo });
      if (r.leftovers.length) throw new Error(`Sairah values left in the shop copy:\n${r.leftovers.join('\n')}`);
    } else log(`  $ node saas/rebrand.js ${id} ${dir} ${shopRepo}`);
    sh('npm ci && npm ci --prefix functions && npx next build', dir, shopEnv(t));
    fb(['deploy', '--only', 'hosting,functions,firestore,storage', '--project', t.firebase.shop.projectId, '--non-interactive'], dir);
    const shopHost = shopDomain(t);
    if (shopHost) addDomain(run, log, t.firebase.shop.projectId, shopHost);
  }
  if (dryRun) log('\n(dry run: nothing was deployed)');
  else if (sairah) log(`\n✔ Sairah deployed (${t.firebase.app.projectId})`);
  else log(`\n✔ ${id} deployed:\n  Sales App  https://${t.firebase.app.projectId}.web.app\n  ERP        https://${t.firebase.app.projectId}.web.app/portal${kinds.includes('shop') ? `\n  Shop       https://${t.firebase.shop.projectId}.web.app` : ''}\nThe first person to open the Sales App sets up the owner account. Custom domains (${t.domains.sales}, ${t.domains.erp}, ${t.domains.shop}): Firebase console → Hosting → Add custom domain.`);
}

module.exports = { deploy, customDomains, shopDomain, shopEnv, missing, appSteps, backendTargets, backendBatches, retryChunks, mergeIndexes, RULES_DEBUG, liveIndexes, FUNCTION_BATCH, BATCH_PAUSE_SECONDS, RETRY_PAUSE_SECONDS, RETRY_CHUNK };

if (require.main === module) {
  const argv = process.argv.slice(2);
  const opts = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const eq = a.indexOf('='); const k = eq > 0 ? a.slice(2, eq) : a.slice(2); const v = eq > 0 ? a.slice(eq + 1) : null; opts[k.replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = v != null ? v : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true); }
    else pos.push(a);
  }
  if (!pos[0]) { console.log('Usage: node saas/deploy.js <id> [--only app|shop|hosting|backend] [--shop-repo ../stfreshmart] [--out ../build] [--dry-run]'); process.exit(0); }
  try { deploy(pos[0], { only: opts.only, shopRepo: opts.shopRepo, out: opts.out, dryRun: !!opts.dryRun }); }
  catch (e) { console.error('✖ ' + e.message); process.exit(1); }
}
