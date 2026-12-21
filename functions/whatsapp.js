// ═══════════════════════════════════════════════════════════════
// WhatsApp order updates to customers (outlets).
//
// The server never talks to WhatsApp. On an order change it writes the
// message to waOutbox/{orderId_event}; the sender program (wa-sender/,
// running on an always-on phone or computer, logged in to WhatsApp Web)
// sends it. Settings: stsb_config/whatsapp (ERP → Settings → WhatsApp).
//
// NOTE: wa-sender uses an unofficial WhatsApp Web connection. WhatsApp
// may ban the number it uses; use a separate number.
//
// Pure logic, tested in tests/whatsapp.test.js; triggers in index.js.
// ═══════════════════════════════════════════════════════════════
const EVENTS = ['confirmed', 'outForDelivery', 'onTheWay', 'delivered', 'cancelled', 'urgentQuote'];
const DEFAULT_CONFIG = {
  enabled: false,
  // How messages are signed (ERP → Settings → WhatsApp → Name in messages).
  senderName: 'SAIRAH TRADING SDN BHD',
  events: { confirmed: true, outForDelivery: true, onTheWay: true, delivered: true, cancelled: true, urgentQuote: true },
  portalBase: 'https://sales.stfreshmart.my/customer?t=',
  // A website guest has no portal: their updates link to the shop's order
  // tracking page instead (order number + their phone).
  trackBase: 'https://sairahtrading.my/track?ref=',
  // A product page on the shop, for "back in stock" messages.
  productBase: 'https://sairahtrading.my/product?id=',
};

/**
 * Which customer update an order change means, or null.
 * @param {object|null} before order before (null when just created)
 * @param {object} after order now
 * @return {string|null} one of EVENTS
 */
function eventFor(before, after) {
  if (!after || after.appDeleted) return null;
  // ⚡ The charge for an urgent delivery was quoted (or changed): ask the customer.
  if (after.urgentState === 'quoted' && Number(after.urgentCharge) > 0
    && !(before && before.urgentState === 'quoted' && Number(before.urgentCharge) === Number(after.urgentCharge))) return 'urgentQuote';
  const was = before ? before.status : null;
  const now = after.status;
  if (was === now) return null;
  if (now === 'Confirmed' && !['Assigned', 'In Transit', 'Delivered'].includes(was)) return 'confirmed';
  if ((now === 'Assigned' || now === 'In Transit') && was !== 'Assigned' && was !== 'In Transit') return 'outForDelivery';
  // Assigned earlier, now the driver has set off: the live tracking link.
  if (now === 'In Transit' && was === 'Assigned') return 'onTheWay';
  if (now === 'Delivered') return 'delivered';
  if (now === 'Cancelled' || now === 'Failed') return 'cancelled';
  return null;
}

const { LOC } = require('./countries');
/**
 * A mobile number in the company's country in international form, or ''
 * if it cannot be one. Malaysia: "012-345 6789" → "60123456789".
 * @param {string} raw
 * @return {string}
 */
function normPhone(raw) {
  return LOC.phone(raw);
}

const money = (v) => LOC.money(Number.isFinite(Number(v)) ? Number(v) : 0, { group: false });

/**
 * The message text.
 * @param {string} event
 * @param {object} o order
 * @param {object} ctx { company, customer, portalUrl }
 * @return {string}
 */
