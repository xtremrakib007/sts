// ═══════════════ BAD-DEBT WRITE-OFFS ═══════════════
// Money a customer will not pay is written off, never deleted or edited
// away. Finance (or an ERP admin) asks with an amount and a reason; an ERP
// admin (owner / super admin), not the person who asked, approves or turns
// it down. Only the owner may approve their own request (there is nobody
// above them). The server checks the amount against what the customer
// still owes, then:
//   - the invoice (when one is named) owes that much less (writtenOff)
//   - the outlet's balance in the Sales App owes that much less
//     (outlets/{id}.writtenOff, the total of its approved write-offs)
//   - the books: Dr 6960 Bad debts written off, Cr 1100 Accounts receivable
// An approved write-off can be reversed (the customer paid after all), with
// a reason; that undoes all three.
// stsb_writeoffs/{id}: { outletId, customer, invoiceId?, invoiceNo?, amount,
//   reason, status: pending | approved | rejected | reversed | refused,
//   requestedBy, requestedByName, requestedAt, decidedBy, decidedByName,
//   decidedAt, decisionNote, reversedBy, reversedByName, reversedAt,
//   reverseReason, balanceAtRequest, error }
// Shared by the ERP portal (/vendor/write-offs.js), the server
// (functions/write-offs.js, an identical copy) and tests/write-offs.test.js.
(function (root) {
  'use strict';
  const MAX_REASON = 200;
  const EPS = 0.005;
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const STATUS = {
    pending: 'Waiting for approval', approved: 'Written off', rejected: 'Turned down',
    reversed: 'Reversed', refused: 'Refused',
  };

  /** Does this write-off take money off what the customer owes? Approved,
   *  and the server has checked the amount and applied it (appliedAt). */
  const counts = (w) => !!w && w.status === 'approved' && !!w.appliedAt;

  /** What is wrong with a new request ('' when fine). */
  function requestProblem(w) {
    if (!w || (!w.outletId && !w.invoiceId)) return 'Pick the customer or the invoice.';
    if (!(r2(w.amount) > 0)) return 'Enter the amount to write off.';
    const why = String(w.reason || '').trim();
    if (!why) return 'Give the reason (why it will not be paid).';
    if (why.length > MAX_REASON) return `Keep the reason under ${MAX_REASON} characters.`;
    return '';
  }

  /** Total approved write-offs, optionally only those matching a filter. */
  function total(writeOffs, match) {
    return r2((writeOffs || []).filter((w) => counts(w) && (!match || match(w))).reduce((s, w) => s + r2(w.amount), 0));
  }
  const forOutlet = (outletId, writeOffs) => total(writeOffs, (w) => w.outletId === outletId);
  const forInvoice = (invoiceId, writeOffs) => total(writeOffs, (w) => !!invoiceId && w.invoiceId === invoiceId);

  /**
   * May this amount be written off? balance: what the customer (or the
   * invoice) still owes, with this write-off not yet taken off.
   * @return {string} '' when fine, else why not
   */
  function amountProblem(amount, balance) {
    const a = r2(amount), b = r2(balance);
    if (!(a > 0)) return 'Nothing to write off.';
    if (b <= EPS) return 'Nothing is owed any more.';
    if (a - b > EPS) return `Only ${b.toFixed(2)} is owed now.`;
    return '';
  }

  /** May this person approve this request? */
  function mayApprove(w, uid, isOwner) {
    if (!w || w.status !== 'pending' || !uid) return false;
    return w.requestedBy !== uid || !!isOwner;
  }

  const label = (w) => STATUS[(w && w.status) || ''] || String((w && w.status) || '');

  const api = { MAX_REASON, STATUS, r2, counts, requestProblem, total, forOutlet, forInvoice, amountProblem, mayApprove, label };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.WriteOffs = api;
})(typeof self !== 'undefined' ? self : this);
