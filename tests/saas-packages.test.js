// SaaS: the package builder. A company buys any of five products (Sales App,
// ERP, website, POS, WhatsApp automation): one, some or all, with a bundle
// discount, under its registered name, colour and logo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const B = require('../saas/billing/billing.js');
const Plan = require('../js/plan.js');
const prices = require('../saas/prices.json');
const { create } = require('../saas/platform/functions/handlers.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('five products, each with a price in every currency and the staff it includes', () => {
  assert.deepEqual(Object.keys(prices.products), B.PRODUCT_ORDER);
  assert.deepEqual(Object.keys(Plan.PRODUCTS), B.PRODUCT_ORDER, 'the apps and the billing agree on the products');
  for (const [id, p] of Object.entries(prices.products)) {
    assert.ok(p.name && p.users > 0, id);
    for (const cur of ['MYR', 'SGD', 'INR', 'USD']) assert.ok(p.prices[cur].month > 0 && p.prices[cur].year > 0, `${id} ${cur}`);
    assert.deepEqual(B.PRODUCT_MODULES[id], Plan.PRODUCTS[id].modules, `${id}: same modules`);
    for (const m of Plan.PRODUCTS[id].modules) assert.ok(Plan.MODULES[m], m);
  }
  for (const cur of ['MYR', 'SGD', 'INR', 'USD']) assert.ok(prices.seat[cur].month > 0, `seat ${cur}`);
  assert.equal(read('saas/platform/functions/prices.json'), read('saas/prices.json'), 'the platform copy is in step');
  assert.equal(read('saas/platform/functions/billing.js'), read('saas/billing/billing.js'));
});

test('package ids: any order, unknown products refused, staff after a colon', () => {
  assert.deepEqual(B.parsePackage('whatsapp+sales'), { products: ['sales', 'whatsapp'], id: 'sales+whatsapp', staff: 0 });
  assert.deepEqual(B.parsePackage('erp+pos:40'), { products: ['erp', 'pos'], id: 'erp+pos', staff: 40 });
  assert.deepEqual(B.parsePackage('shop').products, ['shop'], 'one product alone');
  for (const bad of ['pro', 'crm+erp', '', '+', 'erp:abc', 'erp:12345']) assert.equal(B.parsePackage(bad), null, bad);
});

test('price: the products, less the bundle discount, plus extra staff', () => {
  const one = B.quote(prices, 'erp', 'MY', 'month');
  assert.deepEqual([one.amount, one.discountPct, one.userLimit, one.provider, one.modules], [299, 0, 10, 'billplz', ['erp', 'hr']]);
  const three = B.quote(prices, 'whatsapp+sales+erp', 'MY', 'month');
  assert.equal(three.list, 199 + 299 + 99);
  assert.equal(three.discountPct, 15);
  assert.equal(three.amount, Math.round((597 * 0.85) * 100) / 100);
  assert.equal(three.name, 'RsSmart Sales + ERP + WhatsApp Automation', 'the brand once');
  assert.deepEqual(three.modules, ['sales', 'erp', 'hr', 'whatsapp']);
  assert.equal(three.userLimit, 22, 'the staff the products include');
  const all = B.quote(prices, 'sales+erp+shop+pos+whatsapp', 'US', 'year');
  assert.equal(all.currency, 'USD');
  assert.equal(all.discountPct, 25);
  assert.ok(all.pos && all.pos.currency === 'USD', 'POS in the package: its RsPOS shop is made with it');
  const more = B.quote(prices, 'sales+erp:50', 'SG', 'month');
  assert.deepEqual([more.extraStaff, more.seat, more.seats, more.userLimit, more.planId], [30, 5, 150, 50, 'sales+erp:50']);
  assert.equal(more.amount, Math.round(((69 + 99) * 0.9 + 150) * 100) / 100);
  assert.equal(B.quote(prices, 'sales+erp:5', 'SG', 'month').userLimit, 20, 'fewer than included: the included number');
  assert.throws(() => B.quotePackage(prices, 'erp', 'MY', 'month', { staff: 99999 }), /Staff/);
  assert.equal(B.quote(prices, 'pro', 'MY', 'month').amount, 499, 'the ready-made plans still work');
  assert.ok(B.quote(prices, 'pro', 'MY', 'month').modules.includes('whatsapp'), 'they keep WhatsApp, as before');
});

