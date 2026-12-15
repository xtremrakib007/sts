// ═══════════════ SHELF & COMPETITOR CHECK (screens) ═══════════════
// Required before a rep checks out of an outlet (js/outlet-visits.js asks
// ShelfCheckUI.open first). The rep records our products on the shelf
// (on shelf / out of stock / not stocked, shelf price, facings), takes shelf
// photos, notes competitors (price, promotion, new product) and a note.
// Rules in js/shelf-check.js. Saved to shelfChecks (+ shelfCheckPhotos).
// Menu → 🛒 Shelf Checks: the rep's own checks; admins and regional
// managers get the report (also on the ERP page "Shelf & competitors").

let _scState = null; // { visit, onDone, items:[], competitors:[], photos:[], promo:{} , closed }

function _scSF() { return window.__SF; }
function _scEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }

function _scModal(id, title) {
  let el = document.getElementById(id);
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = id; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:620px"><div class="mhdr"><div class="mttl" data-sc="title">${_scEsc(title)}</div>
    <button class="mcls" onclick='closeM("${id}")'>✕</button></div><div class="mbody" data-sc="body"></div><div class="mfoot" data-sc="foot"></div></div>`;
  document.body.appendChild(el);
  return el;
}

// The check already saved for this visit (another phone, or before a restart).
async function _scForVisit(visitId) {
  const SF = _scSF();
  try {
    const q = SF.query(SF.collection(SF.db, 'shelfChecks'), SF.where('createdBy', '==', CU.uid), SF.where('outletVisitId', '==', visitId), SF.limit(1));
    const d = (await SF.getDocs(q)).docs[0];
    return d ? d.id : null;
  } catch (e) { return null; }
}

/** Opens the check for the open visit; onDone runs once it is saved. */
async function openShelfCheck(visit, onDone) {
  if (!visit) return;
  const found = await _scForVisit(visit.id);
  if (found) {
    if (window.OutletVisits) OutletVisits.markShelfDone(visit.id, found);
    if (onDone) onDone();
    return;
  }
  let orders = [];
  try { orders = (await sfGet('orders', [window.__SF.where('outletId', '==', visit.outletId)])).map(d => d.data()); } catch (e) { /* new outlet */ }
  const byId = Object.fromEntries((allProducts || []).map(p => [p.id, p]));
  const items = ShelfCheck.productsForOutlet(orders, allProducts, todayStr())
    .map(p => ({ pid: p.pid, name: p.name, listPrice: (byId[p.pid] || {}).price, status: '', price: '', facings: '' }));
  _scState = { visit, onDone, items, competitors: [], photos: [], promo: {}, closed: false };
  const el = _scModal('mShelfCheck', '🛒 Shelf check');
  el.querySelector('[data-sc="title"]').textContent = '🛒 Shelf check — ' + (visit.outletName || '');
  el.querySelector('[data-sc="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mShelfCheck")'>Later</button>
    <button class="btn btn-primary btn-sm" id="scSave" onclick="saveShelfCheck()">Save and check out</button>`;
  _scRender();
  openM('mShelfCheck');
}

