// ═══════════════ ROUTES — ACCORDION TREE ═══════════════
const _routeOpen={rep:null, route:null};

async function loadRoutes() {
  await loadCachedData();
  _renderRoutePlan().catch(e=>console.warn('[route plan]',e.message));
  // Reps asking to open another route for today (js/orders.js)
  if(typeof renderRouteRequests==='function')renderRouteRequests().catch(e=>console.warn('[route requests]',e.message));
  const srch=(document.getElementById('routeSrch')?.value||'').toLowerCase();
  const tree=document.getElementById('routeTree');
  if(!tree)return;

  let visibleRoutes=allRoutes.filter(r=>{
    if(!isAdmin()){
      return r.repId===CU.uid||allOutlets.some(o=>o.routeId===r.id&&(o.createdBy===CU.uid||o.assignedRepId===CU.uid));
    }
    return true;
  }).filter(r=>!srch||r.name.toLowerCase().includes(srch)||(r.description||'').toLowerCase().includes(srch));

  const routeOutletMap={};
  allOutlets.forEach(o=>{if(o.routeId){if(!routeOutletMap[o.routeId])routeOutletMap[o.routeId]=[];routeOutletMap[o.routeId].push(o);}});

  function routeOutletList(routeId){
    const outs=routeOutletMap[routeId]||[];
    if(!outs.length)return'<div style="font-size:12px;color:var(--tx3);padding:4px">No outlets on this route</div>';
    return outs.map(o=>`<div class="oc-mini" onclick="viewOutlet('${o.id}')">
      <div class="oc-mini-ava" style="background:${o.color||'var(--acc)'}">${o.name[0]}</div>
      <div class="oc-mini-info">
        <div class="oc-mini-name">${o.name}</div>
        <div class="oc-mini-sub">${o.type}${o.area?' · '+o.area:''}</div>
      </div>
      <div class="oc-mini-btns" onclick="event.stopPropagation()">
        ${OutletVisits.orderOk(o.id)?`<button class="btn btn-primary btn-xs" onclick="openNewOrder('${o.id}')">📦</button>`:OutletVisits.buttonHtml(o.id)}
        ${o.phone?`<button class="btn btn-grn btn-xs" onclick="openWhatsApp('${o.id}')">💬</button>`:''}
      </div>
    </div>`).join('');
  }

  if(!isAdmin()){
    if(!visibleRoutes.length){
      tree.innerHTML=`<div style="text-align:center;padding:40px;color:var(--tx3)"><div style="font-size:40px;margin-bottom:12px">🗺️</div><div style="font-size:14px;font-weight:600;margin-bottom:16px">No routes yet</div>${!isDeliveryMan()?'<button class="btn btn-primary btn-sm" onclick="openNewRoute()">+ Add Route</button>':''}</div>`;return;
    }
    tree.innerHTML=visibleRoutes.map(r=>{
      const outs=routeOutletMap[r.id]||[];
      const isOpen=_routeOpen.route===r.id;
      const canEdit=!isDeliveryMan()&&(r.repId===CU.uid||!r.repId);
      return`<div class="tree-l2" id="rtl2-${r.id}">
        <div class="tree-hdr2 ${isOpen?'open':''}" onclick="toggleRouteNode('${r.id}')">
          <span class="tree-chevron">▶</span><span style="font-size:16px">🗺️</span>
          <div style="flex:1">
            <div style="font-size:13px;font-weight:700">${r.name}</div>
            ${r.description?`<div style="font-size:10px;color:var(--tx3)">${r.description}</div>`:''}
            <div style="font-size:10px;color:var(--tx3)">${outs.length} outlet${outs.length!==1?'s':''}</div>
          </div>
          ${canEdit?`<div onclick="event.stopPropagation();editRoute('${r.id}')" style="cursor:pointer;color:var(--tx3);padding:4px 8px;font-size:13px" title="Edit route">✏️</div>`:''}
        </div>
        <div class="tree-body2 ${isOpen?'open':''}" id="rtbody2-${r.id}">${routeOutletList(r.id)}</div>
      </div>`;
    }).join('')+
    (!isDeliveryMan()?`<div style="text-align:center;margin-top:12px"><button class="btn btn-primary btn-sm" onclick="openNewRoute()">+ Add Route</button></div>`:'');
    return;
  }

  const reps=allUsers.filter(u=>u.role==='sales_rep');
  const routesByRep={};
  visibleRoutes.forEach(r=>{const key=r.repId||'__unassigned__';if(!routesByRep[key])routesByRep[key]=[];routesByRep[key].push(r);});

  let html=reps.filter(rep=>routesByRep[rep.uid]?.length||(srch?rep.name.toLowerCase().includes(srch):true)).map(rep=>{
    const routes=routesByRep[rep.uid]||[];
    const isRepOpen=_routeOpen.rep===rep.uid;
    const totalOutlets=routes.reduce((s,r)=>(routeOutletMap[r.id]||[]).length+s,0);
    return`<div class="tree-node" id="rtrep-${rep.uid}">
      <div class="tree-hdr ${isRepOpen?'open':''}" onclick="toggleRouteRep('${rep.uid}')">
        <span class="tree-chevron">▶</span>
        <div class="ava ava-sm" style="background:var(--blu);flex-shrink:0">${rep.name[0]}</div>
        <div style="flex:1"><div style="font-size:13px;font-weight:700">${rep.name}</div>
        <div style="font-size:10px;color:var(--tx3)">${routes.length} route${routes.length!==1?'s':''} · ${totalOutlets} outlet${totalOutlets!==1?'s':''}</div></div>
        <span style="font-size:11px;color:var(--tx3)">${rep.phone||''}</span>
      </div>
      <div class="tree-body ${isRepOpen?'open':''}" id="rtrepbody-${rep.uid}">
        ${routes.length?routes.map(r=>{
          const outs=routeOutletMap[r.id]||[];
          const isOpen=_routeOpen.route===r.id;
          return`<div class="tree-l2" id="rtl2-${r.id}">
            <div class="tree-hdr2 ${isOpen?'open':''}" onclick="toggleRouteNode('${r.id}')">
              <span class="tree-chevron">▶</span><span style="font-size:15px">🗺️</span>
              <div style="flex:1"><div style="font-size:12px;font-weight:700">${r.name}</div>
              ${r.description?`<div style="font-size:10px;color:var(--tx3)">${r.description}</div>`:''}
              <div style="font-size:10px;color:var(--tx3)">${outs.length} outlet${outs.length!==1?'s':''}</div></div>
              <div onclick="event.stopPropagation();editRoute('${r.id}')" style="cursor:pointer;color:var(--tx3);padding:4px 6px;font-size:11px">✏️</div>
              <div onclick="event.stopPropagation();delRoute('${r.id}')" style="cursor:pointer;color:var(--red);padding:4px 6px;font-size:11px">🗑</div>
            </div>
            <div class="tree-body2 ${isOpen?'open':''}" id="rtbody2-${r.id}">${routeOutletList(r.id)}</div>
          </div>`;
        }).join(''):'<div style="font-size:12px;color:var(--tx3);padding:6px">No routes assigned</div>'}
      </div>
    </div>`;
  }).join('');

  if(routesByRep['__unassigned__']?.length){
    const unasRoutes=routesByRep['__unassigned__'];
    const isOpen=_routeOpen.rep==='__unassigned__';
    html+=`<div class="tree-node" id="rtrep-__unassigned__">
      <div class="tree-hdr ${isOpen?'open':''}" onclick="toggleRouteRep('__unassigned__')">
        <span class="tree-chevron">▶</span><span style="font-size:18px">⚠️</span>
        <div style="flex:1;font-size:13px;font-weight:700">Unassigned Routes (${unasRoutes.length})</div>
      </div>
      <div class="tree-body ${isOpen?'open':''}" id="rtrepbody-__unassigned__">
        ${unasRoutes.map(r=>{
          const outs=routeOutletMap[r.id]||[];
          const isRouteOpen=_routeOpen.route===r.id;
          return`<div class="tree-l2" id="rtl2-${r.id}">
            <div class="tree-hdr2 ${isRouteOpen?'open':''}" onclick="toggleRouteNode('${r.id}')">
              <span class="tree-chevron">▶</span><span style="font-size:15px">🗺️</span>
              <div style="flex:1"><div style="font-size:12px;font-weight:700">${r.name}</div>
              <div style="font-size:10px;color:var(--tx3)">${outs.length} outlet${outs.length!==1?'s':''}</div></div>
              <div onclick="event.stopPropagation();editRoute('${r.id}')" style="cursor:pointer;color:var(--tx3);padding:4px 6px;font-size:11px">✏️</div>
            </div>
            <div class="tree-body2 ${isRouteOpen?'open':''}" id="rtbody2-${r.id}">${routeOutletList(r.id)}</div>
          </div>`;
        }).join('')}
      </div>
    </div>`;
  }

  if(!isDeliveryMan()) html+=`<div style="text-align:center;margin-top:10px"><button class="btn btn-primary btn-sm" onclick="openNewRoute()">+ Add Route</button></div>`;
  tree.innerHTML=html||'<div style="text-align:center;padding:30px;color:var(--tx3)">No routes found</div>';
}

