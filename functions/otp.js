// ═══════════════════════════════════════════════════════════════
// Admin sign-in codes (OTP) from an authenticator app.
//
// TOTP (RFC 6238): HMAC-SHA1, 6 digits, 30-second steps — what Google
// Authenticator, Microsoft Authenticator and others show. A code is
// accepted one step early or late (phone clocks drift), and never twice
// (lastStep). Recovery codes are for a lost phone: each works once and is
// kept only as a salted hash.
//
// The session is marked verified with the custom claim otpAt = the token's
// auth_time (functions/index.js adminOtp); firestore.rules only gives admin
// powers when they match, so every new sign-in needs a new code.
// Pure helpers — tests/otp.test.js.
// ═══════════════════════════════════════════════════════════════
const crypto = require('crypto');

const STEP_S = 30;
const DIGITS = 6;
const WINDOW = 1; // steps either side
const MAX_FAILS = 5;
const LOCK_MS = 15 * 60 * 1000;
const RECOVERY_CODES = 8;
const OTP_ROLES = ['admin', 'super_admin'];

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const s = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error('Bad secret');
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** A new random secret (160 bits, base32). */
const newSecret = () => base32Encode(crypto.randomBytes(20));

/** The code for one 30-second step (HOTP, RFC 4226). */
function codeAt(secret, step, digits = DIGITS) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(step / 0x100000000), 0);
  msg.writeUInt32BE(step % 0x100000000, 4);
  const h = crypto.createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 127) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

const stepOf = (ms) => Math.floor(ms / 1000 / STEP_S);

/**
 * Checks a typed code.
 * @param {string} secret base32
 * @param {string} code what the person typed
 * @param {number} nowMs
 * @param {number} [lastStep] the step of the last code used (no replays)
 * @return {number} the step it matched, or -1
 */
function verify(secret, code, nowMs, lastStep = -1) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return -1;
  const now = stepOf(nowMs);
  for (let d = -WINDOW; d <= WINDOW; d++) {
    const s = now + d;
    if (s <= lastStep) continue;
    const want = codeAt(secret, s);
    if (crypto.timingSafeEqual(Buffer.from(want), Buffer.from(c))) return s;
  }
  return -1;
}

/** The link an authenticator app reads from the QR code. */
function otpauthUri(secret, account, issuer = 'STSB') {
  const iss = String(issuer || 'STSB').replace(/[:]/g, ' ').trim() || 'STSB';
  const acc = String(account || 'admin').replace(/[:]/g, ' ').trim() || 'admin';
  return `otpauth://totp/${encodeURIComponent(iss)}:${encodeURIComponent(acc)}?secret=${secret}` +
    `&issuer=${encodeURIComponent(iss)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_S}`;
}

// ── Recovery codes ──
const normRecovery = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashRecovery = (code, salt) => crypto.createHash('sha256').update(salt + ':' + normRecovery(code)).digest('hex');
/** New recovery codes: {codes (shown once), salt, hashes (stored)}. */
function newRecoveryCodes(n = RECOVERY_CODES) {
  const salt = crypto.randomBytes(16).toString('hex');
  const codes = [];
  while (codes.length < n) {
    const raw = base32Encode(crypto.randomBytes(5)).slice(0, 8); // 40 bits
    codes.push(raw.slice(0, 4) + '-' + raw.slice(4));
  }
  return {codes, salt, hashes: codes.map((c) => hashRecovery(c, salt))};
}
/** Index of the matching recovery code, or -1. */
function matchRecovery(code, salt, hashes) {
  if (normRecovery(code).length !== 8) return -1;
  const h = hashRecovery(code, salt);
  return (hashes || []).indexOf(h);
}

// ── Wrong codes ──
/** Locked out until (ms), or 0. */
const lockedUntil = (rec, nowMs) => (rec && rec.lockedUntil > nowMs ? rec.lockedUntil : 0);
/** The record after a wrong code: 5 in a row lock it for 15 minutes. */
function afterFail(rec, nowMs) {
  const fails = (rec && rec.lockedUntil > 0 && rec.lockedUntil <= nowMs ? 0 : (rec && rec.fails) || 0) + 1;
  return fails >= MAX_FAILS ? {fails: 0, lockedUntil: nowMs + LOCK_MS} : {fails, lockedUntil: 0};
}

/** Roles that must enter a code. */
const needsOtp = (role) => OTP_ROLES.includes(String(role || ''));

/** The session's token was verified with a code (claims of a decoded ID token). */
const sessionVerified = (token) => !!token && token.otpAt != null && token.otpAt === token.auth_time;

module.exports = {STEP_S, DIGITS, MAX_FAILS, LOCK_MS, OTP_ROLES, base32Encode, base32Decode, newSecret, codeAt,
  stepOf, verify, otpauthUri, newRecoveryCodes, matchRecovery, lockedUntil, afterFail, needsOtp, sessionVerified};