test('the sign-up form: products picked, staff, brand colour', () => {
  const base = { id: 'rahman', name: 'Rahman Traders Ltd', short: 'rtl', country: 'bd', email: 'a@r.com.bd' };
  const s = B.signupInput({ ...base, products: ['pos', 'erp'], staff: '25', color: '#1E40AF' }, prices);
  assert.deepEqual([s.plan, s.products, s.pos, s.color, s.quote.userLimit], ['erp+pos:25', ['erp', 'pos'], true, '#1e40af', 25]);
  assert.equal(B.signupInput({ ...base, products: 'shop,whatsapp' }, prices).plan, 'shop+whatsapp');
  assert.equal(B.signupInput({ ...base, products: ['erp'], color: 'red' }, prices).color, '', 'only #rrggbb');
  assert.throws(() => B.signupInput({ ...base, products: [] }, prices), /at least one product/);
  assert.throws(() => B.signupInput({ ...base, products: ['crm'] }, prices), /at least one product/);
});

function world(env = {}) {
  const docs = new Map();
  const calls = [];
  const db = {
    get: async (p) => (docs.has(p) ? { id: p.split('/')[1], ...docs.get(p) } : null),
    set: async (p, v) => { docs.set(p, JSON.parse(JSON.stringify(v))); },
    update: async (p, v) => { docs.set(p, { ...(docs.get(p) || {}), ...JSON.parse(JSON.stringify(v)) }); },
    del: async (p) => { docs.delete(p); },
    find: async () => null,
    all: async (col) => [...docs].filter(([p]) => p.startsWith(col + '/')).map(([p, v]) => ({ id: p.split('/')[1], ...v })),
  };
  const http = async (url, o) => {
    calls.push({ url, ...o });
    if (url.includes('billplz')) return { status: 200, json: { id: 'bill1', url: 'https://www.billplz-sandbox.com/bills/bill1' } };
    if (url.includes('api.stripe.com')) return { status: 200, json: { id: 'cs_1', url: 'https://checkout.stripe.com/c/pay/cs_1' } };
    if (url.includes('/platform')) return { status: 200, json: { companyId: 'pos-shop-123', username: 'kedai' } };
    if (url.includes('api.github.com')) return { status: 204, json: null };
    return { status: 404 };
  };
  const E = { STRIPE_SECRET_KEY: 'sk', STRIPE_WEBHOOK_SECRET: 'wh', BILLPLZ_API_KEY: 'bk', BILLPLZ_COLLECTION_ID: 'c', BILLPLZ_X_SIGNATURE: 'xs', BILLPLZ_SANDBOX: 'true', GITHUB_TOKEN: 'gh', SAAS_REPO: 'o/sts', PUBLIC_URL: 'https://plat.web.app', ...env };
  const h = create({ db, http, env: E, prices, today: () => '2026-11-21' });
  const dispatched = () => calls.filter((c) => c.url.includes('api.github.com')).map((c) => JSON.parse(c.body).inputs);
  return { h, docs, calls, dispatched };
}
const form = { id: 'kedai', name: 'Kedai Maju Sdn Bhd', short: 'KMS', country: 'MY', email: 'boss@kedai.my', period: 'month', products: ['sales', 'whatsapp'], color: '#aa0000' };
const PNG = 'data:image/png;base64,' + Buffer.from('\x89PNG\r\n\x1a\nxxxx', 'binary').toString('base64');

