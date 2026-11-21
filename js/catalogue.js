// ═══════════════ CATALOGUE (native) ═══════════════
// The product catalogue inside the app, for every role: photos, the zone's
// price (per pcs and per carton), pieces per carton, availability and, for
// staff who can see ERP stock, the quantity left. Search and category
// filters; tap a product for its details and to share it with a customer.
// Stock left comes from stockLevels, which every staff role can read.
// The online shop (www.stfreshmart.my) is the second tab (js/ui.js).
let _catCat = '', _catQ = '', _catTab = 'products';

/** The online shop tab and share button only when the company's plan has the shop. */
function _catPlanTabs() {
  const shopOn = !(window.Plan && window.__PLAN) || Plan.has(window.__PLAN, 'shop');
  document.querySelectorAll('.cat-tab[data-tab="shop"], [onclick="shareCatalogue()"]').forEach((b) => { b.style.display = shopOn ? '' : 'none'; });
  return shopOn;
}

function catalogueTab(tab) {
  if (!_catPlanTabs()) tab = 'products';
  _catTab = tab === 'shop' ? 'shop' : 'products';
  document.getElementById('catProducts').style.display = _catTab === 'products' ? '' : 'none';
  document.getElementById('catShop').style.display = _catTab === 'shop' ? '' : 'none';
  document.querySelectorAll('#catTabs .cat-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === _catTab));
  if (_catTab === 'shop') loadShopWeb();
}

async function loadCatalogue() {
  _catPlanTabs();
  catalogueTab(_catTab);
  if (_catTab === 'shop') return;
  const grid = document.getElementById('catGrid');
  if (!allProducts.length) {
    if (grid) grid.innerHTML = '<div class="cat-empty">⏳ Loading products…</div>';
    try { await loadCachedData(true); } catch (e) { console.warn('[catalogue]', e.message); }
  }
  renderCatalogue();
  // Stock left, for every role (stockLevels copy; see js/orders.js _loadStock).
  if (typeof _loadStock === 'function' && !_stockLoaded) _loadStock().then(renderCatalogue).catch(() => {});
}

// Price shown big: the carton price when sold by carton, else per pcs.
function _catPrices(p) {
  const size = Number(p.ctnSize ?? p.ctn_size) || 0;
  const ctn = p.ctnPrice ?? p.ctn_price ?? null;
  return size > 0 && ctn ? { main: ctn, per: 'ctn', sub: `${fmt(p.price)} / pcs · ${size} pcs per ctn`, size } : { main: p.price, per: p.unit || 'pcs', sub: '', size };
}
function _catStock(p) {
  if (p.stockStatus === 'out_of_stock') return { cls: 'out', label: 'Out of stock', out: true };
  const st = typeof _getStock === 'function' ? _getStock(p) : null;
  const avail = st && typeof _availableQty === 'function' ? _availableQty(st) : null;
  if (avail === null) return { cls: 'ok', label: 'Available', out: false };
  if (avail <= 0) return { cls: 'out', label: 'Out of stock', out: true };
  return { cls: avail <= (st.minStock || 5) ? 'low' : 'ok', label: `${avail} ${st.unit || p.unit || 'pcs'} left`, out: false };
}

function catalogueSearch(v) { _catQ = String(v || '').toLowerCase().trim(); renderCatalogue(); }
function catalogueCat(c) { _catCat = c || ''; renderCatalogue(); }

function renderCatalogue() {
  const grid = document.getElementById('catGrid'), chips = document.getElementById('catChips'), count = document.getElementById('catCount');
  if (!grid) return;
  const cats = [...new Set(allProducts.map(p => p.category || 'Other'))].sort((a, b) => a.localeCompare(b));
  if (_catCat && !cats.includes(_catCat)) _catCat = '';
  if (chips) chips.innerHTML = ['', ...cats].map(c => `<button class="cat-chip${c === _catCat ? ' active' : ''}" onclick="catalogueCat(${escH(JSON.stringify(c))})">${c ? escH(c) : 'All'}</button>`).join('');
  const list = allProducts
    .filter(p => !_catCat || (p.category || 'Other') === _catCat)
    .filter(p => !_catQ || [p.name, p.sku, p.category, p.barcode].some(v => String(v || '').toLowerCase().includes(_catQ)))
    .map(p => ({ p, s: _catStock(p) }))
    .sort((a, b) => (a.s.out - b.s.out) || String(a.p.name || '').localeCompare(String(b.p.name || '')));
  if (count) count.textContent = `${list.length} product${list.length === 1 ? '' : 's'}`;
  grid.innerHTML = list.map(({ p, s }) => {
    const pr = _catPrices(p);
    return `<button class="cat-card${s.out ? ' is-out' : ''}" onclick="openCatalogueItem('${escH(p.id)}')">
      <div class="cat-photo">${p.photo ? `<img src="${escH(p.photo)}" alt="" loading="lazy">` : '<span>📦</span>'}</div>
      <div class="cat-body">
        <div class="cat-name">${escH(p.name || '')}</div>
        <div class="cat-price">${fmt(pr.main)}<span>/${escH(pr.per)}</span></div>
        ${pr.sub ? `<div class="cat-sub">${escH(pr.sub)}</div>` : ''}
        <span class="cat-stock ${s.cls}">${escH(s.label)}</span>
      </div></button>`;
  }).join('') || `<div class="cat-empty">${allProducts.length ? 'No products match your search' : 'No products yet'}</div>`;
}

function openCatalogueItem(id) {
  const p = allProducts.find(x => x.id === id); if (!p) return;
  const pr = _catPrices(p), s = _catStock(p);
  const rows = [
    ['Price per pcs', fmt(p.price)],
    pr.size > 0 ? ['Carton', `${fmt(pr.main)} · ${pr.size} pcs`] : null,
    ['Unit', p.unit || 'pcs'],
    p.sku ? ['SKU', p.sku] : null,
    p.category ? ['Category', p.category] : null,
    ['Stock', s.label],
  ].filter(Boolean);
  document.getElementById('mCatItemBody').innerHTML = `
    <div class="cat-big">${p.photo ? `<img src="${escH(p.photo)}" alt="">` : '<span>📦</span>'}</div>
    <div style="font-family:Syne,sans-serif;font-size:17px;font-weight:700;margin:12px 0 2px">${escH(p.name || '')}</div>
    <div class="cat-price" style="font-size:20px">${fmt(pr.main)}<span>/${escH(pr.per)}</span></div>
    <span class="cat-stock ${s.cls}" style="margin-top:6px">${escH(s.label)}</span>
    <div style="margin-top:12px;border-top:1px solid var(--bdr)">${rows.map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px solid var(--bdr);font-size:13px"><span style="color:var(--tx3)">${escH(k)}</span><strong style="text-align:right">${escH(v)}</strong></div>`).join('')}</div>
    ${p.description ? `<div style="font-size:12px;color:var(--tx2);margin-top:10px;white-space:pre-line">${escH(p.description)}</div>` : ''}
    <div style="display:flex;gap:8px;margin-top:16px">
      <button class="btn btn-ghost" style="flex:1" onclick="shareCatalogueItem('${escH(p.id)}')">📤 Share</button>
      ${CU && ['sales_rep', 'admin', 'sub_admin'].includes(CU.role) && !s.out ? `<button class="btn btn-primary" style="flex:1" onclick="closeM('mCatItem');openNewOrder()">🛒 New order</button>` : ''}
    </div>`;
  openM('mCatItem');
}

// Text for a customer: name, price and where to order.
function catalogueShareText(p) {
  const pr = _catPrices(p);
  return `*${p.name}*\n${fmt(p.price)} / pcs${pr.size > 0 ? `\n${fmt(pr.main)} / carton (${pr.size} pcs)` : ''}\n\nOrder from your salesman or online: ${CATALOGUE_URL}`;
}
async function shareCatalogueItem(id) {
  const p = allProducts.find(x => x.id === id); if (!p) return;
  const text = catalogueShareText(p);
  try {
    const Sh = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Share;
    if (Sh && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()) { await Sh.share({ title: p.name, text, dialogTitle: 'Share product' }); return; }
    if (navigator.share) { await navigator.share({ title: p.name, text }); return; }
    await navigator.clipboard.writeText(text); showToast('Product details copied ✅', 'success');
  } catch (e) { if (e && e.name !== 'AbortError') showToast('Could not share: ' + e.message, 'error'); }
}
