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
// A message may carry a file (a Firebase Storage download link) and/or a
// product card besides its text. The same checks as js/chat-attach.js
// (tests/chat-attach.test.js keeps them equal).
const CHAT_FILE_MAX = 20 * 1024 * 1024;
const CHAT_FILE_TYPES = /^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm|3gpp)|audio\/(mpeg|mp4|aac|ogg|webm|wav|x-m4a)|application\/(pdf|zip|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))|text\/(plain|csv))$/;
const CHAT_FILE_URL = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[A-Za-z0-9._-]+\/o\/[^\s"'<>]+$/;

/**
 * A message's file, checked (null when there is none or it is not allowed).
 * @param {object} f
 * @return {object|null}
 */
function chatFile(f) {
  if (!f || typeof f !== 'object' || typeof f.url !== 'string' || f.url.length > 2000 || !CHAT_FILE_URL.test(f.url)) return null;
  const type = String(f.type || '').toLowerCase();
  const size = Math.floor(Number(f.size) || 0);
  if (!CHAT_FILE_TYPES.test(type) || !(size > 0 && size <= CHAT_FILE_MAX)) return null;
  const name = (String(f.name || '').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim() || 'file').slice(-120);
  const kind = /^image\//.test(type) ? 'image' : /^video\//.test(type) ? 'video' : /^audio\//.test(type) ? 'audio' : 'doc';
  return { url: f.url, name, type, size, kind };
}

/**
 * A message's product / Promotions card, checked (null when none).
 * @param {object} c
 * @return {object|null}
 */
function chatCard(c) {
  if (!c || typeof c !== 'object') return null;
  if (c.type === 'promotions') return { type: 'promotions' };
  if (c.type !== 'product' || !/^[A-Za-z0-9._-]{1,100}$/.test(String(c.id || ''))) return null;
  const name = str(c.name, 200).trim();
  if (!name) return null;
  const img = typeof c.imageUrl === 'string' && /^https:\/\//.test(c.imageUrl) && c.imageUrl.length <= 2000 ? c.imageUrl : '';
  return { type: 'product', id: String(c.id), name, imageUrl: img };
}

/**
 * The line a chat list shows for a message (its text, or what it carries).
 * @param {object} m
 * @return {string}
 */
function chatSummary(m) {
  const t = str(m && m.text, 1000).trim();
  if (t) return t.slice(0, 140);
  const f = chatFile(m && m.file);
  if (f) return ({ image: '📷 Photo', video: '🎬 Video', audio: '🎵 Voice note' }[f.kind] || `📄 ${f.name}`).slice(0, 140);
  const c = chatCard(m && m.card);
  if (c && c.type === 'product') return `🛒 ${c.name}`.slice(0, 140);
  if (c) return '🏷️ Promotions';
  return '';
}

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
  const file = chatFile(m.file), card = chatCard(m.card);
  return {
    from: m.from === 'staff' ? 'staff' : 'customer',
    text: str(m.text, 1000),
    by: str(m.by, 80),
    at: atIso,
    viaShop: true,
    ...(file ? { file } : {}),
    ...(card ? { card } : {}),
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
  const file = chatFile(m.file), card = chatCard(m.card);
  if (!text && !file && !card) return null;
  return {
    from: 'staff', text, by: str(byName || m.by || 'Staff', 80), viaErp: true,
    ...(file ? { file } : {}),
    ...(card ? { card } : {}),
  };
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
    // Signed up with a customer's referral link (shop functions/referrals.js).
    ...(f('referredByName', 120) ? { referredByName: f('referredByName', 120) } : {}),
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
  chatFile, chatCard, chatSummary, CHAT_FILE_MAX, CHAT_FILE_TYPES, CHAT_FILE_URL,
};
