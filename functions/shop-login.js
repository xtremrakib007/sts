// ═══════════════════════════════════════════════════════════════
// Shop customer login codes by WhatsApp.
//
// Shop customer accounts (one per Sales App outlet with a mobile number;
// login = the number) no longer start on a shared password. To log in the
// first time, or after forgetting the password, the customer asks for a
// code on the shop's login page: this project checks the number has a shop
// customer account, keeps only a salted hash of a 6-digit code in the shop's
// Firestore (loginCodes/{digits}, unreadable by browsers) and queues the
// code on WhatsApp (waOutbox, event 'login_code'). The shop's own
// verifyLoginCode function checks it, sets the new password and logs the
// customer in. Pure helpers here; tests/shop-login.test.js.
// ═══════════════════════════════════════════════════════════════
const crypto = require('crypto');

const CODE_TTL_MS = 10 * 60 * 1000;     // a code works for 10 minutes
const RESEND_GAP_MS = 60 * 1000;        // at most one code a minute per number
const MAX_CODES_PER_DAY = 5;            // per number
const MAX_ATTEMPTS = 5;                 // wrong tries before the code stops working

/** 6 digits, from a cryptographic source. */
function newCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}
const newSalt = () => crypto.randomBytes(16).toString('hex');
/** The stored form of a code. The shop's verifyLoginCode computes the same. */
function hashCode(salt, digits, code) {
  return crypto.createHash('sha256').update(`${salt}:${digits}:${code}`).digest('hex');
}

/**
 * May another code be sent to this number now?
 * @param {object|null} cur loginCodes/{digits} as stored
 * @param {number} now ms
 * @return {{ok: boolean, reason?: string, sent: number[]}} sent = send times kept (last 24 h)
 */
function canSend(cur, now) {
  const sent = (cur && Array.isArray(cur.sentAtMs) ? cur.sentAtMs : []).filter((t) => now - t < 24 * 3600e3);
  if (sent.length && now - Math.max(...sent) < RESEND_GAP_MS) return { ok: false, reason: 'wait', sent };
  if (sent.length >= MAX_CODES_PER_DAY) return { ok: false, reason: 'daily_limit', sent };
  return { ok: true, sent };
}

/** loginCodes/{digits} for a freshly sent code. */
function codeDoc({ digits, code, salt, now, sent }) {
  return { digits, salt, hash: hashCode(salt, digits, code), expiresAtMs: now + CODE_TTL_MS,
    attempts: 0, sentAtMs: [...sent, now], createdAt: new Date(now).toISOString() };
}

/** The WhatsApp message. */
function messageText(code) {
  return `Your ST Fresh Mart login code is ${code}.\n\nIt works for 10 minutes. Do not share it with anyone — our staff will never ask you for it.`;
}

/** waOutbox document (the WhatsApp sender sends these first, day or night). */
function outboxDoc(digits, code, nowIso) {
  return { to: digits, text: messageText(code), event: 'login_code', orderId: '', orderNo: '', outletId: '', outletName: 'Shop login',
    status: 'pending', attempts: 0, createdAt: nowIso };
}

/** A strong-enough random password for a new account nobody knows. */
const randomPassword = () => crypto.randomBytes(24).toString('base64url');

module.exports = { CODE_TTL_MS, RESEND_GAP_MS, MAX_CODES_PER_DAY, MAX_ATTEMPTS, newCode, newSalt, hashCode, canSend, codeDoc, messageText, outboxDoc, randomPassword };
