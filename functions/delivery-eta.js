// ═══════════════ LIVE DELIVERY: where the driver is, and about when ═══════════════
// The customer's page (public/customer.html?t=TOKEN&track=ORDER) asks the
// server (customerPortal ?live=ORDER) every 30 seconds while the order is on
// its way. The server answers only for the outlet's own order, only while it
// is out for delivery, and only with the driver's last position if it is
// fresh (FRESH_MIN minutes). The arrival time is an estimate from the
// straight-line distance (× ROAD for roads) at SPEED_KMH, rounded to 5
// minutes; never a promise.
// Shared by functions/index.js and tests/delivery-tracking.test.js.
'use strict';
const FRESH_MIN = 15;
const ROAD = 1.3;
const SPEED_KMH = 30;
const ON_WAY = ['In Transit'];

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
const validLL = (lat, lng) => lat != null && lng != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);

/** Straight-line distance in km. */
function km(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** About how many minutes from a to b (at least 5, in steps of 5). */
function etaMinutes(a, b) {
  const mins = (km(a, b) * ROAD / SPEED_KMH) * 60;
  return Math.max(5, Math.ceil(mins / 5) * 5);
}

/**
 * What the customer's page shows for one order.
 * @param {{order: object, driver: object|null, outlet: object, now: number}} p
 *   driver: the driver's user record (lastLat, lastLng, lastLocationAt, name)
 * @return {{state: string, driverName?: string, lat?: number, lng?: number, at?: string,
 *   minutes?: number|null, distanceKm?: number|null, dest?: {lat:number,lng:number}|null}}
 *   state: 'delivered' | 'not_on_way' | 'no_location' | 'on_way'
 */
function live({ order, driver, outlet, now }) {
  const o = order || {};
  if (o.status === 'Delivered') return { state: 'delivered', at: String(o.deliveredAt || '') };
  if (!ON_WAY.includes(o.status)) return { state: 'not_on_way', status: String(o.status || '') };
  const name = String(o.deliveryManName || (driver && driver.name) || '');
  const d = driver || {};
  const lat = num(d.lastLat), lng = num(d.lastLng);
  const at = String(d.lastLocationAt || '');
  const age = at ? (now - Date.parse(at)) / 60000 : Infinity;
  if (!validLL(lat, lng) || !(age <= FRESH_MIN)) return { state: 'no_location', driverName: name };
  const oLat = num(outlet && outlet.lat), oLng = num(outlet && outlet.lng);
  const dest = validLL(oLat, oLng) ? { lat: oLat, lng: oLng } : null;
  const here = { lat, lng };
  return { state: 'on_way', driverName: name, lat: Math.round(lat * 1e5) / 1e5, lng: Math.round(lng * 1e5) / 1e5, at,
    minutes: dest ? etaMinutes(here, dest) : null, distanceKm: dest ? Math.round(km(here, dest) * 10) / 10 : null, dest };
}

module.exports = { FRESH_MIN, ROAD, SPEED_KMH, ON_WAY, km, etaMinutes, live };
