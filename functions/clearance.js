// ═══════════════ EXPIRY CLEARANCE ═══════════════
// Stock close to its expiry date is sold at a discount before it has to be
// written off. Every morning the server (functions clearanceDaily) looks at
// what is left of each batch (first expiry, first out, as on the picking
// page) and proposes a clearance for batches that expire within the tiers:
// by default 15% off from 30 days before expiry, 30% from 14 days, 50% from
// 7 days. In ERP → 🏷️ Clearance the Warehouse Manager, the Head of Sales or
// the Director starts it (or it starts by itself when auto is on): the
// server makes a normal discount promotion the Sales App applies by itself
// (and the price check accepts), lowers the shop's promo price, and tells
// the reps. It is stepped up when the next tier is reached and ends by
// itself when the batch is sold or has expired (expired stock goes to a
// write-off as before).
//
// stsb_clearance/{invId__batch}: the proposal and what was done.
// stsb_config/clearance: { auto, tiers: [{days, pct}] }.
// One file for the ERP (/vendor/clearance.js) and the server
// (functions/clearance.js is an exact copy). Tested in tests/clearance.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Clearance = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => (v == null ? '' : String(v));
  const key = (s) => str(s).toLowerCase().trim();
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(str(d));
  // A calendar date from a UTC-midnight time (date arithmetic, not the clock).
  const ymd = (t) => { const d = new Date(t); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`; };
  const MAX_PCT = 90;
  const DEFAULTS = { auto: false, tiers: [{ days: 30, pct: 15 }, { days: 14, pct: 30 }, { days: 7, pct: 50 }] };

  /** Tiers sorted widest first, only sensible ones (1–365 days, 1–90%). */
  function cleanTiers(tiers) {
    const out = (Array.isArray(tiers) ? tiers : [])
      .map((t) => ({ days: Math.floor(num(t && t.days)), pct: Math.round(num(t && t.pct)) }))
      .filter((t) => t.days >= 1 && t.days <= 365 && t.pct >= 1 && t.pct <= MAX_PCT);
    const seen = new Set();
    return out.sort((a, b) => b.days - a.days).filter((t) => (seen.has(t.days) ? false : seen.add(t.days)));
  }
  const config = (c) => ({ auto: !!(c && c.auto), tiers: cleanTiers(c && c.tiers).length ? cleanTiers(c.tiers) : DEFAULTS.tiers.slice() });

  function daysTo(expiry, today) {
    if (!isDay(expiry) || !isDay(today)) return null;
    return Math.round((Date.parse(expiry + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 864e5);
  }

  /** The discount for this many days left (0 when not yet in a tier; null once expired). */
  function pctFor(days, tiers) {
    if (days == null || days < 0) return null;
    let pct = 0;
    for (const t of tiers) if (days <= t.days) pct = Math.max(pct, t.pct);
    return pct;
  }

  /** Same as js/batches.js onShelf: the on-hand qty covered from the newest receipt back. */
  function onShelf(batches, onHand) {
    let left = Math.max(0, num(onHand));
    const out = [];
    for (const b of [...(batches || [])].filter((x) => num(x.qty) > 0).sort((a, b) => str(b.receivedAt).localeCompare(str(a.receivedAt)))) {
      if (left <= 0) break;
      const q = Math.min(num(b.qty), left);
      out.push({ batchNo: str(b.batchNo), expiryDate: str(b.expiryDate), qty: q });
      left -= q;
    }
    return out;
  }

  /** The Sales App product for a stock item: by id, then SKU, then name. */
  function productFor(inv, products) {
    const list = products || [];
    return list.find((p) => p.id === inv.productId || p.id === inv.id)
      || (inv.sku && list.find((p) => key(p.sku) === key(inv.sku)))
      || list.find((p) => key(p.name) && key(p.name) === key(inv.name)) || null;
  }

  const idOf = (invId, batchNo, expiry) => `${str(invId)}__${(str(batchNo) || 'exp-' + str(expiry)).replace(/[^A-Za-z0-9_-]/g, '-')}`.slice(0, 200);

  /**
   * Batches that should be on clearance today.
   * p: { inventory: [{id, name, sku, qty, costPrice, avgCost, sellingPrice}], batches: [{invId, batchNo, expiryDate, qty, receivedAt}],
   *      products: [{id, name, sku, price}], today, cfg }
   * @return [{id, invId, productId, name, batchNo, expiryDate, qty, days, pct, price, clearPrice, cost, belowCost}]
   */
  function candidates(p) {
    const cfg = config(p && p.cfg), today = p && p.today, out = [];
    const byInv = {};
    for (const b of (p && p.batches) || []) (byInv[b.invId] = byInv[b.invId] || []).push(b);
    for (const inv of (p && p.inventory) || []) {
      if (!byInv[inv.id]) continue;
      const prod = productFor(inv, p.products);
      for (const lot of onShelf(byInv[inv.id], inv.qty)) {
        const days = daysTo(lot.expiryDate, today);
        const pct = pctFor(days, cfg.tiers);
        if (!pct || lot.qty <= 0) continue;
        const price = r2(prod && num(prod.price) > 0 ? prod.price : inv.sellingPrice);
        const cost = r2(num(inv.avgCost) || num(inv.costPrice));
        const clearPrice = r2(price * (1 - pct / 100));
        out.push({ id: idOf(inv.id, lot.batchNo, lot.expiryDate), invId: inv.id, productId: prod ? prod.id : '', name: str(inv.name), sku: str(inv.sku),
          batchNo: lot.batchNo, expiryDate: lot.expiryDate, qty: lot.qty, days, pct, price, clearPrice, cost, belowCost: cost > 0 && clearPrice < cost });
      }
    }
    return out.sort((a, b) => a.days - b.days || a.name.localeCompare(b.name));
  }

  /**
   * What to do with an existing record today.
   * rec: stsb_clearance doc; now: the candidate for it today, or null (sold or expired).
   * @return {'' | 'propose' | 'start' | 'bump' | 'end'}
   */
  function next(rec, now, cfg) {
    const c = config(cfg);
    if (!rec) return now ? (c.auto && now.productId ? 'start' : 'propose') : '';
    if (rec.status === 'live') {
      if (!now) return 'end';
      return now.pct > num(rec.pct) ? 'bump' : '';
    }
    if (rec.status === 'proposed') {
      if (!now) return 'end';
      return c.auto && now.productId ? 'start' : '';
    }
    return ''; // ended / dismissed: left alone
  }

  /** The promotion (root `promotions`, js/promotions.js) for a clearance. */
  function promotion(c, pct, today, by) {
    const end = isDay(c.expiryDate) ? ymd(Date.parse(c.expiryDate + 'T00:00:00Z') - 864e5) : '';
    return { name: `🏷️ Clearance: ${c.name}${c.batchNo ? ' (batch ' + c.batchNo + ')' : ''}`.slice(0, 120), type: 'discount', buyPid: c.productId, buyQty: 1,
      pct: Math.min(MAX_PCT, Math.max(1, Math.round(num(pct)))), startDate: today, endDate: end >= today ? end : today, active: true,
      outletIds: [], zoneIds: [], clearance: true, clearanceId: c.id, createdBy: str(by && by.uid), createdByName: str(by && by.name), createdAt: new Date().toISOString() };
  }

  /** The shop's promo price for a retail price at this discount (never raises an existing lower promo). */
  function shopPromo(retailPrice, currentPromo, pct) {
    const p = r2(num(retailPrice) * (1 - num(pct) / 100));
    if (!(p > 0)) return null;
    const cur = num(currentPromo);
    return cur > 0 && cur <= p ? null : p;
  }

  function pushText(c, pct) {
    return { title: `🏷️ Clearance: ${c.name} ${pct}% off`, body: `${c.qty} left, expires ${c.expiryDate}. The discount is applied by itself on new orders.` };
  }

  return { MAX_PCT, DEFAULTS, cleanTiers, config, daysTo, pctFor, onShelf, productFor, idOf, candidates, next, promotion, shopPromo, pushText };
});