function toggleRouteRep(repUid){
  const wasOpen=_routeOpen.rep===repUid;
  document.querySelectorAll('[id^="rtrep-"]').forEach(n=>{n.querySelector('.tree-hdr')?.classList.remove('open');n.querySelector('.tree-body')?.classList.remove('open');});
  _routeOpen.route=null;
  if(!wasOpen){
    _routeOpen.rep=repUid;
    const hdr=document.querySelector(`#rtrep-${CSS.escape(repUid)} .tree-hdr`);
    const body=document.getElementById(`rtrepbody-${repUid}`);
    if(hdr)hdr.classList.add('open');if(body)body.classList.add('open');
  } else { _routeOpen.rep=null; }
}

function toggleRouteNode(routeId){
  const wasOpen=_routeOpen.route===routeId;
  document.querySelectorAll('[id^="rtl2-"]').forEach(n=>{n.querySelector('.tree-hdr2')?.classList.remove('open');n.querySelector('.tree-body2')?.classList.remove('open');});
  if(!wasOpen){
    _routeOpen.route=routeId;
    const hdr=document.querySelector(`#rtl2-${CSS.escape(routeId)} .tree-hdr2`);
    const body=document.getElementById(`rtbody2-${routeId}`);
    if(hdr)hdr.classList.add('open');if(body)body.classList.add('open');
  } else { _routeOpen.route=null; }
}

