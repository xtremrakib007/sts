// ═══════════════════════════════════════════════════════════════
// RsPOS link: the outlet till (RsPOS, its own Firebase project) sells
// from the ERP's stock.
//
//   ERP → RsPOS  products, barcodes, prices and the stock the ERP can still
//                sell (on hand − reserved), into the RsPOS company's
//                products. The ERP is the only stock count; goods are
//                received, adjusted and counted in the ERP.
//   RsPOS → ERP  every RsPOS sale and refund (its inventoryMovements of type
//                'sale' / 'refund') becomes an ERP stock-ledger movement
//                ('pos_sale' / 'pos_refund'), exactly once; so do goods set
//                aside on layby, a cancelled layby and a return without a
//                receipt ('pos_layby' / 'pos_layby_cancel' / 'pos_return').
//
// Pure logic, tested in tests/rspos-link.test.js; the functions that read and
// write both projects are in index.js. Settings: stsb_config/rsposLink
// (ERP → Settings → RsPOS).
// ═══════════════════════════════════════════════════════════════
'use strict';

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(n(v) * 100) / 100;
const r3 = (v) => Math.round(n(v) * 1000) / 1000;
const key = (v) => String(v || '').trim().toLowerCase();

const DEFAULT_CONFIG = {
  enabled: false,
  projectId: 'rs-pos-sls',
  // The RsPOS company (companies/{id} in the RsPOS project).
  companyId: '',
  // The RsPOS branch whose shelf count is the ERP's stock ('' = the company's home branch).
  branchId: '',
  // Till price = Sales App price + this markup % (a product's own posPrice wins).
  markupPct: 0,
  // RsPOS's web address, for "Open RsPOS" (one login). Set by the SaaS deploy.
  appUrl: '',
};

// RsPOS movements that change the ERP's stock. Goods received, adjustments,
// stock takes and supplier returns are done in the ERP instead.
const POS_TYPES = {
  sale: {type: 'pos_sale', sign: -1, label: 'Sold at outlet (POS)'},
  refund: {type: 'pos_refund', sign: 1, label: 'Outlet refund (POS)'},
  // Goods set aside on layby leave stock when the layby is made (the sale
  // that collects them later moves no stock), and come back if it is cancelled.
  layby: {type: 'pos_layby', sign: -1, label: 'Set aside on layby (POS)'},
  layby_cancel: {type: 'pos_layby_cancel', sign: 1, label: 'Layby cancelled (POS)'},
  return_no_receipt: {type: 'pos_return', sign: 1, label: 'Returned without a receipt (POS)'},
};

/** The link settings, with defaults and the obvious mistakes caught. */
function linkConfig(raw) {
  const c = {...DEFAULT_CONFIG, ...(raw || {})};
  c.companyId = String(c.companyId || '').trim();
  c.projectId = String(c.projectId || '').trim() || DEFAULT_CONFIG.projectId;
  c.branchId = String(c.branchId || '').trim();
  c.markupPct = Math.max(0, n(c.markupPct));
  c.appUrl = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(String(c.appUrl || '').replace(/\/$/, '')) ? String(c.appUrl).replace(/\/$/, '') : '';
  return c;
}

/** Why the link cannot run, or '' when it can. */
function linkProblem(c) {
  if (!c.enabled) return 'off';
  if (!/^[a-z][a-z0-9-]{4,29}$/.test(c.projectId)) return 'RsPOS project id is not valid';
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(c.companyId)) return 'Enter the RsPOS company id';
  return '';
}

// ───────── One login: "Open RsPOS" from the ERP / Sales App ─────────
// The ERP writes a one-time ticket to the RsPOS project (ssoTickets/{ticket});
// RsPOS's redeemSsoTicket (RsPOS2/functions/sso.js) swaps it for a sign-in
// as the RsPOS member with the same email (or the owner, for super_admin).
const SSO_TTL_MS = 2 * 60 * 1000;

/** Why "Open RsPOS" cannot work, or ''. */
function ssoProblem(c) {
  const p = linkProblem(c);
  if (p) return p === 'off' ? 'RsPOS is not linked to this ERP' : p;
  if (!c.appUrl) return 'RsPOS web address is not set (ERP → Settings → RsPOS)';
  return '';
}

/** The ticket written to RsPOS. */
function ssoTicketDoc(uid, u, c, now, project = '') {
  return {
    companyId: c.companyId,
    stsbUid: String(uid),
    stsbProject: String(project || ''),
    email: String((u && u.email) || '').trim().toLowerCase().slice(0, 200),
    name: String((u && (u.name || u.email)) || '').slice(0, 120),
    stsbRole: String((u && u.role) || ''),
    createdAtMs: now,
    expiresAtMs: now + SSO_TTL_MS,
  };
}

/** Where the browser goes: the ticket in the URL fragment (never sent to a server). */
const ssoUrl = (c, ticket) => `${c.appUrl}/sso#t=${ticket}`;

