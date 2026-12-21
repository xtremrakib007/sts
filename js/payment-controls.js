// ═══════════════ PAYMENT CONTROLS (collections audit) ═══════════════
// The rules that keep customer payments honest:
//  • a payment the ERP rejected or voided stops counting (balances, credit
//    holds, reminders, cash handovers, the daily close);
//  • the same payment entered twice is flagged before anyone accepts it
//    (same cheque / reference, or same outlet, amount, method and day);
//  • once the ERP has accepted a payment its money fields are locked: a
//    later change in the Sales App is not copied and is reported instead;
//  • a wrong accepted payment is voided, never deleted or edited: someone
//    asks with a reason and an ERP admin approves it.
// Used by the server (functions/payment-controls.js, an identical copy),
// the ERP (/vendor/payment-controls.js) and tests/payment-controls.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();

  /** ERP states that take a payment out of every total. */
  const NOT_COUNTED = ['rejected', 'void'];
  /** Fields that may not change once the ERP has accepted the payment. */
  const LOCKED = ['amount', 'method', 'date', 'outletId', 'orderRef'];
  const FINAL = ['accepted', 'rejected', 'void'];
  const MAX_REASON = 200;

  /** The ERP's word on a payment: on the ERP record (status) or the Sales App copy (erpStatus). */
  const statusOf = (c) => str(c && (c.erpStatus || c.status));
  /** Does this payment count towards what the customer has paid? */
  /**
   * A QR (or other bank) payment the customer made to the company's account:
   * it waits for finance to see the money in the bank (the ERP accepts it)
   * before it counts as paid. Pending or failed never marks anything paid.
   */
  const awaiting = (c) => !!c && c.awaitConfirm === true && statusOf(c) !== 'accepted' && !NOT_COUNTED.includes(statusOf(c));
  /** Entered and not rejected or voided (counted, or waiting to be confirmed). */
  const live = (c) => !!c && !c._deleted && !NOT_COUNTED.includes(statusOf(c));
  const counts = (c) => live(c) && !awaiting(c);
  /** The amount it counts for. */
  const amountOf = (c) => (counts(c) ? num(c.amount) : 0);

  const modeOf = (c) => {
    const m = str(c && (c.method || c.mode || c.paymentMethod)).toLowerCase();
    return m === 'cash' ? 'cash' : m === 'cheque' ? 'cheque' : m.startsWith('online') || m.includes('transfer') ? 'online' : m || 'other';
  };
  /** A cheque or transfer number, compared without spaces, dashes or case. */
  const refKey = (c) => str(c && (c.ref || c.paymentRef || c.chequeNo)).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const partyKey = (c) => str(c && c.outletId) || (str(c && c.customer) ? 'name:' + str(c.customer).toLowerCase() : '');

  /**
   * Other payments this one may repeat.
   * @param {object} c the payment (with id)
   * @param {object[]} others payments of the same customer
   * @return {{id: string, why: string}[]}
   */
  function duplicatesOf(c, others) {
    const p = partyKey(c);
    if (!p || !(num(c.amount) > 0)) return [];
    const out = [];
    for (const o of others || []) {
      if (!o || o.id === c.id || !live(o) || partyKey(o) !== p) continue;
      const k = refKey(c);
      if (k.length >= 3 && k === refKey(o)) { out.push({ id: o.id, why: 'same reference ' + k }); continue; }
      if (Math.abs(num(o.amount) - num(c.amount)) < 0.005 && str(o.date) === str(c.date) && modeOf(o) === modeOf(c)) {
        out.push({ id: o.id, why: 'same amount, method and day' });
      }
    }
    return out.slice(0, 5);
  }

  /**
   * A change from the Sales App to a payment the ERP has decided on: the
   * locked fields keep the ERP's values; what was refused is returned.
   * @param {object|null} erpCurrent the ERP record now
   * @param {object} payload what the bridge wants to write
   */
  function lockPatch(erpCurrent, payload) {
    if (!erpCurrent || !FINAL.includes(str(erpCurrent.status))) return { payload, blocked: null };
    const next = { ...payload };
    const blocked = {};
    for (const k of LOCKED) {
      if (next[k] === undefined) continue;
      if (JSON.stringify(next[k]) !== JSON.stringify(erpCurrent[k] === undefined ? null : erpCurrent[k])
        && !(k === 'amount' && Math.abs(num(next[k]) - num(erpCurrent[k])) < 0.005)) {
        blocked[k] = { from: erpCurrent[k] === undefined ? null : erpCurrent[k], to: next[k] };
      }
      delete next[k];
    }
    return { payload: next, blocked: Object.keys(blocked).length ? blocked : null };
  }

  /** Is a void request well formed? (who, a reason, waiting) */
  function voidRequestProblem(vr, by) {
    if (!vr || typeof vr !== 'object') return 'No request';
    if (vr.status !== 'pending') return 'Not waiting';
    const reason = str(vr.reason);
    if (!reason) return 'A reason is needed';
    if (reason.length > MAX_REASON) return `Reason longer than ${MAX_REASON} characters`;
    if (by && vr.by !== by) return 'Asked in someone else\'s name';
    return '';
  }

  /**
   * A void request made in the Sales App, to put on the ERP record: only
   * for a payment still waiting or accepted, and only a new request.
   */
  function relayVoidRequest(appDoc, erpCurrent) {
    const vr = appDoc && appDoc.voidRequest;
    if (!vr || voidRequestProblem(vr)) return null;
    if (!erpCurrent || !['pending_erp', 'accepted'].includes(str(erpCurrent.status))) return null;
    const cur = erpCurrent.voidRequest;
    if (cur && (cur.status === 'pending' || str(cur.at) === str(vr.at))) return null;
    return { status: 'pending', reason: str(vr.reason).slice(0, MAX_REASON), by: str(vr.by), byName: str(vr.byName).slice(0, 80), at: str(vr.at), from: 'sales_app' };
  }

  /** What the Sales App copy shows of the ERP's decision. */
  function appStatus(erp) {
    const s = str(erp && erp.status);
    const vr = erp && erp.voidRequest;
    return {
      erpStatus: s || 'pending_erp',
      erpReason: s === 'rejected' ? str(erp.rejectReason) : s === 'void' ? str(erp.voidReason) : '',
      // A request only matters while the payment is waiting or accepted.
      voidRequestStatus: vr && ['pending_erp', 'accepted'].includes(s) ? str(vr.status) : '',
    };
  }
  const sameAppStatus = (a, b) => ['erpStatus', 'erpReason', 'voidRequestStatus'].every((k) => str(a && a[k]) === str(b && b[k]));

  const LABEL = { pending_erp: '⏳ Waiting', accepted: '✅ Accepted', rejected: '✕ Rejected', void: '🚫 Void' };
  const label = (c) => LABEL[statusOf(c)] || '';

  const api = { NOT_COUNTED, LOCKED, MAX_REASON, statusOf, awaiting, live, counts, amountOf, modeOf, refKey, duplicatesOf, lockPatch,
    voidRequestProblem, relayVoidRequest, appStatus, sameAppStatus, label, r2 };
  root.PaymentControls = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
