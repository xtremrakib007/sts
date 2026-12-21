// ═══════════════ STOP SUPPLY: an outlet's account on hold ═══════════════
// Finance (Finance, Head of Accounts), the Director or an ERP admin stops
// supply to an outlet with a reason; only they release it, again with a
// reason. Optionally the server stops it by itself once its oldest bill is
// `afterDays` past the credit term (stsb_config/supplyStop { auto,
// afterDays, graceDays }); a release by a person is respected for
// `graceDays` before the server would stop it again.
//
//   stsb_supply_stops/{outletId}  { outletId, outletName, status: 'stopped'|'released',
//       reason, auto, stoppedBy, stoppedByName, stoppedAt,
//       releaseReason, releasedBy, releasedByName, releasedAt }
//   stsb_supply_stop_log/{id}     one line per stop and release (who, when, why)
//
// The server copies the state onto the outlet (outlets/{id} supplyStopped,
// supplyStopReason) for the Sales App: a rep cannot place an order for a
// stopped outlet, and every new order for it (app, WhatsApp, website) waits
// for approval with the reason (creditHold reason 'stopped').
// Shared by functions/index.js and tests/supply-stop.test.js.
(function (root) {
  'use strict';
  const DEFAULTS = { auto: false, afterDays: 60, graceDays: 7 };
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const days = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);

  function config(cfg) {
    const c = { ...DEFAULTS, ...(cfg || {}) };
    return { auto: c.auto === true, afterDays: Math.max(1, Math.floor(n(c.afterDays) || DEFAULTS.afterDays)), graceDays: Math.max(0, Math.floor(n(c.graceDays))) };
  }

  const isStopped = (rec) => !!(rec && rec.status === 'stopped');

  /** The hold a new order gets while its outlet is stopped. */
  function orderHold(rec, orderTotal) {
    if (!isStopped(rec)) return null;
    return { status: 'pending', reason: 'stopped', stopReason: String(rec.reason || '').slice(0, 300),
      stoppedAt: rec.stoppedAt || '', stoppedByName: rec.stoppedByName || '', auto: !!rec.auto,
      orderTotal: n(orderTotal), limit: 0, outstanding: 0, exceededBy: 0 };
  }

  /** What the outlet document carries for the Sales App. */
  function outletPatch(rec) {
    return isStopped(rec)
      ? { supplyStopped: true, supplyStopReason: String(rec.reason || '').slice(0, 300), supplyStoppedAt: rec.stoppedAt || '' }
      : { supplyStopped: false, supplyStopReason: '', supplyStoppedAt: '' };
  }

  /**
   * Outlets the server stops today (with auto on): oldest bill at least
   * afterDays past the term, not stopped already, not released by a person
   * in the last graceDays.
   * @param {{outlet: object, od: object|null}[]} rows od: OA.overdue() of the outlet
   * @param {Object<string, object>} stops outletId → stop record
   */
  function autoPlan(rows, stops, cfg, today) {
    const c = config(cfg);
    if (!c.auto) return [];
    const out = [];
    for (const { outlet, od } of rows || []) {
      if (!outlet || !outlet.id || !od || n(od.overdueDays) < c.afterDays) continue;
      const rec = (stops || {})[outlet.id];
      if (isStopped(rec)) continue;
      if (rec && rec.status === 'released' && rec.releasedAt && days(String(rec.releasedAt).slice(0, 10), today) < c.graceDays) continue;
      out.push({ outletId: outlet.id, outletName: String(outlet.name || '').slice(0, 80),
        reason: `Bills ${od.overdueDays} days past the credit term (${Math.round(n(od.overdueAmount) * 100) / 100} overdue)`, overdueDays: od.overdueDays, overdueAmount: n(od.overdueAmount) });
    }
    return out.sort((a, b) => b.overdueDays - a.overdueDays);
  }

  const api = { DEFAULTS, config, isStopped, orderHold, outletPatch, autoPlan };
  root.SupplyStop = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
