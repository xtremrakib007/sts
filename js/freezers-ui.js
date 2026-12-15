// ═══════════════ FREEZERS AT OUTLETS (screens) ═══════════════
// The freezer check at a visit (🧊 on the visit bar) or from the outlet
// page: which of our freezers, is it there, working, how cold, only our
// stock inside, clean, and a photo. Saved to freezerChecks; the server
// (functions freezerCheckCreated) updates the freezer and tells the admins
// about problems. Freezers are registered in the ERP (🧊 Freezers).
// Rules in js/freezers.js.

let _fzState = { outletId: '', visitId: '', freezers: [], ans: {}, photo: '' };

function _fzEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }
function fzCanUse() { return !!CU && ['sales_rep', 'sub_admin', 'admin'].includes(CU.role); }

function _fzModal() {
  let el = document.getElementById('mFreezerCheck');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mFreezerCheck'; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:480px"><div class="mhdr"><div class="mttl">🧊 Freezer check</div>
    <button class="mcls" onclick='closeM("mFreezerCheck")'>✕</button></div><div class="mbody" id="fzBody"></div>
    <div class="mfoot"><button class="btn btn-ghost btn-sm" onclick='closeM("mFreezerCheck")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="fzSave" onclick="saveFreezerCheck()">Save</button></div></div>`;
  document.body.appendChild(el);
  return el;
}

/** Our freezers at an outlet (registered in the ERP). */
async function _fzAtOutlet(outletId) {
  const SF = window.__SF;
  const snap = await SF.getDocs(SF.query(SF.collection(SF.db, 'freezers'), SF.where('outletId', '==', outletId), SF.limit(20)));
  return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(f => f.status === 'at_outlet');
}

async function openFreezerCheck(outletId, visitId) {
  if (!fzCanUse()) { showToast('Only reps check freezers', 'warn'); return; }
  const open = window.OutletVisits && OutletVisits.current ? OutletVisits.current() : null;
  outletId = outletId || (open && open.outletId) || '';
  if (!outletId) { showToast('Check in at the outlet first', 'warn'); return; }
  visitId = visitId || (open && open.outletId === outletId ? open.id : '');
  _fzModal();
  const body = document.getElementById('fzBody');
  const save = document.getElementById('fzSave');
  body.innerHTML = '<div style="text-align:center;padding:20px;color:var(--tx3)">Loading…</div>';
  save.style.display = 'none';
  openM('mFreezerCheck');
  let list = [];
  try { list = await _fzAtOutlet(outletId); }
  catch (e) { body.innerHTML = `<div style="color:var(--red);font-size:13px">Could not load the freezers: ${_fzEsc(e.message)}</div>`; return; }
  const o = (allOutlets || []).find(x => x.id === outletId) || {};
  _fzState = { outletId, visitId, freezers: list, ans: {}, photo: '' };
  if (!list.length) {
    body.innerHTML = `<div style="text-align:center;padding:16px;font-size:13px;color:var(--tx2)">No freezer of ours is registered at <strong>${_fzEsc(o.name || outletId)}</strong>.<br><br>
      <span style="font-size:12px;color:var(--tx3)">If there is one, tell the office its serial number (on the sticker at the back) so they add it in ERP → 🧊 Freezers.</span></div>`;
    return;
  }
  save.style.display = '';
  const F = Freezers;
  const last = (f) => f.lastCheck && f.lastCheck.date ? `last checked ${_fzEsc(f.lastCheck.date)}${f.lastCheck.byName ? ' by ' + _fzEsc(f.lastCheck.byName) : ''}` : 'never checked';
  body.innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:8px">${_fzEsc(o.name || '')}</div>
    <div class="fgrp"><label class="flbl">Freezer *</label><select class="finp" id="fzFreezer">
      ${list.map(f => `<option value="${_fzEsc(f.id)}">${_fzEsc(f.serialNo)}${f.model ? ' · ' + _fzEsc(f.model) : ''}${f.capacityL ? ' · ' + f.capacityL + ' L' : ''} — ${last(f)}</option>`).join('')}</select></div>
    <div id="fzQs"></div>
    <div id="fzMore">
      <div class="fgrp"><label class="flbl">Temperature on the display (°C)</label><input class="finp" id="fzTemp" type="number" inputmode="decimal" step="0.5" placeholder="e.g. -18 (leave empty if no display)"></div>
      <div class="fgrp"><label class="flbl">Photo of the open freezer *</label>
        <input type="file" accept="image/*" capture="environment" class="finp" onchange="_fzPhotoPick(this)">
        <img id="fzPrev" style="display:none;max-width:100%;max-height:180px;margin-top:6px;border-radius:8px"></div></div>
    <div class="fgrp"><label class="flbl" id="fzNoteLbl">Note</label><textarea class="finp" id="fzNote" rows="2" maxlength="300" placeholder="e.g. shop moved it to the back, compressor noisy"></textarea></div>`;
  _fzQs();
}

function _fzAns(k, v) { _fzState.ans[k] = _fzState.ans[k] === v ? undefined : v; _fzQs(); }

function _fzQs() {
  const box = document.getElementById('fzQs'); if (!box) return;
  const a = _fzState.ans;
  const there = a.present !== false;
  const keys = there ? Object.keys(Freezers.CHECKS) : ['present'];
  box.innerHTML = keys.map(k => {
    const yb = a[k] === true ? 'background:rgba(34,197,94,.15);border-color:var(--grn)' : '';
    const nb = a[k] === false ? 'background:rgba(239,68,68,.15);border-color:var(--red)' : '';
    return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid var(--bdr)">
      <span style="font-size:13px">${_fzEsc(Freezers.CHECKS[k])}</span>
      <span style="display:flex;gap:6px;flex-shrink:0"><button type="button" class="btn btn-ghost btn-sm" style="${yb}" onclick="_fzAns('${k}',true)">Yes</button>
      <button type="button" class="btn btn-ghost btn-sm" style="${nb}" onclick="_fzAns('${k}',false)">No</button></span></div>`;
  }).join('');
  const more = document.getElementById('fzMore'); if (more) more.style.display = there ? '' : 'none';
  const lbl = document.getElementById('fzNoteLbl'); if (lbl) lbl.textContent = there ? 'Note' : 'What did the outlet say about the freezer? *';
}

