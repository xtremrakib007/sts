// ═══════════════ SaaS stage 6: the platform's payment and sign-up handlers ═══════════════
// Runs on the platform project (never a company's or Sairah's). index.js
// wires these to Cloud Functions; tests/saas-billing.test.js runs them with
// stand-ins for Firestore, Stripe, Billplz and GitHub.
//
// Firestore (platform project):
//   signups/{id}    the form, status: 'payment' | 'setting_up' | 'done'
//   brands/{id}     the brand from the form (colour, logo as a PNG data URL); set-up
//                   reads it from GET /api/brand/<id> to make the company's pictures
//   companies/{id}  country, provider, plan, period, paidUntil,
//                   stripeCustomer, stripeSubscription, billplzBillId, billFor,
//                   pos (RsPOS added), branding (own branding: one-time brandingFee on the first bill), posCompanyId, posUsername, posError,
//                   lastFailure { at, provider, attempts, nextTry, amount, currency }
//   paymentEvents/{provider_eventId}  every payment event handled, once: a
//                   provider resending the same event changes nothing twice
//
// RsPOS (repository rspos) added to a plan: its shop is created through
// RsPOS's payApi/platform when the company is set up, and every payment of
// the plan is passed on to it (paid until / payment due). RSPOS_API_URL and
// RSPOS_PLATFORM_SECRET; RsPOS's functions/payments.js is the other side.
'use strict';
const B = require('./billing.js');

/**
 * deps: { db, http(url, {method, headers, body}) → {status, json}, env, prices, today() }
 * env:  STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, BILLPLZ_API_KEY, BILLPLZ_COLLECTION_ID,
 *       BILLPLZ_X_SIGNATURE, BILLPLZ_SANDBOX, GITHUB_TOKEN, SAAS_REPO, PUBLIC_URL,
 *       RSPOS_API_URL (https://…/payApi), RSPOS_PLATFORM_SECRET
 */
