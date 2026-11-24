// ═══════════════ SYNC MONITOR — did everything reach the ERP? ═══════════════
// Sales App orders and collections that should be in the ERP but are not,
// after a grace period, and the health of each link (online shop, RsPOS,
// WhatsApp orders, dues reminders). Shared by the ERP portal
// (/vendor/sync-monitor.js) and tests/sync-monitor.test.js.
(function (root) {
  'use strict';
  // Same rule as functions/erp-sync.js isHeldFromErp: waiting for approval, on purpose.
  const held = (o) => !!o.erpHeld || (o.status === 'Pending' && !!o.discount && o.discount.status === 'pending')
    || (!!o.creditHold && o.creditHold.status === 'pending') || (!!o.priceHold && o.priceHold.status === 'pending');
  const ms = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : t ? +new Date(t) || 0 : 0);

  /**
   * @param {{id:string, v:object}[]} appDocs  Sales App records (root copies)
   * @param {Set<string>} erpIds  ids already in the ERP
   * @param {{now:number, graceMin?:number, sinceDays?:number, kind:'order'|'collection'}} o
   */
  function missing(appDocs, erpIds, o) {
    const grace = (o.graceMin ?? 10) * 60000, since = o.now - (o.sinceDays ?? 14) * 864e5;
    return appDocs.filter(({ id, v }) => {
      const at = ms(v.createdAt) || ms(v.date);
      if (!at || at > o.now - grace || at < since) return false;
      if (v._deleted || v.status === 'Cancelled' || v.status === 'Rejected') return false;
      if (o.kind === 'order' && held(v)) return false;
      return !erpIds.has(id);
    }).map(({ id, v }) => ({ id, ref: v.id || id, at: ms(v.createdAt) || ms(v.date), who: v.createdByName || v.repName || '', amount: Number(v.total ?? v.amount) || 0 }));
  }

  /** ok / warn / error for a link's last status ({ at, ok, error }) */
  function health(status, now, staleHours = 6) {
    if (!status || !status.at) return { level: 'off', text: 'Not running yet' };
    const age = now - ms(status.at);
    if (status.ok === false || status.error) return { level: 'error', text: status.error || 'Failed' };
    if (age > staleHours * 3600e3) return { level: 'warn', text: `No run for ${Math.round(age / 3600e3)} h` };
    return { level: 'ok', text: 'Working' };
  }

  const api = { held, missing, health };
  root.SyncMonitor = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
