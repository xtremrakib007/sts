'use strict';
// ═══════════════ INVOICE PAYMENTS ═══════════════
// Every payment is a collection (stsb_collections): from the Sales App, the
// cashier, or "Record payment" on an invoice. When one is accepted, the
// server applies it to invoices (allocations) and recalculates each
// invoice's paid amount, balance and status from all accepted collections,
// so a retry or a repeat event never counts a payment twice.
//   - a collection for one invoice (invoiceId, or the order's invoice) pays that invoice
//   - one without (a rep collecting an outlet's dues) pays that outlet's
//     oldest open invoices first; anything left over stays "on account"
// Used by functions/index.js (applyCollectionToInvoices) and tests/payments.test.js.

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const EPS = 0.005;

/** What an invoice still owes before this collection. */
function invoiceBalance(inv, alreadyPaid) {
  return Math.max(0, round2((Number(inv.total) || 0) - (Number(alreadyPaid) || 0)));
}

/**
 * Split an amount over invoices (in the order given: oldest first).
 * @param {number} amount
 * @param {{id:string, balance:number}[]} open
 * @return {{allocations:{invoiceId:string, amount:number}[], unapplied:number}}
 */
function allocate(amount, open) {
  let left = round2(amount);
  const allocations = [];
  for (const inv of open) {
    if (left <= EPS) break;
    const take = round2(Math.min(left, inv.balance));
    if (take <= EPS) continue;
    allocations.push({ invoiceId: inv.id, amount: take });
    left = round2(left - take);
  }
  return { allocations, unapplied: Math.max(0, left) };
}

/** Oldest first: due date, then invoice date, then number. */
function oldestFirst(a, b) {
  const k = (x) => `${x.dueDate || x.date || ''}|${x.date || ''}|${x.invoiceNo || x.id || ''}`;
  return k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0;
}

/** May this invoice take payments? */
const isOpen = (inv) => inv && !['void', 'cancelled'].includes(inv.status);

/**
 * Paid amount, balance and status of an invoice from its allocations.
 * Invoices marked paid by hand before payments were recorded (no
 * paidAmount yet) stay paid: that is kept as legacyPaid.
 * @param {object} inv the invoice
 * @param {number} allocated sum of accepted allocations to it
 */
function invoiceState(inv, allocated) {
  const total = round2(inv.total);
  const legacyPaid = inv.legacyPaid !== undefined ? round2(inv.legacyPaid)
    : (inv.status === 'paid' && inv.paidAmount === undefined ? total : 0);
  const paidAmount = round2(Math.min(total, Math.max(0, allocated) + legacyPaid));
  // Bad debt written off with approval (js/write-offs.js): owed no more, not paid either.
  const writtenOff = round2(Math.min(Math.max(0, Number(inv.writtenOff) || 0), total - paidAmount));
  const balance = Math.max(0, round2(total - paidAmount - writtenOff));
  let status = inv.status || 'issued';
  if (isOpen(inv)) {
    status = balance > EPS ? (paidAmount + writtenOff > EPS ? 'partial' : 'issued')
      : writtenOff > EPS ? 'written_off' : 'paid';
  }
  return { paidAmount, balance, status, legacyPaid };
}

/** Sum of one invoice's share in accepted collections. */
function allocatedTo(invoiceId, collections) {
  return round2(collections.reduce((s, c) => {
    if (!c || c.status !== 'accepted' || c._deleted) return s;
    return s + (c.allocations || []).filter((a) => a.invoiceId === invoiceId).reduce((x, a) => x + (Number(a.amount) || 0), 0);
  }, 0));
}

module.exports = { round2, invoiceBalance, allocate, oldestFirst, isOpen, invoiceState, allocatedTo };
