// ═══════════════════════════════════════════════════════════════
// Server price check for new Sales App orders.
//
// Salesmen cannot type prices: every order line takes the catalog price
// (products/{id}, with the zone's productOverrides price on top). A line
// below that price, a wrong carton size, quantities that do not add up or
// totals that do not match the lines can only come from a modified app (or
// a catalog that changed while the cart was open). The order is then held
// (priceHold) until an admin fixes it to catalog prices or rejects it.
// Pure helpers — no Firebase — so tests/price-check.test.js runs in Node.
// ═══════════════════════════════════════════════════════════════
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(v * 100) / 100;
const TOL = 0.01;
const has = (v) => v !== undefined && v !== null && v !== '';

// Catalog prices for one product: pcs price (zone override first), carton
// price and carton size, worked out the way the Sales App cart does.
function catalogPrice(product, override) {
  const price = num(override && has(override.price) ? override.price : product.price);
  const size = num(product.ctnSize != null ? product.ctnSize : product.ctn_size) || 1;
  const ctnRaw = has(product.ctnPrice) ? product.ctnPrice : product.ctn_price;
  const ctnPrice = has(ctnRaw) ? num(ctnRaw) : r2(price * size);
  return {price, ctnPrice, ctnSize: size};
}

// The customer's price list, when it is lower (piece and carton separately).
function withCustomer(cat, cp) {
  if (!cp) return cat;
  return {...cat,
    price: num(cp.price) > 0 ? Math.min(cat.price, num(cp.price)) : cat.price,
    ctnPrice: num(cp.ctnPrice) > 0 ? Math.min(cat.ctnPrice, num(cp.ctnPrice)) : cat.ctnPrice};
}

const linePid = (it) => it.pid || it.productId || '';

// A live discount promotion's price, when it is lower (functions/promotions.js).
function withPromo(cat, base, pct) {
  if (!(num(pct) > 0)) return cat;
  const off = (v) => r2(num(v) * (1 - Math.min(num(pct), 90) / 100));
  return {...cat, price: Math.min(cat.price, off(base.price)), ctnPrice: Math.min(cat.ctnPrice, off(base.ctnPrice))};
}

/**
 * @param {object} order the new app order
 * @param {object} products productId → product doc data
 * @param {object} overrides productId → zone override ({price}) or undefined
 * @param {object} [customer] productId → the customer's price-list price
 *   ({price, ctnPrice}, functions/price-lists.js); the lower price counts
 * @param {object} [promo] what the live promotions give this order
 *   (functions/promotions.js apply()): {freeByPid, pct}. Free lines
 *   ({free: true}) are allowed up to freeByPid; a discount promotion's
 *   price counts like a lower price-list price.
 * @return {{ok: boolean, issues: object[], expectedSubtotal: number, fixedItems: object[]}}
 */
