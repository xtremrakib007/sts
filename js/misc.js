// ═══════════════ QR SCANNER ═══════════════
let _qrStream=null;
let _qrInterval=null;
// 'outlet' (outlet QR → new order) or 'product' (product barcode → order screen)
let _qrMode='outlet';
const _QR_TEXT={
  outlet:{title:'📷 Scan Outlet QR',hint:'Point the camera at an outlet QR code to auto-open the order form',manual:'Or enter QR/outlet code manually:',ph:'Outlet ID or URL',scan:'Scanning — point at outlet QR code'},
  product:{title:'📷 Scan Product Barcode',hint:'Point the camera at the barcode on the product or carton',manual:'Or type the barcode / SKU:',ph:'Barcode or SKU',scan:'Scanning — point at the barcode'},
};

function openQRScanner(mode) {
  _qrMode=mode==='product'?'product':'outlet';
  const t=_QR_TEXT[_qrMode];
  const set=(id,v,prop='textContent')=>{const el=document.getElementById(id);if(el)el[prop]=v;};
  set('qrTitle',t.title);set('qrHint',t.hint);set('qrManualLbl',t.manual);set('qrManualCode',t.ph,'placeholder');
  openM('mQRScan');
  document.getElementById('qrManualCode').value='';
  document.getElementById('qrScanStatus').textContent='Starting camera…';
  _startQRCamera();
}

async function _startQRCamera() {
  try {
    _qrStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment',width:640,height:640},audio:false});
    const vid=document.getElementById('qrVideo');
    vid.srcObject=_qrStream;
    await vid.play();
    document.getElementById('qrScanStatus').textContent=_QR_TEXT[_qrMode].scan;
    // Poll frames for QR decode using BarcodeDetector if available
    if('BarcodeDetector' in window){
      const formats=_qrMode==='product'?['ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf','qr_code']:['qr_code'];
      const bd=new BarcodeDetector({formats});
      _qrInterval=setInterval(async()=>{
        try{
          const codes=await bd.detect(vid);
          if(codes.length){
            const raw=codes[0].rawValue;
            closeQRScanner();
            _handleQRResult(raw);
          }
        }catch(e){}
      },400);
    } else {
      document.getElementById('qrScanStatus').textContent='Auto-scan unavailable — enter code manually below';
    }
  } catch(e) {
    document.getElementById('qrScanStatus').textContent='Camera access denied — use manual entry below';
  }
}

function closeQRScanner() {
  if(_qrInterval){clearInterval(_qrInterval);_qrInterval=null;}
  if(_qrStream){_qrStream.getTracks().forEach(t=>t.stop());_qrStream=null;}
  closeM('mQRScan');
}

function handleQRManual() {
  const raw=document.getElementById('qrManualCode').value.trim();
  if(!raw){showToast(_qrMode==='product'?'Enter a barcode':'Enter an outlet code or URL','warn');return;}
  closeQRScanner();
  _handleQRResult(raw);
}

function _handleQRResult(raw) {
  if(_qrMode==='product'){ if(typeof ocScanResult==='function') ocScanResult(raw); return; }
  // Handle full URL ?oc=ID or plain outlet ID
  let outletId=raw;
  try {
    const url=new URL(raw);
    outletId=url.searchParams.get('oc')||raw;
  } catch(e){}
  const outlet=allOutlets.find(o=>o.id===outletId);
  if(outlet){
    goPage('orders');
    setTimeout(()=>openNewOrder(outletId),400);
  } else {
    showToast('QR code not recognised — outlet not found','error');
  }
}

// ═══════════════ NON-PRODUCTIVE VISIT ═══════════════
// Since check-in / check-out, the NP form opens at check-out when no order
// was taken during the visit (js/outlet-visits.js): opts = { visitId, onSaved(npId) }.
let _npCheckout=null;
function openNPVisit(preselectedOutletId=null, opts=null) {
  _npCheckout=opts&&opts.visitId?opts:null;
  // Populate outlets
  const visibleOutlets=isAdmin()?allOutlets:allOutlets.filter(o=>o.createdBy===CU.uid||o.assignedRepId===CU.uid);
  const sel=document.getElementById('npOutlet');
  sel.innerHTML='<option value="">Select outlet...</option>'+
    visibleOutlets.map(o=>`<option value="${o.id}">${o.name}</option>`).join('');
  if(preselectedOutletId)sel.value=preselectedOutletId;
  sel.disabled=!!_npCheckout;
  // At check-out the outlet and date are already known: ask only the reason.
  ['npOutlet','npDate'].forEach(id=>{const g=document.getElementById(id);const f=g&&g.closest('.fgrp');if(f)f.style.display=_npCheckout?'none':'';});
  const t=document.querySelector('#mNPVisit .mttl');
  if(t)t.textContent=_npCheckout?'📝 No order — why?':'📝 Non-Productive Visit';
  const intro=document.getElementById('npIntro');
  if(intro)intro.textContent=_npCheckout?'No order was taken during this visit. Choose the reason, then you are checked out.':'📋 Log visits where no order was placed — closed outlet, owner unavailable, product not needed, etc.';
  const btn=document.getElementById('npSaveBtn');
  if(btn)btn.textContent=_npCheckout?'📝 Save & check out':'📝 Log Visit';
  document.getElementById('npDate').value=todayStr();
  document.getElementById('npNotes').value='';
  document.getElementById('npReason').value='';
  document.getElementById('npPhotoData').value='';
  const prev=document.getElementById('npPhotoPreview');
  if(prev){prev.innerHTML='📷';prev.style.border='2px dashed var(--bdr)';}
  VisitProof.warmUp(); // GPS ready by the time it is saved
  openM('mNPVisit');
}

function previewNPPhoto(input) {
  const file=input.files[0];if(!file)return;
  if(file.size>10*1024*1024){showToast('Photo too large (max 10MB)','error');return;}
  const reader=new FileReader();
  reader.onload=e=>{
    // Compress to max ~700KB so it fits in Firestore document (1MB limit)
    const img=new Image();
    img.onload=()=>{
      const canvas=document.createElement('canvas');
      let w=img.width,h=img.height;
      const maxDim=1200;
      if(w>maxDim||h>maxDim){const s=maxDim/Math.max(w,h);w=Math.round(w*s);h=Math.round(h*s);}
      canvas.width=w;canvas.height=h;
      canvas.getContext('2d').drawImage(img,0,0,w,h);
      const compressed=canvas.toDataURL('image/jpeg',0.75);
      document.getElementById('npPhotoData').value=compressed;
      const prev=document.getElementById('npPhotoPreview');
      if(prev){prev.innerHTML=`<img src="${compressed}" style="width:100%;height:100%;object-fit:cover;border-radius:8px">`;prev.style.border='2px solid var(--grn)';}
    };
    img.src=e.target.result;
  };
  reader.readAsDataURL(file);
}

let _npSaving=false;
async function saveNPVisit() {
  const outletId=document.getElementById('npOutlet').value;
  const reason=document.getElementById('npReason').value;
  if(!outletId){showToast('Select an outlet','error');return;}
  if(!reason){showToast('Select a reason','error');return;}
  if(_npSaving)return; // a second tap while the location is taken
  _npSaving=true;
  try {
  const proof=await VisitProof.proofFor(outletId); // was the rep at the outlet (js/visit-proof.js)
  const data={
    ...proof,
    outletId,
    outletName:outletName(outletId),
    reason,
    notes:document.getElementById('npNotes').value.trim(),
    photo:document.getElementById('npPhotoData').value,
    date:document.getElementById('npDate').value,
    createdBy:CU.uid,
    createdByName:CU.name,
    createdAt:window.__SF.serverTimestamp(),
    zoneId:CU.zoneId||null,
    type:'non_productive'
  };
  const co=_npCheckout;
  if(co)data.outletVisitId=co.visitId;
  try{
    const ref=await sfAdd('visits',data);
    closeM('mNPVisit');
    _npCheckout=null;
    showToast('Non-productive visit logged 📝','success');
    if(typeof refreshRoutePlan==='function')refreshRoutePlan();
    if(co&&typeof co.onSaved==='function')co.onSaved(ref&&ref.id||'saved');
  }catch(e){showToast('Error saving visit: '+e.message,'error');}
  } finally { _npSaving=false; }
}

// ═══════════════ SALES TARGET ═══════════════
// Targets: targets/{uid}-{YYYY-MM} per rep, targets/__all__-{YYYY-MM} for the
// team. A rep's card shows their own target; admins see the team target and
// every rep's progress. Progress and pace: js/targets.js.
let _targets={month:'',all:null,byUser:{},allLines:{},linesByUser:{}};
let _targetOrders=[];

async function loadSalesTarget() {
  const m=todayStr().slice(0,7);
  try {
    const {where}=window.__SF;
    const docs=await sfGet('targets',[where('month','==',m)]);
    const byUser={},linesByUser={};let all=null,allLines={};
    docs.forEach(d=>{const t=d.data();const lines=t.lines&&typeof t.lines==='object'?t.lines:{};
      if(t.userId==='__all__'){all=Number(t.amount)||null;allLines=lines;}else if(t.userId){byUser[t.userId]=Number(t.amount)||0;linesByUser[t.userId]=lines;}});
    _targets={month:m,all,byUser,allLines,linesByUser};
  } catch(e){ console.warn('[targets]',e.message); }
  _renderTargetCard();
}

