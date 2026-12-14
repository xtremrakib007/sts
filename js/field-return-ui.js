// ═══════════════ RETURNS FROM THE FIELD (screens) ═══════════════
// "↩️ Return goods" on a delivered order (order detail) and "↩️ My Returns"
// in the menu. Rules in js/field-returns.js; the server raises the ERP
// return (functions/index.js fieldReturn) and a different admin approves it
// on the ERP Returns page, which issues the credit note.

let _frPhoto = '';
let _frOrder = null;

function _frSF() { return window.__SF; }
function _frEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }

// The modals are built once, on first use.
function _frModal(id, title) {
  let el = document.getElementById(id);
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = id; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:560px"><div class="mhdr"><div class="mttl" data-fr="title">${_frEsc(title)}</div>
    <button class="mcls" onclick='closeM("${id}")'>✕</button></div><div class="mbody" data-fr="body"></div><div class="mfoot" data-fr="foot"></div></div>`;
  document.body.appendChild(el);
  return el;
}

// This person's open and past requests for one order (admins see everyone's).
async function _frForOrder(docId) {
  const SF = _frSF();
  const col = SF.collection(SF.db, 'field_returns');
  const q = isAdmin()
    ? SF.query(col, SF.where('orderDocId', '==', docId))
    : SF.query(col, SF.where('orderDocId', '==', docId), SF.where('requestedBy', '==', CU.uid));
  try { return (await SF.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() })); } catch (e) { return []; }
}

// Shown in the order detail for delivered orders.
function fieldReturnBar(o) {
  if (typeof FieldReturns === 'undefined' || !CU || !FieldReturns.isDelivered(o)) return '';
  if (!FieldReturns.canRaise(o, CU.uid, CU.erpRole || CU.role)) return '';
  const done = Number(o.returnedTotal) > 0 ? `<span class="bdg bdg-gry">Returned ${fmt(o.returnedTotal)}</span>` : '';
  return `<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:10px">
    <button class="btn btn-ghost btn-sm" onclick="openFieldReturn('${_frEsc(o._docId)}')">↩️ Return goods</button>${done}
    <span id="frOrdStatus" style="display:contents"></span></div>`;
}
// Fills in the requests already made on this order (after the detail opens).
async function fieldReturnStatusFor(o) {
  const box = document.getElementById('frOrdStatus');
  if (!box || !o) return;
  const list = await _frForOrder(o._docId);
  box.innerHTML = list.map(r => { const s = FieldReturns.statusLabel(r); return `<span class="bdg ${s.cls}" title="${_frEsc(r.reason || '')}">${s.icon} ${_frEsc(s.text)}</span>`; }).join('');
}

async function openFieldReturn(docId) {
  const SF = _frSF();
  const snap = await SF.getDoc(docRef('orders', docId));
  if (!snap.exists()) { showToast('Order not found', 'error'); return; }
  const o = { _docId: snap.id, ...snap.data() };
  if (!FieldReturns.isDelivered(o)) { showToast('Only delivered orders can be returned', 'error'); return; }
  const pending = await _frForOrder(docId);
  const rows = FieldReturns.returnable(o, pending);
  _frOrder = { o, pending };
  _frPhoto = '';
  const el = _frModal('mFieldReturn', '↩️ Return goods');
  el.querySelector('[data-fr="title"]').textContent = '↩️ Return goods — ' + (o.invoiceNo || o.id || docId);
  const outlet = (typeof allOutlets !== 'undefined' && allOutlets.find(x => x.id === o.outletId)) || {};
  el.querySelector('[data-fr="body"]').innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">${_frEsc(outlet.name || o.outletName || '')} · ${_frEsc(o.date || '')}</div>
    <div style="display:flex;flex-direction:column;gap:8px">${rows.map(r => `
      <div class="fr-row" style="border:1px solid var(--bdr);border-radius:10px;padding:8px 10px${r.left <= 0 ? ';opacity:.5' : ''}">
        <div style="font-size:13px;font-weight:600">${_frEsc(r.name)}${r.free ? ' <span class="bdg bdg-grn">FREE</span>' : ''}</div>
        <div style="font-size:11px;color:var(--tx3);margin-bottom:6px">Delivered ${r.delivered} · can return ${r.left}</div>
        <div style="display:flex;gap:8px">
          <input class="finp fr-qty" data-i="${r.line}" type="number" inputmode="decimal" min="0" max="${r.left}" step="any" value="" placeholder="Qty" style="width:90px"${r.left <= 0 ? ' disabled' : ''}>
          <select class="finp fr-cond" data-i="${r.line}" style="flex:1"${r.left <= 0 ? ' disabled' : ''}>
            <option value="damaged">Damaged / expired — write off</option><option value="resellable">Good — back into stock</option></select>
        </div></div>`).join('')}</div>
    <div class="fgrp" style="margin-top:12px"><label class="flbl">Reason *</label>
      <select class="finp" id="frReason"><option value="">Choose…</option>${FieldReturns.REASONS.map(x => `<option>${_frEsc(x)}</option>`).join('')}</select></div>
    <div class="fgrp"><label class="flbl">Note</label><input class="finp" id="frNote" maxlength="300" placeholder="e.g. 3 packs torn, batch 24B"></div>
    <div class="fgrp"><label class="flbl">Photo of the goods</label>
      <input type="file" accept="image/*" capture="environment" onchange="_frPhotoPick(this)" class="finp">
      <img id="frPhotoPrev" style="display:none;max-width:100%;max-height:180px;margin-top:8px;border-radius:8px"></div>
    <div style="font-size:11px;color:var(--tx3)">An admin approves it in the ERP. The credit is worked out from the order price and reduces what the outlet owes. Take the goods back to the warehouse.</div>`;
  el.querySelector('[data-fr="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mFieldReturn")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="frSave" onclick="saveFieldReturn()">Send for approval</button>`;
  if (typeof closeM === 'function') closeM('mOrderDetail');
  openM('mFieldReturn');
}

// Shrink the photo to ~1024px JPEG (as for proof of delivery).
function _frPhotoPick(input) {
  const f = input.files && input.files[0]; if (!f) return;
  const img = new Image();
  img.onload = () => {
    const scale = Math.min(1, 1024 / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    _frPhoto = c.toDataURL('image/jpeg', 0.6);
    if (_frPhoto.length > FieldReturns.MAX_PHOTO) _frPhoto = c.toDataURL('image/jpeg', 0.4);
    if (_frPhoto.length > FieldReturns.MAX_PHOTO) { _frPhoto = ''; showToast('Photo too large, try again', 'error'); return; }
    const prev = document.getElementById('frPhotoPrev'); prev.src = _frPhoto; prev.style.display = '';
    URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(f);
}

async function saveFieldReturn() {
  if (!_frOrder) return;
  const { o, pending } = _frOrder;
  const lines = [...document.querySelectorAll('#mFieldReturn .fr-qty')].map(i => ({
    line: Number(i.dataset.i), qty: Number(i.value) || 0,
    condition: document.querySelector(`#mFieldReturn .fr-cond[data-i="${i.dataset.i}"]`).value,
  })).filter(l => l.qty > 0);
  const reason = document.getElementById('frReason').value;
  const note = document.getElementById('frNote').value.trim();
  const req = { lines, reason, note, photo: _frPhoto || '' };
  const ok = FieldReturns.validate(req, o, pending);
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('frSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Sending…'; }
  const hasGps = typeof _userLat === 'number' && typeof _userLng === 'number';
  try {
    const SF = _frSF();
    await SF.addDoc(SF.collection(SF.db, 'field_returns'), {
      orderDocId: o._docId, orderNo: o.invoiceNo || o.id || o._docId, outletId: o.outletId || '',
      outletName: o.outletName || ((typeof allOutlets !== 'undefined' && allOutlets.find(x => x.id === o.outletId)) || {}).name || '',
      zoneId: o.zoneId || o._zoneId || null,
      lines: ok.lines.map(l => ({ line: l.line, qty: l.qty, condition: l.condition, name: l.name })),
      reason, note, photo: _frPhoto || '', gps: hasGps ? { lat: _userLat, lng: _userLng } : null,
      requestedBy: CU.uid, requestedByName: CU.name || CU.email || '', status: 'submitted', createdAt: new Date().toISOString(),
    });
    closeM('mFieldReturn');
    showToast('Return sent — an admin will approve it', 'success');
  } catch (e) {
    showToast('Could not send: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Send for approval'; } }
}

// Menu → My Returns: this person's requests (admins: the latest 100 of all).
async function openMyReturns() {
  const SF = _frSF();
  const col = SF.collection(SF.db, 'field_returns');
  const el = _frModal('mMyReturns', '↩️ Returns');
  el.querySelector('[data-fr="title"]').textContent = isAdmin() ? '↩️ Returns from the field' : '↩️ My Returns';
  el.querySelector('[data-fr="body"]').innerHTML = '<div style="text-align:center;padding:30px;color:var(--tx3)">Loading…</div>';
  el.querySelector('[data-fr="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mMyReturns")'>Close</button>`;
  openM('mMyReturns');
  let list = [];
  try {
    const q = isAdmin() ? SF.query(col, SF.orderBy('createdAt', 'desc'), SF.limit(100))
      : SF.query(col, SF.where('requestedBy', '==', CU.uid), SF.limit(200));
    list = (await SF.getDocs(q)).docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) { el.querySelector('[data-fr="body"]').innerHTML = `<div style="color:var(--red);padding:20px">${_frEsc(e.message)}</div>`; return; }
  list.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  el.querySelector('[data-fr="body"]').innerHTML = list.length ? list.map(r => {
    const s = FieldReturns.statusLabel(r);
    const items = (r.lines || []).map(l => `${_frEsc(l.name || 'Item')} × ${l.qty}${l.condition === 'damaged' ? ' (damaged)' : ''}`).join(', ');
    return `<div style="border-bottom:1px solid var(--bdr);padding:9px 2px">
      <div style="display:flex;justify-content:space-between;gap:8px"><strong style="font-size:13px">${_frEsc(r.outletName || r.customer || '')}</strong>
        <span class="bdg ${s.cls}">${s.icon} ${_frEsc(s.text)}</span></div>
      <div style="font-size:11px;color:var(--tx3)">${_frEsc(String(r.createdAt || '').slice(0, 10))} · ${_frEsc(r.orderNo || '')}${isAdmin() ? ' · ' + _frEsc(r.requestedByName || '') : ''}</div>
      <div style="font-size:12px;margin-top:3px">${items}</div>
      <div style="font-size:11px;color:var(--tx2)">${_frEsc(r.reason || '')}${r.note ? ' — ' + _frEsc(r.note) : ''}${r.amount != null ? ' · credit ' + fmt(r.amount) : ''}</div>
      ${r.error ? `<div style="font-size:11px;color:var(--red)">${_frEsc(r.error)}</div>` : ''}
      ${r.decisionNote ? `<div style="font-size:11px;color:var(--tx3)">Note from ${_frEsc(r.decidedByName || 'admin')}: ${_frEsc(r.decisionNote)}</div>` : ''}
    </div>`;
  }).join('') : '<div style="text-align:center;padding:30px;color:var(--tx3)">No returns yet. Open a delivered order and tap ↩️ Return goods.</div>';
}
