// ═══════════════ COLD CHAIN: TEMPERATURE CHECK AT LOADING (pure rules) ═══════════════
// Before a driver (or a rep with a van) leaves with frozen or fresh goods,
// they record the freezer and chiller temperatures with a photo of the
// thermometer (coldChecks/{id}). Too warm is flagged: the server tells the
// admins and the ERP shows it on the Cold chain page and on the top sheet.
//
// Limits: frozen goods at -15 °C or colder (target -18 °C), chilled goods
// between 0 and 5 °C. The ERP can change them in config/coldChain.
//
// One file for the Sales App (js/), the ERP (/vendor/) and the server
// (functions/cold-chain.js). Tested in tests/cold-chain.test.js.
(function (root) {
  'use strict';

  const DEFAULTS = { frozenMax: -15, chilledMin: 0, chilledMax: 5 };
  const MAX_PHOTO = 300000;
  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));

  function limits(cfg) {
    const c = cfg || {};
    const pick = (k) => (num(c[k]) == null ? DEFAULTS[k] : num(c[k]));
    return { frozenMax: pick('frozenMax'), chilledMin: pick('chilledMin'), chilledMax: pick('chilledMax') };
  }

  /** What has to be checked for these orders: frozen and/or fresh goods on board. */
  function needs(orders, storeOf) {
    const out = { frozen: false, fresh: false };
    (orders || []).forEach((o) => (o.items || []).forEach((it) => {
      const t = storeOf(it);
      if (t === 'frozen') out.frozen = true;
      if (t === 'fresh') out.fresh = true;
    }));
    return out;
  }

  /** ok / warm / cold for one reading. */
  function verdict(rec, cfg) {
    const L = limits(cfg);
    const problems = [];
    const f = num(rec && rec.frozenTemp), c = num(rec && rec.chilledTemp);
    if (f != null && f > L.frozenMax) problems.push(`Freezer ${f} °C is warmer than ${L.frozenMax} °C`);
    if (c != null && c > L.chilledMax) problems.push(`Chiller ${c} °C is warmer than ${L.chilledMax} °C`);
    if (c != null && c < L.chilledMin) problems.push(`Chiller ${c} °C is below ${L.chilledMin} °C (fresh goods may freeze)`);
    return { ok: !problems.length, problems };
  }

  /** Checks a reading before it is saved. need: from needs(). */
  function validate(rec, need, photoLen) {
    const n = need || { frozen: true, fresh: false };
    const f = num(rec.frozenTemp), c = num(rec.chilledTemp);
    if (!n.frozen && !n.fresh && f == null && c == null) return { error: 'Enter at least one temperature' };
    if (n.frozen && f == null) return { error: 'Enter the freezer temperature' };
    if (n.fresh && c == null) return { error: 'Enter the chiller temperature' };
    for (const [v, name] of [[f, 'Freezer'], [c, 'Chiller']]) {
      if (v != null && (v < -40 || v > 30)) return { error: `${name}: a temperature between -40 and 30 °C` };
    }
    if (!(photoLen > 0)) return { error: 'Take a photo of the thermometer' };
    if (photoLen > MAX_PHOTO) return { error: 'Photo too large' };
    return { rec: { frozenTemp: f, chilledTemp: c, note: String(rec.note || '').trim().slice(0, 300), vehicleNo: String(rec.vehicleNo || '').trim().slice(0, 20) } };
  }

  /**
   * The latest check of each driver's lorry on a day (for the top sheet):
   * the driver it was recorded for (forDriver, by the store team), else
   * whoever recorded it.
   */
  function latestBy(checks, date) {
    const out = {};
    (checks || []).filter((c) => c.date === date).forEach((c) => {
      const k = c.forDriver || c.by;
      if (!out[k] || String(c.at) > String(out[k].at)) out[k] = c;
    });
    return out;
  }

  /** A short label: "❄️ -19 °C · 🥬 3 °C". */
  function label(c) {
    if (!c) return '';
    return [c.frozenTemp != null ? `❄️ ${c.frozenTemp} °C` : '', c.chilledTemp != null ? `🥬 ${c.chilledTemp} °C` : ''].filter(Boolean).join(' · ');
  }

  /** Local time "07:42" of an ISO time (the device's time zone). */
  function hhmm(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  const api = { DEFAULTS, MAX_PHOTO, limits, needs, verdict, validate, latestBy, label, hhmm };
  root.ColdChain = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
