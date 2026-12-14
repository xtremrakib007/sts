// ═══════════════ PROMOTIONS & FREE GOODS ═══════════════
// Admins set up promotions (root collection `promotions`) and the order
// cart applies them by itself; the salesman cannot change them.
//
//   type 'free_goods'  buy `buyQty` pcs of `buyPid`, get `getQty` pcs of
//                      `getPid` free (the same product when empty). With
//                      `repeat`, every full `buyQty` gives `getQty` more,
//                      up to `maxFree` pcs (0 = no limit).
//   type 'discount'    `pct` % off the price of `buyPid` when the order
//                      has at least `buyQty` pcs of it.
//
// A promotion runs from `startDate` to `endDate` (YYYY-MM-DD, both
// included; empty = open), only while `active`, and only for the outlets
// in `outletIds` and the zones in `zoneIds` (empty = all of them).
//
// Free goods are separate order lines: { free: true, price 0, promoId }.
// The server price check (functions/price-check.js) allows a free line
// only up to what the live promotions give for the order, and a lower
// price only when a live discount promotion gives it.
//
// One file for the Sales App (js/) and the Cloud Functions
// (functions/promotions.js is an exact copy; a test checks).
// Tests: tests/promotions.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const int = (v) => Math.max(0, Math.floor(num(v)));
  const TYPES = ['free_goods', 'discount'];
  const MAX_PCT = 90;

  const pidOf = (it) => (it && (it.pid || it.productId)) || '';
  const getPidOf = (p) => (p && p.getPid) || (p && p.buyPid) || '';

  /** Problems with a promotion as an admin typed it ([] when it is fine). */
  function validate(p) {
    const out = [];
    if (!p || !String(p.name || '').trim()) out.push('Give the promotion a name');
    if (!p || !TYPES.includes(p.type)) out.push('Pick a promotion type');
    if (!p || !p.buyPid) out.push('Pick the product to buy');
    if (!(int(p && p.buyQty) >= 1)) out.push('Buy quantity must be at least 1 pcs');
    if (p && p.type === 'free_goods' && !(int(p.getQty) >= 1)) out.push('Free quantity must be at least 1 pcs');
    if (p && p.type === 'discount' && !(num(p.pct) > 0 && num(p.pct) <= MAX_PCT)) out.push(`Discount must be between 1% and ${MAX_PCT}%`);
    if (p && p.startDate && p.endDate && p.endDate < p.startDate) out.push('The end date is before the start date');
    return out;
  }

  /** The promotion runs on `date` for this outlet and zone. */
  function isLive(p, ctx) {
    ctx = ctx || {};
    if (!p || p.active === false || p.deleted) return false;
    if (!TYPES.includes(p.type) || !p.buyPid || int(p.buyQty) < 1) return false;
    const d = ctx.date || '';
    if (d && p.startDate && d < p.startDate) return false;
    if (d && p.endDate && d > p.endDate) return false;
    const outs = Array.isArray(p.outletIds) ? p.outletIds : [];
    if (outs.length && !outs.includes(ctx.outletId)) return false;
    const zones = Array.isArray(p.zoneIds) ? p.zoneIds : [];
    if (zones.length && ctx.zoneId && !zones.includes(ctx.zoneId)) return false;
    return true;
  }

  /** Free pcs one free-goods promotion gives for `bought` pcs. */
  function freeQty(p, bought) {
    if (!p || p.type !== 'free_goods') return 0;
    const buy = int(p.buyQty);
    const get = int(p.getQty);
    const b = int(bought);
    if (buy < 1 || get < 1 || b < buy) return 0;
    let n = p.repeat === false ? get : Math.floor(b / buy) * get;
    if (int(p.maxFree) > 0) n = Math.min(n, int(p.maxFree));
    return n;
  }

  /** Paid pcs per product in the order lines (free lines not counted). */
  function boughtQty(items) {
    const out = {};
    (items || []).forEach((it) => {
      if (!it || it.free) return;
      const pid = pidOf(it);
      if (pid) out[pid] = (out[pid] || 0) + num(it.qty);
    });
    return out;
  }

  /**
   * What the live promotions give an order.
   * @param {object[]} promos all promotions (the dead ones are skipped)
   * @param {object[]} items the order lines
   * @param {object} ctx {date, outletId, zoneId}
   * @return {{free: object[], freeByPid: object, pct: object}}
   *   free      [{promoId, promoName, pid, qty}] one per free-goods promotion that applies
   *   freeByPid productId → free pcs allowed in all
   *   pct       productId → {promoId, promoName, pct} the biggest discount that applies
   */
  function apply(promos, items, ctx) {
    const bought = boughtQty(items);
    const free = [];
    const freeByPid = {};
    const pct = {};
    (promos || []).forEach((p) => {
      if (!isLive(p, ctx)) return;
      const b = bought[p.buyPid] || 0;
      if (p.type === 'free_goods') {
        const qty = freeQty(p, b);
        const pid = getPidOf(p);
        if (!qty || !pid) return;
        free.push({promoId: p.id || '', promoName: p.name || '', pid, qty});
        freeByPid[pid] = (freeByPid[pid] || 0) + qty;
      } else if (p.type === 'discount' && b >= int(p.buyQty)) {
        const v = Math.min(num(p.pct), MAX_PCT);
        if (v > 0 && (!pct[p.buyPid] || v > pct[p.buyPid].pct)) {
          pct[p.buyPid] = {promoId: p.id || '', promoName: p.name || '', pct: v};
        }
      }
    });
    return {free, freeByPid, pct};
  }

  /** A price with a promotion's % off (2 decimals). */
  const discounted = (price, pct) => r2(num(price) * (1 - Math.min(num(pct), MAX_PCT) / 100));

  /**
   * Free order lines for what `apply` gave, in the cart's line shape.
   * @param {object[]} free apply().free
   * @param {function} productOf pid → product (name, sku, unit) or null
   */
  function freeLines(free, productOf) {
    return (free || []).map((f) => {
      const p = (productOf && productOf(f.pid)) || {};
      return {
        pid: f.pid, name: p.name || f.pid, sku: p.sku || '',
        price: 0, ctnPrice: 0, qty: f.qty, ctnQty: 0, pcsQty: f.qty, ctnSize: 1,
        unit: p.unit || 'pcs', qtyDisplay: `${f.qty}pcs`,
        _ctnTotal: 0, _pcsTotal: 0, _lineTotal: 0,
        free: true, promoId: f.promoId, promoName: f.promoName,
      };
    });
  }

  /** Short text for a promotion, e.g. "Buy 24 get 2 free" or "10% off from 12 pcs". */
  function describe(p, productOf) {
    if (!p) return '';
    const name = (pid) => ((productOf && productOf(pid)) || {}).name || '';
    if (p.type === 'discount') return `${num(p.pct)}% off from ${int(p.buyQty)} pcs`;
    const other = p.getPid && p.getPid !== p.buyPid ? ` ${name(p.getPid) || 'item'}` : '';
    const every = p.repeat === false ? '' : ' (every time)';
    const cap = int(p.maxFree) > 0 ? `, max ${int(p.maxFree)} free` : '';
    return `Buy ${int(p.buyQty)} get ${int(p.getQty)}${other} free${every}${cap}`;
  }

  /** Live promotions on a product (it is the one to buy), for badges. */
  function forProduct(promos, pid, ctx) {
    return (promos || []).filter((p) => p.buyPid === pid && isLive(p, ctx));
  }

  /** A promotion's state on `date`: 'live', 'upcoming', 'ended' or 'off'. */
  function state(p, date) {
    if (!p || p.active === false) return 'off';
    if (date && p.endDate && date > p.endDate) return 'ended';
    if (date && p.startDate && date < p.startDate) return 'upcoming';
    return 'live';
  }

  const api = {TYPES, MAX_PCT, validate, isLive, freeQty, boughtQty, apply, discounted,
    freeLines, describe, forProduct, state};
  root.Promotions = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