function checkOrderPrices(order, products, overrides = {}, customer = {}, promo = {}) {
  const issues = [];
  const fixedItems = [];
  const freeLeft = {...((promo && promo.freeByPid) || {})};
  const freeAsked = {};
  let expected = 0;
  let lines = 0;
  (order.items || []).forEach((it, i) => {
    const pid = linePid(it);
    const name = it.name || pid || `Line ${i + 1}`;
    const p = pid && products[pid];
    if (!p) {
      issues.push({line: i, name, problem: 'Product not in the catalog'});
      fixedItems.push(it);
      return;
    }
    if (it.free) {
      // Free goods: only what the promotions give; any extra is cut.
      const qty = Math.max(0, num(it.qty));
      freeAsked[pid] = (freeAsked[pid] || 0) + qty;
      const keep = Math.min(qty, Math.max(0, freeLeft[pid] || 0));
      freeLeft[pid] = (freeLeft[pid] || 0) - keep;
      lines += num(it._lineTotal);
      if (keep > 0) {
        fixedItems.push({...it, price: 0, ctnPrice: 0, qty: keep, ctnQty: 0, pcsQty: keep, _lineTotal: 0,
          qtyDisplay: `${keep}pcs`});
      }
      return;
    }
    const base = catalogPrice(p, overrides[pid]);
    const pct = promo && promo.pct && promo.pct[pid] ? promo.pct[pid].pct : 0;
    const cat = withPromo(withCustomer(base, customer && customer[pid]), base, pct);
    const ctnQty = Math.max(0, num(it.ctnQty));
    const pcsQty = Math.max(0, num(it.pcsQty));
    const split = has(it.ctnQty) || has(it.pcsQty);
    const qty = split ? ctnQty * cat.ctnSize + pcsQty : num(it.qty);
    if (num(it.price) < cat.price - TOL) {
      issues.push({line: i, name, problem: `Price ${r2(num(it.price))} is below the catalog price ${cat.price}`});
    }
    if (ctnQty > 0) {
      if (num(it.ctnSize) !== cat.ctnSize) {
        issues.push({line: i, name, problem: `Carton size ${num(it.ctnSize)} should be ${cat.ctnSize}`});
      }
      if (num(it.ctnPrice) < cat.ctnPrice - TOL) {
        issues.push({line: i, name, problem: `Carton price ${r2(num(it.ctnPrice))} is below the catalog price ${cat.ctnPrice}`});
      }
    }
    if (split && Math.abs(num(it.qty) - qty) > 1e-9) {
      issues.push({line: i, name, problem: `Quantity ${num(it.qty)} pcs should be ${qty} pcs`});
    }
    const gross = split ? ctnQty * cat.ctnPrice + pcsQty * cat.price : qty * cat.price;
    const claimed = has(it._lineTotal) ? num(it._lineTotal) :
      split ? ctnQty * num(it.ctnPrice) + pcsQty * num(it.price) : num(it.price) * num(it.qty);
    lines += claimed;
    if (claimed < gross - TOL) {
      issues.push({line: i, name, problem: `Line total ${r2(claimed)} should be ${r2(gross)}`});
    }
    expected += gross;
    const fixed = {...it, price: cat.price, qty, _lineTotal: r2(gross)};
    if (split) Object.assign(fixed, {ctnQty, pcsQty, ctnSize: cat.ctnSize, ctnPrice: cat.ctnPrice});
    if (fixed.discount && num(fixed.discount.amount) > gross) fixed.discount = {...fixed.discount, amount: r2(gross)};
    fixedItems.push(fixed);
  });
  Object.keys(freeAsked).forEach((pid) => {
    const allowed = num(promo && promo.freeByPid && promo.freeByPid[pid]);
    if (freeAsked[pid] > allowed + 1e-9) {
      const name = (products[pid] && products[pid].name) || pid;
      issues.push({line: -1, name, problem: allowed > 0 ?
        `Free goods ${freeAsked[pid]} pcs, but the promotions give ${allowed} pcs` :
        `Free goods ${freeAsked[pid]} pcs, but no promotion gives this product free`});
    }
  });
  expected = r2(expected);
  // The total is the full line value less a discount an admin approved
  // (a requested discount is applied only once approved).
  const d = order.discount;
  const approvedDisc = d && d.status === 'approved' ? num(d.amount) : 0;
  const claimedTotal = num(order.total);
  const claimedSub = num(order.subtotal != null ? order.subtotal : order.total);
  if (claimedSub < expected - TOL || claimedTotal < Math.min(expected, r2(lines)) - approvedDisc - TOL) {
    issues.push({line: -1, name: 'Order total', problem: `Total ${r2(claimedTotal)} should be ${expected}`});
  }
  return {ok: issues.length === 0, issues, expectedSubtotal: expected, fixedItems};
}

// Lines or totals changed (quantities, products, prices).
function itemsChanged(before, after) {
  return JSON.stringify(before.items || []) !== JSON.stringify(after.items || []) ||
    num(before.total) !== num(after.total) || num(before.subtotal) !== num(after.subtotal);
}

const isPriceHeld = (o) => !!(o && o.priceHold && o.priceHold.status === 'pending');

module.exports = {catalogPrice, withCustomer, withPromo, checkOrderPrices, itemsChanged, isPriceHeld};
