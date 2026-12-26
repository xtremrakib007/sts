#!/usr/bin/env node
// ═══════════════ RsSmart live demo: reset the demo company ═══════════════
//   node saas/demo/seed.js <projectId> [--today YYYY-MM-DD] [--dry-run]
//
// Wipes the demo project's data (everything but config/subscription, the plan
// the deploy wrote, and config/rsposLink) and its logins (all but the demo accounts), then writes the
// sample company from saas/demo/data.js the way the apps write it: zone copy
// plus root mirror for outlets, routes, orders and payments; ERP stock as
// items plus an opening stock-ledger entry. The project's Cloud Functions
// then build the ERP's orders, payments and stock movements, as for real data.
//
// Run by the "SaaS: demo" workflow every night, and after each deploy.
// Credentials: GOOGLE_APPLICATION_CREDENTIALS (the platform service account).
// Refuses any project whose company profile is not marked "demo".
'use strict';
const path = require('path');
const fs = require('fs');
const { buildDemo } = require('./data.js');

const ROOT = path.join(__dirname, '..', '..');
// Written by the deploy, not by visitors: config/subscription (the plan) and config/rsposLink.
// Every other setting goes, so a visitor who turns on sign-in codes or changes
// roles does not lock out the next one.
const KEEP_DOCS = new Set(['config/subscription', 'config/rsposLink']);

/** Malaysia's date now. */
function todayMY(now = new Date()) {
  return new Date(now.getTime() + 8 * 3600e3).toISOString().slice(0, 10);
}

/** The demo company's profile for a project id; throws unless it is a demo. */
function demoTenant(projectId) {
  const dir = path.join(__dirname, '..', 'tenants');
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
    const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (t.firebase && t.firebase.app && t.firebase.app.projectId === projectId) {
      if (!t.demo) throw new Error(`${projectId} belongs to ${f}, which is not a demo company. Refusing to wipe it.`);
      return { id: f.slice(0, -5), ...t };
    }
  }
  throw new Error(`No company profile uses the project ${projectId}.`);
}

/** The writes for a reset, as [path, data] pairs in order (pure, for tests and --dry-run). */
function plan(demo, { erpPrefix = 'stsb' } = {}) {
  const sl = require(path.join(ROOT, 'functions', 'stock-ledger.js'));
  const E = (c) => `${erpPrefix}_${c}`;
  const z = demo.zone.id;
  const out = [];
  const mirror = (col, id, data) => {
    out.push([`zones/${z}/${col}/${id}`, data]);
    out.push([`${col}/${id}`, { ...data, _zoneId: z, _zoneName: demo.zone.name }]);
  };
  const strip = ({ docId, id, ...rest }, keepId) => (keepId ? { id, ...rest } : rest);

  out.push([`zones/${z}`, { name: demo.zone.name, createdAt: demo.zone.createdAt, demo: true }]);
  for (const u of demo.users) out.push([`users/${u.uid}`, u]);
  out.push(['config/company', demo.company]);
  out.push([`${E('config')}/company`, { name: demo.company.name, branchName: demo.company.name, phone: demo.company.phone, address: demo.company.address, demo: true }]);
  for (const r of demo.routes) mirror('routes', r.id, strip(r));
  for (const p of demo.products) out.push([`products/${p.id}`, strip(p)]);
  for (const o of demo.outlets) mirror('outlets', o.id, strip(o));

  // ERP stock before any order, so delivered orders find it.
  const nowIso = new Date().toISOString();
  for (const inv of demo.inventory) {
    const { id, opening, left, ...item } = inv;
    const posting = sl.computePosting({
      request: { type: 'opening', invId: id, qty: opening, unitCost: item.costPrice, ref: 'Opening stock (demo)', requestedBy: 'demo-store', requestedByName: 'Mei Ling (Storekeeper)' },
      inventory: { ...item, qty: 0 }, nowIso,
    });
    if (posting.error) throw new Error(`${item.name}: ${posting.error}`);
    out.push([`${E('inventory')}/${id}`, { ...item, ...posting.inventoryPatch }]);
    out.push([`${E('stock_ledger')}/demo-open-${id}`, posting.entry]);
  }

  for (const o of demo.orders) mirror('orders', o.docId, strip(o, true));
  for (const c of demo.collections) mirror('collections', c.docId, strip(c, true));
  return out;
}