function _renderTargetCard() {
  if(!CU||typeof SalesTargets==='undefined')return;
  const today=todayStr(), month=today.slice(0,7);
  const target=isAdmin()?_targets.all:_targets.byUser[CU.uid];
  const p=SalesTargets.progress({orders:_targetOrders,target,month,today,uid:isAdmin()?null:CU.uid});
  const pct=Math.min(100,p.pct||0);
  const rd=document.getElementById('ringDash');if(rd)rd.setAttribute('stroke-dashoffset',289-(pct/100)*289);
  const rp=document.getElementById('ringPct');if(rp)rp.textContent=p.pct==null?'—':p.pct+'%';
  const rt=document.getElementById('rTarget');if(rt)rt.textContent=p.target?fmt(p.target):'Not set';
  const ra=document.getElementById('rAchieved');if(ra)ra.textContent=fmt(p.achieved);
  const sub=document.querySelector('#rTarget')?.closest('.card')?.querySelector('.card-sub');
  if(sub)sub.textContent=isAdmin()?'Team sales this month':'Your sales this month';
  const pace=document.getElementById('rPace');
  if(pace){
    const badge={done:['bdg-grn','🎉 Target reached'],on_track:['bdg-grn','✅ On track'],behind:['bdg-red','⚠️ Behind']}[p.pace];
    pace.innerHTML=!p.target
      ?`<div style="font-size:12px;color:var(--tx3)">${isAdmin()?'No team target for this month — tap ⚙️ Set.':'No target set for you this month.'}${p.projected?` At this rate: ${fmt(p.projected)} this month.`:''}</div>`
      :`<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px">
          <span class="bdg ${badge[0]}" style="font-size:10px">${badge[1]}</span>
          ${p.pace==='done'?'':`<span><strong>${fmt(p.remaining)}</strong> to go · ${p.daysLeft} day${p.daysLeft===1?'':'s'} left${p.perDay!=null?` · <strong>${fmt(p.perDay)}</strong>/day`:''}</span>`}</div>
        <div style="font-size:11px;color:var(--tx3);margin-top:4px">Today ${fmt(p.todaySales)} · ${p.gap>=0?`${fmt(p.gap)} ahead of`:`${fmt(-p.gap)} behind`} plan · at this rate ${fmt(p.projected)} by month end</div>`;
  }
  // By product line (js/targets.js byLine): the rep's own lines, the team's for admins.
  const lb=document.getElementById('rLines')||(pace&&pace.insertAdjacentHTML('afterend','<div id="rLines"></div>'),document.getElementById('rLines'));
  if(lb){
    const lines=SalesTargets.byLine({orders:_targetOrders,lines:isAdmin()?_targets.allLines:_targets.linesByUser[CU.uid],month,today,uid:isAdmin()?null:CU.uid,lineOf:_targetLineOf});
    lb.innerHTML=lines.length?`<div style="font-size:12px;font-weight:700;margin:12px 0 4px">By product line</div>${lines.map(l=>_targetLineRow(l)).join('')}`:'';
  }
  const team=document.getElementById('rTeam');
  if(team){
    if(!isAdmin()){team.innerHTML='';return;}
    const reps=allUsers.filter(u=>u.role==='sales_rep'&&u.status!=='disabled');
    const rows=SalesTargets.team({orders:_targetOrders,targets:_targets.byUser,reps,month,today});
    const col=r=>r.pace==='behind'?'var(--red)':r.pace==='none'?'var(--tx3)':'var(--grn)';
    team.innerHTML=rows.length?`<div style="font-size:12px;font-weight:700;margin:12px 0 6px">Reps this month</div>${rows.map(r=>`<div style="padding:6px 0;border-top:1px solid var(--bdr)">
        <div style="display:flex;justify-content:space-between;gap:8px;font-size:12px"><span style="font-weight:600">${escH(r.rep.name||'')}</span>
          <span>${fmt(r.achieved)}${r.target?` / ${fmt(r.target)} · <strong style="color:${col(r)}">${r.pct}%</strong>`:' · <span style="color:var(--tx3)">no target</span>'}</span></div>
        ${(()=>{const ls=SalesTargets.byLine({orders:_targetOrders,lines:_targets.linesByUser[r.rep.uid],month,today,uid:r.rep.uid,lineOf:_targetLineOf});return ls.length?`<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px">${ls.map(l=>`<span class="bdg ${l.pace==='behind'?'bdg-red':'bdg-grn'}" style="font-size:9px">${escH(l.line)} ${l.pct}%</span>`).join('')}</div>`:'';})()}
        ${r.target?`<div style="height:5px;border-radius:3px;background:var(--s2);margin-top:4px;overflow:hidden"><div style="height:100%;width:${Math.min(100,r.pct)}%;background:${col(r)}"></div></div>`:''}
      </div>`).join('')}`:'';
  }
}
const _refreshTargetRing=_renderTargetCard;
// A product's line is its category (as on the catalogue).
function _targetLineOf(pid){const p=allProducts.find(x=>x.id===pid);return p?(p.category||'Other'):'';}
function _targetLineRow(l){
  const col=l.pace==='behind'?'var(--red)':'var(--grn)';
  return `<div style="padding:4px 0"><div style="display:flex;justify-content:space-between;gap:8px;font-size:12px"><span>${escH(l.line)}</span><span>${fmt(l.achieved)} / ${fmt(l.target)} · <strong style="color:${col}">${l.pct}%</strong></span></div>
    <div style="height:4px;border-radius:3px;background:var(--s2);margin-top:3px;overflow:hidden"><div style="height:100%;width:${Math.min(100,l.pct)}%;background:${col}"></div></div></div>`;
}
const _targetCats=()=>[...new Set(allProducts.map(p=>p.category||'Other'))].sort();

// ═══════════════ ORDERS AT THE OUTLET: the owner's rule ═══════════════
// Rep Monitoring → Check-ins: how strict "check in before ordering" is
// (config/visitRules.orderCheckIn, js/order-gate.js). Owner only.
function _visitRulesCard(){
  if(typeof OrderGate==='undefined'||!CU||!CU.isOwner)return '';
  return `<div class="card" style="margin-top:14px"><div class="card-hdr"><div class="card-ttl">📦 Orders need a check-in at the outlet</div></div>
    <div style="font-size:12px;color:var(--tx3);margin-bottom:8px">Reps who are not checked in are asked to check in first, or to mark the order a 📞 phone order with a reason. Rep Monitoring → Orders shows 📞 Phone and No check-in.</div>
    <select class="finp" id="visitRuleSel" style="max-width:340px" onchange="saveVisitRules(this.value)">${Object.entries(OrderGate.MODES).map(([k,l])=>`<option value="${k}">${escH(l)}</option>`).join('')}</select>
    ${typeof RouteAccess==='undefined'?'':`<div style="font-weight:700;margin:14px 0 4px">🗺️ Routes a sales rep sees on New Order</div>
    <div style="font-size:12px;color:var(--tx3);margin-bottom:8px">"Only today's routes" uses the routes' visit days. Reps can still order at outlets they visited in the last ${RouteAccess.RECENT_DAYS} days, and can ask you to open another route or outlet for the day (Routes page → 🙋 Route requests). Admins, managers and the office see every route.</div>
    <select class="finp" id="routeAccessSel" style="max-width:340px" onchange="saveRouteAccess(this.value)">${Object.entries(RouteAccess.MODES).map(([k,l])=>`<option value="${k}">${escH(l)}</option>`).join('')}</select>`}</div>`;
}
async function _visitRulesLoad(){
  const sel=document.getElementById('visitRuleSel');if(!sel)return;
  const ra=document.getElementById('routeAccessSel');
  try{const SF=window.__SF;const c=await SF.getDoc(SF.doc(SF.db,'config','visitRules'));const d=c.exists()?c.data():null;sel.value=OrderGate.modeOf(d);if(ra)ra.value=RouteAccess.modeOf(d);}catch(e){sel.value='remind';if(ra)ra.value='mine';}
}
async function saveRouteAccess(mode){
  if(!CU||!CU.isOwner){showToast('Only the owner can change this','error');return;}
  try{
    const SF=window.__SF;
    await SF.setDoc(SF.doc(SF.db,'config','visitRules'),{routeAccess:mode,updatedBy:CU.uid,updatedAt:new Date().toISOString()},{merge:true});
    if(typeof _visitRules!=='undefined')_visitRules={...(_visitRules||{}),routeAccess:mode};
    showToast(`Saved: ${RouteAccess.MODES[mode]}`,'success');
  }catch(e){showToast('Could not save: '+e.message,'error');}
}
async function saveVisitRules(mode){
  if(!CU||!CU.isOwner){showToast('Only the owner can change this','error');return;}
  try{
    const SF=window.__SF;
    await SF.setDoc(SF.doc(SF.db,'config','visitRules'),{orderCheckIn:mode,updatedBy:CU.uid,updatedAt:new Date().toISOString()},{merge:true});
    if(typeof _visitRules!=='undefined')_visitRules={...(_visitRules||{}),orderCheckIn:mode};
    showToast(`Saved: ${OrderGate.MODES[mode]}`,'success');
  }catch(e){showToast('Could not save: '+e.message,'error');}
}

// ═══════════════ MY EARNINGS THIS MONTH ═══════════════
// Under the target card, for staff with pay set up in ERP → Employees:
// salary, allowances, commission so far, claims due, the next commission
// slab and the month end at this pace (js/earnings.js). Amounts are hidden
// until tapped (the phone is often shown to customers).
let _earn={emp:undefined,claims:[],cols:[],days:0,show:false,at:0};

async function loadMyEarnings(){
  if(!CU||typeof MyEarnings==='undefined'||isAdmin())return _renderEarnings();
  const {doc,getDoc,collection,query,where,getDocs}=window.__SF;
  if(_earn.emp===undefined||Date.now()-_earn.at>10*60*1000){
    try{
      const [e,c]=await Promise.all([
        getDoc(doc(db(),'stsb_hr_employees',CU.uid)).catch(()=>null),
        getDocs(query(collection(db(),'stsb_hr_claims'),where('uid','==',CU.uid),where('status','==','approved'))).catch(()=>null),
      ]);
      _earn.emp=e&&e.exists()?e.data():null;
      _earn.claims=c?c.docs.map(d=>d.data()):[];
      _earn.at=Date.now();
    }catch(e){_earn.emp=null;}
  }
  _renderEarnings();
}

