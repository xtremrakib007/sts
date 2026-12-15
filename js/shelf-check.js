// ═══════════════ SHELF & COMPETITOR CHECK (pure rules) ═══════════════
// Required at every outlet check-in (js/outlet-visits.js): before checking
// out, the rep records
//   our products   on shelf / out of stock / not stocked, shelf price and
//                  facings (when on the shelf), and at least one shelf photo
//   competitors    brand, product, shelf price, promotion, new product
//   a note
// Saved as shelfChecks/{id} (photos apart in shelfCheckPhotos, to keep the
// check small). Admins and regional managers see the report.
//
// One file for the Sales App (js/) and the ERP portal
// (/vendor/shelf-check.js). Tested in tests/shelf-check.test.js.
(function (root) {
  'use strict';

  const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const round2 = (v) => Math.round(Number(v) * 100) / 100;
  const key = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

  const STATUSES = { on_shelf: 'On shelf', oos: 'Out of stock', not_stocked: 'Not stocked' };
  const MAX_PRODUCTS = 60;
  const MAX_COMPETITORS = 30;
  const MAX_PHOTO = 300000;
  const MAX_PHOTOS = 4;

  /**
   * The products to check at an outlet: what it ordered in the last 90 days,
   * most often first (up to `max`); a new outlet gets nothing and the rep
   * adds products.
   */
  function productsForOutlet(orders, products, todayIso, max = 20) {
    const since = Date.parse(todayIso) - 90 * 86400000;
    const seen = {};
    (orders || []).forEach((o) => {
      if (String(o.status) === 'Cancelled') return;
      const t = Date.parse(o.date || o.deliveredAt || '');
      if (!isNaN(t) && !isNaN(since) && t < since) return;
      (o.items || []).forEach((it) => {
        const pid = it.pid || it.productId;
        if (!pid || it.free) return;
        seen[pid] = (seen[pid] || 0) + 1;
      });
    });
    const byId = Object.fromEntries((products || []).map((p) => [p.id, p]));
    return Object.entries(seen).filter(([pid]) => byId[pid])
      .sort((a, b) => b[1] - a[1] || String(byId[a[0]].name).localeCompare(String(byId[b[0]].name)))
      .slice(0, max).map(([pid]) => ({ pid, name: byId[pid].name || pid }));
  }

  /**
   * Checks a shelf check before it is saved.
   * @return {{error:string}|{check:object}}
   */
  function validate(c, photoCount) {
    if (!c || !c.outletId) return { error: 'No outlet' };
    // Shop closed or no access: a photo of the shop and a note are enough.
    if (c.closed) {
      if (!(photoCount > 0)) return { error: 'Take a photo of the shop' };
      if (photoCount > MAX_PHOTOS) return { error: `Up to ${MAX_PHOTOS} photos` };
      const note = String(c.note || '').trim();
      if (note.length < 3) return { error: 'Say why the shelf could not be checked' };
      return { check: { closed: true, items: [], competitors: [], note: note.slice(0, 500) } };
    }
    const items = (c.items || []);
    if (!items.length) return { error: 'Add at least one of our products' };
    if (items.length > MAX_PRODUCTS) return { error: 'Too many products' };
    if (!(photoCount > 0)) return { error: 'Take at least one shelf photo' };
    if (photoCount > MAX_PHOTOS) return { error: `Up to ${MAX_PHOTOS} photos` };
    const seen = new Set();
    const outItems = [];
    for (const it of items) {
      const name = it.name || it.pid;
      if (!it.pid) return { error: 'A product is missing' };
      if (seen.has(it.pid)) return { error: `${name} is listed twice` };
      seen.add(it.pid);
      if (!STATUSES[it.status]) return { error: `${name}: on shelf, out of stock or not stocked?` };
      const row = { pid: it.pid, name: String(name).slice(0, 120), status: it.status };
      if (num(it.listPrice) != null && num(it.listPrice) > 0) row.listPrice = round2(it.listPrice);
      if (it.status === 'on_shelf') {
        const price = num(it.price), facings = num(it.facings);
        if (price == null || price <= 0) return { error: `${name}: enter the shelf price` };
        if (facings == null || facings < 1 || !Number.isInteger(facings)) return { error: `${name}: enter the facings (1 or more)` };
        row.price = round2(price); row.facings = facings;
      }
      outItems.push(row);
    }
    const comps = (c.competitors || []).filter((x) => String(x.brand || '').trim() || String(x.product || '').trim());
    if (comps.length > MAX_COMPETITORS) return { error: 'Too many competitor lines' };
    const outComps = [];
    for (const x of comps) {
      const brand = String(x.brand || '').trim(), product = String(x.product || '').trim();
      if (!brand) return { error: `Competitor "${product}": enter the brand` };
      if (!product) return { error: `${brand}: enter the product` };
      const price = num(x.price);
      if (x.price !== '' && x.price != null && (price == null || price <= 0)) return { error: `${brand} ${product}: the price is not valid` };
      outComps.push({ brand: brand.slice(0, 60), product: product.slice(0, 120), price: price == null ? null : round2(price),
        promo: String(x.promo || '').trim().slice(0, 200), isNew: !!x.isNew });
    }
    return { check: { items: outItems, competitors: outComps, note: String(c.note || '').trim().slice(0, 500) } };
  }

  /** Report over a set of checks. products: our catalogue (for list prices). */
  function summary(checks, products) {
    const list = (checks || []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    const byId = Object.fromEntries((products || []).map((p) => [p.id, p]));
    const prod = {};
    list.forEach((c) => (c.items || []).forEach((it) => {
      const p = prod[it.pid] || (prod[it.pid] = { pid: it.pid, name: it.name, checks: 0, on_shelf: 0, oos: 0, not_stocked: 0, prices: [], facings: [], oosOutlets: [], listPrice: null });
      p.checks++; p[it.status]++;
      if (p.listPrice == null && it.listPrice != null) p.listPrice = it.listPrice; // newest first
      if (it.status === 'on_shelf') { if (it.price != null) p.prices.push(it.price); if (it.facings != null) p.facings.push(it.facings); }
      if (it.status === 'oos' && !p.oosOutlets.includes(c.outletName)) p.oosOutlets.push(c.outletName);
    }));
    const avg = (a) => (a.length ? round2(a.reduce((s, v) => s + v, 0) / a.length) : null);
    const products_ = Object.values(prod).map((p) => {
      const listPrice = (byId[p.pid] && num(byId[p.pid].price)) || p.listPrice;
      const avgPrice = avg(p.prices);
      const stocked = p.on_shelf + p.oos;
      return { pid: p.pid, name: p.name, checks: p.checks, onShelf: p.on_shelf, oos: p.oos, notStocked: p.not_stocked,
        oosRate: stocked ? Math.round((p.oos / stocked) * 100) : 0, avgPrice,
        minPrice: p.prices.length ? Math.min(...p.prices) : null, maxPrice: p.prices.length ? Math.max(...p.prices) : null,
        listPrice: listPrice || null, markupPct: listPrice && avgPrice ? Math.round(((avgPrice - listPrice) / listPrice) * 100) : null,
        avgFacings: avg(p.facings), oosOutlets: p.oosOutlets };
    }).sort((a, b) => b.oosRate - a.oosRate || b.checks - a.checks);
    const comp = {};
    list.forEach((c) => (c.competitors || []).forEach((x) => {
      const k = key(x.brand) + '|' + key(x.product);
      const g = comp[k] || (comp[k] = { brand: x.brand, product: x.product, seen: 0, prices: [], outlets: [], promos: [], isNew: false });
      g.seen++;
      if (x.price != null) g.prices.push(x.price);
      if (!g.outlets.includes(c.outletName)) g.outlets.push(c.outletName);
      if (x.promo && g.promos.length < 3) g.promos.push({ text: x.promo, outlet: c.outletName, at: c.at });
      if (x.isNew) g.isNew = true;
    }));
    const competitors = Object.values(comp).map((g) => ({ brand: g.brand, product: g.product, seen: g.seen, outlets: g.outlets.length,
      minPrice: g.prices.length ? Math.min(...g.prices) : null, avgPrice: avg(g.prices), maxPrice: g.prices.length ? Math.max(...g.prices) : null,
      promos: g.promos, isNew: g.isNew })).sort((a, b) => b.seen - a.seen || String(a.brand).localeCompare(String(b.brand)));
    return {
      checks: list.length,
      outlets: new Set(list.map((c) => c.outletId)).size,
      reps: new Set(list.map((c) => c.createdBy)).size,
      closed: list.filter((c) => c.closed).length,
      products: products_,
      competitors,
      newProducts: competitors.filter((c) => c.isNew),
      promos: competitors.filter((c) => c.promos.length),
      recent: list.slice(0, 40).map((c) => ({ id: c.id, at: c.at, outlet: c.outletName, by: c.createdByName, closed: !!c.closed,
        oos: (c.items || []).filter((i) => i.status === 'oos').length, products: (c.items || []).length,
        competitors: (c.competitors || []).length, photos: (c.photos || []).length })),
      notes: list.filter((c) => c.note).slice(0, 30).map((c) => ({ at: c.at, outlet: c.outletName, by: c.createdByName, note: c.note })),
    };
  }

  /** The report as HTML (same in the app and the ERP). esc and money from the caller. */
  function reportHtml(s, esc, money) {
    const m = (v) => (v == null ? '—' : money(v));
    const card = (t, body) => `<div class="card" style="margin-bottom:12px;padding:12px 14px"><div style="font-weight:700;margin-bottom:8px">${t}</div>${body}</div>`;
    const table = (head, rows, empty) => rows.length ? `<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:12px"><thead><tr>${head.map((h) => `<th style="text-align:left;padding:5px 6px;border-bottom:1px solid var(--bdr);white-space:nowrap">${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>` : `<div style="color:var(--tx3);font-size:12px">${empty}</div>`;
    const td = (v, right) => `<td style="padding:5px 6px;border-bottom:1px solid var(--bdr)${right ? ';text-align:right;white-space:nowrap' : ''}">${v}</td>`;
    return `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;font-size:13px">
        <span><strong>${s.checks}</strong> checks</span><span><strong>${s.outlets}</strong> outlets</span><span><strong>${s.reps}</strong> reps</span>${s.closed ? `<span><strong>${s.closed}</strong> shop closed</span>` : ''}</div>` +
      card('Our products on the shelf', table(['Product', 'Checked', 'Out of stock', 'Not stocked', 'Shelf price (avg · range)', 'Our price', 'Facings'],
        s.products.map((p) => `<tr>${td(esc(p.name))}${td(p.checks, 1)}${td(`<span style="color:${p.oosRate >= 20 ? 'var(--red)' : 'inherit'}">${p.oos} (${p.oosRate}%)</span>`, 1)}${td(p.notStocked, 1)}
          ${td(`${m(p.avgPrice)}${p.minPrice != null && p.maxPrice !== p.minPrice ? ` <span style="color:var(--tx3)">${m(p.minPrice)}–${m(p.maxPrice)}</span>` : ''}`, 1)}
          ${td(`${m(p.listPrice)}${p.markupPct != null ? ` <span style="color:var(--tx3)">${p.markupPct > 0 ? '+' : ''}${p.markupPct}%</span>` : ''}`, 1)}${td(p.avgFacings == null ? '—' : p.avgFacings, 1)}</tr>`
          + (p.oosOutlets.length ? `<tr><td colspan="7" style="padding:0 6px 6px;font-size:11px;color:var(--tx3)">Out of stock at: ${p.oosOutlets.slice(0, 8).map(esc).join(', ')}${p.oosOutlets.length > 8 ? '…' : ''}</td></tr>` : '')), 'No checks in this period.')) +
      card('Competitors', table(['Brand', 'Product', 'Seen', 'Outlets', 'Price (avg · range)', 'Promotion'],
        s.competitors.map((c) => `<tr>${td(esc(c.brand) + (c.isNew ? ' <span class="bdg bdg-ylw">NEW</span>' : ''))}${td(esc(c.product))}${td(c.seen, 1)}${td(c.outlets, 1)}
          ${td(`${m(c.avgPrice)}${c.minPrice != null && c.maxPrice !== c.minPrice ? ` <span style="color:var(--tx3)">${m(c.minPrice)}–${m(c.maxPrice)}</span>` : ''}`, 1)}
          ${td(c.promos.map((x) => `${esc(x.text)} <span style="color:var(--tx3)">(${esc(x.outlet)})</span>`).join('<br>') || '—')}</tr>`), 'No competitors recorded.')) +
      card('Recent checks', table(['When', 'Outlet', 'By', 'Products', 'Out of stock', 'Competitors', ''],
        s.recent.map((c) => `<tr>${td(esc(String(c.at || '').replace('T', ' ').slice(0, 16)))}${td(esc(c.outlet))}${td(esc(c.by))}
          ${c.closed ? `<td colspan="3" style="padding:5px 6px;border-bottom:1px solid var(--bdr);color:var(--tx3)">Shop closed</td>` : `${td(c.products, 1)}${td(c.oos, 1)}${td(c.competitors, 1)}`}
          ${td(c.photos && c.id ? `<button class="btn btn-ghost btn-xs" style="padding:2px 7px;font-size:11px" onclick="viewShelfPhotos('${esc(c.id)}')">📷 ${c.photos}</button>` : '')}</tr>`), 'No checks in this period.')) +
      (s.notes.length ? card('Notes from the field', s.notes.map((n) => `<div style="font-size:12px;padding:4px 0;border-bottom:1px solid var(--bdr)"><span style="color:var(--tx3)">${esc(String(n.at || '').slice(0, 10))} · ${esc(n.outlet)} · ${esc(n.by)}</span><br>${esc(n.note)}</div>`).join('')) : '');
  }

  const api = { STATUSES, MAX_PHOTO, MAX_PHOTOS, MAX_PRODUCTS, productsForOutlet, validate, summary, reportHtml };
  root.ShelfCheck = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
