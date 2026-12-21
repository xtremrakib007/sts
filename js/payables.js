// ═══════════════ PAYABLES — what we owe suppliers ═══════════════
// Supplier bills (purchase invoices), payments to suppliers, returns to
// suppliers (debit notes), expiry watch and stock value by category.
// Shared by the ERP portal (/vendor/payables.js) and tests/payables.test.js.
(function (root) {
  'use strict';
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

  // A bill or payment waiting for approval, or turned down (Approval Rules,
  // functions/approval-matrix.js), is not owed or paid yet.
  const counts = (d) => !(d && d.approval && ['pending', 'rejected'].includes(d.approval.status));

  /** Paid, returned (debit notes), balance and status of a bill. */
  function billState(bill, paid, returned) {
    const total = r2(bill.total);
    const p = r2(Math.max(0, paid)), r = r2(Math.max(0, returned));
    const balance = Math.max(0, r2(total - p - r));
    let status = bill.status === 'void' ? 'void' : balance <= 0.005 ? 'paid' : p + r > 0.005 ? 'partial' : 'unpaid';
    return { paidAmount: p, returnedAmount: r, balance, status };
  }

  /** Split a payment over bills (oldest due first); the rest stays as an advance. */
  function allocate(amount, bills, currency) {
    // Only bills in the payment's currency ('' = the company's own; js/fx.js).
    const cur = currency || '';
    let left = r2(amount);
    const allocations = [];
    // Held by the three-way match (functions/three-way-match.js): not paid.
    const open = bills.filter((b) => b.status !== 'void' && counts(b) && !b.matchHold && (b.currency || '') === cur && num(b.balance) > 0.005)
      .sort((a, b) => String(a.dueDate || a.date || '').localeCompare(String(b.dueDate || b.date || '')) || String(a.billNo || '').localeCompare(String(b.billNo || '')));
    for (const b of open) {
      if (left <= 0.005) break;
      const take = r2(Math.min(left, num(b.balance)));
      allocations.push({ billId: b.id, billNo: b.billNo || b.id, amount: take });
      left = r2(left - take);
    }
    return { allocations, unapplied: Math.max(0, left) };
  }

  /** Per supplier: bills, outstanding, overdue (by due date). */
  function supplierBalances(bills, today) {
    const out = {};
    for (const b of bills) {
      if (b.status === 'void' || !counts(b)) continue;
      const k = b.supplierId || 'name:' + (b.supplierName || '—');
      const s = out[k] = out[k] || { name: b.supplierName || '—', bills: 0, total: 0, outstanding: 0, overdue: 0 };
      s.bills++; s.total = r2(s.total + num(b.total));
      const bal = b.balance !== undefined ? num(b.balance) : num(b.total);
      s.outstanding = r2(s.outstanding + bal);
      if (bal > 0 && String(b.dueDate || b.date || '') < today) s.overdue = r2(s.overdue + bal);
    }
    return out;
  }

  /** Lines received from goods-received notes whose expiry date is within `days` (or past). */
  function expiryWatch(hqOrders, today, days) {
    // Calendar arithmetic on the local date (never the UTC clock)
    const [y, m, d] = String(today).split('-').map(Number);
    const lim = new Date(y, m - 1, d + days);
    const limit = `${lim.getFullYear()}-${String(lim.getMonth() + 1).padStart(2, '0')}-${String(lim.getDate()).padStart(2, '0')}`;
    const rows = [];
    for (const { id, v } of hqOrders) {
      for (const g of v.grns || []) {
        for (const l of g.lines || []) {
          if (!l || !l.expiryDate || l.expiryDate > limit) continue;
          rows.push({ hqOrderId: id, ref: v.ref || id, supplier: v.supplier || '', name: l.name || '', batchNo: l.batchNo || '', qty: num(l.qty), expiryDate: l.expiryDate,
            received: String(g.at || '').slice(0, 10), expired: l.expiryDate < today });
        }
      }
    }
    return rows.sort((a, b) => a.expiryDate.localeCompare(b.expiryDate));
  }

  /** Stock value (on hand × average cost) by category. */
  function valuation(inventory) {
    const cats = {};
    let total = 0, noCost = 0;
    for (const { v } of inventory) {
      const qty = Math.max(0, num(v.qty)), cost = num(v.avgCost) || num(v.costPrice);
      if (qty > 0 && !cost) noCost++;
      const c = cats[v.category || 'Other'] = cats[v.category || 'Other'] || { items: 0, qty: 0, value: 0 };
      c.items++; c.qty += qty; c.value = r2(c.value + qty * cost);
      total += qty * cost;
    }
    return { total: r2(total), noCost, categories: Object.entries(cats).map(([name, x]) => ({ name, ...x })).sort((a, b) => b.value - a.value) };
  }

  const api = { billState, allocate, supplierBalances, expiryWatch, valuation, counts };
  root.Payables = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
