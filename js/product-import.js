// ═══════════════ PRODUCT IMPORT + PRICE MARGIN (ERP) ═══════════════
// Reads a product sheet (our export, or a stock-system export with
// Product / SKU / Barcode / Category / UOM / Purchase Price / Status …)
// into an import plan. Used by the ERP portal (vendor copy) and tests.
//
// • A "<name> (Single)" row is the loose unit of the "<name>" bulk row:
//   the two become one product with a unit price and a carton price.
// • With no selling price in the sheet, prices come from the purchase
//   price and a margin rule (markup on cost, or margin on price).
(function (root) {
  const num = (x) => { const n = parseFloat(String(x ?? '').replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  const r2 = (n) => Math.round(n * 100) / 100;
  const SINGLE_RE = /\s*\((single|pcs|unit|loose)\)\s*$/i;

  // Storage column: frozen / fresh (chilled) / other (dry); anything else keeps the product's.
  function storageCell(cell, match) {
    const s = String(cell ?? '').trim().toLowerCase();
    if (/^(frozen|freeze|beku)$/.test(s)) return 'frozen';
    if (/^(fresh|chilled|chill|chiller|segar)$/.test(s)) return 'fresh';
    if (/^(others?|dry|ambient|normal)$/.test(s)) return 'other';
    return (match && match.storage) || '';
  }

  // Header text → field. Stock-system columns we do not import map to null.
  function productField(h) {
    const k = String(h || '').toLowerCase().replace(/[^a-z%]/g, '');
    if (/^(name|product|productname|item|itemname|description1)$/.test(k)) return 'name';
    if (/^(sku|code|itemcode|productcode)$/.test(k)) return 'sku';
    if (/^(barcode|ean|upc)$/.test(k)) return 'barcode';
    if (/^(category|cat|group)$/.test(k)) return 'category';
    if (/^(storage[a-z]*|frozenfresh[a-z]*|temperature|temp)$/.test(k)) return 'storage';
    if (/^(unit|uom)$/.test(k)) return 'unit';
    if (/^(price|pricerm|sellingprice|unitprice|pcsprice|retailprice)$/.test(k)) return 'price';
    if (/^(cost|costrm|costprice|purchaseprice|purchasepricerm)$/.test(k)) return 'cost';
    if (/^(pcspercarton|ctnsize|cartonsize|pcsperctn|packsize)$/.test(k)) return 'ctnSize';
    if (/^(cartonprice|cartonpricerm|ctnprice|ctnpricerm)$/.test(k)) return 'ctnPrice';
    if (/^(maxdiscount%?|maxdiscount|discountlimit|maxdisc%?)$/.test(k)) return 'maxDiscount';
    if (/^(minprice|minpricerm|minpricepc|minpricepcrm|minimumprice|minimumpricerm|minsellingprice|minsellingpricerm|minimumsellingprice|minimumsellingpricerm|floorprice|floorpricerm|lowestprice)$/.test(k)) return 'minPrice';
    if (/^(websiteprice|websitepricerm|onlineprice|onlinepricerm|shopprice|shoppricerm|guestprice|guestpricerm)$/.test(k)) return 'shopPrice';
    if (/^(memberprice|memberpricerm|websitememberprice|websitememberpricerm|onlinememberprice|onlinememberpricerm|loggedinprice|loggedinpricerm)$/.test(k)) return 'shopMemberPrice';
    if (/^(wholesaleprice|wholesalepricerm|websitewholesaleprice|websitewholesalepricerm)$/.test(k)) return 'shopWholesalePrice';
    if (/^(websitecartonprice|websitecartonpricerm|guestcartonprice|guestcartonpricerm|onlinecartonprice|onlinecartonpricerm)$/.test(k)) return 'shopCtnPrice';
    if (/^(membercartonprice|membercartonpricerm)$/.test(k)) return 'shopMemberCtnPrice';
    if (/^(wholesalecartonprice|wholesalecartonpricerm)$/.test(k)) return 'shopWholesaleCtnPrice';
    if (/^(visitorslabs|websiteslabs|guestslabs)$/.test(k)) return 'visitorSlabs';
    if (/^(memberslabs|loggedinslabs)$/.test(k)) return 'memberSlabs';
    if (/^(wholesaleslabs)$/.test(k)) return 'wholesaleSlabs';
    if (/^(websitesellsby|websitesellby|sellby|sellsby|onlinesellby)$/.test(k)) return 'shopSellBy';
    if (/^(instockyesno|instock|stock|status)$/.test(k)) return 'stockStatus';
    if (/^(onhandbulk|onhand|onhandqty|qtyonhand|stockqty|quantity|qty|openingstock)$/.test(k)) return 'onHand';
    if (/^(notes|note|remarks|description)$/.test(k)) return 'notes';
    return null;
  }

  // Units in a carton from the product name: "1CTN=20PKT" → 20,
  // "1.5LX12" → 12, "150g*10*8Pkt" → 80, "500 KG X 25" → 25.
  function packSize(name) {
    const s = String(name || '');
    const eq = s.match(/1\s*ctn\s*=\s*(\d+(?:\.\d+)?)/i);
    if (eq) return num(eq[1]);
    const mult = [...s.matchAll(/[x×*]\s*(\d+)(?![\d.]*\s*(?:ml|l|g|kg|gm)\b)/gi)].map((m) => num(m[1])).filter((n) => n > 1);
    return mult.length ? mult.reduce((a, b) => a * b, 1) : 0;
  }

  // Selling price from cost. mode 'markup': cost × (1 + pct%);
  // 'margin': cost ÷ (1 − pct%). round: 0.01 / 0.05 / 0.10 (rounded up).
  function priceFromCost(cost, rule) {
    const c = num(cost), p = num(rule && rule.pct);
    if (!(c > 0)) return 0;
    let v = rule && rule.mode === 'margin' ? (p >= 100 ? 0 : c / (1 - p / 100)) : c * (1 + p / 100);
    const step = num(rule && rule.round) || 0.01;
    v = Math.ceil(r2(v / step) - 1e-9) * step;
    return r2(v);
  }

  // A minimum-price cell: undefined = leave as is (blank or no column),
  // null = clear it (0), else the price. Throws on text that is not a price.
  function minPriceCell(x) {
    if (x === undefined || x === null || String(x).trim() === '') return undefined;
    const t = String(x).replace(/rm/i, '').replace(/,/g, '').trim();
    const v = Number(t);
    if (!isFinite(v) || v < 0) throw new Error('not a price: ' + String(x).trim());
    return v === 0 ? null : r2(v);
  }

  const isOut = (st) => ['no', 'n', 'false', '0', 'out', 'out_of_stock', 'out of stock'].includes(st);
  const stockOf = (v, match) => {
    const st = String(v.stockStatus ?? '').trim().toLowerCase();
    return isOut(st) ? 'out_of_stock' : st ? 'in_stock' : (match?.stockStatus || 'in_stock');
  };

  // rows: [headerRow, ...dataRows] (arrays). existing: current products.
  // rule: { pct, mode, round, apply } — apply 'missing' prices only rows
  // without a selling price; 'all' re-prices every row from its cost.
  function buildImportPlan(rows, existing, rule) {
    const fields = (rows[0] || []).map(productField);
    if (!fields.includes('name')) return { error: 'The first row must have headers incl. "Name" or "Product" — download the template' };
    const hasPrice = fields.includes('price') || fields.includes('ctnPrice');
    if (!hasPrice && !fields.includes('cost')) return { error: 'The sheet needs a selling "Price" or a "Purchase Price" column' };
    const errors = [];
    const recs = [];
    rows.slice(1).forEach((r, i) => {
      const v = {}; fields.forEach((f, j) => { if (f && v[f] == null) v[f] = r[j]; });
      const name = String(v.name ?? '').trim().replace(/^'/, '');
      if (!name) { if (r.some((x) => String(x ?? '').trim())) errors.push(`Row ${i + 2}: no name`); return; }
      recs.push({ line: i + 2, name, single: SINGLE_RE.test(name), base: name.replace(SINGLE_RE, '').trim(), v });
    });

    // Pair each "(Single)" row with its bulk row.
    const bulkByBase = new Map(recs.filter((x) => !x.single).map((x) => [x.base.toLowerCase(), x]));
    const items = [];
    const pairedSingles = new Set();
    for (const x of recs) {
      if (x.single) continue;
      const s = recs.find((y) => y.single && y.base.toLowerCase() === x.base.toLowerCase());
      if (s) pairedSingles.add(s);
      items.push({ bulk: x, single: s || null });
    }
    for (const s of recs) if (s.single && !pairedSingles.has(s) && !bulkByBase.has(s.base.toLowerCase())) items.push({ bulk: null, single: s });

    const bySku = new Map(), byName = new Map();
    existing.forEach((p) => {
      [p.sku, p.singleSku, p.barcode, p.singleBarcode].filter(Boolean).forEach((k) => bySku.set(String(k).toLowerCase(), p));
      byName.set(String(p.name || '').toLowerCase().trim(), p);
    });
    const plan = [], seen = new Set();
    for (const it of items) {
      const b = it.bulk, s = it.single, head = b || s, v = head.v, sv = s ? s.v : {};
      const name = head.base;
      const sku = String(v.sku ?? '').trim().replace(/^'/, '');
      const barcode = String(v.barcode ?? '').trim().replace(/^'/, '');
      const singleSku = s && b ? String(sv.sku ?? '').trim().replace(/^'/, '') : '';
      const singleBarcode = s && b ? String(sv.barcode ?? '').trim().replace(/^'/, '') : '';
      const key = (sku || name).toLowerCase();
      if (seen.has(key)) { errors.push(`Row ${head.line} (${name}): duplicate in the file`); continue; }
      seen.add(key);
      const match = [sku, singleSku, barcode, singleBarcode].filter(Boolean).map((k) => bySku.get(k.toLowerCase())).find(Boolean) || byName.get(name.toLowerCase());

      const bulkUnit = String((b ? v.unit : '') || '').trim().toUpperCase();
      const looseUnit = String((s ? sv.unit : b ? v.unit : '') || '').trim();
      const bulkCost = b ? num(v.cost) : 0, unitCost = s ? num(sv.cost) : 0;
      // Pack size: the sheet's column, the name, else the price ratio of the pair.
      const explicitSize = num(v.ctnSize);
      let size = explicitSize || packSize(name);
      if (!size && bulkCost > 0 && unitCost > 0) size = Math.round(bulkCost / unitCost);
      const soldByCarton = !!b && (!!s || bulkUnit === 'CTN') && size > 1;

      let cost, ctnCost, unit, ctnSize;
      if (explicitSize > 0 && !soldByCarton) {
        // Our own template: a unit row with its pieces per carton.
        ctnSize = explicitSize; cost = num(v.cost); ctnCost = 0;
        unit = String(v.unit ?? '').trim() || (match?.unit || 'pcs');
      } else if (soldByCarton) {
        ctnSize = size; ctnCost = bulkCost || r2(unitCost * size);
        cost = unitCost || (ctnCost ? r2(ctnCost / size) : 0);
        unit = s ? (looseUnit || 'pcs') : 'pcs';
      } else {
        ctnSize = 0; ctnCost = 0; cost = num(v.cost); unit = String(v.unit ?? '').trim() || (match?.unit || 'pcs');
      }
      if (!fields.includes('cost') && match) { cost = num(match.cost); ctnCost = num(match.ctnCost) || r2(cost * ctnSize); }

      const sheetPrice = num(s && b ? sv.price : v.price), sheetCtnPrice = num(b ? v.ctnPrice : 0) || (soldByCarton && b && !s ? num(v.price) : 0);
      const useRule = rule && (rule.apply === 'all' || (!sheetPrice && !sheetCtnPrice));
      let price, ctnPrice;
      if (useRule) {
        price = priceFromCost(cost, rule);
        ctnPrice = ctnSize ? (ctnCost ? priceFromCost(ctnCost, rule) : r2(price * ctnSize)) : 0;
      } else {
        price = sheetPrice || (sheetCtnPrice && ctnSize ? r2(sheetCtnPrice / ctnSize) : 0);
        ctnPrice = ctnSize ? (sheetCtnPrice || r2(price * ctnSize)) : 0;
      }
      if (!(price > 0)) { errors.push(`Row ${head.line} (${name}): no selling price and no purchase price to work it out from`); continue; }

      // On-hand stock in the selling unit: the single row's count, or
      // cartons × pack size for a carton sold by the unit.
      const hasQty = (o) => o && o.onHand != null && String(o.onHand).trim() !== '';
      let onHand = null;
      if (s && b && hasQty(sv)) onHand = num(sv.onHand);
      else if (b && hasQty(v)) onHand = soldByCarton ? num(v.onHand) * ctnSize : num(v.onHand);
      else if (!b && hasQty(sv)) onHand = num(sv.onHand);
      if (onHand != null) onHand = Math.max(0, r2(onHand));

      // Minimum price per pcs: the single row's when paired, else the row's.
      // Kept out of `data` — it is admin-only and saved apart from the product.
      let minPrice;
      try { minPrice = minPriceCell(s && b && minPriceCell(sv.minPrice) !== undefined ? sv.minPrice : v.minPrice); }
      catch (e) { errors.push(`Row ${head.line} (${name}): minimum price ${e.message} — left unchanged`); minPrice = undefined; }

      // Website prices (online shop only): blank = unchanged, 0 = clear
      // (the shop then uses the markup in Settings).
      const webPrice = (key, label) => {
        try {
          const c = minPriceCell(v[key]);
          return c === undefined ? r2(num(match && match[key])) : (c || 0);
        } catch (e) { errors.push(`Row ${head.line} (${name}): ${label} ${e.message} — left unchanged`); return r2(num(match && match[key])); }
      };
      const shopPrice = webPrice('shopPrice', 'website price'), shopMemberPrice = webPrice('shopMemberPrice', 'member price');
      const webPrices = {
        shopWholesalePrice: webPrice('shopWholesalePrice', 'wholesale price'),
        shopCtnPrice: webPrice('shopCtnPrice', 'website carton price'),
        shopMemberCtnPrice: webPrice('shopMemberCtnPrice', 'member carton price'),
        shopWholesaleCtnPrice: webPrice('shopWholesaleCtnPrice', 'wholesale carton price'),
      };
      // Website: sold by carton only, by piece and carton, or as Settings
      // says ("follow"). Blank keeps the product's current choice.
      let shopSellBy = (match && match.shopSellBy) || '';
      const sellCell = String(v.shopSellBy ?? '').trim().toLowerCase();
      if (sellCell) {
        const sellBy = sellByCell(sellCell);
        if (sellBy === null) errors.push(`Row ${head.line} (${name}): website sells by "${v.shopSellBy}": write carton, both or follow — left unchanged`);
        else shopSellBy = sellBy;
      }
      // Website slabs per customer type: a blank cell keeps that type's
      // slabs, "none" clears them, otherwise "10 PCS @ 6.50; 5 CTN @ 190".
      let shopSlabs = Array.isArray(match && match.shopSlabs) ? match.shopSlabs : [];
      for (const [key, tier] of [['visitorSlabs', 'visitor'], ['memberSlabs', 'member'], ['wholesaleSlabs', 'wholesale']]) {
        const cell = String(v[key] ?? '').trim();
        if (!cell) continue;
        if (/^(none|-|0|clear)$/i.test(cell)) { shopSlabs = shopSlabs.filter((x) => x.tier !== tier); continue; }
        const res = parseSlabText(cell, tier);
        const bad = res.errors.concat(res.slabs.filter((x) => x.unit === 'CTN' && !(ctnSize >= 2)).map(() => 'carton slabs need Pcs per carton of 2 or more'));
        if (bad.length) { errors.push(`Row ${head.line} (${name}): ${tier} slabs ${bad[0]} — left unchanged`); continue; }
        shopSlabs = shopSlabs.filter((x) => x.tier !== tier).concat(res.slabs);
      }

      plan.push({
        id: match ? match.id : null, before: match || null, line: head.line, paired: !!(b && s), fromMargin: !!useRule, onHand, minPrice,
        data: {
          name, sku: sku || singleSku, barcode, category: String(v.category ?? (match?.category || 'General')).trim() || 'General',
          unit, price, cost, ctnSize, ctnPrice, ctnCost,
          // Frozen / fresh / other (js/product-storage.js); blank keeps what the product has.
          storage: storageCell(v.storage, match),
          ...(singleSku ? { singleSku } : {}), ...(singleBarcode ? { singleBarcode } : {}),
          maxDiscount: v.maxDiscount != null && v.maxDiscount !== '' ? num(v.maxDiscount) : num(match?.maxDiscount),
          stockStatus: stockOf(b ? v : sv, match),
          shopPrice, shopMemberPrice, ...webPrices, shopSlabs, shopSellBy,
          notes: String(v.notes ?? (match?.notes || match?.description || '')).trim(),
        },
      });
    }
    return { plan, errors, hasPrice, hasStock: fields.includes('onHand'), hasMinPrice: fields.includes('minPrice'), singles: pairedSingles.size };
  }

  // Minimum prices only: a sheet with Name and/or SKU (or Barcode) and a
  // "Min price" column. Each row is matched to an existing product (SKU /
  // barcode first, then name); new products are never created here.
  // current: productId → minimum now. Returns the changes to save.
  function buildMinPricePlan(rows, existing, current) {
    const fields = (rows[0] || []).map(productField);
    if (!fields.includes('minPrice')) return { error: 'The sheet needs a "Min price" column — download the minimum price sheet' };
    if (!fields.includes('name') && !fields.includes('sku') && !fields.includes('barcode')) return { error: 'The sheet needs a "Name" or "SKU" column to find each product' };
    const bySku = new Map(), byName = new Map();
    existing.forEach((p) => {
      [p.sku, p.singleSku, p.barcode, p.singleBarcode].filter(Boolean).forEach((k) => bySku.set(String(k).trim().toLowerCase(), p));
      byName.set(String(p.name || '').toLowerCase().trim(), p);
    });
    const cur = current || {};
    const updates = [], errors = [], seen = new Set();
    let unchanged = 0;
    rows.slice(1).forEach((r, i) => {
      const line = i + 2;
      const v = {}; fields.forEach((f, j) => { if (f && v[f] == null) v[f] = r[j]; });
      const clean = (x) => String(x ?? '').trim().replace(/^'/, '');
      const name = clean(v.name), sku = clean(v.sku), barcode = clean(v.barcode);
      if (!name && !sku && !barcode) { if (r.some((x) => String(x ?? '').trim())) errors.push(`Row ${line}: no name or SKU`); return; }
      let mp;
      try { mp = minPriceCell(v.minPrice); } catch (e) { errors.push(`Row ${line} (${name || sku}): minimum price ${e.message}`); return; }
      if (mp === undefined) return; // blank: leave this product as it is
      const p = [sku, barcode].filter(Boolean).map((k) => bySku.get(k.toLowerCase())).find(Boolean) || (name && byName.get(name.toLowerCase()));
      if (!p) { errors.push(`Row ${line} (${name || sku}): no product with this SKU or name`); return; }
      if (seen.has(p.id)) { errors.push(`Row ${line} (${p.name}): product listed twice — first row used`); return; }
      seen.add(p.id);
      const before = num(cur[p.id]) > 0 ? num(cur[p.id]) : null;
      if ((before ?? null) === (mp ?? null)) { unchanged++; return; }
      updates.push({ id: p.id, name: p.name, sku: p.sku || '', price: num(p.price), before, minPrice: mp,
        aboveList: mp != null && num(p.price) > 0 && mp > num(p.price) });
    });
    return { updates, errors, unchanged };
  }

  // New prices for existing products from their cost (bulk margin tool).
  function repriceByMargin(products, rule) {
    return products.filter((p) => num(p.cost) > 0).map((p) => {
      const size = num(p.ctnSize), ctnCost = num(p.ctnCost) || r2(num(p.cost) * size);
      const price = priceFromCost(p.cost, rule);
      return { id: p.id, name: p.name, category: p.category, cost: num(p.cost), oldPrice: num(p.price), price,
        ctnSize: size, oldCtnPrice: num(p.ctnPrice), ctnPrice: size ? priceFromCost(ctnCost, rule) : 0 };
    });
  }

  // Stock movements that bring each item to the sheet's on-hand count:
  // opening stock for an empty item, a stock count when it already holds
  // stock (so importing the same sheet twice never doubles it).
  function stockMovesFor(plan, invQty, note) {
    const moves = [];
    for (const p of plan) {
      if (p.onHand == null || !p.id) continue;
      const cur = num(invQty[p.id]);
      if (Math.abs(cur - p.onHand) < 0.005) continue;
      if (cur === 0) { if (p.onHand > 0) moves.push({ type: 'opening', invId: p.id, qty: p.onHand, unitCost: num(p.data.cost), ref: note }); }
      else moves.push({ type: 'count', invId: p.id, countedQty: p.onHand, reason: note, ref: note });
    }
    return moves;
  }

  // ── Bulk photos: match each image file to a product by its file name ──
  // "100P-500.jpg" (SKU), "9555012345678.png" (barcode) or
  // "100 PLUS 500ML.jpeg" (product name). Case, spaces and punctuation are
  // ignored; a trailing copy number like "(1)" or "_2" is dropped.
  const photoKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const fileBase = (f) => String(f || '').replace(/\.[A-Za-z0-9]{2,5}$/, '');
  function matchPhotoFiles(fileNames, products) {
    const by = { sku: new Map(), barcode: new Map(), name: new Map() };
    const put = (kind, v, p) => { const k = photoKey(v); if (k && !by[kind].has(k)) by[kind].set(k, p); };
    for (const p of products) {
      put('sku', p.sku, p); put('sku', p.singleSku, p);
      put('barcode', p.barcode, p); put('barcode', p.singleBarcode, p);
      put('name', p.name, p);
    }
    const used = new Set();
    return fileNames.map((file) => {
      const base = fileBase(file);
      // exact name first; then without a copy number ("x (1)", "x_2")
      const keys = [photoKey(base), photoKey(base.replace(/\s*\(\d+\)$|[_ ]\d$/, ''))];
      for (const k of keys) {
        for (const kind of ['sku', 'barcode', 'name']) {
          const p = k && by[kind].get(k);
          if (p) {
            const dup = used.has(p.id); used.add(p.id);
            return { file, productId: p.id, matchedBy: kind, duplicate: dup };
          }
        }
      }
      return { file, productId: null, matchedBy: null, duplicate: false };
    });
  }

  // "Website sells by" cell → shopSellBy: 'carton', 'both', '' (follow
  // Settings), or null when it cannot be read.
  function sellByCell(text) {
    const t = String(text || '').trim().toLowerCase().replace(/[^a-z]/g, '');
    if (/^(carton|cartons|cartononly|ctn|ctnonly)$/.test(t)) return 'carton';
    if (/^(both|piecesandcartons|pcsandctn|pcsctn|piece|pieces|pcs)$/.test(t)) return 'both';
    if (/^(follow|followsetting|followsettings|setting|settings|default)$/.test(t)) return '';
    return null;
  }

  // Website slabs as typed in a spreadsheet cell: "10 PCS @ 6.50; 5 CTN @ 190"
  // (functions/shop-sync.js cleanSlabs applies the same limits when syncing).
  function parseSlabText(text, tier) {
    const slabs = [], errors = [], seen = new Set();
    for (const part of String(text || '').split(/[;\n]+/).map((x) => x.trim()).filter(Boolean)) {
      const m = part.match(/^(\d+)\s*\+?\s*(pcs|ctn)\s*@\s*(?:rm\s*)?(\d+(?:\.\d+)?)$/i);
      if (!m) { errors.push(`"${part}": write it as 10 PCS @ 6.50`); continue; }
      const unit = m[2].toUpperCase(), minQty = Number(m[1]), price = Math.round(Number(m[3]) * 100) / 100;
      if (minQty < (unit === 'PCS' ? 2 : 1) || minQty > 100000) { errors.push(`"${part}": ${unit} slabs start at ${unit === 'PCS' ? 2 : 1}`); continue; }
      if (!(price > 0)) { errors.push(`"${part}": the price must be above 0`); continue; }
      if (seen.has(unit + minQty)) { errors.push(`"${part}" is there twice`); continue; }
      seen.add(unit + minQty);
      slabs.push({ tier, unit, minQty, price });
    }
    return { slabs, errors };
  }
  /** One customer type's slabs as cell text (the export). */
  function slabText(slabs, tier) {
    return (Array.isArray(slabs) ? slabs : []).filter((x) => x && x.tier === tier)
      .sort((a, b) => (a.unit === b.unit ? a.minQty - b.minQty : a.unit === 'PCS' ? -1 : 1))
      .map((x) => `${x.minQty} ${x.unit} @ ${Number(x.price).toFixed(2)}`).join('; ');
  }

  const api = { parseSlabText, slabText, sellByCell, productField, packSize, priceFromCost, minPriceCell, buildImportPlan, buildMinPricePlan, repriceByMargin, stockMovesFor, photoKey, matchPhotoFiles };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ProductImport = api;
})(typeof window !== 'undefined' ? window : globalThis);
