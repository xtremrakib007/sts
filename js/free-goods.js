// ═══════════════ FREE SAMPLES AND DISPLAY GIFTS (pure rules) ═══════════════
// A rep records goods given free to an outlet: a sample, a display gift, a
// promotion freebie or goodwill. The Sales App writes freeGoods/{id}
// (status 'submitted'); the office approves or rejects it in the ERP (🎁 Free
// Goods), and on approval the goods leave the warehouse stock as a
// "Free samples / gifts" movement. Each rep has a monthly allowance at
// selling price (config/freeGoods.monthlyPerRep); going over it is allowed
// but flagged for the office.
//
// One file for the app (js/) and the ERP (vendor copy). Tested in
// tests/free-goods.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const rm = (v) => Math.round(num(v) * 100) / 100;

  const TYPES = {
    sample: { label: 'Free sample', icon: '🧪' },
    display: { label: 'Display gift', icon: '🏷️', photo: true },
    promo: { label: 'Promotion freebie', icon: '🎉' },
    goodwill: { label: 'Goodwill', icon: '🤝' },
  };
  const MAX_LINES = 30;
  const MAX_PHOTO = 380000;
  const DEFAULT_BUDGET = 300;
  /** Counted against the allowance: everything not rejected. */
  const counts = (r) => r && r.status !== 'rejected';

  /** Value of the lines at selling price. */
  function value(lines) {
    return rm((lines || []).reduce((s, l) => s + num(l.qty) * num(l.unitPrice), 0));
  }

  function budgetOf(cfg) {
    const b = cfg && cfg.monthlyPerRep;
    return Number.isFinite(Number(b)) && Number(b) >= 0 && b !== '' && b !== null ? Number(b) : DEFAULT_BUDGET;
  }

  /** What a rep has given this month (YYYY-MM) and what is left. */
  function allowance(records, uid, month, cfg, adding) {
    const used = rm((records || []).filter((r) => counts(r) && r.by === uid && String(r.date || '').startsWith(month))
      .reduce((s, r) => s + num(r.value), 0));
    const budget = budgetOf(cfg);
    const after = rm(used + num(adding));
    return { used, budget, left: rm(Math.max(0, budget - used)), after, over: budget > 0 ? after > budget : after > 0 };
  }

  /**
   * Check a record before saving. lines: [{pid, name, qty, unitPrice}].
   * @return {{error: string}|{rec: object}}
   */
  function validate(r, photoLen) {
    if (!r || !r.outletId) return { error: 'Choose the outlet' };
    if (!TYPES[r.type]) return { error: 'Choose what kind of free goods' };
    const lines = (r.lines || []).filter((l) => l && l.pid && num(l.qty) > 0)
      .map((l) => ({ pid: String(l.pid), name: String(l.name || '').slice(0, 120), qty: num(l.qty), unitPrice: rm(l.unitPrice) }));
    if (!lines.length) return { error: 'Add at least one product and quantity' };
    if (lines.length > MAX_LINES) return { error: `At most ${MAX_LINES} products` };
    if (lines.some((l) => l.qty > 10000 || !Number.isInteger(l.qty))) return { error: 'Quantities must be whole pieces' };
    if (TYPES[r.type].photo && !photoLen) return { error: 'Take a photo of the display' };
    if (photoLen > MAX_PHOTO) return { error: 'Photo too large' };
    const note = String(r.note || '').trim();
    if (note.length > 300) return { error: 'Note is too long' };
    return { rec: { outletId: r.outletId, type: r.type, lines, value: value(lines), note } };
  }

  /** Totals for the ERP: by rep, by outlet and by type (approved + waiting). */
  function summary(records) {
    const by = (k) => {
      const m = {};
      for (const r of records || []) {
        if (!counts(r)) continue;
        const key = k(r);
        const x = m[key.id] || (m[key.id] = { id: key.id, name: key.name, value: 0, count: 0 });
        x.value = rm(x.value + num(r.value)); x.count++;
      }
      return Object.values(m).sort((a, b) => b.value - a.value);
    };
    return {
      total: rm((records || []).filter(counts).reduce((s, r) => s + num(r.value), 0)),
      waiting: (records || []).filter((r) => r.status === 'submitted').length,
      reps: by((r) => ({ id: r.by, name: r.byName || r.by })),
      outlets: by((r) => ({ id: r.outletId, name: r.outletName || r.outletId })),
      types: by((r) => ({ id: r.type, name: (TYPES[r.type] || {}).label || r.type })),
    };
  }

  /** "🏷️ Display gift" */
  const label = (type) => (TYPES[type] ? `${TYPES[type].icon} ${TYPES[type].label}` : String(type || ''));

  const api = { TYPES, MAX_LINES, MAX_PHOTO, DEFAULT_BUDGET, value, budgetOf, allowance, validate, summary, label };
  root.FreeGoods = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
