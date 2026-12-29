// SaaS stage 6: self sign-up and payments (Billplz for Malaysia, Stripe for
// every other country). Pure rules (saas/billing/billing.js) and the platform
// handlers (saas/platform/functions/handlers.js) with stand-ins for
// Firestore, Stripe, Billplz and GitHub.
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
const Plan = require('../js/plan.js');

// ───────── Pure rules ─────────
test('prices: Malaysia pays in MYR through Billplz, others through Stripe in their currency or USD', () => {
  const my = B.quote(prices, 'pro', 'MY', 'month');
  assert.deepEqual([my.currency, my.provider, my.amount, my.minor], ['MYR', 'billplz', 499, 49900]);
  assert.deepEqual([B.quote(prices, 'pro', 'IN', 'year').currency, B.quote(prices, 'pro', 'IN', 'year').provider], ['INR', 'stripe']);
  assert.equal(B.quote(prices, 'starter', 'SG', 'month').currency, 'SGD');
  assert.equal(B.quote(prices, 'starter', 'BD', 'month').currency, 'BDT');
  assert.equal(B.quote(prices, 'starter', 'TH', 'month').currency, 'USD', 'no THB price → USD');
  assert.equal(B.quote(prices, 'business', 'AE', 'month').currency, 'USD');
  assert.deepEqual(B.quote(prices, 'starter', 'MY', 'month').modules, ['sales', 'whatsapp']);
  assert.throws(() => B.quote(prices, 'gold', 'MY', 'month'), /Unknown plan/);
  assert.throws(() => B.quote(prices, 'pro', 'MY', 'week'), /Monthly or yearly/);
  for (const [id, p] of Object.entries(prices.plans)) {
    for (const m of p.modules) assert.ok(Plan.MODULES[m], `${id}: module ${m} exists`);
    assert.ok(p.prices.MYR && p.prices.USD, `${id}: has MYR and USD prices`);
  }
});

test('periods: months keep the end of the month; a payment before the due date extends from it', () => {
  assert.equal(B.addPeriod('2026-01-31', 'month'), '2026-02-28');
  assert.equal(B.addPeriod('2026-11-21', 'day', 14), '2026-12-05');
  assert.equal(B.addPeriod('2028-02-29', 'year'), '2029-02-28');
  assert.equal(B.periodEnd('2026-12-01', '2026-12-05', 'month'), '2027-01-05', 'paid early: from the paid-until date');
  assert.equal(B.periodEnd('2026-12-20', '2026-12-05', 'month'), '2027-01-20', 'paid late: from today');
  assert.equal(B.periodEnd('2026-12-01', '', 'year'), '2027-12-01');
});

const billplzSign = (fields, key) => ({ ...fields, x_signature: B.billplzSignature(fields, key) });

test('Billplz X-Signature: a genuine callback passes; a changed or unsigned one fails', () => {
  const key = 'S-test-key';
  const f = billplzSign({ id: 'bill1', collection_id: 'col', paid: 'true', state: 'paid', amount: '49900', paid_amount: '49900', due_at: '2026-12-05', email: 'a@b.co', mobile: '', name: 'X', url: 'https://www.billplz.com/bills/bill1', paid_at: '2026-12-01 10:00:00 +0800' }, key);
  assert.equal(B.billplzVerify(f, key), true);
  assert.equal(B.billplzVerify({ ...f, amount: '100' }, key), false);
  assert.equal(B.billplzVerify({ ...f, paid: 'false' }, key), false);
  assert.equal(B.billplzVerify(f, 'other'), false);
  assert.equal(B.billplzVerify({ ...f, x_signature: '' }, key), false);
  assert.equal(B.billplzVerify(f, ''), false, 'no key → nothing is trusted');
  // Redirect form: billplz[id] …
  const r = { 'billplz[id]': 'bill1', 'billplz[paid]': 'true', 'billplz[paid_at]': '2026-12-01 10:00:00 +0800' };
  r['billplz[x_signature]'] = B.billplzSignature(r, key);
  assert.equal(B.billplzVerify(r, key), true);
  assert.equal(B.billplzPaid({ paid: 'true', state: 'paid' }), true);
  assert.equal(B.billplzPaid({ paid: 'false', state: 'due' }), false);
});

