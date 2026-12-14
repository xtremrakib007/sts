// ═══════════════ RETURNS FROM THE FIELD (pure rules) ═══════════════
// A rep or the delivery driver records goods an outlet hands back (expired,
// damaged, wrong item) against a delivered order, with a photo. The Sales
// App writes field_returns/{id}; the server (functions/index.js fieldReturn)
// checks it and raises the ERP return (stsb_returns), which a different
// admin approves as before: resellable goods go back into stock, damaged
// goods are written off, and a credit note reduces what the outlet owes.
// The status comes back to field_returns for the rep to see.
//
// One file for the app (js/) and the server (functions/field-returns.js is
// an exact copy). Tested in tests/field-returns.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  const REASONS = ['Expired', 'Damaged', 'Near expiry', 'Wrong item', 'Not ordered', 'Quality problem', 'Other'];
  const CONDITIONS = ['resellable', 'damaged'];
  /** Requests still open: their quantities count against what is left. */
  const OPEN = ['submitted', 'pending_approval'];
  const MAX_PHOTO = 380000;
  const MAX_LINES = 100;

  /** A delivered order (app "Delivered", or a partial delivery). */
  function isDelivered(o) {
    if (!o) return false;
    const s = String(o.status || '').toLowerCase();
    return s === 'delivered' || o.deliveryStatus === 'delivered' || o.deliveryStatus === 'partially_delivered';
  }

  /** Who may raise a return on this order: its rep, its driver, or admins. */
  function canRaise(o, uid, role) {
    if (!o || !uid) return false;
    if (['admin', 'sub_admin', 'super_admin', 'owner'].includes(String(role || ''))) return true;
    return o.createdBy === uid || o.deliveryManId === uid;
  }

  /** Quantities per line still open to return. */
  function returnable(o, pending) {
    const items = (o && o.items) || [];
    const done = (o && o.returnedQty) || {};
    const open = {};
    (pending || []).filter((r) => OPEN.includes(r.status)).forEach((r) => {
      (r.lines || []).forEach((l) => { open[l.line] = num(open[l.line]) + num(l.qty); });
    });
    return items.map((it, i) => {
      const delivered = Array.isArray(o.deliveredItems) && o.deliveredItems[i] ? num(o.deliveredItems[i].qty) : num(it.qty);
      const left = Math.max(0, delivered - num(done[i]) - num(open[i]));
      return { line: i, name: it.name || it.productName || 'Item ' + (i + 1), free: !!it.free, delivered, left };
    });
  }

  /**
   * Checks a request before it is saved (app) and again on the server.
   * @return {{error:string}|{lines:object[]}}
   */
  function validate(req, o, pending) {
    if (!o) return { error: 'Order not found' };
    if (!isDelivered(o)) return { error: 'Only delivered orders can be returned' };
    const reason = String((req && req.reason) || '').trim();
    if (!reason) return { error: 'Choose a reason' };
    if (reason.length > 300) return { error: 'Keep the reason short' };
    const want = ((req && req.lines) || []).filter((l) => num(l.qty) > 0);
    if (!want.length) return { error: 'Enter a quantity for at least one item' };
    if (want.length > MAX_LINES) return { error: 'Too many lines' };
    const left = returnable(o, pending);
    const seen = new Set();
    const lines = [];
    for (const l of want) {
      const row = left[l.line];
      if (!row || !Number.isInteger(l.line)) return { error: `Line ${num(l.line) + 1} is not on the order` };
      if (seen.has(l.line)) return { error: `${row.name} is listed twice` };
      seen.add(l.line);
      if (num(l.qty) > row.left + 1e-9) return { error: `${row.name}: only ${row.left} can still be returned` };
      if (!CONDITIONS.includes(l.condition)) return { error: `${row.name}: choose resellable or damaged` };
      lines.push({ line: l.line, qty: num(l.qty), condition: l.condition, name: row.name });
    }
    if (req.photo != null && (typeof req.photo !== 'string' || req.photo.length > MAX_PHOTO)) return { error: 'The photo is too large' };
    return { lines };
  }

  /** What the rep sees for each status. */
  function statusLabel(r) {
    const s = r && r.status;
    if (s === 'submitted') return { text: 'Sent', cls: 'bdg-ylw', icon: '📤' };
    if (s === 'pending_approval') return { text: 'Waiting for approval', cls: 'bdg-ylw', icon: '⏳' };
    if (s === 'posted') return { text: 'Approved' + (r.creditNoteNo ? ' · ' + r.creditNoteNo : ''), cls: 'bdg-grn', icon: '✅' };
    if (s === 'rejected') return { text: 'Rejected', cls: 'bdg-red', icon: '✕' };
    if (s === 'failed') return { text: 'Not accepted', cls: 'bdg-red', icon: '⚠️' };
    return { text: String(s || ''), cls: 'bdg-gry', icon: '' };
  }

  /** The ERP return status mirrored back onto the field request. */
  function mirror(ret) {
    const out = { status: ret.status };
    if (ret.amount != null) out.amount = num(ret.amount);
    if (ret.creditNoteNo) out.creditNoteNo = ret.creditNoteNo;
    if (ret.error) out.error = String(ret.error);
    if (ret.decisionNote) out.decisionNote = String(ret.decisionNote);
    if (ret.approvedByName) out.decidedByName = String(ret.approvedByName);
    return out;
  }

  const api = { REASONS, CONDITIONS, OPEN, MAX_PHOTO, isDelivered, canRaise, returnable, validate, statusLabel, mirror };
  root.FieldReturns = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