function viewRouteOutlets(routeId) {
  const r=allRoutes.find(x=>x.id===routeId);if(!r)return;
  const assignedRep=allUsers.find(u=>u.uid===r.repId);
  const assignedDeliv=allUsers.find(u=>u.uid===r.delivManId);
  const outlets=allOutlets.filter(o=>o.routeId===routeId);

  document.getElementById('mRDTitle').textContent=`🗺️ ${r.name}`;
  document.getElementById('mRDSub').textContent=r.description||'';
  const editBtn=document.getElementById('mRDEditBtn');
  const canEditRoute=isAdmin()||(isSalesRep()&&(r.repId===CU.uid||!r.repId));
  if(editBtn&&canEditRoute){editBtn.style.display='';editBtn.setAttribute('onclick',`closeM('mRouteDetail');editRoute('${routeId}')`);}

  document.getElementById('mRDBody').innerHTML=`
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-bottom:16px">
      <div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:12px">
        <div style="font-size:10px;color:var(--tx3);font-weight:600;text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px">Sales Rep</div>
        ${assignedRep?`<div style="display:flex;align-items:center;gap:8px">
          <div class="ava ava-sm" style="background:var(--blu)">${assignedRep.name[0]}</div>
          <div><div style="font-size:13px;font-weight:700">${assignedRep.name}</div><div style="font-size:11px;color:var(--tx3)">${assignedRep.phone||assignedRep.email}</div></div>
        </div>`:`<span style="color:var(--tx3);font-size:12px">Unassigned</span>`}
      </div>
      <div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:12px">
        <div style="font-size:10px;color:var(--tx3);font-weight:600;text-transform:uppercase;letter-spacing:.4px;margin-bottom:5px">Delivery Man</div>
        ${assignedDeliv?`<div style="display:flex;align-items:center;gap:8px">
          <div class="ava ava-sm" style="background:var(--grn)">${assignedDeliv.name[0]}</div>
          <div><div style="font-size:13px;font-weight:700">${assignedDeliv.name}</div><div style="font-size:11px;color:var(--tx3)">${assignedDeliv.phone||assignedDeliv.email}</div></div>
        </div>`:`<span style="color:var(--tx3);font-size:12px">Unassigned</span>`}
      </div>
    </div>
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px">
      <div style="font-family:'Syne',sans-serif;font-size:13px;font-weight:700">🏪 Outlets on this route <span style="color:var(--acc)">(${outlets.length})</span></div>
    </div>
    ${outlets.length?`<div style="display:flex;flex-direction:column;gap:8px">
      ${outlets.map(o=>`<div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:11px 13px;display:flex;align-items:center;justify-content:space-between;gap:10px">
        <div style="display:flex;align-items:center;gap:9px;flex:1;min-width:0">
          <div class="ava ava-sm" style="background:${o.color||'var(--acc)'};flex-shrink:0">${o.name[0]}</div>
          <div style="min-width:0">
            <div style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${o.name}</div>
            <div style="font-size:11px;color:var(--tx3)">${o.type}${o.area?' · '+o.area:''}</div>
          </div>
        </div>
        <div style="display:flex;gap:5px;flex-shrink:0">
          ${OutletVisits.orderOk(o.id)?`<button class="btn btn-primary btn-xs" onclick="closeM('mRouteDetail');openNewOrder('${o.id}')">📦</button>`:OutletVisits.buttonHtml(o.id)}
          ${o.phone?`<button class="btn btn-grn btn-xs" onclick="openWhatsApp('${o.id}')">💬</button>`:''}
          ${o.lat&&o.lng?`<button class="btn btn-blu btn-xs" onclick="openDirections('${o.id}')">🗺️</button>`:''}
        </div>
      </div>`).join('')}
    </div>`:`<div style="text-align:center;padding:30px;color:var(--tx3);font-size:13px">No outlets assigned to this route yet</div>`}
  `;
  openM('mRouteDetail');
}

