// ═══════════════ RECEIPTS (pure rules and text) ═══════════════
// 1. Payment receipt: when a sales rep or delivery man records a payment
//    from a customer (collections), the app shows a receipt to print or
//    share, and the server sends it to the customer on WhatsApp
//    (functions collectionReceipt → waOutbox). Its number is the payment's
//    own id (COL-…), so the receipt and the payment are always the same.
// 2. Handover receipt: when the cashier, the DIC or the office confirms the
//    cash a rep or driver handed over (cashHandovers), the ERP shows a
//    "collection received" receipt to print or WhatsApp, and the server
//    sends it to the person who handed over.
// 3. Signed invoice copy: a delivery on credit (nothing paid, or part paid)
//    needs a photo of the invoice copy with the customer's chop and
//    signature (signedInvoices/{order}), the proof to ask for payment later.
//
// One file for the app (js/), the server (functions/receipts.js is an exact
// copy) and the ERP (vendor copy). Tested in tests/receipts.test.js.
(function (root) {
  'use strict';

  const isNode = typeof module === 'object' && module.exports;
  const Countries = isNode ? require('./countries') : root.Countries;
  const LOC = (Countries && Countries.LOC) || root.LOC;

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const money = (n) => (LOC && LOC.money ? LOC.money(n) : num(n).toFixed(2));

  // A signed copy photo is a JPEG data URL kept under this size (the rules
  // check it too), so it fits in one Firestore document.
  const MAX_PHOTO = 450000;
  const MAX_REASON = 200;
  // Why the driver could not bring back a signed and chopped copy.
  const MISSING_REASONS = ['Customer has no chop with them', 'Person in charge not there to sign', 'Customer refused to sign', 'Will sign at next visit', 'Other'];

  // ── Moments ──
  // Firestore Timestamp, {seconds}, Date, ISO text or milliseconds → Date (or null).
  function toDate(v) {
    if (!v) return null;
    if (v instanceof Date) return isNaN(v) ? null : v;
    if (typeof v.toDate === 'function') return v.toDate();
    if (typeof v === 'object' && Number.isFinite(v.seconds)) return new Date(v.seconds * 1000);
    const d = new Date(v);
    return isNaN(d) ? null : d;
  }
  function when(v) {
    const d = toDate(v);
    if (!d) return '';
    return LOC && LOC.date ? LOC.date(d, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : d.toISOString().slice(0, 16).replace('T', ' ');
  }

  // ── Amount in words (English): 1250.5 → "One Thousand Two Hundred Fifty and 50/100" ──
  const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  function under1000(n) {
    const h = Math.floor(n / 100), rest = n % 100;
    const parts = [];
    if (h) parts.push(ONES[h] + ' Hundred');
    if (rest) parts.push(rest < 20 ? ONES[rest] : TENS[Math.floor(rest / 10)] + (rest % 10 ? '-' + ONES[rest % 10] : ''));
    return parts.join(' ');
  }
  function words(amount) {
    const v = Math.abs(r2(amount));
    let whole = Math.floor(v);
    const cents = Math.round((v - whole) * 100);
    if (whole >= 1e12) return '';
    const scales = ['', 'Thousand', 'Million', 'Billion'];
    const parts = [];
    for (let i = 0; whole > 0; i++) {
      const chunk = whole % 1000;
      if (chunk) parts.unshift(under1000(chunk) + (scales[i] ? ' ' + scales[i] : ''));
      whole = Math.floor(whole / 1000);
    }
    const w = parts.join(' ') || 'Zero';
    return cents ? `${w} and ${String(cents).padStart(2, '0')}/100` : `${w} Only`;
  }

  // ── 1. Payment receipt ──
  const isCash = (mode) => /^cash$/i.test(str(mode));
  /** Paid by a way that is only final once it reaches the bank. */
  const needsClearing = (c) => !!(c && (c.awaitConfirm || /cheque|qr|duitnow|transfer|online/i.test(str(c.mode))));

  /**
   * What a payment receipt shows.
   * @param {object} c the collection (app copy or ERP copy)
   * @param {object} ctx {company:{name,phone,address,regNo}, outletName, collectorName, balance}
   */
  function paymentReceipt(c, ctx) {
    c = c || {}; ctx = ctx || {};
    const co = ctx.company || {};
    const st = str(c.erpStatus || (c.status && ['rejected', 'void'].includes(c.status) ? c.status : ''));
    const amount = r2(c.amount);
    return {
      kind: 'payment',
      no: str(c.id) || str(c._docId),
      at: toDate(c.createdAt) || toDate(c.at) || toDate(c.date),
      date: str(c.date),
      company: { name: str(co.name) || 'Our company', phone: str(co.phone), address: str(co.address), regNo: str(co.regNo || co.ssm || co.registrationNo) },
      customer: str(ctx.outletName || c.outletName) || str(c.outletId),
      amount,
      words: words(amount),
      mode: str(c.mode) || 'Cash',
      ref: str(c.paymentRef),
      chequeBank: str(c.chequeBank),
      chequeDate: str(c.chequeDate),
      orderId: str(c.orderId),
      by: str(ctx.collectorName || c.createdByName || c.repName),
      notes: str(c.notes).slice(0, 200),
      balance: ctx.balance == null ? null : r2(ctx.balance),
      clearing: needsClearing(c),
      cancelled: ['rejected', 'void'].includes(st) ? st : '',
    };
  }

  /** The receipt as a WhatsApp message (also for Share). */
  function paymentText(r, link) {
    const lines = [
      `🧾 *Payment receipt ${r.no}*`,
      r.company.name,
      '',
      r.cancelled ? `⚠️ This payment was ${r.cancelled === 'void' ? 'voided' : 'rejected'} and does not count.` : '',
      `Received from: *${r.customer}*`,
      `Amount: *${money(r.amount)}*`,
      `(${r.words})`,
      `Paid by: ${r.mode}${r.ref ? ` · ref ${r.ref}` : ''}${r.chequeBank ? ` · ${r.chequeBank}` : ''}${r.chequeDate ? ` · dated ${r.chequeDate}` : ''}`,
      r.orderId ? `For: ${r.orderId}` : '',
      `Date: ${when(r.at) || r.date}`,
      r.by ? `Collected by: ${r.by}` : '',
      r.balance != null ? `Balance still due: ${money(r.balance)}` : '',
      r.clearing ? '\nThis payment counts once it reaches our bank account.' : '',
      link ? `\nView or print: ${link}` : '',
      '\nThank you for your payment 🙏',
    ];
    return lines.filter((x) => x !== '').join('\n');
  }

  // A printable page: fits an 80 mm receipt printer and an A5/A4 sheet.
  const PRINT_CSS = `*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#111;margin:0;padding:16px}
.rc{max-width:420px;margin:0 auto;border:1px solid #ccc;border-radius:8px;padding:16px}
.rc h1{font-size:17px;margin:0}.rc h2{font-size:15px;margin:12px 0 4px;text-align:center;letter-spacing:1px}
.mut{color:#555;font-size:12px}.row{display:flex;justify-content:space-between;gap:10px;font-size:13px;padding:4px 0;border-bottom:1px dashed #ddd}
.row b{text-align:right}.amt{font-size:22px;font-weight:700;text-align:center;margin:10px 0 2px}.words{text-align:center;font-size:12px;color:#333}
.void{border:2px solid #c00;color:#c00;text-align:center;font-weight:700;padding:6px;margin:8px 0}
table{width:100%;border-collapse:collapse;font-size:12px;margin-top:8px}td,th{padding:4px;border-bottom:1px solid #eee;text-align:left}td.n,th.n{text-align:right}
.sig{display:flex;gap:16px;margin-top:28px}.sig div{flex:1;border-top:1px solid #333;padding-top:4px;font-size:11px;text-align:center}
.foot{text-align:center;font-size:11px;color:#555;margin-top:14px}
@media print{body{padding:0}.rc{border:none}}@page{margin:8mm}`;

  function head(co) {
    return `<h1>${esc(co.name)}</h1>${co.regNo ? `<div class="mut">${esc(co.regNo)}</div>` : ''}${co.address ? `<div class="mut">${esc(co.address)}</div>` : ''}${co.phone ? `<div class="mut">Tel: ${esc(co.phone)}</div>` : ''}`;
  }
  const row = (k, v) => (v === '' || v == null ? '' : `<div class="row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`);
  const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${PRINT_CSS}</style></head><body><div class="rc">${body}</div></body></html>`;

  /** A whole printable HTML page for a payment receipt. */
  function paymentHtml(r) {
    return page(`Receipt ${r.no}`, `${head(r.company)}<h2>OFFICIAL RECEIPT</h2>
      ${r.cancelled ? `<div class="void">${r.cancelled === 'void' ? 'VOID' : 'REJECTED'} — this payment does not count</div>` : ''}
      ${row('Receipt no.', r.no)}${row('Date', when(r.at) || r.date)}${row('Received from', r.customer)}
      <div class="amt">${esc(money(r.amount))}</div><div class="words">${esc(r.words)}</div>
      ${row('Paid by', r.mode)}${row('Reference', r.ref)}${row('Bank', r.chequeBank)}${row('Cheque date', r.chequeDate)}${row('For', r.orderId)}
      ${row('Collected by', r.by)}${r.balance != null ? row('Balance still due', money(r.balance)) : ''}${row('Note', r.notes)}
      ${r.clearing ? '<p class="mut">This payment counts once it reaches our bank account.</p>' : ''}
      <div class="sig"><div>Collected by</div><div>Customer</div></div>
      <div class="foot">Thank you for your payment. This receipt was made by computer.</div>`);
  }

  // ── 2. Handover receipt ──
  const HANDOVER_STATUS = { ok: 'Received in full', over: 'More than expected', short: 'Short', resolved: 'Short — resolved' };
  /** Receipt number of a handover: HO- and the first 8 of its id, upper case. */
  const handoverNo = (id) => 'HO-' + str(id).replace(/[^A-Za-z0-9]/g, '').slice(0, 8).toUpperCase();

  /**
   * What a handover ("collection received") receipt shows.
   * @param {object} h cashHandovers doc (with id)
   * @param {object} ctx {company, outletName(id) → name}
   */
  function handoverReceipt(h, ctx) {
    h = h || {}; ctx = ctx || {};
    const co = ctx.company || {};
    const name = typeof ctx.outletName === 'function' ? ctx.outletName : (id) => id;
    return {
      kind: 'handover',
      no: handoverNo(h.id),
      date: str(h.date),
      at: toDate(h.confirmedAt) || toDate(h.at),
      company: { name: str(co.name) || 'Our company', phone: str(co.phone), address: str(co.address), regNo: str(co.regNo || co.ssm || co.registrationNo) },
      from: str(h.byName) || str(h.by),
      receivedBy: str(h.confirmedByName),
      collected: r2(h.collected),
      expenses: r2(h.expensesTotal),
      expected: r2(h.server && h.server.expected != null ? h.server.expected : h.expected),
      declared: r2(h.declared),
      received: r2(h.received),
      diff: r2(h.diff),
      status: str(h.status),
      statusText: HANDOVER_STATUS[str(h.status)] || 'Waiting for the cashier',
      words: words(h.received),
      note: str(h.cashierNote).slice(0, 200),
      lines: (h.lines || []).slice(0, 200).map((l) => ({ id: str(l.id), customer: str(name(l.outletId)) || str(l.outletId), amount: r2(l.amount), orderId: str(l.orderId) })),
    };
  }

  /** True once the cashier has counted it (only then is there a receipt). */
  const handoverDone = (h) => !!h && ['ok', 'over', 'short', 'resolved'].includes(str(h.status));

  function handoverText(r) {
    const lines = [
      `💵 *Collection received ${r.no}*`,
      r.company.name,
      '',
      `From: *${r.from}*`,
      `Day: ${r.date}`,
      `Cash received: *${money(r.received)}*`,
      `Expected: ${money(r.expected)}${r.expenses ? ` (collected ${money(r.collected)} − expenses ${money(r.expenses)})` : ''}`,
      r.status === 'short' ? `⚠️ Short by ${money(Math.abs(r.diff))}` : r.status === 'over' ? `➕ Over by ${money(Math.abs(r.diff))}` : `✅ ${r.statusText}`,
      `Payments: ${r.lines.length}`,
      r.receivedBy ? `Received by: ${r.receivedBy}` : '',
      r.at ? `When: ${when(r.at)}` : '',
      r.note ? `Note: ${r.note}` : '',
    ];
    return lines.filter((x) => x !== '').join('\n');
  }

  function handoverHtml(r) {
    const rows = r.lines.map((l) => `<tr><td>${esc(l.id)}</td><td>${esc(l.customer)}${l.orderId ? `<br><span class="mut">${esc(l.orderId)}</span>` : ''}</td><td class="n">${esc(money(l.amount))}</td></tr>`).join('');
    return page(`Collection received ${r.no}`, `${head(r.company)}<h2>COLLECTION RECEIVED</h2>
      ${row('Receipt no.', r.no)}${row('Day', r.date)}${row('Handed over by', r.from)}${row('Received by', r.receivedBy)}${row('When', when(r.at))}
      <div class="amt">${esc(money(r.received))}</div><div class="words">${esc(r.words)}</div>
      ${row('Cash collected', money(r.collected))}${r.expenses ? row('Expenses paid', money(r.expenses)) : ''}${row('Expected', money(r.expected))}
      ${row('Result', r.status === 'short' ? `Short by ${money(Math.abs(r.diff))}` : r.status === 'over' ? `Over by ${money(Math.abs(r.diff))}` : r.statusText)}${row('Note', r.note)}
      ${rows ? `<table><thead><tr><th>Payment</th><th>Customer</th><th class="n">Amount</th></tr></thead><tbody>${rows}</tbody></table>` : ''}
      <div class="sig"><div>Handed over by</div><div>Received by</div></div>
      <div class="foot">This receipt was made by computer.</div>`);
  }

  // ── 3. Signed invoice copy ──
  /**
   * Does this delivery need a signed and chopped invoice copy? Yes when
   * goods were handed over on credit: nothing paid, or less than due.
   * @param {{outcome:string, method:string, paid:number, due:number}} d
   */
  function signedCopyNeeded(d) {
    d = d || {};
    if (d.outcome === 'failed') return false;
    if (d.method === 'pending') return true;
    return r2(d.paid) + 0.009 < r2(d.due);
  }

  /** What is wrong with the signed copy given, or '' when it is fine. */
  function signedCopyProblem({ needed, photo, missing, reason }) {
    if (!needed) return '';
    if (missing) return str(reason) ? '' : 'Say why there is no signed copy';
    if (!str(photo)) return 'Take a photo of the invoice with the customer\'s chop and signature';
    if (!/^data:image\/jpeg;base64,/.test(String(photo))) return 'The photo is not a picture';
    if (String(photo).length > MAX_PHOTO) return 'The photo is too large — take it again';
    return '';
  }

  /**
   * The signed copy of one order, as two documents: the details
   * (signedInvoices/{order}, small, listed in the ERP and on the customer's
   * page) and the photo (signedInvoices/{order}/files/photo, read only when
   * someone opens it). missing: the driver could not get it (reason); the
   * office adds the photo later.
   * @return {{meta: object, file: object|null}}
   */
  function signedCopyDocs({ order, orderDocId, photo, missing, reason, due, by, byName, at, lat, lng, source }) {
    const o = order || {};
    const hasPhoto = !missing && !!str(photo);
    const meta = {
      orderId: str(o.id) || str(orderDocId), orderDocId: str(orderDocId), outletId: str(o.outletId), outletName: str(o.outletName),
      total: r2(o.total), due: r2(due), missing: !hasPhoto,
      reason: hasPhoto ? '' : (str(reason) || 'No photo').slice(0, MAX_REASON), by: str(by), byName: str(byName), at: str(at),
      source: source === 'office' ? 'office' : 'delivery', zoneId: o.zoneId || null,
      // The order's sales rep: they can open the copy in the Sales App to ask for payment.
      repId: str(o.repId || o.createdBy),
    };
    if (Number.isFinite(lat) && Number.isFinite(lng)) { meta.lat = lat; meta.lng = lng; }
    return { meta, file: hasPhoto ? { photo: String(photo), by: str(by), at: str(at) } : null };
  }

  // ── WhatsApp outbox (server) ──
  /** Is the payment receipt message on? (ERP → Settings → WhatsApp). On by default once WhatsApp is on. */
  const receiptsOn = (cfg) => !!(cfg && cfg.enabled) && !(cfg.events && cfg.events.paymentReceipt === false);
  const handoverOn = (cfg) => !!(cfg && cfg.enabled) && !(cfg.events && cfg.events.handoverReceipt === false);

  /**
   * The waOutbox document for a payment receipt, and why not.
   * @return {{doc: object|null, reason: string}}
   */
  function receiptOutbox({ cfg, collection, outlet, company, link, phoneOf, now }) {
    if (!receiptsOn(cfg)) return { doc: null, reason: 'off' };
    const c = collection || {};
    if (!(num(c.amount) > 0)) return { doc: null, reason: 'no_amount' };
    if (!outlet) return { doc: null, reason: 'no_outlet' };
    if (outlet.whatsappOptOut) return { doc: null, reason: 'opted_out' };
    const to = (phoneOf || ((x) => (LOC ? LOC.phone(x) : '')))(outlet.whatsapp || outlet.phone);
    if (!to) return { doc: null, reason: 'no_mobile' };
    const name = str(cfg.senderName) || str((company || {}).name);
    const r = paymentReceipt(c, { company: { ...(company || {}), name }, outletName: outlet.name });
    return { reason: 'queued', doc: { to, text: paymentText(r, link), event: 'paymentReceipt', orderId: r.no, orderNo: r.no,
      outletId: str(c.outletId), outletName: str(outlet.name), status: 'pending', attempts: 0, createdAt: now || new Date().toISOString() } };
  }

  /** The waOutbox document for a handover receipt to the person who handed over. */
  function handoverOutbox({ cfg, handover, person, company, phoneOf, now }) {
    if (!handoverOn(cfg)) return { doc: null, reason: 'off' };
    if (!handoverDone(handover)) return { doc: null, reason: 'not_counted' };
    const to = (phoneOf || ((x) => (LOC ? LOC.phone(x) : '')))((person || {}).whatsapp || (person || {}).phone);
    if (!to) return { doc: null, reason: 'no_mobile' };
    const name = str(cfg.senderName) || str((company || {}).name);
    const r = handoverReceipt(handover, { company: { ...(company || {}), name } });
    return { reason: 'queued', doc: { to, text: handoverText(r), event: 'handoverReceipt', orderId: r.no, orderNo: r.no,
      outletId: '', outletName: 'Staff: ' + r.from, status: 'pending', attempts: 0, createdAt: now || new Date().toISOString() } };
  }

  const api = {
    MAX_PHOTO, MAX_REASON, MISSING_REASONS, HANDOVER_STATUS,
    words, when, needsClearing, isCash,
    paymentReceipt, paymentText, paymentHtml,
    handoverNo, handoverReceipt, handoverDone, handoverText, handoverHtml,
    signedCopyNeeded, signedCopyProblem, signedCopyDocs,
    receiptsOn, handoverOn, receiptOutbox, handoverOutbox,
  };
  root.Receipts = api;
  if (isNode) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