function _scRender() {
  const s = _scState; if (!s) return;
  const el = document.getElementById('mShelfCheck');
  const opt = (v, t, cur) => `<option value="${v}"${cur === v ? ' selected' : ''}>${t}</option>`;
  const prodOpts = (allProducts || []).filter(p => !s.items.some(i => i.pid === p.id) && p.active !== false)
    .sort((a, b) => String(a.name).localeCompare(String(b.name))).map(p => `<option value="${_scEsc(p.id)}">${_scEsc(p.name)}</option>`).join('');
  el.querySelector('[data-sc="body"]').innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Needed before you check out. Prices are the shelf price the shop charges.</div>
    <label style="display:flex;gap:8px;align-items:center;font-size:13px;margin-bottom:12px">
      <input type="checkbox" id="scClosed" ${s.closed ? 'checked' : ''} onchange="_scSet('closed',this.checked)"> Shop closed / could not check the shelf</label>
    <div class="fgrp"><label class="flbl">${s.closed ? 'Photo of the shop *' : 'Shelf photos *'} <span style="color:var(--tx3);font-weight:400">(up to ${ShelfCheck.MAX_PHOTOS})</span></label>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px">${s.photos.map((p, i) => `<div style="position:relative">
        <img src="${p}" style="width:84px;height:84px;object-fit:cover;border-radius:8px">
        <button class="btn btn-red btn-xs" style="position:absolute;top:2px;right:2px;padding:0 6px" onclick="_scDelPhoto(${i})">✕</button></div>`).join('')}</div>
      ${s.photos.length < ShelfCheck.MAX_PHOTOS ? `<input type="file" accept="image/*" capture="environment" class="finp" onchange="_scPhotoPick(this,'shelf')">` : ''}</div>
    ${s.closed ? '' : `
    <div class="nav-sec" style="padding:8px 0 4px">Our products</div>
    <div style="display:flex;flex-direction:column;gap:8px">${s.items.map((it, i) => `
      <div style="border:1px solid var(--bdr);border-radius:10px;padding:8px 10px">
        <div style="display:flex;justify-content:space-between;gap:6px"><div style="font-size:13px;font-weight:600">${_scEsc(it.name)}</div>
          <button class="btn btn-ghost btn-xs" onclick="_scDelItem(${i})">✕</button></div>
        <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap">
          <select class="finp" style="flex:1;min-width:130px" onchange="_scItem(${i},'status',this.value)">
            ${opt('', 'Choose…', it.status)}${Object.entries(ShelfCheck.STATUSES).map(([k, t]) => opt(k, t, it.status)).join('')}</select>
          ${it.status === 'on_shelf' ? `
          <input class="finp" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Shelf price" style="width:105px" value="${_scEsc(it.price)}" oninput="_scItem(${i},'price',this.value,1)">
          <input class="finp" type="number" inputmode="numeric" min="1" step="1" placeholder="Facings" style="width:85px" value="${_scEsc(it.facings)}" oninput="_scItem(${i},'facings',this.value,1)">` : ''}
        </div></div>`).join('') || '<div style="font-size:12px;color:var(--tx3)">No recent orders at this outlet — add the products you see.</div>'}</div>
    <div style="display:flex;gap:6px;margin-top:8px"><select class="finp" id="scAddProd" style="flex:1"><option value="">+ Add one of our products…</option>${prodOpts}</select>
      <button class="btn btn-ghost btn-sm" onclick="_scAddItem()">Add</button></div>

    <div class="nav-sec" style="padding:14px 0 4px">Competitors</div>
    <div style="display:flex;flex-direction:column;gap:8px">${s.competitors.map((c, i) => `
      <div style="border:1px solid var(--bdr);border-radius:10px;padding:8px 10px">
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <input class="finp" placeholder="Brand" style="flex:1;min-width:100px" value="${_scEsc(c.brand)}" oninput="_scComp(${i},'brand',this.value)">
          <input class="finp" placeholder="Product" style="flex:2;min-width:130px" value="${_scEsc(c.product)}" oninput="_scComp(${i},'product',this.value)">
          <input class="finp" type="number" inputmode="decimal" min="0" step="0.01" placeholder="Price" style="width:90px" value="${_scEsc(c.price)}" oninput="_scComp(${i},'price',this.value)">
          <button class="btn btn-ghost btn-xs" onclick="_scDelComp(${i})">✕</button></div>
        <input class="finp" placeholder="Promotion (e.g. buy 2 free 1, RM1 off)" style="margin-top:6px" maxlength="200" value="${_scEsc(c.promo)}" oninput="_scComp(${i},'promo',this.value)">
        <div style="display:flex;gap:10px;align-items:center;margin-top:6px;flex-wrap:wrap;font-size:12px">
          <label style="display:flex;gap:5px;align-items:center"><input type="checkbox" ${c.isNew ? 'checked' : ''} onchange="_scComp(${i},'isNew',this.checked)"> New product</label>
          ${s.promo[i] ? `<img src="${s.promo[i]}" style="width:44px;height:44px;object-fit:cover;border-radius:6px"> <button class="btn btn-ghost btn-xs" onclick="_scDelPromo(${i})">✕ photo</button>`
            : `<label class="btn btn-ghost btn-xs" style="cursor:pointer">📷 Promo photo<input type="file" accept="image/*" capture="environment" style="display:none" onchange="_scPhotoPick(this,${i})"></label>`}
        </div></div>`).join('')}</div>
    <button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="_scAddComp()">+ Add competitor</button>`}

    <div class="fgrp" style="margin-top:12px"><label class="flbl">Note${s.closed ? ' *' : ''}</label>
      <textarea class="finp" id="scNote" rows="2" maxlength="500" placeholder="${s.closed ? 'e.g. shop closed on Friday prayers' : 'Anything the office should know'}" oninput="_scSet('note',this.value,1)">${_scEsc(s.note || '')}</textarea></div>`;
}