test('platform: a package sign-up is billed as a package and set up with its products and brand', async () => {
  const w = world();
  const r = await w.h.signup({ ...form, logo: PNG }, '1.2.3.4');
  assert.equal(r.status, 200);
  const c = w.docs.get('companies/kedai');
  assert.deepEqual([c.plan, c.products, c.userLimit, c.amount], ['sales+whatsapp', ['sales', 'whatsapp'], 12, Math.round(298 * 0.9 * 100) / 100]);
  const bill = w.calls.find((x) => x.url.includes('billplz'));
  assert.match(decodeURIComponent(bill.body), /RsSmart Sales \+ WhatsApp Automation \(2 products, 10% off\) \(monthly\) — Kedai Maju Sdn Bhd/);
  assert.deepEqual(w.dispatched()[0].plan, 'sales+whatsapp', 'the set-up gets the package');
  assert.deepEqual(w.docs.get('brands/kedai').color, '#aa0000');
  assert.deepEqual(await w.h.brand('kedai'), { status: 200, json: { color: '#aa0000', logo: PNG, region: '' } });
  assert.equal((await w.h.brand('nobody')).status, 404);
  assert.equal((await w.h.brand('../x')).status, 404);
  // A bad logo is refused before anything is made
  const w2 = world();
  assert.equal((await w2.h.signup({ ...form, logo: 'data:image/svg+xml;base64,PHN2Zz4=' }, '1.2.3.4')).status, 400);
  assert.equal((await w2.h.signup({ ...form, logo: 'data:image/png;base64,' + 'A'.repeat(420000) }, '1.2.3.4')).status, 400);
  assert.equal(w2.calls.length, 0);
});

test('platform: POS in the package makes the RsPOS shop; renewals price the same package', async () => {
  const off = world();
  assert.equal((await off.h.signup({ ...form, products: ['pos'] }, '1.2.3.4')).status, 400, 'RsPOS not connected: refused');
  const w = world({ RSPOS_API_URL: 'https://x.cloudfunctions.net/payApi', RSPOS_PLATFORM_SECRET: 's'.repeat(30) });
  const r = await w.h.signup({ ...form, products: ['erp', 'pos'], staff: 40 }, '1.2.3.4');
  assert.equal(r.status, 200);
  assert.equal(r.json.posUsername, 'kedai');
  assert.ok(w.calls.some((x) => x.url.endsWith('/platform') && JSON.parse(x.body).action === 'create'));
  assert.equal(w.dispatched()[0].rspos, 'pos-shop-123:kedai');
  assert.equal(w.dispatched()[0].plan, 'erp+pos:40');
  w.docs.set('companies/kedai', { ...w.docs.get('companies/kedai'), paidUntil: '2026-11-25', billFor: '' });
  const done = await w.h.renewals();
  assert.deepEqual(done, ['kedai']);
  const renewal = w.calls.filter((x) => x.url.includes('billplz')).pop();
  assert.match(decodeURIComponent(renewal.body), /amount=\d+/);
  assert.equal(Number(new URLSearchParams(renewal.body).get('amount')), B.quote(prices, 'erp+pos:40', 'MY', 'month').minor);
});

test('the apps: any product alone; the ERP opens as the back office of the website, POS and WhatsApp', () => {
  const only = (...m) => Plan.of({ modules: m });
  assert.equal(Plan.erpOpens(only('sales')), false, 'the Sales App alone: no ERP');
  for (const m of ['erp', 'shop', 'pos', 'whatsapp']) assert.equal(Plan.erpOpens(only(m)), true, m);
  const shop = only('shop');
  assert.ok(Plan.erpPageAllowed(shop, 'products') && Plan.erpPageAllowed(shop, 'salesOrders') && Plan.erpPageAllowed(shop, 'shopChats'));
  assert.ok(!Plan.erpPageAllowed(shop, 'journal') && !Plan.erpPageAllowed(shop, 'hrPayroll') && !Plan.erpPageAllowed(shop, 'waInbox'));
  assert.ok(Plan.erpPageAllowed(only('whatsapp'), 'waCampaigns') && !Plan.erpPageAllowed(only('erp'), 'waInbox'));
  assert.ok(Plan.appPageAllowed(shop, 'users') && !Plan.appPageAllowed(shop, 'newOrder'));
  assert.deepEqual(Plan.productsOf(['sales', 'erp', 'hr', 'pos']), ['sales', 'erp', 'pos']);
  assert.deepEqual(Plan.modulesOf(['erp', 'crm']), ['erp', 'hr']);
  assert.deepEqual(Plan.of({ modules: ['crm'] }).modules, Object.keys(Plan.MODULES), 'nothing known: everything (never lock a company out by a typo)');
  assert.equal(read('functions/plan.js'), read('js/plan.js'));
});

