// ═══════════════════════════════════════════════════════════════
// Online shop link: stfm-sales (ERP + Sales App) feeds the shop at
// stfreshmart.my (Firebase project stfreshperak).
//
//   ERP → shop  products, photos, price (Sales App price + markup %) and
//               the stock the ERP can still sell (on hand − reserved).
//   shop → ERP  every shop order becomes a Sales App order (source 'shop'),
//               so the ERP reserves, invoices and delivers it like any other;
//               its status is copied back to the shop order.
//
// Pure logic, tested in tests/shop-sync.test.js; the functions that read
// and write both projects are in index.js. Settings: stsb_config/shopSync.
// ═══════════════════════════════════════════════════════════════
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(v * 100) / 100;
const URG = require('./urgent-delivery');
// Firestore rejects undefined values.
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const key = (v) => String(v || '').trim().toLowerCase();

// markupPct is the guest price markup; memberMarkupPct is for registered
// customers and wholesaleMarkupPct for wholesale customers (outlets in the
// Wholesale category); 0 = the sales rep price.
// Sairah Trading's website (project stfreshperak). Another company sets
// shopUrl in its shopSync config.
const SHOP_URL = 'https://sairahtrading.my';

const DEFAULT_CONFIG = {
  enabled: false, projectId: 'stfreshperak', markupPct: 0, memberMarkupPct: 0, wholesaleMarkupPct: 0,
  // Products with a carton size are sold by the carton only on the website
  // (a product's shopSellBy 'carton' / 'both' overrides this).
  cartonOnly: false,
  ordersEnabled: true, registerCustomers: false,
};

/**
 * The shop document id for an ERP product: its SKU (the shop keys products
 * by upper-case SKU), or ERP-<product id> when it has none.
 * @param {object} p Sales App product (with id).
 * @return {string}
 */
function shopSku(p) {
  const sku = String(p.sku || '').trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
  return (sku || ('ERP-' + String(p.id || '').toUpperCase().replace(/[^A-Z0-9._-]/g, '-'))).slice(0, 100);
}

/**
 * Shop retail price: the Sales App price plus the markup, rounded to sen.
 * @param {number} price
 * @param {number} markupPct
 * @return {number}
 */
function shopPrice(price, markupPct) {
  return r2(Math.max(0, n(price)) * (1 + Math.max(0, n(markupPct)) / 100));
}

/**
 * Whole pieces the ERP can still sell for a product: the matching ERP stock
 * record's on-hand less reserved; without one, the product's own stock qty.
 * Marked out of stock → 0.
 * @param {object} p Sales App product.
 * @param {{bySku: object, byName: object}} invIndex ids by key (see order-controls).
 * @param {Object<string, object>} invById
 * @return {number}
 */
function availableStock(p, invIndex, invById) {
  if (p.stockStatus === 'out_of_stock') return 0;
  const invId = invIndex.bySku[key(p.sku)] || invIndex.byName[key(p.name)];
  const inv = invId && invById[invId];
  const qty = inv ? n(inv.qty) - n(inv.reservedQty) : n(p.stockQty);
  return Math.max(0, Math.floor(qty));
}

/**
 * The fields the ERP owns on the shop product. Promo price, price slabs and
 * staff prices stay the shop's own.
 * @param {object} p Sales App product (with id).
 * @param {number} stock From availableStock, less shop reservations not yet in the ERP.
 * @param {object} cfg stsb_config/shopSync
 * @param {string} nowIso
 * @return {object}
 */
/**
 * A product's barcodes (piece and carton, and any list), digits only.
 * @param {object} p
 * @return {string[]}
 */
function barcodesOf(p) {
  const all = [p.barcode, p.singleBarcode, p.ctnBarcode, ...(Array.isArray(p.barcodes) ? p.barcodes : [])];
  return [...new Set(all.map((b) => String(b || '').replace(/\D/g, '')).filter((b) => b.length >= 6 && b.length <= 20))].slice(0, 10);
}

