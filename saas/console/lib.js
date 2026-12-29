// ═══════════════ SaaS owner console: the logic (tests/saas-console.test.js) ═══════════════
// Turns the company profiles (saas/tenants/*.json, read through the GitHub
// API) and the daily status (status.json on the saas-status branch) into the
// rows the console shows, and builds the workflow runs its buttons start.
(function (root) {
  'use strict';

  const WORKFLOWS = {
    plan: 'saas-set-plan.yml',
    deploy: 'saas-deploy.yml',
    apk: 'saas-apk.yml',
    create: 'saas-new-company.yml',
    status: 'saas-status.yml',
    pos: 'saas-pos-plan.yml',
    // Sairah (company #1): its own workflows, with its own keys
    sairahSite: 'deploy.yaml',
    sairahBackend: 'firebase-backend-deploy.yml',
    sairahApk: 'android-apk.yml',
  };
  // Any mix: a company may have bought one product or all five (js/plan.js PRODUCTS).
  const MODULES = ['sales', 'erp', 'hr', 'shop', 'pos', 'whatsapp'];
  const ID = /^[a-z][a-z0-9-]{2,19}$/;
  // What "SaaS: new company" takes as a package: products (saas/prices.json) or an older plan id.
  const PRODUCTS = ['sales', 'erp', 'pos', 'shop', 'whatsapp', 'hr'];
  const PLANS = ['starter', 'pro', 'business'];
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  /** Base64 file content from the GitHub API → text (UTF-8). */
  function decode(b64) {
    const bin = (typeof atob === 'function' ? atob : (s) => Buffer.from(s, 'base64').toString('binary'))(String(b64 || '').replace(/\n/g, ''));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  /** One row per company: Sairah (company #1) first, then locked, payment due, the rest. */
  function rows(tenants, status) {
    const live = {};
    for (const c of (status && status.companies) || []) live[c.id] = c;
    return (tenants || []).filter((t) => t && t.id).map((t) => {
      const s = live[t.id] || {};
      const own = t.id === 'sairah';
      const plan = own ? {} : t.plan || {};
      return {
        id: t.id,
        own,
        name: (t.company || {}).legalName || t.id,
        short: (t.company || {}).shortName || '',
        country: (t.locale || {}).country || 'MY',
        profile: t.status || '',
        project: ((t.firebase || {}).app || {}).projectId || '',
        modules: Array.isArray(t.modules) && t.modules.length ? t.modules : MODULES,
        userLimit: Number(plan.userLimit) || null,
        payment: plan.status || 'active',
        dueDate: plan.dueDate || '',
        standing: s.standing || '',
        lockDay: s.lockDay || '',
        staff: s.staff == null ? null : s.staff,
        orders: s.orders == null ? null : s.orders,
        // Is it being used? (saas/status.js)
        ordersWeek: s.ordersWeek == null ? null : s.ordersWeek, lastSignin: s.lastSignin || '', setup: s.setup || null,
        error: s.error || '',
        warning: s.warning || '',
        // A failed subscription payment, as the company's admins see it (the platform's note).
        payNote: (s.plan && s.plan.message) || '',
        // For the welcome and payment messages (welcome, reminder).
        email: (t.contact || {}).email || '', phone: (t.contact || {}).phone || '', payUrl: plan.payUrl || '',
        tenant: own ? t : { ...t, plan: { ...plan, ...(s.plan && s.plan.dueDate ? { dueDate: s.plan.dueDate } : {}) } },
      };
    }).sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
  }
  // Locked first, then payment due, then the rest.
  const order = (r) => (r.own ? -1 : r.standing === 'suspended' || r.payment === 'suspended' ? 0 : r.standing === 'due' || r.payment === 'due' ? 1 : r.profile === 'setup' ? 3 : 2);

  /** The coloured label on a company. */
  /**
   * How a company is doing, for a call before it slips away. today: YYYY-MM-DD.
   * → { flags: [text], call (bool), daysToDue (null when no date) }
   * Flags: no sign-in for 7+ days, no orders in the last 7 days, "Getting started"
   * under half done. A call is needed when a trial or a payment is 14 days away
   * or less (or already due) and there is a flag; or on any company that has not
   * signed in for 14 days.
   */
  function health(r, today) {
    if (r.own || r.error || r.profile === 'closed' || r.profile === 'setup') return { flags: [], call: false, daysToDue: null };
    const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
    const due = (r.tenant && r.tenant.plan && r.tenant.plan.dueDate) || r.dueDate || '';
    const daysToDue = DATE.test(due) ? days(today, due) : null;
    const since = r.lastSignin ? days(String(r.lastSignin).slice(0, 10), today) : null;
    const flags = [];
    if (since == null) flags.push('Never signed in'); else if (since >= 7) flags.push(`No sign-in for ${since} days`);
    if (r.ordersWeek === 0) flags.push('No orders this week');
    if (r.setup && r.setup.total && r.setup.pct < 50) flags.push(`Getting started ${r.setup.pct}%`);
    const near = daysToDue != null && daysToDue <= 14;
    const call = (near && flags.length > 0) || (since != null && since >= 14) || (since == null && near);
    return { flags, call, daysToDue };
  }
  // ───────── Referrals: "Refer a business" in each company's ERP ─────────
  /** A company's referral code (its link: rssmart.org/signup/?ref=<code>): its Firebase project without "-app". */
  const refCode = (t) => String((((t || {}).firebase || {}).app || {}).projectId || (t || {}).id || '').replace(/-app$/, '');
  /** The company a code belongs to, or null. */
  const referrer = (rows, code) => (rows || []).find((r) => r.tenant && (refCode(r.tenant) === code || r.id === code)) || null;
  /** The plan change for a free month: 30 days onto the due date (or onto today, if that is later). */
  function freeMonth(r, today) {
    const due = (r.tenant && r.tenant.plan && r.tenant.plan.dueDate) || r.dueDate || '';
    const from = DATE.test(due) && due > today ? due : today;
    return { id: r.id, status: 'keep', due: new Date(Date.parse(from + 'T00:00:00Z') + 30 * 864e5).toISOString().slice(0, 10) };
  }

  /** Companies whose trial or payment falls in the next 7 days (or is due now, not yet locked), soonest first. */
  function dueSoon(rows, today) {
    return (rows || []).map((r) => ({ r, h: health(r, today) }))
      .filter(({ r, h }) => h.daysToDue != null && h.daysToDue <= 7 && h.daysToDue >= -14 && r.standing !== 'suspended' && r.payment !== 'suspended')
      .sort((a, b) => a.h.daysToDue - b.h.daysToDue);
  }

  function badge(r) {
    if (r.own) return { text: 'Company #1 · everything included', tone: 'green' };
    if (r.profile === 'setup') return { text: 'Being set up', tone: 'grey' };
    if (r.profile === 'paused' || r.profile === 'closed') return { text: r.profile === 'paused' ? 'Updates paused' : 'Closed', tone: 'grey' };
    if (r.standing === 'suspended' || r.payment === 'suspended') return { text: 'Locked', tone: 'red' };
    if (r.standing === 'due' || r.payment === 'due') return { text: r.dueDate ? `Payment due ${r.dueDate}` : 'Payment due', tone: 'amber' };
    if (r.profile === 'trial') return { text: 'Trial', tone: 'blue' };
    return { text: 'Active', tone: 'green' };
  }

  /** "12 / 30 staff" (or what is known). */
  const staffText = (r) => (r.staff == null ? (r.userLimit ? `limit ${r.userLimit} staff` : 'no limit') : r.userLimit ? `${r.staff} / ${r.userLimit} staff` : `${r.staff} staff`);

  // ───────── RsPOS shops (stage 8; status.json → pos) ─────────
  const POS_GRACE_DAYS = 7;
  const DAY = 86400000;
  /** A shop's standing, as RsPOS works it out (RsPOS2/src/lib/subscription.js). */
  function posState(sub, now = Date.now()) {
    if (!sub) return { state: 'active', endsAt: '' };
    if (sub.status === 'suspended') return { state: 'suspended', endsAt: '' };
    const end = sub.status === 'trial' ? sub.trialEndsAt : sub.paidUntil;
    const t = end ? Date.parse(end) : 0;
    if (!t) return { state: 'active', endsAt: '' };
    const endsAt = new Date(t).toISOString().slice(0, 10);
    if (now < t) return { state: sub.status === 'trial' ? 'trial' : 'active', endsAt };
    return { state: now < t + POS_GRACE_DAYS * DAY ? 'grace' : 'expired', endsAt };
  }
  /** One row per RsPOS shop: stopped first, then in grace, then by end date. */
  function posRows(status, now = Date.now()) {
    const rank = { suspended: 0, expired: 1, grace: 2, trial: 3, active: 4 };
    return ((status && status.pos) || []).filter((c) => c && c.id).map((c) => {
      const sub = c.subscription || null;
      const st = posState(sub, now);
      return {
        id: c.id, name: c.name || c.id, currency: c.currency || '', state: st.state, endsAt: st.endsAt,
        plan: (sub && sub.plan) || '', billedBy: (sub && sub.billedBy) || '', platformCompany: c.platformCompany || '',
        username: c.ownerUsername || '', payDue: !!(sub && sub.payUrl), closure: !!c.closureRequested, createdVia: c.createdVia || '',
      };
    }).sort((a, b) => rank[a.state] - rank[b.state] || (a.endsAt || '9').localeCompare(b.endsAt || '9') || a.name.localeCompare(b.name));
  }
  /** The coloured label on an RsPOS shop. */
  function posBadge(r) {
    if (r.state === 'suspended') return { text: 'Locked', tone: 'red' };
    if (r.state === 'expired') return { text: `Selling stopped (ended ${r.endsAt})`, tone: 'red' };
    if (r.state === 'grace') return { text: `Overdue since ${r.endsAt}`, tone: 'amber' };
    if (r.payDue) return { text: 'Payment due', tone: 'amber' };
    if (r.state === 'trial') return { text: r.endsAt ? `Trial until ${r.endsAt}` : 'Trial', tone: 'blue' };
    return { text: r.endsAt ? `Paid until ${r.endsAt}` : 'Active', tone: 'green' };
  }

  /** Workflow inputs for a button, checked; throws a message for the person. */
  function inputs(kind, v) {
    const id = String(v.id || '').trim();
    if (kind !== 'status' && kind !== 'pos' && !ID.test(id)) throw new Error('Company id: 3–20 lower-case letters, digits or dashes, starting with a letter');
    if (kind === 'plan') {
      const out = { id, status: v.status || 'keep' };
      if (!['keep', 'active', 'due', 'suspended'].includes(out.status)) throw new Error('Choose a payment status');
      if (out.status === 'due' && !DATE.test(v.due || '')) throw new Error('Payment due needs a due date');
      if (v.due) { if (!DATE.test(v.due)) throw new Error('Due date like 2026-12-01'); out.due = v.due; }
      if (v.users !== '' && v.users != null) { const u = Number(v.users); if (!(u > 0) || !Number.isInteger(u)) throw new Error('Staff allowed: a whole number above 0'); out.users = String(u); }
      if (v.modules) {
        const m = (Array.isArray(v.modules) ? v.modules : String(v.modules).split(',')).map((x) => x.trim()).filter(Boolean);
        if (m.some((x) => !MODULES.includes(x))) throw new Error('Unknown module');
        if (!m.length) throw new Error('Keep at least one product');
        out.modules = [...new Set(m)].join(',');
      }
      if (v.message) out.message = String(v.message).slice(0, 200);
      return out;
    }
    if (kind === 'deploy') {
      const part = v.part || 'all';
      if (!['all', 'app', 'shop'].includes(part)) throw new Error('Choose what to deploy');
      return { id, part };
    }
    if (kind === 'apk') return { only: id };
    if (kind === 'create') {
      const name = String(v.name || '').trim(), short = String(v.short || '').trim().toUpperCase();
      if (!name || !short) throw new Error('Legal name and short name are needed');
      if (!/^[A-Z0-9]{2,8}$/.test(short)) throw new Error('Short name: 2–8 letters or digits, e.g. RTL');
      const country = String(v.country || 'MY').trim().toUpperCase();
      const out = { id, name, short, country };
      // The online shop's name, also on WhatsApp messages (e.g. MYMART); empty = "<name> Online".
      const shop = String(v.shopName || '').trim();
      if (shop) { if (shop.length > 40 || /[<>"`$\\]/.test(shop)) throw new Error('Shop name: up to 40 letters, digits and spaces'); out.shop_name = shop; }
      if (v.domain) { if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(v.domain)) throw new Error('Domain like rahman.com.bd'); out.domain = String(v.domain).toLowerCase(); }
      // The package (saas/prices.json): a plan id, or products joined by + with the staff after a colon.
      const plan = String(v.plan || '').trim().toLowerCase().replace(/\s+/g, '');
      if (plan) {
        const m = /^([a-z]+(?:\+[a-z]+)*)(?::(\d{1,4}))?$/.exec(plan);
        const ids = m ? m[1].split('+') : [];
        const known = ids.length === 1 && PLANS.includes(ids[0]) || (ids.length && ids.every((x) => PRODUCTS.includes(x)));
        if (!m || !known || (m[2] && !(Number(m[2]) > 0))) throw new Error('Package like sales+erp+whatsapp:30 (products: sales, erp, pos, shop, whatsapp)');
        out.plan = plan;
      }
      const email = String(v.email || '').trim();
      if (email) { if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check the email address'); out.email = email; }
      const phone = String(v.phone || '').trim();
      if (phone) { if (!/^\+?[\d\s()-]{8,20}$/.test(phone)) throw new Error('Mobile like 012-345 6789'); out.phone = phone; }
      if (v.due) { if (!DATE.test(v.due)) throw new Error('First payment due like 2027-01-10'); out.due = v.due; }
      return out;
    }
    if (kind === 'status') return {};
    if (kind === 'pos') {
      const shop = String(v.shop || '');
      if (!/^[\w-]{6,64}$/.test(shop)) throw new Error('RsPOS shop id missing');
      const op = String(v.op || '');
      if (!['extendTrial', 'recordPayment', 'suspend', 'reactivate'].includes(op)) throw new Error('Unknown RsPOS action');
      const out = { shop, op };
      if (op === 'extendTrial') { const d = v.days === '' || v.days == null ? 14 : Number(v.days); if (!(Number.isInteger(d) && d >= 1 && d <= 90)) throw new Error('Days: 1–90'); out.days = String(d); }
      if (op === 'recordPayment') {
        const m = Number(v.months);
        if (!(Number.isInteger(m) && m >= 1 && m <= 36)) throw new Error('Months paid: 1–36');
        out.months = String(m);
        if (v.plan) { if (!/^[a-z]{3,20}$/.test(v.plan)) throw new Error('Plan like starter'); out.plan = v.plan; }
      }
      return out;
    }
    if (kind === 'sairahSite' || kind === 'sairahBackend' || kind === 'sairahApk') return {};
    throw new Error('Unknown action');
  }

  /**
   * A "New company" form filled in from a link, e.g. from a sign-up on the website's
   * Demo requests page: /console/#new?id=kedaimaju&name=…&short=KMSB&country=MY&plan=sales+erp:20&lead=12.
   * Returns null when the link is not one. Only known fields, trimmed to a sane length.
   */
  function prefill(hash) {
    const m = /^#new(?:\?(.*))?$/.exec(String(hash || ''));
    if (!m) return null;
    const q = new URLSearchParams((m[1] || '').replace(/\+/g, '%2B'));
    const out = {};
    for (const k of ['id', 'name', 'short', 'country', 'domain', 'plan', 'email', 'phone', 'due', 'ref']) { const v = q.get(k); if (v) out[k] = v.trim().slice(0, 120); }
    const lead = Number(q.get('lead'));
    if (Number.isInteger(lead) && lead > 0) out.lead = lead;
    if (q.get('branding') === 'true') out.branding = true;
    return out;
  }

  // ───────── Messages to a company's owner: welcome, and before a payment ─────────
  // Written here, sent by you: the console opens WhatsApp or your email with the
  // text filled in (waLink, mailLink). English or Bahasa Melayu.
  const COUNTRY_CODE = { MY: '6', BD: '88', IN: '91', SG: '65', NP: '977', PK: '92', TH: '66' };
  const MS_MONTHS = ['Januari', 'Februari', 'Mac', 'April', 'Mei', 'Jun', 'Julai', 'Ogos', 'September', 'Oktober', 'November', 'Disember'];
  const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const longDate = (d, lang) => { if (!DATE.test(d || '')) return d || ''; const [y, m, day] = d.split('-').map(Number); return `${day} ${(lang === 'ms' ? MS_MONTHS : EN_MONTHS)[m - 1]} ${y}`; };
  const daysTo = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 864e5);
  const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  /** A company's Sales App address (its own Firebase Hosting). */
  const appUrl = (t) => { const pid = ((t.firebase || {}).app || {}).projectId; return pid ? `https://${pid}.web.app` : ''; };
  const langOf = (t, lang) => (lang === 'ms' || lang === 'en' ? lang : (t.locale || {}).language === 'ms' ? 'ms' : 'en');

  /** The welcome message, once its system is ready. o: { lang, apkUrl, helpUrl } → { subject, text } */
  function welcome(t, o = {}) {
    const lang = langOf(t, o.lang);
    const c = t.company || {};
    const url = appUrl(t);
    const due = (t.plan || {}).dueDate || '';
    const help = o.helpUrl || 'https://rssmart.org/help/';
    if (lang === 'ms') {
      return { subject: `Selamat datang ke RsSmart, ${c.legalName || c.name || ''}`, text: [
        `Selamat datang ke RsSmart, ${c.legalName || c.name || ''}! 🎉`, 'Sistem anda sudah sedia.', '',
        url ? `📱 Aplikasi Jualan: ${url}` : '', url ? `🏢 ERP: ${url}/portal/` : '', o.apkUrl ? `🤖 Aplikasi Android: ${o.apkUrl}` : '', '',
        'Langkah pertama:',
        '1. Buka Aplikasi Jualan dan cipta akaun pemilik (orang pertama yang membukanya menjadi pemilik).',
        '2. Dalam ERP, tambah kakitangan, produk dan pelanggan anda. Senarai semak "Getting started" di skrin utama menunjukkan caranya.',
        '3. Pasang aplikasi pada telefon wakil jualan anda.', '',
        `Bantuan: ${help}`,
        due ? `Percubaan percuma anda sehingga ${longDate(due, 'ms')}.` : '',
        'Ada soalan? Balas sahaja mesej ini, atau e-mel support@rssmart.org.', '— RsSmart oleh RS SMART SOLUTIONS',
      ].filter((x, i, a) => x !== '' || (a[i - 1] !== '' && i > 0)).join('\n').replace(/\n{3,}/g, '\n\n') };
    }
    return { subject: `Welcome to RsSmart, ${c.legalName || c.name || ''}`, text: [
      `Welcome to RsSmart, ${c.legalName || c.name || ''}! 🎉`, 'Your system is ready.', '',
      url ? `📱 Sales App: ${url}` : '', url ? `🏢 ERP: ${url}/portal/` : '', o.apkUrl ? `🤖 Android app: ${o.apkUrl}` : '', '',
      'First steps:',
      '1. Open the Sales App and create the owner account (the first person to open it becomes the owner).',
      '2. In the ERP, add your staff, products and customers. The "Getting started" checklist on the home screen shows the way.',
      '3. Install the app on your reps\' phones.', '',
      `Help: ${help}`,
      due ? `Your free trial runs until ${longDate(due, 'en')}.` : '',
      'Questions? Just reply to this message, or email support@rssmart.org.', '— RsSmart by RS SMART SOLUTIONS',
    ].filter((x, i, a) => x !== '' || (a[i - 1] !== '' && i > 0)).join('\n').replace(/\n{3,}/g, '\n\n') };
  }

  /**
   * Before (or after) a payment date. o: { lang, today, kind: 'trial'|'payment', amount, payUrl }
   * → { subject, text, days } (days: until the due date; below 0 when it has passed).
   */
  function reminder(t, o = {}) {
    const lang = langOf(t, o.lang);
    const p = t.plan || {};
    const due = p.dueDate || '';
    const today = o.today || new Date().toISOString().slice(0, 10);
    const days = DATE.test(due) ? daysTo(today, due) : null;
    const grace = Number.isFinite(Number(p.graceDays)) ? Number(p.graceDays) : 7;
    const lock = DATE.test(due) ? addDays(due, grace) : '';
    const name = (t.company || {}).shortName || (t.company || {}).legalName || '';
    const payUrl = /^https:\/\/\S+$/.test(String(o.payUrl || p.payUrl || '')) ? (o.payUrl || p.payUrl) : '';
    const amount = String(o.amount || '').trim();
    const trial = o.kind !== 'payment';
    if (lang === 'ms') {
      const when = days == null ? '' : days > 1 ? ` (dalam ${days} hari)` : days === 1 ? ' (esok)' : days === 0 ? ' (hari ini)' : '';
      const head = days != null && days < 0
        ? `Bayaran RsSmart anda perlu dibuat pada ${longDate(due, 'ms')}. Aplikasi akan dikunci pada ${longDate(lock, 'ms')} jika belum dibayar.`
        : trial ? `Percubaan percuma RsSmart anda tamat pada ${longDate(due, 'ms')}${when}.` : `Bayaran RsSmart anda yang seterusnya perlu dibuat pada ${longDate(due, 'ms')}${when}.`;
      return { days, subject: trial && !(days < 0) ? 'Percubaan RsSmart anda akan tamat' : 'Bayaran RsSmart anda', text: [
        `Hai pasukan ${name} 👋`, head,
        `Untuk terus menggunakannya tanpa gangguan${amount ? ` (pelan anda: ${amount})` : ''}: ${payUrl ? `bayar di sini ${payUrl}` : 'balas mesej ini dan kami akan menghantar bil anda'}.`,
        'Data anda kekal seperti biasa. Ada soalan? Balas sahaja, atau e-mel support@rssmart.org.', '— RsSmart',
      ].join('\n') };
    }
    const when = days == null ? '' : days > 1 ? ` (in ${days} days)` : days === 1 ? ' (tomorrow)' : days === 0 ? ' (today)' : '';
    const head = days != null && days < 0
      ? `Your RsSmart payment was due on ${longDate(due, 'en')}. The app locks on ${longDate(lock, 'en')} if it is not paid.`
      : trial ? `Your RsSmart free trial ends on ${longDate(due, 'en')}${when}.` : `Your next RsSmart payment is due on ${longDate(due, 'en')}${when}.`;
    return { days, subject: trial && !(days < 0) ? 'Your RsSmart trial is ending' : 'Your RsSmart payment', text: [
      `Hi ${name} team 👋`, head,
      `To keep using it without a break${amount ? ` (your plan: ${amount})` : ''}: ${payUrl ? `pay here ${payUrl}` : 'reply to this message and we will send your bill'}.`,
      'Your data stays as it is. Questions? Just reply, or email support@rssmart.org.', '— RsSmart',
    ].join('\n') };
  }

  /** wa.me link to a mobile number written the local way (012-345 6789 in Malaysia → 60123456789). */
  function waLink(phone, text, country) {
    let d = String(phone || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.startsWith('0')) d = country === 'MY' ? '6' + d : country === 'BD' ? '88' + d : (COUNTRY_CODE[country] || '') + d.slice(1);
    return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
  }
  /** mailto: link with the subject and text filled in. */
  const mailLink = (email, m) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '')) ? `mailto:${email}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.text)}` : '');
  /** The newest Android app release for a company (GitHub releases "apk-<id>-…"): its .apk download, or ''. */
  function apkUrl(releases, id) {
    const r = (releases || []).filter((x) => String(x.tag_name || '').startsWith(`apk-${id}-`)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    const a = r && (r.assets || []).find((x) => /\.apk$/.test(x.name || ''));
    return a ? a.browser_download_url : '';
  }

  /** The GitHub API call that starts a workflow. */
  function dispatch(repo, kind, v) {
    return {
      method: 'POST',
      path: `/repos/${repo}/actions/workflows/${WORKFLOWS[kind]}/dispatches`,
      body: { ref: 'main', inputs: inputs(kind, v) },
    };
  }

  /** Recent runs of the SaaS workflows only. */
  function saasRuns(runs) {
    const files = new Set(Object.values(WORKFLOWS));
    return (runs || []).filter((r) => files.has(String(r.path || '').split('/').pop()) || /^SaaS:/.test(r.name || ''))
      .map((r) => ({ name: r.name, status: r.status, conclusion: r.conclusion, at: r.created_at, url: r.html_url }));
  }

  const api = { WORKFLOWS, MODULES, PRODUCTS, PLANS, prefill, refCode, referrer, freeMonth, health, dueSoon, welcome, reminder, waLink, mailLink, apkUrl, appUrl, decode, rows, badge, staffText, inputs, dispatch, saasRuns, posState, posRows, posBadge };
  root.SaasConsole = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
