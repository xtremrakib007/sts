// ═══════════════ OUTLET ACCOUNT: dues and last order ═══════════════
// Shown when a salesman picks an outlet for a new order: what the outlet
// still owes and for how long, and its last order so it can be repeated.
// Same money rules as the Collections page and the credit check: every
// order that is not cancelled (delivered value less returns) plus an
// approved opening balance, less every collection. Payments clear the
// oldest bills first, so "unpaid for N days" is the age of the oldest bill
// not yet covered. Bills past the outlet's credit term hold a new order for
// approval, like going over the credit limit (overdue). Used by js/orders.js,
// the server (functions/outlet-account.js, an identical copy) and
// tests/outlet-account.test.js.
(function (root) {
  'use strict';
  // The company's country: money, dates, time zone (js/countries.js).
  const LOC = root.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(v * 100) / 100;
  // A payment the ERP rejected or voided does not count (js/payment-controls.js).
  const counted = (c) => !!c && !c._deleted && !['rejected', 'void'].includes(String(c.erpStatus || c.status || ''));

  function day(v) {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    const d = typeof v.toDate === 'function' ? v.toDate() : typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : v instanceof Date ? v : null;
    return d && !isNaN(d) ? LOC.dayStr(d) : '';
  }
  // An agreed urgent delivery charge is owed too (js/urgent-delivery.js).
  const urgentCharge = (o) => { const U = root.UrgentDelivery || (typeof require === 'function' ? require('./urgent-delivery.js') : null); return U ? U.chargeOf(o) : 0; };
  const amountDue = (o) => Math.max(0, n(o.deliveredTotal != null ? o.deliveredTotal : o.total) - n(o.returnedTotal)) + urgentCharge(o);
  const daysBetween = (a, b) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 86400e3));
  const live = (o) => o && o.status !== 'Cancelled';

  // Credit notes not already taken off their order. A posted return lowers
  // its order's returnedTotal (ERP and Sales App order alike), and amountDue
  // counts that, so its credit note must not clear a bill a second time.
  function unreflected(orders = [], creditNotes = []) {
    const returned = new Set();
    orders.forEach((o) => { if (n(o.returnedTotal) > 0) [o.id, o.orderId].forEach((k) => { if (k) returned.add(String(k)); }); });
    return creditNotes.filter((c) => c && !(c.orderId && returned.has(String(c.orderId))))
      .reduce((s, c) => s + n(c.amount), 0);
  }

  // The bills still unpaid, oldest first, each with what is left and its age
  // in days. Payments and credit notes clear the oldest bills first.
  // excludeOrderId: the order being checked (the server sees it already saved).
  function unpaidBills({ orders = [], collections = [], creditNotes = [], outlet = {}, today, excludeOrderId }) {
    const bills = [];
    const opening = outlet.balanceStatus === 'approved' ? n(outlet.openingBalance) : 0;
    if (opening > 0) bills.push({ date: day(outlet.balanceApprovedAt || outlet.createdAt) || '0000-00-00', amount: opening });
    orders.filter((o) => live(o) && !(excludeOrderId && o.id === excludeOrderId)).forEach((o) => {
      const a = amountDue(o);
      if (a > 0) bills.push({ date: o.date || day(o.createdAt), amount: a });
    });
    bills.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    // Bad debt written off with approval (js/write-offs.js) clears the oldest bills too.
    let paid = collections.filter(counted).reduce((s, c) => s + n(c.amount), 0) + unreflected(orders, creditNotes) + n(outlet.writtenOff);
    const out = [];
    bills.forEach((b) => {
      const cover = Math.min(paid, b.amount);
      paid -= cover;
      const left = r2(b.amount - cover);
      if (left <= 0) return;
      out.push({ date: b.date === '0000-00-00' ? '' : b.date, left, age: b.date && b.date !== '0000-00-00' ? daysBetween(b.date, today) : 999 });
    });
    return out;
  }

  /**
   * @param {{orders: object[], collections: object[], outlet: object, today: string}} p
   * @return {{due: number, unpaidDays: number|null, oldestUnpaid: string, buckets: object,
   *   unpaidBills: number, lastPayment: object|null, creditLimit: number, available: number|null}}
   */
  function outletDues({ orders = [], collections = [], outlet = {}, today }) {
    const open = unpaidBills({ orders, collections, outlet, today });
    const buckets = { d0_30: 0, d31_60: 0, d61_90: 0, d90: 0 };
    open.forEach((b) => { buckets[b.age <= 30 ? 'd0_30' : b.age <= 60 ? 'd31_60' : b.age <= 90 ? 'd61_90' : 'd90'] += b.left; });
    Object.keys(buckets).forEach((k) => { buckets[k] = r2(buckets[k]); });
    const opening = outlet.balanceStatus === 'approved' ? n(outlet.openingBalance) : 0;
    const billed = opening + orders.filter(live).reduce((s, o) => s + amountDue(o), 0);
    const due = r2(Math.max(0, billed - collections.filter(counted).reduce((s, c) => s + n(c.amount), 0) - n(outlet.writtenOff)));
    const pays = collections.filter((c) => counted(c) && n(c.amount) > 0)
      .map((c) => ({ date: c.date || day(c.createdAt), amount: n(c.amount), mode: c.mode || '' }))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const credit = outlet.paymentType === 'credit' ? n(outlet.creditLimit) : 0;
    const oldest = open[0];
    return {
      due, buckets, unpaidBills: open.length,
      oldestUnpaid: due > 0 && oldest ? oldest.date : '',
      unpaidDays: due > 0 && oldest && oldest.date ? oldest.age : null,
      lastPayment: pays[0] || null,
      creditLimit: credit,
      available: credit > 0 ? r2(Math.max(0, credit - due)) : null,
    };
  }

  // ── Credit term ──────────────────────────────────────────────────
  // A credit outlet pays each bill within its term (outlet form: Bill to
  // Bill, 7–60 days or custom days). Bill to Bill: the last bill is paid when
  // the next one comes, so any older unpaid bill is overdue. Returns the days,
  // 0 for Bill to Bill, or null when the outlet has no term.
  function termDays(outlet = {}) {
    const t = String(outlet.creditTerm || '');
    if (t === 'bill_to_bill') return 0;
    if (t === 'custom') return n(outlet.creditCustomDays) > 0 ? Math.round(n(outlet.creditCustomDays)) : null;
    return /^\d+$/.test(t) && Number(t) > 0 ? Number(t) : null;
  }

  /**
   * Bills past the outlet's credit term. Null when nothing is overdue, the
   * outlet is not on credit, or it has no term. Used by the order screen,
   * the order check (js/orders.js) and the server (functions/index.js).
   * @return {{termDays: number, overdueDays: number, overdueAmount: number, overdueBills: number, oldest: string}|null}
   */
  function overdue(p) {
    const outlet = (p && p.outlet) || {};
    if (outlet.paymentType !== 'credit') return null;
    const term = termDays(outlet);
    if (term == null) return null;
    const open = unpaidBills(p);
    const late = term === 0 ? open.slice(0, -1) : open.filter((b) => b.age > term);
    if (!late.length) return null;
    return {
      termDays: term,
      overdueDays: late[0].age,
      overdueAmount: r2(late.reduce((s, b) => s + b.left, 0)),
      overdueBills: late.length,
      oldest: late[0].date,
    };
  }

  /** "30-day term" / "Bill to Bill" — for messages. */
  function termLabel(days) { return days === 0 ? 'Bill to Bill' : `${days}-day term`; }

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

  const api = { outletDues, unpaidBills, termDays, overdue, termLabel, lastOrder, repeatPlan, amountDue, day };
  root.OutletAccount = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
