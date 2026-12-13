// ═══════════════ SaaS stage 6: self sign-up and payments — the rules ═══════════════
// Pure functions, used by the platform functions (saas/platform/functions)
// and tested in tests/saas-billing.test.js:
//   quote()                 the price of a plan for a country and period
//   provider()              Billplz (Malaysia, MYR) or Stripe (everyone else)
//   billplzVerify()         a Billplz callback / redirect is genuine (X-Signature)
//   stripeVerify()          a Stripe webhook is genuine (Stripe-Signature)
//   stripeAction()          what a Stripe event means for the company's plan
//   periodEnd()             the paid-until date after a payment
//   signupInput()           the sign-up form, checked (RsPOS added or not)
(function (root) {
  'use strict';
  const crypto = typeof require === 'function' ? require('crypto') : null;

  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const COUNTRIES = ['MY', 'BD', 'IN', 'SG', 'NP', 'PK', 'TH'];

  /** The currency an RsPOS shop keeps its books in (RsPOS: MYR, SGD, IDR or USD). */
  const posCurrency = (currency) => (['MYR', 'SGD', 'IDR', 'USD'].includes(currency) ? currency : 'USD');

  /** Which payment provider a country uses. */
  const provider = (country) => (String(country).toUpperCase() === 'MY' ? 'billplz' : 'stripe');

  /** The plan, its price and currency (smallest unit too) for a country and period.
   *  opts.pos: RsPOS added to the plan (prices.addons.pos), billed together. */
  function quote(prices, planId, country, period, opts = {}) {
    const plan = (prices.plans || {})[planId];
    if (!plan) throw new Error('Unknown plan');
    if (!['month', 'year'].includes(period)) throw new Error('Monthly or yearly');
    const c = String(country || '').toUpperCase();
    let currency = (prices.currencies || {})[c] || 'USD';
    if (!plan.prices[currency]) currency = 'USD';
    if (c === 'MY' && currency !== 'MYR') throw new Error('Malaysia pays in MYR');
    let amount = Number(plan.prices[currency][period]);
    if (!(amount > 0)) throw new Error('No price for this plan');
    let pos = null;
    if (opts.pos) {
      const add = (prices.addons || {}).pos;
      const ap = add && add.prices && add.prices[currency] && Number(add.prices[currency][period]);
      if (!(ap > 0)) throw new Error('No price for RsPOS in this currency');
      pos = { name: add.name, plan: add.plan || 'business', amount: ap, currency: posCurrency(currency) };
      amount += ap;
    }
    return { planId, name: plan.name, modules: plan.modules, userLimit: plan.userLimit, currency, period, amount, minor: Math.round(amount * 100), provider: provider(c), pos };
  }

  /** 'YYYY-MM-DD' + n days, or + 1 month / 1 year (end of month kept). */
  function addPeriod(ymd, period, n = 1) {
    const [y, m, d] = String(ymd).split('-').map(Number);
    const p2 = (x) => String(x).padStart(2, '0');
    let t;
    if (period === 'day') t = new Date(Date.UTC(y, m - 1, d + n));
    else {
      const months = period === 'year' ? 12 * n : n;
      const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
      t = new Date(Date.UTC(y, m - 1 + months, Math.min(d, last)));
    }
    return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}-${p2(t.getUTCDate())}`;
  }
  /** Paid until: one period after today, or after the current paid-until if that is later. */
  const periodEnd = (today, paidUntil, period) => addPeriod(paidUntil && paidUntil > today ? paidUntil : today, period);

  // ───────── Billplz ─────────
  /**
   * Billplz X-Signature: the key=value pairs (callback: all fields except
   * x_signature; redirect: the billplz[...] fields), sorted, joined with
   * '|', HMAC-SHA256 with the X-Signature key, hex.
   */
  function billplzSignature(fields, key) {
    // Redirect fields arrive as billplz[id] → "billplzid"
    const src = Object.keys(fields).filter((k) => !/x_signature\]?$/.test(k))
      .map((k) => `${k.replace(/[[\]]/g, '')}${fields[k] == null ? '' : fields[k]}`)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())).join('|');
    return crypto.createHmac('sha256', key).update(src).digest('hex');
  }
  function billplzVerify(fields, key) {
    const got = String((fields && (fields.x_signature || fields['billplz[x_signature]'])) || '');
    if (!got || !key) return false;
    const want = billplzSignature(fields, key);
    return want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
  }
  /** A Billplz bill is paid only when its callback says paid=true and state=paid. */
  const billplzPaid = (f) => String(f.paid) === 'true' && (!f.state || f.state === 'paid');

  // ───────── Stripe ─────────
  /** Stripe-Signature: t=<time>,v1=<HMAC-SHA256(secret, "<t>.<raw body>")>; 5 minutes' tolerance. */
  function stripeVerify(rawBody, header, secret, nowSec = Math.floor(Date.now() / 1000)) {
    if (!rawBody || !header || !secret) return false;
    const parts = Object.fromEntries(String(header).split(',').map((p) => p.split('=')).filter((p) => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
    const sigs = String(header).split(',').filter((p) => p.trim().startsWith('v1=')).map((p) => p.trim().slice(3));
    const t = Number(parts.t);
    if (!t || !sigs.length || Math.abs(nowSec - t) > 300) return false;
    const want = crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex');
    return sigs.some((s) => s.length === want.length && crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want)));
  }
  /**
   * What a Stripe event does to the company's plan (its id is in metadata.company):
   *   paid  → active, due date = the period's end
   *   failed → due now, with the invoice's payment link
   *   cancelled → due at the period's end
   */
  function stripeAction(event) {
    const o = (event && event.data && event.data.object) || {};
    // RsPOS's own card payments (same Stripe account) carry product "rspos": its functions handle them.
    const meta = (o.metadata && o.metadata.company && o.metadata) || (o.subscription_details && o.subscription_details.metadata) || (o.lines && o.lines.data && o.lines.data[0] && o.lines.data[0].metadata) || {};
    if (meta.product === 'rspos') return null;
    const company = (o.metadata && o.metadata.company) || (o.subscription_details && o.subscription_details.metadata && o.subscription_details.metadata.company) || (o.lines && o.lines.data && o.lines.data[0] && o.lines.data[0].metadata && o.lines.data[0].metadata.company) || '';
    const day = (sec) => (sec ? new Date(sec * 1000).toISOString().slice(0, 10) : '');
    switch (event && event.type) {
      case 'checkout.session.completed':
        return company ? { company, kind: 'started', customer: o.customer || '', subscription: o.subscription || '' } : null;
      case 'invoice.paid': {
        const line = (o.lines && o.lines.data && o.lines.data[0]) || {};
        return company ? { company, kind: 'paid', paidUntil: day(line.period && line.period.end), amount: (o.amount_paid || 0) / 100, currency: String(o.currency || '').toUpperCase() } : null;
      }
      case 'invoice.payment_failed':
        return company ? { company, kind: 'failed', payUrl: o.hosted_invoice_url || '' } : null;
      case 'customer.subscription.deleted':
        return company ? { company, kind: 'cancelled', until: day(o.current_period_end) } : null;
      default:
        return null;
    }
  }

  // ───────── The sign-up form ─────────
  function signupInput(v, prices) {
    const id = String(v.id || '').trim().toLowerCase();
    if (!ID.test(id)) throw new Error('Company id: 3–20 lower-case letters, digits or dashes, starting with a letter');
    const name = String(v.name || '').trim();
    if (name.length < 3 || name.length > 80) throw new Error('Enter the company\'s legal name');
    const short = String(v.short || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{2,8}$/.test(short)) throw new Error('Short name: 2–8 letters or digits');
    const country = String(v.country || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(country)) throw new Error('Choose the country');
    const email = String(v.email || '').trim().toLowerCase();
    if (!EMAIL.test(email)) throw new Error('Enter a valid email');
    const phone = String(v.phone || '').replace(/[^\d+]/g, '').slice(0, 20);
    const domain = String(v.domain || '').trim().toLowerCase();
    if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Error('Domain like rahman.com.bd');
    const pos = v.pos === true || v.pos === 'true' || v.pos === 'on';
    const q = quote(prices, String(v.plan || ''), country, v.period === 'year' ? 'year' : 'month', { pos });
    return { id, name, short, country, email, phone, domain, plan: q.planId, period: q.period, pos, quote: q };
  }

  const api = { COUNTRIES, provider, posCurrency, quote, addPeriod, periodEnd, billplzSignature, billplzVerify, billplzPaid, stripeVerify, stripeAction, signupInput };
  root.SaasBilling = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
