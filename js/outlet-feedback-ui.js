// ═══════════════ OUTLET FEEDBACK (screens) ═══════════════
// At a visit (💬 on the visit bar) or from the outlet page: how happy the
// outlet is (1–5), what is good / bad, what kind of feedback, the outlet's
// words. Saved to outletFeedback; complaints and low ratings go to the
// admins (functions outletFeedbackCreated) and stay open in the ERP until
// resolved. Rules in js/outlet-feedback.js.

let _ofState = { outletId: '', visitId: '', rating: 0, good: [], bad: [] };

function _ofEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }
function ofCanUse() { return !!CU && ['sales_rep', 'sub_admin', 'admin'].includes(CU.role); }

function _ofModal() {
  let el = document.getElementById('mOutletFeedback');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mOutletFeedback'; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:480px"><div class="mhdr"><div class="mttl">💬 Outlet feedback</div>
    <button class="mcls" onclick='closeM("mOutletFeedback")'>✕</button></div><div class="mbody" id="ofBody"></div>
    <div class="mfoot"><button class="btn btn-ghost btn-sm" onclick='closeM("mOutletFeedback")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="ofSave" onclick="saveOutletFeedback()">Save</button></div></div>`;
  document.body.appendChild(el);
  return el;
}

/** The form. outletId: the outlet; visitId: the open visit, if any. */
function openOutletFeedback(outletId, visitId) {
  if (!ofCanUse()) { showToast('Only reps record outlet feedback', 'warn'); return; }
  const open = window.OutletVisits && OutletVisits.current ? OutletVisits.current() : null;
  outletId = outletId || (open && open.outletId) || '';
  visitId = visitId || (open && open.outletId === outletId ? open.id : '');
  _ofState = { outletId, visitId, rating: 0, good: [], bad: [] };
  _ofModal();
  const F = OutletFeedback;
  const outlets = (allOutlets || []).slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  document.getElementById('ofBody').innerHTML = `
    <div class="fgrp"><label class="flbl">Outlet *</label><select class="finp" id="ofOutlet"><option value="">— choose —</option>
      ${outlets.map(o => `<option value="${_ofEsc(o.id)}"${o.id === outletId ? ' selected' : ''}>${_ofEsc(o.name || o.id)}</option>`).join('')}</select></div>
    <div class="fgrp"><label class="flbl">How happy is the outlet with us? *</label>
      <div id="ofStars" style="display:flex;gap:6px;font-size:30px;cursor:pointer;user-select:none">${[1, 2, 3, 4, 5].map(n => `<span data-n="${n}" onclick="_ofRate(${n})">☆</span>`).join('')}</div>
      <div id="ofRateWord" style="font-size:12px;color:var(--tx3);min-height:16px"></div></div>
    <div class="fgrp"><label class="flbl">What is it?</label><select class="finp" id="ofKind" onchange="_ofKind()">
      ${Object.entries(F.KINDS).map(([k, x]) => `<option value="${k}">${x.icon} ${_ofEsc(x.label)}</option>`).join('')}</select></div>
    <div class="fgrp" id="ofProdBox" style="display:none"><label class="flbl">Which product? *</label><input class="finp" id="ofProduct" maxlength="120" placeholder="e.g. chicken sausage 500g"></div>
    <div class="fgrp"><label class="flbl">Tap once for 👍 good, twice for 👎 bad</label>
      <div id="ofTopics" style="display:flex;flex-wrap:wrap;gap:6px"></div></div>
    <div class="fgrp"><label class="flbl">In the outlet's words</label><textarea class="finp" id="ofText" rows="3" maxlength="${F.MAX_TEXT}" placeholder="e.g. delivery came late twice this month"></textarea></div>`;
  _ofTopics();
  openM('mOutletFeedback');
}

function _ofRate(n) {
  _ofState.rating = n;
  document.querySelectorAll('#ofStars span').forEach(s => { const on = Number(s.dataset.n) <= n; s.textContent = on ? '★' : '☆'; s.style.color = on ? (n <= 2 ? 'var(--red)' : 'var(--ylw)') : ''; });
  const w = document.getElementById('ofRateWord'); if (w) w.textContent = OutletFeedback.RATING_WORDS[n] || '';
}

function _ofKind() {
  const k = document.getElementById('ofKind').value;
  document.getElementById('ofProdBox').style.display = k === 'product_request' ? '' : 'none';
}

// good → bad → neither
function _ofTopic(t) {
  const s = _ofState;
  if (s.good.includes(t)) { s.good = s.good.filter(x => x !== t); s.bad.push(t); }
  else if (s.bad.includes(t)) s.bad = s.bad.filter(x => x !== t);
  else s.good.push(t);
  _ofTopics();
}

function _ofTopics() {
  const box = document.getElementById('ofTopics'); if (!box) return;
  box.innerHTML = Object.entries(OutletFeedback.TOPICS).map(([k, l]) => {
    const g = _ofState.good.includes(k), b = _ofState.bad.includes(k);
    const st = g ? 'background:rgba(34,197,94,.15);border-color:var(--grn)' : b ? 'background:rgba(239,68,68,.15);border-color:var(--red)' : '';
    return `<button type="button" class="btn btn-ghost btn-sm" style="font-size:11px;${st}" onclick="_ofTopic('${k}')">${g ? '👍 ' : b ? '👎 ' : ''}${_ofEsc(l)}</button>`;
  }).join('');
}

async function saveOutletFeedback() {
  const ok = OutletFeedback.validate({
    outletId: document.getElementById('ofOutlet').value, rating: _ofState.rating, kind: document.getElementById('ofKind').value,
    good: _ofState.good, bad: _ofState.bad, text: document.getElementById('ofText').value, product: document.getElementById('ofProduct').value,
  });
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('ofSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const o = (allOutlets || []).find(x => x.id === ok.rec.outletId) || {};
  const SF = window.__SF;
  try {
    const rec = { ...ok.rec, outletName: o.name || '', area: o.area || o.route || '', outletVisitId: ok.rec.outletId === _ofState.outletId ? _ofState.visitId || '' : '',
      date: todayStr(), at: new Date().toISOString(), by: CU.uid, byName: CU.name || CU.email || '', zoneId: CU.zoneId || o.zoneId || null };
    delete rec.followUp; // the server decides
    await SF.addDoc(SF.collection(SF.db, 'outletFeedback'), rec);
    closeM('mOutletFeedback');
    showToast(OutletFeedback.needsFollowUp(rec) ? '💬 Saved — the office has been told and will follow up' : '💬 Thank you — feedback saved', 'success');
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Save'; } }
}
