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
export const isUrgent = (m) => !!m && (m.event === 'test' || m.event === 'login_code');

/**
 * Send order among waiting messages: urgent ones, then staff alerts about a
 * new website order (so staff hear of it before customer updates queued
 * ahead of it), then the rest; oldest first within each.
 */
export const sendRank = (m) => (isUrgent(m) ? 0 : m && m.event === 'new_shop_order' ? 1 : 2);

/** A login code is useless after 10 minutes; other messages after maxAgeHours. */
export const maxAgeHoursFor = (m, maxAgeHours = 24) => (m && m.event === 'login_code' ? 10 / 60 : maxAgeHours);
