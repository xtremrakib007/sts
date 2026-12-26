// SaaS stage 8: RsPOS (repository rspos) sold with the platform. RsPOS added
// to a plan on the sign-up page (billed together; its shop created through
// RsPOS's payApi/platform and every payment passed on), the owner console's
// RsPOS shops, and saas/pos.js. RsPOS, Firestore, Stripe, Billplz and GitHub
// are stand-ins.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const B = require('../saas/billing/billing.js');
const prices = require('../saas/prices.json');
const { create } = require('../saas/platform/functions/handlers.js');
const C = require('../saas/console/lib.js');
const P = require('../saas/pos.js');

const SECRET = 'p'.repeat(32);
const RSPOS = 'https://us-central1-rspos-prod.cloudfunctions.net/payApi';

test('prices: RsPOS adds its own price to the plan, in the same currency', () => {
  const base = B.quote(prices, 'pro', 'MY', 'month');
  const withPos = B.quote(prices, 'pro', 'MY', 'month', { pos: true });
  assert.equal(withPos.amount, base.amount + prices.addons.pos.prices.MYR.month);
  assert.equal(withPos.minor, withPos.amount * 100);
  assert.deepEqual([withPos.pos.currency, withPos.pos.plan], ['MYR', prices.addons.pos.plan]);
  assert.equal(base.pos, null);
  assert.equal(B.quote(prices, 'starter', 'IN', 'year', { pos: true }).pos.currency, 'USD', 'RsPOS keeps its books in MYR, SGD, IDR or USD');
  assert.equal(B.signupInput({ id: 'kedai', name: 'Kedai Maju', short: 'KM', country: 'MY', email: 'a@b.my', plan: 'pro', pos: 'true' }, prices).pos, true);
  assert.equal(B.signupInput({ id: 'kedai', name: 'Kedai Maju', short: 'KM', country: 'MY', email: 'a@b.my', plan: 'pro' }, prices).pos, false);
});

test('Stripe: RsPOS\'s own card payments (same Stripe account) are left to RsPOS', () => {
  const ev = { type: 'invoice.paid', data: { object: { subscription_details: { metadata: { product: 'rspos', company: 'f1e2' } }, lines: { data: [{ period: { end: 1 } }] } } } };
  assert.equal(B.stripeAction(ev), null);
  ev.data.object.subscription_details.metadata = { company: 'acme' };
  assert.equal(B.stripeAction(ev).company, 'acme');
  assert.equal(fs.readFileSync(path.join(ROOT, 'saas/platform/functions/billing.js'), 'utf8'), fs.readFileSync(path.join(ROOT, 'saas/billing/billing.js'), 'utf8'));
  assert.equal(fs.readFileSync(path.join(ROOT, 'saas/platform/functions/prices.json'), 'utf8'), fs.readFileSync(path.join(ROOT, 'saas/prices.json'), 'utf8'));
});

