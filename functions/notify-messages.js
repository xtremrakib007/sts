// ═══════════════════════════════════════════════════════════════
// Push notification messages — decided on the server only.
//
// The Sales App no longer sends pushes itself (it holds no FCM key and
// cannot read other users' tokens). The Cloud Functions watch the data and
// use these pure helpers to decide who is told what:
//   to: 'admins' → admins / sub admins of the zone
//   to: 'rep'    → the salesman who placed the order (order.createdBy)
// No Firebase dependency, so tests/notify-messages.test.js runs in Node.
// ═══════════════════════════════════════════════════════════════
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const { LOC } = require('./countries');
const rm = (v) => LOC.money(num(v), { group: false });
const pending = (h) => !!(h && h.status === 'pending');
// Why a credit hold was made: over the limit, bills past the credit term, or both.
const late = (h) => num(h && h.overdueDays) > 0;
const over = (h) => num(h && h.exceededBy) > 0;
const slip = (h) => !!(h && h.slipping);
const broke = (h) => !!(h && h.promisesBroken > 0);
const creditTitle = (h) => (over(h) ? '💳 Credit Limit Approval Needed' : late(h) ? '💳 Overdue Bills: Approval Needed'
  : slip(h) ? '💳 Late Payer: Approval Needed' : broke(h) ? '💳 Broken Promises: Approval Needed' : '💳 Credit Limit Approval Needed');
const creditWhy = (h) => [over(h) ? `${rm(h.exceededBy)} over the credit limit` : '',
  late(h) ? `${rm(h.overdueAmount)} overdue (${num(h.overdueDays)} days)` : '',
  slip(h) ? `paying later than usual (${num(h.recentLate)} days vs ${num(h.usualLate)})` : '',
  broke(h) ? `${num(h.promisesBroken)} broken payment promise${num(h.promisesBroken) === 1 ? '' : 's'}` : ''].filter(Boolean).join(', ');

function orderCreated(o, id) {
  const who = o.createdByName || o.repName || 'A rep';
  const ref = o.id || id || '';
  const base = {to: 'admins', data: {screen: 'orders', type: 'new_order', orderId: id, notifId: `order_new_${id}`}};
  if (pending(o.creditHold)) {
    return {...base, title: creditTitle(o.creditHold),
      body: `${who} placed ${ref} — ${creditWhy(o.creditHold)}`};
  }
  if (pending(o.discount)) {
    return {...base, title: '🏷️ Discount Approval Needed',
      body: `${who} placed ${ref} with a discount of ${rm(o.discount.amount)} — approval required`};
  }
  return {...base, title: '📦 New Order', body: `${who} placed ${ref}${o.outletName ? ' — ' + o.outletName : ''}`};
}

const STATUS_MSG = {
  Confirmed: ['✅ Order Confirmed', (r) => `Your order ${r} has been confirmed`],
  Cancelled: ['❌ Order Cancelled', (r) => `Your order ${r} was cancelled`],
  Delivered: ['📬 Order Delivered', (r) => `Your order ${r} has been delivered`],
  Failed: ['⚠️ Delivery Failed', (r) => `Delivery failed for order ${r}`],
};

// Messages for one order change (status, credit decision, discount decision).
function orderUpdated(before, after, id) {
  const out = [];
  const ref = after.id || id || '';
  const data = (k) => ({screen: 'orders', type: 'order_update', orderId: id, notifId: `order_${id}_${k}`});
  if (pending(before.creditHold) && after.creditHold && !pending(after.creditHold)) {
    const ok = after.creditHold.status === 'approved';
    out.push({to: 'rep', title: ok ? '✅ Credit Approved' : '❌ Order Rejected',
      body: ok ? `Your order ${ref} was approved (${creditWhy(after.creditHold)})`
        : `Your order ${ref} was rejected: ${late(after.creditHold) && !over(after.creditHold) ? 'bills overdue' : 'credit limit exceeded'}`,
      data: data('credit')});
  }
  // The server held the order after it was placed (prices or credit).
  if (!pending(before.priceHold) && pending(after.priceHold)) {
    const n = (after.priceHold.issues || []).length;
    out.push({to: 'admins', title: '⚠️ Order Prices Need Checking',
      body: `${after.createdByName || 'A rep'} placed ${ref} with ${n} price problem${n === 1 ? '' : 's'} — held until you fix or reject it`,
      data: {...data('price_hold'), notifId: `order_${id}_price_hold`}});
  }
  if (!pending(before.creditHold) && pending(after.creditHold)) {
    out.push({to: 'admins', title: creditTitle(after.creditHold),
      body: `${after.createdByName || 'A rep'} placed ${ref} — ${creditWhy(after.creditHold)}`,
      data: {...data('credit_hold'), notifId: `order_${id}_credit_hold`}});
  }
  if (pending(before.priceHold) && after.priceHold && !pending(after.priceHold)) {
    const ok = after.priceHold.status === 'fixed';
    out.push({to: 'rep', title: ok ? '🏷️ Order Prices Corrected' : '❌ Order Rejected',
      body: ok ? `Your order ${ref} was set to catalog prices (${rm(after.total)})` : `Your order ${ref} was rejected: prices did not match the catalog`,
      data: data('price')});
  }
  if (pending(before.discount) && after.discount && !pending(after.discount)) {
    const ok = after.discount.status === 'approved';
    out.push({to: 'rep', title: ok ? '✅ Discount Approved' : '❌ Discount Rejected',
      body: `Your discount request for order ${ref} was ${ok ? 'approved' : 'rejected'}`, data: data('discount')});
  }
  if (before.status !== after.status) {
    const m = STATUS_MSG[after.status];
    if (m) out.push({to: 'rep', title: m[0], body: m[1](ref), data: data(after.status)});
    // The salesman cancelled their own order: tell the admins.
    if (after.status === 'Cancelled' && after.cancelledBy && after.cancelledBy === after.createdBy) {
      out.push({to: 'admins', title: '❌ Order Cancelled',
        body: `${after.createdByName || 'A rep'} cancelled ${ref}${after.cancelReason ? ': ' + after.cancelReason : ''}`,
        data: {...data('cancelled_by_rep'), notifId: `order_${id}_rep_cancel`}});
    }
  }
  return out;
}

