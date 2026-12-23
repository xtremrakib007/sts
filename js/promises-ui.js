'use strict';
// Promise to pay (js/promises.js, a copy of functions/promises.js).
// The rep records what a late outlet will pay and by when; the server marks
// it kept when the money comes in or broken when the date passes, reminds
// the rep on the day and tells the Head of Sales about broken ones.
// Reps see their own open promises; admins see all open ones.
let _ptpOpen={},_ptpAt=0,_ptpHolds={};
async function loadMyPromises(force){
  if(!force&&_ptpAt&&Date.now()-_ptpAt<10*60e3)return _ptpOpen;
  _ptpAt=Date.now();
  try{
    const {getDocs,query,collection,where}=window.__SF;
    const c=collection(db(),'stsb_promises');
    const q=isAdmin()?query(c,where('status','==','open')):query(c,where('repId','==',CU.uid),where('status','==','open'));
    const [snap,holds]=await Promise.all([getDocs(q),getDocs(collection(db(),'stsb_promise_holds')).catch(()=>({docs:[]}))]);
    const m={};
    snap.docs.forEach(d=>{const p={id:d.id,...d.data()};if(!m[p.outletId]||p.dueDate<m[p.outletId].dueDate)m[p.outletId]=p;});
    _ptpOpen=m;
    _ptpHolds=Object.fromEntries(holds.docs.map(d=>[d.id,d.data()]));
  }catch(e){console.warn('[promises]',e.code||e.message);}
  return _ptpOpen;
}
const promiseOf=id=>_ptpOpen[id]||null;
const promiseHoldOf=id=>{const h=_ptpHolds[id];return h&&h.hold===true?h:null;};
function promiseBadge(id){
  const p=_ptpOpen[id];
  if(!p)return '';
  const t=todayStr();
  if(p.dueDate===t)return `<span class="olx-status due" title="${escH(Promises.promiseText(p,fmt))}">🤝 Promise due today</span>`;
  if(p.dueDate<t)return `<span class="olx-status due" title="${escH(Promises.promiseText(p,fmt))}">🤝 Promise late</span>`;
  return `<span class="olx-status" title="${escH(Promises.promiseText(p,fmt))}">🤝 Promised by ${escH(Promises.fmtDay(p.dueDate))}</span>`;
}
// For the order screen's account box.
function promiseLineHtml(outletId,owes){
  const p=_ptpOpen[outletId], h=promiseHoldOf(outletId);
  const hold=h?`<div style="font-size:12px;color:var(--red);font-weight:700;margin-top:6px">💔 ${h.broken} broken payment promise${h.broken===1?'':'s'} in 90 days.${isAdmin()?'':' A new credit order waits for approval.'}</div>`:'';
  if(p){
    const t=todayStr(), col=p.dueDate<t?'var(--red)':p.dueDate===t?'var(--ylw)':'var(--tx2)';
    return `${hold}<div style="font-size:12px;color:${col};margin-top:6px">🤝 Promised ${escH(Promises.promiseText(p,fmt))}${p.note?` · “${escH(p.note)}”`:''}
      <button class="btn btn-ghost btn-xs" style="margin-left:6px" onclick="cancelPromise('${escH(p.id)}')">Cancel</button></div>`;
  }
  return hold+(owes?`<button class="btn btn-ghost btn-sm" style="margin-top:8px;margin-left:6px" onclick="openPromise('${escH(outletId)}')">🤝 Promise</button>`:'');
}
function _ptpModal(){
  let el=document.getElementById('mPromise');
  if(el)return el;
  el=document.createElement('div');el.className='moverlay';el.id='mPromise';el.style.display='none';
  el.innerHTML=`<div class="modal" style="max-width:420px"><div class="mhdr"><div class="mttl">🤝 Promise to pay</div>
    <button class="mcls" onclick='closeM("mPromise")'>✕</button></div><div class="mbody" id="ptpBody"></div></div>`;
  document.body.appendChild(el);
  return el;
}
window.openPromise=function(outletId){
  const o=(allOutlets||[]).find(x=>x.id===outletId)||{};
  _ptpModal();
  const t=todayStr();
  document.getElementById('ptpBody').innerHTML=`
    <div style="font-size:13px;font-weight:700;margin-bottom:4px">${escH(o.name||'Outlet')}</div>
    <div style="font-size:11px;color:var(--tx3);margin-bottom:12px">What did they agree to pay, and by when? You get a reminder on the day; payments from today on count towards it.</div>
    <div class="fgrp"><label class="flbl">Amount (RM) *</label><input type="number" id="ptpAmt" class="finp" min="0" step="0.01" inputmode="decimal"></div>
    <div class="fgrp"><label class="flbl">Pay by *</label><input type="date" id="ptpDue" class="finp" min="${t}" max="${Promises.addDays(t,Promises.MAX_AHEAD)}" value="${Promises.addDays(t,3)}"></div>
    <div class="fgrp"><label class="flbl">Note</label><input id="ptpNote" class="finp" maxlength="200" placeholder="e.g. after the weekend sales, cheque"></div>
    <button class="btn btn-primary" style="width:100%" id="ptpSave" onclick="savePromise('${escH(outletId)}')">Save promise</button>`;
  openM('mPromise');
};
window.savePromise=async function(outletId){
  const o=(allOutlets||[]).find(x=>x.id===outletId)||{};
  const p={outletId,outletName:o.name||'',amount:Number(document.getElementById('ptpAmt').value),dueDate:document.getElementById('ptpDue').value,note:document.getElementById('ptpNote').value};
  const err=Promises.promiseError(p,todayStr());
  if(err)return showToast(err,'warn');
  const btn=document.getElementById('ptpSave');btn.disabled=true;
  try{
    const {addDoc,collection}=window.__SF;
    const rep=isAdmin()?(o.assignedRepId?{repId:o.assignedRepId,repName:((allUsers||[]).find(u=>u.uid===o.assignedRepId)||{}).name||''}:{}):{};
    const d=Promises.promiseDoc({...p,...rep},{uid:CU.uid,name:CU.name||''},todayStr(),new Date().toISOString());
    const ref=await addDoc(collection(db(),'stsb_promises'),d);
    if(d.repId===CU.uid||isAdmin())_ptpOpen[outletId]={id:ref.id,...d};
    closeM('mPromise');
    showToast(`Promise saved: ${fmt(d.amount)} by ${Promises.fmtDay(d.dueDate)}`,'success');
    if(typeof loadOutletDues==='function'&&document.getElementById('pageCollection')?.classList.contains('active'))loadOutletDues(); // the Collection page's list
    if(typeof _ocAcct!=='undefined'&&_ocAcct&&_ocAcct.outletId===outletId&&typeof ocOutletChanged==='function'){_ocAcct=null;ocOutletChanged();}
  }catch(e){showToast('Could not save: '+(e.code||e.message),'error');btn.disabled=false;}
};
window.cancelPromise=async function(id){
  if(!confirm('Cancel this payment promise? (for example it was entered by mistake)'))return;
  try{
    const {updateDoc,doc}=window.__SF;
    await updateDoc(doc(db(),'stsb_promises',id),{status:'cancelled',cancelledBy:CU.uid,cancelledByName:CU.name||'',cancelledAt:new Date().toISOString()});
    for(const k of Object.keys(_ptpOpen))if(_ptpOpen[k].id===id)delete _ptpOpen[k];
    showToast('Promise cancelled','success');
    if(typeof loadOutletDues==='function'&&document.getElementById('pageCollection')?.classList.contains('active'))loadOutletDues(); // the Collection page's list
    if(typeof _ocAcct!=='undefined'&&_ocAcct&&typeof ocOutletChanged==='function'){_ocAcct=null;ocOutletChanged();}
  }catch(e){showToast('Could not cancel: '+(e.code||e.message),'error');}
};
