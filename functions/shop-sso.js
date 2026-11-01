// ═══════════════════════════════════════════════════════════════
// Catalogue auto-login: STSB Sales App → shop (stfreshmart.my).
//
// The Sales App and the shop are separate Firebase projects, so a Sales
// App login is not valid on the shop. When a sales rep, sub-admin or admin
// opens the Catalogue, the app asks /api/shop-sso for a one-time ticket.
// This project writes it to the shop's Firestore (ssoTickets/{ticket},
// unreadable by any browser) with a 2-minute life; the shop page swaps it
// for a shop login (redeemSsoTicket in the shop's functions), signing the
// person in as shop staff. No password or key leaves either project.
//
// Pure logic here (tested in tests/shop-sso.test.js); the endpoint is in
// index.js.
// ═══════════════════════════════════════════════════════════════
const crypto = require('crypto');

const SSO_ROLES = ['sales_rep', 'sub_admin', 'admin', 'super_admin'];
const TICKET_TTL_MS = 2 * 60 * 1000;

// Pages allowed to ask for a ticket: the Sales App on the web, its custom
// domains and the Android app (Capacitor serves it from https://localhost).
const ORIGINS = ['https://stfm-sales.web.app', 'https://stfm-sales.firebaseapp.com', 'https://localhost'];
function allowedOrigin(origin) {
  const o = String(origin || '');
  return ORIGINS.includes(o) || /^https:\/\/([a-z0-9-]+\.)*stfreshmart\.my$/i.test(o);
}

/**
 * Whether this Sales App user is logged in to the shop automatically.
 * @param {object|null} u users/{uid} profile
 * @return {boolean}
 */
function canUseShopSso(u) {
  if (!u || !SSO_ROLES.includes(u.role)) return false;
  const st = String(u.status || 'active').toLowerCase();
  return st === 'active' && u.active !== false;
}

/** A random, unguessable ticket id (64 hex characters). */
function newTicket() {
  return crypto.randomBytes(32).toString('hex');
}
const isTicket = (t) => /^[a-f0-9]{64}$/.test(String(t || ''));

/**
 * The ticket document written to the shop.
 * @param {string} uid Sales App uid
 * @param {object} u profile
 * @param {number} now ms
 * @return {object}
 */
function ticketDoc(uid, u, now) {
  return {
    stsbUid: String(uid),
    name: String(u.name || u.email || 'STSB staff').slice(0, 120),
    email: String(u.email || '').slice(0, 200),
    stsbRole: String(u.role || ''),
    expiresAtMs: now + TICKET_TTL_MS,
    createdAtMs: now,
  };
}

module.exports = { SSO_ROLES, TICKET_TTL_MS, allowedOrigin, canUseShopSso, newTicket, isTicket, ticketDoc };
