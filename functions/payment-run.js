// ═══════════════ SUPPLIER PAYMENT RUN ═══════════════
// Once a week Finance pays suppliers in one batch instead of bill by bill:
//
//   1. The page suggests which bills to pay: overdue first (oldest due date
//      first), then those due by the "pay bills due up to" date, as long as
//      cash stays above the minimum in every week of the cash forecast
//      (functions/cash-forecast.js). Paying now lowers every later week by
//      the same amount, so the room is the lowest point from the pay date on,
//      without the old bills, minus the minimum.
//   2. Finance ticks bills on or off, pays part of a bill, or holds a
//      supplier, and submits the run.
//   3. The run waits for one approval under the Approval Rules (supplier
//      payments, on the run's total), or none when the rules need none.
//   4. Once approved the server records one supplier payment per bill (never
//      more than the bill still owes), so the books, supplier statements and
//      bills update together. A bank upload file (CSV) and a payment advice
//      per supplier come from the run.
//
// stsb_pay_runs/{id} { no, payDate, method, lines: [{ billId, billNo,
//   supplierId, supplierName, due, amount }], total, count, suppliers, note,
//   status: 'submitted' | 'paid' | 'void' (turned down) | 'cancelled',
//   approval, createdBy, createdByName, createdAt,
//   (server) postedAt, payments: [{ billId, payId, amount }], paidTotal, skipped }
//
// Shared by functions/index.js (payRunPost), the ERP portal
// (/vendor/payment-run.js) and tests/payment-run.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const MAX_LINES = 100;
  const METHODS = { transfer: 'Bank transfer', cheque: 'Cheque', cash: 'Cash' };
  const DEFAULT_HORIZON = 7;

  const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s)) && !Number.isNaN(dayNum(s));
  function dayNum(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str(s));
    if (!m) return NaN;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 ? d.getTime() / 864e5 : NaN;
  }
  const addDays = (s, n) => { const d = new Date((dayNum(s) + n) * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };

  // Waiting for approval or turned down: not payable yet (as js/payables.js).
  const counts = (b) => !(b && b.approval && ['pending', 'rejected'].includes(b.approval.status));
  const balanceOf = (b) => (b && b.status !== 'void' && counts(b) ? r2(b.balance !== undefined ? b.balance : b.total) : 0);

  /**
   * Bills that can go in a run, in the order to pay them.
   * @param {{id:string, v:object}[]} bills stsb_purchase_invoices
   * @param {object} o { payDate, upTo (pay bills due up to), busy: Set of billIds in runs still waiting }
   */
  function candidates(bills, o) {
    const opt = o || {};
    const payDate = opt.payDate;
    const upTo = opt.upTo || addDays(payDate, DEFAULT_HORIZON);
    const busy = opt.busy || new Set();
    const out = [];
    for (const { id, v } of bills || []) {
      const bal = balanceOf(v);
      if (bal <= 0.005) continue;
      // Held by the three-way match (functions/three-way-match.js) until the difference is approved.
      if (v.matchHold) continue;
      // A bill in a foreign currency (js/fx.js) is paid on its own, at the day's rate.
      if (v.currency) continue;
      const due = isDay(v.dueDate) ? v.dueDate : isDay(v.date) ? v.date : payDate;
      out.push({
        billId: id, billNo: str(v.billNo) || id, supplierId: str(v.supplierId), supplierName: str(v.supplierName) || '—',
        date: str(v.date), due, balance: bal,
        overdue: due < payDate, daysLate: Math.max(0, dayNum(payDate) - dayNum(due)) || 0,
        dueNow: due <= upTo, busy: busy.has(id),
      });
    }
    // Overdue (oldest first), then due by upTo, then the rest; by due date, then the largest.
    const rank = (c) => (c.overdue ? 0 : c.dueNow ? 1 : 2);
    return out.sort((a, b) => rank(a) - rank(b) || a.due.localeCompare(b.due) || b.balance - a.balance || a.billNo.localeCompare(b.billNo));
  }

  /**
   * How much can go out on the pay date and still keep cash at or above the
   * minimum in every week from then on. F: a CashForecast built without the
   * open supplier bills; null when there is no forecast (no limit).
   */
  function room(F, payDate) {
    const low = lowest(F, payDate);
    return low === null ? null : r2(Math.max(0, low - num(F.plan && F.plan.minBalance)));
  }
  /** The lowest weekly closing balance from the pay date's week on (null: no forecast). */
  function lowest(F, payDate) {
    if (!F || !Array.isArray(F.weeks) || !F.weeks.length) return null;
    const from = F.weeks.findIndex((w) => payDate <= w.to);
    const weeks = from < 0 ? [] : F.weeks.slice(from);
    return weeks.length ? r2(Math.min(...weeks.map((w) => num(w.close)))) : null;
  }

  /**
   * The suggested run: due bills (overdue and due by upTo) in order while they
   * fit in the room; a bill that does not fit is skipped, a smaller one later
   * may still fit. Bills in another run that waits, and held suppliers, are left out.
   * @return {{ picked: string[], total: number, left: number, notFitting: number }}
   */
  function suggest(cands, o) {
    const opt = o || {};
    const held = opt.held || new Set();
    let left = opt.room === null || opt.room === undefined ? Infinity : num(opt.room);
    const picked = []; let total = 0, notFitting = 0;
    for (const c of cands || []) {
      if (!c.dueNow || c.busy || held.has(c.supplierId) || picked.length >= MAX_LINES) continue;
      if (c.balance > left + 0.005) { notFitting++; continue; }
      picked.push(c.billId); total = r2(total + c.balance); if (left !== Infinity) left = r2(left - c.balance);
    }
    return { picked, total, left: left === Infinity ? null : left, notFitting };
  }

  /** The run's lines from what is ticked: { billId: amount }. */
  function linesFrom(cands, chosen) {
    const by = new Map((cands || []).map((c) => [c.billId, c]));
    const out = [];
    for (const [billId, amt] of Object.entries(chosen || {})) {
      const c = by.get(billId);
      if (!c) continue;
      out.push({ billId, billNo: c.billNo, supplierId: c.supplierId, supplierName: c.supplierName, due: c.due, amount: r2(amt) });
    }
    return out.sort((a, b) => a.supplierName.localeCompare(b.supplierName) || a.due.localeCompare(b.due));
  }
  const total = (lines) => r2((lines || []).reduce((s, l) => s + num(l.amount), 0));

  /** Why the run can't be submitted ('' when fine). balances: { billId: balance now }. */
  function runError(run, balances, today) {
    const x = run || {};
    const lines = Array.isArray(x.lines) ? x.lines : [];
    if (!lines.length) return 'Tick at least one bill to pay.';
    if (lines.length > MAX_LINES) return `At most ${MAX_LINES} bills in one run.`;
    if (!isDay(x.payDate)) return 'Choose the pay date.';
    if (today && x.payDate < today) return 'The pay date cannot be in the past.';
    if (!METHODS[x.method]) return 'Choose how it is paid.';
    const seen = new Set();
    for (const l of lines) {
      if (seen.has(l.billId)) return `Bill ${l.billNo} is in the run twice.`;
      seen.add(l.billId);
      if (!(num(l.amount) > 0)) return `Bill ${l.billNo}: the amount must be more than zero.`;
      const bal = balances ? num(balances[l.billId]) : Infinity;
      if (num(l.amount) > bal + 0.005) return `Bill ${l.billNo}: more than it still owes (${bal.toFixed(2)}).`;
    }
    return '';
  }

  /** 'PR-yymmdd-hhmm' from a Date (local time). */
  function runNo(d) {
    const t = d || new Date();
    return `PR-${String(t.getFullYear()).slice(2)}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}`;
  }

  /** The run's document as submitted. */
  function runDoc(r, by, at, approval) {
    const lines = (r.lines || []).map((l) => ({ billId: str(l.billId), billNo: str(l.billNo).slice(0, 60), supplierId: str(l.supplierId), supplierName: str(l.supplierName).slice(0, 120), due: str(l.due), amount: r2(l.amount) }));
    return {
      no: str(r.no), payDate: r.payDate, method: r.method, lines, total: total(lines), count: lines.length,
      suppliers: new Set(lines.map((l) => l.supplierId)).size, note: str(r.note).slice(0, 200),
      status: 'submitted', approval: approval || null,
      createdBy: str(by.uid), createdByName: str(by.name).slice(0, 80), createdAt: at,
    };
  }

  /** Can the server pay it now? Submitted, not posted, and approved or needing no approval. */
  const readyToPost = (run) => !!run && run.status === 'submitted' && !run.postedAt && (!run.approval || run.approval.status === 'approved');

  /**
   * What the server records: one payment per line, never more than the bill
   * still owes now (bills paid or voided since are skipped).
   * bills: { billId: bill data now }.
   */
  function postPlan(run, bills) {
    const payments = [], skipped = [];
    const left = {};
    for (const l of run.lines || []) {
      const b = bills[l.billId];
      if (!b) { skipped.push({ billId: l.billId, billNo: l.billNo, why: 'bill not found' }); continue; }
      if (b.status === 'void' || !counts(b)) { skipped.push({ billId: l.billId, billNo: l.billNo, why: b.status === 'void' ? 'bill voided' : 'bill not approved' }); continue; }
      if (left[l.billId] === undefined) left[l.billId] = balanceOf(b);
      const amt = r2(Math.min(num(l.amount), left[l.billId]));
      if (amt <= 0.005) { skipped.push({ billId: l.billId, billNo: l.billNo, why: 'already paid' }); continue; }
      left[l.billId] = r2(left[l.billId] - amt);
      payments.push({ billId: l.billId, billNo: l.billNo, supplierId: b.supplierId || l.supplierId, supplierName: b.supplierName || l.supplierName,
        amount: amt, cut: amt < r2(l.amount) - 0.005 });
    }
    return { payments, skipped, paidTotal: total(payments) };
  }

  /** One supplier payment as the server records it (stsb_supplier_payments). */
  function paymentDoc(run, p, runId, nowIso) {
    const a = run.approval;
    return {
      supplierId: p.supplierId, supplierName: p.supplierName, billId: p.billId, billNo: p.billNo, amount: p.amount,
      method: run.method, date: run.payDate, ref: str(run.no), payRunId: runId,
      allocations: [{ billId: p.billId, amount: p.amount }], unapplied: 0,
      createdBy: run.createdBy, createdByName: run.createdByName || '', createdAt: nowIso,
      // The run was the decision: noted here, but not a separate approval (so
      // Approval History lists the run once, and the books post it at once).
      ...(a ? { runApproval: { decidedBy: str(a.decidedBy), decidedByName: str(a.decidedByName), decidedAt: str(a.decidedAt) } } : {}),
    };
  }

  /** Per supplier: their bills and total, with bank details from stsb_suppliers. */
  function bySupplier(lines, suppliers) {
    const m = new Map();
    for (const l of lines || []) {
      const k = l.supplierId || 'name:' + l.supplierName;
      const s = (suppliers && suppliers[l.supplierId]) || {};
      if (!m.has(k)) m.set(k, { supplierId: l.supplierId, name: str(s.name) || l.supplierName, bank: str(s.bank), accNo: str(s.accNo), email: str(s.email), amount: 0, bills: [] });
      const g = m.get(k);
      g.amount = r2(g.amount + num(l.amount)); g.bills.push(l);
    }
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Bank upload file (one row per supplier) and the suppliers missing bank details. */
  function bankFile(run, groups) {
    const head = ['Beneficiary name', 'Bank', 'Account number', 'Amount', 'Payment date', 'Reference', 'Email', 'Bills'];
    const safe = (v) => (typeof v === 'string' && /^[=+\-@\t\r]/.test(v) ? "'" + v : v);
    const rows = groups.map((g) => [g.name, g.bank, g.accNo, g.amount.toFixed(2), run.payDate, str(run.no).slice(0, 20),
      g.email, g.bills.map((b) => b.billNo).join(' ')].map(safe));
    const missing = groups.filter((g) => !g.bank || !g.accNo).map((g) => g.name);
    return { head, rows, missing };
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  /** A printable payment advice for each supplier (one page each). */
  function adviceHtml(run, groups, company, money) {
    const m = money || ((n) => num(n).toFixed(2));
    const co = company || {};
    const page = (g) => `<section style="page-break-after:always;padding:24px;font-family:Arial,sans-serif;color:#111">
      <div style="display:flex;justify-content:space-between;align-items:flex-start"><div><div style="font-size:18px;font-weight:700">${esc(co.name || '')}</div><div style="font-size:12px;color:#555">${esc(co.address || '')}</div></div>
      <div style="text-align:right"><div style="font-size:20px;font-weight:700">PAYMENT ADVICE</div><div style="font-size:12px">${esc(run.no)} · ${esc(run.payDate)}</div></div></div>
      <div style="margin:18px 0 10px;font-size:13px">To: <b>${esc(g.name)}</b>${g.bank || g.accNo ? `<br>Paid to: ${esc(g.bank)} ${esc(g.accNo)}` : ''}<br>Method: ${esc(METHODS[run.method] || run.method)}</div>
      <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr><th style="text-align:left;border-bottom:1px solid #999;padding:6px">Bill</th><th style="text-align:left;border-bottom:1px solid #999;padding:6px">Due</th><th style="text-align:right;border-bottom:1px solid #999;padding:6px">Paid</th></tr></thead>
      <tbody>${g.bills.map((b) => `<tr><td style="padding:6px;border-bottom:1px solid #eee">${esc(b.billNo)}</td><td style="padding:6px;border-bottom:1px solid #eee">${esc(b.due)}</td><td style="padding:6px;border-bottom:1px solid #eee;text-align:right">${esc(m(b.amount))}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="2" style="padding:8px 6px;font-weight:700">Total</td><td style="padding:8px 6px;text-align:right;font-weight:700">${esc(m(g.amount))}</td></tr></tfoot></table>
      <p style="font-size:12px;color:#555;margin-top:18px">Please contact us if anything here does not match your records.</p></section>`;
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(run.no)} payment advice</title></head><body style="margin:0">${groups.map(page).join('')}</body></html>`;
  }

  const api = {
    MAX_LINES, METHODS, DEFAULT_HORIZON, addDays, isDay, counts, balanceOf,
    candidates, room, lowest, suggest, linesFrom, total, runError, runNo, runDoc, readyToPost, postPlan, paymentDoc,
    bySupplier, bankFile, adviceHtml,
  };
  root.PaymentRun = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