function _fzPhotoPick(input) {
  const f = input.files && input.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let p = c.toDataURL('image/jpeg', 0.6);
    if (p.length > Freezers.MAX_PHOTO) p = c.toDataURL('image/jpeg', 0.4);
    URL.revokeObjectURL(img.src);
    if (p.length > Freezers.MAX_PHOTO) { _fzState.photo = ''; showToast('Photo too large, try again', 'error'); return; }
    _fzState.photo = p;
    const prev = document.getElementById('fzPrev'); prev.src = p; prev.style.display = '';
  };
  img.src = URL.createObjectURL(f);
}

async function saveFreezerCheck() {
  const s = _fzState, a = s.ans;
  const ok = Freezers.validateCheck({ freezerId: document.getElementById('fzFreezer').value, outletId: s.outletId,
    present: a.present,
    working: a.working, ourStockOnly: a.ourStockOnly, clean: a.clean,
    temp: document.getElementById('fzTemp').value, note: document.getElementById('fzNote').value, photo: s.photo });
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const fr = s.freezers.find(f => f.id === ok.rec.freezerId) || {};
  const o = (allOutlets || []).find(x => x.id === s.outletId) || {};
  const btn = document.getElementById('fzSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const SF = window.__SF;
  try {
    const hasGps = typeof _userLat === 'number' && _userLat && typeof _userLng === 'number';
    const rec = { ...ok.rec, serialNo: fr.serialNo || '', outletName: o.name || '', outletVisitId: s.visitId || '',
      lat: hasGps ? _userLat : null, lng: hasGps ? _userLng : null,
      date: todayStr(), at: new Date().toISOString(), by: CU.uid, byName: CU.name || CU.email || '', zoneId: CU.zoneId || o.zoneId || null };
    delete rec.problems; // the server works them out
    await SF.addDoc(SF.collection(SF.db, 'freezerChecks'), rec);
    closeM('mFreezerCheck');
    const p = Freezers.problems(rec);
    showToast(p.length ? `🧊 Saved — the office has been told: ${p.join(', ')}` : '🧊 Freezer OK — check saved', p.length ? 'warn' : 'success');
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Save'; } }
}