function _scSet(k, v, quiet) { _scState[k] = v; if (!quiet) _scRender(); }
function _scItem(i, k, v, quiet) { _scState.items[i][k] = v; if (!quiet) _scRender(); }
function _scComp(i, k, v) { _scState.competitors[i][k] = v; }
function _scDelItem(i) { _scState.items.splice(i, 1); _scRender(); }
function _scAddItem() {
  const id = document.getElementById('scAddProd').value; if (!id) return;
  const p = (allProducts || []).find(x => x.id === id); if (!p) return;
  _scState.items.push({ pid: p.id, name: p.name, listPrice: p.price, status: '', price: '', facings: '' }); _scRender();
}
function _scAddComp() { _scState.competitors.push({ brand: '', product: '', price: '', promo: '', isNew: false }); _scRender(); }
function _scDelComp(i) {
  _scState.competitors.splice(i, 1);
  const promo = {}; Object.entries(_scState.promo).forEach(([k, v]) => { const n = Number(k); if (n < i) promo[n] = v; else if (n > i) promo[n - 1] = v; });
  _scState.promo = promo; _scRender();
}
function _scDelPhoto(i) { _scState.photos.splice(i, 1); _scRender(); }
function _scDelPromo(i) { delete _scState.promo[i]; _scRender(); }

// Shrink to ~1024px JPEG (as for proof of delivery). kind: 'shelf' or a competitor row.
function _scPhotoPick(input, kind) {
  const f = input.files && input.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let data = c.toDataURL('image/jpeg', 0.6);
    if (data.length > ShelfCheck.MAX_PHOTO) data = c.toDataURL('image/jpeg', 0.4);
    URL.revokeObjectURL(img.src);
    if (data.length > ShelfCheck.MAX_PHOTO) { showToast('Photo too large, try again', 'error'); return; }
    if (kind === 'shelf') _scState.photos.push(data); else _scState.promo[kind] = data;
    _scRender();
  };
  img.src = URL.createObjectURL(f);
}

