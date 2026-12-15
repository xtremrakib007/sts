// ═══════════════ FREE SAMPLES AND DISPLAY GIFTS (screens) ═══════════════
// Outlet → 🎁 Free goods, or Menu → 🎁 Free samples & gifts: pick the outlet,
// the kind (sample, display gift, promotion freebie, goodwill), the products
// and quantities, a photo (required for a display gift). Shows this month's
// allowance. Saved to freeGoods (status 'submitted'); the office approves it
// in the ERP. Rules in js/free-goods.js.

let _fgPhoto = '';
let _fgLines = [];
let _fgMine = { month: '', list: [] };
let _fgCfg; // config/freeGoods, once per session

function _fgEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }
function _fgSF() { return window.__SF; }
// Who may give free goods is the admin's choice (js/feature-access.js).
function fgCanUse() { return !!CU && typeof FeatureAccess !== 'undefined' && FeatureAccess.can(window.__featureCfg, 'freeGoods', CU); }

async function _fgLoad(force) {
  const SF = _fgSF(), month = todayStr().slice(0, 7);
  if (_fgCfg === undefined) {
    _fgCfg = null;
    try { const c = await SF.getDoc(SF.doc(SF.db, 'config', 'freeGoods')); if (c.exists()) _fgCfg = c.data(); } catch (e) { /* default allowance */ }
  }
  if (force || _fgMine.month !== month) {
    try {
      const q = SF.query(SF.collection(SF.db, 'freeGoods'), SF.where('by', '==', CU.uid), SF.where('month', '==', month));
      _fgMine = { month, list: (await SF.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() })) };
    } catch (e) { console.warn('[FreeGoods]', e.message); _fgMine = { month, list: [] }; }
  }
}

function _fgModal() {
  let el = document.getElementById('mFreeGoods');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mFreeGoods'; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:500px"><div class="mhdr"><div class="mttl">🎁 Free samples &amp; gifts</div>
    <button class="mcls" onclick='closeM("mFreeGoods")'>✕</button></div><div class="mbody" id="fgBody"></div>
    <div class="mfoot" id="fgFoot"></div></div>`;
  document.body.appendChild(el);
  return el;
}

function _fgPrice(p) { return Number(p && (p.price ?? p.unitPrice)) || 0; }

/** The form. outletId: from the outlet page (optional). */
async function openFreeGoods(outletId) {
  if (!fgCanUse()) { showToast('The admin has not given you free samples & gifts', 'warn'); return; }
  _fgPhoto = ''; _fgLines = [];
  _fgModal();
  document.getElementById('fgBody').innerHTML = '<div style="text-align:center;padding:20px;color:var(--tx3)">Loading…</div>';
  openM('mFreeGoods');
  await _fgLoad();
  const outlets = (allOutlets || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const prods = (allProducts || []).filter(p => p.active !== false).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const T = FreeGoods.TYPES;
  document.getElementById('fgBody').innerHTML = `
    <div id="fgBudget"></div>
    <div class="fgrp"><label class="flbl">Outlet *</label><select class="finp" id="fgOutlet"><option value="">— choose —</option>
      ${outlets.map(o => `<option value="${_fgEsc(o.id)}"${o.id === outletId ? ' selected' : ''}>${_fgEsc(o.name || o.id)}</option>`).join('')}</select></div>
    <div class="fgrp"><label class="flbl">What is it? *</label><select class="finp" id="fgType" onchange="_fgPhotoHint()">
      ${Object.entries(T).map(([k, t]) => `<option value="${k}">${t.icon} ${_fgEsc(t.label)}</option>`).join('')}</select></div>
    <div class="fgrp"><label class="flbl">Products *</label>
      <div style="display:flex;gap:6px"><select class="finp" id="fgProd" style="flex:1"><option value="">— product —</option>
        ${prods.map(p => `<option value="${_fgEsc(p.id)}">${_fgEsc(p.name)}</option>`).join('')}</select>
        <input class="finp" id="fgQty" type="number" inputmode="numeric" min="1" step="1" value="1" style="width:70px">
        <button class="btn btn-ghost btn-sm" onclick="_fgAdd()">＋</button></div>
      <div id="fgLines" style="margin-top:8px"></div></div>
    <div class="fgrp"><label class="flbl" id="fgPhotoLbl">Photo</label>
      <input type="file" accept="image/*" capture="environment" class="finp" onchange="_fgPhotoPick(this)">
      <img id="fgPrev" style="display:none;max-width:100%;max-height:180px;margin-top:8px;border-radius:8px"></div>
    <div class="fgrp"><label class="flbl">Note</label><input class="finp" id="fgNote" maxlength="300" placeholder="e.g. new flavour for the owner to try"></div>
    ${_fgMineHtml()}`;
  document.getElementById('fgFoot').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mFreeGoods")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="fgSave" onclick="saveFreeGoods()">Save</button>`;
  _fgPhotoHint(); _fgRender();
}

function _fgPhotoHint() {
  const t = FreeGoods.TYPES[document.getElementById('fgType')?.value] || {};
  const l = document.getElementById('fgPhotoLbl');
  if (l) l.textContent = t.photo ? 'Photo of the display *' : 'Photo (optional)';
}

