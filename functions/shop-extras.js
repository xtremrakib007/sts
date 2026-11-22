// The online shop's extras, fetched by the ERP with its orders (index.js
// _importShopExtras): stock changes asked for in the shop's admin, chats
// from its "Chat with us" button, and businesses that signed up on it.
const sl = require('./stock-ledger');

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const key = (v) => String(v || '').trim().toLowerCase();
const str = (v, max) => String(v == null ? '' : v).slice(0, max);

// ── Stock changes ───────────────────────────────────────────────
const SHOP_STOCK_TYPES = ['receipt', 'adjust_in', 'adjust_out', 'damage', 'count'];

/**
 * The ERP stock item an ERP product uses (by SKU, else name; as the shop sync).
 * @param {object} p ERP product.
 * @param {{bySku: object, byName: object}} invIndex
 * @return {string}
 */
function invIdFor(p, invIndex) {
  if (!p) return '';
  return invIndex.bySku[key(p.sku)] || invIndex.byName[key(p.name)] || '';
}

/**
 * A stock request for the ERP's ledger (stsb_stock_requests) from one the
 * shop's admin made. The ERP's own trigger posts it, or holds it for a second
 * admin's approval above the value threshold, as for the ERP's own requests.
 * @param {object} r shop erpStockRequests doc
 * @param {string} shopReqId
 * @param {string} invId
 * @param {string} nowIso
 * @return {{request: object}|{error: string}}
 */
function erpStockRequest(r, shopReqId, invId, nowIso) {
  if (!SHOP_STOCK_TYPES.includes(r && r.type)) return { error: 'Unknown movement type' };
  if (!invId) return { error: 'No ERP stock item for this product' };
  const request = {
    type: r.type,
    invId,
    reason: str(r.reason, 300) || 'Online shop',
    ref: str(r.reference, 80) || `shop:${shopReqId}`,
    requestedBy: `shop:${str(r.requestedBy, 60)}`,
    requestedByName: `${str(r.requestedByName, 80) || 'Shop admin'} (online shop)`,
    requestedByRole: 'shop',
    source: 'shop',
    shopRequestId: shopReqId,
    status: 'requested',
    createdAt: nowIso,
  };
  if (r.type === 'count') request.countedQty = n(r.countedQty);
  else request.qty = n(r.qty);
  if (r.supplier) request.supplier = str(r.supplier, 120);
  const invalid = sl.validateRequest(request);
  return invalid ? { error: invalid } : { request };
}

/**
 * What the shop shows for its request, from the ERP request's state.
 * @param {object|null} erpReq
 * @return {object|null} patch for the shop doc, or null when nothing changed yet.
 */
function shopRequestPatch(erpReq) {
  if (!erpReq) return null;
  const s = erpReq.status;
  if (s === 'posted') return { status: 'posted', qtyAfter: n(erpReq.qtyAfter), error: '' };
  if (s === 'pending_approval') return { status: 'pending_approval', error: '' };
  if (s === 'failed') return { status: 'failed', error: str(erpReq.error, 200) };
  if (s === 'rejected') return { status: 'rejected', error: str(erpReq.decisionNote || erpReq.error, 200) };
  return null;
}
const SHOP_REQUEST_DONE = ['posted', 'failed', 'rejected'];

// ── Chats ───────────────────────────────────────────────────────
/**
 * The ERP's copy of a shop chat (shopChats/{chatId}).
 * @param {object} c shop chats doc
 * @param {string} nowIso
 * @return {object}
 */
function chatCopy(c, nowIso) {
  return {
    name: str(c.name, 80),
    phone: str(c.phone, 40),
    loggedIn: !!c.uid,
    status: c.status === 'closed' ? 'closed' : 'open',
    lastText: str(c.lastText, 140),
    lastFrom: c.lastFrom === 'staff' ? 'staff' : 'customer',
    staffUnread: c.staffUnread === true,
    syncedAt: nowIso,
  };
}

/**
 * The ERP's copy of a message; viaShop marks it as fetched (so it is never
 * sent back to the shop).
 * @param {object} m
 * @param {string} atIso
 * @return {object}
 */
function messageCopy(m, atIso) {
  return {
    from: m.from === 'staff' ? 'staff' : 'customer',
    text: str(m.text, 1000),
    by: str(m.by, 80),
    at: atIso,
    viaShop: true,
  };
}

/**
 * A reply written in the ERP, as the shop stores it (same message id).
 * @param {object} m ERP message
 * @param {string} byName
 * @return {object|null} null when it is not a reply to send.
 */
function replyForShop(m, byName) {
  if (!m || m.viaShop || m.from !== 'staff') return null;
  const text = str(m.text, 1000).trim();
  if (!text) return null;
  return { from: 'staff', text, by: str(byName || m.by || 'Staff', 80), viaErp: true };
}

// ── Sign-ups ────────────────────────────────────────────────────
/**
 * The ERP's copy of a business sign-up (shopSignups/{uid}), waiting for an
 * admin to approve it (Sales App → Outlets) or turn it down.
 * @param {object} s shop signups doc
 * @param {string} uid
 * @param {string} nowIso
 * @return {object}
 */
function signupCopy(s, uid, nowIso) {
  const f = (k, max) => str(s[k], max);
  return {
    uid,
    company: f('company', 120), regNo: f('regNo', 40), taxNo: f('taxNo', 40),
    businessType: f('businessType', 40), contact: f('contact', 80),
    phone: f('phone', 20), email: f('email', 120),
    address: f('address', 200), city: f('city', 60), state: f('state', 60), postcode: f('postcode', 12),
    note: f('note', 500),
    status: 'pending',
    receivedAt: nowIso,
  };
}

/**
 * The Sales App's Add Outlet form filled from a sign-up.
 * @param {object} s shopSignups doc
 * @return {object}
 */
function outletPrefill(s) {
  const tail = [s.postcode, s.city].filter(Boolean).join(' ');
  return {
    name: String(s.company || '').toUpperCase(),
    contact: s.contact || '',
    phone: s.phone ? '+' + s.phone : '',
    roc: s.regNo || '',
    address: [s.address, tail, s.state].filter(Boolean).join(', '),
    area: s.city || '',
  };
}

// ── Photos ──────────────────────────────────────────────────────
/**
 * A photo added in the shop to an ERP product that has none: the URL to
 * give the ERP product ('' when the ERP keeps its own or there is none).
 * The ERP's photo wins when both have one.
 * @param {object|null} erpProduct
 * @param {object|null} shopProduct
 * @return {string}
 */
function photoFromShop(erpProduct, shopProduct) {
  if (!erpProduct || !shopProduct) return '';
  if (typeof erpProduct.photo === 'string' && erpProduct.photo.trim()) return '';
  const url = typeof shopProduct.imageUrl === 'string' ? shopProduct.imageUrl.trim() : '';
  return /^https:\/\//.test(url) ? url.slice(0, 2000) : '';
}

module.exports = {
  photoFromShop,
  SHOP_STOCK_TYPES, invIdFor, erpStockRequest, shopRequestPatch, SHOP_REQUEST_DONE,
  chatCopy, messageCopy, replyForShop, signupCopy, outletPrefill,
};
