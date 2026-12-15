// ═══════════════ FREEZERS AT OUTLETS (pure rules) ═══════════════
// Company freezers lent to shops. The ERP (🧊 Freezers) registers each one
// (serial no., model, size) and says where it is: at an outlet, in the
// store, away for repair, lost or retired. At a visit the rep checks it
// (🧊 on the visit bar): still there, working, the temperature, only our
// stock inside, clean, and a photo. A problem tells the admins (functions
// freezerCheckCreated) and the freezer shows "needs action" in the ERP
// until it is fixed. The ERP also shows sales per outlet against its
// freezer, to see which freezers pay for themselves.
//
// One file for the app (js/), the server (functions/freezers.js is an exact
// copy) and the ERP (vendor copy). Tested in tests/freezers.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => String(v == null ? '' : v).trim();

  const STATUS = {
    at_outlet: { label: 'At outlet', icon: '🏪' },
    in_store: { label: 'In store', icon: '🏭' },
    repair: { label: 'Away for repair', icon: '🔧' },
    lost: { label: 'Lost / missing', icon: '❓' },
    retired: { label: 'Retired', icon: '🗑️' },
  };
  const CONDITION = {
    good: { label: 'Good', icon: '✅' },
    needs_repair: { label: 'Needs repair', icon: '🔧' },
    broken: { label: 'Not working', icon: '⛔' },
  };
  // What the rep looks at; every answer is yes / no.
  const CHECKS = {
    present: 'Freezer is at the outlet',
    working: 'Working (cold, light on)',
    ourStockOnly: 'Only our stock inside',
    clean: 'Clean, door seals OK',
  };
  const WARN_TEMP = -12;     // warmer than this is a problem (°C)
  const CHECK_EVERY_DAYS = 30;
  const MAX_PHOTO = 400000;

  /** Register / edit a freezer. @return {{error}|{rec}} */
  function validateFreezer(f) {
    if (!f) return { error: 'Nothing to save' };
    const serialNo = str(f.serialNo).toUpperCase();
    if (!serialNo) return { error: 'Enter the serial number' };
    if (serialNo.length > 40) return { error: 'The serial number is too long' };
    const status = STATUS[f.status] ? f.status : 'in_store';
    const outletId = status === 'at_outlet' ? str(f.outletId) : '';
    if (status === 'at_outlet' && !outletId) return { error: 'Choose the outlet the freezer is at' };
    const capacityL = num(f.capacityL);
    if (capacityL < 0 || capacityL > 5000) return { error: 'Check the size (litres)' };
    const value = num(f.value);
    if (value < 0) return { error: 'Check the value' };
    return { rec: {
      serialNo, assetTag: str(f.assetTag).slice(0, 40), model: str(f.model).slice(0, 80), capacityL, value,
      status, outletId, outletName: outletId ? str(f.outletName).slice(0, 120) : '',
      condition: CONDITION[f.condition] ? f.condition : 'good', note: str(f.note).slice(0, 300),
    } };
  }

  /** What is wrong with a check, in words. Empty = all fine. */
  function problems(c) {
    if (!c) return [];
    const p = [];
    if (c.present === false) return ['Freezer not at the outlet'];
    if (c.working === false) p.push('Not working');
    if (c.temp !== '' && c.temp != null && Number.isFinite(Number(c.temp)) && Number(c.temp) > WARN_TEMP) p.push(`Too warm (${Number(c.temp)}°C)`);
    if (c.ourStockOnly === false) p.push('Other brands inside');
    if (c.clean === false) p.push('Dirty / door seal');
    return p;
  }

  /** The condition the freezer should get from a check. */
  function conditionFrom(c) {
    if (!c || c.present === false) return null; // can't tell; the freezer is marked missing instead
    if (c.working === false) return 'broken';
    if (problems(c).some((x) => /Too warm|Dirty/.test(x))) return 'needs_repair';
    return 'good';
  }

  /** Check from the visit before saving. @return {{error}|{rec}} */
  function validateCheck(c) {
    if (!c || !c.freezerId) return { error: 'Choose the freezer' };
    if (!c.outletId) return { error: 'Choose the outlet' };
    const yes = (k) => (c[k] === true ? true : c[k] === false ? false : null);
    const rec = { freezerId: c.freezerId, outletId: c.outletId, present: yes('present') };
    if (rec.present == null) return { error: 'Is the freezer at the outlet?' };
    if (rec.present) {
      for (const k of ['working', 'ourStockOnly', 'clean']) {
        rec[k] = yes(k);
        if (rec[k] == null) return { error: `Answer: ${CHECKS[k]}` };
      }
      const t = c.temp === '' || c.temp == null ? null : Number(c.temp);
      if (t != null && !(Number.isFinite(t) && t >= -40 && t <= 30)) return { error: 'Check the temperature (°C)' };
      rec.temp = t;
      if (!c.photo) return { error: 'Take a photo of the open freezer' };
    } else {
      Object.assign(rec, { working: null, ourStockOnly: null, clean: null, temp: null });
    }
    const note = str(c.note);
    if (note.length > 300) return { error: 'The note is too long' };
    if (!rec.present && !note) return { error: 'What did the outlet say about the freezer?' };
    if (String(c.photo || '').length > MAX_PHOTO) return { error: 'Photo too large, try again' };
    rec.note = note;
    rec.photo = c.photo || '';
    rec.problems = problems(rec);
    return { rec };
  }

  const dayDiff = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);

  /** Is the freezer's check due? today 'YYYY-MM-DD'. */
  function checkDue(f, today, every) {
    if (!f || f.status !== 'at_outlet') return false;
    const last = f.lastCheck && f.lastCheck.date;
    if (!last) return true;
    return dayDiff(last, today) >= (every || CHECK_EVERY_DAYS);
  }

  /** Needs someone in the office: broken, needs repair, missing, or a problem at the last check. */
  function needsAction(f) {
    if (!f || f.status === 'retired') return false;
    if (f.status === 'lost') return true;
    if (f.condition === 'broken' || f.condition === 'needs_repair') return f.status !== 'repair';
    return !!(f.lastCheck && f.lastCheck.problems && f.lastCheck.problems.length);
  }

  /**
   * ERP numbers. sales: { outletId: amount } for the period.
   * Per freezer at an outlet: the outlet's sales and sales per litre.
   */
  function summary(freezers, sales, today) {
    const L = freezers || [];
    const S = sales || {};
    const byStatus = {};
    for (const f of L) byStatus[f.status] = (byStatus[f.status] || 0) + 1;
    // An outlet with two freezers shares its sales between them.
    const perOutlet = {};
    for (const f of L) if (f.status === 'at_outlet' && f.outletId) perOutlet[f.outletId] = (perOutlet[f.outletId] || 0) + 1;
    const rows = L.map((f) => {
      const atOutlet = f.status === 'at_outlet' && f.outletId;
      const sold = atOutlet ? Math.round((num(S[f.outletId]) / perOutlet[f.outletId]) * 100) / 100 : null;
      return { ...f, sales: sold, perLitre: sold != null && num(f.capacityL) > 0 ? Math.round((sold / num(f.capacityL)) * 100) / 100 : null,
        due: checkDue(f, today), action: needsAction(f) };
    });
    const placed = rows.filter((r) => r.sales != null);
    return {
      count: L.length,
      byStatus,
      action: rows.filter((r) => r.action).length,
      due: rows.filter((r) => r.due).length,
      noSales: placed.filter((r) => !(r.sales > 0)).length,
      value: L.filter((f) => f.status !== 'retired').reduce((s, f) => s + num(f.value), 0),
      rows,
    };
  }

  const statusLabel = (s) => (STATUS[s] ? `${STATUS[s].icon} ${STATUS[s].label}` : str(s));
  const conditionLabel = (s) => (CONDITION[s] ? `${CONDITION[s].icon} ${CONDITION[s].label}` : str(s));

  /** The push to the admins for a check with problems. */
  function alertText(c) {
    const who = str(c.outletName || 'An outlet').slice(0, 60);
    return { title: `🧊 Freezer ${str(c.serialNo).slice(0, 30)} at ${who}`,
      body: [(c.problems || problems(c)).join(', '), str(c.note).slice(0, 120), c.byName ? `— ${str(c.byName).slice(0, 40)}` : ''].filter(Boolean).join(' · ').slice(0, 220) };
  }

  const api = { STATUS, CONDITION, CHECKS, WARN_TEMP, CHECK_EVERY_DAYS, MAX_PHOTO, validateFreezer, validateCheck, problems,
    conditionFrom, checkDue, needsAction, summary, statusLabel, conditionLabel, alertText };
  root.Freezers = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