function openNewRoute() {
  if(isDeliveryMan()){showToast('Access denied','error');return;}
  document.getElementById('mRouteTitle').textContent='🗺️ Add Route';
  document.getElementById('rEditId').value='';
  document.getElementById('rName').value='';
  document.getElementById('rDesc').value='';
  _populateRouteUserDropdown('rRep','sales_rep', isAdmin()?'':(CU.uid));
  _populateRouteUserDropdown('rDelivMan','delivery_man','');
  // Hide rep/delivery dropdowns for sales rep (auto-assigned to themselves)
  const rRepRow=document.getElementById('rRepRow');
  if(rRepRow)rRepRow.style.display=isAdmin()?'':'none';
  _renderRouteDays([]);
  openM('mRoute');
}

// Visit-day checkboxes in the route form (1 = Monday … 7 = Sunday).
function _renderRouteDays(days){
  const el=document.getElementById('rDays');if(!el)return;
  el.innerHTML=RoutePlan.DAY_NAMES.map((n,i)=>`<label style="display:flex;align-items:center;gap:4px;padding:6px 10px;border:1px solid var(--bdr);border-radius:8px;font-size:12px;cursor:pointer">
    <input type="checkbox" value="${i+1}" ${(days||[]).map(Number).includes(i+1)?'checked':''}> ${n}</label>`).join('');
}
const _routeDaysPicked=()=>[...document.querySelectorAll('#rDays input:checked')].map(x=>Number(x.value));

async function editRoute(id) {
  if(isDeliveryMan()){showToast('Access denied','error');return;}
  const r=allRoutes.find(x=>x.id===id);if(!r)return;
  // Sales rep can only edit their own routes
  if(!isAdmin()&&r.repId!==CU.uid){showToast('You can only edit your own routes','error');return;}
  document.getElementById('mRouteTitle').textContent='✏️ Edit Route';
  document.getElementById('rEditId').value=id;
  document.getElementById('rName').value=r.name||'';
  document.getElementById('rDesc').value=r.description||'';
  _populateRouteUserDropdown('rRep','sales_rep',r.repId||'');
  _populateRouteUserDropdown('rDelivMan','delivery_man',r.delivManId||'');
  const rRepRow=document.getElementById('rRepRow');
  if(rRepRow)rRepRow.style.display=isAdmin()?'':'none';
  _renderRouteDays(RoutePlan.routeDays(r));
  openM('mRoute');
}

function _populateRouteUserDropdown(selectId, role, selectedUid) {
  const el=document.getElementById(selectId);if(!el)return;
  const users=allUsers.filter(u=>u.role===role&&u.status!=='disabled');
  el.innerHTML='<option value="">Unassigned</option>'+
    users.map(u=>`<option value="${u.uid}" ${u.uid===selectedUid?'selected':''}>${u.name}</option>`).join('');
}

async function saveRoute() {
  if(isDeliveryMan()){showToast('Access denied','error');return;}
  const name=document.getElementById('rName').value.trim();
  if(!name){showToast('Route name required','error');return;}
  const editId=document.getElementById('rEditId').value;
  // Sales rep: auto-assign to themselves; admin: use dropdown
  const repIdVal=isAdmin()?(document.getElementById('rRep')?.value||null):CU.uid;
  const delivManIdVal=isAdmin()?(document.getElementById('rDelivMan')?.value||null):null;
  const data={
    name,
    description:document.getElementById('rDesc').value.trim(),
    days:_routeDaysPicked(),
    updatedAt:new Date().toISOString(),
  };
  try{
    if(editId){
      // Sales reps can edit descriptive fields only; assignment remains admin-managed.
      if(isAdmin()){
        data.repId=repIdVal;
        data.delivManId=delivManIdVal;
      }
      await sfUpdate('routes',editId,data);
      showToast('Route updated','success');
    } else {
      data.createdBy=CU.uid;data.createdAt=new Date().toISOString();
      // The rep who makes a route is its rep (so they can edit it later).
      data.repId=repIdVal||null;data.delivManId=delivManIdVal||null;
      await sfAdd('routes',data);
      showToast(`Route "${name}" created 🗺️`,'success');
    }
    closeM('mRoute');
    await loadCachedData();
    loadRoutes();
  }catch(e){showToast('Error saving route: '+e.message,'error');}
}