function buildMessage(event, o, ctx) {
  const c = ctx || {};
  const company = c.company || DEFAULT_CONFIG.senderName;
  const id = o.invoiceNo || o.id || '';
  const hi = `Hi ${c.customer || 'there'},`;
  const sign = `\n\n— ${company}`;
  // Every update ends with the customer's portal: their orders, delivery
  // progress, payments and balance.
  const link = c.portalUrl ? `\n\n📋 Your orders, delivery and balance:\n${c.portalUrl}`
    : c.trackUrl ? `\n\n📦 Track your order:\n${c.trackUrl}` : '';
  if (event === 'confirmed') {
    return `${hi}\n\n✅ Your order *${id}* is confirmed.\nTotal: *${money(o.total)}*${o.deliveryDate ? `\nDelivery date: ${o.deliveryDate}` : ''}\n\nWe will message you when it is on the way.${link}${sign}`;
  }
  if (event === 'outForDelivery' || event === 'onTheWay') {
    const who = o.deliveryManName ? ` with ${o.deliveryManName}` : '';
    const when = o.status === 'In Transit' ? 'is on the way' : `is scheduled for delivery${o.deliveryDate ? ` on ${o.deliveryDate}` : ''}`;
    // On its way: the customer's page shows the driver on a map (functions/delivery-eta.js).
    const live = o.status === 'In Transit' && c.liveUrl ? `\n\n📍 See where your driver is and about when they arrive:\n${c.liveUrl}` : link;
    return `${hi}\n\n🚚 Your order *${id}* ${when}${who}.\nAmount: *${money(o.total)}*${live}${sign}`;
  }
  if (event === 'delivered') {
    const amt = o.deliveredTotal != null ? o.deliveredTotal : o.total;
    // Who received it, and the delivery photo on the customer's page.
    const by = o.receiverName ? `\nReceived by: ${String(o.receiverName).slice(0, 60)}` : '';
    const pod = c.podUrl ? `\n\n📷 Delivery photo and details:\n${c.podUrl}` : link;
    // Rate the delivery or report a problem (functions/delivery-feedback.js).
    const rate = c.rateUrl ? `\n\n⭐ How was the delivery? Rate it or tell us about a problem:\n${c.rateUrl}` : '';
    return `${hi}\n\n📦 Your order *${id}* has been delivered${o.partial ? ' (part of the order)' : ''}.\nAmount: *${money(amt)}*${by}\n\nThank you for your order!${pod}${rate}${sign}`;
  }
  if (event === 'urgentQuote') {
    // Rented transport: the customer agrees to the charge (or not) on their page.
    const by = o.urgentNeededBy ? `\nNeeded by: ${String(o.urgentNeededBy).replace('T', ' ')}` : '';
    const ask = c.urgentUrl ? `\n\n👉 Agree or say no here:\n${c.urgentUrl}` : link || `\n\nPlease reply to agree or say no.`;
    return `${hi}\n\n⚡ You asked for urgent delivery of order *${id}*.${by}\n\nWe send urgent orders by rented transport. The charge is *${money(o.urgentCharge)}*, added to your bill.\n\nIf you say no, the order comes on our normal delivery schedule at no extra charge.${ask}${sign}`;
  }
  if (event === 'cancelled') {
    const failed = o.status === 'Failed';
    const why = o.failureReason || o.cancelReason || '';
    return `${hi}\n\n${failed ? '⚠️ We could not deliver' : '❌ We have cancelled'} your order *${id}*${why ? `.\nReason: ${why}` : '.'}\n\nPlease contact ${c.guest ? 'us' : 'your salesman'} if you have any questions.${link}${sign}`;
  }
  return '';
}

/**
 * Who to message about a website guest order (no outlet): the name and
 * mobile number from checkout, or null.
 * @param {object} order
 * @return {object|null}
 */
function guestContact(order) {
  const c = (order && order.customer) || {};
  if (!order || order.source !== 'shop' || order.outletId || !c.phone) return null;
  return { name: String(c.name || '').trim(), phone: String(c.phone), guest: true };
}

/**
 * "Back in stock" messages for the shop's Notify me requests (shop
 * stockAlerts), as outbox documents keyed by the request, so each request is
 * messaged once.
 * @param {object} p
 * @param {object} p.cfg stsb_config/whatsapp
 * @param {{id: string, sku: string, name?: string, phone: string}[]} p.alerts
 * @param {Object<string, string>} p.names Product names by shop SKU.
 * @param {string} p.now ISO time.
 * @return {{id: string, alertId: string, doc: object}[]}
 */