function toggleEarnings(){_earn.show=!_earn.show;_renderEarnings();}

function _renderEarnings(){
  const box=document.getElementById('earnBox');
  if(!box)return;
  if(!CU||isAdmin()||typeof MyEarnings==='undefined'||_earn.emp===undefined){box.innerHTML='';return;}
  const today=todayStr(),month=today.slice(0,7);
  const e=MyEarnings.estimate({uid:CU.uid,emp:_earn.emp,orders:_targetOrders,collections:_earn.cols,daysWorked:_earn.days,claims:_earn.claims,month,today});
  if(!e.hasPay){
    box.innerHTML=CU.role==='sales_rep'?'<div style="font-size:11px;color:var(--tx3);margin-top:12px;border-top:1px solid var(--bdr);padding-top:10px">💰 Your pay and commission are not set up yet — ask the office (ERP → Employees).</div>':'';
    return;
  }
  const m=v=>_earn.show?fmt(v):'RM •••';
  const row=(l,v,sub)=>`<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:3px 0"><span style="color:var(--tx2)">${l}${sub?` <span style="font-size:10px;color:var(--tx3)">${sub}</span>`:''}</span><strong>${m(v)}</strong></div>`;
  const nx=e.next;
  box.innerHTML=`<div style="margin-top:12px;border-top:1px solid var(--bdr);padding-top:10px">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
      <div style="font-size:12px;font-weight:700">💰 My earnings this month</div>
      <button class="btn btn-ghost btn-sm" onclick="toggleEarnings()" style="font-size:11px;padding:3px 8px">${_earn.show?'🙈 Hide':'👁 Show'}</button></div>
    <div style="font-family:Syne,sans-serif;font-size:20px;font-weight:700;color:var(--grn)">${m(e.soFar)}</div>
    <div style="font-size:10px;color:var(--tx3);margin-bottom:6px">so far, before EPF / SOCSO / tax${e.daysLeft?` · about <strong>${m(e.projectedTotal)}</strong> by month end at this pace`:''}</div>
    ${e.basic?row('Salary',e.basic,_earn.emp.pay.type==='daily'?`${e.daysWorked} day${e.daysWorked===1?'':'s'}`:''):''}
    ${e.allowances?row('Allowances',e.allowances):''}
    ${e.hasRule?row('Commission',e.commission,`${e.pct}% of ${_earn.show?fmt(e.base):'•••'} ${escH(e.basisLabel)}`):''}
    ${e.claimsDue?row('Claims approved',e.claimsDue,'paid with salary'):''}
    ${nx?`<div style="font-size:11px;margin-top:6px;padding:6px 8px;border-radius:8px;background:rgba(34,197,94,.08);color:var(--tx2)">🚀 ${_earn.show?`<strong>${fmt(nx.need)}</strong> more ${escH(e.basisLabel)}`:'A little more'} and your rate goes up to <strong>${nx.pct}%</strong>${_earn.show?` (+${fmt(nx.gain)})`:''}.</div>`:''}
    <div style="font-size:10px;color:var(--tx3);margin-top:6px">An estimate. Your payslip from the office is final.</div></div>`;
}

function openSetTarget() {
  if(!isAdmin()){showToast('Admin only','error');return;}
  // Populate user dropdown
  const sel=document.getElementById('targetForUser');
  sel.innerHTML='<option value="__all__">Overall (All Reps Combined)</option>'+
    allUsers.filter(u=>u.role==='sales_rep').map(u=>`<option value="${u.uid}">${u.name}</option>`).join('');
  document.getElementById('targetMonth').value=todayStr().slice(0,7);
  document.getElementById('targetAmount').value='';
  document.getElementById('currentTargetInfo').style.display='none';
  const tl=document.getElementById('targetLines');
  if(tl)tl.innerHTML=_targetCats().map((c,i)=>`<span style="font-size:12px">${escH(c)}</span><input type="number" class="finp" min="0" step="100" data-line="${escH(c)}" id="tLine${i}" placeholder="—">`).join('');
  loadCurrentTarget();
  openM('mSalesTarget');
}

async function loadCurrentTarget() {
  const userId=document.getElementById('targetForUser')?.value||'__all__';
  const month=document.getElementById('targetMonth')?.value||todayStr().slice(0,7);
  const targetId=`${userId}-${month}`;
  const info=document.getElementById('currentTargetInfo');
  try{
    const snap=await window.__SF.getDoc(docRef('targets',targetId));
    if(snap.exists()){
      const d=snap.data();
      info.style.display='';
      info.textContent=`Current target: ${fmt(d.amount)} (set by ${d.setByName||'Admin'})`;
      document.getElementById('targetAmount').value=d.amount;
      const tc=document.getElementById('targetCollect');if(tc)tc.value=d.collect>0?d.collect:'';
      document.querySelectorAll('#targetLines [data-line]').forEach(el=>{const v=d.lines&&d.lines[el.dataset.line];el.value=v>0?v:'';});
    } else {
      document.querySelectorAll('#targetLines [data-line]').forEach(el=>{el.value='';});
      const tc=document.getElementById('targetCollect');if(tc)tc.value='';
      info.style.display='';
      info.textContent='No target set for this period.';
    }
  }catch(e){info.style.display='none';}
}

async function saveSalesTarget() {
  if(!isAdmin())return;
  const userId=document.getElementById('targetForUser').value;
  const month=document.getElementById('targetMonth').value;
  const amount=parseFloat(document.getElementById('targetAmount').value);
  if(!month){showToast('Select a month','error');return;}
  if(!amount||amount<=0){showToast('Enter a valid target amount','error');return;}
  const targetId=`${userId}-${month}`;
  const targetUser=userId==='__all__'?'All Reps':allUsers.find(u=>u.uid===userId)?.name||userId;
  try{
    const lines={};
    document.querySelectorAll('#targetLines [data-line]').forEach(el=>{const v=parseFloat(el.value);if(v>0)lines[el.dataset.line]=v;});
    const collect=Math.max(0,parseFloat(document.getElementById('targetCollect')?.value)||0); // the Collection page's target
    const _tdata={userId,month,amount,collect,lines,setBy:CU.uid,setByName:CU.name,targetFor:targetUser,updatedAt:new Date().toISOString()};
    await window.__SF.setDoc(docRef('targets',targetId),_tdata);
    if(CU&&CU.zoneId&&!isOwner()){
      try{await window.__SF.setDoc(rootDocRef('targets',targetId),{..._tdata,_zoneId:CU.zoneId});}catch(e){}
    }
    if(month===todayStr().slice(0,7)){
      if(userId==='__all__'){_targets.all=amount;_targets.allLines=lines;}else{_targets.byUser[userId]=amount;_targets.linesByUser[userId]=lines;}
      _renderTargetCard();
    }
    closeM('mSalesTarget');
    showToast(`Target ${fmt(amount)} set for ${targetUser} — ${month} 🎯`,'success');
  }catch(e){showToast('Error saving target: '+e.message,'error');}
}

// ═══════════════ REP MONITORING (admin only) ═══════════════
let _monTab='overview';
let _monGen=0;
function switchMonTab(tab,el){
  _monTab=tab;
  if(el)_activateTab(el);
  loadMonitoring();
}