const stripeSign = (body, secret, t) => `t=${t},v1=${crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;

test('Stripe signature: genuine and fresh only', () => {
  const body = JSON.stringify({ type: 'invoice.paid' });
  const now = 1_800_000_000;
  assert.equal(B.stripeVerify(body, stripeSign(body, 'whsec_x', now), 'whsec_x', now + 10), true);
  assert.equal(B.stripeVerify(body, stripeSign(body, 'whsec_x', now), 'whsec_x', now + 400), false, 'older than 5 minutes');
  assert.equal(B.stripeVerify(body + ' ', stripeSign(body, 'whsec_x', now), 'whsec_x', now), false);
  assert.equal(B.stripeVerify(body, stripeSign(body, 'other', now), 'whsec_x', now), false);
  assert.equal(B.stripeVerify(body, stripeSign(body, 'whsec_x', now), '', now), false);
});

test('Stripe events → what happens to the plan', () => {
  const ev = (type, object) => ({ type, data: { object } });
  assert.deepEqual(B.stripeAction(ev('checkout.session.completed', { metadata: { company: 'acme' }, customer: 'cus_1', subscription: 'sub_1' })), { company: 'acme', kind: 'started', customer: 'cus_1', subscription: 'sub_1' });
  const paid = B.stripeAction(ev('invoice.paid', { subscription_details: { metadata: { company: 'acme' } }, amount_paid: 11900, currency: 'usd', lines: { data: [{ period: { end: Date.UTC(2027, 0, 5) / 1000 } }] } }));
  assert.deepEqual([paid.kind, paid.paidUntil, paid.amount, paid.currency], ['paid', '2027-01-05', 119, 'USD']);
  assert.deepEqual(B.stripeAction(ev('invoice.payment_failed', { subscription_details: { metadata: { company: 'acme' } }, hosted_invoice_url: 'https://invoice.stripe.com/i/x' })), { company: 'acme', kind: 'failed', payUrl: 'https://invoice.stripe.com/i/x', attempts: 1, nextTry: '', amount: 0, currency: '' });
  assert.equal(B.stripeAction(ev('customer.subscription.deleted', { metadata: { company: 'acme' }, current_period_end: Date.UTC(2027, 1, 1) / 1000 })).until, '2027-02-01');
  assert.equal(B.stripeAction(ev('invoice.paid', { lines: { data: [] } })), null, 'not one of ours');
  assert.equal(B.stripeAction(ev('customer.created', { metadata: { company: 'acme' } })), null);
});

test('sign-up form is checked', () => {
  const ok = { id: 'rahman', name: 'Rahman Traders Ltd', short: 'rtl', country: 'bd', email: 'Owner@Rahman.com.bd', plan: 'pro', period: 'year' };
  const s = B.signupInput(ok, prices);
  assert.deepEqual([s.id, s.short, s.country, s.email, s.period, s.quote.currency], ['rahman', 'RTL', 'BD', 'owner@rahman.com.bd', 'year', 'BDT']);
  assert.throws(() => B.signupInput({ ...ok, id: 'Bad Id' }, prices), /Company id/);
  assert.throws(() => B.signupInput({ ...ok, email: 'x' }, prices), /valid email/);
  assert.throws(() => B.signupInput({ ...ok, short: 'TOO-LONG-NAME' }, prices), /Short name/);
  assert.throws(() => B.signupInput({ ...ok, domain: 'not a domain' }, prices), /Domain/);
  assert.throws(() => B.signupInput({ ...ok, plan: 'x' }, prices), /Unknown plan/);
});

// ───────── The platform handlers ─────────
function world({ today = '2026-11-21', env = {} } = {}) {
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
    if (url.includes('api.stripe.com')) return { status: 200, json: { id: 'cs_' + ++n, url: `https://checkout.stripe.com/c/pay/cs_${n}` } };
    if (url.includes('billplz')) return { status: 200, json: { id: 'bill' + ++n, url: `https://www.billplz-sandbox.com/bills/bill${n}` } };
    if (url.includes('api.github.com')) return { status: 204, json: null };
    return { status: 404 };
  };
  const E = { STRIPE_SECRET_KEY: 'sk_test', STRIPE_WEBHOOK_SECRET: 'whsec_t', BILLPLZ_API_KEY: 'bk', BILLPLZ_COLLECTION_ID: 'col', BILLPLZ_X_SIGNATURE: 'xs', BILLPLZ_SANDBOX: 'true', GITHUB_TOKEN: 'gh', SAAS_REPO: 'owner/sts', PUBLIC_URL: 'https://plat.web.app', ...env };
  const state = { today };
  const h = create({ db, http, env: E, prices, today: () => state.today });
  const dispatched = () => calls.filter((c) => c.url.includes('api.github.com')).map((c) => ({ wf: c.url.split('/workflows/')[1].split('/')[0], ...JSON.parse(c.body).inputs }));
  return { h, docs, calls, dispatched, state, E };
}
const form = { id: 'kedai', name: 'Kedai Maju Sdn Bhd', short: 'KMS', country: 'MY', email: 'boss@kedai.my', phone: '+60 12-345 6789', plan: 'pro', period: 'month' };