function shopProduct(p, stock, cfg, nowIso) {
  const price = guestPrice(p, cfg);
  return {
    sku: shopSku(p),
    name: String(p.name || '').slice(0, 200),
    description: String(p.description || '').slice(0, 2000),
    category: String(p.category || 'Other').slice(0, 100),
    unit: String(p.unit || 'PCS').toUpperCase().slice(0, 30),
    retailPrice: price,
    // Cartons on the website (0 = sold by the piece only).
    ctnSize: cartonSize(p),
    ctnPrice: cartonSize(p) ? guestCtnPrice(p, cfg) : 0,
    cartonOnly: cartonOnlyFor(p, cfg),
    stock: Math.max(0, Math.floor(n(stock))),
    // Products without a price cannot be sold online.
    status: price > 0 ? 'active' : 'hidden',
    erpManaged: true,
    erpProductId: String(p.id || ''),
    erpSku: String(p.sku || ''),
    // Barcodes for the shop's search and camera scan (digits only).
    barcodes: barcodesOf(p),
    erpSyncedAt: nowIso,
    // The ERP's photo; without one, a photo added in the shop stays (and is
    // copied to the ERP: shop-extras.js photoFromShop).
    ...(typeof p.photo === 'string' && p.photo.trim() ? { imageUrl: p.photo } : {}),
  };
}

/**
 * Price for a registered (logged-in) customer: the Sales App price plus the
 * member markup. Kept out of the public product (shop memberPrices/{SKU}).
 * @param {object} p
 * @param {object} cfg
 * @return {number}
 */
const memberPrice = (p, cfg) => (n(p.shopMemberPrice) > 0 ? r2(n(p.shopMemberPrice)) : shopPrice(p.price, cfg.memberMarkupPct));

// ── Cartons, wholesale prices and website slabs ─────────────────
// The website sells a product by the carton when it has a carton size of
// 2+ (the Sales App ctnSize). Each customer type's carton price is the one
// set for the website, else the Sales App carton price plus that type's
// markup. Slabs (ERP product shopSlabs) are per customer type and unit.
// The website's rule for using them is in the shop repository,
// functions/pricing.js: a customer pays the lowest of the lists they
// qualify for (visitor ⊂ member ⊂ wholesale).
const TIERS = ['visitor', 'member', 'wholesale'];
const UNITS = ['PCS', 'CTN'];

/**
 * Sold by the carton only on the website: the product's own choice
 * (shopSellBy 'carton' or 'both'), else Settings → Online shop. Never for a
 * product without a carton size, which could then not be bought at all.
 */
function cartonOnlyFor(p, cfg) {
  if (!cartonSize(p)) return false;
  if (p.shopSellBy === 'carton') return true;
  if (p.shopSellBy === 'both') return false;
  return !!(cfg && cfg.cartonOnly === true);
}

/** Pieces per carton, or 0 when the product has no carton size. */
function cartonSize(p) {
  const size = Math.floor(n(p && p.ctnSize));
  return size >= 2 ? size : 0;
}
/** The Sales App carton price: ctnPrice, else price × carton size. */
function appCtnPrice(p) {
  return n(p.ctnPrice) > 0 ? n(p.ctnPrice) : r2(Math.max(0, n(p.price)) * cartonSize(p));
}
const ownOr = (own, base, markupPct) => (n(own) > 0 ? r2(n(own)) : shopPrice(base, markupPct));
const guestCtnPrice = (p, cfg) => (cartonSize(p) ? ownOr(p.shopCtnPrice, appCtnPrice(p), cfg.markupPct) : 0);
const memberCtnPrice = (p, cfg) => (cartonSize(p) ? ownOr(p.shopMemberCtnPrice, appCtnPrice(p), cfg.memberMarkupPct) : 0);
/** Wholesale customers' piece price: set for the website, else Sales App price + wholesale markup. */
const wholesalePrice = (p, cfg) => ownOr(p.shopWholesalePrice, p.price, cfg.wholesaleMarkupPct);
const wholesaleCtnPrice = (p, cfg) => (cartonSize(p) ? ownOr(p.shopWholesaleCtnPrice, appCtnPrice(p), cfg.wholesaleMarkupPct) : 0);

/**
 * Valid website slabs: known customer type and unit, whole minimum
 * quantity (2+ for pieces, 1+ for cartons), price above 0, no repeats.
 * Carton slabs are dropped when the product has no carton size.
 * @param {*} slabs
 * @param {object} [p] product, for its carton size
 * @return {{tier: string, unit: string, minQty: number, price: number}[]}
 */