test('wired in: Sales App, ERP, server, sign-up page, workflows', () => {
  const boot = read('js/boot.js');
  assert.match(boot, /!Plan\.has\(window\.__PLAN,'sales'\)/);
  assert.match(boot, /function _planBackOfficeBar\(\)/);
  assert.match(read('index.html'), /!Plan\.appPageAllowed\(window\.__PLAN, t\.page\)/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /if \(!window\.Plan\.erpOpens\(plan\)\) return block\(/);
  assert.match(portal, /!window\.Plan\.has\(window\.__PLAN, 'pos'\)\) return; \/\/ RsPOS not in the plan/);
  const fx = read('functions/index.js');
  assert.match(fx, /async function _waOn\(\)/);
  assert.match(fx, /_waPlan\.has\(_waPlan\.of\(s\.exists \? s\.data\(\) : null\), 'whatsapp'\)/);
  assert.match(fx, /if \(!snap\.id\.startsWith\('login_'\) && !\(await _waOn\(\)\)\) return snap\.ref\.update\(\{ status: 'not_in_plan' \}\)/);
  assert.ok((fx.match(/await _waOn\(\)/g) || []).length >= 7, 'every place that queues a WhatsApp message asks');
  const su = read('saas/signup/index.html');
  assert.match(su, /name="product"/);
  assert.match(su, /SaasBilling\.quotePackage\(PRICES, list\.join\('\+'\)/);
  assert.match(su, /<input id="logo" type="file" accept="image\/png">/);
  assert.match(read('saas/platform/functions/index.js'), /req\.method === 'GET' && brandId\) return send\(await h\.brand\(brandId\[1\]\)\)/);
  const nc = read('.github/workflows/saas-new-company.yml');
  assert.match(nc, /node saas\/provision\.js brand "\$ID"/);
  assert.match(nc, /node saas\/icons\.js "\$ID"/);
  assert.match(nc, /git add "saas\/tenants\/\$ID"/);
  assert.match(read('.github/workflows/saas-apk.yml'), /deployable --part apk/);
  assert.match(read('saas/deploy.js'), /has no pictures yet/);
});

test('the platform is RsSmart by RS SMART SOLUTIONS, on the sign-up page, the console and the bills', () => {
  assert.deepEqual(prices.brand, { company: 'RS SMART SOLUTIONS', app: 'RsSmart' });
  const names = Object.fromEntries(Object.entries(prices.products).map(([k, v]) => [k, v.name]));
  assert.deepEqual(names, { sales: 'RsSmart Sales', erp: 'RsSmart ERP', shop: 'RsSmart Website', pos: 'RsSmart POS', whatsapp: 'WhatsApp Automation' });
  const one = B.quotePackage(prices, 'pos', 'MY', 'month');
  assert.equal(one.name, 'RsSmart POS');
  const signup = read('saas/signup/index.html');
  assert.match(signup, /<title>RsSmart — Sign up<\/title>/);
  assert.match(signup, /<b>Rs<em>Smart<\/em><\/b><span>RS SMART SOLUTIONS<\/span>/);
  assert.match(signup, /<img class="mark" alt="" width="44" height="44" src="data:image\/webp;base64,/, 'RsSmart logo in the header');
  assert.match(signup, /<link rel="icon" type="image\/webp"/);
  assert.match(read('saas/console/index.html'), /<img alt="RsSmart"[^>]+src="data:image\/webp;base64,/);
  assert.doesNotMatch(signup, /RsPOS/, 'the POS is RsSmart POS to customers');
  assert.match(read('saas/console/index.html'), /RsSmart POS shops/);
});
