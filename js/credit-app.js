// ═══════════════ CREDIT APPLICATION FORM (Sales App) ═══════════════
// A rep who saves an outlet on credit fills this in: business details, the
// owner's IC, the limit and term asked for, and photos of the shop front,
// the SSM certificate and the IC. Finance decides in the ERP (js/onboarding.js);
// until then credit orders for the outlet are held.
// stsb_credit_applications/{outletId} (one per outlet).
let _caPhotos = {}, _caOutlet = null;

function _caModal() {
  let el = document.getElementById('mCreditApp');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mCreditApp'; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:520px"><div class="mhdr"><div class="mttl">🆕 Credit application</div>
    <button class="mcls" onclick='closeM("mCreditApp")'>✕</button></div><div class="mbody" id="caBody"></div>
    <div class="mfoot"><button class="btn btn-ghost" onclick='closeM("mCreditApp")'>Later</button><button class="btn btn-primary" id="caSend" onclick="sendCreditApp()">📨 Send to Finance</button></div></div>`;
  document.body.appendChild(el);
  return el;
}
const _caEsc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The form for an outlet saved on credit (from the outlet form, or the outlet's page). */
async function openCreditApp(outletId, data) {
  const o = { ...(allOutlets || []).find((x) => x.id === outletId), ...(data || {}), id: outletId };
  _caOutlet = o; _caPhotos = {};
  _caModal();
  const body = document.getElementById('caBody');
  body.innerHTML = '<div style="text-align:center;padding:20px;color:var(--tx3)">Loading…</div>';
  openM('mCreditApp');
  try {
    const SF = window.__SF;
    const cur = await SF.getDoc(SF.doc(db(), 'stsb_credit_applications', outletId));
    if (cur.exists()) {
      const a = cur.data();
      const st = a.status === 'pending' ? '⏳ Waiting for Finance' : a.status === 'approved' ? '✅ Approved' : a.status === 'cash' ? '💵 Cash only' : '⛔ Turned down';
      body.innerHTML = `<div style="padding:8px 0"><strong>${_caEsc(a.company)}</strong><div style="margin:6px 0">${st}</div>
        <div style="font-size:12px;color:var(--tx3)">Asked for ${fmt(a.requestedLimit)} · sent ${_caEsc(String(a.createdAt || '').slice(0, 10))}</div>
        ${a.decisionNote ? `<div style="font-size:12px;margin-top:6px">${_caEsc(a.decisionNote)}</div>` : ''}</div>`;
      document.getElementById('caSend').style.display = 'none';
      return;
    }
  } catch (e) { console.warn('[credit app]', e.message); }
  document.getElementById('caSend').style.display = '';
  const T = Onboarding.TERMS, BT = Object.keys(Onboarding.BASE);
  const termName = (t) => (t === 'bill_to_bill' ? 'Bill to bill' : `${t} days`);
  const photo = (k) => `<div class="fgrp"><label class="flbl">${_caEsc(Onboarding.PHOTOS[k])} *</label>
    <input type="file" accept="image/*" capture="environment" class="finp" onchange="caPhoto('${k}', this)"><div id="caPh_${k}" style="font-size:11px;color:var(--tx3)"></div></div>`;
  body.innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:8px">Finance checks this before the first credit order goes out. Until then orders for ${_caEsc(o.name || 'this outlet')} wait for approval.</div>
    <div class="fgrp"><label class="flbl">Registered business name *</label><input class="finp" id="caCompany" value="${_caEsc(o.company || o.name || '')}"></div>
    <div class="fgrp"><label class="flbl">SSM registration no. *</label><input class="finp" id="caReg" value="${_caEsc(o.regNo || '')}"></div>
    <div class="fgrp"><label class="flbl">Owner's IC no. *</label><input class="finp" id="caIc" inputmode="numeric" placeholder="12 digits"></div>
    <div class="fgrp"><label class="flbl">Kind of business</label><select class="finp" id="caType">${BT.map((b) => `<option value="${b}">${b.charAt(0).toUpperCase() + b.slice(1)}</option>`).join('')}</select></div>
    <div style="display:flex;gap:8px"><div class="fgrp" style="flex:1"><label class="flbl">Years trading *</label><input class="finp" id="caYears" type="number" min="0" max="100"></div>
      <div class="fgrp" style="flex:1"><label class="flbl">Premises</label><select class="finp" id="caOwn"><option value="rented">Rented</option><option value="owned">Owned</option></select></div></div>
    <div style="display:flex;gap:8px"><div class="fgrp" style="flex:1"><label class="flbl">Credit limit asked *</label><input class="finp" id="caLimit" type="number" min="100" value="${Number(o.creditLimit) || ''}"></div>
      <div class="fgrp" style="flex:1"><label class="flbl">Term *</label><select class="finp" id="caTerm">${T.map((t) => `<option value="${t}"${String(o.creditTerm) === t ? ' selected' : ''}>${termName(t)}</option>`).join('')}</select></div></div>
    <div class="fgrp"><label class="flbl">Bank and account (reference)</label><input class="finp" id="caBank" placeholder="Optional"></div>
    ${Object.keys(Onboarding.PHOTOS).map(photo).join('')}
    <div class="fgrp"><label class="flbl">Note</label><input class="finp" id="caNote" placeholder="Optional"></div>`;
}

async function caPhoto(kind, input) {
  const f = input.files && input.files[0];
  const out = document.getElementById('caPh_' + kind);
  if (!f) return;
  out.textContent = 'Uploading…';
  try {
    const { storage, storageRef, uploadBytes, getDownloadURL } = window.__SF;
    const ref = storageRef(storage, `credit_docs/${_caOutlet.id}/${kind}_${Date.now()}.jpg`);
    await uploadBytes(ref, f, { contentType: /png|webp/.test(f.type) ? f.type : 'image/jpeg' });
    _caPhotos[kind] = await getDownloadURL(ref);
    out.textContent = '✅ Added';
  } catch (e) { out.textContent = '⚠️ Could not upload: ' + e.message; }
}

async function sendCreditApp() {
  const v = (id) => (document.getElementById(id)?.value || '').trim();
  const o = _caOutlet;
  const app = {
    outletId: o.id, outletName: String(o.name || '').slice(0, 120), company: v('caCompany').slice(0, 120), regNo: v('caReg').replace(/\s/g, '').toUpperCase().slice(0, 20),
    ownerIc: v('caIc').replace(/\D/g, ''), phone: String(o.phone || '').slice(0, 20), businessType: v('caType'), yearsTrading: Number(v('caYears')),
    ownership: v('caOwn'), bankRef: v('caBank').slice(0, 120), requestedLimit: Math.round(Number(v('caLimit')) || 0), requestedTerm: v('caTerm'),
    photos: { ..._caPhotos }, note: v('caNote').slice(0, 300), status: 'pending', createdBy: CU.uid, createdByName: CU.name || '', createdAt: new Date().toISOString(),
  };
  const bad = Onboarding.problem(app);
  if (bad) { showToast(bad, 'warn'); return; }
  const btn = document.getElementById('caSend'); btn.disabled = true;
  try {
    const SF = window.__SF;
    await SF.setDoc(SF.doc(db(), 'stsb_credit_applications', o.id), app);
    showToast('Sent to Finance', 'success');
    closeM('mCreditApp');
  } catch (e) { showToast('Could not send: ' + e.message, 'error'); }
  btn.disabled = false;
}
