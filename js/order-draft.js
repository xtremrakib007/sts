/**
 * Order drafts, the review screen's sign-off and the proforma — New Order.
 *
 * Pure logic, no Firebase. Used by js/orders.js:
 *  - autosave: every change to an order is kept on the phone, one draft per
 *    outlet (at most MAX_DRAFTS, for KEEP_DAYS days), so a closed app, a
 *    dropped signal or a flat phone never loses an order. Only quantities
 *    and the rep's discounts are kept: prices, promotions and stock are
 *    worked out again when the draft is continued;
 *  - the outlet's sign-off on the review screen: a finger signature and the
 *    name of who signed, or a photo of the shop's stamp;
 *  - the proforma: a quotation-style sheet of the order to send the outlet
 *    before it is placed (not a tax invoice).
 * Tested in tests/order-draft.test.js.
 */
(function (root) {
  'use strict';

  const MAX_DRAFTS = 5;
  const KEEP_DAYS = 2;
  const DAY = 86400000;
  const MAX_IMAGE = 95000;       // characters of a data: URL kept on the order
  const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
  const r2 = (x) => Math.round(x * 100) / 100;
  const qty = (v) => Math.max(0, Math.floor(n(v)));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const key = (uid) => 'stfm_oc_drafts_' + (uid || '');

  /** A saved store, whatever was in localStorage: { drafts: { outletId: draft } }. */
  function load(raw) {
    let s = raw;
    if (typeof raw === 'string') { try { s = JSON.parse(raw); } catch (e) { s = null; } }
    const drafts = s && typeof s === 'object' && s.drafts && typeof s.drafts === 'object' ? s.drafts : {};
    const out = {};
    Object.keys(drafts).forEach((id) => { const d = drafts[id]; if (d && d.outletId === id && Array.isArray(d.lines)) out[id] = d; });
    return { drafts: out };
  }

  const lineOf = (x) => {
    const l = { pid: x.pid, ctnQty: qty(x.ctnQty), pcsQty: qty(x.pcsQty) };
    if (!l.ctnQty && !l.pcsQty && n(x.qty) > 0) l.pcsQty = qty(x.qty);
    const d = x.discount;
    if (d && d.type && n(d.value) > 0) l.discount = { type: d.type, value: n(d.value) };
    return l;
  };

  /**
   * The draft for what is on screen now. items/requests: the order lines.
   * Null when there is nothing to keep (no outlet, or nothing ordered).
   */
  function make({ outletId, outletName, items, requests, notes, deliveryDate, vanSale, savedAt }) {
    const lines = (items || []).filter((x) => x && x.pid && !x.free).map(lineOf).filter((l) => l.ctnQty || l.pcsQty);
    const reqs = (requests || []).filter((x) => x && x.pid).map(lineOf).filter((l) => l.ctnQty || l.pcsQty);
    if (!outletId || (!lines.length && !reqs.length)) return null;
    const total = r2((items || []).filter((x) => x && !x.free).reduce((s, x) => s + n(x._lineTotal != null ? x._lineTotal : n(x.price) * n(x.qty)) - n(x.discount && x.discount.amount), 0));
    return {
      outletId, outletName: outletName || '', lines, requests: reqs,
      notes: String(notes || '').slice(0, 500), deliveryDate: deliveryDate || '', vanSale: !!vanSale,
      total, savedAt: savedAt || Date.now(),
    };
  }

  /** The store with this outlet's draft saved (or removed when null), newest MAX_DRAFTS kept. */
  function put(store, outletId, draft) {
    const drafts = { ...load(store).drafts };
    if (draft) drafts[outletId] = draft; else delete drafts[outletId];
    const keep = Object.values(drafts).sort((a, b) => n(b.savedAt) - n(a.savedAt)).slice(0, MAX_DRAFTS);
    const out = {};
    keep.forEach((d) => { out[d.outletId] = d; });
    return { drafts: out };
  }

  /** Drafts still worth continuing (younger than KEEP_DAYS), newest first. */
  function live(store, now) {
    const t = now || Date.now();
    return Object.values(load(store).drafts).filter((d) => t - n(d.savedAt) < KEEP_DAYS * DAY)
      .sort((a, b) => n(b.savedAt) - n(a.savedAt));
  }
  const forOutlet = (store, outletId, now) => live(store, now).find((d) => d.outletId === outletId) || null;

  /**
   * The draft's lines against today's catalog. find(pid) → product or null;
   * isOut(product) → true when out of stock (an ordered line becomes a request).
   * @return {{items: {product, ctnQty, pcsQty, discount}[], requests: {product, ctnQty, pcsQty}[], gone: string[]}}
   */
  function restore(draft, find, isOut) {
    const items = [], requests = [], gone = [];
    if (!draft) return { items, requests, gone };
    (draft.lines || []).forEach((l) => {
      const p = find(l.pid);
      if (!p) { gone.push(l.pid); return; }
      if (isOut && isOut(p)) requests.push({ product: p, ctnQty: l.ctnQty, pcsQty: l.pcsQty });
      else items.push({ product: p, ctnQty: l.ctnQty, pcsQty: l.pcsQty, discount: l.discount || null });
    });
    (draft.requests || []).forEach((l) => {
      const p = find(l.pid);
      if (!p) { gone.push(l.pid); return; }
      if (!requests.some((r) => r.product.id === p.id) && !items.some((r) => r.product.id === p.id)) requests.push({ product: p, ctnQty: l.ctnQty, pcsQty: l.pcsQty });
    });
    return { items, requests, gone };
  }

  /** "5 min ago", "2 h ago", "yesterday". */
  function ago(savedAt, now) {
    const m = Math.max(0, Math.round(((now || Date.now()) - n(savedAt)) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' h ago';
    return 'yesterday';
  }

  /** "Kedai Ahmad · 12 lines · RM 340.00" (fmt formats money). */
  function label(d, fmt) {
    if (!d) return '';
    const c = (d.lines || []).length, r = (d.requests || []).length;
    const parts = [d.outletName || 'Outlet', `${c} line${c === 1 ? '' : 's'}`];
    if (r) parts.push(`${r} requested`);
    if (c) parts.push(fmt ? fmt(d.total) : String(d.total));
    return parts.join(' · ');
  }

  // ── Sign-off ──
  /** True for a usable image: a data: URL of an image, small enough for the order. */
  const imageOk = (s) => typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(s) && s.length <= MAX_IMAGE;

  /**
   * The sign-off kept on the order, or an error. A signature needs the name of
   * who signed; a stamp photo is enough on its own.
   * @return {{ok: boolean, error?: string, signoff?: object}}
   */
  function signoff({ signature, name, stamp, at, by }) {
    const sig = signature && imageOk(signature) ? signature : '';
    const st = stamp && imageOk(stamp) ? stamp : '';
    const who = String(name || '').trim().slice(0, 80);
    if (!sig && !st) {
      if (signature || stamp) return { ok: false, error: 'The signature or stamp photo is too large — clear it and try again' };
      return { ok: true, signoff: null };
    }
    if (sig && !who && !st) return { ok: false, error: 'Write the name of who signed' };
    const out = { at: at || '', by: by || '' };
    if (sig) out.signature = sig;
    if (who) out.name = who;
    if (st) out.stamp = st;
    return { ok: true, signoff: out };
  }

  // ── Proforma ──
  /** "PF-<outlet 4>-<yymmdd>-<hhmm>": a reference for the quotation, not an invoice number. */
  function proformaNo(outletId, when) {
    const d = when instanceof Date ? when : new Date(when || Date.now());
    const p = (x) => String(x).padStart(2, '0');
    const o = String(outletId || '').replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase() || 'X';
    return `PF-${o}-${String(d.getFullYear()).slice(2)}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  /**
   * The proforma's figures. items: order lines (paid); free: free lines.
   * @return {{rows: object[], free: object[], requests: object[], subtotal, discount, total}}
   */
  function proforma({ items, free, requests }) {
    const rows = (items || []).filter((x) => x && !x.free).map((x) => {
      const gross = r2(x._lineTotal != null ? n(x._lineTotal) : n(x.price) * n(x.qty));
      const disc = r2(n(x.discount && x.discount.amount));
      return { name: x.name || x.pid, sku: x.sku || '', qty: x.qtyDisplay || String(x.qty), price: n(x.price), ctnPrice: n(x.ctnQty) > 0 ? n(x.ctnPrice) : 0, gross, discount: disc, net: r2(Math.max(0, gross - disc)) };
    });
    const subtotal = r2(rows.reduce((s, r) => s + r.gross, 0));
    const discount = r2(rows.reduce((s, r) => s + r.discount, 0));
    return {
      rows,
      free: (free || []).map((f) => ({ name: f.name || f.pid, qty: f.qtyDisplay || String(f.qty) })),
      requests: (requests || []).map((q) => ({ name: q.name || q.pid, qty: q.qtyDisplay || String(q.qty) })),
      subtotal, discount, total: r2(subtotal - discount),
    };
  }

  /**
   * The proforma as an A4-width HTML sheet (white, printable).
   * ctx: { company: {name, address, phone, regNo}, outlet: {name, address, phone},
   *        no, date, deliveryDate, rep, notes, discountPending, fmt }
   */
  function proformaHtml(figures, ctx) {
    const f = figures, c = ctx || {}, co = c.company || {}, o = c.outlet || {};
    const money = c.fmt || ((v) => 'RM ' + n(v).toFixed(2));
    const td = 'padding:6px 8px;border-bottom:1px solid #e5e7eb;font-size:11px;vertical-align:top';
    const rows = f.rows.map((r, i) => `<tr><td style="${td}">${i + 1}</td><td style="${td}"><b>${esc(r.name)}</b>${r.sku ? `<div style="color:#6b7280;font-size:10px">${esc(r.sku)}</div>` : ''}</td>
      <td style="${td};text-align:right">${esc(r.qty)}</td><td style="${td};text-align:right">${money(r.price)}${r.ctnPrice ? `<div style="color:#6b7280;font-size:10px">ctn ${money(r.ctnPrice)}</div>` : ''}</td>
      <td style="${td};text-align:right">${r.discount ? '−' + money(r.discount) : ''}</td><td style="${td};text-align:right"><b>${money(r.net)}</b></td></tr>`).join('');
    const extra = (title, list) => list.length ? `<div style="margin-top:12px;font-size:11px"><b>${title}</b><ul style="margin:4px 0 0 16px;padding:0">${list.map((x) => `<li>${esc(x.name)} — ${esc(x.qty)}</li>`).join('')}</ul></div>` : '';
    return `<div style="width:516pt;margin:0 auto;padding:24px 0;font-family:Arial,Helvetica,sans-serif;color:#111;background:#fff">
  <div style="display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #111;padding-bottom:10px">
    <div><div style="font-size:16px;font-weight:800">${esc(co.name || '')}</div>
      <div style="font-size:10px;color:#374151;white-space:pre-line">${esc([co.regNo ? 'Reg. ' + co.regNo : '', co.address || '', co.phone || ''].filter(Boolean).join('\n'))}</div></div>
    <div style="text-align:right"><div style="font-size:18px;font-weight:800;letter-spacing:.5px">PROFORMA</div>
      <div style="font-size:10px;color:#374151">Quotation for your order — not a tax invoice</div>
      <div style="font-size:11px;margin-top:4px">No. <b>${esc(c.no || '')}</b><br>Date ${esc(c.date || '')}${c.deliveryDate ? `<br>Delivery ${esc(c.deliveryDate)}` : ''}</div></div>
  </div>
  <div style="display:flex;justify-content:space-between;gap:16px;margin:12px 0;font-size:11px">
    <div><div style="color:#6b7280;font-size:10px;text-transform:uppercase">To</div><b>${esc(o.name || '')}</b>
      <div style="white-space:pre-line">${esc([o.address || '', o.phone || ''].filter(Boolean).join('\n'))}</div></div>
    <div style="text-align:right">${c.rep ? `<div style="color:#6b7280;font-size:10px;text-transform:uppercase">Sales rep</div>${esc(c.rep)}` : ''}</div>
  </div>
  <table style="width:100%;border-collapse:collapse"><thead><tr style="background:#f3f4f6">
    <th style="${td};text-align:left">#</th><th style="${td};text-align:left">Product</th><th style="${td};text-align:right">Qty</th>
    <th style="${td};text-align:right">Price</th><th style="${td};text-align:right">Discount</th><th style="${td};text-align:right">Amount</th></tr></thead>
    <tbody>${rows}</tbody></table>
  <div style="margin-left:auto;width:220px;margin-top:10px;font-size:12px">
    <div style="display:flex;justify-content:space-between"><span>Subtotal</span><span>${money(f.subtotal)}</span></div>
    ${f.discount ? `<div style="display:flex;justify-content:space-between"><span>Discount${c.discountPending ? ' *' : ''}</span><span>−${money(f.discount)}</span></div>` : ''}
    <div style="display:flex;justify-content:space-between;font-weight:800;font-size:14px;border-top:1px solid #111;margin-top:4px;padding-top:4px"><span>Total</span><span>${money(f.total)}</span></div>
  </div>
  ${extra('Free goods (promotion)', f.free)}${extra('Requested when back in stock (not charged)', f.requests)}
  ${c.notes ? `<div style="margin-top:12px;font-size:11px"><b>Notes</b><div style="white-space:pre-line">${esc(c.notes)}</div></div>` : ''}
  <div style="margin-top:18px;font-size:9.5px;color:#6b7280">Prices are today's and may change until the order is confirmed.${c.discountPending ? ' * Discount subject to approval.' : ''} The tax invoice follows on delivery.</div>
</div>`;
  }

  const api = { MAX_DRAFTS, KEEP_DAYS, MAX_IMAGE, key, load, make, put, live, forOutlet, restore, ago, label, imageOk, signoff, proformaNo, proforma, proformaHtml };
  root.OrderDraft = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