function backInStockDocs({ cfg, alerts, names, now }) {
  const conf = { ...DEFAULT_CONFIG, ...(cfg || {}) };
  if (!conf.enabled) return [];
  const sign = String(conf.senderName || '').trim() || DEFAULT_CONFIG.senderName;
  const out = [];
  for (const a of alerts || []) {
    const to = normPhone(a.phone);
    const product = names[a.sku];
    if (!to || !product) continue;
    const text = `Hi ${String(a.name || '').trim() || 'there'},\n\n🔔 *${product}* is back in stock.\nOrder now: ${conf.productBase}${encodeURIComponent(a.sku)}\n\n— ${sign}`;
    out.push({ id: `stock_${String(a.id).replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 200), alertId: a.id,
      doc: { to, text, event: 'back_in_stock', orderId: '', orderNo: '', outletId: '', outletName: String(a.name || '').slice(0, 80),
        status: 'pending', attempts: 0, createdAt: now } });
  }
  return out;
}

/** Outbox doc id: one message per order and event, however often it triggers. */
const outboxId = (orderId, event) => `${String(orderId).replace(/[^A-Za-z0-9_-]/g, '')}_${event}`.slice(0, 200);

/**
 * The outbox document, or null when nothing should be sent.
 * @return {object|null}
 */
function outboxDoc(args) { return outboxPlan(args).doc; }

/**
 * The outbox document and why (shown in ERP → Settings → WhatsApp):
 * reason is 'queued', 'off', 'event_off', 'no_outlet', 'opted_out',
 * 'no_mobile' or 'no_text'.
 * @return {{doc: object|null, reason: string, phone?: string}}
 */
function outboxPlan({ cfg, event, orderId, order, outlet, company, now }) {
  const conf = { ...DEFAULT_CONFIG, ...(cfg || {}), events: { ...DEFAULT_CONFIG.events, ...((cfg || {}).events || {}) } };
  if (!conf.enabled) return { doc: null, reason: 'off' };
  if (!event || !conf.events[event]) return { doc: null, reason: 'event_off' };
  // A website order placed without logging in has no outlet: the updates
  // go to the mobile number the customer gave at checkout.
  if (!outlet) outlet = guestContact(order);
  if (!outlet) return { doc: null, reason: 'no_outlet' };
  if (outlet.whatsappOptOut) return { doc: null, reason: 'opted_out' };
  const to = normPhone(outlet.whatsapp || outlet.phone);
  if (!to) return { doc: null, reason: 'no_mobile', phone: String(outlet.whatsapp || outlet.phone || '') };
  const portalUrl = /^[a-f0-9]{32}$/.test(outlet.portalToken || '') ? conf.portalBase + outlet.portalToken : '';
  const name = String(conf.senderName || '').trim() || company || DEFAULT_CONFIG.senderName;
  const trackUrl = !portalUrl && order.source === 'shop' && /^WEB-[A-Z0-9]+$/.test(order.id || '') ? conf.trackBase + encodeURIComponent(order.id) : '';
  // The order's own view on the customer's page: live tracking, or the delivery photo.
  const oid = /^[A-Za-z0-9_-]{1,128}$/.test(String(orderId || '')) ? encodeURIComponent(String(orderId)) : '';
  const liveUrl = portalUrl && oid && (event === 'outForDelivery' || event === 'onTheWay') ? `${portalUrl}&track=${oid}` : '';
  const podUrl = portalUrl && oid && event === 'delivered' ? `${portalUrl}&pod=${oid}` : '';
  const rateUrl = portalUrl && oid && event === 'delivered' ? `${portalUrl}&rate=${oid}` : '';
  const urgentUrl = portalUrl && oid && event === 'urgentQuote' ? `${portalUrl}&urgent=${oid}` : '';
  const text = buildMessage(event, order, { company: name, customer: outlet.contact || outlet.name, portalUrl, trackUrl, liveUrl, podUrl, rateUrl, urgentUrl, guest: !!outlet.guest });
  if (!text) return { doc: null, reason: 'no_text' };
  return { reason: 'queued', doc: { to, text, event, orderId: String(orderId), orderNo: order.id || '', outletId: order.outletId || '', outletName: outlet.name || '',
    status: 'pending', attempts: 0, createdAt: now || new Date().toISOString() } };
}

// ── New website order alerts to staff ──
// Settings: staffAlerts {enabled, to: [mobile numbers]} in the same
// stsb_config/whatsapp doc, separate from the customer updates switch.
const STAFF_EVENT = 'new_shop_order';
const MAX_STAFF_NUMBERS = 5;

/**
 * The staff numbers to alert, in 60… form, without repeats (at most 5).
 * @param {object} cfg stsb_config/whatsapp
 * @return {string[]}
 */
function staffAlertNumbers(cfg) {
  const sa = (cfg && cfg.staffAlerts) || {};
  if (!sa.enabled) return [];
  const raw = Array.isArray(sa.to) ? sa.to : String(sa.to || '').split(/[\s,;]+/);
  return [...new Set(raw.map(normPhone).filter(Boolean))].slice(0, MAX_STAFF_NUMBERS);
}

/**
 * The alert text for a website order just brought into the ERP.
 * @param {object} o Sales App order made by shop-sync (source 'shop')
 * @return {string}
 */
function buildStaffAlert(o) {
  const c = o.customer || {};
  const guest = !o.outletId;
  const lines = [
    `🛒 New website order *${o.id || ''}*`,
    `Customer: ${[c.name, c.company].filter(Boolean).join(' · ') || 'not given'}${c.phone ? ` (${c.phone})` : ''}`,
    guest ? 'Outlet: none (guest order)' : `Outlet: ${o.outletName || o.outletId}`,
    o.outletRepName ? `Salesman: ${o.outletRepName}` : '',
    `${o.deliveryMethod || 'Delivery'}${o.deliveryDate ? ` · ${o.deliveryDate}` : ''}`,
    `Items: ${(o.items || []).length} · Total: *${money(o.total)}*`,
  ];
  return lines.filter(Boolean).join('\n') + '\n\nOpen the ERP → Orders to handle it.';
}

/**
 * Outbox messages alerting staff to a new website order, one per number.
 * Empty unless the order came from the shop and alerts are on.
 * @return {{id: string, doc: object}[]}
 */
function staffAlertPlan({ cfg, orderId, order, now }) {
  if (!order || order.source !== 'shop' || order.appDeleted) return [];
  const numbers = staffAlertNumbers(cfg);
  if (!numbers.length) return [];
  const text = buildStaffAlert(order);
  return numbers.map((to) => ({
    id: outboxId(orderId, `staff_${to}`),
    doc: { to, text, event: STAFF_EVENT, orderId: String(orderId), orderNo: order.id || '', outletId: order.outletId || '',
      outletName: 'Staff alert', status: 'pending', attempts: 0, createdAt: now || new Date().toISOString() },
  }));
}

module.exports = {
  backInStockDocs, EVENTS, guestContact, DEFAULT_CONFIG, eventFor, normPhone, buildMessage, outboxId, outboxDoc, outboxPlan,
  STAFF_EVENT, staffAlertNumbers, buildStaffAlert, staffAlertPlan };
