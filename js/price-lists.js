// ═══════════════ CUSTOMER PRICE LISTS ═══════════════
// A price list gives chosen customers (outlets) their own prices:
//   items  { productId: { price, ctnPrice? } }  a fixed price for a product
//   rules  [{ category, pct }]                    a % off every product of a
//                                                category ('' = everything)
// A fixed price beats the rules for that product; among the rules the
// biggest % that matches wins.
//
// The customer always pays the LOWEST of: the channel's own price (catalog,
// zone price, promotion, website member/wholesale price) and every active
// list they are on. A list price never goes below the product's minimum
// price, and never makes a price higher. Vouchers and approved salesman
// discounts still come off afterwards.
//
// Only the owner and Finance edit lists (firestore.rules
// stsb_price_lists); every change is in the audit trail.
//
// One file for the Sales App (js/), the ERP (/vendor/price-lists.js) and
// the Cloud Functions (functions/price-lists.js is an exact copy; a test
// checks). Tests: tests/price-lists.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const pos = (v) => num(v) > 0;
  const low = (s) => String(s || '').trim().toLowerCase();

  /** Carton size of a product (1 when it is not sold by the carton). */
  const ctnSizeOf = (p) => num(p && (p.ctnSize != null ? p.ctnSize : p.ctn_size)) || 1;

  /** The product's normal price: { price, ctnPrice, ctnSize } (catalog / zone price). */
  function basePrice(p) {
    const price = num(p && p.price);
    const size = ctnSizeOf(p);
    const ctn = p && (p.ctnPrice != null ? p.ctnPrice : p.ctn_price);
    return { price, ctnPrice: pos(ctn) ? num(ctn) : r2(price * size), ctnSize: size };
  }

  const isActive = (l) => !!l && l.active !== false && !l.deleted;

  /** The active lists an outlet is on. */
  function listsFor(lists, outletId) {
    const id = String(outletId || '');
    if (!id) return [];
    return (lists || []).filter((l) => isActive(l) && Array.isArray(l.outletIds) && l.outletIds.map(String).includes(id));
  }

  /** The biggest % off a list's rules give this product (0 when none match). */
  function rulePct(list, product) {
    const cat = low(product && product.category);
    let best = 0;
    for (const r of (list && list.rules) || []) {
      const pct = num(r && r.pct);
      if (!(pct > 0 && pct < 100)) continue;
      const rc = low(r.category);
      if (rc && rc !== cat) continue;
      if (pct > best) best = pct;
    }
    return best;
  }

  /**
   * What one list says this product costs, before the floor and before
   * comparing with the normal price: { price, ctnPrice, how } or null.
   * @param {object} list
   * @param {object} product with id, category, price, ctnPrice, ctnSize
   * @param {object} [base] basePrice() of the product (zone price included)
   */
  function listPrice(list, product, base) {
    if (!isActive(list) || !product) return null;
    const b = base || basePrice(product);
    const it = list.items && list.items[product.id];
    if (it && pos(it.price)) {
      const price = r2(it.price);
      return { price, ctnPrice: pos(it.ctnPrice) ? r2(it.ctnPrice) : r2(price * b.ctnSize), how: 'fixed' };
    }
    const pct = rulePct(list, product);
    if (pct > 0 && b.price > 0) {
      const f = 1 - pct / 100;
      return { price: r2(b.price * f), ctnPrice: r2(b.ctnPrice * f), how: `${pct}% off` };
    }
    return null;
  }

  /**
   * The customer's price for a product.
   * @param {object} a
   * @param {object[]} a.lists the outlet's lists (listsFor), or all lists with a.outletId
   * @param {string} [a.outletId]
   * @param {object} a.product
   * @param {object} [a.base] the channel's own price { price, ctnPrice } (default: basePrice(product))
   * @param {number} [a.minPrice] minimum per pcs (0 / missing: none)
   * @return {{price:number, ctnPrice:number, ctnSize:number, listId:string, listName:string, how:string}}
   *   listId is '' when no list lowered the price.
   */
  function customerPrice({ lists, outletId, product, base, minPrice }) {
    const normal = basePrice(product);
    const b = base ? { price: num(base.price), ctnPrice: pos(base.ctnPrice) ? num(base.ctnPrice) : r2(num(base.price) * normal.ctnSize), ctnSize: normal.ctnSize } : normal;
    const mine = outletId !== undefined ? listsFor(lists, outletId) : (lists || []).filter(isActive);
    const min = num(minPrice);
    const out = { price: b.price, ctnPrice: b.ctnPrice, ctnSize: b.ctnSize, listId: '', listName: '', how: '' };
    for (const l of mine) {
      const lp = listPrice(l, product, normal);
      if (!lp) continue;
      // The floor: never below the minimum price (per pcs, and per carton).
      const p = min > 0 ? Math.max(lp.price, min) : lp.price;
      const c = min > 0 ? Math.max(lp.ctnPrice, r2(min * b.ctnSize)) : lp.ctnPrice;
      let better = false;
      if (p < out.price - 1e-9) { out.price = r2(p); better = true; }
      if (c < out.ctnPrice - 1e-9) { out.ctnPrice = r2(c); better = true; }
      if (better) { out.listId = String(l.id || ''); out.listName = String(l.name || ''); out.how = lp.how; }
    }
    return out;
  }

  /**
   * Prices for many products at once: { productId: customerPrice } only for
   * products a list made cheaper.
   * @param {object[]} lists
   * @param {string} outletId
   * @param {object[]} products
   * @param {Object<string, number>} [minPrices]
   * @param {Object<string, object>} [bases] productId → the channel's own price
   */
  function pricesFor(lists, outletId, products, minPrices, bases) {
    const mine = listsFor(lists, outletId);
    const out = {};
    if (!mine.length) return out;
    for (const p of products || []) {
      const cp = customerPrice({ lists: mine, product: p, base: bases && bases[p.id], minPrice: minPrices && minPrices[p.id] });
      if (cp.listId) out[p.id] = cp;
    }
    return out;
  }

  /** A product with the customer's prices in place (the same object when nothing changes). */
  function priced(product, prices) {
    const cp = product && prices && prices[product.id];
    if (!cp) return product;
    return { ...product, price: cp.price, ctnPrice: cp.ctnPrice, listPrice: { id: cp.listId, name: cp.listName, how: cp.how, was: num(product.price) } };
  }

  /**
   * A list as typed in the ERP, cleaned: { list } or { error }.
   * Problems with products (below the minimum, higher than normal) come back
   * in `warnings` and `belowMin`; a fixed price below the minimum is an error.
   * @param {object} raw
   * @param {{products?: object[], minPrices?: Object<string, number>}} [ctx]
   */
  function cleanList(raw, ctx) {
    const c = ctx || {};
    const name = String((raw && raw.name) || '').trim().slice(0, 80);
    if (!name) return { error: 'Give the price list a name' };
    const items = {};
    for (const [pid, it] of Object.entries((raw && raw.items) || {})) {
      if (!pid || !it) continue;
      if (!pos(it.price)) continue;
      const x = { price: r2(it.price) };
      if (pos(it.ctnPrice)) x.ctnPrice = r2(it.ctnPrice);
      items[pid] = x;
    }
    const seen = new Set();
    const rules = [];
    for (const r of (raw && raw.rules) || []) {
      const pct = r2(r && r.pct);
      if (!(pct > 0)) continue;
      if (pct >= 100) return { error: 'A % off must be less than 100' };
      const category = String((r && r.category) || '').trim().slice(0, 80);
      const k = low(category);
      if (seen.has(k)) return { error: `"${category || 'All products'}" has two % rules — keep one` };
      seen.add(k);
      rules.push({ category, pct });
    }
    if (rules.length > 50) return { error: 'At most 50 % rules' };
    if (Object.keys(items).length > 3000) return { error: 'At most 3000 fixed prices in one list' };
    const outletIds = [...new Set(((raw && raw.outletIds) || []).map(String).filter(Boolean))];
    if (outletIds.length > 2000) return { error: 'At most 2000 customers on one list' };
    const list = { name, active: !(raw && raw.active === false), outletIds, items, rules, notes: String((raw && raw.notes) || '').slice(0, 500) };

    const products = c.products || [];
    const mins = c.minPrices || {};
    const byId = new Map(products.map((p) => [p.id, p]));
    const belowMin = [];
    const warnings = [];
    for (const [pid, it] of Object.entries(items)) {
      const p = byId.get(pid);
      const m = num(mins[pid]);
      if (m > 0 && it.price < m) return { error: `${(p && p.name) || pid}: ${it.price} is below its minimum price ${m}` };
      if (p && it.price > basePrice(p).price) warnings.push(`${p.name || pid}: ${it.price} is higher than the normal price ${basePrice(p).price} — the normal price will be used`);
    }
    for (const p of products) {
      if (items[p.id]) continue;
      const m = num(mins[p.id]);
      const lp = listPrice({ ...list, active: true }, p);
      if (lp && m > 0 && lp.price < m) belowMin.push({ id: p.id, name: p.name || p.id, price: lp.price, min: m });
    }
    if (belowMin.length) warnings.push(`${belowMin.length} product${belowMin.length === 1 ? '' : 's'} would go below the minimum price; they stay at the minimum`);
    return { list, warnings, belowMin };
  }

  const api = { basePrice, listsFor, rulePct, listPrice, customerPrice, pricesFor, priced, cleanList, isActive };
  root.PriceLists = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