function create({ db, http, env: rawEnv, prices, today = () => new Date().toISOString().slice(0, 10) }) {
  // A key the owner has not set up is stored as "not-configured": never use that text as a key.
  const env = Object.fromEntries(Object.entries(rawEnv || {}).map(([k, v]) => [k, v === 'not-configured' ? '' : v]));
  const form = (o, pre = '') => Object.entries(o).flatMap(([k, v]) => {
    const key = pre ? `${pre}[${k}]` : k;
    return v && typeof v === 'object' ? [form(v, key)] : [`${encodeURIComponent(key)}=${encodeURIComponent(v)}`];
  }).join('&');
  const billplzBase = () => (String(env.BILLPLZ_SANDBOX) === 'true' ? 'https://www.billplz-sandbox.com' : 'https://www.billplz.com');

  /** Start a GitHub workflow (the same ones the owner console uses). */
  async function workflow(file, inputs) {
    const r = await http(`https://api.github.com/repos/${env.SAAS_REPO}/actions/workflows/${file}/dispatches`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs }),
    });
    if (r.status >= 300) throw new Error(`GitHub ${file}: ${r.status}`);
  }
  const setPlan = (id, v) => workflow('saas-set-plan.yml', { id, status: 'keep', ...v });

  // ───────── RsPOS (added to a plan) ─────────
  const posReady = () => /^https:\/\//.test(env.RSPOS_API_URL || '') && String(env.RSPOS_PLATFORM_SECRET || '').length >= 24;
  async function rspos(body) {
    const r = await http(`${env.RSPOS_API_URL}/platform`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-rspos-platform-secret': env.RSPOS_PLATFORM_SECRET }, body: JSON.stringify(body) });
    if (r.status >= 300) throw new Error(`RsPOS ${body.action}${body.op ? ' ' + body.op : ''}: ${(r.json && r.json.error) || r.status}`);
    return r.json || {};
  }
  /**
   * Create the company's RsPOS shop (once), under the company's own name and logo.
   * Returns "<shop id>:<username>" for its profile (the deploy links the ERP to it),
   * or '' — a failure is kept on the company for the console; it never stops the sign-up.
   */
  async function createPos(s, trialEnds, paidUntil = '') {
    try {
      const q = B.quote(prices, s.plan, s.country, s.period, { pos: true });
      const r = await rspos({
        action: 'create', platformCompany: s.id, companyName: s.name, ownerName: s.name, email: s.email, phone: s.phone || '', currency: q.pos.currency, plan: q.pos.plan, trialEnds,
        shortName: s.short || '', logoUrl: `https://${s.id}-app.web.app/icon-512.png`,
      });
      if (paidUntil) await rspos({ action: 'set', platformCompany: s.id, op: 'paidUntil', until: paidUntil });
      await db.update(`companies/${s.id}`, { posCompanyId: r.companyId || '', posUsername: r.username || '', posError: '' });
      return r.companyId ? `${r.companyId}${r.username ? ':' + r.username : ''}` : '';
    } catch (e) {
      console.error(e);
      await db.update(`companies/${s.id}`, { posError: String(e.message || e).slice(0, 200) });
      return '';
    }
  }
  /** Set a company up: its RsPOS shop first (when bought), so the new profile carries it. */
  async function setUp(s, extra, trialEnds, paidUntil = '') {
    const pos = s.pos ? await createPos(s, trialEnds, paidUntil) : '';
    await newCompany(s, { ...extra, ...(pos ? { rspos: pos } : {}) });
  }
  /** Pass a payment (or a payment due) on to the company's RsPOS shop. */
  async function posFollow(id, v) {
    const c = await db.get(`companies/${id}`);
    if (!c || !c.pos || !posReady()) return;
    try { await rspos({ action: 'set', platformCompany: id, ...v }); } catch (e) { console.error(e); await db.update(`companies/${id}`, { posError: String(e.message || e).slice(0, 200) }); }
  }
  const newCompany = (s, extra = {}) => workflow('saas-new-company.yml', {
    id: s.id, name: s.name, short: s.short, country: s.country, plan: s.plan, email: s.email, ...(s.domain ? { domain: s.domain } : {}), ...extra,
  });

  // ───────── Payment links ─────────
  /** What the company buys, as shown on the bill: "RsSmart Sales + ERP (2 products, 10% off)" or "RsSmart Pro plan + POS". */
  const app = (prices.brand && prices.brand.app) || '';
  const label = (q) => (q.package ? `${q.name}${q.discountPct ? ` (${q.products.length} products, ${q.discountPct}% off)` : ''}${q.extraStaff ? `, ${q.userLimit} staff` : ''}` : `${app ? app + ' ' : ''}${q.name} plan${q.pos ? ' + POS' : ''}`);
  // Where the payer comes back to: the page they signed up on (rssmart.org/signup/), else the platform's own page.
  const backTo = (back) => back || `${env.PUBLIC_URL}/`;
  async function stripeCheckout(s, q, trialDays, back) {
    const body = form({
      mode: 'subscription',
      customer_email: s.email,
      success_url: `${backTo(back)}?done=${s.id}`,
      cancel_url: `${backTo(back)}?cancelled=${s.id}`,
      line_items: {
        0: { quantity: 1, price_data: { currency: q.currency.toLowerCase(), unit_amount: q.minor, recurring: { interval: q.period }, product_data: { name: `${label(q)} — ${s.name}`.slice(0, 250) } } },
        // Own branding: a one-time fee, on the first invoice only (Stripe charges it at checkout).
        ...(q.setup ? { 1: { quantity: 1, price_data: { currency: q.currency.toLowerCase(), unit_amount: q.setup.minor, product_data: { name: `${q.setup.name} (one-time) — ${s.name}`.slice(0, 250) } } } } : {}),
      },
      metadata: { company: s.id },
      subscription_data: { metadata: { company: s.id }, ...(trialDays ? { trial_period_days: trialDays } : {}) },
    });
    const r = await http('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { Authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (r.status >= 300 || !r.json || !r.json.url) throw new Error('Stripe: ' + ((r.json && r.json.error && r.json.error.message) || r.status));
    return { url: r.json.url, session: r.json.id };
  }
  /** first: the sign-up's first bill, which carries the one-time branding fee (q.setup) too. */
  async function billplzBill(s, q, dueAt, back, first = false) {
    const setup = first && q.setup ? q.setup : null;
    const body = form({
      collection_id: env.BILLPLZ_COLLECTION_ID, email: s.email, mobile: s.phone || '', name: s.name.slice(0, 255),
      amount: setup ? q.firstMinor : q.minor, due_at: dueAt,
      description: `${label(q)} (${q.period === 'year' ? 'yearly' : 'monthly'})${setup ? ` + ${setup.name} (one-time)` : ''} — ${s.name}`.slice(0, 200),
      callback_url: `${env.PUBLIC_URL}/api/billplz`, redirect_url: `${backTo(back)}?done=${s.id}`, reference_1_label: 'Company', reference_1: s.id,
    });
    const r = await http(`${billplzBase()}/api/v3/bills`, { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${env.BILLPLZ_API_KEY}:`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body });
    if (r.status >= 300 || !r.json || !r.json.url) throw new Error('Billplz: ' + ((r.json && r.json.error && JSON.stringify(r.json.error.message)) || r.status));
    return { url: r.json.url, bill: r.json.id };
  }

  // ───────── Sign-up ─────────
  /** POST /api/signup — the form; returns where to pay and the app's address.
   *  Abuse guard: at most SIGNUP_DAILY_LIMIT (default 10) sign-ups a day and 3 per address.
   *  back: the sign-up page to return to after paying (index.js allows only known sites). */
  async function signup(body, ip = '', back = '') {
    const s = B.signupInput(body || {}, prices);
    const logo = String((body && body.logo) || '');
    if (logo && !(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(logo) && logo.length <= 410000)) return { status: 400, json: { error: 'Logo: a PNG file up to 300 KB' } };
    const key = s.quote.provider === 'stripe' ? env.STRIPE_SECRET_KEY : env.BILLPLZ_API_KEY;
    if (!key) return { status: 400, json: { error: 'Online sign-up is not open for this country yet — please contact us' } };
    if (s.pos && !posReady()) return { status: 400, json: { error: 'RsSmart POS cannot be added online yet — sign up without it, or contact us' } };
    const reserved = new Set(['sairah', 'demo', 'admin', 'www', 'api', 'test', ...String(env.RESERVED_IDS || '').split(',').map((x) => x.trim()).filter(Boolean)]);
    if (reserved.has(s.id)) return { status: 409, json: { error: 'That company id is taken — choose another' } };
    const [taken, takenSignup] = await Promise.all([db.get(`companies/${s.id}`), db.get(`signups/${s.id}`)]);
    if (taken || (takenSignup && takenSignup.status !== 'payment')) return { status: 409, json: { error: 'That company id is taken — choose another' } };
    const day = today();
    const lim = (await db.get(`limits/${day}`)) || { total: 0, ip: {} };
    const ipKey = String(ip).replace(/[^0-9a-fA-F:.]/g, '').replace(/[.:]/g, '_').slice(0, 60) || 'unknown';
    if (lim.total >= (Number(env.SIGNUP_DAILY_LIMIT) || 10) || (lim.ip[ipKey] || 0) >= 3) return { status: 429, json: { error: 'Too many sign-ups today — please try again tomorrow or contact us' } };
    await db.set(`limits/${day}`, { total: lim.total + 1, ip: { ...lim.ip, [ipKey]: (lim.ip[ipKey] || 0) + 1 } });

    const trialDays = Number(prices.trialDays) || 0;
    const trialEnd = trialDays ? B.addPeriod(day, 'day', trialDays) : '';
    const q = s.quote;
    const pay = q.provider === 'stripe' ? await stripeCheckout(s, q, trialDays, back) : await billplzBill(s, q, trialEnd || day, back, true);
    const company = {
      id: s.id, country: s.country, email: s.email, provider: q.provider, plan: q.planId, period: q.period, currency: q.currency, amount: q.amount, pos: !!s.pos,
      branding: !!q.setup, ...(q.setup ? { brandingFee: q.setup.amount } : {}),
      ...(q.package ? { products: q.products, userLimit: q.userLimit } : {}),
      paidUntil: trialEnd, trialEnd, payUrl: pay.url, createdAt: new Date().toISOString(),
      ...(pay.bill ? { billplzBillId: pay.bill, billFor: trialEnd || day } : { stripeSession: pay.session }),
    };
    const { quote, ...fields } = s;
    // Set up now only for a Billplz trial (no card is taken). A Stripe sign-up is set up when
    // its checkout completes (card saved, trial started); without a trial, when the first payment arrives.
    const now = q.provider === 'billplz' && trialDays > 0;
    await db.set(`signups/${s.id}`, { ...fields, ip: ipKey, status: now ? 'setting_up' : 'payment', at: new Date().toISOString() });
    await db.set(`brands/${s.id}`, { color: s.color || '', logo, region: s.region || '', at: new Date().toISOString() });
    if (now) {
      await db.set(`companies/${s.id}`, company);
      await setUp(s, { due: trialEnd, pay_url: pay.url }, trialEnd);
    } else {
      await db.set(`pending/${s.id}`, company);
    }
    return { status: 200, json: { ok: true, payUrl: pay.url, trialEnd, appUrl: `https://${s.id}-app.web.app`, provider: q.provider, ...(s.pos ? { posUsername: s.id } : {}) } };
  }

  /** The company is paid up to `until`: active, the next payment due then. */
  async function paidUntil(id, until, extra = {}) {
    await db.update(`companies/${id}`, { paidUntil: until, lastPaidAt: new Date().toISOString(), ...extra });
    await setPlan(id, { status: 'active', due: until, pay_url: '' });
    await posFollow(id, { op: 'paidUntil', until });
  }
  /** First payment without a trial: now set the company up. */
  async function startIfPending(id, until) {
    const p = await db.get(`pending/${id}`);
    if (!p) return false;
    const s = await db.get(`signups/${id}`);
    await db.set(`companies/${id}`, { ...p, paidUntil: until });
    await db.del(`pending/${id}`);
    await db.update(`signups/${id}`, { status: 'setting_up' });
    // With a trial (card saved, nothing paid yet) the shop is on trial too; otherwise it is paid already.
    await setUp({ ...s, pos: !!(s.pos || p.pos) }, { due: until }, until, p.trialEnd && until === p.trialEnd ? '' : until);
    return true;
  }

  // ───────── Billplz (Malaysia) ─────────
  /** POST /api/billplz — Billplz's callback when a bill is paid. */
  /** Has this provider event been handled already? Records it when not. */
  async function firstTime(key, entry) {
    if (await db.get(`paymentEvents/${key}`)) return false;
    await db.set(`paymentEvents/${key}`, { ...entry, at: new Date().toISOString() });
    return true;
  }

  async function billplzCallback(fields) {
    if (!B.billplzVerify(fields, env.BILLPLZ_X_SIGNATURE)) return { status: 401, text: 'bad signature' };
    if (!B.billplzPaid(fields)) return { status: 200, text: 'OK' };
    const c = (await db.find('companies', 'billplzBillId', fields.id)) || (await db.find('pending', 'billplzBillId', fields.id));
    if (!c) return { status: 200, text: 'OK (unknown bill)' };
    if (c.lastBillPaid === fields.id) return { status: 200, text: 'OK (already done)' };
    if (!(await firstTime(`billplz_${String(fields.id).replace(/[^\w-]/g, '')}`, { provider: 'billplz', company: c.id, kind: 'paid', amount: Number(fields.paid_amount || 0) / 100 }))) return { status: 200, text: 'OK (already done)' };
    const until = B.periodEnd(today(), c.paidUntil, c.period);
    if (await startIfPending(c.id, until)) { await db.update(`companies/${c.id}`, { lastBillPaid: fields.id }); return { status: 200, text: 'OK' }; }
    await paidUntil(c.id, until, { lastBillPaid: fields.id });
    return { status: 200, text: 'OK' };
  }

  /** Daily: a new Billplz bill for each Malaysian company whose paid period ends within 7 days. */
  async function renewals() {
    const soon = B.addPeriod(today(), 'day', 7);
    const due = (await db.all('companies')).filter((c) => c.provider === 'billplz' && c.paidUntil && c.paidUntil <= soon && c.billFor !== c.paidUntil && c.status !== 'closed');
    const done = [];
    for (const c of due) {
      const s = (await db.get(`signups/${c.id}`)) || { id: c.id, name: c.id, email: c.email };
      const q = B.quote(prices, c.plan, c.country, c.period, { pos: !!c.pos });
      const bill = await billplzBill(s, q, c.paidUntil);
      await db.update(`companies/${c.id}`, { billplzBillId: bill.bill, billFor: c.paidUntil, payUrl: bill.url });
      await setPlan(c.id, { due: c.paidUntil, pay_url: bill.url });
      await posFollow(c.id, { op: 'due', payUrl: bill.url });
      done.push(c.id);
    }
    return done;
  }

  // ───────── Stripe (everyone else) ─────────
  /** POST /api/stripe — Stripe's webhook. rawBody is the exact request body. */
  async function stripeWebhook(rawBody, signature) {
    if (!B.stripeVerify(rawBody, signature, env.STRIPE_WEBHOOK_SECRET)) return { status: 400, text: 'bad signature' };
    const evt = JSON.parse(rawBody);
    const a = B.stripeAction(evt);
    if (!a) return { status: 200, text: 'ignored' };
    // Stripe may send an event more than once: handle each one once.
    if (evt.id && !(await firstTime(`stripe_${String(evt.id).replace(/[^\w-]/g, '')}`, { provider: 'stripe', type: String(evt.type || ''), company: a.company, kind: a.kind }))) return { status: 200, text: 'OK (already done)' };
    if (a.kind === 'started') {
      const pending = await db.get(`pending/${a.company}`);
      if (!pending && !(await db.get(`companies/${a.company}`))) return { status: 200, text: 'OK (unknown company)' };
      await db.update(`${pending ? 'pending' : 'companies'}/${a.company}`, { stripeCustomer: a.customer, stripeSubscription: a.subscription });
      // Checkout done (card saved): with a trial, set the company up now; payment is due when it ends.
      if (pending && pending.trialEnd) await startIfPending(a.company, pending.trialEnd);
      return { status: 200, text: 'OK' };
    }
    if (a.kind === 'paid') {
      if (await startIfPending(a.company, a.paidUntil)) return { status: 200, text: 'OK' };
      await paidUntil(a.company, a.paidUntil, { lastFailure: null });
    }
    if (a.kind === 'failed') {
      const failure = { at: today(), provider: 'stripe', attempts: a.attempts || 1, nextTry: a.nextTry || '', amount: a.amount || 0, currency: a.currency || '' };
      await db.update(`companies/${a.company}`, { lastFailure: failure });
      // The company's admins see this with the "Pay now" button; the owner console shows it too.
      await setPlan(a.company, { status: 'due', due: today(), pay_url: a.payUrl, message: B.failureNote(failure) });
      await posFollow(a.company, { op: 'due', payUrl: a.payUrl });
    }
    if (a.kind === 'cancelled') { await db.update(`companies/${a.company}`, { cancelled: true }); await setPlan(a.company, { status: 'active', due: a.until || today() }); }
    return { status: 200, text: 'OK' };
  }

  /** GET /api/brand/<id>: the colour and logo from the sign-up, for the set-up workflow (public: they go on the company's own app). */
  async function brand(id) {
    if (!/^[a-z][a-z0-9-]{2,19}$/.test(String(id || ''))) return { status: 404, json: { error: 'Not found' } };
    const b = await db.get(`brands/${id}`);
    return b ? { status: 200, json: { color: b.color || '', logo: b.logo || '', region: b.region || '' } } : { status: 404, json: { error: 'Not found' } };
  }

  return { signup, brand, billplzCallback, renewals, stripeWebhook, workflow, rspos, posReady, label };
}

module.exports = { create };
