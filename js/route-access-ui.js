// ═══════════════ 🔐 ROUTE PERMISSION (home tile) ═══════════════
// Sales reps: two tabs, Routes and Outlets, listing the rep's own routes
// and outlets (RouteAccess.requestable; never other reps'). Tick the ones to open for today and send one request (with a
// reason); an admin approves or declines it. What is already open shows ✅.
// Admins and regional managers: the requests waiting, with Open / Decline,
// and what was decided today.
// Logic: js/route-access.js (RouteAccess.view, buildRequests). Saved in
// routeRequests; notifications: functions/index.js routeRequest*.
let _rp={tab:'routes',q:'',routes:new Set(),outlets:new Set()};

function openRoutePermission(outletId){
  if(typeof closeOrderCatalog==='function'&&document.getElementById('orderCatalog')?.style.display==='flex')closeOrderCatalog();
  _rp={tab:outletId?'outlets':'routes',q:'',routes:new Set(),outlets:new Set(outletId?[outletId]:[])};
  goPage('routeAccess');
}

async function loadRoutePermission(){
  const box=document.getElementById('rpBody');
  if(!box)return;
  await loadCachedData();
  if(isAdmin()){
    box.innerHTML='<div style="padding:20px;color:var(--tx3)">Loading…</div>';
    await _rpAdmin(box);
    return;
  }
  if(!CU||CU.role!=='sales_rep'){box.innerHTML='<div style="padding:20px;color:var(--tx3)">Only sales reps ask for routes.</div>';return;}
  await _ocLoadAccess();
  _rpRender();
}

// ── Sales rep ─────────────────────────────────────────────
const _rpLive=o=>o&&o.status!=='inactive'&&!o.deleted;
function _rpPending(){
  const r=new Set(),o=new Set();
  _ocMyRequests.filter(q=>q.status==='pending').forEach(q=>{if(q.routeId)r.add(q.routeId);(q.outletIds||[]).forEach(id=>o.add(id));});
  return {r,o};
}
function _rpRouteOpen(r){
  const outs=allOutlets.filter(o=>_rpLive(o)&&o.routeId===r.id);
  return !!_ocAccess.routes.find(c=>c.route.id===r.id)&&outs.every(o=>_ocAccess.ids.has(o.id));
}
function _rpChip(txt,cls){return`<span class="bdg ${cls}" style="font-size:10px">${txt}</span>`;}

