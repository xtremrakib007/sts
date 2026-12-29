// ═══════════════ SaaS stage 6: self sign-up and payments — the rules ═══════════════
// Pure functions, used by the platform functions (saas/platform/functions)
// and tested in tests/saas-billing.test.js:
//   quote()                 the price of a plan, or of a package, for a country and period
//   parsePackage()          "sales+erp+whatsapp:25" → the products and the staff asked for
//   provider()              Billplz (Malaysia, MYR) or Stripe (everyone else)
//   billplzVerify()         a Billplz callback / redirect is genuine (X-Signature)
//   stripeVerify()          a Stripe webhook is genuine (Stripe-Signature)
//   stripeAction()          what a Stripe event means for the company's plan
//   periodEnd()             the paid-until date after a payment
//   signupInput()           the sign-up form, checked (RsPOS added or not, own branding or not)
//   brandingFee()           the one-time own-branding fee (prices.branding.setup) in a currency
(function (root) {
  'use strict';
  const crypto = typeof require === 'function' ? require('crypto') : null;

  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const COUNTRIES = ['MY', 'BD', 'IN', 'SG', 'NP', 'PK', 'TH'];
  // Where the company's data is kept (saas/provision.js REGIONS, the same list).
  const DATA_REGIONS = {
    'asia-southeast1': 'Singapore', 'asia-south1': 'India (Mumbai)', 'europe-west1': 'European Union (Belgium)',
    'europe-west3': 'European Union (Frankfurt)', 'europe-west2': 'United Kingdom (London)', 'us-central1': 'United States (Iowa)',
    'australia-southeast1': 'Australia (Sydney)', 'me-central2': 'Saudi Arabia (Dammam)', 'asia-northeast1': 'Japan (Tokyo)',
  };

  /** "RsSmart Sales + ERP + WhatsApp Automation": the brand once, not on every product. */
  function packageName(names, app) {
    const pre = app ? `${app} ` : '';
    let seen = false;
    return names.map((n) => {
      if (!pre || !n.startsWith(pre)) return n;
      if (seen) return n.slice(pre.length);
      seen = true;
      return n;
    }).join(' + ');
  }

  /** The currency an RsSmart POS shop keeps its books in (RsPOS: MYR, SGD, IDR or USD). */
  const posCurrency = (currency) => (['MYR', 'SGD', 'IDR', 'USD'].includes(currency) ? currency : 'USD');

  /** Which payment provider a country uses. */
  const provider = (country) => (String(country).toUpperCase() === 'MY' ? 'billplz' : 'stripe');

  // ───────── Packages: any of the five products ─────────
  const PRODUCT_ORDER = ['sales', 'erp', 'shop', 'pos', 'whatsapp'];
  const PRODUCT_MODULES = { sales: ['sales'], erp: ['erp', 'hr'], shop: ['shop'], pos: ['pos'], whatsapp: ['whatsapp'] };
  /**
   * A package id: the products joined by "+", in a fixed order, and optionally
   * ":<staff>" (staff accounts wanted). "erp+sales" and "sales+erp" are the same.
   * Returns null for a plan id ("pro") or anything else.
   */
  function parsePackage(id) {
    const m = /^([a-z+]+)(?::(\d{1,4}))?$/.exec(String(id || '').trim().toLowerCase());
    if (!m) return null;
    const parts = m[1].split('+').filter(Boolean);
    if (!parts.length || parts.some((p) => !PRODUCT_ORDER.includes(p))) return null;
    const products = PRODUCT_ORDER.filter((p) => parts.includes(p));
    return { products, id: products.join('+'), staff: m[2] ? Number(m[2]) : 0 };
  }
  /** The bundle discount in percent for n products (prices.bundles: { "2": 10, … }; the highest key at or below n). */
  function bundlePct(prices, n) {
    const b = prices.bundles || {};
    const k = Object.keys(b).map(Number).filter((x) => x <= n).sort((a, c) => c - a)[0];
    return k ? Math.max(0, Math.min(90, Number(b[k]) || 0)) : 0;
  }
  const round2 = (x) => Math.round(x * 100) / 100;
  /**
   * Own branding (their logo and name on their own apps): a one-time fee on the
   * first bill only. Without it the company uses the RsSmart apps, at no extra cost.
   * Returns { name, amount, minor } or null (not asked for, or no fee in this currency).
   */
  function brandingFee(prices, currency, wanted = true) {
    if (!wanted) return null;
    const b = prices.branding || {};
    const amount = Number((b.setup || {})[currency]);
    if (!(amount > 0)) return null;
    return { name: b.name || 'Own branding', amount: round2(amount), minor: Math.round(amount * 100) };
  }
  /** The quote's first bill: the period's price plus the one-time branding fee. */
  function withSetup(q, setup) {
    const first = round2(q.amount + (setup ? setup.amount : 0));
    return { ...q, branding: !!setup, setup, firstAmount: first, firstMinor: Math.round(first * 100) };
  }
  /**
   * The price of a package: the products' prices, less the bundle discount,
   * plus a seat for each staff account above the users the products include.
   */
  function quotePackage(prices, pkg, country, period, opts = {}) {
    const p = typeof pkg === 'string' ? parsePackage(pkg) : pkg;
    if (!p || !p.products.length) throw new Error('Choose at least one product');
    if (!['month', 'year'].includes(period)) throw new Error('Monthly or yearly');
    const all = prices.products || {};
    const c = String(country || '').toUpperCase();
    let currency = (prices.currencies || {})[c] || 'USD';
    if (p.products.some((x) => !(all[x] && all[x].prices && all[x].prices[currency]))) currency = 'USD';
    if (c === 'MY' && currency !== 'MYR') throw new Error('Malaysia pays in MYR');
    const lines = p.products.map((x) => {
      const amount = Number(all[x] && all[x].prices && all[x].prices[currency] && all[x].prices[currency][period]);
      if (!(amount > 0)) throw new Error(`No price for ${x}`);
      return { product: x, name: all[x].name || x, amount, users: Number(all[x].users) || 0 };
    });
    const list = round2(lines.reduce((a, l) => a + l.amount, 0));
    const discountPct = bundlePct(prices, lines.length);
    const discount = round2(list * discountPct / 100);
    const included = lines.reduce((a, l) => a + l.users, 0);
    const staffWanted = Number(opts.staff != null ? opts.staff : p.staff) || 0;
    const max = Number(prices.maxStaff) || 2000;
    if (staffWanted && (!Number.isInteger(staffWanted) || staffWanted < 1 || staffWanted > max)) throw new Error(`Staff: 1–${max}`);
    const userLimit = Math.max(included, staffWanted);
    const extra = userLimit - included;
    const seat = Number(((prices.seat || {})[currency] || {})[period]) || 0;
    if (extra > 0 && !(seat > 0)) throw new Error('No price for extra staff in this currency');
    const seats = round2(extra * seat);
    const amount = round2(list - discount + seats);
    const pos = p.products.includes('pos') ? { name: all.pos.name, plan: ((prices.addons || {}).pos || {}).plan || 'business', amount: lines.find((l) => l.product === 'pos').amount, currency: posCurrency(currency) } : null;
    return withSetup({
      planId: p.id + (extra > 0 ? `:${userLimit}` : ''), package: true, products: p.products,
      name: packageName(lines.map((l) => l.name), (prices.brand || {}).app),
      modules: [...new Set(p.products.flatMap((x) => PRODUCT_MODULES[x]))],
      userLimit, included, extraStaff: extra, seat, seats, lines, list, discountPct, discount,
      currency, period, amount, minor: Math.round(amount * 100), provider: provider(c), pos,
    }, opts.branding ? brandingFee(prices, currency) : null);
  }

  /** The plan, its price and currency (smallest unit too) for a country and period.
   *  opts.pos: RsPOS added to the plan (prices.addons.pos), billed together.
   *  opts.branding: own branding; its one-time fee is in setup / firstAmount, not amount.
   *  A package id ("sales+erp", "erp+whatsapp:40") is priced by quotePackage. */
  function quote(prices, planId, country, period, opts = {}) {
    if (!(prices.plans || {})[planId] && parsePackage(planId)) return quotePackage(prices, planId, country, period, opts);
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
    return withSetup({ planId, name: plan.name, modules: plan.modules, userLimit: plan.userLimit, currency, period, amount, minor: Math.round(amount * 100), provider: provider(c), pos },
      opts.branding ? brandingFee(prices, currency) : null);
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
   *   failed → due now, with the invoice's payment link, the tries so far and the next one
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
        // How many tries so far, and when Stripe tries again (none: it has given up).
        return company ? { company, kind: 'failed', payUrl: o.hosted_invoice_url || '', attempts: Number(o.attempt_count) || 1,
          nextTry: o.next_payment_attempt ? day(o.next_payment_attempt) : '', amount: (o.amount_due || 0) / 100, currency: String(o.currency || '').toUpperCase() } : null;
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
    const color = /^#[0-9a-f]{6}$/i.test(String(v.color || '')) ? String(v.color).toLowerCase() : '';
    const region = String(v.region || '');
    if (region && !DATA_REGIONS[region]) throw new Error('Choose where your data is kept');
    const period = v.period === 'year' ? 'year' : 'month';
    const branding = v.branding === true || v.branding === 'true' || v.branding === 'on' || v.branding === 'own';
    // The package builder sends the products picked (and the staff wanted); older pages send a plan id.
    const products = Array.isArray(v.products) ? v.products : (typeof v.products === 'string' && v.products ? v.products.split(/[,+]/) : null);
    if (products) {
      const p = parsePackage(products.map((x) => String(x).trim()).join('+'));
      if (!p) throw new Error('Choose at least one product');
      const staff = v.staff == null || v.staff === '' ? 0 : Number(v.staff);
      const q = quotePackage(prices, p, country, period, { staff, branding });
      if (branding && !q.setup) throw new Error('Own branding cannot be ordered online in this currency yet — contact us');
      return { id, name, short, country, email, phone, domain, color, region, plan: q.planId, period: q.period, pos: !!q.pos, products: q.products, branding, quote: q };
    }
    const pos = v.pos === true || v.pos === 'true' || v.pos === 'on';
    const q = quote(prices, String(v.plan || ''), country, period, { pos, branding });
    if (branding && !q.setup) throw new Error('Own branding cannot be ordered online in this currency yet — contact us');
    return { id, name, short, country, email, phone, domain, color, region, plan: q.planId, period: q.period, pos, branding, quote: q };
  }

  /** The line the company's admins see after a failed card payment (at most 200 characters). */
  function failureNote(f) {
    const amt = f && f.amount ? `${f.currency || ''} ${Number(f.amount).toFixed(2)} `.trimStart() : '';
    const tries = f && f.attempts > 1 ? ` (try ${f.attempts})` : '';
    const next = f && f.nextTry ? ` It is tried again on ${f.nextTry}, or pay now with the link.` : ' It will not be tried again: pay now with the link.';
    return (`The card payment ${amt ? 'of ' + amt : ''}failed${tries}.` + next).replace(/\s+/g, ' ').slice(0, 200);
  }

  const api = { COUNTRIES, DATA_REGIONS, PRODUCT_ORDER, PRODUCT_MODULES, parsePackage, bundlePct, brandingFee, quotePackage, provider, posCurrency, quote, addPeriod, periodEnd, billplzSignature, billplzVerify, billplzPaid, stripeVerify, stripeAction, failureNote, signupInput };
  root.SaasBilling = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
