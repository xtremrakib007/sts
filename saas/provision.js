#!/usr/bin/env node
// ═══════════════ SaaS stage 2: set up a new company's Firebase projects ═══════════════
// Each company has two Google Cloud / Firebase projects: one for the Sales
// App + ERP ("<id>-app") and one for its online shop ("<id>-shop").
//
//   node saas/provision.js new <id> --name "Demo Niaga Sdn Bhd" --short DNSB --country BD [--app-id com.demoniaga.sales]
//        writes saas/tenants/<id>.json (the company's profile) with what is known
//   node saas/provision.js <id> [--dry-run]
//        creates both projects, links billing, turns on the services, creates
//        Firestore, Auth (email + password) and Storage, registers the web and
//        Android apps, and writes their settings into the profile
//
// Every step first checks whether it is already done, so running it again
// after a failure carries on where it stopped. --dry-run prints the commands
// without running anything.
//
// Needs: gcloud and firebase-tools, signed in as the platform service account
// (GOOGLE_APPLICATION_CREDENTIALS) with Project Creator and Billing Account
// User, and SAAS_BILLING_ACCOUNT (e.g. 0X0X0X-0X0X0X-0X0X0X). GitHub Actions
// runs it for you: Actions → "SaaS: new company" (see saas/README.md).
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const TENANTS = path.join(__dirname, 'tenants');
// Where a company's data is kept (Firestore and Storage): chosen at sign-up
// or with --region; by country when not chosen. Fixed once the project is made.
const REGION = 'asia-southeast1';
const REGIONS = {
  'asia-southeast1': 'Singapore', 'asia-south1': 'India (Mumbai)', 'europe-west1': 'European Union (Belgium)',
  'europe-west3': 'European Union (Frankfurt)', 'europe-west2': 'United Kingdom (London)', 'us-central1': 'United States (Iowa)',
  'australia-southeast1': 'Australia (Sydney)', 'me-central2': 'Saudi Arabia (Dammam)', 'asia-northeast1': 'Japan (Tokyo)',
};
const EU = ['AT', 'BE', 'BG', 'CY', 'CZ', 'DE', 'DK', 'EE', 'ES', 'FI', 'FR', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LU', 'LV', 'MT', 'NL', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK', 'NO', 'IS', 'CH'];
/** The region for a country when none was chosen. */
function regionFor(country) {
  const c = String(country || '').toUpperCase();
  if (c === 'IN') return 'asia-south1';
  if (EU.includes(c)) return 'europe-west1';
  if (c === 'GB') return 'europe-west2';
  if (c === 'US' || c === 'CA') return 'us-central1';
  if (c === 'AU' || c === 'NZ') return 'australia-southeast1';
  if (c === 'SA' || c === 'AE' || c === 'QA' || c === 'KW' || c === 'BH' || c === 'OM') return 'me-central2';
  if (c === 'JP' || c === 'KR') return 'asia-northeast1';
  return REGION;
}
const regionOf = (t) => (REGIONS[t.dataRegion] ? t.dataRegion : REGION);
const FIREBASE = ['npx', '--yes', 'firebase-tools@13.29.1'];
const APIS = [
  'firebase.googleapis.com', 'firestore.googleapis.com', 'cloudfunctions.googleapis.com', 'cloudbuild.googleapis.com',
  'artifactregistry.googleapis.com', 'run.googleapis.com', 'eventarc.googleapis.com', 'pubsub.googleapis.com',
  'cloudscheduler.googleapis.com', 'secretmanager.googleapis.com', 'identitytoolkit.googleapis.com',
  'firebasestorage.googleapis.com', 'storage.googleapis.com', 'fcm.googleapis.com', 'firebasehosting.googleapis.com',
];

/** Lower-case letters, digits and dashes; 3–20 characters (project ids add "-app"/"-shop"). */
const validId = (id) => /^[a-z][a-z0-9-]{2,19}$/.test(id) && !id.endsWith('-');

const B = require('./billing/billing.js');
/** Does the company have its own website (the shop project)? Profiles without modules (older ones) do. */
const hasShop = (t) => !Array.isArray(t.modules) || t.modules.includes('shop');
const readPrices = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'prices.json'), 'utf8')); } catch (e) { return {}; } };

