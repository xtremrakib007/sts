// ═══════════════ PAYMENT AUDIT: what goes in stsb_payment_audit ═══════════════
// The server writes one entry for each event (functions/index.js
// paymentAuditMerchant / paymentAuditCollection), with the event's id as the
// entry's id, so a retried event never writes twice. Nobody can change or
// delete an entry (firestore.rules). Shown in ERP → Settings → 💳 Collections.
// Tested by tests/merchant.test.js.
'use strict';
const M = require('./merchant');

const s = (v, n = 80) => String(v == null ? '' : v).slice(0, n);

/** A change to the merchant settings, or null when nothing that matters changed. */
function merchantEvent(before, after) {
  if (!after && !before) return null;
  const changes = M.changes(before, after);
  if (!changes.length && before && after) return null;
  return {
    kind: 'merchant',
    action: !before ? 'created' : !after ? 'removed' : 'changed',
    changes: changes.slice(0, 20),
    by: s(after && after.updatedBy), byName: s(after && after.updatedByName),
  };
}

/** A payment entered, or its ERP decision changed; null otherwise. */
function collectionEvent(before, after, id) {
  if (!after) return null;
  const st = s(after.status, 20), was = before ? s(before.status, 20) : '';
  const base = {
    kind: 'payment', paymentId: s(id, 60), amount: Number(after.amount) || 0, method: s(after.method, 30),
    outletId: s(after.outletId, 60), customer: s(after.customer), qr: after.awaitConfirm === true,
  };
  if (!before) return { ...base, action: 'entered', to: st, by: s(after.submittedBy || after.repId), byName: s(after.repName) };
  if (st !== was) {
    const by = st === 'accepted' ? after.acceptedBy : st === 'rejected' ? after.rejectedBy : st === 'void' ? after.voidedBy : after.updatedBy;
    return { ...base, action: st || 'changed', from: was, to: st, by: s(by), reason: s(after.rejectReason || after.voidReason, 200) };
  }
  if (after.appDeletedAt && !before.appDeletedAt) return { ...base, action: 'deleted_in_app', to: st, by: '' };
  if (after.appEditBlocked && JSON.stringify(after.appEditBlocked) !== JSON.stringify(before.appEditBlocked)) {
    return { ...base, action: 'app_edit_refused', to: st, by: s(after.appEditBlocked.by) };
  }
  return null;
}

module.exports = { merchantEvent, collectionEvent };
