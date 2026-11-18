// ═══════════════ OUTLET ACCOUNT: dues and last order ═══════════════
// Shown when a salesman picks an outlet for a new order: what the outlet
// still owes and for how long, and its last order so it can be repeated.
// Same money rules as the Collections page and the credit check: every
// order that is not cancelled (delivered value less returns) plus an
// approved opening balance, less every collection. Payments clear the
// oldest bills first, so "unpaid for N days" is the age of the oldest bill
// not yet covered. Used by js/orders.js and tests/outlet-account.test.js.
(function (root) {
  'use strict';
  // The company's country: money, dates, time zone (js/countries.js).
  const LOC = root.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(v * 100) / 100;

  function day(v) {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    const d = typeof v.toDate === 'function' ? v.toDate() : typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : v instanceof Date ? v : null;
    return d && !isNaN(d) ? LOC.dayStr(d) : '';
  }
  const amountDue = (o) => Math.max(0, n(o.deliveredTotal != null ? o.deliveredTotal : o.total) - n(o.returnedTotal));
  const daysBetween = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86400e3));
  const live = (o) => o && o.status !== 'Cancelled';

  /**
   * @param {{orders: object[], collections: object[], outlet: object, today: string}} p
   * @return {{due: number, unpaidDays: number|null, oldestUnpaid: string, buckets: object,
   *   unpaidBills: number, lastPayment: object|null, creditLimit: number, available: number|null}}
   */
  function outletDues({ orders = [], collections = [], outlet = {}, today }) {
    const bills = [];
    const opening = outlet.balanceStatus === 'approved' ? n(outlet.openingBalance) : 0;
    if (opening > 0) bills.push({ date: day(outlet.balanceApprovedAt || outlet.createdAt) || '0000-00-00', amount: opening });
    orders.filter(live).forEach((o) => {
      const a = amountDue(o);
      if (a > 0) bills.push({ date: o.date || day(o.createdAt), amount: a });
    });
    bills.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    let paid = collections.reduce((s, c) => s + n(c.amount), 0);
    const billed = bills.reduce((s, b) => s + b.amount, 0);
    const buckets = { d0_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
    let oldest = '';
    let unpaidBills = 0;
    bills.forEach((b) => {
      const cover = Math.min(paid, b.amount);
      paid -= cover;
      const left = r2(b.amount - cover);
      if (left <= 0) return;
      unpaidBills++;
      if (!oldest) oldest = b.date;
      const age = b.date && b.date !== '0000-00-00' ? daysBetween(b.date, today) : 999;
      buckets[age <= 30 ? 'd0_30' : age <= 60 ? 'd31_60' : age <= 90 ? 'd61_90' : 'd90'] += left;
    });
    Object.keys(buckets).forEach((k) => { buckets[k] = r2(buckets[k]); });
    const due = r2(Math.max(0, billed - collections.reduce((s, c) => s + n(c.amount), 0)));
    const pays = collections.filter((c) => n(c.amount) > 0)
      .map((c) => ({ date: c.date || day(c.createdAt), amount: n(c.amount), mode: c.mode || '' }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const credit = outlet.paymentType === 'credit' ? n(outlet.creditLimit) : 0;
    return {
      due, buckets, unpaidBills,
      oldestUnpaid: due > 0 ? (oldest === '0000-00-00' ? '' : oldest) : '',
      unpaidDays: due > 0 && oldest && oldest !== '0000-00-00' ? daysBetween(oldest, today) : null,
      lastPayment: pays[0] || null,
      creditLimit: credit,
      available: credit > 0 ? r2(Math.max(0, credit - due)) : null,
    };
  }

  // The outlet's most recent order with products on it (newest by order
  // date, then by when it was placed).
  function lastOrder(orders = []) {
    const ts = (o) => { const c = o.createdAt; return c && typeof c.toMillis === 'function' ? c.toMillis() : c && c.seconds ? c.seconds * 1000 : Date.parse(c || '') || 0; };
    return orders.filter((o) => live(o) && Array.isArray(o.items) && o.items.length)
      .sort((a, b) => (b.date || day(b.createdAt)).localeCompare(a.date || day(a.createdAt)) || ts(b) - ts(a))[0] || null;
  }

  /**
   * Lines of an old order, re-priced from today's catalog. Discounts are not
   * copied (a new discount needs a new approval).
   * @param {object} order the order to repeat
   * @param {(pid: string) => object|undefined} findProduct today's product
   * @param {(p: object) => boolean} isOut out of stock today
   * @return {{add: object[], request: object[], gone: string[]}}
   */
  function repeatPlan(order, findProduct, isOut) {
    const add = [], request = [], gone = [];
    (order && order.items || []).forEach((it) => {
      const pid = it.pid || it.productId;
      const p = pid && findProduct(pid);
      if (!p) { gone.push(it.name || pid || 'Item'); return; }
      const size = n(p.ctnSize != null ? p.ctnSize : p.ctn_size) || 1;
      // Same quantity as last time, in today's carton size.
      let ctnQty = Math.max(0, Math.floor(n(it.ctnQty)));
      let pcsQty = Math.max(0, Math.floor(n(it.pcsQty)));
      if (!ctnQty && !pcsQty) pcsQty = Math.max(0, Math.floor(n(it.qty)));
      if (ctnQty && size !== (n(it.ctnSize) || size)) { pcsQty += ctnQty * (n(it.ctnSize) || 1); ctnQty = 0; }
      if (size > 1 && pcsQty >= size && !it.pcsOnly) { ctnQty += Math.floor(pcsQty / size); pcsQty %= size; }
      if (ctnQty * size + pcsQty <= 0) return;
      (isOut(p) ? request : add).push({ product: p, ctnQty, pcsQty });
    });
    return { add, request, gone };
  }

  const api = { outletDues, lastOrder, repeatPlan, amountDue, day };
  root.OutletAccount = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