function outletCreated(d, id) {
  const who = d.createdByName || 'a rep';
  const data = {screen: 'outlets', type: 'outlet', outletId: id, notifId: `outlet_${id}`};
  if (d.paymentType === 'credit' && d.creditStatus === 'pending') {
    return {to: 'admins', title: '🏦 Credit Approval Needed', body: `${who} added outlet "${d.name || ''}" — credit terms pending approval`, data};
  }
  return {to: 'admins', title: '🏪 New Outlet', body: `${d.name || 'New outlet'} added by ${who}`, data};
}

// kind: 'in' when the record is created, 'out' when the check-out is added.
function attendance(d, id, kind) {
  const who = d.userName || d.name || 'A rep';
  const out = kind === 'out';
  const time = out ? d.checkOutTime : d.checkInTime;
  return {to: 'admins', title: out ? '🏁 Check-Out' : '🟢 Check-In',
    body: `${who} ${out ? 'checked out' : 'checked in'}${time ? ' at ' + time : ''}`,
    data: {screen: 'monitoring', type: 'attendance', notifId: `att_${id}_${kind}`}};
}
const checkedOut = (before, after) => !before.checkOutTime && !!after.checkOutTime;

function advanceRequested(d, id) {
  return {to: 'admins', title: '💵 Advance Request',
    body: `${d.staffName || 'A staff member'} asked for ${rm(d.amount)}${d.reason ? ' — ' + String(d.reason).slice(0, 80) : ''}`,
    data: {screen: 'dashboard', type: 'staff_advance', notifId: `adv_${id}`}};
}

// A rep asks to open another route or outlets for the day (js/orders.js).
const routeWhat = (q) => {
  const n = Array.isArray(q.outletIds) ? q.outletIds.length : 0;
  if (!n) return q.routeName || 'another route';
  if (n === 1 && q.outletNames && q.outletNames[0]) return q.outletNames[0];
  return `${n} outlets${q.routeName ? ' on ' + q.routeName : ''}`;
};
function routeRequested(q, id) {
  if (!q || q.status !== 'pending') return null;
  return {to: 'admins', title: '🙋 Route Request',
    body: `${q.repName || 'A rep'} asks to open ${routeWhat(q)} for ${q.date || 'today'}${q.reason ? ': ' + String(q.reason).slice(0, 120) : ''}`,
    data: {screen: 'routeAccess', type: 'route_request', notifId: `routereq_${id}`}};
}
function routeDecided(before, after, id) {
  if (!before || !after || before.status !== 'pending' || !['approved', 'rejected'].includes(after.status)) return null;
  const ok = after.status === 'approved';
  return {to: 'rep', title: ok ? '🔓 Route opened' : '❌ Route request declined',
    body: ok ? `${routeWhat(after)} is open for you on ${after.date}. You can take orders there.`
      : `${routeWhat(after)}: ${after.decidedByName || 'the admin'} declined${after.note ? ' (' + String(after.note).slice(0, 120) + ')' : ''}.`,
    data: {screen: 'routeAccess', type: 'route_request', notifId: `routereq_${id}`}};
}

module.exports = {orderCreated, orderUpdated, outletCreated, attendance, checkedOut, advanceRequested, routeRequested, routeDecided};
