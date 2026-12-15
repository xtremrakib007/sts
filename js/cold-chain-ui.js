// ═══════════════ COLD CHAIN (screens) ═══════════════
// My Deliveries shows "🌡️ Check temperatures before you leave" when today's
// load has frozen or fresh goods (js/product-storage.js). The driver enters
// the freezer / chiller temperature and takes a photo of the thermometer;
// saved to coldChecks. The server (functions coldCheckCreated) marks it ok or
// too warm and tells the admins. Rules in js/cold-chain.js.

let _ccToday = null;    // { date, check } — today's latest check of this person
let _ccNeed = null;
let _ccPhoto = '';

function _ccEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }
function _ccSF() { return window.__SF; }
// Who records temperatures is the admin's choice (js/feature-access.js): by default the store team.
function ccCanUse() { return !!CU && typeof FeatureAccess !== 'undefined' && FeatureAccess.can(window.__featureCfg, 'coldChain', CU); }

// Frozen / fresh / other for an order line: the product's setting, else the name.
function _ccStoreOf(it) {
  if (typeof ProductStorage === 'undefined') return 'other';
  const p = (allProducts || []).find(x => x.id === (it.pid || it.productId));
  return ProductStorage.storageOf(p || { name: it.name });
}

async function _ccLoadToday(force) {
  const today = todayStr();
  if (!force && _ccToday && _ccToday.date === today) return _ccToday.check;
  const SF = _ccSF();
  // Limits set in the ERP (config/coldChain), once per session.
  if (window.__coldCfg === undefined) {
    window.__coldCfg = null;
    try { const c = await SF.getDoc(SF.doc(SF.db, 'config', 'coldChain')); if (c.exists()) window.__coldCfg = c.data(); } catch (e) { /* defaults */ }
  }
  let check = null;
  try {
    const q = SF.query(SF.collection(SF.db, 'coldChecks'), SF.where('by', '==', CU.uid), SF.where('date', '==', today));
    const list = (await SF.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() }));
    check = list.sort((a, b) => String(b.at).localeCompare(String(a.at)))[0] || null;
  } catch (e) { console.warn('[ColdChain]', e.message); }
  _ccToday = { date: today, check };
  return check;
}

/** Banner on My Deliveries. orders: this driver's orders. */
async function coldChainBar(orders) {
  const box = document.getElementById('coldBar');
  if (!box || typeof ColdChain === 'undefined' || !ccCanUse()) return;
  const open = (orders || []).filter(o => !['Delivered', 'Cancelled', 'Failed'].includes(o.status));
  const need = ColdChain.needs(open, _ccStoreOf);
  _ccNeed = need;
  if (!need.frozen && !need.fresh) { box.innerHTML = ''; return; }
  const c = await _ccLoadToday();
  const what = [need.frozen ? '❄️ frozen' : '', need.fresh ? '🥬 fresh' : ''].filter(Boolean).join(' and ');
  if (!c) {
    box.innerHTML = `<div class="card" style="padding:12px 14px;margin-bottom:12px;border-left:4px solid var(--ylw)">
      <div style="font-weight:700">🌡️ Check temperatures before you leave</div>
      <div style="font-size:12px;color:var(--tx3);margin:2px 0 8px">Today's load has ${what} goods.</div>
      <button class="btn btn-primary btn-sm" onclick="openColdCheck()">🌡️ Record temperatures</button></div>`;
    return;
  }
  const v = ColdChain.verdict(c);
  box.innerHTML = `<div class="card" style="padding:10px 14px;margin-bottom:12px;border-left:4px solid ${v.ok ? 'var(--grn)' : 'var(--red)'}">
    <div style="display:flex;justify-content:space-between;gap:8px;align-items:center">
      <div><div style="font-weight:700">${v.ok ? '✅ Temperatures checked' : '⚠️ Too warm'} · ${_ccEsc(ColdChain.hhmm(c.at))}</div>
        <div style="font-size:12px;color:var(--tx3)">${_ccEsc(ColdChain.label(c))}${v.ok ? '' : ' — ' + _ccEsc(v.problems.join('; '))}</div></div>
      <button class="btn btn-ghost btn-sm" onclick="openColdCheck()">Check again</button></div></div>`;
}