function _rpRender(){
  const box=document.getElementById('rpBody');
  if(!box||!_ocAccess)return;
  const v=_ocAccess, pend=_rpPending(), q=_rp.q.trim().toLowerCase();
  // Only the rep's own routes and outlets can be asked for.
  const own=RouteAccess.requestable({routes:allRoutes,outlets:allOutlets,repId:CU.uid});
  [..._rp.routes].forEach(id=>{if(!own.routeIds.has(id))_rp.routes.delete(id);});
  [..._rp.outlets].forEach(id=>{if(!own.outletIds.has(id))_rp.outlets.delete(id);});
  // Already open or already asked for: not ticked
  [..._rp.routes].forEach(id=>{const r=allRoutes.find(x=>x.id===id);if(!r||_rpRouteOpen(r)||pend.r.has(id))_rp.routes.delete(id);});
  [..._rp.outlets].forEach(id=>{const o=allOutlets.find(x=>x.id===id);if(!o||v.ids.has(id)||pend.o.has(id)||pend.r.has(o.routeId))_rp.outlets.delete(id);});
  const today=todayStr(), day=RoutePlan.DAY_NAMES[RoutePlan.weekday(today)-1];
  const modeTxt={mine:'your own routes and outlets',all:'every route',today:`today's routes (${day})`}[v.mode];
  const hit=(...xs)=>!q||xs.some(x=>String(x||'').toLowerCase().includes(q));
  let list='';
  if(_rp.tab==='routes'){
    const rows=allRoutes.filter(r=>own.routeIds.has(r.id)&&hit(r.name,r.description)).slice().sort((a,b)=>_rpRouteOpen(a)-_rpRouteOpen(b)||String(a.name||'').localeCompare(String(b.name||'')));
    list=rows.map(r=>{
      const n=allOutlets.filter(o=>_rpLive(o)&&o.routeId===r.id).length;
      const open=_rpRouteOpen(r), asked=pend.r.has(r.id), on=_rp.routes.has(r.id);
      const card=v.routes.find(c=>c.route.id===r.id);
      const chips=[open?_rpChip('✅ Open','bdg-grn'):'',card&&card.planned?_rpChip('📅 Today','bdg-grn'):'',card&&card.opened?_rpChip('🔓 Opened today','bdg-blu'):'',asked?_rpChip('⏳ Requested','bdg-ylw'):''].join(' ');
      const can=!open&&!asked;
      return`<label class="rp-row${on?' on':''}${can?'':' off'}">
        <input type="checkbox" ${on?'checked':''} ${can?'':'disabled'} onchange="_rpToggle('routes','${escH(r.id)}',this.checked)">
        <div style="flex:1;min-width:0"><div class="rp-name">🗺️ ${escH(r.name||'')}</div>
          <div class="rp-sub">${n} outlet${n===1?'':'s'}${(allUsers.find(u=>u.uid===r.repId)||{}).name?' · '+escH(allUsers.find(u=>u.uid===r.repId).name):''} ${chips}</div></div></label>`;
    }).join('')||`<div class="rp-empty">${q?'No route found.':'You have no routes of your own. Ask an admin to give you a route.'}</div>`;
  }else{
    const rName=id=>(allRoutes.find(r=>r.id===id)||{}).name||'No route';
    const rows=allOutlets.filter(o=>own.outletIds.has(o.id)&&hit(o.name,o.area,o.phone,rName(o.routeId)))
      .sort((a,b)=>v.ids.has(a.id)-v.ids.has(b.id)||rName(a.routeId).localeCompare(rName(b.routeId))||String(a.name||'').localeCompare(String(b.name||'')));
    list=rows.slice(0,300).map(o=>{
      const open=v.ids.has(o.id), asked=pend.o.has(o.id)||pend.r.has(o.routeId), on=_rp.outlets.has(o.id)||_rp.routes.has(o.routeId);
      const can=!open&&!asked&&!_rp.routes.has(o.routeId);
      const chips=[open?_rpChip('✅ Open','bdg-grn'):'',asked?_rpChip('⏳ Requested','bdg-ylw'):''].join(' ');
      return`<label class="rp-row${on?' on':''}${can?'':' off'}">
        <input type="checkbox" ${on?'checked':''} ${can?'':'disabled'} onchange="_rpToggle('outlets','${escH(o.id)}',this.checked)">
        <div style="flex:1;min-width:0"><div class="rp-name">🏪 ${escH(o.name||'')}</div>
          <div class="rp-sub">🗺️ ${escH(rName(o.routeId))}${o.area?' · '+escH(o.area):''} ${chips}</div></div></label>`;
    }).join('')+(rows.length>300?`<div class="rp-empty">Showing 300 of ${rows.length}: search to find more.</div>`:'')||'<div class="rp-empty">No outlet found.</div>';
  }
  const nR=_rp.routes.size, nO=[..._rp.outlets].filter(id=>!_rp.routes.has((allOutlets.find(o=>o.id===id)||{}).routeId)).length;
  const mine=_ocMyRequests.map(r=>`<div class="rp-req">${r.status==='approved'?'✅':r.status==='rejected'?'❌':'⏳'} ${escH(RouteAccess.requestLabel(r))}
    <span style="color:var(--tx3)">· ${r.status==='approved'?'opened':r.status==='rejected'?'declined'+(r.note?': '+escH(r.note):''):'waiting for approval'}</span></div>`).join('');
  box.innerHTML=`${_rpCss()}
    <div class="card" style="padding:10px 12px;font-size:12px;color:var(--tx2);margin-bottom:10px">You can take orders on <strong>${escH(modeTxt)}</strong>${v.recent.length?`, and at ${v.recent.length} outlet${v.recent.length===1?'':'s'} you visited lately`:''}. Below are <strong>your own</strong> routes and outlets: tick the ones not open yet and ask an admin to open them <strong>for today</strong>.</div>
    <div class="rtabs" style="margin-bottom:10px">
      <div class="rtab${_rp.tab==='routes'?' active':''}" onclick="_rp.tab='routes';_rpRender()">🗺️ Routes${nR?` (${nR})`:''}</div>
      <div class="rtab${_rp.tab==='outlets'?' active':''}" onclick="_rp.tab='outlets';_rpRender()">🏪 Outlets${nO?` (${nO})`:''}</div>
    </div>
    <input class="finp" id="rpQ" placeholder="🔍 Search ${_rp.tab==='routes'?'routes':'outlets or routes'}…" value="${escH(_rp.q)}" style="margin-bottom:10px"
      oninput="_rp.q=this.value;_rpRender();setTimeout(()=>{const i=document.getElementById('rpQ');if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length);}},0)">
    <div>${list}</div>
    ${mine?`<div class="card" style="padding:10px 12px;margin-top:12px"><div style="font-weight:700;font-size:13px;margin-bottom:4px">Your requests today</div>${mine}</div>`:''}
    <div style="height:150px"></div>
    <div class="rp-foot">
      <div style="font-size:12px;color:var(--tx2);margin-bottom:6px">${nR||nO?`Selected: ${[nR?`${nR} route${nR===1?'':'s'}`:'',nO?`${nO} outlet${nO===1?'':'s'}`:''].filter(Boolean).join(' + ')}`:'Tick routes or outlets to open for today'}</div>
      <div style="display:flex;gap:8px"><input class="finp" id="rpReason" maxlength="200" placeholder="Why? e.g. covering for Bob" value="${escH(_rp.reason||'')}" oninput="_rp.reason=this.value" style="flex:1">
      <button class="btn btn-primary" id="rpSend" ${nR||nO?'':'disabled'} onclick="sendRoutePermission()">Send</button></div>
    </div>`;
}
function _rpToggle(kind,id,on){
  if(on)_rp[kind].add(id);else _rp[kind].delete(id);
  _rpRender();
}
function _rpCss(){
  return`<style>.rp-row{display:flex;gap:10px;align-items:center;background:var(--s1);border:1px solid var(--bdr);border-radius:12px;padding:10px 12px;margin-bottom:8px;cursor:pointer}
.rp-row.on{border-color:var(--acc)}.rp-row.off{opacity:.6;cursor:default}.rp-row input{width:20px;height:20px;flex-shrink:0}
.rp-name{font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.rp-sub{font-size:11px;color:var(--tx3);margin-top:3px}
.rp-empty{padding:20px;text-align:center;color:var(--tx3);font-size:13px}.rp-req{font-size:12px;padding:6px 0;border-top:1px solid var(--bdr)}
.rp-foot{position:fixed;left:0;right:0;bottom:0;z-index:50;background:var(--s1);border-top:1px solid var(--bdr);padding:10px 14px calc(10px + env(safe-area-inset-bottom))}</style>`;
}
async function sendRoutePermission(){
  const reason=(document.getElementById('rpReason')?.value||'').trim();
  const reqs=RouteAccess.buildRequests({routeIds:[..._rp.routes],outletIds:[..._rp.outlets],routes:allRoutes,outlets:allOutlets,
    base:{repId:CU.uid,repName:CU.name||'',zoneId:CU.zoneId||null,date:todayStr(),reason}});
  if(!reqs.length){showToast('Tick routes or outlets to open','warn');return;}
  for(const q of reqs){const err=RouteAccess.requestError({...q,routeId:q.routeId||null});if(err){showToast(err,'error');return;}}
  const btn=document.getElementById('rpSend');if(btn){btn.disabled=true;btn.textContent='Sending…';}
  try{
    const SF=window.__SF, at=new Date().toISOString();
    for(const q of reqs)await SF.addDoc(SF.collection(SF.db,'routeRequests'),{...q,status:'pending',at});
    showToast(`Request sent (${reqs.length}). You get a notification when an admin answers.`,'success');
    _rp={tab:_rp.tab,q:'',routes:new Set(),outlets:new Set()};
    await _ocLoadAccess();_rpRender();
  }catch(e){showToast('Could not send: '+e.message,'error');if(btn){btn.disabled=false;btn.textContent='Send';}}
}

