// ═══════════════ PRICE CHANGES WITH NOTICE ═══════════════
// A price change can be planned for a date instead of made at once
// (ERP → 📣 Price changes: the Head of Sales, the Director, admins). Some days
// before (7 by default) the outlets that bought the product in the last 90
// days get one WhatsApp message listing every change coming (through
// waOutbox, so the opt-out and "STOP ALL" are kept) and the reps get a push.
// While it is coming, the rep's order screen shows "⬆️ RM x from 5 Jan" on
// the product. On the day the server (functions priceChangeDaily) changes
// the catalog price; price history records it as usual.
//
// stsb_price_changes/{id}: { productId, productName, unit, oldPrice, newPrice,
//   effectiveDate, notify, reason, status: scheduled | applied | cancelled,
//   noticeSentAt, noticeCount, appliedAt }
// stsb_config/priceNotice: { noticeDays, lang: en | ms | both }
// One file for the Sales App, the ERP (/vendor/price-notice.js) and the
// server (functions/price-notice.js is an exact copy). Tested in
// tests/price-notice.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PriceNotice = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => (v == null ? '' : String(v)).trim();
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(str(d));
  // A calendar date from a UTC-midnight time (date arithmetic, not the clock).
  const ymd = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
  const addDays = (d, n) => ymd(Date.parse(d + 'T00:00:00Z') + n * 864e5);
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const BULAN = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'];
  const DEFAULTS = { noticeDays: 7, lang: 'en', lookbackDays: 90 };
  const config = (c) => ({ noticeDays: Math.min(30, Math.max(0, Math.round(num(c && c.noticeDays != null ? c.noticeDays : DEFAULTS.noticeDays)))),
    lang: ['en', 'ms', 'both'].includes(c && c.lang) ? c.lang : 'en', lookbackDays: DEFAULTS.lookbackDays });
  const short = (d, ms) => (isDay(d) ? `${Number(d.slice(8))} ${(ms ? BULAN : MONTHS)[Number(d.slice(5, 7)) - 1]}` : '');
  const money = (v) => `RM ${r2(v).toFixed(2)}`;

  /** What is wrong with a planned change ('' when fine). */
  function problem(c, today) {
    c = c || {};
    if (!str(c.productId)) return 'Choose the product.';
    if (!(num(c.newPrice) > 0)) return 'Enter the new price.';
    if (r2(c.newPrice) === r2(c.oldPrice)) return 'The new price is the same as now.';
    if (!isDay(c.effectiveDate) || c.effectiveDate <= today) return 'The date must be after today.';
    if (c.effectiveDate > addDays(today, 180)) return 'The date must be within 180 days.';
    return '';
  }

  /** Today's work: notices to send and changes to make. */
  function due(changes, today, cfg) {
    const c = config(cfg);
    const live = (changes || []).filter((x) => x && x.status === 'scheduled' && isDay(x.effectiveDate));
    return {
      notify: live.filter((x) => x.notify !== false && !x.noticeSentAt && x.effectiveDate > today && addDays(x.effectiveDate, -c.noticeDays) <= today),
      apply: live.filter((x) => x.effectiveDate <= today),
    };
  }

  /** Outlets that bought these products lately: outletId → [productId]. */
  function buyers(orders, productIds, today, days) {
    const want = new Set(productIds || []), from = addDays(today, -(days || DEFAULTS.lookbackDays)), out = {};
    for (const o of orders || []) {
      if (!o || !o.outletId || o.status === 'Cancelled' || str(o.date) < from) continue;
      for (const it of o.items || []) {
        const pid = it.pid || it.productId;
        if (!want.has(pid)) continue;
        const l = (out[o.outletId] = out[o.outletId] || []);
        if (!l.includes(pid)) l.push(pid);
      }
    }
    return out;
  }

  /** The WhatsApp message to one outlet about its coming changes. */
  function message(outlet, changes, company, lang) {
    const who = str(outlet && (outlet.contact || outlet.ownerName || outlet.name)) || 'there';
    const line = (c, ms) => `• ${c.productName}: ${money(c.oldPrice)} → ${money(c.newPrice)}${c.unit ? ' / ' + c.unit : ''} ${ms ? 'mulai' : 'from'} ${short(c.effectiveDate, ms)}`;
    const en = `Hi ${who},\n\nA price change from ${company}:\n${changes.map((c) => line(c, false)).join('\n')}\n\nOrders placed before the date keep today's price.`;
    const ms = `Hai ${who},\n\nPerubahan harga daripada ${company}:\n${changes.map((c) => line(c, true)).join('\n')}\n\nPesanan sebelum tarikh itu kekal pada harga hari ini.`;
    const body = lang === 'ms' ? ms : lang === 'both' ? `${en}\n\n—\n\n${ms}` : en;
    return `${body}\n\n— ${company}`;
  }

  /** The nearest coming change for each product: productId → change. */
  function upcoming(changes, today) {
    const out = {};
    for (const c of changes || []) {
      if (!c || c.status !== 'scheduled' || !isDay(c.effectiveDate) || c.effectiveDate <= today) continue;
      if (!out[c.productId] || c.effectiveDate < out[c.productId].effectiveDate) out[c.productId] = c;
    }
    return out;
  }

  /** The rep's tag on the product: '⬆️ RM 5.50 from 5 Jan'. */
  function tag(c) {
    if (!c) return '';
    return `${num(c.newPrice) > num(c.oldPrice) ? '⬆️' : '⬇️'} ${money(c.newPrice)} from ${short(c.effectiveDate)}`;
  }

  return { DEFAULTS, config, problem, due, buyers, message, upcoming, tag, short, addDays };
});