async function delRoute(id) {
  if(!isAdmin())return;
  const r=allRoutes.find(x=>x.id===id);
  const outletCount=allOutlets.filter(o=>o.routeId===id).length;
  if(outletCount>0){showToast(`Cannot delete — ${outletCount} outlet(s) are on this route. Reassign them first.`,'error');return;}
  const label=r?r.name:`Route ${id}`;
  if(isStrictAdmin()){
    if(!confirm(`Delete route "${label}"? This cannot be undone.`))return;
    await sfDelete('routes',id);
    showToast('Route deleted','warn');
    await loadCachedData();loadRoutes();
  } else {
    await requestDeleteApproval('route',id,label);
  }
}


// ═══════════════ TODAY'S PLAN (reps) · VISIT COMPLIANCE (admins) ═══════════════
// Logic: js/route-plan.js. Reps see today's outlets, nearest unvisited first;
// admins pick a day and see each rep's planned vs visited outlets.
let _planDate=null, _planOpenRep=null;
async function _planActivity(date){
  const {where}=window.__SF;
  const [o,v,c,k]=await Promise.all([
    sfGet('orders',[where('date','==',date)]),
    sfGet('visits',[where('date','==',date)]),
    sfGet('collections',[where('date','==',date)]),
    // Outlet check-ins (js/outlet-visits.js): a rep reads only their own
    sfGet('outletVisits',isAdmin()?[where('date','==',date)]:[where('createdBy','==',CU.uid),where('date','==',date)]).catch(()=>[]),
  ]);
  return {orders:o.map(d=>d.data()),visits:v.map(d=>d.data()),collections:c.map(d=>d.data()),checkins:k.map(d=>d.data())};
}

async function _renderRoutePlan(){
  const box=document.getElementById('routePlan');
  if(!box)return;
  if(isDeliveryMan()){box.innerHTML='';return;}
  const date=_planDate||todayStr();
  const anyDays=allRoutes.some(r=>RoutePlan.routeDays(r).length);
  if(!anyDays){
    box.innerHTML=isAdmin()?`<div class="card" style="padding:12px;margin-bottom:12px;font-size:12px;color:var(--tx2)">📅 Give routes their <strong>visit days</strong> (✏️ on a route) to plan each rep's day and see visit compliance here.</div>`:'';
    return;
  }
  const data=await _planActivity(date);
  box.innerHTML=isAdmin()?_complianceHtml(date,data):_todayPlanHtml(date,data);
}