function world({ today = '2026-11-21', env = {}, posFails = false } = {}) {
  const docs = new Map();
  const calls = [];
  const db = {
    get: async (p) => (docs.has(p) ? { id: p.split('/')[1], ...docs.get(p) } : null),
    set: async (p, v) => { docs.set(p, JSON.parse(JSON.stringify(v))); },
    update: async (p, v) => { docs.set(p, { ...(docs.get(p) || {}), ...JSON.parse(JSON.stringify(v)) }); },
    del: async (p) => { docs.delete(p); },
    find: async (col, field, value) => { for (const [p, v] of docs) if (p.startsWith(col + '/') && v[field] === value) return { id: p.split('/')[1], ...v }; return null; },
    all: async (col) => [...docs].filter(([p]) => p.startsWith(col + '/')).map(([p, v]) => ({ id: p.split('/')[1], ...v })),
  };
  let n = 0;
  const http = async (url, o) => {
    calls.push({ url, ...o });
    if (url.startsWith(RSPOS)) {
      if (posFails) return { status: 500, json: { error: 'down' } };
      const b = JSON.parse(o.body);
      return { status: 200, json: b.action === 'create' ? { companyId: 'pos-uuid-1', username: b.platformCompany } : { ok: true } };
    }
    if (url.includes('api.stripe.com')) return { status: 200, json: { id: 'cs_' + ++n, url: `https://checkout.stripe.com/c/pay/cs_${n}` } };
    if (url.includes('billplz')) return { status: 200, json: { id: 'bill' + ++n, url: `https://www.billplz-sandbox.com/bills/bill${n}` } };
    if (url.includes('api.github.com')) return { status: 204, json: null };
    return { status: 404 };
  };
  const E = { STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec_t', BILLPLZ_API_KEY: 'bk', BILLPLZ_COLLECTION_ID: 'col', BILLPLZ_X_SIGNATURE: 'xs', BILLPLZ_SANDBOX: 'true', GITHUB_TOKEN: 'gh', SAAS_REPO: 'owner/sts', PUBLIC_URL: 'https://plat.web.app', RSPOS_API_URL: RSPOS, RSPOS_PLATFORM_SECRET: SECRET, ...env };
  const state = { today };
  const h = create({ db, http, env: E, prices, today: () => state.today });
  const pos = () => calls.filter((c) => c.url.startsWith(RSPOS)).map((c) => ({ ...JSON.parse(c.body), secret: c.headers['x-rspos-platform-secret'] }));
  return { h, docs, calls, pos, state };
}
const form = { id: 'kedai', name: 'Kedai Maju Sdn Bhd', short: 'KMS', country: 'MY', email: 'boss@kedai.my', phone: '+60 12-345 6789', plan: 'pro', period: 'month', pos: true };
const billplzSign = (fields, key) => ({ ...fields, x_signature: B.billplzSignature(fields, key) });
const stripeSign = (body, secret, t) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

test('Malaysia + RsPOS: one bill for both; the RsPOS shop is created on trial; payments carry over', async () => {
  const w = world();
  const r = await w.h.signup(form, '1.2.3.4');
  assert.equal(r.status, 200);
  assert.equal(r.json.posUsername, 'kedai');
  const bill = w.calls.find((c) => c.url.includes('billplz'));
  assert.match(bill.body, new RegExp(`amount=${(prices.plans.pro.prices.MYR.month + prices.addons.pos.prices.MYR.month) * 100}`));
  assert.match(decodeURIComponent(bill.body), /RsSmart Pro plan \+ POS/);
  const [mk] = w.pos();
  assert.deepEqual([mk.action, mk.platformCompany, mk.email, mk.currency, mk.plan, mk.trialEnds, mk.secret], ['create', 'kedai', 'boss@kedai.my', 'MYR', prices.addons.pos.plan, '2026-12-05', SECRET]);
  assert.equal(w.docs.get('companies/kedai').posCompanyId, 'pos-uuid-1');
  assert.equal(w.docs.get('companies/kedai').posUsername, 'kedai');

  w.state.today = '2026-12-01';
  await w.h.billplzCallback(billplzSign({ id: w.docs.get('companies/kedai').billplzBillId, paid: 'true', state: 'paid' }, 'xs'));
  assert.deepEqual(w.pos().at(-1), { action: 'set', platformCompany: 'kedai', op: 'paidUntil', until: '2027-01-05', secret: SECRET });

  w.state.today = '2026-12-29';
  assert.deepEqual(await w.h.renewals(), ['kedai']);
  const due = w.pos().at(-1);
  assert.deepEqual([due.op, due.platformCompany], ['due', 'kedai']);
  assert.match(due.payUrl, /^https:\/\/www\.billplz-sandbox\.com\/bills\//);
  const renewal = w.calls.filter((c) => c.url.includes('billplz')).at(-1);
  assert.match(renewal.body, new RegExp(`amount=${(prices.plans.pro.prices.MYR.month + prices.addons.pos.prices.MYR.month) * 100}`), 'renewals include RsPOS');
});

test('Stripe + RsPOS: created when the checkout completes; a failed payment shows Pay now in RsPOS too', async () => {
  const w = world();
  await w.h.signup({ ...form, id: 'rahman', country: 'SG', plan: 'starter' }, '9.9.9.9');
  assert.equal(w.pos().length, 0, 'nothing before the checkout completes');
  const now = Math.floor(Date.now() / 1000);
  const send = (type, object) => { const raw = JSON.stringify({ type, data: { object } }); return w.h.stripeWebhook(raw, stripeSign(raw, 'whsec_t', now)); };
  await send('checkout.session.completed', { metadata: { company: 'rahman' }, customer: 'cus_1', subscription: 'sub_1' });
  assert.deepEqual(w.pos().map((p) => [p.action, p.currency, p.trialEnds]), [['create', 'SGD', '2026-12-05']]);
  await send('invoice.payment_failed', { subscription_details: { metadata: { company: 'rahman' } }, hosted_invoice_url: 'https://invoice.stripe.com/i/x' });
  assert.deepEqual(w.pos().at(-1), { action: 'set', platformCompany: 'rahman', op: 'due', payUrl: 'https://invoice.stripe.com/i/x', secret: SECRET });
  await send('invoice.paid', { subscription_details: { metadata: { company: 'rahman' } }, lines: { data: [{ period: { end: Date.UTC(2027, 0, 5) / 1000 } }] } });
  assert.deepEqual([w.pos().at(-1).op, w.pos().at(-1).until], ['paidUntil', '2027-01-05']);
});

test('without RsPOS, nothing is sent to RsPOS; with RsPOS not set up, adding it is refused', async () => {
  const w = world();
  await w.h.signup({ ...form, pos: false }, '1.2.3.4');
  w.state.today = '2026-12-01';
  await w.h.billplzCallback(billplzSign({ id: w.docs.get('companies/kedai').billplzBillId, paid: 'true', state: 'paid' }, 'xs'));
  assert.equal(w.pos().length, 0);

  const off = world({ env: { RSPOS_PLATFORM_SECRET: 'not-configured' } });
  const r = await off.h.signup(form, '1.2.3.4');
  assert.equal(r.status, 400);
  assert.match(r.json.error, /RsSmart POS cannot be added/);
});

test('RsPOS down: the sign-up still goes through, the error is kept for the console', async () => {
  const w = world({ posFails: true });
  assert.equal((await w.h.signup(form, '1.2.3.4')).status, 200);
  assert.match(w.docs.get('companies/kedai').posError, /RsPOS create: down/);
});

test('owner console: RsPOS shops, stopped first; buttons start "SaaS: RsPOS plan"', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');
  const status = { pos: [
    { id: 'aaaaaa1', name: 'Kedai A', currency: 'MYR', subscription: { status: 'active', plan: 'starter', paidUntil: '2027-01-01T00:00:00Z' } },
    { id: 'bbbbbb2', name: 'Kedai B', currency: 'MYR', subscription: { status: 'trial', plan: 'trial', trialEndsAt: '2026-11-01T00:00:00Z' } },
    { id: 'cccccc3', name: 'Kedai C', currency: 'SGD', subscription: { status: 'active', plan: 'business', paidUntil: '2026-12-05T00:00:00Z' } },
    { id: 'dddddd4', name: 'Kedai D', subscription: { status: 'suspended' } },
    { id: 'eeeeee5', name: 'Rahman', platformCompany: 'rahman', ownerUsername: 'rahman', subscription: { status: 'trial', plan: 'business', trialEndsAt: '2026-12-20T00:00:00Z', billedBy: 'platform', payUrl: 'https://x' } },
    { id: 'ffffff6', name: 'Old shop' },
  ] };
  const rows = C.posRows(status, now);
  assert.deepEqual(rows.map((r) => [r.name, r.state]), [['Kedai D', 'suspended'], ['Kedai B', 'expired'], ['Kedai C', 'grace'], ['Rahman', 'trial'], ['Kedai A', 'active'], ['Old shop', 'active']]);
  assert.deepEqual(rows.map((r) => C.posBadge(r).tone), ['red', 'red', 'amber', 'amber', 'green', 'green']);
  assert.equal(rows[3].username, 'rahman');
  assert.equal(rows[3].billedBy, 'platform');

  const d = C.dispatch('o/r', 'pos', { shop: 'aaaaaa1', op: 'recordPayment', months: '3', plan: 'business' });
  assert.equal(d.path, '/repos/o/r/actions/workflows/saas-pos-plan.yml/dispatches');
  assert.deepEqual(d.body.inputs, { shop: 'aaaaaa1', op: 'recordPayment', months: '3', plan: 'business' });
  assert.deepEqual(C.inputs('pos', { shop: 'aaaaaa1', op: 'extendTrial' }), { shop: 'aaaaaa1', op: 'extendTrial', days: '14' });
  assert.throws(() => C.inputs('pos', { shop: 'aaaaaa1', op: 'recordPayment', months: '0' }), /Months/);
  assert.throws(() => C.inputs('pos', { shop: 'x', op: 'suspend' }), /shop id/);
  assert.throws(() => C.inputs('pos', { shop: 'aaaaaa1', op: 'delete' }), /Unknown/);
  assert.ok(fs.existsSync(path.join(ROOT, '.github/workflows/saas-pos-plan.yml')));
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/saas-pos-plan.yml'), 'utf8');
  for (const op of P.OPS) assert.match(wf, new RegExp(op));
});

test('saas/pos.js: checked calls to RsPOS with the shared secret', async () => {
  assert.deepEqual(P.setBody('aaaaaa1', { op: 'recordPayment', months: '2', plan: 'starter' }), { action: 'set', companyId: 'aaaaaa1', op: 'recordPayment', months: 2, plan: 'starter' });
  assert.deepEqual(P.setBody('aaaaaa1', { op: 'extendTrial' }), { action: 'set', companyId: 'aaaaaa1', op: 'extendTrial', days: 14 });
  assert.throws(() => P.setBody('aaaaaa1', { op: 'recordPayment', months: '40' }), /Months/);
  assert.throws(() => P.setBody('../x', { op: 'suspend' }), /shop id/);
  const seen = [];
  const fetchFn = async (url, o) => { seen.push({ url, ...o }); return { ok: true, status: 200, json: async () => ({ companies: [{ id: 'aaaaaa1' }] }) }; };
  const env = { RSPOS_API_URL: RSPOS, RSPOS_PLATFORM_SECRET: SECRET };
  assert.deepEqual(await P.list({ env, fetchFn }), { shops: [{ id: 'aaaaaa1' }] });
  assert.equal(seen[0].url, `${RSPOS}/platform`);
  assert.equal(seen[0].headers['x-rspos-platform-secret'], SECRET);
  const bad = await P.list({ env: { RSPOS_API_URL: RSPOS, RSPOS_PLATFORM_SECRET: 'short' }, fetchFn });
  assert.match(bad.error, /not set/);
  const denied = await P.list({ env, fetchFn: async () => ({ ok: false, status: 401, json: async () => ({ error: 'not allowed' }) }) });
  assert.match(denied.error, /401: not allowed/);
});

// ───────── Stage 9: auto-link, one login, the company's brand on RsPOS ─────────
const L = require('../saas/pos-link.js');
const R = require('../functions/rspos-link.js');

test('sign-up with RsPOS: the shop is created first, under the company\'s name and logo, and its id goes into the new profile', async () => {
  const w = world();
  await w.h.signup({ ...form, short: 'KMS' }, '1.2.3.4');
  const [mk] = w.pos();
  assert.equal(mk.logoUrl, 'https://kedai-app.web.app/icon-512.png');
  assert.equal(mk.shortName, 'KMS');
  const gh = w.calls.filter((c) => c.url.includes('api.github.com'));
  const iCreate = w.calls.findIndex((c) => c.url.startsWith(RSPOS));
  const iNew = w.calls.findIndex((c) => c.url.includes('saas-new-company.yml'));
  assert.ok(iCreate >= 0 && iCreate < iNew, 'RsPOS shop before the new-company workflow');
  assert.equal(JSON.parse(gh.find((c) => c.url.includes('saas-new-company.yml')).body).inputs.rspos, 'pos-uuid-1:kedai');
  const plain = world();
  await plain.h.signup({ ...form, pos: false }, '1.2.3.4');
  assert.equal(JSON.parse(plain.calls.find((c) => c.url.includes('saas-new-company.yml')).body).inputs.rspos, undefined);
});

test('the profile keeps the RsPOS shop; the new-company workflow passes it on', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/saas-new-company.yml'), 'utf8');
  assert.match(wf, /\n      rspos:/);
  assert.match(wf, /--rspos "\$RSPOS"/);
  const prov = fs.readFileSync(path.join(ROOT, 'saas/provision.js'), 'utf8');
  assert.match(prov, /t\.rspos = \{ companyId/);
  for (const f of ['saas-deploy.yml', 'saas-deploy-all.yml']) {
    const y = fs.readFileSync(path.join(ROOT, '.github/workflows', f), 'utf8');
    assert.match(y, /RSPOS_PROJECT: \$\{\{ vars\.RSPOS_PROJECT \}\}/, f);
    assert.match(y, /RSPOS_APP_URL: \$\{\{ vars\.RSPOS_APP_URL \}\}/, f);
  }
});

test('auto-link: the ERP gets access to RsPOS and its link settings, once', () => {
  const env = { RSPOS_PROJECT: 'rspos-prod', RSPOS_APP_URL: 'https://pos.example.com/' };
  const t = { id: 'kedai', firebase: { app: { projectId: 'kedai-app' } }, rspos: { companyId: 'pos-uuid-1', username: 'kedai' } };
  assert.deepEqual(L.wanted(t, env), { enabled: true, companyId: 'pos-uuid-1', projectId: 'rspos-prod', appUrl: 'https://pos.example.com' });
  assert.equal(L.wanted({ ...t, rspos: undefined }, env), null, 'no RsPOS shop: nothing to link');

  const fake = (current) => {
    const calls = [];
    const run = (cmd, args, o = {}) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gcloud' && args[0] === 'auth') return 'tok';
      if (cmd === 'curl' && !args.includes('PATCH')) return current ? { fields: { enabled: { booleanValue: current.enabled }, companyId: { stringValue: current.companyId }, projectId: { stringValue: current.projectId }, appUrl: { stringValue: current.appUrl }, updatedBy: { stringValue: current.updatedBy || 'saas' } } } : (o.json ? null : false);
      return '';
    };
    return { run, calls };
  };
  const f1 = fake(null);
  assert.equal(L.link(t, { run: f1.run, env, log: () => {} }), 'linked');
  const iam = f1.calls.find((c) => c[0] === 'gcloud' && c[1] === 'projects');
  assert.deepEqual(iam.slice(1, 5), ['projects', 'add-iam-policy-binding', 'rspos-prod', '--member=serviceAccount:kedai-app@appspot.gserviceaccount.com']);
  assert.ok(iam.includes('--role=roles/datastore.user'));
  const patch = f1.calls.find((c) => c.includes('PATCH'));
  assert.match(patch.find((a) => a.startsWith('https://')), /projects\/kedai-app\/databases\/\(default\)\/documents\/stsb_config\/rsposLink\?updateMask\.fieldPaths=enabled/);
  const body = JSON.parse(patch[patch.indexOf('--data') + 1]).fields;
  assert.deepEqual([body.enabled.booleanValue, body.companyId.stringValue, body.projectId.stringValue, body.appUrl.stringValue, body.updatedBy.stringValue], [true, 'pos-uuid-1', 'rspos-prod', 'https://pos.example.com', 'saas']);

  const f2 = fake({ enabled: true, companyId: 'pos-uuid-1', projectId: 'rspos-prod', appUrl: 'https://pos.example.com' });
  assert.equal(L.link(t, { run: f2.run, env, log: () => {} }), 'unchanged');
  assert.ok(!f2.calls.some((c) => c.includes('PATCH')), 'no rewrite (it would start a full sync every deploy)');

  assert.equal(L.needsWrite({ enabled: false, companyId: 'pos-uuid-1', updatedBy: 'uid123' }, L.wanted(t, env)), false, 'switched off by a person: left off');
  assert.equal(L.needsWrite({ enabled: true, companyId: 'other', updatedBy: 'uid123' }, L.wanted(t, env)), true);

  const logs = [];
  assert.match(L.link(t, { run: fake(null).run, env: {}, log: (m) => logs.push(m) }), /set the variable RSPOS_PROJECT/);
  const denied = (cmd, args) => (cmd === 'gcloud' && args[0] === 'projects' ? false : '');
  assert.match(L.link(t, { run: denied, env, log: () => {} }), /Project IAM Admin/);
});