/** The RsPOS product document id for an ERP product. */
const posProductId = (p) => `erp_${String(p.id || '').replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 120);

/** The ERP stock record behind a product: same SKU, else same name. */
function invFor(p, invIndex) {
  return invIndex.bySku[key(p.sku)] || invIndex.byName[key(p.name)] || '';
}

/** Whole pieces the ERP can still sell: on hand − reserved, never below 0. Marked out of stock → 0. */
function sellable(p, inv) {
  if (p && p.stockStatus === 'out_of_stock') return 0;
  if (!inv) return Math.max(0, Math.floor(n(p && p.stockQty)));
  return Math.max(0, Math.floor(n(inv.qty) - n(inv.reservedQty)));
}

/** Till price: the product's own posPrice, else the Sales App price + markup. */
function tillPrice(p, cfg) {
  if (n(p.posPrice) > 0) return r2(p.posPrice);
  return r2(Math.max(0, n(p.price)) * (1 + Math.max(0, n(cfg.markupPct)) / 100));
}

/**
 * The fields the ERP owns on the RsPOS product. RsPOS keeps its own tax
 * category, quick key, variants, member/wholesale prices and so on. A product
 * whose price the outlet locked (priceLocked) keeps its till price.
 * @param {object} p Sales App product (with id).
 * @param {object|null} inv Its ERP stock record (with id).
 * @param {object} cfg Link settings.
 * @param {string} branch The RsPOS branch that holds the ERP's stock.
 * @param {object|null} cur The RsPOS product now (null for a new one).
 * @return {object}
 */
function posProduct(p, inv, cfg, branch, cur) {
  const stock = sellable(p, inv);
  const price = tillPrice(p, cfg);
  const out = {
    name: String(p.name || '').slice(0, 200),
    sku: String(p.sku || '').slice(0, 100),
    category: String(p.category || '').slice(0, 100),
    unit: String(p.unit || 'pcs').toLowerCase().slice(0, 30),
    costPrice: r2(inv ? (n(inv.avgCost) || n(inv.costPrice)) : n(p.costPrice)),
    stockQty: stock,
    branchStock: {[branch]: stock},
    isActive: price > 0 && p.stockStatus !== 'discontinued',
    erpLinked: true,
    erpProductId: String(p.id || ''),
    erpInvId: inv ? String(inv.id || '') : '',
  };
  if (inv && inv.barcode) out.barcode = String(inv.barcode).slice(0, 64);
  if (!(cur && cur.priceLocked)) out.price = price;
  if (typeof p.photo === 'string' && /^https:\/\//.test(p.photo)) out.imageUrl = p.photo;
  return out;
}

/** True when the RsPOS product already holds everything the ERP would write. */
function samePosProduct(cur, next) {
  if (!cur) return false;
  return Object.keys(next).every((k) => JSON.stringify(cur[k]) === JSON.stringify(next[k]));
}

/**
 * The ERP stock record an RsPOS movement draws on: the product's ERP link,
 * else the same SKU / barcode / name.
 * @param {object} posProd The RsPOS product of the movement.
 * @param {{bySku: object, byName: object}} invIndex
 * @param {Object<string, object>} invById
 * @return {string}
 */
function invForPosProduct(posProd, invIndex, invById) {
  if (!posProd) return '';
  if (posProd.erpInvId && invById[posProd.erpInvId]) return posProd.erpInvId;
  const bySku = invIndex.bySku[key(posProd.sku)];
  if (bySku) return bySku;
  const code = key(posProd.barcode);
  if (code) {
    const hit = Object.values(invById).find((v) => key(v.barcode) === code);
    if (hit) return hit.id;
  }
  return invIndex.byName[key(posProd.name)] || '';
}

/**
 * The ERP posting for one RsPOS movement, or {skip} when it does not move ERP
 * stock. The outlet has already sold or taken back the goods, so the ERP
 * records it even if its own count goes below zero (a shortage to look into).
 * @param {object} p
 * @param {object} p.movement RsPOS inventoryMovements doc.
 * @param {string} p.movementId
 * @param {object} p.inventory ERP stock record (with id).
 * @param {object} p.cfg Link settings.
 * @param {string} p.nowIso
 * @return {{skip: string}|{inventoryPatch: object, entry: object}}
 */
function posPosting({movement: m, movementId, inventory: inv, cfg, nowIso}) {
  const t = POS_TYPES[m && m.type];
  if (!t) return {skip: `not a till movement the ERP counts (${(m && m.type) || 'unknown'})`};
  if (m.companyId && cfg.companyId && m.companyId !== cfg.companyId) return {skip: 'another RsPOS company'};
  const units = Math.abs(n(m.qtyChange));
  if (!(units > 0)) return {skip: 'no quantity'};
  if (!inv) return {skip: 'no matching ERP stock item'};
  const delta = r3(t.sign * units);
  const qtyBefore = n(inv.qty);
  const cost = n(inv.avgCost) || n(inv.costPrice);
  return {
    inventoryPatch: {qty: r3(qtyBefore + delta), lastMovementAt: nowIso},
    entry: {
      invId: inv.id, sku: inv.sku || '', name: inv.name || '',
      type: t.type, label: t.label,
      qty: delta, qtyBefore, qtyAfter: r3(qtyBefore + delta),
      unitCost: r2(cost), value: r2(delta * cost), avgCostAfter: cost,
      ref: String(m.saleId || movementId || ''), reason: '',
      source: 'rspos', rsposCompanyId: cfg.companyId, rsposMovementId: String(movementId || ''),
      rsposBranchId: String(m.branchId || ''),
      requestedBy: 'rspos', requestedByName: 'RsPOS', at: nowIso,
    },
  };
}

/** The id of the ERP record that makes a movement count once. */
const postedId = (companyId, movementId) => `${String(companyId).replace(/[^A-Za-z0-9_-]/g, '_')}_${String(movementId).replace(/[^A-Za-z0-9_-]/g, '_')}`.slice(0, 1400);

/** Equal-length, constant-time comparison for the link secret. */
function sameSecret(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (!x.length || x.length !== y.length) return false;
  return require('crypto').timingSafeEqual(x, y);
}

module.exports = {
  DEFAULT_CONFIG, POS_TYPES, linkConfig, linkProblem, posProductId, invFor, sellable, tillPrice,
  posProduct, samePosProduct, invForPosProduct, posPosting, postedId, sameSecret,
  SSO_TTL_MS, ssoProblem, ssoTicketDoc, ssoUrl,
};