// Orders and payments go first: deleting them runs the ERP bridge, which
// releases stock and marks ERP orders deleted. The rest goes once that settles.
const FIRST = ['orders', 'collections', 'zones'];

async function wipe(db, log, only) {
  const cols = (await db.listCollections()).filter((c) => !only || only.includes(c.id));
  for (const c of cols) {
    if (c.id === 'config') {
      for (const d of await c.listDocuments()) if (!KEEP_DOCS.has(d.path)) await db.recursiveDelete(d);
      continue;
    }
    await db.recursiveDelete(c);
    log(`  wiped ${c.id}`);
  }
  return cols.length;
}

async function logins(auth, demo, log) {
  const keep = new Set(demo.users.map((u) => u.uid));
  let token;
  const extra = [];
  do {
    const page = await auth.listUsers(1000, token);
    page.users.forEach((u) => { if (!keep.has(u.uid)) extra.push(u.uid); });
    token = page.pageToken;
  } while (token);
  for (let i = 0; i < extra.length; i += 1000) await auth.deleteUsers(extra.slice(i, i + 1000));
  if (extra.length) log(`  removed ${extra.length} login(s) made during the demo`);
  for (const u of demo.users) {
    const props = { email: u.email, password: demo.password, displayName: u.name, emailVerified: true, disabled: false };
    try { await auth.updateUser(u.uid, props); } catch (e) {
      if (e.code !== 'auth/user-not-found') throw e;
      await auth.createUser({ uid: u.uid, ...props });
    }
    // Sign-out everywhere (someone may have changed the password) and no left-over claims.
    await auth.setCustomUserClaims(u.uid, null);
    await auth.revokeRefreshTokens(u.uid);
  }
  log(`  ${demo.users.length} demo logins ready (password ${demo.password})`);
}

async function main() {
  const args = process.argv.slice(2);
  const projectId = args.find((a) => !a.startsWith('--'));
  const opt = (k) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
  const dry = args.includes('--dry-run');
  if (!projectId) { console.log('Usage: node saas/demo/seed.js <projectId> [--today YYYY-MM-DD] [--dry-run]'); process.exit(1); }
  const tenant = demoTenant(projectId);
  const demo = buildDemo({ today: opt('today') || todayMY() });
  const writes = plan(demo);
  const log = (m) => console.log(m);
  log(`Demo reset for ${tenant.id} (${projectId}), today ${opt('today') || todayMY()}: ${writes.length} documents, ${demo.orders.length} orders, ${demo.collections.length} payments.`);
  if (dry) { log('Dry run: nothing changed.'); return; }

  const admin = require(path.join(ROOT, 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId });
  const db = admin.firestore();
  const auth = admin.auth();

  log('1. Wiping the demo data');
  await wipe(db, log, FIRST);
  log('  waiting 90 s for the ERP to finish with the deleted orders');
  await new Promise((r) => setTimeout(r, 90000));
  await wipe(db, log);
  log('2. Logins');
  await logins(auth, demo, log);
  log('3. Writing the sample company');
  const writer = db.bulkWriter();
  writer.onWriteError((e) => e.failedAttempts < 5);
  // Everything before the orders first, so the ERP bridge finds outlets and stock.
  const firstOrder = writes.findIndex(([p]) => /(^|\/)orders\//.test(p));
  for (const [p, d] of writes.slice(0, firstOrder)) writer.set(db.doc(p), d);
  await writer.flush();
  for (const [p, d] of writes.slice(firstOrder)) writer.set(db.doc(p), d);
  await writer.close();
  log(`Done: ${writes.length} documents. The ERP fills in its orders and stock over the next minutes.`);
}

module.exports = { plan, demoTenant, todayMY, KEEP_DOCS };

if (require.main === module) main().catch((e) => { console.error('✖', e.message); process.exit(1); });