function _todayPlanHtml(date,data){
  const p=RoutePlan.planFor({routes:allRoutes,outlets:allOutlets,activity:RoutePlan.dayActivity({...data,date}),date,repId:CU.uid});
  const day=RoutePlan.DAY_NAMES[RoutePlan.weekday(date)-1];
  if(!p.routes.length)return`<div class="card" style="padding:12px;margin-bottom:12px;font-size:12px;color:var(--tx3)">📅 No route planned for you today (${day}).</div>`;
  const dist=o=>typeof _userLat==='number'&&_userLat&&o.lat&&o.lng?haversineKm(_userLat,_userLng,Number(o.lat),Number(o.lng)):null;
  // The visiting order from where the rep is (js/day-route.js): to visit first, in that order.
  const here=typeof _userLat==='number'&&_userLat?{lat:_userLat,lng:_userLng}:null;
  const dr=typeof DayRoute!=='undefined'?DayRoute.order(p.stops,here):null;
  const rank=dr?Object.fromEntries(dr.order.map((id,i)=>[id,i])):{};
  const stops=p.stops.map(s=>({...s,km:dist(s.outlet),n:dr?dr.stopNo[s.outlet.id]||0:0}))
    .sort((a,b)=>(a.state!=='todo')-(b.state!=='todo')||(dr?(rank[a.outlet.id]??1e9)-(rank[b.outlet.id]??1e9):0)||(a.km??1e9)-(b.km??1e9)||String(a.outlet.name).localeCompare(String(b.outlet.name)));
  const left=stops.filter(s=>s.state==='todo');
  const tm=dr?DayRoute.timing(dr.todoKm,left.length,new Date().toTimeString().slice(0,5)):null;
  const pins=stops.map(s=>({id:s.outlet.id,lat:s.outlet.lat,lng:s.outlet.lng,n:s.n,state:s.state,name:s.outlet.name}));
  const legs=dr&&date===todayStr()?DayRoute.mapsLinks(here,left.map(s=>s.outlet)):[];
  const off=dr&&date===todayStr()?DayRoute.offPlan(RoutePlan.dayActivity({...data,date}),p.stops.map(s=>s.outlet.id),CU.uid):[];
  const offNames=off.map(id=>(allOutlets.find(o=>o.id===id)||{}).name||id);
  const map=dr?DayRoute.svg(pins,date===todayStr()?here:null):'';
  const badge={ordered:'<span class="bdg bdg-grn" style="font-size:10px">✅ Ordered</span>',no_order:'<span class="bdg bdg-ylw" style="font-size:10px">📝 No order</span>',
    collected:'<span class="bdg bdg-blu" style="font-size:10px">💰 Collected</span>',checked_in:'<span class="bdg bdg-grn" style="font-size:10px">🏪 Checked in</span>',todo:'<span class="bdg bdg-gry" style="font-size:10px">⭕ To visit</span>'};
  const pct=p.planned?Math.round(p.visited/p.planned*100):0;
  return`<div class="card" style="padding:12px;margin-bottom:12px">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
      <div style="font-weight:700">📅 Today's plan · ${escH(day)}</div>
      <div style="font-size:11px;color:var(--tx3)">${p.routes.map(r=>escH(r.name)).join(', ')}</div>
      <div style="margin-left:auto;font-size:12px;font-weight:700">${p.visited}/${p.planned} visited · ${p.ordered} ordered</div>
    </div>
    <div style="height:6px;border-radius:3px;background:var(--s2);margin:8px 0 10px;overflow:hidden"><div style="height:100%;width:${pct}%;background:var(--acc)"></div></div>
    ${tm&&left.length?`<div style="font-size:12px;color:var(--tx2);margin-bottom:8px">🗺️ ${left.length} to visit · ${dr.todoKm} km · about ${DayRoute.hm(tm.mins)} (${DayRoute.hm(tm.drive)} driving)${date===todayStr()&&tm.ends?` · done by ${escH(tm.ends)}`:''}${dr.noLocation.length?` · ${dr.noLocation.length} without a location pin`:''}</div>`:''}
    ${map?`<details style="margin-bottom:8px"><summary style="font-size:12px;cursor:pointer;color:var(--acc)">Show on the map</summary><div style="margin-top:8px">${map}</div>
      ${legs.length?`<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">${legs.map((u,i)=>`<button class="btn btn-ghost btn-xs" onclick="window.open('${u}','_blank')">🧭 Whole route${legs.length>1?' · part '+(i+1):''}</button>`).join('')}</div>`:''}</details>`:''}
    ${off.length?`<div style="font-size:11px;color:var(--amb);margin-bottom:6px">Visited off the plan: ${offNames.map(escH).join(', ')}</div>`:''}
    ${stops.map(s=>{const o=s.outlet,a=s.act;return`<div style="display:flex;align-items:center;gap:8px;padding:8px 0;border-top:1px solid var(--bdr);${s.state==='todo'||OutletVisits.isCheckedInAt(o.id)?'':'opacity:.65'}">
      <div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${s.n?`<span class="bdg bdg-blu" style="font-size:10px;margin-right:4px">${s.n}</span>`:''}${escH(o.name)}</div>
        <div style="font-size:11px;color:var(--tx3)">${badge[s.state]}${s.km!=null?` · ${s.km<1?Math.round(s.km*1000)+' m':s.km.toFixed(1)+' km'}`:''}${a&&a.ordered?` · ${fmt(a.orderValue)}`:''}${a&&a.noOrder?` · ${escH(a.noOrder)}`:''}</div></div>
      ${OutletVisits.buttonHtml(o.id)}
      ${s.state==='todo'||s.state==='checked_in'?`${OutletVisits.orderOk(o.id)?`<button class="btn btn-primary btn-xs" onclick="openNewOrder('${o.id}')" title="New order">📦</button>`:''}
        ${OutletVisits.canUse()?'':`<button class="btn btn-ghost btn-xs" onclick="openNPVisit('${o.id}')" title="Visited, no order">📝</button>`}
        ${o.lat&&o.lng?`<button class="btn btn-ghost btn-xs" onclick="window.open('https://www.google.com/maps/dir/?api=1&destination=${Number(o.lat)},${Number(o.lng)}&travelmode=driving','_blank')" title="Directions">🧭</button>`:''}`:''}
    </div>`;}).join('')||'<div style="font-size:12px;color:var(--tx3)">No outlets on today\'s routes.</div>'}
  </div>`;
}

