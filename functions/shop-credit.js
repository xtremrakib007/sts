// ═══════════════════════════════════════════════════════════════
// Account credit on the online shop: what a business customer has in hand
// with us, spent at the shop's checkout (stfreshmart functions/store-credit.js).
//
// Credit = the statement's advance (functions/statement.js: credit notes and
// payments beyond the delivered bills), less credit already used on shop
// orders that are not delivered yet (a delivered order is a bill in the
// statement, so its credit is counted there). Payments clear the oldest
// bills first, so nothing else changes: an order paid partly from credit
// leaves only the rest to collect.
//
// The ERP writes customerCredit/{outletId} in the shop:
//   {available, entries, asOf, pending}
// pending: credit the shop holds for orders the ERP does not have yet; the
// ERP drops an entry once the order is here (then it is in `available`).
//
// Pure logic, tested in tests/shop-credit.test.js; index.js does the I/O.
// ═══════════════════════════════════════════════════════════════
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(n(v) * 100) / 100;
const str = (v) => (v == null ? '' : String(v)).trim();

const isLive = (o) => o && o.status !== 'cancelled' && !o.appDeleted;
const isDelivered = (o) => o.status === 'delivered' || o.deliveryStatus === 'delivered' || o.deliveryStatus === 'partially_delivered';
const dayOf = (v) => str(v).slice(0, 10);

/** Credit used on ERP orders that are not delivered (or cancelled) yet. */
function creditOnTheWay(orders) {
  return r2((orders || []).filter((o) => isLive(o) && !isDelivered(o)).reduce((s, o) => s + Math.max(0, n(o.creditApplied)), 0));
}

/**
 * The shop's copy for one customer.
 * @param {object} p
 * @param {{advance: number}} p.statement STMT.build up to today
 * @param {object[]} p.orders the outlet's ERP orders
 * @param {object[]} p.creditNotes the outlet's credit notes
 * @param {string} p.nowIso
 * @return {{available: number, entries: object[], asOf: string}}
 */
function creditDoc({ statement, orders = [], creditNotes = [], nowIso }) {
  const available = Math.max(0, r2(n(statement && statement.advance) - creditOnTheWay(orders)));
  const entries = [
    ...creditNotes.filter((c) => n(c.amount) > 0).map((c) => ({
      date: dayOf(c.createdAt || c.date), ref: str(c.number || c.id).slice(0, 30),
      detail: ['Credit note', c.orderId ? 'order ' + c.orderId : '', str(c.reason).slice(0, 80)].filter(Boolean).join(' · '),
      amount: r2(c.amount),
    })),
    ...orders.filter((o) => isLive(o) && n(o.creditApplied) > 0).map((o) => ({
      date: dayOf(o.date || o.createdAt), ref: str(o.orderId || o.id).slice(0, 30),
      detail: 'Used on an order', amount: -r2(o.creditApplied),
    })),
  ].sort((a, b) => b.date.localeCompare(a.date) || a.ref.localeCompare(b.ref)).slice(0, 20);
  return { available, entries, asOf: nowIso };
}

/**
 * The shop's held credit, without the orders the ERP has now (or that were
 * cancelled before it took them: the shop gives those back itself).
 * @param {object} pending {shopOrderId: amount}
 * @param {object[]} orders the outlet's ERP orders
 * @return {object}
 */
function stillPending(pending, orders) {
  const here = new Set((orders || []).map((o) => str(o.shopOrderId)).filter(Boolean));
  return Object.fromEntries(Object.entries(pending && typeof pending === 'object' ? pending : {})
    .filter(([id, v]) => !here.has(id) && n(v) > 0));
}

/** Whether an ERP order change can move the customer's credit. */
function orderMoves(before, after) {
  const a = after || {}, b = before || {};
  if (!(a.outletId || b.outletId)) return false;
  if (!before || !after) return true;
  return ['status', 'deliveryStatus', 'deliveredTotal', 'total', 'creditApplied', 'appDeleted', 'outletId']
    .some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
}

/**
 * Whether the shop may take orders paid later (cash on delivery) from this
 * account, and why not: the same checks the ERP uses to hold a new order
 * (functions/order-controls.js creditCheck, supply stop, credit not yet
 * approved), worked out ahead so checkout can say so and ask to pay now.
 * @param {object} p
 * @param {object} p.outlet
 * @param {number} p.outstanding what the outlet owes now
 * @param {object|null} p.overdue OA.overdue()
 * @param {object|null} p.slipping late-payer record with hold on
 * @param {object|null} p.broken broken-promises record with hold on
 * @param {boolean} p.stopped supply stopped by Finance
 * @return {object} {payLater, reason, limit, outstanding, room, overdueAmount, overdueBills, oldest}
 */
function accountStatus({ outlet = {}, outstanding = 0, overdue = null, slipping = null, broken = null, stopped = false }) {
  const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
  const credit = outlet.paymentType === 'credit';
  const limit = credit ? Math.max(0, Number(outlet.creditLimit) || 0) : 0;
  const reason = stopped ? 'stopped'
    : credit && outlet.creditStatus === 'pending' ? 'not_approved'
    : credit && overdue ? 'overdue'
    : credit && broken ? 'promises'
    : credit && slipping ? 'slipping'
    : '';
  return {
    payLater: !reason,
    reason,
    limit,
    outstanding: r2(outstanding),
    // How much more can go on the account (no limit: null).
    room: limit > 0 ? Math.max(0, r2(limit - r2(outstanding))) : null,
    ...(overdue ? { overdueAmount: r2(overdue.overdueAmount), overdueBills: Number(overdue.overdueBills) || 0, oldest: String(overdue.oldest || '') } : {}),
  };
}

/** Whether a shop order is paid before delivery: the ERP's credit checks do not apply. */
function prepaid(order) {
  const p = (order && order.payment) || {};
  return (p.method === 'online' || p.method === 'credit') && p.status === 'paid';
}

/** A late-payer or promise record whose "hold credit orders" changed. */
function holdMoves(before, after) {
  return ((before && before.hold === true) || false) !== ((after && after.hold === true) || false);
}

/** The outlet's credit settings changed (payment type, limit, term, approval). */
function termsMove(before = {}, after = {}) {
  return ['paymentType', 'creditLimit', 'creditTerm', 'creditCustomDays', 'creditStatus']
    .some((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
}

module.exports = { creditOnTheWay, creditDoc, stillPending, orderMoves, accountStatus, prepaid, holdMoves, termsMove };
