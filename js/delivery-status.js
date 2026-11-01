// ═══════════════ DELIVERY STATUS: shared logic ═══════════════
// Where a Sales App order is on its way to the outlet, for the salesman
// who took it (and admins): placed → approved → packing → with the driver
// → on the way → delivered (or partly delivered / failed / cancelled).
// The ERP copies its progress onto the app order (status, deliveryManName,
// deliveryDate, pickStatus, deliveredAt, failureReason, partial). Used by
// js/orders.js and tests/delivery-status.test.js.
(function (root) {
  const STEPS = ['Placed', 'Approved', 'Packing', 'With driver', 'On the way', 'Delivered'];

  const day = (v) => {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    const d = typeof v.toDate === 'function' ? v.toDate() : new Date(v);
    return isNaN(d) ? '' : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };

  /**
   * @param {object} o Sales App order
   * @param {string} today YYYY-MM-DD, to flag late deliveries
   * @return {{key:string,label:string,icon:string,cls:string,step:number,done:boolean,
   *   driver:string,date:string,deliveredOn:string,reason:string,late:boolean}}
   */
  function deliveryInfo(o, today) {
    o = o || {};
    const s = String(o.status || 'Pending');
    const driver = String(o.deliveryManName || '');
    const date = String(o.deliveryDate || '');
    const base = { driver, date, deliveredOn: '', reason: '', late: false, done: false };
    let r;
    if (s === 'Cancelled') r = { key: 'cancelled', label: 'Cancelled', icon: '✕', cls: 'bdg-red', step: -1, done: true };
    else if (s === 'Delivered') {
      const part = !!o.partial;
      r = { key: part ? 'partial' : 'delivered', label: part ? 'Partly delivered' : 'Delivered', icon: part ? '🟠' : '✅',
        cls: part ? 'bdg-ylw' : 'bdg-grn', step: 5, done: true, deliveredOn: day(o.deliveredAt) };
    } else if (s === 'Failed') r = { key: 'failed', label: 'Delivery failed', icon: '⚠️', cls: 'bdg-red', step: 4, reason: String(o.failureReason || '') };
    else if (s === 'In Transit') r = { key: 'in_transit', label: 'On the way', icon: '🚚', cls: 'bdg-acc', step: 4 };
    else if (s === 'Assigned') r = { key: 'assigned', label: o.pickStatus === 'packed' ? 'Packed, with driver' : 'With driver', icon: '🧑‍✈️', cls: 'bdg-blu', step: 3 };
    else if (s === 'Confirmed') {
      r = o.pickStatus === 'packed' ? { key: 'packed', label: 'Packed', icon: '📦', cls: 'bdg-blu', step: 2 }
        : o.pickStatus === 'picking' ? { key: 'picking', label: 'Being packed', icon: '🧺', cls: 'bdg-ylw', step: 2 }
        : { key: 'approved', label: 'Approved, waiting to pack', icon: '📋', cls: 'bdg-blu', step: 1 };
    } else r = { key: 'pending', label: o.erpHeld ? 'Waiting for approval' : 'Placed', icon: '⏳', cls: 'bdg-ylw', step: 0 };
    const out = { ...base, ...r };
    out.late = !out.done && !!date && !!today && date < today;
    return out;
  }

  const api = { STEPS, deliveryInfo };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  Object.assign(root, { DeliveryStatus: api });
})(typeof window !== 'undefined' ? window : globalThis);