async function saveShelfCheck() {
  const s = _scState; if (!s) return;
  s.note = (document.getElementById('scNote') || {}).value || s.note || '';
  const ok = ShelfCheck.validate({ outletId: s.visit.outletId, closed: s.closed, items: s.items, competitors: s.competitors, note: s.note }, s.photos.length);
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('scSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const SF = _scSF();
  try {
    const ref = SF.doc(SF.collection(SF.db, 'shelfChecks'));
    const now = new Date().toISOString();
    const outlet = (allOutlets || []).find(o => o.id === s.visit.outletId) || {};
    // Promo photos follow their competitor row (blank rows were dropped by validate).
    const keep = s.competitors.map((c, i) => (String(c.brand || '').trim() || String(c.product || '').trim()) ? i : -1).filter(i => i >= 0);
    const photos = s.photos.map(p => ({ kind: 'shelf', photo: p }));
    if (!s.closed) keep.forEach((orig, n) => { if (s.promo[orig]) photos.push({ kind: 'promo', comp: n, photo: s.promo[orig] }); });
    const base = { checkId: ref.id, outletId: s.visit.outletId, createdBy: CU.uid, createdAt: now };
    const photoIds = [];
    for (const p of photos) {
      const pr = await SF.addDoc(SF.collection(SF.db, 'shelfCheckPhotos'), { ...base, ...p });
      photoIds.push({ id: pr.id, kind: p.kind, ...(p.comp != null ? { comp: p.comp } : {}) });
    }
    const hasGps = typeof _userLat === 'number' && typeof _userLng === 'number';
    await SF.setDoc(ref, {
      outletId: s.visit.outletId, outletName: s.visit.outletName || outlet.name || '', outletVisitId: s.visit.id,
      zoneId: CU.zoneId || outlet.zoneId || null, area: outlet.area || outlet.city || '',
      date: todayStr(), at: now, ...ok.check, photos: photoIds,
      gps: hasGps ? { lat: _userLat, lng: _userLng } : null,
      createdBy: CU.uid, createdByName: CU.name || CU.email || '', createdAt: now,
    });
    if (window.OutletVisits) OutletVisits.markShelfDone(s.visit.id, ref.id);
    closeM('mShelfCheck');
    showToast('🛒 Shelf check saved', 'success');
    const done = s.onDone; _scState = null;
    if (done) done();
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Save and check out'; } }
}

// ── Menu → 🛒 Shelf Checks ──
// Admins and regional managers: the report for 7 / 30 / 90 days.
// Reps: their own checks.
async function openShelfReport(days) {
  days = days || 30;
  const SF = _scSF();
  const el = _scModal('mShelfReport', '🛒 Shelf Checks');
  const mgr = isAdmin();
  el.querySelector('[data-sc="title"]').textContent = mgr ? '🛒 Shelf & competitor report' : '🛒 My Shelf Checks';
  el.querySelector('[data-sc="body"]').innerHTML = '<div style="text-align:center;padding:30px;color:var(--tx3)">Loading…</div>';
  el.querySelector('[data-sc="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mShelfReport")'>Close</button>`;
  openM('mShelfReport');
  const since = new Date(Date.now() - days * 86400000).toISOString();
  let list = [];
  try {
    const col = SF.collection(SF.db, 'shelfChecks');
    const q = mgr ? SF.query(col, SF.where('at', '>=', since), SF.orderBy('at', 'desc'), SF.limit(1000))
      : SF.query(col, SF.where('createdBy', '==', CU.uid), SF.limit(300));
    list = (await SF.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() })).filter(c => String(c.at || '') >= since);
  } catch (e) { el.querySelector('[data-sc="body"]').innerHTML = `<div style="color:var(--red);padding:20px">${_scEsc(e.message)}</div>`; return; }
  // Regional managers see their own region.
  if (CU.role === 'sub_admin' && CU.zoneId) list = list.filter(c => !c.zoneId || c.zoneId === CU.zoneId);
  const tabs = [7, 30, 90].map(d => `<button class="btn ${d === days ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="openShelfReport(${d})">${d} days</button>`).join(' ');
  el.querySelector('[data-sc="body"]').innerHTML = `<div style="display:flex;gap:6px;margin-bottom:12px">${tabs}</div>`
    + ShelfCheck.reportHtml(ShelfCheck.summary(list, allProducts), _scEsc, fmt);
}

// The photos of one check (shelf and competitor promotions).
async function viewShelfPhotos(checkId) {
  const SF = _scSF();
  try {
    const snaps = await SF.getDocs(SF.query(SF.collection(SF.db, 'shelfCheckPhotos'), SF.where('checkId', '==', checkId)));
    const ph = snaps.docs.map(d => d.data()).filter(p => /^data:image\/jpeg;base64,/.test(p.photo || ''));
    const el = _scModal('mShelfPhotos', '📷 Shelf photos');
    el.querySelector('[data-sc="body"]').innerHTML = ph.length ? ph.map(p => `<div style="margin-bottom:10px"><div style="font-size:11px;color:var(--tx3)">${p.kind === 'promo' ? 'Competitor promotion' : 'Shelf'}</div>
      <img src="${p.photo}" style="max-width:100%;border-radius:8px"></div>`).join('') : '<div style="padding:20px;color:var(--tx3)">No photos</div>';
    el.querySelector('[data-sc="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mShelfPhotos")'>Close</button>`;
    openM('mShelfPhotos');
  } catch (e) { showToast('Could not load photos: ' + e.message, 'error'); }
}

window.ShelfCheckUI = { open: openShelfCheck };