function _fgAdd() {
  const pid = document.getElementById('fgProd').value;
  const qty = Math.round(Number(document.getElementById('fgQty').value) || 0);
  if (!pid || qty <= 0) { showToast('Choose a product and quantity', 'warn'); return; }
  const p = (allProducts || []).find(x => x.id === pid) || {};
  const cur = _fgLines.find(l => l.pid === pid);
  if (cur) cur.qty += qty; else _fgLines.push({ pid, name: p.name || '', qty, unitPrice: _fgPrice(p) });
  document.getElementById('fgQty').value = 1;
  _fgRender();
}

function _fgRemove(i) { _fgLines.splice(i, 1); _fgRender(); }

function _fgRender() {
  const box = document.getElementById('fgLines');
  if (box) box.innerHTML = _fgLines.map((l, i) => `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:12px;padding:5px 0;border-bottom:1px solid var(--bdr)">
    <span>${_fgEsc(l.name)} × <strong>${l.qty}</strong></span><span>${fmt(l.qty * l.unitPrice)} <button class="btn btn-ghost btn-sm" style="padding:1px 7px" onclick="_fgRemove(${i})">✕</button></span></div>`).join('');
  const a = FreeGoods.allowance(_fgMine.list, CU.uid, todayStr().slice(0, 7), _fgCfg, FreeGoods.value(_fgLines));
  const b = document.getElementById('fgBudget');
  if (b) b.innerHTML = `<div style="font-size:12px;padding:8px 10px;border-radius:8px;margin-bottom:10px;background:${a.over ? 'rgba(239,68,68,.08)' : 'rgba(34,197,94,.08)'}">
    This month: <strong>${fmt(a.used)}</strong> of <strong>${fmt(a.budget)}</strong> allowance used${_fgLines.length ? ` · with this: <strong style="color:${a.over ? 'var(--red)' : 'inherit'}">${fmt(a.after)}</strong>` : ''}
    ${a.over ? '<div style="color:var(--red);margin-top:2px">Over your allowance — the office will check it.</div>' : ''}</div>`;
}

function _fgMineHtml() {
  const list = _fgMine.list.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!list.length) return '';
  const st = { submitted: ['bdg-ylw', 'Waiting'], approved: ['bdg-grn', 'Approved'], rejected: ['bdg-red', 'Rejected'] };
  return `<div style="font-size:12px;font-weight:700;margin:14px 0 6px">My free goods this month</div>${list.map(r => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:6px 0;border-top:1px solid var(--bdr)">
    <div><div style="font-weight:600">${_fgEsc(r.outletName || '')}</div><div style="font-size:10px;color:var(--tx3)">${_fgEsc(r.date)} · ${_fgEsc(FreeGoods.label(r.type))} · ${(r.lines || []).map(l => _fgEsc(l.name) + ' × ' + l.qty).join(', ')}</div>
      ${r.decisionNote ? `<div style="font-size:10px;color:var(--tx2)">Office: ${_fgEsc(r.decisionNote)}</div>` : ''}</div>
    <div style="text-align:right">${fmt(r.value)}<div><span class="bdg ${(st[r.status] || st.submitted)[0]}" style="font-size:10px">${(st[r.status] || st.submitted)[1]}</span></div></div></div>`).join('')}`;
}

function _fgPhotoPick(input) {
  const f = input.files && input.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    _fgPhoto = c.toDataURL('image/jpeg', 0.6);
    if (_fgPhoto.length > FreeGoods.MAX_PHOTO) _fgPhoto = c.toDataURL('image/jpeg', 0.4);
    URL.revokeObjectURL(img.src);
    if (_fgPhoto.length > FreeGoods.MAX_PHOTO) { _fgPhoto = ''; showToast('Photo too large, try again', 'error'); return; }
    const p = document.getElementById('fgPrev'); p.src = _fgPhoto; p.style.display = '';
  };
  img.src = URL.createObjectURL(f);
}

async function saveFreeGoods() {
  const ok = FreeGoods.validate({
    outletId: document.getElementById('fgOutlet').value, type: document.getElementById('fgType').value,
    lines: _fgLines, note: document.getElementById('fgNote').value,
  }, _fgPhoto.length);
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('fgSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const hasGps = typeof _userLat === 'number' && typeof _userLng === 'number';
  const o = (allOutlets || []).find(x => x.id === ok.rec.outletId) || {};
  const date = todayStr();
  const a = FreeGoods.allowance(_fgMine.list, CU.uid, date.slice(0, 7), _fgCfg, ok.rec.value);
  try {
    const SF = _fgSF();
    const rec = { ...ok.rec, outletName: o.name || '', photo: _fgPhoto, gps: hasGps ? { lat: _userLat, lng: _userLng } : null,
      date, month: date.slice(0, 7), at: new Date().toISOString(), overBudget: a.over,
      by: CU.uid, byName: CU.name || CU.email || '', zoneId: CU.zoneId || o.zoneId || null, status: 'submitted' };
    const ref = await SF.addDoc(SF.collection(SF.db, 'freeGoods'), rec);
    _fgMine.list.push({ id: ref.id, ...rec });
    closeM('mFreeGoods');
    showToast(a.over ? '🎁 Saved — over your allowance, the office will check it' : '🎁 Saved — waiting for the office', a.over ? 'warn' : 'success');
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Save'; } }
}