function _ccModal() {
  let el = document.getElementById('mColdCheck');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mColdCheck'; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:460px"><div class="mhdr"><div class="mttl">🌡️ Temperature check</div>
    <button class="mcls" onclick='closeM("mColdCheck")'>✕</button></div><div class="mbody" id="ccBody"></div>
    <div class="mfoot"><button class="btn btn-ghost btn-sm" onclick='closeM("mColdCheck")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="ccSave" onclick="saveColdCheck()">Save</button></div></div>`;
  document.body.appendChild(el);
  return el;
}

/** The form (from the banner or Menu → 🌡️ Temperature check). */
function openColdCheck() {
  if (!ccCanUse()) { showToast('The admin has not given you the temperature check', 'warn'); return; }
  const need = _ccNeed || { frozen: true, fresh: true };
  const L = ColdChain.limits(window.__coldCfg);
  _ccPhoto = '';
  _ccModal();
  document.getElementById('ccBody').innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Read the thermometer in the freezer box / chiller and take a photo of it.</div>
    <div class="fgrp"><label class="flbl">❄️ Freezer °C${need.frozen ? ' *' : ''} <span style="color:var(--tx3);font-weight:400">(${L.frozenMax} °C or colder)</span></label>
      <input class="finp" id="ccFrozen" type="number" inputmode="decimal" step="0.1" placeholder="e.g. -18"></div>
    <div class="fgrp"><label class="flbl">🥬 Chiller °C${need.fresh ? ' *' : ''} <span style="color:var(--tx3);font-weight:400">(${L.chilledMin} to ${L.chilledMax} °C)</span></label>
      <input class="finp" id="ccChilled" type="number" inputmode="decimal" step="0.1" placeholder="e.g. 3"></div>
    <div class="fgrp"><label class="flbl">Vehicle no.</label><input class="finp" id="ccVehicle" maxlength="20" placeholder="e.g. WXY 1234"></div>
    <div class="fgrp"><label class="flbl">Photo of the thermometer *</label>
      <input type="file" accept="image/*" capture="environment" class="finp" onchange="_ccPhotoPick(this)">
      <img id="ccPrev" style="display:none;max-width:100%;max-height:180px;margin-top:8px;border-radius:8px"></div>
    <div class="fgrp"><label class="flbl">Note</label><input class="finp" id="ccNote" maxlength="300" placeholder="e.g. freezer door seal loose"></div>`;
  openM('mColdCheck');
}

function _ccPhotoPick(input) {
  const f = input.files && input.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    _ccPhoto = c.toDataURL('image/jpeg', 0.6);
    if (_ccPhoto.length > ColdChain.MAX_PHOTO) _ccPhoto = c.toDataURL('image/jpeg', 0.4);
    URL.revokeObjectURL(img.src);
    if (_ccPhoto.length > ColdChain.MAX_PHOTO) { _ccPhoto = ''; showToast('Photo too large, try again', 'error'); return; }
    const p = document.getElementById('ccPrev'); p.src = _ccPhoto; p.style.display = '';
  };
  img.src = URL.createObjectURL(f);
}

async function saveColdCheck() {
  const need = _ccNeed || { frozen: false, fresh: false };
  const ok = ColdChain.validate({
    frozenTemp: document.getElementById('ccFrozen').value, chilledTemp: document.getElementById('ccChilled').value,
    vehicleNo: document.getElementById('ccVehicle').value, note: document.getElementById('ccNote').value,
  }, need, _ccPhoto.length);
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('ccSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const hasGps = typeof _userLat === 'number' && typeof _userLng === 'number';
  try {
    const SF = _ccSF();
    const rec = { ...ok.rec, need: { frozen: !!need.frozen, fresh: !!need.fresh }, photo: _ccPhoto,
      gps: hasGps ? { lat: _userLat, lng: _userLng } : null, date: todayStr(), at: new Date().toISOString(),
      by: CU.uid, byName: CU.name || CU.email || '', zoneId: CU.zoneId || null };
    const ref = await SF.addDoc(SF.collection(SF.db, 'coldChecks'), rec);
    _ccToday = { date: rec.date, check: { id: ref.id, ...rec } };
    closeM('mColdCheck');
    const v = ColdChain.verdict(rec, window.__coldCfg);
    showToast(v.ok ? '✅ Temperatures saved' : '⚠️ Too warm — the office has been told. ' + v.problems[0], v.ok ? 'success' : 'warn');
    if (typeof loadMyDeliveries === 'function' && document.getElementById('pageDelivery')?.classList.contains('active')) loadMyDeliveries();
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Save'; } }
}
