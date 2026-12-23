/* Statement — a customer's statement of account: the balance brought
 * forward, every invoice, credit note, payment and write-off in the period
 * with a running balance, the closing balance, how old the amount due is,
 * and the invoices still unpaid (with their signed copies).
 *
 * Built from the ERP's records (delivered orders, payments, credit notes,
 * approved write-offs) and the outlet's approved opening balance. Shared by
 * the ERP (/vendor/statement.js), the server (functions/statement.js, an
 * identical copy: the customer's page, statementApi, the monthly WhatsApp)
 * and tests/statement.test.js.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Statement = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(n(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const pad = (x) => String(x).padStart(2, '0');
  const MAX_MONTHS = 24;
  // The company's country (js/countries.js): its day, money and phone rules.
  const LOC = () => (typeof globalThis !== 'undefined' && globalThis.LOC)
    || (typeof require === 'function' ? (() => { try { return require('./countries.js').LOC; } catch (e) { return null; } })() : null);
  // Amount in words (js/receipts.js): loaded on the page, or next to this file on the server.
  const receipts = () => (typeof globalThis !== 'undefined' && globalThis.Receipts)
    || (typeof require === 'function' ? (() => { try { return require('./receipts.js'); } catch (e) { return null; } })() : null);

  // A date as YYYY-MM-DD. Timestamps and ISO times are read in Malaysia
  // (UTC+8), the company's day, as everywhere else.
  function day(v) {
    if (!v) return '';
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const ms = typeof v.toMillis === 'function' ? v.toMillis() : v && typeof v.seconds === 'number' ? v.seconds * 1000 : v instanceof Date ? v.getTime() : Date.parse(v);
    if (!Number.isFinite(ms)) return str(v).slice(0, 10);
    const L = LOC();
    if (L && L.dayStr) return L.dayStr(new Date(ms));
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }
  const isLive = (o) => o && o.status !== 'cancelled' && !o.appDeleted;
  const isDelivered = (o) => o.status === 'delivered' || o.deliveryStatus === 'delivered' || o.deliveryStatus === 'partially_delivered';
  const deliveredValue = (o) => n(o.deliveredTotal != null ? o.deliveredTotal : o.total);
  const payCounts = (c) => c && !c._deleted && !['rejected', 'void'].includes(str(c.status || c.erpStatus));
  const woCounts = (w) => !!w && w.status === 'approved' && !!w.appliedAt;
  const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400e3);

  // ── Periods ──────────────────────────────────────────────────────
  function monthRange(ym) {
    const m = str(ym).match(/^(\d{4})-(\d{2})$/);
    if (!m || +m[2] < 1 || +m[2] > 12) return null;
    const last = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate();
    return { from: `${m[1]}-${m[2]}-01`, to: `${m[1]}-${m[2]}-${pad(last)}` };
  }
  function lastMonth(today) {
    const [y, m] = str(today).split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
  }
  /** The usual period: the start of the month two months back, to today. */
  function defaultPeriod(today) {
    const [y, m] = str(today).split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 3, 1));
    return { from: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-01`, to: str(today) };
  }
  /** What is wrong with a period ('' when fine): real dates, in order, not ahead of today, 24 months at most. */
  function periodProblem(from, to, today) {
    const ok = (d) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(str(d))) return false;
      const [y, m, dd] = d.split('-').map(Number), x = new Date(Date.UTC(y, m - 1, dd));
      return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === dd;
    };
    if (!ok(from) || !ok(to)) return 'Choose the dates';
    if (from > to) return 'The start is after the end';
    if (today && from > today) return 'The period has not started yet';
    const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
    if (months >= MAX_MONTHS) return `${MAX_MONTHS} months at most`;
    return '';
  }

  /** The period in a link: YYYY-MM (one month) or YYYY-MM-DD_YYYY-MM-DD; anything else is the usual period. */
  function parsePeriod(v, today) {
    const m = monthRange(v);
    if (m) return { from: m.from, to: m.to > today ? today : m.to };
    const r = str(v).match(/^(\d{4}-\d{2}-\d{2})_(\d{4}-\d{2}-\d{2})$/);
    if (r && !periodProblem(r[1], r[2], today)) return { from: r[1], to: r[2] > today ? today : r[2] };
    return defaultPeriod(today);
  }
  /** The period as it goes in a link. */
  const periodParam = (from, to) => {
    const m = monthRange(str(from).slice(0, 7));
    return m && m.from === from && (m.to === to || to.slice(0, 7) === from.slice(0, 7)) ? from.slice(0, 7) : `${from}_${to}`;
  };

  /**
   * The statement for one customer (outlet).
   * @param {object} p
   * @param {Array} p.orders ERP orders of this outlet (delivered ones are billed)
   * @param {Array} p.collections ERP payments of this outlet
   * @param {Array} p.creditNotes ERP credit notes of this outlet
   * @param {Array} p.writeOffs bad-debt write-offs of this outlet
   * @param {object} p.outlet the outlet (name, approved opening balance)
   * @param {string} p.from YYYY-MM-DD
   * @param {string} p.to YYYY-MM-DD
   * @param {Set|Array} [p.signed] app order doc ids that have a signed invoice copy
   */
  function build({ orders = [], collections = [], creditNotes = [], writeOffs = [], outlet = {}, from, to, signed }) {
    const hasSigned = (id) => !!id && (signed instanceof Set ? signed.has(id) : Array.isArray(signed) && signed.includes(id));
    const entries = [];
    let customer = str(outlet.name);
    const opening = outlet.balanceStatus === 'approved' ? r2(outlet.openingBalance) : 0;
    if (opening > 0) {
      entries.push({ day: day(outlet.balanceApprovedAt || outlet.createdAt), type: 'opening', ref: 'Opening', detail: 'Opening balance (approved)', debit: opening, credit: 0, rank: 0 });
    }
    for (const o of orders) {
      if (!isLive(o) || !isDelivered(o)) continue;
      customer = customer || str(o.customer);
      const v = r2(deliveredValue(o));
      if (!(v > 0)) continue;
      const appDoc = str(o.appDocId);
      entries.push({ day: day(o.deliveredAt) || day(o.date || o.createdAt), type: 'invoice', ref: str(o.invoiceNo || o.orderId || o.id),
        orderId: str(o.orderId || o.id), detail: o.invoiceNo && o.orderId && o.invoiceNo !== o.orderId ? 'Order ' + o.orderId : (o.repName ? 'Sales by ' + o.repName : ''),
        debit: v, credit: 0, signed: hasSigned(appDoc) ? appDoc : '', rank: 1 });
    }
    for (const x of creditNotes) {
      const a = r2(x.amount);
      if (!(a > 0)) continue;
      entries.push({ day: day(x.createdAt || x.date), type: 'credit_note', ref: str(x.number || x.id),
        detail: ['Credit note', x.orderId ? 'order ' + x.orderId : '', x.reason || ''].filter(Boolean).join(' · '), debit: 0, credit: a, rank: 2 });
    }
    for (const x of collections) {
      if (!payCounts(x)) continue;
      const a = r2(x.amount);
      if (!(a > 0)) continue;
      entries.push({ day: str(x.date) || day(x.createdAt), type: 'payment', ref: str(x.collectionId || x.id),
        detail: ['Payment', x.method || x.mode, x.ref ? 'ref ' + x.ref : '', x.orderRef ? 'for ' + x.orderRef : ''].filter(Boolean).join(' · '), debit: 0, credit: a, rank: 3 });
    }
    for (const w of writeOffs) {
      if (!woCounts(w)) continue;
      const a = r2(w.amount);
      if (!(a > 0)) continue;
      entries.push({ day: day(w.appliedAt || w.decidedAt), type: 'write_off', ref: w.invoiceNo ? 'W/O ' + w.invoiceNo : 'Write-off',
        detail: 'Bad debt written off' + (w.invoiceNo ? ' · ' + w.invoiceNo : ''), debit: 0, credit: a, rank: 4 });
    }
    entries.sort((a, z) => (a.day || '').localeCompare(z.day || '') || a.rank - z.rank || a.ref.localeCompare(z.ref));
    let bf = 0;
    entries.filter((e) => (e.day || '') < from).forEach((e) => { bf += e.debit - e.credit; });
    bf = r2(bf);
    let bal = bf;
    const lines = entries.filter((e) => e.day >= from && e.day <= to)
      .map(({ rank, ...e }) => { bal = r2(bal + e.debit - e.credit); return { ...e, balance: bal }; });
    const sum = (k) => r2(lines.reduce((s, l) => s + l[k], 0));
    // How old the amount due is at the end: what was paid or credited by
    // then clears the oldest bills first.
    let credit = entries.filter((e) => (e.day || '') <= to).reduce((s, e) => s + e.credit, 0);
    const ageing = { current: 0, d31: 0, d61: 0, d90: 0, total: 0, oldestDays: null };
    const unpaid = [];
    for (const e of entries.filter((x) => x.debit > 0 && (x.day || '') <= to)) {
      const paid = Math.min(credit, e.debit);
      credit = r2(credit - paid);
      const left = r2(e.debit - paid);
      if (left <= 0.004) continue;
      const age = e.day ? Math.max(0, daysBetween(e.day, to)) : 999;
      if (ageing.oldestDays == null) ageing.oldestDays = age;
      ageing[age <= 30 ? 'current' : age <= 60 ? 'd31' : age <= 90 ? 'd61' : 'd90'] += left;
      unpaid.push({ ref: e.ref, day: e.day, amount: e.debit, left, age, signed: e.signed || '' });
    }
    ['current', 'd31', 'd61', 'd90'].forEach((k) => { ageing[k] = r2(ageing[k]); });
    ageing.total = r2(ageing.current + ageing.d31 + ageing.d61 + ageing.d90);
    const closing = r2(bf + sum('debit') - sum('credit'));
    return { customer: customer || '—', from, to, opening: bf, lines, billed: sum('debit'), paid: sum('credit'), closing,
      due: r2(Math.max(0, closing)), advance: r2(Math.max(0, -closing)), ageing, unpaid };
  }

  // ── Printing ─────────────────────────────────────────────────────
  const money = (v) => { const L = LOC(); return L && L.amount ? L.amount(n(v)) : n(v).toFixed(2); };
  const cash = (v) => { const L = LOC(); return L && L.money ? L.money(n(v)) : 'RM ' + n(v).toFixed(2); };
  const TYPE = { opening: 'Opening', invoice: 'Invoice', credit_note: 'Credit note', payment: 'Payment', write_off: 'Write-off' };
  const CSS = `@page{size:A4;margin:12mm}body{font-family:Arial,Helvetica,sans-serif;color:#111;font-size:12px;margin:0;background:#fff}
    .st{max-width:780px;margin:0 auto;padding:14px}.st+.st{page-break-before:always;break-before:page}
    .hd{display:flex;gap:14px;align-items:flex-start;border-bottom:3px double #111;padding-bottom:10px}.hd img{max-width:90px;max-height:72px}
    h1{font-size:16px;margin:0}h2{text-align:center;font-size:15px;margin:12px 0;letter-spacing:.04em}.box{display:flex;justify-content:space-between;gap:16px;margin-bottom:12px}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #111;padding:5px 6px;text-align:left;vertical-align:top}th{background:#f2f2f2}.r{text-align:right;white-space:nowrap}
    .sum td{border:0;padding:2px 6px}.age th,.age td{text-align:right}.muted{color:#555;font-size:11px}.due{font-size:18px;font-weight:700}
    a{color:#0a58ca}@media print{.noprint{display:none}}`;

  /** One statement's body (without the page around it). */
  function body(s, { company = {}, outlet = {}, printed = '', signedUrl, payNote = true } = {}) {
    const c = company;
    const addr = c.address || [c.addr1, c.addr2, [c.postcode, c.city].filter(Boolean).join(' '), c.state].filter(Boolean).join(', ');
    const a = s.ageing || {};
    const rows = s.lines.map((l) => `<tr><td>${esc(l.day)}</td><td>${esc(TYPE[l.type] || l.type)}</td><td>${esc(l.ref)}</td><td>${esc(l.detail)}${l.signed && signedUrl ? ` · <a target="_top" href="${esc(signedUrl(l.signed))}">signed copy</a>` : ''}</td>
      <td class="r">${l.debit ? money(l.debit) : ''}</td><td class="r">${l.credit ? money(l.credit) : ''}</td><td class="r">${money(l.balance)}</td></tr>`).join('');
    const unpaid = s.unpaid.length && s.due > 0 ? `<h3 style="font-size:13px;margin:16px 0 6px">Invoices still unpaid</h3>
      <table><thead><tr><th>Invoice</th><th>Date</th><th class="r">Days</th><th class="r">Amount</th><th class="r">Still owed</th></tr></thead><tbody>
      ${s.unpaid.map((u) => `<tr><td>${esc(u.ref)}${u.signed && signedUrl ? ` · <a target="_top" href="${esc(signedUrl(u.signed))}">signed copy</a>` : ''}</td><td>${esc(u.day)}</td><td class="r">${u.age === 999 ? '' : u.age}</td><td class="r">${money(u.amount)}</td><td class="r">${money(u.left)}</td></tr>`).join('')}</tbody></table>` : '';
    const R = receipts();
    const words = R ? R.words(s.due) : '';
    return `<div class="st">
    <div class="hd">${c.logo ? `<img src="${esc(c.logo)}" alt="">` : ''}<div><h1>${esc(c.name || '')}</h1>${c.branchName ? `<div><strong>${esc(c.branchName)}</strong></div>` : ''}
      <div>${esc(addr || '')}</div>${c.phone ? `<div>Phone ${esc(c.phone)}</div>` : ''}${c.email ? `<div>Email ${esc(c.email)}</div>` : ''}${c.regNo || c.ssm ? `<div class="muted">Reg. ${esc(c.regNo || c.ssm)}</div>` : ''}</div></div>
    <h2>STATEMENT OF ACCOUNT</h2>
    <div class="box"><div><strong>${esc(s.customer)}</strong>${outlet.address ? `<div>${esc(outlet.address)}</div>` : ''}${outlet.phone ? `<div>Tel ${esc(outlet.phone)}</div>` : ''}</div>
      <div style="text-align:right"><div><strong>Period:</strong> ${esc(s.from)} to ${esc(s.to)}</div>${printed ? `<div><strong>Date:</strong> ${esc(printed)}</div>` : ''}
        <div style="margin-top:6px">${s.closing < 0 ? 'Credit balance' : 'Amount due'}</div><div class="due">${cash(Math.abs(s.closing))}</div></div></div>
    <table><thead><tr><th>Date</th><th>Type</th><th>Ref.</th><th>Details</th><th class="r">Debit</th><th class="r">Credit</th><th class="r">Balance</th></tr></thead><tbody>
      <tr><td>${esc(s.from)}</td><td colspan="5"><strong>Balance brought forward</strong></td><td class="r"><strong>${money(s.opening)}</strong></td></tr>
      ${rows || '<tr><td colspan="7" class="muted" style="text-align:center">No transactions in this period</td></tr>'}
    </tbody></table>
    <div style="display:flex;justify-content:flex-end;margin-top:10px"><table class="sum" style="width:300px">
      <tr><td>Brought forward</td><td class="r">${money(s.opening)}</td></tr><tr><td>Invoiced</td><td class="r">${money(s.billed)}</td></tr>
      <tr><td>Paid and credited</td><td class="r">− ${money(s.paid)}</td></tr>
      <tr><td style="border-top:1.5px solid #111"><strong>${s.closing < 0 ? 'Credit balance' : 'Amount due'}</strong></td><td class="r" style="border-top:1.5px solid #111"><strong>${cash(Math.abs(s.closing))}</strong></td></tr></table></div>
    ${s.due > 0 && words ? `<div class="muted" style="text-align:right">${esc(words)}</div>` : ''}
    ${s.due > 0 ? `<h3 style="font-size:13px;margin:16px 0 6px">Amount due by age (as of ${esc(s.to)})</h3><table class="age"><thead><tr><th>0–30 days</th><th>31–60 days</th><th>61–90 days</th><th>Over 90 days</th><th>Total due</th></tr></thead>
      <tbody><tr><td>${money(a.current)}</td><td>${money(a.d31)}</td><td>${money(a.d61)}</td><td>${money(a.d90)}</td><td><strong>${money(s.due)}</strong></td></tr></tbody></table>` : ''}
    ${unpaid}
    ${payNote && s.due > 0 && (c.bankAcc || c.chequePayee) ? `<p class="muted" style="margin-top:14px">Please pay to <strong>${esc(c.chequePayee || c.name || '')}</strong>${c.bankName ? ', ' + esc(c.bankName) : ''}${c.bankAcc ? ' ' + esc(c.bankAcc) : ''}. Please tell us if anything on this statement is not right.</p>` : ''}
    <p class="muted" style="margin-top:10px;text-align:center">This statement was made by computer.</p></div>`;
  }

  /** A full page: one statement, or several (each on its own page). */
  function html(list, opts = {}) {
    const many = Array.isArray(list) ? list : [{ s: list, ...opts }];
    const title = many.length === 1 ? `Statement ${many[0].s.customer} ${many[0].s.to}` : `Statements (${many.length})`;
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body>
    ${many.map((x) => body(x.s, { ...opts, ...x })).join('\n')}</body></html>`;
  }

  /** The WhatsApp message. */
  function text(s, { company = '', link = '', sign = '' } = {}) {
    const a = s.ageing || {};
    const late = r2((a.d31 || 0) + (a.d61 || 0) + (a.d90 || 0));
    return [
      `📄 *Statement of account*`,
      sign || company,
      `${s.customer}`,
      `Period: ${s.from} to ${s.to}`,
      `Brought forward: ${cash(s.opening)}`,
      `Invoiced: ${cash(s.billed)}`,
      `Paid and credited: ${cash(s.paid)}`,
      s.closing < 0 ? `*Credit balance: ${cash(-s.closing)}*` : `*Amount due: ${cash(s.closing)}*`,
      late > 0 ? `Over 30 days: ${cash(late)}` : '',
      link ? `View or print: ${link}` : '',
      s.due > 0 ? 'Thank you for settling it 🙏' : 'Thank you 🙏',
    ].filter(Boolean).join('\n');
  }

  /**
   * The monthly WhatsApp for one outlet, or why not.
   * @return {{id: string, doc: object}|{skip: string}}
   */
  function outbox({ cfg = {}, outlet = {}, outletId, s, link, sign, month, phoneOf, normPhone, monthly = true }) {
    if (!cfg.enabled) return { skip: 'off' };
    // The monthly run has its own switch (ERP → Settings → WhatsApp), off until turned on.
    if (monthly && (cfg.events || {}).statement !== true) return { skip: 'event_off' };
    if (!s || !(s.due > 0.004)) return { skip: 'nothing_due' };
    if (outlet.whatsappOptOut === true || outlet.waOptOut === true) return { skip: 'opted_out' };
    const raw = phoneOf ? phoneOf(outlet) : (outlet.whatsapp || outlet.mobile || outlet.phone || '');
    const to = normPhone ? normPhone(raw) : str(raw).replace(/\D/g, '');
    if (!to) return { skip: 'no_mobile' };
    return {
      id: monthly ? `stmt_${outletId}_${month}` : `stmt_${outletId}_${month}_${Date.now().toString(36)}`,
      doc: { to, text: text(s, { link, sign }), event: 'statement', outletId, outletName: str(outlet.name).slice(0, 120), month,
        amount: s.due, status: 'pending', attempts: 0 },
    };
  }

  return { MAX_MONTHS, cash, day, monthRange, lastMonth, defaultPeriod, periodProblem, parsePeriod, periodParam, build, body, html, text, outbox, money, CSS };
});
