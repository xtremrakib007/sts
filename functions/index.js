// ═══════════════════════════════════════════════════════════════
// STFM — Firebase Cloud Functions (v1 compatible)
// ═══════════════════════════════════════════════════════════════
const functions = require('firebase-functions/v1');
const admin     = require('firebase-admin');
const { FieldValue, FieldPath } = require('firebase-admin/firestore');

// The company's country: time zone, money, phone numbers (countries.js).
const { LOC } = require('./countries');
admin.initializeApp();

// ─────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────
const db = () => admin.firestore();
const pushDev = require('./push-devices');

// Every device's token for these people (fcmTokens/{uid}.devices, js/push-devices.js).
async function _deviceTokens(uids) {
  const ids = [...new Set((uids || []).filter(Boolean))];
  const out = new Set();
  for (let i = 0; i < ids.length; i += 300) {
    const refs = ids.slice(i, i + 300).map((u) => db().doc(`fcmTokens/${u}`));
    const snaps = await db().getAll(...refs).catch(() => []);
    snaps.forEach((s) => { if (s.exists) pushDev.tokensOf(s.data()).forEach((t) => out.add(t)); });
  }
  return [...out];
}

async function _getAdminTokens(zoneId) {
  const tokens = new Set();
  const rootSnap = await db().collection('users')
    .where('role', 'in', ['admin', 'sub_admin', 'owner']).get();
  rootSnap.docs.forEach(d => { if (d.data().fcmToken) tokens.add(d.data().fcmToken); });
  const uids = rootSnap.docs.map(d => d.id);
  if (zoneId) {
    const zSnap = await db().collection(`zones/${zoneId}/users`)
      .where('role', 'in', ['admin', 'sub_admin', 'owner']).get();
    zSnap.docs.forEach(d => { if (d.data().fcmToken) tokens.add(d.data().fcmToken); });
    uids.push(...zSnap.docs.map(d => d.id));
  }
  (await _deviceTokens(uids)).forEach(t => tokens.add(t));
  return [...tokens];
}

async function _getTokenForUid(uid, zoneId) {
  const tokens = new Set();
  try {
    const t = await db().doc(`fcmTokens/${uid}`).get();
    if (t.exists) pushDev.tokensOf(t.data()).forEach(x => tokens.add(x));
    const u = await db().doc(`users/${uid}`).get();
    if (u.exists && u.data().fcmToken) tokens.add(u.data().fcmToken);
    if (zoneId) {
      const z = await db().doc(`zones/${zoneId}/users/${uid}`).get();
      if (z.exists && z.data().fcmToken) tokens.add(z.data().fcmToken);
    }
  } catch(e) {}
  return [...tokens];
}

// data says what a tap opens: screen (page) plus the record (orderId,
// outletId, collectionId…), read by openNotifTarget() in js/fcm.js.
// notifId is also the Android tag, so the root and zone copies of the same
// event (both trigger) show as one notification, not two.
async function _sendPush(tokens, title, body, data = {}, opts = {}) {
  if (!tokens || !tokens.length) return;
  const unique = [...new Set(tokens.filter(Boolean))];
  if (!unique.length) return;
  const payload = Object.fromEntries(
    Object.entries({ screen: 'dashboard', type: 'general', notifId: Date.now().toString(), ...data })
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, String(v)])
  );
  const msg = {
    notification: { title: title || 'STSB', body: body || '' },
    android: { priority: 'high', notification: { sound: 'default', channelId: 'fcm_default_channel', color: '#22c55e', tag: payload.notifId.slice(0, 120) } },
    apns:    { payload: { aps: { sound: 'default', badge: 1, 'thread-id': payload.notifId.slice(0, 64) } } },
    // Browsers (web app, ERP portal, iPhone Home Screen app): same tag = one notification.
    webpush: { notification: { icon: '/icon-192.png', tag: payload.notifId.slice(0, 120),
      // Buttons on the notification (browsers that show them), e.g. one-tap approvals.
      ...(Array.isArray(opts.actions) && opts.actions.length ? { actions: opts.actions, requireInteraction: true } : {}) } },
    data: payload,
  };
  try {
    // At most 500 tokens per send (everyone's phones and browsers add up).
    const bad = [];
    const res = { successCount: 0, failureCount: 0 };
    for (let i = 0; i < unique.length; i += 500) {
      const part = unique.slice(i, i + 500);
      const r = await admin.messaging().sendEachForMulticast({ ...msg, tokens: part });
      res.successCount += r.successCount; res.failureCount += r.failureCount;
      r.responses.forEach((x, j) => {
        if (!x.success && (
          x.error?.code === 'messaging/invalid-registration-token' ||
          x.error?.code === 'messaging/registration-token-not-registered'
        )) bad.push(part[j]);
      });
    }
    if (bad.length) {
      // Drop only the dead device; the person's other devices keep theirs.
      const badSet = new Set(bad);
      const snap = await db().collection('fcmTokens').get();
      const batch = db().batch();
      let n = 0;
      snap.docs.forEach(d => {
        const fix = pushDev.withoutBad(d.data(), badSet);
        if (fix === 'delete') { batch.delete(d.ref); n++; }
        else if (fix) { batch.update(d.ref, { devices: fix.devices, token: fix.token }); n++; }
      });
      if (n) await batch.commit();
    }
    console.log(`[FCM] sent=${res.successCount} failed=${res.failureCount}`);
  } catch(e) { console.error('[FCM] error:', e.message); }
}

// ─────────────────────────────────────────────────────────────
// WhatsApp order updates: queue a message in waOutbox for wa-sender.
// The doc id is order + event and create() fails if it exists, so the
// root and zone copies of the same change queue one message only.
// ─────────────────────────────────────────────────────────────
const wa = require('./whatsapp');
// WhatsApp automation is a product of its own (SaaS, js/plan.js 'whatsapp').
// No config/subscription (Sairah) → on. Read at most every 5 minutes.
const _waPlan = require('./plan');
let _waOnCache = { at: 0, on: true };
async function _waOn() {
  if (Date.now() - _waOnCache.at < 300000) return _waOnCache.on;
  let on = true;
  try { const s = await db().doc('config/subscription').get(); on = _waPlan.has(_waPlan.of(s.exists ? s.data() : null), 'whatsapp'); } catch (e) { on = true; }
  _waOnCache = { at: Date.now(), on };
  return on;
}
// What the server decided for the last orders (ERP → Settings → WhatsApp),
// so a missing message shows why: switched off, no mobile number, …
async function _waTrace(orderId, order, event, result, phone) {
  try {
    const ref = db().doc('waStatus/server');
    const s = await ref.get();
    const last = ((s.exists && s.data().last) || []).filter((x) => !(x.orderId === String(orderId) && x.event === event));
    last.unshift({ at: new Date().toISOString(), orderId: String(orderId), orderNo: order.id || '', outletId: order.outletId || '', event, result, phone: phone || '' });
    await ref.set({ at: new Date().toISOString(), last: last.slice(0, 15) });
  } catch (e) { console.warn('[whatsapp] trace', e.message); }
}
async function _queueWhatsApp(orderId, before, after, zoneId) {
  let event = null;
  try {
    event = wa.eventFor(before, after);
    if (!event) return;
    const cfgSnap = await db().doc(`${erp.erpCol('config')}/whatsapp`).get();
    const cfg = cfgSnap.exists ? cfgSnap.data() : {};
    if (!cfg.enabled) { await _waTrace(orderId, after, event, 'off'); return; }
    let outlet = null;
    const refs = [];
    if (after.outletId) {
      const zid = zoneId || after.zoneId;
      const [r, z] = await Promise.all([
        db().doc(`outlets/${after.outletId}`).get(),
        zid ? db().doc(`zones/${zid}/outlets/${after.outletId}`).get() : null,
      ]);
      [r, z].forEach((s) => { if (s && s.exists) { refs.push(s.ref); if (!outlet) outlet = s.data(); } });
    }
    // The message links to the customer's portal: make its link the first
    // time (same 32-hex token the app makes), on every copy of the outlet.
    if (outlet && !portal.isValidToken(outlet.portalToken)) {
      const token = require('crypto').randomBytes(16).toString('hex');
      const stamp = { portalToken: token, portalCreatedAt: new Date().toISOString(), portalCreatedBy: 'whatsapp' };
      await Promise.all(refs.map((ref) => ref.update(stamp).catch((e) => console.warn('[whatsapp] portal token', e.message))));
      outlet = { ...outlet, portalToken: token };
    }
    const [co, erpCo] = await Promise.all([
      db().doc('config/company').get().catch(() => null),
      db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null),
    ]);
    const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || (co && co.exists && co.data().name) || 'ST Fresh Mart';
    const plan = wa.outboxPlan({ cfg, event, orderId, order: after, outlet, company });
    if (!plan.doc) { await _waTrace(orderId, after, event, plan.reason, plan.phone); return; }
    if (!(await _waOn())) { await _waTrace(orderId, after, event, 'not_in_plan', plan.doc.to); return; }
    // A new quote for an urgent delivery is a new message (one per amount).
    if (event === 'urgentQuote') await db().doc(`waOutbox/${wa.outboxId(orderId, event)}_${Math.round(Number(after.urgentCharge) * 100)}`).create(plan.doc);
    else await db().doc(`waOutbox/${wa.outboxId(orderId, event)}`).create(plan.doc);
    await _waTrace(orderId, after, event, 'queued', plan.doc.to);
  } catch (e) {
    if (e.code === 6 || /already exists/i.test(e.message || '')) return; // the other copy queued it
    console.error('[whatsapp] queue', orderId, e.message);
    if (event) await _waTrace(orderId, after, event, 'error: ' + String(e.message || e).slice(0, 200));
  }
}

// ─────────────────────────────────────────────────────────────
// 1. PUSH QUEUE
// ─────────────────────────────────────────────────────────────
exports.onPushQueueCreated = functions.firestore
  .document('pushQueue/{docId}')
  .onCreate(async (snap) => {
    const d = snap.data();
    if (!d.tokens?.length) { await snap.ref.update({ status: 'skipped', processedAt: new Date() }); return; }
    await _sendPush(d.tokens, d.title, d.body, d.data || {});
    await snap.ref.update({ status: 'sent', processedAt: new Date() });
  });

// ─────────────────────────────────────────────────────────────
// 2. ORDERS CREATED
// ─────────────────────────────────────────────────────────────
const nm = require('./notify-messages');

// Sends one message from notify-messages.js to its recipients.
async function _deliver(msg, zoneId, repUid) {
  if (!msg) return;
  const tokens = msg.to === 'rep' ? (repUid ? await _getTokenForUid(repUid, zoneId) : []) : await _getAdminTokens(zoneId);
  await _sendPush(tokens, msg.title, msg.body, msg.data);
}

// New website order: WhatsApp the staff numbers in ERP → Settings → WhatsApp.
// One message per order and number (create() fails on the second copy).
async function _queueStaffAlerts(orderId, order) {
  if (!order || order.source !== 'shop') return;
  try {
    const cfgSnap = await db().doc(`${erp.erpCol('config')}/whatsapp`).get();
    const plan = wa.staffAlertPlan({ cfg: cfgSnap.exists ? cfgSnap.data() : {}, orderId, order });
    if (!plan.length) return; // alerts off or no valid number
    if (!(await _waOn())) return; // WhatsApp not in the plan
    const results = await Promise.all(plan.map(({ id, doc }) => db().doc(`waOutbox/${id}`).create(doc).then(() => 'queued', (e) => {
      if (e.code === 6 || /already exists/i.test(e.message || '')) return 'duplicate'; // the other copy queued it
      throw e;
    })));
    if (results.includes('queued')) await _waTrace(orderId, order, wa.STAFF_EVENT, 'queued', plan.map((p) => p.doc.to).join(', '));
  } catch (e) {
    console.error('[whatsapp] staff alert', orderId, e.message);
    await _waTrace(orderId, order, wa.STAFF_EVENT, 'error: ' + String(e.message || e).slice(0, 200));
  }
}

async function _onOrderCreated(snap, zoneId) {
  const d = snap.data();
  await _queueStaffAlerts(snap.id, d);
  await _queueWhatsApp(snap.id, null, d, zoneId);
  await _deliver(nm.orderCreated(d, snap.id), zoneId);
}
async function _onOrderUpdated(change, zoneId) {
  const before = change.before.data();
  const after = change.after.data();
  const disc = ph.appDiscountDecision(before, after);
  // Root and zone copies both fire: one record per decision (same doc id).
  if (disc) await _logDiscount(`app_${change.after.id}_${String(disc.decidedAt || '').replace(/[^0-9]/g, '')}`, { ...disc, orderDocId: change.after.id, zoneId: zoneId || null });
  if (before.status !== after.status) await _queueWhatsApp(change.after.id, before, after, zoneId);
  const rep = after.createdBy || after.repUid;
  for (const m of nm.orderUpdated(before, after, change.after.id)) await _deliver(m, zoneId, rep);
}

exports.onOrderCreatedRoot = functions.firestore
  .document('orders/{orderId}')
  .onCreate((snap) => _onOrderCreated(snap, snap.data().zoneId));

exports.onOrderCreatedZone = functions.firestore
  .document('zones/{zoneId}/orders/{orderId}')
  .onCreate((snap, ctx) => _onOrderCreated(snap, ctx.params.zoneId));

// ─────────────────────────────────────────────────────────────
// 3. ORDERS UPDATED — status changes and credit / discount decisions
// ─────────────────────────────────────────────────────────────
exports.onOrderUpdatedRoot = functions.firestore
  .document('orders/{orderId}')
  .onUpdate((change) => _onOrderUpdated(change, change.after.data().zoneId));

exports.onOrderUpdatedZone = functions.firestore
  .document('zones/{zoneId}/orders/{orderId}')
  .onUpdate((change, ctx) => _onOrderUpdated(change, ctx.params.zoneId));

// ─────────────────────────────────────────────────────────────
// 4. COLLECTIONS
// ─────────────────────────────────────────────────────────────
// Payment receipt to the customer on WhatsApp (js/receipts.js). Root and
// zone copies both fire: the outbox id is the payment's, so it goes once.
const RCPT = require('./receipts');
async function _companyForMessages() {
  const [co, erpCo] = await Promise.all([
    db().doc('config/company').get().catch(() => null),
    db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null),
  ]);
  const a = co && co.exists ? co.data() : {}, b = erpCo && erpCo.exists ? erpCo.data() : {};
  return { ...a, ...b, name: b.branchName || b.name || a.name || '' };
}
async function _queueReceipt(docId, c, zoneId) {
  try {
    if (!c || !c.outletId || !(Number(c.amount) > 0)) return;
    const cfgSnap = await db().doc(`${erp.erpCol('config')}/whatsapp`).get();
    const cfg = cfgSnap.exists ? cfgSnap.data() : {};
    if (!RCPT.receiptsOn(cfg)) return;
    const zid = zoneId || c.zoneId || null;
    const [r, z] = await Promise.all([
      db().doc(`outlets/${c.outletId}`).get(),
      zid ? db().doc(`zones/${zid}/outlets/${c.outletId}`).get().catch(() => null) : null,
    ]);
    const outlet = (r.exists && r.data()) || (z && z.exists && z.data()) || null;
    const base = { ...wa.DEFAULT_CONFIG, ...cfg }.portalBase;
    const link = outlet && portal.isValidToken(outlet.portalToken) && /^[A-Za-z0-9_-]{1,128}$/.test(docId) ? `${base}${outlet.portalToken}&rcpt=${encodeURIComponent(docId)}` : '';
    const plan = RCPT.receiptOutbox({ cfg, collection: c, outlet, company: await _companyForMessages(), link, phoneOf: wa.normPhone });
    if (!plan.doc) return;
    if (!(await _waOn())) return; // WhatsApp not in the plan
    await db().doc(`waOutbox/rcpt_${String(c.id || docId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 120)}`).create(plan.doc);
  } catch (e) {
    if (e.code === 6 || /already exists/i.test(e.message || '')) return; // the other copy queued it
    console.error('[receipt]', docId, e.message);
  }
}

exports.onCollectionCreatedRoot = functions.firestore
  .document('collections/{docId}')
  .onCreate(async (snap) => {
    const d = snap.data();
    await _queueReceipt(snap.id, d, null);
    const tokens = await _getAdminTokens(d.zoneId);
    await _sendPush(tokens, '💰 Payment Collected', `${d.repName || 'A rep'} collected ${d.amount ? LOC.money(d.amount, { group: false }) : '?'} from ${d.outletName || 'an outlet'}`, { screen: 'collection', type: 'collection', collectionId: snap.id, notifId: `coll_${snap.id}` });
  });

exports.onCollectionCreatedZone = functions.firestore
  .document('zones/{zoneId}/collections/{docId}')
  .onCreate(async (snap, ctx) => {
    const d = snap.data();
    await _queueReceipt(snap.id, d, ctx.params.zoneId);
    const tokens = await _getAdminTokens(ctx.params.zoneId);
    await _sendPush(tokens, '💰 Payment Collected', `${d.repName || 'A rep'} collected ${d.amount ? LOC.money(d.amount, { group: false }) : '?'} from ${d.outletName || 'an outlet'}`, { screen: 'collection', type: 'collection', collectionId: snap.id, notifId: `coll_${snap.id}` });
  });

// ─────────────────────────────────────────────────────────────
// 5. ATTENDANCE
// ─────────────────────────────────────────────────────────────
exports.onAttendanceCreatedRoot = functions.firestore
  .document('attendance/{docId}')
  .onCreate((snap) => _deliver(nm.attendance(snap.data(), snap.id, 'in'), snap.data().zoneId));

exports.onAttendanceCreatedZone = functions.firestore
  .document('zones/{zoneId}/attendance/{docId}')
  .onCreate((snap, ctx) => _deliver(nm.attendance(snap.data(), snap.id, 'in'), ctx.params.zoneId));

// Check-out is saved as an update to the day's record.
exports.onAttendanceUpdatedRoot = functions.firestore
  .document('attendance/{docId}')
  .onUpdate((change) => nm.checkedOut(change.before.data(), change.after.data())
    ? _deliver(nm.attendance(change.after.data(), change.after.id, 'out'), change.after.data().zoneId) : null);

exports.onAttendanceUpdatedZone = functions.firestore
  .document('zones/{zoneId}/attendance/{docId}')
  .onUpdate((change, ctx) => nm.checkedOut(change.before.data(), change.after.data())
    ? _deliver(nm.attendance(change.after.data(), change.after.id, 'out'), ctx.params.zoneId) : null);

// ─────────────────────────────────────────────────────────────
// 5b. STAFF ADVANCE REQUESTS
// ─────────────────────────────────────────────────────────────
exports.onAdvanceRequested = functions.firestore
  .document(`${require('./erp-sync').erpCol('staff_advances')}/{advId}`)
  .onCreate((snap) => snap.data().status === 'pending'
    ? _deliver(nm.advanceRequested(snap.data(), snap.id), snap.data().zoneId || null) : null);

// ─────────────────────────────────────────────────────────────
// 6. BROADCASTS
// ─────────────────────────────────────────────────────────────
exports.onBroadcastRoot = functions.firestore
  .document('broadcasts/{docId}')
  .onCreate(async (snap) => {
    const d = snap.data();
    const uSnap = await db().collection('users').get();
    const tokens = [...uSnap.docs.map(u => u.data().fcmToken).filter(Boolean), ...await _deviceTokens(uSnap.docs.map(u => u.id))];
    await _sendPush(tokens, `📢 ${d.title || 'Broadcast'}`, d.message || d.body || '', { screen: 'dashboard', type: 'broadcast', notifId: `bc_${snap.id}` });
  });

exports.onBroadcastZone = functions.firestore
  .document('zones/{zoneId}/broadcasts/{docId}')
  .onCreate(async (snap, ctx) => {
    const d = snap.data();
    const uSnap = await db().collection(`zones/${ctx.params.zoneId}/users`).get();
    const tokens = [...uSnap.docs.map(u => u.data().fcmToken).filter(Boolean), ...await _deviceTokens(uSnap.docs.map(u => u.id))];
    await _sendPush(tokens, `📢 ${d.title || 'Broadcast'}`, d.message || d.body || '', { screen: 'dashboard', type: 'broadcast', notifId: `bc_${snap.id}` });
  });

// ─────────────────────────────────────────────────────────────
// 7. OUTLETS
// ─────────────────────────────────────────────────────────────
exports.onOutletCreatedRoot = functions.firestore
  .document('outlets/{docId}')
  .onCreate((snap) => _deliver(nm.outletCreated(snap.data(), snap.id), snap.data().zoneId));

exports.onOutletCreatedZone = functions.firestore
  .document('zones/{zoneId}/outlets/{docId}')
  .onCreate((snap, ctx) => _deliver(nm.outletCreated(snap.data(), snap.id), ctx.params.zoneId));

// ─────────────────────────────────────────────────────────────
// 8. NP VISITS
// ─────────────────────────────────────────────────────────────
exports.onVisitCreatedRoot = functions.firestore
  .document('npVisits/{docId}')
  .onCreate(async (snap) => {
    const d = snap.data();
    const tokens = await _getAdminTokens(d.zoneId);
    await _sendPush(tokens, '📍 New Visit', `${d.repName || 'A rep'} visited ${d.outletName || 'an outlet'}`, { screen: 'monitoring', type: 'visit', outletId: d.outletId || '', notifId: `visit_${snap.id}` });
  });

exports.onVisitCreatedZone = functions.firestore
  .document('zones/{zoneId}/npVisits/{docId}')
  .onCreate(async (snap, ctx) => {
    const d = snap.data();
    const tokens = await _getAdminTokens(ctx.params.zoneId);
    await _sendPush(tokens, '📍 New Visit', `${d.repName || 'A rep'} visited ${d.outletName || 'an outlet'}`, { screen: 'monitoring', type: 'visit', outletId: d.outletId || '', notifId: `visit_${snap.id}` });
  });

// ─────────────────────────────────────────────────────────────
// 9. DEVICE APPROVAL
// ─────────────────────────────────────────────────────────────
exports.onDeviceApprovalRequest = functions.firestore
  .document('deviceApprovals/{uid}/devices/{deviceId}')
  .onCreate(async (snap) => {
    const d = snap.data();
    if (d.status !== 'pending') return;
    const tokens = await _getAdminTokens(d.zoneId);
    await _sendPush(tokens, '📱 Device Approval Request', `${d.name || 'A user'} is requesting device approval`, { screen: 'users', type: 'device_request' });
  });

exports.onDeviceApprovalDecision = functions.firestore
  .document('deviceApprovals/{uid}/devices/{deviceId}')
  .onUpdate(async (change, ctx) => {
    const before = change.before.data();
    const after  = change.after.data();
    if (before.status === after.status || after.status === 'pending') return;
    const tokens = await _getTokenForUid(ctx.params.uid, after.zoneId);
    const approved = after.status === 'approved';
    await _sendPush(tokens,
      approved ? '✅ Device Approved' : '❌ Device Rejected',
      approved ? 'Your device has been approved. You can now log in.' : 'Your device was rejected. Contact your admin.',
      { screen: 'dashboard', type: 'device_decision' });
  });

// ─────────────────────────────────────────────────────────────
// 10. ADMIN NOTIFICATIONS
// ─────────────────────────────────────────────────────────────
exports.onAdminNotificationCreated = functions.firestore
  .document('admin_notifications/{docId}')
  .onCreate(async (snap) => {
    const d = snap.data();
    let tokens = [];

    try {
      if (d.target === 'specific' && d.specificUserId) {
        tokens = await _getTokenForUid(d.specificUserId, d.zone);
      } else if (d.target === 'all') {
        const uSnap = await db().collection('users').get();
        tokens = [...uSnap.docs.map(u => u.data().fcmToken).filter(Boolean), ...await _deviceTokens(uSnap.docs.map(u => u.id))];
      } else if (d.target) {
        // target is a role (admin, sales_rep, delivery_man)
        const q = db().collection('users').where('role', '==', d.target);
        const s = await (d.zone ? q.where('zoneId', '==', d.zone) : q).get();
        tokens = [...s.docs.map(u => u.data().fcmToken).filter(Boolean), ...await _deviceTokens(s.docs.map(u => u.id))];
      } else {
        tokens = await _getAdminTokens(d.zone);
      }

      const uniqueTokens = [...new Set(tokens.filter(Boolean))];
      await _sendPush(uniqueTokens, d.title || 'Notification', d.message || '', {
        screen: d.screen || 'dashboard',
        type: 'admin_notif'
      });

      await snap.ref.update({
        status: 'sent',
        tokenCount: uniqueTokens.length,
        processedAt: FieldValue.serverTimestamp()
      });
    } catch (e) {
      console.error('[AdminNotif] Error:', e.message);
      await snap.ref.update({
        status: 'error',
        error: e.message,
        processedAt: FieldValue.serverTimestamp()
      });
    }
  });

// ─────────────────────────────────────────────────────────────
// 11. REAL-TIME ERP BRIDGE (orders · manual invoices · deliveries · collections)
//
// Every Sales App write — create, edit, approval, delivery status,
// cancel, delete — is mirrored into the ERP's stsb_* collections from
// the server. The Admin SDK is not bound by client rules, so a write a
// rep, zone admin or delivery man makes always reaches the ERP; the
// client no longer writes ERP order records directly.
// ─────────────────────────────────────────────────────────────
const erp = require('./erp-sync');

async function _loadOutlet(outletId, zoneId) {
  if (!outletId) return {};
  try {
    const root = await db().doc(`outlets/${outletId}`).get();
    if (root.exists) return root.data();
    if (zoneId) {
      const z = await db().doc(`zones/${zoneId}/outlets/${outletId}`).get();
      if (z.exists) return z.data();
    }
  } catch (e) { console.warn('[ERP] outlet lookup failed:', e.message); }
  return {};
}

function _eventTime(change, ctx) {
  const t = change.after.exists ? change.after.updateTime : null;
  return t ? t.toDate().toISOString() : new Date(ctx.timestamp).toISOString();
}

// ── Stock and credit controls ────────────────────────────────
const ctl = require('./order-controls');
const OA = require('./outlet-account'); // bills past the credit term (identical to js/outlet-account.js)
const sl = require('./stock-ledger');
const rt = require('./returns');
const FR = require('./field-returns');
const VAN = require('./van-stock');
const _num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

let _invIndex = null;
let _invIndexAt = 0;
async function _inventoryIndex() {
  if (_invIndex && Date.now() - _invIndexAt < 60000) return _invIndex;
  const snap = await db().collection(erp.erpCol('inventory')).get();
  _invIndex = ctl.inventoryIndex(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  _invIndexAt = Date.now();
  return _invIndex;
}

// Root copy and zone copy of an app order share the same doc id.
async function _updateAppOrder(docId, zoneId, data, patch) {
  const z = zoneId || data._zoneId || data.zoneId || null;
  const refs = [db().doc(`orders/${docId}`)];
  if (z) refs.push(db().doc(`zones/${z}/orders/${docId}`));
  await Promise.all(refs.map(r => r.update(patch).catch((e) => {
    if (e.code !== 5) throw e; // NOT_FOUND: owner orders have no zone copy
  })));
}

// Brings stsb_inventory in line with what the order should hold now.
// A per-order ledger (stsb_stock_moves) records what was already applied,
// so retries, the root+zone double trigger and item edits only ever move
// the difference.
// Warehouses (stsb_warehouses): an order takes stock from the warehouse set
// on it (warehouseId), else the warehouse serving its zone, else main.
let _whCache = null, _whCacheAt = 0;
async function _warehouses() {
  if (_whCache && Date.now() - _whCacheAt < 60000) return _whCache;
  const snap = await db().collection(erp.erpCol('warehouses')).get();
  _whCache = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  _whCacheAt = Date.now();
  return _whCache;
}
async function _orderWarehouse(order, zoneId) {
  if (order && order.warehouseId) return sl.whOf(order.warehouseId);
  // Pre-orders delivered by someone with a van come off that van.
  if (order && order.deliveryManId) {
    const van = VAN.vanFor(await _warehouses().catch(() => []), order.deliveryManId);
    if (van) return van.id;
  }
  const z = zoneId || (order && (order.zoneId || order._zoneId)) || '';
  if (!z) return sl.MAIN_WH;
  const w = (await _warehouses().catch(() => [])).find((x) => x.active !== false && Array.isArray(x.zoneIds) && x.zoneIds.includes(z));
  return w ? w.id : sl.MAIN_WH;
}

async function _reconcileStock(status, items, ordId, eventTime, nowIso, warehouseId = sl.MAIN_WH) {
  const { lines, unmatched } = ctl.orderStockLines(items, await _inventoryIndex());
  const ledgerRef = db().doc(`${erp.erpCol('stock_moves')}/${ordId}`);
  const erpOrderRef = db().doc(`${erp.erpCol('orders')}/${ordId}`);
  return db().runTransaction(async (tx) => {
    const led = await tx.get(ledgerRef);
    const cur = led.exists ? led.data() : {};
    if (erp.isStaleEvent(led.exists ? cur : null, eventTime)) return null;
    const desired = ctl.desiredStock(status, lines, cur);
    // Stock already taken stays with the warehouse it came from.
    const wh = Object.keys(cur.deducted || {}).length && cur.warehouseId ? cur.warehouseId : sl.whOf(warehouseId);
    const deltas = ctl.stockDeltas(cur, desired);
    const invRefs = Object.keys(deltas).map(id => db().doc(`${erp.erpCol('inventory')}/${id}`));
    const invSnaps = invRefs.length ? await tx.getAll(...invRefs) : [];
    const erpOrder = await tx.get(erpOrderRef);

    invSnaps.forEach((snap) => {
      if (!snap.exists) return;
      const v = snap.data();
      const d = deltas[snap.id];
      const held = desired.reserved[snap.id];
      const patch = {
        reservedQty: Math.max(0, _num(v.reservedQty) + d.reserved),
        qty: _num(v.qty) + d.qty,
        [`reservations.${ordId}`]: held ? held : FieldValue.delete(),
        updatedAt: nowIso,
      };
      if (d.qty) {
        const byWh = sl.warehousePatch(v, wh, d.qty);
        if (byWh) patch.byWarehouse = byWh;
        // Deliveries leave the warehouse, so they are recorded even if the
        // book stock was already short (that shows up as negative stock).
        const cost = _num(v.avgCost) || _num(v.costPrice);
        patch.lastMovementAt = nowIso;
        tx.set(db().doc(`${erp.erpCol('stock_ledger')}/${ordId}_${snap.id}_${Date.parse(eventTime)}`), {
          invId: snap.id, sku: v.sku || '', name: v.name || '',
          type: 'sale', label: sl.MOVEMENT_TYPES.sale.label, warehouseId: wh,
          qty: d.qty, qtyBefore: _num(v.qty), qtyAfter: _num(v.qty) + d.qty,
          unitCost: cost, value: Math.round(d.qty * cost * 100) / 100, avgCostAfter: cost,
          ref: ordId, reason: '', requestedBy: 'system', at: nowIso,
        });
      }
      tx.update(snap.ref, patch);
    });
    const deducted = Object.keys(desired.deducted).length > 0;
    tx.set(ledgerRef, {
      orderId: ordId, status: status || 'Deleted',
      reserved: desired.reserved, deducted: desired.deducted, unmatched, warehouseId: wh,
      updatedAt: nowIso, _srcEventTime: eventTime,
    });
    if (erpOrder.exists) tx.update(erpOrderRef, { stockDeducted: deducted });
    if (Object.keys(deltas).length) console.log(`[stock] ${ordId} ${status || 'Deleted'}`, JSON.stringify(deltas));
    return { deducted, unmatched };
  });
}

const SS = require('./supply-stop');
const ONB = require('./onboarding');
const ETA = require('./delivery-eta');

// Credit outlets: hold a salesman's order that would take the outlet past
// its credit limit, or that comes while the outlet has bills past its
// credit term, until an admin approves it. Orders placed by admins are
// their own approval.
async function _creditHold(order, zid) {
  const outlet = await _loadOutlet(order.outletId, zid);
  if (outlet.paymentType !== 'credit') return null;
  // Paid before delivery on the online shop (online or account credit): nothing owed.
  if (order.prepaid === true) return null;
  const { slipping, broken } = await _payFlags(order.outletId);
  if (!(_num(outlet.creditLimit) > 0) && OA.termDays(outlet) == null && !slipping && !broken && outlet.creditStatus !== 'pending') return null;
  const creator = order.createdBy ? await db().doc(`users/${order.createdBy}`).get() : null;
  const role = creator && creator.exists ? creator.data().role : '';
  if (role === 'admin' || role === 'sub_admin') return null;
  // Credit applied for but not decided yet (functions/onboarding.js).
  const notYet = ONB.pendingHold(outlet, order.total);
  if (notYet) return notYet;
  const { outstanding, overdue } = await _owing(order.outletId, outlet, order.id);
  return ctl.creditCheck({ outlet, outstanding, orderTotal: order.total, overdue, slipping, broken });
}

// Late-payer and broken-promise records with "hold credit orders" on.
async function _payFlags(outletId) {
  if (!outletId) return { slipping: null, broken: null };
  const [habit, ph] = await Promise.all([
    db().doc(`${erp.erpCol('pay_habits')}/${outletId}`).get().catch(() => null),
    db().doc(`${erp.erpCol('promise_holds')}/${outletId}`).get().catch(() => null),
  ]);
  return {
    // Paying later than usual, with "hold credit orders" on (late payer alert).
    slipping: habit && habit.exists && habit.data().hold === true ? habit.data() : null,
    // Too many broken payment promises, with "hold credit orders" on (promise to pay).
    broken: ph && ph.exists && ph.data().hold === true ? ph.data() : null,
  };
}

// What the outlet owes, and its bills past the credit term.
async function _owing(outletId, outlet, excludeOrderId) {
  const [ords, cols, cns] = await Promise.all([
    db().collection('orders').where('outletId', '==', outletId).get(),
    db().collection('collections').where('outletId', '==', outletId).get(),
    db().collection(erp.erpCol('credit_notes')).where('outletId', '==', outletId).get(),
  ]);
  const p = {
    orders: ords.docs.map(d => d.data()),
    collections: cols.docs.map(d => d.data()),
    creditNotes: cns.docs.map(d => d.data()),
    outlet, excludeOrderId,
  };
  return { outstanding: ctl.outletOutstanding(p), overdue: OA.overdue({ ...p, today: LOC.dayStr(new Date()) }) };
}

// Prices: a salesman's new order must use the catalog prices (zone
// override first). Orders placed by admins are trusted, as for credit.
const pc = require('./price-check');
async function _priceCheck(order, zid, trustAdmins = true) {
  if (trustAdmins) {
    const creator = order.createdBy ? await db().doc(`users/${order.createdBy}`).get() : null;
    const role = creator && creator.exists ? creator.data().role : '';
    if (role === 'admin' || role === 'sub_admin' || role === 'super_admin') return null;
  }
  const ids = [...new Set((order.items || []).map((it) => it.pid || it.productId).filter(Boolean))];
  const products = {};
  const overrides = {};
  await Promise.all(ids.map(async (id) => {
    const [p, o] = await Promise.all([
      db().doc(`products/${id}`).get(),
      zid ? db().doc(`zones/${zid}/productOverrides/${id}`).get() : null,
    ]);
    if (p.exists) products[id] = p.data();
    if (o && o.exists) overrides[id] = o.data();
  }));
  // The outlet's price lists: their lower prices are allowed (never below the minimum).
  const customer = await _customerPrices(order.outletId, ids.filter((id) => products[id])
    .map((id) => ({ id, ...products[id], ...(overrides[id] && overrides[id].price != null ? { price: overrides[id].price } : {}) })));
  const promo = await _promosFor(order, zid);
  return pc.checkOrderPrices(order, products, overrides, customer, promo);
}

// ── Promotions and free goods (js/promotions.js, root `promotions`) ──
const PROMO = require('./promotions');
async function _promosFor(order, zid) {
  const snap = await db().collection('promotions').where('active', '==', true).get();
  const promos = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const date = String(order.date || _todayLocal()).slice(0, 10);
  return PROMO.apply(promos, order.items || [], { date, outletId: order.outletId || '', zoneId: zid || '' });
}

// ── Customer price lists (js/price-lists.js, stsb_price_lists) ──
const PL = require('./price-lists');
async function _priceListsOf(outletId) {
  if (!outletId) return [];
  const snap = await db().collection(erp.erpCol('price_lists')).where('outletIds', 'array-contains', String(outletId)).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(PL.isActive);
}
async function _minPrices(ids) {
  const out = {};
  const refs = ids.map((id) => db().doc(`productMinPrices/${id}`));
  for (let i = 0; i < refs.length; i += 300) {
    (await db().getAll(...refs.slice(i, i + 300))).forEach((d) => { if (d.exists && Number(d.get('minPrice')) > 0) out[d.id] = Number(d.get('minPrice')); });
  }
  return out;
}
/** productId → the outlet's list price, for products a list makes cheaper. */
async function _customerPrices(outletId, products, lists = null) {
  const mine = lists || await _priceListsOf(outletId);
  if (!mine.length || !products.length) return {};
  return PL.pricesFor(mine, outletId, products, await _minPrices(products.map((p) => p.id)));
}

async function _bridgeOrder(change, ctx, zoneId) {
  const docId = ctx.params.orderId;
  const before = change.before.exists ? change.before.data() : null;
  const after = change.after.exists ? change.after.data() : null;
  const nowIso = new Date().toISOString();
  const eventTime = _eventTime(change, ctx);

  if (!after) {
    const ordId = erp.erpOrderId(before, docId);
    try {
      await _reconcileStock(null, before.items, ordId, eventTime, nowIso, await _orderWarehouse(before, zoneId));
    } catch (e) { console.error(`[stock] ${ordId} release failed:`, e.message); }
    const ref = db().doc(`${erp.erpCol('orders')}/${ordId}`);
    await db().runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      if (!cur.exists || erp.isStaleEvent(cur.data(), eventTime)) return;
      tx.set(ref, { ...erp.deletionPatch('order', nowIso), _srcEventTime: eventTime }, { merge: true });
    });
    console.log(`[→ERP] order deleted ${docId}`);
    return;
  }
  if (before && erp.onlySyncMetaChanged(before, after)) return;

  const zid = zoneId || after.zoneId || after._zoneId || null;
  const ordId = erp.erpOrderId(after, docId);
  let stockDeducted = !!after.stockDeducted;

  // Stock follows every status/item change, including ones the ERP made.
  // A delivered order deducts what was actually delivered (partial
  // deliveries release the rest of the reservation).
  const stockRelevant = !before || before.status !== after.status ||
    JSON.stringify(before.items) !== JSON.stringify(after.items) ||
    JSON.stringify(before.deliveredItems) !== JSON.stringify(after.deliveredItems);
  const stockItems = after.status === 'Delivered' && Array.isArray(after.deliveredItems) ? after.deliveredItems : after.items;
  if (stockRelevant) {
    try {
      const res = await _reconcileStock(after.status, stockItems, ordId, eventTime, nowIso, await _orderWarehouse(after, zid));
      if (res) {
        stockDeducted = res.deducted;
        const patch = {};
        if (res.deducted !== !!after.stockDeducted) {
          patch.stockDeducted = res.deducted;
          patch.stockDeductedAt = res.deducted ? nowIso : '';
        }
        if (JSON.stringify(res.unmatched) !== JSON.stringify(after.stockUnmatched || [])) {
          patch.stockUnmatched = res.unmatched;
        }
        if (after.stockSyncError) patch.stockSyncError = FieldValue.delete();
        if (Object.keys(patch).length) await _updateAppOrder(docId, zid, after, patch);
      }
    } catch (e) {
      console.error(`[stock] ${ordId} failed:`, e.message);
      await _updateAppOrder(docId, zid, after, { stockSyncError: e.message }).catch(() => {});
    }
  }

  if (before && erp.isErpOriginatedWrite(before, after)) return;

  // An edit made in the app (by anyone: the editor's name on the order is
  // not proof of who wrote it) must also keep catalog prices. ERP-side
  // edits returned above, so special prices set in the ERP are not checked.
  // Shop orders were priced by the shop's own server (createOrder) at its
  // retail or member prices, so they are not checked against the catalog;
  // nor are free replacements for a shop problem report (functions/shop-problems.js).
  const shopPriced = after.source === 'shop' || after.source === 'shop_replacement';
  if (before && !shopPriced && !pc.isPriceHeld(after) && pc.itemsChanged(before, after) &&
      !['Cancelled', 'Delivered'].includes(after.status)) {
    const price = await _priceCheck(after, zid, false).catch((e) => {
      console.error(`[price] ${ordId} edit check failed:`, e.message);
      return null;
    });
    if (price && !price.ok) {
      await _updateAppOrder(docId, zid, after, {
        priceHold: { status: 'pending', issues: price.issues, expectedSubtotal: price.expectedSubtotal,
          orderTotal: _num(after.total), fixedItems: price.fixedItems, at: nowIso, onEdit: true },
        status: 'Pending', erpHeld: true,
      });
      console.log(`[hold] ${ordId} held after an edit: prices`);
      return;
    }
  }

  // New orders: the server rechecks the credit limit and the prices; either
  // problem holds the order (Pending, not sent to the ERP) for an admin.
  if (!before && after.status !== 'Cancelled') {
    const hold = {};
    // ⛔ Supply stopped by Finance (functions/supply-stop.js): every new order
    // for the outlet waits for approval, whoever placed it, with the reason.
    const stop = after.outletId ? await db().doc(`${erp.erpCol('supply_stops')}/${after.outletId}`).get().catch(() => null) : null;
    const stopHold = stop && stop.exists ? SS.orderHold(stop.data(), after.total) : null;
    if (stopHold && !(ctl.isCreditHeld(after) && after.creditHold.reason === 'stopped')) hold.creditHold = { ...stopHold, at: nowIso };
    else if (!ctl.isCreditHeld(after)) {
      const credit = await _creditHold(after, zid);
      if (credit) hold.creditHold = { ...credit, at: nowIso };
    }
    if (!shopPriced && !pc.isPriceHeld(after)) {
      const price = await _priceCheck(after, zid).catch((e) => {
        console.error(`[price] ${ordId} check failed:`, e.message);
        return null;
      });
      if (price && !price.ok) {
        hold.priceHold = { status: 'pending', issues: price.issues, expectedSubtotal: price.expectedSubtotal,
          orderTotal: _num(after.total), fixedItems: price.fixedItems, at: nowIso };
      }
    }
    if (Object.keys(hold).length) {
      await _updateAppOrder(docId, zid, after, {
        ...hold, status: 'Pending', erpHeld: true,
        approvedBy: '', approvedByName: '', approvedAt: '',
      });
      console.log(`[hold] ${ordId} held: ${Object.keys(hold).join(', ')}`);
      return;
    }
  }
  if (erp.isHeldFromErp(after)) return;

  // Van sale (js/van-stock.js): sold from the rep's own van, delivered on
  // the spot. The stock comes off the van when the order turns Delivered.
  if (!before && after.vanSale && ['Pending', 'Confirmed'].includes(after.status)) {
    const done = await _vanSale(after, docId, zid, nowIso).catch((e) => {
      console.error(`[van] ${ordId} van sale failed:`, e.message);
      return { error: 'Could not check the van: ' + e.message };
    });
    if (done && done.error) {
      await _updateAppOrder(docId, zid, after, { vanSale: false, vanSaleError: done.error });
    } else if (done) {
      console.log(`[van] ${ordId} sold from ${done.vanId}`);
      return; // the Delivered update syncs to the ERP
    }
  }

  try {
    const outlet = await _loadOutlet(after.outletId, zid);
    const ref = db().doc(`${erp.erpCol('orders')}/${ordId}`);
    await db().runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      const erpCurrent = cur.exists ? cur.data() : null;
      if (erp.isStaleEvent(erpCurrent, eventTime)) return;
      const payload = erp.buildErpOrder({
        order: { ...after, stockDeducted }, erpCurrent, docId, zoneId: zid, outlet, nowIso,
      });
      // The ERP portal sorts by createdAt, so keep it a Timestamp like its own records.
      if (payload.createdAt) payload.createdAt = FieldValue.serverTimestamp();
      tx.set(ref, { ...payload, _srcEventTime: eventTime }, { merge: true });
    });
    if (!after.erpSynced || after.erpSyncError) {
      await change.after.ref.update({
        erpSynced: true, erpSyncedAt: nowIso,
        erpSyncError: FieldValue.delete(),
      });
    }
    console.log(`[→ERP] order ${ordId} (${after.status})`);
  } catch (e) {
    console.error(`[→ERP] order ${docId} failed:`, e.message);
    await change.after.ref.update({ erpSynced: false, erpSyncError: e.message }).catch(() => {});
    throw e;
  }
}

async function _bridgeCollection(change, ctx, zoneId) {
  const docId = ctx.params.docId;
  const after = change.after.exists ? change.after.data() : null;
  const before = change.before.exists ? change.before.data() : null;
  const nowIso = new Date().toISOString();
  const eventTime = _eventTime(change, ctx);
  const ref = db().doc(`${erp.erpCol('collections')}/${docId}`);

  if (!after) {
    await db().runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      if (!cur.exists || erp.isStaleEvent(cur.data(), eventTime)) return;
      // An accepted payment is voided in the ERP, never deleted from the app:
      // it keeps counting and the deletion is shown for someone to look at.
      if (cur.data().status === 'accepted' || cur.data().status === 'void') {
        tx.set(ref, { appDeletedAt: nowIso, _srcEventTime: eventTime }, { merge: true });
        return;
      }
      tx.set(ref, { ...erp.deletionPatch('collection', nowIso), _srcEventTime: eventTime }, { merge: true });
    });
    console.log(`[→ERP] collection deleted ${docId}`);
    return;
  }
  if (before && erp.onlySyncMetaChanged(before, after)) return;
  if (before && erp.isErpOriginatedWrite(before, after)) return;

  const zid = zoneId || after.zoneId || after._zoneId || null;
  const outlet = await _loadOutlet(after.outletId, zid);
  await db().runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    const erpCurrent = cur.exists ? cur.data() : null;
    if (erp.isStaleEvent(erpCurrent, eventTime)) return;
    const built = erp.buildErpCollection({ collection: after, erpCurrent, docId, zoneId: zid, outlet, nowIso });
    // Once the ERP has decided, the money fields stay as they were (collections audit).
    const { payload, blocked } = PAYC.lockPatch(erpCurrent, built);
    if (blocked) payload.appEditBlocked = { at: nowIso, by: after.updatedBy || '', fields: blocked };
    const vr = PAYC.relayVoidRequest(after, erpCurrent);
    if (vr) payload.voidRequest = vr;
    if (payload.createdAt) payload.createdAt = FieldValue.serverTimestamp();
    tx.set(ref, { ...payload, _srcEventTime: eventTime }, { merge: true });
  });
  console.log(`[→ERP] collection ${docId}`);
}

// ── Collections audit (js/payment-controls.js) ──
// Every ERP payment: (1) once, look for the same payment entered before
// (dupOf: accepting it then needs someone to say it is not a duplicate);
// (2) copy the ERP's decision (accepted / rejected / void, the reason, a
// void request) onto the Sales App copy, so a rejected or voided payment
// stops counting in the app's balances, holds and reminders.
const PAYC = require('./payment-controls');
exports.collectionControls = functions.firestore.document(`${erp.erpCol('collections')}/{id}`).onWrite(async (ch, ctx) => {
  if (!ch.after.exists) return null;
  const c = { id: ctx.params.id, ...ch.after.data() };
  const before = ch.before.exists ? ch.before.data() : null;
  // A new void request: tell the owner / super admins (ERP → Approvals Inbox).
  const vr = c.voidRequest || {};
  if (vr.status === 'pending' && !(before && before.voidRequest && before.voidRequest.status === 'pending' && before.voidRequest.at === vr.at)) {
    await _approvalAlert(`🚫 Void asked: ${Number(c.amount || 0).toFixed(2)} from ${c.customer || 'a customer'}`,
      `${vr.byName || 'Someone'}: ${vr.reason || ''}`, `void_${ctx.params.id}_${vr.at || ''}`);
  }
  if (!c.dupCheckedAt && !c._deleted && ['pending_erp', 'accepted'].includes(c.status)) {
    const col = db().collection(erp.erpCol('collections'));
    const q = c.outletId ? col.where('outletId', '==', c.outletId) : c.customer ? col.where('customer', '==', c.customer) : null;
    const others = q ? (await q.limit(500).get()).docs.map((d) => ({ id: d.id, ...d.data() })) : [];
    const dups = PAYC.duplicatesOf(c, others);
    await ch.after.ref.update({ dupCheckedAt: new Date().toISOString(), ...(dups.length ? { dupOf: dups.map((d) => d.id), dupWhy: dups.map((d) => d.why) } : {}) });
  }
  if (!c.appDocId || (before && PAYC.sameAppStatus(PAYC.appStatus(before), PAYC.appStatus(c)))) return null;
  const patch = { ...PAYC.appStatus(c), erpStatusAt: new Date().toISOString() };
  const refs = [db().doc(`collections/${c.appDocId}`)];
  if (c.zoneId) refs.push(db().doc(`zones/${c.zoneId}/collections/${c.appDocId}`));
  await Promise.all(refs.map((r) => r.update(patch).catch((e) => { if (e.code !== 5) throw e; })));
  return null;
});

exports.erpBridgeOrderRoot = functions.firestore
  .document('orders/{orderId}')
  .onWrite((change, ctx) => _bridgeOrder(change, ctx, null));

exports.erpBridgeOrderZone = functions.firestore
  .document('zones/{zoneId}/orders/{orderId}')
  .onWrite((change, ctx) => _bridgeOrder(change, ctx, ctx.params.zoneId));

exports.erpBridgeCollectionRoot = functions.firestore
  .document('collections/{docId}')
  .onWrite((change, ctx) => _bridgeCollection(change, ctx, null));

exports.erpBridgeCollectionZone = functions.firestore
  .document('zones/{zoneId}/collections/{docId}')
  .onWrite((change, ctx) => _bridgeCollection(change, ctx, ctx.params.zoneId));

// ERP → App: when the ERP dispatches, confirms delivery, cancels or assigns
// a driver on stsb_orders, update the Sales App order (root + zone copy) so
// the salesman and delivery staff see it live. Writes are stamped
// _syncedFromERP/_syncedAt so the bridge above does not echo them back.
exports.erpOrderToApp = functions.firestore
  .document(`${erp.erpCol('orders')}/{orderId}`)
  .onUpdate(async (change, ctx) => {
    const before = change.before.data();
    const after = change.after.data();
    if (erp.isBridgeWrite(before, after)) return;

    const refs = [];
    if (after.appDocId) {
      refs.push(db().doc(`orders/${after.appDocId}`));
      if (after.zoneId) refs.push(db().doc(`zones/${after.zoneId}/orders/${after.appDocId}`));
    } else {
      // ERP records written by older app builds carry only the order number.
      const q = await db().collection('orders').where('id', '==', ctx.params.orderId).limit(1).get();
      q.docs.forEach(d => {
        refs.push(d.ref);
        if (d.data()._zoneId) refs.push(db().doc(`zones/${d.data()._zoneId}/orders/${d.id}`));
      });
    }
    const snaps = (await Promise.all(refs.map(r => r.get()))).filter(s => s.exists);
    if (!snaps.length) return;

    const appStatus = snaps[0].data().status || '';
    const patch = erp.appPatchFromErp(before, after, appStatus, snaps[0].data());
    if (!patch) return;
    const stamped = { ...patch, _syncedFromERP: true, _syncedAt: FieldValue.serverTimestamp() };
    await Promise.all(snaps.map(s => s.ref.update(stamped)));
    if (patch.editedAt) {
      // Mark the edit as applied, at its server time, so older app events
      // can no longer overwrite it (see erp.isStaleEvent).
      await change.after.ref.update({ _erpEditFor: after.editedAt, _erpEditTime: change.after.updateTime.toDate().toISOString() });
    }
    if (patch.status) await change.after.ref.update({ appStatus: patch.status });
    console.log(`[ERP→App] ${ctx.params.orderId} ${appStatus} → ${patch.status || '(fields)'}`);
  });

// ─────────────────────────────────────────────────────────────
// 12. ERP STOCK MOVEMENTS — receive, adjust, damage/expiry, count, transfer
//
// The ERP portal never edits stock quantities directly (rules forbid it).
// It writes a request to stsb_stock_requests; this function validates it,
// holds it for a second admin's approval when the value is above the
// configured threshold, and posts it: inventory qty / average cost and an
// immutable stsb_stock_ledger entry change together in one transaction.
// ─────────────────────────────────────────────────────────────
// The Approval Rules (stsb_config/approvals) and a staff member's profile
// (stsb_users, else users) as the matrix reads it.
async function _approvalCfg() {
  const snap = await db().doc(`${erp.erpCol('config')}/approvals`).get();
  return snap.exists ? snap.data() : {};
}
async function _staffProfile(uid) {
  if (!uid) return {};
  const e = await db().doc(`${erp.erpCol('users')}/${uid}`).get();
  const p = e.exists ? e.data() : ((await db().doc(`users/${uid}`).get()).data() || {});
  return { ...p, uid };
}
async function _stockConfig() {
  const snap = await db().doc(`${erp.erpCol('config')}/stock`).get();
  return { ...sl.DEFAULT_CONFIG, ...(snap.exists ? snap.data() : {}) };
}

exports.erpStockRequest = functions.firestore
  .document(`${erp.erpCol('stock_requests')}/{reqId}`)
  .onWrite(async (change, ctx) => {
    if (!change.after.exists) return;
    const r = change.after.data();
    if (!['requested', 'approved'].includes(r.status)) return;
    const reqRef = change.after.ref;
    const nowIso = new Date().toISOString();

    const invalid = sl.validateRequest(r);
    if (invalid) {
      await reqRef.update({ status: 'failed', error: invalid, processedAt: nowIso });
      return;
    }
    if (r.status === 'approved' && !sl.canApprove(r, r.approvedBy)) {
      await reqRef.update({ status: 'pending_approval', error: 'Approver must be a different admin', approvedBy: FieldValue.delete() });
      return;
    }
    // Chain of command (functions/approval-matrix.js): only the role the
    // request waits at decides, and only within that role's limit.
    if (r.status === 'approved') {
      const [cfg, who] = await Promise.all([_approvalCfg(), _staffProfile(r.approvedBy)]);
      const item = { amount: r.estimatedValue, requestedBy: r.requestedBy, atRole: r.atRole || '' };
      if (!AM.mayApprove(cfg, 'stock', item, who) || !AM.finalises(cfg, 'stock', item, who)) {
        await reqRef.update({ status: 'pending_approval', error: `Needs approval by: ${AM.waitingFor(cfg, 'stock', item).join(' or ')}`, approvedBy: FieldValue.delete() });
        return;
      }
    }
    // Where it starts if it has to wait: right above whoever asked.
    const asker = r.status === 'requested' ? await _staffProfile(r.requestedBy) : {};
    const startAt = AM.startRole('stock', AM.roleOf(asker) || r.requestedByRole || 'storeman');

    const config = await _stockConfig();
    const invRef = db().doc(`${erp.erpCol('inventory')}/${r.invId}`);
    const ledgerRef = db().doc(`${erp.erpCol('stock_ledger')}/${ctx.params.reqId}`);
    const result = await db().runTransaction(async (tx) => {
      const [req, inv, led] = await Promise.all([tx.get(reqRef), tx.get(invRef), tx.get(ledgerRef)]);
      const cur = req.data();
      if (led.exists || !['requested', 'approved'].includes(cur.status)) return null; // already handled
      if (!inv.exists) {
        tx.update(reqRef, { status: 'failed', error: 'Stock item not found', processedAt: nowIso });
        return null;
      }
      const item = inv.data();
      if (cur.status === 'requested' && sl.needsApproval(cur, item, config)) {
        const est = Math.abs(sl.movementDelta(cur, item)) * (_num(item.avgCost) || _num(item.costPrice));
        tx.update(reqRef, { status: 'pending_approval', estimatedValue: Math.round(est * 100) / 100, processedAt: nowIso, atRole: startAt, steps: [] });
        return { pending: true, item };
      }
      const posting = sl.computePosting({ request: cur, inventory: item, config, nowIso });
      if (posting.error) {
        tx.update(reqRef, { status: 'failed', error: posting.error, processedAt: nowIso });
        return null;
      }
      tx.update(invRef, { ...posting.inventoryPatch, updatedAt: nowIso });
      tx.set(ledgerRef, { ...posting.entry, requestId: ctx.params.reqId });
      tx.update(reqRef, {
        status: 'posted', postedAt: nowIso, qtyAfter: posting.entry.qtyAfter,
        error: FieldValue.delete(),
      });
      return { posted: posting.entry, item };
    });
    if (!result) return;

    // Waiting for approval: approvalAlertStock tells whoever the Approval
    // Rules name (functions/approval-alerts.js).
    if (result.pending) return;
    const e = result.posted;
    console.log(`[stock] ${e.type} ${e.name || e.invId} ${e.qty} → ${e.qtyAfter}`);
    if (sl.crossedReorderLevel(e.qtyBefore, e.qtyAfter, result.item.minStock)) {
      const tokens = await _getAdminTokens(null);
      await _sendPush(tokens, '⚠️ Low stock', `${e.name || e.invId} is down to ${e.qtyAfter} (reorder level ${result.item.minStock})`,
        { screen: 'inventory', type: 'low_stock' });
    }
  });

// ─────────────────────────────────────────────────────────────
// 13. SALES RETURNS → CREDIT NOTES
//
// Raised in the ERP against a delivered order (stsb_returns), priced here
// from the order, approved by a second admin (rules), then posted in one
// transaction: resellable goods back into stock with ledger entries, a
// numbered credit note, and the returned quantities on the order so the
// same goods cannot be returned twice. The app order gets returnedTotal.
// ─────────────────────────────────────────────────────────────
exports.erpReturn = functions.firestore
  .document(`${erp.erpCol('returns')}/{retId}`)
  .onWrite(async (change, ctx) => {
    if (!change.after.exists) return;
    const ret = change.after.data();
    const retRef = change.after.ref;
    const nowIso = new Date().toISOString();
    const orderRef = db().doc(`${erp.erpCol('orders')}/${ret.orderId}`);

    // New return: price it from the order so the approver sees the credit.
    if (ret.status === 'pending_approval' && !ret.priced) {
      const order = (await orderRef.get()).data();
      const priced = rt.priceReturn({ ret, order });
      await retRef.update(priced.error
        ? { status: 'failed', error: priced.error, processedAt: nowIso }
        : { lines: priced.lines, amount: priced.amount, priced: true,
            outletId: order.outletId || '', customer: order.customer || '' });
      return;
    }
    if (ret.status !== 'approved') return;
    if (!ret.approvedBy || ret.approvedBy === ret.requestedBy) {
      await retRef.update({ status: 'pending_approval', error: 'Approver must be a different admin' });
      return;
    }

    const index = await _inventoryIndex();
    const counterRef = db().doc(`${erp.erpCol('config')}/counters`);
    const result = await db().runTransaction(async (tx) => {
      const [r, ordSnap, counter] = await Promise.all([tx.get(retRef), tx.get(orderRef), tx.get(counterRef)]);
      const cur = r.data();
      if (cur.status !== 'approved') return null;
      const order = ordSnap.exists ? ordSnap.data() : null;
      const priced = rt.priceReturn({ ret: cur, order });
      if (priced.error) {
        tx.update(retRef, { status: 'failed', error: priced.error, processedAt: nowIso });
        return null;
      }
      // Resellable lines go back into stock.
      const back = priced.lines.filter(l => l.condition === 'resellable')
        .map(l => ({ ...l, invId: ctl.orderStockLines([{ sku: l.sku, name: l.name, qty: l.qty }], index).lines }))
        .map(l => ({ ...l, invId: Object.keys(l.invId)[0] || null }));
      const invIds = [...new Set(back.map(l => l.invId).filter(Boolean))];
      const invSnaps = invIds.length ? await tx.getAll(...invIds.map(id => db().doc(`${erp.erpCol('inventory')}/${id}`))) : [];
      const invState = Object.fromEntries(invSnaps.filter(x => x.exists).map(x => [x.id, x.data()]));
      // Resellable goods go back into the warehouse the order was delivered from.
      const moves = await tx.get(db().doc(`${erp.erpCol('stock_moves')}/${ret.orderId}`));
      const backWh = moves.exists ? sl.whOf(moves.get('warehouseId')) : sl.MAIN_WH;

      const n = _num(counter.exists ? counter.data().creditNote : 0) + 1;
      const cnNo = rt.creditNoteNumber(n);
      back.forEach((l, i) => {
        if (!l.invId || !invState[l.invId]) return;
        const posting = sl.computePosting({
          request: { type: 'return_in', invId: l.invId, qty: l.qty, reason: cur.reason, ref: `${cnNo} · ${ret.orderId}`, warehouseId: backWh,
                     requestedBy: cur.requestedBy, requestedByName: cur.requestedByName, approvedBy: cur.approvedBy },
          inventory: invState[l.invId], nowIso,
        });
        invState[l.invId] = { ...invState[l.invId], ...posting.inventoryPatch };
        tx.set(db().doc(`${erp.erpCol('stock_ledger')}/${ctx.params.retId}_${i}`), { ...posting.entry, returnId: ctx.params.retId });
      });
      Object.entries(invState).forEach(([id, v]) => {
        tx.update(db().doc(`${erp.erpCol('inventory')}/${id}`), { qty: v.qty, avgCost: v.avgCost, lastMovementAt: nowIso, updatedAt: nowIso, ...(v.byWarehouse ? { byWarehouse: v.byWarehouse } : {}) });
      });

      tx.set(counterRef, { creditNote: n }, { merge: true });
      tx.set(db().doc(`${erp.erpCol('credit_notes')}/${cnNo}`), {
        number: cnNo, returnId: ctx.params.retId, orderId: ret.orderId,
        outletId: order.outletId || '', customer: order.customer || '', repId: order.repId || '',
        lines: priced.lines, amount: priced.amount, reason: cur.reason,
        requestedBy: cur.requestedBy, approvedBy: cur.approvedBy, createdAt: nowIso,
      });
      const qtyPatch = {};
      priced.lines.forEach(l => { qtyPatch[`returnedQty.${l.line}`] = FieldValue.increment(l.qty); });
      tx.update(orderRef, { ...qtyPatch, returnedTotal: FieldValue.increment(priced.amount), updatedAt: nowIso });
      tx.update(retRef, {
        status: 'posted', creditNoteNo: cnNo, lines: priced.lines, amount: priced.amount,
        postedAt: nowIso, error: FieldValue.delete(),
      });
      return { cnNo, amount: priced.amount, order, lines: priced.lines };
    });
    if (!result) return;

    const o = result.order;
    if (o.appDocId) {
      const appRef = db().doc(`orders/${o.appDocId}`);
      const app = await appRef.get();
      if (app.exists) {
        const total = Math.round((_num(app.data().returnedTotal) + result.amount) * 100) / 100;
        // Returned quantities per line, so the app knows what is left to return.
        const returnedQty = { ...(app.data().returnedQty || {}) };
        result.lines.forEach((l) => { returnedQty[l.line] = _num(returnedQty[l.line]) + _num(l.qty); });
        await _updateAppOrder(o.appDocId, o.zoneId, app.data(),
          { returnedTotal: total, returnedQty, _syncedFromERP: true, _syncedAt: FieldValue.serverTimestamp() });
      }
    }
    console.log(`[return] ${ret.orderId} → ${result.cnNo} ${result.amount}`);
  });

// ─────────────────────────────────────────────────────────────
// 13b. RETURNS FROM THE FIELD (js/field-returns.js)
//
// A rep or driver records a return in the Sales App (field_returns/{id}).
// Checked here against the ERP order (who raised it, delivered, quantities
// still open counting other pending returns), then raised as an ERP return
// in the rep's name, so any ERP admin approves it on the Returns page; the
// photo stays on the field request. Status changes flow back.
// ─────────────────────────────────────────────────────────────
// Temperature check at loading (js/cold-chain.js): the server decides ok /
// too warm with the company's limits (config/coldChain) and tells the admins
// when it is too warm.
const coldChain = require('./cold-chain');
exports.coldCheckCreated = functions.firestore.document('coldChecks/{id}').onCreate(async (snap) => {
  const c = snap.data() || {};
  const cfg = (await db().doc('config/coldChain').get().catch(() => null))?.data() || {};
  const v = coldChain.verdict(c, cfg);
  await snap.ref.update({ status: v.ok ? 'ok' : 'warm', problems: v.problems, limits: coldChain.limits(cfg), checkedAt: new Date().toISOString() });
  if (!v.ok) {
    const tokens = await _getAdminTokens(c.zoneId || null);
    await _sendPush(tokens, '🌡️ Too warm before delivery', `${String(c.forDriverName || c.byName || 'Driver').slice(0, 60)}${c.vehicleNo ? ' (' + String(c.vehicleNo).slice(0, 20) + ')' : ''}: ${v.problems.join('; ')}${c.forDriverName && c.byName ? ' — checked by ' + String(c.byName).slice(0, 40) : ''}`.slice(0, 220),
      { screen: 'dashboard', type: 'cold_chain', notifId: `cold-${snap.id}` }).catch(() => {});
  }
  return null;
});

// Outlet feedback from a visit (js/outlet-feedback.js): a complaint or a low
// rating needs follow-up, so it is marked open and the admins are told.
const outletFeedback = require('./outlet-feedback');
exports.outletFeedbackCreated = functions.firestore.document('outletFeedback/{id}').onCreate(async (snap) => {
  const f = snap.data() || {};
  const followUp = outletFeedback.needsFollowUp(f);
  await snap.ref.update({ followUp, status: followUp ? 'open' : 'noted', checkedAt: new Date().toISOString() });
  if (followUp) {
    const t = outletFeedback.alertText(f);
    const tokens = await _getAdminTokens(f.zoneId || null);
    await _sendPush(tokens, t.title, t.body, { screen: 'dashboard', type: 'outlet_feedback', notifId: `fb-${snap.id}` }).catch(() => {});
  }
  return null;
});

// A rep's freezer check at an outlet (js/freezers.js): note the problems,
// put the result on the freezer (last check, condition) and tell the admins
// when something is wrong.
const freezers = require('./freezers');
exports.freezerCheckCreated = functions.firestore.document('freezerChecks/{id}').onCreate(async (snap) => {
  const c = snap.data() || {};
  const problems = freezers.problems(c);
  await snap.ref.update({ problems, checkedAt: new Date().toISOString() });
  const ref = db().doc(`freezers/${c.freezerId}`);
  const fr = await ref.get();
  if (fr.exists) {
    const patch = { lastCheck: { checkId: snap.id, date: c.date || '', at: c.at || '', by: c.by || '', byName: c.byName || '',
      present: c.present !== false, temp: c.temp == null ? null : c.temp, problems } };
    const cond = freezers.conditionFrom(c);
    // A check never says a freezer is fine again once the office marked it
    // broken; only "Fixed" in the ERP does that.
    if (cond && cond !== 'good') patch.condition = cond;
    await ref.update(patch);
  }
  if (problems.length) {
    const t = freezers.alertText({ ...c, problems });
    const tokens = await _getAdminTokens(c.zoneId || null);
    await _sendPush(tokens, t.title, t.body, { screen: 'dashboard', type: 'freezer_check', notifId: `fz-${snap.id}` }).catch(() => {});
  }
  return null;
});

// Driver cash handover (js/cash-handover.js). When the driver hands over,
// work out the cash again from their collections, so the cashier counts
// against the server's figure; when the cashier confirms, check the result
// and tell the admins about a shortage.
const cashHandover = require('./cash-handover');
exports.cashHandoverCreated = functions.firestore.document('cashHandovers/{id}').onCreate(async (snap) => {
  const h = snap.data() || {};
  if (!h.by || !h.date) return null;
  const [cols, earlier] = await Promise.all([
    db().collection('collections').where('createdBy', '==', h.by).where('date', '==', h.date).get(),
    db().collection('cashHandovers').where('by', '==', h.by).where('date', '==', h.date).get(),
  ]);
  // Cash already in another handover that day is not counted again; the
  // handover made first keeps it.
  const others = earlier.docs.filter((d) => d.id !== snap.id && String(d.data().at || '') <= String(h.at || '')).map((d) => d.data());
  const cash = cashHandover.cashFor(cols.docs.map((d) => ({ id: d.id, ...d.data() })), h.by, h.date, cashHandover.handedIds(others));
  const mine = new Set((h.lines || []).map((l) => l.id));
  const collected = Math.round(cash.lines.filter((l) => mine.has(l.id)).reduce((s, l) => s + l.amount, 0) * 100) / 100;
  const expected = Math.round((collected - (Number(h.expensesTotal) || 0)) * 100) / 100;
  await snap.ref.update({ server: { collected, expected, missing: cash.lines.filter((l) => !mine.has(l.id)).length,
    mismatch: Math.abs(collected - (Number(h.collected) || 0)) > 0.009, checkedAt: new Date().toISOString() } });
  return null;
});

exports.cashHandoverUpdated = functions.firestore.document('cashHandovers/{id}').onUpdate(async (change) => {
  const before = change.before.data() || {}, h = change.after.data() || {};
  if (before.status !== 'submitted' || !['ok', 'short', 'over'].includes(h.status)) return null;
  const r = cashHandover.confirm(cashHandover.expectedOf(h), h.received);
  if (r.status !== h.status || Math.abs((Number(h.diff) || 0) - r.diff) > 0.009) {
    await change.after.ref.update({ status: r.status, diff: r.diff });
  }
  // The "collection received" receipt to the person who handed over (js/receipts.js).
  try {
    const cfgSnap = await db().doc(`${erp.erpCol('config')}/whatsapp`).get();
    const cfg = cfgSnap.exists ? cfgSnap.data() : {};
    if (RCPT.handoverOn(cfg) && h.by && (await _waOn())) {
      const person = await db().doc(`users/${h.by}`).get();
      const plan = RCPT.handoverOutbox({ cfg, handover: { id: change.after.id, ...h, status: r.status, diff: r.diff }, person: person.exists ? person.data() : null,
        company: await _companyForMessages(), phoneOf: wa.normPhone });
      if (plan.doc) await db().doc(`waOutbox/ho_${change.after.id}`).create(plan.doc).catch((e) => { if (e.code !== 6) throw e; });
    }
  } catch (e) { console.warn('[handover receipt]', change.after.id, e.message); }
  if (r.status === 'short') {
    const t = cashHandover.alertText({ ...h, diff: r.diff });
    const tokens = await _getAdminTokens(h.zoneId || null);
    await _sendPush(tokens, t.title, t.body, { screen: 'dashboard', type: 'cash_short', notifId: `cash-${change.after.id}` }).catch(() => {});
  }
  return null;
});

// A rep asks to open another route for the day (routeRequests): tell the
// admins; tell the rep when it is approved or declined.
exports.routeRequestCreated = functions.firestore.document('routeRequests/{id}').onCreate((snap) =>
  _deliver(nm.routeRequested(snap.data() || {}, snap.id), (snap.data() || {}).zoneId || null).catch((e) => console.warn('[routeRequest]', e.message)));
exports.routeRequestUpdated = functions.firestore.document('routeRequests/{id}').onUpdate((change) => {
  const after = change.after.data() || {};
  return _deliver(nm.routeDecided(change.before.data() || {}, after, change.after.id), after.zoneId || null, after.repId)
    .catch((e) => console.warn('[routeRequest]', e.message));
});

exports.fieldReturn = functions.firestore
  .document('field_returns/{id}')
  .onCreate(async (snap, ctx) => {
    const req = snap.data();
    const nowIso = new Date().toISOString();
    const fail = (error) => snap.ref.update({ status: 'failed', error, processedAt: nowIso });
    try {
      // The app order (root copy), then the ERP order it synced to.
      const appSnap = await db().doc(`orders/${req.orderDocId}`).get();
      if (!appSnap.exists) return fail('Order not found');
      const appOrder = appSnap.data();
      const user = await db().doc(`users/${req.requestedBy}`).get();
      if (!FR.canRaise(appOrder, req.requestedBy, user.exists ? user.get('role') : '')) {
        return fail('Only the order\'s rep, its driver or an admin can return goods on it');
      }
      const erpId = erp.erpOrderId(appOrder, appSnap.id);
      const erpSnap = await db().doc(`${erp.erpCol('orders')}/${erpId}`).get();
      if (!erpSnap.exists) return fail('The order has not reached the ERP yet. Try again later.');
      const order = erpSnap.data();
      const pend = await db().collection(erp.erpCol('returns'))
        .where('orderId', '==', erpId).where('status', '==', 'pending_approval').get();
      const checked = FR.validate(req, order, pend.docs.map((d) => d.data()));
      if (checked.error) return fail(checked.error);
      const retRef = db().collection(erp.erpCol('returns')).doc(`FR-${ctx.params.id}`);
      await retRef.set({
        orderId: erpId,
        lines: checked.lines.map((l) => ({ line: l.line, qty: l.qty, condition: l.condition })),
        reason: `${String(req.reason).trim()}${req.note ? ' — ' + String(req.note).trim().slice(0, 200) : ''} (field return)`,
        status: 'pending_approval',
        requestedBy: req.requestedBy, requestedByName: req.requestedByName || '',
        createdAt: nowIso, source: 'field', fieldReturnId: ctx.params.id, hasPhoto: !!req.photo,
      });
      await snap.ref.update({ status: 'pending_approval', erpReturnId: retRef.id, erpOrderId: erpId,
        customer: order.customer || '', processedAt: nowIso });
      try {
        const tokens = await _getAdminTokens(order.zoneId || null);
        await _sendPush(tokens, '↩️ Return from the field',
          `${req.requestedByName || 'A rep'} · ${order.customer || erpId} · ${String(req.reason).slice(0, 60)}`,
          { screen: 'returns', type: 'field_return' });
      } catch (e) { console.warn('[fieldReturn] push', e.message); }
      console.log(`[fieldReturn] ${ctx.params.id} → ${retRef.id} (${erpId})`);
    } catch (e) {
      console.error('[fieldReturn]', e);
      await fail('Could not send the return: ' + e.message).catch(() => {});
    }
  });

// The ERP decision (priced, approved and posted, rejected, failed) on the
// rep's request.
exports.fieldReturnStatus = functions.firestore
  .document(`${erp.erpCol('returns')}/{retId}`)
  .onUpdate(async (change) => {
    const after = change.after.data();
    if (!after.fieldReturnId) return;
    const before = change.before.data();
    const m = FR.mirror(after);
    const was = FR.mirror(before);
    if (JSON.stringify(m) === JSON.stringify(was)) return;
    await db().doc(`field_returns/${after.fieldReturnId}`)
      .update({ ...m, updatedAt: new Date().toISOString() })
      .catch((e) => console.warn('[fieldReturnStatus]', e.message));
  });

// ─────────────────────────────────────────────────────────────
// 13c. VAN STOCK (js/van-stock.js)
//
// A van is a warehouse of type 'van' assigned to a rep or driver. The
// warehouse loads it (stsb_van_loads → transfer main → van), sales and
// deliveries take stock off it, and every evening the rep counts it
// (van_counts); once the warehouse receives the count, differences are
// booked as a stock count on the van and everything goes back to main.
// van_stock/{vanId} mirrors the van's stock for the app.
// ─────────────────────────────────────────────────────────────
async function _vans() { return (await _warehouses()).filter(VAN.isVan); }

// The rep's own van, with enough of every line on it: mark the order
// delivered now, from that van.
async function _vanSale(order, docId, zid, nowIso) {
  const van = VAN.vanFor(await _warehouses(), order.createdBy);
  if (!van) return { error: 'You have no van assigned. The order went to the office as normal.' };
  const { lines, unmatched } = ctl.orderStockLines(order.items, await _inventoryIndex());
  if (unmatched.length) return { error: `Not on the van: ${unmatched.join(', ')}. The order went to the office as normal.` };
  const snaps = await Promise.all(Object.keys(lines).map((id) => db().doc(`${erp.erpCol('inventory')}/${id}`).get()));
  const short = snaps.filter((x) => x.exists && sl.whQty(x.data(), van.id) + 1e-9 < lines[x.id])
    .map((x) => `${x.get('name') || x.id} (${sl.whQty(x.data(), van.id)} on the van)`);
  if (short.length) return { error: `Not enough on the van: ${short.join(', ')}. The order went to the office as normal.` };
  await _updateAppOrder(docId, zid, order, {
    status: 'Delivered', warehouseId: van.id, vanId: van.id, vanName: van.name || '',
    deliveredAt: nowIso, deliveredBy: order.createdBy, deliveryManId: order.createdBy,
    deliveryManName: order.createdByName || '', deliveryOutcome: 'delivered', partial: false,
    approvedBy: order.createdBy, approvedByName: order.createdByName || '', approvedAt: nowIso,
    vanSaleAt: nowIso,
  });
  return { vanId: van.id };
}

// Morning load: one transaction moves every line from the warehouse to the
// van, with a ledger entry each.
exports.vanLoad = functions.firestore
  .document(`${erp.erpCol('van_loads')}/{loadId}`)
  .onCreate(async (snap, ctx) => {
    const load = snap.data();
    const nowIso = new Date().toISOString();
    const fail = (error) => snap.ref.update({ status: 'failed', error, processedAt: nowIso });
    const checked = VAN.validateLoad(load);
    if (checked.error) return fail(checked.error);
    const van = (await _vans()).find((v) => v.id === load.vanId);
    if (!van || van.active === false) return fail('Van not found or switched off');
    const from = sl.whOf(load.fromWarehouseId);
    if (from === van.id) return fail('Load from a warehouse, not from the van itself');
    const cfg = await _stockConfig();
    try {
      await db().runTransaction(async (tx) => {
        const refs = checked.lines.map((l) => db().doc(`${erp.erpCol('inventory')}/${l.invId}`));
        const invs = await tx.getAll(...refs);
        const out = [];
        invs.forEach((inv, i) => {
          const l = checked.lines[i];
          if (!inv.exists) throw new Error(`${l.name || l.invId}: stock item not found`);
          const posting = sl.computePosting({ request: { type: 'transfer', invId: l.invId, qty: l.qty, warehouseId: from,
            toWarehouseId: van.id, reason: 'Van load', ref: `VAN ${van.name || van.id} · ${ctx.params.loadId}`,
            requestedBy: load.requestedBy, requestedByName: load.requestedByName || '' }, inventory: inv.data(), config: cfg, nowIso });
          if (posting.error) throw new Error(`${inv.get('name') || l.invId}: ${posting.error}`);
          tx.update(inv.ref, { ...posting.inventoryPatch, updatedAt: nowIso });
          tx.set(db().doc(`${erp.erpCol('stock_ledger')}/vl_${ctx.params.loadId}_${i}`), { ...posting.entry, vanLoadId: ctx.params.loadId });
          out.push({ invId: l.invId, name: inv.get('name') || l.name || '', sku: inv.get('sku') || '', qty: l.qty });
        });
        tx.update(snap.ref, { status: 'posted', lines: out, vanName: van.name || '', assignedTo: van.assignedTo || '', postedAt: nowIso, error: FieldValue.delete() });
        // What the rep sees and confirms in the app.
        tx.set(db().doc(`van_loads/${ctx.params.loadId}`), { vanId: van.id, vanName: van.name || '', assignedTo: van.assignedTo || '',
          lines: out, loadedByName: load.requestedByName || '', postedAt: nowIso, receivedAt: null });
      });
    } catch (e) { return fail(e.message); }
    try {
      const u = van.assignedTo ? await db().doc(`users/${van.assignedTo}`).get() : null;
      const tok = u && u.exists ? u.get('fcmToken') : null;
      if (tok) await _sendPush([tok], '🚚 Van loaded', `${checked.lines.length} item(s) loaded on ${van.name || 'your van'}. Check and confirm in the app.`, { screen: 'van', type: 'van_load' });
    } catch (e) { console.warn('[vanLoad] push', e.message); }
  });

// The van's stock for the app: whenever an item's quantity on a van changes.
exports.vanStockMirror = functions.firestore
  .document(`${erp.erpCol('inventory')}/{invId}`)
  .onWrite(async (change, ctx) => {
    const b = (change.before.exists && change.before.data().byWarehouse) || {};
    const after = change.after.exists ? change.after.data() : null;
    const a = (after && after.byWarehouse) || {};
    const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => _num(b[k]) !== _num(a[k]) || !after);
    if (!keys.length) return;
    const vans = (await _vans().catch(() => [])).filter((v) => keys.includes(v.id));
    await Promise.all(vans.map((v) => {
      const q = after ? _num(a[v.id]) : 0;
      const item = q !== 0 ? { name: after.name || '', sku: after.sku || '', qty: q, unit: after.unit || '' } : FieldValue.delete();
      return db().doc(`van_stock/${v.id}`).set({ vanId: v.id, name: v.name || '', assignedTo: v.assignedTo || '',
        assignedName: v.assignedName || '', items: { [ctx.params.invId]: item }, updatedAt: new Date().toISOString() }, { merge: true });
    }));
  });

// Van details (name, who drives it) on the app's copy.
exports.vanInfoMirror = functions.firestore
  .document(`${erp.erpCol('warehouses')}/{whId}`)
  .onWrite(async (change, ctx) => {
    _whCache = null;
    const w = change.after.exists ? change.after.data() : null;
    if (!VAN.isVan(w) && !(change.before.exists && VAN.isVan(change.before.data()))) return;
    await db().doc(`van_stock/${ctx.params.whId}`).set({ vanId: ctx.params.whId, name: (w && w.name) || '',
      assignedTo: (w && w.active !== false && VAN.isVan(w) && w.assignedTo) || '', assignedName: (w && w.assignedName) || '',
      vehicleNo: (w && w.vehicleNo) || '', updatedAt: new Date().toISOString() }, { merge: true });
  });

// Evening count, step 1: the rep's figures against what the van should hold.
exports.vanCountCreated = functions.firestore
  .document('van_counts/{id}')
  .onCreate(async (snap) => {
    const c = snap.data();
    const nowIso = new Date().toISOString();
    const van = (await _vans()).find((v) => v.id === c.vanId);
    if (!van || van.assignedTo !== c.countedBy) {
      return snap.ref.update({ status: 'failed', error: 'This van is not assigned to you', processedAt: nowIso });
    }
    const vs = await db().doc(`van_stock/${c.vanId}`).get();
    const res = VAN.countResult((vs.exists && vs.get('items')) || {}, c.counted || {});
    await snap.ref.update({ status: 'pending_receipt', lines: res.lines, short: res.short, over: res.over,
      vanName: van.name || '', processedAt: nowIso });
    try {
      const tokens = await _getAdminTokens(null);
      await _sendPush(tokens, '🚚 Van back', `${c.countedByName || 'A rep'} counted ${van.name || 'the van'}${res.short || res.over ? ` — ${res.short + res.over} difference(s)` : ''}. Receive it in the ERP.`,
        { screen: 'vans', type: 'van_count' });
    } catch (e) { console.warn('[vanCount] push', e.message); }
  });

// Evening count, step 2: the warehouse received it. Book the differences
// on the van (stock count) and move everything back to the main warehouse.
exports.vanCountReceived = functions.firestore
  .document('van_counts/{id}')
  .onUpdate(async (change, ctx) => {
    const c = change.after.data();
    if (change.before.data().status === 'received' || c.status !== 'received') return;
    const nowIso = new Date().toISOString();
    const counted = c.counted || {};
    try {
      await db().runTransaction(async (tx) => {
        const cur = await tx.get(change.after.ref);
        if (cur.get('status') !== 'received') return;
        const vs = await tx.get(db().doc(`van_stock/${c.vanId}`));
        const ids = [...new Set([...Object.keys((vs.exists && vs.get('items')) || {}), ...Object.keys(counted)])];
        const invs = ids.length ? await tx.getAll(...ids.map((id) => db().doc(`${erp.erpCol('inventory')}/${id}`))) : [];
        const ref = `VAN COUNT ${c.vanName || c.vanId} · ${ctx.params.id}`;
        const who = { requestedBy: c.countedBy, requestedByName: c.countedByName || '', approvedBy: c.decidedBy || '' };
        const cfg = { ...sl.DEFAULT_CONFIG, allowNegative: true };
        invs.forEach((inv, i) => {
          if (!inv.exists) return;
          let item = inv.data();
          const got = _num(counted[inv.id]);
          const patch = {};
          if (Math.abs(sl.whQty(item, c.vanId) - got) > 1e-9) {
            const p = sl.computePosting({ request: { type: 'count', invId: inv.id, countedQty: got, warehouseId: c.vanId,
              reason: 'Van count at day end', ref, ...who }, inventory: item, config: cfg, nowIso });
            Object.assign(patch, p.inventoryPatch); item = { ...item, ...p.inventoryPatch };
            tx.set(db().doc(`${erp.erpCol('stock_ledger')}/vc_${ctx.params.id}_${i}_c`), { ...p.entry, vanCountId: ctx.params.id });
          }
          if (got > 0) {
            const p = sl.computePosting({ request: { type: 'transfer', invId: inv.id, qty: got, warehouseId: c.vanId,
              toWarehouseId: sl.MAIN_WH, reason: 'Van unloaded', ref, ...who }, inventory: item, config: cfg, nowIso });
            Object.assign(patch, p.inventoryPatch);
            tx.set(db().doc(`${erp.erpCol('stock_ledger')}/vc_${ctx.params.id}_${i}_t`), { ...p.entry, vanCountId: ctx.params.id });
          }
          if (Object.keys(patch).length) tx.update(inv.ref, { ...patch, updatedAt: nowIso });
        });
        tx.update(change.after.ref, { status: 'done', doneAt: nowIso, error: FieldValue.delete() });
      });
    } catch (e) {
      console.error('[vanCount]', e);
      await change.after.ref.update({ status: 'pending_receipt', error: 'Could not unload: ' + e.message }).catch(() => {});
    }
  });

// ─────────────────────────────────────────────────────────────
// 14. ONE-TIME IMPORT OF PAST SALES APP DATA INTO THE ERP
//
// The bridge only fires on writes, so orders and collections that existed
// before it was deployed never reached stsb_orders / stsb_collections.
// An ERP admin starts this by setting stsb_config/backfill.status to
// "requested". It copies every Sales App order (root + zones) and
// collection, keeps their original dates, skips held orders and records
// already up to date, and never touches stock or credit holds. Safe to
// run again.
// ─────────────────────────────────────────────────────────────
exports.erpBackfill = functions.runWith({ timeoutSeconds: 540, memory: '1GB' }).firestore
  .document(`${erp.erpCol('config')}/backfill`)
  .onWrite(async (change) => {
    if (!change.after.exists || change.after.data().status !== 'requested') return;
    const ref = change.after.ref;
    const opts = change.after.data();
    const nowIso = new Date().toISOString();
    const counts = { orders: 0, ordersSkipped: 0, held: 0, collections: 0, collectionsSkipped: 0 };
    await ref.update({ status: 'running', startedAt: nowIso, error: FieldValue.delete() });
    try {
      const asSrc = s => ({ path: s.ref.path, id: s.id, data: s.data(), updateTime: s.updateTime.toDate().toISOString() });
      const [ordSnap, colSnap, outSnap, erpOrd, erpCol] = await Promise.all([
        db().collectionGroup('orders').get(), db().collectionGroup('collections').get(), db().collectionGroup('outlets').get(),
        db().collection(erp.erpCol('orders')).get(), db().collection(erp.erpCol('collections')).get(),
      ]);
      const outlets = Object.fromEntries(outSnap.docs.map(d => [d.id, d.data()]));
      const erpOrders = Object.fromEntries(erpOrd.docs.map(d => [d.id, d.data()]));
      const erpCols = Object.fromEntries(erpCol.docs.map(d => [d.id, d.data()]));
      const writes = [];

      erp.pickBackfillSources(ordSnap.docs.map(asSrc), (d, id) => erp.erpOrderId(d, id)).forEach((src) => {
        if (erp.isHeldFromErp(src.data)) { counts.held++; return; }
        const cur = erpOrders[src.key] || null;
        if (cur && cur._srcEventTime && cur._srcEventTime >= src.updateTime) { counts.ordersSkipped++; return; }
        const payload = erp.buildErpOrder({ order: src.data, erpCurrent: cur, docId: src.docId, zoneId: src.zoneId,
          outlet: outlets[src.data.outletId] || {}, nowIso });
        if (!cur) payload.createdAt = src.data.createdAt || FieldValue.serverTimestamp();
        writes.push([db().doc(`${erp.erpCol('orders')}/${src.key}`), { ...payload, _srcEventTime: src.updateTime, imported: !cur }]);
        counts.orders++;
      });

      const acceptBefore = opts.acceptCollectionsOlderThanDays > 0
        ? new Date(Date.now() - opts.acceptCollectionsOlderThanDays * 86400000).toISOString().slice(0, 10) : null;
      erp.pickBackfillSources(colSnap.docs.map(asSrc), (d, id) => id).forEach((src) => {
        const cur = erpCols[src.key] || null;
        if (cur && cur._srcEventTime && cur._srcEventTime >= src.updateTime) { counts.collectionsSkipped++; return; }
        const payload = erp.buildErpCollection({ collection: src.data, erpCurrent: cur, docId: src.docId, zoneId: src.zoneId,
          outlet: outlets[src.data.outletId] || {}, nowIso });
        if (!cur) {
          payload.createdAt = src.data.createdAt || FieldValue.serverTimestamp();
          // Old cash already banked can be marked accepted instead of
          // flooding the ERP acceptance queue (admin's choice).
          if (acceptBefore && (src.data.date || '') && src.data.date < acceptBefore) {
            Object.assign(payload, { status: 'accepted', acceptedBy: 'import', acceptedAt: nowIso });
          }
        }
        writes.push([db().doc(`${erp.erpCol('collections')}/${src.key}`), { ...payload, _srcEventTime: src.updateTime, imported: !cur }]);
        counts.collections++;
      });

      for (let i = 0; i < writes.length; i += 400) {
        const batch = db().batch();
        writes.slice(i, i + 400).forEach(([r, d]) => batch.set(r, d, { merge: true }));
        await batch.commit();
        await ref.update({ progress: Math.min(i + 400, writes.length), total: writes.length });
      }
      await ref.update({ status: 'done', finishedAt: new Date().toISOString(), ...counts });
      console.log('[backfill] done', JSON.stringify(counts));
    } catch (e) {
      console.error('[backfill] failed:', e.message);
      await ref.update({ status: 'failed', error: e.message, finishedAt: new Date().toISOString(), ...counts });
    }
  });

// ─────────────────────────────────────────────────────────────
// COLLECTION DUES REMINDER
// Set by the super admin in ERP → Settings → Dues reminder
// (stsb_config/duesReminder: enabled, everyDays, hour, minDue,
// notifyOwner). Runs hourly; on a due day at/after the set hour
// (Malaysia time) each salesman gets a push listing their outlets
// that still owe money. "Send now" in the ERP sets runNowAt.
// ─────────────────────────────────────────────────────────────
const dues = require('./dues-reminder');
const DUES_CFG = () => db().doc(`${erp.erpCol('config')}/duesReminder`);

async function _readAll(name) {
  const rows = [];
  const root = await db().collection(name).get();
  root.docs.forEach(d => rows.push({ id: d.id, ...d.data() }));
  const zones = await db().collection('zones').get();
  for (const z of zones.docs) {
    const s = await db().collection(`zones/${z.id}/${name}`).get();
    s.docs.forEach(d => rows.push({ id: d.id, _zoneId: z.id, ...d.data() }));
  }
  return rows;
}

// A decision is waiting in ERP → Approvals Inbox: a push to the owner and
// super admins (one per request: the notifId folds repeats on the phone).
async function _approvalAlert(title, body, notifId) {
  try { await _sendPush(await _ownerTokens(), title, String(body).slice(0, 180), { screen: 'dashboard', type: 'approval', notifId }); }
  catch (e) { console.warn('[approvals] alert failed:', e.message); }
}
async function _ownerTokens() {
  const [a, b] = await Promise.all([
    db().collection('users').where('role', '==', 'super_admin').get(),
    db().collection('users').where('isOwner', '==', true).get(),
  ]);
  const tokens = new Set();
  for (const d of [...a.docs, ...b.docs]) (await _getTokenForUid(d.id)).forEach(t => tokens.add(t));
  return [...tokens];
}

async function _sendDuesReminders(cfg, reason) {
  const [outlets, orders, collections] = await Promise.all([_readAll('outlets'), _readAll('orders'), _readAll('collections')]);
  const list = dues.computeOutletDues({ outlets, orders, collections }, cfg.minDue);
  const reminders = dues.buildRepReminders(list);
  let sent = 0;
  for (const r of reminders) {
    const tokens = await _getTokenForUid(r.repId, r.zoneId);
    if (tokens.length) { await _sendPush(tokens, r.title, r.body, { screen: 'collection', type: 'dues_reminder' }); sent++; }
  }
  if (cfg.notifyOwner !== false && list.length) {
    const s = dues.buildOwnerSummary(list, reminders);
    await _sendPush(await _ownerTokens(), s.title, s.body, { screen: 'collection', type: 'dues_reminder' });
  }
  const now = new Date();
  const lastRun = {
    at: now.toISOString(), reason, outlets: list.length, salesmen: reminders.length, delivered: sent,
    total: Math.round(list.reduce((s, d) => s + d.due, 0) * 100) / 100,
  };
  await DUES_CFG().set({ lastSentDay: dues.localParts(now).day, lastRun }, { merge: true });
  console.log('[dues] reminder', JSON.stringify(lastRun));
  return lastRun;
}

exports.duesReminderHourly = functions.pubsub.schedule('every 60 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const snap = await DUES_CFG().get();
  const cfg = snap.exists ? snap.data() : null;
  if (!dues.isReminderDue(cfg)) return null;
  await _sendDuesReminders(cfg, 'schedule');
  return null;
});

exports.duesReminderRunNow = functions.firestore.document(`${erp.erpCol('config')}/duesReminder`).onUpdate(async (change) => {
  const before = change.before.data() || {}, after = change.after.data() || {};
  if (!after.runNowAt || after.runNowAt === before.runNowAt) return null;
  try { await _sendDuesReminders(after, 'manual'); }
  catch (e) { await change.after.ref.set({ lastRun: { at: new Date().toISOString(), reason: 'manual', error: e.message } }, { merge: true }); }
  return null;
});

// ─────────────────────────────────────────────────────────────
// COLLECTION FOLLOW-UPS (functions/followup.js): each morning a push to the
// rep listing the outlets they said they would follow up today (or earlier)
// and that still owe money. Reps record follow-ups on the Sales App's
// Collection page (the outlet's followUp field). Promises to pay have their
// own reminder (PROMISE TO PAY below).
// ─────────────────────────────────────────────────────────────
const followup = require('./followup');
async function _followUpReminders() {
  const today = LOC.dayStr(new Date());
  const outlets = (await _readAll('outlets')).filter((o) => o.followUp && o.followUp.next && o.followUp.next <= today);
  if (!outlets.length) return { reps: 0, sent: 0 };
  const [orders, collections] = await Promise.all([_readAll('orders'), _readAll('collections')]);
  const rows = followup.list({ outlets, orders, collections, today });
  const list = followup.reminders({ rows, today });
  let sent = 0;
  for (const r of list) {
    const tokens = await _getTokenForUid(r.repId, r.zoneId);
    if (tokens.length) { await _sendPush(tokens, r.title, r.body, { screen: 'collection', type: 'follow_up' }); sent++; }
  }
  console.log('[follow-ups]', JSON.stringify({ today, outlets: rows.length, reps: list.length, sent }));
  return { reps: list.length, sent };
}
exports.followUpReminderDaily = functions.pubsub.schedule('35 8 * * *').timeZone(LOC.timeZone).onRun(async () => {
  await _followUpReminders();
  return null;
});

// ─────────────────────────────────────────────────────────────
// WHATSAPP PAYMENT REMINDERS — customers with bills past their credit term
// (functions/payment-reminder.js). ERP → Settings → Dues reminder →
// "WhatsApp payment reminders" (stsb_config/paymentReminders). Once a day
// at/after the set hour; each outlet at most every N days and N times for
// the same oldest bill. Messages go through waOutbox (consent: STOP ALL).
// Server-only record per outlet: payReminders/{outletId}.
// ─────────────────────────────────────────────────────────────
const payRem = require('./payment-reminder');
const PAYREM_CFG = () => db().doc(`${erp.erpCol('config')}/paymentReminders`);

async function _sendPaymentReminders(cfg, reason) {
  const now = new Date();
  const local = LOC.parts(now);
  const waCfg = (await db().doc(`${erp.erpCol('config')}/whatsapp`).get()).data() || {};
  if (!waCfg.enabled) {
    const lastRun = { at: now.toISOString(), reason, error: 'WhatsApp is off (ERP → Settings → WhatsApp)' };
    await PAYREM_CFG().set({ lastRunDay: local.day, lastRun }, { merge: true });
    return lastRun;
  }
  const outletSnap = await db().collection('outlets').where('paymentType', '==', 'credit').get();
  let outlets = outletSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => OA.termDays(o) != null);
  const [ords, cols, cns, recs, co, erpCo] = await Promise.all([
    db().collection('orders').get(),
    db().collection('collections').get(),
    db().collection(erp.erpCol('credit_notes')).get(),
    db().collection('payReminders').get(),
    db().doc('config/company').get().catch(() => null),
    db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null),
  ]);
  const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || (co && co.exists && co.data().name) || 'ST Fresh Mart';
  const reminders = {};
  recs.docs.forEach((d) => { reminders[d.id] = d.data(); });
  const input = () => ({
    outlets, reminders, cfg, company, today: local.day, now: now.toISOString(),
    orders: ords.docs.map((d) => d.data()),
    collections: cols.docs.map((d) => d.data()),
    creditNotes: cns.docs.map((d) => d.data()),
    sign: waCfg.senderName || company,
    portalBase: waCfg.portalBase || wa.DEFAULT_CONFIG.portalBase,
  });
  let r = payRem.plan(input());
  // The message links to the customer's account page: make the link the
  // first time (same 32-hex token as the app), on the root and zone copies.
  const noToken = r.send.map((s) => outlets.find((o) => o.id === s.outletId)).filter((o) => o && !portal.isValidToken(o.portalToken));
  if (noToken.length) {
    for (const o of noToken) {
      const token = require('crypto').randomBytes(16).toString('hex');
      const stamp = { portalToken: token, portalCreatedAt: now.toISOString(), portalCreatedBy: 'payment_reminder' };
      const refs = [db().doc(`outlets/${o.id}`)];
      if (o.zoneId) refs.push(db().doc(`zones/${o.zoneId}/outlets/${o.id}`));
      await Promise.all(refs.map((ref) => ref.update(stamp).catch((e) => { if (e.code !== 5) console.warn('[payrem] portal token', o.id, e.message); })));
      o.portalToken = token;
    }
    r = payRem.plan(input());
  }
  let sent = 0, already = 0;
  const list = [];
  if (!(await _waOn())) r.send = []; // WhatsApp not in the plan
  for (const m of r.send) {
    try {
      await db().doc(`waOutbox/${m.id}`).create(m.doc);
      await db().doc(`payReminders/${m.outletId}`).set(m.record);
      sent++;
      list.push({ outletId: m.outletId, outletName: m.doc.outletName || '', to: m.to, amount: m.doc.overdueAmount, count: m.record.count });
    } catch (e) {
      if (e.code === 6 || /already exists/i.test(e.message || '')) { already++; continue; } // already sent today
      console.error('[payrem] queue', m.outletId, e.message);
    }
  }
  const lastRun = {
    at: now.toISOString(), reason, overdue: r.overdue, amount: Math.round(r.amount * 100) / 100,
    sent, already, skipped: r.skipped, list: list.slice(0, 20),
  };
  await PAYREM_CFG().set({ lastRunDay: local.day, lastRun }, { merge: true });
  console.log('[payrem]', JSON.stringify({ ...lastRun, list: list.length }));
  return lastRun;
}

exports.paymentRemindersHourly = functions.pubsub.schedule('every 60 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const snap = await PAYREM_CFG().get();
  const cfg = snap.exists ? snap.data() : null;
  if (!payRem.runDue(cfg, LOC.parts(new Date()))) return null;
  await _sendPaymentReminders(cfg, 'schedule');
  return null;
});

exports.paymentRemindersRunNow = functions.firestore.document(`${erp.erpCol('config')}/paymentReminders`).onUpdate(async (change) => {
  const before = change.before.data() || {}, after = change.after.data() || {};
  if (!after.runNowAt || after.runNowAt === before.runNowAt) return null;
  try { await _sendPaymentReminders(after, 'manual'); }
  catch (e) { await change.after.ref.set({ lastRun: { at: new Date().toISOString(), reason: 'manual', error: e.message } }, { merge: true }); }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// CUSTOMER PORTAL — /customer?t=TOKEN (hosting rewrite /api/customer-portal)
// A shop opens its private link (shared by its salesman) and sees its
// orders, payments and balance. The outlet's random portalToken is the
// only key; staff create or reset it in the Sales App.
// ═══════════════════════════════════════════════════════════════
const portal = require('./customer-portal');

// A customer rates a delivery or reports a problem (customer.html, POST
// /api/customer-portal?t=TOKEN, JSON { order, rating, problem, text, photo }).
// Only for the outlet's own order, delivered in the last 14 days, once per
// order. A problem or a low rating opens a case for the department that
// fixes it (functions/delivery-feedback.js) and its heads get a push.
const DFB = require('./delivery-feedback');
async function _deliveryFeedback(req, res, od, outlet, zid) {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const oid = String(b.order || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(oid)) { res.status(400).json({ error: 'Not found.' }); return; }
  const v = DFB.validate(b);
  if (v.error) { res.status(400).json({ error: v.error }); return; }
  const [ro, zo] = await Promise.all([
    db().doc(`orders/${oid}`).get(),
    zid ? db().doc(`zones/${zid}/orders/${oid}`).get().catch(() => null) : null,
  ]);
  const ord = (ro.exists && ro.data()) || (zo && zo.exists && zo.data()) || null;
  if (!ord || ord.outletId !== od.id) { res.status(404).json({ error: 'Not found.' }); return; }
  if (!DFB.canRate(ord, Date.now())) { res.status(400).json({ error: 'This delivery can no longer be rated.' }); return; }
  const driverId = String(ord.deliveredBy || ord.deliveryManId || '');
  const dm = /^[A-Za-z0-9_-]{1,128}$/.test(driverId) ? await db().doc(`users/${driverId}`).get().catch(() => null) : null;
  const e = DFB.entry({ rec: v.rec, order: { ...ord, zoneId: ord.zoneId || zid || '' }, orderId: oid, outlet, outletId: od.id,
    driverName: dm && dm.exists ? dm.data().name : '', nowIso: new Date().toISOString() });
  try {
    await db().doc(`${erp.erpCol('delivery_feedback')}/${oid}`).create(e);
  } catch (err) {
    if (err.code === 6 || /already exists/i.test(err.message || '')) { res.status(409).json({ error: 'Thank you — this delivery is already rated.' }); return; }
    throw err;
  }
  if (e.status === 'open') {
    const roles = (JOBS.DEPARTMENTS[e.dept] || { head: [] }).head;
    const none = { docs: [] };
    const [u, s] = await Promise.all([
      db().collection('users').where('role', 'in', roles).get().catch(() => none),
      db().collection(erp.erpCol('users')).where('role', 'in', roles).get().catch(() => none),
    ]);
    const to = [...new Set([...u.docs, ...s.docs].filter((d) => { const p = d.data(); return (!p.status || p.status === 'active') && p.active !== false; }).map((d) => d.id))];
    const a = DFB.alertText(e);
    if (to.length) await _sendPush(await _aaTokens(to), a.title, a.body, { screen: 'deliveryCases', type: 'delivery_case', notifId: `dc-${oid}` }).catch(() => {});
  }
  res.json({ ok: true, case: e.status === 'open' });
}

// The customer agrees to an urgent delivery's quoted charge, or says no
// (customer.html, POST { action: 'urgent', order, answer, reason }). The ERP
// order is the one that changes (erpOrderToApp copies it to the app order);
// the Distribution In-charge gets a push either way.
const URGD = require('./urgent-delivery');
async function _urgentAnswer(req, res, od, zid) {
  const b = req.body || {};
  const oid = String(b.order || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(oid)) { res.status(400).json({ error: 'Not found.' }); return; }
  const [ro, zo] = await Promise.all([
    db().doc(`orders/${oid}`).get(),
    zid ? db().doc(`zones/${zid}/orders/${oid}`).get().catch(() => null) : null,
  ]);
  const ord = (ro.exists && ro.data()) || (zo && zo.exists && zo.data()) || null;
  if (!ord || ord.outletId !== od.id) { res.status(404).json({ error: 'Not found.' }); return; }
  const q = await db().collection(erp.erpCol('orders')).where('appDocId', '==', oid).limit(1).get();
  if (q.empty) { res.status(404).json({ error: 'Not found.' }); return; }
  const ref = q.docs[0].ref;
  const nowIso = new Date().toISOString();
  let done = null;
  try {
    done = await db().runTransaction(async (tx) => {
      const s = await tx.get(ref);
      const e = s.data() || {};
      if (!URGD.canRespond(e)) throw Object.assign(new Error('This quote is no longer open.'), { http: 409 });
      if (Math.round(Number(b.charge) * 100) !== Math.round(Number(e.urgentCharge) * 100)) throw Object.assign(new Error('The charge has changed. Refresh the page to see it.'), { http: 409 });
      const r = URGD.respond(String(b.answer || ''), b.reason, nowIso);
      if (r.error) throw Object.assign(new Error(r.error), { http: 400 });
      tx.update(ref, { ...r.patch, updatedAt: nowIso });
      return { ...e, ...r.patch };
    });
  } catch (err) {
    if (err.http) { res.status(err.http).json({ error: err.message }); return; }
    throw err;
  }
  const roles = (JOBS.DEPARTMENTS.distribution || { head: [] }).head;
  const none = { docs: [] };
  const [u, s] = await Promise.all([
    db().collection('users').where('role', 'in', roles).get().catch(() => none),
    db().collection(erp.erpCol('users')).where('role', 'in', roles).get().catch(() => none),
  ]);
  const to = [...new Set([...u.docs, ...s.docs].filter((d) => { const p = d.data(); return (!p.status || p.status === 'active') && p.active !== false; }).map((d) => d.id))];
  const a = URGD.answerAlert(done);
  if (to.length) await _sendPush(await _aaTokens(to), a.title, a.body, { screen: 'urgentDeliveries', type: 'urgent_delivery', notifId: `ug-${oid}` }).catch(() => {});
  res.json({ ok: true, state: done.urgentState });
}

exports.customerPortal = functions.https.onRequest(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  // POST: the customer rates a delivery or reports a problem (functions/delivery-feedback.js).
  if (req.method !== 'GET' && req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const t = String(req.query.t || '');
  if (!portal.isValidToken(t)) { res.status(404).json({ error: 'This link is not valid.' }); return; }
  try {
    // Most outlets have a root copy; some exist only in their zone.
    let od = null, zid = null;
    const os = await db().collection('outlets').where('portalToken', '==', t).limit(1).get();
    if (!os.empty) od = os.docs[0];
    else {
      for (const z of (await db().collection('zones').get()).docs) {
        const zs = await db().collection(`zones/${z.id}/outlets`).where('portalToken', '==', t).limit(1).get();
        if (!zs.empty) { od = zs.docs[0]; zid = z.id; break; }
      }
    }
    if (!od) { res.status(404).json({ error: 'This link is not valid any more — ask your salesman for a new one.' }); return; }
    const outlet = od.data();
    zid = zid || outlet._zoneId || outlet.zoneId || null;
    if (req.method === 'POST' && req.body && req.body.action === 'urgent') { await _urgentAnswer(req, res, od, zid); return; }
    if (req.method === 'POST') { await _deliveryFeedback(req, res, od, outlet, zid); return; }
    // One order's delivery photo (?pod=orderDocId): only for this outlet's own order.
    const pod = String(req.query.pod || '');
    if (pod) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(pod)) { res.status(400).json({ error: 'Not found.' }); return; }
      const [ro, zo, proof] = await Promise.all([
        db().doc(`orders/${pod}`).get(),
        zid ? db().doc(`zones/${zid}/orders/${pod}`).get().catch(() => null) : null,
        db().doc(`deliveryProofs/${pod}`).get(),
      ]);
      const ord = (ro.exists && ro.data()) || (zo && zo.exists && zo.data()) || null;
      if (!ord || ord.outletId !== od.id || !proof.exists) { res.status(404).json({ error: 'No delivery photo for this order.' }); return; }
      const p = proof.data();
      const photo = typeof p.photo === 'string' && p.photo.startsWith('data:image/') ? p.photo : '';
      const signature = typeof p.signature === 'string' && p.signature.startsWith('data:image/') ? p.signature : '';
      res.json({ photo, signature, receiverName: String(p.receiverName || ''), at: String(p.at || ''), by: String(p.deliveredByName || '') });
      return;
    }
    // The statement of account (?stmt=YYYY-MM or FROM_TO, functions/statement.js).
    if (req.query.stmt != null) {
      const today = _todayLocal();
      const { from, to } = STMT.parsePeriod(String(req.query.stmt || ''), today);
      const r = await _stmtOne(od.id, outlet, from, to);
      res.json({ from, to, closing: r.s.closing, due: r.s.due, html: r.html });
      return;
    }
    // One payment receipt (?rcpt=collectionDocId, js/receipts.js): only this outlet's own payment.
    const rcpt = String(req.query.rcpt || '');
    if (rcpt) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(rcpt)) { res.status(400).json({ error: 'Not found.' }); return; }
      const [rc, zc] = await Promise.all([
        db().doc(`collections/${rcpt}`).get(),
        zid ? db().doc(`zones/${zid}/collections/${rcpt}`).get().catch(() => null) : null,
      ]);
      const c = (rc.exists && rc.data()) || (zc && zc.exists && zc.data()) || null;
      if (!c || c.outletId !== od.id) { res.status(404).json({ error: 'No receipt found.' }); return; }
      const r = RCPT.paymentReceipt(c, { company: await _companyForMessages(), outletName: outlet.name });
      res.json({ no: r.no, html: RCPT.paymentHtml(r) });
      return;
    }
    // The signed and chopped invoice copy (?signed=orderDocId): only this outlet's own invoice.
    const signedId = String(req.query.signed || '');
    if (signedId) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(signedId)) { res.status(400).json({ error: 'Not found.' }); return; }
      const [sc, sf] = await Promise.all([db().doc(`signedInvoices/${signedId}`).get(), db().doc(`signedInvoices/${signedId}/files/photo`).get()]);
      const sd = sc.exists ? sc.data() : null;
      const photo = sf.exists ? String(sf.data().photo || '') : '';
      if (!sd || sd.outletId !== od.id || sd.missing || !photo.startsWith('data:image/')) { res.status(404).json({ error: 'No signed copy for this invoice.' }); return; }
      res.json({ photo, orderNo: String(sd.orderId || ''), at: String(sd.at || ''), by: String(sd.byName || '') });
      return;
    }
    // Live delivery (?live=orderDocId, functions/delivery-eta.js): where the
    // driver is and about when, only for this outlet's own order on its way.
    const live = String(req.query.live || '');
    if (live) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(live)) { res.status(400).json({ error: 'Not found.' }); return; }
      const [ro, zo] = await Promise.all([
        db().doc(`orders/${live}`).get(),
        zid ? db().doc(`zones/${zid}/orders/${live}`).get().catch(() => null) : null,
      ]);
      const ord = (ro.exists && ro.data()) || (zo && zo.exists && zo.data()) || null;
      if (!ord || ord.outletId !== od.id) { res.status(404).json({ error: 'Not found.' }); return; }
      const dm = ord.status === 'In Transit' && /^[A-Za-z0-9_-]{1,128}$/.test(ord.deliveryManId || '') ? await db().doc(`users/${ord.deliveryManId}`).get().catch(() => null) : null;
      res.json({ orderNo: String(ord.invoiceNo || ord.id || ''), ...ETA.live({ order: ord, driver: dm && dm.exists ? dm.data() : null, outlet, now: Date.now() }) });
      return;
    }
    const repId = outlet.assignedRepId || outlet.assignedTo || outlet.repId || outlet.createdBy || '';
    // Root and zone copies share ids: merge both, root first.
    const both = async (col) => {
      const lists = await Promise.all([
        db().collection(col).where('outletId', '==', od.id).get(),
        zid ? db().collection(`zones/${zid}/${col}`).where('outletId', '==', od.id).get().catch(() => ({ docs: [] })) : { docs: [] },
      ]);
      const seen = new Set();
      return { docs: lists.flatMap((l) => l.docs).filter((d) => !seen.has(d.id) && seen.add(d.id)) };
    };
    const [ords, cols, co, erpCo, rep, shopCfg, fbs, signs] = await Promise.all([
      both('orders'),
      both('collections'),
      db().doc('config/company').get().catch(() => null),
      db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null),
      repId ? db().doc(`users/${repId}`).get().catch(() => null) : null,
      _shopCfg().catch(() => null),
      db().collection(erp.erpCol('delivery_feedback')).where('outletId', '==', od.id).get().catch(() => ({ docs: [] })),
      // Which invoices have a signed copy (the details; the photos are fetched one by one).
      db().collection('signedInvoices').where('outletId', '==', od.id).get().catch(() => ({ docs: [] })),
    ]);
    const signed = new Set(signs.docs.filter((d) => d.data().missing !== true).map((d) => d.id));
    const feedback = {};
    for (const d of fbs.docs) feedback[d.id] = Number(d.data().rating) || 0;
    // The ERP's company profile (name, phone, logo) wins over the app's.
    const company = { ...(co && co.exists ? co.data() : {}), ...(erpCo && erpCo.exists ? erpCo.data() : {}) };
    const r = rep && rep.exists ? rep.data() : null;
    res.json(portal.buildCustomerPortal({
      outlet,
      orders: ords.docs.map((d) => ({ _docId: d.id, ...d.data() })),
      collections: cols.docs.map((d) => ({ _docId: d.id, ...d.data() })),
      signed,
      company,
      salesman: r && ['sales_rep', 'admin', 'sub_admin', 'super_admin'].includes(r.role) && r.active !== false ? { name: r.name, phone: r.phone } : null,
      // "Order again" opens the website (only when it takes orders).
      shopUrl: shopCfg && shopCfg.enabled && shopCfg.ordersEnabled !== false ? (shopCfg.shopUrl || (shopCfg.projectId === 'stfreshperak' ? shop.SHOP_URL : '')) : '',
      feedback,
    }));
  } catch (e) {
    console.error('[customerPortal]', e);
    res.status(500).json({ error: 'Something went wrong. Please try again later.' });
  }
});

// ═══════════════════════════════════════════════════════════════
// ONLINE SHOP LINK — stfreshmart.my (Firebase project stfreshperak)
// The ERP feeds the shop its products, photos, prices (+ markup %) and
// sellable stock; shop orders come back as Sales App orders (source
// 'shop') and their status goes back to the shop. Settings and the last
// result live in stsb_config/shopSync (ERP → Settings → Online shop).
//
// No key is stored anywhere: the shop project grants this project's
// functions service account (stfm-sales@appspot.gserviceaccount.com) the
// "Cloud Datastore User" role, and the second app below uses that.
// ═══════════════════════════════════════════════════════════════
const shop = require('./shop-sync');
const SHOP_CFG = () => db().doc(`${erp.erpCol('config')}/shopSync`);
// Shop orders newer than this are checked for import / counted as held.
const SHOP_PULL_WINDOW_MS = 2 * 24 * 3600 * 1000;
const SHOP_HOLD_WINDOW_MS = 30 * 60 * 1000;

async function _shopCfg() {
  const s = await SHOP_CFG().get();
  return { ...shop.DEFAULT_CONFIG, ...(s.exists ? s.data() : {}) };
}

function _shopApp(projectId) {
  const name = `shop-${projectId}`;
  return admin.apps.find(a => a && a.name === name) || admin.initializeApp({ projectId }, name);
}
const _shopDb = (projectId) => _shopApp(projectId).firestore();

async function _shopStatus(patch) {
  await SHOP_CFG().set({ status: { at: new Date().toISOString(), ...patch } }, { merge: true });
}

// Pieces in recent shop orders the ERP has not imported yet, by shop SKU.
async function _shopHeld(sdb, cfg) {
  const since = admin.firestore.Timestamp.fromMillis(Date.now() - SHOP_HOLD_WINDOW_MS);
  const snap = await sdb.collection('orders').where('createdAt', '>=', since).get();
  return shop.pendingShopReservations(snap.docs.map(d => d.data()).filter(o => shop.shouldImport(o, cfg)));
}

async function _inventoryById() {
  const snap = await db().collection(erp.erpCol('inventory')).get();
  const list = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return { index: ctl.inventoryIndex(list), byId: Object.fromEntries(list.map(v => [v.id, v])) };
}

// Writes the given ERP products to the shop (only those that changed).
// `removedIds` are ERP products that no longer exist: hidden in the shop.
async function _pushShopProducts(cfg, products, removedIds = [], inv = null) {
  const sdb = _shopDb(cfg.projectId);
  const nowIso = new Date().toISOString();
  inv = inv || await _inventoryById();
  const held = await _shopHeld(sdb, cfg);
  const writes = [];
  const restocked = {};
  const refs = products.map(p => sdb.doc(`products/${shop.shopSku(p)}`));
  const memberRefs = products.map(p => sdb.doc(`memberPrices/${shop.shopSku(p)}`));
  const wholesaleRefs = products.map(p => sdb.doc(`wholesalePrices/${shop.shopSku(p)}`));
  const [cur, curMember, curWholesale] = refs.length
    ? await Promise.all([sdb.getAll(...refs), sdb.getAll(...memberRefs), sdb.getAll(...wholesaleRefs)]) : [[], [], []];
  products.forEach((p, i) => {
    const sku = shop.shopSku(p);
    const stock = Math.max(0, shop.availableStock(p, inv.index, inv.byId) - (held[sku] || 0));
    // A product the shop added itself under the same SKU is taken over.
    const c = cur[i].exists ? cur[i].data() : null;
    // Prices set on the website (its Excel import) stay; see keepShopPrice.
    // Visitor slabs set in the ERP replace the website's own (withVisitorSlabs).
    const next = shop.withVisitorSlabs(shop.keepShopPrice(shop.shopProduct(p, stock, cfg, nowIso), c), c, p);
    if (!shop.sameShopProduct(c, next)) writes.push([refs[i], next]);
    // Out of stock on the shop until now: people waiting are told (below).
    if (c && !(Number(c.stock) > 0) && next.stock > 0) restocked[sku] = next.name || sku;
    // Registered and wholesale customers' price lists (piece, carton, slabs),
    // readable only by those customers. A piece price set on the website stays.
    const lists = shop.priceListDocs(p, cfg);
    const cm = curMember[i].exists ? curMember[i].data() : null;
    const mUpd = shop.priceListUpdate(cm, lists.member, nowIso);
    if (mUpd) writes.push([memberRefs[i], mUpd]);
    const cw = curWholesale[i].exists ? curWholesale[i].data() : null;
    const wUpd = shop.priceListUpdate(cw, lists.wholesale, nowIso);
    if (wUpd) writes.push([wholesaleRefs[i], wUpd]);
  });
  if (removedIds.length) {
    const gone = await sdb.collection('products').where('erpProductId', 'in', removedIds.slice(0, 30)).get();
    gone.docs.forEach(d => { if (d.data().status !== 'hidden' || d.data().stock) writes.push([d.ref, shop.removedShopProduct(nowIso)]); });
  }
  for (let i = 0; i < writes.length; i += 400) {
    const b = sdb.batch();
    writes.slice(i, i + 400).forEach(([ref, data]) => b.set(ref, data, { merge: true }));
    await b.commit();
  }
  if (Object.keys(restocked).length) await _sendBackInStock(sdb, restocked);
  return writes.length;
}

// Shop "Notify me" requests for products just back in stock: queue a
// WhatsApp message each (once per request) and mark them sent. Waits when
// WhatsApp is switched off (ERP → Settings → WhatsApp).
async function _sendBackInStock(sdb, restocked) {
  try {
    const cfgSnap = await db().doc(`${erp.erpCol('config')}/whatsapp`).get();
    const cfg = cfgSnap.exists ? cfgSnap.data() : {};
    if (!cfg.enabled) return;
    const skus = Object.keys(restocked);
    const now = new Date().toISOString();
    for (let i = 0; i < skus.length; i += 30) {
      const q = await sdb.collection('stockAlerts').where('sku', 'in', skus.slice(i, i + 30)).where('status', '==', 'waiting').limit(300).get();
      const alerts = q.docs.map((d) => ({ id: d.id, ...d.data() }));
      if (!(await _waOn())) break; // WhatsApp not in the plan: the alerts keep waiting
      for (const m of wa.backInStockDocs({ cfg, alerts, names: restocked, now })) {
        await db().doc(`waOutbox/${m.id}`).create(m.doc).catch((e) => { if (e.code !== 6) throw e; });
        await sdb.doc(`stockAlerts/${m.alertId}`).update({ status: 'sent', sentAt: now });
      }
    }
  } catch (e) {
    console.warn('[shop] back in stock', e.message);
  }
}

async function _fullShopSync(cfg, reason) {
  const sdb = _shopDb(cfg.projectId);
  const [prods, inv, shopSnap] = await Promise.all([
    db().collection('products').get(), _inventoryById(),
    sdb.collection('products').where('erpManaged', '==', true).get(),
  ]);
  // Photos the shop has for ERP products without one (also those added
  // before the shop told the ERP about new photos).
  const erpById = Object.fromEntries(prods.docs.map(d => [d.id, d.data()]));
  for (const d of shopSnap.docs) {
    if (shx.photoFromShop(erpById[d.data().erpProductId] || null, d.data()) && await _giveErpPhoto(d))
      erpById[d.data().erpProductId] = { ...erpById[d.data().erpProductId], photo: d.data().imageUrl };
  }
  const products = prods.docs.map(d => ({ id: d.id, ...d.data(), ...(erpById[d.id] && erpById[d.id].photo ? { photo: erpById[d.id].photo } : {}) }));
  const ids = new Set(products.map(p => p.id));
  const removed = [...new Set(shopSnap.docs.map(d => d.data().erpProductId).filter(id => id && !ids.has(id)))];
  let changed = await _pushShopProducts(cfg, products, [], inv);
  for (let i = 0; i < removed.length; i += 30) changed += await _pushShopProducts(cfg, [], removed.slice(i, i + 30), inv);
  changed += await _pushCustomerPrices(cfg, null, products);
  await _shopStatus({ ok: true, reason, products: products.length, changed, hidden: removed.length, error: '' });
  return changed;
}

// Customer price lists → the website: customerPrices/{outlet}__{sku}
// ({outletId, sku, price, ctnPrice, listName}), read only by that outlet's
// shop account; checkout (createOrder) charges the lowest price. Only
// products a list makes cheaper get a doc; the rest are removed.
const _cpId = (outletId, sku) => `${String(outletId).replace(/[^A-Za-z0-9_-]/g, '_')}__${sku}`.slice(0, 1400);
async function _pushCustomerPrices(cfg, outletIds = null, onlyProducts = null) {
  const lists = (await db().collection(erp.erpCol('price_lists')).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const outlets = outletIds || [...new Set(lists.filter(PL.isActive).flatMap((l) => (l.outletIds || []).map(String)))];
  if (!outlets.length) return 0;
  const products = onlyProducts || (await db().collection('products').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const skus = new Set(products.map((p) => shop.shopSku(p)));
  const mins = await _minPrices(products.map((p) => p.id));
  const zoneCache = {};
  const zoned = async (zid) => {
    if (!zid) return products;
    if (!zoneCache[zid]) {
      const ov = Object.fromEntries((await db().collection(`zones/${zid}/productOverrides`).get()).docs.map((d) => [d.id, d.data()]));
      zoneCache[zid] = products.map((p) => (ov[p.id] && ov[p.id].price != null ? { ...p, price: ov[p.id].price } : p));
    }
    return zoneCache[zid];
  };
  const sdb = _shopDb(cfg.projectId);
  const nowIso = new Date().toISOString();
  let writes = 0;
  for (const outletId of outlets) {
    const outlet = await _loadOutlet(outletId, '');
    const prods = await zoned(outlet.zoneId || outlet._zoneId || '');
    const want = PL.pricesFor(lists, outletId, prods, mins);
    const desired = {};
    for (const p of prods) {
      const cp = want[p.id];
      if (!cp) continue;
      const sku = shop.shopSku(p);
      desired[_cpId(outletId, sku)] = { outletId: String(outletId), sku, price: cp.price, ctnPrice: cp.ctnPrice, listName: cp.listName };
    }
    const cur = await sdb.collection('customerPrices').where('outletId', '==', String(outletId)).get();
    const batch = [];
    const have = new Set();
    cur.docs.forEach((d) => {
      have.add(d.id);
      const x = d.data();
      if (onlyProducts && !skus.has(x.sku)) return;
      const w = desired[d.id];
      if (!w) batch.push([d.ref, null]);
      else if (w.price !== x.price || w.ctnPrice !== x.ctnPrice || w.listName !== x.listName) batch.push([d.ref, { ...w, updatedAt: nowIso }]);
    });
    for (const [id, w] of Object.entries(desired)) if (!have.has(id)) batch.push([sdb.doc(`customerPrices/${id}`), { ...w, updatedAt: nowIso }]);
    for (let i = 0; i < batch.length; i += 400) {
      const b = sdb.batch();
      batch.slice(i, i + 400).forEach(([ref, data]) => (data ? b.set(ref, data) : b.delete(ref)));
      await b.commit();
    }
    writes += batch.length;
  }
  return writes;
}

// A price list changed: the website prices of the outlets on it (before and after).
exports.shopSyncPriceList = functions.firestore.document(`${erp.erpCol('price_lists')}/{listId}`).onWrite(async (change) => {
  const cfg = await _shopCfg();
  if (!cfg.enabled) return null;
  const ids = new Set([...((change.before.exists && change.before.get('outletIds')) || []), ...((change.after.exists && change.after.get('outletIds')) || [])].map(String));
  try { if (ids.size) await _pushCustomerPrices(cfg, [...ids]); }
  catch (e) { console.error('[ERP→shop] price list', e.message); await _shopStatus({ ok: false, error: `Price list: ${e.message}` }); }
  return null;
});

// Shop orders → Sales App orders. Idempotent: the app order id is fixed per
// shop order, and the shop order is marked only after the app order exists.
async function _importShopOrders(cfg) {
  const sdb = _shopDb(cfg.projectId);
  const since = admin.firestore.Timestamp.fromMillis(Date.now() - SHOP_PULL_WINDOW_MS);
  const snap = await sdb.collection('orders').where('createdAt', '>=', since).get();
  const todo = snap.docs.filter(d => shop.shouldImport(d.data(), cfg));
  let imported = 0;
  let phoneIdx = null; // outlets by mobile number, loaded once when a guest order needs it
  for (const d of todo) {
    try {
      const o = d.data();
      const skus = [...new Set((o.items || []).map(it => String(it.sku || '').trim().toUpperCase()).filter(Boolean))];
      const sp = skus.length ? await sdb.getAll(...skus.map(s => sdb.doc(`products/${s}`))) : [];
      const shopProducts = Object.fromEntries(sp.filter(s => s.exists).map(s => [s.id, s.data()]));
      // A logged-in registered customer orders for their outlet.
      let outlet = null;
      if (o.customerUid) {
        const u = await sdb.doc(`users/${o.customerUid}`).get();
        const oid = u.exists && u.data().role === 'customer' ? u.data().erpOutletId : '';
        if (oid) outlet = await _outletAnywhere(oid);
      }
      // Who looks after this customer: their outlet's salesman, or for a
      // guest the salesman of the outlet with the same mobile number.
      let salesman = null;
      if (outlet) {
        salesman = { id: shop.outletSalesmanId(outlet), by: 'account' };
      } else {
        phoneIdx = phoneIdx || shop.outletPhoneIndex(await _allOutlets());
        const m = shop.matchOutletByPhone(phoneIdx, o.customer && o.customer.phone);
        if (m) salesman = { id: m.salesmanId, by: 'phone', outletId: m.outlet.id, outletName: m.outlet.name || '' };
      }
      if (salesman && salesman.id) {
        const r = await db().doc(`users/${salesman.id}`).get().catch(() => null);
        salesman.name = r && r.exists ? (r.data().name || '') : '';
      }
      const appOrder = shop.appOrderFromShop({ shopOrderId: d.id, order: o, shopProducts, nowMs: Date.now(), outlet, salesman });
      const appRef = db().doc(`orders/shop_${d.id}`);
      await appRef.create({ ...appOrder, createdAt: FieldValue.serverTimestamp() }).catch((e) => {
        if (e.code !== 6) throw e; // ALREADY_EXISTS: imported before, mark the shop order below
      });
      // The ERP now holds the stock, so the shop's own reservation is
      // consumed (no expiry, no second release).
      const cancelledMeanwhile = await sdb.runTransaction(async (tx) => {
        const cur = await tx.get(d.ref);
        if (!cur.exists || cur.data().erpOrderId) return false;
        if (cur.data().status === 'Cancelled') {
          tx.update(d.ref, { erpOrderId: appOrder.id, erpImportedAt: new Date().toISOString() });
          return true;
        }
        tx.update(d.ref, {
          erpOrderId: appOrder.id, erpImportedAt: new Date().toISOString(), erpStatus: appOrder.status,
          status: 'Accepted', stockReserved: false, stockDeducted: true,
          reservationExpiresAt: FieldValue.delete(),
        });
        tx.set(sdb.collection('orderStatusHistory').doc(), {
          orderId: d.id, from: cur.data().status, to: 'Accepted', changedBy: 'erp', actorRole: 'system',
          reason: `Sent to the ERP as ${appOrder.id}`, at: FieldValue.serverTimestamp(),
        });
        return false;
      });
      // Cancelled in the shop while it was being imported: release the ERP stock too.
      if (cancelledMeanwhile) await appRef.update({ status: 'Cancelled', cancelledAt: new Date().toISOString(), cancelledBy: 'Online shop' });
      imported++;
      console.log(`[shop→ERP] ${d.id} → ${appOrder.id}`);
    } catch (e) {
      console.error(`[shop→ERP] ${d.id} failed:`, e.message);
      await _shopStatus({ ok: false, error: `Order ${d.id}: ${e.message}` }).catch(() => {});
    }
  }
  return imported;
}

exports.shopPullOrders = functions.pubsub.schedule('every 2 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = await _shopCfg();
  if (!cfg.enabled) return null;
  if (cfg.ordersEnabled !== false) {
    try { await _importShopOrders(cfg); }
    catch (e) { console.error('[shop→ERP]', e.message); await _shopStatus({ ok: false, error: e.message }); }
  }
  await _importShopExtras(cfg);
  return null;
});

// ── The shop's extras (functions/shop-extras.js): stock changes asked for
// in its admin, its chats and business sign-ups. Fetched with the orders
// (every 2 minutes, and at once when the shop pings).
const shx = require('./shop-extras');
const SHOP_CHATS = () => db().collection('shopChats');
const SHOP_SIGNUPS = () => db().collection('shopSignups');
const _iso = (t) => (t && typeof t.toDate === 'function' ? t.toDate().toISOString() : new Date().toISOString());

async function _importShopExtras(cfg) {
  const sdb = _shopDb(cfg.projectId);
  const parts = [['stock', _importShopStockRequests], ['chats', _importShopChats], ['signups', _importShopSignups], ['photos', _importShopPhotos], ['problems', _importShopProblems],
    ['credit', _publishShopCredits], ['reorder', (s) => _sendShopReorderNudges(s, cfg)]];
  for (const [name, run] of parts) {
    try { await run(sdb); }
    catch (e) { console.error(`[shop ${name}]`, e.message); await _shopStatus({ ok: false, error: `Shop ${name}: ${e.message}` }).catch(() => {}); }
  }
}

// Stock changes for ERP products, asked for in the shop's admin → the ERP's
// stock requests (posted, or held for approval, by erpStockRequest above);
// the outcome is written back to the shop.
async function _importShopStockRequests(sdb) {
  const nowIso = new Date().toISOString();
  const fresh = await sdb.collection('erpStockRequests').where('status', '==', 'new').limit(50).get();
  if (!fresh.empty) {
    const inv = await _inventoryById();
    for (const d of fresh.docs) {
      const r = d.data();
      const p = r.erpProductId ? await db().doc(`products/${r.erpProductId}`).get() : null;
      const out = shx.erpStockRequest(r, d.id, shx.invIdFor(p && p.exists ? p.data() : null, inv.index), nowIso);
      if (out.error) { await d.ref.update({ status: 'failed', error: out.error, erpAt: nowIso }); continue; }
      const erpId = `shop_${d.id}`;
      await db().doc(`${erp.erpCol('stock_requests')}/${erpId}`).create(out.request).catch((e) => { if (e.code !== 6) throw e; });
      await d.ref.update({ status: 'sent', erpRequestId: erpId, erpAt: nowIso });
    }
  }
  // Outcome of those still open (posted, waiting for approval, turned down).
  const open = await sdb.collection('erpStockRequests').where('status', 'in', ['sent', 'pending_approval']).limit(100).get();
  for (const d of open.docs) {
    const e = await db().doc(`${erp.erpCol('stock_requests')}/${d.data().erpRequestId || `shop_${d.id}`}`).get();
    const patch = shx.shopRequestPatch(e.exists ? e.data() : null);
    if (patch && patch.status !== d.data().status) await d.ref.update({ ...patch, erpAt: nowIso });
  }
}

// Photos added in the shop to ERP products (the shop flags them): used when
// the ERP product has none, so the Sales App, RsPOS and WhatsApp show them.
async function _giveErpPhoto(shopDoc) {
  const sp = shopDoc.data();
  const ref = db().doc(`products/${sp.erpProductId}`);
  const cur = sp.erpProductId ? await ref.get() : null;
  const url = shx.photoFromShop(cur && cur.exists ? cur.data() : null, sp);
  if (url) {
    await ref.update({ photo: url, photoFrom: 'shop', photoFromShopAt: new Date().toISOString() });
    console.log(`[shop photo] ${sp.sku} → ERP ${sp.erpProductId}`);
  }
  return !!url;
}
async function _importShopPhotos(sdb) {
  const snap = await sdb.collection('products').where('photoForErp', '==', true).limit(50).get();
  for (const d of snap.docs) {
    await _giveErpPhoto(d);
    await d.ref.update({ photoForErp: false });
  }
}

// ── Account credit on the online shop (functions/shop-credit.js) ──
// A change that can move an outlet's credit marks it; every 2 minutes, with
// the shop's extras, the marked outlets that have a shop account get their
// credit written to the shop (customerCredit/{outletId}). Once a day every
// shop account is marked, to catch anything missed.
const SCR = require('./shop-credit');
const CREDIT_DIRTY = () => db().collection(erp.erpCol('shop_credit_dirty'));
const _markShopCredit = (outletId, why) => (outletId && /^[A-Za-z0-9_-]{1,100}$/.test(String(outletId))
  ? CREDIT_DIRTY().doc(String(outletId)).set({ at: new Date().toISOString(), why: String(why || '') }).catch((e) => console.warn('[shop credit] mark', e.message))
  : Promise.resolve());

async function _publishShopCredits(sdb) {
  const nowIso = new Date().toISOString();
  // Once a day: every shop account with an ERP outlet.
  const sweepRef = db().doc(`${erp.erpCol('config')}/shop_credit`);
  const sweep = await sweepRef.get();
  if (!sweep.exists || Date.parse(sweep.data().sweptAt || 0) < Date.now() - 24 * 3600e3) {
    await sweepRef.set({ sweptAt: nowIso }, { merge: true });
    const accounts = await sdb.collection('users').where('role', '==', 'customer').select('erpOutletId').get();
    const ids = [...new Set(accounts.docs.map((d) => String(d.data().erpOutletId || '')).filter(Boolean))];
    for (const id of ids) await _markShopCredit(id, 'daily');
  }
  const marked = await CREDIT_DIRTY().orderBy('at').limit(25).get();
  const today = LOC.dayStr(new Date());
  for (const d of marked.docs) {
    const outletId = d.id;
    try {
      const account = await sdb.collection('users').where('erpOutletId', '==', outletId).limit(1).get();
      const ref = sdb.doc(`customerCredit/${outletId}`);
      if (account.empty) { await ref.delete().catch(() => {}); await d.ref.delete(); continue; }
      const [data, outletSnap] = await Promise.all([_stmtData(outletId), db().doc(`outlets/${outletId}`).get()]);
      const outlet = outletSnap.exists ? outletSnap.data() : {};
      const statement = STMT.build({ ...data, outlet, from: today, to: today });
      const out = SCR.creditDoc({ statement, orders: data.orders, creditNotes: data.creditNotes, nowIso });
      // Whether checkout may offer cash on delivery (same checks as a new order's credit hold).
      const [owing, flags, stop] = await Promise.all([
        _owing(outletId, outlet, ''),
        _payFlags(outletId),
        db().doc(`${erp.erpCol('supply_stops')}/${outletId}`).get().catch(() => null),
      ]);
      out.account = SCR.accountStatus({ outlet, ...owing, ...flags, stopped: !!(stop && stop.exists && SS.orderHold(stop.data(), 0)) });
      await sdb.runTransaction(async (tx) => {
        const cur = await tx.get(ref);
        tx.set(ref, { ...out, outletId, pending: SCR.stillPending(cur.exists ? cur.data().pending : {}, data.orders) });
      });
      // Marked again while this ran: leave it for the next round.
      await db().runTransaction(async (tx) => {
        const again = await tx.get(d.ref);
        if (again.exists && again.data().at === d.data().at) tx.delete(d.ref);
      });
    } catch (e) { console.error('[shop credit]', outletId, e.message); }
  }
}

exports.shopCreditFromNotes = functions.firestore.document(`${erp.erpCol('credit_notes')}/{id}`).onWrite((ch) =>
  _markShopCredit((ch.after.exists ? ch.after.data() : ch.before.data()).outletId, 'credit_note'));
exports.shopCreditFromPayments = functions.firestore.document(`${erp.erpCol('collections')}/{id}`).onWrite((ch) =>
  _markShopCredit((ch.after.exists ? ch.after.data() : ch.before.data()).outletId, 'payment'));
exports.shopCreditFromWriteOffs = functions.firestore.document(`${erp.erpCol('writeoffs')}/{id}`).onWrite((ch) =>
  _markShopCredit((ch.after.exists ? ch.after.data() : ch.before.data()).outletId, 'write_off'));
// What checkout may offer (SCR.accountStatus): a supply stop, a late-payer or
// broken-promise hold, or the outlet's credit settings changing.
exports.shopCreditFromStops = functions.firestore.document(`${erp.erpCol('supply_stops')}/{id}`).onWrite((ch, ctx) =>
  _markShopCredit(ctx.params.id, 'supply_stop'));
exports.shopCreditFromPayHabits = functions.firestore.document(`${erp.erpCol('pay_habits')}/{id}`).onWrite((ch, ctx) =>
  (SCR.holdMoves(ch.before.exists ? ch.before.data() : null, ch.after.exists ? ch.after.data() : null) ? _markShopCredit(ctx.params.id, 'late_payer') : null));
exports.shopCreditFromPromises = functions.firestore.document(`${erp.erpCol('promise_holds')}/{id}`).onWrite((ch, ctx) =>
  (SCR.holdMoves(ch.before.exists ? ch.before.data() : null, ch.after.exists ? ch.after.data() : null) ? _markShopCredit(ctx.params.id, 'promises') : null));
exports.shopCreditFromOutlets = functions.firestore.document('outlets/{id}').onUpdate((ch, ctx) =>
  (SCR.termsMove(ch.before.data(), ch.after.data()) ? _markShopCredit(ctx.params.id, 'outlet_terms') : null));
exports.shopCreditFromOrders = functions.firestore.document(`${erp.erpCol('orders')}/{id}`).onWrite(async (ch) => {
  const before = ch.before.exists ? ch.before.data() : null, after = ch.after.exists ? ch.after.data() : null;
  if (!SCR.orderMoves(before, after)) return null;
  await _markShopCredit((after || {}).outletId, 'order');
  if (before && after && before.outletId && before.outletId !== after.outletId) await _markShopCredit(before.outletId, 'order');
  return null;
});

// ── Reorder reminders from the shop (functions/shop-reorder.js): WhatsApp ──
const SRO = require('./shop-reorder');
async function _sendShopReorderNudges(sdb, cfg) {
  const fresh = await sdb.collection('reorderNudges').where('status', '==', 'new').limit(50).get();
  if (fresh.empty) return;
  const waCfg = (await db().doc(`${erp.erpCol('config')}/whatsapp`).get()).data() || {};
  const on = waCfg.enabled && (await _waOn());
  const erpCo = on ? await db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null) : null;
  const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || String(waCfg.senderName || '');
  const shopUrl = cfg.shopUrl || (cfg.projectId === 'stfreshperak' ? shop.SHOP_URL : '');
  const nowIso = new Date().toISOString();
  for (const d of fresh.docs) {
    const n = d.data();
    const to = wa.normPhone(n.phone);
    const link = SRO.reorderLink(shopUrl, n.path);
    if (!on || !to || !link) {
      await d.ref.update({ status: 'skipped', reason: !on ? 'whatsapp off' : !to ? 'no phone' : 'no shop link', at: nowIso });
      continue;
    }
    await db().doc(`waOutbox/shop_reorder_${d.id}`).create({
      to, text: SRO.reorderMessage({ name: n.name, days: n.days, link, company }), event: 'shop_reorder',
      orderId: '', orderNo: '', outletId: '', outletName: String(n.name || '').slice(0, 120),
      status: 'pending', attempts: 0, createdAt: nowIso,
    }).catch((e) => { if (e.code !== 6) throw e; });
    await d.ref.update({ status: 'queued', at: nowIso });
  }
}

// ── Problems customers report on delivered shop orders (functions/shop-problems.js) ──
// New reports → stsb_shop_problems (ERP → Returns); the shop copy becomes
// "received". An admin accepts (a credit for a second admin to approve, or a
// free replacement order) or turns it down; each step goes back to the shop
// and to the customer on WhatsApp.
const SP = require('./shop-problems');
const SHOP_PROBLEMS = () => db().collection(erp.erpCol('shop_problems'));
async function _importShopProblems(sdb) {
  const fresh = await sdb.collection('orderProblems').where('status', '==', 'new').limit(50).get();
  if (fresh.empty) return;
  const nowIso = new Date().toISOString();
  for (const d of fresh.docs) {
    const p = SP.erpProblemDoc(d.data(), d.id, nowIso);
    const created = await SHOP_PROBLEMS().doc(d.id).create(p).then(() => true, (e) => {
      if (e.code !== 6) throw e; // ALREADY_EXISTS: fetched before, mark the shop copy below
      return false;
    });
    await d.ref.update({ status: 'received', erpAt: nowIso });
    if (!created) continue;
    console.log(`[shop problem] ${d.id} ${p.orderRef} ${p.resolution}`);
    try {
      const tokens = await _getAdminTokens(null);
      await _sendPush(tokens, '⚠️ Problem reported on a shop order',
        `${p.customer.name || p.orderRef} · ${p.orderRef} · ${p.lines.map((l) => l.name).join(', ').slice(0, 80)}`,
        { screen: 'returns', type: 'shop_problem' });
    } catch (e) { console.warn('[shop problem] push', e.message); }
  }
}

// The ERP state → the shop copy, and a WhatsApp to the customer when it is decided.
async function _shopProblemOut(id, p, before = {}) {
  const cfg = await _shopCfg();
  if (cfg.enabled && cfg.projectId) {
    const ref = _shopDb(cfg.projectId).doc(`orderProblems/${id}`);
    const cur = await ref.get();
    const patch = cur.exists ? SP.shopPatch(p, cur.data()) : null;
    if (patch) await ref.update({ ...patch, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  }
  if (p.status === before.status || !['done', 'rejected'].includes(p.status)) return;
  try {
    const waCfg = (await db().doc(`${erp.erpCol('config')}/whatsapp`).get()).data() || {};
    const to = wa.normPhone(p.customer && p.customer.phone);
    if (!waCfg.enabled || !to || !(await _waOn())) return;
    const erpCo = await db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null);
    const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || String(waCfg.senderName || '');
    const text = SP.customerMessage(p, company, (v) => LOC.money(v));
    if (!text) return;
    await db().doc(`waOutbox/shop_problem_${id}_${p.status}`).create({
      to, text, event: 'shop_problem', orderId: p.erpOrderId || '', orderNo: p.orderRef || '', outletId: '',
      outletName: (p.customer && p.customer.name) || '', status: 'pending', attempts: 0, createdAt: new Date().toISOString(),
    }).catch((e) => { if (e.code !== 6) throw e; });
  } catch (e) { console.warn('[shop problem] whatsapp', e.message); }
}

// An admin accepted or turned down a report (ERP → Returns).
exports.shopProblemDecision = functions.firestore.document(`${erp.erpCol('shop_problems')}/{id}`).onUpdate(async (change, ctx) => {
  const before = change.before.data(), p = change.after.data();
  const id = ctx.params.id;
  const nowIso = new Date().toISOString();
  if (before.status === 'open' && p.status === 'accepted' && !p.returnId && !p.replacementOrderNo) {
    try {
      const orderSnap = await db().doc(`${erp.erpCol('orders')}/${p.erpOrderId}`).get();
      const rl = SP.returnLines(p, orderSnap.exists ? orderSnap.data() : null);
      if (rl.error) throw new Error(rl.error);
      if (p.resolution === 'replace') {
        const appSnap = await db().doc(`orders/shop_${p.shopOrderId}`).get();
        const appOrder = appSnap.exists ? appSnap.data() : orderSnap.data();
        const order = SP.replacementAppOrder({
          appOrder, problem: p, problemId: id, lines: rl.lines,
          by: { uid: p.decidedBy || '', name: p.decidedByName || '' }, day: LOC.dayStr(new Date()), nowIso,
        });
        await db().doc(`orders/shop_rp_${id}`).create({ ...order, createdAt: FieldValue.serverTimestamp() })
          .catch((e) => { if (e.code !== 6) throw e; });
        await change.after.ref.update({ status: 'done', replacementOrderNo: order.id, error: FieldValue.delete(), doneAt: nowIso });
      } else {
        const retId = `SP-${id}`;
        await db().doc(`${erp.erpCol('returns')}/${retId}`).create({
          orderId: p.erpOrderId, lines: rl.lines, reason: SP.returnReason(p), status: 'pending_approval',
          requestedBy: p.decidedBy || '', requestedByName: p.decidedByName || '', createdAt: nowIso,
          source: 'shop', shopProblemId: id,
        }).catch((e) => { if (e.code !== 6) throw e; });
        await change.after.ref.update({ returnId: retId, error: FieldValue.delete() });
      }
    } catch (e) {
      console.error('[shop problem] accept', id, e.message);
      // Back to open, with why, so it can be fixed and accepted again.
      await change.after.ref.update({ status: 'open', error: e.message });
      return null;
    }
  }
  await _shopProblemOut(id, p, before).catch((e) => console.warn('[shop problem] out', id, e.message));
  return null;
});

// The credit's return was approved and posted (credit note), turned down or failed.
exports.shopProblemReturn = functions.firestore.document(`${erp.erpCol('returns')}/{retId}`).onUpdate(async (change) => {
  const ret = change.after.data();
  if (!ret.shopProblemId || change.before.data().status === ret.status) return null;
  const patch = SP.fromReturn(ret);
  if (!patch) return null;
  await SHOP_PROBLEMS().doc(ret.shopProblemId).update({ ...patch, ...(patch.status ? { doneAt: new Date().toISOString() } : {}) })
    .catch((e) => console.warn('[shop problem] return', ret.shopProblemId, e.message));
  return null;
});

// Chats → shopChats (with their messages). A customer's new message tells
// the ERP admins on their phones.
async function _importShopChats(sdb) {
  const cur = await SHOP_CFG().get();
  const since = Number((cur.exists && cur.data().chatsCursorMs) || 0);
  // A few seconds back: a message written while the last pass ran is not missed.
  const from = admin.firestore.Timestamp.fromMillis(Math.max(0, since - 10000));
  // Chats with a new message (lastAt), and new chats whose latest message was
  // never stamped (lastAt is set by the shop's chatMessageCreated or, since
  // then, by the shop page itself).
  const [byLast, byNew] = await Promise.all([
    sdb.collection('chats').where('lastAt', '>', from).orderBy('lastAt').limit(100).get(),
    sdb.collection('chats').where('createdAt', '>', from).orderBy('createdAt').limit(100).get(),
  ]);
  const docs = new Map();
  for (const d of [...byLast.docs, ...byNew.docs]) docs.set(d.id, d);
  if (!docs.size) return;
  const nowIso = new Date().toISOString();
  let maxMs = since;
  const news = [];
  const newsChats = new Set();
  for (const c of docs.values()) {
    const chat = c.data();
    const stamp = chat.lastAt || chat.createdAt;
    if (stamp && typeof stamp.toMillis === 'function') maxMs = Math.max(maxMs, stamp.toMillis());
    const copy = shx.chatCopy(chat, nowIso);
    const msgs = await c.ref.collection('messages').where('at', '>', from).orderBy('at').limit(200).get();
    // Not stamped: the latest message fetched stands in for it.
    const last = msgs.docs.length ? msgs.docs[msgs.docs.length - 1].data() : null;
    if (!chat.lastAt && last) {
      copy.lastText = shx.chatSummary(last);
      copy.lastFrom = last.from === 'staff' ? 'staff' : 'customer';
      copy.staffUnread = last.from !== 'staff';
      if (last.at && typeof last.at.toMillis === 'function') maxMs = Math.max(maxMs, last.at.toMillis());
    }
    await SHOP_CHATS().doc(c.id).set(copy, { merge: true });
    for (const m of msgs.docs) {
      const made = await SHOP_CHATS().doc(c.id).collection('messages').doc(m.id)
        .create(shx.messageCopy(m.data(), _iso(m.data().at))).then(() => true).catch((e) => { if (e.code !== 6) throw e; return false; });
      if (made && m.data().from === 'customer') news.push(`${chat.name || 'Customer'}: ${shx.chatSummary(m.data()).slice(0, 80)}`);
      if (made && m.data().from === 'customer') newsChats.add(c.id);
    }
  }
  await SHOP_CFG().set({ chatsCursorMs: maxMs }, { merge: true });
  if (news.length) {
    const tokens = await _getAdminTokens(null);
    await _sendPush(tokens, '💬 Shop chat', news.length === 1 ? news[0] : `${news.length} new messages. ${news[0]}`,
      // One chat: the tap opens it (Sales App and ERP).
      { screen: 'shopChats', type: 'shop_chat', ...(newsChats.size === 1 ? { chatId: [...newsChats][0] } : {}) }).catch(() => {});
  }
}

// Businesses that signed up on the shop → shopSignups, for an admin to approve
// (Sales App → Outlets) or turn down.
async function _importShopSignups(sdb) {
  const snap = await sdb.collection('signups').where('status', '==', 'new').limit(50).get();
  if (snap.empty) return;
  const nowIso = new Date().toISOString();
  const names = [];
  for (const d of snap.docs) {
    await SHOP_SIGNUPS().doc(d.id).create(shx.signupCopy(d.data(), d.id, nowIso)).catch((e) => { if (e.code !== 6) throw e; });
    await d.ref.update({ status: 'received', receivedAt: nowIso });
    names.push(d.data().company || d.id);
  }
  const tokens = await _getAdminTokens(null);
  await _sendPush(tokens, '🆕 New business sign-up', `${names.join(', ')} signed up on the online shop. Approve in Outlets.`,
    { screen: 'outlets', type: 'shop_signup' }).catch(() => {});
}

// A reply written in the ERP goes to the shop's chat (same message id).
// ── Staff chat: the staff list ───────────────────────────────────────────
// staffDirectory/all = { people: { uid: { name, role } }, updatedAt }: every
// active staff member who may chat (the same check as chatStaff() in
// firestore.rules: the ERP profile in stsb_users wins over users). Staff
// cannot read each other's profiles, so the chat's "New chat" list comes from
// here; people who have not opened Staff Chat yet can be invited.
const _CHAT_ROLES = ['admin', 'sub_admin', 'super_admin', 'erp_user', 'sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'storeman', 'finance', 'hr_manager', 'support', 'warehouse_manager',
  'director', 'head_of_accounts', 'accounts_assistant', 'head_of_sales', 'purchase_manager'];
function _chatEntry(d) {
  if (!d || !_CHAT_ROLES.includes(d.role) || (d.status === undefined ? 'active' : d.status) !== 'active') return null;
  return { name: String(d.name || 'Staff').slice(0, 80), role: d.role };
}
async function _staffEntry(uid) {
  const [u, s] = await Promise.all([db().doc(`users/${uid}`).get(), db().doc(`stsb_users/${uid}`).get()]);
  return _chatEntry(s.exists ? s.data() : u.exists ? u.data() : null);
}
async function _rebuildStaffDirectory() {
  const [u, s] = await Promise.all([db().collection('users').get(), db().collection('stsb_users').get()]);
  const people = {};
  const stsb = new Set(s.docs.map((d) => d.id));
  u.docs.forEach((d) => { if (stsb.has(d.id)) return; const e = _chatEntry(d.data()); if (e) people[d.id] = e; });
  s.docs.forEach((d) => { const e = _chatEntry(d.data()); if (e) people[d.id] = e; });
  await db().doc('staffDirectory/all').set({ people, updatedAt: FieldValue.serverTimestamp() });
  return Object.keys(people).length;
}
async function _updateStaffEntry(uid) {
  const e = await _staffEntry(uid);
  await db().doc('staffDirectory/all').set({ people: { [uid]: e || FieldValue.delete() } }, { merge: true });
}
exports.staffDirectoryUser = functions.firestore.document('users/{uid}').onWrite((ch, ctx) => _updateStaffEntry(ctx.params.uid));
exports.staffDirectoryErpUser = functions.firestore.document('stsb_users/{uid}').onWrite((ch, ctx) => _updateStaffEntry(ctx.params.uid));
// The chat asks for a full rebuild when the list is missing or old.
exports.staffDirectoryRefresh = functions.firestore.document('staffDirectoryRequests/{uid}').onWrite(async (ch) => {
  if (!ch.after.exists) return null;
  const cur = await db().doc('staffDirectory/all').get();
  const at = cur.exists && cur.data().updatedAt ? cur.data().updatedAt.toMillis() : 0;
  if (Date.now() - at < 10 * 60 * 1000) return null; // rebuilt in the last 10 minutes
  await _rebuildStaffDirectory();
  return null;
});
// "Invite to Staff Chat": a push to someone who has not set it up yet.
exports.staffChatInvite = functions.firestore.document('chatInvites/{id}').onWrite(async (ch) => {
  if (!ch.after.exists) return null;
  const inv = ch.after.data();
  const tokens = await _getTokenForUid(inv.to, null);
  await _sendPush(tokens, '🗨️ Staff Chat', `${String(inv.fromName || 'A colleague').slice(0, 60)} wants to chat with you. Open Staff Chat to set it up.`,
    { screen: 'staffChat', type: 'staff_chat_invite', notifId: `sci-${inv.from}` }).catch(() => {});
  return null;
});

// Staff chat (end-to-end encrypted): tell the other members there is a new
// message. The server cannot read it, so the notification never has the text.
exports.staffChatMessage = functions.firestore.document('staffChats/{chatId}/messages/{msgId}').onCreate(async (snap, ctx) => {
  const m = snap.data() || {};
  const chat = (await db().doc(`staffChats/${ctx.params.chatId}`).get()).data();
  if (!chat || !Array.isArray(chat.members)) return null;
  const to = chat.members.filter((u) => u && u !== m.by);
  const tokens = [...new Set((await Promise.all(to.map((u) => _getTokenForUid(u, null)))).flat())];
  const who = String(m.byName || 'Staff').slice(0, 60);
  const title = chat.type === 'group' ? `👥 ${String(chat.name || 'Group').slice(0, 60)}` : `💬 ${who}`;
  const body = chat.type === 'group' ? `${who}: 🔒 New message` : '🔒 New message';
  await _sendPush(tokens, title, body, { screen: 'staffChat', type: 'staff_chat', chatId: ctx.params.chatId, notifId: `sc-${ctx.params.chatId}` }).catch(() => {});
  return null;
});

exports.shopChatReply = functions.firestore.document('shopChats/{chatId}/messages/{msgId}').onCreate(async (snap, ctx) => {
  const m = snap.data();
  const reply = shx.replyForShop(m, m.by);
  if (!reply) return null;
  const cfg = await _shopCfg();
  if (!cfg.enabled || !cfg.projectId) { await snap.ref.update({ error: 'The online shop link is off.' }); return null; }
  const sdb = _shopDb(cfg.projectId);
  await sdb.doc(`chats/${ctx.params.chatId}/messages/${ctx.params.msgId}`)
    .create({ ...reply, at: admin.firestore.FieldValue.serverTimestamp() })
    .catch((e) => { if (e.code !== 6) throw e; });
  await snap.ref.update({ sentAt: new Date().toISOString() });
  await SHOP_CHATS().doc(ctx.params.chatId).set({ staffUnread: false, lastText: shx.chatSummary(reply), lastFrom: 'staff' }, { merge: true });
  return null;
});

// An admin approved a sign-up (it is now an outlet) or turned it down: the
// shop account gets customer prices (linked to the outlet), or the outcome.
exports.shopSignupDecision = functions.firestore.document('shopSignups/{uid}').onUpdate(async (change, ctx) => {
  const b = change.before.data(), a = change.after.data();
  if (a.status === b.status || !['approved', 'rejected'].includes(a.status)) return null;
  const cfg = await _shopCfg();
  if (!cfg.enabled || !cfg.projectId) return null;
  const sdb = _shopDb(cfg.projectId);
  const nowIso = new Date().toISOString();
  try {
    if (a.status === 'approved') {
      const outlet = a.outletId ? await _outletAnywhere(a.outletId) : null;
      if (!outlet) throw new Error('the outlet was not found');
      await _registerShopCustomer(cfg, { ...outlet, id: a.outletId, phone: outlet.phone || a.phone }, nowIso);
      await sdb.doc(`users/${ctx.params.uid}`).set({ signupPending: false }, { merge: true });
    }
    await sdb.doc(`signups/${ctx.params.uid}`).set({
      status: a.status, decidedAt: nowIso, ...(a.status === 'rejected' ? { reason: String(a.reason || '').slice(0, 300) } : { outletId: a.outletId }),
    }, { merge: true });
    await change.after.ref.update({ shopUpdatedAt: nowIso, error: admin.firestore.FieldValue.delete() });
  } catch (e) {
    console.error('[shop signup]', ctx.params.uid, e.message);
    await change.after.ref.update({ error: e.message });
  }
  return null;
});

// Safety net: a full product pass every hour (also hides products deleted
// in the ERP).
exports.shopSyncHourly = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .pubsub.schedule('every 60 minutes').timeZone(LOC.timeZone).onRun(async () => {
    const cfg = await _shopCfg();
    if (!cfg.enabled) return null;
    try { await _fullShopSync(cfg, 'hourly'); }
    catch (e) { console.error('[ERP→shop]', e.message); await _shopStatus({ ok: false, error: e.message }); }
    return null;
  });

// Switching the link on, changing the markup or "Sync now" in the ERP.
exports.shopSyncConfig = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .firestore.document(`${erp.erpCol('config')}/shopSync`).onWrite(async (change) => {
    const before = change.before.exists ? change.before.data() : {};
    const after = change.after.exists ? change.after.data() : null;
    if (!after) return null;
    const keys = ['enabled', 'markupPct', 'memberMarkupPct', 'wholesaleMarkupPct', 'cartonOnly', 'projectId', 'runNowAt', 'registerCustomers'];
    if (keys.every(k => JSON.stringify(before[k]) === JSON.stringify(after[k]))) return null;
    const cfg = { ...shop.DEFAULT_CONFIG, ...after };
    if (!cfg.enabled) return null;
    try {
      await _fullShopSync(cfg, before.runNowAt !== after.runNowAt ? 'manual' : 'settings');
      if (cfg.ordersEnabled !== false) await _importShopOrders(cfg);
      if (cfg.registerCustomers) await _registerAllShopCustomers(cfg);
      await _removeSharedPasswords(cfg);
    } catch (e) {
      console.error('[ERP→shop]', e.message);
      await _shopStatus({ ok: false, error: e.message });
    }
    return null;
  });

// Sales App outlet → shop customer account (login: mobile number; the
// customer sets a password with a WhatsApp login code, see shopLoginCode). Staff and admin
// accounts in the shop are never touched; an existing password is kept.
async function _registerShopCustomer(cfg, outlet, nowIso) {
  const digits = shop.normalizePhone(outlet.phone);
  if (!digits) return 'no_mobile';
  const app = _shopApp(cfg.projectId);
  const sdb = app.firestore();
  const uid = shop.customerUid(digits);
  const ref = sdb.doc(`users/${uid}`);
  const cur = await ref.get();
  if (cur.exists && cur.data().role && cur.data().role !== 'customer') return 'skipped';
  // The customer closed their shop account (shop functions/account-delete.js): never make
  // the login again from the outlet; signing up again on the shop clears this.
  if ((await sdb.doc(`deletedAccounts/${uid}`).get()).exists) return 'skipped';
  let created = false;
  try {
    await app.auth().getUser(uid);
  } catch (e) {
    if (e.code !== 'auth/user-not-found') throw e;
    try {
      // Nobody knows this password: the customer sets their own with a
      // WhatsApp login code on the shop (shopLoginCode below).
      await app.auth().createUser({ uid, email: shop.customerEmail(digits), password: shopLogin.randomPassword(), displayName: String(outlet.name || '').slice(0, 120) });
      created = true;
    } catch (e2) {
      if (e2.code === 'auth/email-already-exists' || e2.code === 'auth/uid-already-exists') return 'skipped';
      throw e2;
    }
  }
  // The shop shows a logged-in customer their portal: make the outlet's
  // portal link if it has none yet (same token on every copy of the outlet).
  if (!portal.isValidToken(outlet.portalToken)) {
    const token = require('crypto').randomBytes(16).toString('hex');
    const stamp = { portalToken: token, portalCreatedAt: nowIso, portalCreatedBy: 'shop' };
    const zid = outlet.zoneId || outlet._zoneId;
    const refs = [db().doc(`outlets/${outlet.id}`), ...(zid ? [db().doc(`zones/${zid}/outlets/${outlet.id}`)] : [])];
    const done = await Promise.all(refs.map((r) => r.update(stamp).then(() => true).catch(() => false)));
    if (done.some(Boolean)) outlet = { ...outlet, portalToken: token };
  }
  await ref.set(shop.customerUserDoc(outlet, cur.exists ? cur.data() : null, nowIso), { merge: true });
  return created ? 'created' : 'updated';
}

// Root outlets plus those that exist only in a zone (same ids).
async function _allOutletDocs() {
  const root = await db().collection('outlets').get();
  const seen = new Set(root.docs.map(d => d.id));
  const docs = [...root.docs];
  for (const z of (await db().collection('zones').get()).docs) {
    (await db().collection(`zones/${z.id}/outlets`).get()).docs.forEach(d => { if (!seen.has(d.id)) { seen.add(d.id); docs.push(d); } });
  }
  return docs;
}
const _allOutlets = async () => (await _allOutletDocs()).map(d => ({ id: d.id, ...d.data() }));
async function _outletAnywhere(id) {
  const r = await db().doc(`outlets/${id}`).get();
  if (r.exists) return { id: r.id, ...r.data() };
  for (const z of (await db().collection('zones').get()).docs) {
    const zs = await db().doc(`zones/${z.id}/outlets/${id}`).get();
    if (zs.exists) return { id: zs.id, ...zs.data() };
  }
  return null;
}

// Customer accounts made before login codes started on the shared first
// password (ST1234). Every one not yet used is given a password nobody
// knows; the customer sets their own with a WhatsApp login code.
async function _removeSharedPasswords(cfg) {
  const app = _shopApp(cfg.projectId);
  const snap = await app.firestore().collection('users').where('mustChangePassword', '==', true).get();
  let n = 0;
  for (const d of snap.docs) {
    const u = d.data();
    if (u.role !== 'customer' || u.sharedPasswordRemovedAt) continue;
    try {
      await app.auth().updateUser(d.id, { password: shopLogin.randomPassword() });
      await d.ref.set({ sharedPasswordRemovedAt: new Date().toISOString() }, { merge: true });
      n++;
    } catch (e) { if (e.code !== 'auth/user-not-found') console.error('[shop customers] password', d.id, e.message); }
  }
  if (n) console.log(`[shop customers] shared first password removed from ${n} account(s)`);
  return n;
}

async function _registerAllShopCustomers(cfg) {
  const snap = { docs: await _allOutletDocs() };
  const nowIso = new Date().toISOString();
  const count = { created: 0, updated: 0, no_mobile: 0, skipped: 0, failed: 0 };
  for (const d of snap.docs) {
    const zoneOf = d.ref.parent.parent ? d.ref.parent.parent.id : '';
    try { count[await _registerShopCustomer(cfg, { id: d.id, ...d.data(), _zoneId: d.data()._zoneId || zoneOf }, nowIso)]++; }
    catch (e) { count.failed++; console.error('[shop customers]', d.id, e.message); if (count.failed === 1) await _shopStatus({ ok: false, error: `Customer accounts: ${e.message}` }); }
  }
  await SHOP_CFG().set({ customers: { at: nowIso, ...count } }, { merge: true });
  return count;
}

async function _shopRegisterOnWrite(change, ctx) {
  if (!change.after.exists) return null;
  const b = change.before.exists ? change.before.data() : {};
  const a = change.after.data();
  // Category too: an outlet moved in or out of Wholesale changes its website prices.
  if (change.before.exists && b.phone === a.phone && b.name === a.name && b.portalToken === a.portalToken
    && b.category === a.category && b.type === a.type) return null;
  const cfg = await _shopCfg();
  if (!cfg.enabled || !cfg.registerCustomers) return null;
  try { await _registerShopCustomer(cfg, { id: ctx.params.outletId, ...a, _zoneId: a._zoneId || ctx.params.zoneId || '' }, new Date().toISOString()); }
  catch (e) { console.error('[shop customers]', ctx.params.outletId, e.message); await _shopStatus({ ok: false, error: `Customer account: ${e.message}` }); }
  return null;
}
exports.shopRegisterCustomer = functions.firestore.document('outlets/{outletId}').onWrite(_shopRegisterOnWrite);
// Outlets added in a zone only (the same account is found by phone).
exports.shopRegisterCustomerZone = functions.firestore.document('zones/{zoneId}/outlets/{outletId}').onWrite(_shopRegisterOnWrite);

exports.shopSyncProduct = functions.firestore.document('products/{productId}').onWrite(async (change, ctx) => {
  const cfg = await _shopCfg();
  if (!cfg.enabled) return null;
  try {
    if (!change.after.exists) await _pushShopProducts(cfg, [], [ctx.params.productId]);
    else await _pushShopProducts(cfg, [{ id: ctx.params.productId, ...change.after.data() }]);
    // A new price or category changes what the price lists give.
    const b = change.before.exists ? change.before.data() : {};
    const a = change.after.exists ? change.after.data() : null;
    if (a && (b.price !== a.price || b.ctnPrice !== a.ctnPrice || b.ctnSize !== a.ctnSize || b.category !== a.category || b.sku !== a.sku)) {
      await _pushCustomerPrices(cfg, null, [{ id: ctx.params.productId, ...a }]);
    }
  } catch (e) { console.error('[ERP→shop] product', ctx.params.productId, e.message); await _shopStatus({ ok: false, error: e.message }); }
  return null;
});

// Every reservation, delivery and stock movement changes what is left to sell.
exports.shopSyncStock = functions.firestore.document(`${erp.erpCol('inventory')}/{invId}`).onWrite(async (change) => {
  const b = change.before.exists ? change.before.data() : {};
  const a = change.after.exists ? change.after.data() : {};
  if (_num(a.qty) - _num(a.reservedQty) === _num(b.qty) - _num(b.reservedQty) && a.sku === b.sku && a.name === b.name) return null;
  const cfg = await _shopCfg();
  if (!cfg.enabled) return null;
  try {
    const found = new Map();
    for (const v of [a, b]) {
      if (v.sku) (await db().collection('products').where('sku', '==', v.sku).get()).docs.forEach(d => found.set(d.id, { id: d.id, ...d.data() }));
      if (v.name) (await db().collection('products').where('name', '==', v.name).get()).docs.forEach(d => found.set(d.id, { id: d.id, ...d.data() }));
    }
    if (found.size) await _pushShopProducts(cfg, [...found.values()]);
  } catch (e) { console.error('[ERP→shop] stock', e.message); await _shopStatus({ ok: false, error: e.message }); }
  return null;
});

// ERP / Sales App progress → the shop order the customer sees.
exports.shopOrderStatus = functions.firestore.document('orders/{orderId}').onUpdate(async (change) => {
  const before = change.before.data(), after = change.after.data();
  if (after.source !== 'shop' || !after.shopOrderId || !shop.shopNeedsUpdate(before, after)) return null;
  const cfg = await _shopCfg();
  if (!cfg.enabled) return null;
  const sdb = _shopDb(cfg.projectId);
  const ref = sdb.doc(`orders/${after.shopOrderId}`);
  try {
    await sdb.runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      if (!cur.exists) return;
      const patch = shop.shopStatusPatch(after, cur.data());
      // An urgent delivery quote (state, charge) goes to the shop order too.
      const urgent = shop.shopUrgentPatch(after, cur.data());
      if (!patch && !urgent) return;
      tx.update(ref, { ...(patch || {}), ...(urgent || {}) });
      if (!patch) return;
      tx.set(sdb.collection('orderStatusHistory').doc(), {
        orderId: ref.id, from: cur.data().status, to: patch.status, changedBy: 'erp', actorRole: 'system',
        reason: `ERP: ${after.status}`, at: FieldValue.serverTimestamp(),
      });
    });
  } catch (e) { console.error('[ERP→shop] status', after.shopOrderId, e.message); await _shopStatus({ ok: false, error: e.message }); }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// CATALOGUE AUTO-LOGIN — POST /api/shop-sso (hosting rewrite)
// A sales rep / sub-admin / admin gets a one-time ticket the shop swaps for
// a staff login. Logic and notes: shop-sso.js.
// ═══════════════════════════════════════════════════════════════
const sso = require('./shop-sso');

exports.shopSso = functions.https.onRequest(async (req, res) => {
  const origin = req.get('Origin') || '';
  if (origin && sso.allowedOrigin(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Max-Age', '3600');
  }
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  if (origin && !sso.allowedOrigin(origin)) { res.status(403).json({ error: 'Not allowed' }); return; }
  const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
  if (!m) { res.status(401).json({ error: 'Log in first.' }); return; }
  try {
    let decoded;
    try { decoded = await admin.auth().verifyIdToken(m[1], true); } catch (e) { res.status(401).json({ error: 'Log in again.' }); return; }
    const us = await db().doc(`users/${decoded.uid}`).get();
    const u = us.exists ? us.data() : null;
    if (!sso.canUseShopSso(u)) { res.status(403).json({ error: 'Your role is not logged in to the shop automatically.' }); return; }
    const cfg = await _shopCfg();
    const ticket = sso.newTicket();
    await _shopDb(cfg.projectId).doc(`ssoTickets/${ticket}`).set(sso.ticketDoc(decoded.uid, u, Date.now()));
    res.json({ ticket });
  } catch (e) {
    console.error('[shopSso]', e);
    res.status(500).json({ error: 'Could not log in to the shop: ' + (e.message || 'unknown error') });
  }
});

// ── Shop login codes by WhatsApp (functions/shop-login.js) ──
// The shop's login page posts {phone} here. For a number with a shop
// customer account a 6-digit code goes out on WhatsApp; its salted hash
// waits in the shop's loginCodes/{digits} for the shop's verifyLoginCode.
// The answer is the same whether or not the number has an account.
const shopLogin = require('./shop-login');
const SHOP_ORIGIN = (o) => /^https:\/\/([a-z0-9-]+\.)*stfreshmart\.my$/i.test(o) || /^https:\/\/[a-z0-9-]+\.(web\.app|firebaseapp\.com)$/i.test(o);
const LOGIN_CODES_PER_DAY = 300; // all numbers together, against abuse
exports.shopLoginCode = functions.https.onRequest(async (req, res) => {
  const origin = req.get('Origin') || '';
  if (origin && SHOP_ORIGIN(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  if (origin && !SHOP_ORIGIN(origin)) { res.status(403).json({ error: 'Not allowed' }); return; }
  const generic = { ok: true, message: 'If this number has a shop account, a login code is on its way on WhatsApp. It can take a minute.' };
  try {
    const digits = shop.normalizePhone((req.body && req.body.phone) || '');
    if (!digits) { res.status(400).json({ error: `Enter a ${LOC.adj ? LOC.adj + ' ' : ''}mobile number, e.g. ${LOC.mobileHint}.` }); return; }
    const [cfg, wa] = await Promise.all([_shopCfg(), db().doc(`${erp.erpCol('config')}/whatsapp`).get()]);
    if (!cfg.enabled || !cfg.projectId || !(wa.exists && wa.data().enabled)) {
      res.status(503).json({ error: 'Login codes are not available right now. Please call or WhatsApp the shop.' }); return;
    }
    const sdb = _shopDb(cfg.projectId);
    const u = await sdb.doc(`users/${shop.customerUid(digits)}`).get();
    if (!u.exists || u.data().role !== 'customer' || u.data().active !== true) { res.json(generic); return; }
    const now = Date.now(), code = shopLogin.newCode();
    // Limits: one code a minute and five a day per number, 300 a day overall.
    const sent = await sdb.runTransaction(async (tx) => {
      const ref = sdb.doc(`loginCodes/${digits}`);
      const cur = await tx.get(ref);
      const chk = shopLogin.canSend(cur.exists ? cur.data() : null, now);
      if (!chk.ok) return false;
      tx.set(ref, shopLogin.codeDoc({ digits, code, salt: shopLogin.newSalt(), now, sent: chk.sent }));
      return true;
    });
    if (!sent) { res.json(generic); return; }
    const day = LOC.dayStr(new Date(now));
    const capRef = db().doc('config/shopLoginCodes');
    const under = await db().runTransaction(async (tx) => {
      const c = await tx.get(capRef);
      const n = c.exists && c.data().day === day ? (c.data().count || 0) : 0;
      if (n >= LOGIN_CODES_PER_DAY) return false;
      tx.set(capRef, { day, count: n + 1 });
      return true;
    });
    if (!under) { console.error('[shop login] daily limit reached'); res.status(503).json({ error: 'Too many login codes today. Please call or WhatsApp the shop.' }); return; }
    await db().doc(`waOutbox/login_${digits}_${now}`).create(shopLogin.outboxDoc(digits, code, new Date(now).toISOString()));
    res.json(generic);
  } catch (e) {
    console.error('[shop login]', e);
    res.status(500).json({ error: 'Could not send a login code. Please try again.' });
  }
});

// ═══════════════════════════════════════════════════════════════
// INSTANT SHOP ORDERS — POST /api/shop-order-ping (hosting rewrite)
// The shop calls this right after a checkout so the order reaches the ERP
// in seconds instead of on the next 2-minute pull. It takes no input: it
// only asks for an import, which reads the shop's own orders and is safe to
// run twice. At most PING_PER_MIN imports a minute come from pings (the
// scheduled pull still catches anything skipped).
// ═══════════════════════════════════════════════════════════════
const PING_PER_MIN = 30;
const SHOP_PING = () => db().doc(`${erp.erpCol('config')}/shopOrderPing`);
exports.shopOrderPing = functions.https.onRequest(async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  try {
    const now = Date.now(), minute = Math.floor(now / 60000);
    const ok = await db().runTransaction(async (tx) => {
      const cur = await tx.get(SHOP_PING());
      const c = cur.exists ? cur.data() : {};
      const count = c.minute === minute ? (c.count || 0) : 0;
      if (count >= PING_PER_MIN) return false;
      tx.set(SHOP_PING(), { minute, count: count + 1, requestedAt: now });
      return true;
    });
    res.status(ok ? 200 : 429).json({ ok });
  } catch (e) {
    console.error('[shop ping]', e.message);
    res.status(500).json({ ok: false });
  }
});

// Each accepted ping runs one import (the scheduled pull is the fallback).
exports.shopOrderPingRun = functions.firestore.document(`${erp.erpCol('config')}/shopOrderPing`).onWrite(async (change) => {
  const before = change.before.exists ? change.before.data() : {};
  const after = change.after.exists ? change.after.data() : null;
  if (!after || after.requestedAt === before.requestedAt) return null;
  const cfg = await _shopCfg();
  if (!cfg.enabled) return null;
  if (cfg.ordersEnabled !== false) {
    try { await _importShopOrders(cfg); }
    catch (e) { console.error('[shop→ERP] ping', e.message); await _shopStatus({ ok: false, error: e.message }); }
  }
  await _importShopExtras(cfg);
  return null;
});

// ═══════════════════════════════════════════════════════════════
// STOCK LEVELS for every staff role (stock only, no costs): stockLevels.
// Kept in step on every ERP stock change, and rebuilt every 6 hours (also
// fills it the first time after deploy). Logic: stock-levels.js.
// ═══════════════════════════════════════════════════════════════
const stockLevels = require('./stock-levels');

exports.stockLevelOnWrite = functions.firestore.document(`${erp.erpCol('inventory')}/{invId}`).onWrite(async (change, ctx) => {
  const ref = db().doc(`stockLevels/${ctx.params.invId}`);
  if (!change.after.exists) { await ref.delete().catch(() => {}); return null; }
  const before = change.before.exists ? change.before.data() : null, after = change.after.data();
  if (!stockLevels.stockLevelChanged(before, after)) return null;
  await ref.set(stockLevels.stockLevelDoc(after));
  return null;
});

async function _rebuildStockLevels() {
  const [inv, cur] = await Promise.all([db().collection(erp.erpCol('inventory')).get(), db().collection('stockLevels').get()]);
  const now = new Date().toISOString(), keep = new Set(inv.docs.map((d) => d.id));
  const writes = [
    ...inv.docs.map((d) => (b) => b.set(db().doc(`stockLevels/${d.id}`), stockLevels.stockLevelDoc(d.data(), now))),
    ...cur.docs.filter((d) => !keep.has(d.id)).map((d) => (b) => b.delete(d.ref)),
  ];
  for (let i = 0; i < writes.length; i += 400) {
    const b = db().batch();
    writes.slice(i, i + 400).forEach((w) => w(b));
    await b.commit();
  }
  console.log(`[stockLevels] ${inv.size} item(s) copied`);
}
exports.stockLevelsRebuild = functions.pubsub.schedule('every 6 hours').timeZone(LOC.timeZone).onRun(async () => {
  await _rebuildStockLevels();
  return null;
});


// ─────────────────────────────────────────────────────────────
// PRICE AND DISCOUNT HISTORY (functions/price-history.js)
// One priceHistory record per catalog, zone or minimum-price change and one
// discountLog record per discount decision. The event id is the record id,
// so a retried event writes the same record again rather than a second one.
// Only admins can read them (they include costs and minimum prices).
// ─────────────────────────────────────────────────────────────
const ph = require('./price-history');
const _nameCache = new Map();
async function _userName(uid) {
  if (!uid) return '';
  if (_nameCache.has(uid)) return _nameCache.get(uid);
  const [u, s] = await Promise.all([db().doc(`users/${uid}`).get().catch(() => null), db().doc(`${erp.erpCol('users')}/${uid}`).get().catch(() => null)]);
  const name = (u && u.exists && u.data().name) || (s && s.exists && (s.data().name || s.data().email)) || '';
  _nameCache.set(uid, name);
  return name;
}

async function _logPrice(eventId, scope, productId, zoneId, change) {
  const before = change.before.exists ? change.before.data() : null;
  const after = change.after.exists ? change.after.data() : null;
  const c = ph.priceChange(before, after, scope);
  if (!c) return;
  const rec = ph.priceRecord({ scope, productId, zoneId, before, after, change: c });
  if (!rec.productName) {
    const p = await db().doc(`products/${productId}`).get().catch(() => null);
    if (p && p.exists) { rec.productName = p.data().name || ''; rec.sku = p.data().sku || ''; }
  }
  rec.byName = await _userName(rec.by);
  if (zoneId) {
    const z = await db().doc(`zones/${zoneId}`).get().catch(() => null);
    rec.zoneName = (z && z.exists && z.data().name) || zoneId;
  }
  await db().doc(`priceHistory/${eventId}`).set({ ...rec, at: FieldValue.serverTimestamp() });
}

async function _logDiscount(id, rec) {
  const byName = await _userName(rec.by);
  if (!rec.customer && rec.outletId) rec = { ...rec, customer: (await _loadOutlet(rec.outletId, rec.zoneId)).name || '' };
  await db().doc(`discountLog/${id}`).set({ ...rec, byName, at: FieldValue.serverTimestamp() });
}

exports.priceHistoryCatalog = functions.firestore.document('products/{productId}')
  .onWrite((change, ctx) => _logPrice(ctx.eventId, 'catalog', ctx.params.productId, null, change));

exports.priceHistoryZone = functions.firestore.document('zones/{zoneId}/productOverrides/{productId}')
  .onWrite((change, ctx) => _logPrice(ctx.eventId, 'zone', ctx.params.productId, ctx.params.zoneId, change));

exports.priceHistoryMin = functions.firestore.document('productMinPrices/{productId}')
  .onWrite((change, ctx) => _logPrice(ctx.eventId, 'min', ctx.params.productId, null, change));

exports.discountLogErp = functions.firestore.document(`${require('./erp-sync').erpCol('orders')}/{orderId}`)
  .onUpdate((change, ctx) => {
    const d = ph.erpDiscountDecision(change.before.data(), change.after.data());
    return d ? _logDiscount(`erp_${ctx.params.orderId}_${ctx.eventId}`, { ...d, orderDocId: ctx.params.orderId }) : null;
  });

// ─────────────────────────────────────────────────────────────
// SaaS: the company's staff limit (functions/plan.js, a copy of js/plan.js).
// The app checks before adding staff; this is the check it cannot skip.
// A staff account made beyond config/subscription.userLimit is switched off
// (status 'over_limit', sign-in disabled). No config/subscription (Sairah):
// nothing happens.
// ─────────────────────────────────────────────────────────────
const plan = require('./plan');
// Runs when a staff account is made, and when one is switched back on.
exports.enforceStaffLimit = functions.firestore.document('users/{uid}')
  .onWrite(async (change, ctx) => {
    if (!change.after.exists) return null;
    const snap = change.after;
    const u = snap.data() || {};
    const counts = plan.staffCount([u]) === 1;
    const before = change.before.exists ? plan.staffCount([change.before.data()]) === 1 : false;
    if (!counts || before) return null; // not staff, or already counted: nothing new
    const sub = await db().doc('config/subscription').get();
    if (!sub.exists) return null;
    const p = plan.of(sub.data());
    if (p.userLimit === Infinity) return null;
    // This account has just become active staff: it is the one over the limit.
    const all = await db().collection('users').get();
    if (plan.staffCount(all.docs.map((d) => d.data())) <= p.userLimit) return null;
    await snap.ref.update({ status: 'over_limit', overLimitAt: new Date().toISOString() });
    await admin.auth().updateUser(ctx.params.uid, { disabled: true }).catch(() => {});
    return null;
  });

// ═══════════════════════════════════════════════════════════════
// RSPOS LINK — the outlet till (RsPOS, its own Firebase project) sells from
// the ERP's stock. ERP → RsPOS: products, barcodes, prices and sellable stock
// into the RsPOS company. RsPOS → ERP: each till sale / refund becomes an ERP
// stock-ledger movement, once (functions/rspos-link.js). Settings and the
// last result: stsb_config/rsposLink (ERP → Settings → RsPOS).
//
// Like the online shop, no key is stored: the RsPOS project grants this
// project's functions service account "Cloud Datastore User". RsPOS's own
// function (RsPOS2/functions/erpLink.js) calls rsposMovement the moment a
// sale is made; rsposPull picks up anything it missed (offline tills).
// ═══════════════════════════════════════════════════════════════
const rspos = require('./rspos-link');
const RSPOS_CFG = () => db().doc(`${erp.erpCol('config')}/rsposLink`);
const RSPOS_POSTED = (id) => db().doc(`${erp.erpCol('pos_posted')}/${id}`);
// The secret RsPOS sends with each call: server-only (no rule opens this collection).
const RSPOS_SECRET = () => db().doc(`${erp.erpCol('link_secrets')}/rspos`);

async function _rsposCfg() {
  const s = await RSPOS_CFG().get();
  return rspos.linkConfig(s.exists ? s.data() : {});
}
const _rsposDb = (projectId) => _shopApp(projectId).firestore();
async function _rsposStatus(patch) {
  await RSPOS_CFG().set({ status: { at: new Date().toISOString(), ...patch } }, { merge: true });
}

// The RsPOS branch whose shelf count is the ERP's stock: the setting, else
// the company's home branch (as RsPOS works it out: its saved choice, else
// the oldest active branch, else "main").
async function _rsposBranch(rdb, cfg) {
  if (cfg.branchId) return cfg.branchId;
  const c = await rdb.doc(`companies/${cfg.companyId}`).get();
  if (!c.exists) throw new Error(`RsPOS company "${cfg.companyId}" was not found`);
  if (c.data().stockHomeBranchId) return c.data().stockHomeBranchId;
  const ms = (b) => (b.createdAt && b.createdAt.toMillis ? b.createdAt.toMillis() : 0);
  const active = (await rdb.collection(`companies/${cfg.companyId}/branches`).get()).docs
    .map((d) => ({ id: d.id, ...d.data() })).filter((b) => b.isActive !== false)
    .sort((a, b) => ms(a) - ms(b) || String(a.id).localeCompare(String(b.id)));
  return active.length ? active[0].id : 'main';
}

// The RsPOS product an ERP product writes to: the one already linked to it,
// else one the outlet made with the same SKU (taken over), else a new one.
async function _rsposTarget(col, p) {
  const linked = await col.where('erpProductId', '==', String(p.id)).limit(1).get();
  if (!linked.empty) return linked.docs[0];
  if (String(p.sku || '').trim()) {
    const same = await col.where('sku', '==', String(p.sku).trim()).limit(1).get();
    if (!same.empty) return same.docs[0];
  }
  return null;
}

// Writes the given ERP products to RsPOS (only what changed); ERP products
// that no longer exist are switched off there.
async function _pushPosProducts(cfg, products, removedIds = [], inv = null) {
  const rdb = _rsposDb(cfg.projectId);
  const col = rdb.collection(`companies/${cfg.companyId}/products`);
  inv = inv || await _inventoryById();
  const branch = await _rsposBranch(rdb, cfg);
  let written = 0;
  for (const p of products) {
    const invId = rspos.invFor(p, inv.index);
    const record = invId ? { id: invId, ...inv.byId[invId] } : null;
    const cur = await _rsposTarget(col, p);
    const next = rspos.posProduct(p, record, cfg, branch, cur ? cur.data() : null);
    if (cur && rspos.samePosProduct(cur.data(), next)) continue;
    const stamp = { updatedAt: admin.firestore.FieldValue.serverTimestamp(), updatedBy: 'erp-link' };
    if (cur) await cur.ref.set({ ...next, ...stamp }, { merge: true });
    else {
      await col.doc(rspos.posProductId(p)).set({
        ...next, ...stamp, companyId: cfg.companyId, createdBy: 'erp-link',
        createdAt: admin.firestore.FieldValue.serverTimestamp(), taxCategory: 'sales', variants: [],
      });
    }
    written++;
  }
  for (const id of removedIds) {
    const snap = await col.where('erpProductId', '==', String(id)).get();
    for (const d of snap.docs) { await d.ref.set({ isActive: false, stockQty: 0, branchStock: { [branch]: 0 } }, { merge: true }); written++; }
  }
  return written;
}

// Tells RsPOS it is linked: which ERP to call and the shared secret (in
// erpLinks/{company}, which only server code can read), and marks the
// company so its screens say stock is managed in the ERP.
async function _rsposProvision(cfg, on) {
  const rdb = _rsposDb(cfg.projectId);
  let secret = (await RSPOS_SECRET().get()).get('secret');
  if (on && !secret) {
    secret = require('crypto').randomBytes(24).toString('hex');
    await RSPOS_SECRET().set({ secret, createdAt: new Date().toISOString() });
  }
  const project = process.env.GCLOUD_PROJECT || (admin.app().options || {}).projectId || '';
  await rdb.doc(`erpLinks/${cfg.companyId}`).set({
    enabled: !!on, url: `https://us-central1-${project}.cloudfunctions.net/rsposMovement`,
    secret: on ? secret : '', erpProject: project, updatedAt: new Date().toISOString(),
  }, { merge: true });
  await rdb.doc(`companies/${cfg.companyId}`).set({ erpLinked: !!on, erpLinkedAt: new Date().toISOString() }, { merge: true });
}

async function _fullPosSync(cfg, why) {
  const inv = await _inventoryById();
  const products = (await db().collection('products').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const ids = new Set(products.map((p) => String(p.id)));
  const rdb = _rsposDb(cfg.projectId);
  const linked = await rdb.collection(`companies/${cfg.companyId}/products`).where('erpLinked', '==', true).get();
  const removed = linked.docs.map((d) => d.get('erpProductId')).filter((id) => id && !ids.has(String(id)));
  const written = await _pushPosProducts(cfg, products, [...new Set(removed)], inv);
  await _rsposStatus({ ok: true, why, products: products.length, written, error: '' });
  return written;
}

// One RsPOS movement → the ERP, exactly once (stsb_pos_posted/<company>_<movement>).
async function _postPosMovement(cfg, movementId, movement, inv = null) {
  const id = rspos.postedId(cfg.companyId, movementId);
  if ((await RSPOS_POSTED(id).get()).exists) return 'already';
  const rdb = _rsposDb(cfg.projectId);
  const prod = movement.productId ? await rdb.doc(`companies/${cfg.companyId}/products/${movement.productId}`).get() : null;
  inv = inv || await _inventoryById();
  const invId = rspos.invForPosProduct(prod && prod.exists ? prod.data() : null, inv.index, inv.byId);
  const nowIso = new Date().toISOString();
  return db().runTransaction(async (tx) => {
    const done = await tx.get(RSPOS_POSTED(id));
    if (done.exists) return 'already';
    const invRef = invId ? db().doc(`${erp.erpCol('inventory')}/${invId}`) : null;
    const invSnap = invRef ? await tx.get(invRef) : null;
    const res = rspos.posPosting({
      movement, movementId, cfg, nowIso,
      inventory: invSnap && invSnap.exists ? { id: invSnap.id, ...invSnap.data() } : null,
    });
    const mark = { movementId, type: movement.type || '', productId: movement.productId || '', saleId: movement.saleId || '', at: nowIso };
    if (res.skip) { tx.set(RSPOS_POSTED(id), { ...mark, skipped: res.skip }); return 'skipped'; }
    tx.update(invRef, res.inventoryPatch);
    tx.set(db().doc(`${erp.erpCol('stock_ledger')}/pos_${id}`), res.entry);
    tx.set(RSPOS_POSTED(id), { ...mark, posted: true, invId, qty: res.entry.qty });
    return 'posted';
  });
}

// Safety net and offline tills: every RsPOS sale / refund since the last
// pass (with a minute of overlap; each counts once anyway). The first pass
// after switching the link on only sets the starting point: sales from
// before the link are not taken off the ERP's stock.
async function _pullPosMovements(cfg) {
  const rdb = _rsposDb(cfg.projectId);
  const cur = await RSPOS_CFG().get();
  let cursor = Number(cur.get('cursor')) || 0;
  if (!cursor) { await RSPOS_CFG().set({ cursor: Date.now() }, { merge: true }); return { posted: 0 }; }
  const inv = await _inventoryById();
  const counts = { posted: 0, skipped: 0, already: 0 };
  for (let page = 0; page < 10; page++) {
    const snap = await rdb.collection(`companies/${cfg.companyId}/inventoryMovements`)
      .where('createdAt', '>=', admin.firestore.Timestamp.fromMillis(cursor - 60000))
      .orderBy('createdAt').limit(400).get();
    let newest = cursor;
    for (const d of snap.docs) {
      const m = d.data();
      const at = m.createdAt && m.createdAt.toMillis ? m.createdAt.toMillis() : 0;
      if (at > newest) newest = at;
      if (!rspos.POS_TYPES[m.type]) continue;
      counts[await _postPosMovement(cfg, d.id, m, inv)]++;
    }
    const moved = newest > cursor;
    cursor = newest;
    if (snap.size < 400 || !moved) break;
  }
  await RSPOS_CFG().set({ cursor }, { merge: true });
  if (counts.posted || counts.skipped) await _rsposStatus({ ok: true, why: 'sales', ...counts, error: '' });
  return counts;
}

// RsPOS calls this the moment a till sale / refund is saved. The movement is
// read from RsPOS itself, so the call only says which one to look at.
exports.rsposMovement = functions.https.onRequest(async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  try {
    const cfg = await _rsposCfg();
    if (rspos.linkProblem(cfg)) return res.status(404).json({ error: 'The RsPOS link is off' });
    const { companyId, movementId } = req.body || {};
    const secret = (await RSPOS_SECRET().get()).get('secret');
    if (companyId !== cfg.companyId || !rspos.sameSecret(req.get('x-erp-link-secret'), secret)) return res.status(403).json({ error: 'Not allowed' });
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(String(movementId || ''))) return res.status(400).json({ error: 'movementId' });
    const m = await _rsposDb(cfg.projectId).doc(`companies/${cfg.companyId}/inventoryMovements/${movementId}`).get();
    if (!m.exists) return res.status(404).json({ error: 'No such movement' });
    if (!rspos.POS_TYPES[m.get('type')]) return res.json({ ok: true, result: 'ignored' });
    return res.json({ ok: true, result: await _postPosMovement(cfg, movementId, m.data()) });
  } catch (e) {
    console.error('[RsPOS→ERP]', e.message);
    return res.status(500).json({ error: 'Could not post the movement' });
  }
});

exports.rsposPull = functions.pubsub.schedule('every 2 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = await _rsposCfg();
  if (rspos.linkProblem(cfg)) return null;
  try { await _pullPosMovements(cfg); }
  catch (e) { console.error('[RsPOS→ERP]', e.message); await _rsposStatus({ ok: false, error: e.message }); }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// DAILY CLOSE BY CHANNEL (functions/daily-close.js) — ERP → 📊 Daily close.
// stsb_daily_close/{date}: the ERP writes refreshAt, this works out the day
// (sales per channel incl. the RsPOS tills, money by method, cash expected
// against handovers, stock problems) into `report`. Every night at 23:50 the
// day is worked out once more. A closed day (closedAt) is not changed.
// ═══════════════════════════════════════════════════════════════
const DC = require('./daily-close');
const DC_REF = (d) => db().doc(`${erp.erpCol('daily_close')}/${d}`);
const _dcDay = (ms) => (ms ? LOC.dayStr(new Date(ms)) : '');
// A window wide enough to hold the local day in any time zone; each record
// is then kept only if its local day is the date.
const _dcWindow = (date) => { const b = Date.parse(date + 'T00:00:00Z'); return { from: b - 15 * 3600e3, to: b + 39 * 3600e3 }; };

async function _posForDay(date) {
  const cfg = await _rsposCfg();
  if (rspos.linkProblem(cfg)) return DC.posDay({ linked: false, date, dayOf: _dcDay });
  try {
    const rdb = _rsposDb(cfg.projectId);
    const col = rdb.collection(`companies/${cfg.companyId}/sales`);
    const w = _dcWindow(date);
    const T = admin.firestore.Timestamp.fromMillis;
    const range = (f) => col.where(f, '>=', T(w.from)).where(f, '<', T(w.to)).get();
    const [s, r, old] = await Promise.all([range('createdAt'), range('lastRefundAt'), range('refundedAt')]);
    const rows = (q) => q.docs.map((d) => ({ id: d.id, ...d.data() }));
    return DC.posDay({ sales: rows(s), refundSales: [...rows(r), ...rows(old)], date, dayOf: _dcDay });
  } catch (e) {
    console.error('[daily close] RsPOS', e.message);
    return DC.posDay({ sales: [], date, dayOf: _dcDay, error: e.message });
  }
}

// ── POS books (functions/pos-books.js): the tills' money for a day as one
// journal, stsb_pos_books/{date}, posted by ledgerFromPosBooks. Worked out
// with the daily close (today, and again when it is refreshed) and once more
// the next night for late (offline) tills, until the day is closed.
const POSB = require('./pos-books');
const POSB_REF = (d) => db().doc(`${erp.erpCol('pos_books')}/${d}`);
async function _buildPosBooks(date, reason) {
  const cfg = await _rsposCfg();
  if (rspos.linkProblem(cfg)) return null;
  const rdb = _rsposDb(cfg.projectId);
  const c = (name) => rdb.collection(`companies/${cfg.companyId}/${name}`);
  const w = _dcWindow(date);
  const T = admin.firestore.Timestamp.fromMillis;
  const range = (col, f) => c(col).where(f, '>=', T(w.from)).where(f, '<', T(w.to)).get();
  const [s, r, old, moves, lay, rets, credit] = await Promise.all([
    range('sales', 'createdAt'), range('sales', 'lastRefundAt'), range('sales', 'refundedAt'),
    range('giftCardMoves', 'createdAt'),
    // Every layby touched since the day began: its payments carry their own times.
    c('laybys').where('updatedAt', '>=', T(w.from)).get(),
    range('noReceiptReturns', 'createdAt'), range('creditTransactions', 'createdAt'),
  ]);
  const rows = (q) => q.docs.map((d) => ({ id: d.id, ...d.data() }));
  const books = POSB.dayBooks({ date, dayOf: _dcDay, sales: rows(s), refundSales: [...rows(r), ...rows(old)],
    giftMoves: rows(moves), laybys: rows(lay), returns: rows(rets), creditTx: rows(credit) });
  if (!POSB.balanced(books.lines)) throw new Error(`POS books for ${date} do not balance`);
  await POSB_REF(date).set({ ...books, computedAt: new Date().toISOString(), reason, error: FieldValue.delete() }, { merge: true });
  return books;
}
async function _posBooksSafe(date, reason) {
  try { return await _buildPosBooks(date, reason); }
  catch (e) {
    console.error('[POS books]', date, e.message);
    await POSB_REF(date).set({ date, error: String(e.message || e).slice(0, 300), computedAt: new Date().toISOString() }, { merge: true });
    return { error: e.message };
  }
}
exports.posBooksNightly = functions.runWith({ timeoutSeconds: 120, memory: '512MB' })
  .pubsub.schedule('20 0 * * *').timeZone(LOC.timeZone).onRun(async () => {
    const date = LOC.dayStr(new Date(Date.now() - 24 * 3600e3));
    const closed = await DC_REF(date).get();
    if (closed.exists && closed.data().closedAt) return null;
    await _posBooksSafe(date, 'next night');
    return null;
  });

async function _buildDailyClose(date, reason) {
  const w = _dcWindow(date);
  const iso = (t) => new Date(t).toISOString();
  const [byDate, byDelivered, byFailed, bySyncErr, cols, hands, inv, posted, cashbook, pos] = await Promise.all([
    db().collection('orders').where('date', '==', date).get(),
    db().collection('orders').where('deliveredAt', '>=', iso(w.from)).where('deliveredAt', '<', iso(w.to)).get(),
    db().collection('orders').where('failedAt', '>=', iso(w.from)).where('failedAt', '<', iso(w.to)).get(),
    db().collection('orders').where('stockSyncError', '>', '').limit(200).get(),
    db().collection('collections').where('date', '==', date).get(),
    db().collection('cashHandovers').where('date', '==', date).get(),
    db().collection(erp.erpCol('inventory')).get(),
    db().collection(erp.erpCol('pos_posted')).where('at', '>=', iso(w.from)).where('at', '<', iso(w.to)).get(),
    db().doc(`${erp.erpCol('day_closes')}/${date}`).get(),
    _posForDay(date),
  ]);
  const books = await _posBooksSafe(date, reason);
  const orders = new Map();
  for (const q of [byDate, byDelivered, byFailed, bySyncErr]) q.docs.forEach((d) => orders.set(d.id, { _docId: d.id, ...d.data() }));
  const report = DC.build({
    date, dayOf: _dcDay, pos,
    orders: [...orders.values()],
    collections: cols.docs.map((d) => ({ id: d.id, ...d.data() })),
    handovers: hands.docs.map((d) => ({ id: d.id, ...d.data() })),
    inventory: inv.docs.map((d) => ({ id: d.id, ...d.data() })),
    posSkipped: posted.docs.map((d) => d.data()).filter((m) => m.skipped && _dcDay(Date.parse(m.at)) === date),
    cashbook: cashbook.exists ? cashbook.data() : null,
    posBooks: books,
  });
  await DC_REF(date).set({ date, report, computedAt: new Date().toISOString(), reason, error: FieldValue.delete() }, { merge: true });
  return report;
}

exports.dailyCloseRefresh = functions.runWith({ timeoutSeconds: 120, memory: '512MB' })
  .firestore.document(`${erp.erpCol('daily_close')}/{date}`).onWrite(async (change, ctx) => {
    if (!change.after.exists) return null;
    const a = change.after.data() || {}, b = change.before.exists ? change.before.data() : {};
    if (!a.refreshAt || a.refreshAt === b.refreshAt || a.closedAt) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ctx.params.date)) return null;
    try { await _buildDailyClose(ctx.params.date, 'manual'); }
    catch (e) {
      console.error('[daily close]', ctx.params.date, e.message);
      await change.after.ref.set({ error: String(e.message || e).slice(0, 300), computedAt: new Date().toISOString() }, { merge: true });
    }
    return null;
  });

exports.dailyCloseNightly = functions.runWith({ timeoutSeconds: 120, memory: '512MB' })
  .pubsub.schedule('50 23 * * *').timeZone(LOC.timeZone).onRun(async () => {
    const date = LOC.dayStr(new Date());
    const cur = await DC_REF(date).get();
    if (cur.exists && cur.data().closedAt) return null;
    try { await _buildDailyClose(date, 'schedule'); }
    catch (e) { console.error('[daily close] nightly', e.message); await DC_REF(date).set({ date, error: String(e.message || e).slice(0, 300) }, { merge: true }); }
    return null;
  });

// ═══════════════════════════════════════════════════════════════
// SST TAX REPORT (functions/tax-report.js) — a working paper for the SST-02
// return. ERP → Accounting → 🧾 SST Report writes refreshAt on
// stsb_tax_reports/{YYYY-MM_YYYY-MM}; this works the period out: RsPOS till
// sales per tax and rate (through the link), ERP invoices and credit notes,
// and orders delivered without an invoice. Nothing is posted to the books.
// ═══════════════════════════════════════════════════════════════
const TAXR = require('./tax-report');
async function _posForPeriod(p) {
  const cfg = await _rsposCfg();
  if (rspos.linkProblem(cfg)) return TAXR.posTax({ linked: false, period: p, dayOf: _dcDay });
  try {
    const col = _rsposDb(cfg.projectId).collection(`companies/${cfg.companyId}/sales`);
    const from = Date.parse(p.firstDay + 'T00:00:00Z') - 15 * 3600e3, to = Date.parse(p.lastDay + 'T00:00:00Z') + 39 * 3600e3;
    const T = admin.firestore.Timestamp.fromMillis;
    const range = (f) => col.where(f, '>=', T(from)).where(f, '<', T(to)).get();
    const [s, r, old] = await Promise.all([range('createdAt'), range('lastRefundAt'), range('refundedAt')]);
    const rows = (q) => q.docs.map((d) => ({ id: d.id, ...d.data() }));
    return TAXR.posTax({ sales: rows(s), refundSales: [...rows(r), ...rows(old)], period: p, dayOf: _dcDay });
  } catch (e) {
    console.error('[tax report] RsPOS', e.message);
    return TAXR.posTax({ sales: [], period: p, dayOf: _dcDay, error: e.message });
  }
}
async function _buildTaxReport(p) {
  const iso = (t) => new Date(t).toISOString();
  const from = Date.parse(p.firstDay + 'T00:00:00Z') - 15 * 3600e3, to = Date.parse(p.lastDay + 'T00:00:00Z') + 39 * 3600e3;
  const [invs, cns, ords, company, pos] = await Promise.all([
    db().collection(erp.erpCol('invoices')).select('orderId', 'status', 'date', 'total', 'sst').get(),
    db().collection(erp.erpCol('credit_notes')).get(),
    db().collection('orders').where('deliveredAt', '>=', iso(from)).where('deliveredAt', '<', iso(to)).get(),
    db().doc(`${erp.erpCol('config')}/company`).get(),
    _posForPeriod(p),
  ]);
  const rows = (q) => q.docs.map((d) => ({ id: d.id, ...d.data() }));
  const erpSide = TAXR.erpSales({ invoices: rows(invs), creditNotes: rows(cns), orders: rows(ords), period: p, dayOf: _dcDay, channelOf: DC.channelOf });
  const report = TAXR.build({ period: p, pos, erp: erpSide, company: company.exists ? company.data() : {} });
  await db().doc(`${erp.erpCol('tax_reports')}/${p.id}`).set({ period: p.id, report, computedAt: new Date().toISOString(), error: admin.firestore.FieldValue.delete() }, { merge: true });
  return report;
}
exports.taxReportRefresh = functions.runWith({ timeoutSeconds: 300, memory: '1GB' })
  .firestore.document(`${erp.erpCol('tax_reports')}/{id}`).onWrite(async (change, ctx) => {
    if (!change.after.exists) return null;
    const a = change.after.data() || {}, b = change.before.exists ? change.before.data() : {};
    if (!a.refreshAt || a.refreshAt === b.refreshAt) return null;
    const p = TAXR.period(ctx.params.id);
    if (!p) return change.after.ref.set({ error: 'Not a period (YYYY-MM_YYYY-MM, at most 12 months).', computedAt: new Date().toISOString() }, { merge: true });
    try { await _buildTaxReport(p); }
    catch (e) {
      console.error('[tax report]', ctx.params.id, e.message);
      await change.after.ref.set({ error: String(e.message || e).slice(0, 300), computedAt: new Date().toISOString() }, { merge: true });
    }
    return null;
  });

exports.rsposSyncHourly = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .pubsub.schedule('every 60 minutes').timeZone(LOC.timeZone).onRun(async () => {
    const cfg = await _rsposCfg();
    if (rspos.linkProblem(cfg)) return null;
    try { await _fullPosSync(cfg, 'hourly'); }
    catch (e) { console.error('[ERP→RsPOS]', e.message); await _rsposStatus({ ok: false, error: e.message }); }
    return null;
  });

// Switching the link on or off, changing its settings, or "Sync now".
exports.rsposSyncConfig = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .firestore.document(`${erp.erpCol('config')}/rsposLink`).onWrite(async (change) => {
    const before = rspos.linkConfig(change.before.exists ? change.before.data() : {});
    const raw = change.after.exists ? change.after.data() : null;
    if (!raw) return null;
    const after = rspos.linkConfig(raw);
    const keys = ['enabled', 'projectId', 'companyId', 'branchId', 'markupPct', 'runNowAt'];
    if (keys.every((k) => JSON.stringify(before[k]) === JSON.stringify(after[k]))) return null;
    try {
      // Switched off, or moved to another company: tell the old one.
      if (before.enabled && before.companyId && (!after.enabled || before.companyId !== after.companyId || before.projectId !== after.projectId)) {
        await _rsposProvision(before, false).catch((e) => console.warn('[ERP→RsPOS] unlink', e.message));
      }
      const problem = rspos.linkProblem(after);
      if (problem) { if (problem !== 'off') await _rsposStatus({ ok: false, error: problem }); return null; }
      // A new company starts counting its sales from now.
      if (before.companyId !== after.companyId || !before.enabled) await RSPOS_CFG().set({ cursor: Date.now() }, { merge: true });
      await _rsposProvision(after, true);
      await _fullPosSync(after, raw.runNowAt !== change.before.get('runNowAt') ? 'manual' : 'settings');
    } catch (e) {
      console.error('[ERP→RsPOS]', e.message);
      await _rsposStatus({ ok: false, error: e.message });
    }
    return null;
  });

// ONE LOGIN — POST /api/rspos-sso (hosting rewrite): "Open RsPOS" from the
// ERP or the Sales App. Checks the person's login here, writes a one-time
// ticket to the linked RsPOS project and answers with the address to open;
// RsPOS swaps the ticket for a sign-in as their own RsPOS account
// (RsPOS2/functions/sso.js). Same rules as the shop's catalogue login.
exports.rsposSso = functions.https.onRequest(async (req, res) => {
  const origin = req.get('Origin') || '';
  if (origin && sso.allowedOrigin(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Max-Age', '3600');
  }
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  if (origin && !sso.allowedOrigin(origin)) { res.status(403).json({ error: 'Not allowed' }); return; }
  const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
  if (!m) { res.status(401).json({ error: 'Log in first.' }); return; }
  try {
    let decoded;
    try { decoded = await admin.auth().verifyIdToken(m[1], true); } catch (e) { res.status(401).json({ error: 'Log in again.' }); return; }
    const us = await db().doc(`users/${decoded.uid}`).get();
    const u = us.exists ? us.data() : null;
    if (!sso.canUseShopSso(u)) { res.status(403).json({ error: 'Your role does not open RsPOS from here.' }); return; }
    const cfg = await _rsposCfg();
    const problem = rspos.ssoProblem(cfg);
    if (problem) { res.status(409).json({ error: problem }); return; }
    const ticket = sso.newTicket();
    await _rsposDb(cfg.projectId).doc(`ssoTickets/${ticket}`).set(rspos.ssoTicketDoc(decoded.uid, { ...u, email: u.email || decoded.email }, cfg, Date.now(), process.env.GCLOUD_PROJECT));
    res.json({ url: rspos.ssoUrl(cfg, ticket) });
  } catch (e) {
    console.error('[rsposSso]', e);
    res.status(500).json({ error: 'Could not open RsPOS: ' + (e.message || 'unknown error') });
  }
});

exports.rsposSyncProduct = functions.firestore.document('products/{productId}').onWrite(async (change, ctx) => {
  const cfg = await _rsposCfg();
  if (rspos.linkProblem(cfg)) return null;
  try {
    if (!change.after.exists) await _pushPosProducts(cfg, [], [ctx.params.productId]);
    else await _pushPosProducts(cfg, [{ id: ctx.params.productId, ...change.after.data() }]);
  } catch (e) { console.error('[ERP→RsPOS] product', ctx.params.productId, e.message); await _rsposStatus({ ok: false, error: e.message }); }
  return null;
});

// Every reservation, delivery, till sale and stock movement changes what the outlet can sell.
exports.rsposSyncStock = functions.firestore.document(`${erp.erpCol('inventory')}/{invId}`).onWrite(async (change) => {
  const b = change.before.exists ? change.before.data() : {};
  const a = change.after.exists ? change.after.data() : {};
  const same = Math.floor(_num(a.qty) - _num(a.reservedQty)) === Math.floor(_num(b.qty) - _num(b.reservedQty));
  if (same && a.sku === b.sku && a.name === b.name && a.barcode === b.barcode && a.avgCost === b.avgCost) return null;
  const cfg = await _rsposCfg();
  if (rspos.linkProblem(cfg)) return null;
  try {
    const found = new Map();
    for (const v of [a, b]) {
      if (v.sku) (await db().collection('products').where('sku', '==', v.sku).get()).docs.forEach((d) => found.set(d.id, { id: d.id, ...d.data() }));
      if (v.name) (await db().collection('products').where('name', '==', v.name).get()).docs.forEach((d) => found.set(d.id, { id: d.id, ...d.data() }));
    }
    if (found.size) await _pushPosProducts(cfg, [...found.values()]);
  } catch (e) { console.error('[ERP→RsPOS] stock', e.message); await _rsposStatus({ ok: false, error: e.message }); }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// WHATSAPP ORDERS — customers browse the WhatsApp catalogue, add to cart
// and send it; the cart becomes a Sales App order (WA-…, source
// 'whatsapp') from the same stock as every other channel
// (functions/wa-orders.js). Settings: stsb_config/waOrders.
//   'web'   wa-sender keeps the WhatsApp Business app catalogue in step with
//           waCatalog and writes carts / messages to waInbox.
//   'cloud' the official WhatsApp Cloud API: catalogue via the Graph API,
//           carts on waCloudWebhook. Keys in stsb_wa_keys/cloud (ERP admins
//           write them; no browser can read them back).
// ═══════════════════════════════════════════════════════════════
const wao = require('./wa-orders');
const WAO_CFG = () => db().doc(`${erp.erpCol('config')}/waOrders`);
const GRAPH = 'https://graph.facebook.com/v21.0';

async function _waoCfg() {
  const s = await WAO_CFG().get();
  return wao.waConfig(s.exists ? s.data() : {});
}
async function _waoStatus(patch) {
  await WAO_CFG().set({ status: { at: new Date().toISOString(), ...patch } }, { merge: true });
}
async function _waCloudKeys() {
  const s = await db().doc('stsb_wa_keys/cloud').get();
  return s.exists ? s.data() : {};
}
async function _graph(path, body, token) {
  const r = await fetch(`${GRAPH}/${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`WhatsApp API ${r.status}: ${(j.error && j.error.message) || 'error'}`);
  return j;
}

// Brings waCatalog (what the WhatsApp catalogue should show) in line with the
// given ERP products; changed items go to the Cloud API catalogue too.
async function _waCatalogPush(cfg, products, removedIds = [], inv = null) {
  inv = inv || await _inventoryById();
  const changed = [];
  for (const p of products) {
    const item = wao.catalogItem(p, shop.availableStock(p, inv.index, inv.byId), cfg);
    const ref = db().doc(`waCatalog/${item.retailerId}`);
    const cur = await ref.get();
    if (cur.exists && wao.sameItem(cur.data(), item) && !cur.get('removed')) continue;
    await ref.set({ ...item, removed: false, updatedAt: new Date().toISOString(), webDirty: true }, { merge: true });
    changed.push(item);
  }
  for (const id of removedIds) {
    const snap = await db().collection('waCatalog').where('erpProductId', '==', String(id)).get();
    for (const d of snap.docs) {
      await d.ref.set({ available: false, removed: true, updatedAt: new Date().toISOString(), webDirty: true }, { merge: true });
      changed.push({ ...d.data(), available: false });
    }
  }
  if (changed.length && wao.usesCloud(cfg) && cfg.cloud.catalogId) {
    const keys = await _waCloudKeys();
    if (!keys.token) throw new Error('Enter the WhatsApp Cloud API access token (Settings → WhatsApp orders)');
    const company = (await db().doc(`${erp.erpCol('config')}/company`).get()).get('name') || '';
    for (let i = 0; i < changed.length; i += 500) {
      await _graph(`${cfg.cloud.catalogId}/items_batch`, {
        item_type: 'PRODUCT_ITEM', requests: changed.slice(i, i + 500).map((it) => wao.cloudBatchRequest(it, company)),
      }, keys.token);
    }
  }
  return changed.length;
}

async function _waFullCatalog(cfg, why) {
  const inv = await _inventoryById();
  const products = (await db().collection('products').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const ids = new Set(products.map((p) => p.id));
  const listed = await db().collection('waCatalog').where('removed', '==', false).get();
  const removed = [...new Set(listed.docs.map((d) => d.get('erpProductId')).filter((id) => id && !ids.has(id)))];
  const changed = await _waCatalogPush(cfg, products, removed, inv);
  await _waoStatus({ ok: true, why, products: products.length, changed, error: '' });
}

// A WhatsApp cart → a Sales App order, once (orders/wa_<WhatsApp order id>).
async function _waCreateOrder(cfg, { channel, waOrderId, lines, phone, name, note }) {
  const ref = db().doc(`orders/wa_${String(waOrderId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 200)}`);
  const existing = await ref.get();
  if (existing.exists) return { order: existing.data(), unmatched: [], reason: 'already' };
  const products = (await db().collection('products').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const byRid = Object.fromEntries(products.map((p) => [wao.retailerId(p), p]));
  const m = shop.matchOutletByPhone(shop.outletPhoneIndex(await _allOutlets()), phone);
  const outlet = m ? m.outlet : null;
  let salesman = null;
  if (m && m.salesmanId) {
    const r = await db().doc(`users/${m.salesmanId}`).get().catch(() => null);
    salesman = { id: m.salesmanId, name: r && r.exists ? (r.data().name || '') : '' };
  }
  // The outlet's own price list, when it is lower (its zone price is the normal price).
  let customerPrices = {};
  if (outlet) {
    const want = new Set((lines || []).map((l) => String(l.retailerId || '').trim().toUpperCase()));
    let inCart = products.filter((p) => want.has(wao.retailerId(p)));
    const zid = outlet.zoneId || outlet._zoneId;
    if (zid && inCart.length) {
      const ov = await db().getAll(...inCart.map((p) => db().doc(`zones/${zid}/productOverrides/${p.id}`)));
      inCart = inCart.map((p, i) => (ov[i].exists && ov[i].get('price') != null ? { ...p, price: ov[i].get('price') } : p));
    }
    customerPrices = await _customerPrices(outlet.id, inCart).catch((e) => { console.warn('[WhatsApp order] price list', e.message); return {}; });
  }
  const res = wao.cartToOrder({ channel, waOrderId, lines, phone, name, note, productsByRetailerId: byRid, outlet, salesman, cfg, customerPrices, nowMs: Date.now() });
  if (!res.order) return res;
  await ref.create({ ...res.order, createdAt: FieldValue.serverTimestamp() }).catch((e) => { if (e.code !== 6) throw e; });
  return res;
}

// A reply through the unofficial sender (waOutbox), like the order updates.
async function _waWebReply(to, jid, text, kind, orderNo = '') {
  await db().doc(`waOutbox/wa_${kind}_${String(to || jid).replace(/[^A-Za-z0-9]/g, '')}_${Date.now()}`).create({
    to: to || '', ...(jid ? { jid } : {}), text, event: kind === 'order' ? 'wa_order' : 'wa_welcome', orderId: '', orderNo, outletId: '', outletName: 'WhatsApp orders',
    status: 'pending', attempts: 0, createdAt: new Date().toISOString(),
  });
}
// Once a day per number, for anyone who messages without a cart.
async function _welcomeDue(phone) {
  const ref = db().doc(`waContacts/${phone}`);
  const cur = await ref.get();
  if (!wao.welcomeDue(cur.exists ? cur.get('welcomedAt') : '', Date.now())) return false;
  await ref.set({ welcomedAt: new Date().toISOString() }, { merge: true });
  return true;
}

// Unofficial sender: a cart or a message it received.
exports.waInboxCreated = functions.firestore.document('waInbox/{msgId}').onCreate(async (snap, ctx) => {
  const cfg = await _waoCfg();
  const m = snap.data();
  await _inboxIn({ from: LOC.phone(m.from) || m.from, name: m.name, text: m.kind === 'order' ? '🛒 Order from the catalogue' : (m.note || ''), type: m.kind === 'order' ? 'order' : (m.mediaType || 'text'),
    at: m.at || new Date().toISOString(), waId: m.waId || ctx.params.msgId, jid: m.jid, mediaPath: m.mediaPath || '', mime: m.mime || '', fileName: m.fileName || '' }).catch((e) => console.error('[WhatsApp inbox]', e.message));
  if (!wao.usesWeb(cfg)) return snap.ref.update({ status: 'ignored', reason: 'off' });
  const phone = LOC.phone(m.from) || String(m.from || '').replace(/\D/g, '');
  try {
    if (m.kind === 'order') {
      const res = await _waCreateOrder(cfg, { channel: 'web', waOrderId: m.waId || ctx.params.msgId, lines: m.lines, phone, name: m.name, note: m.note });
      await snap.ref.update({ status: res.order ? 'ordered' : 'rejected', orderNo: res.order ? res.order.id : '', reason: res.reason || '' });
      if (res.order && res.reason !== 'already') await _waWebReply(phone, m.jid, wao.orderReply(res.order, res.unmatched), 'order', res.order.id);
      else if (!res.order) await _waWebReply(phone, m.jid, res.reason === 'not a customer' ? 'Thank you for your message. Please contact us to open an account before ordering.' : 'Sorry, we could not take that order: ' + res.reason + '.', 'order');
    } else if (await _welcomeDue(phone || String(m.jid || '').replace(/[^A-Za-z0-9]/g, ''))) {
      await _waWebReply(phone, m.jid, wao.welcomeReply(cfg), 'welcome');
      await snap.ref.update({ status: 'welcomed' });
    } else await snap.ref.update({ status: 'seen' });
  } catch (e) {
    console.error('[WhatsApp order]', e.message);
    await snap.ref.update({ status: 'error', reason: e.message });
  }
  return null;
});

// Official Cloud API: Meta calls this for every message to the number.
exports.waCloudWebhook = functions.https.onRequest(async (req, res) => {
  const keys = await _waCloudKeys();
  if (req.method === 'GET') {
    const ok = req.query['hub.mode'] === 'subscribe' && keys.verifyToken && req.query['hub.verify_token'] === keys.verifyToken;
    return ok ? res.status(200).send(String(req.query['hub.challenge'] || '')) : res.status(403).send('Forbidden');
  }
  if (req.method !== 'POST') return res.status(405).send('');
  if (!wao.cloudSignatureOk(req.rawBody, req.get('x-hub-signature-256'), keys.appSecret)) return res.status(401).send('Bad signature');
  // Delivery statuses for messages we sent, and every incoming message into the inbox
  try {
    for (const s of wac.cloudStatuses(req.body)) {
      const q = await db().collection('waOutbox').where('waId', '==', s.id).limit(1).get();
      if (q.empty) continue;
      await q.docs[0].ref.update({ deliveryStatus: s.status, [`${s.status}At`]: s.at, ...(s.status === 'failed' ? { status: 'failed', error: s.error } : {}) });
    }
    for (const m of wac.cloudInbound(req.body)) await _inboxIn({ from: m.from, name: m.name, text: m.text, type: m.type, mediaId: m.mediaId, fileName: m.fileName, at: m.at, waId: m.id });
  } catch (e) { console.error('[WhatsApp inbox]', e.message); }
  const cfg = await _waoCfg();
  if (!wao.usesCloud(cfg) || !cfg.cloud.phoneNumberId) return res.status(200).send('off');
  const send = (to, payload) => _graph(`${cfg.cloud.phoneNumberId}/messages`, { messaging_product: 'whatsapp', to, ...payload }, keys.token);
  for (const m of wao.cloudMessages(req.body)) {
    try {
      if (m.kind === 'order') {
        const r = await _waCreateOrder(cfg, { channel: 'cloud', waOrderId: m.waId, lines: m.lines, phone: m.from, name: m.name, note: m.note });
        if (r.reason === 'already') continue;
        const text = r.order ? wao.orderReply(r.order, r.unmatched)
          : r.reason === 'not a customer' ? 'Thank you for your message. Please contact us to open an account before ordering.' : 'Sorry, we could not take that order: ' + r.reason + '.';
        await send(m.from, { type: 'text', text: { body: text } });
      } else if (await _welcomeDue(LOC.phone(m.from) || m.from)) {
        // "View catalogue" button straight to the catalogue.
        await send(m.from, { type: 'interactive', interactive: { type: 'catalog_message', body: { text: String(cfg.welcome || wao.DEFAULT_CONFIG.welcome).slice(0, 1024) }, action: { name: 'catalog_message' } } });
      }
    } catch (e) {
      console.error('[WhatsApp Cloud]', e.message);
      await _waoStatus({ ok: false, error: e.message });
    }
  }
  return res.status(200).send('ok');
});

exports.waCatalogHourly = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .pubsub.schedule('every 60 minutes').timeZone(LOC.timeZone).onRun(async () => {
    const cfg = await _waoCfg();
    if (!cfg.enabled) return null;
    try { await _waFullCatalog(cfg, 'hourly'); }
    catch (e) { console.error('[WhatsApp catalogue]', e.message); await _waoStatus({ ok: false, error: e.message }); }
    return null;
  });

exports.waCatalogConfig = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .firestore.document(`${erp.erpCol('config')}/waOrders`).onWrite(async (change) => {
    const before = wao.waConfig(change.before.exists ? change.before.data() : {});
    if (!change.after.exists) return null;
    const after = wao.waConfig(change.after.data());
    // Tells the unofficial sender whether to take carts / messages and keep the catalogue.
    await db().doc('waStatus/orders').set({ web: wao.usesWeb(after), at: new Date().toISOString() }, { merge: true });
    const keys = ['enabled', 'mode', 'markupPct', 'runNowAt'];
    if (keys.every((k) => JSON.stringify(before[k]) === JSON.stringify(after[k])) && JSON.stringify(before.cloud) === JSON.stringify(after.cloud)) return null;
    if (!after.enabled) return null;
    try { await _waFullCatalog(after, change.before.get('runNowAt') !== change.after.get('runNowAt') ? 'manual' : 'settings'); }
    catch (e) { console.error('[WhatsApp catalogue]', e.message); await _waoStatus({ ok: false, error: e.message }); }
    return null;
  });

exports.waCatalogProduct = functions.firestore.document('products/{productId}').onWrite(async (change, ctx) => {
  const cfg = await _waoCfg();
  if (!cfg.enabled) return null;
  try {
    if (!change.after.exists) await _waCatalogPush(cfg, [], [ctx.params.productId]);
    else await _waCatalogPush(cfg, [{ id: ctx.params.productId, ...change.after.data() }]);
  } catch (e) { console.error('[WhatsApp catalogue] product', e.message); await _waoStatus({ ok: false, error: e.message }); }
  return null;
});

// In stock / out of stock follows what the ERP can still sell.
exports.waCatalogStock = functions.firestore.document(`${erp.erpCol('inventory')}/{invId}`).onWrite(async (change) => {
  const b = change.before.exists ? change.before.data() : {};
  const a = change.after.exists ? change.after.data() : {};
  const had = _num(b.qty) - _num(b.reservedQty) >= 1;
  const has = _num(a.qty) - _num(a.reservedQty) >= 1;
  if (had === has && a.sku === b.sku && a.name === b.name) return null;
  const cfg = await _waoCfg();
  if (!cfg.enabled) return null;
  try {
    const found = new Map();
    for (const v of [a, b]) {
      if (v.sku) (await db().collection('products').where('sku', '==', v.sku).get()).docs.forEach((d) => found.set(d.id, { id: d.id, ...d.data() }));
      if (v.name) (await db().collection('products').where('name', '==', v.name).get()).docs.forEach((d) => found.set(d.id, { id: d.id, ...d.data() }));
    }
    if (found.size) await _waCatalogPush(cfg, [...found.values()]);
  } catch (e) { console.error('[WhatsApp catalogue] stock', e.message); await _waoStatus({ ok: false, error: e.message }); }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// INVOICE PAYMENTS — an accepted collection pays invoices
// (functions/payments.js). Its own invoice, its order's invoice, or the
// outlet's oldest open invoices; the invoice's paid amount, balance and
// status are recalculated from every accepted collection in one transaction.
// ═══════════════════════════════════════════════════════════════
const pay = require('./payments');
const _invCol = () => db().collection(erp.erpCol('invoices'));
const _collCol = () => db().collection(erp.erpCol('collections'));
const _payLive = (c) => !!(c && c.status === 'accepted' && !c._deleted);

async function _allocatedNow(tx, invoiceId) {
  const q = await tx.get(_collCol().where('allocInvoiceIds', 'array-contains', invoiceId));
  return pay.allocatedTo(invoiceId, q.docs.map((d) => d.data()));
}
function _invoicePatch(inv, allocated, nowIso) {
  const st = pay.invoiceState(inv, allocated);
  return { paidAmount: st.paidAmount, balance: st.balance, status: st.status, legacyPaid: st.legacyPaid,
    ...(st.status === 'paid' && inv.status !== 'paid' ? { paidAt: nowIso } : {}), updatedAt: nowIso };
}

async function _allocateCollection(ref) {
  const nowIso = new Date().toISOString();
  await db().runTransaction(async (tx) => {
    const cs = await tx.get(ref);
    const c = cs.data();
    if (!_payLive(c) || c.allocatedAt) return;
    let invDocs = [];
    let orderInvoice = '';
    if (!c.invoiceId && c.orderRef) {
      const o = await tx.get(db().doc(`${erp.erpCol('orders')}/${c.orderRef}`));
      orderInvoice = o.exists ? (o.data().invoiceId || '') : '';
    }
    const target = c.invoiceId || orderInvoice;
    if (target) {
      const s = await tx.get(_invCol().doc(target));
      if (s.exists) invDocs = [s];
    } else if (c.outletId) {
      invDocs = (await tx.get(_invCol().where('outletId', '==', c.outletId))).docs;
    }
    const open = invDocs.map((s) => ({ id: s.id, ...s.data() })).filter(pay.isOpen);
    const paidNow = {};
    for (const inv of open) paidNow[inv.id] = await _allocatedNow(tx, inv.id);
    const cand = open.map((inv) => ({ ...inv, balance: pay.invoiceState(inv, paidNow[inv.id]).balance }))
      // A payment for the customer as a whole goes only to invoices in its currency (js/fx.js).
      .filter((x) => x.balance > 0.005 && (target || (x.currency || '') === (c.currency || ''))).sort(pay.oldestFirst);
    const { allocations, unapplied } = pay.allocate(c.amount, cand);
    tx.update(ref, { allocations, allocInvoiceIds: allocations.map((a) => a.invoiceId), unapplied, allocatedAt: nowIso });
    for (const a of allocations) {
      const inv = open.find((i) => i.id === a.invoiceId);
      tx.update(_invCol().doc(a.invoiceId), _invoicePatch(inv, paidNow[a.invoiceId] + a.amount, nowIso));
    }
  });
}

async function _recomputeInvoices(ids) {
  const nowIso = new Date().toISOString();
  for (const id of [...new Set(ids || [])]) {
    await db().runTransaction(async (tx) => {
      const s = await tx.get(_invCol().doc(id));
      if (!s.exists) return;
      const allocated = await _allocatedNow(tx, id);
      tx.update(s.ref, _invoicePatch(s.data(), allocated, nowIso));
    });
  }
}

exports.applyCollectionToInvoices = functions.firestore.document(`${erp.erpCol('collections')}/{id}`).onWrite(async (ch) => {
  const after = ch.after.exists ? ch.after.data() : null;
  const before = ch.before.exists ? ch.before.data() : null;
  if (_payLive(after) && !after.allocatedAt) return _allocateCollection(ch.after.ref);
  // Stopped counting (rejected, deleted) or counts again: recalculate its invoices.
  if (_payLive(after) !== _payLive(before)) {
    const ids = [...((after && after.allocInvoiceIds) || []), ...((before && before.allocInvoiceIds) || [])];
    if (ids.length) return _recomputeInvoices(ids);
  }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// BAD-DEBT WRITE-OFFS (js/write-offs.js) — stsb_writeoffs/{id}. Finance
// asks, an ERP admin approves (rules). The server checks the amount against
// what is owed now (a new request, and again on approval), then applies the
// approved total to the invoice (writtenOff → balance, status written_off)
// and to the Sales App outlet (outlets/{id}.writtenOff, root and zone copy).
// Totals are re-summed from every applied write-off, so a retry or a
// reversal never counts twice. The books: ledgerFromWriteOffs (bad_debt).
// ═══════════════════════════════════════════════════════════════
const WO = require('./write-offs');
const _woCol = () => db().collection(erp.erpCol('writeoffs'));

/** What is owed now, with this write-off not taken off. */
async function _writeOffBalance(w, selfId) {
  if (w.invoiceId) {
    const s = await _invCol().doc(w.invoiceId).get();
    if (!s.exists) return 0;
    const inv = s.data();
    if (!pay.isOpen(inv)) return 0;
    const [cols, wos] = await Promise.all([
      _collCol().where('allocInvoiceIds', 'array-contains', w.invoiceId).get(),
      _woCol().where('invoiceId', '==', w.invoiceId).get(),
    ]);
    const others = wos.docs.filter((d) => d.id !== selfId).map((d) => d.data());
    return pay.invoiceState({ ...inv, writtenOff: WO.forInvoice(w.invoiceId, others) }, pay.allocatedTo(w.invoiceId, cols.docs.map((d) => d.data()))).balance;
  }
  const outlet = await _loadOutlet(w.outletId, w.zoneId);
  const [ords, cols, cns, wos] = await Promise.all([
    db().collection('orders').where('outletId', '==', w.outletId).get(),
    db().collection('collections').where('outletId', '==', w.outletId).get(),
    db().collection(erp.erpCol('credit_notes')).where('outletId', '==', w.outletId).get(),
    _woCol().where('outletId', '==', w.outletId).get(),
  ]);
  const others = wos.docs.filter((d) => d.id !== selfId).map((d) => d.data());
  return ctl.outletOutstanding({
    orders: ords.docs.map((d) => ({ id: d.id, ...d.data() })), collections: cols.docs.map((d) => d.data()),
    creditNotes: cns.docs.map((d) => d.data()), outlet: { ...outlet, writtenOff: WO.forOutlet(w.outletId, others) },
  });
}

/** Re-sum the applied write-offs onto the invoice and the outlet. */
async function _applyWriteOffs(w) {
  const nowIso = new Date().toISOString();
  if (w.invoiceId) {
    await db().runTransaction(async (tx) => {
      const ref = _invCol().doc(w.invoiceId);
      const s = await tx.get(ref);
      if (!s.exists) return;
      const wos = await tx.get(_woCol().where('invoiceId', '==', w.invoiceId));
      const writtenOff = WO.forInvoice(w.invoiceId, wos.docs.map((d) => d.data()));
      const allocated = await _allocatedNow(tx, w.invoiceId);
      tx.update(ref, { ..._invoicePatch({ ...s.data(), writtenOff }, allocated, nowIso), writtenOff });
    });
  }
  if (w.outletId) {
    const wos = await _woCol().where('outletId', '==', w.outletId).get();
    const writtenOff = WO.forOutlet(w.outletId, wos.docs.map((d) => d.data()));
    const outlet = await _loadOutlet(w.outletId, w.zoneId);
    const zid = outlet.zoneId || outlet._zoneId || w.zoneId || '';
    const patch = { writtenOff, writtenOffAt: nowIso };
    const paths = [`outlets/${w.outletId}`, ...(zid ? [`zones/${zid}/outlets/${w.outletId}`] : [])];
    await Promise.all(paths.map((p) => db().doc(p).update(patch).catch((e) => { if (e.code !== 5) throw e; })));
  }
}

exports.writeOffControls = functions.firestore.document(`${erp.erpCol('writeoffs')}/{id}`).onWrite(async (ch, ctx) => {
  const after = ch.after.exists ? ch.after.data() : null;
  const before = ch.before.exists ? ch.before.data() : null;
  if (!after) return before && WO.counts(before) ? _applyWriteOffs(before) : null;
  const ref = ch.after.ref;
  const nowIso = new Date().toISOString();
  const newRequest = after.status === 'pending' && !after.checkedAt;
  const approval = after.status === 'approved' && !after.appliedAt;
  if (newRequest || approval) {
    const balance = await _writeOffBalance(after, ctx.params.id);
    const problem = WO.requestProblem(after) || WO.amountProblem(after.amount, balance);
    if (problem) return ref.update({ status: 'refused', error: problem, refusedAt: nowIso, [newRequest ? 'balanceAtRequest' : 'balanceAtApproval']: balance });
    if (newRequest) {
      // checkedAt makes it wait: approvalAlertWriteOff tells the approvers.
      return ref.update({ checkedAt: nowIso, balanceAtRequest: balance });
    }
    await ref.update({ appliedAt: nowIso, date: _todayLocal(), balanceAtApproval: balance });
    return _applyWriteOffs({ ...after, appliedAt: nowIso });
  }
  if (WO.counts(after) !== WO.counts(before)) return _applyWriteOffs(after);
  return null;
});

// ═══════════════════════════════════════════════════════════════
// AUDIT TRAIL — critical changes recorded by the server (functions/audit.js):
// prices, invoices, orders, stock, payments, credit notes, credit limits,
// salaries, user roles and settings. audit_trail/{eventId}: one entry per
// change, written once (a retried event cannot add a second), never by a
// browser, readable by the owner and ERP admins only.
// ═══════════════════════════════════════════════════════════════
const audit = require('./audit');
async function _auditWho(uid, cache) {
  if (!uid) return { name: '', role: '' };
  if (cache.has(uid)) return cache.get(uid);
  const [s, u] = await Promise.all([db().doc(`stsb_users/${uid}`).get().catch(() => null), db().doc(`users/${uid}`).get().catch(() => null)]);
  const d = (s && s.exists ? s.data() : null) || (u && u.exists ? u.data() : null) || {};
  const who = { name: String(d.name || d.email || '').slice(0, 80), role: d.role || '' };
  cache.set(uid, who);
  return who;
}
// One named export per watched collection (the deploy lists exports by name).
function _auditTrigger(name) {
  const w = audit.WATCH.find((x) => x.name === name);
  return functions.firestore.document(w.path).onWrite(async (ch, ctx) => {
    const before = ch.before.exists ? ch.before.data() : null;
    const after = ch.after.exists ? ch.after.data() : null;
    const path = (ch.after.exists ? ch.after.ref : ch.before.ref).path;
    const e = audit.entry(w, path, ctx.params.id, before, after);
    if (!e) return null;
    const who = await _auditWho(e.by, new Map());
    await db().doc(`audit_trail/${ctx.eventId}`).create({
      ...e, byName: who.name, byRole: who.role, zoneId: ctx.params.zone || (after || before || {}).zoneId || null,
      at: FieldValue.serverTimestamp(), eventTime: ctx.timestamp || new Date().toISOString(),
    }).catch((err) => { if (err.code !== 6) throw err; }); // 6 = already recorded (retry)
    return null;
  });
}
exports.auditTrailProducts = _auditTrigger('Products');
exports.auditTrailZonePrices = _auditTrigger('ZonePrices');
exports.auditTrailMinPrices = _auditTrigger('MinPrices');
exports.auditTrailErpProducts = _auditTrigger('ErpProducts');
exports.auditTrailInvoices = _auditTrigger('Invoices');
exports.auditTrailErpOrders = _auditTrigger('ErpOrders');
exports.auditTrailOrders = _auditTrigger('Orders');
exports.auditTrailStockLedger = _auditTrigger('StockLedger');
exports.auditTrailWarehouses = _auditTrigger('Warehouses');
exports.auditTrailStockRequests = _auditTrigger('StockRequests');
exports.auditTrailPayments = _auditTrigger('Payments');
exports.auditTrailCreditNotes = _auditTrigger('CreditNotes');
exports.auditTrailWriteOffs = _auditTrigger('WriteOffs');
exports.auditTrailAssets = _auditTrigger('Assets');
exports.auditTrailPurchaseOrders = _auditTrigger('PurchaseOrders');
exports.auditTrailSupplierBills = _auditTrigger('SupplierBills');
exports.auditTrailSupplierPayments = _auditTrigger('SupplierPayments');
exports.auditTrailSupplierReturns = _auditTrigger('SupplierReturns');
exports.auditTrailExpenses = _auditTrigger('Expenses');
exports.auditTrailJournalEntries = _auditTrigger('JournalEntries');
exports.auditTrailDayCloses = _auditTrigger('DayCloses');
exports.auditTrailPriceLists = _auditTrigger('PriceLists');
exports.auditTrailOutlets = _auditTrigger('Outlets');
exports.auditTrailEmployees = _auditTrigger('Employees');
exports.auditTrailUsers = _auditTrigger('Users');
exports.auditTrailErpUsers = _auditTrigger('ErpUsers');
exports.auditTrailSettings = _auditTrigger('Settings');

// ═══════════════════════════════════════════════════════════════
// ACCOUNTING — the journal kept in step with the business records
// (functions/accounting.js). Each record has one source key; the server
// posts only the difference between what it should have posted and what is
// already in stsb_journal, as a new entry, in one transaction. The journal
// is never edited; corrections are dated the day they happen. Manual
// entries go through stsb_journal_requests (checked: balanced, known
// accounts). stsb_config/ledgerRebuild posts every existing record once.
// ═══════════════════════════════════════════════════════════════
const acc = require('./accounting');
const AM = require('./approval-matrix');
const _JOURNAL = () => db().collection(erp.erpCol('journal'));
// Month-end close (functions/period-close.js): nothing is posted into a closed month.
const PC = require('./period-close');
const _PCSTATE = () => db().collection(erp.erpCol('period_close')).doc('state');
// Month totals of the journal (acc.monthTotals): the accounting reports read
// these and only the entries of the dates they need. Each month is split in
// _JSHARDS docs YYYY-MM_n (a busy day's postings then rarely wait on each
// other): { month, net: { account: cents }, count }, added up by the reader.
// Doc _odd: { list } entries whose date is not YYYY-MM-DD. Doc _status:
// { status: 'done' } once built; until then the reports read the journal.
const _JMONTHS = () => db().collection(erp.erpCol('journal_months'));
const _JSHARDS = 10;
const _todayLocal = () => dues.localParts(new Date()).day;

// Add a new journal entry to its month, in the transaction that writes it,
// so the totals and the journal never disagree (a retried posting finds the
// entry already there and posts nothing).
function _countInMonth(tx, id, entry) {
  const m = acc.monthOf(entry.date);
  if (!m) return tx.set(_JMONTHS().doc('_odd'), { list: FieldValue.arrayUnion({ id, ...entry }) }, { merge: true });
  const net = Object.fromEntries(Object.entries(acc.centsByAccount(entry.lines)).map(([a, c]) => [a, FieldValue.increment(c)]));
  return tx.set(_JMONTHS().doc(`${m}_${Math.floor(Math.random() * _JSHARDS)}`), { month: m, net, count: FieldValue.increment(1) }, { merge: true });
}

// Work out the month totals from the journal: once after this is deployed
// (the scheduled check below), and again when stsb_config/journalTotals is
// set to { status: 'requested' }. Each month is recounted in a transaction
// that first reads its totals: a posting to that month meanwhile waits for
// it and is then added on top, so nothing is counted twice or missed.
async function _buildJournalTotals(force) {
  const statusRef = _JMONTHS().doc('_status');
  const claimed = await db().runTransaction(async (tx) => {
    const s = await tx.get(statusRef);
    const v = s.exists ? s.data() : {};
    if (v.status === 'running' && Date.now() - Date.parse(v.startedAt || 0) < 15 * 60e3) return false;
    if (v.status === 'done' && !force) return false;
    tx.set(statusRef, { status: 'running', startedAt: new Date().toISOString() });
    return true;
  });
  if (!claimed) return null;
  try {
    const months = new Set(), oddIds = [];
    let last = null, entries = 0;
    for (;;) {
      let q = _JOURNAL().orderBy(FieldPath.documentId()).select('date').limit(1000);
      if (last) q = q.startAfter(last);
      const page = await q.get();
      for (const d of page.docs) { const m = acc.monthOf(d.get('date')); if (m) months.add(m); else oddIds.push(d.id); }
      entries += page.size;
      if (page.size < 1000) break;
      last = page.docs[page.size - 1];
    }
    for (const m of [...months].sort()) {
      await db().runTransaction(async (tx) => {
        const refs = Array.from({ length: _JSHARDS }, (_, n) => _JMONTHS().doc(`${m}_${n}`));
        await tx.getAll(...refs);
        const snap = await tx.get(_JOURNAL().where('date', '>=', m + '-00').where('date', '<=', m + '-99'));
        const t = acc.monthTotals(snap.docs.map((d) => d.data())).months[m] || { net: {}, count: 0 };
        const builtAt = new Date().toISOString();
        refs.forEach((ref, n) => (n ? tx.delete(ref) : tx.set(ref, { month: m, net: t.net, count: t.count, builtAt })));
      });
    }
    await db().runTransaction(async (tx) => {
      const ref = _JMONTHS().doc('_odd');
      const cur = await tx.get(ref);
      const docs = oddIds.length ? await tx.getAll(...oddIds.map((id) => _JOURNAL().doc(id))) : [];
      const byId = new Map(((cur.exists && cur.data().list) || []).map((e) => [e.id, e]));
      for (const d of docs) if (d.exists) byId.set(d.id, { id: d.id, ...d.data() });
      tx.set(ref, { list: [...byId.values()].sort((x, y) => (x.id < y.id ? -1 : 1)) });
    });
    await statusRef.set({ status: 'done', builtAt: new Date().toISOString(), entries, months: months.size, odd: oddIds.length });
  } catch (e) {
    await statusRef.set({ status: 'failed', error: String(e.message || e).slice(0, 300), at: new Date().toISOString() });
  }
  return null;
}
exports.journalTotalsCheck = functions.runWith({ timeoutSeconds: 540, memory: '1GB' }).pubsub.schedule('every 6 hours').timeZone(LOC.timeZone)
  .onRun(() => _buildJournalTotals(false));
exports.journalTotalsRebuild = functions.runWith({ timeoutSeconds: 540, memory: '1GB' }).firestore.document(`${erp.erpCol('config')}/journalTotals`).onWrite(async (ch) => {
  if (!ch.after.exists || ch.after.data().status !== 'requested') return null;
  await ch.after.ref.update({ status: 'running', at: new Date().toISOString() });
  await _buildJournalTotals(true);
  const s = (await _JMONTHS().doc('_status').get()).data() || {};
  await ch.after.ref.update({ status: s.status || 'failed', at: new Date().toISOString(), ...(s.error ? { error: s.error } : {}) });
  return null;
});

async function _postLedger(kind, key, data) {
  const want = acc.postingsFor(kind, data);
  return db().runTransaction(async (tx) => {
    const posted = await tx.get(_JOURNAL().where('sourceKey', '==', key));
    const delta = acc.journalDelta(posted.docs.flatMap((d) => d.data().lines || []), want.lines);
    if (!delta.length) return 0;
    if (!acc.balanced(delta)) throw new Error(`Unbalanced posting for ${key}`);
    const correction = posted.size > 0;
    // Read in the transaction: a month closed meanwhile makes it run again.
    const closed = PC.through((await tx.get(_PCSTATE())).data());
    const when = PC.postingDate((!correction && want.date) || '', closed, _todayLocal());
    const ref = _JOURNAL().doc();
    const entry = {
      date: when.date, ...(when.movedFrom ? { movedFrom: when.movedFrom } : {}), sourceType: kind, sourceKey: key, sourceRef: want.ref || '',
      memo: (correction ? 'Correction · ' : '') + (want.memo || ''), lines: delta,
      accounts: [...new Set(delta.map((l) => l.account))], total: delta.reduce((s, l) => s + l.debit, 0),
      auto: true, createdAt: new Date().toISOString(),
    };
    tx.set(ref, entry);
    _countInMonth(tx, ref.id, entry);
    return 1;
  });
}
function _ledgerTrigger(path, kind, createOnly) {
  const fn = (snapOrChange, ctx) => {
    const data = createOnly ? snapOrChange.data() : (snapOrChange.after.exists ? snapOrChange.after.data() : null);
    return _postLedger(kind, `${kind}:${ctx.params.id}`, data);
  };
  const d = functions.firestore.document(path);
  return createOnly ? d.onCreate(fn) : d.onWrite(fn);
}
exports.ledgerFromInvoices = _ledgerTrigger(`${erp.erpCol('invoices')}/{id}`, 'invoice');
exports.ledgerFromCollections = _ledgerTrigger(`${erp.erpCol('collections')}/{id}`, 'collection');
exports.ledgerFromCreditNotes = _ledgerTrigger(`${erp.erpCol('credit_notes')}/{id}`, 'credit_note');
exports.ledgerFromStock = _ledgerTrigger(`${erp.erpCol('stock_ledger')}/{id}`, 'stock', true);
exports.ledgerFromSupplierBills = _ledgerTrigger(`${erp.erpCol('purchase_invoices')}/{id}`, 'supplier_bill');
exports.ledgerFromSupplierPayments = _ledgerTrigger(`${erp.erpCol('supplier_payments')}/{id}`, 'supplier_payment');
exports.ledgerFromSupplierReturns = _ledgerTrigger(`${erp.erpCol('supplier_returns')}/{id}`, 'supplier_return');
exports.ledgerFromExpenses = _ledgerTrigger(`${erp.erpCol('expenses')}/{id}`, 'expense');
exports.ledgerFromPayslips = _ledgerTrigger(`${erp.erpCol('hr_payslips')}/{id}`, 'payslip');
exports.ledgerFromAdvances = _ledgerTrigger(`${erp.erpCol('staff_advances')}/{id}`, 'staff_advance');
exports.ledgerFromWriteOffs = _ledgerTrigger(`${erp.erpCol('writeoffs')}/{id}`, 'bad_debt');
exports.ledgerFromAssets = _ledgerTrigger(`${erp.erpCol('assets')}/{id}`, 'fixed_asset');
exports.ledgerFromDepreciation = _ledgerTrigger(`${erp.erpCol('asset_depreciation')}/{id}`, 'depreciation');
exports.ledgerFromPosBooks = _ledgerTrigger(`${erp.erpCol('pos_books')}/{id}`, 'pos_day');

// ═══════════════ THREE-WAY MATCH (functions/three-way-match.js) ═══════════════
// A supplier bill for a purchase order is checked against the order and the
// goods received on it. Over the tolerance (stsb_config/threeWayMatch) it is
// held (matchHold): not paid, not in a payment run, until the Head of
// Accounts or a Director approves the difference in ERP → Supplier Bills.
// Checked again when the bill's total, tax / delivery or lines change.
const TWM = require('./three-way-match');
exports.billMatchCheck = functions.firestore.document(`${erp.erpCol('purchase_invoices')}/{id}`).onWrite(async (ch) => {
  const b = ch.after.exists ? ch.after.data() : null;
  if (!b || b.status === 'void') return null;
  const a = ch.before.exists ? ch.before.data() : null;
  const same = a && a.total === b.total && a.extras === b.extras && JSON.stringify(a.lines || []) === JSON.stringify(b.lines || []) && a.hqOrderId === b.hqOrderId;
  if (same && b.match && a.matchHold === b.matchHold) return null;
  const cfgSnap = await db().doc(`${erp.erpCol('config')}/threeWayMatch`).get();
  const cfg = TWM.settings(cfgSnap.exists ? cfgSnap.data() : {});
  // Bills without an order: only checked when every bill needs one.
  if (!b.hqOrderId && !cfg.requirePo && !b.matchHold) return null;
  const po = b.hqOrderId ? await db().doc(`${erp.erpCol('hq_orders')}/${b.hqOrderId}`).get() : null;
  const res = TWM.check(po && po.exists ? po.data() : null, b, cfg);
  const next = TWM.matchDoc(res, b.match, new Date().toISOString());
  if (!TWM.changed(b.match, next) && !!b.matchHold === next.matchHold) return null;
  await ch.after.ref.update({ ...next, updatedAt: new Date().toISOString() });
  if (next.matchHold && !(b.match && b.match.status === 'mismatch')) {
    const staff = await _aaStaff();
    const to = staff.filter((p) => ['head_of_accounts', 'director'].includes(p.role) && (!p.status || p.status === 'active')).map((p) => p.uid);
    if (to.length) {
      await _sendPush(await _aaTokens(to), `⛔ Bill held: ${b.supplierName || 'supplier'} ${b.billNo || ''}`.trim(),
        `${res.issues.map((i) => i.text).join(' · ')}`.slice(0, 180) || 'It does not match the order and the goods received.',
        { screen: 'purchaseBills', type: 'bill_held', notifId: `held_${ch.after.id}` });
    }
  }
  return null;
});

// A payment to a supplier that waited for approval (Approval Rules) is
// spread over the supplier's open bills once approved, in one transaction
// (as the ERP does for one that needs none); then the books post it.
exports.supplierPaymentApproved = functions.firestore.document(`${erp.erpCol('supplier_payments')}/{id}`).onUpdate(async (ch) => {
  const p = ch.after.data() || {};
  if (AM.state(p) !== 'approved' || p.approval.appliedAt) return null;
  const bills = db().collection(erp.erpCol('purchase_invoices'));
  await db().runTransaction(async (tx) => {
    const cur = (await tx.get(ch.after.ref)).data() || {};
    if (AM.state(cur) !== 'approved' || cur.approval.appliedAt) return;
    const snaps = cur.billId ? [await tx.get(bills.doc(cur.billId))] : (await tx.get(bills.where('supplierId', '==', cur.supplierId || '__none__'))).docs;
    const list = snaps.filter((d) => d.exists).map((d) => ({ id: d.id, ...d.data() }));
    const { allocations, unapplied } = AM.allocate(cur.amount, list, cur.currency || '');
    const nowIso = new Date().toISOString();
    for (const a of allocations) {
      const b = list.find((x) => x.id === a.billId);
      tx.update(bills.doc(a.billId), { ...AM.billState(b, (Number(b.paidAmount) || 0) + a.amount, Number(b.returnedAmount) || 0), updatedAt: nowIso });
    }
    tx.update(ch.after.ref, { allocations, unapplied, 'approval.appliedAt': nowIso });
  });
  return null;
});

// ═══════════════════════════════════════════════════════════════
// SUPPLIER PAYMENT RUN (functions/payment-run.js): once a run is approved
// (or needs no approval) one supplier payment per bill is recorded, never
// more than the bill still owes, and the bills updated, in one transaction.
// The payments carry the run's approval, so the books post them at once.
// ═══════════════════════════════════════════════════════════════
const PR = require('./payment-run');
exports.payRunPost = functions.firestore.document(`${erp.erpCol('pay_runs')}/{id}`).onWrite(async (ch, ctx) => {
  if (!ch.after.exists || !PR.readyToPost(ch.after.data())) return null;
  // Our own note of a failure is not a reason to try again (the next decision or edit is).
  if (ch.before.exists && (ch.before.data().postError || '') !== (ch.after.data().postError || '')) return null;
  const bills = db().collection(erp.erpCol('purchase_invoices'));
  const pays = db().collection(erp.erpCol('supplier_payments'));
  try {
    await db().runTransaction(async (tx) => {
      const run = (await tx.get(ch.after.ref)).data() || {};
      if (!PR.readyToPost(run)) return;
      const ids = [...new Set((run.lines || []).map((l) => l.billId).filter(Boolean))];
      const snaps = ids.length ? await tx.getAll(...ids.map((id) => bills.doc(id))) : [];
      const now = Object.fromEntries(snaps.filter((d) => d.exists).map((d) => [d.id, d.data()]));
      const plan = PR.postPlan(run, now);
      const nowIso = new Date().toISOString();
      const paid = {};
      const out = plan.payments.map((p, i) => {
        const ref = pays.doc(`${ctx.params.id}_${i + 1}`);
        tx.set(ref, PR.paymentDoc(run, p, ctx.params.id, nowIso));
        paid[p.billId] = (paid[p.billId] || 0) + p.amount;
        return { billId: p.billId, billNo: p.billNo, payId: ref.id, amount: p.amount };
      });
      for (const [id, amt] of Object.entries(paid)) {
        const b = now[id];
        tx.update(bills.doc(id), { ...AM.billState(b, (Number(b.paidAmount) || 0) + amt, Number(b.returnedAmount) || 0), updatedAt: nowIso });
      }
      tx.update(ch.after.ref, { status: 'paid', postedAt: nowIso, payments: out, paidTotal: plan.paidTotal, skipped: plan.skipped });
    });
  } catch (e) {
    console.error('[payment run]', ctx.params.id, e.message);
    await ch.after.ref.update({ postError: String(e.message).slice(0, 200) }).catch(() => {});
  }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// FIXED ASSETS (functions/fixed-assets.js): one depreciation record per
// asset and finished month (stsb_asset_depreciation/{assetId}_{YYYY-MM}),
// caught up when an asset is saved and on the 1st of every month. Months
// after a disposal, or of a voided asset, are set to 0 (the books reverse
// them). The asset keeps the total so far (accumulated, bookValue).
// ═══════════════════════════════════════════════════════════════
const FA = require('./fixed-assets');
async function _depreciateAsset(ref, a, upTo) {
  const col = db().collection(erp.erpCol('asset_depreciation'));
  const posted = await col.where('assetId', '==', ref.id).get();
  const keep = new Set(a.status === 'void' ? [] : FA.schedule(a).map((x) => x.month));
  const batch = db().batch();
  let accumulated = 0, lastMonth = '', writes = 0;
  for (const d of posted.docs) {
    const x = d.data();
    if (!keep.has(x.month)) { if (Number(x.amount)) { batch.update(d.ref, { amount: 0, reversedAt: new Date().toISOString(), reversedWhy: a.status === 'void' ? 'asset voided' : 'after disposal' }); writes++; } continue; }
    accumulated += Number(x.amount) || 0;
    if (x.month > lastMonth) lastMonth = x.month;
  }
  for (const x of FA.due(a, posted.docs.filter((d) => keep.has(d.data().month)).map((d) => d.data().month), upTo)) {
    batch.set(col.doc(`${ref.id}_${x.month}`), { assetId: ref.id, assetNo: a.assetNo || '', name: a.name || '', month: x.month, amount: x.amount, date: FA.lastDay(x.month), createdAt: new Date().toISOString() });
    accumulated += x.amount; writes++;
    if (x.month > lastMonth) lastMonth = x.month;
  }
  accumulated = Math.round(accumulated * 100) / 100;
  const bookValue = Math.round((Number(a.cost) - Number(a.openingDepreciation || 0) - accumulated) * 100) / 100;
  if (accumulated !== a.accumulated || bookValue !== a.bookValue || (lastMonth || '') !== (a.lastDepMonth || '')) {
    batch.update(ref, { accumulated, bookValue, lastDepMonth: lastMonth, depreciatedAt: new Date().toISOString() }); writes++;
  }
  if (writes) await batch.commit();
  return writes;
}
exports.assetDepreciation = functions.firestore.document(`${erp.erpCol('assets')}/{id}`).onWrite(async (ch) => {
  if (!ch.after.exists) return null;
  const a = ch.after.data();
  if (FA.problem(a)) return null;
  return _depreciateAsset(ch.after.ref, a, FA.lastFinishedMonth(_todayLocal()));
});
exports.depreciationMonthly = functions.runWith({ timeoutSeconds: 300 }).pubsub.schedule('15 3 1 * *').timeZone(LOC.timeZone).onRun(async () => {
  const all = await db().collection(erp.erpCol('assets')).where('status', '==', 'active').get();
  const upTo = FA.lastFinishedMonth(_todayLocal());
  for (const d of all.docs) {
    try { if (!FA.problem(d.data())) await _depreciateAsset(d.ref, d.data(), upTo); } catch (e) { console.error('[depreciation]', d.id, e.message); }
  }
  return null;
});

// Manual journal entries (opening balances, bank transfers, corrections).
// One that waits for approval (approval.status pending: the Approval Rules,
// functions/approval-matrix.js) is checked now and posted once approved.
function _manualLines(r) {
  return (Array.isArray(r.lines) ? r.lines : []).map((l) => ({ account: Number(l.account), debit: Math.round((Number(l.debit) || 0) * 100) / 100, credit: Math.round((Number(l.credit) || 0) * 100) / 100 }))
    .filter((l) => l.debit > 0 || l.credit > 0);
}
function _manualError(r, lines) {
  const known = (a) => !!acc.CHART[a] || (r.customAccounts || []).includes(a);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r.date || ''))) return 'A date is needed.';
  if (lines.length < 2) return 'At least two lines are needed.';
  if (lines.some((l) => !Number.isInteger(l.account) || (!known(l.account) && !(l.account >= 1000 && l.account <= 6999)))) return 'An account number is not in the chart.';
  if (lines.some((l) => l.debit > 0 && l.credit > 0)) return 'A line is either a debit or a credit.';
  if (!acc.balanced(lines)) return 'Debits and credits must be equal.';
  // The approval level was chosen by this total (firestore.rules): it must be the real one.
  const debits = Math.round(lines.reduce((s, l) => s + l.debit, 0) * 100) / 100;
  if (r.total !== undefined && Math.abs((Number(r.total) || 0) - debits) > 0.005) return 'The total does not match the debits.';
  return '';
}
async function _postManual(ref0, id, r) {
  const lines = _manualLines(r);
  const error = _manualError(r, lines);
  if (error) { await ref0.update({ status: 'refused', error }); return null; }
  if (AM.isPending(r) || AM.isRejected(r)) return null;
  const ref = _JOURNAL().doc(`manual_${id}`);
  await db().runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return;
    // A month closed since the entry was asked for (it waited for approval):
    // it is not posted; the person enters it again in the open month.
    const closedErr = PC.dateProblem(r.date, PC.through((await tx.get(_PCSTATE())).data()));
    if (closedErr) { tx.update(ref0, { status: 'refused', error: closedErr }); return; }
    const entry = { date: r.date, sourceType: 'manual', sourceKey: `manual:${id}`, sourceRef: String(r.ref || '').slice(0, 60),
      memo: String(r.memo || 'Journal entry').slice(0, 200), lines, accounts: [...new Set(lines.map((l) => l.account))],
      total: lines.reduce((s, l) => s + l.debit, 0), auto: false, createdBy: r.createdBy || '', createdByName: r.createdByName || '', createdAt: new Date().toISOString(),
      ...(r.approval ? { approvedBy: r.approval.decidedBy || '', approvedByName: r.approval.decidedByName || '' } : {}) };
    tx.set(ref, entry);
    _countInMonth(tx, ref.id, entry);
    tx.update(ref0, { status: 'posted', journalId: ref.id });
  });
  return null;
}
exports.ledgerManualEntry = functions.firestore.document(`${erp.erpCol('journal_requests')}/{id}`).onCreate((snap, ctx) => _postManual(snap.ref, ctx.params.id, snap.data() || {}));
exports.ledgerManualEntryApproved = functions.firestore.document(`${erp.erpCol('journal_requests')}/{id}`).onUpdate((ch, ctx) => {
  const b = ch.before.data() || {}, a = ch.after.data() || {};
  if (a.status || !AM.isPending(b) || AM.state(a) !== 'approved') return null;
  return _postManual(ch.after.ref, ctx.params.id, a);
});

// Post every existing record once (safe to run again: only differences are posted)
exports.ledgerRebuild = functions.runWith({ timeoutSeconds: 540, memory: '1GB' }).firestore.document(`${erp.erpCol('config')}/ledgerRebuild`).onWrite(async (ch) => {
  if (!ch.after.exists || ch.after.data().status !== 'requested') return null;
  const ref = ch.after.ref;
  const sources = [['invoices', 'invoice'], ['collections', 'collection'], ['credit_notes', 'credit_note'], ['stock_ledger', 'stock'],
    ['purchase_invoices', 'supplier_bill'], ['supplier_payments', 'supplier_payment'], ['supplier_returns', 'supplier_return'],
    ['expenses', 'expense'], ['hr_payslips', 'payslip'], ['staff_advances', 'staff_advance'], ['writeoffs', 'bad_debt'],
    ['assets', 'fixed_asset'], ['asset_depreciation', 'depreciation'], ['pos_books', 'pos_day']];
  const done = {};
  try {
    await ref.update({ status: 'running', startedAt: new Date().toISOString() });
    for (const [col, kind] of sources) {
      const snap = await db().collection(erp.erpCol(col)).get();
      let n = 0;
      for (const d of snap.docs) n += await _postLedger(kind, `${kind}:${d.id}`, d.data());
      done[col] = { records: snap.size, posted: n };
      await ref.update({ progress: done });
    }
    await ref.update({ status: 'done', finishedAt: new Date().toISOString(), progress: done });
  } catch (e) {
    await ref.update({ status: 'failed', error: e.message, progress: done });
  }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// WHATSAPP — official Cloud API sender, delivery statuses, consent, inbox,
// invoice sharing, payment confirmations, campaigns (functions/wa-cloud.js).
// ERP → Settings → WhatsApp: sender 'web' (wa-sender, the default) or
// 'cloud' (these functions send; wa-sender pauses via waStatus/outbox).
// ═══════════════════════════════════════════════════════════════
const wac = require('./wa-cloud');
const WA_CFG = () => db().doc(`${erp.erpCol('config')}/whatsapp`);
// One form for every WhatsApp number (international digits, e.g. 60123456789),
// so a customer's chat, consent and outlet always match.
const _pk = (p) => wa.normPhone(p) || String(p || '').replace(/\D/g, '');
const WA_CONV = (p) => db().doc(`waConversations/${_pk(p)}`);
const WA_CONTACT = (p) => db().doc(`waContacts/${_pk(p)}`);
const _waOut = async (id, doc) => (!(await _waOn()) ? false : db().doc(`waOutbox/${String(id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 200)}`).create({ status: 'pending', attempts: 0, createdAt: new Date().toISOString(), ...doc })
  .then(() => true, (e) => { if (e.code === 6) return false; throw e; }));

// Tell wa-sender whether to send (it pauses while the Cloud API sends).
exports.waSenderMode = functions.firestore.document(`${erp.erpCol('config')}/whatsapp`).onWrite(async (ch) => {
  const sender = ch.after.exists && ch.after.data().sender === 'cloud' ? 'cloud' : 'web';
  await db().doc('waStatus/outbox').set({ sender, at: new Date().toISOString() }, { merge: true });
  return null;
});

// Send one outbox message through the Cloud API (claimed once in a transaction).
async function _cloudSend(ref, cfg) {
  const claimed = await db().runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || !['pending', 'retry'].includes(s.data().status)) return null;
    tx.update(ref, { status: 'sending', via: 'cloud', lockedAt: new Date().toISOString() });
    return s.data();
  });
  if (!claimed) return null;
  const m = claimed;
  const contact = (await WA_CONTACT(m.to).get()).data() || null;
  const p = wac.cloudPayload(m, { contact, now: Date.now(), cfg });
  if (p.error) return ref.update({ status: 'failed', error: p.error });
  const keys = await _waCloudKeys();
  const phoneId = cfg.cloudPhoneNumberId || ((await _waoCfg()).cloud || {}).phoneNumberId;
  if (!keys.token || !phoneId) return ref.update({ status: 'failed', error: 'Cloud API not set up (phone number ID and access token)' });
  let status = 0, code = 0, j = {};
  try {
    const r = await fetch(`${GRAPH}/${phoneId}/messages`, { method: 'POST', headers: { Authorization: `Bearer ${keys.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(p.body), signal: AbortSignal.timeout(20000) });
    status = r.status; j = await r.json().catch(() => ({}));
    code = (j.error && j.error.code) || 0;
    if (r.ok) return ref.update({ status: 'sent', sentAt: new Date().toISOString(), waId: (j.messages && j.messages[0] && j.messages[0].id) || '', kindSent: p.body.type, error: '' });
  } catch (e) { j = { error: { message: e.message } }; }
  const attempts = (m.attempts || 0) + 1;
  const error = `WhatsApp API ${status || 'network'}${code ? ' ' + code : ''}: ${(j.error && j.error.message) || 'error'}`.slice(0, 300);
  const again = wac.retryable(status, code) && attempts < wac.MAX_ATTEMPTS;
  return ref.update({ status: again ? 'retry' : 'failed', attempts, error, ...(again ? { nextAttemptAt: wac.nextAttemptAt(attempts, Date.now()) } : {}) });
}

// Every new outbox message: consent check; in cloud mode, send it.
exports.waOutboxSend = functions.firestore.document('waOutbox/{id}').onCreate(async (snap) => {
  const m = snap.data();
  if (m.status !== 'pending') return null;
  // Not in the plan: never sent (shop sign-in codes are part of the website, so they still go).
  if (!snap.id.startsWith('login_') && !(await _waOn())) return snap.ref.update({ status: 'not_in_plan' });
  const contact = m.to ? (await WA_CONTACT(m.to).get()).data() : null;
  if (m.event !== 'consent' && !wac.allowed(m.event, contact, m.outletConsent ? { waPromoConsent: true } : null)) return snap.ref.update({ status: 'opted_out' });
  const cfg = (await WA_CFG().get()).data() || {};
  if (cfg.sender !== 'cloud') return null; // wa-sender sends it
  return _cloudSend(snap.ref, cfg);
});

// Try again the messages that failed for a passing reason.
exports.waCloudRetry = functions.pubsub.schedule('every 10 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = (await WA_CFG().get()).data() || {};
  if (cfg.sender !== 'cloud') return null;
  const now = new Date().toISOString();
  const due = (await db().collection('waOutbox').where('status', '==', 'retry').limit(100).get()).docs.filter((d) => (d.data().nextAttemptAt || '') <= now);
  for (const d of due) await _cloudSend(d.ref, cfg).catch((e) => console.error('[WA retry]', d.id, e.message));
  return null;
});

// Inbox: an incoming message (from the Cloud API or from wa-sender)
async function _inboxIn({ from, name, text, type, mediaId, fileName, at, waId, jid, mediaPath, mime }) {
  const key = _pk(from);
  if (!key) return;
  const msgId = `in_${String(waId || at).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 120)}`;
  const isNew = await db().runTransaction(async (tx) => {
    const [c, mm] = await Promise.all([tx.get(WA_CONV(key)), tx.get(WA_CONV(key).collection('messages').doc(msgId))]);
    if (mm.exists) return false; // the webhook sent it again
    const cur = c.exists ? c.data() : {};
    tx.set(WA_CONV(key), { phone: key, name: name || cur.name || '', jid: jid || cur.jid || '', lastAt: at, lastText: String(text || `[${type || 'message'}]`).slice(0, 140),
      lastDir: 'in', unread: (cur.unread || 0) + 1, status: 'open', ...(c.exists ? {} : { createdAt: at, assignedTo: '' }) }, { merge: true });
    tx.set(mm.ref, { dir: 'in', text: String(text || '').slice(0, 4000), type: type || 'text', mediaId: mediaId || '', fileName: fileName || '', at, waId: waId || '',
      ...(mediaPath ? { mediaPath, mime: mime || '' } : {}) });
    return true;
  });
  if (!isNew) return;
  // Cloud API: fetch the photo / file from Meta into Storage for the inbox
  if (mediaId && !mediaPath) await _cloudMedia(mediaId, key, msgId).catch((e) => console.error('[WhatsApp media]', e.message));
  const cmd = wac.consentCommand(text);
  const consent = cmd === 'promo_off' ? { promoOptOut: true, optIn: false, optOutAt: at } : cmd === 'all_off' ? { allOptOut: true, promoOptOut: true, optIn: false, optOutAt: at }
    : cmd === 'on' ? { optIn: true, promoOptOut: false, allOptOut: false, optInAt: at } : {};
  await WA_CONTACT(key).set({ lastInboundAt: at, name: name || '', ...consent }, { merge: true });
  if (cmd) {
    const reply = { promo_off: 'You will not get offers from us any more. Order updates still come. Reply START to get offers again.',
      all_off: 'We will not send you WhatsApp messages any more. Reply START to hear from us again.',
      on: 'Thank you! You will get our offers on WhatsApp. Reply STOP any time to stop them.' }[cmd];
    await _waOut(`consent_${key}_${Date.now()}`, { to: key, jid: jid || '', text: reply, event: 'consent', outletName: name || '' });
  }
}

// A file sent to the business number (Cloud API): Meta keeps it for a short
// time only, so it is copied to Storage wa_media/{phone}/{message}.{ext}.
const MEDIA_MAX = 20 * 1024 * 1024;
async function _cloudMedia(mediaId, key, msgId) {
  const ref = WA_CONV(key).collection('messages').doc(msgId);
  const keys = await _waCloudKeys();
  if (!keys.token) { await ref.set({ mediaError: 'Cloud API token not set' }, { merge: true }); return; }
  const auth = { Authorization: `Bearer ${keys.token}` };
  const info = await (await fetch(`${GRAPH}/${encodeURIComponent(mediaId)}`, { headers: auth, signal: AbortSignal.timeout(20000) })).json();
  if (!info || !info.url) throw new Error((info && info.error && info.error.message) || 'no media url');
  if (Number(info.file_size) > MEDIA_MAX) { await ref.set({ mediaError: 'File larger than 20 MB: open it in WhatsApp' }, { merge: true }); return; }
  const r = await fetch(info.url, { headers: auth, signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`download ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const mime = String(info.mime_type || 'application/octet-stream').split(';')[0];
  const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' })[mime] || 'bin';
  const path = `wa_media/${key}/${msgId}.${ext}`;
  await admin.storage().bucket().file(path).save(buf, { contentType: mime, resumable: false });
  await ref.set({ mediaPath: path, mime }, { merge: true });
}

// Inbox: sent messages (both senders) and their delivery status
exports.waOutboxToInbox = functions.firestore.document('waOutbox/{id}').onUpdate(async (ch, ctx) => {
  const a = ch.after.data(), b = ch.before.data();
  const key = _pk(a.to);
  if (!key) return null;
  const msgRef = WA_CONV(key).collection('messages').doc(`out_${ctx.params.id}`);
  if (a.status === 'sent' && b.status !== 'sent') {
    const at = a.sentAt || new Date().toISOString();
    await msgRef.set({ dir: 'out', text: String(a.text || '').slice(0, 4000), event: a.event || '', at, status: 'sent', by: a.byName || (a.by ? 'Staff' : 'Automatic'), outboxId: ctx.params.id, waId: a.waId || '' }, { merge: true });
    await WA_CONV(key).set({ phone: key, name: a.outletName || '', lastAt: at, lastText: String(a.text || '').slice(0, 140), lastDir: 'out', status: 'open' }, { merge: true });
  } else if (a.deliveryStatus && a.deliveryStatus !== b.deliveryStatus) {
    await msgRef.set({ status: a.deliveryStatus }, { merge: true });
  } else if (['failed', 'opted_out', 'invalid_number', 'expired'].includes(a.status) && a.status !== b.status && a.event === 'reply') {
    await msgRef.set({ dir: 'out', text: String(a.text || '').slice(0, 4000), at: new Date().toISOString(), status: a.status, error: a.error || '', by: a.byName || 'Staff' }, { merge: true });
  }
  return null;
});

// Inbox and sharing requests from the ERP: replies and invoices
exports.waRequest = functions.firestore.document(`${erp.erpCol('wa_requests')}/{id}`).onCreate(async (snap, ctx) => {
  const r = snap.data() || {};
  try {
    if (r.kind === 'reply') {
      const key = _pk(r.phone);
      const conv = (await WA_CONV(key).get()).data() || {};
      const text = String(r.text || '').trim().slice(0, 4000);
      if (!key || !text) throw new Error('A number and a message are needed');
      await WA_CONV(key).collection('messages').doc(`out_reply_${ctx.params.id}`).set({ dir: 'out', text, at: new Date().toISOString(), status: 'queued', by: r.byName || 'Staff', event: 'reply' });
      await WA_CONV(key).set({ unread: 0, lastAt: new Date().toISOString(), lastText: text.slice(0, 140), lastDir: 'out' }, { merge: true });
      await _waOut(`reply_${ctx.params.id}`, { to: key, jid: conv.jid || '', text, event: 'reply', by: r.by || '', byName: r.byName || '', outletName: conv.name || '' });
    } else if (r.kind === 'invoice') {
      const inv = (await db().doc(`${erp.erpCol('invoices')}/${r.invoiceId}`).get()).data();
      if (!inv) throw new Error('Invoice not found');
      const outlet = inv.outletId ? (await db().doc(`outlets/${inv.outletId}`).get()).data() || {} : {};
      const to = _pk(r.phone || inv.customerPhone || outlet.phone || outlet.whatsapp);
      if (!to) throw new Error('No phone number for this customer');
      let token = outlet.portalToken;
      if (inv.outletId && !portal.isValidToken(token)) {
        token = require('crypto').randomBytes(16).toString('hex');
        await db().doc(`outlets/${inv.outletId}`).update({ portalToken: token, portalCreatedAt: new Date().toISOString(), portalCreatedBy: 'whatsapp' }).catch(() => {});
      }
      const bal = inv.balance !== undefined ? inv.balance : inv.status === 'paid' ? 0 : inv.total;
      const money = (n) => 'RM ' + (Number(n) || 0).toFixed(2);
      const link = portal.isValidToken(token) ? `\n\n🧾 View and download: ${wa.DEFAULT_CONFIG.portalBase}${token}` : '';
      const text = `Invoice *${inv.invoiceNo}* · ${inv.date || ''}\nTotal ${money(inv.total)}${bal > 0.005 ? ` · Balance ${money(bal)}${inv.dueDate ? ` (due ${inv.dueDate})` : ''}` : ' · Paid, thank you'}${link}`;
      await _waOut(`inv_${ctx.params.id}`, { to, text, event: 'invoice', orderId: inv.orderId || '', orderNo: inv.invoiceNo || '', outletId: inv.outletId || '', outletName: inv.customer || '', by: r.by || '', byName: r.byName || '' });
    } else throw new Error('Unknown request');
    await snap.ref.update({ status: 'queued' });
  } catch (e) { await snap.ref.update({ status: 'failed', error: e.message }); }
  return null;
});

// "Payment received" to the customer when a payment is accepted
exports.waPaymentReceived = functions.firestore.document(`${erp.erpCol('collections')}/{id}`).onUpdate(async (ch, ctx) => {
  const a = ch.after.data(), b = ch.before.data();
  if (a.status !== 'accepted' || b.status === 'accepted' || !a.outletId) return null;
  const cfg = (await WA_CFG().get()).data() || {};
  if (!cfg.enabled || cfg.paymentMessages === false) return null;
  const outlet = (await db().doc(`outlets/${a.outletId}`).get()).data() || {};
  const to = _pk(outlet.phone || outlet.whatsapp);
  if (!to) return null;
  const link = portal.isValidToken(outlet.portalToken) ? `\n\n📋 Your account: ${wa.DEFAULT_CONFIG.portalBase}${outlet.portalToken}` : '';
  const text = `Payment received: *RM ${(Number(a.amount) || 0).toFixed(2)}*${a.date ? ' on ' + a.date : ''}${a.ref ? ` (ref ${a.ref})` : ''}. Thank you!${link}\n\n— ${cfg.senderName || 'ST Fresh Mart'}`;
  await _waOut(`pay_${ctx.params.id}`, { to, text, event: 'payment', outletId: a.outletId, outletName: outlet.name || '' });
  return null;
});

// Campaigns: approved ones go out at their time, only to customers who agreed
exports.waCampaignRun = functions.runWith({ timeoutSeconds: 300, memory: '512MB' }).pubsub.schedule('every 10 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const now = new Date().toISOString();
  const due = (await db().collection(erp.erpCol('wa_campaigns')).where('status', '==', 'approved').get()).docs.filter((d) => (d.data().scheduledAt || '') <= now);
  for (const d of due) {
    const go = await db().runTransaction(async (tx) => { const s = await tx.get(d.ref); if (s.data().status !== 'approved') return false; tx.update(d.ref, { status: 'sending', startedAt: now }); return true; });
    if (!go) continue;
    const c = d.data();
    try {
      const outlets = (await db().collection('outlets').get()).docs.map((x) => ({ id: x.id, v: x.data() }));
      const lastOrderAt = {};
      if (c.segment && c.segment.orderedWithinDays) {
        (await db().collection(erp.erpCol('orders')).get()).docs.forEach((x) => { const o = x.data(); const t = String(o.createdAt || ''); if (o.outletId && t > (lastOrderAt[o.outletId] || '')) lastOrderAt[o.outletId] = t; });
      }
      const aud = wac.campaignAudience(outlets, c.segment || {}, lastOrderAt, Date.now());
      const counts = { audience: aud.length, queued: 0, noPhone: 0, noConsent: 0 };
      for (const { id, v } of aud) {
        const to = _pk(v.phone || v.whatsapp);
        if (!to) { counts.noPhone++; continue; }
        const contact = (await WA_CONTACT(to).get()).data() || null;
        if (!wac.allowed('promo', contact, v)) { counts.noConsent++; continue; }
        const text = `${String(c.text || '').replace(/\{name\}/g, v.contact || v.name || '')}\n\nReply STOP to stop offers.`;
        if (await _waOut(`camp_${d.id}_${to}`, { to, text, event: 'promo', campaignId: d.id, outletId: id, outletName: v.name || '', outletConsent: v.waPromoConsent === true })) counts.queued++;
      }
      await d.ref.update({ status: 'done', finishedAt: new Date().toISOString(), counts });
    } catch (e) { await d.ref.update({ status: 'failed', error: e.message }); }
  }
  return null;
});

// ═══════════════════════════════════════════════════════════════
// BACKUPS — a full Firestore export every night to a Cloud Storage bucket
// (stsb_config/backup: { enabled, bucket }), and on demand (runNowAt).
// The website's project (stfreshperak) is exported the same night to its
// own bucket when shopEnabled and shopBucket are set (lastShopRun).
// Setup and restore: docs/OPERATIONS.md.
// ═══════════════════════════════════════════════════════════════
const BACKUP_CFG = () => db().doc(`${erp.erpCol('config')}/backup`);
const _BUCKET_OK = (b) => /^[a-z0-9][a-z0-9._-]{1,220}$/.test(String(b || ''));
const _PROJECT_OK = (p) => /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(String(p || ''));
// The shop's project: the functions' account needs "Cloud Datastore Import
// Export Admin" there, and write access on the shop's bucket.
async function _runShopBackup(cfg, reason) {
  const project = cfg.shopProject || 'stfreshperak';
  if (!cfg.shopEnabled || !_BUCKET_OK(cfg.shopBucket) || !_PROJECT_OK(project)) return null;
  const prefix = `gs://${cfg.shopBucket}/firestore/${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    const client = new (require('@google-cloud/firestore').v1.FirestoreAdminClient)();
    const [op] = await client.exportDocuments({ name: client.databasePath(project, '(default)'), outputUriPrefix: prefix, collectionIds: [] });
    await BACKUP_CFG().set({ lastShopRun: { at: new Date().toISOString(), reason, ok: true, project, to: prefix, operation: op.name || '' } }, { merge: true });
  } catch (e) {
    console.error('[backup shop]', e.message);
    await BACKUP_CFG().set({ lastShopRun: { at: new Date().toISOString(), reason, ok: false, project, error: e.message.slice(0, 300) } }, { merge: true });
  }
  return null;
}
async function _runBackup(reason) {
  const cfg = (await BACKUP_CFG().get()).data() || {};
  await _runShopBackup(cfg, reason);
  if (!cfg.enabled || !_BUCKET_OK(cfg.bucket)) return null;
  const project = process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
  const prefix = `gs://${cfg.bucket}/firestore/${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    const client = new (require('@google-cloud/firestore').v1.FirestoreAdminClient)();
    const [op] = await client.exportDocuments({ name: client.databasePath(project, '(default)'), outputUriPrefix: prefix, collectionIds: [] });
    await BACKUP_CFG().set({ lastRun: { at: new Date().toISOString(), reason, ok: true, to: prefix, operation: op.name || '' } }, { merge: true });
  } catch (e) {
    console.error('[backup]', e.message);
    await BACKUP_CFG().set({ lastRun: { at: new Date().toISOString(), reason, ok: false, error: e.message.slice(0, 300) } }, { merge: true });
  }
  return null;
}
exports.firestoreBackupDaily = functions.pubsub.schedule('every day 02:30').timeZone(LOC.timeZone).onRun(() => _runBackup('daily'));
exports.firestoreBackupNow = functions.firestore.document(`${erp.erpCol('config')}/backup`).onWrite((ch) => {
  const a = ch.after.exists ? ch.after.data() : {}, b = ch.before.exists ? ch.before.data() : {};
  return a.runNowAt && a.runNowAt !== b.runNowAt ? _runBackup('manual') : null;
});
// BACKUP CHECK (functions/backup-check.js): every morning, that last night's
// export finished and its files are complete; a problem is pushed.
const BKC = require('./backup-check');
async function _bkOne(label, enabled, run, prevBytes) {
  let op = null, files = null, filesError = '';
  if (enabled && run && run.ok && run.operation) {
    try {
      const client = new (require('@google-cloud/firestore').v1.FirestoreAdminClient)();
      const o = await client.checkExportDocumentsProgress(run.operation);
      const md = o.metadata || {};
      op = { done: !!o.done, error: o.error && o.error.message ? o.error.message : '', documents: Number((md.progressDocuments || {}).completedWork) || 0 };
    } catch (e) { console.warn('[backup check] operation', label, e.message); op = null; }
    const where = BKC.pathOf(run.to);
    if (where && op && op.done) {
      try {
        const [list] = await admin.storage().bucket(where.bucket).getFiles({ prefix: where.prefix });
        files = BKC.summarize(list.map((f) => ({ name: f.name, size: Number(f.metadata && f.metadata.size) || 0 })));
      } catch (e) { console.warn('[backup check] files', label, e.message); files = null; filesError = e.message; }
    }
  }
  return { ...BKC.evaluate({ label, enabled, run, op, files, filesError, prevBytes, now: new Date().toISOString() }), bytes: files ? files.bytes : 0 };
}
async function _backupCheck(reason) {
  const cfg = (await BACKUP_CFG().get()).data() || {};
  const prev = cfg.check || {};
  const erpR = await _bkOne('ERP', !!cfg.enabled, cfg.lastRun, prev.erpBytes);
  const shopR = await _bkOne('Website', !!cfg.shopEnabled, cfg.lastShopRun, prev.shopBytes);
  const nowIso = new Date().toISOString();
  const res = BKC.combine([erpR, shopR], nowIso);
  const check = { ...res, reason, erpBytes: erpR.ok && erpR.bytes ? erpR.bytes : (prev.erpBytes || 0), shopBytes: shopR.ok && shopR.bytes ? shopR.bytes : (prev.shopBytes || 0) };
  await BACKUP_CFG().set({ check }, { merge: true });
  await db().doc(`${erp.erpCol('backup_checks')}/${_todayLocal()}`).set(check);
  if (!res.ok) {
    await _sendPush(await _getAdminTokens(null), '⚠️ Backup problem', res.problems[0] + (res.problems.length > 1 ? ` (+${res.problems.length - 1} more)` : ''),
      { screen: 'settings', type: 'backup_check' }).catch(() => {});
  }
  return check;
}
exports.backupCheckDaily = functions.pubsub.schedule('15 8 * * *').timeZone(LOC.timeZone).onRun(() => _backupCheck('daily'));
exports.backupCheckNow = functions.firestore.document(`${erp.erpCol('config')}/backup`).onUpdate((ch) => {
  const a = ch.after.data() || {}, b = ch.before.data() || {};
  return a.checkNowAt && a.checkNowAt !== b.checkNowAt ? _backupCheck('manual') : null;
});

// ═══════════════════════════════════════════════════════════════
// ADMIN SIGN-IN CODES (functions/otp.js). The owner and admins confirm each
// new sign-in with a code from an authenticator app. A good code sets the
// custom claim otpAt = this sign-in's auth_time; firestore.rules gives admin
// powers only when they match. POST {action, code?, uid?} with the user's ID
// token (Authorization: Bearer):
//   status   → {required, enrolled, verified}
//   setup    → {secret, uri}       a new secret to scan (not active yet)
//   confirm  {code} → {recoveryCodes} the scanned secret is now active
//   verify   {code} → {ok}         a code, or a recovery code (used once)
//   reset    {uid?} → {ok}         remove a user's codes (the owner, for an
//                                  admin who lost their phone; anyone, for
//                                  themselves once verified)
// Secrets are in otpSecrets/{uid}, which no app can read (firestore.rules).
// ═══════════════════════════════════════════════════════════════
const OTP = require('./otp');
const OTP_DOC = (uid) => db().doc(`otpSecrets/${uid}`);
async function _otpRole(uid) {
  const [u, s] = await Promise.all([db().doc(`users/${uid}`).get(), db().doc(`${erp.erpCol('users')}/${uid}`).get()]);
  const roles = [u.exists ? u.get('role') : '', s.exists ? s.get('role') : ''].map((r) => String(r || ''));
  const owner = roles.includes('super_admin') || (u.exists && u.get('role') === 'admin' && u.get('isOwner') === true);
  return { needs: roles.some(OTP.needsOtp), owner, email: (u.exists && u.get('email')) || '' };
}
// Sign-in codes are optional, per company: config/subscription.adminOtp
// (saas/plan.js --admin-otp on). Off by default and for Sairah (no plan).
async function _otpOn() {
  // Required by the platform (the plan) or by the company's own policy (ERP → 🔒 Security).
  const [s, p] = await Promise.all([db().doc('config/subscription').get(), db().doc('config/security').get()]);
  return require('./security').otpRequired(s.exists ? s.data() : null, p.exists ? p.data() : null);
}
async function _otpMark(uid, authTime) {
  const user = await admin.auth().getUser(uid);
  await admin.auth().setCustomUserClaims(uid, { ...(user.customClaims || {}), otpAt: authTime });
}
async function _otpUnmark(uid) {
  const user = await admin.auth().getUser(uid);
  const claims = { ...(user.customClaims || {}) };
  delete claims.otpAt;
  await admin.auth().setCustomUserClaims(uid, claims);
}
exports.adminOtp = functions.https.onRequest(async (req, res) => {
  // The ID token is the credential (no cookies), so any origin may call.
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'Method not allowed' }); return; }
  const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
  if (!m) { res.status(401).json({ error: 'Sign in first.' }); return; }
  let tok;
  try { tok = await admin.auth().verifyIdToken(m[1], true); } catch (e) { res.status(401).json({ error: 'Sign in again.' }); return; }
  const uid = tok.uid;
  const body = typeof req.body === 'object' && req.body ? req.body : {};
  const action = String(body.action || '');
  const now = Date.now();
  try {
    const who = await _otpRole(uid);
    const ref = OTP_DOC(uid);
    const rec = (await ref.get()).data() || {};
    const enrolled = !!(rec.enabled && rec.secret);
    if (action === 'status') {
      res.json({ required: who.needs && await _otpOn(), enrolled, verified: OTP.sessionVerified(tok) });
      return;
    }
    if (action === 'reset') {
      const target = String(body.uid || uid);
      if (target !== uid) {
        // Only the owner, in a verified session, removes another admin's codes.
        if (!who.owner || !OTP.sessionVerified(tok)) { res.status(403).json({ error: 'Only the owner can reset another admin’s codes.' }); return; }
      } else if (enrolled && !OTP.sessionVerified(tok)) {
        res.status(403).json({ error: 'Enter a code first.' }); return;
      }
      await OTP_DOC(target).delete();
      await _otpUnmark(target).catch(() => {});
      await db().collection('audit_log').add({ action: 'otp_reset', userId: uid, userName: tok.name || tok.email || '', userRole: who.owner ? 'owner' : '',
        details: { target }, timestamp: admin.firestore.FieldValue.serverTimestamp() }).catch(() => {});
      res.json({ ok: true });
      return;
    }
    if (!who.needs) { res.status(403).json({ error: 'Sign-in codes are for the owner and admins.' }); return; }
    const locked = OTP.lockedUntil(rec, now);
    if (locked && (action === 'confirm' || action === 'verify')) {
      res.status(429).json({ error: `Too many wrong codes. Try again in ${Math.ceil((locked - now) / 60000)} min.` }); return;
    }
    if (action === 'setup') {
      if (enrolled) { res.status(409).json({ error: 'Codes are already set up for this account.' }); return; }
      const secret = OTP.newSecret();
      await ref.set({ pendingSecret: secret, pendingAt: now, enabled: false }, { merge: true });
      res.json({ secret, uri: OTP.otpauthUri(secret, who.email || tok.email || uid, String(body.issuer || 'STSB').slice(0, 40)) });
      return;
    }
    if (action === 'confirm' || action === 'verify') {
      const code = String(body.code || '');
      let ok = false;
      const patch = {};
      if (action === 'confirm') {
        if (enrolled) { res.status(409).json({ error: 'Codes are already set up for this account.' }); return; }
        if (!rec.pendingSecret || now - (rec.pendingAt || 0) > 30 * 60 * 1000) { res.status(410).json({ error: 'Start the setup again.' }); return; }
        const step = OTP.verify(rec.pendingSecret, code, now);
        if (step >= 0) {
          const rc = OTP.newRecoveryCodes();
          Object.assign(patch, { secret: rec.pendingSecret, enabled: true, enabledAt: now, lastStep: step, recoverySalt: rc.salt,
            recoveryHashes: rc.hashes, pendingSecret: admin.firestore.FieldValue.delete(), pendingAt: admin.firestore.FieldValue.delete() });
          ok = true;
          res.locals.recoveryCodes = rc.codes;
        }
      } else {
        if (!enrolled) { res.status(409).json({ error: 'Set up your authenticator app first.' }); return; }
        const step = OTP.verify(rec.secret, code, now, rec.lastStep == null ? -1 : rec.lastStep);
        if (step >= 0) { ok = true; patch.lastStep = step; } else {
          const i = OTP.matchRecovery(code, rec.recoverySalt, rec.recoveryHashes);
          if (i >= 0) {
            ok = true;
            patch.recoveryHashes = rec.recoveryHashes.filter((_, j) => j !== i);
            res.locals.recoveryLeft = patch.recoveryHashes.length;
          }
        }
      }
      if (!ok) {
        await ref.set(OTP.afterFail(rec, now), { merge: true });
        res.status(400).json({ error: 'Wrong code. Check the time on your phone and try the newest code.' }); return;
      }
      await ref.set({ ...patch, fails: 0, lockedUntil: 0, lastOkAt: now }, { merge: true });
      await _otpMark(uid, tok.auth_time);
      res.json({ ok: true, ...(res.locals.recoveryCodes ? { recoveryCodes: res.locals.recoveryCodes } : {}),
        ...(res.locals.recoveryLeft != null ? { recoveryLeft: res.locals.recoveryLeft } : {}) });
      return;
    }
    res.status(400).json({ error: 'Unknown action' });
  } catch (e) {
    console.error('[adminOtp]', e);
    res.status(500).json({ error: 'Could not check the code: ' + (e.message || 'error') });
  }
});

// ─────────────────────────────────────────────────────────────
// Approval alerts (functions/approval-alerts.js): a push, and a WhatsApp if
// switched on, to whoever the Approval Rules name when something starts
// waiting; reminders while it waits; a push to the person who asked once
// it is decided. Settings: stsb_config/approvalAlerts. Progress per item:
// stsb_approval_alerts/{kind}_{id} (server only).
// ─────────────────────────────────────────────────────────────
const AA = require('./approval-alerts');
const ACT = require('./acting');
const _aaMoney = (n) => LOC.money(Number(n) || 0, { group: false });

async function _aaSettings() {
  const snap = await db().doc(`${erp.erpCol('config')}/approvalAlerts`).get();
  return AA.settings(snap.exists ? snap.data() : {});
}

// Everyone who could be named: ERP staff (stsb_users) over Sales App users,
// by uid, with the owners.
async function _aaStaff() {
  const roles = [...AM.APPROVER_ROLES, 'admin'];
  const none = { docs: [] };
  const [u, uo, e, eo] = await Promise.all([
    db().collection('users').where('role', 'in', roles).get().catch(() => none),
    db().collection('users').where('isOwner', '==', true).get().catch(() => none),
    db().collection(erp.erpCol('users')).where('role', 'in', roles).get().catch(() => none),
    db().collection(erp.erpCol('users')).where('isOwner', '==', true).get().catch(() => none),
  ]);
  const by = new Map();
  for (const snap of [u, uo, e, eo]) for (const d of snap.docs) by.set(d.id, { ...(by.get(d.id) || {}), ...d.data(), uid: d.id });
  return [...by.values()];
}

async function _aaTokens(uids) {
  const tokens = new Set();
  for (const id of uids) (await _getTokenForUid(id)).forEach((t) => tokens.add(t));
  return [...tokens];
}

// One WhatsApp per person and message (create() refuses a repeat).
async function _aaWhatsApp(uids, staff, text, key) {
  if (!(await _waOn())) return; // WhatsApp not in the plan
  const nowIso = new Date().toISOString();
  for (const id of uids) {
    const p = staff.find((x) => x.uid === id) || {};
    const to = wa.normPhone(p.whatsapp || p.phone);
    if (!to) continue;
    await db().doc(`waOutbox/${key}_${to}`.slice(0, 1400)).create({
      to, text, event: 'approval_alert', orderId: key, orderNo: '', outletId: '', outletName: 'Approval alert',
      status: 'pending', attempts: 0, createdAt: nowIso,
    }).catch((err) => { if (err.code !== 6) console.warn('[approval alerts] whatsapp', err.message); });
  }
}

// Chain of command: pass an item one step up without a person (nobody holds
// the role it waits at, or it waited too long). The update starts the
// alert for the next role (change 'step').
async function _chainPass(kind, id, why) {
  const k = AA.KINDS[kind];
  const ref = db().doc(`${erp.erpCol(k.col)}/${id}`);
  const f = AA.stepFields(kind);
  return db().runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (!cur.exists || k.phase(cur.data()) !== 'waiting') return false;
    const up = AA.passUp(kind, cur.data(), why, new Date().toISOString());
    if (!up) return false;
    tx.update(ref, { [f.at]: up.next, [f.steps]: FieldValue.arrayUnion(up.step) });
    return true;
  });
}

// Acting approvers whose window is still open (functions/acting.js).
async function _aaActing() {
  const snap = await db().collection(erp.erpCol('acting')).where('endMs', '>', Date.now()).get().catch(() => ({ docs: [] }));
  return snap.docs.map((x) => x.data());
}

async function _aaTellApprovers(kind, id, d, conf, reminder, n) {
  const [cfg, staff, acting] = await Promise.all([_approvalCfg(), _aaStaff(), _aaActing()]);
  const uids = AA.recipients(cfg, kind, d, staff, acting, Date.now());
  if (!uids.length) {
    if (AA.stepOf(kind, d)) await _chainPass(kind, id, 'nobody');
    return 0;
  }
  const msg = AA.waitingMessage(kind, id, d, _aaMoney, reminder);
  if (conf.push) {
    // One-tap approvals (functions/quick-approve.js): each approver's own
    // single-use token and an ✅ Approve button, within the set amount.
    const qa = await _qaSettings();
    if (QA.eligible(qa, kind, AA.KINDS[kind].amount(d))) {
      const at = AA.stepOf(kind, d), nowMs = Date.now();
      for (const u of uids) {
        const t = crypto.randomBytes(24).toString('hex');
        await db().doc(`${erp.erpCol('quick_tokens')}/${t}`).set(QA.tokenDoc({ uid: u, kind, id, atRole: at, amount: AA.KINDS[kind].amount(d), nowMs }));
        await _sendPush(await _aaTokens([u]), msg.title, msg.body, { ...msg.data, qt: t, qurl: _qaUrl() },
          { actions: [{ action: 'approve', title: '✅ Approve' }, { action: 'open', title: '👀 Review' }] });
      }
    } else await _sendPush(await _aaTokens(uids), msg.title, msg.body, msg.data);
  }
  if (conf.whatsapp) await _aaWhatsApp(uids, staff, AA.waText(kind, d, _aaMoney, reminder), `${AA.recordId(kind, id)}_${n || 0}`);
  return uids.length;
}

// ═══════════════ ONE-TAP APPROVALS (functions/quick-approve.js) ═══════════════
// The ✅ Approve button on an approval alert posts its token here (from the
// service worker, firebase-messaging-sw.js). The token is the person's, for
// one request at one step, used once within two days. Everything is checked
// again under the chain of command before the decision is recorded in
// their name. Each tap is kept on the token (stsb_quick_tokens, server only).
const QA = require('./quick-approve');
const crypto = require('crypto');
async function _qaSettings() {
  const snap = await db().doc(`${erp.erpCol('config')}/quickApprove`).get().catch(() => null);
  return QA.settings(snap && snap.exists ? snap.data() : {});
}
const _qaUrl = () => `https://us-central1-${process.env.GCLOUD_PROJECT || JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId}.cloudfunctions.net/quickDecision`;
const _qaRole = (r) => (r === 'super_admin' ? 'the Owner' : String(r || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
exports.quickDecision = functions.https.onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'POST');
  res.set('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).send('');
  if (req.method !== 'POST') return res.status(405).json({ ok: false, text: 'POST only' });
  const t = String((req.body && req.body.t) || '');
  if (!/^[0-9a-f]{48}$/.test(t)) return res.status(400).json({ ok: false, title: 'Could not approve', text: 'This button is no longer valid. Open the ERP to decide.' });
  const tokRef = db().doc(`${erp.erpCol('quick_tokens')}/${t}`);
  try {
    const [cfg, staff, acting, qa] = await Promise.all([_approvalCfg(), _aaStaff(), _aaActing(), _qaSettings()]);
    const out = await db().runTransaction(async (tx) => {
      const tokSnap = await tx.get(tokRef);
      const tok = tokSnap.exists ? tokSnap.data() : null;
      const nowMs = Date.now();
      let why = QA.tokenProblem(tok, nowMs);
      if (why) return { ok: false, text: why };
      const k = AA.KINDS[tok.kind];
      if (!k || !QA.eligible(qa, tok.kind, tok.amount)) return { ok: false, text: 'Approving from the phone is off for this request. Open the ERP to decide.' };
      const ref = db().doc(`${erp.erpCol(k.col)}/${tok.id}`);
      const snap = await tx.get(ref);
      const d = snap.exists ? snap.data() : {};
      const p = staff.find((x) => x.uid === tok.uid);
      if (!p || (p.status && p.status !== 'active')) return { ok: false, text: 'Your account is not active.' };
      const person = { ...p, uid: tok.uid, acting: ACT.activeFor(acting, tok.uid, nowMs) };
      const kind = AA.KINDS[tok.kind].matrix || tok.kind;
      const amount = k.amount(d);
      const item = { amount, requestedBy: String(k.by(d) || ''), atRole: AA.stepOf(tok.kind, d), zoneId: String(d.zoneId || '') };
      why = QA.itemProblem(tok, snap.exists ? k.phase(d) : '', item.atRole, snap.exists && AM.mayApprove(cfg, kind, item, person));
      if (why) { tx.update(tokRef, { usedAt: new Date(nowMs).toISOString(), result: 'refused', why }); return { ok: false, text: why }; }
      if (amount > tok.amount + 0.005) { tx.update(tokRef, { usedAt: new Date(nowMs).toISOString(), result: 'refused', why: 'amount changed' }); return { ok: false, text: 'The amount changed since this alert. Open the ERP to decide.' }; }
      const nowIso = new Date(nowMs).toISOString();
      const n = AM.decide(cfg, kind, d.approval, amount, person, true, '', nowIso);
      tx.update(ref, { ...QA.patch(tok.kind, n, true), updatedAt: nowIso });
      tx.update(tokRef, { usedAt: nowIso, result: n.status === 'pending' ? 'passed' : 'approved', ua: String(req.get('user-agent') || '').slice(0, 200) });
      return { ok: true, ...QA.resultText(n, k.label, _aaMoney(amount), _qaRole) };
    });
    console.log(`[quick approve] ${t.slice(0, 6)}… ${out.ok ? out.title : 'refused: ' + out.text}`);
    return res.json(out.ok ? out : { title: 'Could not approve', ...out });
  } catch (e) {
    console.error('[quick approve]', e.message);
    return res.status(500).json({ ok: false, title: 'Could not approve', text: 'Something went wrong. Open the ERP to decide.' });
  }
});

// Every morning at 8 (Monday to Saturday): each approver hears how many
// requests wait for them and the oldest (stsb_config/quickApprove morning).
exports.approvalMorningSummary = functions.pubsub.schedule('0 8 * * 1-6').timeZone(LOC.timeZone).onRun(async () => {
  const qa = await _qaSettings();
  if (!qa.morning) return null;
  const [cfg, staff, acting, waits] = await Promise.all([_approvalCfg(), _aaStaff(), _aaActing(),
    db().collection(erp.erpCol('approval_alerts')).where('status', '==', 'waiting').get()]);
  const nowMs = Date.now(), list = [];
  for (const rec of waits.docs) {
    const r = rec.data(), k = AA.KINDS[r.kind];
    if (!k) continue;
    const item = await db().doc(`${erp.erpCol(k.col)}/${r.id}`).get();
    if (!item.exists || k.phase(item.data()) !== 'waiting') continue;
    list.push({ uids: AA.recipients(cfg, r.kind, item.data(), staff, acting, nowMs), hours: (nowMs - (Date.parse(r.sentAt || '') || nowMs)) / 3600e3 });
  }
  const today = _todayLocal();
  let sent = 0;
  for (const g of QA.morning(list)) {
    const m = QA.morningMessage(g, today);
    await _sendPush(await _aaTokens([g.uid]), m.title, m.body, m.data);
    sent++;
  }
  console.log(`[approvals] morning summary to ${sent} approver(s), ${list.length} waiting`);
  return null;
});

async function _aaRun(kind, id, d, what) {
  const conf = await _aaSettings();
  const ref = db().doc(`${erp.erpCol('approval_alerts')}/${AA.recordId(kind, id)}`);
  const nowIso = new Date().toISOString();
  const k = AA.KINDS[kind];
  if (what === 'waiting' || what === 'step') {
    // Once per step it waits at (a repeated trigger finds it waiting there).
    const at = AA.stepOf(kind, d);
    const fresh = await db().runTransaction(async (tx) => {
      const cur = await tx.get(ref);
      if (cur.exists && cur.data().status === 'waiting' && String(cur.data().atRole || '') === at) return false;
      // firstAt: when it first waited (kept across steps) for Approval Delays.
      const firstAt = (cur.exists && cur.data().status === 'waiting' && (cur.data().firstAt || cur.data().sentAt)) || nowIso;
      tx.set(ref, { kind, id: String(id), status: 'waiting', sentAt: nowIso, lastSentAt: nowIso, reminders: 0, firstAt,
        amount: k.amount(d), requestedBy: String(k.by(d) || ''), atRole: at });
      return true;
    });
    if (!fresh) return;
    const told = await _aaTellApprovers(kind, id, d, conf, null, 0);
    await ref.update({ told });
    return;
  }
  // Decided: close the record and tell the person who asked.
  await ref.set({ status: what, decidedAt: nowIso }, { merge: true });
  const by = String(k.by(d) || '');
  if (by && conf.push) {
    const msg = AA.decisionMessage(kind, id, d, what, _aaMoney);
    await _sendPush(await _aaTokens([by]), msg.title, msg.body, msg.data);
  }
  // An approver's leave approved: ask them to name a stand-in for those
  // days, unless one is set already (functions/acting.js).
  if (kind === 'leave' && what === 'approved' && by && d.from) {
    try { await _actingNudge(by, d); } catch (e) { console.warn('[acting] nudge', e.message); }
  }
}

async function _actingNudge(uid, leave) {
  const [eu, ru] = await Promise.all([db().doc(`${erp.erpCol('users')}/${uid}`).get(), db().doc(`users/${uid}`).get()]);
  const role = AM.roleOf({ ...(ru.exists ? ru.data() : {}), ...(eu.exists ? eu.data() : {}) });
  const hold = ru.exists && ru.data().role === 'sub_admin' ? 'sub_admin' : role;
  if (!ACT.ROLES.includes(hold)) return;
  const mine = await db().collection(erp.erpCol('acting')).where('uid', '==', uid).get();
  if (!ACT.uncovered(mine.docs.map((x) => x.data()), uid, leave.from, leave.to || leave.from)) return;
  await _sendPush(await _aaTokens([uid]), '🙋 Name a stand-in for your leave',
    `You approve requests as ${hold.replace(/_/g, ' ')}. Choose who decides for you ${leave.from} → ${leave.to || leave.from}: ERP → Approvals → Acting approver (or Sales App → My HR → Team).`.slice(0, 180),
    { screen: 'approvals', type: 'acting', notifId: `act_${uid}_${leave.from}` });
}

function _aaTrigger(kind) {
  return functions.firestore.document(`${erp.erpCol(AA.KINDS[kind].col)}/{id}`).onWrite(async (ch, ctx) => {
    const before = ch.before.exists ? ch.before.data() : null;
    const after = ch.after.exists ? ch.after.data() : null;
    // HR: a request from an older app gets its first step here (the
    // requester's line manager); that update makes it wait.
    if (AA.KINDS[kind].start && after && !before && !after.atRole) {
      try {
        const u = after.uid ? await db().doc(`users/${after.uid}`).get() : null;
        const at = AA.startStep(kind, after, (u && u.exists && u.data().role) || after.staffRole);
        if (at) await ch.after.ref.update({ atRole: at, steps: [] });
      } catch (e) { console.error(`[hr chain] start ${kind} ${ctx.params.id}`, e.message); }
      return null;
    }
    const what = AA.change(kind, before, after);
    if (!what) return null;
    try { await _aaRun(kind, ctx.params.id, after, what); }
    catch (e) { console.error(`[approval alerts] ${kind} ${ctx.params.id}`, e.message); }
    return null;
  });
}
exports.approvalAlertBill = _aaTrigger('supplier_bill');
exports.approvalAlertSupplierPay = _aaTrigger('supplier_payment');
exports.approvalAlertPayRun = _aaTrigger('pay_run');
exports.approvalAlertExpense = _aaTrigger('expense');
exports.approvalAlertJournal = _aaTrigger('journal');
exports.approvalAlertCreditLimit = _aaTrigger('credit_limit');
exports.approvalAlertPurchaseOrder = _aaTrigger('purchase_order');
exports.approvalAlertWriteOff = _aaTrigger('write_off');
exports.approvalAlertDiscount = _aaTrigger('discount');
exports.approvalAlertStock = _aaTrigger('stock');
// HR chain of command (leave, claims, overtime, staff advances).
exports.approvalAlertLeave = _aaTrigger('leave');
exports.approvalAlertClaim = _aaTrigger('claim');
exports.approvalAlertOvertime = _aaTrigger('overtime');
exports.approvalAlertAdvance = _aaTrigger('advance');

// Chain of command for Sales App discounts (orders.discount.atRole; the
// Sales App decides them: js/discount-chain.js). Each time a discount
// reaches a new step, the people of that role are told — a Regional
// Manager only for their own zone. Nobody holds the role? It goes one
// step up by itself, and that step is kept on the order.
exports.discountChainAlert = functions.firestore.document('orders/{id}').onWrite(async (ch, ctx) => {
  const after = ch.after.exists ? ch.after.data() : null;
  const before = ch.before.exists ? ch.before.data() : null;
  const pend = (o) => !!(o && o.discount && o.discount.status === 'pending' && o.status !== 'Cancelled');
  if (!pend(after)) return null;
  const at = after.discount.atRole || 'sub_admin';
  if (pend(before) && (before.discount.atRole || 'sub_admin') === at) return null;
  try {
    const [staff, acting] = await Promise.all([_aaStaff(), _aaActing()]);
    const zone = String(after.zoneId || after._zoneId || '');
    const by = String(after.createdBy || '');
    const uids = [...new Set(staff.filter((p) => p.uid !== by && (!p.status || p.status === 'active')
      && (at === 'super_admin' ? (p.isOwner || AM.roleOf(p) === 'super_admin') : AM.roleOf(p) === at && (at !== 'sub_admin' || !zone || String(p.zoneId || '') === zone)))
      .map((p) => p.uid).concat(ACT.standIns(acting, at, zone, Date.now()).filter((u) => u !== by)))];
    if (!uids.length && at !== 'super_admin') {
      const next = AM.nextRole('discount', at);
      if (next) {
        await ch.after.ref.update({ 'discount.atRole': next,
          'discount.steps': FieldValue.arrayUnion({ role: at, by: 'system', name: 'Nobody holds this role', at: new Date().toISOString(), auto: 'nobody' }) });
      }
      return null;
    }
    const amt = Number(after.discount.amount) || 0;
    await _sendPush(await _aaTokens(uids), `🏷️ Discount needs your approval ${_aaMoney(amt)}`.slice(0, 80),
      `${after.createdByName || 'A rep'}: ${after.outletName || after.customer || 'an outlet'} · order ${_aaMoney(after.subtotal || after.total)}. Open the Sales App → Discounts to approve.`.slice(0, 180),
      { screen: 'discountChain', type: 'approval', kind: 'app_discount', id: String(ctx.params.id), notifId: `dch_${ctx.params.id}_${at}` });
  } catch (e) { console.error('[discount chain]', ctx.params.id, e.message); }
  return null;
});

// Every hour: remind the approvers of what still waits.
exports.approvalAlertReminders = functions.pubsub.schedule('every 60 minutes').timeZone(LOC.timeZone).onRun(async () => {
  const conf = await _aaSettings();
  if (!conf.remindHours || (!conf.maxReminders && !conf.escalateAfter)) return null;
  const now = Date.now();
  const snap = await db().collection(erp.erpCol('approval_alerts')).where('status', '==', 'waiting').get();
  let sent = 0;
  for (const rec of snap.docs) {
    const r = rec.data();
    // With escalation on, keep checking until the step is passed up.
    if (!AA.reminderDue(r, { ...conf, maxReminders: Math.max(conf.maxReminders, conf.escalateAfter ? conf.escalateAfter + 1 : 0) }, now)) continue;
    const k = AA.KINDS[r.kind];
    if (!k) continue;
    const item = await db().doc(`${erp.erpCol(k.col)}/${r.id}`).get();
    if (!item.exists || k.phase(item.data()) !== 'waiting') { await rec.ref.update({ status: 'closed', closedAt: new Date(now).toISOString() }); continue; }
    const n = (Number(r.reminders) || 0) + 1;
    try {
      // Chain of command: left waiting too long at one step → the next one up.
      if (AA.escalateDue(r.kind, item.data(), r, conf) && await _chainPass(r.kind, r.id, 'escalated')) { sent++; continue; }
      await _aaTellApprovers(r.kind, r.id, item.data(), conf, { hours: AA.hoursSince(r.sentAt, now) }, n);
      await rec.ref.update({ reminders: n, lastSentAt: new Date(now).toISOString() });
      sent++;
    } catch (e) { console.error('[approval alerts] reminder', rec.id, e.message); }
  }
  console.log(`[approval alerts] reminders sent: ${sent}`);
  return null;
});

// ═══════════════ LATE PAYER ALERT (functions/late-payers.js) ═══════════════
// Every morning: each outlet's usual and recent days late from the ERP
// invoices, kept in stsb_pay_habits/{outletId} for the Sales App badge and
// the credit hold. The rep hears once when an outlet starts slipping; the Head
// of Sales gets a summary. Saving the settings re-checks (without pushes).
const LP = require('./late-payers');
async function _latePayersRun(tell) {
  const [cfgSnap, invSnap, prevSnap] = await Promise.all([
    db().doc(`${erp.erpCol('config')}/latePayers`).get(),
    db().collection(erp.erpCol('invoices')).get(),
    db().collection(erp.erpCol('pay_habits')).get(),
  ]);
  const cfg = LP.settings(cfgSnap.exists ? cfgSnap.data() : {});
  const col = db().collection(erp.erpCol('pay_habits'));
  const prev = Object.fromEntries(prevSnap.docs.map((d) => [d.id, d.data()]));
  if (!cfg.on) {
    for (let i = 0; i < prevSnap.docs.length; i += 400) { const b = db().batch(); prevSnap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit(); }
    return { outlets: 0, slipping: 0, told: 0 };
  }
  const today = _todayLocal();
  const nowIso = new Date().toISOString();
  const list = LP.analyse(invSnap.docs.map((d) => ({ id: d.id, v: d.data() })), { today, extraDays: cfg.extraDays }).filter((h) => h.outletId);
  const keep = new Set(list.map((h) => h.outletId));
  const writes = [
    ...list.map((h) => (b) => b.set(col.doc(h.outletId), LP.habitDoc(h, cfg, prev[h.outletId], today, nowIso))),
    ...Object.keys(prev).filter((id) => !keep.has(id)).map((id) => (b) => b.delete(col.doc(id))),
  ];
  for (let i = 0; i < writes.length; i += 400) { const b = db().batch(); writes.slice(i, i + 400).forEach((w) => w(b)); await b.commit(); }
  let told = 0;
  if (tell) {
    if (cfg.tellRep) {
      for (const h of LP.newlySlipping(list, prev)) {
        if (!h.repId) continue;
        const msg = LP.repMessage(h, _aaMoney);
        try { await _sendPush(await _getTokenForUid(h.repId), msg.title, msg.body, msg.data); told++; }
        catch (e) { console.warn('[late payers] rep push', h.outletId, e.message); }
      }
    }
    const sum = cfg.tellHead ? LP.headSummary(list, _aaMoney) : null;
    if (sum) {
      const none = { docs: [] };
      const [u, e] = await Promise.all([
        db().collection('users').where('role', '==', 'head_of_sales').get().catch(() => none),
        db().collection(erp.erpCol('users')).where('role', '==', 'head_of_sales').get().catch(() => none),
      ]);
      const heads = [...new Set([...u.docs, ...e.docs].filter((d) => d.data().status !== 'inactive').map((d) => d.id))];
      if (heads.length) { await _sendPush(await _aaTokens(heads), sum.title, sum.body, sum.data); told += heads.length; }
    }
  }
  const slipping = list.filter((h) => h.level === 'slipping').length;
  console.log(`[late payers] ${list.length} outlets, ${slipping} slipping, ${told} told`);
  return { outlets: list.length, slipping, told };
}
exports.latePayersDaily = functions.runWith({ timeoutSeconds: 300, memory: '512MB' }).pubsub.schedule('41 7 * * *').timeZone(LOC.timeZone).onRun(async () => {
  try { await _latePayersRun(true); } catch (e) { console.error('[late payers]', e.message); }
  return null;
});
exports.latePayersSettings = functions.firestore.document(`${erp.erpCol('config')}/latePayers`).onWrite(async () => {
  try { await _latePayersRun(false); } catch (e) { console.error('[late payers] settings', e.message); }
  return null;
});

// ═══════════════ PROMISE TO PAY (functions/promises.js) ═══════════════
// stsb_promises: what a late outlet agreed to pay and by when. Payments are
// the ERP's stsb_collections (Sales App payments are copied there). A promise
// is marked kept as soon as the payments since it was made reach the amount,
// and broken by the morning check once the due date plus the grace days have
// passed. Every morning: reps get one push for the promises due today, the
// Head of Sales hears about the ones just broken, and with holdOrders on the
// outlets with too many broken promises get stsb_promise_holds/{outletId}
// (read by the Sales App and _creditHold).
const PTP = require('./promises');
const _PTP = () => db().collection(erp.erpCol('promises'));
async function _promiseCfg() {
  const s = await db().doc(`${erp.erpCol('config')}/promises`).get();
  return PTP.settings(s.exists ? s.data() : {});
}
async function _promisePayments(outletId) {
  const snap = await db().collection(erp.erpCol('collections')).where('outletId', '==', outletId).get();
  return snap.docs.map((d) => d.data());
}
// Brings the open promises up to date (all, or one outlet's). Returns the ones just broken.
async function _promiseUpdate(cfg, today, outletId) {
  let q = _PTP().where('status', '==', 'open');
  if (outletId) q = q.where('outletId', '==', outletId);
  const open = await q.get();
  const byOutlet = {};
  open.docs.forEach((d) => { (byOutlet[d.data().outletId] = byOutlet[d.data().outletId] || []).push(d); });
  const broken = [], nowIso = new Date().toISOString();
  for (const [oid, docs] of Object.entries(byOutlet)) {
    const pays = await _promisePayments(oid);
    for (const d of docs) {
      const p = d.data();
      const paid = PTP.paidToward(p, pays);
      const st = PTP.stateOf(p, paid, today, cfg.graceDays);
      if (st === 'open' && paid === Number(p.paid || 0)) continue;
      const patch = { paid, updatedAt: nowIso };
      if (st === 'kept') Object.assign(patch, { status: 'kept', keptOn: today });
      if (st === 'broken') { Object.assign(patch, { status: 'broken', brokenOn: today }); broken.push({ id: d.id, ...p, paid }); }
      await d.ref.update(patch);
    }
  }
  return { open: open.size, broken };
}
async function _promiseHolds(cfg, today) {
  // Only the last 90 days count (PTP.holds filters them).
  const [br, prev] = await Promise.all([
    _PTP().where('status', '==', 'broken').get(),
    db().collection(erp.erpCol('promise_holds')).get(),
  ]);
  const want = PTP.holds(br.docs.map((d) => d.data()), cfg, today, new Date().toISOString());
  const col = db().collection(erp.erpCol('promise_holds'));
  const writes = [
    ...Object.entries(want).map(([id, h]) => (b) => b.set(col.doc(id), h)),
    ...prev.docs.filter((d) => !want[d.id]).map((d) => (b) => b.delete(d.ref)),
  ];
  for (let i = 0; i < writes.length; i += 400) { const b = db().batch(); writes.slice(i, i + 400).forEach((w) => w(b)); await b.commit(); }
  return Object.keys(want).length;
}
async function _promisesDaily() {
  const cfg = await _promiseCfg();
  const today = _todayLocal();
  const { broken } = await _promiseUpdate(cfg, today);
  const held = await _promiseHolds(cfg, today);
  let told = 0;
  if (cfg.on && cfg.tellRep) {
    const due = await _PTP().where('status', '==', 'open').where('dueDate', '==', today).get();
    const byRep = {};
    due.docs.filter((d) => d.data().dueTold !== today).forEach((d) => { const r = d.data().repId; if (r) (byRep[r] = byRep[r] || []).push(d); });
    for (const [rep, docs] of Object.entries(byRep)) {
      const msg = PTP.repDueMessage(docs.map((d) => d.data()), _aaMoney);
      try { await _sendPush(await _getTokenForUid(rep), msg.title, msg.body, msg.data); told++; }
      catch (e) { console.warn('[promises] rep push', rep, e.message); }
      await Promise.all(docs.map((d) => d.ref.update({ dueTold: today })));
    }
  }
  const msg = cfg.on && cfg.tellHead ? PTP.brokenMessage(broken, _aaMoney) : null;
  if (msg) {
    const none = { docs: [] };
    const [u, e] = await Promise.all([
      db().collection('users').where('role', '==', 'head_of_sales').get().catch(() => none),
      db().collection(erp.erpCol('users')).where('role', '==', 'head_of_sales').get().catch(() => none),
    ]);
    const heads = [...new Set([...u.docs, ...e.docs].filter((d) => d.data().status !== 'inactive').map((d) => d.id))];
    if (heads.length) { await _sendPush(await _aaTokens(heads), msg.title, msg.body, msg.data); told += heads.length; }
  }
  console.log(`[promises] ${broken.length} broken, ${held} held, ${told} told`);
}
exports.promisesDaily = functions.runWith({ timeoutSeconds: 300, memory: '512MB' }).pubsub.schedule('51 7 * * *').timeZone(LOC.timeZone).onRun(async () => {
  try { await _promisesDaily(); } catch (e) { console.error('[promises]', e.message); }
  return null;
});
// A payment for an outlet with an open promise: marked kept at once.
exports.promiseKeep = functions.firestore.document(`${erp.erpCol('collections')}/{id}`).onWrite(async (ch) => {
  const after = ch.after.exists ? ch.after.data() : null;
  const before = ch.before.exists ? ch.before.data() : null;
  const oid = (after && after.outletId) || (before && before.outletId);
  if (!oid) return null;
  if (after && before && after.amount === before.amount && after.status === before.status && after.date === before.date && !!after._deleted === !!before._deleted) return null;
  try { await _promiseUpdate(await _promiseCfg(), _todayLocal(), oid); } catch (e) { console.error('[promises] keep', oid, e.message); }
  return null;
});
// A new promise: payments made earlier the same day count straight away.
exports.promiseCreated = functions.firestore.document(`${erp.erpCol('promises')}/{id}`).onCreate(async (snap) => {
  const oid = snap.data().outletId;
  if (oid) { try { await _promiseUpdate(await _promiseCfg(), _todayLocal(), oid); } catch (e) { console.error('[promises] created', e.message); } }
  return null;
});
exports.promisesSettings = functions.firestore.document(`${erp.erpCol('config')}/promises`).onWrite(async () => {
  try { await _promiseHolds(await _promiseCfg(), _todayLocal()); } catch (e) { console.error('[promises] settings', e.message); }
  return null;
});

// ═══════════════ CREDIT LIMIT REVIEW (functions/credit-review.js) ═══════════════
// stsb_credit_changes: a limit / term change Finance accepted in ERP → Credit
// review. Once it needs no approval or is approved (Approval Rules, kind
// credit_limit, on the increase), the outlet is changed here (root and zone
// copy, stamped updatedBy so the audit trail names who decided) and the rep
// is told. On the 1st of every month (and when the page asks with
// stsb_credit_review/request) the suggestions are counted into
// stsb_credit_review/latest for the Director's card; the monthly run also
// tells Finance how many suggestions wait.
const CR = require('./credit-review');
exports.creditChangeApply = functions.firestore.document(`${erp.erpCol('credit_changes')}/{id}`).onWrite(async (ch, ctx) => {
  if (!ch.after.exists) return null;
  const id = ctx.params.id;
  if (!CR.readyToApply({ id, ...ch.after.data() })) return null;
  let done = null;
  try {
    await db().runTransaction(async (tx) => {
      const cur = await tx.get(ch.after.ref);
      const d = { id, ...cur.data() };
      if (!CR.readyToApply(d)) return;
      const nowIso = new Date().toISOString();
      const rootRef = db().doc(`outlets/${d.outletId}`);
      const zRef = d.zoneId ? db().doc(`zones/${d.zoneId}/outlets/${d.outletId}`) : null;
      const [r, z] = zRef ? await tx.getAll(rootRef, zRef) : [await tx.get(rootRef), null];
      if (!r.exists && !(z && z.exists)) { tx.update(ch.after.ref, { applyError: 'The outlet no longer exists', updatedAt: nowIso }); return; }
      // Changed meanwhile (or asked from a wrong starting point): don't apply, review again.
      const curLimit = Number(((r.exists ? r.data() : z.data()) || {}).creditLimit) || 0;
      if (Math.abs(curLimit - (Number(d.from && d.from.creditLimit) || 0)) > 0.005) {
        tx.update(ch.after.ref, { applyError: 'The outlet\'s credit limit changed since this was asked; review it again', updatedAt: nowIso }); return;
      }
      const by = (d.approval && d.approval.decidedBy) || d.createdBy;
      const patch = CR.outletPatch(d, nowIso, by);
      if (r.exists) tx.update(rootRef, patch);
      if (z && z.exists) tx.update(zRef, patch);
      tx.update(ch.after.ref, { status: 'applied', appliedAt: nowIso, appliedBy: by, updatedAt: nowIso });
      done = d;
    });
  } catch (e) { console.error('[credit change]', id, e.message); await ch.after.ref.update({ applyError: e.message }).catch(() => {}); return null; }
  if (done && done.repId) {
    const msg = CR.repMessage(done, _aaMoney);
    try { await _sendPush(await _getTokenForUid(done.repId), msg.title, msg.body, msg.data); } catch (e) { console.warn('[credit change] rep push', e.message); }
  }
  return null;
});
async function _creditReviewRun(tell) {
  const none = { docs: [] };
  const [outs, inv, ptp, cfgS, lpS] = await Promise.all([
    db().collection('outlets').where('paymentType', '==', 'credit').get(),
    db().collection(erp.erpCol('invoices')).get(),
    db().collection(erp.erpCol('promises')).where('status', '==', 'broken').get().catch(() => none),
    db().doc(`${erp.erpCol('config')}/creditReview`).get(),
    db().doc(`${erp.erpCol('config')}/latePayers`).get(),
  ]);
  const today = _todayLocal();
  const invoices = inv.docs.map((d) => ({ id: d.id, v: d.data() }));
  const outlets = outs.docs.map((d) => ({ id: d.id, ...d.data() }));
  const habits = LP.analyse(invoices, { today, extraDays: LP.settings(lpS.exists ? lpS.data() : {}).extraDays });
  const list = CR.suggest({ outlets, invoices, habits, promises: ptp.docs.map((d) => d.data()), today, settings: cfgS.exists ? cfgS.data() : {} });
  const sum = CR.summary(outlets, invoices, list);
  await db().doc(`${erp.erpCol('credit_review')}/latest`).set({ ...sum, month: today.slice(0, 7), at: new Date().toISOString() });
  if (tell && list.length) {
    const staff = await _aaStaff();
    const uids = staff.filter((p) => ['finance', 'head_of_accounts'].includes(p.role) && p.status !== 'inactive').map((p) => p.uid);
    const body = [sum.raise && `${sum.raise} to raise`, sum.lower && `${sum.lower} to lower`, sum.cash && `${sum.cash} to move to cash`].filter(Boolean).join(', ');
    if (uids.length) await _sendPush(await _aaTokens(uids), `💳 Credit review: ${list.length} suggestion${list.length === 1 ? '' : 's'}`, `${body}. Open ERP → Credit review.`, { type: 'credit_review', page: 'creditReview' });
  }
  return sum;
}
exports.creditReviewMonthly = functions.runWith({ timeoutSeconds: 300, memory: '512MB' }).pubsub.schedule('17 8 1 * *').timeZone(LOC.timeZone).onRun(async () => {
  try { await _creditReviewRun(true); } catch (e) { console.error('[credit review]', e.message); }
  return null;
});
exports.creditReviewRequest = functions.firestore.document(`${erp.erpCol('credit_review')}/request`).onWrite(async (ch) => {
  if (!ch.after.exists) return null;
  try { await _creditReviewRun(false); } catch (e) { console.error('[credit review] request', e.message); }
  return null;
});

// ═══════════════ OUTLETS GOING QUIET (functions/quiet-outlets.js) ═══════════════
// Every morning: regular outlets that stopped ordering get a record in
// stsb_quiet_outlets (read by the Sales App and ERP → Quiet outlets); one that
// orders again is removed and noted in stsb_quiet_wins. On Mondays each rep
// gets one push with their quiet outlets and the Head of Sales a summary.
// A reason a rep gives (stsb_quiet_reasons) is copied onto the record.
const QO = require('./quiet-outlets');
const _QO = () => db().collection(erp.erpCol('quiet_outlets'));
const _qoDay = (v) => {
  if (v.date && /^\d{4}-\d{2}-\d{2}/.test(String(v.date))) return String(v.date).slice(0, 10);
  const c = v.createdAt;
  if (c && typeof c.toDate === 'function') return LOC.dayStr(c.toDate());
  return String(c || '').slice(0, 10);
};
async function _quietRun(tell) {
  const none = { docs: [] };
  const [cfgS, ords, outs, reps, prevS] = await Promise.all([
    db().doc(`${erp.erpCol('config')}/quietOutlets`).get(),
    db().collection('orders').select('outletId', 'date', 'createdAt', 'total', 'deliveredTotal', 'status', 'createdBy', 'createdByName').get(),
    db().collection('outlets').select('name', 'assignedRepId', 'createdBy', 'routeId', 'route', 'status', '_deleted').get(),
    db().collection('users').where('role', '==', 'sales_rep').get().catch(() => none),
    _QO().get(),
  ]);
  const cfg = QO.settings(cfgS.exists ? cfgS.data() : {});
  const prev = Object.fromEntries(prevS.docs.map((d) => [d.id, d.data()]));
  if (!cfg.on) {
    for (let i = 0; i < prevS.docs.length; i += 400) { const b = db().batch(); prevS.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref)); await b.commit(); }
    return { quiet: 0 };
  }
  const repName = Object.fromEntries(reps.docs.map((d) => [d.id, d.data().name || '']));
  const outlets = {};
  outs.docs.forEach((d) => { const o = d.data(); const rid = o.assignedRepId || ''; outlets[d.id] = { name: o.name, repId: rid, repName: repName[rid] || '', routeId: o.routeId, route: o.route, status: o.status, _deleted: o._deleted }; });
  const orders = ords.docs.map((d) => { const v = d.data(); return { outletId: v.outletId, day: _qoDay(v), total: v.deliveredTotal != null ? v.deliveredTotal : v.total, status: v.status, repId: v.createdBy, repName: v.createdByName }; });
  const today = _todayLocal(), nowIso = new Date().toISOString();
  const list = QO.analyse(orders, { today, settings: cfg, outlets });
  const quiet = list.filter((h) => h.level !== 'active');
  const keep = new Set(quiet.map((h) => h.outletId));
  const byId = Object.fromEntries(list.map((h) => [h.outletId, h]));
  const wins = [];
  const writes = quiet.map((h) => (b) => b.set(_QO().doc(h.outletId), QO.record(h, prev[h.outletId], today, nowIso)));
  for (const [id, p] of Object.entries(prev)) {
    if (keep.has(id)) continue;
    writes.push((b) => b.delete(_QO().doc(id)));
    const h = byId[id];
    if (QO.wonBack(p, h)) { const w = QO.winDoc(p, h, today); wins.push(w); writes.push((b) => b.set(db().doc(`${erp.erpCol('quiet_wins')}/${id}_${h.lastOrder}`), w)); }
  }
  for (let i = 0; i < writes.length; i += 400) { const b = db().batch(); writes.slice(i, i + 400).forEach((w) => w(b)); await b.commit(); }
  let told = 0;
  if (tell && QO.weekday(today) === 1) {
    if (cfg.tellRep) {
      const byRep = {};
      quiet.forEach((h) => { if (h.repId) (byRep[h.repId] = byRep[h.repId] || []).push(h); });
      for (const [rep, l] of Object.entries(byRep)) {
        const msg = QO.repMessage(l, _aaMoney);
        try { await _sendPush(await _getTokenForUid(rep), msg.title, msg.body, msg.data); told++; } catch (e) { console.warn('[quiet outlets] rep push', rep, e.message); }
      }
    }
    if (cfg.tellHead) {
      const since = QO.dayStr(QO.dayNum(today) - 7);
      const lastWeek = await db().collection(erp.erpCol('quiet_wins')).where('wonOn', '>=', since).get().catch(() => none);
      const msg = QO.headSummary(quiet, lastWeek.docs.map((d) => d.data()), _aaMoney);
      if (msg) {
        const [u, e] = await Promise.all([
          db().collection('users').where('role', '==', 'head_of_sales').get().catch(() => none),
          db().collection(erp.erpCol('users')).where('role', '==', 'head_of_sales').get().catch(() => none),
        ]);
        const heads = [...new Set([...u.docs, ...e.docs].filter((d) => d.data().status !== 'inactive').map((d) => d.id))];
        if (heads.length) { await _sendPush(await _aaTokens(heads), msg.title, msg.body, msg.data); told += heads.length; }
      }
    }
  }
  console.log(`[quiet outlets] ${quiet.length} quiet/lost, ${wins.length} won back, ${told} told`);
  return { quiet: quiet.length, wins: wins.length };
}
exports.quietOutletsDaily = functions.runWith({ timeoutSeconds: 300, memory: '1GB' }).pubsub.schedule('31 7 * * *').timeZone(LOC.timeZone).onRun(async () => {
  try { await _quietRun(true); } catch (e) { console.error('[quiet outlets]', e.message); }
  return null;
});
exports.quietOutletsSettings = functions.runWith({ timeoutSeconds: 300, memory: '1GB' }).firestore.document(`${erp.erpCol('config')}/quietOutlets`).onWrite(async () => {
  try { await _quietRun(false); } catch (e) { console.error('[quiet outlets] settings', e.message); }
  return null;
});
// A rep says why an outlet stopped ordering: shown on its record.
exports.quietReasonAdded = functions.firestore.document(`${erp.erpCol('quiet_reasons')}/{id}`).onCreate(async (snap) => {
  const r = snap.data();
  if (!r.outletId) return null;
  try {
    await _QO().doc(r.outletId).update({ reason: r.reason, reasonNote: r.note || '', reasonBy: r.createdByName || '', reasonAt: r.createdAt || new Date().toISOString() });
  } catch (e) { if (e.code !== 5) console.error('[quiet outlets] reason', e.message); }
  return null;
});

// ═══════════════ BUDGET VS ACTUAL (functions/budget.js) ═══════════════
// Every 3 hours: this month's spending per cost account against its budget
// (stsb_budgets/{year}). When an account passes the alert level (90 % unless
// set) and again when it passes 100 %, Finance, the Head of Accounts, the
// Directors and the owner get a push (and a WhatsApp if switched on) — once
// each: stsb_budget_alerts/{month}_{account}_{near|over} is created first.
const BUD = require('./budget');
async function _monthNet(m) {
  const status = await _JMONTHS().doc('_status').get();
  if (status.exists && status.data().status === 'done') {
    const snap = await _JMONTHS().where('month', '==', m).get();
    const net = {};
    for (const d of snap.docs) for (const [a, c] of Object.entries(d.data().net || {})) net[a] = (net[a] || 0) + (Number(c) || 0);
    return net;
  }
  const snap = await _JOURNAL().where('date', '>=', m + '-00').where('date', '<=', m + '-99').get();
  return (acc.monthTotals(snap.docs.map((d) => d.data())).months[m] || {}).net || {};
}
async function _budgetCheck(today) {
  const m = today.slice(0, 7);
  const bs = await db().doc(`${erp.erpCol('budgets')}/${m.slice(0, 4)}`).get();
  if (!bs.exists) return 0;
  const b = bs.data();
  const cmp = BUD.compare(b, m, await _monthNet(m), (a) => acc.nameOf(Number(a)), { chart: acc.CHART });
  const due = BUD.alertsDue(cmp, m, BUD.alertAtOf(b), []);
  if (!due.length) return 0;
  const staff = await _aaStaff();
  const uids = BUD.recipients(staff);
  let sent = 0;
  for (const a of due) {
    // Claim it first: a second run (or a retry) finds it there and sends nothing.
    const fresh = await db().doc(`${erp.erpCol('budget_alerts')}/${a.key}`).create({ month: m, account: a.row.account, kind: a.kind,
      budget: a.row.budget, actual: a.row.actual, pct: a.row.pct, told: uids.length, at: new Date().toISOString() }).then(() => true, (e) => { if (e.code !== 6) throw e; return false; });
    if (!fresh || !uids.length) continue;
    const msg = BUD.alertMessage(a, m, _aaMoney);
    await _sendPush(await _aaTokens(uids), msg.title, msg.body, msg.data);
    if (b.whatsapp === true) await _aaWhatsApp(uids, staff, `${msg.title}\n${msg.body}`, `budget_${a.key}`);
    sent++;
  }
  return sent;
}
exports.budgetAlerts = functions.pubsub.schedule('every 3 hours').timeZone(LOC.timeZone).onRun(async () => {
  try { await _budgetCheck(_todayLocal()); } catch (e) { console.error('[budget alerts]', e.message); }
  return null;
});

// ─────────────────────────────────────────────────────────────
// Who has access (functions/access-review.js, ERP → Who has access).
// stsb_access_review/latest: every staff member with their role, job title,
// status, last sign-in (Firebase Auth), last activity and whether an
// authenticator is set up (otpSecrets, which no app can read). Built every
// morning and when the page asks (stsb_access_review/request).
// The owner switches an account off or on with stsb_access_switch/{uid}
// { on, reason, by, requestedAt }: the server sets the status in users and
// stsb_users (stamped updatedBy, so audit_trail records who), blocks or
// allows sign-in, and signs the person out everywhere when switched off.
// ─────────────────────────────────────────────────────────────
const AR = require('./access-review');
const _AR_COL = () => erp.erpCol('access_review');
async function _accessAuth(uids) {
  const out = {};
  for (let i = 0; i < uids.length; i += 100) {
    const r = await admin.auth().getUsers(uids.slice(i, i + 100).map((uid) => ({ uid })));
    r.users.forEach((x) => {
      out[x.uid] = { lastSignIn: x.metadata.lastSignInTime || '', created: x.metadata.creationTime || '', disabled: x.disabled === true };
    });
  }
  return out;
}
async function _accessSnapshot(reason) {
  const [u, s, o, sub] = await Promise.all([
    db().collection('users').get(), db().collection(erp.erpCol('users')).get(),
    db().collection('otpSecrets').get(), db().doc('config/subscription').get(),
  ]);
  const A = {}, E = {}, O = {};
  u.docs.forEach((d) => { A[d.id] = d.data(); });
  s.docs.forEach((d) => { E[d.id] = d.data(); });
  o.docs.forEach((d) => { const v = d.data(); if (v.enabled && v.secret) O[d.id] = true; });
  const auths = await _accessAuth([...new Set([...Object.keys(A), ...Object.keys(E)])]);
  const staff = AR.build(A, E, auths, O);
  await db().doc(`${_AR_COL()}/latest`).set({
    staff, reason, at: FieldValue.serverTimestamp(), builtAt: new Date().toISOString(),
    twoStepRequired: await _otpOn(),
  });
  return staff.length;
}
exports.accessReviewDaily = functions.pubsub.schedule('10 6 * * *').timeZone(LOC.timeZone).onRun(async () => {
  try { await _accessSnapshot('daily'); } catch (e) { console.error('[access review]', e.message); }
  return null;
});
exports.accessReviewNow = functions.firestore.document(`${erp.erpCol('access_review')}/request`).onWrite(async (ch) => {
  if (!ch.after.exists) return null;
  const cur = await db().doc(`${_AR_COL()}/latest`).get();
  const at = cur.exists && cur.get('at') ? cur.get('at').toMillis() : 0;
  if (Date.now() - at < 60 * 1000) return null; // built in the last minute
  await _accessSnapshot('asked');
  return null;
});
exports.accessSwitch = functions.firestore.document(`${erp.erpCol('access_switch')}/{uid}`).onWrite(async (ch, ctx) => {
  if (!ch.after.exists) return null;
  const a = ch.after.data(), b = ch.before.exists ? ch.before.data() : {};
  if (!a.requestedAt || a.requestedAt === b.requestedAt) return null; // our own result, or nothing new
  const uid = ctx.params.uid;
  const [u, s] = await Promise.all([db().doc(`users/${uid}`).get(), db().doc(`${erp.erpCol('users')}/${uid}`).get()]);
  const target = { uid, ...(u.exists ? u.data() : {}), ...(s.exists ? s.data() : {}) };
  // firestore.rules let only the owner ask; the server rechecks the target.
  const problem = !u.exists && !s.exists ? 'No such staff member.'
    : AR.switchProblem(target, { uid: a.by }) || (u.exists && AR.isOwner(u.data()) ? 'The owner account cannot be switched off.' : '');
  if (problem) { await ch.after.ref.update({ error: problem, doneAt: new Date().toISOString() }); return null; }
  const on = a.on === true;
  const stamp = { status: on ? 'active' : 'disabled', updatedBy: a.by, [on ? 'switchedOnAt' : 'switchedOffAt']: new Date().toISOString() };
  if (u.exists) await u.ref.update(stamp);
  if (s.exists) await s.ref.update(stamp);
  await admin.auth().updateUser(uid, { disabled: !on }).catch((e) => console.error('[access switch]', e.message));
  if (!on) await admin.auth().revokeRefreshTokens(uid).catch(() => {});
  await ch.after.ref.update({ error: FieldValue.delete(), doneAt: new Date().toISOString() });
  await _accessSnapshot('switch').catch((e) => console.error('[access review]', e.message));
  return null;
});

// ─────────────────────────────────────────────────────────────
// Changing a staff member's role (functions/role-change.js): the owner, a
// Director, the HR Manager or an admin asks with stsb_role_changes/{id}
// { uid, role, zoneId?, reason, by, byName, requestedAt }. The server checks
// it again, sets the role in users and stsb_users (stamped updatedBy, so
// audit_trail records who), signs the person out everywhere so the new role
// applies at their next sign-in, tells them, and writes the result on the
// request (status done | refused), which stays as the log.
// ─────────────────────────────────────────────────────────────
const RC = require('./role-change');
async function _bothProfiles(uid) {
  const [u, s] = await Promise.all([db().doc(`users/${uid}`).get(), db().doc(`${erp.erpCol('users')}/${uid}`).get()]);
  const ud = u.exists ? u.data() : null, sd = s.exists ? s.data() : null;
  const merged = ud || sd ? { ...(ud || {}), ...(sd || {}), uid, isOwner: !!((ud && ud.isOwner) || (sd && sd.isOwner)), zoneId: (ud && ud.zoneId) || (sd && sd.zoneId) || '' } : null;
  return { u, s, merged };
}
exports.roleChange = functions.firestore.document(`${erp.erpCol('role_changes')}/{id}`).onCreate(async (snap) => {
  const r = snap.data();
  const nowIso = new Date().toISOString();
  const [by, target] = await Promise.all([_bothProfiles(String(r.by || '')), _bothProfiles(String(r.uid || ''))]);
  const opts = { reason: r.reason, zoneId: r.zoneId };
  const why = RC.problem(by.merged || { uid: r.by }, target.merged, String(r.role || ''), opts);
  if (why) { await snap.ref.update({ status: 'refused', error: why, doneAt: nowIso }); return null; }
  const p = RC.patch(by.merged, target.merged, r.role, opts, nowIso);
  if (target.u.exists) await target.u.ref.update(p.users);
  if (target.s.exists) await target.s.ref.update(p.erp);
  await admin.auth().revokeRefreshTokens(r.uid).catch((e) => console.error('[role change] sign out', e.message));
  await snap.ref.update({ status: 'done', from: p.users.previousRole, name: String(target.merged.name || ''), doneAt: nowIso });
  const label = String(r.role).replace(/_/g, ' ');
  await _sendPush(await _aaTokens([r.uid]), '👥 Your role has changed', `You are now ${label}. Sign in again to see your new pages.`, { screen: 'home' }).catch(() => {});
  return null;
});

// ─────────────────────────────────────────────────────────────
// Director Dashboard: the Monday summary (functions/director-dash.js).
// Every Monday at 08:00 a push to the Directors and the owner: last week's
// sales against the week before, payments collected, what is overdue, cash
// and bank, what waits for approval and low stock. Switched off with
// stsb_config/directorDigest { weekly: false } (ERP → Director Dashboard).
// ─────────────────────────────────────────────────────────────
const DD = require('./director-dash');
const ADL = require('./approval-delays');

async function _ddMoney() {
  const months = await db().collection(erp.erpCol('journal_months')).get();
  const M = acc.readMonthDocs(months.docs.map((d) => ({ id: d.id, v: d.data() })));
  if (M) return DD.moneyFromMonths(M.months, M.odd);
  // Month totals not built yet: the entries that touch cash, bank or unsorted payments
  const snap = await db().collection(erp.erpCol('journal')).where('accounts', 'array-contains-any', [DD.CASH, DD.BANK, DD.UNSORTED]).get();
  return DD.money(acc.balances(snap.docs.map((d) => d.data())));
}

exports.directorWeeklySummary = functions.pubsub.schedule('0 8 * * 1').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = await db().doc(`${erp.erpCol('config')}/directorDigest`).get();
  const dcfg = cfg.exists ? cfg.data() : {};
  const pushOn = dcfg.weekly !== false;
  const waWanted = dcfg.whatsapp !== false;
  if (!pushOn && !waWanted) return null;
  const today = _todayLocal();
  const W = DD.weeks(today);
  const [inv, col, money, waits, stock, staff] = await Promise.all([
    db().collection(erp.erpCol('invoices')).get(),
    db().collection(erp.erpCol('collections')).where('date', '>=', W.last.from).where('date', '<=', W.last.to + '\uf8ff').get(),
    _ddMoney(),
    db().collection(erp.erpCol('approval_alerts')).where('status', '==', 'waiting').get(),
    db().collection(erp.erpCol('inventory')).get(),
    _aaStaff(),
  ]);
  // Approval Delays: those decided in the last 7 days, for the average wait.
  const done = await db().collection(erp.erpCol('approval_alerts')).where('decidedAt', '>=', new Date(Date.now() - 7 * 864e5).toISOString()).get()
    .catch((e) => { console.warn('[director] decided approvals', e.message); return { docs: [] }; });
  const w = DD.weekly({ invoices: inv.docs.map((d) => d.data()), collections: col.docs.map((d) => d.data()) }, today);
  const now = Date.now();
  const wait = ADL.digestLine(waits.docs.map((d) => d.data()), done.docs.map((d) => d.data()), now);
  const low = stock.docs.filter((d) => { const v = d.data(); return Number(v.minStock) > 0 && Number(v.qty) <= Number(v.minStock); }).length;
  const msg = DD.digest(w, money, wait, low, _aaMoney);
  const heads = staff.filter((p) => (p.role === 'director' || p.isOwner) && (!p.status || p.status === 'active'));
  const to = heads.map((p) => p.uid);
  if (pushOn && to.length) {
    await _sendPush(await _aaTokens(to), msg.title, msg.body, msg.data);
    console.log(`[director] weekly summary to ${to.length}: ${msg.body}`);
  }
  if (waWanted) await _ownerReportWa(dcfg, heads, { invoices: inv.docs.map((d) => d.data()), collections: col.docs.map((d) => d.data()), inventory: stock.docs.map((d) => d.data()) }, today, money, wait)
    .catch((e) => console.error('[owner report] WhatsApp', e.message));
  return null;
});

// The owner's weekly report on WhatsApp (ERP → Director Dashboard → Monday summary):
// one message to each number in config/directorDigest.waTo, or else to the
// owner's and the Directors' mobile numbers. Needs WhatsApp in the plan and
// switched on (ERP → Settings → WhatsApp); sent through waOutbox like every message.
async function _ownerReportWa(dcfg, heads, data, today, money, wait) {
  const waCfg = await db().doc(`${erp.erpCol('config')}/whatsapp`).get().catch(() => null);
  const wc = { ...wa.DEFAULT_CONFIG, ...(waCfg && waCfg.exists ? waCfg.data() : {}) };
  if (!wc.enabled) { console.log('[owner report] WhatsApp is off (ERP → Settings → WhatsApp)'); return 0; }
  const phones = DD.ownerReportTo(dcfg, heads, wa.normPhone);
  if (!phones.length) { console.log('[owner report] no mobile number for the owner or a Director'); return 0; }
  const erpCo = await db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null);
  const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || wc.senderName || '';
  let link = '';
  try { link = new URL(wc.portalBase).origin + '/portal/'; } catch (e) { /* no link */ }
  const r = DD.ownerReport(data, today, { company, lang: dcfg.waLang || wc.lang || 'en', fmt: _aaMoney, wait, cash: money.cash + money.bank, link });
  let n = 0;
  for (const to of phones) if (await _waOut(`owner_report_${r.week.from}_${to}`, { to, text: r.text, event: 'ownerReport', outletName: 'Weekly report' })) n++;
  console.log(`[owner report] queued ${n} of ${phones.length} for ${r.week.from}`);
  return n;
}

// ─────────────────────────────────────────────────────────────
// REPS' END OF DAY (ERP → Director Dashboard → 🌙 Reps' end of day;
// functions/rep-day.js). Every hour it checks the company's chosen hour
// (config/directorDigest eodHour, 20:00 by default); then one WhatsApp to the
// numbers set there (else the owner's and the Directors' mobiles): who closed
// their day, with orders, collections, cash and outlets; who is still checked
// in; who did not check in; and the totals. Off until switched on.
// ─────────────────────────────────────────────────────────────
const RD = require('./rep-day');
/** One day's records of a Sales App collection: the top level and every zone's. */
async function _readDay(name, date) {
  const rows = [];
  const add = (snap, zoneId) => snap.docs.forEach((d) => rows.push({ id: d.id, ...(zoneId ? { _zoneId: zoneId } : {}), ...d.data() }));
  add(await db().collection(name).where('date', '==', date).get().catch(() => ({ docs: [] })));
  const zones = await db().collection('zones').get().catch(() => ({ docs: [] }));
  for (const z of zones.docs) add(await db().collection(`zones/${z.id}/${name}`).where('date', '==', date).get().catch(() => ({ docs: [] })), z.id);
  return rows;
}
async function _repDayRun(dcfg, date, force) {
  const set = RD.settings(dcfg);
  if (!force && !set.on) return { sent: 0, why: 'off' };
  const waCfg = await db().doc(`${erp.erpCol('config')}/whatsapp`).get().catch(() => null);
  const wc = { ...wa.DEFAULT_CONFIG, ...(waCfg && waCfg.exists ? waCfg.data() : {}) };
  if (!wc.enabled) return { sent: 0, why: 'WhatsApp is off (ERP → Settings → WhatsApp)' };
  const [users, zones, attendance, orders, collections, visits, checkins, staff] = await Promise.all([
    db().collection('users').get(), db().collection('zones').get().catch(() => ({ docs: [] })),
    _readDay('attendance', date), _readDay('orders', date), _readDay('collections', date), _readDay('visits', date), _readDay('outletVisits', date), _aaStaff(),
  ]);
  const heads = staff.filter((p) => (p.role === 'director' || p.isOwner) && (!p.status || p.status === 'active'));
  const phones = DD.ownerReportTo({ waTo: set.waTo }, heads, wa.normPhone);
  if (!phones.length) return { sent: 0, why: 'no mobile number to send to' };
  const erpCo = await db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null);
  const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || wc.senderName || '';
  let link = '';
  try { link = new URL(wc.portalBase).origin + '/portal/'; } catch (e) { /* no link */ }
  const r = RD.report({ date, users: users.docs.map((d) => ({ uid: d.id, ...d.data() })), zones: zones.docs.map((d) => ({ id: d.id, ...d.data() })),
    attendance, orders, collections, visits, checkins }, { company, lang: set.lang, fmt: _aaMoney, link });
  let sent = 0;
  for (const to of phones) if (await _waOut(`rep_day_${date}_${to}`, { to, text: r.text, event: 'repDay', outletName: "Reps' day" })) sent++;
  return { sent, of: phones.length, text: r.text };
}
exports.repDayReport = functions.pubsub.schedule('0 * * * *').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = await db().doc(`${erp.erpCol('config')}/directorDigest`).get();
  const dcfg = cfg.exists ? cfg.data() : {};
  const set = RD.settings(dcfg);
  if (!set.on) return null;
  const { day, hour } = dues.localParts(new Date());
  if (hour !== set.hour) return null;
  const r = await _repDayRun(dcfg, day, false);
  console.log(`[reps' day] ${day}: ${r.sent ? `queued ${r.sent} of ${r.of}` : r.why || 'nothing sent'}`);
  return null;
});

// ─────────────────────────────────────────────────────────────
// REPS' MONDAY LEADERBOARD (functions/rep-board.js; ERP → Director Dashboard →
// 🏆 Reps' leaderboard). Monday 08:30: each active sales rep with a mobile gets
// their place last week, the top three and this month's target so far.
// Off until switched on; needs WhatsApp on.
// ─────────────────────────────────────────────────────────────
const RB = require('./rep-board');
/** Records of a Sales App collection on or after a date: the top level and every zone's. */
async function _readFrom(name, from) {
  const rows = [];
  const add = (snap) => snap.docs.forEach((d) => rows.push({ id: d.id, ...d.data() }));
  add(await db().collection(name).where('date', '>=', from).get().catch(() => ({ docs: [] })));
  const zones = await db().collection('zones').get().catch(() => ({ docs: [] }));
  for (const z of zones.docs) add(await db().collection(`zones/${z.id}/${name}`).where('date', '>=', from).get().catch(() => ({ docs: [] })));
  return rows;
}
async function _repBoardRun(dcfg, today, force) {
  const set = RB.settings(dcfg);
  if (!force && !set.on) return { sent: 0, why: 'off' };
  const waCfg = await db().doc(`${erp.erpCol('config')}/whatsapp`).get().catch(() => null);
  const wc = { ...wa.DEFAULT_CONFIG, ...(waCfg && waCfg.exists ? waCfg.data() : {}) };
  if (!wc.enabled) return { sent: 0, why: 'WhatsApp is off (ERP → Settings → WhatsApp)' };
  const week = RB.lastWeek(today), month = today.slice(0, 7);
  const from = week.from < month + '-01' ? week.from : month + '-01';
  const [users, orders, tg, erpCo] = await Promise.all([db().collection('users').get(), _readFrom('orders', from),
    db().collection('targets').get().catch(() => ({ docs: [] })), db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null)]);
  const targets = {};
  tg.docs.forEach((d) => { const m = d.id.match(/^(.+)-(\d{4}-\d{2})$/); if (m && m[2] === month) targets[m[1]] = Number(d.data().amount) || 0; });
  const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || wc.senderName || '';
  const d = { today, users: users.docs.map((x) => ({ uid: x.id, ...x.data() })), orders, targets };
  const b = RB.board(d);
  let sent = 0;
  for (const row of b.rows) {
    const to = wa.normPhone(row.phone);
    if (!to) continue;
    if (await _waOut(`rep_board_${week.from}_${row.uid}`, { to, text: RB.message(b, row, d, { lang: set.lang, fmt: _aaMoney, company }), event: 'repBoard', outletName: 'Weekly leaderboard' })) sent++;
  }
  return { sent, of: b.rows.length };
}
exports.repBoard = functions.pubsub.schedule('30 8 * * 1').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = await db().doc(`${erp.erpCol('config')}/directorDigest`).get();
  const r = await _repBoardRun(cfg.exists ? cfg.data() : {}, _todayLocal(), false);
  console.log(`[rep board] ${r.sent != null ? `queued ${r.sent} of ${r.of}` : ''} ${r.why || ''}`);
  return null;
});

// ─────────────────────────────────────────────────────────────
// SaaS: reminders before a payment (functions/plan-reminder.js). Every
// morning: 7 days and 1 day before the due date, on the day and the day
// before the app locks: a push to the owner and admins, and a WhatsApp to the
// owner's and the Directors' mobiles when WhatsApp is set up. Once each.
// ─────────────────────────────────────────────────────────────
const PLR = require('./plan-reminder');
exports.planReminder = functions.pubsub.schedule('7 9 * * *').timeZone(LOC.timeZone).onRun(async () => {
  const sub = await db().doc('config/subscription').get().catch(() => null);
  if (!sub || !sub.exists) return null;
  const p = plan.of(sub.data());
  const today = _todayLocal();
  const r = PLR.due(p, today);
  if (!r) return null;
  try { await db().doc(`planReminders/${p.dueDate}_${r.tag}`).create({ at: new Date().toISOString(), tag: r.tag }); } catch (e) { return null; } // sent already
  const [staff, erpCo, waCfg] = await Promise.all([_aaStaff(), db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null), db().doc(`${erp.erpCol('config')}/whatsapp`).get().catch(() => null)]);
  const wc = { ...wa.DEFAULT_CONFIG, ...(waCfg && waCfg.exists ? waCfg.data() : {}) };
  const company = (erpCo && erpCo.exists && (erpCo.data().branchName || erpCo.data().name)) || wc.senderName || '';
  const raw = sub.data() || {};
  const lang = raw.language === 'ms' || wc.lang === 'ms' ? 'ms' : 'en';
  const m = PLR.message(p, r, { lang, company, trial: raw.trial === true });
  const active = staff.filter((u) => !u.status || u.status === 'active');
  const admins = active.filter((u) => u.isOwner || u.role === 'admin' || u.role === 'director');
  if (admins.length) await _sendPush(await _aaTokens(admins.map((u) => u.uid)), m.title, m.body, { screen: 'dashboard', type: 'plan_reminder', notifId: `plan-${p.dueDate}-${r.tag}`, ...(m.payUrl ? { url: m.payUrl } : {}) }).catch(() => {});
  let sent = 0;
  if (wc.enabled) {
    const heads = active.filter((u) => u.isOwner || u.role === 'director');
    for (const to of DD.ownerReportTo({}, heads, wa.normPhone)) if (await _waOut(`plan_${p.dueDate}_${r.tag}_${to}`, { to, text: m.text, event: 'planReminder', outletName: 'RsSmart plan' })) sent++;
  }
  console.log(`[plan reminder] ${r.tag} for ${p.dueDate}: push to ${admins.length}, WhatsApp ${sent}`);
  return null;
});

// ─────────────────────────────────────────────────────────────
// SECURITY (ERP → 🔒 Security; functions/security.js = js/security.js)
// config/security: the company's policy (idle sign-out, sign-in codes,
// password length, office addresses for the ERP).
//   POST …/securityApi/signin  (Bearer ID token) {app}: records the sign-in with
//        its address in signins/, and says whether the ERP may open from there.
//   POST …/securityApi/failed  {email, app}: a failed sign-in, kept in signinFails/
//        with the email masked; at most 30 an hour per address.
// Only the server writes signins/ and signinFails/; admins read them.
// ─────────────────────────────────────────────────────────────
const SEC = require('./security');
const _secPolicy = async () => { const s = await db().doc('config/security').get(); return SEC.of(s.exists ? s.data() : null); };
const _clientIp = (req) => String(req.get('x-forwarded-for') || req.ip || '').split(',')[0].trim().slice(0, 64);
exports.securityApi = functions.https.onRequest(async (req, res) => {
  // Token-based (no cookies), so any origin may call it: the Sales App also runs in the Android app.
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const route = req.path.replace(/\/+$/, '');
  const ip = _clientIp(req);
  const app = ['erp', 'sales', 'android'].includes((req.body || {}).app) ? req.body.app : 'sales';
  const nowIso = new Date().toISOString();
  try {
    if (route === '/failed') {
      const email = String((req.body || {}).email || '').trim().toLowerCase().slice(0, 200);
      if (!email) { res.status(400).json({ error: 'email' }); return; }
      const hour = nowIso.slice(0, 13);
      const rate = db().doc(`signinFailRate/${(ip || 'unknown').replace(/[^0-9a-fA-F]/g, '_')}_${hour.replace(/\D/g, '')}`);
      const n = await db().runTransaction(async (tx) => {
        const s = await tx.get(rate);
        const c = (s.exists ? s.get('n') : 0) + 1;
        tx.set(rate, { n: c, at: nowIso });
        return c;
      });
      if (n > 30) { res.status(429).json({ ok: false }); return; }
      await db().collection('signinFails').add({ email: SEC.maskEmail(email), emailKey: crypto.createHash('sha256').update(email).digest('hex').slice(0, 24), ip, app, device: SEC.device(req.get('user-agent')), at: nowIso });
      res.json({ ok: true });
      return;
    }
    if (route === '/signin') {
      const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
      if (!m) { res.status(401).json({ error: 'Sign in first.' }); return; }
      let tok;
      try { tok = await admin.auth().verifyIdToken(m[1], true); } catch (e) { res.status(401).json({ error: 'Sign in again.' }); return; }
      const [policy, u] = await Promise.all([_secPolicy(), db().doc(`users/${tok.uid}`).get()]);
      const allowed = app !== 'erp' || SEC.ipAllowed(policy, ip);
      // One record per sign-in session (auth_time), not per page load.
      await db().doc(`signins/${tok.uid}_${tok.auth_time}_${app}`).set({
        uid: tok.uid, name: (u.exists && u.get('name')) || tok.name || '', role: (u.exists && u.get('role')) || '', email: SEC.maskEmail(tok.email || ''),
        app, ip, device: SEC.device(req.get('user-agent')), allowed, at: nowIso, authAt: new Date(tok.auth_time * 1000).toISOString(),
      }, { merge: true });
      res.json({ ok: true, allowed, ip, idleMinutes: policy.idleMinutes });
      return;
    }
    res.status(404).json({ error: 'Not found' });
  } catch (e) {
    console.error('[securityApi]', e);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// The password length also goes into Firebase Auth's own password policy, so
// no new password can be shorter, whatever app sets it. The result is kept in
// securityStatus/auth for the Security page (needs Identity Platform; without
// it the apps still check the length themselves).
exports.securityPolicyApply = functions.firestore.document('config/security').onWrite(async (ch) => {
  if (!ch.after.exists) return null;
  const p = SEC.of(ch.after.data());
  const was = ch.before.exists ? SEC.of(ch.before.data()) : null;
  if (was && was.minPasswordLength === p.minPasswordLength) return null;
  let result;
  try {
    await admin.auth().projectConfigManager().updateProjectConfig({
      passwordPolicyConfig: { enforcementState: 'ENFORCE', forceUpgradeOnSignin: false, constraints: { minLength: p.minPasswordLength } },
    });
    result = { applied: true, minLength: p.minPasswordLength };
  } catch (e) {
    console.warn('[security] password policy', e.message);
    result = { applied: false, minLength: p.minPasswordLength, error: String(e.message || e).slice(0, 200) };
  }
  await db().doc('securityStatus/auth').set({ ...result, at: new Date().toISOString() });
  return null;
});

// Sign-in records are kept 180 days, failed attempts 90, the hourly counters a day.
exports.securityLogCleanup = functions.pubsub.schedule('40 3 * * *').timeZone(LOC.timeZone).onRun(async () => {
  const day = 86400e3;
  const cut = (days) => new Date(Date.now() - days * day).toISOString();
  let n = 0;
  for (const [col, days] of [['signins', 180], ['signinFails', 90], ['signinFailRate', 1]]) {
    for (;;) {
      const q = await db().collection(col).where('at', '<', cut(days)).limit(400).get();
      if (q.empty) break;
      const b = db().batch();
      q.docs.forEach((d) => b.delete(d.ref));
      await b.commit();
      n += q.size;
      if (q.size < 400) break;
    }
  }
  console.log(`[security] ${n} old records removed`);
  return null;
});

// ─────────────────────────────────────────────────────────────
// GROUP (functions/group.js): a parent sees its subsidiaries — each its own
// copy in its own Firebase project — as one group.
//   In a subsidiary: the owner makes a link code (/link); its key is kept
//   only as a hash (stsb_group_link/state). The parent asks for figures
//   with that key (/figures): month totals of the books, what group
//   companies owe and bought, head-office numbers. Nothing else is shared.
//   In the parent: the owner adds a company with its code (/add); the key
//   is kept server-only (stsb_group_keys). The Director and the owner read
//   the group report (/report), worked out here in the parent's currency.
// ─────────────────────────────────────────────────────────────
const GRP = require('./group');
const _projectId = () => process.env.GCLOUD_PROJECT || (admin.app().options || {}).projectId || '';
const _sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const _grpLink = () => db().doc(`${erp.erpCol('group_link')}/state`);
const _grpMembers = () => db().collection(erp.erpCol('group_members'));
const _grpKeys = () => db().collection(erp.erpCol('group_keys'));

async function _grpWho(req) {
  const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
  if (!m) return null;
  const tok = await admin.auth().verifyIdToken(m[1], true).catch(() => null);
  if (!tok) return null;
  const p = await _staffProfile(tok.uid);
  const active = !p.status || p.status === 'active';
  return { uid: tok.uid, name: p.name || tok.name || '', owner: active && AR.isOwner(p), director: active && AM.roleOf(p) === 'director' };
}

/** This company's figures for the months from..to, in its own currency. */
async function _grpFigures(from, to) {
  const P = GRP.period(from, to);
  const start = `${P.from}-01`, end = GRP.lastDay(P.to), today = _todayLocal();
  const [mDocs, company, parties, waits] = await Promise.all([
    db().collection(erp.erpCol('journal_months')).get(),
    db().doc(`${erp.erpCol('config')}/company`).get().catch(() => null),
    db().doc(`${erp.erpCol('config')}/groupParties`).get().catch(() => null),
    db().collection(erp.erpCol('approval_alerts')).where('status', '==', 'waiting').get().catch(() => ({ size: 0 })),
  ]);
  const M = acc.readMonthDocs(mDocs.docs.map((d) => ({ id: d.id, v: d.data() })));
  if (!M) throw new Error('The books are still being prepared (Accounting month totals)');
  const F = GRP.figuresFromMonths(M.months, P.from, P.to);
  const gp = (parties && parties.exists && parties.data()) || {};
  const chunks = (a) => { const o = []; for (let i = 0; i < a.length; i += 30) o.push(a.slice(i, i + 30)); return o; };
  const inList = async (col, field, ids) => (await Promise.all(chunks(ids).map((c) => db().collection(erp.erpCol(col)).where(field, 'in', c).get())))
    .flatMap((s) => s.docs.map((d) => d.data()));
  const outlets = (Array.isArray(gp.outlets) ? gp.outlets : []).filter((x) => typeof x === 'string').slice(0, 100);
  const sups = (Array.isArray(gp.suppliers) ? gp.suppliers : []).filter((x) => typeof x === 'string').slice(0, 100);
  const live = (v) => !['void', 'cancelled'].includes(v.status);
  const bal = (v) => (v.balance !== undefined ? Number(v.balance) || 0 : v.status === 'paid' ? 0 : Number(v.total) || 0);
  const icInv = outlets.length ? (await inList('invoices', 'outletId', outlets)).filter(live) : [];
  const icBills = sups.length ? (await inList('purchase_invoices', 'supplierId', sups)).filter((v) => live(v) && AM.counts(v)) : [];
  const overdue = (await db().collection(erp.erpCol('invoices')).where('dueDate', '<', today).get().catch(() => ({ docs: [] })))
    .docs.map((d) => d.data()).filter((v) => live(v) && bal(v) > 0.005).reduce((t, v) => t + bal(v), 0);
  const b = F.bs, pl = F.pl, n = (a) => Number(b[a]) || 0;
  return {
    name: (company && company.exists && company.get('name')) || _projectId(),
    currency: LOC.currency,
    pl, bs: b,
    ic: {
      sales: icInv.filter((v) => v.date >= start && v.date <= end).reduce((t, v) => t + (Number(v.total) || 0), 0),
      receivable: icInv.reduce((t, v) => t + bal(v), 0),
      payable: icBills.reduce((t, v) => t + bal(v), 0),
    },
    kpi: {
      sales: -Object.entries(pl).filter(([a]) => acc.typeOf(Number(a)) === 'income').reduce((t, [, v]) => t + v, 0),
      cash: n(1000) + n(1010), receivable: n(1100), overdue, payable: -n(2000), waiting: waits.size || 0,
    },
    odd: (M.odd || []).length,
  };
}

/** Ask a member company for its figures (its key, 20 seconds at most). */
async function _grpAsk(projectId, key, from, to) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(`https://us-central1-${projectId}.cloudfunctions.net/groupApi/figures`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Group-Key': key }, body: JSON.stringify({ from, to }), signal: ctl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `answered ${r.status}`);
    return GRP.cleanFigures(j);
  } catch (e) {
    throw new Error(e.name === 'AbortError' ? 'did not answer in time' : e.message);
  } finally { clearTimeout(t); }
}

exports.groupApi = functions.runWith({ timeoutSeconds: 120 }).https.onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }
  const route = req.path.replace(/\/+$/, '');
  const body = req.body || {};
  const nowIso = new Date().toISOString();
  try {
    // ── Asked by the parent's server, with the link key ──
    if (route === '/figures') {
      const key = String(req.get('X-Group-Key') || '');
      const st = await _grpLink().get();
      const want = st.exists ? String(st.get('keyHash') || '') : '';
      const got = _sha(key);
      if (!GRP.isKey(key) || !want || want.length !== got.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) {
        res.status(403).json({ error: 'This company is not linked (or the link was made again)' });
        return;
      }
      const f = await _grpFigures(String(body.from || ''), String(body.to || ''));
      await _grpLink().set({ lastAskedAt: nowIso }, { merge: true });
      res.json(f);
      return;
    }
    const who = await _grpWho(req);
    if (!who) { res.status(401).json({ error: 'Sign in again.' }); return; }
    // ── In a subsidiary: the owner makes (or drops) the link code ──
    if (route === '/status') {
      if (!who.owner) { res.status(403).json({ error: 'Only the owner sees the link.' }); return; }
      const st = await _grpLink().get();
      res.json({ ok: true, linked: st.exists && !!st.get('keyHash'), createdAt: st.exists ? st.get('createdAt') || '' : '', byName: st.exists ? st.get('byName') || '' : '', lastAskedAt: st.exists ? st.get('lastAskedAt') || '' : '' });
      return;
    }
    if (route === '/link' || route === '/unlink') {
      if (!who.owner) { res.status(403).json({ error: 'Only the owner links the company to a group.' }); return; }
      if (route === '/unlink') { await _grpLink().delete(); res.json({ ok: true }); return; }
      const key = crypto.randomBytes(32).toString('hex');
      await _grpLink().set({ keyHash: _sha(key), createdAt: nowIso, by: who.uid, byName: who.name });
      res.json({ ok: true, code: GRP.makeCode(_projectId(), key) });
      return;
    }
    // ── In the parent ──
    if (route === '/add' || route === '/remove') {
      if (!who.owner) { res.status(403).json({ error: 'Only the owner adds or removes group companies.' }); return; }
      if (route === '/remove') {
        const id = String(body.projectId || '');
        if (!GRP.isProject(id)) { res.status(400).json({ error: 'Which company?' }); return; }
        await Promise.all([_grpMembers().doc(id).delete(), _grpKeys().doc(id).delete()]);
        res.json({ ok: true });
        return;
      }
      const L = GRP.parseCode(body.code);
      if (!L) { res.status(400).json({ error: 'That is not a link code (it starts with G1.)' }); return; }
      if (L.projectId === _projectId()) { res.status(400).json({ error: 'That is this company\'s own code: this company is always in its group.' }); return; }
      const count = (await _grpMembers().get()).size;
      if (count >= GRP.MAX_COMPANIES) { res.status(400).json({ error: `At most ${GRP.MAX_COMPANIES} companies in a group` }); return; }
      const m = nowIso.slice(0, 7);
      const f = await _grpAsk(L.projectId, L.key, m, m).catch((e) => { throw Object.assign(new Error(`The company did not accept the code: ${e.message}`), { user: true }); });
      const name = String(body.name || '').trim().slice(0, 80) || f.name || L.projectId;
      await _grpKeys().doc(L.projectId).set({ key: L.key, at: nowIso });
      await _grpMembers().doc(L.projectId).set({ projectId: L.projectId, name, currency: f.currency, addedAt: nowIso, addedBy: who.uid, addedByName: who.name });
      res.json({ ok: true, name, currency: f.currency });
      return;
    }
    if (route === '/report') {
      if (!who.owner && !who.director) { res.status(403).json({ error: 'The Director and the owner see the group.' }); return; }
      const from = String(body.from || ''), to = String(body.to || '');
      GRP.period(from, to);
      const [members, keys, rates] = await Promise.all([_grpMembers().get(), _grpKeys().get(), db().collection(erp.erpCol('fx_rates')).get()]);
      const keyOf = new Map(keys.docs.map((d) => [d.id, d.get('key')]));
      const me = _projectId();
      const companies = await Promise.all([
        _grpFigures(from, to).then((f) => ({ id: me, ...GRP.cleanFigures(f), parent: true })).catch((e) => ({ id: me, name: 'This company', error: e.message, parent: true })),
        ...members.docs.map((d) => {
          const v = d.data();
          return _grpAsk(d.id, keyOf.get(d.id) || '', from, to).then((f) => ({ ...f, id: d.id, name: v.name || f.name }))
            .catch((e) => ({ id: d.id, name: v.name || d.id, currency: v.currency || '', error: e.message }));
        }),
      ]);
      const R = GRP.consolidate(companies, { currency: LOC.currency, from, to, rates: rates.docs.map((d) => d.data()) });
      res.json({ ok: true, report: R, odd: companies.filter((c) => c.odd).map((c) => ({ id: c.id, name: c.name, odd: c.odd })) });
      return;
    }
    res.status(404).json({ error: 'Not found' });
  } catch (e) {
    const user = e.user || /^(Choose|The first|At most|The books)/.test(e.message);
    if (!user) console.error('[group]', e);
    res.status(user ? 400 : 500).json({ error: user ? e.message : 'Something went wrong. Try again.' });
  }
});

// ─────────────────────────────────────────────────────────────
// MY JOBS (functions/my-jobs.js): what waits for each department today.
// Every 30 minutes the lists are worked out and written to
// stsb_jobs/{department} (read by that department, the Director and the
// owner). POST …/myJobsApi/refresh (Bearer ID token): the same now, at most
// once a minute. At 08:00 each department head gets one push with their
// counts (stsb_config/myJobs { morningPush: false } turns it off).
// ─────────────────────────────────────────────────────────────
const JOBS = require('./my-jobs');

async function _jobsFacts(today) {
  const none = { docs: [] };
  const col = (c) => db().collection(erp.erpCol(c));
  const rows = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const month = today.slice(0, 7);
  const [orders, inventory, hq, takes, colls, bills, closes, handovers, leave, claims, advances, payroll, approvals, cases] = await Promise.all([
    col('orders').where('status', 'in', ['pending', 'processing', 'dispatched']).get().catch(() => none),
    col('inventory').get().catch(() => none),
    col('hq_orders').where('status', 'in', ['draft', 'pending_approval', 'ordered', 'partially_received']).get().catch(() => none),
    col('stock_takes').where('status', 'in', ['counting', 'submitted']).get().catch(() => none),
    col('collections').where('status', '==', 'pending_erp').get().catch(() => none),
    col('purchase_invoices').where('status', 'in', ['unpaid', 'partial']).get().catch(() => none),
    col('day_closes').orderBy(admin.firestore.FieldPath.documentId(), 'desc').limit(1).get().catch(() => none),
    db().collection('cashHandovers').where('status', '==', 'submitted').get().catch(() => none),
    col('hr_leave').where('status', '==', 'pending').get().catch(() => none),
    col('hr_claims').where('status', '==', 'pending').get().catch(() => none),
    col('staff_advances').where('status', '==', 'pending').get().catch(() => none),
    col('hr_payroll').doc(month).get().catch(() => null),
    col('approval_alerts').where('status', '==', 'waiting').get().catch(() => none),
    col('delivery_feedback').where('status', '==', 'open').get().catch(() => none),
  ]);
  // Held bills are looked up on their own (a held bill may be unpaid or not).
  const held = await col('purchase_invoices').where('matchHold', '==', true).get().catch(() => none);
  const billMap = new Map(rows(bills).map((b) => [b.id, b]));
  for (const b of rows(held)) billMap.set(b.id, b);
  return {
    orders: rows(orders), inventory: rows(inventory), hqOrders: rows(hq), stockTakes: rows(takes), collections: rows(colls),
    bills: [...billMap.values()], lastClosedDay: closes.docs[0] ? closes.docs[0].id : '', handovers: rows(handovers),
    leave: rows(leave), claims: rows(claims), advances: rows(advances),
    payroll: payroll && payroll.exists ? payroll.data() : null, approvals: rows(approvals), deliveryCases: rows(cases),
  };
}

/** Work the lists out and write one document per department. */
async function _jobsRefresh() {
  const today = _todayLocal();
  const all = JOBS.build(await _jobsFacts(today), today);
  const at = new Date().toISOString();
  const b = db().batch();
  for (const dept of Object.keys(JOBS.DEPARTMENTS)) {
    b.set(db().doc(`${erp.erpCol('jobs')}/${dept}`), { dept, today, at, jobs: all[dept] || [] });
  }
  // Every department's counts, for the Director's view.
  b.set(db().doc(`${erp.erpCol('jobs')}/_all`), { today, at, totals: JOBS.totals(all) });
  await b.commit();
  return { today, all };
}

exports.myJobsRefresh = functions.pubsub.schedule('every 30 minutes').timeZone(LOC.timeZone).onRun(async () => {
  await _jobsRefresh();
  return null;
});

exports.myJobsMorning = functions.pubsub.schedule('0 8 * * *').timeZone(LOC.timeZone).onRun(async () => {
  const cfg = await db().doc(`${erp.erpCol('config')}/myJobs`).get().catch(() => null);
  if (cfg && cfg.exists && cfg.data().morningPush === false) return null;
  const { all } = await _jobsRefresh();
  const heads = [...new Set(Object.values(JOBS.DEPARTMENTS).flatMap((d) => d.head))];
  const none = { docs: [] };
  const [u, e] = await Promise.all([
    db().collection('users').where('role', 'in', heads).get().catch(() => none),
    db().collection(erp.erpCol('users')).where('role', 'in', heads).get().catch(() => none),
  ]);
  const people = new Map();
  for (const snap of [u, e]) for (const d of snap.docs) people.set(d.id, { ...(people.get(d.id) || {}), ...d.data(), uid: d.id });
  let sent = 0;
  for (const [dept, D] of Object.entries(JOBS.DEPARTMENTS)) {
    const line = JOBS.morningLine(all[dept]);
    if (!line) continue;
    const to = [...people.values()].filter((p) => D.head.includes(p.role) && (!p.status || p.status === 'active')).map((p) => p.uid);
    if (!to.length) continue;
    await _sendPush(await _aaTokens(to), `✅ ${D.label}: today's jobs`, line, { screen: 'myJobs' });
    sent += to.length;
  }
  console.log(`[myJobs] morning push to ${sent}`);
  return null;
});

// ─────────────────────────────────────────────────────────────
// EXPIRY CLEARANCE (functions/clearance.js): stock close to expiry sold at a
// discount. clearanceDaily proposes, steps up and ends clearances;
// clearanceAction runs Start / Stop pressed in ERP → 🏷️ Clearance. A live
// clearance is a normal discount promotion (root promotions) and a lower
// promo price on the shop.
// ─────────────────────────────────────────────────────────────
const CL = require('./clearance');
const _CL_COL = () => db().collection(erp.erpCol('clearance'));

// The shop's promo price for this product: set (keeping what it was) or put back.
async function _clShop(c, pct, prev) {
  const cfg = await _shopCfg().catch(() => null);
  if (!cfg || !cfg.enabled || !cfg.projectId || !c.productId) return null;
  const snap = await _shopDb(cfg.projectId).collection('products').where('erpProductId', '==', c.productId).limit(1).get().catch(() => null);
  if (!snap || snap.empty) return null;
  const ref = snap.docs[0].ref, p = snap.docs[0].data();
  if (pct == null) { // put back
    if (prev && prev.id === ref.id) await ref.update({ promoPrice: prev.promoPrice > 0 ? prev.promoPrice : FieldValue.delete() });
    return null;
  }
  const promo = CL.shopPromo(p.retailPrice, prev ? prev.promoPrice : p.promoPrice, pct);
  if (promo == null) return prev || { id: ref.id, promoPrice: Number(p.promoPrice) || 0 };
  await ref.update({ promoPrice: promo });
  return prev || { id: ref.id, promoPrice: Number(p.promoPrice) || 0 };
}

async function _clStart(ref, c, pct, by) {
  if (!c.productId) { await ref.update({ status: 'proposed', error: 'No Sales App product matches this stock item.' }); return; }
  const promo = await db().collection('promotions').add(CL.promotion(c, pct, _todayLocal(), by));
  const shopPrev = await _clShop(c, pct, null).catch((e) => { console.warn('[clearance] shop', e.message); return null; });
  await ref.update({ status: 'live', pct, promoId: promo.id, shopPrev: shopPrev || null, startedAt: new Date().toISOString(), startedBy: by.uid, startedByName: by.name || '', error: FieldValue.delete() });
  const reps = await db().collection('users').where('role', 'in', ['sales_rep', 'sub_admin']).get().catch(() => ({ docs: [] }));
  const t = CL.pushText(c, pct);
  await _sendPush(await _aaTokens(reps.docs.filter((d) => (d.data().status || 'active') === 'active').map((d) => d.id)), t.title, t.body, { screen: 'neworder', type: 'clearance', notifId: `clearance-${ref.id}-${pct}` }).catch(() => {});
}

async function _clStop(ref, rec, why, by) {
  if (rec.promoId) await db().doc(`promotions/${rec.promoId}`).update({ active: false, endedAt: new Date().toISOString(), endedReason: why }).catch(() => {});
  if (rec.shopPrev) await _clShop(rec, null, rec.shopPrev).catch((e) => console.warn('[clearance] shop', e.message));
  await ref.update({ status: 'ended', endedAt: new Date().toISOString(), endedReason: why, endedBy: (by && by.uid) || 'server' });
}

async function _clearanceRun() {
  const today = _todayLocal();
  const [cfgSnap, inv, bat, prods, recs] = await Promise.all([
    db().doc(`${erp.erpCol('config')}/clearance`).get().catch(() => null),
    db().collection(erp.erpCol('inventory')).get(),
    db().collection(erp.erpCol('batches')).where('qty', '>', 0).get(),
    db().collection('products').get(),
    _CL_COL().where('status', 'in', ['proposed', 'live']).get(),
  ]);
  const cfg = cfgSnap && cfgSnap.exists ? cfgSnap.data() : {};
  const list = CL.candidates({ today, cfg, inventory: inv.docs.map((d) => ({ id: d.id, ...d.data() })), batches: bat.docs.map((d) => d.data()),
    products: prods.docs.map((d) => ({ id: d.id, ...d.data() })) });
  const now = Object.fromEntries(list.map((c) => [c.id, c]));
  const open = Object.fromEntries(recs.docs.map((d) => [d.id, d]));
  const robot = { uid: 'server', name: 'Automatic clearance' };
  let proposed = 0;
  for (const c of list) {
    if (open[c.id]) continue;
    const old = await _CL_COL().doc(c.id).get();
    if (old.exists) continue; // ended or dismissed before: not proposed again
    const act = CL.next(null, c, cfg);
    await _CL_COL().doc(c.id).set({ ...c, status: 'proposed', proposedAt: new Date().toISOString() });
    proposed++;
    if (act === 'start') await _clStart(_CL_COL().doc(c.id), c, c.pct, robot);
  }
  for (const [id, d] of Object.entries(open)) {
    const rec = d.data(), c = now[id] || null, act = CL.next(rec, c, cfg);
    if (c) await d.ref.update({ qty: c.qty, days: c.days, suggestPct: c.pct, price: c.price, clearPrice: c.clearPrice, belowCost: c.belowCost });
    if (act === 'end') await _clStop(d.ref, rec, c ? 'ended' : 'Sold out or expired', null);
    else if (act === 'start') await _clStart(d.ref, { ...rec, ...c }, c.pct, robot);
    else if (act === 'bump') {
      if (rec.promoId) await db().doc(`promotions/${rec.promoId}`).update({ pct: c.pct });
      const shopPrev = await _clShop({ ...rec, ...c }, c.pct, rec.shopPrev).catch(() => rec.shopPrev || null);
      await d.ref.update({ pct: c.pct, shopPrev: shopPrev || null, bumpedAt: new Date().toISOString() });
    }
  }
  if (proposed && !CL.config(cfg).auto) {
    const heads = (await _aaStaff()).filter((s) => (!s.status || s.status === 'active') && ['warehouse_manager', 'head_of_sales', 'director'].includes(s.role));
    await _sendPush(await _aaTokens(heads.map((s) => s.uid)), `🏷️ ${proposed} batch(es) to clear before they expire`, 'ERP → Clearance: start the discount.', { screen: 'clearance', type: 'clearance' }).catch(() => {});
  }
  console.log(`[clearance] ${today}: ${list.length} near expiry, ${proposed} new`);
  return { today, count: list.length, proposed };
}

exports.clearanceDaily = functions.pubsub.schedule('20 6 * * *').timeZone(LOC.timeZone).onRun(() => _clearanceRun());

// Start / Stop / Dismiss pressed in the ERP (action, actionBy, actionAt, actionPct).
exports.clearanceAction = functions.firestore.document(`${erp.erpCol('clearance')}/{id}`).onUpdate(async (ch) => {
  const a = ch.after.data(), b = ch.before.data();
  if (!a.actionAt || a.actionAt === b.actionAt) return null;
  const p = await _staffProfile(a.actionBy);
  const ok = (!p.status || p.status === 'active') && (AR.isOwner(p) || ['admin', 'super_admin', 'director', 'head_of_sales', 'warehouse_manager'].includes(p.role));
  if (!ok) { await ch.after.ref.update({ error: 'Not allowed' }); return null; }
  const by = { uid: a.actionBy, name: p.name || p.email || '' };
  const pct = Math.round(Number(a.actionPct) || a.suggestPct || a.pct || 0);
  if (a.action === 'start' && a.status === 'proposed') {
    if (!(pct >= 1 && pct <= CL.MAX_PCT)) { await ch.after.ref.update({ error: `The discount must be 1–${CL.MAX_PCT}%.` }); return null; }
    await _clStart(ch.after.ref, { ...a, id: ch.after.id }, pct, by);
  } else if (a.action === 'stop' && a.status === 'live') await _clStop(ch.after.ref, a, 'Stopped by ' + by.name, by);
  else if (a.action === 'dismiss' && a.status === 'proposed') await ch.after.ref.update({ status: 'dismissed', endedAt: new Date().toISOString(), endedBy: by.uid });
  return null;
});

// ─────────────────────────────────────────────────────────────
// NEW OUTLET CREDIT APPLICATION (functions/onboarding.js): the rep applies
// with documents; the server scores it and looks for the same business
// elsewhere; Finance decides in ERP → 🆕 Credit applications; the server
// changes the outlet and tells the rep. Until then credit orders are held.
// ─────────────────────────────────────────────────────────────
const _ONB_COL = () => db().collection(erp.erpCol('credit_applications'));
const _ONB_DECIDERS = ['finance', 'head_of_accounts', 'director', 'admin', 'super_admin'];

async function _onbHistory(app, outletId) {
  const all = await db().collection('outlets').get();
  const same = ONB.sameBusiness(app, all.docs.map((d) => ({ id: d.id, ...d.data() })), outletId);
  let owes = 0, overdue = 0, writtenOff = 0;
  const matches = [];
  for (const o of same.slice(0, 5)) {
    const [ords, cols] = await Promise.all([
      db().collection('orders').where('outletId', '==', o.id).get(),
      db().collection('collections').where('outletId', '==', o.id).get()]);
    const p = { orders: ords.docs.map((d) => d.data()), collections: cols.docs.map((d) => d.data()), outlet: o, today: _todayLocal() };
    const dues = OA.outletDues(p), late = OA.overdue(p);
    owes += dues.due; overdue += late ? late.overdueAmount : 0; writtenOff += _num(o.writtenOff);
    matches.push({ id: o.id, name: String(o.name || '').slice(0, 80), owes: dues.due, overdue: late ? late.overdueAmount : 0, writtenOff: _num(o.writtenOff), paymentType: o.paymentType || '' });
  }
  return { outlets: same.length, owes: Math.round(owes * 100) / 100, overdue: Math.round(overdue * 100) / 100, writtenOff, matches };
}

exports.creditApplicationNew = functions.firestore.document(`${erp.erpCol('credit_applications')}/{outletId}`).onCreate(async (snap, ctx) => {
  const app = snap.data();
  const h = await _onbHistory(app, ctx.params.outletId).catch((e) => { console.warn('[onboarding]', e.message); return { outlets: 0, matches: [] }; });
  const s = ONB.score(app, h);
  await snap.ref.update({ check: { ...s, history: h, at: new Date().toISOString() } });
  const fin = (await _aaStaff()).filter((x) => (!x.status || x.status === 'active') && ['finance', 'head_of_accounts'].includes(x.role));
  await _sendPush(await _aaTokens(fin.map((x) => x.uid)), '🆕 Credit application', `${String(app.company || app.outletName || 'An outlet').slice(0, 60)} asks for ${app.requestedLimit} credit. Score ${s.score}/100.`,
    { screen: 'creditApps', type: 'credit_application' }).catch(() => {});
  return null;
});

exports.creditApplicationDecided = functions.firestore.document(`${erp.erpCol('credit_applications')}/{outletId}`).onUpdate(async (ch, ctx) => {
  const a = ch.after.data(), b = ch.before.data();
  if (!a.decidedAt || a.decidedAt === b.decidedAt || a.status !== 'pending') return null;
  const p = await _staffProfile(a.decidedBy);
  const ok = (!p.status || p.status === 'active') && (AR.isOwner(p) || _ONB_DECIDERS.includes(p.role));
  const d = { decision: a.decision, limit: a.decisionLimit, term: a.decisionTerm, note: a.decisionNote };
  const bad = !ok ? 'Not allowed' : ONB.decisionProblem(d);
  if (bad) { await ch.after.ref.update({ error: bad, decidedAt: FieldValue.delete() }); return null; }
  const nowIso = new Date().toISOString();
  const patch = { ...ONB.outletPatch(d, a.decidedBy, nowIso), updatedAt: nowIso };
  const id = ctx.params.outletId;
  const refs = [db().doc(`outlets/${id}`)];
  (await db().collection('zones').get().catch(() => ({ docs: [] }))).docs.forEach((z) => refs.push(db().doc(`zones/${z.id}/outlets/${id}`)));
  for (const r of refs) { const s = await r.get(); if (s.exists) await r.update(patch); }
  await ch.after.ref.update({ status: d.decision === 'approve' ? 'approved' : d.decision === 'cash' ? 'cash' : 'rejected', decidedByName: p.name || p.email || '', error: FieldValue.delete() });
  const msg = d.decision === 'approve' ? `Credit approved: ${Math.round(Number(d.limit))}, ${d.term === 'bill_to_bill' ? 'bill to bill' : d.term + ' days'}. Held orders can now be approved.`
    : d.decision === 'cash' ? `Cash only for now: ${String(d.note || '').slice(0, 120)}` : `Credit turned down: ${String(d.note || '').slice(0, 120)}`;
  await _sendPush(await _getTokenForUid(a.createdBy, null), `🆕 ${String(a.company || a.outletName || 'Outlet').slice(0, 60)}`, msg, { screen: 'outlets', type: 'credit_application' }).catch(() => {});
  return null;
});

// ─────────────────────────────────────────────────────────────
// PRICE CHANGES WITH NOTICE (functions/price-notice.js): planned price
// changes; a WhatsApp notice to the outlets that buy the product, a push
// to the reps, and the catalog price changed on the day.
// ─────────────────────────────────────────────────────────────
const PN = require('./price-notice');

async function _priceChangeRun() {
  const today = _todayLocal(), nowIso = new Date().toISOString();
  const [snap, cfgSnap] = await Promise.all([
    db().collection(erp.erpCol('price_changes')).where('status', '==', 'scheduled').get(),
    db().doc(`${erp.erpCol('config')}/priceNotice`).get().catch(() => null)]);
  const cfg = PN.config(cfgSnap && cfgSnap.exists ? cfgSnap.data() : {});
  const changes = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const work = PN.due(changes, today, cfg);
  let applied = 0, notices = 0;
  // On the day: change the catalog price (price history records it).
  for (const c of work.apply) {
    const ref = db().doc(`products/${c.productId}`);
    const p = await ref.get();
    if (!p.exists) { await db().doc(`${erp.erpCol('price_changes')}/${c.id}`).update({ status: 'cancelled', error: 'The product no longer exists', appliedAt: nowIso }); continue; }
    await ref.update({ price: Math.round(Number(c.newPrice) * 100) / 100, priceChangeId: c.id, updatedAt: nowIso });
    await db().doc(`${erp.erpCol('price_changes')}/${c.id}`).update({ status: 'applied', appliedAt: nowIso, priceBefore: Number(p.data().price) || 0 });
    applied++;
  }
  // The notice: one message per outlet with all its coming changes.
  if (work.notify.length) {
    const waCfg = (await db().doc(`${erp.erpCol('config')}/whatsapp`).get().catch(() => null));
    const waOk = !!(waCfg && waCfg.exists && waCfg.data().enabled) && (await _waOn());
    const company = (waCfg && waCfg.exists && waCfg.data().senderName) || 'ST Fresh Mart';
    if (waOk) {
      const ords = await db().collection('orders').where('date', '>=', PN.addDays(today, -cfg.lookbackDays)).get();
      const who = PN.buyers(ords.docs.map((d) => d.data()), work.notify.map((c) => c.productId), today, cfg.lookbackDays);
      for (const [outletId, pids] of Object.entries(who)) {
        const o = await _outletAnywhere(outletId).catch(() => null);
        if (!o || o.status === 'inactive' || o.deleted || o.whatsappOptOut) continue;
        const to = payRem.phoneOf(o.whatsapp || o.phone);
        if (!to) continue;
        const list = work.notify.filter((c) => pids.includes(c.productId));
        const id = `pricenotice_${String(outletId).replace(/[^A-Za-z0-9_-]/g, '')}_${today}`.slice(0, 200);
        await db().doc(`waOutbox/${id}`).create({ to, text: PN.message(o, list, company, cfg.lang), event: 'priceNotice', orderId: '', orderNo: '', outletId,
          outletName: String(o.name || '').slice(0, 80), status: 'pending', attempts: 0, createdAt: nowIso }).then(() => { notices++; }, (e) => { if (e.code !== 6) console.warn('[price notice]', outletId, e.message); });
      }
    }
    for (const c of work.notify) await db().doc(`${erp.erpCol('price_changes')}/${c.id}`).update({ noticeSentAt: nowIso, noticeByWhatsApp: waOk });
    const reps = await db().collection('users').where('role', 'in', ['sales_rep', 'sub_admin']).get().catch(() => ({ docs: [] }));
    const first = work.notify[0];
    await _sendPush(await _aaTokens(reps.docs.filter((d) => (d.data().status || 'active') === 'active').map((d) => d.id)),
      `📣 ${work.notify.length} price change(s) coming`, `${first.productName}: ${PN.tag(first)}${work.notify.length > 1 ? ` and ${work.notify.length - 1} more` : ''}. Outlets have been told.`,
      { screen: 'neworder', type: 'price_notice' }).catch(() => {});
  }
  console.log(`[price changes] ${today}: ${applied} applied, ${work.notify.length} announced, ${notices} WhatsApp`);
  return { applied, announced: work.notify.length, notices };
}
exports.priceChangeDaily = functions.pubsub.schedule('5 7 * * *').timeZone(LOC.timeZone).onRun(() => _priceChangeRun());

// ─────────────────────────────────────────────────────────────
// 🎁 SHOP OFFERS (functions/shop-offers.js): quantity steps and mix and match
// for the online shop, set in ERP → 🎁 Shop offers. A live offer is copied
// to the shop as offers/{id} with the shop's product ids; anything else
// takes it off the shop. The Directors get a push when the Head of Sales
// sends one, and whoever set it hears when it is approved or turned down.
const SO = require('./shop-offers');
async function _soShopSkus(sdb, pids) {
  const out = {};
  for (let i = 0; i < pids.length; i += 30) {
    const snap = await sdb.collection('products').where('erpProductId', 'in', pids.slice(i, i + 30)).get();
    snap.docs.forEach((d) => { if (!out[d.data().erpProductId]) out[d.data().erpProductId] = d.id; });
  }
  return out;
}
async function _soSync(id, o) {
  const live = !!o && o.status === 'live';
  const cfg = await _shopCfg().catch(() => null);
  if (!cfg || !cfg.enabled || !cfg.projectId) return { inShop: 0, error: live ? 'The online shop is not connected (ERP → Settings → Online shop).' : '' };
  const sdb = _shopDb(cfg.projectId);
  const ref = sdb.doc(`offers/${id}`);
  if (!o || o.status !== 'live' || SO.problem(o)) {
    await ref.delete().catch(() => {});
    return { inShop: 0, error: o && o.status === 'live' ? SO.problem(o) : '' };
  }
  const pids = [...new Set((o.pids || []).filter(Boolean).map(String))];
  const skuByPid = await _soShopSkus(sdb, pids);
  const docData = SO.shopDoc(o, skuByPid);
  if (!docData) {
    await ref.delete().catch(() => {});
    return { inShop: 0, error: 'None of these products is on the online shop.' };
  }
  await ref.set({ ...docData, erpId: id, updatedAt: new Date().toISOString() });
  const missing = pids.length - docData.skus.length;
  return { inShop: docData.skus.length, error: missing ? `${missing} of the products are not on the online shop.` : '' };
}
exports.shopOfferWritten = functions.firestore.document(`${erp.erpCol('shop_offers')}/{id}`).onWrite(async (change, ctx) => {
  const before = change.before.exists ? change.before.data() : null;
  const after = change.after.exists ? change.after.data() : null;
  if (before && after && before.status === after.status) return null; // only our own sync fields changed
  const r = await _soSync(ctx.params.id, after).catch((e) => ({ inShop: 0, error: 'Could not update the online shop: ' + e.message }));
  if (after) await change.after.ref.update({ syncedAt: new Date().toISOString(), inShop: r.inShop || 0, syncError: r.error || '' }).catch(() => {});
  if (!after) return null;
  const currency = LOC.symbol || 'RM';
  if (!before && after.status === 'pending') {
    const directors = (await _aaStaff()).filter((x) => (!x.status || x.status === 'active') && (x.role === 'director' || AR.isOwner(x)));
    const t = SO.approvalText(after, currency);
    await _sendPush(await _aaTokens(directors.map((x) => x.uid)), t.title, t.body, { screen: 'shopOffers', type: 'shop_offer', notifId: `shopoffer-${ctx.params.id}` }).catch(() => {});
  }
  if (before && before.status === 'pending' && ['live', 'rejected'].includes(after.status) && after.createdBy) {
    const ok = after.status === 'live';
    await _sendPush(await _aaTokens([after.createdBy]), ok ? '🎁 Shop offer approved' : '🎁 Shop offer turned down',
      `${String(after.name || '').slice(0, 60)}${ok ? ' is on the online shop now.' : after.rejectReason ? ': ' + String(after.rejectReason).slice(0, 100) : '.'}`,
      { screen: 'shopOffers', type: 'shop_offer', notifId: `shopoffer-${ctx.params.id}-${after.status}` }).catch(() => {});
  }
  return null;
});

// ─────────────────────────────────────────────────────────────
// LEAVER CHECKLIST (functions/leaver.js): what a person who is leaving still
// holds or owes. ERP → 🚪 Leavers asks myJobsApi/leaver for the list,
// /leaver/handover to give outlets, routes, the van or assets to someone
// else, and /leaver/tick for HR to mark an item settled with a note.
// stsb_leavers/{uid} keeps the last checklist, the ticks and the log; only
// the server writes it. leaverDaily reminds HR and the Directors 3 days
// before the last day, and the day after it switches the account off.
// ─────────────────────────────────────────────────────────────
const LV = require('./leaver');
const _LV_ROLES = ['admin', 'super_admin', 'director', 'hr_manager'];
const _none = { docs: [] };

// Root collection and each zone's copy, matching field == value.
async function _lvEverywhere(col, field, val) {
  const zones = await db().collection('zones').get().catch(() => _none);
  const refs = [db().collection(col), ...zones.docs.map((z) => db().collection(`zones/${z.id}/${col}`))];
  const snaps = await Promise.all(refs.map((c) => c.where(field, '==', val).get().catch(() => _none)));
  const seen = new Map();
  for (const s of snaps) for (const d of s.docs) if (!seen.has(d.ref.path)) seen.set(d.ref.path, { ...d.data(), id: d.id, _ref: d.ref });
  return [...seen.values()];
}

async function _lvData(uid) {
  const since = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10);
  const [cols, hand, adv, assigned, created, reps, drivers, orders, vans, assets, rec] = await Promise.all([
    db().collection('collections').where('createdBy', '==', uid).get().catch(() => _none),
    db().collection('cashHandovers').where('by', '==', uid).get().catch(() => _none),
    db().collection(erp.erpCol('staff_advances')).where('uid', '==', uid).get().catch(() => _none),
    _lvEverywhere('outlets', 'assignedRepId', uid),
    _lvEverywhere('outlets', 'createdBy', uid),
    _lvEverywhere('routes', 'repId', uid),
    _lvEverywhere('routes', 'delivManId', uid),
    _lvEverywhere('orders', 'createdBy', uid),
    _vans().catch(() => []),
    db().collection(erp.erpCol('assets')).where('heldBy', '==', uid).get().catch(() => _none),
    db().doc(`${erp.erpCol('leavers')}/${uid}`).get().catch(() => null),
  ]);
  const outlets = [...assigned, ...created.filter((o) => !o.assignedRepId && !assigned.some((a) => a._ref.path === o._ref.path))];
  const routes = [...reps, ...drivers.filter((r) => !reps.some((x) => x._ref.path === r._ref.path))];
  const van = vans.find((v) => v.active !== false && v.assignedTo === uid) || null;
  let vanStock = [];
  if (van) {
    const vs = await db().doc(`van_stock/${van.id}`).get().catch(() => null);
    vanStock = Object.values((vs && vs.exists && vs.data().items) || {});
  }
  // Approvals: the requests waiting now whose approvers include this person.
  const [cfg, staff, acting, waits] = await Promise.all([_approvalCfg(), _aaStaff(), _aaActing(),
    db().collection(erp.erpCol('approval_alerts')).where('status', '==', 'waiting').get().catch(() => _none)]);
  const approvals = { count: 0, onlyThem: 0 };
  for (const w of waits.docs) {
    const r = w.data(), k = AA.KINDS[r.kind];
    if (!k) continue;
    const item = await db().doc(`${erp.erpCol(k.col)}/${r.id}`).get().catch(() => null);
    if (!item || !item.exists || k.phase(item.data()) !== 'waiting') continue;
    const to = AA.recipients(cfg, r.kind, item.data(), staff, acting, Date.now());
    if (!to.includes(uid)) continue;
    approvals.count++;
    if (to.length === 1) approvals.onlyThem++;
  }
  const r = rec && rec.exists ? rec.data() : {};
  const input = {
    uid, cash: LV.cashNotHanded(cols.docs.map((d) => ({ ...d.data(), id: d.id })).filter((c) => String(c.date || '') >= since), hand.docs.map((d) => d.data()), uid),
    shortages: hand.docs.map((d) => d.data()), advances: adv.docs.map((d) => d.data()),
    outlets, routes, orders: orders.filter((o) => String(o.date || '') >= since), van, vanStock,
    approvals, assets: assets.docs.map((d) => ({ ...d.data(), id: d.id })), ticks: r.ticks || {},
  };
  return { input, list: LV.build(input), rec: r };
}

// The checklist without the document references, saved for the Leavers page.
async function _lvSave(uid, list, extra) {
  const items = list.items.map((i) => ({ key: i.key, count: i.count, amount: i.amount, lines: (i.lines || []).slice(0, 50), open: i.open, has: i.has }));
  const at = new Date().toISOString();
  await db().doc(`${erp.erpCol('leavers')}/${uid}`).set({ uid, items, open: list.open, owed: list.owed, at, ...(extra || {}) }, { merge: true });
  return at;
}

async function _lvHandover(uid, kind, toUid, by) {
  const to = { ...(await _staffProfile(toUid)), uid: toUid };
  const why = LV.handoverProblem(kind, { uid }, to);
  if (why) return { error: why };
  const { input } = await _lvData(uid);
  const at = new Date().toISOString(), stamp = { updatedBy: by.uid, updatedAt: at };
  const toName = String(to.name || to.email || '').slice(0, 80);
  let n = 0;
  const batch = [];
  if (kind === 'outlets') for (const o of input.outlets) { batch.push([o._ref, { assignedRepId: toUid, assignedRepName: toName, ...stamp }]); n++; }
  if (kind === 'routes') for (const r of input.routes) {
    const p = { ...stamp };
    if (r.repId === uid) p.repId = toUid;
    if (r.delivManId === uid) p.delivManId = toUid;
    batch.push([r._ref, p]); n++;
  }
  if (kind === 'van' && input.van) {
    if ((await _vans()).some((v) => v.active !== false && v.assignedTo === toUid)) return { error: `${toName} already has a van.` };
    batch.push([db().doc(`${erp.erpCol('warehouses')}/${input.van.id}`), { assignedTo: toUid, assignedName: toName, ...stamp }]); n++;
  }
  if (kind === 'assets') for (const a of input.assets) { batch.push([db().doc(`${erp.erpCol('assets')}/${a.id}`), { heldBy: toUid, heldByName: toName, ...stamp }]); n++; }
  if (!n) return { error: 'Nothing left to hand over.' };
  for (let i = 0; i < batch.length; i += 400) {
    const b = db().batch();
    batch.slice(i, i + 400).forEach(([ref, p]) => b.update(ref, p));
    await b.commit();
  }
  if (kind === 'van') _whCache = null; // the van list is cached
  await db().doc(`${erp.erpCol('leavers')}/${uid}`).set({ log: FieldValue.arrayUnion({ kind, count: n, to: toUid, toName, by: by.uid, byName: String(by.name || '').slice(0, 80), at }) }, { merge: true });
  return { ok: true, count: n, toName };
}

async function _lvApi(req, res, p) {
  const ok = (!p.status || p.status === 'active') && (AR.isOwner(p) || _LV_ROLES.includes(p.role));
  if (!ok) { res.status(403).json({ error: 'Not allowed' }); return; }
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  // Who is leaving: serving notice, or left in the last 60 days.
  if (/\/list\/?$/.test(req.path)) {
    const today = _todayLocal();
    const [emps, recs] = await Promise.all([
      db().collection(erp.erpCol('hr_employees')).where('status', 'in', ['notice', 'left']).get().catch(() => _none),
      db().collection(erp.erpCol('leavers')).get().catch(() => _none)]);
    const byUid = Object.fromEntries(recs.docs.map((d) => [d.id, d.data()]));
    const people = emps.docs.map((d) => ({ uid: d.id, ...d.data() })).filter((e) => LV.isLeaving(e) && LV.daysLeft(e.leaveDate, today) >= -60)
      .map((e) => { const r = byUid[e.uid] || {};
        return { uid: e.uid, name: e.name || '', position: e.position || '', status: e.status, leaveDate: e.leaveDate, exitType: (e.exit || {}).type || '',
          daysLeft: LV.daysLeft(e.leaveDate, today), open: r.open == null ? null : r.open, owed: r.owed || 0, at: r.at || '', closedAt: r.closedAt || '' }; })
      .sort((a, b) => a.leaveDate < b.leaveDate ? -1 : 1);
    res.json({ ok: true, today, people }); return;
  }
  const uid = String(body.uid || '');
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid) || uid === p.uid) { res.status(400).json({ error: 'Choose someone else.' }); return; }
  const by = { uid: p.uid, name: p.name || p.email || '' };
  if (/\/handover\/?$/.test(req.path)) {
    const r = await _lvHandover(uid, String(body.kind || ''), String(body.to || ''), by);
    if (r.error) { res.status(400).json(r); return; }
    console.log(`[leaver] ${uid}: ${r.count} ${body.kind} → ${body.to}`);
    res.json(r); return;
  }
  if (/\/tick\/?$/.test(req.path)) {
    const key = String(body.key || ''), clear = body.clear === true, note = String(body.note || '').trim();
    const why = clear ? (LV.ITEMS.some((i) => i.key === key) ? '' : 'Unknown item.') : LV.tickProblem(key, note);
    if (why) { res.status(400).json({ error: why }); return; }
    await db().doc(`${erp.erpCol('leavers')}/${uid}`).set({ ticks: { [key]: clear ? FieldValue.delete() : { by: by.uid, byName: String(by.name).slice(0, 80), at: new Date().toISOString(), note: note.slice(0, LV.MAX_NOTE) } } }, { merge: true });
    res.json({ ok: true }); return;
  }
  const { list, rec } = await _lvData(uid);
  const at = await _lvSave(uid, list);
  res.json({ ok: true, at, open: list.open, owed: list.owed, items: list.items, log: (rec.log || []).slice(-30), closedAt: rec.closedAt || '' });
}

// Every morning: reminders 3 days before the last day, and accounts closed
// the day after it.
exports.leaverDaily = functions.pubsub.schedule('10 7 * * *').timeZone(LOC.timeZone).onRun(async () => {
  const today = _todayLocal();
  const emps = await db().collection(erp.erpCol('hr_employees')).where('status', 'in', ['notice', 'left']).get().catch(() => _none);
  let reminded = 0, closed = 0;
  for (const d of emps.docs) {
    const e = d.data(), uid = d.id;
    if (!LV.isLeaving(e)) continue;
    const recSnap = await db().doc(`${erp.erpCol('leavers')}/${uid}`).get().catch(() => null);
    const rec = recSnap && recSnap.exists ? recSnap.data() : {};
    if (LV.remindToday(e, today, rec)) {
      const { list } = await _lvData(uid).catch((err) => { console.error('[leaver]', uid, err.message); return { list: null }; });
      if (!list) continue;
      await _lvSave(uid, list, { remindedFor: e.leaveDate });
      const open = list.items.filter((i) => i.open);
      if (open.length) {
        const heads = (await _aaStaff()).filter((s) => (!s.status || s.status === 'active') && s.uid !== uid && (AR.isOwner(s) || ['director', 'hr_manager'].includes(s.role)));
        const t = LV.reminderText(e.name || uid, e.leaveDate, open);
        await _sendPush(await _aaTokens(heads.map((s) => s.uid)), t.title, t.body, { screen: 'leavers', type: 'leaver', notifId: `leaver-${uid}-${e.leaveDate}` }).catch(() => {});
        reminded++;
      }
    }
    if (LV.closeToday(e, today, rec)) {
      const [u, s] = await Promise.all([db().doc(`users/${uid}`).get(), db().doc(`${erp.erpCol('users')}/${uid}`).get()]);
      const owner = (u.exists && AR.isOwner(u.data())) || (s.exists && AR.isOwner(s.data()));
      const at = new Date().toISOString();
      if (!owner && (u.exists || s.exists)) {
        const stamp = { status: 'disabled', updatedBy: 'leaver', switchedOffAt: at, leftOn: e.leaveDate };
        if (u.exists) await u.ref.update(stamp);
        if (s.exists) await s.ref.update(stamp);
        await admin.auth().updateUser(uid, { disabled: true }).catch((err) => console.error('[leaver] auth', err.message));
        await admin.auth().revokeRefreshTokens(uid).catch(() => {});
        closed++;
      }
      if (e.status !== 'left') await d.ref.update({ status: 'left' });
      const left = await _lvData(uid).catch((err) => { console.error('[leaver]', uid, err.message); return null; });
      if (left) await _lvSave(uid, left.list);
      await db().doc(`${erp.erpCol('leavers')}/${uid}`).set({ uid, closedFor: e.leaveDate, closedAt: at, closed: !owner }, { merge: true });
    }
  }
  if (closed) await _accessSnapshot('leaver').catch((err) => console.error('[access review]', err.message));
  console.log(`[leaver] ${today}: reminded ${reminded}, closed ${closed}`);
  return null;
});

exports.myJobsApi = functions.https.onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  const score = /\/scorecard\/?$/.test(req.path);
  const routes = /\/route-profit\/?$/.test(req.path);
  const leaver = /\/leaver(\/handover|\/tick|\/list)?\/?$/.test(req.path);
  if (req.method !== 'POST' || !(score || routes || leaver || /\/refresh\/?$/.test(req.path))) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
    const tok = m ? await admin.auth().verifyIdToken(m[1], true).catch(() => null) : null;
    if (!tok) { res.status(401).json({ error: 'Sign in again' }); return; }
    const p = await _staffProfile(tok.uid);
    const active = !p.status || p.status === 'active';
    const staff = active && (AR.isOwner(p) || ['admin', 'super_admin', 'director'].includes(p.role) || JOBS.departmentOf(p.role));
    if (!staff) { res.status(403).json({ error: 'Not allowed' }); return; }
    // Leaver checklist: HR, the Director, admins and the owner.
    if (leaver) { await _lvApi(req, res, p); return; }
    // Route profit: the Director, Finance, the DIC and admins; at most once a minute a month.
    if (routes) {
      const ok = AR.isOwner(p) || ['admin', 'super_admin', 'director', 'dic', 'finance', 'head_of_accounts', 'accounts_assistant'].includes(p.role);
      if (!ok) { res.status(403).json({ error: 'Not allowed' }); return; }
      const today = _todayLocal().slice(0, 7);
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const month = /^\d{4}-\d{2}$/.test(String(body.month || '')) && body.month <= today ? body.month : today;
      const cur = await db().doc(`${erp.erpCol('route_profit')}/${month}`).get().catch(() => null);
      const curAt = cur && cur.exists ? Date.parse(cur.data().at || '') : 0;
      if (curAt && Date.now() - curAt < 60e3) { res.json({ ok: true, at: cur.data().at, fresh: false, month }); return; }
      const r = await _routeProfitRun(month);
      res.json({ ok: true, at: r.at, fresh: true, month });
      return;
    }
    // Scorecards: at most once every 5 minutes for everyone together.
    if (score) {
      const month = _todayLocal().slice(0, 7);
      const cur = await db().doc(`${erp.erpCol('scorecards')}/sales/months/${month}`).get().catch(() => null);
      const curAt = cur && cur.exists ? Date.parse(cur.data().at || '') : 0;
      if (curAt && Date.now() - curAt < 300e3) { res.json({ ok: true, at: cur.data().at, fresh: false }); return; }
      const r = await _scoreRefresh();
      res.json({ ok: true, at: r.at, fresh: true, month: r.month });
      return;
    }
    // At most once a minute for everyone together.
    const last = await db().doc(`${erp.erpCol('jobs')}/_all`).get().catch(() => null);
    const lastAt = last && last.exists ? Date.parse(last.data().at || '') : 0;
    if (lastAt && Date.now() - lastAt < 60e3) { res.json({ ok: true, at: last.data().at, fresh: false }); return; }
    const r = await _jobsRefresh();
    res.json({ ok: true, at: new Date().toISOString(), fresh: true, today: r.today });
  } catch (e) {
    console.error('[myJobs] refresh', e);
    res.status(500).json({ error: 'Could not refresh' });
  }
});

// ─────────────────────────────────────────────────────────────
// SCORECARDS (functions/scorecard.js): how each department did this month
// against its targets (stsb_config/scorecard { targets, weeklyPush }).
// stsb_scorecards/{department}/months/{YYYY-MM} is read by that department,
// the Director and the ERP admins; only the server writes it.
// ─────────────────────────────────────────────────────────────
const SC = require('./scorecard');

async function _scoreFacts(from) {
  const none = { docs: [] };
  const col = (c) => db().collection(erp.erpCol(c));
  const rows = (...snaps) => { const m = new Map(); for (const s of snaps) for (const d of s.docs) m.set(d.id, { id: d.id, ...d.data() }); return [...m.values()]; };
  const fromDate = new Date(`${from}T00:00:00`);
  // Dates are kept as text or as timestamps: both are asked for.
  const since = (c, field) => Promise.all([
    col(c).where(field, '>=', from).get().catch(() => none),
    col(c).where(field, '>=', fromDate).get().catch(() => none),
  ]);
  const [inv, delivered, packed, rets, inventory, hq, closes, bills, leave, claims, advances, outA, outB, fb, cases] = await Promise.all([
    col('invoices').get().catch(() => none),
    since('orders', 'deliveredAt'), since('orders', 'packedAt'), since('returns', 'createdAt'),
    col('inventory').get().catch(() => none),
    col('hq_orders').get().catch(() => none),
    col('day_closes').where(admin.firestore.FieldPath.documentId(), '>=', from).get().catch(() => none),
    col('purchase_invoices').where('status', 'in', ['unpaid', 'partial']).get().catch(() => none),
    col('hr_leave').where('decidedAt', '>=', from).get().catch(() => none),
    col('hr_claims').where('decidedAt', '>=', from).get().catch(() => none),
    col('staff_advances').where('decidedAt', '>=', from).get().catch(() => none),
    db().collection('outlets').where('createdAt', '>=', fromDate).get().catch(() => none),
    db().collection('outlets').where('createdAt', '>=', from).get().catch(() => none),
    col('delivery_feedback').where('at', '>=', from).get().catch(() => none),
    col('delivery_feedback').where('status', '==', 'open').get().catch(() => none),
  ]);
  return {
    invoices: rows(inv), orders: rows(...delivered, ...packed), returns: rows(...rets), inventory: rows(inventory),
    hqOrders: rows(hq), dayCloses: rows(closes), bills: rows(bills), decided: rows(leave, claims, advances), outlets: rows(outA, outB),
    feedback: rows(fb).map(({ photo, ...x }) => x), openCases: rows(cases).map(({ photo, ...x }) => x),
  };
}

/** Work this month's scorecards out (with last month's for comparison) and write them. */
async function _scoreRefresh() {
  const today = _todayLocal();
  const month = today.slice(0, 7);
  const prev = SC.prevMonth(month);
  const cfgSnap = await db().doc(`${erp.erpCol('config')}/scorecard`).get().catch(() => null);
  const cfg = cfgSnap && cfgSnap.exists ? cfgSnap.data() : {};
  const [facts, pr, prPrev] = await Promise.all([
    _scoreFacts(`${prev}-01`),
    db().doc(`${erp.erpCol('hr_payroll')}/${month}`).get().catch(() => null),
    db().doc(`${erp.erpCol('hr_payroll')}/${prev}`).get().catch(() => null),
  ]);
  const data = (s) => (s && s.exists ? s.data() : null);
  const last = SC.build({ ...facts, payroll: data(prPrev) }, prev, today, cfg.targets || {}, null);
  const now = SC.build({ ...facts, payroll: data(pr) }, month, today, cfg.targets || {}, last.values);
  const at = new Date().toISOString();
  const b = db().batch();
  for (const dept of SC.DEPTS) {
    b.set(db().doc(`${erp.erpCol('scorecards')}/${dept}/months/${month}`), { ...now.cards[dept], at });
    b.set(db().doc(`${erp.erpCol('scorecards')}/${dept}/months/${prev}`), { ...last.cards[dept], at });
  }
  await b.commit();
  return { month, at, cards: now.cards, cfg };
}

exports.scorecardRefresh = functions.pubsub.schedule('every 3 hours').timeZone(LOC.timeZone).onRun(async () => {
  await _scoreRefresh();
  return null;
});

// ─────────────────────────────────────────────────────────────
// ROUTE PROFIT (functions/route-profit.js): what each delivery route earns
// against what it costs to deliver. stsb_route_profit/{YYYY-MM} is read by
// the Director, Finance, the DIC and the ERP admins; only the server writes
// it (nightly, and ERP → 🚚 Route profit → Refresh via myJobsApi).
// ─────────────────────────────────────────────────────────────
const RP = require('./route-profit');

/** Minutes the company's time zone is ahead of UTC now. */
function _tzOffsetMin(now = new Date()) {
  const at = (tz) => new Date(now.toLocaleString('en-US', { timeZone: tz })).getTime();
  return Math.round((at(LOC.timeZone) - at('UTC')) / 60000);
}

async function _routeProfitRun(month) {
  const range = RP.monthRange(month);
  if (!range) throw new Error('month must be YYYY-MM');
  const none = { docs: [] };
  const col = (c) => db().collection(erp.erpCol(c));
  const rows = (...snaps) => { const m = new Map(); for (const s of snaps) for (const d of s.docs) m.set(d.id, { id: d.id, ...d.data() }); return [...m.values()]; };
  const fromDate = new Date(`${range.from}T00:00:00Z`);
  fromDate.setUTCDate(fromDate.getUTCDate() - 1);
  // Goods can leave the warehouse (the ledger's sale entry) weeks before delivery.
  const ledgerFrom = new Date(fromDate.getTime() - 45 * 86400e3).toISOString();
  const [oText, oDate, ledger, handovers, expenses, payslips, cfgSnap] = await Promise.all([
    col('orders').where('deliveredAt', '>=', fromDate.toISOString()).get().catch(() => none),
    col('orders').where('deliveredAt', '>=', fromDate).get().catch(() => none),
    col('stock_ledger').where('at', '>=', ledgerFrom).get().catch(() => none),
    db().collection('cashHandovers').where('date', '>=', range.from).where('date', '<=', range.to).get().catch(() => none),
    col('expenses').where('date', '>=', range.from).where('date', '<=', range.to).get().catch(() => none),
    col('hr_payslips').where('month', '==', month).get().catch(() => none),
    db().doc(`${erp.erpCol('config')}/routeProfit`).get().catch(() => null),
  ]);
  const cfg = cfgSnap && cfgSnap.exists ? cfgSnap.data() : {};
  const R = RP.build({
    month, cfg, tzOffsetMin: _tzOffsetMin(),
    orders: rows(oText, oDate).map(({ items, deliveredItems, ...o }) => o),
    ledger: rows(ledger).filter((e) => e.type === 'sale').map((e) => ({ type: e.type, ref: e.ref, value: e.value })),
    handovers: rows(handovers).map((h) => ({ by: h.by, date: h.date, status: h.status, expenses: h.expenses || [] })),
    expenses: rows(expenses),
    payslips: rows(payslips).map((x) => ({ uid: x.uid, month: x.month, status: x.status, employerCost: x.employerCost, gross: x.gross })),
  });
  const at = new Date().toISOString();
  await db().doc(`${erp.erpCol('route_profit')}/${month}`).set({ ...R, at });
  return { ...R, at };
}

// Nightly: this month so far, and last month until its books settle (to the 10th).
exports.routeProfitNightly = functions.runWith({ timeoutSeconds: 300, memory: '512MB' })
  .pubsub.schedule('40 2 * * *').timeZone(LOC.timeZone).onRun(async () => {
    const month = _todayLocal().slice(0, 7);
    await _routeProfitRun(month);
    if (Number(_todayLocal().slice(8, 10)) <= 10) await _routeProfitRun(RP.prevMonth(month));
    return null;
  });

// Monday 08:30: each department head gets their scorecard.
exports.scorecardWeekly = functions.pubsub.schedule('30 8 * * 1').timeZone(LOC.timeZone).onRun(async () => {
  const { cards, cfg } = await _scoreRefresh();
  if (cfg.weeklyPush === false) return null;
  const heads = [...new Set(SC.DEPTS.flatMap((d) => JOBS.DEPARTMENTS[d].head))];
  const none = { docs: [] };
  const [u, e] = await Promise.all([
    db().collection('users').where('role', 'in', heads).get().catch(() => none),
    db().collection(erp.erpCol('users')).where('role', 'in', heads).get().catch(() => none),
  ]);
  const people = new Map();
  for (const snap of [u, e]) for (const d of snap.docs) people.set(d.id, { ...(people.get(d.id) || {}), ...d.data(), uid: d.id });
  let sent = 0;
  for (const dept of SC.DEPTS) {
    const line = SC.weeklyLine(cards[dept], _aaMoney);
    if (!line) continue;
    const to = [...people.values()].filter((p) => JOBS.DEPARTMENTS[dept].head.includes(p.role) && (!p.status || p.status === 'active')).map((p) => p.uid);
    if (!to.length) continue;
    await _sendPush(await _aaTokens(to), `📏 ${JOBS.DEPARTMENTS[dept].label}: this month's scorecard`, line, { screen: 'myJobs' });
    sent += to.length;
  }
  console.log(`[scorecard] weekly push to ${sent}`);
  return null;
});

// ─────────────────────────────────────────────────────────────
// ⛔ STOP SUPPLY (functions/supply-stop.js). A stop or release copies onto
// the outlet (root and zone copies) for the Sales App, and tells the
// outlet's rep, the Head of Sales and Finance. With stsb_config/supplyStop
// { auto: true }, the server stops outlets whose bills are long overdue.
// ─────────────────────────────────────────────────────────────
exports.supplyStopChanged = functions.firestore.document(`${erp.erpCol('supply_stops')}/{outletId}`).onWrite(async (ch, ctx) => {
  const after = ch.after.exists ? ch.after.data() : null;
  const before = ch.before.exists ? ch.before.data() : null;
  if (!after || (before && before.status === after.status && before.reason === after.reason)) return null;
  const id = ctx.params.outletId;
  const patch = SS.outletPatch(after);
  const root = await db().doc(`outlets/${id}`).get().catch(() => null);
  const o = root && root.exists ? root.data() : {};
  const refs = [db().doc(`outlets/${id}`)];
  if (o.zoneId) refs.push(db().doc(`zones/${o.zoneId}/outlets/${id}`));
  await Promise.all(refs.map((r) => r.update(patch).catch((e) => { if (e.code !== 5) console.warn('[supply stop] outlet', id, e.message); })));
  const name = after.outletName || o.name || id;
  const stopped = SS.isStopped(after);
  const title = stopped ? `⛔ Supply stopped: ${name}` : `✅ Supply released: ${name}`;
  const body = stopped ? `${after.reason}${after.auto ? ' (stopped by the system)' : ` — ${after.stoppedByName || 'Finance'}`}. New orders wait for approval.`
    : `${after.releaseReason} — ${after.releasedByName || 'Finance'}.`;
  const rep = o.assignedRepId || o.assignedTo || o.repId || '';
  const staff = await _aaStaff().catch(() => []);
  const to = [...new Set([rep, ...staff.filter((p) => ['head_of_sales', 'finance', 'head_of_accounts'].includes(p.role) && (!p.status || p.status === 'active')).map((p) => p.uid)])]
    .filter((u) => u && u !== (after.stoppedBy || '') && u !== (after.releasedBy || ''));
  if (to.length) await _sendPush(await _aaTokens(to), title, body, { type: 'supply_stop', outletId: id, page: 'creditReview' }).catch((e) => console.warn('[supply stop] push', e.message));
  return null;
});

exports.supplyStopDaily = functions.runWith({ timeoutSeconds: 300, memory: '512MB' }).pubsub.schedule('every day 07:40').timeZone(LOC.timeZone).onRun(async () => {
  const cfgSnap = await db().doc(`${erp.erpCol('config')}/supplyStop`).get().catch(() => null);
  const cfg = SS.config(cfgSnap && cfgSnap.exists ? cfgSnap.data() : null);
  if (!cfg.auto) return null;
  const today = LOC.dayStr(new Date());
  const [outSnap, ords, cols, cns, stopSnap] = await Promise.all([
    db().collection('outlets').where('paymentType', '==', 'credit').get(),
    db().collection('orders').get(), db().collection('collections').get(),
    db().collection(erp.erpCol('credit_notes')).get(),
    db().collection(erp.erpCol('supply_stops')).get(),
  ]);
  const by = (snap) => { const m = {}; snap.docs.forEach((d) => { const r = d.data(); if (r.outletId) (m[r.outletId] = m[r.outletId] || []).push(r); }); return m; };
  const O = by(ords), Cl = by(cols), Cn = by(cns);
  const rows = outSnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => o.status !== 'inactive' && !o.deleted)
    .map((outlet) => ({ outlet, od: OA.overdue({ outlet, orders: O[outlet.id] || [], collections: Cl[outlet.id] || [], creditNotes: Cn[outlet.id] || [], today }) }));
  const stops = {};
  stopSnap.docs.forEach((d) => { stops[d.id] = d.data(); });
  const plan = SS.autoPlan(rows, stops, cfg, today);
  const at = new Date().toISOString();
  for (const p of plan) {
    await db().doc(`${erp.erpCol('supply_stops')}/${p.outletId}`).set({ outletId: p.outletId, outletName: p.outletName, status: 'stopped', reason: p.reason, auto: true,
      stoppedBy: 'system', stoppedByName: 'System', stoppedAt: at, releaseReason: '', releasedBy: '', releasedByName: '', releasedAt: '' });
    await db().collection(erp.erpCol('supply_stop_log')).add({ outletId: p.outletId, outletName: p.outletName, action: 'stopped', reason: p.reason, by: 'system', byName: 'System', at, auto: true });
  }
  console.log(`[supply stop] auto: ${plan.length} stopped`);
  return null;
});

// ═══════════════════════════════════════════════════════════════
// PAYMENT AUDIT (functions/payment-audit.js) — stsb_payment_audit/{eventId}.
// Every change to the company's merchant settings and every payment's
// entry, acceptance, rejection or void, kept for good: the event id is the
// entry id (a retried event cannot write twice) and the rules let nobody
// change or delete one.
// ═══════════════════════════════════════════════════════════════
const PAUDIT = require('./payment-audit');
async function _payAudit(eventId, entry) {
  if (!entry) return null;
  return db().doc(`${erp.erpCol('payment_audit')}/${eventId}`)
    .create({ ...entry, at: new Date().toISOString(), atTs: FieldValue.serverTimestamp() })
    .catch((e) => { if (e.code !== 6 && !/already exists/i.test(e.message || '')) throw e; });
}
exports.paymentAuditMerchant = functions.firestore.document(`${erp.erpCol('config')}/merchant`).onWrite((ch, ctx) =>
  _payAudit(ctx.eventId, PAUDIT.merchantEvent(ch.before.exists ? ch.before.data() : null, ch.after.exists ? ch.after.data() : null)));
exports.paymentAuditCollection = functions.firestore.document(`${erp.erpCol('collections')}/{id}`).onWrite((ch, ctx) =>
  _payAudit(ctx.eventId, PAUDIT.collectionEvent(ch.before.exists ? ch.before.data() : null, ch.after.exists ? ch.after.data() : null, ctx.params.id)));

// ─────────────────────────────────────────────────────────────
// STATEMENT OF ACCOUNT (functions/statement.js, identical to js/statement.js)
// One customer's invoices, credit notes, payments and write-offs over a
// period with the balance brought forward, a running balance, the ageing
// and the unpaid invoices (with links to their signed copies).
//  - the customer's page: /customer?t=TOKEN&stmt=YYYY-MM (customerPortal)
//  - statementApi (signed-in staff): /one, /list, /batch, /send
//  - statementMonthly: on the 1st, last month's statement on WhatsApp to
//    customers who still owe (ERP → Settings → WhatsApp → Monthly statement)
// ─────────────────────────────────────────────────────────────
const STMT = require('./statement');
const STMT_ROLES = ['admin', 'super_admin', 'sub_admin', 'director', 'dic', 'finance', 'head_of_accounts', 'accounts_assistant',
  'accounts', 'erp', 'assistant', 'saleshead', 'sales_head', 'sales_manager'];
const _stmtRepOf = (o) => String(o.assignedRepId || o.assignedTo || o.repId || o.createdBy || '');

/** Everything the statement needs for one outlet (ERP records). */
async function _stmtData(outletId) {
  const q = (col) => db().collection(col).where('outletId', '==', outletId).get().catch(() => ({ docs: [] }));
  const [o, c, cn, wo, sg] = await Promise.all([q(erp.erpCol('orders')), q(erp.erpCol('collections')), q(erp.erpCol('credit_notes')),
    q(erp.erpCol('writeoffs')), q('signedInvoices')]);
  const rows = (s) => s.docs.map((d) => ({ id: d.id, ...d.data() }));
  return { orders: rows(o), collections: rows(c), creditNotes: rows(cn), writeOffs: rows(wo),
    signed: new Set(sg.docs.filter((d) => d.data().missing !== true).map((d) => d.id)) };
}
async function _stmtWaCfg() {
  const s = await db().doc(`${erp.erpCol('config')}/whatsapp`).get().catch(() => null);
  return { ...wa.DEFAULT_CONFIG, ...(s && s.exists ? s.data() : {}) };
}
const _stmtLink = (cfg, outlet, from, to) => (portal.isValidToken(outlet.portalToken)
  ? `${cfg.portalBase || wa.DEFAULT_CONFIG.portalBase}${outlet.portalToken}&stmt=${STMT.periodParam(from, to)}` : '');
const _stmtSignedUrl = (cfg, outlet) => (portal.isValidToken(outlet.portalToken)
  ? (id) => `${cfg.portalBase || wa.DEFAULT_CONFIG.portalBase}${outlet.portalToken}&sig=${encodeURIComponent(id)}` : null);

/** The customer's page link, made the first time (same 32-hex token as the app). */
async function _stmtEnsureToken(outletId, outlet, by) {
  if (portal.isValidToken(outlet.portalToken)) return outlet.portalToken;
  const token = require('crypto').randomBytes(16).toString('hex');
  const stamp = { portalToken: token, portalCreatedAt: new Date().toISOString(), portalCreatedBy: by || 'statement' };
  const refs = [db().doc(`outlets/${outletId}`)];
  if (outlet.zoneId) refs.push(db().doc(`zones/${outlet.zoneId}/outlets/${outletId}`));
  await Promise.all(refs.map((ref) => ref.update(stamp).catch((e) => { if (e.code !== 5) console.warn('[stmt] portal token', outletId, e.message); })));
  outlet.portalToken = token;
  return token;
}

/** One outlet's statement: the figures, the printable page and the WhatsApp text. */
async function _stmtOne(outletId, outlet, from, to, opts = {}) {
  const [data, cfg, company] = await Promise.all([_stmtData(outletId), opts.cfg || _stmtWaCfg(), opts.company || _companyForMessages()]);
  const s = STMT.build({ ...data, outlet, from, to });
  const link = _stmtLink(cfg, outlet, from, to);
  const sign = String(cfg.senderName || '').trim() || company.name || '';
  return { s, cfg, company, link, sign,
    html: STMT.html(s, { company, outlet, printed: _todayLocal(), signedUrl: _stmtSignedUrl(cfg, outlet) }),
    text: STMT.text(s, { link, sign }) };
}

async function _stmtAuth(req) {
  const m = String(req.get('Authorization') || '').match(/^Bearer (.+)$/);
  const tok = m ? await admin.auth().verifyIdToken(m[1], true).catch(() => null) : null;
  if (!tok) return { code: 401, error: 'Sign in again' };
  const p = await _staffProfile(tok.uid);
  if (p.status && p.status !== 'active') return { code: 403, error: 'Not allowed' };
  if (p.active === false) return { code: 403, error: 'Not allowed' };
  const office = AR.isOwner(p) || STMT_ROLES.includes(p.role);
  const rep = !office && ['sales_rep', 'delivery', 'delivery_man', 'driver'].includes(p.role);
  if (!office && !rep) return { code: 403, error: 'Not allowed' };
  return { p, office, uid: tok.uid };
}

exports.statementApi = functions.runWith({ memory: '512MB', timeoutSeconds: 120 }).https.onRequest(async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.set('Cache-Control', 'private, no-store');
  if (req.method === 'OPTIONS') { res.status(204).send(''); return; }
  const route = (String(req.path || '').match(/\/(one|list|batch|send)\/?$/) || [])[1];
  if (req.method !== 'POST' || !route) { res.status(404).json({ error: 'Not found' }); return; }
  try {
    const who = await _stmtAuth(req);
    if (who.error) { res.status(who.code).json({ error: who.error }); return; }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const today = _todayLocal();
    const def = STMT.defaultPeriod(today);
    const from = String(body.from || def.from), to = String(body.to || def.to);
    const bad = STMT.periodProblem(from, to, today);
    if (bad && route !== 'list') { res.status(400).json({ error: bad }); return; }
    const idOk = (v) => /^[A-Za-z0-9_-]{1,128}$/.test(String(v || ''));
    // A rep or driver: only their own outlets.
    const mayOutlet = (o) => who.office || _stmtRepOf(o) === who.uid;

    if (route === 'one' || route === 'send') {
      const outletId = String(body.outletId || '');
      if (!idOk(outletId)) { res.status(400).json({ error: 'Pick the customer' }); return; }
      const outlet = await _loadOutlet(outletId, body.zoneId && idOk(body.zoneId) ? body.zoneId : null);
      if (!outlet || !outlet.name) { res.status(404).json({ error: 'Customer not found' }); return; }
      if (!mayOutlet(outlet)) { res.status(403).json({ error: 'Not your customer' }); return; }
      await _stmtEnsureToken(outletId, outlet, who.uid);
      const r = await _stmtOne(outletId, outlet, from, to);
      const phone = wa.normPhone(outlet.whatsapp || outlet.phone) || '';
      if (route === 'one') {
        res.json({ customer: r.s.customer, from, to, opening: r.s.opening, closing: r.s.closing, due: r.s.due, ageing: r.s.ageing,
          html: r.html, text: r.text, link: r.link, phone });
        return;
      }
      // Send on WhatsApp through the sender (the same consent rules as every message).
      if (!(await _waOn())) { res.status(400).json({ error: 'WhatsApp is not in your plan' }); return; }
      const plan = STMT.outbox({ cfg: r.cfg, outlet, outletId, s: r.s, link: r.link, sign: r.sign, month: STMT.periodParam(from, to), normPhone: wa.normPhone, monthly: false });
      if (plan.skip && plan.skip !== 'nothing_due') {
        const why = { off: 'WhatsApp is off (ERP → Settings → WhatsApp)', opted_out: 'The customer opted out of WhatsApp', no_mobile: 'The customer has no mobile number' }[plan.skip] || plan.skip;
        res.status(400).json({ error: why }); return;
      }
      // Nothing owed: still send it when asked (a clean statement is useful too).
      const p2 = plan.doc ? plan : { id: `stmt_${outletId}_${STMT.periodParam(from, to)}_${Date.now().toString(36)}`,
        doc: { to: phone, text: r.text, event: 'statement', outletId, outletName: String(outlet.name).slice(0, 120), month: STMT.periodParam(from, to), amount: 0, status: 'pending', attempts: 0 } };
      if (!p2.doc.to) { res.status(400).json({ error: 'The customer has no mobile number' }); return; }
      await db().doc(`waOutbox/${p2.id}`).create({ ...p2.doc, sentBy: who.uid, sentByName: String(who.p.name || who.p.email || '').slice(0, 80), createdAt: FieldValue.serverTimestamp() });
      res.json({ ok: true, to: p2.doc.to });
      return;
    }

    // list / batch: every outlet with a balance (or the ones asked for).
    const [outs, ords, cols, cns, wos, sent] = await Promise.all([
      db().collection('outlets').get(),
      db().collection(erp.erpCol('orders')).get(),
      db().collection(erp.erpCol('collections')).get(),
      db().collection(erp.erpCol('credit_notes')).get(),
      db().collection(erp.erpCol('writeoffs')).get().catch(() => ({ docs: [] })),
      route === 'list' ? db().collection('waOutbox').where('event', '==', 'statement').get().catch(() => ({ docs: [] })) : { docs: [] },
    ]);
    const by = (snap) => {
      const m = {};
      snap.docs.forEach((d) => { const v = d.data(); if (v.outletId) (m[v.outletId] = m[v.outletId] || []).push({ id: d.id, ...v }); });
      return m;
    };
    const O = by(ords), Cc = by(cols), N = by(cns), W = by(wos);
    let outlets = outs.docs.map((d) => ({ id: d.id, ...d.data() })).filter((o) => !o.deleted && mayOutlet(o));
    if (route === 'batch') {
      const want = new Set((Array.isArray(body.outletIds) ? body.outletIds : []).filter(idOk).slice(0, 300));
      if (!want.size) { res.status(400).json({ error: 'Pick the customers' }); return; }
      outlets = outlets.filter((o) => want.has(o.id));
      const [cfg, company] = await Promise.all([_stmtWaCfg(), _companyForMessages()]);
      const list = outlets.map((o) => ({ s: STMT.build({ orders: O[o.id] || [], collections: Cc[o.id] || [], creditNotes: N[o.id] || [], writeOffs: W[o.id] || [], outlet: o, from, to }), outlet: o,
        signedUrl: _stmtSignedUrl(cfg, o) })).sort((a, b) => a.s.customer.localeCompare(b.s.customer));
      res.json({ count: list.length, html: STMT.html(list, { company, printed: today }) });
      return;
    }
    const last = {};
    sent.docs.forEach((d) => {
      const v = d.data();
      const at = v.createdAt && v.createdAt.toDate ? v.createdAt.toDate().toISOString() : String(v.createdAt || '');
      if (v.outletId && (!last[v.outletId] || at > last[v.outletId].at)) last[v.outletId] = { at, status: v.status || '', month: v.month || '', by: v.sentByName || (v.sentBy ? '' : 'Monthly') };
    });
    const rows = outlets.map((o) => {
      const s = STMT.build({ orders: O[o.id] || [], collections: Cc[o.id] || [], creditNotes: N[o.id] || [], writeOffs: W[o.id] || [], outlet: o, from: today, to: today });
      return { id: o.id, name: String(o.name || ''), route: String(o.route || ''), repId: _stmtRepOf(o), repName: String(o.assignedRepName || ''),
        zoneId: o.zoneId || '', phone: !!wa.normPhone(o.whatsapp || o.phone), optOut: o.whatsappOptOut === true,
        balance: s.closing, due: s.due, over30: Math.round((s.ageing.d31 + s.ageing.d61 + s.ageing.d90) * 100) / 100, oldestDays: s.ageing.oldestDays,
        last: last[o.id] || null };
    }).filter((r) => Math.abs(r.balance) > 0.004 || r.last).sort((a, b) => b.due - a.due);
    res.json({ today, rows });
  } catch (e) {
    console.error('[statementApi]', e);
    res.status(500).json({ error: 'Could not make the statement' });
  }
});

/** The monthly run: last month's statement to every outlet that still owes. */
async function _statementMonthly(reason) {
  const today = _todayLocal();
  const month = STMT.lastMonth(today);
  const { from, to } = STMT.monthRange(month);
  const cfg = await _stmtWaCfg();
  const out = { at: new Date().toISOString(), reason, month, sent: 0, already: 0, skipped: {} };
  const skip = (k) => { out.skipped[k] = (out.skipped[k] || 0) + 1; };
  if (!cfg.enabled || (cfg.events || {}).statement !== true || !(await _waOn())) {
    out.error = 'Monthly statement is off (ERP → Settings → WhatsApp)';
  } else {
    const [outs, ords, cols, cns, wos, company] = await Promise.all([
      db().collection('outlets').get(),
      db().collection(erp.erpCol('orders')).get(),
      db().collection(erp.erpCol('collections')).get(),
      db().collection(erp.erpCol('credit_notes')).get(),
      db().collection(erp.erpCol('writeoffs')).get().catch(() => ({ docs: [] })),
      _companyForMessages(),
    ]);
    const by = (snap) => {
      const m = {};
      snap.docs.forEach((d) => { const v = d.data(); if (v.outletId) (m[v.outletId] = m[v.outletId] || []).push(v); });
      return m;
    };
    const O = by(ords), Cc = by(cols), N = by(cns), W = by(wos);
    const sign = String(cfg.senderName || '').trim() || company.name || '';
    for (const d of outs.docs) {
      const outlet = d.data();
      if (outlet.deleted || outlet.status === 'inactive') { skip('inactive'); continue; }
      const s = STMT.build({ orders: O[d.id] || [], collections: Cc[d.id] || [], creditNotes: N[d.id] || [], writeOffs: W[d.id] || [], outlet, from, to });
      if (!(s.due > 0.004)) { skip('nothing_due'); continue; }
      if (outlet.whatsappOptOut === true) { skip('opted_out'); continue; }
      if (!wa.normPhone(outlet.whatsapp || outlet.phone)) { skip('no_mobile'); continue; }
      await _stmtEnsureToken(d.id, outlet, 'statement_monthly');
      const plan = STMT.outbox({ cfg, outlet, outletId: d.id, s, link: _stmtLink(cfg, outlet, from, to), sign, month, normPhone: wa.normPhone });
      if (plan.skip) { skip(plan.skip); continue; }
      try {
        await db().doc(`waOutbox/${plan.id}`).create({ ...plan.doc, createdAt: FieldValue.serverTimestamp() });
        out.sent++;
      } catch (e) {
        if (e.code === 6 || /already exists/i.test(e.message || '')) { out.already++; continue; } // sent this month already
        console.error('[stmt] queue', d.id, e.message);
      }
    }
  }
  await db().doc(`${erp.erpCol('config')}/statements`).set({ lastRun: out }, { merge: true });
  console.log('[stmt]', JSON.stringify(out));
  return out;
}
exports.statementMonthly = functions.runWith({ memory: '512MB', timeoutSeconds: 300 }).pubsub.schedule('20 9 1 * *').timeZone(LOC.timeZone)
  .onRun(() => _statementMonthly('schedule'));

// ─────────────────────────────────────────────────────────────
// SIGNED INVOICE COPIES IN THE SALES APP
// A signed copy (signedInvoices/{appOrderDocId}, js/receipts.js) carries
// the order's sales rep (repId), so the rep can open it in the Sales App to
// ask for payment — also a copy the office uploaded in the ERP, and older
// copies made before repId existed (filled in here, and once a day).
// ─────────────────────────────────────────────────────────────
async function _signedRepOf(orderDocId, d) {
  const [ro, zo] = await Promise.all([
    db().doc(`orders/${orderDocId}`).get().catch(() => null),
    d.zoneId ? db().doc(`zones/${d.zoneId}/orders/${orderDocId}`).get().catch(() => null) : null,
  ]);
  const o = (ro && ro.exists && ro.data()) || (zo && zo.exists && zo.data()) || null;
  if (o && (o.repId || o.createdBy)) return String(o.repId || o.createdBy);
  // Not an app order (an ERP invoice): the ERP order's rep, else the outlet's.
  const eo = await db().doc(`${erp.erpCol('orders')}/${orderDocId}`).get().catch(() => null);
  if (eo && eo.exists && eo.data().repId) return String(eo.data().repId);
  if (d.outletId) {
    const out = await _loadOutlet(d.outletId, d.zoneId || null);
    return _stmtRepOf(out || {});
  }
  return '';
}
async function _signedFillRep(ref, d) {
  if (!d || d.repId) return false;
  const repId = await _signedRepOf(ref.id, d);
  if (!repId) return false;
  await ref.update({ repId });
  return true;
}
exports.signedCopyRep = functions.firestore.document('signedInvoices/{orderDocId}').onWrite(async (ch) => {
  if (!ch.after.exists) return;
  try { await _signedFillRep(ch.after.ref, ch.after.data()); } catch (e) { console.warn('[signed rep]', ch.after.id, e.message); }
});
exports.signedCopyRepDaily = functions.pubsub.schedule('40 4 * * *').timeZone(LOC.timeZone).onRun(async () => {
  const snap = await db().collection('signedInvoices').get();
  let filled = 0;
  for (const d of snap.docs.filter((x) => !x.data().repId).slice(0, 500)) {
    try { if (await _signedFillRep(d.ref, d.data())) filled++; } catch (e) { console.warn('[signed rep]', d.id, e.message); }
  }
  console.log('[signed rep] filled', filled);
});

// ─────────────────────────────────────────────────────────────
// RSSMART STAFF DIRECTORY (functions/directory.js): staff sign in to the
// RsSmart Play Store apps with only email and password; rssmart.org knows
// their company from the staff list sent here (hashed emails only), whenever
// staff change and every night. Emails another company already uses are kept
// in config/directory.taken (the Staff page warns). RsSmart companies only.
// ─────────────────────────────────────────────────────────────
const DIR = require('./directory');
async function _directorySync(why) {
  if (!DIR.companyOf(process.env.GCLOUD_PROJECT)) return null;
  try {
    const snap = await db().collection('users').get();
    const users = snap.docs.map((d) => d.data());
    const r = await DIR.sync(users);
    const taken = new Set(r.taken || []);
    await db().doc('config/directory').set({ at: new Date().toISOString(), staff: r.staff || 0,
      taken: users.filter((u) => u.email && taken.has(DIR.emailHash(u.email))).map((u) => u.email).slice(0, 50) });
    console.log(`[directory] ${why}: ${r.staff} staff listed${taken.size ? `, ${taken.size} used by another company` : ''}`);
  } catch (e) { console.warn('[directory]', why, e.message); }
  return null;
}
exports.directoryOnStaff = functions.firestore.document('users/{uid}').onWrite(() => _directorySync('staff changed'));
exports.directoryNightly = functions.pubsub.schedule('17 2 * * *').timeZone(LOC.timeZone).onRun(() => _directorySync('nightly'));
