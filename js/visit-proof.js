// ═══════════════ VISIT PROOF ═══════════════
// Was the rep at the outlet? Orders, collections and "no order" visits made
// by tracked staff (js/roles.js TRACKED) save where the phone was:
//   gps: { lat, lng, acc, at, src }   src 'fresh' = new GPS fix,
//                                      'last'  = last known position
//   gps: null + gpsError               GPS off, denied or too slow
//   outletDistM                        metres to the outlet's pin when saved
// Admins see a badge: "At outlet", "350 m away", "No GPS", "No outlet pin".
// Records without a gps key (older ones, admins' own) get no badge.
// Pure parts are tested in tests/visit-proof.test.js.
(function (root) {
  'use strict';

  /** Within this distance (plus up to 100 m of GPS error) = at the outlet. */
  const AT_M = 150;
  /** Within this distance = near (next door, car park); beyond = away. */
  const NEAR_M = 500;
  const MAX_SLACK_M = 100;

  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)) ? Number(v) : null));

  function distanceM(lat1, lng1, lat2, lng2) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  /** The outlet's pin as numbers, or null when it has none. */
  function outletPin(outlet) {
    if (!outlet) return null;
    const lat = num(outlet.lat), lng = num(outlet.lng);
    if (lat === null || lng === null || (lat === 0 && lng === 0)) return null;
    return { lat, lng };
  }

  /** Metres from a gps record to the outlet, or null. */
  function distanceTo(gps, outlet) {
    const pin = outletPin(outlet);
    if (!gps || !pin || num(gps.lat) === null || num(gps.lng) === null) return null;
    return Math.round(distanceM(num(gps.lat), num(gps.lng), pin.lat, pin.lng));
  }

  /**
   * Verdict for a saved record (order / collection / visit).
   * Returns null when the record carries no proof (older records, admins).
   * status: 'at' | 'near' | 'away' | 'no_gps' | 'no_pin'
   */
  function verdict(rec, outlet) {
    if (!rec || !Object.prototype.hasOwnProperty.call(rec, 'gps')) return null;
    const gps = rec.gps;
    if (!gps || num(gps.lat) === null || num(gps.lng) === null) return { status: 'no_gps', distM: null, gps: null, error: rec.gpsError || '' };
    // The outlet's current pin first (it may have been fixed since), else the saved distance.
    let d = distanceTo(gps, outlet);
    if (d === null) d = num(rec.outletDistM);
    if (d === null) return { status: 'no_pin', distM: null, gps };
    const slack = Math.min(num(gps.acc) || 0, MAX_SLACK_M);
    const status = d <= AT_M + slack ? 'at' : d <= NEAR_M + slack ? 'near' : 'away';
    return { status, distM: d, gps, stale: gps.src === 'last' };
  }

  function fmtDist(m) {
    if (m === null || m === undefined) return '';
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
  }

  function label(v) {
    if (!v) return '';
    switch (v.status) {
      case 'at': return 'At outlet';
      case 'near': return `${fmtDist(v.distM)} away`;
      case 'away': return `${fmtDist(v.distM)} away`;
      case 'no_gps': return 'No GPS';
      case 'no_pin': return 'No outlet pin';
      default: return '';
    }
  }

  const ICON = { at: '📍', near: '📍', away: '⚠️', no_gps: '🚫', no_pin: '❔' };
  const CLS = { at: 'bdg-grn', near: 'bdg-ylw', away: 'bdg-red', no_gps: 'bdg-red', no_pin: 'bdg-gry' };
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /** Explanation for the badge's tooltip. */
  function title(v) {
    if (!v) return '';
    const acc = v.gps && num(v.gps.acc) ? ` (GPS accurate to ±${Math.round(v.gps.acc)} m)` : '';
    const when = v.stale ? ' · last known position, not a new GPS fix' : '';
    switch (v.status) {
      case 'at': return `Phone was ${fmtDist(v.distM)} from the outlet${acc}${when}`;
      case 'near': return `Phone was ${fmtDist(v.distM)} from the outlet — close, but not at the shop${acc}${when}`;
      case 'away': return `Phone was ${fmtDist(v.distM)} from the outlet — not at the shop${acc}${when}`;
      case 'no_gps': return 'No location: GPS was off, not allowed or too slow' + (v.error ? ` (${v.error})` : '');
      case 'no_pin': return 'The outlet has no map pin, so the distance is unknown. Set its location in Outlets.';
      default: return '';
    }
  }

  /** Small badge; links to the phone's position on Google Maps when known. */
  function badgeHtml(v, opts = {}) {
    if (!v) return '';
    const txt = `${ICON[v.status] || ''} ${label(v)}${v.stale ? ' ~' : ''}`;
    const style = `font-size:${opts.size || 10}px;margin-left:4px;white-space:nowrap;text-decoration:none`;
    const span = `<span class="bdg ${CLS[v.status] || 'bdg-gry'}" style="${style}" title="${esc(title(v))}">${esc(txt)}</span>`;
    if (v.gps && opts.link !== false) {
      return `<a href="https://maps.google.com/?q=${num(v.gps.lat)},${num(v.gps.lng)}" target="_blank" rel="noopener" onclick="event.stopPropagation()" style="text-decoration:none">${span}</a>`;
    }
    return span;
  }

  /** Counts of verdicts for a list of records: { at, near, away, no_gps, no_pin, checked }. */
  function summary(records, outletOf) {
    const s = { at: 0, near: 0, away: 0, no_gps: 0, no_pin: 0, checked: 0 };
    for (const r of records || []) {
      const v = verdict(r, outletOf ? outletOf(r.outletId) : null);
      if (!v) continue;
      s[v.status]++; s.checked++;
    }
    return s;
  }

  /** Fields to save on a new record, from a position (or the failure). */
  function fields(pos, outlet, error) {
    if (!pos || num(pos.lat) === null || num(pos.lng) === null) {
      return { gps: null, gpsError: String(error || 'unavailable').slice(0, 120), outletDistM: null };
    }
    const gps = { lat: num(pos.lat), lng: num(pos.lng), acc: num(pos.acc) === null ? null : Math.round(num(pos.acc)), at: pos.at || new Date().toISOString(), src: pos.src || 'fresh' };
    return { gps, outletDistM: distanceTo(gps, outlet) };
  }

  // ── In the app: take the phone's position (browser only) ───────────────
  // A fix from the last 60 s is reused, so opening a form starts the GPS and
  // saving is quick. Waits at most 7 s, then falls back to the last known
  // position, then to "no GPS". Never throws.
  const REUSE_MS = 60 * 1000, WAIT_MS = 7000;
  let _last = null, _pending = null;

  function _fix() {
    if (_pending) return _pending;
    _pending = (async () => {
      try {
        const get = typeof root._getPositionNative === 'function' ? root._getPositionNative
          : (typeof _getPositionNative === 'function' ? _getPositionNative : null); // eslint-disable-line no-undef
        if (!get) throw new Error('no GPS');
        const p = await Promise.race([get(), new Promise((_, rej) => setTimeout(() => rej(new Error('GPS timeout')), WAIT_MS))]);
        const c = p && p.coords;
        if (!c || typeof c.latitude !== 'number') throw new Error('no position');
        _last = { lat: c.latitude, lng: c.longitude, acc: c.accuracy, at: new Date().toISOString(), src: 'fresh', t: Date.now() };
        try { _userLat = c.latitude; _userLng = c.longitude; } catch (e) { /* not in the app */ } // eslint-disable-line no-undef
        return _last;
      } finally { _pending = null; }
    })();
    return _pending;
  }

  /** Start a GPS fix now (when a form opens); the result is reused on save. */
  function warmUp() {
    try { if (!CU || !root.StaffRoles || !root.StaffRoles.TRACKED.includes(CU.role)) return; } catch (e) { return; } // eslint-disable-line no-undef
    if (!_last || Date.now() - _last.t > REUSE_MS) _fix().catch(() => {});
  }

  /** Proof fields for a record at this outlet: { gps, outletDistM } or { gps:null, gpsError }. */
  async function capture(outlet) {
    if (_last && Date.now() - _last.t <= REUSE_MS) return fields(_last, outlet);
    try { return fields(await _fix(), outlet); }
    catch (e) {
      let lat = null, lng = null;
      try { lat = _userLat; lng = _userLng; } catch (x) { /* not in the app */ } // eslint-disable-line no-undef
      if (typeof lat === 'number' && lat && typeof lng === 'number') {
        return fields({ lat, lng, acc: null, src: 'last' }, outlet);
      }
      return fields(null, outlet, (e && e.message) || 'unavailable');
    }
  }

  /** The app's outlet record by id (for showing a verdict). */
  function outletOf(id) {
    try { return (allOutlets || []).find((o) => o.id === id) || null; } catch (e) { return null; } // eslint-disable-line no-undef
  }

  /**
   * Proof fields for a new record at this outlet, made by the signed-in
   * person: {} for admins and the owner (not tracked), else capture().
   */
  async function proofFor(outletId) {
    try {
      if (!CU || !root.StaffRoles || !root.StaffRoles.TRACKED.includes(CU.role)) return {}; // eslint-disable-line no-undef
      // While checked in at this outlet, the record also links to that visit (js/outlet-visits.js).
      const link = root.OutletVisits && root.OutletVisits.linkFor ? root.OutletVisits.linkFor(outletId) : {};
      return { ...(await capture(outletOf(outletId))), ...link };
    } catch (e) { return {}; }
  }

  /** Badge for a saved record, at its outlet's pin. */
  function badgeFor(rec, opts) { return badgeHtml(verdict(rec, outletOf(rec && rec.outletId)), opts); }

  const api = { AT_M, NEAR_M, distanceM, outletPin, distanceTo, verdict, fmtDist, label, title, badgeHtml, summary, fields, warmUp, capture, outletOf, proofFor, badgeFor };
  root.VisitProof = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
