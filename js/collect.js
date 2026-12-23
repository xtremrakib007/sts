/* Collect — the Sales App's payment collection: what a customer owes invoice
 * by invoice, how a payment is taken (method, reference, cheque details),
 * checks before saving (missing details, a payment entered twice), and the
 * collection list (grouped by day, filters, totals).
 *
 * Pure functions: the screens are js/collections.js. Tests: tests/collect.test.js.
 * Money that does not count (rejected, voided, a QR payment finance has not
 * confirmed) follows js/core.js payCounts, passed in as `counts`.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Collect = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const MAX_REF = 40;
  const MAX_NOTE = 300;
  const MAX_SLIP = 450000;

  // How the customer paid. `mode` is what the payment record keeps (the ERP,
  // receipts and reports read it); `ref` asks for a reference.
  const METHODS = {
    cash: { icon: '💵', label: 'Cash', mode: 'Cash' },
    transfer: { icon: '🏦', label: 'Bank Transfer', mode: 'Bank Transfer', ref: 'Transfer reference' },
    duitnow: { icon: '📱', label: 'DuitNow', mode: 'DuitNow', ref: 'DuitNow reference' },
    tng: { icon: '📲', label: 'TNG', mode: 'TNG', ref: 'TNG reference' },
    cheque: { icon: '🧾', label: 'Cheque', mode: 'Cheque', ref: 'Cheque number', cheque: true },
  };
  const methodOf = (mode) => {
    const m = str(mode).toLowerCase();
    if (!m) return '';
    if (m === 'cash') return 'cash';
    if (/cheque|check/.test(m)) return 'cheque';
    if (/duitnow|qr/.test(m)) return 'duitnow';
    if (/tng|touch/.test(m)) return 'tng';
    if (/transfer|online|bank/.test(m)) return 'transfer';
    return '';
  };

  // A calendar day moved by whole days (the dates are plain YYYY-MM-DD, worked on at UTC midnight).
  const pad = (n) => String(n).padStart(2, '0');
  const addDays = (ymd, n) => {
    const d = new Date(str(ymd) + 'T00:00:00Z');
    if (!Number.isFinite(d.getTime())) return '';
    d.setUTCDate(d.getUTCDate() + n);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  };
  const days = (from, today) => {
    const a = Date.parse(str(from).slice(0, 10)), b = Date.parse(str(today).slice(0, 10));
    return Number.isFinite(a) && Number.isFinite(b) ? Math.max(0, Math.round((b - a) / 86400e3)) : null;
  };

  /**
   * What a customer still owes, invoice by invoice, oldest first.
   * Payments marked for an order pay that order first; the rest pay the
   * oldest first (as the office does). An approved opening balance is the
   * oldest line; written-off debt comes off the oldest too.
   * @param {object} p
   * @param {Array} p.orders  the outlet's orders, each with _docId
   * @param {Array} p.payments the outlet's payments
   * @param {object} p.outlet
   * @param {function} p.dueOf what an order counts for (js/collections.js _orderAmountDue)
   * @param {function} p.counts whether a payment counts (payCounts)
   * @param {string} p.today YYYY-MM-DD
   * @return {{lines: Array, total: number, credit: number}}
   */
  function openInvoices({ orders = [], payments = [], outlet = {}, dueOf, counts, today }) {
    const value = dueOf || ((o) => num(o.deliveredTotal != null ? o.deliveredTotal : o.total));
    const live = counts || (() => true);
    const lines = [];
    const opening = outlet.balanceStatus === 'approved' ? r2(outlet.openingBalance) : 0;
    if (opening > 0) lines.push({ key: 'opening', no: 'Opening balance', date: '', amount: opening, left: opening });
    orders.filter((o) => o && o.status !== 'Cancelled')
      .map((o) => ({ key: o._docId || o.id, docId: o._docId || '', no: str(o.id) || str(o._docId), date: str(o.date).slice(0, 10), amount: r2(value(o)) }))
      .filter((l) => l.amount > 0)
      .sort((a, b) => a.date.localeCompare(b.date) || a.no.localeCompare(b.no))
      .forEach((l) => lines.push({ ...l, left: l.amount }));
    let pool = 0;
    const pays = payments.filter((c) => c && live(c));
    for (const c of pays) {
      let amt = r2(c.amount);
      const ref = str(c.orderId || c.orderRef), refDoc = str(c.orderDocId);
      const line = (ref || refDoc) && lines.find((l) => l.key !== 'opening' && ((refDoc && l.docId === refDoc) || (ref && l.no === ref)));
      if (line) { const take = Math.min(line.left, amt); line.left = r2(line.left - take); amt = r2(amt - take); }
      pool = r2(pool + amt);
    }
    pool = r2(pool + Math.max(0, num(outlet.writtenOff)));
    for (const l of lines) { const take = Math.min(l.left, pool); l.left = r2(l.left - take); pool = r2(pool - take); }
    const open = lines.filter((l) => l.left > 0.005).map((l) => ({ ...l, paid: r2(l.amount - l.left), days: l.date ? days(l.date, today) : null }));
    return { lines: open, total: r2(open.reduce((s, l) => s + l.left, 0)), credit: r2(pool) };
  }

  /** The amount for the invoices picked (keys); nothing picked → 0. */
  const pickedTotal = (lines, picked) => r2((lines || []).filter((l) => (picked || []).includes(l.key)).reduce((s, l) => s + l.left, 0));

  /**
   * How an amount pays the invoices: the picked ones first, oldest first,
   * then any other invoice oldest first. What is left over is extra
   * (paid in advance).
   */
  function spread(amount, lines, picked) {
    let left = r2(amount);
    const pk = picked || [];
    const order = [...(lines || []).filter((l) => pk.includes(l.key)), ...(lines || []).filter((l) => !pk.includes(l.key))];
    const out = [];
    for (const l of order) {
      if (left <= 0.005) break;
      const pay = Math.min(l.left, left);
      out.push({ key: l.key, no: l.no, pay: r2(pay), full: pay + 0.005 >= l.left });
      left = r2(left - pay);
    }
    return { lines: out, extra: r2(left) };
  }

  /** What is wrong with the form, or '' when it can be saved. */
  function problem({ outletId, amount, method, ref, chequeBank, chequeDate, date, today }) {
    if (!str(outletId)) return 'Choose the customer';
    if (!(num(amount) > 0)) return 'Enter the amount received';
    if (num(amount) > 10000000) return 'The amount is too large';
    const m = METHODS[method];
    if (!m) return 'Choose how the customer paid';
    if (m.ref && !str(ref)) return `Enter the ${m.ref.toLowerCase()}`;
    if (str(ref).length > MAX_REF) return `The reference is too long (${MAX_REF} characters at most)`;
    if (m.cheque && !str(chequeBank)) return 'Enter the cheque\'s bank';
    if (m.cheque && !/^\d{4}-\d{2}-\d{2}$/.test(str(chequeDate))) return 'Enter the date on the cheque';
    if (date && today && str(date) > str(today)) return 'The payment date cannot be in the future';
    return '';
  }

  const refKey = (v) => str(v).toUpperCase().replace(/[^A-Z0-9]/g, '');

  /**
   * Payments that look like this one entered before: the same reference
   * (3 characters or more), or the same customer, amount, method and day.
   * Rejected and voided ones are left out.
   */
  function duplicates(rec, others, counts) {
    const live = counts || (() => true);
    const k = refKey(rec.paymentRef);
    const out = [];
    for (const o of others || []) {
      if (!o || !live(o)) continue;
      const ok = refKey(o.paymentRef || o.ref || o.chequeNo);
      if (k.length >= 3 && ok === k) { out.push({ c: o, why: 'same reference ' + str(rec.paymentRef) }); continue; }
      if (str(o.outletId) === str(rec.outletId) && Math.abs(num(o.amount) - num(rec.amount)) < 0.005
        && str(o.date) === str(rec.date) && methodOf(o.mode) === methodOf(rec.mode)) out.push({ c: o, why: 'same customer, amount and day' });
    }
    return out;
  }

  /**
   * The payment record's fields from the form. One invoice picked → the
   * payment is for that order (the office applies it there); more → the
   * oldest first, and the invoices are named in the notes.
   */
  function record({ outletId, amount, method, ref, chequeBank, chequeDate, date, notes, picked, lines }) {
    const m = METHODS[method] || METHODS.cash;
    const pk = (lines || []).filter((l) => (picked || []).includes(l.key) && l.key !== 'opening');
    const rec = {
      outletId: str(outletId), amount: r2(amount), mode: m.mode, date: str(date),
      paymentRef: m.ref ? str(ref).slice(0, MAX_REF) : '',
      chequeBank: m.cheque ? str(chequeBank).slice(0, 60) : '',
      chequeDate: m.cheque ? str(chequeDate) : '',
      notes: str(notes).slice(0, MAX_NOTE),
    };
    if (pk.length === 1) { rec.orderId = pk[0].no; if (pk[0].docId) rec.orderDocId = pk[0].docId; }
    if (pk.length > 1) rec.invoices = pk.map((l) => l.no).slice(0, 20);
    if (pk.length > 1 && !rec.notes) rec.notes = 'For ' + pk.map((l) => l.no).slice(0, 20).join(', ');
    return rec;
  }

  // ── The list ──────────────────────────────────────────────────────
  const RANGES = { today: 'Today', week: 'This week', month: 'This month', all: 'All' };
  function rangeStart(range, today) {
    const t = str(today);
    if (range === 'today') return t;
    if (range === 'month') return t.slice(0, 8) + '01';
    if (range === 'week') {
      const d = new Date(t + 'T00:00:00Z');
      if (!Number.isFinite(d.getTime())) return '';
      return addDays(t, -((d.getUTCDay() + 6) % 7)); // back to Monday
    }
    return '';
  }

  /** Payments for the range, method and search (customer name, receipt no or reference). */
  function filter(list, { range = 'all', method = '', q = '', from = '', to = '', today, nameOf }) {
    const start = rangeStart(range, today);
    const s = str(q).toLowerCase();
    const name = nameOf || (() => '');
    return (list || []).filter((c) => {
      const d = str(c.date);
      if (start && d < start) return false;
      if (range !== 'all' && d > str(today)) return false;
      if (from && d < from) return false;
      if (to && d > to) return false;
      if (method && methodOf(c.mode) !== method) return false;
      if (s && !(str(name(c.outletId)).toLowerCase().includes(s) || str(c.id).toLowerCase().includes(s) || str(c.paymentRef).toLowerCase().includes(s))) return false;
      return true;
    });
  }

  /** Newest day first, each day's payments newest first, with the day's total that counts. */
  function byDay(list, counts) {
    const live = counts || (() => true);
    const map = new Map();
    for (const c of list || []) {
      const d = str(c.date) || '—';
      if (!map.has(d)) map.set(d, { date: d, items: [], total: 0, count: 0 });
      const g = map.get(d);
      g.items.push(c);
      if (live(c)) { g.total = r2(g.total + num(c.amount)); g.count++; }
    }
    const at = (c) => num(c.createdAt && (c.createdAt.seconds != null ? c.createdAt.seconds : Date.parse(c.createdAt) / 1000));
    return [...map.values()].sort((a, b) => b.date.localeCompare(a.date))
      .map((g) => ({ ...g, items: g.items.sort((a, b) => at(b) - at(a)) }));
  }

  /**
   * The totals at the top: today, this month, cheques and transfers still to
   * clear (counted, not yet accepted by the office), and waiting for finance
   * (QR payments not confirmed).
   */
  function summary(list, today, counts) {
    const live = counts || (() => true);
    const t = str(today), m = t.slice(0, 7);
    const out = { today: 0, todayCount: 0, month: 0, clearing: 0, clearingCount: 0, waiting: 0, waitingCount: 0 };
    for (const c of list || []) {
      const st = str(c.erpStatus || c.status);
      if (st === 'rejected' || st === 'void') continue;
      const a = num(c.amount);
      if (c.awaitConfirm === true && st !== 'accepted') { out.waiting = r2(out.waiting + a); out.waitingCount++; continue; }
      if (!live(c)) continue;
      if (str(c.date) === t) { out.today = r2(out.today + a); out.todayCount++; }
      if (str(c.date).slice(0, 7) === m) out.month = r2(out.month + a);
      const mt = methodOf(c.mode);
      if (mt && mt !== 'cash' && st !== 'accepted') { out.clearing = r2(out.clearing + a); out.clearingCount++; }
    }
    return out;
  }

  // The Collection page's four tiles: how the money came in.
  const KINDS = {
    cash: { icon: '💵', label: 'Cash', methods: ['cash'] },
    cheque: { icon: '🧾', label: 'Cheque', methods: ['cheque'] },
    online: { icon: '🏦', label: 'Online', methods: ['transfer'] },
    qr: { icon: '📱', label: 'QR', methods: ['duitnow', 'tng'] },
  };
  /** The tile a payment belongs to; a mode we do not know counts as online. */
  function kindOf(mode) {
    const m = methodOf(mode);
    for (const [k, v] of Object.entries(KINDS)) if (v.methods.includes(m)) return k;
    return 'online';
  }
  /**
   * The payments in each tile: {cash: {total, count, items}, ...}. Rejected,
   * void and not-yet-counted payments are left out (counts = payCounts).
   */
  function byKind(list, counts) {
    const live = counts || (() => true);
    const out = {};
    for (const k of Object.keys(KINDS)) out[k] = { total: 0, count: 0, items: [] };
    for (const c of list || []) {
      const st = str(c && (c.erpStatus || c.status));
      if (!c || st === 'rejected' || st === 'void' || !live(c)) continue;
      const g = out[kindOf(c.mode)];
      g.total = r2(g.total + num(c.amount)); g.count++; g.items.push(c);
    }
    for (const g of Object.values(out)) g.items.sort((a, b) => str(b.date).localeCompare(str(a.date)) || str(b.id).localeCompare(str(a.id)));
    return out;
  }
  /** The invoices a payment is for: its order, else the invoices it names. */
  function invoiceRefs(c) {
    if (!c) return [];
    if (Array.isArray(c.invoices) && c.invoices.length) return c.invoices.map(str).filter(Boolean);
    return c.orderId ? [str(c.orderId)] : [];
  }

  /** The status chip for a payment: [text, colour name]. */
  function statusChip(c) {
    const st = str(c && (c.erpStatus || c.status));
    if (st === 'void') return ['Void', 'red'];
    if (st === 'rejected') return ['Rejected', 'red'];
    if (c && c.awaitConfirm === true && st !== 'accepted') return ['Finance to confirm', 'yellow'];
    if (st === 'accepted') return ['Accepted', 'green'];
    return ['With the office', 'blue'];
  }

  /** The slip or cheque photo document (collectionSlips/{payment id}). */
  function slipDoc({ photo, colId, outletId, zoneId, by, byName, at }) {
    const p = str(photo);
    if (!p || p.length > MAX_SLIP || !/^data:image\//.test(p)) return null;
    return { photo: p, colId: str(colId), outletId: str(outletId), zoneId: zoneId || null, by: str(by), byName: str(byName).slice(0, 80), at: str(at) };
  }

  return {
    METHODS, addDays, MAX_REF, MAX_NOTE, MAX_SLIP, RANGES, methodOf, days, openInvoices, pickedTotal, spread, problem,
    refKey, duplicates, record, rangeStart, filter, byDay, summary, statusChip, slipDoc, KINDS, kindOf, byKind, invoiceRefs,
  };
});
