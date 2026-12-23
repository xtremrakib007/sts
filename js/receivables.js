// ═══════════════ RECEIVABLES — what customers still owe ═══════════════
// Open invoices (issued or partly paid, not void) grouped by customer and
// aged by days past the due date. Shared by the ERP portal
// (/vendor/receivables.js) and tests/receivables.test.js.
(function (root) {
  'use strict';
  const BUCKETS = [
    { key: 'current', label: 'Not due' },
    { key: 'd30', label: '1–30 days' },
    { key: 'd60', label: '31–60 days' },
    { key: 'd90', label: '61–90 days' },
    { key: 'd90p', label: 'Over 90 days' },
  ];
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const dayNum = (ymd) => { const [y, m, d] = String(ymd || '').slice(0, 10).split('-').map(Number); return y ? Date.UTC(y, m - 1, d) / 864e5 : NaN; };

  /** What an invoice still owes (older invoices without paidAmount: total, or 0 when marked paid). */
  function balanceOf(inv) {
    if (!inv || ['void', 'cancelled'].includes(inv.status)) return 0;
    if (inv.balance !== undefined) return r2(inv.balance);
    return inv.status === 'paid' ? 0 : r2(inv.total);
  }

  function bucketOf(dueYmd, todayYmd) {
    const late = dayNum(todayYmd) - dayNum(dueYmd);
    if (!(late > 0)) return 'current';
    return late <= 30 ? 'd30' : late <= 60 ? 'd60' : late <= 90 ? 'd90' : 'd90p';
  }

  /**
   * @param {{id:string, v:object}[]} invoices
   * @param {{today:string, rep?:string, q?:string}} opt
   */
  function aging(invoices, opt) {
    const today = opt.today;
    const q = String(opt.q || '').trim().toLowerCase();
    const byCust = new Map();
    const total = { current: 0, d30: 0, d60: 0, d90: 0, d90p: 0, all: 0, count: 0 };
    for (const { id, v } of invoices) {
      const bal = balanceOf(v);
      if (bal <= 0.005) continue;
      if (opt.rep && (v.repId || '-') !== opt.rep) continue;
      const name = v.customer || '—';
      if (q && !name.toLowerCase().includes(q) && !String(v.invoiceNo || id).toLowerCase().includes(q)) continue;
      const due = String(v.dueDate || v.date || '').slice(0, 10);
      const b = bucketOf(due, today);
      const key = v.outletId || 'name:' + name;
      if (!byCust.has(key)) byCust.set(key, { key, name, outletId: v.outletId || '', current: 0, d30: 0, d60: 0, d90: 0, d90p: 0, all: 0, invoices: [] });
      const c = byCust.get(key);
      c[b] = r2(c[b] + bal); c.all = r2(c.all + bal);
      total[b] = r2(total[b] + bal); total.all = r2(total.all + bal); total.count++;
      c.invoices.push({ id, no: v.invoiceNo || id, date: v.date || '', due, bucket: b, total: r2(v.total), paid: r2((v.total || 0) - bal), balance: bal,
        daysLate: Math.max(0, dayNum(today) - dayNum(due)) || 0, rep: v.repName || '',
        // The order it was made from: its signed copy (signedInvoices, js/receipts.js).
        orderRef: String(v.linkedOrderId || v.orderId || '') });
    }
    const customers = [...byCust.values()].sort((a, b) => b.all - a.all);
    customers.forEach((c) => c.invoices.sort((a, b) => b.daysLate - a.daysLate));
    return { customers, total };
  }

  const api = { BUCKETS, balanceOf, bucketOf, aging };
  root.Receivables = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