// ── Admins and regional managers ─────────────────────────────
async function _loadRouteRequests(){
  const SF=window.__SF, today=todayStr();
  const [p,t]=await Promise.all([
    SF.getDocs(SF.query(SF.collection(SF.db,'routeRequests'),SF.where('status','==','pending'))),
    SF.getDocs(SF.query(SF.collection(SF.db,'routeRequests'),SF.where('date','==',today))),
  ]);
  const mine=r=>isOwner()||!CU.zoneId||r.zoneId===CU.zoneId;
  const rows=d=>d.docs.map(x=>({id:x.id,...x.data()})).filter(mine);
  return {pending:rows(p).filter(r=>r.date>=today).sort((a,b)=>String(a.at||'').localeCompare(String(b.at||''))),
    decided:rows(t).filter(r=>r.status!=='pending').sort((a,b)=>String(b.decidedAt||'').localeCompare(String(a.decidedAt||'')))};
}
function _rpReqRow(r,actions){
  const names=r.outletNames&&r.outletNames.length>1?' · '+r.outletNames.map(escH).join(', '):'';
  return`<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid var(--bdr);flex-wrap:wrap">
    <div style="flex:1;min-width:180px"><div style="font-size:13px;font-weight:600">${escH(r.repName||'A rep')} · ${escH(RouteAccess.requestLabel(r))}</div>
      <div style="font-size:11px;color:var(--tx3)">${escH(r.date)}${names}${r.reason?` · “${escH(r.reason)}”`:''}${actions?'':` · ${r.status==='approved'?'✅ opened':'❌ declined'} by ${escH(r.decidedByName||'')}`}</div></div>
    ${actions?`<button class="btn btn-grn btn-xs" onclick="decideRouteRequest('${escH(r.id)}',true)">✓ Open for today</button>
      <button class="btn btn-red btn-xs" onclick="decideRouteRequest('${escH(r.id)}',false)">✕ Decline</button>`:''}</div>`;
}
async function _rpAdmin(box){
  let d;
  try{d=await _loadRouteRequests();}catch(e){box.innerHTML=`<div style="padding:20px;color:var(--red)">${escH(e.message)}</div>`;return;}
  box.innerHTML=`<div class="card" style="padding:12px;margin-bottom:12px">
      <div style="font-weight:700;margin-bottom:4px">🙋 Waiting for you (${d.pending.length})</div>
      ${d.pending.map(r=>_rpReqRow(r,true)).join('')||'<div style="font-size:12px;color:var(--tx3);padding:6px 0">No requests waiting.</div>'}</div>
    <div class="card" style="padding:12px;margin-bottom:12px">
      <div style="font-weight:700;margin-bottom:4px">Decided today</div>
      ${d.decided.map(r=>_rpReqRow(r,false)).join('')||'<div style="font-size:12px;color:var(--tx3);padding:6px 0">Nothing yet.</div>'}</div>
    ${CU&&CU.isOwner?'<div style="font-size:12px;color:var(--tx3)">Which routes reps see by default: Rep Monitoring → Check-ins → "Routes a sales rep sees on New Order".</div>':''}`;
}
// Routes page: the requests waiting, for admins (same list).
async function renderRouteRequests(boxId){
  const box=document.getElementById(boxId||'routeRequests');
  if(!box)return;
  if(!isAdmin()){box.innerHTML='';return;}
  let d;
  try{d=await _loadRouteRequests();}catch(e){box.innerHTML='';console.warn('[route requests]',e.message);return;}
  box.innerHTML=d.pending.length?`<div class="card" style="padding:12px;margin-bottom:12px;border-color:var(--ylw)">
    <div style="font-weight:700;margin-bottom:6px">🙋 Route requests (${d.pending.length})</div>${d.pending.map(r=>_rpReqRow(r,true)).join('')}</div>`:'';
}
async function decideRouteRequest(id,ok){
  if(!isAdmin())return;
  let note='';
  if(!ok){const n=prompt('Why? (optional, the rep sees it)');if(n===null)return;note=n.trim();}
  try{
    const SF=window.__SF;
    await SF.updateDoc(SF.doc(SF.db,'routeRequests',id),{status:ok?'approved':'rejected',decidedBy:CU.uid,decidedByName:CU.name||'',decidedAt:new Date().toISOString(),...(note?{note:note.slice(0,200)}:{})});
    showToast(ok?'Opened for today':'Declined','success');
    if(document.getElementById('pageRouteAccess')?.classList.contains('active'))loadRoutePermission();
    renderRouteRequests();
  }catch(e){showToast('Could not save: '+e.message,'error');}
}