async function loadMonitoring() {
  if(!isAdmin()){showToast('Admin only','error');return;}
  // Populate rep filter on first load
  const repSel=document.getElementById('monRepFilter');
  if(repSel&&repSel.options.length===1){
    allUsers.filter(u=>u.role==='sales_rep').forEach(u=>{
      const o=document.createElement('option');o.value=u.uid;o.textContent=u.name;repSel.appendChild(o);
    });
  }
  const repFilter=document.getElementById('monRepFilter')?.value||'';
  const periodVal=document.getElementById('monPeriod')?.value||'today';
  const todayStr=dayStr();
  // ★ FIX: days/cutStr/periodLabel hoisted — all tab branches need them
  const days = periodVal==='today' ? 1 : (parseInt(periodVal)||30);
  let cutStr;
  if(periodVal==='today'){
    cutStr=todayStr;
  } else {
    const cutoff=new Date();cutoff.setDate(cutoff.getDate()-days);
    cutStr=dayStr(cutoff);
  }
  const periodLabel = periodVal==='today'?'Today':days===7?'Last 7 days':days===30?'Last 30 days':`Last ${days} days`;

  const {where}=window.__SF;
  const reps=repFilter
    ?allUsers.filter(u=>u.uid===repFilter)
    :allUsers.filter(u=>u.role==='sales_rep');

  const content=document.getElementById('monContent');
  if(!content)return;
  content.innerHTML='<div style="text-align:center;padding:20px;color:var(--tx3)">Loading…</div>';

  const gen=++_monGen;
  try {
  if(_monTab==='overview') {
    // Load all data in parallel
    const [ordDocs,colDocs,attDocs,visitDocs,ovDocs]=await Promise.all([
      sfGet('orders'),sfGet('collections'),sfGet('attendance'),sfGet('visits'),
      sfGet('outletVisits',[window.__SF.where('date','>=',cutStr)]).catch(()=>[])
    ]);
    const outletVisits=ovDocs.map(d=>d.data());
    const orders=ordDocs.map(d=>({id:d.id,...d.data()})).filter(o=>o.date>=cutStr);
    const cols=colDocs.map(d=>d.data()).filter(c=>c.date>=cutStr);
    const att=attDocs.map(d=>d.data()).filter(a=>a.date>=cutStr);
    const visits=visitDocs.map(d=>({id:d.id,...d.data()})).filter(v=>v.date>=cutStr);

    const overviewHtml=reps.map(rep=>{
      const myOrders=orders.filter(o=>o.createdBy===rep.uid);
      const myCol=cols.filter(c=>c.createdBy===rep.uid&&payCounts(c)).reduce((s,c)=>s+(c.amount||0),0);
      const myAtt=att.filter(a=>a.userId===rep.uid).length;
      const myNP=visits.filter(v=>v.createdBy===rep.uid).length;
      const myOutlets=allOutlets.filter(o=>o.createdBy===rep.uid||o.assignedRepId===rep.uid).length;
      const lastOrder=myOrders.sort((a,b)=>b.date?.localeCompare(a.date||''))[0];
      const lastAtt=att.filter(a=>a.userId===rep.uid).sort((a,b)=>b.date.localeCompare(a.date))[0];
      // Proof of visit: orders, collections and NP visits saved with GPS (js/visit-proof.js)
      const pf=VisitProof.summary([...myOrders,...visits.filter(v=>v.createdBy===rep.uid),...cols.filter(c=>c.createdBy===rep.uid)],VisitProof.outletOf);
      const pfLine=pf.checked?`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px;font-size:11px" title="Orders, collections and NP visits: where the phone was when they were saved">
          <span class="bdg bdg-grn">📍 At outlet ${pf.at} of ${pf.checked}</span>
          ${pf.near?`<span class="bdg bdg-ylw">📍 Near ${pf.near}</span>`:''}
          ${pf.away?`<span class="bdg bdg-red">⚠️ Away ${pf.away}</span>`:''}
          ${pf.no_gps?`<span class="bdg bdg-red">🚫 No GPS ${pf.no_gps}</span>`:''}
          ${pf.no_pin?`<span class="bdg bdg-gry">❔ Outlet without pin ${pf.no_pin}</span>`:''}
        </div>`:'';
      // Outlet check-ins (js/outlet-visits.js)
      const ov=OutletVisits.summary(outletVisits.filter(v=>v.createdBy===rep.uid));
      const ovLine=ov.visits?`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;font-size:11px;cursor:pointer" onclick="document.getElementById('monRepFilter').value='${rep.uid}';_monTab='checkins';document.querySelectorAll('#pageMonitoring .rtab')[4].click()" title="Outlet check-ins and time spent">
          <span class="bdg bdg-blu">🏪 Check-ins ${ov.visits}</span>
          ${ov.avgMin!=null?`<span class="bdg bdg-gry">⏱️ Avg ${OutletVisits.fmtDuration(ov.avgMin)} · total ${OutletVisits.fmtDuration(ov.totalMin)}</span>`:''}
          ${ov.notOut?`<span class="bdg bdg-red">⚠️ Not checked out ${ov.notOut}</span>`:''}
          ${ov.open?`<span class="bdg bdg-grn">🏪 At an outlet now</span>`:''}
        </div>`:'';
      return`<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);padding:16px;margin-bottom:12px">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px">
          <div class="ava" style="background:var(--blu)">${rep.name[0]}</div>
          <div style="flex:1">
            <div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:700">${rep.name}</div>
            <div style="font-size:11px;color:var(--tx3)">${rep.phone||rep.email}</div>
          </div>
          <span class="bdg ${rep.status==='active'?'bdg-grn':'bdg-red'}" style="font-size:10px">${rep.status||'active'}</span>
        </div>
        <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:8px;margin-bottom:10px">
          <div style="background:var(--s2);border-radius:var(--r2);padding:9px;text-align:center;cursor:pointer" onclick="document.getElementById('monRepFilter').value='${rep.uid}';_monTab='orders';document.querySelectorAll('#pageMonitoring .rtab')[2].click()">
            <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--acc)">${myOrders.length}</div>
            <div style="font-size:9px;color:var(--tx3)">Orders</div>
          </div>
          <div style="background:var(--s2);border-radius:var(--r2);padding:9px;text-align:center">
            <div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:800;color:var(--grn)">${fmt(myCol).replace('RM','')}</div>
            <div style="font-size:9px;color:var(--tx3)">Collected</div>
          </div>
          <div style="background:var(--s2);border-radius:var(--r2);padding:9px;text-align:center">
            <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--blu)">${myAtt}</div>
            <div style="font-size:9px;color:var(--tx3)">Days Present</div>
          </div>
          <div style="background:var(--s2);border-radius:var(--r2);padding:9px;text-align:center;cursor:pointer" onclick="document.getElementById('monRepFilter').value='${rep.uid}';_monTab='npvisits';document.querySelectorAll('#pageMonitoring .rtab')[1].click()">
            <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--ylw)">${myNP}</div>
            <div style="font-size:9px;color:var(--tx3)">NP Visits</div>
          </div>
          <div style="background:var(--s2);border-radius:var(--r2);padding:9px;text-align:center">
            <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--pur)">${myOutlets}</div>
            <div style="font-size:9px;color:var(--tx3)">Outlets</div>
          </div>
        </div>
        <div style="display:flex;gap:16px;font-size:11px;color:var(--tx3)">
          <span>Last order: <strong style="color:var(--tx2)">${lastOrder?.date||'—'}</strong></span>
          <span>Last check-in: <strong style="color:var(--tx2)">${lastAtt?.date||'—'}</strong></span>
        </div>${pfLine}${ovLine}
      </div>`;
    }).join('')||'<div style="text-align:center;padding:30px;color:var(--tx3)">No sales reps found</div>';
    if(gen!==_monGen)return;
    content.innerHTML=overviewHtml;

  } else if(_monTab==='npvisits') {
    const visitDocs=await sfGet('visits');
    if(gen!==_monGen)return;
    let visits=visitDocs.map(d=>({id:d.id,...d.data()})).filter(v=>v.date>=cutStr);
    if(repFilter)visits=visits.filter(v=>v.createdBy===repFilter);
    visits.sort((a,b)=>(b.date||'').localeCompare(a.date||''));
    const _reasons={};visits.forEach(v=>{if(v.reason){if(!_reasons[v.reason])_reasons[v.reason]=0;_reasons[v.reason]++;}});
    const _topR=Object.entries(_reasons).sort((a,b)=>b[1]-a[1]).slice(0,5);
    content.innerHTML=`
      <div class="sgrid" style="grid-template-columns:repeat(3,1fr);margin-bottom:14px">
        ${statC('📝','Total Visits',visits.length,periodLabel,'#a855f7')}
        ${statC('🏪','Unique Outlets',[...new Set(visits.map(v=>v.outletId))].length,'Different outlets','#22c55e')}
        ${statC('👤','Reps Active',[...new Set(visits.map(v=>v.createdBy))].length,'With NP visits','#3b82f6')}
      </div>
      ${_topR.length?`<div class="card" style="margin-bottom:14px"><div class="card-hdr"><div class="card-ttl">📊 Top Reasons</div></div>
        <div style="display:flex;flex-wrap:wrap;gap:7px;padding:4px 0">
          ${_topR.map(([r,c])=>`<div style="background:var(--s2);border-radius:var(--r2);padding:7px 12px;font-size:12px"><span style="font-weight:700;color:var(--ylw)">${c}×</span> ${r}</div>`).join('')}
        </div></div>`:''}
      <div class="card"><div class="card-hdr"><div class="card-ttl">📝 NP Visits — ${periodLabel} (${visits.length})</div><span style="font-size:11px;color:var(--tx3)">${cutStr} → ${todayStr}</span></div>
        <div class="twrap"><table><thead><tr><th>Date</th><th>Rep</th><th>Outlet</th><th>Reason</th><th>Notes</th><th>Photo</th>${isStrictAdmin()?'<th>Del</th>':''}</tr></thead>
          <tbody>${visits.map(v=>`<tr>
            <td style="font-size:12px">${v.date||'—'}</td>
            <td style="font-size:12px;font-weight:600">${v.createdByName||'—'}</td>
            <td style="font-size:12px">${v.outletName||outletName(v.outletId)}${VisitProof.badgeFor(v)}</td>
            <td><span class="bdg bdg-ylw" style="font-size:10px">${v.reason||'—'}</span></td>
            <td style="font-size:11px;color:var(--tx3);max-width:200px">${v.notes||'—'}</td>
            <td>${v.photo?`<img src="${v.photo}" style="width:42px;height:42px;object-fit:cover;border-radius:6px;cursor:pointer" onclick="viewPhoto('${v.photo}')">`:'—'}</td>
            ${isStrictAdmin()?`<td><button class="btn btn-red btn-xs" onclick="deleteNPVisit('${v.id}','${(v.outletName||v.createdByName||'visit').replace(/'/g,"\\'")}');loadMonitoring()">🗑</button></td>`:''}`).join('')||`<tr><td colspan="${isStrictAdmin()?7:6}" style="text-align:center;padding:20px;color:var(--tx3)">No NP visits in this period</td></tr>`}
          </tbody></table></div></div>`;
  } else if(_monTab==='orders') {
    const ordDocs=await sfGet('orders');
    if(gen!==_monGen)return;
    let orders=ordDocs.map(d=>({_docId:d.id,...d.data()})).filter(o=>o.date>=cutStr);
    if(repFilter)orders=orders.filter(o=>o.createdBy===repFilter);
    orders.sort((a,b)=>(b.date||'').localeCompare(a.date||''));
    const sBadge={Pending:'bdg-ylw',Confirmed:'bdg-blu',Delivered:'bdg-grn',Cancelled:'bdg-red',Assigned:'bdg-ylw','In Transit':'bdg-acc'};
    content.innerHTML=`<div class="card"><div class="card-hdr"><div class="card-ttl">📦 Orders (${orders.length})</div></div>
      <div class="twrap"><table><thead><tr><th>Order #</th><th>Date</th><th>Rep</th><th>Outlet</th><th>Total</th><th>Status</th></tr></thead>
        <tbody>${orders.map(o=>`<tr>
          <td style="font-family:'Syne',sans-serif;font-weight:700;font-size:12px">${o.id||o._docId}</td>
          <td style="font-size:12px">${o.date||'—'}</td>
          <td style="font-size:12px;color:var(--tx2)">${o.createdByName||userName(o.createdBy)}${VisitProof.badgeFor(o)}${typeof OrderGate!=='undefined'?OrderGate.badge(o):''}</td>
          <td style="font-size:12px">${outletName(o.outletId)}</td>
          <td style="font-family:'Syne',sans-serif;font-weight:700;color:var(--acc)">${fmt(o.total)}</td>
          <td><span class="bdg ${sBadge[o.status]||'bdg-gry'}">${o.status}</span></td>
        </tr>`).join('')||'<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--tx3)">No orders in this period</td></tr>'}
        </tbody></table></div></div>`;

  } else if(_monTab==='checkins') {
    // Outlet check-in / check-out (js/outlet-visits.js)
    const docs=await sfGet('outletVisits',[window.__SF.where('date','>=',cutStr)]);
    if(gen!==_monGen)return;
    let vs=docs.map(d=>({id:d.id,...d.data()}));
    if(repFilter)vs=vs.filter(v=>v.createdBy===repFilter);
    vs.sort((a,b)=>String(b.checkInAt||'').localeCompare(String(a.checkInAt||'')));
    const s=OutletVisits.summary(vs);
    const pf=VisitProof.summary(vs,VisitProof.outletOf);
    content.innerHTML=`
      <div class="sgrid" style="grid-template-columns:repeat(4,1fr);margin-bottom:14px">
        ${statC('🏪','Check-ins',vs.length,periodLabel,'#22c55e')}
        ${statC('⏱️','Avg time',s.avgMin!=null?OutletVisits.fmtDuration(s.avgMin):'—','Per outlet visit','#3b82f6')}
        ${statC('📍','At outlet',pf.checked?`${pf.at}/${pf.checked}`:'—','When checking in','#a855f7')}
        ${statC('⚠️','Not checked out',s.notOut,'Forgot to check out','#ef4444')}
      </div>
      <div class="card"><div class="card-hdr"><div class="card-ttl">🏪 Outlet Visits — ${periodLabel} (${vs.length})</div><span style="font-size:11px;color:var(--tx3)">${cutStr} → ${todayStr}</span></div>
        <div class="twrap"><table><thead><tr><th>Date</th><th>Rep</th><th>Outlet</th><th>Check in</th><th>Check out</th><th style="text-align:right">Time spent</th></tr></thead>
          <tbody>${OutletVisits.rowsHtml(vs,VisitProof.outletOf)||'<tr><td colspan="6" style="text-align:center;padding:20px;color:var(--tx3)">No outlet check-ins in this period</td></tr>'}</tbody></table></div>
        <div style="font-size:11px;color:var(--tx3);margin-top:6px">The badges show how far the phone was from the outlet's map pin when the rep checked in and out. Tap one to see the spot on the map.</div></div>
      ${_visitRulesCard()}`;
    _visitRulesLoad();

  } else if(_monTab==='attendance') {
    const attDocs=await sfGet('attendance');
    if(gen!==_monGen)return;
    let att=attDocs.map(d=>d.data()).filter(a=>a.date>=cutStr);
    if(repFilter)att=att.filter(a=>a.userId===repFilter);
    att.sort((a,b)=>b.date.localeCompare(a.date));
    const photoThumb=(src)=>src?`<img src="${escH(src)}" loading="lazy" style="width:36px;height:36px;object-fit:cover;border-radius:5px;cursor:pointer" onclick="viewPhoto(this.src)">`:'—';
    content.innerHTML=`<div class="card"><div class="card-hdr"><div class="card-ttl">⏰ Attendance (${att.length} records)</div></div>
      <div class="twrap"><table><thead><tr><th>Date</th><th>Rep</th><th>Check In</th><th>Photo</th><th>Check Out</th><th>Photo</th><th>Hours</th></tr></thead>
        <tbody>${att.map(r=>`<tr>
          <td style="font-size:12px">${r.date}</td>
          <td style="font-size:12px;font-weight:600">${r.userName||'—'}</td>
          <td>${r.checkInTime||'—'} ${_attMapLink(r.checkInLat,r.checkInLng)}</td>
          <td>${photoThumb(r.checkInPhoto)}</td>
          <td>${r.checkOutTime||'—'} ${_attMapLink(r.checkOutLat,r.checkOutLng)}</td>
          <td>${photoThumb(r.checkOutPhoto)}</td>
          <td style="font-size:12px">${r.checkInTime&&r.checkOutTime?calcH(r.checkInTime,r.checkOutTime):'—'}</td>
        </tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:20px;color:var(--tx3)">No attendance records in this period</td></tr>'}
        </tbody></table></div></div>`;
  }
  } catch(e) {
    console.error('loadMonitoring error:',e);
    if(gen===_monGen)content.innerHTML='<div style="text-align:center;padding:20px;color:var(--red)">⚠️ Failed to load data. Please try again.</div>';
  }
}

// ═══════════════ OUTLET STRUCTURE (admin only) ═══════════════
async function loadOutletStructure() {
  if(!isAdmin()){showToast('Admin only','error');return;}
  await loadCachedData();
  const srch=(document.getElementById('osSrch')?.value||'').toLowerCase();
  const content=document.getElementById('outletStructureContent');
  if(!content)return;

  // Build hierarchy: Sales Reps → their Routes → their Outlets
  const reps=allUsers.filter(u=>u.role==='sales_rep');

  // Also handle unassigned outlets (no rep)
  const getRepOutlets=(repId)=>allOutlets.filter(o=>o.createdBy===repId||o.assignedRepId===repId);
  const getRepRoutes=(repId)=>{
    const repOutletIds=new Set(getRepOutlets(repId).map(o=>o.routeId).filter(Boolean));
    return allRoutes.filter(r=>r.repId===repId||repOutletIds.has(r.id));
  };

  const matchSearch=(text)=>!srch||text.toLowerCase().includes(srch);

  let html='';

  // Section per rep
  for(const rep of reps){
    const repOutlets=getRepOutlets(rep.uid);
    const repRoutes=getRepRoutes(rep.uid);
    if(srch&&!matchSearch(rep.name)&&!repOutlets.some(o=>matchSearch(o.name))&&!repRoutes.some(r=>matchSearch(r.name)))continue;
    html+=`<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);margin-bottom:14px;overflow:hidden">
      <!-- Rep header -->
      <div style="background:var(--s2);padding:14px 16px;display:flex;align-items:center;gap:12px;border-bottom:1px solid var(--bdr)">
        <div class="ava" style="background:var(--blu);width:36px;height:36px;flex-shrink:0">${rep.name[0]}</div>
        <div style="flex:1">
          <div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:700">${rep.name}</div>
          <div style="font-size:11px;color:var(--tx3)">${rep.phone||rep.email} · ${repOutlets.length} outlet${repOutlets.length!==1?'s':''} · ${repRoutes.length} route${repRoutes.length!==1?'s':''}</div>
        </div>
        <span class="bdg bdg-blu" style="font-size:10px">Sales Rep</span>
      </div>
      <!-- Routes under this rep -->
      <div style="padding:12px 14px">`;

    if(!repRoutes.length){
      html+=`<div style="font-size:12px;color:var(--tx3);padding:6px 0">No routes assigned</div>`;
    } else {
      for(const route of repRoutes){
        const routeOutlets=allOutlets.filter(o=>o.routeId===route.id&&(o.createdBy===rep.uid||o.assignedRepId===rep.uid||route.repId===rep.uid));
        if(srch&&!matchSearch(route.name)&&!routeOutlets.some(o=>matchSearch(o.name)))continue;
        html+=`<div style="margin-bottom:10px">
          <div style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--s2);border-radius:var(--r2);margin-bottom:6px;cursor:pointer" onclick="viewRouteOutlets('${route.id}')">
            <span style="font-size:14px">🗺️</span>
            <div style="flex:1;font-size:13px;font-weight:700">${route.name}</div>
            <span class="bdg bdg-gry" style="font-size:10px">${routeOutlets.length} outlets</span>
          </div>
          <div style="padding-left:18px;display:flex;flex-direction:column;gap:4px">
            ${routeOutlets.map(o=>`
              <div style="display:flex;align-items:center;gap:9px;padding:7px 10px;background:var(--s3);border-radius:var(--r2)">
                <div style="width:8px;height:8px;border-radius:50%;background:${o.color||'var(--acc)'};flex-shrink:0"></div>
                <div style="flex:1;min-width:0">
                  <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${o.name}</div>
                  <div style="font-size:10px;color:var(--tx3)">${o.type}${o.area?' · '+o.area:''}</div>
                </div>
                <div style="display:flex;gap:4px">
                  <button class="btn btn-primary btn-xs" onclick="openNewOrder('${o.id}')">📦</button>
                  ${o.phone?`<button class="btn btn-grn btn-xs" onclick="openWhatsApp('${o.id}')">💬</button>`:''}
                </div>
              </div>`).join('')||'<div style="font-size:11px;color:var(--tx3);padding:4px 0">No outlets on this route</div>'}
          </div>
        </div>`;
      }
    }
    html+=`</div></div>`;
  }

  // Unassigned outlets (no rep, no route)
  const unassigned=allOutlets.filter(o=>!o.assignedRepId&&!o.createdBy);
  if(unassigned.length>0){
    html+=`<div style="background:var(--s1);border:1px dashed var(--bdr);border-radius:var(--r);padding:14px;margin-bottom:14px">
      <div style="font-size:13px;font-weight:700;color:var(--tx3);margin-bottom:10px">⚠️ Unassigned Outlets (${unassigned.length})</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${unassigned.map(o=>`<span class="bdg bdg-gry">🏪 ${o.name}</span>`).join('')}
      </div></div>`;
  }

  content.innerHTML=html||'<div style="text-align:center;padding:40px;color:var(--tx3)">No data found</div>';
}
// ═══════════════ ZONE MANAGEMENT (Owner only) ═══════════════
async function loadZones() {
  if(!isOwner()){showToast('Owner app only','error');return;}
  const docs=await sfGet('zones');
  allZones=docs.map(d=>({id:d.id,...d.data()}));
  const grid=document.getElementById('zonesGrid');
  if(!grid)return;

  const allUserDocs=await window.__SF.getDocs(col('users'));
  const allU=allUserDocs.docs.map(d=>d.data());

  if(!allZones.length){
    grid.innerHTML=`<div style="grid-column:1/-1;text-align:center;padding:40px;color:var(--tx3)">
      <div style="font-size:40px;margin-bottom:12px">🗂️</div>
      <div style="font-size:14px;font-weight:600">No zones created yet</div>
      <div style="font-size:12px;margin-top:6px">Create a zone, then download its app to deploy for that team</div>
    </div>`;
    return;
  }

  grid.innerHTML=allZones.map(z=>{
    const members=allU.filter(u=>u.zoneId===z.id&&!u.isOwner);
    const admins=members.filter(u=>u.role==='admin');
    const reps=members.filter(u=>u.role==='sales_rep');
    const deliv=members.filter(u=>u.role==='delivery_man');
    return`<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);padding:16px">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:10px">
        <div style="flex:1;min-width:0">
          <div style="font-family:'Syne',sans-serif;font-size:15px;font-weight:700">${z.name}</div>
          ${z.description?`<div style="font-size:11px;color:var(--tx3);margin-top:2px">${z.description}</div>`:''}
          <div style="font-size:10px;color:var(--tx3);margin-top:3px;font-family:monospace">ID: ${z.id}</div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0">
          <button class="btn btn-ghost btn-xs" onclick="editZone('${z.id}')">✏️</button>
          <button class="btn btn-red btn-xs" onclick="deleteZone('${z.id}','${z.name.replace(/'/g,'')}')">🗑</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:12px">
        <div style="background:var(--s2);border-radius:var(--r2);padding:8px;text-align:center">
          <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--acc)">${admins.length}</div>
          <div style="font-size:9px;color:var(--tx3)">Admins</div>
        </div>
        <div style="background:var(--s2);border-radius:var(--r2);padding:8px;text-align:center">
          <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--blu)">${reps.length}</div>
          <div style="font-size:9px;color:var(--tx3)">Sales Reps</div>
        </div>
        <div style="background:var(--s2);border-radius:var(--r2);padding:8px;text-align:center">
          <div style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--grn)">${deliv.length}</div>
          <div style="font-size:9px;color:var(--tx3)">Delivery</div>
        </div>
      </div>
      ${members.length?`<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:12px">
        ${members.slice(0,6).map(u=>`<div style="display:flex;align-items:center;gap:4px;background:var(--s2);border-radius:20px;padding:3px 8px">
          <div class="ava" style="width:16px;height:16px;font-size:8px;background:${{admin:'var(--acc)',sub_admin:'var(--pur)',sales_rep:'var(--blu)',delivery_man:'var(--grn)'}[u.role]||'var(--tx3)'}">${u.name[0]}</div>
          <span style="font-size:10px">${u.name.split(' ')[0]}</span>
        </div>`).join('')}${members.length>6?`<span style="font-size:10px;color:var(--tx3);padding:3px 6px">+${members.length-6} more</span>`:''}
      </div>`:'<div style="font-size:11px;color:var(--tx3);margin-bottom:10px">No members assigned yet</div>'}
      <div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:8px 12px;font-size:10px;color:var(--tx3);text-align:center">
        🗂️ Firestore path: <code style="color:var(--acc)">zones/${z.id}/...</code>
      </div>
    </div>`;
  }).join('');
}

function openNewZone() {
  if(!isOwner()){showToast('Owner app only','error');return;}
  document.getElementById('mZoneTitle').textContent='🗂️ Create Zone';
  document.getElementById('zEditId').value='';
  document.getElementById('zName').value='';
  document.getElementById('zDesc').value='';
  openM('mZone');
}

async function editZone(id) {
  if(!isOwner()){showToast('Owner app only','error');return;}
  const z=allZones.find(x=>x.id===id);if(!z)return;
  document.getElementById('mZoneTitle').textContent='✏️ Edit Zone';
  document.getElementById('zEditId').value=id;
  document.getElementById('zName').value=z.name||'';
  document.getElementById('zDesc').value=z.description||'';
  openM('mZone');
}

async function saveZone() {
  if(!isOwner()){showToast('Owner app only','error');return;}
  const name=document.getElementById('zName').value.trim();
  if(!name){showToast('Zone name required','error');return;}
  const editId=document.getElementById('zEditId').value;
  const data={name,description:document.getElementById('zDesc').value.trim(),updatedAt:new Date().toISOString()};
  try{
    if(editId){
      await window.__SF.updateDoc(docRef('zones',editId),data);
      const uSnap=await window.__SF.getDocs(rootCol('users'));
      const batch=uSnap.docs.filter(d=>d.data().zoneId===editId);
      await Promise.all(batch.map(d=>window.__SF.updateDoc(rootDocRef('users',d.id),{zoneName:name})));
      showToast('Zone updated ✅','success');
    } else {
      data.createdBy=CU.uid;data.createdAt=new Date().toISOString();
      await window.__SF.addDoc(rootCol('zones'),data);
      showToast(`Zone "${name}" created 🗂️ — download its app below`,'success');
    }
    closeM('mZone');
    await loadCachedData();
    loadZones();
  }catch(e){showToast('Error: '+e.message,'error');}
}

async function deleteZone(id,name) {
  if(!isOwner()){showToast('Owner app only','error');return;}
  const uSnap=await window.__SF.getDocs(rootCol('users'));
  const members=uSnap.docs.filter(d=>d.data().zoneId===id&&!d.data().isOwner);
  if(members.length>0){
    showToast(`Cannot delete — ${members.length} user(s) assigned to "${name}". Reassign first.`,'error');
    return;
  }
  if(!confirm(`Delete zone "${name}"? Zone data in Firestore (zones/${id}/...) is NOT deleted. This cannot be undone.`))return;
  try{
    await window.__SF.deleteDoc(rootDocRef('zones',id));
    showToast('Zone deleted','warn');
    await loadCachedData();
    loadZones();
  }catch(e){showToast('Error: '+e.message,'error');}
}

async function reassignUserZone(uid, uName) {
  if(!isOwner()){showToast('Owner app only','error');return;}
  const zoneOptions=allZones.map((z,i)=>`${i+1}. ${z.name}`).join('\n');
  const choice=prompt(`Reassign "${uName}" to zone:\n\n${zoneOptions}\n\nEnter zone number (or 0 to remove zone):`);
  if(choice===null)return;
  const idx=parseInt(choice)-1;
  let newZoneId=null,newZoneName=null;
  if(choice!=='0'&&idx>=0&&idx<allZones.length){
    newZoneId=allZones[idx].id;
    newZoneName=allZones[idx].name;
  }
  await window.__SF.updateDoc(rootDocRef('users',uid),{zoneId:newZoneId,zoneName:newZoneName,updatedBy:CU.uid});
  showToast(`${uName} reassigned to ${newZoneName||'no zone'}`,'success');
  await loadCachedData();
  loadUsers();
}


// ═══════════════ DATA MIGRATION TOOL (Owner only) ═══════════════
// Reads from root Firestore collections and copies into zones/ZONE_ID/ subcollections

const MIGRABLE_COLLECTIONS = [
  { key:'outlets',     label:'Outlets 🏪',     icon:'🏪' },
  { key:'orders',      label:'Orders 📦',      icon:'📦' },
  { key:'collections', label:'Collections 💰', icon:'💰' },
  { key:'routes',      label:'Routes 🗺️',      icon:'🗺️' },
  { key:'attendance',  label:'Attendance ⏰',  icon:'⏰' },
  { key:'visits',      label:'NP Visits 📝',   icon:'📝' },
  { key:'products',    label:'Products 🛒',    icon:'🛒' },
  { key:'broadcasts',  label:'Broadcasts 📢',  icon:'📢' },
  { key:'targets',     label:'Sales Targets 🎯',icon:'🎯' },
  { key:'deleteRequests',label:'Delete Requests 🗑',icon:'🗑' },
];

// rootCol/rootDocRef/zoneColRef/zoneDocRef defined at top of file — no duplicate needed

let _migrationState = {
  running: false,
  zoneId: null,
  zoneName: null,
  totals: {},
  done: {},
  errors: {},
  skipped: {},
};

async function openMigrationTool() {
  if(!isOwner()) { showToast('Owner only','error'); return; }
  await loadCachedData();
  if(!allZones.length) {
    showToast('Create at least one zone first in 🗂️ Zones','warn');
    goPage('zones');
    return;
  }

  // Populate zone selector
  const zSel = document.getElementById('migZoneSelect');
  if(zSel) {
    zSel.innerHTML = '<option value="">Choose a zone...</option>' +
      allZones.map(z=>`<option value="${z.id}">${z.name}</option>`).join('');
  }

  // Pre-scan root collections to show counts
  _migLog('Scanning existing root data...');
  document.getElementById('migProgress').style.display='none';
  document.getElementById('migStartBtn').disabled=true;
  document.getElementById('migZoneSelect').value='';

  openM('mMigration');
  await _migScan();
}

async function _migScan() {
  const scanEl = document.getElementById('migScanResults');
  if(!scanEl) return;
  scanEl.innerHTML = '<div style="color:var(--tx3);font-size:12px">Scanning...</div>';
  let rows = '';
  let total = 0;
  for(const c of MIGRABLE_COLLECTIONS) {
    try {
      const snap = await window.__SF.getDocs(rootCol(c.key));
      const count = snap.docs.length;
      _migrationState.totals[c.key] = count;
      total += count;
      rows += `<div style="display:flex;justify-content:space-between;padding:5px 0;border-bottom:1px solid var(--bdr);font-size:12px">
        <span>${c.icon} ${c.label}</span>
        <span style="font-weight:700;color:${count>0?'var(--acc)':'var(--tx3)'}">${count} record${count!==1?'s':''}</span>
      </div>`;
    } catch(e) {
      rows += `<div style="font-size:12px;color:var(--red);padding:5px 0">${c.icon} ${c.label}: Error — ${e.message}</div>`;
    }
  }
  scanEl.innerHTML = rows +
    `<div style="display:flex;justify-content:space-between;padding:8px 0;font-size:13px;font-weight:700;border-top:2px solid var(--bdr);margin-top:4px">
      <span>Total records</span><span style="color:var(--acc)">${total}</span>
    </div>`;

  const startBtn = document.getElementById('migStartBtn');
  if(startBtn) startBtn.disabled = (total === 0);
  if(total === 0) _migLog('No root data found — nothing to migrate.');
  else _migLog(`Found ${total} records across ${MIGRABLE_COLLECTIONS.length} collections. Select a zone and click Start.`);
}

function _migLog(msg, type='info') {
  const el = document.getElementById('migLog');
  if(!el) return;
  const colors = { info:'var(--tx2)', success:'var(--grn)', error:'var(--red)', warn:'var(--ylw)' };
  const now = new Date().toLocaleTimeString('en-GB');
  el.innerHTML += `<div style="font-size:11px;color:${colors[type]||'var(--tx2)'};padding:2px 0">[${now}] ${msg}</div>`;
  el.scrollTop = el.scrollHeight;
}

function _migUpdateBar(pct, label) {
  const bar = document.getElementById('migBar');
  const pctEl = document.getElementById('migBarPct');
  const labelEl = document.getElementById('migBarLabel');
  if(bar) bar.style.width = pct+'%';
  if(pctEl) pctEl.textContent = Math.round(pct)+'%';
  if(labelEl) labelEl.textContent = label;
}

async function startMigration() {
  if(_migrationState.running) { showToast('Migration already running','warn'); return; }
  const zoneId = document.getElementById('migZoneSelect')?.value;
  if(!zoneId) { showToast('Select a zone first','warn'); return; }
  const zone = allZones.find(z=>z.id===zoneId);
  if(!zone) { showToast('Zone not found','error'); return; }

  const confirmed = confirm(
    `Migrate ALL root data into zone "${zone.name}"?\n\n` +
    `• All records will be COPIED into zones/${zoneId}/...\n` +
    `• Original root data is NOT deleted (safe to undo)\n` +
    `• Existing records in the zone with the same ID will be overwritten\n\n` +
    `This may take a minute. Continue?`
  );
  if(!confirmed) return;

  _migrationState.running = true;
  _migrationState.zoneId = zoneId;
  _migrationState.zoneName = zone.name;
  _migrationState.done = {};
  _migrationState.errors = {};

  document.getElementById('migStartBtn').disabled = true;
  document.getElementById('migZoneSelect').disabled = true;
  document.getElementById('migProgress').style.display = '';
  _migLog(`▶ Starting migration to zone "${zone.name}" (${zoneId})`, 'info');

  let totalDone = 0;
  const totalAll = Object.values(_migrationState.totals).reduce((s,v)=>s+v, 0);

  for(const c of MIGRABLE_COLLECTIONS) {
    const count = _migrationState.totals[c.key] || 0;
    if(count === 0) {
      _migLog(`⏭ ${c.label}: skipped (empty)`, 'info');
      continue;
    }
    _migLog(`📋 Migrating ${c.label} (${count} records)...`, 'info');
    _migUpdateBar((totalDone/Math.max(totalAll,1))*100, `Migrating ${c.label}...`);

    try {
      const snap = await window.__SF.getDocs(rootCol(c.key));
      let colDone = 0;
      let colErrors = 0;

      // Batch writes — Firestore batch limit is 500 ops
      const BATCH_SIZE = 400;
      let batch = window.__SF.writeBatch ? window.__SF.writeBatch(db()) : null;
      let batchCount = 0;

      for(const docSnap of snap.docs) {
        const data = docSnap.data();
        const destRef = zoneDocRef(zoneId, c.key, docSnap.id);
        try {
          if(batch) {
            batch.set(destRef, data);
            batchCount++;
            if(batchCount >= BATCH_SIZE) {
              await batch.commit();
              batch = window.__SF.writeBatch(db());
              batchCount = 0;
            }
          } else {
            await window.__SF.setDoc(destRef, data);
          }
          colDone++;
        } catch(e) {
          colErrors++;
          _migLog(`  ⚠ ${c.key}/${docSnap.id}: ${e.message}`, 'warn');
        }
      }

      // Commit remaining batch
      if(batch && batchCount > 0) {
        await batch.commit();
      }

      totalDone += colDone;
      _migrationState.done[c.key] = colDone;
      _migrationState.errors[c.key] = colErrors;
      _migLog(`✅ ${c.label}: ${colDone} copied${colErrors>0?`, ${colErrors} errors`:''}`, colErrors>0?'warn':'success');
    } catch(e) {
      _migLog(`❌ ${c.label} FAILED: ${e.message}`, 'error');
      _migrationState.errors[c.key] = -1;
    }
    _migUpdateBar((totalDone/Math.max(totalAll,1))*100, `Done: ${c.label}`);
  }

  // Done
  _migrationState.running = false;
  _migUpdateBar(100, 'Migration complete ✅');
  _migLog('', 'info');
  _migLog(`════ Migration complete ════`, 'success');
  _migLog(`Zone: ${zone.name} (${zoneId})`, 'success');
  _migLog(`Total copied: ${totalDone} records`, 'success');
  _migLog(`Root data untouched — safe to verify zone app before deleting root data`, 'info');
  _migLog('', 'info');
  _migLog('Next steps:', 'info');
  _migLog('1. Download the zone app from 🗂️ Zones page', 'info');
  _migLog('2. Open the zone app and verify all data is present', 'info');
  _migLog('3. Once confirmed, you can delete root data manually in Firebase Console if needed', 'info');

  document.getElementById('migStartBtn').textContent = '✅ Done';
  document.getElementById('migZoneSelect').disabled = false;
  showToast(`Migration to "${zone.name}" complete — ${totalDone} records copied 🎉`, 'success');
}

// ═══════════════ FIRESTORE LIMIT POLYFILL ═══════════════
// The inline index.html script doesn't expose `limit` in __SF.
// Patch it here so loadNotifHistory (defined inline) works correctly.
document.addEventListener('DOMContentLoaded', () => {
  // Wait one tick to ensure __SF is set
  setTimeout(() => {
    if(window.__SF && !window.__SF.limit) {
      // Re-expose limit from Firestore module globals if available
      // Fallback: override loadNotifHistory to avoid using limit
      window.loadNotifHistory = async function() {
        const e = document.getElementById('notifHistoryList');
        if(!e) return;
        e.innerHTML = '<div style="text-align:center;padding:20px;color:var(--tx3);font-size:13px">Loading...</div>';
        try {
          const {getDocs, query, collection, orderBy, db} = window.__SF;
          // Use query without limit — orderBy sentAt desc, then slice
          const q = query(collection(db, 'notification_history'), orderBy('sentAt','desc'));
          const snap = await getDocs(q);
          if(snap.empty) { e.innerHTML='<div style="text-align:center;padding:30px;color:var(--tx3);font-size:13px">📭 No notifications sent yet — send your first one above!</div>'; return; }
          const docs = snap.docs.slice(0,30);
          const esc = s => String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
          let html = '<div style="display:grid;gap:10px">';
          docs.forEach(d => {
            const t = d.data();
            const dt = (t.sentAt?.toDate ? t.sentAt.toDate() : new Date()).toLocaleString(LOC.locale,{dateStyle:'medium',timeStyle:'short'});
            const urgent = t.priority==='urgent';
            const targetLabel = t.target==='all'?'👥 All Users':t.target==='specific'?'🎯 Specific User':t.target==='sales_rep'?'🧑‍💼 Sales Reps':t.target==='delivery_man'?'🚚 Delivery Men':t.target==='admin'?'👑 Admins':t.target;
            html += `<div style="background:var(--s2);border:1px solid var(--bdr);border-radius:12px;padding:14px;display:flex;gap:12px;align-items:flex-start">
              <div style="font-size:22px;flex-shrink:0">${urgent?'🚨':'📢'}</div>
              <div style="flex:1;min-width:0">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
                  <span style="font-size:13px;font-weight:700;color:var(--tx)">${esc(t.title)}</span>
                  ${urgent?'<span style="background:#ef444420;color:#ef4444;font-size:10px;font-weight:700;padding:2px 7px;border-radius:20px;border:1px solid #ef444440">URGENT</span>':''}
                </div>
                <div style="font-size:12px;color:var(--tx2);margin-bottom:8px;line-height:1.5">${esc(t.message)}</div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;font-size:10px;color:var(--tx3)">
                  <span>${targetLabel}</span>
                  ${t.tokenCount?`<span>📱 ${t.tokenCount} device(s)</span>`:''}
                  ${t.zone?`<span>📍 ${esc(t.zone)}</span>`:''}
                  <span>👤 ${esc(t.sentByName||'Admin')}</span>
                  <span>🕐 ${dt}</span>
                  ${t.status==='partial'?'<span style="color:var(--ylw)">⚠️ partial</span>':''}
                </div>
              </div>
            </div>`;
          });
          html += '</div>';
          e.innerHTML = html;
        } catch(err) {
          console.error('loadNotifHistory:', err);
          e.innerHTML = '<div style="text-align:center;padding:30px;color:var(--tx3);font-size:13px">📭 No notifications sent yet — send your first one above!</div>';
        }
      };
    }
  }, 0);
});
function openUserProfile() {
  if(!CU) return;
  document.getElementById('upName').value = CU.name || '';
  document.getElementById('upPhone').value = CU.phone || '';
  document.getElementById('upEmail').value = CU.email || '';
  document.getElementById('upNameDisplay').textContent = CU.name || '—';
  document.getElementById('upRoleDisplay').textContent = CU.role ? StaffRoles.label(CU.role, { owner: isOwner(), withShort: true }) : '—';
  const ava = document.getElementById('upAva');
  if(ava){
    if(CU.photoURL){ ava.innerHTML=`<img src="${CU.photoURL}" style="width:100%;height:100%;object-fit:cover">`; }
    else { ava.textContent=(CU.name||'U')[0].toUpperCase(); }
  }
  const coverImg=document.getElementById('upCoverImg');
  const coverEmpty=document.getElementById('upCoverEmpty');
  if(CU.coverPhoto && coverImg){
    coverImg.src=CU.coverPhoto; coverImg.style.display='';
    if(coverEmpty) coverEmpty.style.display='none';
  } else if(coverImg){
    coverImg.style.display='none';
    if(coverEmpty) coverEmpty.style.display='';
  }
  openM('mUserProfile');
  _fillLanguagePicker();
}

// Language: English and the languages the company has turned on (ERP →
// Settings → Languages, after a native speaker checked them). Admins also
// see the others, marked, so they can review them. Kept on this phone.
async function _fillLanguagePicker() {
  const sel = document.getElementById('upLang'); if (!sel || !window.I18N) return;
  const co = await _invoiceCompany().catch(() => ({}));
  const list = I18N.choices(co.languages || [], isAdmin());
  sel.innerHTML = list.map(l => `<option value="${l.code}"${l.code === I18N.lang ? ' selected' : ''}>${l.native}${l.code !== 'en' && l.native !== l.name ? ' — ' + l.name : ''}${l.checked ? '' : ' (not checked yet)'}</option>`).join('');
  const note = document.getElementById('upLangNote');
  if (note) note.textContent = list.some(l => !l.checked) ? 'Languages marked “not checked yet” are shown to admins only, until a native speaker has checked them (ERP → Settings).' : '';
}

async function saveUserProfile() {
  const name=(document.getElementById('upName')?.value||'').trim();
  const phone=(document.getElementById('upPhone')?.value||'').trim();
  if(!name){showToast('Name is required','error');return;}
  const btn=document.getElementById('upSaveBtn');
  if(btn){btn.disabled=true;btn.textContent='Saving…';}
  try {
    await window.__SF.updateDoc(rootDocRef('users',CU.uid),{name,phone});
    CU.name=name; CU.phone=phone;
    document.getElementById('sbName').textContent=name;
    const sbAva=document.getElementById('sbAva');
    if(sbAva && !CU.photoURL) sbAva.textContent=name[0].toUpperCase();
    closeM('mUserProfile');
    showToast('Profile updated ✅','success');
  } catch(e){ showToast('Error saving profile: '+e.message,'error'); }
  finally { if(btn){btn.disabled=false;btn.textContent='💾 Save Profile';} }
}

async function onUserPhotoFile(type, input) {
  const file=input.files&&input.files[0]; if(!file)return;
  await _uploadUserPhoto(type, file);
  input.value='';
}

// data: URL → Blob without fetch (the page's CSP has no data: in connect-src)
function _dataUrlToBlob(dataUrl){
  const [head,b64]=dataUrl.split(',');
  const bin=atob(b64),bytes=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
  return new Blob([bytes],{type:(head.match(/data:([^;]+)/)||[])[1]||'image/jpeg'});
}

// Capacitor: pick from gallery or camera for profile/cover photo
async function pickUserPhoto(type, source) {
  const isCapacitor=!!(window.Capacitor?.isNativePlatform?.());
  if(isCapacitor){
    try{
      // Option values are plain strings: the enums are not on Capacitor.Plugins.
      const {Camera}=window.Capacitor.Plugins;
      const photo=await Camera.getPhoto({resultType:'dataUrl',source:source==='camera'?'CAMERA':'PHOTOS',quality:85,width:1024,correctOrientation:true});
      if(photo&&photo.dataUrl) await _uploadUserPhoto(type, _dataUrlToBlob(photo.dataUrl));
    }catch(e){
      if(e&&e.message&&e.message.toLowerCase().includes('cancel'))return;
      showToast('Could not open '+(source==='camera'?'camera':'gallery')+': '+e.message,'error');
    }
  } else {
    // PWA fallback — trigger file input
    const inputId=type==='avatar'?'upPhotoFile':'upCoverFile';
    const el=document.getElementById(inputId);
    if(el)el.click();
  }
}

async function _uploadUserPhoto(type, fileOrBlob) {
  const progressId=type==='avatar'?'upAvatarProgress':'upCoverProgress';
  const prog=document.getElementById(progressId);
  if(prog)prog.style.display='';
  try {
    const {storageRef,uploadBytes,getDownloadURL,storage}=window.__SF;
    const path=`users/${CU.uid}/${type}_${Date.now()}`;
    const ref=storageRef(storage, path);
    await uploadBytes(ref, fileOrBlob);
    const url=await getDownloadURL(ref);
    const field=type==='avatar'?'photoURL':'coverPhoto';
    await window.__SF.updateDoc(rootDocRef('users',CU.uid),{[field]:url});
    CU[field]=url;
    if(type==='avatar'){
      const ava=document.getElementById('upAva');
      if(ava) ava.innerHTML=`<img src="${url}" style="width:100%;height:100%;object-fit:cover;border-radius:inherit">`;
      const sbAva=document.getElementById('sbAva');
      if(sbAva) sbAva.innerHTML=`<img src="${url}" style="width:100%;height:100%;object-fit:cover;border-radius:inherit">`;
    } else {
      const img=document.getElementById('upCoverImg');
      if(img){img.src=url; img.style.display='';}
      const emp=document.getElementById('upCoverEmpty');
      if(emp) emp.style.display='none';
    }
    showToast(type==='avatar'?'Profile photo updated ✅':'Cover photo updated ✅','success');
  } catch(e){ showToast('Upload failed: '+e.message,'error'); }
  finally { if(prog)prog.style.display='none'; }
}

// ═══════════════ NP VISIT — CAMERA CAPTURE ═══════════════
function captureNPPhoto() {
  // Trigger the hidden file input (which also supports camera on mobile)
  const inp=document.getElementById('npPhotoFile');
  if(inp) inp.click();
}

// ═══════════════ ACCOUNT RECOVERY FIX (orphan auth account) ═══════════════
window._doRecoveryFix = async function(orphanUid, orphanEmail) {
  const name=(document.getElementById('_rName')?.value||'').trim();
  const role=document.getElementById('_rRole')?.value||'sales_rep';
  const phone=(document.getElementById('_rPhone')?.value||'').trim();
  const adminEmail=(document.getElementById('_rAdminEmail')?.value||'').trim();
  const adminPwd=document.getElementById('_rAdminPwd')?.value||'';
  if(!name||!role){showToast('Name and role are required','error');return;}
  if(!adminEmail||!adminPwd){showToast('Admin email and password are required','error');return;}
  const btn=document.getElementById('_rFixBtn');
  if(btn){btn.disabled=true;btn.textContent='⏳ Fixing…';}
  try {
    // Re-auth as admin to verify credentials
    const cred=await window.__SF.signInWithEmailAndPassword(window.__SF.auth,adminEmail,adminPwd);
    if(!cred||!cred.user){throw new Error('Admin sign-in failed');}
    // Verify the signed-in account is actually an admin
    const adminDoc=await window.__SF.getDoc(rootDocRef('users',cred.user.uid));
    if(!adminDoc.exists()||!['admin','sub_admin'].includes(adminDoc.data().role)){
      throw new Error('Signed-in account is not an admin');
    }
    // Write the missing user profile
    await window.__SF.setDoc(rootDocRef('users',orphanUid),{
      uid:orphanUid, name, email:orphanEmail, role, phone,
      status:'active', createdAt:new Date().toISOString(),
      zoneId:null, zoneName:null, createdBy:cred.user.uid, createdByNote:'recovery'
    });
    document.getElementById('_recoveryCard')?.remove();
    showToast(`Profile created for ${name}. Please sign in again.`,'success');
    // Sign out so the orphan user must log in fresh
    await window.__SF.signOut(window.__SF.auth);
  } catch(e){
    showToast('Recovery failed: '+e.message,'error');
    if(btn){btn.disabled=false;btn.textContent='✅ Create Profile & Fix Account';}
  }
};

document.addEventListener('DOMContentLoaded',()=>{
  const lpwd=document.getElementById('lpwd');
  if(lpwd)lpwd.addEventListener('keydown',e=>{if(e.key==='Enter')doLogin();});
  // ★ Boot guard: if Firebase resolved before app.js loaded, appReady already fired
  if(window.__firebaseReady && window.__pendingUser && typeof bootApp==='function'){
    window.__currentUser=window.__pendingUser;
    window.__pendingUser=null;
    bootApp();
  }
});
