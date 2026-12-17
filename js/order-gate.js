// ═══════════════ ORDER AT THE OUTLET (pure rules) ═══════════════
// Orders are taken while checked in at the outlet (js/outlet-visits.js).
// The owner chooses how strict this is (config/visitRules.orderCheckIn):
//   'remind'   (default) — the rep is asked to check in, but may carry on
//   'required' — check in first, or mark it a phone order with a reason
//   'off'      — no check
// Every order records how it was taken (orderChannel): 'visit' (checked in
// at that outlet), 'follow_up' (visited on one of the last few days,
// followUpOf: that day), 'phone' (with phoneReason) or 'no_checkin', shown in Rep
// Monitoring. Admins and the office are not asked.
// Tested in tests/order-gate.test.js.
(function (root) {
  'use strict';

  const MODES = {
    remind: 'Remind the rep (they can carry on)',
    required: 'Required (or a phone order with a reason)',
    off: 'Off',
  };
  const PHONE_REASONS = ['Outlet called / WhatsApp', 'Outlet was closed when I visited', 'Regular order by phone', 'Other'];

  function modeOf(cfg) {
    const m = cfg && cfg.orderCheckIn;
    return MODES[m] ? m : 'remind';
  }

  /**
   * What to do when a rep starts an order.
   * open: the open visit ({id, outletId, outletName}) or null.
   * visited: checked in at outletId earlier today (then checked out): no new check-in.
   * recent: the day the rep visited outletId lately (before today), else '': no new check-in either.
   * @return {{go: true, outletId?: string} | {ask: 'checkin'|'switch', outletId: string, from?: string, canSkip: boolean}}
   */
  function decide({ mode, exempt, open, outletId, visited, recent }) {
    if (exempt || mode === 'off') return { go: true };
    if (open && (!outletId || open.outletId === outletId)) return { go: true, outletId: open.outletId };
    if (outletId && (visited || recent)) return { go: true, outletId };
    const canSkip = mode !== 'required';
    if (open) return { ask: 'switch', outletId, from: open.outletName || '', canSkip };
    return { ask: 'checkin', outletId: outletId || '', canSkip };
  }

  /** A phone order needs a reason (and words for "Other"). */
  function phoneError(p) {
    if (!p || !PHONE_REASONS.includes(p.reason)) return 'Choose why it is a phone order';
    if (p.reason === 'Other' && !String(p.note || '').trim()) return 'Say why it is a phone order';
    if (String(p.note || '').length > 200) return 'The reason is too long';
    return '';
  }

  /**
   * How the order was taken, saved on the order.
   * phone: {reason, note} when the rep chose a phone order.
   */
  function channelFields({ open, outletId, phone, exempt, visited, recent }) {
    if ((open && open.outletId === outletId) || (outletId && visited)) return { orderChannel: 'visit' };
    if (outletId && recent && /^\d{4}-\d{2}-\d{2}$/.test(recent)) return { orderChannel: 'follow_up', followUpOf: recent };
    if (phone && !phoneError(phone)) {
      const note = String(phone.note || '').trim();
      return { orderChannel: 'phone', phoneReason: phone.reason + (note ? ': ' + note : '') };
    }
    if (exempt) return {};
    return { orderChannel: 'no_checkin' };
  }

  /** May the order be saved? (required mode: at the outlet or a phone order) */
  function saveError({ mode, exempt, fields }) {
    if (exempt || mode !== 'required') return '';
    return fields.orderChannel === 'no_checkin' ? 'Check in at the outlet first, or mark it a phone order' : '';
  }

  /** Small badge for reports. */
  function badge(o) {
    if (!o || !o.orderChannel || o.orderChannel === 'visit') return '';
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    if (o.orderChannel === 'follow_up') return ` <span class="bdg bdg-grn" style="font-size:9px" title="Follow-up of the visit on ${esc(o.followUpOf || '')}">🔁 Follow-up</span>`;
    return o.orderChannel === 'phone'
      ? ` <span class="bdg bdg-blu" style="font-size:9px" title="${esc(o.phoneReason || '')}">📞 Phone</span>`
      : ' <span class="bdg bdg-ylw" style="font-size:9px" title="Ordered without checking in at the outlet">No check-in</span>';
  }

  /** Orders by channel for one rep / period. */
  function summary(orders) {
    const s = { visit: 0, follow_up: 0, phone: 0, no_checkin: 0, other: 0 };
    for (const o of orders || []) s[o.orderChannel in s ? o.orderChannel : 'other']++;
    // A follow-up of a visit on the last few days counts as taken at the outlet.
    const known = s.visit + s.follow_up + s.phone + s.no_checkin;
    return { ...s, atOutletPct: known ? Math.round(((s.visit + s.follow_up) / known) * 100) : null };
  }

  const api = { MODES, PHONE_REASONS, modeOf, decide, phoneError, channelFields, saveError, badge, summary };
  root.OrderGate = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
