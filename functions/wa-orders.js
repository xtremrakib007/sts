// ═══════════════════════════════════════════════════════════════
// WhatsApp orders: customers browse the company's WhatsApp catalogue, tap
// "Add to cart" and send the cart; it becomes a Sales App order (source
// 'whatsapp', WA-…) that the ERP reserves, invoices and delivers from the
// same stock as every other channel.
//
// Two connections, chosen in ERP → Settings → WhatsApp orders:
//   'cloud'  Meta's official WhatsApp Cloud API: the ERP keeps the catalogue
//            (Commerce Manager) up to date and receives carts on a webhook.
//   'web'    the unofficial WhatsApp Web sender (wa-sender/): the sender keeps
//            the WhatsApp Business app catalogue up to date from waCatalog
//            and writes incoming carts and messages to waInbox.
//
// Prices always come from the ERP (the catalogue price is only what the
// customer sees). Pure logic, tested in tests/wa-orders.test.js.
// ═══════════════════════════════════════════════════════════════
'use strict';
const { LOC } = require('./countries');

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(n(v) * 100) / 100;
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const key = (v) => String(v || '').trim().toLowerCase();

const DEFAULT_CONFIG = {
  enabled: false,
  // 'web' (unofficial sender), 'cloud' (official API) or 'both'.
  mode: 'web',
  // Catalogue / order price = Sales App price + this markup % (a product's own waPrice wins).
  markupPct: 0,
  // Numbers that are not an outlet can order (as a new customer for staff to confirm).
  anyone: true,
  // Sent to anyone who messages the number (with the catalogue link), at most once a day each.
  welcome: 'Hello! 👋 Tap the catalogue below, add what you need to the cart and send it to us. We will confirm your order here.',
  // Official API: the WhatsApp phone number id and the Commerce Manager catalogue id.
  cloud: {phoneNumberId: '', catalogId: ''},
  // Shown in replies: wa.me/c/<number> opens the catalogue.
  catalogPhone: '',
};

function waConfig(raw) {
  const c = {...DEFAULT_CONFIG, ...(raw || {})};
  c.mode = ['web', 'cloud', 'both'].includes(c.mode) ? c.mode : 'web';
  c.markupPct = Math.max(0, n(c.markupPct));
  c.cloud = {...DEFAULT_CONFIG.cloud, ...(raw && raw.cloud || {})};
  c.catalogPhone = String(c.catalogPhone || '').replace(/\D/g, '');
  return c;
}
const usesCloud = (c) => c.enabled && (c.mode === 'cloud' || c.mode === 'both');
const usesWeb = (c) => c.enabled && (c.mode === 'web' || c.mode === 'both');

/** Catalogue id for an ERP product: its SKU (upper case), or ERP-<id>. Same as the online shop. */
function retailerId(p) {
  const sku = String(p.sku || '').trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
  return (sku || ('ERP-' + String(p.id || '').toUpperCase().replace(/[^A-Z0-9._-]/g, '-'))).slice(0, 100);
}

/** WhatsApp price: the product's own waPrice, else the Sales App price + markup. */
function waPrice(p, cfg) {
  if (n(p.waPrice) > 0) return r2(p.waPrice);
  return r2(Math.max(0, n(p.price)) * (1 + n(cfg.markupPct) / 100));
}

/**
 * One catalogue item as both connections need it.
 * @param {object} p Sales App product (with id).
 * @param {number} stock Pieces the ERP can still sell.
 * @param {object} cfg
 * @return {{retailerId: string, name: string, description: string, price: number, currency: string, available: boolean, imageUrl: string, erpProductId: string}}
 */
function catalogItem(p, stock, cfg) {
  const price = waPrice(p, cfg);
  const show = p.waHidden !== true && p.stockStatus !== 'discontinued';
  return {
    retailerId: retailerId(p),
    name: String(p.name || '').slice(0, 150),
    description: String(p.description || [p.category, p.unit].filter(Boolean).join(' · ')).slice(0, 900),
    price,
    currency: LOC.currency,
    available: show && price > 0 && Math.floor(n(stock)) > 0,
    imageUrl: typeof p.photo === 'string' && /^https:\/\//.test(p.photo) ? p.photo : '',
    erpProductId: String(p.id || ''),
  };
}

