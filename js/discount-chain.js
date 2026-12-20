'use strict';
// Chain of command for Sales App discounts (js/approval-matrix.js, a copy of
// functions/approval-matrix.js; limits from stsb_config/approvals).
//   sales_rep → Regional Manager (sub_admin) → Head of Sales → Director → Owner
// Each step finalises a discount within its limit, else passes it one step
// up (discount.atRole / discount.steps). The root orders rule checks the
// same for the Head of Sales and the Director.
let _dcCfg=null,_dcCfgAt=0;
async function discountChainCfg(){
  if(_dcCfg&&Date.now()-_dcCfgAt<10*60e3)return _dcCfg;
  try{
    const s=await window.__SF.getDoc(window.__SF.doc(db(),'stsb_config','approvals'));
    _dcCfg=s.exists()?(s.data()||{}):{};
  }catch(e){console.warn('[discount chain] config',e.code||e.message);_dcCfg=_dcCfg||{};}
  _dcCfgAt=Date.now();
  await actingLoad();
  return _dcCfg;
}
// Acting approvers (js/acting.js): the steps I stand in for now.
window.__actingRecs=window.__actingRecs||[];
async function actingLoad(){
  try{
    const {getDocs,query,collection,where}=window.__SF;
    const snap=await getDocs(query(collection(db(),'stsb_acting'),where('actingUid','==',CU.uid)));
    window.__actingRecs=snap.docs.map(d=>({id:d.id,...d.data()}));
  }catch(e){console.warn('[acting]',e.code||e.message);}
  return window.__actingRecs;
}
// The Sales App admin is the top of the chain (the owner's seat).
function discountPerson(){
  const role=(CU&&CU.role)||'';
  return {uid:CU.uid,name:CU.name||'',role:role==='admin'||role==='owner'?'super_admin':role,status:'active',zoneId:CU.zoneId||'',
    acting:window.Acting?Acting.activeFor(window.__actingRecs,CU.uid,Date.now()):[]};
}
function discountItem(o){
  const d=o.discount||{};
  return {amount:Number(d.amount)||0,requestedBy:d.requestedBy||o.createdBy||'',atRole:d.atRole||'',zoneId:o.zoneId||''};
}
function discountMine(o){
  if(!o||!o.discount||o.discount.status!=='pending')return false;
  const p=discountPerson();
  if(p.role==='sub_admin'&&CU.zoneId&&o.zoneId&&o.zoneId!==CU.zoneId&&!ApprovalMatrix.actingAt(p,discountItem(o)))return false;
  return ApprovalMatrix.mayApprove(_dcCfg||{},'discount',discountItem(o),p);
}
// The patch for one decision: final (approved / rejected) or passed up.
function discountPatch(o,approve,note){
  const p=discountPerson(), nowIso=new Date().toISOString();
  const d=ApprovalMatrix.decide(_dcCfg||{},'discount',{...o.discount,zoneId:o.zoneId||''},Number(o.discount.amount)||0,p,approve,note,nowIso);
  delete d.zoneId;
  if(d.status==='pending')return {discount:d,updatedAt:nowIso,_passedTo:d.atRole};
  const sub=Number(o.subtotal||o.total)||0;
  const creditPending=(o.creditHold&&o.creditHold.status==='pending')||(o.priceHold&&o.priceHold.status==='pending');
  return {
    discount:d,
    status:creditPending?'Pending':'Confirmed',
    total:approve?sub-(Number(o.discount.amount)||0):sub,
    erpHeld:!!creditPending,
    approvedBy:CU.uid,approvedAt:nowIso,approvedByName:CU.name||'',
  };
}
const _dcRoleName=r=>(ApprovalMatrix.CHAIN_LABELS&&ApprovalMatrix.CHAIN_LABELS[r])||({sub_admin:'Regional Manager',head_of_sales:'Head of Sales',director:'Director',super_admin:'Owner'})[r]||r;
let _dcList=[];
async function loadDiscountChain(){
  await discountChainCfg();
  const {getDocs,query,collection,where}=window.__SF;
  const c=collection(db(),'orders'), pend=where('discount.status','==','pending');
  // Everyone who reads all orders, plus what waits at the steps I stand in for.
  const snaps=await Promise.all([getDocs(query(c,pend)).catch(()=>({docs:[]})),
    ...discountPerson().acting.map(a=>getDocs(query(c,pend,where('discount.atRole','==',a.role),...(a.role==='sub_admin'?[where('zoneId','==',a.zoneId)]:[]))).catch(()=>({docs:[]})))]);
  const seen=new Map();
  for(const sn of snaps)for(const d of sn.docs)seen.set(d.id,{_docId:d.id,...d.data()});
  _dcList=[...seen.values()].filter(discountMine)
    .sort((a,b)=>String(a.createdAt||'').localeCompare(String(b.createdAt||'')));
  return _dcList;
}
function _dcModal(){
  let el=document.getElementById('mDiscChain');
  if(el)return el;
  el=document.createElement('div');el.className='moverlay';el.id='mDiscChain';el.style.display='none';
  el.innerHTML=`<div class="modal" style="max-width:560px"><div class="mhdr"><div class="mttl">🏷️ Discounts to approve</div>
    <button class="mcls" onclick='closeM("mDiscChain")'>✕</button></div><div class="mbody" id="dcBody"></div></div>`;
  document.body.appendChild(el);
  return el;
}
window.openDiscountChain=async function(){
  _dcModal();openM('mDiscChain');
  const body=document.getElementById('dcBody');
  body.innerHTML='<div style="padding:20px;text-align:center;color:var(--tx3)">Loading…</div>';
  try{await loadDiscountChain();}catch(e){body.innerHTML=`<div style="color:var(--red)">Could not load: ${escH(e.code||e.message)}</div>`;return;}
  if(!_dcList.length){body.innerHTML='<div style="padding:20px;text-align:center;color:var(--tx3)">Nothing waiting for you ✅</div>';return;}
  body.innerHTML=_dcList.map(o=>{
    const d=o.discount, item=discountItem(o), fin=ApprovalMatrix.finalises(_dcCfg,'discount',item,discountPerson());
    const next=fin?'':_dcRoleName(ApprovalMatrix.nextRole('discount',item.atRole));
    const via=(d.steps||[]).map(s=>`${escH(s.name||s.by||'')} (${escH(_dcRoleName(s.role))})`).join(' → ');
    return `<div class="card" style="padding:10px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px"><b>${escH(o.outletName||o.outlet||'')}</b><span class="bdg">−${fmt(d.amount||0)}</span></div>
      <div style="font-size:11px;color:var(--tx3)">Order ${escH(o.id||o._docId)} · ${fmt(o.subtotal||o.total||0)} · by ${escH(d.requestedByName||o.createdByName||'')}</div>
      ${via?`<div style="font-size:11px;color:var(--tx3);margin-top:2px">Passed up by ${via}</div>`:''}
      <div style="display:flex;gap:6px;margin-top:8px">
        <button class="btn btn-ylw btn-xs" onclick="decideDiscountChain('${escH(o._docId)}',true)">${fin?'✓ Approve':'✓ Approve → '+escH(next)}</button>
        <button class="btn btn-red btn-xs" onclick="decideDiscountChain('${escH(o._docId)}',false)">✕ Reject</button>
        <button class="btn btn-ghost btn-xs" onclick="closeM('mDiscChain');viewOrder('${escH(o._docId)}')">View</button>
      </div></div>`;
  }).join('');
};
window.decideDiscountChain=async function(id,approve){
  const o=_dcList.find(x=>x._docId===id);
  if(!o)return;
  const note=approve?'':(prompt('Reason for rejecting (optional)')||'');
  const patch=discountPatch(o,approve,note);
  const passed=patch._passedTo;delete patch._passedTo;
  try{
    await sfUpdate('orders',id,patch);
    showToast(passed?`Passed up to ${_dcRoleName(passed)}`:`Discount ${patch.discount.status} ✅`,'success');
  }catch(e){showToast('Could not save: '+(e.code||e.message),'error');return;}
  openDiscountChain();
  if(typeof updateBadges==='function')try{updateBadges();}catch(e){}
};
if(typeof module==='object'&&module.exports)module.exports={discountPatch,discountPerson,discountItem};