test('deploy links the ERP after the backend is deployed (not on a hosting-only deploy)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'saas/deploy.js'), 'utf8');
  assert.match(src, /if \(!sairah && parts\.includes\('backend'\)\) require\('\.\/pos-link\.js'\)\.link\(t/);
});

test('one login: "Open RsPOS" writes a one-time ticket to RsPOS and opens its /sso page', () => {
  const cfg = R.linkConfig({ enabled: true, companyId: 'pos-uuid-1', projectId: 'rspos-prod', appUrl: 'https://pos.example.com/' });
  assert.equal(cfg.appUrl, 'https://pos.example.com');
  assert.equal(R.ssoProblem(cfg), '');
  assert.match(R.ssoProblem(R.linkConfig({ ...cfg, appUrl: '' })), /web address/);
  assert.match(R.ssoProblem(R.linkConfig({ ...cfg, enabled: false })), /not linked/);
  assert.equal(R.linkConfig({ appUrl: 'javascript:alert(1)' }).appUrl, '');
  const doc = R.ssoTicketDoc('u1', { email: 'Boss@Kedai.MY', name: 'Boss', role: 'super_admin' }, cfg, 1000, 'kedai-app');
  assert.deepEqual(doc, { companyId: 'pos-uuid-1', stsbUid: 'u1', stsbProject: 'kedai-app', email: 'boss@kedai.my', name: 'Boss', stsbRole: 'super_admin', createdAtMs: 1000, expiresAtMs: 1000 + R.SSO_TTL_MS });
  const t = 'a'.repeat(64);
  assert.equal(R.ssoUrl(cfg, t), `https://pos.example.com/sso#t=${t}`, 'the ticket travels in the URL fragment');

  const idx = fs.readFileSync(path.join(ROOT, 'functions/index.js'), 'utf8');
  const fn = idx.slice(idx.indexOf('exports.rsposSso'), idx.indexOf('exports.rsposSyncProduct'));
  assert.match(fn, /verifyIdToken\(m\[1\], true\)/, 'checks the login (and that it is not revoked)');
  assert.match(fn, /sso\.canUseShopSso\(u\)/, 'only active staff roles');
  assert.match(fn, /ssoTickets\/\$\{ticket\}/);
  assert.ok(JSON.parse(fs.readFileSync(path.join(ROOT, 'firebase.json'), 'utf8')).hosting.rewrites.some((r) => r.source === '/api/rspos-sso' && r.function === 'rsposSso'));
  const portal = fs.readFileSync(path.join(ROOT, 'public/portal/index.html'), 'utf8');
  assert.match(portal, /window\.openRspos = async function/);
  assert.match(portal, /data-rspos-open/);
});