/** True when the stored catalogue item already matches. */
function sameItem(cur, next) {
  if (!cur) return false;
  return ['retailerId', 'name', 'description', 'price', 'currency', 'available', 'imageUrl'].every((k) => cur[k] === next[k]);
}

/**
 * The Cloud API catalogue batch request for an item (Graph API
 * /{catalog_id}/items_batch, item_type PRODUCT_ITEM).
 */
function cloudBatchRequest(item, companyName) {
  return {
    method: 'UPDATE',
    data: clean({
      id: item.retailerId,
      title: item.name,
      description: item.description || item.name,
      availability: item.available ? 'in stock' : 'out of stock',
      condition: 'new',
      price: `${item.price.toFixed(2)} ${item.currency}`,
      image_link: item.imageUrl || undefined,
      link: undefined,
      brand: String(companyName || '').slice(0, 100) || undefined,
    }),
  };
}

/**
 * A WhatsApp cart → Sales App order. Lines are matched to ERP products by
 * catalogue id (SKU); quantities are whole pieces; prices are the ERP's.
 * @param {object} p
 * @param {string} p.channel 'cloud' | 'web'
 * @param {string} p.waOrderId WhatsApp's own order / message id.
 * @param {Array<{retailerId: string, qty: number}>} p.lines
 * @param {string} p.phone Customer's number (any format).
 * @param {string} p.name Their WhatsApp name.
 * @param {string} [p.note] Text they sent with the cart.
 * @param {Object<string, object>} p.productsByRetailerId ERP products (with id).
 * @param {object|null} p.outlet The outlet with this number, or null.
 * @param {object|null} p.salesman {id, name} of that outlet's salesman.
 * @param {object} p.cfg
 * @param {Object<string, {price: number}>} [p.customerPrices] productId → the
 *   outlet's price-list price (functions/price-lists.js); the lower price wins
 * @param {number} p.nowMs
 * @return {{order: object|null, unmatched: string[], reason: string}}
 */
function cartToOrder({channel, waOrderId, lines, phone, name, note, productsByRetailerId, outlet, salesman, cfg, customerPrices, nowMs}) {
  const unmatched = [];
  const qty = new Map();
  for (const l of lines || []) {
    const id = String(l.retailerId || '').trim().toUpperCase();
    const q = Math.floor(n(l.qty));
    if (!id || !(q > 0)) continue;
    if (!productsByRetailerId[id]) { unmatched.push(id); continue; }
    qty.set(id, (qty.get(id) || 0) + q);
  }
  if (!qty.size) return {order: null, unmatched, reason: unmatched.length ? 'none of the items is sold any more' : 'empty cart'};
  if (!outlet && !cfg.anyone) return {order: null, unmatched, reason: 'not a customer'};
  const items = [...qty.entries()].map(([id, q]) => {
    const p = productsByRetailerId[id];
    const own = waPrice(p, cfg);
    const cp = customerPrices && customerPrices[String(p.id || '')];
    const price = cp && n(cp.price) > 0 && n(cp.price) < own ? r2(cp.price) : own;
    return {
      pid: String(p.id || ''), name: String(p.name || id), sku: String(p.sku || ''),
      qty: q, pcsQty: q, ctnQty: 0, ctnSize: 1, unit: String(p.unit || 'pcs').toLowerCase(),
      price, _lineTotal: r2(q * price),
      ...(price < own && cp.listName ? {priceList: String(cp.listName).slice(0, 80)} : {}),
    };
  });
  const total = r2(items.reduce((s, it) => s + it._lineTotal, 0));
  const digits = LOC.phone(phone) || String(phone || '').replace(/\D/g, '');
  const nowIso = new Date(nowMs).toISOString();
  const oid = String(waOrderId || nowMs).replace(/[^A-Za-z0-9]/g, '').slice(-10).toUpperCase();
  return {
    unmatched,
    reason: '',
    order: clean({
      id: 'WA-' + oid,
      source: 'whatsapp',
      waChannel: channel,
      waOrderId: String(waOrderId || ''),
      waPhone: digits,
      outletId: outlet ? String(outlet.id) : '',
      outletName: outlet ? String(outlet.name || '') : '💬 ' + (String(name || '').trim() || '+' + digits).slice(0, 120),
      zoneId: outlet && (outlet.zoneId || outlet._zoneId) || undefined,
      customer: {name: String(name || ''), phone: digits},
      // A number that is not an outlet: staff confirm the customer and address first.
      newCustomer: outlet ? undefined : true,
      items,
      requestedItems: [],
      subtotal: total,
      total,
      payTerms: outlet && outlet.paymentType === 'credit' ? 'Credit' : 'COD',
      date: LOC.dayStr(new Date(nowMs)),
      status: outlet ? 'Confirmed' : 'Pending',
      notes: ['WhatsApp order', note ? String(note).slice(0, 300) : '', `Phone: +${digits}`,
        unmatched.length ? `Not sold any more: ${unmatched.join(', ')}` : ''].filter(Boolean).join(' · '),
      outletRepId: salesman && salesman.id ? salesman.id : undefined,
      outletRepName: salesman && salesman.name ? salesman.name : undefined,
      createdBy: '',
      createdByName: 'WhatsApp', repName: 'WhatsApp',
      approvedBy: '', approvedByName: outlet ? 'WhatsApp' : '', approvedAt: outlet ? nowIso : undefined,
      erpSynced: false, erpHeld: false, creditHold: null, discount: null,
    }),
  };
}