test('Malaysia: sign up → Billplz bill due at the trial end, the system is set up at once', async () => {
  const w = world();
  const r = await w.h.signup(form, '1.2.3.4');
  assert.equal(r.status, 200);
  assert.equal(r.json.provider, 'billplz');
  assert.equal(r.json.trialEnd, '2026-12-05');
  assert.match(r.json.payUrl, /^https:\/\/www\.billplz-sandbox\.com\/bills\//);
  const bill = w.calls.find((c) => c.url.includes('billplz'));
  assert.match(bill.url, /billplz-sandbox\.com\/api\/v3\/bills/);
  assert.match(bill.body, /amount=49900/);
  assert.match(bill.body, /due_at=2026-12-05/);
  assert.match(bill.headers.Authorization, /^Basic /);
  assert.deepEqual(w.dispatched(), [{ wf: 'saas-new-company.yml', id: 'kedai', name: 'Kedai Maju Sdn Bhd', short: 'KMS', country: 'MY', plan: 'pro', email: 'boss@kedai.my', due: '2026-12-05', pay_url: r.json.payUrl }]);
  assert.equal(w.docs.get('companies/kedai').paidUntil, '2026-12-05');
  assert.equal((await w.h.signup(form, '5.6.7.8')).status, 409, 'the id is now taken');
  assert.equal((await w.h.signup({ ...form, id: 'sairah' }, '5.6.7.8')).status, 409, 'Sairah\'s id is reserved');

  // Paid during the trial → active, paid for a month after the trial
  const billId = w.docs.get('companies/kedai').billplzBillId;
  w.state.today = '2026-12-01';
  const cb = billplzSign({ id: billId, paid: 'true', state: 'paid', amount: '49900', paid_amount: '49900' }, 'xs');
  assert.equal((await w.h.billplzCallback({ ...cb, x_signature: 'forged' })).status, 401);
  assert.equal((await w.h.billplzCallback(cb)).status, 200);
  assert.deepEqual(w.dispatched().at(-1), { wf: 'saas-set-plan.yml', id: 'kedai', status: 'active', due: '2027-01-05', pay_url: '' });
  assert.equal(w.docs.get('companies/kedai').paidUntil, '2027-01-05');
  const before = w.dispatched().length;
  await w.h.billplzCallback(cb);
  assert.equal(w.dispatched().length, before, 'the same callback twice changes nothing');

  // Daily job: a new bill 7 days before the paid period ends, once
  w.state.today = '2026-12-20';
  assert.deepEqual(await w.h.renewals(), []);
  w.state.today = '2026-12-29';
  assert.deepEqual(await w.h.renewals(), ['kedai']);
  const last = w.dispatched().at(-1);
  assert.deepEqual([last.wf, last.status, last.due], ['saas-set-plan.yml', 'keep', '2027-01-05']);
  assert.match(last.pay_url, /^https:\/\/www\.billplz-sandbox\.com\/bills\//);
  assert.deepEqual(await w.h.renewals(), [], 'one bill per period');
  // … paid → another month
  w.state.today = '2027-01-03';
  await w.h.billplzCallback(billplzSign({ id: w.docs.get('companies/kedai').billplzBillId, paid: 'true', state: 'paid' }, 'xs'));
  assert.equal(w.docs.get('companies/kedai').paidUntil, '2027-02-05');
});

test('Other countries: Stripe Checkout; set up when the checkout completes; paid / failed / cancelled', async () => {
  const w = world();
  const r = await w.h.signup({ ...form, id: 'rahman', name: 'Rahman Traders Ltd', short: 'RTL', country: 'IN', plan: 'starter' }, '9.9.9.9');
  assert.equal(r.status, 200);
  assert.equal(r.json.provider, 'stripe');
  const st = w.calls.find((c) => c.url.includes('api.stripe.com'));
  const body = decodeURIComponent(st.body);
  assert.match(body, /mode=subscription/);
  assert.match(body, /line_items\[0\]\[price_data\]\[currency\]=inr/);
  assert.match(body, /line_items\[0\]\[price_data\]\[unit_amount\]=399900/);
  assert.match(body, /subscription_data\[trial_period_days\]=14/);
  assert.match(body, /subscription_data\[metadata\]\[company\]=rahman/);
  assert.equal(w.dispatched().length, 0, 'nothing is set up before the checkout completes');
  assert.ok(w.docs.get('pending/rahman'));

  const now = Math.floor(Date.now() / 1000);
  const send = (type, object) => { const raw = JSON.stringify({ type, data: { object } }); return w.h.stripeWebhook(raw, stripeSign(raw, 'whsec_t', now)); };
  const forged = JSON.stringify({ type: 'invoice.paid', data: { object: { metadata: { company: 'rahman' } } } });
  assert.equal((await w.h.stripeWebhook(forged, stripeSign(forged, 'wrong', now))).status, 400);

  await send('checkout.session.completed', { metadata: { company: 'rahman' }, customer: 'cus_1', subscription: 'sub_1' });
  assert.deepEqual(w.dispatched(), [{ wf: 'saas-new-company.yml', id: 'rahman', name: 'Rahman Traders Ltd', short: 'RTL', country: 'IN', plan: 'starter', email: 'boss@kedai.my', due: '2026-12-05' }]);
  assert.equal(w.docs.get('companies/rahman').stripeCustomer, 'cus_1');
  assert.ok(!w.docs.get('pending/rahman'));

  await send('invoice.paid', { subscription_details: { metadata: { company: 'rahman' } }, amount_paid: 399900, currency: 'inr', lines: { data: [{ period: { end: Date.UTC(2027, 0, 5) / 1000 } }] } });
  assert.deepEqual(w.dispatched().at(-1), { wf: 'saas-set-plan.yml', id: 'rahman', status: 'active', due: '2027-01-05', pay_url: '' });

  await send('invoice.payment_failed', { subscription_details: { metadata: { company: 'rahman' } }, hosted_invoice_url: 'https://invoice.stripe.com/i/acct/x?s=ap' });
  assert.deepEqual(w.dispatched().at(-1), { wf: 'saas-set-plan.yml', id: 'rahman', status: 'due', due: '2026-11-21', pay_url: 'https://invoice.stripe.com/i/acct/x?s=ap', message: 'The card payment failed. It will not be tried again: pay now with the link.' });
  assert.equal(w.docs.get('companies/rahman').lastFailure.provider, 'stripe');

  // The same event twice (Stripe retries) is handled once; a payment clears the failure.
  const n = w.dispatched().length;
  const evt = JSON.stringify({ id: 'evt_9', type: 'invoice.payment_failed', data: { object: { subscription_details: { metadata: { company: 'rahman' } }, attempt_count: 2, next_payment_attempt: Date.UTC(2026, 11, 24) / 1000, amount_due: 399900, currency: 'inr', hosted_invoice_url: 'https://invoice.stripe.com/i/y' } } });
  assert.equal((await w.h.stripeWebhook(evt, stripeSign(evt, 'whsec_t', now))).status, 200);
  assert.equal(w.dispatched().length, n + 1);
  assert.match(w.dispatched().at(-1).message, /INR 3999\.00 failed \(try 2\)\. It is tried again on 2026-12-24/);
  assert.equal((await w.h.stripeWebhook(evt, stripeSign(evt, 'whsec_t', now))).text, 'OK (already done)');
  assert.equal(w.dispatched().length, n + 1, 'a repeated event does nothing');
  assert.equal(w.docs.get('companies/rahman').lastFailure.attempts, 2);
  await send('invoice.paid', { subscription_details: { metadata: { company: 'rahman' } }, amount_paid: 399900, currency: 'inr', lines: { data: [{ period: { end: Date.UTC(2027, 0, 5) / 1000 } }] } });
  assert.equal(w.docs.get('companies/rahman').lastFailure, null);

  await send('customer.subscription.deleted', { metadata: { company: 'rahman' }, current_period_end: Date.UTC(2027, 1, 5) / 1000 });
  assert.deepEqual(w.dispatched().at(-1), { wf: 'saas-set-plan.yml', id: 'rahman', status: 'active', due: '2027-02-05' });
  assert.equal(w.docs.get('companies/rahman').cancelled, true);
});

test('sign-up guards: a daily cap, 3 per address, and no sign-up where payments are not set up', async () => {
  const w = world({ env: { SIGNUP_DAILY_LIMIT: '4' } });
  for (let i = 0; i < 3; i++) assert.equal((await w.h.signup({ ...form, id: `shop${i}x` }, '1.1.1.1')).status, 200);
  assert.equal((await w.h.signup({ ...form, id: 'shop3x' }, '1.1.1.1')).status, 429, 'per address');
  assert.equal((await w.h.signup({ ...form, id: 'shop4x' }, '2.2.2.2')).status, 200);
  assert.equal((await w.h.signup({ ...form, id: 'shop5x' }, '3.3.3.3')).status, 429, 'daily cap');
  w.state.today = '2026-11-22';
  assert.equal((await w.h.signup({ ...form, id: 'shop6x' }, '1.1.1.1')).status, 200, 'a new day');

  const noStripe = world({ env: { STRIPE_SECRET_KEY: 'not-configured', STRIPE_WEBHOOK_SECRET: 'not-configured' } });
  assert.equal((await noStripe.h.signup({ ...form, id: 'abroad', country: 'SG' }, '1.1.1.1')).status, 400);
  assert.equal(noStripe.calls.length, 0);
  // A key that is not set up is never usable as a signing key
  const raw = JSON.stringify({ type: 'invoice.paid', data: { object: { metadata: { company: 'x' } } } });
  assert.equal((await noStripe.h.stripeWebhook(raw, stripeSign(raw, 'not-configured', Math.floor(Date.now() / 1000)))).status, 400);
  const noBillplz = world({ env: { BILLPLZ_X_SIGNATURE: 'not-configured' } });
  assert.equal((await noBillplz.h.billplzCallback(billplzSign({ id: 'b', paid: 'true' }, 'not-configured'))).status, 401);
});

// ───────── The app side: the "Pay now" link ─────────
test('plan: payUrl is https only and shown to admins only', () => {
  const p = Plan.of({ modules: ['sales'], status: 'due', dueDate: '2026-12-01', payUrl: 'https://www.billplz.com/bills/x' });
  assert.equal(Plan.notice(p, '2026-12-02', true).payUrl, 'https://www.billplz.com/bills/x');
  assert.equal(Plan.notice(p, '2026-12-02', false), null);
  assert.equal(Plan.notice(p, '2026-12-20', false).payUrl, undefined, 'staff see the lock, not the link');
  assert.equal(Plan.notice(p, '2026-12-20', true).payUrl, 'https://www.billplz.com/bills/x', 'admins can pay from the lock screen');
  for (const bad of ['javascript:alert(1)', 'http://x.com', 'https://x.com/"><script>']) assert.equal(Plan.of({ payUrl: bad }).payUrl, '');
  assert.equal(Plan.of(null).payUrl, undefined, 'Sairah: no plan, nothing changes');
});

test('saas/plan.js and provision: plan from prices.json, due date and pay link', () => {
  const P = require('../saas/plan.js');
  const t = { plan: { status: 'active' } };
  const n = P.change(t, { status: 'due', due: '2026-12-01', payUrl: 'https://invoice.stripe.com/i/x?s=ap' });
  assert.equal(P.subscriptionOf(n).payUrl, 'https://invoice.stripe.com/i/x?s=ap');
  assert.equal(P.change(n, { payUrl: '' }).plan.payUrl, undefined, '--pay-url= removes it');
  assert.equal(P.change(n, { status: 'active', due: '2027-01-01' }).plan.payUrl, undefined, 'paid → no link');
  assert.throws(() => P.change(t, { payUrl: 'javascript:x' }), /https/);

  const { newTenant } = require('../saas/provision.js');
  const f = path.join(ROOT, 'saas/tenants/zzsignup.json');
  try {
    const nt = newTenant('zzsignup', { name: 'Zz Signup Ltd', short: 'ZZ', country: 'IN', plan: 'starter', email: 'a@zz.in', due: '2026-12-05', payUrl: 'https://checkout.stripe.com/x' });
    assert.deepEqual(nt.modules, ['sales', 'whatsapp']);
    assert.equal(nt.plan.userLimit, 10);
    assert.deepEqual([nt.plan.status, nt.plan.dueDate, nt.plan.payUrl, nt.status], ['active', '2026-12-05', 'https://checkout.stripe.com/x', 'setup']);
    assert.equal(nt.contact.email, 'a@zz.in');
  } finally { fs.rmSync(f, { force: true }); }
});

test('the platform: copies in step, only on the platform project, nothing in company or Sairah copies', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  assert.equal(read('saas/platform/functions/billing.js'), read('saas/billing/billing.js'));
  assert.equal(read('saas/platform/functions/prices.json'), read('saas/prices.json'));
  assert.equal(read('functions/plan.js'), read('js/plan.js'));
  const y = read('.github/workflows/saas-platform.yml');
  assert.match(y, /--project "\$PROJECT"/);
  assert.match(y, /vars\.SAAS_CONSOLE_PROJECT/);
  assert.doesNotMatch(y, /stfm-sales|stfreshperak/);
  assert.match(read('saas/platform/firestore.rules'), /allow read, write: if false/);
  assert.ok(!fs.existsSync(path.join(ROOT, 'public/signup')), 'not in Sairah\'s hosting');
  assert.doesNotMatch(read('functions/index.js'), /stripe|billplz/i, 'Sairah\'s functions have no payment code');
});

test('sign-up from rssmart.org: the payer comes back to the page they signed up on; only known sites may post', async () => {
  const w = world();
  // Malaysia: the Billplz bill returns to /ms/signup/, its callback stays on the platform
  let r = await w.h.signup({ ...form, id: 'kedaims' }, '1.2.3.4', 'https://rssmart.org/ms/signup/');
  assert.equal(r.status, 200);
  const bill = w.calls.find((c) => c.url.includes('billplz'));
  assert.match(decodeURIComponent(bill.body), /redirect_url=https:\/\/rssmart\.org\/ms\/signup\/\?done=kedaims/);
  assert.match(decodeURIComponent(bill.body), /callback_url=https:\/\/plat\.web\.app\/api\/billplz/);
  // Elsewhere: Stripe Checkout returns to /signup/
  r = await w.h.signup({ ...form, id: 'rahman', country: 'IN', plan: 'starter' }, '9.9.9.9', 'https://rssmart.org/signup/');
  const cs = decodeURIComponent(w.calls.find((c) => c.url.includes('api.stripe.com')).body);
  assert.match(cs, /success_url=https:\/\/rssmart\.org\/signup\/\?done=rahman/);
  assert.match(cs, /cancel_url=https:\/\/rssmart\.org\/signup\/\?cancelled=rahman/);
  // The platform's own page as before
  const w2 = world();
  await w2.h.signup(form, '1.2.3.4');
  assert.match(decodeURIComponent(w2.calls.find((c) => c.url.includes('billplz')).body), /redirect_url=https:\/\/plat\.web\.app\/\?done=kedai/);

  const src = fs.readFileSync(path.join(__dirname, '../saas/platform/functions/index.js'), 'utf8');
  assert.match(src, /const SIGNUP_ORIGINS = \(\) => \['https:\/\/rssmart\.org', 'https:\/\/www\.rssmart\.org'/);
  assert.match(src, /if \(route === '\/signup' && SIGNUP_ORIGINS\(\)\.includes\(origin\)\) \{\s*res\.set\('Access-Control-Allow-Origin', origin\)/, 'CORS only for the known sites');
  assert.match(src, /h\.signup\(req\.body, req\.ip, backFor\(origin, \(req\.body \|\| \{\}\)\.lang\)\)/);
});

test('two prices: the RsSmart apps cost nothing extra; own branding is a one-time fee on the first bill only', async () => {
  const plain = B.quotePackage(prices, 'sales+erp', 'MY', 'month');
  assert.equal(plain.setup, null);
  assert.equal(plain.firstAmount, plain.amount, 'RsSmart apps: no branding fee');
  const own = B.quotePackage(prices, 'sales+erp', 'MY', 'month', { branding: true });
  assert.equal(own.amount, plain.amount, 'the monthly price is the same');
  assert.deepEqual(own.setup, { name: 'Own branding', amount: prices.branding.setup.MYR, minor: prices.branding.setup.MYR * 100 });
  assert.equal(own.firstAmount, Math.round((plain.amount + prices.branding.setup.MYR) * 100) / 100);
  assert.equal(B.quote(prices, 'pro', 'SG', 'year', { branding: true }).setup.amount, prices.branding.setup.SGD);
  assert.equal(B.brandingFee({ ...prices, branding: { setup: {} } }, 'MYR'), null, 'no fee in a currency: none');
  assert.throws(() => B.signupInput({ ...form, branding: true }, { ...prices, branding: { setup: {} } }), /Own branding cannot be ordered online/);
  assert.equal(B.signupInput(form, prices).branding, false);
  assert.equal(B.signupInput({ ...form, branding: 'own' }, prices).branding, true);

  // Billplz: the first bill carries the fee; the renewal bills do not.
  const w = world();
  const r = await w.h.signup({ ...form, branding: true }, '1.2.3.4');
  assert.equal(r.status, 200);
  const first = w.calls.find((c) => c.url.includes('billplz'));
  assert.match(first.body, new RegExp(`amount=${49900 + prices.branding.setup.MYR * 100}(&|$)`));
  assert.match(decodeURIComponent(first.body.replace(/\+/g, ' ')), /Own branding \(one-time\)/);
  const c = w.docs.get('companies/kedai');
  assert.equal(c.branding, true);
  assert.equal(c.brandingFee, prices.branding.setup.MYR);
  w.state.today = '2026-12-01';
  await w.h.billplzCallback(billplzSign({ id: c.billplzBillId, paid: 'true', state: 'paid' }, 'xs'));
  w.state.today = '2026-12-29';
  assert.deepEqual(await w.h.renewals(), ['kedai']);
  const renewal = w.calls.filter((c2) => c2.url.includes('billplz')).at(-1);
  assert.match(renewal.body, /amount=49900(&|$)/, 'the renewal is the plan price only');

  // Stripe: a second, one-time line next to the subscription.
  const w2 = world();
  await w2.h.signup({ ...form, id: 'rahman', country: 'IN', plan: 'starter', branding: true }, '1.2.3.4');
  const cs = decodeURIComponent(w2.calls.find((c2) => c2.url.includes('api.stripe.com')).body);
  assert.match(cs, /line_items\[1\]\[price_data\]\[unit_amount\]=2500000/);
  assert.ok(!/line_items\[1\]\[price_data\]\[recurring\]/.test(cs), 'the fee does not repeat');
  const w3 = world();
  await w3.h.signup({ ...form, id: 'rahman', country: 'IN', plan: 'starter' }, '1.2.3.4');
  assert.ok(!/line_items\[1\]/.test(decodeURIComponent(w3.calls.find((c2) => c2.url.includes('api.stripe.com')).body)), 'RsSmart apps: one line only');
});

test('Bangladesh, Pakistan and Nepal pay in their own currency (taka, rupees), own branding too', () => {
  for (const [c, cur] of [['BD', 'BDT'], ['PK', 'PKR'], ['NP', 'NPR']]) {
    const q = B.quotePackage(prices, 'sales+erp+pos+shop+whatsapp', c, 'month', { branding: true });
    assert.equal(q.currency, cur);
    assert.equal(q.provider, 'stripe');
    assert.equal(q.setup.amount, prices.branding.setup[cur]);
    assert.equal(B.quote(prices, 'pro', c, 'year').currency, cur, 'the older plans too');
    assert.ok(prices.seat[cur] && prices.addons.pos.prices[cur], `${cur}: extra staff and POS`);
  }
});
