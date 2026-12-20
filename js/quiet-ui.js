'use strict';
// Outlets going quiet (js/quiet-outlets.js, a copy of functions/quiet-outlets.js).
// The server keeps a record for each regular outlet that stopped ordering;
// reps see their own, admins all. The rep asks why at the visit.
let _qoMap={},_qoAt=0;
async function loadQuietOutlets(force){
  if(!force&&_qoAt&&Date.now()-_qoAt<30*60e3)return _qoMap;
  _qoAt=Date.now();
  try{
    const {getDocs,query,collection,where}=window.__SF;
    const c=collection(db(),'stsb_quiet_outlets');
    const snap=await getDocs(isAdmin()?c:query(c,where('repId','==',CU.uid)));
    _qoMap=Object.fromEntries(snap.docs.map(d=>[d.id,d.data()]));
  }catch(e){console.warn('[quiet outlets]',e.code||e.message);}
  return _qoMap;
}
const quietOf=id=>_qoMap[id]||null;
function quietBadge(id){
  const h=_qoMap[id];
  if(!h)return '';
  return `<span class="olx-status due" title="${escH(QuietOutlets.quietText(h))}${h.reason?' · '+escH(QuietOutlets.REASONS[h.reason]||''):''}">${h.level==='lost'?'💤 Lost':'😴 Quiet'} · ${h.since} d</span>`;
}
// For the order screen's account box.
function quietLineHtml(outletId){
  const h=_qoMap[outletId];
  if(!h)return '';
  const why=h.reason?`<div style="font-size:11px;color:var(--tx3);margin-top:2px">Reason: ${escH(QuietOutlets.REASONS[h.reason]||h.reason)}${h.reasonNote?` — ${escH(h.reasonNote)}`:''}${h.reasonBy?` (${escH(h.reasonBy)})`:''}</div>`:'';
  return `<div style="font-size:12px;color:${h.level==='lost'?'var(--red)':'var(--ylw)'};font-weight:700;margin-top:6px">${h.level==='lost'?'💤':'😴'} ${escH(QuietOutlets.quietText(h))}. Usually about ${fmt(h.monthly)} a month.
    <button class="btn btn-ghost btn-xs" style="margin-left:6px" onclick="openQuietReason('${escH(outletId)}')">${h.reason?'Update why':'Ask why'}</button></div>${why}`;
}
function _qoModal(){
  let el=document.getElementById('mQuietWhy');
  if(el)return el;
  el=document.createElement('div');el.className='moverlay';el.id='mQuietWhy';el.style.display='none';
  el.innerHTML=`<div class="modal" style="max-width:420px"><div class="mhdr"><div class="mttl">😴 Why did they stop ordering?</div>
    <button class="mcls" onclick='closeM("mQuietWhy")'>✕</button></div><div class="mbody" id="qoBody"></div></div>`;
  document.body.appendChild(el);
  return el;
}
window.openQuietReason=function(outletId){
  const o=(allOutlets||[]).find(x=>x.id===outletId)||{}, h=_qoMap[outletId]||{};
  _qoModal();
  document.getElementById('qoBody').innerHTML=`
    <div style="font-size:13px;font-weight:700;margin-bottom:4px">${escH(o.name||h.outletName||'Outlet')}</div>
    <div style="font-size:11px;color:var(--tx3);margin-bottom:12px">${escH(QuietOutlets.quietText(h))}. Head office sees the reasons to fix what can be fixed.</div>
    <div style="display:grid;gap:6px;margin-bottom:10px">${Object.entries(QuietOutlets.REASONS).map(([k,l])=>`<label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="radio" name="qoReason" value="${k}"${h.reason===k?' checked':''}> ${escH(l)}</label>`).join('')}</div>
    <div class="fgrp"><label class="flbl">Note</label><input id="qoNote" class="finp" maxlength="200" placeholder="e.g. competitor gives 5% more discount"></div>
    <button class="btn btn-primary" style="width:100%" id="qoSave" onclick="saveQuietReason('${escH(outletId)}')">Save</button>`;
  openM('mQuietWhy');
};
window.saveQuietReason=async function(outletId){
  const o=(allOutlets||[]).find(x=>x.id===outletId)||{}, h=_qoMap[outletId]||{};
  const r={outletId,reason:(document.querySelector('input[name="qoReason"]:checked')||{}).value||'',note:document.getElementById('qoNote').value.trim()};
  const err=QuietOutlets.reasonError(r);
  if(err)return showToast(err,'warn');
  const btn=document.getElementById('qoSave');btn.disabled=true;
  try{
    const {addDoc,collection}=window.__SF;
    const nowIso=new Date().toISOString();
    await addDoc(collection(db(),'stsb_quiet_reasons'),{outletId,outletName:o.name||h.outletName||'',reason:r.reason,note:r.note.slice(0,200),quietDays:Number(h.since)||0,createdBy:CU.uid,createdByName:CU.name||'',createdAt:nowIso});
    if(_qoMap[outletId])Object.assign(_qoMap[outletId],{reason:r.reason,reasonNote:r.note,reasonBy:CU.name||'',reasonAt:nowIso});
    closeM('mQuietWhy');showToast('Thanks — saved','success');
    if(typeof _ocAcct!=='undefined'&&_ocAcct&&_ocAcct.outletId===outletId&&typeof ocOutletChanged==='function'){_ocAcct=null;ocOutletChanged();}
  }catch(e){showToast('Could not save: '+(e.code||e.message),'error');btn.disabled=false;}
};