function cleanSlabs(slabs, p) {
  if (!Array.isArray(slabs)) return [];
  const seen = new Set();
  const out = [];
  for (const s of slabs) {
    if (!s) continue;
    const tier = TIERS.includes(s.tier) ? s.tier : '';
    const unit = UNITS.includes(String(s.unit || '').toUpperCase()) ? String(s.unit).toUpperCase() : '';
    const minQty = Number(s.minQty), price = r2(n(s.price));
    if (!tier || !unit || !Number.isSafeInteger(minQty) || minQty < (unit === 'PCS' ? 2 : 1) || minQty > 100000 || !(price > 0)) continue;
    if (unit === 'CTN' && p && !cartonSize(p)) continue;
    const key = `${tier}|${unit}|${minQty}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({tier, unit, minQty, price});
  }
  return out.sort((a, b) => TIERS.indexOf(a.tier) - TIERS.indexOf(b.tier) || UNITS.indexOf(a.unit) - UNITS.indexOf(b.unit) || a.minQty - b.minQty);
}

/** One customer type's slabs as the website stores them: [{unit, minQty, price}]. */
function tierSlabs(p, tier) {
  return cleanSlabs(p && p.shopSlabs, p).filter((s) => s.tier === tier).map(({unit, minQty, price}) => ({unit, minQty, price}));
}

/**
 * The website's member and wholesale price list docs for a product.
 * @return {{member: object, wholesale: object}}
 */
function priceListDocs(p, cfg) {
  return {
    member: {price: memberPrice(p, cfg), ctnPrice: memberCtnPrice(p, cfg), slabs: tierSlabs(p, 'member')},
    wholesale: {price: wholesalePrice(p, cfg), ctnPrice: wholesaleCtnPrice(p, cfg), slabs: tierSlabs(p, 'wholesale')},
  };
}

/**
 * Visitor slabs: the ERP's when it has some (marked priceSlabsFrom 'erp');
 * when it has none, slabs set on the website stay, and slabs the ERP put
 * there before are cleared.
 * @param {object} next From shopProduct.
 * @param {object|null} cur Current shop product.
 * @param {object} p ERP product.
 * @return {object}
 */
function withVisitorSlabs(next, cur, p) {
  const erp = tierSlabs(p, 'visitor');
  if (erp.length) return {...next, priceSlabs: erp, priceSlabsFrom: 'erp'};
  if (cur && cur.priceSlabsFrom === 'erp') return {...next, priceSlabs: [], priceSlabsFrom: ''};
  return next;
}

/**
 * A price list doc to write, or null when nothing changes. A piece price
 * set on the website (setInShop) stays; the carton price and slabs follow
 * the ERP.
 */
function priceListUpdate(cur, next, nowIso) {
  const keepPrice = cur && cur.setInShop === true;
  const doc = {...next, ...(keepPrice ? {price: cur.price} : {})};
  if (cur && ['price', 'ctnPrice', 'slabs'].every((k) => JSON.stringify(cur[k]) === JSON.stringify(doc[k]))) return null;
  return {...doc, erpSyncedAt: nowIso, ...(keepPrice ? {} : {setInShop: false})};
}

/**
 * Website price for visitors who are not logged in: the product's own
 * online price when the ERP sets one, otherwise the Sales App price plus
 * the guest markup.
 * @param {object} p
 * @param {object} cfg
 * @return {number}
 */
function guestPrice(p, cfg) {
  return n(p.shopPrice) > 0 ? r2(n(p.shopPrice)) : shopPrice(p.price, cfg.markupPct);
}

// ── Customer accounts ──────────────────────────────────────────
// Every Sales App outlet with a mobile number gets a shop login: the number
// is the username (an internal e-mail is built from it). Nobody knows its
// first password: the customer sets one with a WhatsApp login code
// (shop-login.js). mustChangePassword = not set up by the customer yet.
const CUSTOMER_EMAIL_DOMAIN = 'customer.stfreshmart.my';

const { LOC } = require('./countries');
/**
 * A mobile number in the company's country as international digits
 * (Malaysia: 60XXXXXXXXX), or '' when it is not one.
 * @param {string} phone
 * @return {string}
 */
function normalizePhone(phone) {
  return LOC.phone(phone);
}
const customerEmail = (digits) => `${digits}@${CUSTOMER_EMAIL_DOMAIN}`;
const customerUid = (digits) => `m${digits}`;

/**
 * Shop users/{uid} fields for an outlet's customer account. An account
 * shared by several outlets with one number keeps them all.
 * @param {object} outlet Sales App outlet (with id).
 * @param {object|null} cur Existing shop user doc.
 * @param {string} nowIso
 * @return {object}
 */
function customerUserDoc(outlet, cur, nowIso) {
  const ids = new Set([...(cur && Array.isArray(cur.erpOutletIds) ? cur.erpOutletIds : []), String(outlet.id)]);
  const doc = {
    role: (cur && cur.role) || 'customer',
    active: cur && cur.active === false ? false : true,
    name: String(outlet.name || (cur && cur.name) || '').slice(0, 120),
    phone: normalizePhone(outlet.phone),
    erpOutletId: (cur && cur.erpOutletId) || String(outlet.id),
    erpOutletIds: [...ids],
    erpManaged: true,
    updatedAt: nowIso,
  };
  // Wholesale prices for an account whose own outlet is in the Wholesale category.
  if (doc.erpOutletId === String(outlet.id)) doc.priceTier = priceTierFor(outlet);
  if (!cur) {
    doc.createdAt = nowIso;
    doc.mustChangePassword = true;
  }
  // A business that signed up on the shop: now an outlet, so customer prices.
  if (cur && cur.signupPending === true) doc.signupPending = false;
  // The account's own outlet: the link to its customer portal (orders,
  // deliveries, invoices, balance), shown to the customer when logged in.
  const url = portalUrl(outlet.portalToken);
  if (url && doc.erpOutletId === String(outlet.id)) doc.portalUrl = url;
  return doc;
}

/** The website price list an outlet's account uses: 'wholesale' or 'member'. */
function priceTierFor(outlet) {
  return String((outlet && (outlet.category || outlet.type)) || '').toLowerCase() === 'wholesale' ? 'wholesale' : 'member';
}

const PORTAL_BASE = 'https://sales.stfreshmart.my/customer?t=';
/** The customer portal link for an outlet's token ('' when it has none). */
function portalUrl(token) {
  return /^[a-f0-9]{32}$/.test(String(token || '')) ? PORTAL_BASE + token : '';
}

// ── Which salesman looks after a shop customer ─────────────────
/**
 * The salesman an outlet belongs to (same order of fields as the app).
 * @param {object|null} outlet
 * @return {string} user id or ''
 */
function outletSalesmanId(outlet) {
  return (outlet && (outlet.assignedRepId || outlet.assignedTo || outlet.repId || outlet.createdBy)) || '';
}

/**
 * Outlets by normalised mobile number.
 * @param {object[]} outlets with id
 * @return {Map<string, object[]>}
 */
function outletPhoneIndex(outlets) {
  const idx = new Map();
  for (const o of outlets) {
    const d = normalizePhone(o.phone);
    if (!d) continue;
    if (!idx.has(d)) idx.set(d, []);
    idx.get(d).push(o);
  }
  return idx;
}

/**
 * A guest's phone number matched to an outlet. Several outlets with the
 * number count as a match only when they all have the same salesman.
 * @param {Map<string, object[]>} idx
 * @param {string} phone
 * @return {{outlet: object, salesmanId: string, others: number}|null}
 */
function matchOutletByPhone(idx, phone) {
  const list = idx.get(normalizePhone(phone)) || [];
  if (!list.length) return null;
  const reps = new Set(list.map(outletSalesmanId));
  if (reps.size !== 1) return null;
  return {outlet: list[0], salesmanId: [...reps][0], others: list.length - 1};
}

/**
 * The website's Excel import can set a visitor price that differs from the
 * ERP's (retailPriceSetInShop). The sync then keeps that price instead of
 * overwriting it; everything else still follows the ERP.
 * @param {object} next From shopProduct.
 * @param {object|null} cur Current shop product.
 * @return {object}
 */
function keepShopPrice(next, cur) {
  if (!cur || cur.retailPriceSetInShop !== true || !(n(cur.retailPrice) > 0)) return next;
  return {...next, retailPrice: r2(n(cur.retailPrice)), status: 'active'};
}

/** What a shop product the ERP no longer has becomes (kept for old orders). */
const removedShopProduct = (nowIso) => ({status: 'hidden', stock: 0, erpSyncedAt: nowIso});

/**
 * True when nothing the shop shows would change (skips needless writes,
 * which would also wake the shop's own listeners).
 * @param {object|null} cur Current shop product.
 * @param {object} next
 * @return {boolean}
 */
function sameShopProduct(cur, next) {
  if (!cur) return false;
  return Object.keys(next).every((k) => k === 'erpSyncedAt' || JSON.stringify(cur[k]) === JSON.stringify(next[k]));
}

/**
 * Shop orders not in the ERP yet still hold shop stock that the ERP does not
 * know about; the synced stock must leave it out or it would be sold twice.
 * @param {object[]} shopOrders
 * @return {Object<string, number>} pieces by shop SKU
 */
function pendingShopReservations(shopOrders) {
  const out = {};
  for (const o of shopOrders) {
    if (o.erpOrderId || o.status === 'Cancelled' || o.status === 'Delivered') continue;
    if (o.stockReserved !== true && o.stockDeducted !== true) continue;
    for (const it of (Array.isArray(o.items) ? o.items : [])) {
      const sku = String(it.sku || '').trim().toUpperCase();
      // Carton lines record the pieces they hold.
      if (sku) out[sku] = (out[sku] || 0) + Math.max(0, n(it.byCarton === true ? it.pieces : it.qty));
    }
  }
  return out;
}

/**
 * Should this shop order be brought into the ERP? Only new orders (placed
 * after the link was switched on), not yet imported and not cancelled.
 * @param {object} o Shop order.
 * @param {object} cfg
 * @return {boolean}
 */
const ONLINE_PAY_WAIT_MS = 2 * 3600 * 1000;
function shouldImport(o, cfg) {
  if (!cfg.enabled || cfg.ordersEnabled === false) return false;
  if (o.erpOrderId || o.status === 'Cancelled') return false;
  if (!Array.isArray(o.items) || !o.items.length) return false;
  const created = toMillis(o.createdAt);
  // Paying online: wait for the payment, at most 2 hours (then it comes in
  // marked to collect on delivery).
  if (o.payment && o.payment.method === 'online' && o.payment.status !== 'paid'
    && created && Date.now() - created < ONLINE_PAY_WAIT_MS) return false;
  const since = cfg.ordersSince ? Date.parse(cfg.ordersSince) : 0;
  return !(since && created && created < since);
}

function toMillis(v) {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v === 'string') return Date.parse(v) || 0;
  if (typeof v._seconds === 'number') return v._seconds * 1000;
  return 0;
}

const myDate = (ms) => LOC.dayStr(new Date(ms)); // the company's calendar day

/**
 * The Sales App order for a shop order. It has no outlet: the shop
 * customer's name, phone and address travel on the order itself.
 * @param {object} p
 * @param {string} p.shopOrderId
 * @param {object} p.order Shop order.
 * @param {Object<string, object>} p.shopProducts shop products by SKU (for erpProductId).
 * @param {number} p.nowMs
 * @param {object|null} [p.outlet] The customer's Sales App outlet (registered customers).
 * @param {object|null} [p.salesman] {id, name, by: 'account'|'phone', outletId, outletName}: who looks
 *   after this customer. Shown on the order only; it is not the order's creator, so it does not
 *   count in that salesman's sales.
 * @return {object}
 */
/** How the customer said they pay, for the order's notes ('' for older orders). */
function shopPayment(p) {
  if (!p || typeof p !== 'object') return '';
  if (p.method === 'qr') return `Payment: DuitNow QR, ref ${String(p.ref || '').slice(0, 60)} (check it)`;
  if (p.method === 'online') return p.status === 'paid'
    ? `Payment: PAID online (Billplz${p.billId ? ' ' + String(p.billId).slice(0, 40) : ''})`
    : 'Payment: online payment NOT completed, collect on delivery';
  if (p.method === 'credit') return 'Payment: paid in full from account credit';
  return p.method === 'cod' ? 'Payment: cash on delivery' : '';
}

/**
 * Who ordered, when a buyer of a business account placed it (the shop's
 * functions/buyers.js): their name and number, and the owner's approval.
 * @param {object} o shop order
 * @return {string}
 */
function shopBuyerNote(o) {
  const b = o && o.buyer;
  if (!b || typeof b !== 'object') return '';
  const who = String(b.name || '').slice(0, 80) || String(b.phone || '');
  if (!who) return '';
  const phone = b.name && b.phone ? ` (${String(b.phone).slice(0, 20)})` : '';
  return `Ordered by buyer: ${who}${phone}${o.approvalId ? ', approved by the owner' : ''}`;
}

function appOrderFromShop({shopOrderId, order: o, shopProducts = {}, nowMs, outlet = null, salesman = null}) {
  const c = o.customer || {};
  const d = o.delivery || {};
  const pickup = o.method === 'SELF PICKUP';
  const address = pickup ? 'Self pickup' : [d.address, d.city, d.postcode, d.state].filter(Boolean).join(', ');
  // A product bought by the piece and by the carton is one ERP line
  // (ctnQty + pcsQty), as the Sales App makes them.
  const bySku = new Map();
  for (const it of (o.items || [])) {
    const sku = String(it.sku || '').trim().toUpperCase();
    if (!bySku.has(sku)) bySku.set(sku, {pcs: null, ctn: null});
    const g = bySku.get(sku);
    const key = it.byCarton === true ? 'ctn' : 'pcs';
    // Two lines of one kind (older orders could repeat a SKU): add them up.
    g[key] = g[key] ? {...g[key], qty: n(g[key].qty) + n(it.qty)} : it;
  }
  const items = [...bySku.entries()].map(([sku, g]) => {
    const sp = shopProducts[sku] || {};
    const first = g.pcs || g.ctn;
    const base = {
      // The ERP's own SKU and name, so its stock record is found.
      pid: sp.erpProductId || '', name: String(sp.name || first.name || sku),
      sku: sp.erpSku != null ? sp.erpSku : (sku.startsWith('ERP-') ? '' : sku),
    };
    const pcsQty = g.pcs ? Math.max(0, n(g.pcs.qty)) : 0;
    if (!g.ctn) {
      const price = n(g.pcs.price);
      return {...base, qty: pcsQty, pcsQty, ctnQty: 0, ctnSize: 1, unit: String(g.pcs.unit || 'pcs').toLowerCase(),
        price, _lineTotal: r2(pcsQty * price)};
    }
    const ctnQty = Math.max(0, n(g.ctn.qty));
    const ctnSize = Math.max(1, Math.floor(n(g.ctn.ctnSize)) || 1);
    const ctnPrice = n(g.ctn.price);
    const price = g.pcs ? n(g.pcs.price) : r2(ctnPrice / ctnSize);
    const unit = String((g.pcs && g.pcs.unit) || sp.unit || 'pcs').toLowerCase();
    return {...base, qty: ctnQty * ctnSize + pcsQty, pcsQty, ctnQty, ctnSize, unit, price, ctnPrice,
      qtyDisplay: pcsQty ? `${ctnQty}ctn+${pcsQty}pcs` : `${ctnQty}ctn`,
      _ctnTotal: r2(ctnQty * ctnPrice), _pcsTotal: r2(pcsQty * price), _lineTotal: r2(ctnQty * ctnPrice + pcsQty * price)};
  });
  // A voucher, and shop offers (ERP → Shop offers: quantity steps, mix and
  // match), come as one approved discount: the subtotal is the goods, the
  // total what the customer pays.
  const disc = o.discount && n(o.discount.amount) > 0 ? o.discount : null;
  const offers = o.offers && n(o.offers.amount) > 0 ? o.offers : null;
  const offerList = offers && Array.isArray(offers.applied) ? offers.applied : [];
  // Loyalty points spent at the shop (stfreshmart functions/loyalty.js): part of the same discount.
  const pts = o.points && n(o.points.value) > 0 ? {used: Math.floor(n(o.points.used)), value: r2(n(o.points.value))} : null;
  const anyOff = !!(disc || offers || pts);
  // The shop's delivery fee (by postcode area, free above an amount) is in the
  // shop total; here it is a charge of its own (UrgentDelivery.shopFeeOf),
  // so the goods total stays the goods.
  const fee = o.deliveryFee && n(o.deliveryFee.amount) > 0 ? r2(n(o.deliveryFee.amount)) : 0;
  const subtotal = r2(anyOff ? n(o.subtotal) || items.reduce((s, it) => s + it._lineTotal, 0)
    : (n(o.total) ? n(o.total) - fee : 0) || items.reduce((s, it) => s + it._lineTotal, 0));
  // What to do when an item is out of stock, as the customer chose at checkout.
  const SUB = {similar: 'replace with similar', call: 'call first', refund: 'leave out'};
  const subs = (o.items || []).filter((it) => SUB[it.substitute])
    .map((it) => `${String(it.name || it.sku || '').slice(0, 60)}: ${SUB[it.substitute]}`);
  const subText = [...new Set(subs)].join('; ');
  const off = r2((disc ? n(disc.amount) : 0) + (offers ? n(offers.amount) : 0) + (pts ? pts.value : 0));
  const total = anyOff ? r2(Math.max(0, subtotal - off)) : subtotal;
  const offerText = offerList.map((x) => `${String(x.name || 'Offer').slice(0, 60)} (${String(x.label || '').slice(0, 30)})`).join(', ');
  const when = [d.date, d.time].filter(Boolean).join(' ');
  const created = toMillis(o.createdAt) || nowMs;
  const nowIso = new Date(nowMs).toISOString();
  return clean({
    id: 'WEB-' + String(shopOrderId).slice(0, 10).toUpperCase(),
    source: 'shop',
    shopOrderId,
    // A registered customer's order goes on their outlet's account.
    outletId: outlet ? String(outlet.id) : '',
    outletName: outlet ? String(outlet.name || '') : '🛒 ' + String(c.name || 'Online customer').slice(0, 120),
    zoneId: outlet && (outlet.zoneId || outlet._zoneId) || undefined,
    customer: {name: String(c.name || ''), phone: String(c.phone || ''), company: String(c.company || ''), email: String(c.email || '')},
    deliveryMethod: o.method || '',
    deliveryAddress: address,
    deliveryDate: d.date || undefined,
    // The time slot the customer chose (the shop puts its label in time).
    deliverySlot: d.slot && d.time ? String(d.time).slice(0, 20) : undefined,
    shopDeliveryFee: fee || undefined,
    shopDeliveryZone: fee && o.deliveryFee.zone ? String(o.deliveryFee.zone).slice(0, 60) : undefined,
    // ⚡ Urgent: rented transport, the charge is quoted to the customer (js/urgent-delivery.js).
    urgent: /URGENT/i.test(String(o.method || '')) ? true : undefined,
    urgentReason: /URGENT/i.test(String(o.method || '')) && d.reason ? String(d.reason).slice(0, 200) : undefined,
    urgentNeededBy: /URGENT/i.test(String(o.method || '')) && /^\d{4}-\d{2}-\d{2}$/.test(String(d.date || ''))
      ? String(d.date) + (/^\d{2}:\d{2}$/.test(String(d.time || '')) ? 'T' + d.time : '') : undefined,
    items,
    requestedItems: [],
    subtotal,
    total,
    payTerms: 'COD',
    // Paid partly or fully from account credit at the shop (functions/shop-credit.js):
    // the outlet's balance counts it, so only toPay is left to collect.
    // Paid online, or in full from account credit, before delivery: the
    // credit-limit and overdue checks do not hold it (functions/shop-credit.js).
    prepaid: o.payment && (o.payment.method === 'online' || o.payment.method === 'credit') && o.payment.status === 'paid' ? true : undefined,
    creditApplied: n(o.creditApplied) > 0 ? r2(n(o.creditApplied)) : undefined,
    toPay: n(o.creditApplied) > 0 ? r2(n(o.toPay)) : undefined,
    date: myDate(created),
    status: 'Confirmed',
    notes: ['Online shop order', pickup ? `Pickup by ${d.collector || c.name || ''}${d.collectorPhone ? ' (' + d.collectorPhone + ')' : ''}` : '',
      when ? 'When: ' + when : '', d.instructions || d.notes || '', `Phone: ${c.phone || ''}`, shopPayment(o.payment),
      shopBuyerNote(o),
      n(o.creditApplied) > 0 ? `Paid from account credit: ${r2(n(o.creditApplied)).toFixed(2)} · ${n(o.toPay) > 0 ? 'collect ' + r2(n(o.toPay)).toFixed(2) : 'nothing to collect'}` : '',
      disc ? `Voucher ${String(disc.code || '')}: -${r2(n(disc.amount)).toFixed(2)}` : '',
      offers ? `Shop offer ${offerText}: -${r2(n(offers.amount)).toFixed(2)}` : '',
      pts ? `Loyalty points: ${pts.used} points = -${pts.value.toFixed(2)}` : '',
      fee ? `Delivery fee${o.deliveryFee.zone ? ' (' + String(o.deliveryFee.zone).slice(0, 60) + ')' : ''}: ${fee.toFixed(2)}` : '',
      o.deliveryFee && o.deliveryFee.free ? 'Free delivery' : '',
      subText ? `If out of stock: ${subText.slice(0, 400)}` : ''].filter(Boolean).join(' · '),
    outletRepId: salesman && salesman.id ? salesman.id : undefined,
    outletRepName: salesman && salesman.name ? salesman.name : undefined,
    repMatchedBy: salesman && salesman.id ? salesman.by : undefined,
    matchedOutletId: salesman && salesman.by === 'phone' ? salesman.outletId : undefined,
    matchedOutletName: salesman && salesman.by === 'phone' ? salesman.outletName : undefined,
    createdBy: '',
    createdByName: 'Online shop', repName: 'Online shop',
    approvedBy: '', approvedByName: 'Online shop', approvedAt: nowIso,
    erpSynced: false, erpHeld: false, creditHold: null,
    discount: anyOff ? (pts ? {
      // With loyalty points: each part named, with its amount.
      type: [disc ? 'voucher' : '', offers ? 'offer' : '', 'points'].filter(Boolean).join('+'),
      code: disc ? String(disc.code || '').slice(0, 30) : '',
      label: [disc ? String(disc.label || '') : '', offers ? offerText : '', `${pts.used} loyalty points`].filter(Boolean).join(' + ').slice(0, 120),
      amount: off, status: 'approved', approvedBy: '',
      approvedByName: disc || offers ? 'Online shop discount and loyalty points' : 'Online shop loyalty points', approvedAt: nowIso,
      pointsUsed: pts.used, pointsAmount: pts.value,
      ...(disc ? { voucherAmount: r2(n(disc.amount)) } : {}),
      ...(offers ? { offerAmount: r2(n(offers.amount)) } : {}),
    } : {
      type: disc && offers ? 'voucher+offer' : disc ? 'voucher' : 'shop_offer',
      code: disc ? String(disc.code || '').slice(0, 30) : '',
      label: [disc ? String(disc.label || '') : '', offers ? offerText : ''].filter(Boolean).join(' + ').slice(0, 120),
      amount: off, status: 'approved', approvedBy: '',
      approvedByName: disc && offers ? 'Online shop voucher and offer' : disc ? 'Online shop voucher' : 'Online shop offer', approvedAt: nowIso,
      ...(disc && offers ? { voucherAmount: r2(n(disc.amount)), offerAmount: r2(n(offers.amount)) } : {}),
    }) : null,
  });
}

// Sales App status → shop status (the shop's own steps).
const SHOP_STATUS = {
  'Pending': 'Accepted', 'Confirmed': 'Accepted', 'Assigned': 'Preparing',
  'In Transit': 'Out For Delivery', 'Delivered': 'Delivered', 'Failed': 'Ready', 'Cancelled': 'Cancelled',
};

/**
 * Patch for the shop order when its ERP order moves on, or null.
 * @param {object} appOrder
 * @param {object} shopOrder
 * @return {object|null}
 */
function shopStatusPatch(appOrder, shopOrder) {
  const to = SHOP_STATUS[appOrder.status];
  if (!to || to === shopOrder.status) return null;
  const patch = {status: to, erpStatus: appOrder.status};
  if (appOrder.status === 'Failed') patch.erpNote = appOrder.failureReason || appOrder.failReason || 'Delivery missed — will be rescheduled';
  if (appOrder.status === 'Cancelled') patch.cancellationReason = appOrder.cancelReason || 'Cancelled by the store';
  if (appOrder.status === 'Delivered' && Array.isArray(appOrder.deliveredItems)) {
    patch.deliveredItems = appOrder.deliveredItems.map((it) => ({name: it.name || '', sku: it.sku || '', qty: n(it.qty)}));
    if (appOrder.deliveredTotal != null) patch.deliveredTotal = n(appOrder.deliveredTotal);
  }
  return patch;
}

/**
 * Urgent delivery quote → the shop order (`urgent`), so Track your order and
 * the shop's admin show it. Null for a normal order or when nothing changed.
 * Only what the customer may see: state, charge, transporter (never the rental cost).
 * @param {object} appOrder
 * @param {object} shopOrder
 * @return {object|null}
 */
function shopUrgentPatch(appOrder, shopOrder) {
  const state = URG.stateOf(appOrder);
  if (!state) return null;
  const urgent = {
    state,
    charge: Math.max(0, r2(n(appOrder.urgentCharge))),
    transporter: String(appOrder.urgentTransporter || ''),
    at: String(appOrder.urgentSentAt || appOrder.urgentRespondedAt || appOrder.urgentQuotedAt || ''),
  };
  const cur = (shopOrder && shopOrder.urgent) || {};
  if (cur.state === urgent.state && n(cur.charge) === urgent.charge && (cur.transporter || '') === urgent.transporter) return null;
  return {urgent};
}

/**
 * Whether the app order moved in a way the shop order should hear about.
 * @param {object} before
 * @param {object} after
 * @return {boolean}
 */
function shopNeedsUpdate(before, after) {
  if (before.status !== after.status) return true;
  return ['urgentState', 'urgentCharge', 'urgentTransporter'].some((k) => before[k] !== after[k]);
}

module.exports = {
  shopUrgentPatch, shopNeedsUpdate,
  barcodesOf,
  guestPrice,
  keepShopPrice,
  DEFAULT_CONFIG, SHOP_URL, shopSku, shopPrice, memberPrice, CUSTOMER_EMAIL_DOMAIN, portalUrl, PORTAL_BASE,
  normalizePhone, customerEmail, customerUid, customerUserDoc,
  outletSalesmanId, outletPhoneIndex, matchOutletByPhone, availableStock, shopProduct, removedShopProduct, sameShopProduct,
  pendingShopReservations, shouldImport, appOrderFromShop, shopBuyerNote, shopStatusPatch, SHOP_STATUS, toMillis,
  TIERS, cartonSize, cartonOnlyFor, appCtnPrice, guestCtnPrice, memberCtnPrice, wholesalePrice, wholesaleCtnPrice,
  cleanSlabs, tierSlabs, priceListDocs, withVisitorSlabs, priceListUpdate, priceTierFor,
};