function _complianceHtml(date,data){
  const reps=allUsers.filter(u=>u.role==='sales_rep'&&u.status!=='disabled');
  const rows=RoutePlan.compliance({routes:allRoutes,outlets:allOutlets,reps,...data,date});
  const day=RoutePlan.DAY_NAMES[RoutePlan.weekday(date)-1];
  const col=p=>p==null?'var(--tx3)':p>=80?'var(--grn)':p>=50?'var(--ylw)':'var(--red)';
  return`<div class="card" style="padding:12px;margin-bottom:12px">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px">
      <div style="font-weight:700">📅 Visit plan · ${escH(day)}</div>
      <input type="date" class="finp" value="${escH(date)}" max="${todayStr()}" style="width:150px;padding:6px 10px;font-size:12px" onchange="_planDate=this.value||null;_renderRoutePlan()">
    </div>
    ${rows.length?`<div class="twrap"><table><thead><tr><th>Rep</th><th>Routes</th><th style="text-align:right">Planned</th><th style="text-align:right">Visited</th><th style="text-align:right">Orders</th><th style="text-align:right">Off plan</th><th style="text-align:right">Compliance</th></tr></thead><tbody>
      ${rows.map(r=>`<tr style="cursor:pointer" onclick="_planOpenRep=_planOpenRep==='${r.rep.uid}'?null:'${r.rep.uid}';_renderRoutePlan()">
        <td style="font-weight:600">${escH(r.rep.name||'')}</td><td style="font-size:11px;color:var(--tx3)">${r.routes.map(x=>escH(x.name)).join(', ')||'—'}</td>
        <td style="text-align:right">${r.planned}</td><td style="text-align:right">${r.visited}</td><td style="text-align:right">${r.orders}</td><td style="text-align:right">${r.offPlan}</td>
        <td style="text-align:right;font-weight:700;color:${col(r.pct)}">${r.pct==null?'—':r.pct+'%'}</td></tr>
        ${_planOpenRep===r.rep.uid?`<tr><td colspan="7" style="font-size:12px;color:var(--tx2)">${r.missed.length?'⭕ Not visited: '+r.missed.map(s=>escH(s.outlet.name)).join(', '):'✅ Every planned outlet was visited.'}</td></tr>`:''}`).join('')}
    </tbody></table></div>
    <div style="font-size:11px;color:var(--tx3);margin-top:6px">Visited = a check-in, an order, a no-order visit or a collection at the outlet that day. Off plan = outlets visited that were not on the rep's routes for the day. Tap a rep for the outlets they missed.</div>`
    :'<div style="font-size:12px;color:var(--tx3)">No routes planned and no visits on this day.</div>'}
  </div>`;
}

// After an order or a no-order visit, tick the outlet off if the plan is on screen.
function refreshRoutePlan(){
  if(document.getElementById('pageRoutes')?.classList.contains('active'))_renderRoutePlan().catch(()=>{});
}


// ═══════════════ 📊 ROUTE PERFORMANCE · 🕘 VISIT HISTORY ═══════════════
// Logic: js/route-plan.js (routePerformance, complianceHistory). Admins see
// every route and rep; a rep sees their own routes.
let _routeTab='list', _routeDays=14;
function switchRouteTab(tab,el){
  _routeTab=tab;_activateTab(el);
  const main=document.getElementById('routesMain'),stats=document.getElementById('routesStats');
  if(main)main.style.display=tab==='list'?'':'none';
  if(stats)stats.style.display=tab==='list'?'none':'';
  if(tab==='list')loadRoutes();else _renderRouteStats().catch(e=>{if(stats)stats.innerHTML=`<div style="padding:20px;color:var(--red)">${escH(e.message)}</div>`;});
}

async function _renderRouteStats(){
  const box=document.getElementById('routesStats');if(!box)return;
  box.innerHTML='<div style="text-align:center;padding:40px;color:var(--tx3)">⏳ Loading...</div>';
  const to=todayStr(),from=dayStr(new Date(Date.now()-(_routeDays-1)*86400000));
  const {where}=window.__SF;
  const [o,v,c]=await Promise.all([sfGet('orders',[where('date','>=',from)]),sfGet('visits',[where('date','>=',from)]),sfGet('collections',[where('date','>=',from)])]);
  const data={orders:o.map(d=>d.data()),visits:v.map(d=>d.data()),collections:c.map(d=>d.data())};
  const routes=isAdmin()?allRoutes:allRoutes.filter(r=>r.repId===CU.uid);
  const reps=isAdmin()?_scopeUsers(allUsers,false).filter(u=>u.role==='sales_rep'&&u.status!=='disabled'):[CU];
  const col=p=>p==null?'var(--tx3)':p>=80?'var(--grn)':p>=50?'var(--ylw)':'var(--red)';
  const pctTxt=p=>p==null?'—':p+'%';
  const picker=`<div style="display:flex;gap:6px;justify-content:flex-end;margin-bottom:10px">${[7,14,30].map(n=>`<button class="btn btn-${_routeDays===n?'primary':'ghost'} btn-sm" onclick="_routeDays=${n};_renderRouteStats()">${n} days</button>`).join('')}</div>`;
  const repName=id=>(allUsers.find(u=>u.uid===id)||{}).name||'—';
  if(!routes.some(r=>RoutePlan.routeDays(r).length)){
    box.innerHTML=picker+`<div class="card" style="padding:14px;font-size:12px;color:var(--tx2)">📅 Give routes their <strong>visit days</strong> (✏️ on a route) to measure performance and history.</div>`;
    return;
  }
  if(_routeTab==='perf'){
    const rows=RoutePlan.routePerformance({routes,outlets:allOutlets,...data,from,to});
    const tot=rows.reduce((s,r)=>({planned:s.planned+r.planned,visited:s.visited+r.visited,sales:s.sales+r.sales}),{planned:0,visited:0,sales:0});
    box.innerHTML=picker+`
      <div class="sgrid" style="grid-template-columns:repeat(3,1fr)">${statC('🗺️','Compliance',tot.planned?Math.round(tot.visited/tot.planned*100)+'%':'—',`${tot.visited}/${tot.planned} planned visits`,'#22c55e')+statC('💵','Route sales',fmt(tot.sales),`Last ${_routeDays} days`,'#3b82f6')+statC('📋','Routes',rows.length,`${rows.filter(r=>r.planDays).length} planned`,'#a855f7')}</div>
      <div class="card"><div class="card-hdr"><div class="card-ttl">📊 Route Performance</div><span style="font-size:11px;color:var(--tx3)">${escH(from)} → ${escH(to)}</span></div>
        <div class="twrap"><table><thead><tr><th>Route</th><th>Rep</th><th style="text-align:right">Outlets</th><th style="text-align:right">Plan days</th><th style="text-align:right">Visited</th><th style="text-align:right">Orders</th><th style="text-align:right">Sales</th><th style="text-align:right">Compliance</th></tr></thead>
        <tbody>${rows.map(r=>`<tr>
          <td style="font-weight:600">${escH(r.route.name||'—')}<div style="font-size:10px;color:var(--tx3)">${RoutePlan.routeDays(r.route).map(d=>RoutePlan.DAY_NAMES[d-1]).join(', ')||'No visit days'}</div></td>
          <td style="font-size:12px">${escH(repName(r.route.repId))}</td>
          <td style="text-align:right">${r.outlets}</td><td style="text-align:right">${r.planDays}</td>
          <td style="text-align:right">${r.visited}/${r.planned}</td><td style="text-align:right">${r.orders}</td>
          <td style="text-align:right;font-weight:700;color:var(--acc)">${fmt(r.sales)}</td>
          <td style="text-align:right;font-weight:700;color:${col(r.pct)}">${pctTxt(r.pct)}</td></tr>`).join('')}</tbody></table></div>
        <div style="font-size:11px;color:var(--tx3);margin-top:6px">Planned visits = outlets on the route × the days it was due. Visited = an order, a no-order visit or a collection that day. Orders and sales count every day in the period.</div>
      </div>`;
  } else {
    const hist=RoutePlan.complianceHistory({routes,outlets:allOutlets,reps,...data,from,to});
    const shownReps=reps.filter(u=>hist.some(d=>d.byRep[u.uid]));
    const wd=d=>RoutePlan.DAY_NAMES[RoutePlan.weekday(d)-1];
    box.innerHTML=picker+`
      <div class="card"><div class="card-hdr"><div class="card-ttl">🕘 Visit History</div><span style="font-size:11px;color:var(--tx3)">Compliance per day</span></div>
        ${shownReps.length?`<div class="twrap"><table><thead><tr><th>Day</th>${shownReps.map(u=>`<th style="text-align:center">${escH(u.name||'—')}</th>`).join('')}</tr></thead>
        <tbody>${hist.map(d=>`<tr><td style="font-size:12px;white-space:nowrap">${escH(d.date)} <span style="color:var(--tx3)">${wd(d.date)}</span></td>
          ${shownReps.map(u=>{const x=d.byRep[u.uid];return`<td style="text-align:center;font-size:12px">${x?`<span style="font-weight:700;color:${col(x.pct)}">${pctTxt(x.pct)}</span><div style="font-size:10px;color:var(--tx3)">${x.visited}/${x.planned}${x.orders?` · ${x.orders} ord`:''}</div>`:'<span style="color:var(--tx3)">—</span>'}</td>`;}).join('')}</tr>`).join('')}</tbody></table></div>
        <div style="font-size:11px;color:var(--tx3);margin-top:6px">Each cell: compliance (visited ÷ planned outlets) and orders that day. — = nothing planned and no visits. Open 📋 Routes → Visit plan for one day's missed outlets.</div>`
        :'<div style="font-size:12px;color:var(--tx3);padding:10px">No planned routes or visits in this period.</div>'}
      </div>`;
  }
}