/** The reply that confirms a WhatsApp order. */
function orderReply(order, unmatched = []) {
  const lines = order.items.map((it) => `• ${it.qty} × ${it.name} — ${LOC.money(it._lineTotal)}`);
  return [
    order.newCustomer ? `Thank you! We received your order ${order.id}. Our team will call you to confirm your address and delivery.` : `✅ Order ${order.id} received — we will deliver it soon.`,
    '', ...lines, '', `Total: ${LOC.money(order.total)}${order.payTerms === 'COD' ? ' (cash on delivery)' : ''}`,
    unmatched.length ? `\nSome items are no longer sold and were left out: ${unmatched.join(', ')}` : '',
  ].join('\n').trim();
}

/** The welcome reply (with the catalogue link when the number is known). */
function welcomeReply(cfg) {
  const link = cfg.catalogPhone ? `\n\n🛒 Catalogue: https://wa.me/c/${cfg.catalogPhone}` : '';
  return String(cfg.welcome || DEFAULT_CONFIG.welcome).slice(0, 900) + link;
}

/** Whether a number may get the welcome reply again (once a day each). */
function welcomeDue(lastIso, nowMs) {
  const last = Date.parse(lastIso || '');
  return !Number.isFinite(last) || nowMs - last >= 20 * 3600 * 1000;
}

/**
 * Cloud API webhook body → the messages it carries:
 *   {kind: 'order', from, name, waId, lines:[{retailerId, qty, price}], note}
 *   {kind: 'text', from, name, waId}
 * Statuses (sent / delivered / read) and anything else are dropped.
 */
function cloudMessages(body) {
  const out = [];
  for (const entry of (body && body.entry) || []) {
    for (const ch of entry.changes || []) {
      const v = ch.value || {};
      const names = Object.fromEntries((v.contacts || []).map((c) => [c.wa_id, (c.profile && c.profile.name) || '']));
      for (const m of v.messages || []) {
        const base = {from: String(m.from || ''), name: names[m.from] || '', waId: String(m.id || '')};
        if (m.type === 'order' && m.order) {
          out.push({...base, kind: 'order', note: String(m.order.text || ''),
            lines: (m.order.product_items || []).map((it) => ({retailerId: String(it.product_retailer_id || ''), qty: n(it.quantity), price: n(it.item_price)}))});
        } else if (m.type) {
          out.push({...base, kind: 'text'});
        }
      }
    }
  }
  return out;
}

/** X-Hub-Signature-256 check for Cloud API webhooks (HMAC-SHA256 of the raw body with the app secret). */
function cloudSignatureOk(rawBody, header, appSecret) {
  if (!rawBody || !header || !appSecret) return false;
  const crypto = require('crypto');
  const want = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(String(header));
  const b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  DEFAULT_CONFIG, waConfig, usesCloud, usesWeb, retailerId, waPrice, catalogItem, sameItem, cloudBatchRequest,
  cartToOrder, orderReply, welcomeReply, welcomeDue, cloudMessages, cloudSignatureOk, key,
};