/**
 * Where new projects go in Google Cloud. A service account cannot create a project
 * without a parent: the folder (SAAS_FOLDER) or the organisation (SAAS_ORG), both
 * numbers from Google Cloud → IAM & Admin → Settings / Manage resources.
 */
function parentArgs(env) {
  const folder = String(env.SAAS_FOLDER || '').trim(), org = String(env.SAAS_ORG || '').trim();
  if (folder && !/^\d{6,20}$/.test(folder)) throw new Error('SAAS_FOLDER is the folder number, e.g. 123456789012');
  if (org && !/^\d{6,20}$/.test(org)) throw new Error('SAAS_ORG is the organisation number, e.g. 123456789012');
  return folder ? [`--folder=${folder}`] : org ? [`--organization=${org}`] : [];
}

// ───────── A new company's profile ─────────
function newTenant(id, o) {
  if (!validId(id)) throw new Error('Company id: 3–20 lower-case letters, digits or dashes, starting with a letter (e.g. "demoniaga")');
  const f = path.join(TENANTS, `${id}.json`);
  if (fs.existsSync(f)) throw new Error(`saas/tenants/${id}.json already exists`);
  const name = String(o.name || '').trim();
  const short = String(o.short || '').trim().toUpperCase();
  if (!name || !short) throw new Error('--name "Company Sdn Bhd" and --short ABC are needed');
  const word = name.split(/\s+/)[0];
  const domain = o.domain || `${id}.com`;
  const t = {
    id, status: 'setup',
    company: { legalName: name, name: name.replace(/\s+(Sdn\.? Bhd\.?|Ltd\.?|Limited|Pvt\.? Ltd\.?|Pte\.? Ltd\.?|Co\.?,? Ltd\.?)$/i, ''), nameWord: word, shortName: short, shortAliases: [], shopName: String(o.shopName || '').trim().slice(0, 40) || `${name.replace(/\s+(Sdn\.? Bhd\.?|Ltd\.?|Limited|Pvt\.? Ltd\.?|Pte\.? Ltd\.?)$/i, '')} Online`, region: o.region || '', place: o.place || '' },
    android: { appId: o.appId || `com.${id.replace(/-/g, '')}.sales`, appName: short },
    firebase: { app: { projectId: `${id}-app` }, shop: { projectId: `${id}-shop` } },
    domains: { root: domain, sales: `sales.${domain}`, erp: `erp.${domain}`, shop: `www.${domain}`, customerEmail: `customer.${domain}` },
    modules: ['sales', 'erp', 'hr', 'shop'],
    plan: { id: o.plan || 'pro', userLimit: Number(o.users) || 30 },
    invoice: { name: name.toUpperCase(), branchName: '', address: '', phone: '', email: '', chequePayee: name.toUpperCase(), bankAcc: '', bankName: '' },
    contact: { email: o.email || `admin@${domain}`, address: o.address || '', ...(/^\+?[\d\s()-]{8,20}$/.test(String(o.phone || '')) ? { phone: String(o.phone).trim() } : {}) },
    locale: { country: (o.country || 'MY').toUpperCase(), ...(o.language ? { language: String(o.language) } : {}) },
  };
  // A plan from saas/prices.json sets the modules and staff limit (stage 6 sign-ups).
  const prices = readPrices();
  const priced = (prices.plans || {})[t.plan.id];
  if (priced) { t.modules = [...priced.modules]; if (!o.users) t.plan.userLimit = priced.userLimit; }
  // A package from the package builder: "sales+erp+whatsapp" or "erp+pos:40" (40 staff).
  const pkg = !priced && B.parsePackage(t.plan.id);
  if (!priced && t.plan.id && !pkg) throw new Error(`--plan is a plan from saas/prices.json (${Object.keys(prices.plans || {}).join(', ')}) or products joined by + (${B.PRODUCT_ORDER.join(', ')})`);
  if (pkg) {
    t.products = pkg.products;
    t.modules = [...new Set(pkg.products.flatMap((x) => B.PRODUCT_MODULES[x]))];
    const included = pkg.products.reduce((a, x) => a + (Number(((prices.products || {})[x] || {}).users) || 0), 0);
    if (!o.users) t.plan.userLimit = Math.max(included, pkg.staff || 0) || 10;
    // No Android Sales App without the Sales App; no website project without the website.
    if (!t.modules.includes('shop')) delete t.firebase.shop;
  }
  // The ERP's starting language (default: by country, js/i18n.js forCountry).
  if (o.language && !['en', 'ms', 'bn', 'hi', 'ur', 'ne', 'th'].includes(String(o.language))) throw new Error('--language is en, ms, bn, hi, ur, ne or th');
  if (o.region && !REGIONS[o.region]) throw new Error(`--region is one of ${Object.keys(REGIONS).join(', ')}`);
  t.dataRegion = o.region || regionFor(t.locale.country);
  if (o.color) { if (!/^#[0-9a-f]{6}$/i.test(o.color)) throw new Error('--color is like #16a34a'); t.company.color = o.color.toLowerCase(); }
  if (o.due) { if (!/^\d{4}-\d{2}-\d{2}$/.test(o.due)) throw new Error('--due is a date like 2026-12-01'); t.plan.status = 'active'; t.plan.dueDate = o.due; }
  if (o.payUrl) { if (!/^https:\/\//.test(o.payUrl)) throw new Error('--pay-url must start with https://'); t.plan.payUrl = o.payUrl; }
  // RsPOS bought with the plan (stage 9): "<shop id>[:<owner username>]"; deploy.js links the ERP to it.
  if (o.rspos) {
    const [companyId, username = ''] = String(o.rspos).split(':');
    if (!/^[\w-]{6,128}$/.test(companyId) || (username && !/^[a-z0-9._-]{3,30}$/.test(username))) throw new Error('--rspos is "<RsPOS shop id>[:<username>]"');
    t.rspos = { companyId, ...(username ? { username } : {}) };
  }
  if (!t.company.place) delete t.company.place;
  if (!t.company.region) delete t.company.region;
  fs.writeFileSync(f, JSON.stringify(t, null, 2) + '\n');
  return t;
}

// ───────── Running commands ─────────
/** Runs a command and returns its output; in dry-run, prints it and returns ''. */
function makeRunner({ dryRun, log = console.log } = {}) {
  // stream: show the command's output as it runs (long builds and deploys).
  return (cmd, args, { allowFail, json, stream } = {}) => {
    const shown = [cmd, ...args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
    if (dryRun) { log(`  $ ${shown}`); return json ? null : ''; }
    try {
      const out = execFileSync(cmd, args, { encoding: 'utf8', stdio: stream ? ['ignore', 'inherit', 'inherit'] : ['ignore', 'pipe', 'pipe'], maxBuffer: 20 * 1024 * 1024 });
      if (stream) return '';
      return json ? JSON.parse(out) : out;
    } catch (e) {
      if (allowFail) return json ? null : false;
      throw new Error(`${shown}\n${(e.stderr || e.message || '').toString().trim()}`);
    }
  };
}

/** Google REST call with the signed-in account's token (gcloud). */
function rest(run, method, url, body) {
  const token = String(run('gcloud', ['auth', 'print-access-token']) || '').trim();
  const args = ['-sS', '-f', '-X', method, url, '-H', `Authorization: Bearer ${token || '$TOKEN'}`, '-H', 'Content-Type: application/json'];
  if (body) args.push('--data', JSON.stringify(body));
  return run('curl', args, { allowFail: true });
}

/**
 * Add Firebase to Google Cloud project pid with the Firebase API, waiting for
 * it to finish. Throws with Google's own reason (and what to do) on failure.
 */
function addFirebase(run, pid, { tries = 60 } = {}) {
  const token = String(run('gcloud', ['auth', 'print-access-token']) || '').trim();
  const call = (method, url, body) => {
    const args = ['-sS', '-X', method, url, '-H', `Authorization: Bearer ${token}`, '-H', 'Content-Type: application/json'];
    if (body) args.push('--data', JSON.stringify(body));
    const out = run('curl', args, { allowFail: true });
    try { return JSON.parse(out || '{}'); } catch (e) { return { error: { message: String(out || 'no answer') } }; }
  };
  const fail = (err) => {
    const why = `${err.status || err.code || ''} ${err.message || ''}`.trim();
    const hint = /SERVICE_DISABLED|has not been used|is disabled/i.test(why)
      ? ' → In Google Cloud, open the project named in the message, APIs & Services → enable "Firebase Management API", then run this again.'
      : /PERMISSION_DENIED|permission/i.test(why)
        ? ' → Give the platform service account the role "Firebase Admin" (organisation IAM) and run this again.'
        : /terms of service|ToS/i.test(why) ? ' → Open console.firebase.google.com once with the owner account and accept the Firebase terms, then run this again.' : '';
    throw new Error(`Firebase could not be added to ${pid}: ${why}${hint}`);
  };
  let op = call('POST', `https://firebase.googleapis.com/v1beta1/projects/${pid}:addFirebase`, {});
  if (op.error) {
    if (op.error.status === 'ALREADY_EXISTS' || op.error.code === 409) return;
    fail(op.error);
  }
  const name = op.name;
  for (let i = 0; name && !op.done && i < tries; i++) {
    run('sleep', ['5']);
    op = call('GET', `https://firebase.googleapis.com/v1beta1/${name}`);
  }
  if (op.error) fail(op.error);
  if (name && !op.done) throw new Error(`Firebase is still being added to ${pid}: run this again in a few minutes.`);
}

// ───────── The steps for one project ─────────
/**
 * Set up one Firebase project. kind: 'app' (Sales App + ERP, with the
 * Android app) or 'shop'. Returns the settings to keep in the profile.
 */
function setupProject(t, kind, run, { billing, log = console.log }) {
  const pid = t.firebase[kind].projectId;
  const fb = (args, o) => run(FIREBASE[0], [...FIREBASE.slice(1), ...args], o);
  const label = `${t.company.shortName} ${kind === 'app' ? 'Sales App' : 'Shop'}`;
  const step = (name) => log(`• ${pid}: ${name}`);

  step('project');
  if (!run('gcloud', ['projects', 'describe', pid, '--format=value(projectId)'], { allowFail: true })) {
    run('gcloud', ['projects', 'create', pid, `--name=${label}`.slice(0, 37), ...parentArgs(process.env)]);
  }
  step('billing');
  // A project that already has billing (linked by hand in Google Cloud, e.g. when the
  // platform's billing account is full) keeps it.
  const paid = String(run('gcloud', ['billing', 'projects', 'describe', pid, '--format=value(billingEnabled)'], { allowFail: true }) || '').trim();
  if (/^true$/i.test(paid)) log(`  ${pid} already has billing: kept`);
  else run('gcloud', ['billing', 'projects', 'link', pid, `--billing-account=${billing}`]);
  step('services');
  run('gcloud', ['services', 'enable', ...APIS, `--project=${pid}`]);
  step('Firebase');
  if (!fb(['apps:list', '--project', pid, '--json'], { allowFail: true })) {
    // firebase-tools hides the reason when this fails (only "✖ Adding Firebase
    // resources"); then the Firebase API itself, which says why.
    if (fb(['projects:addfirebase', pid, '--non-interactive'], { allowFail: true }) === false) addFirebase(run, pid);
  }
  step('Firestore');
  if (!run('gcloud', ['firestore', 'databases', 'describe', '--database=(default)', `--project=${pid}`, '--format=value(name)'], { allowFail: true })) {
    run('gcloud', ['firestore', 'databases', 'create', `--location=${regionOf(t)}`, `--project=${pid}`]);
  }
  step('Auth (email + password)');
  rest(run, 'POST', `https://identitytoolkit.googleapis.com/v2/projects/${pid}/identityPlatform:initializeAuth`);
  rest(run, 'PATCH', `https://identitytoolkit.googleapis.com/admin/v2/projects/${pid}/config?updateMask=signIn.email`,
    { signIn: { email: { enabled: true, passwordRequired: true } } });
  step('Storage');
  const bucket = `${pid}.firebasestorage.app`;
  const hasBucket = () => run('gcloud', ['storage', 'buckets', 'describe', `gs://${bucket}`, `--project=${pid}`, '--format=value(name)'], { allowFail: true });
  if (!hasBucket()) {
    // Only Firebase may make a <project>.firebasestorage.app bucket (Google refuses
    // gcloud: "another user owns the domain"): ask Firebase for the default bucket.
    rest(run, 'POST', `https://firebasestorage.googleapis.com/v1alpha/projects/${pid}/defaultBucket`, { location: regionOf(t), storageClass: 'REGIONAL' });
    if (!hasBucket()) run('gcloud', ['storage', 'buckets', 'create', `gs://${bucket}`, `--location=${regionOf(t)}`, `--project=${pid}`, '--uniform-bucket-level-access']);
  }
  rest(run, 'POST', `https://firebasestorage.googleapis.com/v1beta/projects/${pid}/buckets/${bucket}:addFirebase`, {});

  step('apps');
  const apps = fb(['apps:list', '--project', pid, '--json'], { allowFail: true, json: true });
  const list = (apps && apps.result) || [];
  const find = (platform) => list.find((a) => a.platform === platform);
  const appIdOf = (r) => (r && (r.result || r).appId) || '';
  let web = find('WEB');
  if (!web) web = { appId: appIdOf(fb(['apps:create', 'WEB', label, '--project', pid, '--json'], { json: true })) };
  const cfg = (fb(['apps:sdkconfig', 'WEB', web.appId, '--project', pid, '--json'], { json: true }) || {}).result || {};
  const sdk = cfg.sdkConfig || cfg;
  const out = {
    projectId: pid, projectNumber: String(sdk.messagingSenderId || ''), apiKey: sdk.apiKey || '', authDomain: sdk.authDomain || `${pid}.firebaseapp.com`,
    storageBucket: sdk.storageBucket || bucket, messagingSenderId: String(sdk.messagingSenderId || ''), webAppId: sdk.appId || web.appId || '',
  };
  if (sdk.measurementId) out.measurementId = sdk.measurementId;
  if (kind === 'app') {
    let android = find('ANDROID');
    if (!android) android = { appId: appIdOf(fb(['apps:create', 'ANDROID', label, '--package-name', t.android.appId, '--project', pid, '--json'], { json: true })) };
    const gs = (fb(['apps:sdkconfig', 'ANDROID', android.appId, '--project', pid, '--json'], { json: true }) || {}).result || {};
    let file = gs.fileContents ? JSON.parse(gs.fileContents) : gs;
    const client = ((file && file.client) || [])[0] || {};
    out.androidAppId = android.appId || (client.client_info || {}).mobilesdk_app_id || '';
    out.androidApiKey = ((client.api_key || [])[0] || {}).current_key || out.apiKey;
  }
  return out;
}

/** Set up both projects and save their settings in the company's profile. */
function provision(id, { only, dryRun = false, log = console.log, run = makeRunner({ dryRun, log }), billing = process.env.SAAS_BILLING_ACCOUNT, save = true } = {}) {
  if (only && !['app', 'shop'].includes(only)) throw new Error('--only is app or shop');
  if (!validId(id) && id !== 'sairah') throw new Error(`Not a company id: "${id}"`);
  const f = path.join(TENANTS, `${id}.json`);
  if (!fs.existsSync(f)) throw new Error(`No company profile: saas/tenants/${id}.json (make it with: node saas/provision.js new ${id} --name … --short …)`);
  if (id === 'sairah') throw new Error('Sairah Trading already has its projects (stfm-sales, stfreshperak)');
  if (!billing && !dryRun) throw new Error('Set SAAS_BILLING_ACCOUNT to the billing account id (e.g. 0X0X0X-0X0X0X-0X0X0X)');
  const t = JSON.parse(fs.readFileSync(f, 'utf8'));
  // The website's project only when the company bought the website.
  // --only: one of the two (e.g. the shop first, while Google has no room for the app's project yet).
  if (only === 'shop' && !hasShop(t)) throw new Error(`${id} has no website in its plan (add "shop" to its modules first)`);
  for (const kind of only ? [only] : hasShop(t) ? ['app', 'shop'] : ['app']) {
    t.firebase[kind] = { ...t.firebase[kind], ...setupProject(t, kind, run, { billing: billing || 'BILLING_ACCOUNT', log }) };
  }
  // Ready (deployed on every merge) once every project it needs is set up.
  const made = (kind) => ['projectId', 'apiKey', 'webAppId', 'messagingSenderId'].every((k) => (t.firebase[kind] || {})[k]);
  if (t.status === 'setup' && made('app') && (!hasShop(t) || made('shop'))) t.status = 'ready';
  if (save && !dryRun) fs.writeFileSync(f, JSON.stringify(t, null, 2) + '\n');
  log(dryRun ? '\n(dry run: nothing was created)' : `\n✔ ${id}: ${hasShop(t) ? 'both projects are' : 'its project is'} ready — saas/tenants/${id}.json has their settings. Next: node saas/deploy.js ${id}`);
  return t;
}

/**
 * The brand from the sign-up (GET <platform>/api/brand/<id>): the colour goes in the
 * profile and the logo in saas/tenants/<id>/logo.png, for saas/icons.js. Nothing there → nothing changes.
 */
async function fetchBrand(id, base, { fetchFn = globalThis.fetch, log = console.log } = {}) {
  if (!validId(id)) throw new Error(`Not a company id: "${id}"`);
  if (!/^https:\/\/[a-z0-9.-]+$/i.test(String(base || ''))) { log('• brand: no platform address (SAAS_PLATFORM_URL); the pictures use the short name'); return null; }
  const f = path.join(TENANTS, `${id}.json`);
  const t = JSON.parse(fs.readFileSync(f, 'utf8'));
  let b = null;
  try { const r = await fetchFn(`${base}/api/brand/${id}`); b = r.ok ? await r.json() : null; } catch (e) { b = null; }
  if (!b) { log('• brand: none saved at sign-up'); return null; }
  if (/^#[0-9a-f]{6}$/i.test(b.color || '')) t.company.color = b.color.toLowerCase();
  // The data region chosen at sign-up, only while the projects are not made yet.
  if (REGIONS[b.region] && t.status === 'setup') t.dataRegion = b.region;
  fs.writeFileSync(f, JSON.stringify(t, null, 2) + '\n');
  const m = /^data:image\/png;base64,([A-Za-z0-9+/]+=*)$/.exec(String(b.logo || ''));
  let logo = false;
  if (m) {
    const png = Buffer.from(m[1], 'base64');
    if (png.length > 8 && png.length <= 300 * 1024 && png.slice(1, 4).toString() === 'PNG') {
      fs.mkdirSync(path.join(TENANTS, id), { recursive: true });
      fs.writeFileSync(path.join(TENANTS, id, 'logo.png'), png);
      logo = true;
    } else log('• brand: the logo is not a PNG up to 300 KB; left out');
  }
  log(`• brand: colour ${t.company.color || 'default'}${logo ? ', logo' : ''}; data in ${REGIONS[regionOf(t)]}`);
  return { color: t.company.color || '', logo, region: regionOf(t) };
}

module.exports = { rest, addFirebase, parentArgs, newTenant, provision, setupProject, makeRunner, validId, APIS, hasShop, fetchBrand, REGIONS, regionFor, regionOf };

// ───────── Command line ─────────
if (require.main === module) {
  const argv = process.argv.slice(2);
  const opts = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('='); const k = eq > 0 ? a.slice(2, eq) : a.slice(2); const v = eq > 0 ? a.slice(eq + 1) : null;
      const key = k.replace(/-([a-z])/g, (m, c) => c.toUpperCase());
      opts[key] = v != null ? v : (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    } else pos.push(a);
  }
  try {
    if (pos[0] === 'brand') {
      fetchBrand(pos[1], process.env.SAAS_PLATFORM_URL).catch((e) => { console.error('✖ ' + e.message); process.exit(1); });
    } else if (pos[0] === 'new') {
      const t = newTenant(pos[1], opts);
      console.log(`✔ saas/tenants/${t.id}.json written. Check it (domains, app id, country), add pictures in saas/tenants/${t.id}/files/ (node saas/icons.js ${t.id}), then: node saas/provision.js ${t.id}`);
    } else if (pos[0]) {
      provision(pos[0], { only: typeof opts.only === 'string' ? opts.only : undefined, dryRun: !!opts.dryRun });
    } else {
      console.log('Usage:\n  node saas/provision.js new <id> --name "Company Sdn Bhd" --short ABC --country MY [--shop-name "MYMART"] [--app-id com.x.sales] [--domain x.com] [--plan starter|pro|business|sales+erp+whatsapp[:staff]] [--color #16a34a] [--region europe-west1] [--language ms] [--email a@x.com] [--phone 012-345 6789] [--due YYYY-MM-DD] [--pay-url https://…] [--rspos <shop id>[:<username>]]\n  node saas/provision.js <id> [--only app|shop] [--dry-run]');
    }
  } catch (e) { console.error('✖ ' + e.message); process.exit(1); }
}
