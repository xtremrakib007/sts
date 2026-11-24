// Pure helpers for the sender (tested in ../tests/whatsapp.test.js).

// The company's time zone (saas/rebrand.js sets it for each company).
export const TIME_ZONE = 'Asia/Kuala_Lumpur';
const PARTS = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });

/** Hour (0–23) and day (YYYY-MM-DD) in the company's time zone. */
export function myt(date) {
  const p = {};
  PARTS.formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  return { hour: Number(p.hour) % 24, day: `${p.year}-${p.month}-${p.day}` };
}

/** Night-time: hold messages from quietStart until quietEnd (e.g. 21 → 8). */
export function isQuiet(date, start = 21, end = 8) {
  if (start === end) return false;
  const h = myt(date).hour;
  return start > end ? (h >= start || h < end) : (h >= start && h < end);
}

/** Too old to be useful (phone was off for a day): don't send it late. */
export function isStale(createdAt, now, maxAgeHours = 24) {
  const t = Date.parse(createdAt);
  return Number.isFinite(t) && now.getTime() - t > maxAgeHours * 3600 * 1000;
}

/** A random pause between messages, so sending does not look automated. */
export function gapMs(min = 8, max = 20, rand = Math.random) {
  const lo = Math.max(1, min), hi = Math.max(lo, max);
  return Math.round((lo + (hi - lo) * rand()) * 1000);
}

/** WhatsApp chat id for a 60… number. */
export const jidFor = (to) => `${String(to).replace(/\D/g, '')}@s.whatsapp.net`;

/** Wait before reconnecting: 5 s, then longer while it keeps failing (max 2 min). */
export function reconnectDelayMs(failures) {
  // Capped at 30 s: on a phone most drops are short network blips (408/428),
  // and a long wait kept the sender offline longer than it was online.
  const n = Math.max(0, Number(failures) || 0);
  return Math.min(30000, 5000 * Math.pow(2, Math.max(0, n - 1)));
}

/** Messages someone is waiting for right now: sent first, day or night. */
// Replies to a customer who just messaged or sent a cart (WhatsApp orders) are urgent too.
export const isUrgent = (m) => !!m && ['test', 'login_code', 'wa_order', 'wa_welcome'].includes(m.event);

/**
 * Send order among waiting messages: urgent ones, then staff alerts about a
 * new website order (so staff hear of it before customer updates queued
 * ahead of it), then the rest; oldest first within each.
 */
export const sendRank = (m) => (isUrgent(m) ? 0 : m && m.event === 'new_shop_order' ? 1 : 2);

/** A login code is useless after 10 minutes; other messages after maxAgeHours. */
export const maxAgeHoursFor = (m, maxAgeHours = 24) => (m && m.event === 'login_code' ? 10 / 60 : maxAgeHours);

// ── WhatsApp orders (orders.js) ──

/** The customer's phone digits for an incoming message, or '' (Baileys 7 may give only a privacy id, @lid). */
export function senderDigits(key) {
  const k = key || {};
  for (const j of [k.remoteJidAlt, k.senderPn, k.remoteJid, k.participantAlt]) {
    if (typeof j === 'string' && /@s\.whatsapp\.net$/.test(j)) return j.split('@')[0].split(':')[0];
  }
  return '';
}

/** What an incoming message is for the shop: 'order' (a cart), 'text' (anything else from a person) or null (ignore). */
export function incomingKind(msg) {
  const k = (msg && msg.key) || {};
  const jid = String(k.remoteJid || '');
  if (k.fromMe || !jid || /@(g\.us|broadcast|newsletter)$/.test(jid) || jid === 'status@broadcast') return null;
  const m = msg.message || {};
  if (m.orderMessage && m.orderMessage.orderId) return 'order';
  if (m.protocolMessage || m.reactionMessage || m.senderKeyDistributionMessage) return null;
  return Object.keys(m).length ? 'text' : null;
}

/** WhatsApp Business catalogue prices are whole units × factor (1000: RM 12.50 → 12500). */
export const catalogPrice = (price, factor = 1000) => Math.round(Number(price || 0) * factor);

/**
 * What to do with one waCatalog item in the WhatsApp Business app catalogue:
 * 'create', 'update', 'hide', 'delete' or 'skip' (with why).
 */
export function catalogAction(item) {
  if (!item) return { action: 'skip', why: 'missing' };
  if (item.removed) return item.webProductId ? { action: 'delete' } : { action: 'skip', why: 'removed' };
  if (!item.webProductId) {
    if (!item.available) return { action: 'skip', why: 'not for sale' };
    if (!item.imageUrl) return { action: 'skip', why: 'needs a photo (WhatsApp requires one)' };
    return { action: 'create' };
  }
  return item.available ? { action: 'update' } : { action: 'hide' };
}

/** The product as Baileys productCreate / productUpdate takes it. */
export function catalogProduct(item, factor = 1000) {
  return {
    name: String(item.name || '').slice(0, 150), retailerId: item.retailerId, description: String(item.description || '').slice(0, 900),
    price: catalogPrice(item.price, factor), currency: item.currency || 'MYR', isHidden: !item.available,
    ...(item.imageUrl ? { images: [{ url: item.imageUrl }] } : {}),
  };
}

/** The photo / file in an incoming message: { type, mime, ext, fileName, size } or null. */
export function mediaOf(m) {
  const kinds = [['imageMessage', 'image'], ['documentMessage', 'document'], ['videoMessage', 'video'], ['audioMessage', 'audio'], ['stickerMessage', 'sticker']];
  for (const [key, type] of kinds) {
    const x = m && m[key];
    if (!x) continue;
    const mime = String(x.mimetype || (type === 'image' ? 'image/jpeg' : 'application/octet-stream')).split(';')[0];
    const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf', 'video/mp4': 'mp4', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3' })[mime]
      || (String(x.fileName || '').split('.').pop() || 'bin').replace(/[^A-Za-z0-9]/g, '').slice(0, 5) || 'bin';
    return { type, mime, ext, fileName: String(x.fileName || '').slice(0, 120), size: Number(x.fileLength || 0) };
  }
  return null;
}
