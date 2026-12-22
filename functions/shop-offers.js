// ═══════════════ SHOP OFFERS (ERP → 🎁 Shop offers) ═══════════════
// Quantity steps and mix and match for the online shop:
//
//   single  one product: buy 5 CTN, RM5 off; 10 CTN, 2 % off …
//   mix     mix and match: any of the products together, e.g. any 10 CTN
//           of these frozen items, 3 % off.
//
// stsb_shop_offers/{id}: { name, kind, pids: [Sales App product ids],
//   unit: 'CTN' | 'PCS', steps: [{minQty, pct} | {minQty, off}],
//   tiers: [] (every shop customer) or some of visitor/member/wholesale,
//   startDate, endDate, status, createdBy…, approvedBy…, endedBy… }
//
// Who: an ERP admin or a Director sets an offer live straight away; the
// Head of Sales sends one for approval and a Director (or the owner)
// approves or turns it down. Anyone of them can end it.
//
// status: pending → live | rejected; live | pending → ended.
//
// The server (shopOfferWritten) copies a live offer to the shop as
// offers/{id} with the shop's product ids; the shop applies it at checkout
// (stfreshmart functions/offers.js, the same steps).
//
// One file for the server and the ERP (/vendor/shop-offers.js).
// Tests: tests/shop-offers.test.js.
(function (root) {
  'use strict';
  const KINDS = ['single', 'mix'];
  const UNITS = ['CTN', 'PCS'];
  const TIERS = ['visitor', 'member', 'wholesale'];
  const MAX_PCT = 50;
  const MAX_STEPS = 5;
  const MAX_PRODUCTS = 200;
  const SETTER_ROLES = ['director'];
  const SENDER_ROLES = ['head_of_sales'];
  const num = (v) => (typeof v === 'number' ? v : Number(v));
  const r2 = (v) => Math.round(v * 100) / 100;
  const DATE = /^\d{4}-\d{2}-\d{2}$/;

  /** Valid steps, smallest quantity first (the same rule as the shop). */
  function cleanSteps(steps) {
    if (!Array.isArray(steps)) return [];
    const seen = new Set();
    const out = [];
    for (const s of steps) {
      if (!s) continue;
      const minQty = num(s.minQty);
      if (!Number.isSafeInteger(minQty) || minQty < 1 || minQty > 100000 || seen.has(minQty)) continue;
      const pct = Number.isFinite(num(s.pct)) ? r2(num(s.pct)) : 0;
      const off = Number.isFinite(num(s.off)) ? r2(num(s.off)) : 0;
      if (pct > 0 && pct <= MAX_PCT) out.push({ minQty, pct });
      else if (!(pct > 0) && off > 0 && off <= 100000) out.push({ minQty, off });
      else continue;
      seen.add(minQty);
    }
    return out.sort((a, b) => a.minQty - b.minQty);
  }

  /** What is wrong with an offer as typed ('' when fine). */
  function problem(o) {
    o = o || {};
    const name = String(o.name || '').trim();
    if (!name || name.length > 80) return 'Give the offer a name (up to 80 characters).';
    if (!KINDS.includes(o.kind)) return 'Choose one product or mix and match.';
    const pids = Array.isArray(o.pids) ? o.pids.filter(Boolean) : [];
    if (new Set(pids).size !== pids.length) return 'A product is in the list twice.';
    if (o.kind === 'single' && pids.length !== 1) return 'Choose the product.';
    if (o.kind === 'mix' && pids.length < 2) return 'Choose at least 2 products to mix and match.';
    if (pids.length > MAX_PRODUCTS) return `At most ${MAX_PRODUCTS} products in one offer.`;
    if (!UNITS.includes(o.unit)) return 'Choose cartons or pieces.';
    const raw = Array.isArray(o.steps) ? o.steps : [];
    if (!raw.length) return 'Add at least one step (a quantity and the discount).';
    if (raw.length > MAX_STEPS) return `At most ${MAX_STEPS} steps.`;
    const steps = cleanSteps(raw);
    if (steps.length !== raw.length)
      return `Each step needs a whole quantity (no repeats) and either a discount of 1 to ${MAX_PCT}% or an amount off.`;
    const tiers = Array.isArray(o.tiers) ? o.tiers : [];
    if (tiers.some((t) => !TIERS.includes(t))) return 'Unknown customer type.';
    if (o.startDate && !DATE.test(o.startDate)) return 'The start date is not a date.';
    if (o.endDate && !DATE.test(o.endDate)) return 'The end date is not a date.';
    if (o.startDate && o.endDate && o.endDate < o.startDate) return 'The end date is before the start date.';
    return '';
  }

  /** The status a new offer gets from who sets it: 'live', 'pending' or '' (not allowed). */
  function startStatus(user) {
    if (!user) return '';
    if (user.erpAdmin || user.isOwner || SETTER_ROLES.includes(user.role)) return 'live';
    if (SENDER_ROLES.includes(user.role)) return 'pending';
    return '';
  }

  /** May this user approve or turn down an offer waiting for approval? (A Director or the owner.) */
  const canApprove = (user) => !!user && (user.isOwner === true || user.role === 'super_admin' || user.role === 'director');

  /** "2% off" / "RM5.00 off". */
  function reward(step, currency) {
    if (!step) return '';
    return step.pct ? `${step.pct}% off` : `${currency || 'RM'}${num(step.off).toFixed(2)} off`;
  }

  /** "5 CTN: RM5.00 off · 10 CTN: 2% off". */
  function stepsText(o, currency) {
    return cleanSteps(o && o.steps).map((s) => `${s.minQty} ${o.unit}: ${reward(s, currency)}`).join(' · ');
  }

  /** Is it running on this day? (Live, and within its dates.) */
  function runsOn(o, day) {
    if (!o || o.status !== 'live') return false;
    if (day && o.startDate && day < o.startDate) return false;
    if (day && o.endDate && day > o.endDate) return false;
    return true;
  }

  /**
   * The shop's copy (offers/{id}), with the shop's product ids for the
   * offer's products; null when there is nothing to show in the shop.
   * @param {object} o the ERP offer
   * @param {Object<string, string>} skuByPid shop product id by Sales App product id
   */
  function shopDoc(o, skuByPid) {
    if (!o || o.status !== 'live' || problem(o)) return null;
    const skus = [...new Set((o.pids || []).map((p) => skuByPid && skuByPid[p]).filter(Boolean))];
    if (!skus.length) return null;
    const tiers = (Array.isArray(o.tiers) ? o.tiers : []).filter((t) => TIERS.includes(t));
    return {
      name: String(o.name).trim().slice(0, 80),
      kind: o.kind,
      skus,
      unit: o.unit,
      steps: cleanSteps(o.steps),
      tiers,
      startDate: o.startDate || '',
      endDate: o.endDate || '',
      active: true,
    };
  }

  /** Push text for the Directors when the Head of Sales sends one. */
  function approvalText(o, currency) {
    return {
      title: '🎁 Shop offer to approve',
      body: `${String(o.createdByName || 'Head of Sales').slice(0, 40)}: ${String(o.name || '').slice(0, 60)} — ${stepsText(o, currency)}`.slice(0, 180),
    };
  }

  const api = { KINDS, UNITS, TIERS, MAX_PCT, MAX_STEPS, cleanSteps, problem, startStatus, canApprove, reward, stepsText, runsOn, shopDoc, approvalText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.ShopOffers = api;
})(typeof window !== 'undefined' ? window : globalThis);
