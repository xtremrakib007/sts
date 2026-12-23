// ═══════════════ ORDERS ═══════════════

// ── ERP config ──────────────────────────────────────────────────────────────
// ERP uses tenant-prefixed Firestore collections: stsb_orders, stsb_inventory
const ERP_TENANT_PREFIX = 'stsb';
function erpCol(name) { return `${ERP_TENANT_PREFIX}_${name}`; }

// ── Stock cache — loaded from stsb_inventory, keyed by SKU ──────────────────
let _stockMap = {}; // { [sku]: { qty, reservedQty, name, unit, ctnSize } }
let _stockLoaded = false;

// Everyone reads stockLevels (stock only, copied by Cloud Functions); ERP
// staff fall back to the ERP's own records if the copy is not there yet.
async function _loadStock() {
  try {
    // Offline: the stock last seen on this phone, without waiting for the network.
    const get = r => _isOffline() && window.__SF.getDocsFromCache ? window.__SF.getDocsFromCache(r) : window.__SF.getDocs(r);
    let snap = await get(window.__SF.collection(window.__SF.db, 'stockLevels')).catch(() => null);
    if (!snap || snap.empty) snap = await get(
      window.__SF.collection(window.__SF.db, erpCol('inventory'))
    );
    _stockMap = {};
    snap.docs.forEach(d => {
      const v = d.data();
      // Key by SKU (primary) and also by name (fallback matching)
      const key = (v.sku || v.name || '').toLowerCase().trim();
      if (key) _stockMap[key] = { id: d.id, ...v };
    });
    _stockLoaded = true;
  } catch(e) {
    console.warn('[Stock] Failed to load inventory:', e.message);
  }
}

// Find stock record for a product — match by SKU first, then name
function _getStock(product) {
  if (!product) return null;
  const skuKey = (product.sku || '').toLowerCase().trim();
  const nameKey = (product.name || '').toLowerCase().trim();
  return _stockMap[skuKey] || _stockMap[nameKey] || null;
}

// Available qty = total qty - reserved
function _availableQty(stock) {
  if (!stock) return null;
  const qty = stock.qty || 0;
  const reserved = stock.reservedQty || 0;
  return Math.max(0, qty - reserved);
}

// ── Live order listener ──────────────────────────────────────────────────────
// Keeps the orders / deliveries / dashboard views current when the ERP or
// another user changes an order (delivery assignment, status, approval).
// Changes this device makes itself are skipped — their callers already reload.
let _ordersUnsub = null;
let _ordersLiveTimer = null;

function startOrdersLiveListener() {
  stopOrdersLiveListener();
  try {
    const {onSnapshot, query, where} = window.__SF;
    const ref = col('orders');
    const q = isAdmin() ? ref
      : isDeliveryMan() ? query(ref, where('deliveryManId','==',CU.uid))
      : query(ref, where('createdBy','==',CU.uid));
    let first = true;
    _ordersUnsub = onSnapshot(q, snap => {
      if (first) { first = false; return; }
      if (snap.metadata.hasPendingWrites || !snap.docChanges().length) return;
      clearTimeout(_ordersLiveTimer);
      _ordersLiveTimer = setTimeout(_refreshActiveOrderViews, 800);
    }, err => console.warn('[orders live]', err.message));
  } catch(e) { console.warn('startOrdersLiveListener', e.message); }
}

function stopOrdersLiveListener() {
  clearTimeout(_ordersLiveTimer);
  if (_ordersUnsub) { _ordersUnsub(); _ordersUnsub = null; }
}

function _refreshActiveOrderViews() {
  const pg = document.querySelector('.page.active')?.id || '';
  if (typeof invalidateCache === 'function') invalidateCache();
  if (typeof invalidateDashCache === 'function') invalidateDashCache();
  if (pg === 'pageOrders') loadOrders();
  else if (pg === 'pageDeliveries') loadDeliveries();
  else if (pg === 'pageDelivery') loadMyDeliveries();
  else if (pg === 'pageDashboard') renderDashboard();
  if (typeof updateBadges === 'function') updateBadges();
}

async function loadOrders() {
  const srch=document.getElementById('ordSrch')?.value.toLowerCase()||'';
  const statusF=document.getElementById('ordStatus')?.value||'';
  const repF=document.getElementById('ordRepFilter')?.value||'';
  const dateFrom=document.getElementById('ordDateFrom')?.value||'';
  const dateTo=document.getElementById('ordDateTo')?.value||'';

  if(isAdmin()){
    const rf=document.getElementById('ordRepFilter');
    if(rf){
      rf.style.display='';
      if(rf.options.length===1){
        allUsers.forEach(u=>{const o=document.createElement('option');o.value=u.uid;o.textContent=u.name;rf.appendChild(o);});
      }
    }
    document.getElementById('ordersRoleNote').textContent='Admins can approve and manage all orders. Delivery is managed by ERP.';
  } else {
    document.getElementById('ordersRoleNote').textContent='You can create orders. Approval and delivery is handled by admin/ERP.';
  }

  const {where}=window.__SF;
  const ordDocs = isAdmin()&&repF ? await sfGet('orders',[where('createdBy','==',repF)])
    : isAdmin() ? await sfGet('orders')
    : await sfGet('orders',[where('createdBy','==',CU.uid)]);

  // _unsent: saved on this phone, not yet confirmed by the server (offline).
  let orders=ordDocs.map(d=>({_docId:d.id,...d.data(),_unsent:!!d.metadata?.hasPendingWrites}));
  // Admins: minimum prices to flag discount requests that go below them.
  const minPrices=isAdmin()?await loadMinPrices():{};
  if(srch)orders=orders.filter(o=>(o.id||o._docId).toLowerCase().includes(srch)||outletName(o.outletId).toLowerCase().includes(srch)||userName(o.createdBy).toLowerCase().includes(srch));
  if(statusF)orders=orders.filter(o=>o.status===statusF);
  if(dateFrom)orders=orders.filter(o=>o.date>=dateFrom);
  if(dateTo)orders=orders.filter(o=>o.date<=dateTo);
  orders.sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));

  const sBadge={Pending:'bdg-ylw',Confirmed:'bdg-blu',Assigned:'bdg-blu','In Transit':'bdg-acc',Delivered:'bdg-grn',Failed:'bdg-red',Cancelled:'bdg-red'};
  const today=todayStr();
  const tbody=document.getElementById('ordersTbody');
  tbody.innerHTML=orders.map(o=>{
    const hasDiscount=o.discount&&o.discount.amount>0;
    const discPending=hasDiscount&&o.discount.status==='pending';
    const discApproved=hasDiscount&&o.discount.status==='approved';
    const discRejected=hasDiscount&&o.discount.status==='rejected';
    const belowMin=isAdmin()&&discPending&&PriceFloor.priceCheck(o.items||[],minPrices,{}).belowMin.length>0;
    const creditPending=!!(o.creditHold&&o.creditHold.status==='pending');
    const pricePending=!!(o.priceHold&&o.priceHold.status==='pending');
    const discBadge=hasDiscount
      ?`<span class="bdg ${discApproved?'bdg-grn':discRejected?'bdg-red':'bdg-ylw'}" style="font-size:10px;margin-left:4px" title="${escH('Discount '+fmt(o.discount.amount)+': '+(PriceFloor.discountLines(o).lines.map(l=>l.name+' −'+fmt(l.amount)).join(', ')||''))}">🏷️${discPending?'?':discApproved?'✓':'✕'}</span>`:'';
    const erpBadge=o.erpSynced
      ?`<span class="bdg bdg-grn" style="font-size:9px;margin-left:4px" title="Synced to ERP">ERP✓</span>`
      :o.erpHeld
        ?`<span class="bdg bdg-ylw" style="font-size:9px;margin-left:4px" title="Held — awaiting ${pricePending?'price check':creditPending?'credit':'discount'} approval">ERP⏳</span>`
        :`<span class="bdg bdg-gry" style="font-size:9px;margin-left:4px" title="Pending ERP sync">ERP?</span>`;
    return`<tr>
    <td><span style="font-family:'Syne',sans-serif;font-weight:700;font-size:12px">${o.id||o._docId}</span>${o._unsent?'<span class="bdg bdg-ylw" style="font-size:9px;margin-left:4px" title="Saved on this phone — sent automatically when you are back online">⏳ Not sent yet</span>':erpBadge}</td>
    <td style="font-size:12px">${outletName(o.outletId)}</td>
    <td style="font-size:12px;color:var(--tx2)">${userName(o.createdBy)}${isAdmin()?VisitProof.badgeFor(o):''}</td>
    <td style="font-size:12px;color:var(--tx2)">${o.items?.length||0} item${(o.items?.length||0)!==1?'s':''}</td>
    <td><span style="font-family:'Syne',sans-serif;font-weight:700;color:var(--acc)">${fmt(o.total)}</span>${discBadge}</td>
    <td style="font-size:12px;color:var(--tx2)">${o.date||'—'}</td>
    <td><span class="bdg ${sBadge[o.status]||'bdg-gry'}">${o.status}</span>${pricePending?`<span class="bdg bdg-red" style="font-size:9px;margin-left:3px" title="${escH((o.priceHold.issues||[]).map(x=>x.name+': '+x.problem).join('\n'))}">⚠️ Prices</span>`:''}${discPending?'<span class="bdg bdg-ylw" style="font-size:9px;margin-left:3px">🏷️ Disc?</span>':''}${belowMin?'<span class="bdg bdg-red" style="font-size:9px;margin-left:3px" title="An item\'s price after discount is below its minimum price">🔒 Below min</span>':''}${creditPending?`<span class="bdg bdg-red" style="font-size:9px;margin-left:3px" title="${escH(_creditHoldWhy(o.creditHold))}">💳 ${escH(_creditHoldShort(o.creditHold))}</span>`:''}</td>
    <td>${_deliveryCell(o,today)}</td>
    <td>
      <div style="display:flex;gap:5px;flex-wrap:wrap">
        <button class="btn btn-ghost btn-xs" onclick="viewOrder('${o._docId}')">👁</button>
        ${isAdmin()&&pricePending?`<button class="btn btn-ylw btn-xs" onclick="decidePriceHold('${o._docId}','fix')" title="Set every line to the catalog price and continue">🏷️ Fix prices</button><button class="btn btn-ghost btn-xs" onclick="decidePriceHold('${o._docId}','approve')" title="Keep the prices as placed">✔ As placed</button><button class="btn btn-red btn-xs" onclick="decidePriceHold('${o._docId}','reject')" title="Reject — cancels the order">✕ Prices</button>`:''}
        ${isAdmin()&&creditPending?`<button class="btn btn-ylw btn-xs" onclick="approveCredit('${o._docId}',true)" title="Approve: ${escH(_creditHoldShort(o.creditHold))}">💳 Approve</button><button class="btn btn-red btn-xs" onclick="approveCredit('${o._docId}',false)" title="Reject — cancels the order">✕ Credit</button>`:''}
        ${isAdmin()&&discPending?`<button class="btn btn-ylw btn-xs" onclick="approveDiscount('${o._docId}',true)" title="Approve discount & send to ERP">🏷️ Approve</button><button class="btn btn-red btn-xs" onclick="approveDiscount('${o._docId}',false)" title="Reject discount & send to ERP at full price">✕ Disc</button>`:''}
        ${_appOrderEditable(o)?`<button class="btn btn-ghost btn-xs" title="Edit / add products" onclick="editMyOrder('${o._docId}')">✏️</button>`:''}
        ${!isAdmin()&&_appOrderEditable(o)?`<button class="btn btn-red btn-xs" title="Cancel order" onclick="cancelMyOrder('${o._docId}')">✕</button>`:''}
        ${isAdmin()&&(o.status==='Pending'||o.status==='Confirmed')&&!discPending?`<button class="btn btn-red btn-xs" onclick="cancelOrder('${o._docId}')">✕</button>`:''}
        ${isStrictAdmin()?`<button class="btn btn-red btn-xs" onclick="deleteOrder('${o._docId}','Order ${o.id||o._docId}','${o._zoneId||""}')" title="Permanently delete">🗑</button>`:''}
      </div>
    </td>
  </tr>`;}).join('')||'<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--tx3)">No orders found</td></tr>';

  updateBadges();
}

// ═══════════════ ORDER CATALOG (Full-screen, mobile-first) ═══════════════
let ocSelectedCat = null;
let qpProduct = null;
let qpUnit = 'pcs';
let qpQty = 1;
let qpCtnQty = 0; // separate ctn input
let qpPcsQty = 0; // separate pcs input

// ── Order at the outlet (js/order-gate.js) ──
// Reps take orders while checked in at the outlet. Not checked in: check in
// here with one tap, mark it a phone order (with a reason), or — when the
// owner's rule is "remind" — carry on. config/visitRules, read once.
let _ordGate={phone:null};
let _visitRules;
async function _loadVisitRules(){
  if(_visitRules!==undefined)return _visitRules;
  _visitRules=null;
  try{const SF=window.__SF;const c=await SF.getDoc(SF.doc(SF.db,'config','visitRules'));if(c.exists())_visitRules=c.data();}catch(e){/* default: remind */}
  return _visitRules;
}
function _ordGateExempt(){return isAdmin()||typeof OrderGate==='undefined'||!window.OutletVisits||!OutletVisits.canUse();}

function _ordGateModal(){
  let el=document.getElementById('mOrderGate');
  if(el)return el;
  el=document.createElement('div');
  el.className='moverlay';el.id='mOrderGate';el.style.display='none';
  el.innerHTML=`<div class="modal" style="max-width:440px"><div class="mhdr"><div class="mttl">📦 New order</div>
    <button class="mcls" onclick='closeM("mOrderGate")'>✕</button></div><div class="mbody" id="ogBody"></div></div>`;
  document.body.appendChild(el);
  return el;
}

function _ordGateAsk(d){
  _ordGateModal();
  const visible=(_ocAccess?allOutlets.filter(o=>_ocAccess.ids.has(o.id)):isAdmin()?allOutlets:allOutlets.filter(o=>o.createdBy===CU.uid||o.assignedRepId===CU.uid)).slice().sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
  const name=id=>escH((allOutlets.find(o=>o.id===id)||{}).name||'');
  const pick=d.outletId?`<div style="font-size:14px;font-weight:700;margin-bottom:4px">🏪 ${name(d.outletId)}</div><input type="hidden" id="ogOutlet" value="${escH(d.outletId)}">`
    :`<div class="fgrp"><label class="flbl">Outlet *</label><select class="finp" id="ogOutlet"><option value="">— choose —</option>${visible.map(o=>`<option value="${escH(o.id)}">${escH(o.name||o.id)}</option>`).join('')}</select></div>`;
  const msg=d.ask==='switch'?`You are checked in at <strong>${escH(d.from)}</strong>.`:'You are not checked in at this outlet.';
  document.getElementById('ogBody').innerHTML=`${pick}
    <div style="font-size:12px;color:var(--tx3);margin-bottom:12px">${msg} Orders are taken at the outlet: check in first${d.canSkip?'':', or mark it a phone order'}.</div>
    <button class="btn btn-primary" style="width:100%;margin-bottom:8px" onclick="_ordGateCheckIn()">${d.ask==='switch'?'✅ Check out there, 🏪 check in here &amp; order':'🏪 Check in &amp; order'}</button>
    <button class="btn btn-ghost" style="width:100%;margin-bottom:8px" onclick="document.getElementById('ogPhone').style.display=''">📞 Phone order (not at the outlet)</button>
    <div id="ogPhone" style="display:none;border:1px solid var(--bdr);border-radius:10px;padding:10px;margin-bottom:8px">
      <div class="fgrp"><label class="flbl">Why? *</label><select class="finp" id="ogReason">${OrderGate.PHONE_REASONS.map(r=>`<option>${escH(r)}</option>`).join('')}</select></div>
      <div class="fgrp"><label class="flbl">Note</label><input class="finp" id="ogNote" maxlength="200" placeholder="e.g. owner WhatsApped the list"></div>
      <button class="btn btn-blu btn-sm" style="width:100%" onclick="_ordGatePhone()">📞 Take phone order</button></div>
    ${d.canSkip?`<button class="btn btn-ghost btn-sm" style="width:100%;color:var(--tx3)" onclick="_ordGateSkip()">Continue without check-in</button>`:''}`;
  openM('mOrderGate');
}
function _ordGateOutlet(){const v=document.getElementById('ogOutlet')?.value||'';if(!v)showToast('Choose the outlet','warn');return v;}
async function _ordGateCheckIn(){
  const id=_ordGateOutlet();if(!id)return;
  closeM('mOrderGate');
  const cur=OutletVisits.current();
  if(cur&&cur.outletId!==id){
    // The shelf check may come first: the check-in here follows it; then tap 📦 Order on the visit bar.
    const ok=await OutletVisits.checkOut(`Checked in at ${(allOutlets.find(o=>o.id===id)||{}).name||''}`,id);
    if(!ok)return;
    if(OutletVisits.isCheckedInAt(id)){openNewOrder(id,{gated:true});return;}
  }
  const ok=await OutletVisits.checkIn(id);
  if(ok||OutletVisits.isCheckedInAt(id))openNewOrder(id,{gated:true});
}
function _ordGatePhone(){
  const id=_ordGateOutlet();if(!id)return;
  const phone={reason:document.getElementById('ogReason').value,note:document.getElementById('ogNote').value};
  const err=OrderGate.phoneError(phone);if(err){showToast(err,'error');return;}
  closeM('mOrderGate');
  openNewOrder(id,{gated:true,phone});
}
function _ordGateSkip(){
  const id=document.getElementById('ogOutlet')?.value||null;
  closeM('mOrderGate');
  openNewOrder(id,{gated:true});
}
// ═══════════════ NEW ORDER: ROUTE → OUTLET ═══════════════
// A sales rep's New Order opens on today's outlets, as outlet cards like the
// outlet list: the routes planned for them today, plus whatever was opened
// for today only (marked "Today only", gone tomorrow). "All routes" shows
// the route cards; a route opens its outlets as cards. Admins open on routes. Which
// routes a sales rep sees is the owner's setting (config/visitRules.routeAccess:
// their own / all / only today's), plus what an admin opened for them today
// (routeRequests) and outlets they visited on the last few days. Logic:
// js/route-access.js. Admins, managers and the office see every route.
let _ocPick={route:null,q:'',mode:'today'}; // mode: 'today' (today's outlets) | 'routes' (route cards)
let _ocAccess=null;      // RouteAccess.view(...) for this order
let _ocMyRequests=[];    // this rep's route requests for today
const _ocRestricted=()=>!!CU&&CU.role==='sales_rep';

async function _ocLoadAccess(){
  const cfg=await _loadVisitRules();
  const today=todayStr();
  _ocMyRequests=[];
  if(_ocRestricted()){
    try{
      const SF=window.__SF;
      const q=await SF.getDocs(SF.query(SF.collection(SF.db,'routeRequests'),SF.where('repId','==',CU.uid),SF.where('date','==',today)));
      _ocMyRequests=q.docs.map(d=>({id:d.id,...d.data()})).sort((a,b)=>String(b.at||'').localeCompare(String(a.at||'')));
    }catch(e){console.warn('[route requests]',e.message);}
  }
  // Promises due and quiet outlets go up today's list (js/promises-ui.js, js/quiet-ui.js).
  await Promise.all([typeof loadMyPromises==='function'?loadMyPromises():null,typeof loadQuietOutlets==='function'?loadQuietOutlets():null]);
  const recent=window.OutletVisits&&OutletVisits.recentMap?OutletVisits.recentMap():{};
  // Checked in today counts as visited too ("Visited lately" shows both)
  allOutlets.forEach(o=>{if(window.OutletVisits&&OutletVisits.visitedToday(o.id))recent[o.id]=today;});
  _ocAccess=RouteAccess.view({mode:RouteAccess.modeOf(cfg),restricted:_ocRestricted(),routes:allRoutes,outlets:allOutlets,date:today,repId:CU.uid,
    grants:RouteAccess.grantsFor(_ocMyRequests,CU.uid,today),recent});
  return _ocAccess;
}

// The picker (route cards / outlet cards) or the order form under the chosen outlet.
function _ocShowPick(on){
  const pick=document.getElementById('ocPick'),form=document.getElementById('ocForm'),foot=document.getElementById('ocStep1Foot');
  if(!pick||!form)return;
  pick.style.display=on?'':'none';
  form.style.display=on?'none':'';
  if(foot)foot.style.display=on?'none':'';
  ['ordRouteWrap','ordOutletWrap'].forEach(id=>{const el=document.getElementById(id);if(el)el.style.display='none';});
  if(on)_ocRenderPick();
}

function _ocState(o){
  const ov=window.OutletVisits;
  if(!ov)return'';
  if(ov.isCheckedInAt(o.id))return'<span class="bdg bdg-grn" style="font-size:10px">🏪 Checked in</span>';
  if(ov.visitedToday(o.id))return'<span class="bdg bdg-grn" style="font-size:10px">✅ Visited today</span>';
  const r=ov.visitedRecently?ov.visitedRecently(o.id):'';
  if(r)return`<span class="bdg bdg-blu" style="font-size:10px">🔁 Visited ${escH(_ocDayName(r))}</span>`;
  return'';
}
function _ocDayName(d){
  const t=todayStr();
  if(d===RouteAccess.addDays(t,-1))return'yesterday';
  return RoutePlan.DAY_NAMES[RoutePlan.weekday(d)-1]+' '+d.slice(8)+'/'+d.slice(5,7);
}

function _ocOutletCard(o){
  const km=typeof _userLat==='number'&&_userLat&&o.lat&&o.lng?haversineKm(_userLat,_userLng,Number(o.lat),Number(o.lng)):null;
  const photo=o.signboardPhoto||o.coverPhoto||'', which=o.signboardPhoto?'sign':'cover';
  const wk=isAdmin()&&_weekVisits?_weekVisits.counts[o.id]:null;
  const sub=[o.category||o.type||'',o.area||'',km!=null?(km<1?Math.round(km*1000)+' m':km.toFixed(1)+' km'):''].filter(Boolean).map(escH).join(' · ');
  return`<div class="ocp-card">
    <div class="ocp-thumb"${photo?` onclick="openOutletPhoto('${escH(o.id)}','${which}')" role="button" aria-label="View photo" style="cursor:zoom-in"`:''}>${photo?`<img src="${escH(photo)}" alt="" loading="lazy">`:`<span>${escH((o.name||'?')[0].toUpperCase())}</span>`}</div>
    <div class="ocp-info"><div class="ocp-name">${escH(o.name||'')}</div>
      <div class="ocp-sub">${sub||'&nbsp;'}</div>
      <div class="ocp-sub">${_ocState(o)}${isAdmin()&&_weekVisits?` <span class="bdg ${wk&&wk.visits?'bdg-gry':'bdg-ylw'}" style="font-size:10px" title="Check-ins this week (one per rep per day)">👣 ${escH(RouteAccess.countLabel(wk?wk.visits:0))}</span>`:''}</div></div>
    <div class="ocp-act" onclick="event.stopPropagation()">
      <button class="btn btn-ghost btn-xs" onclick="viewOutlet('${escH(o.id)}')" title="Outlet details">ℹ️</button>
      ${o.phone?`<button class="btn btn-grn btn-xs" onclick="openWhatsApp('${escH(o.id)}')" title="WhatsApp">💬</button>`:''}
      ${o.lat&&o.lng?`<button class="btn btn-ghost btn-xs" onclick="openDirections('${escH(o.id)}')" title="Directions">🧭</button>`:''}
      <button class="btn btn-primary btn-xs" onclick="ocPickOutlet('${escH(o.id)}')">📦 Order</button></div>
  </div>`;
}

function _ocPickCss(){
  if(document.getElementById('ocpCss'))return;
  const st=document.createElement('style');st.id='ocpCss';
  st.textContent=`.ocp-routes{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.ocp-route{background:var(--s1);border:1px solid var(--bdr);border-radius:14px;padding:12px;cursor:pointer;display:flex;flex-direction:column;gap:4px}
.ocp-route.today{border-color:var(--acc)}
.ocp-route .ocp-rn{font-weight:700;font-size:14px}
.ocp-route .ocp-rs{font-size:11px;color:var(--tx3)}
.ocp-bar{height:5px;border-radius:3px;background:var(--s2);overflow:hidden;margin-top:4px}.ocp-bar>div{height:100%;background:var(--acc)}
.ocp-card{display:flex;align-items:center;gap:10px;background:var(--s1);border:1px solid var(--bdr);border-radius:14px;padding:10px;margin-bottom:8px}
.ocp-thumb{width:44px;height:44px;border-radius:10px;overflow:hidden;background:var(--s2);display:flex;align-items:center;justify-content:center;font-weight:700;flex-shrink:0}
.ocp-thumb img{width:100%;height:100%;object-fit:cover}
.ocp-info{flex:1;min-width:0}.ocp-name{font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ocp-sub{font-size:11px;color:var(--tx3);margin-top:2px}
.ocp-act{display:flex;gap:6px;flex-shrink:0}
.ocp-h{font-size:12px;font-weight:700;color:var(--tx2);margin:14px 0 8px;text-transform:uppercase;letter-spacing:.04em}`;
  document.head.appendChild(st);
}

function _ocRenderPick(){
  const box=document.getElementById('ocPick');
  if(!box||!_ocAccess)return;
  _ocPickCss();
  const v=_ocAccess, q=(_ocPick.q||'').trim().toLowerCase();
  const ok=o=>o.balanceStatus!=='pending'||!o.openingBalance;
  const search=`<input class="finp" id="ocPickQ" placeholder="🔍 Search outlets…" value="${escH(_ocPick.q)}" oninput="_ocPick.q=this.value;_ocRenderPick();setTimeout(()=>{const i=document.getElementById('ocPickQ');if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length);}},0)" style="font-size:15px;padding:12px 14px;margin-bottom:10px">`;
  let html='',list=[];
  if(q){
    const hits=allOutlets.filter(o=>v.ids.has(o.id)&&ok(o)&&[o.name,o.area,o.phone,o.route].some(x=>String(x||'').toLowerCase().includes(q)));
    html=hits.length?hits.slice(0,60).map(_ocOutletCard).join(''):'<div style="padding:24px;text-align:center;color:var(--tx3);font-size:13px">No outlet found on your routes.</div>';
  }else if(_ocPick.route){
    const card=_ocPick.route==='_none'?{route:{name:'No route'},outlets:v.loose}:v.routes.find(c=>c.route.id===_ocPick.route);
    const outs=(card?card.outlets:[]).filter(ok);
    const done=o=>window.OutletVisits&&(OutletVisits.visitedToday(o.id)||OutletVisits.isCheckedInAt(o.id));
    const dist=o=>typeof _userLat==='number'&&_userLat&&o.lat&&o.lng?haversineKm(_userLat,_userLng,Number(o.lat),Number(o.lng)):1e9;
    outs.sort((a,b)=>(done(a)?1:0)-(done(b)?1:0)||dist(a)-dist(b)||String(a.name||'').localeCompare(String(b.name||'')));
    html=`<button class="btn btn-ghost btn-sm" style="margin-bottom:10px" onclick="_ocPick.route=null;_ocRenderPick()">← All routes</button>
      <div style="font-weight:700;font-size:16px;margin-bottom:8px">🗺️ ${escH(card?card.route.name:'')}</div>
      ${outs.map(_ocOutletCard).join('')||'<div style="padding:16px;color:var(--tx3);font-size:13px">No outlets on this route.</div>'}`;
  }else if(_ocPick.mode!=='routes'&&(list=_ocTodayList(v).filter(x=>ok(x.outlet))).length){
    html=_ocTodayHtml(list);
    _ocLoadDues(list);
  }else{
    const today=todayStr();
    const day=RoutePlan.DAY_NAMES[RoutePlan.weekday(today)-1];
    const visited=o=>window.OutletVisits&&(OutletVisits.visitedToday(o.id)||OutletVisits.isCheckedInAt(o.id));
    const routeCard=c=>{
      const n=c.outlets.length, d=c.outlets.filter(visited).length;
      return`<div class="ocp-route${c.planned?' today':''}" onclick="ocOpenRoute('${escH(c.route.id)}')">
        <div class="ocp-rn">🗺️ ${escH(c.route.name||'')}</div>
        <div class="ocp-rs">${n} outlet${n===1?'':'s'}${c.planned?` · <span style="color:var(--acc);font-weight:700">📅 Today</span>`:''}${c.opened?' · <span style="color:var(--blu);font-weight:700">🔓 Opened today</span>':''}</div>
        ${c.planned||d?`<div class="ocp-rs">${d}/${n} visited</div><div class="ocp-bar"><div style="width:${n?Math.round(d/n*100):0}%"></div></div>`:''}
      </div>`;
    };
    const parts=[];
    if(_ocTodayList(v).some(x=>ok(x.outlet)))parts.push(_ocViewSeg('routes'));
    if(_ocRestricted()&&v.mode==='today'&&!v.plannedToday)parts.push(`<div class="card" style="padding:12px;font-size:12px;color:var(--tx2);margin-bottom:10px">📅 No route planned for you today (${escH(day)}). Ask to open a route below, or order at an outlet you visited lately.</div>`);
    const recent=v.recent.filter(ok);
    if(recent.length)parts.push(`<div class="ocp-h">🔁 Visited lately — open for orders</div>${recent.map(_ocOutletCard).join('')}`);
    const opened=v.opened.filter(ok);
    if(opened.length)parts.push(`<div class="ocp-h">🔓 Opened for you today</div>${opened.map(_ocOutletCard).join('')}`);
    const cards=v.routes.map(routeCard);
    if(v.loose.filter(ok).length)cards.push(routeCard({route:{id:'_none',name:'No route'},outlets:v.loose.filter(ok)}));
    parts.push(`<div class="ocp-h">${_ocRestricted()&&v.mode==='today'?`Today's routes · ${escH(day)}`:'Routes'}</div>`+
      (cards.length?`<div class="ocp-routes">${cards.join('')}</div>`:'<div style="padding:16px;color:var(--tx3);font-size:13px">No routes to show.</div>'));
    if(_ocRestricted()){
      const mine=_ocMyRequests.map(r=>`<div style="font-size:12px;padding:6px 0;border-top:1px solid var(--bdr)">${r.status==='approved'?'✅':r.status==='rejected'?'❌':'⏳'} ${escH(RouteAccess.requestLabel(r))} <span style="color:var(--tx3)">· ${r.status==='approved'?'opened':r.status==='rejected'?'declined'+(r.note?': '+escH(r.note):''):'waiting for approval'}</span></div>`).join('');
      parts.push(`<div style="margin-top:16px">${v.mode==='all'?'':`<button class="btn btn-ghost" style="width:100%" onclick="openRoutePermission()">🔐 Ask to open one of your routes or outlets for today</button>`}${mine?`<div style="margin-top:8px">${mine}</div>`:''}</div>`);
    }
    html=parts.join('');
  }
  if(!q&&!_ocPick.route)html=_ocDraftsHtml()+html; // 📝 unfinished orders first
  box.innerHTML=_ocPickTools()+search+html;
}

// ── Today's outlets (sales reps): New Order opens straight on them ──────
// RouteAccess.todayList keeps the rules. Routes and outlets the rep opens
// from "All routes" or search join the list for today only; they are kept on
// this phone (stfm_oc_today_<uid>) and drop off the next day.
function _ocAddedKey(){return'stfm_oc_today_'+(CU&&CU.uid||'');}
function _ocAddedSaved(){try{return JSON.parse(localStorage.getItem(_ocAddedKey())||'null');}catch(e){return null;}}
function _ocAdded(){return RouteAccess.addedFor(_ocAddedSaved(),todayStr());}
function _ocAddToday(add){
  if(!_ocRestricted())return;
  try{localStorage.setItem(_ocAddedKey(),JSON.stringify(RouteAccess.addToday(_ocAddedSaved(),todayStr(),add)));}catch(e){}
}
function ocRemoveToday(kind,id){
  try{localStorage.setItem(_ocAddedKey(),JSON.stringify(RouteAccess.removeToday(_ocAddedSaved(),todayStr(),kind==='route'?{routeId:id}:{outletId:id})));}catch(e){}
  _ocRenderPick();
}
function _ocTodayList(v){
  if(!_ocRestricted()||!v)return[];
  const g=RouteAccess.grantsFor(_ocMyRequests,CU.uid,todayStr()), a=_ocAdded(), ov=window.OutletVisits;
  const visited=ov?allOutlets.filter(o=>ov.visitedToday(o.id)||ov.isCheckedInAt(o.id)).map(o=>o.id):[];
  return RouteAccess.todayList(v,{routeIds:[...g.routeIds,...a.routeIds],outletIds:[...g.outletIds,...a.outletIds,...visited]});
}
// Opening a route that is not planned today adds it to today's outlets.
function ocOpenRoute(id){
  _ocPick.route=id;
  const c=_ocAccess&&_ocAccess.routes.find(x=>x.route.id===id);
  if(c&&!c.planned)_ocAddToday({routeId:id});
  _ocRenderPick();
}
function _ocViewSeg(on){
  return`<div class="ol-seg" style="margin-bottom:10px">
    <button class="${on==='today'?'on':''}" onclick="_ocPick.mode='today';_ocPick.route=null;_ocRenderPick()">📅 Today's outlets</button>
    <button class="${on==='routes'?'on':''}" onclick="_ocPick.mode='routes';_ocPick.route=null;_ocRenderPick()">🗺️ All routes</button>
  </div>`;
}
// Today's outlets use the Outlets page card (outletCardHtml, js/outlets.js).
// Only 📦 Order starts an order; the card itself does nothing when tapped,
// and its photos open full screen.
function _ocTodayCard(x){
  const o=x.outlet, id=escH(o.id);
  const km=typeof _userLat==='number'&&_userLat&&o.lat&&o.lng?haversineKm(_userLat,_userLng,Number(o.lat),Number(o.lng)):null;
  const rep=(allUsers||[]).find(u=>u.uid===(o.assignedRepId||o.createdBy));
  return outletCardHtml(o,{due:_ocDueOf(o.id),km,temp:x.temp,onCard:'',rep:rep?.name||o.createdByName||'',
    route:(x.route&&x.route.name)||(allRoutes.find(r=>r.id===o.routeId)||{}).name||o.route||'',
    tags:(x.temp?'<span class="bdg bdg-blu" style="font-size:10px">⏳ Today only</span>':'<span class="bdg bdg-grn" style="font-size:10px">📅 Today\'s route</span>')+_ocState(o),
    actions:`<button class="olx-btn ord" onclick="ocPickOutlet('${id}')">📦 Order</button>
      <button class="olx-btn wa${o.phone?'':' off'}" onclick="${o.phone?`openWhatsApp('${id}')`:"showToast('No phone number saved','warn')"}">WhatsApp</button>
      <button class="olx-btn dir${o.lat&&o.lng?'':' off'}" onclick="${o.lat&&o.lng?`openDirections('${id}')`:"showToast('No location pinned for this outlet','warn')"}">Direction</button>
      ${isDeliveryMan()||OutletVisits.canUse()?'':`<button class="olx-btn np" onclick="openNPVisit('${id}')" title="NP Visit">📄 NP</button>`}
      <button class="olx-btn more" onclick="viewOutlet('${id}')" title="Outlet details" aria-label="Outlet details">ℹ️</button>`});
}
// Dues for today's outlets: their orders and payments, read 30 outlets at a
// time, kept for 5 minutes. Until they arrive (or if they can't be read) the
// card shows "—" rather than a wrong "Settled".
let _ocDue={key:'',at:0,map:null};
const _ocDueOf=id=>_ocDue.map&&id in _ocDue.map?_ocDue.map[id]:null;
async function _ocLoadDues(list){
  const outs=list.map(x=>x.outlet), key=todayStr()+'|'+outs.map(o=>o.id).sort().join(',');
  if(_ocDue.key===key&&Date.now()-_ocDue.at<5*60*1000)return;
  _ocDue={key,at:Date.now(),map:null};
  try{
    const SF=window.__SF, orders=[], cols=[];
    for(let i=0;i<outs.length;i+=30){
      const ids=outs.slice(i,i+30).map(o=>o.id);
      const [od,cd]=await Promise.all(['orders','collections'].map(c=>SF.getDocs(SF.query(colR(c),SF.where('outletId','in',ids)))));
      od.docs.forEach(d=>orders.push(d.data()));cd.docs.forEach(d=>cols.push(d.data()));
    }
    if(_ocDue.key!==key)return;
    _ocDue.map=Object.fromEntries(outs.map(o=>[o.id,outletDue(o,orders,cols)]));
    if(document.getElementById('ocPick')?.style.display!=='none'&&_ocPick.mode!=='routes'&&!_ocPick.route&&!(_ocPick.q||'').trim())_ocRenderPick();
  }catch(e){console.warn('[today dues]',e.message);}
}
function _ocTodayHtml(list){
  const day=RoutePlan.DAY_NAMES[RoutePlan.weekday(todayStr())-1];
  const done=o=>window.OutletVisits&&(OutletVisits.visitedToday(o.id)||OutletVisits.isCheckedInAt(o.id))?1:0;
  const dist=o=>typeof _userLat==='number'&&_userLat&&o.lat&&o.lng?haversineKm(_userLat,_userLng,Number(o.lat),Number(o.lng)):1e9;
  // A payment promise due today (or late) goes to the top.
  const owed=o=>{const p=typeof promiseOf==='function'&&promiseOf(o.id);return p&&p.dueDate<=todayStr()?0:1;};
  // Then outlets that stopped ordering (biggest first).
  const quiet=o=>{const h=typeof quietOf==='function'&&quietOf(o.id);return h?-(Number(h.monthly)||1):0;};
  const rows=list.slice().sort((a,b)=>done(a.outlet)-done(b.outlet)||owed(a.outlet)-owed(b.outlet)||quiet(a.outlet)-quiet(b.outlet)||dist(a.outlet)-dist(b.outlet)||String(a.outlet.name||'').localeCompare(String(b.outlet.name||'')));
  const n=rows.length, d=rows.filter(x=>done(x.outlet)).length;
  // What the rep added today, with ✕ to take it off again
  const a=_ocAdded();
  const chip=(kind,id,name)=>`<span class="bdg bdg-blu" style="font-size:11px;display:inline-flex;align-items:center;gap:6px">${escH(name)}<button class="btn btn-ghost btn-xs" style="padding:0 4px;min-height:0" onclick="ocRemoveToday('${kind}','${escH(id)}')" aria-label="Take off today's list">✕</button></span>`;
  const chips=[...a.routeIds.map(id=>{const r=allRoutes.find(x=>x.id===id);return r?chip('route',id,'🗺️ '+(r.name||'Route')):'';}),
    ...a.outletIds.map(id=>{const o=allOutlets.find(x=>x.id===id);return o?chip('outlet',id,'🏪 '+(o.name||'Outlet')):'';})].filter(Boolean);
  return _ocViewSeg('today')+
    `<div class="ocp-h">📅 Today's outlets · ${escH(day)} · ${d}/${n} visited</div>
    <div class="ocp-bar" style="margin:-4px 0 12px"><div style="width:${n?Math.round(d/n*100):0}%"></div></div>
    ${chips.length?`<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:12px;font-size:12px;color:var(--tx3)">Added for today: ${chips.join('')}</div>`:''}
    <div class="ol-grid">${rows.map(_ocTodayCard).join('')}</div>
    <div style="font-size:12px;color:var(--tx3);margin-top:12px;text-align:center">Routes or outlets you open from "All routes" are added here for today only.</div>`;
}

// Reps reach everything from the one Order tile: their orders, new outlets,
// their routes and outlets lists (js/routes.js, js/outlets.js).
function _ocPickTools(){
  if(!_ocRestricted())return'';
  return`<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
    <button class="btn btn-ghost btn-sm" onclick="ocLeaveTo('orders')">📋 My orders</button>
    <button class="btn btn-ghost btn-sm" onclick="openNewOutlet()">➕ New outlet</button>
    <button class="btn btn-ghost btn-sm" onclick="ocLeaveTo('routes')">🗺️ Route list</button>
    <button class="btn btn-ghost btn-sm" onclick="ocLeaveTo('outlets')">🏪 Outlet list</button>
  </div>`;
}
function ocLeaveTo(page){closeOrderCatalog();goPage(page);}

// Tap an outlet: the check-in rule first (js/order-gate.js), then the order form.
async function ocPickOutlet(id){
  if(!_ocAccess||!_ocAccess.ids.has(id)){_ocNotOpen(id);return;}
  // Opened from "All routes" or search: on today's outlets until tonight.
  if(!_ocTodayList(_ocAccess).some(x=>x.outlet.id===id))_ocAddToday({outletId:id});
  if(!_ordGateExempt()){
    const d=OrderGate.decide({mode:OrderGate.modeOf(await _loadVisitRules()),exempt:false,open:OutletVisits.current(),outletId:id,
      visited:!!OutletVisits.visitedToday(id),recent:OutletVisits.visitedRecently(id)});
    if(d.ask){_ordGateAsk(d);return;}
  }
  const sel=document.getElementById('ordOutlet');
  if(sel&&![...sel.options].some(op=>op.value===id)){const o=allOutlets.find(x=>x.id===id)||{};sel.insertAdjacentHTML('beforeend',`<option value="${escH(id)}">${escH(o.name||id)}</option>`);}
  if(sel)sel.value=id;
  _ocChosenHtml();
  _ocShowPick(false);
  ocOutletChanged();
}
function _ocChosenHtml(){
  const el=document.getElementById('ocChosen');if(!el)return;
  const id=document.getElementById('ordOutlet')?.value||'';
  const o=allOutlets.find(x=>x.id===id);
  el.innerHTML=o?`<div style="display:flex;align-items:center;gap:10px;background:var(--s1);border:1px solid var(--bdr);border-radius:12px;padding:10px 12px;margin-bottom:12px">
    <div style="flex:1;min-width:0"><div style="font-weight:700;font-size:15px">🏪 ${escH(o.name||'')}</div><div style="font-size:11px;color:var(--tx3)">${escH(o.route||'')}</div></div>
    <button class="btn btn-ghost btn-sm" onclick="ocChangeOutlet()">Change</button></div>`:'';
}
function ocChangeOutlet(){
  const sel=document.getElementById('ordOutlet');if(sel)sel.value='';
  ocOutletChanged();
  const el=document.getElementById('ocChosen');if(el)el.innerHTML='';
  _ocShowPick(true);
}

// An outlet that is not open for this rep today.
function _ocNotOpen(id){
  const o=allOutlets.find(x=>x.id===id)||{};
  const mode=RouteAccess.modeOf(_visitRules);
  // Another rep's outlet: reps ask only for their own routes and outlets.
  if(!RouteAccess.requestable({routes:allRoutes,outlets:allOutlets,repId:CU.uid}).outletIds.has(id)){
    showToast(`${o.name||'This outlet'} belongs to another rep's route. Ask your admin if you need to cover it.`,'warn');return;
  }
  if(confirm(`${o.name||'This outlet'} is not on your ${mode==='today'?"routes for today":'routes'}.\n\nAsk an admin to open it for you today?`))openRoutePermission(id);
}

// ── Admins and managers: visits per outlet this week ─────────────────────
let _weekVisits=null; // { ws, at, counts }
async function loadWeekVisits(force){
  if(!isAdmin())return null;
  const today=todayStr(), ws=RouteAccess.weekStart(today);
  if(!force&&_weekVisits&&_weekVisits.ws===ws&&Date.now()-_weekVisits.at<5*60*1000)return _weekVisits;
  const {where}=window.__SF;
  const docs=await sfGet('outletVisits',[where('date','>=',ws)]);
  _weekVisits={ws,at:Date.now(),counts:RouteAccess.weekCounts(docs.map(d=>d.data()),ws,today)};
  return _weekVisits;
}

async function openNewOrder(preselectedOutletId=null,opts={}) {
  if(!isAdmin()) {
    const {where:wci}=window.__SF;
    const todayAttDocs=await sfGet('attendance',[wci('userId','==',CU.uid)]);
    const hasCheckedIn=todayAttDocs.some(d=>d.data().date===todayStr());
    if(!hasCheckedIn){
      showToast('You must check in first before placing an order.','warn');
      goPage('attendance');
      return;
    }
  }
  if(!allProducts.length || !allOutlets.length) await loadCachedData();
  if(!allProducts.length){showToast('No products yet. Add products first.','warn');return;}
  // Which routes and outlets this person may order for (js/route-access.js)
  const access=await _ocLoadAccess();
  if(preselectedOutletId&&!access.ids.has(preselectedOutletId)&&allOutlets.some(o=>o.id===preselectedOutletId)){_ocNotOpen(preselectedOutletId);return;}
  // Checked in at the outlet? (js/order-gate.js)
  _ordGate={phone:opts.phone||null};
  if(!opts.gated&&!_ordGateExempt()){
    const d=OrderGate.decide({mode:OrderGate.modeOf(await _loadVisitRules()),exempt:false,open:OutletVisits.current(),outletId:preselectedOutletId||'',visited:!!(preselectedOutletId&&OutletVisits.visitedToday(preselectedOutletId)),recent:preselectedOutletId?OutletVisits.visitedRecently(preselectedOutletId):''});
    // No outlet chosen yet: the route cards come first and ask per outlet.
    if(d.ask&&preselectedOutletId){_ordGateAsk(d);return;}
    if(d.go&&d.outletId&&access.ids.has(d.outletId))preselectedOutletId=d.outletId;
  }

  // Load stock from ERP inventory
  await _loadStock();

  ordItems=[];
  ordRequests=[];
  _ocDraft={};
  _ocDraftArmed=''; _ocSignReset(); _mustWhy={}; _mustLoad();
  VisitProof.warmUp(); // GPS ready by the time the order is saved
  // Promotions (js/promo-admin.js): the cart adds free goods and promotion prices.
  if(typeof PromoUI!=='undefined')PromoUI.load().then(_ocPromosLoaded);

  const routeSel=document.getElementById('ordRoute');
  if(routeSel){
    routeSel.innerHTML='<option value="">All Routes</option>'+
      allRoutes.map(r=>`<option value="${r.id}">${r.name}</option>`).join('');
  }

  // The outlets this person may order for (route cards: _ocRenderPick)
  window._ocAllOutlets=allOutlets.filter(o=>access.ids.has(o.id)&&(o.balanceStatus!=='pending'||!o.openingBalance));
  _ocPopulateOutlets('');
  _ocAcct=null;
  const _oi=document.getElementById('ocOutletInfo');if(_oi)_oi.innerHTML='';
  document.getElementById('ordDate').value=todayStr();
  document.getElementById('ordNotes').value='';
  { const dd=document.getElementById('ordDelDate'); if(dd){ dd.value=''; dd.min=todayStr(); } }
  { const u=document.getElementById('ordUrgent'); if(u){ u.checked=false; document.getElementById('ordUrgentWrap').style.display='none'; document.getElementById('ordUrgentReason').value=''; document.getElementById('ordUrgentBy').value=''; } }
  if(typeof vanSaleSetup==='function')vanSaleSetup();
  _ocQuick=''; _ocBought=new Set(); _ocLoadFavs();

  const oc=document.getElementById('orderCatalog');
  oc.style.display='flex';
  document.body.style.overflow='hidden';

  if(preselectedOutletId){
    const targetOutlet=allOutlets.find(o=>o.id===preselectedOutletId);
    if(targetOutlet){
      if(!_ocTodayList(access).some(x=>x.outlet.id===preselectedOutletId))_ocAddToday({outletId:preselectedOutletId});
      document.getElementById('ordOutlet').value=preselectedOutletId;
      document.getElementById('ocStep1').style.display='none';
      document.getElementById('ocStep2').style.display='flex';
      document.getElementById('ocStep3').style.display='none';
      document.getElementById('ocOutletLabel').textContent=targetOutlet.name;
      await _ocDraftCheck(preselectedOutletId);
      await _mustLoad();
      ocRenderCatalog();
      _ocRenderBanner();
      showToast(`📦 Order for ${targetOutlet.name}`,'info');
      return;
    }
  }

  document.getElementById('ocStep1').style.display='flex';
  document.getElementById('ocStep2').style.display='none';
  document.getElementById('ocStep3').style.display='none';
  _ocPick={route:null,q:'',mode:'today'};
  _ocShowPick(true);
  if(isAdmin())loadWeekVisits().then(()=>{if(document.getElementById('ocPick')?.style.display!=='none')_ocRenderPick();}).catch(e=>console.warn('[week visits]',e.message));
}

// ── Outlet account on the New Order screen: dues and last order ─────────────
// Logic: js/outlet-account.js. Loaded when an outlet is picked; shown in
// full under the outlet (step 1) and as one line above the products.
let _ocAcct = null; // { outletId, dues, last }
async function _ocLoadAccount(outletId) {
  if (_ocAcct && _ocAcct.outletId === outletId) return _ocAcct;
  const outlet = allOutlets.find(o => o.id === outletId) || {};
  const { where } = window.__SF;
  const [ordD, colD] = await Promise.all([
    sfGet('orders', [where('outletId', '==', outletId)]),
    sfGet('collections', [where('outletId', '==', outletId)]),
  ]);
  const orders = ordD.map(d => ({ _docId: d.id, ...d.data() }));
  const acct = { outletId,
    dues: OutletAccount.outletDues({ orders, collections: colD.map(d => d.data()), outlet, today: todayStr() }),
    overdue: OutletAccount.overdue({ orders, collections: colD.map(d => d.data()), outlet, today: todayStr() }),
    last: OutletAccount.lastOrder(orders),
    habit: (await loadPayHabits())[outletId] || null,
    promises: await loadMyPromises(),
    quiet: await loadQuietOutlets(),
    orders,
    bought: [...new Set(orders.filter(o => o.status !== 'Cancelled').flatMap(o => (o.items || []).map(i => i.pid || i.productId)).filter(Boolean))] };
  // Another outlet may have been picked while this one loaded.
  if (document.getElementById('ordOutlet')?.value === outletId) { _ocAcct = acct; _ocBought = new Set(acct.bought); }
  return acct;
}

function _ocDuesLine(d) {
  if (!(d.due > 0)) return '<span style="color:var(--grn);font-weight:700">✅ Nothing owed</span>';
  const late = d.unpaidDays != null && d.unpaidDays > 30;
  return `<span style="color:${late ? 'var(--red)' : 'var(--ylw)'};font-weight:700">🧾 Owes ${fmt(d.due)}</span>`
    + (d.unpaidDays != null ? ` <span style="color:var(--tx3)">· unpaid ${d.unpaidDays} day${d.unpaidDays === 1 ? '' : 's'}</span>` : '');
}

function _ocAccountHtml(a) {
  const d = a.dues, o = a.last;
  const chips = [['0–30 days', d.buckets.d0_30], ['31–60', d.buckets.d31_60], ['61–90', d.buckets.d61_90], ['90+', d.buckets.d90]]
    .filter(([, v]) => v > 0).map(([l, v], i) => `<span class="bdg ${i === 0 ? 'bdg-ylw' : 'bdg-red'}" style="font-size:10px">${l}: ${fmt(v)}</span>`).join(' ');
  const pay = d.lastPayment ? `Last payment ${fmt(d.lastPayment.amount)} on ${escH(d.lastPayment.date)}` : 'No payments yet';
  const credit = d.creditLimit > 0 ? ` · Credit limit ${fmt(d.creditLimit)}, <strong style="color:${d.available > 0 ? 'var(--grn)' : 'var(--red)'}">${fmt(d.available)} left</strong>` : '';
  const items = o ? o.items.slice(0, 3).map(it => escH(it.name || '')).join(', ') + (o.items.length > 3 ? ` +${o.items.length - 3} more` : '') : '';
  const stopO = allOutlets.find(x => x.id === a.outletId);
  const stopLine = stopO && stopO.supplyStopped ? `<div style="background:rgba(239,68,68,.12);border:1px solid var(--red);border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:12.5px;color:var(--red);font-weight:700">⛔ Supply stopped by Finance: ${escH(stopO.supplyStopReason || '—')}.<div style="font-weight:500;margin-top:2px">${isAdmin() ? 'A new order waits for approval.' : 'You cannot place an order. Collect payment, or ask Finance to release the outlet.'}</div></div>` : '';
  return `<div class="card" style="padding:12px;margin-bottom:12px">
      ${stopLine}<div style="font-size:13px">${_ocDuesLine(d)}</div>
      ${chips ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:6px">${chips}</div>` : ''}
      <div style="font-size:11px;color:var(--tx3);margin-top:6px">${pay}${credit}</div>
      ${a.habit && a.habit.level === 'slipping' ? `<div style="font-size:12px;color:var(--red);font-weight:700;margin-top:6px">⚠️ Paying later than usual: ${escH(payHabitText(a.habit))}.${a.habit.hold && !isAdmin() ? ' A new credit order waits for approval.' : ' Ask about payment before taking more on credit.'}</div>`
        : a.habit && a.habit.level === 'watch' ? `<div style="font-size:12px;color:var(--ylw);margin-top:6px">👀 Paying a bit later than usual: ${escH(payHabitText(a.habit))}.</div>` : ''}
      ${a.overdue ? `<div style="font-size:12px;color:var(--red);font-weight:700;margin-top:6px">⚠️ Overdue: ${fmt(a.overdue.overdueAmount)} past the ${escH(OutletAccount.termLabel(a.overdue.termDays))} (oldest ${a.overdue.overdueDays} days). ${isAdmin() ? '' : 'A new order waits for admin approval — collect payment first.'}</div>` : ''}
      ${quietLineHtml(a.outletId)}
      ${promiseLineHtml(a.outletId, d.due > 0)}
      ${d.due > 0 ? `<button class="btn btn-ghost btn-sm" style="margin-top:8px" onclick="closeOrderCatalog();openNewCollection('${escH(a.outletId)}')">💰 Collect payment</button>` : ''}
    </div>
    <div class="card" style="padding:12px;margin-bottom:12px">
      ${o ? `<div style="font-size:12px;font-weight:700">🔁 Last order <span style="font-weight:500;color:var(--tx3)">${escH(o.id || '')} · ${escH(o.date || '')}</span></div>
        <div style="font-size:11px;color:var(--tx2);margin:4px 0 8px">${o.items.length} product${o.items.length === 1 ? '' : 's'} · ${fmt(OutletAccount.amountDue(o))} — ${items}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" onclick="ocRepeatLastOrder()">🔁 Repeat this order</button>
          <button class="btn btn-ghost btn-sm" onclick="ocSuggestedOrder()">🛒 Suggested order</button>
        </div>`
      : '<div style="font-size:12px;color:var(--tx3)">🔁 No earlier orders for this outlet</div>'}
    </div>`;
}

async function ocOutletChanged() {
  const id = document.getElementById('ordOutlet')?.value || '';
  const box = document.getElementById('ocOutletInfo');
  _ocAcct = null;
  _ocLoadPL(id);
  if (!box) return;
  if (!id) { box.innerHTML = ''; return; }
  box.innerHTML = '<div style="font-size:12px;color:var(--tx3);padding:4px 0 12px">Loading the outlet\'s account…</div>';
  try {
    const a = await _ocLoadAccount(id);
    if (document.getElementById('ordOutlet')?.value === id) box.innerHTML = _ocAccountHtml(a);
  } catch (e) { box.innerHTML = ''; console.warn('[order] outlet account:', e.message); }
}

// One line above the products: dues, and Repeat while the cart is empty.
async function _ocRenderBanner() {
  const el = document.getElementById('ocOutletBanner');
  const id = document.getElementById('ordOutlet')?.value || '';
  if (!el) return;
  if (!id) { el.innerHTML = ''; return; }
  try {
    const a = await _ocLoadAccount(id);
    if (document.getElementById('ordOutlet')?.value !== id) return;
    el.innerHTML = `<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 14px;background:var(--s2);border-bottom:1px solid var(--bdr);font-size:12px">
      <span>${_ocDuesLine(a.dues)}</span>
      ${a.last && !ordItems.length ? `<span style="margin-left:auto;display:flex;gap:6px"><button class="btn btn-ghost btn-xs" onclick="ocSuggestedOrder()">🛒 Suggested</button><button class="btn btn-ghost btn-xs" onclick="ocRepeatLastOrder()">🔁 Repeat last order</button></span>` : ''}</div>`;
    ocUpdateCartBtn(); // the credit left on the running order bar
  } catch (e) { el.innerHTML = ''; }
}

// Fills the cart with the outlet's last order at today's prices.
async function ocRepeatLastOrder() {
  const id = document.getElementById('ordOutlet')?.value || '';
  if (!id) { showToast('Select an outlet first', 'warn'); return; }
  const [a] = await Promise.all([_ocLoadAccount(id), _ocLoadPL(id)]);
  if (!a.last) { showToast('No earlier order for this outlet', 'info'); return; }
  if ((ordItems.length || ordRequests.length) && !confirm('Replace the products already in the cart with the last order?')) return;
  const plan = OutletAccount.repeatPlan(a.last, pid => allProducts.find(p => p.id === pid), _ocIsOut);
  if (!_ocFillCart(id, plan)) { showToast('None of the last order\'s products are sold any more', 'warn'); return; }
  const notes = [`${ordItems.length} product${ordItems.length === 1 ? '' : 's'} added at today's prices`];
  if (plan.request.length) notes.push(`${plan.request.length} out of stock — requested`);
  if (plan.gone.length) notes.push(`not sold any more: ${plan.gone.join(', ')}`);
  showToast('🔁 ' + notes.join(' · ') + '. Check the quantities.', plan.gone.length || plan.request.length ? 'warn' : 'success');
}

// Puts a plan ({ add, request }) in the cart and opens it. False when empty.
function _ocFillCart(outletId, plan) {
  ordItems = []; ordRequests = []; _ocDraft = {};
  plan.add.forEach(x => _ocSetItem(x.product, x.ctnQty, x.pcsQty, null));
  plan.request.forEach(x => { const it = _ocBuildItem(x.product, x.ctnQty, x.pcsQty); if (it) ordRequests.push(_ocRequestLine(it)); });
  if (!ordItems.length && !ordRequests.length) return false;
  document.getElementById('ocOutletLabel').textContent = outletName(outletId);
  ['ocStep1', 'ocStep2'].forEach(s => { const el = document.getElementById(s); if (el) el.style.display = 'none'; });
  document.getElementById('ocStep3').style.display = 'flex';
  ocRenderCart(); ocUpdateCartBtn();
  return true;
}

// Suggested order: what the outlet usually buys, sized for the time since
// its last order (js/suggested-order.js). Products it stopped buying are
// named so the rep can ask about them.
async function ocSuggestedOrder() {
  const id = document.getElementById('ordOutlet')?.value || '';
  if (!id) { showToast('Select an outlet first', 'warn'); return; }
  const [a] = await Promise.all([_ocLoadAccount(id), _ocLoadPL(id)]);
  const plan = SuggestedOrder.plan(a.orders || [], { today: todayStr(), findProduct: pid => allProducts.find(p => p.id === pid), isOut: _ocIsOut });
  if (!plan.basis.orders) { showToast('No earlier orders for this outlet — nothing to suggest yet', 'info'); return; }
  if ((ordItems.length || ordRequests.length) && !confirm('Replace the products already in the cart with the suggested order?')) return;
  if (!_ocFillCart(id, plan)) { showToast('None of the products this outlet buys are sold any more', 'warn'); return; }
  const notes = [`${ordItems.length} product${ordItems.length === 1 ? '' : 's'} suggested`, SuggestedOrder.basisText(plan.basis)];
  if (plan.request.length) notes.push(`${plan.request.length} out of stock — requested`);
  if (plan.lapsed.length) notes.push(`stopped buying: ${plan.lapsed.slice(0, 3).map(x => x.name).join(', ')}${plan.lapsed.length > 3 ? ` +${plan.lapsed.length - 3}` : ''} — ask about them`);
  if (plan.gone.length) notes.push(`not sold any more: ${plan.gone.join(', ')}`);
  showToast('🛒 ' + notes.join(' · ') + '. Check the quantities.', plan.lapsed.length || plan.request.length || plan.gone.length ? 'warn' : 'success');
}

function _ocPopulateOutlets(routeId) {
  const outlets = routeId
    ? (window._ocAllOutlets||[]).filter(o=>o.routeId===routeId)
    : (window._ocAllOutlets||[]);
  const sel=document.getElementById('ordOutlet');
  if(sel) sel.innerHTML='<option value="">Select outlet...</option>'+
    outlets.map(o=>`<option value="${o.id}">${o.name}${o.route?' ('+o.route+')':''}</option>`).join('');
}

function ocFilterOutletsByRoute() {
  const routeId=document.getElementById('ordRoute')?.value||'';
  _ocPopulateOutlets(routeId);
  document.getElementById('ordOutlet').value='';
  ocOutletChanged();
}

function closeOrderCatalog(){
  document.getElementById('orderCatalog').style.display='none';
  document.body.style.overflow='';
}

async function ocGoProducts(){
  const outletId=document.getElementById('ordOutlet').value;
  if(!outletId){showToast('Select an outlet first','warn');return;}
  await _ocDraftCheck(outletId);
  await _mustLoad();
  await _ocLoadPriceSoon();
  const outName=outletName(outletId);
  document.getElementById('ocOutletLabel').textContent=outName;
  document.getElementById('ocStep1').style.display='none';
  document.getElementById('ocStep2').style.display='flex';
  const srch=document.getElementById('ocSearch');if(srch)srch.value='';
  _ocCatFilter='';
  const bar=document.getElementById('ocCatBar');if(bar)bar.style.display='flex';
  ocRenderCatalog();
  _ocRenderBanner();
  ocUpdateCartBtn();
}

function ocBack(){
  document.getElementById('ocStep2').style.display='none';
  document.getElementById('ocStep1').style.display='flex';
  // Back to the order form under the chosen outlet (or the route cards)
  const chosen=!!document.getElementById('ordOutlet')?.value;
  if(chosen)_ocChosenHtml();
  _ocShowPick(!chosen);
}

function ocGoCart(){
  const open=Object.keys(_ocDraft).filter(pid=>{const p=allProducts.find(x=>x.id===pid),d=_ocDraft[pid];return p&&_ocBuildItem(p,d.ctnQty,d.pcsQty);});
  if(open.length&&!confirm(`${open.length} product(s) have a quantity but were not added to the cart:\n\n${open.map(pid=>'• '+(allProducts.find(x=>x.id===pid)?.name||pid)).join('\n')}\n\nGo to the cart without them?`))return;
  document.getElementById('ocStep2').style.display='none';
  document.getElementById('ocStep3').style.display='flex';
  ocRenderCart();
}

function ocBackToProducts(){
  document.getElementById('ocStep3').style.display='none';
  document.getElementById('ocStep2').style.display='flex';
  const srch=document.getElementById('ocSearch');if(srch)srch.value='';
  _ocCatFilter='';
  const bar=document.getElementById('ocCatBar');if(bar)bar.style.display='flex';
  ocRenderCatalog();
  ocUpdateCartBtn();
  _ocRenderBanner();
}

let _ocCatFilter = ''; // category picked in the dropdown ('' = all)

function ocSetCat(cat) {
  _ocCatFilter = cat || '';
  const sel = document.getElementById('ocCatSel'); if (sel) sel.value = _ocCatFilter;
  ocSearchProducts();
  document.getElementById('ocProductList')?.scrollTo({ top: 0 });
}

// Barcodes and SKU of a product (one barcode, a list, or a carton barcode)
function _ocCodes(p){
  return [p.barcode,p.ctnBarcode,p.sku,...(Array.isArray(p.barcodes)?p.barcodes:[])].filter(Boolean).map(x=>String(x).trim().toLowerCase());
}
function ocSearchProducts() {
  const q = (document.getElementById('ocSearch')?.value || '').toLowerCase().trim();
  if (!q) { ocRenderCatalog(); return; }
  const matches = _ocSortStock(allProducts.filter(p =>
    (!_ocCatFilter || (p.category || 'Other') === _ocCatFilter) &&
    (p.name?.toLowerCase().includes(q) ||
     p.category?.toLowerCase().includes(q) ||
     p.unit?.toLowerCase().includes(q) ||
     _ocCodes(p).some(c=>c.includes(q)))
  ));
  const list = document.getElementById('ocProductList');
  list.innerHTML = matches.length
    ? (_ocSheetOn() ? _ocSheetHtml(matches, true) : `<div class="oc-prod-list" style="padding-top:4px">${matches.map(p => ocProductCard(p)).join('')}</div>`)
    : `<div style="text-align:center;padding:40px;color:var(--tx3)">No products found for "<strong>${q}</strong>"</div>`;
  const bar = document.getElementById('ocCatBar');
  if (bar) bar.style.display = q ? 'none' : 'flex';
  if (window._ocObserver) window._ocObserver.disconnect();
}

// Out of stock: switched off in Products, or none left in the ERP stock.
// Shown so reps know the range, but only as a request (see ordRequests).
function _ocIsOut(p){
  if(p.stockStatus==='out_of_stock')return true;
  const a=_availableQty(_getStock(p));
  return a!==null&&a<=0;
}
const _ocSortStock=list=>[...list].sort((a,b)=>_ocIsOut(a)-_ocIsOut(b));

// ── Favourites (this rep's, userPrefs/{uid}) and products this outlet bought before ──
let _ocFavs=null, _ocBought=new Set(), _ocQuick='';
async function _ocLoadFavs(){
  if(_ocFavs||!CU) return;
  try{ const s=await window.__SF.getDoc(rootDocRef('userPrefs',CU.uid)); _ocFavs=new Set((s.exists()&&s.data().favProducts)||[]); }
  catch(e){ _ocFavs=new Set(); }
}
async function ocToggleFav(pid){
  await _ocLoadFavs();
  if(_ocFavs.has(pid)) _ocFavs.delete(pid); else _ocFavs.add(pid);
  _ocRedrawCard(pid);
  try{ await window.__SF.setDoc(rootDocRef('userPrefs',CU.uid),{favProducts:[..._ocFavs].slice(0,300),updatedAt:new Date().toISOString()}); }
  catch(e){ showToast('Could not save favourite: '+e.message,'error'); }
}
function ocSetQuick(k){ _ocQuick=_ocQuick===k?'':k; const s=document.getElementById('ocSearch'); if(s) s.value=''; ocRenderCatalog(); }
// A scanned barcode: open that product on the order screen
function ocScanResult(raw){
  const code=String(raw||'').trim().toLowerCase();
  const p=allProducts.find(x=>_ocCodes(x).includes(code));
  const s=document.getElementById('ocSearch');
  if(!p){ if(s){s.value=raw;ocSearchProducts();} showToast('No product with barcode '+raw,'warn'); return; }
  _ocQuick=''; _ocCatFilter='';
  if(s){s.value=p.name;ocSearchProducts();}
  if(_ocSheetOn()){ const inp=document.querySelector(`#ocSh-${CSS.escape(p.id)} .oc-sh-in`); if(inp){inp.focus();inp.scrollIntoView({block:'center'});} return; }
  if(!_ocDraft[p.id]&&!(ordItems.find(x=>x.pid===p.id))) ocOpenDraft(p.id);
  document.getElementById('ocProd-'+p.id)?.scrollIntoView({block:'center'});
}

function ocRenderCatalog(){
  const available=_ocQuick==='fav'?allProducts.filter(p=>_ocFavs&&_ocFavs.has(p.id))
    :_ocQuick==='bought'?allProducts.filter(p=>_ocBought.has(p.id)):allProducts;
  const grouped={};
  _ocSortStock(available).forEach(p=>{
    const c=p.category||'Other';
    if(!grouped[c])grouped[c]=[];
    grouped[c].push(p);
  });
  const allCats=Object.keys(grouped).sort();
  if(_ocCatFilter&&!grouped[_ocCatFilter])_ocCatFilter='';
  const cats=_ocCatFilter?[_ocCatFilter]:allCats;

  const sel=document.getElementById('ocCatSel');
  if(sel){
    sel.innerHTML=`<option value="">All categories (${available.length})</option>`+
      allCats.map(c=>`<option value="${escH(c)}">${escH(c)} (${grouped[c].length})</option>`).join('');
    sel.value=_ocCatFilter;
  }

  const bar=document.getElementById('ocCatBar');
  bar.style.display='flex';
  bar.innerHTML=`<button class="oc-cat-pill${_ocQuick==='fav'?' active':''}" onclick="ocSetQuick('fav')">⭐ Favourites</button>`+
    (_ocBought.size?`<button class="oc-cat-pill${_ocQuick==='bought'?' active':''}" onclick="ocSetQuick('bought')">🔁 Bought before</button>`:'')+
    `<button class="oc-cat-pill${_ocCatFilter||_ocQuick?'':' active'}" id="ocCat-all" onclick="_ocQuick='';ocScrollToAll()">🏷️ All</button>`+
    allCats.map(c=>`<button class="oc-cat-pill${c===_ocCatFilter?' active':''}" id="ocCat-${CSS.escape(c)}" onclick="ocScrollToCat('${c.replace(/'/g,"\\'")}')">
      ${getCatEmoji(c)} ${c} <span style="font-size:10px;opacity:.6">${grouped[c].length}</span>
    </button>`).join('');

  const list=document.getElementById('ocProductList');
  _ocViewButtons();
  if(_ocQuick&&!available.length){
    list.innerHTML=`<div style="text-align:center;padding:40px;color:var(--tx3)">${_ocQuick==='fav'?'No favourites yet. Tap ☆ on a product to add it.':'This outlet has no earlier orders.'}</div>`;
    ocUpdateCartBtn(); return;
  }
  if(_ocSheetOn()){
    list.innerHTML=_ocSheetHtml(cats.flatMap(c=>grouped[c]), false);
  }else list.innerHTML=cats.map(cat=>`
    <div class="oc-cat-section" data-cat="${cat}" id="ocSec-${cat.replace(/\s+/g,'_')}">
      <div class="oc-cat-heading">${getCatEmoji(cat)} ${cat}</div>
      <div class="oc-prod-list">
        ${grouped[cat].map(p=>ocProductCard(p)).join('')}
      </div>
    </div>`).join('');

  ocUpdateCartBtn();

  if(window._ocObserver) window._ocObserver.disconnect();
  const sections=list.querySelectorAll('.oc-cat-section');
  window._ocObserver=new IntersectionObserver(entries=>{
    entries.forEach(e=>{
      if(e.isIntersecting){
        document.querySelectorAll('.oc-cat-pill').forEach(p=>p.classList.remove('active'));
        const id='ocCat-'+CSS.escape(e.target.dataset.cat);
        const pill=document.getElementById(id);
        if(pill){
          pill.classList.add('active');
          pill.scrollIntoView({behavior:'smooth',block:'nearest',inline:'center'});
        }
      }
    });
  },{root:list,threshold:0.3});
  sections.forEach(s=>window._ocObserver.observe(s));
}

// ── Product card: photo · name · price · category · + button. Tapping +
// opens CTN/PCS steppers and an item discount on the card; nothing goes
// into the cart until the rep presses "Add to cart". A product already in
// the cart shows its line, with Edit to change it.
let _ocDraft = {}; // pid → { ctnQty, pcsQty, discount: {type, value} } being entered

// Pieces per carton; products without one count a carton as 1 pcs.
function _ocCtnSize(p) { return Number(p.ctnSize ?? p.ctn_size) || 1; }

function ocProductCard(p){
  p = _ocP(p);
  const out = _ocIsOut(p);
  const item = (out ? ordRequests : ordItems).find(x=>x.pid===p.id);
  const draft = _ocDraft[p.id];
  const photo = p.photo
    ? `<img src="${escH(p.photo)}" alt="" loading="lazy"><button class="oc-zoom" onclick="event.stopPropagation();ocZoomPhoto('${p.id}')" aria-label="View photo">🔍</button>`
    : '<span class="oc-noimg">📦</span>';
  const ctnSz = p.ctnSize ?? p.ctn_size ?? 0;
  const ctnPr = p.ctnPrice ?? p.ctn_price ?? null;
  const stock = _getStock(p);
  const avail = _availableQty(stock);
  let stockTag = '';
  if (out) stockTag = '<span class="oc-stock out">Out of stock</span>';
  else if (avail !== null) {
    const cls = avail <= 0 ? 'out' : avail <= (stock.minStock || 5) ? 'low' : 'ok';
    stockTag = `<span class="oc-stock ${cls}">${avail <= 0 ? 'Out of stock' : avail + ' ' + escH(stock.unit || p.unit || 'pcs') + ' left'}</span>`;
  }
  const mainPrice = ctnSz > 0 && ctnPr ? ctnPr : p.price;
  const subPrice = ctnSz > 0 && ctnPr
    ? `<div class="oc-sub">${fmt(p.price)} / pcs · ${ctnSz} pcs per ctn</div>` : '';
  const action = draft ? ''
    : item ? `<button class="oc-incart${out ? ' oc-req' : ''}" onclick="ocOpenDraft('${p.id}')" aria-label="Edit ${escH(p.name)}">${out ? '🔔' : '✓'} ${escH(item.qtyDisplay)}<span>Edit</span></button>`
    : out ? `<button class="oc-reqbtn" onclick="ocOpenDraft('${p.id}')" aria-label="Request ${escH(p.name)} if restocked">🔔 Request</button>`
    : `<button class="oc-plus" onclick="ocOpenDraft('${p.id}')" aria-label="Add ${escH(p.name)}">+</button>`;
  return `<div class="oc-row${out ? ' oc-out' : ''}${item ? ' oc-in-cart' : ''}${draft ? ' oc-drafting' : ''}" id="ocProd-${p.id}">
    <div class="oc-row-main">
      <div class="oc-row-photo">${photo}</div>
      <div class="oc-row-info">
        <div class="oc-row-name">${escH(p.name)}${_mustBadge(p.id)}<button class="oc-fav" onclick="event.stopPropagation();ocToggleFav('${p.id}')" aria-label="Favourite" style="background:none;border:none;padding:0 0 0 6px;font-size:15px;cursor:pointer;color:${_ocFavs&&_ocFavs.has(p.id)?'var(--ylw)':'var(--tx3)'}">${_ocFavs&&_ocFavs.has(p.id)?'★':'☆'}</button></div>
        <div class="oc-row-price">${fmt(mainPrice)}${ctnSz > 0 && ctnPr ? '<span>/ctn</span>' : ''}</div>
        ${subPrice}
        <div class="oc-row-cat">${escH(p.category || '')} ${stockTag}</div>
        ${_ocPromoTag(p.id)}
        ${_ocPriceSoonTag(p.id)}
      </div>
      ${action}
    </div>
    ${draft ? (out ? _ocRequestEditor(p, draft, !!item) : _ocCardEditor(p, draft, !!item)) : ''}
  </div>`;
}

function _ocStepper(pid, unit, val, label) {
  return `<div class="oc-step">
    <span class="oc-step-lbl">${label}</span>
    <button onclick="ocStepQty('${pid}','${unit}',-1)" aria-label="Less ${label}">−</button>
    <input type="number" inputmode="numeric" min="0" value="${val || 0}" onchange="ocSetQty('${pid}','${unit}',this.value)" onfocus="this.select()">
    <button onclick="ocStepQty('${pid}','${unit}',1)" aria-label="More ${label}">+</button>
  </div>`;
}

function _ocCardEditor(p, draft, inCart) {
  const d = draft.discount || { type: '', value: 0 };
  const line = _ocBuildItem(p, draft.ctnQty, draft.pcsQty, d);
  return `<div class="oc-edit">
    <div class="oc-edit-qty">
      ${_ocStepper(p.id, 'ctn', draft.ctnQty, 'CTN')}
      ${_ocStepper(p.id, 'pcs', draft.pcsQty, 'PCS')}
    </div>
    <div class="oc-edit-disc">
      <select onchange="ocCardDiscType('${p.id}',this.value)" aria-label="Discount type">
        <option value="" ${!d.type ? 'selected' : ''}>No discount</option>
        <option value="percent" ${d.type === 'percent' ? 'selected' : ''}>Discount %</option>
        <option value="fixed" ${d.type === 'fixed' ? 'selected' : ''}>Discount RM</option>
      </select>
      <input type="number" min="0" step="0.01" inputmode="decimal" placeholder="0" value="${d.value || ''}" ${d.type ? '' : 'disabled'}
        oninput="ocCardDiscVal('${p.id}',this.value)" aria-label="Discount value">
    </div>
    <div class="oc-warn" id="ocWarn-${p.id}" hidden></div>
    <div class="oc-edit-total"><span id="ocSum-${p.id}"></span><strong id="ocLine-${p.id}"></strong></div>
    <div class="oc-edit-actions">
      ${inCart ? `<button class="oc-del" onclick="ocRemovePid('${p.id}')" aria-label="Remove from cart">🗑 Remove</button>` : ''}
      <button class="oc-cancel" onclick="ocCancelDraft('${p.id}')">Cancel</button>
      <button class="oc-addcart" id="ocAdd-${p.id}" onclick="ocAddToCart('${p.id}')" ${line ? '' : 'disabled'}>🛒 ${inCart ? 'Update cart' : 'Add to cart'}</button>
    </div>
  </div>`;
}

// Out-of-stock product: quantity only; not charged on this order.
function _ocRequestEditor(p, draft, inList) {
  return `<div class="oc-edit">
    <div class="oc-edit-qty">
      ${_ocStepper(p.id, 'ctn', draft.ctnQty, 'CTN')}
      ${_ocStepper(p.id, 'pcs', draft.pcsQty, 'PCS')}
    </div>
    <div class="oc-req-note">🔔 Out of stock — sent with the order as a <strong>request, not charged</strong>. The office adds it to the invoice if it is restocked.</div>
    <div class="oc-edit-total"><span id="ocSum-${p.id}"></span><strong id="ocLine-${p.id}"></strong></div>
    <div class="oc-edit-actions">
      ${inList ? `<button class="oc-del" onclick="ocRemovePid('${p.id}')" aria-label="Remove request">🗑 Remove</button>` : ''}
      <button class="oc-cancel" onclick="ocCancelDraft('${p.id}')">Cancel</button>
      <button class="oc-addcart oc-addreq" id="ocAdd-${p.id}" onclick="ocAddToCart('${p.id}')">🔔 ${inList ? 'Update request' : 'Add request'}</button>
    </div>
  </div>`;
}

function _ocLineText(item) {
  const gross = item._lineTotal ?? item.price * item.qty;
  const disc = item.discount?.amount || 0;
  return disc > 0 ? `<s>${fmt(gross)}</s> ${fmt(gross - disc)}` : fmt(gross);
}

// A cart line for a product and quantity (null when the quantity is 0).
function _ocBuildItem(p, ctnQty, pcsQty, discount) {
  p = _ocP(p);
  const raw = allProducts.find(x => x.id === p.id) || p; // catalog price, before the price list
  const size = _ocCtnSize(p);
  ctnQty = Math.max(0, Math.floor(ctnQty || 0));
  pcsQty = Math.max(0, Math.floor(pcsQty || 0));
  const totalPcs = ctnQty * size + pcsQty;
  if (totalPcs <= 0) return null;
  // A live % off promotion for this quantity: its price when it is lower
  // than the catalog / price-list price (the server checks the same).
  const promo = _ocPromoPct(raw.id, totalPcs);
  if (promo) {
    const rawCtn = raw.ctnPrice ?? raw.ctn_price ?? (raw.price * size);
    const ctn = p.ctnPrice ?? p.ctn_price ?? (p.price * size);
    p = { ...p, price: Math.min(p.price, Promotions.discounted(raw.price, promo.pct)),
      ctnPrice: Math.min(ctn, Promotions.discounted(rawCtn, promo.pct)) };
  }
  const ctnPr = p.ctnPrice ?? p.ctn_price ?? (p.price * size);
  const ctnTotal = ctnQty * ctnPr;
  const pcsTotal = pcsQty * p.price;
  const item = {
    pid: p.id, name: p.name, sku: p.sku || '',
    price: p.price, ctnPrice: ctnPr,
    ...(p.listPrice ? { priceList: p.listPrice.name } : {}),
    qty: totalPcs, ctnQty, pcsQty,
    ctnSize: size, unit: p.unit || 'pcs',
    qtyDisplay: ctnQty > 0 ? (pcsQty > 0 ? `${ctnQty}ctn+${pcsQty}pcs` : `${ctnQty}ctn`) : `${totalPcs}pcs`,
    _ctnTotal: ctnTotal, _pcsTotal: pcsTotal, _lineTotal: ctnTotal + pcsTotal,
  };
  if (promo) item.promo = { id: promo.promoId, name: promo.promoName, pct: promo.pct };
  if (discount && discount.type) item.discount = _ocDiscAmount(discount, item._lineTotal);
  return item;
}

// ── Promotions and free goods (js/promotions.js) ──
const _ocPromos = () => (typeof PromoUI !== 'undefined' && typeof Promotions !== 'undefined' ? PromoUI.list() : []);
function _ocPromoCtx() {
  return { date: document.getElementById('ordDate')?.value || todayStr(),
    outletId: document.getElementById('ordOutlet')?.value || '', zoneId: CU?.zoneId || '' };
}
function _ocPromoPct(pid, qty) {
  const promos = _ocPromos();
  if (!promos.length) return null;
  return Promotions.apply(promos, [{ pid, qty }], _ocPromoCtx()).pct[pid] || null;
}
// The free lines the cart's paid lines earn (worked out again on every change).
function _ocFreeItems(items = ordItems) {
  const promos = _ocPromos();
  if (!promos.length || !items.length) return [];
  const r = Promotions.apply(promos, items, _ocPromoCtx());
  return Promotions.freeLines(r.free, pid => allProducts.find(x => x.id === pid));
}
// ── Price changes coming (js/price-notice.js, stsb_price_changes) ──
let _ocPriceSoon={}, _ocPriceSoonAt=0;
async function _ocLoadPriceSoon(){
  if(typeof PriceNotice==='undefined'||Date.now()-_ocPriceSoonAt<10*60*1000)return;
  try{
    const SF=window.__SF;
    const snap=await SF.getDocs(SF.query(SF.collection(db(),'stsb_price_changes'),SF.where('status','==','scheduled')));
    _ocPriceSoon=PriceNotice.upcoming(snap.docs.map(d=>({id:d.id,...d.data()})),todayStr());
    _ocPriceSoonAt=Date.now();
  }catch(e){console.warn('[price changes]',e.message);}
}
function _ocPriceSoonTag(pid){
  const c=_ocPriceSoon[pid];
  return c?`<div class="oc-promo" style="background:rgba(245,158,11,.1);color:var(--amb)">${escH(PriceNotice.tag(c))}</div>`:'';
}
function _ocPromoTag(pid) {
  const promos = _ocPromos();
  if (!promos.length) return '';
  const live = Promotions.forProduct(promos, pid, _ocPromoCtx());
  return live.map(pr => `<div class="oc-promo">${pr.type === 'discount' ? '🏷️' : '🎁'} ${escH(Promotions.describe(pr, id => allProducts.find(x => x.id === id)))}</div>`).join('');
}
function _ocFreeHtml() {
  const free = _ocFreeItems();
  if (!free.length) return '';
  return `<div class="oc-free-box"><div class="oc-free-hd">🎁 Free goods (added by promotion)</div>` +
    free.map(f => `<div class="oc-free-row"><span>${escH(f.name)}<small>${escH(f.promoName)}</small></span><strong>${f.qty} pcs · FREE</strong></div>`).join('') + '</div>';
}
// Promotions arrived: cart lines take promotion prices; cards show the offers.
function _ocPromosLoaded() {
  if (!_ocPromos().length) return;
  ordItems.slice().forEach(it => { const p = allProducts.find(x => x.id === it.pid); if (p) _ocSetItem(p, it.ctnQty, it.pcsQty); });
  if (document.getElementById('ocStep2')?.style.display === 'flex' && typeof ocRenderCatalog === 'function') ocRenderCatalog();
  if (document.getElementById('ocStep3')?.style.display === 'flex' && typeof ocRenderCart === 'function') ocRenderCart();
}

// ── The outlet's own price list (js/price-lists.js, stsb_price_lists) ──
// Loaded when an outlet is picked; its lower prices replace the catalog
// price on the cards, the quick picker and the cart. The server checks the
// order against the same lists.
let _ocPL = { outletId: '', prices: {}, loading: '' };
function _ocP(p) {
  const PL = typeof PriceLists !== 'undefined' ? PriceLists : null;
  if (!p || !PL) return p;
  const id = document.getElementById('ordOutlet')?.value || '';
  if (_ocPL.outletId !== id && _ocPL.loading !== id) _ocLoadPL(id);
  return _ocPL.outletId === id ? PL.priced(p, _ocPL.prices) : p;
}
async function _ocLoadPL(id) {
  if (_ocPL.outletId === id) return;
  _ocPL.loading = id;
  let prices = {};
  if (id && typeof PriceLists !== 'undefined') {
    try {
      const docs = await sfGet('stsb_price_lists', [window.__SF.where('outletIds', 'array-contains', id)]);
      prices = PriceLists.pricesFor(docs.map(d => ({ id: d.id, ...d.data() })), id, allProducts);
    } catch (e) { console.warn('[order] price list:', e.message); }
  }
  if (_ocPL.loading !== id) return; // another outlet was picked meanwhile
  _ocPL = { outletId: id, prices, loading: '' };
  // Lines already in the cart take the outlet's prices; the products on screen too.
  ordItems.slice().forEach(it => { const p = allProducts.find(x => x.id === it.pid); if (p) _ocSetItem(p, it.ctnQty, it.pcsQty); });
  if (document.getElementById('ocStep2')?.style.display === 'flex' && typeof ocRenderCatalog === 'function') ocRenderCatalog();
  if (document.getElementById('ocStep3')?.style.display === 'flex' && typeof ocRenderCart === 'function') ocRenderCart();
  if (typeof ocUpdateCartBtn === 'function') ocUpdateCartBtn();
  const n = Object.keys(prices).length;
  if (n) showToast(`🏷️ ${n} product${n === 1 ? '' : 's'} at this customer's own price`, 'info');
}

// Puts a line in the cart (replacing that product's line), or removes it at 0.
function _ocSetItem(p, ctnQty, pcsQty, discount) {
  const idx = ordItems.findIndex(x => x.pid === p.id);
  const item = _ocBuildItem(p, ctnQty, pcsQty, discount !== undefined ? discount : ordItems[idx]?.discount);
  if (!item) { if (idx >= 0) ordItems.splice(idx, 1); return null; }
  if (idx >= 0) ordItems[idx] = item; else ordItems.push(item);
  return item;
}

function _ocDiscAmount(disc, lineTotal) {
  const value = Math.max(0, parseFloat(disc.value) || 0);
  let amount = 0;
  if (disc.type === 'percent') amount = Math.min(lineTotal, Math.min(value, 100) / 100 * lineTotal);
  else if (disc.type === 'fixed') amount = Math.min(lineTotal, value);
  return { type: disc.type || '', value, amount: Math.round(amount * 100) / 100 };
}

function _ocRedrawCard(pid) {
  const p = allProducts.find(x => x.id === pid);
  const el = document.getElementById('ocProd-' + pid);
  if (p && el && el.isConnected) el.outerHTML = ocProductCard(p);
  if (_ocDraft[pid]) _ocRefreshCard(pid);
  ocUpdateCartBtn();
}

// Updates the draft's totals in place, without rebuilding the card, so a
// tap on another control right after typing (change/blur first) still lands.
function _ocRefreshCard(pid) {
  const p = allProducts.find(x => x.id === pid), dr = _ocDraft[pid];
  if (!p || !dr) return;
  const it = _ocBuildItem(p, dr.ctnQty, dr.pcsQty, dr.discount);
  const set = (id, html) => { const e = document.getElementById(id + pid); if (e) e.innerHTML = html; };
  set('ocLine-', !it ? fmt(0) : _ocIsOut(p) ? 'not charged' : _ocLineText(it));
  set('ocSum-', it ? `1 ctn = ${_ocCtnSize(p)} pcs · total ${it.qty} pcs` : 'Enter a quantity');
  const avail = _availableQty(_getStock(p));
  const w = document.getElementById('ocWarn-' + pid);
  if (w && !_ocIsOut(p)) {
    w.hidden = !(it && avail !== null && it.qty > avail);
    w.textContent = w.hidden ? '' : `⚠️ Only ${avail} pcs in stock — the shortfall goes to back-order`;
  }
  const add = document.getElementById('ocAdd-' + pid);
  if (add) add.disabled = !it;
}

// + (or Edit): open the entry panel, starting from the cart line or 1 unit.
function ocOpenDraft(pid) {
  const p = allProducts.find(x => x.id === pid); if (!p) return;
  const it = (_ocIsOut(p) ? ordRequests : ordItems).find(x => x.pid === pid);
  _ocDraft[pid] = it
    ? { ctnQty: it.ctnQty || 0, pcsQty: it.pcsQty || 0, discount: it.discount ? { type: it.discount.type, value: it.discount.value } : { type: '', value: 0 } }
    : { ctnQty: _ocCtnSize(p) > 1 ? 1 : 0, pcsQty: _ocCtnSize(p) > 1 ? 0 : 1, discount: { type: '', value: 0 } };
  _ocRedrawCard(pid);
}

function ocStepQty(pid, unit, delta) {
  const dr = _ocDraft[pid]; if (!dr) return;
  if (unit === 'ctn') dr.ctnQty = Math.max(0, (dr.ctnQty || 0) + delta); else dr.pcsQty = Math.max(0, (dr.pcsQty || 0) + delta);
  const card = document.getElementById('ocProd-' + pid);
  const inp = card && card.querySelectorAll('.oc-step input')[unit === 'ctn' ? 0 : 1];
  if (inp) inp.value = unit === 'ctn' ? dr.ctnQty : dr.pcsQty;
  _ocRefreshCard(pid);
}

function ocSetQty(pid, unit, val) {
  const dr = _ocDraft[pid]; if (!dr) return;
  const n = Math.max(0, parseInt(val, 10) || 0);
  if (unit === 'ctn') dr.ctnQty = n; else dr.pcsQty = n;
  _ocRefreshCard(pid);
}

function ocCardDiscType(pid, type) {
  const dr = _ocDraft[pid]; if (!dr) return;
  dr.discount = { type, value: 0 };
  const inp = document.querySelector('#ocProd-' + pid + ' .oc-edit-disc input');
  if (inp) { inp.disabled = !type; inp.value = ''; if (type) inp.focus(); }
  _ocRefreshCard(pid);
}

function ocCardDiscVal(pid, val) {
  const dr = _ocDraft[pid]; if (!dr || !dr.discount?.type) return;
  dr.discount = { type: dr.discount.type, value: val };
  _ocRefreshCard(pid);
}

function ocAddToCart(pid) {
  const p = allProducts.find(x => x.id === pid), dr = _ocDraft[pid];
  if (!p || !dr) return;
  if (_ocIsOut(p)) {
    const i = ordRequests.findIndex(x => x.pid === pid);
    const it = _ocBuildItem(p, dr.ctnQty, dr.pcsQty);
    if (!it) { showToast('Enter a quantity in CTN or PCS', 'warn'); return; }
    const req = _ocRequestLine(it);
    if (i >= 0) ordRequests[i] = req; else ordRequests.push(req);
    delete _ocDraft[pid];
    _ocRedrawCard(pid);
    showToast(`${p.name} — ${it.qtyDisplay} requested 🔔 (not charged)`, 'success');
    return;
  }
  const wasIn = ordItems.some(x => x.pid === pid);
  const it = _ocSetItem(p, dr.ctnQty, dr.pcsQty, dr.discount);
  if (!it) { showToast('Enter a quantity in CTN or PCS', 'warn'); return; }
  delete _ocDraft[pid];
  _ocRedrawCard(pid);
  showToast(`${p.name} ${wasIn ? 'updated' : 'added'} — ${it.qtyDisplay} 🛒`, 'success');
}

function ocCancelDraft(pid) {
  delete _ocDraft[pid];
  _ocRedrawCard(pid);
}

// What is kept of a requested product: quantity and list prices for the office.
const _ocRequestLine = it => ({ pid: it.pid, name: it.name, sku: it.sku, unit: it.unit, ctnSize: it.ctnSize,
  ctnQty: it.ctnQty, pcsQty: it.pcsQty, qty: it.qty, qtyDisplay: it.qtyDisplay, price: it.price, ctnPrice: it.ctnPrice });

function ocRemovePid(pid) {
  const i = ordItems.findIndex(x => x.pid === pid);
  if (i >= 0) ordItems.splice(i, 1);
  const r = ordRequests.findIndex(x => x.pid === pid);
  if (r >= 0) ordRequests.splice(r, 1);
  delete _ocDraft[pid];
  _ocRedrawCard(pid);
}

function ocZoomPhoto(pid) {
  const p = allProducts.find(x => x.id === pid); if (!p?.photo) return;
  const ov = document.createElement('div');
  ov.className = 'oc-zoom-ov';
  ov.innerHTML = `<img src="${escH(p.photo)}" alt=""><div>${escH(p.name)}</div>`;
  ov.onclick = () => ov.remove();
  document.body.appendChild(ov);
}

function getCatEmoji(cat){
  const m={Grains:'🌾',Beverages:'🥤',Oils:'🫙',Staples:'🧂',Dairy:'🥛',Snacks:'🍿',
    Cleaning:'🧹',Personal:'🧴',Frozen:'❄️',Bakery:'🍞',Meat:'🥩',Produce:'🥬',Other:'📦'};
  for(const k of Object.keys(m)) if(cat.toLowerCase().includes(k.toLowerCase())) return m[k];
  return '📂';
}

function ocScrollToCat(cat){
  if(_ocCatFilter){ocSetCat(cat);return;}
  const id='ocSec-'+cat.replace(/\s+/g,'_');
  const el=document.getElementById(id);
  if(el)el.scrollIntoView({behavior:'smooth',block:'start'});
}

function ocScrollToAll(){
  if(_ocCatFilter){ocSetCat('');return;}
  document.getElementById('ocProductList').scrollTo({top:0,behavior:'smooth'});
}

function ocUpdateCartBtn(){
  const btn=document.getElementById('ocCartBtn');
  const lines=ordItems.length, reqs=ordRequests.length;
  document.getElementById('ocCartCount').textContent=lines+reqs;
  btn.style.display=lines||reqs?'inline-flex':'none';
  const bar=document.getElementById('ocBottomBar');
  if(!bar)return;
  // The running order bar: lines, cartons and pieces, total, free goods,
  // and the outlet's credit left after this order (js/order-sheet.js).
  const id=document.getElementById('ordOutlet')?.value||'';
  const d=_ocAcct&&_ocAcct.outletId===id?_ocAcct.dues:null;
  const S=OrderSheet.summary({items:ordItems,requests:ordRequests,free:_ocFreeItems(),credit:d?{limit:d.creditLimit,available:d.available}:null});
  bar.style.display=lines||reqs||_ocSheetOn()?'flex':'none';
  const t=document.getElementById('ocBarText');
  if(t)t.innerHTML=`<div>${escH(OrderSheet.summaryText(S,fmt))}</div>`
    +`<div class="oc-bar-sub">${[_mustBarHtml(),S.discount?`discount ${fmt(S.discount)}`:'',S.free?`🎁 ${S.free} pcs free`:'',S.requested?`🔔 ${S.requested} requested`:'',
      S.creditLimit?`<span style="color:${S.overCredit?'var(--red)':'var(--grn)'}">${S.overCredit?`⚠️ ${fmt(-S.creditLeft)} over the credit limit`:`credit left after this order ${fmt(S.creditLeft)}`}</span>`:''].filter(Boolean).join(' · ')}</div>`;
  const go=document.getElementById('ocBarGo');
  if(go)go.disabled=!(lines||reqs);
  _ocDraftSave();
}

// ── Quick order sheet (js/order-sheet.js): one compact row per product ──
// 📷 Grid / 📋 Sheet (remembered on this phone). In the sheet the rep types
// CTN and PCS straight into each row; a quantity is in the order at once
// (0 takes it out), and Next on the keyboard moves down the list. This
// outlet's usual products come first, with what it ordered last time and
// on average; the suggested quantity shows in grey until accepted.
let _ocView = (() => { try { return OrderSheet.viewOf(localStorage.getItem('stfm_oc_view')); } catch (e) { return 'grid'; } })();
let _ocSheetCtx = { outletId: '', hist: {}, sug: {}, loading: '' };
const _ocSheetOn = () => _ocView === 'sheet' && typeof OrderSheet !== 'undefined';
function ocSetView(v) {
  _ocView = OrderSheet.viewOf(v);
  try { localStorage.setItem('stfm_oc_view', _ocView); } catch (e) { /* private mode */ }
  _ocViewButtons();
  const q = document.getElementById('ocSearch')?.value.trim();
  if (q) ocSearchProducts(); else ocRenderCatalog();
}
function _ocViewButtons() {
  document.querySelectorAll('.oc-view-btn').forEach(b => b.classList.toggle('active', b.dataset.view === _ocView));
}
// The outlet's history and suggestions, loaded once per outlet.
function _ocSheetLoad() {
  const id = document.getElementById('ordOutlet')?.value || '';
  if (!id || _ocSheetCtx.outletId === id || _ocSheetCtx.loading === id) return;
  _ocSheetCtx.loading = id;
  _ocLoadAccount(id).then(a => {
    if (_ocSheetCtx.loading !== id) return;
    const orders = a.orders || [];
    let sug = {};
    try { sug = OrderSheet.suggestions(SuggestedOrder.plan(orders, { today: todayStr(), findProduct: pid => allProducts.find(p => p.id === pid), isOut: _ocIsOut })); } catch (e) { sug = {}; }
    _ocSheetCtx = { outletId: id, hist: OrderSheet.history(orders), sug, loading: '' };
    if (_ocSheetOn() && document.getElementById('ocStep2')?.style.display === 'flex') {
      const q = document.getElementById('ocSearch')?.value.trim();
      if (q) ocSearchProducts(); else ocRenderCatalog();
    }
  }).catch(e => { _ocSheetCtx.loading = ''; console.warn('[order sheet]', e.message); });
}
function _ocSheetLine(pid) {
  return ordItems.find(x => x.pid === pid) || ordRequests.find(x => x.pid === pid) || null;
}
function _ocSheetRow(p) {
  p = _ocP(p);
  const out = _ocIsOut(p), size = _ocCtnSize(p), line = _ocSheetLine(p.id);
  const id = document.getElementById('ordOutlet')?.value || '';
  const ctx = _ocSheetCtx.outletId === id ? _ocSheetCtx : { hist: {}, sug: {} };
  const h = ctx.hist[p.id], sug = ctx.sug[p.id];
  const ctnPr = p.ctnPrice ?? p.ctn_price ?? null;
  const avail = _availableQty(_getStock(p));
  const stock = out ? '<span class="oc-stock out">Out of stock</span>'
    : avail !== null ? `<span class="oc-stock ${avail <= (_getStock(p)?.minStock || 5) ? 'low' : 'ok'}">${avail} left</span>` : '';
  const price = size > 1 && ctnPr ? `${fmt(ctnPr)}/ctn · ${fmt(p.price)}/pcs` : `${fmt(p.price)}/pcs`;
  const hist = h ? `🔁 Last ${escH(OrderSheet.lastText(h.last, size))}${h.last.date ? ` <span>(${escH(h.last.date.slice(5))})</span>` : ''} · avg ${escH(OrderSheet.qtyText(h.avg, size))} · ${h.times}/${h.orders} orders` : '';
  const box = (unit, val, ph) => `<input type="number" inputmode="numeric" enterkeyhint="next" min="0" step="1" class="oc-sh-in" data-pid="${escH(p.id)}" data-unit="${unit}"
      value="${val || ''}" placeholder="${ph || ''}" aria-label="${unit.toUpperCase()} ${escH(p.name)}" onfocus="this.select()" onchange="ocSheetQty('${escH(p.id)}')" onkeydown="_ocSheetKey(event)">`;
  return `<div class="oc-sh-row${line ? ' in' : ''}${out ? ' out' : ''}" id="ocSh-${escH(p.id)}">
    <div class="oc-sh-info">
      <div class="oc-sh-name">${escH(p.name)}${_mustBadge(p.id)}</div>
      <div class="oc-sh-sub">${price}${size > 1 ? ` · ${size}/ctn` : ''} ${stock}</div>
      ${hist ? `<div class="oc-sh-hist">${hist}</div>` : ''}
      ${_ocPromos().length ? _ocPromoTag(p.id) : ''}
    </div>
    <div class="oc-sh-qty">
      ${size > 1 ? `<label><span>CTN</span>${box('ctn', line ? line.ctnQty : 0, sug && sug.ctnQty ? sug.ctnQty : '')}</label>` : '<label class="oc-sh-none"><span>CTN</span><i>—</i></label>'}
      <label><span>PCS</span>${box('pcs', line ? line.pcsQty : 0, sug && sug.pcsQty ? sug.pcsQty : '')}</label>
    </div>
    <div class="oc-sh-total" id="ocShT-${escH(p.id)}">${_ocSheetTotal(p, line)}</div>
  </div>`;
}
function _ocSheetTotal(p, line) {
  if (!line) return '';
  if (_ocIsOut(p)) return '<span class="oc-sh-req">🔔 requested</span>';
  const avail = _availableQty(_getStock(p));
  return `${_ocLineText(line)}${avail !== null && line.qty > avail ? `<div class="oc-sh-warn">⚠️ ${avail} in stock</div>` : ''}${line.discount?.amount ? '<div class="oc-sh-disc">discount</div>' : ''}`;
}
// The sheet for a list of products (grouped by usual / category unless searching).
function _ocSheetHtml(products, flat) {
  _ocSheetLoad();
  const id = document.getElementById('ordOutlet')?.value || '';
  const ctx = _ocSheetCtx.outletId === id ? _ocSheetCtx : { hist: {}, sug: {} };
  const sorted = OrderSheet.order(products, ctx.hist, _ocIsOut);
  const nSug = Object.keys(ctx.sug).filter(pid => !_ocSheetLine(pid) && allProducts.some(p => p.id === pid)).length;
  const tools = flat ? '' : `<div class="oc-sh-tools">${nSug ? `<button class="btn btn-ghost btn-sm" onclick="ocSheetUseSuggested()">🛒 Fill ${nSug} suggested</button>` : ''}
      <span>Type CTN / PCS: it is in the order at once · 0 takes it out · discounts in the cart</span></div>`;
  if (flat) return tools + `<div class="oc-sh">${sorted.map(_ocSheetRow).join('')}</div>`;
  const groups = [];
  const must = new Set(_mustList().map(x => x.pid));
  const mustP = sorted.filter(p => must.has(p.id));
  if (mustP.length) groups.push(['⭐ Must-sell', mustP, '__must']);
  const usual = sorted.filter(p => ctx.hist[p.id] && !must.has(p.id));
  if (usual.length) groups.push(['🔁 Usually ordered here', usual, '__usual']);
  const rest = sorted.filter(p => !ctx.hist[p.id] && !must.has(p.id));
  const byCat = {};
  rest.forEach(p => { const c = p.category || 'Other'; (byCat[c] = byCat[c] || []).push(p); });
  Object.keys(byCat).sort().forEach(c => groups.push([`${getCatEmoji(c)} ${c}`, byCat[c], c]));
  return tools + groups.map(([title, list, cat]) => `<div class="oc-cat-section" data-cat="${escH(cat)}" id="ocSec-${escH(String(cat).replace(/\s+/g, '_'))}">
      <div class="oc-cat-heading">${escH(title)} <span style="opacity:.6;font-size:11px">${list.length}</span></div>
      <div class="oc-sh">${list.map(_ocSheetRow).join('')}</div></div>`).join('');
}
// A box changed: the product's line is set from both boxes (0 and 0 removes it).
function ocSheetQty(pid) {
  const p = allProducts.find(x => x.id === pid); if (!p) return;
  const row = document.getElementById('ocSh-' + pid); if (!row) return;
  const val = u => OrderSheet.cleanQty(row.querySelector(`input[data-unit="${u}"]`)?.value);
  const ctn = _ocCtnSize(p) > 1 ? val('ctn') : 0, pcs = val('pcs');
  delete _ocDraft[pid];
  if (_ocIsOut(p)) {
    const i = ordRequests.findIndex(x => x.pid === pid);
    const it = _ocBuildItem(p, ctn, pcs);
    if (!it) { if (i >= 0) ordRequests.splice(i, 1); }
    else if (i >= 0) ordRequests[i] = _ocRequestLine(it); else ordRequests.push(_ocRequestLine(it));
  } else _ocSetItem(p, ctn, pcs);
  const line = _ocSheetLine(pid);
  row.classList.toggle('in', !!line);
  const t = document.getElementById('ocShT-' + pid); if (t) t.innerHTML = _ocSheetTotal(_ocP(p), line);
  ocUpdateCartBtn();
}
// Enter / Next: the next box down the sheet.
function _ocSheetKey(e) {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const all = [...document.querySelectorAll('#ocProductList .oc-sh-in')];
  const i = all.indexOf(e.target);
  e.target.dispatchEvent(new Event('change'));
  const next = all[i + 1];
  if (next) { next.focus(); next.scrollIntoView({ block: 'center', behavior: 'smooth' }); } else e.target.blur();
}
// Every suggested quantity not typed yet goes into the order.
function ocSheetUseSuggested() {
  const id = document.getElementById('ordOutlet')?.value || '';
  if (_ocSheetCtx.outletId !== id) return;
  let n = 0;
  Object.entries(_ocSheetCtx.sug).forEach(([pid, q]) => {
    if (_ocSheetLine(pid)) return;
    const p = allProducts.find(x => x.id === pid); if (!p || _ocIsOut(p)) return;
    if (_ocSetItem(p, q.ctnQty, q.pcsQty)) n++;
  });
  showToast(n ? `🛒 ${n} suggested product${n === 1 ? '' : 's'} added — check the quantities` : 'Nothing to add', n ? 'success' : 'info');
  ocRenderCatalog();
}

// ── Quantity Picker ──────────────────────────────────────────────────────────
function openQtyPicker(pid){
  const p=_ocP(allProducts.find(x=>x.id===pid));
  if(!p)return;
  qpProduct=p;

  const existing=ordItems.find(x=>x.pid===pid);
  if(existing){
    qpCtnQty = existing.ctnQty || 0;
    qpPcsQty = existing.pcsQty || existing.qty || 0;
  } else {
    qpCtnQty = 0;
    qpPcsQty = 0;
  }

  const photo=document.getElementById('qpPhoto');
  photo.innerHTML=p.photo?`<img src="${p.photo}" style="width:100%;height:100%;object-fit:cover;border-radius:10px">`:'📦';
  document.getElementById('qpName').textContent=p.name;

  // Show CTN option only if ctnSize defined
  const hasCtn = p.ctnSize > 0;
  document.getElementById('qpUnitRow').style.display = hasCtn ? 'flex' : 'none';
  document.getElementById('qpUnitNote').textContent = hasCtn ? `1 CTN = ${p.ctnSize} pcs` : '';

  // ── Stock info in picker: ERP + app-level pcs/ctn ──
  const stock = _getStock(p);
  const avail = _availableQty(stock);
  // App-level stock
  const appQty  = p.stockQty ?? p.stock_qty ?? null;
  const ctnSz   = p.ctnSize  ?? p.ctn_size  ?? 0;
  const ctnPr   = p.ctnPrice ?? p.ctn_price ?? null;
  const appCtns = (appQty !== null && ctnSz > 0) ? Math.floor(appQty / ctnSz) : null;
  const stockInfoEl = document.getElementById('qpStockInfo');
  if (stockInfoEl) {
    const parts = [];
    if (avail !== null) {
      // ERP source
      const color = avail <= 0 ? 'var(--red)' : avail <= (stock.minStock || 5) ? 'var(--ylw)' : 'var(--grn)';
      parts.push(`<span style="color:${color};font-weight:600">📦 ERP: ${avail} ${stock.unit||p.unit||'pcs'} avail</span>`);
    }
    if (appQty !== null) {
      // App source
      const appColor = appQty <= 0 ? 'var(--red)' : 'var(--grn)';
      parts.push(`<span style="color:${appColor}">App: ${appQty} pcs${appCtns !== null ? ' / '+appCtns+' ctn' : ''}</span>`);
    }
    if (ctnPr && ctnSz) {
      parts.push(`<span style="color:var(--tx2)">Ctn price: ${fmt(ctnPr)} (${ctnSz} pcs)</span>`);
    }
    if (parts.length) {
      stockInfoEl.innerHTML = `<div style="font-size:11px;display:flex;flex-wrap:wrap;gap:8px">${parts.join('')}</div>`;
      stockInfoEl.style.display = '';
    } else {
      stockInfoEl.style.display = 'none';
    }
  }

  qpRender();

  const m=document.getElementById('mQtyPicker');
  m.style.display='flex';
  document.body.style.overflow='hidden';
}

function closeQtyPicker(){
  document.getElementById('mQtyPicker').style.display='none';
  document.body.style.overflow='hidden';
}

// Called when CTN input changes
function qpCtnInput(val){
  qpCtnQty = Math.max(0, parseInt(val)||0);
  qpRender();
}

// Called when PCS input changes
function qpPcsInput(val){
  qpPcsQty = Math.max(0, parseInt(val)||0);
  qpRender();
}

function qpRender(){
  const p = qpProduct; if(!p) return;
  const hasCtn = p.ctnSize > 0;

  // Update input values
  const ctnInp = document.getElementById('qpCtnQty');
  const pcsInp = document.getElementById('qpPcsQty');
  if (ctnInp) ctnInp.value = qpCtnQty || '';
  if (pcsInp) pcsInp.value = qpPcsQty || '';

  // Total pcs = (ctn × ctnSize) + extra pcs
  const totalPcs = hasCtn ? (qpCtnQty * (p.ctnSize||1)) + qpPcsQty : qpPcsQty;
  const totalPrice = totalPcs * p.price;

  // Display breakdown
  const breakdown = hasCtn && qpCtnQty > 0
    ? `${qpCtnQty} CTN${qpPcsQty > 0 ? ` + ${qpPcsQty} pcs` : ''} = ${totalPcs} pcs total`
    : `${totalPcs} pcs`;

  const subtotalEl = document.getElementById('qpSubtotal');
  if (subtotalEl) subtotalEl.textContent = `${breakdown} · Total: ${fmt(totalPrice)}`;

  // Price display — use product's ctnPrice if set, else calculate
  const priceEl = document.getElementById('qpPrice');
  if (priceEl) {
    const ctnPrDisplay = p.ctnPrice ?? p.ctn_price ?? (p.price * (p.ctnSize||1));
    if (hasCtn && p.ctnSize) {
      priceEl.textContent = `${fmt(p.price)}/pcs · ${fmt(ctnPrDisplay)}/ctn`;
    } else {
      priceEl.textContent = `${fmt(p.price)}/pcs`;
    }
  }
}

// Legacy step buttons (kept for pcs quick +/-)
function qpStep(delta){
  qpPcsQty = Math.max(0, qpPcsQty + delta);
  qpRender();
}

function qpAddToCart(){
  const p = qpProduct; if(!p) return;
  const hasCtn = p.ctnSize > 0;
  const totalPcs = hasCtn ? (qpCtnQty * (p.ctnSize||1)) + qpPcsQty : qpPcsQty;

  if(totalPcs <= 0){
    showToast('Enter qty in CTN or PCS','warn');
    return;
  }

  // Check stock availability (ERP first, then app-level)
  const stock = _getStock(p);
  const avail = _availableQty(stock);
  if (avail !== null && totalPcs > avail) {
    const ok = confirm(`⚠️ Only ${avail} pcs available in ERP stock.\nYou are ordering ${totalPcs} pcs.\n\nProceed? ERP will handle the shortfall.`);
    if (!ok) return;
  } else {
    // App-level check
    const appQty = p.stockQty ?? p.stock_qty ?? null;
    if (appQty !== null && totalPcs > appQty) {
      const ok = confirm(`⚠️ Only ${appQty} pcs available in stock.\nYou are ordering ${totalPcs} pcs.\n\nProceed anyway?`);
      if (!ok) return;
    }
  }

  // Calculate correct price: ctn rows use ctnPrice, pcs rows use price
  const ctnPr = p.ctnPrice ?? p.ctn_price ?? (p.price * (p.ctnSize||1));
  const ctnTotal  = hasCtn ? qpCtnQty * ctnPr : 0;
  const pcsTotal  = qpPcsQty * p.price;
  const totalPrice = ctnTotal + pcsTotal;

  let qtyDisplay;
  if (hasCtn && qpCtnQty > 0) {
    qtyDisplay = qpPcsQty > 0 ? `${qpCtnQty}ctn+${qpPcsQty}pcs` : `${qpCtnQty}ctn`;
  } else {
    qtyDisplay = `${totalPcs}pcs`;
  }

  // Same line as the product cards make (price list, promotion price).
  _ocSetItem(p, hasCtn ? qpCtnQty : 0, qpPcsQty);

  closeQtyPicker();

  const cardEl = document.getElementById('ocProd-'+p.id);
  if(cardEl){
    const existing = cardEl.querySelector('.oc-cart-badge');
    const badge = document.createElement('div');
    badge.className = 'oc-cart-badge';
    badge.textContent = qtyDisplay;
    if(existing) existing.replaceWith(badge); else cardEl.prepend(badge);
    cardEl.classList.add('oc-in-cart');
  }
  ocUpdateCartBtn();
  showToast(`${p.name} added — ${qtyDisplay} 🛒`, 'success');
}

// ── Cart Review ──────────────────────────────────────────────────────────────
function _ocRequestsHtml(){
  if(!ordRequests.length)return '';
  return `<div class="oc-req-box">
    <div class="oc-req-head">🔔 Requested if restocked <span>not charged · the office adds them to the invoice when in stock</span></div>
    ${ordRequests.map(r=>`<div class="oc-req-line"><div style="flex:1;min-width:0"><div style="font-weight:600;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escH(r.name)}</div>
      <div style="font-size:11px;color:var(--tx3)">${escH(r.qtyDisplay)} · list ${fmt(r.price)}/pcs</div></div>
      <button onclick="ocRemoveRequest('${r.pid}')" aria-label="Remove request" style="background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.2);border-radius:6px;padding:5px 9px;color:var(--red);font-size:12px;cursor:pointer">🗑</button></div>`).join('')}
  </div>`;
}
function ocRemoveRequest(pid){
  const r=ordRequests.findIndex(x=>x.pid===pid); if(r>=0)ordRequests.splice(r,1);
  ocRenderCart(); ocUpdateCartBtn();
}

function ocRenderCart(){
  const list=document.getElementById('ocCartList');
  if(!ordItems.length){
    list.innerHTML=(ordRequests.length?'<div style="text-align:center;padding:24px 10px;color:var(--ylw);font-size:13px">Add at least one in-stock product to place the order — requests go with an order.</div>':'<div style="text-align:center;padding:40px;color:var(--tx3)">🛒 Cart is empty</div>')+_ocRequestsHtml();
    document.getElementById('ocCartTotal').textContent=fmt(0);
    document.getElementById('ocSubtotalAmt').textContent=fmt(0);
    return;
  }
  list.innerHTML=ordItems.map((item,i)=>{
    const p=allProducts.find(x=>x.id===item.pid)||{};
    const photo=p.photo?`<img src="${p.photo}" style="width:100%;height:100%;object-fit:cover;border-radius:8px">`:'📦';
    const disc=item.discount||{type:'',value:0,amount:0};
    return`<div style="padding:12px;background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);margin-bottom:10px">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px">
        <div style="width:48px;height:48px;border-radius:8px;background:var(--s2);display:flex;align-items:center;justify-content:center;font-size:22px;flex-shrink:0;overflow:hidden">${photo}</div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${item.name}</div>
          <div id="ocCartPrice-${i}">${_ocCartPriceHtml(item)}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:5px;align-items:center">
          <button onclick="ocEditItem(${i})" style="background:var(--s2);border:1px solid var(--bdr);border-radius:6px;padding:5px 9px;color:var(--tx2);font-size:12px;cursor:pointer">✏️</button>
          <button onclick="ocRemoveItem(${i})" style="background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.2);border-radius:6px;padding:5px 9px;color:var(--red);font-size:12px;cursor:pointer">🗑</button>
        </div>
      </div>
      <!-- Per-item discount -->
      <div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:8px 10px">
        <div style="font-size:11px;font-weight:600;color:var(--tx2);margin-bottom:6px">🏷️ Discount for this item</div>
        <div style="display:flex;gap:6px;align-items:center">
          <select onchange="ocItemDiscountType(${i},this.value)" style="flex:0 0 105px;background:var(--s3);border:1px solid var(--bdr);border-radius:var(--r2);color:var(--tx);font-size:11px;padding:5px 7px;cursor:pointer">
            <option value="" ${!disc.type?'selected':''}>No Discount</option>
            <option value="percent" ${disc.type==='percent'?'selected':''}>% Percent</option>
            <option value="fixed" ${disc.type==='fixed'?'selected':''}>RM Fixed</option>
          </select>
          <input type="number" min="0" step="0.01" placeholder="0"
            value="${disc.value||''}"
            ${!disc.type?'disabled':''}
            id="itemDiscVal-${i}"
            oninput="ocItemDiscountValue(${i},this.value)"
            style="flex:1;background:var(--s3);border:1px solid var(--bdr);border-radius:var(--r2);color:var(--tx);font-size:11px;padding:5px 7px;outline:none">
        </div>
      </div>
    </div>`;
  }).join('')+_ocFreeHtml()+_ocRequestsHtml()+_ocReviewFoot();
  list.insertAdjacentHTML('afterbegin',_ocReviewHead());
  ocUpdateCartTotals();
}

// A cart line's price, with the salesman's discount beside it:
//   3pcs × RM 20.00
//   🏷️ 10% off  −RM 6.00 · RM 18.00/pcs   (needs admin approval)
//   RM 60.00 (struck)  RM 54.00
function _ocCartPriceHtml(item){
  const gross=item._lineTotal??item.price*item.qty;
  const d=item.discount||{};
  const amt=Number(d.amount)||0;
  const head=`<div style="font-size:11px;color:var(--tx3)">${escH(String(item.qtyDisplay||item.qty))} × ${fmt(item.price)}${item.ctnQty>0&&item.ctnPrice?` <span style="white-space:nowrap">(ctn ${fmt(item.ctnPrice)})</span>`:''}</div>`+
    (item.promo?`<div style="font-size:10px;color:var(--grn)">🏷️ ${escH(item.promo.name)} · ${item.promo.pct}% off</div>`:'');
  if(!(amt>0))return head+`<div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:700;color:var(--acc)">${fmt(gross)}</div>`;
  const net=Math.max(0,gross-amt);
  const per=item.qty>0?net/item.qty:null;
  const basis=d.type==='percent'?`${Number(d.value)||0}% off`:`${fmt(Number(d.value)||amt)} off`;
  return head+`<div style="display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin:3px 0;font-size:11px">
      <span class="bdg bdg-ylw" style="font-size:10px">🏷️ ${escH(basis)}</span>
      <span style="color:var(--red);font-weight:700">−${fmt(amt)}</span>
      ${per!=null?`<span style="color:var(--tx2)">· ${fmt(per)}/pcs</span>`:''}
      <span style="color:var(--tx3);font-size:10px">needs admin approval</span></div>
    <div style="font-family:'Syne',sans-serif;font-weight:700"><span style="font-size:12px;color:var(--tx3);text-decoration:line-through">${fmt(gross)}</span> <span style="font-size:14px;color:var(--acc)">${fmt(net)}</span></div>`;
}
function _ocRefreshCartPrice(idx){
  const el=document.getElementById('ocCartPrice-'+idx);
  if(el&&ordItems[idx])el.innerHTML=_ocCartPriceHtml(ordItems[idx]);
}

function ocItemDiscountType(idx,type){
  if(!ordItems[idx])return;
  if(!type){ordItems[idx].discount={type:'',value:0,amount:0};}
  else{ordItems[idx].discount={type,value:0,amount:0};}
  const inp=document.getElementById(`itemDiscVal-${idx}`);
  if(inp){inp.disabled=!type;inp.value='';}
  _ocRefreshCartPrice(idx);
  ocUpdateCartTotals();
}

function ocItemDiscountValue(idx,val){
  if(!ordItems[idx])return;
  const disc=ordItems[idx].discount||{type:'',value:0,amount:0};
  ordItems[idx].discount=_ocDiscAmount({type:disc.type,value:val},ordItems[idx]._lineTotal??ordItems[idx].price*ordItems[idx].qty);
  _ocRefreshCartPrice(idx);
  ocUpdateCartTotals();
}

function ocUpdateCartTotals(){
  // Use pre-calculated _lineTotal (ctn-aware) when available, else fallback to price*qty
  const subtotal=ordItems.reduce((s,x)=>s+(x._lineTotal??x.price*x.qty),0);
  const totalDiscount=ordItems.reduce((s,x)=>s+(x.discount?.amount||0),0);
  const finalTotal=Math.max(0,subtotal-totalDiscount);
  const subtotalEl=document.getElementById('ocSubtotalAmt');
  const discRow=document.getElementById('ocDiscountRow');
  const discAmt=document.getElementById('ocDiscountAmt');
  const totalEl=document.getElementById('ocCartTotal');
  if(subtotalEl)subtotalEl.textContent=fmt(subtotal);
  if(totalDiscount>0){
    if(discRow)discRow.style.display='flex';
    if(discAmt)discAmt.textContent='−'+fmt(totalDiscount);
  } else {
    if(discRow)discRow.style.display='none';
  }
  if(totalEl)totalEl.textContent=fmt(finalTotal);
  if(_ocSign.fp)_ocSignRefresh();
  _ocDraftSave();
}

function ocEditItem(i){
  const item=ordItems[i];
  if(!item)return;
  ocBackToProducts();
  ocOpenDraft(item.pid);
  setTimeout(()=>document.getElementById('ocProd-'+item.pid)?.scrollIntoView({behavior:'smooth',block:'center'}),100);
}

function ocRemoveItem(i){
  const item=ordItems[i];
  ordItems.splice(i,1);
  const cardEl=document.getElementById('ocProd-'+item.pid);
  if(cardEl){
    cardEl.querySelector('.oc-cart-badge')?.remove();
    cardEl.classList.remove('oc-in-cart');
  }
  ocRenderCart();
  ocUpdateCartBtn();
}


// ═══════════════ MUST-SELL ITEMS (js/must-sell.js) ═══════════════
// config/mustSell, set by admins (⭐ Must-sell on Products, js/must-sell-ui.js).
// New Order marks them, counts them on the running bar and asks about the
// missing ones on the review; the order keeps mustSell for the ERP report.
let _mustCfg=null, _mustAt=0, _mustWhy={};
async function _mustLoad(force){
  if(typeof MustSell==='undefined')return null;
  if(!force&&_mustCfg&&Date.now()-_mustAt<5*60*1000)return _mustCfg;
  try{
    const d=await window.__SF.getDoc(window.__SF.doc(window.__SF.db,'config','mustSell'));
    _mustCfg=MustSell.clean(d.exists()?d.data():{});_mustAt=Date.now();
  }catch(e){console.warn('[must-sell]',e.message);_mustCfg=_mustCfg||{items:[]};}
  return _mustCfg;
}
function _mustList(){
  if(typeof MustSell==='undefined'||!_mustCfg)return[];
  const id=document.getElementById('ordOutlet')?.value||'';
  const o=allOutlets.find(x=>x.id===id);
  if(!o)return[];
  const date=document.getElementById('ordDate')?.value||todayStr();
  return MustSell.forOutlet(_mustCfg,o,date).filter(it=>allProducts.some(p=>p.id===it.pid))
    .map(it=>({...it,name:(allProducts.find(p=>p.id===it.pid)||{}).name||it.name}));
}
function _mustSt(){return typeof MustSell==='undefined'?null:MustSell.status(_mustList(),ordItems,ordRequests);}
function _mustBadge(pid){
  const it=_mustList().find(x=>x.pid===pid);
  return it?` <span class="oc-must" title="${escH(it.note||'Must-sell for this outlet')}">⭐ Must-sell${it.minQty>1?' · min '+it.minQty:''}</span>`:'';
}
function _mustBarHtml(){
  const st=_mustSt();
  if(!st||!st.total)return'';
  return`<span style="color:${st.met===st.total?'var(--grn)':'var(--ylw)'}">${escH(MustSell.barText(st))}</span>`;
}
// The review: what is missing, with Add and why it is skipped.
function _mustReviewHtml(){
  const st=_mustSt();
  if(!st||!st.total)return'';
  if(!st.missing.length)return`<div class="card oc-must-box ok">⭐ All ${st.total} must-sell item${st.total===1?'':'s'} are in this order</div>`;
  const opts=r=>`<option value="">Why not?</option>`+Object.entries(MustSell.REASONS).map(([k,l])=>`<option value="${k}"${_mustWhy[r.pid]===k?' selected':''}>${escH(l)}</option>`).join('');
  return`<div class="card oc-must-box">
    <div style="font-weight:700;font-size:13px;margin-bottom:4px">⭐ Must-sell: ${st.met} of ${st.total} in this order</div>
    ${st.missing.map(r=>`<div class="oc-must-row"><div style="flex:1;min-width:0"><div style="font-weight:600;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escH(r.name)}</div>
      <div style="font-size:11px;color:var(--tx3)">${r.qty?`${r.qty} pcs in the order · needs ${r.min}`:`at least ${r.min} pcs`}</div></div>
      <button class="btn btn-primary btn-xs" onclick="ocMustAdd('${escH(r.pid)}')">+ Add</button>
      <select class="finp" onchange="_mustWhy['${escH(r.pid)}']=this.value" aria-label="Why not ${escH(r.name)}">${opts(r)}</select></div>`).join('')}
  </div>`;
}
function ocMustAdd(pid){
  const p=allProducts.find(x=>x.id===pid);if(!p)return;
  const it=_mustList().find(x=>x.pid===pid)||{minQty:1};
  const cur=ordItems.find(x=>x.pid===pid);
  const min=Math.max(it.minQty||1,1);
  if(_ocIsOut(p)){
    const line=_ocBuildItem(p,0,min);
    if(line&&!ordRequests.some(x=>x.pid===pid))ordRequests.push(_ocRequestLine(line));
    showToast(`${p.name} is out of stock — requested 🔔`,'warn');
  }else{
    // Enough pieces for the minimum, keeping cartons already in the order.
    const size=_ocCtnSize(p);
    const ctn=cur?cur.ctnQty:0, pcs=Math.max(cur?cur.pcsQty:0,min-ctn*size);
    _ocSetItem(p,ctn,pcs);
    showToast(`⭐ ${p.name} added`,'success');
  }
  delete _mustWhy[pid];
  ocRenderCart();ocUpdateCartBtn();
}

// ═══════════════ ORDER DRAFTS, REVIEW, SIGN-OFF, PROFORMA ═══════════════
// js/order-draft.js. Every change to an order is kept on this phone, one
// draft per outlet (stfm_oc_drafts_<uid>), so a closed app or a flat phone
// loses nothing: picking the outlet again offers to continue. Drafts keep
// quantities and the rep's discounts; prices come from today's catalog.
let _ocDraftArmed='';   // the outlet whose draft is being kept (checked first)
let _ocDraftTimer=null;
let _ocDraftAuto='';    // Continue tapped on the picker: no second question
const _ocDraftOn=()=>typeof OrderDraft!=='undefined'&&!!(CU&&CU.uid);
function _ocDraftStore(){try{return OrderDraft.load(localStorage.getItem(OrderDraft.key(CU.uid)));}catch(e){return{drafts:{}};}}
function _ocDraftWrite(st){try{localStorage.setItem(OrderDraft.key(CU.uid),JSON.stringify(st));}catch(e){console.warn('[draft]',e.message);}}
function _ocDraftNow(){
  const id=document.getElementById('ordOutlet')?.value||'';
  return OrderDraft.make({outletId:id,outletName:outletName(id),items:ordItems,requests:ordRequests,
    notes:document.getElementById('ordNotes')?.value||'',deliveryDate:document.getElementById('ordDelDate')?.value||'',
    vanSale:typeof vanSaleChecked==='function'&&vanSaleChecked()});
}
function _ocDraftSaveNow(){
  clearTimeout(_ocDraftTimer);_ocDraftTimer=null;
  if(!_ocDraftOn())return;
  const id=document.getElementById('ordOutlet')?.value||'';
  if(!id||_ocDraftArmed!==id)return;
  _ocDraftWrite(OrderDraft.put(_ocDraftStore(),id,_ocDraftNow()));
}
function _ocDraftSave(){
  if(!_ocDraftOn())return;
  clearTimeout(_ocDraftTimer);
  _ocDraftTimer=setTimeout(_ocDraftSaveNow,300);
}
function _ocDraftDrop(id){if(_ocDraftOn()&&id)_ocDraftWrite(OrderDraft.put(_ocDraftStore(),id,null));}
// The app going to the background (call, camera, home button): save now.
if(typeof document!=='undefined'&&typeof document.addEventListener==='function'){
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&_ocDraftTimer)_ocDraftSaveNow();});
  document.addEventListener('input',e=>{const t=e.target&&e.target.id;if(t==='ordNotes'||t==='ordDelDate')_ocDraftSave();});
}
if(typeof window!=='undefined'&&typeof window.addEventListener==='function')window.addEventListener('pagehide',()=>{if(_ocDraftTimer)_ocDraftSaveNow();});

// Entering the products for an outlet: continue its unfinished order?
async function _ocDraftCheck(id){
  if(!_ocDraftOn()||!id||_ocDraftArmed===id)return;
  const d=OrderDraft.forOutlet(_ocDraftStore(),id);
  const auto=_ocDraftAuto===id; _ocDraftAuto='';
  if(d&&!ordItems.length&&!ordRequests.length){
    if(auto||confirm(`📝 Unfinished order for ${d.outletName||outletName(id)}\n${OrderDraft.label(d,fmt)} · saved ${OrderDraft.ago(d.savedAt)}\n\nOK: continue it\nCancel: start a new order (the unfinished one is deleted)`))await _ocDraftApply(d);
    else _ocDraftDrop(id);
  }
  _ocDraftArmed=id;
}
async function _ocDraftApply(d){
  await Promise.resolve(_ocLoadPL(d.outletId)).catch(()=>{});
  const r=OrderDraft.restore(d,pid=>allProducts.find(p=>p.id===pid)||null,_ocIsOut);
  ordItems=[];ordRequests=[];_ocDraft={};
  r.items.forEach(x=>_ocSetItem(x.product,x.ctnQty,x.pcsQty,x.discount||null));
  r.requests.forEach(x=>{const it=_ocBuildItem(x.product,x.ctnQty,x.pcsQty);if(it)ordRequests.push(_ocRequestLine(it));});
  const notes=document.getElementById('ordNotes');if(notes&&!notes.value&&d.notes)notes.value=d.notes;
  const dd=document.getElementById('ordDelDate');if(dd&&!dd.value&&d.deliveryDate&&d.deliveryDate>=todayStr())dd.value=d.deliveryDate;
  const out=r.requests.filter(x=>(d.lines||[]).some(l=>l.pid===x.product.id)).length;
  const msg=[`📝 Order continued: ${ordItems.length} line${ordItems.length===1?'':'s'} at today's prices`];
  if(out)msg.push(`${out} now out of stock — requested`);
  if(r.gone.length)msg.push(`${r.gone.length} not sold any more`);
  showToast(msg.join(' · '),out||r.gone.length?'warn':'success');
  ocUpdateCartBtn();
}
// Unfinished orders at the top of the outlet picker.
function _ocDraftsHtml(){
  if(!_ocDraftOn())return'';
  const list=OrderDraft.live(_ocDraftStore());
  if(!list.length)return'';
  return`<div class="card" style="padding:10px 12px;margin-bottom:10px;border-color:var(--ylw)">
    <div style="font-size:12px;font-weight:700;margin-bottom:4px">📝 Unfinished order${list.length===1?'':'s'}</div>
    ${list.map(d=>`<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid var(--bdr)">
      <div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escH(OrderDraft.label(d,fmt))}</div>
        <div style="font-size:11px;color:var(--tx3)">saved ${escH(OrderDraft.ago(d.savedAt))}</div></div>
      <button class="btn btn-primary btn-xs" onclick="ocDraftContinue('${escH(d.outletId)}')">Continue</button>
      <button class="btn btn-ghost btn-xs" onclick="ocDraftDiscard('${escH(d.outletId)}')" aria-label="Delete">✕</button></div>`).join('')}
  </div>`;
}
async function ocDraftContinue(id){
  if(!allOutlets.some(o=>o.id===id)){showToast('This outlet is no longer in your list','warn');_ocDraftDrop(id);_ocRenderPick();return;}
  _ocDraftAuto=id;
  await ocPickOutlet(id);
  // Picked (no check-in question in between): straight back to the products.
  if(document.getElementById('ordOutlet')?.value===id)await ocGoProducts();
}
function ocDraftDiscard(id){
  if(!confirm('Delete this unfinished order?'))return;
  _ocDraftDrop(id);_ocRenderPick();
}

// ── Review: the order at a glance, delivery date and notes ──
function _ocReviewHead(){
  const id=document.getElementById('ordOutlet')?.value||'';
  const o=allOutlets.find(x=>x.id===id)||{};
  const d=_ocAcct&&_ocAcct.outletId===id?_ocAcct.dues:null;
  const S=OrderSheet.summary({items:ordItems,requests:ordRequests,free:_ocFreeItems(),credit:d?{limit:d.creditLimit,available:d.available}:null});
  const dd=document.getElementById('ordDelDate')?.value||'';
  return`<div class="card oc-rv-head">
    <div style="display:flex;align-items:center;gap:8px"><div style="flex:1;min-width:0"><div style="font-weight:800;font-size:15px">🏪 ${escH(o.name||outletName(id))}</div>
      <div style="font-size:11px;color:var(--tx3)">${escH([o.route||'',o.phone||''].filter(Boolean).join(' · '))}</div></div>
      <div style="text-align:right"><div style="font-family:Syne,sans-serif;font-weight:800;font-size:17px;color:var(--acc)">${fmt(S.total)}</div>
      <div style="font-size:11px;color:var(--tx3)">${S.lines} line${S.lines===1?'':'s'}${S.ctn?` · ${S.ctn} ctn`:''}${S.pcs?`${S.ctn?' +':' ·'} ${S.pcs} pcs`:''}${S.requested?` · 🔔 ${S.requested}`:''}</div></div></div>
    ${S.creditLimit?`<div style="font-size:12px;margin-top:6px;color:${S.overCredit?'var(--red)':'var(--grn)'}">${S.overCredit?`⚠️ ${fmt(-S.creditLeft)} over the credit limit — the order will wait for approval`:`Credit left after this order: ${fmt(S.creditLeft)}`}</div>`:''}
    <div class="oc-rv-row"><label>📅 Delivery</label><input type="date" class="finp" min="${todayStr()}" value="${escH(dd)}" onchange="const x=document.getElementById('ordDelDate');if(x)x.value=this.value;_ocDraftSave()"></div>
    <div class="oc-rv-row"><label>📝 Notes</label><input class="finp" placeholder="For the office or the driver" value="${escH(document.getElementById('ordNotes')?.value||'')}" oninput="const x=document.getElementById('ordNotes');if(x)x.value=this.value;_ocDraftSave()"></div>
  </div>`;
}
function _ocReviewFoot(){
  if(!ordItems.length)return'';
  return`${_mustReviewHtml()}<div class="card oc-rv-sign" id="ocSignBox">${_ocSignBoxHtml()}</div>
    <button class="btn btn-ghost" style="width:100%;margin:2px 0 12px" onclick="ocSendProforma()">📄 Send proforma to the outlet (PDF)</button>`;
}

// ── The outlet's sign-off: finger signature + name, or a stamp photo ──
let _ocSign={signature:'',name:'',stamp:'',at:'',fp:''};
function _ocSignReset(){_ocSign={signature:'',name:'',stamp:'',at:'',fp:''};}
// What was signed: the lines, quantities and total (a change after signing shows).
function _ocOrderPrint(){const d=_ocDraftNow();return d?JSON.stringify([d.lines,d.total]):'';}
function _ocSignBoxHtml(){
  const s=_ocSign, has=s.signature||s.stamp;
  if(!has)return`<div style="display:flex;align-items:center;gap:10px"><div style="flex:1"><div style="font-weight:700;font-size:13px">✍️ Outlet sign-off</div>
    <div style="font-size:11px;color:var(--tx3)">The outlet signs or you photograph their stamp. Kept with the order for delivery.</div></div>
    <button class="btn btn-primary btn-sm" onclick="ocSignOpen()">Sign</button></div>`;
  const stale=s.fp&&s.fp!==_ocOrderPrint();
  return`<div style="display:flex;align-items:center;gap:10px">
    ${s.signature?`<img src="${s.signature}" alt="Signature" style="height:44px;border-radius:6px;background:#fff;border:1px solid var(--bdr)">`:''}
    ${s.stamp?`<img src="${s.stamp}" alt="Stamp" style="height:44px;border-radius:6px;border:1px solid var(--bdr)">`:''}
    <div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13px">${stale?'⚠️ Signed before the last change':'✅ Signed'}${s.name?' by '+escH(s.name):''}</div>
      <div style="font-size:11px;color:${stale?'var(--ylw)':'var(--tx3)'}">${stale?'Ask the outlet to sign again':escH(_ocWhen(s.at))}</div></div>
    <button class="btn btn-ghost btn-xs" onclick="ocSignOpen()">${stale?'Sign again':'Change'}</button>
    <button class="btn btn-ghost btn-xs" onclick="_ocSignReset();_ocSignRefresh()" aria-label="Remove sign-off">✕</button></div>`;
}
function _ocSignRefresh(){const b=document.getElementById('ocSignBox');if(b)b.innerHTML=_ocSignBoxHtml();}
// The sign-off for saveOrder: {signoff|null, stale, error}.
function _ocSignFor(){
  const s=_ocSign;
  if(!s.signature&&!s.stamp)return{signoff:null};
  if(s.fp&&s.fp!==_ocOrderPrint())return{signoff:null,stale:true};
  const r=OrderDraft.signoff({signature:s.signature,name:s.name,stamp:s.stamp,at:s.at,by:CU.uid});
  return r.ok?{signoff:r.signoff}:{error:r.error};
}
let _ocSigDrawn=false, _ocSigCleared=false;
function ocSignOpen(){
  document.getElementById('ocSignSheet')?.remove();
  const el=document.createElement('div');
  el.id='ocSignSheet';
  el.style.cssText='position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,.75);display:flex;align-items:flex-end;justify-content:center';
  el.innerHTML=`<div style="background:var(--s1);border-radius:20px 20px 0 0;width:100%;max-width:520px;padding:18px 18px calc(18px + env(safe-area-inset-bottom,0px))">
    <div style="display:flex;align-items:center;margin-bottom:10px"><div style="flex:1;font-family:Syne,sans-serif;font-weight:800;font-size:16px">✍️ Outlet sign-off</div><button class="mcls" onclick="document.getElementById('ocSignSheet').remove()">✕</button></div>
    <div style="font-size:12px;color:var(--tx2);margin-bottom:8px">${escH(outletName(document.getElementById('ordOutlet')?.value||''))} · ${ordItems.length} line${ordItems.length===1?'':'s'} · <b>${fmt(ordItems.reduce((t,x)=>t+(x._lineTotal??x.price*x.qty)-(x.discount?.amount||0),0))}</b></div>
    <div style="display:flex;justify-content:space-between;align-items:center"><label class="flbl" style="margin:0">Signature</label><button type="button" class="btn btn-ghost btn-xs" onclick="_ocSigClear()">Clear</button></div>
    <canvas id="ocSig" width="600" height="220" style="width:100%;height:150px;background:#fff;border:1px dashed var(--bdr);border-radius:10px;touch-action:none;margin-top:4px"></canvas>
    <input class="finp" id="ocSigName" placeholder="Name of who signed" value="${escH(_ocSign.name)}" style="margin-top:8px">
    <div style="display:flex;align-items:center;gap:10px;margin-top:8px"><label class="btn btn-ghost btn-sm" style="margin:0">📷 Stamp photo<input type="file" accept="image/*" capture="environment" style="display:none" onchange="_ocStampPick(this)"></label>
      <img id="ocStampPrev" ${_ocSign.stamp?`src="${_ocSign.stamp}"`:'style="display:none"'} style="height:44px;border-radius:6px"><span style="font-size:11px;color:var(--tx3)">optional, or instead of a signature</span></div>
    <button class="btn btn-primary" style="width:100%;margin-top:12px" onclick="ocSignSave()">Save sign-off</button></div>`;
  document.body.appendChild(el);
  _ocSigDrawn=false;_ocSigCleared=false;
  _ocSigInit();
  _ocSign._stampDraft=_ocSign.stamp;
}
function _ocSigInit(){
  const c=document.getElementById('ocSig');if(!c)return;
  const g=c.getContext('2d');
  g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);
  g.lineWidth=3;g.lineCap='round';g.lineJoin='round';g.strokeStyle='#111';
  let down=false;
  const at=e=>{const r=c.getBoundingClientRect();return[(e.clientX-r.left)*c.width/r.width,(e.clientY-r.top)*c.height/r.height];};
  c.addEventListener('pointerdown',e=>{down=true;try{c.setPointerCapture(e.pointerId);}catch(_){}const[x,y]=at(e);g.beginPath();g.moveTo(x,y);});
  c.addEventListener('pointermove',e=>{if(!down)return;const[x,y]=at(e);g.lineTo(x,y);g.stroke();_ocSigDrawn=true;});
  ['pointerup','pointercancel','pointerleave'].forEach(t=>c.addEventListener(t,()=>{down=false;}));
  // Signed before: show it (Save keeps it unless it is cleared or redrawn)
  if(_ocSign.signature){const im=new Image();im.onload=()=>g.drawImage(im,0,0,c.width,c.height);im.src=_ocSign.signature;}
}
function _ocSigClear(){const c=document.getElementById('ocSig');if(!c)return;const g=c.getContext('2d');g.fillStyle='#fff';g.fillRect(0,0,c.width,c.height);_ocSigDrawn=false;_ocSigCleared=true;}
function _ocSigData(){
  const c=document.getElementById('ocSig');if(!c)return'';
  let d=c.toDataURL('image/jpeg',0.6);
  if(d.length>OrderDraft.MAX_IMAGE)d=c.toDataURL('image/jpeg',0.35);
  return d;
}
// A stamp photo, shrunk to fit on the order.
function _ocStampPick(inp){
  const f=inp.files&&inp.files[0];if(!f)return;
  const img=new Image(),url=URL.createObjectURL(f);
  img.onload=()=>{
    const scale=Math.min(1,480/Math.max(img.width,img.height));
    const c=document.createElement('canvas');c.width=Math.round(img.width*scale);c.height=Math.round(img.height*scale);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    let d=c.toDataURL('image/jpeg',0.6);
    if(d.length>OrderDraft.MAX_IMAGE)d=c.toDataURL('image/jpeg',0.35);
    URL.revokeObjectURL(url);
    if(!OrderDraft.imageOk(d)){showToast('The photo is too large — take it closer to the stamp','warn');return;}
    _ocSign._stampDraft=d;
    const p=document.getElementById('ocStampPrev');if(p){p.src=d;p.style.display='';}
  };
  img.onerror=()=>{URL.revokeObjectURL(url);showToast('Could not read the photo','error');};
  img.src=url;
}
function ocSignSave(){
  const name=(document.getElementById('ocSigName')?.value||'').trim();
  const sig=_ocSigDrawn?_ocSigData():_ocSigCleared?'':_ocSign.signature;
  const stamp=_ocSign._stampDraft||'';
  const r=OrderDraft.signoff({signature:sig,name,stamp});
  if(!r.ok){showToast(r.error,'warn');return;}
  if(!r.signoff){showToast('Ask the outlet to sign, or take a photo of their stamp','warn');return;}
  _ocSign={signature:r.signoff.signature||'',name:r.signoff.name||'',stamp:r.signoff.stamp||'',at:new Date().toISOString(),fp:_ocOrderPrint()};
  document.getElementById('ocSignSheet')?.remove();
  _ocSignRefresh();
  showToast('✍️ Sign-off saved — it goes with the order','success');
}

// ── Proforma: the order as a quotation PDF, before it is placed ──
async function ocSendProforma(){
  const id=document.getElementById('ordOutlet')?.value||'';
  if(!id||!ordItems.length){showToast('Add products first','warn');return;}
  const o=allOutlets.find(x=>x.id===id)||{};
  const company=await _invoiceCompany().catch(()=>({}));
  const co={...(typeof INVOICE_DEFAULT_COMPANY!=='undefined'?INVOICE_DEFAULT_COMPANY:{}),...(company||{})};
  const no=OrderDraft.proformaNo(id,new Date());
  const fig=OrderDraft.proforma({items:ordItems,free:_ocFreeItems(),requests:ordRequests});
  const html=OrderDraft.proformaHtml(fig,{company:{name:co.name,address:co.address,phone:co.phone,regNo:co.regNo||co.ssm||''},
    outlet:{name:o.name||outletName(id),address:o.address||o.area||'',phone:o.phone||''},no,date:todayStr(),
    deliveryDate:document.getElementById('ordDelDate')?.value||'',rep:CU.name||'',notes:document.getElementById('ordNotes')?.value||'',
    discountPending:fig.discount>0,fmt});
  const name=no+'.pdf';
  const text=`*${co.name||''}*\nProforma ${no}\nOutlet: ${o.name||''}\n*Total: ${fmt(fig.total)}*\nPrices valid until the order is confirmed.`;
  showToast('Preparing the proforma…','info');
  try{
    const pdf=await _pdfFromHtml(html);
    if(_invNative()){
      const sh=_invPlugin('Share');
      if(!sh||!_invPlugin('Filesystem')){_invNeedsUpdate('Sharing');return;}
      const uri=await _invWriteFile('CACHE',name,pdf);
      await sh.share({title:name,text,files:[uri],dialogTitle:'Send proforma'});
      return;
    }
    const file=new File([pdf.output('blob')],name,{type:'application/pdf'});
    if(navigator.canShare?.({files:[file]})){await navigator.share({title:name,text,files:[file]});return;}
    pdf.save(name);
    navigator.clipboard?.writeText(text).catch(()=>{});
    showToast('Proforma downloaded — attach it in WhatsApp (the summary is copied)','success');
  }catch(e){
    if(e&&(e.name==='AbortError'||/cancel/i.test(e.message||'')))return;
    showToast('Could not make the proforma: '+(e.message||e),'error');
  }
}

// ── Save Order + ERP Sync + Stock Reservation ────────────────────────────────
let _ordSaving=false;
// Route minimum orders (stsb_config/routeProfit), read once every 10 minutes.
let _routeMinCache=null;
async function _routeMinCfg(){
  if(_routeMinCache&&Date.now()-_routeMinCache.at<600000)return _routeMinCache.cfg;
  let cfg=null;
  try{const s=await window.__SF.getDoc(window.__SF.doc(db(),'stsb_config','routeProfit'));cfg=s.exists()?s.data():null;}catch(e){cfg=null;}
  _routeMinCache={at:Date.now(),cfg};
  return cfg;
}
async function saveOrder() {
  const outletId=document.getElementById('ordOutlet').value;
  if(!outletId){showToast('Select an outlet','error');return;}
  if(!ordItems.length){showToast(ordRequests.length?'Add at least one in-stock product — out-of-stock items can only be requested with an order':'Add at least one item','error');return;}
  // Stock may have run out while the cart was open.
  const nowOut=ordItems.filter(x=>{const p=allProducts.find(q=>q.id===x.pid);return p&&_ocIsOut(p);});
  if(nowOut.length){showToast(`Out of stock: ${nowOut.map(x=>x.name).join(', ')} — remove ${nowOut.length>1?'them':'it'} or add as a request`,'error');return;}

  const subtotal=ordItems.reduce((s,x)=>s+(x._lineTotal??x.price*x.qty),0);
  const totalDiscountAmt=ordItems.reduce((s,x)=>s+(x.discount?.amount||0),0);
  const hasDiscount=totalDiscountAmt>0;
  const itemDiscounts=ordItems.map(x=>({
    pid:x.pid,name:x.name,
    discountType:x.discount?.type||'',
    discountValue:x.discount?.value||0,
    discountAmount:x.discount?.amount||0,
  })).filter(x=>x.discountAmount>0);

  let discountRequest=null;
  if(hasDiscount){
    discountRequest={
      type:'multi',
      amount:totalDiscountAmt,
      status:'pending',
      requestedBy:CU.uid,
      requestedByName:CU.name,
      items:itemDiscounts,
      atRole:'sub_admin', steps:[],   // chain of command: the RM decides first (js/discount-chain.js)
    };
  }

  // ★ KEY LOGIC:
  // No discount  → auto Confirmed, sync to ERP immediately, no approval needed
  // Has discount → stays Pending, blocked from ERP until admin approves discount
  const total=subtotal; // discount applied to total only after approval
  // Credit outlets: an order that takes the outlet past its credit limit is
  // held for admin approval (the server re-checks this on every new order).
  // ⛔ Supply stopped by Finance (functions/supply-stop.js): reps cannot
  // place an order; an admin's order waits for approval with the reason.
  const stopOutlet=allOutlets.find(o=>o.id===outletId);
  let creditHold;
  if(stopOutlet&&stopOutlet.supplyStopped){
    if(!isAdmin()){alert(`⛔ Supply to ${stopOutlet.name||'this outlet'} is stopped by Finance.\n\nReason: ${stopOutlet.supplyStopReason||'—'}\n\nCollect payment, or ask Finance to release the outlet.`);return;}
    if(!confirm(`⛔ Supply to this outlet is stopped by Finance.\n\nReason: ${stopOutlet.supplyStopReason||'—'}\n\nThe order will wait for approval. Place it anyway?`))return;
    creditHold={status:'pending',reason:'stopped',stopReason:stopOutlet.supplyStopReason||'',stoppedAt:stopOutlet.supplyStoppedAt||'',orderTotal:Number(total)||0,limit:0,outstanding:0,exceededBy:0};
  } else creditHold=await _creditLimitCheck(outletId,total);
  if(creditHold&&creditHold.reason!=='stopped'&&!confirm(`⚠️ This order needs admin approval\n\n${_creditHoldWhy(creditHold)}\n\nThe order will be held until an admin approves it. Place it anyway?`))return;
  // 🛣️ Below the route's minimum order (ERP → Route profit; js/route-profit.js): the rep is asked.
  if(typeof RouteProfit!=='undefined'){
    const rpCfg=await _routeMinCfg();
    const min=RouteProfit.belowMin(rpCfg,stopOutlet&&stopOutlet.route,total);
    if(min&&!confirm(`🛣️ This order (${fmt(total)}) is below the minimum order for route ${(stopOutlet&&stopOutlet.route)||'—'} (${fmt(min)}).\n\nA smaller order costs more to deliver than it earns. Place it anyway?`))return;
  }
  const held=hasDiscount||!!creditHold;
  // Van sale (js/van-ui.js): the rep's van must hold every line.
  const vanSale=typeof vanSaleChecked==='function'&&vanSaleChecked();
  if(vanSale){const problem=vanSaleProblem([...ordItems,..._ocFreeItems()],held);if(problem){showToast(problem,'error');return;}}
  const initialStatus=held?'Pending':'Confirmed';
  const ordId='ORD-'+uid6();
  const orderDate=document.getElementById('ordDate').value;
  const notes=document.getElementById('ordNotes').value;
  const deliveryDate=document.getElementById('ordDelDate')?.value||'';
  if(deliveryDate&&deliveryDate<todayStr()){showToast('The delivery date is in the past','error');return;}
  // ⚡ Urgent delivery: rented transport, the charge is quoted to the customer (js/urgent-delivery.js).
  let urgentReq=null;
  if(document.getElementById('ordUrgent')?.checked){
    const u=UrgentDelivery.validateRequest({reason:document.getElementById('ordUrgentReason')?.value,neededBy:document.getElementById('ordUrgentBy')?.value||''});
    if(u.error){showToast(u.error,'error');return;}
    urgentReq=u.value;
  }
  // How the order was taken: at the outlet, by phone, or without check-in (js/order-gate.js).
  const exempt=_ordGateExempt();
  const channel=typeof OrderGate==='undefined'?{}:OrderGate.channelFields({open:window.OutletVisits?OutletVisits.current():null,outletId,phone:_ordGate.phone,exempt,visited:!!(window.OutletVisits&&OutletVisits.visitedToday(outletId)),recent:window.OutletVisits&&OutletVisits.visitedRecently?OutletVisits.visitedRecently(outletId):''});
  const gateErr=exempt?'':OrderGate.saveError({mode:OrderGate.modeOf(_visitRules),exempt,fields:channel});
  if(gateErr){showToast(gateErr,'error');return;}

  // Must-sell items (js/must-sell.js): missing ones without a reason are asked about.
  const mustSt=_mustSt();
  const noWhy=mustSt?MustSell.unexplained(mustSt,_mustWhy):[];
  if(noWhy.length&&!confirm(`⭐ ${noWhy.length} must-sell item${noWhy.length===1?' is':'s are'} not in this order:\n\n${noWhy.map(x=>'• '+x.name).join('\n')}\n\nPlace the order without ${noWhy.length===1?'it':'them'}? (Cancel to add ${noWhy.length===1?'it':'them'} or choose why on the review.)`))return;
  const mustRec=mustSt?MustSell.record(mustSt,_mustWhy):null;

  // The outlet's sign-off from the review screen, if it still matches the order.
  const sign=_ocSignFor();
  if(sign.error){showToast(sign.error,'error');return;}
  if(sign.stale&&!confirm('The order changed after the outlet signed.\n\nPlace it without the sign-off? (Cancel to get it signed again.)'))return;

  // Where the phone is: proof the rep was at the outlet (js/visit-proof.js).
  // Taking the location can take a few seconds: a second tap meanwhile must
  // not place the order twice.
  if(_ordSaving)return;
  _ordSaving=true;
  const proof=await VisitProof.proofFor(outletId);
  // Free goods the promotions give (the server checks them again).
  const freeItems=_ocFreeItems();
  const promoIds=[...new Set([...freeItems.map(f=>f.promoId),...ordItems.filter(x=>x.promo).map(x=>x.promo.id)].filter(Boolean))];

  try {
    // ── 1. Save to app Firestore ─────────────────────────────────────────
    const _newOrdRef=await sfAdd('orders',{
      ...proof, ...channel,
      id:ordId, outletId, items:[...ordItems,...freeItems], subtotal, total, ...(deliveryDate?{deliveryDate}:{}),
      ...(promoIds.length?{promoIds}:{}),
      ...(vanSale?{vanSale:true}:{}),
      ...(urgentReq&&!vanSale?urgentReq:{}),
      ...(sign.signoff?{signoff:sign.signoff}:{}),
      ...(mustRec?{mustSell:mustRec}:{}),
      requestedItems:ordRequests.map(r=>({...r})),
      discount:discountRequest||null,
      date:orderDate,
      status:initialStatus,
      notes,
      createdBy:CU.uid, createdByName:CU.name,
      approvedBy:   held?'':CU.uid,
      approvedAt:   held?'':new Date().toISOString(),
      approvedByName:held?'':'Auto (no discount)',
      erpSynced:false,
      erpHeld:held,   // flag: blocked from ERP pending discount / credit approval
      creditHold:creditHold?{...creditHold,at:new Date().toISOString()}:null,
      createdAt:window.__SF.serverTimestamp()
    });
    _ocDraftDrop(outletId); _ocDraftArmed=''; _ocSignReset();
    // Checked in here: this visit has an order, so check-out asks no reason.
    if(window.OutletVisits&&OutletVisits.markOrdered)OutletVisits.markOrdered(outletId);

    // ── 2. Stock reservation and ERP sync run server-side in real time
    //       (erpBridge Cloud Functions). Held orders reserve stock but reach
    //       the ERP only once an admin decides.

    closeOrderCatalog();
    invalidateDashCache();

    if(vanSale&&!_isOffline()){
      showToast(`🚚 Order ${ordId} sold from your van ✅ — marked delivered; stock comes off the van`,'success');
      setTimeout(()=>{if(typeof loadMyVan==='function')loadMyVan();},8000);
    } else if(_isOffline()){
      showToast(`📴 Order ${ordId} saved on this phone — it will be sent automatically when you are back online`,'warn');
    } else if(creditHold){
      showToast(`Order ${ordId} placed ✅\n⏳ ${_creditHoldShort(creditHold)} — waiting for admin approval`,'warn');
    } else if(hasDiscount){
      showToast(`Order ${ordId} placed ✅\n⏳ Discount ${fmt(totalDiscountAmt)} pending admin approval — will appear in ERP after approval`,'warn');
    } else {
      showToast(`Order ${ordId} confirmed ✅ · Stock reserved · Sent to ERP${freeItems.length?` · 🎁 ${freeItems.reduce((s,f)=>s+f.qty,0)} pcs free`:''}`,'success');
    }
    loadOrders();renderDashboard();updateBadges();updateSidebarStats();
    if(typeof refreshRoutePlan==='function')refreshRoutePlan();

  } catch(e) {
    showToast('Failed to place order: '+e.message,'error');
    console.error('[saveOrder]', e);
  } finally { _ordSaving=false; }
}

// ── Stock ───────────────────────────────────────────────────────────────────
// Reservation (order placed), release (cancelled/deleted) and deduction
// (delivered) are applied to stsb_inventory by the erpBridge Cloud Functions,
// whichever app or ERP screen changed the order. The client only reads stock.

// ── Credit limit ────────────────────────────────────────────────────────────
// Outstanding = non-cancelled orders − collections + approved opening balance,
// the same figure the collection screen shows. Returns the hold record when a
// salesman's order would exceed the outlet's credit limit, else null.
async function _creditLimitCheck(outletId, orderTotal) {
  const outlet=allOutlets.find(o=>o.id===outletId);
  const limit=Number(outlet?.creditLimit)||0;
  if(!outlet||outlet.paymentType!=='credit'||isAdmin())return null;
  // Paying later than usual, with "hold credit orders" on (late payer alert).
  const habit=(await loadPayHabits())[outletId];
  const slipping=habit&&habit.hold===true?habit:null;
  // Too many broken payment promises, with "hold credit orders" on.
  await loadMyPromises();
  const broken=promiseHoldOf(outletId);
  // Credit applied for but not decided by Finance yet (js/onboarding.js).
  if(typeof Onboarding!=='undefined'){const notYet=Onboarding.pendingHold(outlet,orderTotal);if(notYet)return notYet;}
  if(limit<=0&&OutletAccount.termDays(outlet)==null&&!slipping&&!broken)return null;
  try {
    const {where}=window.__SF;
    const [ordD,colD]=await Promise.all([
      sfGet('orders',[where('outletId','==',outletId)]),
      sfGet('collections',[where('outletId','==',outletId)]),
    ]);
    const orders=ordD.map(d=>d.data()), cols=colD.map(d=>d.data());
    const ordered=orders.filter(x=>x.status!=='Cancelled').reduce((s,x)=>s+_orderAmountDue(x),0);
    const paid=cols.filter(payCounts).reduce((s,x)=>s+(Number(x.amount)||0),0);
    const opening=outlet.balanceStatus==='approved'?(Number(outlet.openingBalance)||0):0;
    const outstanding=Math.max(0,ordered-paid+opening-outletWrittenOff(outlet));
    const after=outstanding+(Number(orderTotal)||0);
    const over=limit>0&&after>limit;
    // Bills past the outlet's credit term (js/outlet-account.js) hold it too.
    const late=OutletAccount.overdue({orders,collections:cols,outlet,today:todayStr()});
    if(!over&&!late&&!slipping&&!broken)return null;
    const hold={status:'pending',limit,outstanding:Math.round(outstanding*100)/100,orderTotal:Number(orderTotal)||0,exceededBy:over?Math.round((after-limit)*100)/100:0};
    if(late)Object.assign(hold,{reason:over?'limit+overdue':'overdue',termDays:late.termDays,overdueDays:late.overdueDays,overdueAmount:late.overdueAmount});
    if(slipping)Object.assign(hold,{slipping:true,usualLate:Number(slipping.usual)||0,recentLate:Number(slipping.recent)||0});
    if(broken)hold.promisesBroken=Number(broken.broken)||0;
    return hold;
  } catch(e) {
    console.warn('[credit] check failed — server will enforce:', e.message);
    return null;
  }
}

// Why a credit hold was made, for messages: over the limit, bills past the
// credit term, or both.
function _creditHoldWhy(h) {
  if(!h)return '';
  const lines=[];
  if(h.reason==='stopped')lines.push(`Supply stopped by Finance: ${h.stopReason||'—'}`);
  if(h.reason==='not_approved')lines.push('Credit not approved by Finance yet (credit application waiting)');
  if(h.exceededBy>0)lines.push(`Over credit limit by ${fmt(h.exceededBy)} (limit ${fmt(h.limit)}, owes ${fmt(h.outstanding)}, this order ${fmt(h.orderTotal)})`);
  if(h.overdueDays>0)lines.push(`Bills overdue: ${fmt(h.overdueAmount)}, oldest ${h.overdueDays} days (${OutletAccount.termLabel(h.termDays)})`);
  if(h.slipping)lines.push(`Paying later than usual: lately ${h.recentLate} days late, usually ${h.usualLate}`);
  if(h.promisesBroken>0)lines.push(`Broken payment promises: ${h.promisesBroken} in 90 days`);
  return lines.join('\n');
}
function _creditHoldShort(h) {
  if(!h)return '';
  if(h.reason==='stopped')return 'Supply stopped';
  if(h.reason==='not_approved')return 'Credit not approved yet';
  return h.exceededBy>0&&h.overdueDays>0?'Over limit + overdue':h.overdueDays>0?`Overdue ${h.overdueDays}d`:h.exceededBy>0?'Over credit limit':h.slipping?'Paying late':h.promisesBroken>0?'Broken promises':'Over credit limit';
}

async function approveCredit(id, approve=true) {
  if(!isAdmin()){showToast('Only admin can approve credit','error');return;}
  const ordDoc=await window.__SF.getDoc(docRef('orders',id));
  const o=ordDoc.exists()?{_docId:ordDoc.id,...ordDoc.data()}:null;
  if(!o){showToast('Order not found','error');return;}
  const h=o.creditHold;
  if(!h||h.status!=='pending'){showToast('No pending credit approval on this order','warn');return;}
  const msg=`${approve?'APPROVE':'REJECT'} order ${o.id||id} (credit)?\n\n${_creditHoldWhy(h)}\n\n${approve?'The order continues to the ERP.':'The order will be cancelled and its stock released.'}`;
  if(!confirm(msg))return;
  const now=new Date().toISOString();
  const decided={...h,status:approve?'approved':'rejected',decidedBy:CU.uid,decidedByName:CU.name,decidedAt:now};
  if(!approve){
    await sfUpdate('orders',id,{creditHold:decided,status:'Cancelled',cancelledBy:CU.uid,cancelledAt:now,cancelReason:h.reason==='stopped'?'Supply stopped':h.overdueDays>0&&!(h.exceededBy>0)?'Bills overdue':'Credit limit exceeded'});
  } else {
    const discPending=(o.discount&&o.discount.status==='pending')||(o.priceHold&&o.priceHold.status==='pending');
    await sfUpdate('orders',id,discPending
      ?{creditHold:decided}
      :{creditHold:decided,status:'Confirmed',erpHeld:false,approvedBy:CU.uid,approvedAt:now,approvedByName:CU.name});
  }
  showToast(approve?`Credit approved ✅ · ${o.id||id}${o.discount?.status==='pending'?' — discount still pending':' sent to ERP'}`:`Order ${o.id||id} rejected — over credit limit`,approve?'success':'warn');
  invalidateDashCache();loadOrders();renderDashboard();updateBadges();
}

// ── Price check hold (set by the server) ─────────────────────────────────────
// The server holds an order whose prices, carton sizes, quantities or totals
// do not match the catalog. Fix sets every line to the catalog price the
// server worked out; As placed keeps the order; Reject cancels it.
async function decidePriceHold(id, action) {
  if(!isAdmin()){showToast('Only admin can decide','error');return;}
  const snap=await window.__SF.getDoc(docRef('orders',id));
  const o=snap.exists()?{_docId:snap.id,...snap.data()}:null;
  const h=o&&o.priceHold;
  if(!h||h.status!=='pending'){showToast('No pending price check on this order','warn');return;}
  const list=(h.issues||[]).map(x=>`• ${x.name}: ${x.problem}`).join('\n');
  const fixed=Array.isArray(h.fixedItems)?h.fixedItems:null;
  const subtotal=Math.round(Number(h.expectedSubtotal||0)*100)/100;
  const d=o.discount;
  const disc=d&&d.status==='approved'?Number(d.amount)||0:0;
  const total=Math.max(0,Math.round((subtotal-disc)*100)/100);
  const ask={fix:`Set order ${o.id||id} to catalog prices?\n\n${list}\n\nNew total: ${fmt(total)} (was ${fmt(o.total)})`,
    approve:`Keep order ${o.id||id} as placed (${fmt(o.total)})?\n\n${list}`,
    reject:`REJECT order ${o.id||id}? It will be cancelled.\n\n${list}`}[action];
  if(action==='fix'&&!fixed){showToast('No catalog prices on this hold — edit the order instead','error');return;}
  if(!ask||!confirm(ask))return;
  const now=new Date().toISOString();
  const decided={...h,status:action==='fix'?'fixed':action==='approve'?'approved':'rejected',decidedBy:CU.uid,decidedByName:CU.name,decidedAt:now};
  delete decided.fixedItems;
  const otherHold=(o.creditHold&&o.creditHold.status==='pending')||(d&&d.status==='pending');
  const go=otherHold?{}:{status:'Confirmed',erpHeld:false,approvedBy:CU.uid,approvedAt:now,approvedByName:CU.name};
  try{
    if(action==='reject') await sfUpdate('orders',id,{priceHold:decided,status:'Cancelled',cancelledBy:CU.uid,cancelledAt:now,cancelReason:'Prices did not match the catalog'});
    else if(action==='fix') await sfUpdate('orders',id,{priceHold:decided,items:fixed,subtotal,total,...go});
    else await sfUpdate('orders',id,{priceHold:decided,...go});
    showToast(action==='reject'?`Order ${o.id||id} rejected`:`Order ${o.id||id} ${action==='fix'?'set to catalog prices':'approved as placed'}${otherHold?' — another approval is still pending':''}`,action==='reject'?'warn':'success');
  }catch(e){showToast('Could not save: '+e.message,'error');return;}
  invalidateDashCache();loadOrders();renderDashboard();updateBadges();
}

// ── ERP order sync ───────────────────────────────────────────────────────────
// Orders, manual invoices and delivery status are mirrored into stsb_orders by
// the erpBridge Cloud Functions on every write to the app order (create, edit,
// approval, delivery, cancel, delete). The client must not write stsb_orders
// itself: rules deny it for most roles and a full setDoc would overwrite the
// server's newer state.

// legacy stubs
function renderOrderItems(){}
function addItem(){}
function rmOrdItem(){}
function updOrdItem(){}

// Admin only: each item's price after discount next to its minimum price and
// the last price this outlet paid, for the discount approval dialog.
async function _discountPriceSummary(o){
  try{
    const {where}=window.__SF;
    const [mins,prevDocs]=await Promise.all([
      loadMinPrices(),
      sfGet('orders',[where('outletId','==',o.outletId)]).catch((e)=>{noteLoadFail(e,'orders');return [];}),
    ]);
    const prev=prevDocs.map(d=>({_docId:d.id,...d.data()}));
    const chk=PriceFloor.priceCheck(o.items||[],mins,PriceFloor.lastPrices(prev,o.id||o._docId));
    const rows=chk.lines.slice(0,12).map(l=>{
      const parts=[`${l.name}: ${l.netPrice===null?'—':fmt(l.netPrice)}/pcs`];
      if(l.netPrice!==null&&l.netPrice!==l.listPrice)parts.push(`list ${fmt(l.listPrice)}`);
      if(l.minPrice!==null)parts.push(`min ${fmt(l.minPrice)}${l.belowMin?' ⚠️':''}`);
      if(l.lastPrice!==null)parts.push(`last ${fmt(l.lastPrice)}`);
      return '• '+parts.join(' · ');
    });
    if(chk.lines.length>12)rows.push(`… and ${chk.lines.length-12} more`);
    const head=chk.belowMin.length?`⚠️ ${chk.belowMin.length} item(s) BELOW MINIMUM PRICE\n`:'';
    return `${head}Price after discount (per pcs):\n${rows.join('\n')}\n\n`;
  }catch(e){console.warn('[minPrice] summary:',e.message);return '';}
}

// ── Discount-only approval (called from pending discount badge/button) ────────
async function approveDiscount(id, approve=true) {
  if(!isAdmin()){showToast('Only admin can approve discounts','error');return;}
  const ordDoc=await window.__SF.getDoc(docRef('orders',id));
  const o=ordDoc.exists()?{_docId:ordDoc.id,...ordDoc.data()}:null;
  if(!o){showToast('Order not found','error');return;}
  if(!o.discount||o.discount.status!=='pending'){showToast('No pending discount on this order','warn');return;}

  const discAmt=o.discount.amount||0;
  const discLabel=o.discount.type==='multi'
    ?`${fmt(discAmt)} across ${(o.discount.items||[]).length} item(s)`
    :o.discount.type==='percent'?`${o.discount.value}% (${fmt(discAmt)})`:fmt(discAmt);

  const action=approve?'APPROVE':'REJECT';
  const dl=PriceFloor.discountLines(o).lines;
  const perProduct=dl.length?'Discount by product:\n'+dl.slice(0,15).map(l=>`• ${l.name} (${l.qtyDisplay}): −${fmt(l.amount)}${l.type==='percent'?' ('+l.value+'%)':''}`).join('\n')+(dl.length>15?`\n… and ${dl.length-15} more`:'')+'\n\n':'';
  const priceInfo=perProduct+(approve?await _discountPriceSummary(o):'');
  if(!confirm(`${action} discount of ${discLabel} for order ${o.id||id}?\n\n${priceInfo}${approve?'Discount will be applied and order sent to ERP.':'Order will proceed at full price and be sent to ERP.'}`))return;

  // Chain of command (js/discount-chain.js): a Regional Manager above their
  // limit passes the discount up to the Head of Sales instead.
  if(approve&&typeof discountPatch==='function'){
    await discountChainCfg();
    if(!discountMine(o)){showToast('This discount is waiting for someone else','warn');return;}
    const patch=discountPatch(o,true,'');
    if(patch._passedTo){
      const to=patch._passedTo;delete patch._passedTo;
      await sfUpdate('orders',id,patch);
      showToast(`Above your limit · passed up to ${_dcRoleName(to)}`,'success');
      invalidateDashCache();loadOrders();renderDashboard();updateBadges();
      return;
    }
  }
  const discStatus=approve?'approved':'rejected';
  const newTotal=approve?(o.subtotal||o.total)-discAmt:(o.subtotal||o.total);
  const creditPending=(o.creditHold&&o.creditHold.status==='pending')||(o.priceHold&&o.priceHold.status==='pending');
  await sfUpdate('orders',id,{
    status:creditPending?'Pending':'Confirmed',
    total:newTotal,
    erpHeld:!!creditPending,
    discount:{...o.discount,status:discStatus,decidedBy:CU.uid,decidedAt:new Date().toISOString()},
    approvedBy:CU.uid,
    approvedAt:new Date().toISOString(),
    approvedByName:CU.name,
  });

  // ★ erpHeld is now false — the erpBridge function pushes it to ERP in real time

  showToast(`Discount ${discStatus} ✅ · Order ${o.id||id} confirmed and sent to ERP`,'success');
  invalidateDashCache();loadOrders();renderDashboard();updateBadges();
}

async function approveOrder(id) {
  if(!isAdmin()){showToast('Only admin can approve orders','error');return;}
  const ordDoc=await window.__SF.getDoc(docRef('orders',id));
  const o=ordDoc.exists()?{_docId:ordDoc.id,...ordDoc.data()}:null;
  if(!o)return;

  if(o.creditHold&&o.creditHold.status==='pending'){
    await approveCredit(id, true);
    return;
  }

  // If order has a pending discount, route to discount approval flow
  if(o.discount&&o.discount.status==='pending'){
    const discAmt=o.discount.amount||0;
    const discLabel=o.discount.type==='multi'
      ?`${fmt(discAmt)} across ${(o.discount.items||[]).length} item(s)`
      :o.discount.type==='percent'?`${o.discount.value}% (${fmt(discAmt)})`:fmt(discAmt);
    const choice=confirm(`This order has a pending discount: ${discLabel}\n\nClick OK to APPROVE the discount (order sent to ERP with discount).\nClick Cancel to REJECT it (order sent to ERP at full price).`);
    await approveDiscount(id, choice);
    return;
  }

  // No discount — order should already be Confirmed and in ERP (auto-flow)
  // This path handles edge cases (e.g. admin manually re-approving)
  await sfUpdate('orders',id,{status:'Confirmed',approvedBy:CU.uid,approvedAt:new Date().toISOString(),approvedByName:CU.name,erpHeld:false});
  showToast('Order confirmed ✅','success');
  invalidateDashCache();loadOrders();renderDashboard();updateBadges();
}

// ★ Delivery is now managed by ERP — this function just syncs status back from ERP
async function deliverOrder(id) {
  if(!isAdmin()){showToast('Only admin can mark delivered','error');return;}
  const ordDoc = await window.__SF.getDoc(docRef('orders',id));
  const o = ordDoc.exists() ? {_docId:ordDoc.id,...ordDoc.data()} : null;
  if(!o) return;

  // Stock is deducted server-side when the status becomes Delivered
  await sfUpdate('orders',id,{status:'Delivered', deliveredAt:new Date().toISOString()});

  showToast('Order marked as delivered — stock will be deducted ✅','success');
  invalidateDashCache();loadOrders();renderDashboard();
}

// ═══════════════ EDIT / CANCEL OWN ORDER ═══════════════
// Until the ERP accepts or invoices an order, the salesman who placed it
// (or an admin) can change quantities, add or remove products and notes,
// or cancel it. Prices come from the catalogue; price changes are done in
// the ERP. The server re-reserves stock for the new lines.
function _appOrderEditable(o) {
  if(!o)return false;
  if(!['Pending','Confirmed'].includes(o.status))return false;
  if(o.invoiceNo)return false;
  if(o.erpStatus&&o.erpStatus!=='pending')return false;
  if(!isAdmin()&&o.priceHold&&o.priceHold.status==='pending')return false; // the server's price check holds it
  return isAdmin()||o.createdBy===CU.uid;
}
let _eoItems=[], _eoOrder=null;

async function editMyOrder(docId) {
  const snap=await window.__SF.getDoc(docRef('orders',docId));
  const o=snap.exists()?{_docId:snap.id,...snap.data()}:null;
  if(!_appOrderEditable(o)){showToast('This order can no longer be changed — it is being processed. Ask the office.','warn');return;}
  if(!allProducts.length)await loadCachedData();
  _eoOrder=o;
  // Free goods are not edited: they follow the paid lines (promotions).
  _eoItems=(o.items||[]).filter(it=>!it.free).map(it=>({...it, ctnQty:Number(it.ctnQty)||0, pcsQty:it.ctnSize?(Number(it.pcsQty)||0):(Number(it.qty)||0)}));
  if(typeof PromoUI!=='undefined')PromoUI.load();
  document.getElementById('mEditMyOrder')?.remove();
  const el=document.createElement('div');
  el.className='moverlay'; el.id='mEditMyOrder';
  el.innerHTML=`<div class="modal"><div class="mhdr"><div class="mttl">✏️ Edit ${o.id||docId}</div><button class="mcls" onclick="closeM('mEditMyOrder')">✕</button></div>
    <div class="mbody">
      <div style="font-size:12px;color:var(--tx2);margin-bottom:8px">🏪 ${outletName(o.outletId)}</div>
      <div id="eoLines"></div>
      <div style="display:flex;gap:6px;margin:10px 0">
        <select class="finp" id="eoProd" style="flex:1"><option value="">+ Add a product…</option>${allProducts.filter(p=>p.stockStatus!=='out_of_stock').map(p=>`<option value="${p.id}">${p.name} — ${fmt(p.price)}</option>`).join('')}</select>
        <button class="btn btn-ghost btn-sm" onclick="_eoAdd()">Add</button>
      </div>
      <div class="fgrp"><label class="flbl">Notes</label><input class="finp" id="eoNotesApp" value="${(o.notes||'').replace(/"/g,'&quot;')}"></div>
      <div id="eoTotal" style="text-align:right;font-weight:700"></div>
    </div>
    <div class="mfoot"><button class="btn btn-ghost" onclick="closeM('mEditMyOrder')">Cancel</button><button class="btn btn-primary" onclick="saveMyOrderEdit()">Save changes</button></div></div>`;
  document.body.appendChild(el);
  openM('mEditMyOrder');
  _eoDraw();
}

function _eoLineTotal(it) {
  const ctnPr=it.ctnPrice??((Number(it.price)||0)*(Number(it.ctnSize)||1));
  return (it.ctnSize?(Number(it.ctnQty)||0)*ctnPr:0)+(Number(it.pcsQty)||0)*(Number(it.price)||0);
}

function _eoDraw() {
  document.getElementById('eoLines').innerHTML=_eoItems.map((it,i)=>`<div style="display:flex;align-items:center;gap:6px;padding:8px 0;border-bottom:1px solid var(--bdr)">
      <div style="flex:1;font-size:12px"><strong>${it.name}</strong><div style="color:var(--tx3);font-size:11px">${fmt(it.price)}/pc${it.ctnSize?` · ${it.ctnSize}/ctn`:''}</div></div>
      ${it.ctnSize?`<input class="finp" type="number" min="0" value="${it.ctnQty}" style="width:58px;padding:6px" title="Cartons" oninput="_eoQty(${i},'ctnQty',this.value)"><span style="font-size:10px;color:var(--tx3)">ctn</span>`:''}
      <input class="finp" type="number" min="0" value="${it.pcsQty}" style="width:62px;padding:6px" title="Pieces" oninput="_eoQty(${i},'pcsQty',this.value)"><span style="font-size:10px;color:var(--tx3)">pcs</span>
      <span id="eoLt${i}" style="width:78px;text-align:right;font-size:12px">${fmt(_eoLineTotal(it))}</span>
      <button class="btn btn-red btn-xs" onclick="_eoItems.splice(${i},1);_eoDraw()">✕</button></div>`).join('')
    ||'<div style="text-align:center;color:var(--tx3);padding:14px">No items — add a product or cancel the order</div>';
  _eoSum();
}
function _eoQty(i,k,v){ _eoItems[i][k]=Math.max(0,Math.floor(Number(v)||0)); const c=document.getElementById('eoLt'+i); if(c)c.textContent=fmt(_eoLineTotal(_eoItems[i])); _eoSum(); }
function _eoSum(){ const t=_eoItems.reduce((s,it)=>s+_eoLineTotal(it),0); const el=document.getElementById('eoTotal'); if(el)el.textContent=`New subtotal ${fmt(t)} (was ${fmt(_eoOrder.subtotal??_eoOrder.total)})`; }
function _eoAdd(){
  const sel=document.getElementById('eoProd'); const p=allProducts.find(x=>x.id===sel.value); if(!p)return;
  if(_eoItems.some(it=>it.pid===p.id)){showToast('Already on the order — change its quantity','info');sel.value='';return;}
  const ctnSize=Number(p.ctnSize)||0;
  _eoItems.push({pid:p.id,name:p.name,sku:p.sku||'',price:p.price,ctnPrice:p.ctnPrice??p.ctn_price??null,ctnSize,unit:p.unit||'pcs',ctnQty:ctnSize?1:0,pcsQty:ctnSize?0:1});
  sel.value=''; _eoDraw();
}

async function saveMyOrderEdit() {
  const o=_eoOrder;
  if(!_eoItems.length){showToast('No items left — cancel the order instead','error');return;}
  const items=_eoItems.map(it=>{
    const qty=(it.ctnSize?(Number(it.ctnQty)||0)*it.ctnSize:0)+(Number(it.pcsQty)||0);
    const line=Math.round(_eoLineTotal(it)*100)/100;
    const disc=it.discount&&it.discount.amount?{...it.discount,amount:Math.min(Number(it.discount.amount)||0,line)}:(it.discount||null);
    return {...it,qty,ctnQty:it.ctnSize?(Number(it.ctnQty)||0):0,pcsQty:Number(it.pcsQty)||0,_lineTotal:line,discount:disc,
      qtyDisplay:it.ctnSize&&it.ctnQty?`${it.ctnQty}ctn${it.pcsQty?`+${it.pcsQty}pcs`:''}`:`${qty}pcs`};
  });
  const zero=items.find(it=>it.qty<=0);
  if(zero){showToast(`${zero.name}: enter a quantity or remove it`,'error');return;}
  const subtotal=Math.round(items.reduce((s,it)=>s+it._lineTotal,0)*100)/100;
  // Free goods for the new quantities (the order's own date and outlet).
  const promos=_ocPromos();
  const free=promos.length?Promotions.freeLines(Promotions.apply(promos,items,{date:o.date||todayStr(),outletId:o.outletId||'',zoneId:o.zoneId||CU?.zoneId||''}).free,pid=>allProducts.find(x=>x.id===pid)):(o.items||[]).filter(it=>it.free);
  items.push(...free);
  // An approved discount stays: line discounts follow their lines; an
  // order-level amount is kept as is. A pending discount still waits.
  const d=o.discount;
  const discAmt=d&&d.status==='approved'?(d.type==='multi'?items.reduce((s,it)=>s+(Number(it.discount?.amount)||0),0):Number(d.amount)||0):0;
  const total=Math.max(0,Math.round((subtotal-discAmt)*100)/100);
  try {
    await sfUpdate('orders',o._docId,{items,subtotal,total,notes:document.getElementById('eoNotesApp').value.trim(),
      updatedAt:new Date().toISOString(),editedAt:new Date().toISOString(),editedBy:CU.uid,editedByName:CU.name});
    closeM('mEditMyOrder');
    showToast(`Order ${o.id||''} updated ✓ — total ${fmt(total)}`,'success');
    loadOrders();
  } catch(e){ showToast('Could not save: '+e.message,'error'); }
}

async function cancelMyOrder(docId) {
  const snap=await window.__SF.getDoc(docRef('orders',docId));
  const o=snap.exists()?{_docId:snap.id,...snap.data()}:null;
  if(!_appOrderEditable(o)){showToast('This order can no longer be cancelled here — ask the office.','warn');return;}
  const why=prompt(`Cancel order ${o.id||docId}?\n\nReason (required):`);
  if(!why)return;
  try {
    await sfUpdate('orders',docId,{status:'Cancelled',cancelledAt:new Date().toISOString(),cancelledBy:CU.uid,cancelReason:why,updatedAt:new Date().toISOString()});
    showToast('Order cancelled — reserved stock released','warn');
    loadOrders();
  } catch(e){ showToast('Could not cancel: '+e.message,'error'); }
}

async function cancelOrder(id) {
  if(!isAdmin()){showToast('Only admin/sub-admin can cancel orders','error');return;}
  const ordDoc=await window.__SF.getDoc(docRef('orders',id));
  const o=ordDoc.exists()?{_docId:ordDoc.id,...ordDoc.data()}:null;
  const label=o?`Order ${o.id||id}`:`Order ${id}`;
  if(isStrictAdmin()){
    if(!confirm(`Cancel ${label}?`))return;
    await sfUpdate('orders',id,{status:'Cancelled',cancelledBy:CU.uid,cancelledAt:new Date().toISOString()});
    // Reserved stock is released server-side when the status becomes Cancelled
    showToast('Order cancelled — stock reservation released','warn');
    invalidateDashCache();loadOrders();renderDashboard();updateBadges();
  } else {
    await requestDeleteApproval('order',id,label);
  }
}

// LHDN e-Invoice request QR for an invoiced order (token set by the ERP);
// Malaysian companies only.
function _einvoiceQrSvg(o) {
  if (!LOC.eInvoice || !o.invoiceNo || !o.einvoiceToken || typeof qrcode !== 'function') return '';
  const url = `${PUBLIC_APP_URL}/einvoice.html?i=${encodeURIComponent(o.invoiceNo)}&t=${encodeURIComponent(o.einvoiceToken)}`;
  const qr = qrcode(0, 'M'); qr.addData(url); qr.make();
  return qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
}

// Company details for invoices: ERP → Settings → Company profile (copied to
// config/company), cached for the session; template defaults otherwise.
let _invoiceCompanyCache = null;
async function _invoiceCompany() {
  if (_invoiceCompanyCache) return _invoiceCompanyCache;
  try {
    const d = await window.__SF.getDoc(window.__SF.doc(window.__SF.db, 'config', 'company'));
    _invoiceCompanyCache = d.exists() ? d.data() : {};
  } catch (e) { _invoiceCompanyCache = {}; }
  return _invoiceCompanyCache;
}

// Delivery progress for the orders list: status, driver and date.
function _deliveryCell(o,today){
  const d=DeliveryStatus.deliveryInfo(o,today);
  const sub=[d.driver?'🧑‍✈️ '+escH(d.driver):'',d.deliveredOn?'✅ '+escH(d.deliveredOn):d.date&&!d.done?'📅 '+escH(d.date):''].filter(Boolean).join(' · ');
  return `<span class="bdg ${d.cls}" style="font-size:10px;white-space:nowrap">${d.icon} ${escH(d.label)}</span>${d.late?'<span class="bdg bdg-red" style="font-size:9px;margin-left:3px">Late</span>':''}`+
    (sub?`<div style="font-size:10px;color:var(--tx3);margin-top:3px">${sub}</div>`:'')+
    (d.reason?`<div style="font-size:10px;color:var(--red);margin-top:3px">${escH(d.reason)}</div>`:'');
}
// Which products the salesman asked a discount on (app only, not printed).
// The outlet's sign-off taken on the review screen (app only, not printed).
// Local "14:05" (or "20/12 14:05") for a saved ISO time.
function _ocWhen(iso,withDay){
  const d=new Date(iso);if(!iso||isNaN(d))return'';
  const p=x=>String(x).padStart(2,'0');
  return(withDay?`${p(d.getDate())}/${p(d.getMonth()+1)} `:'')+`${p(d.getHours())}:${p(d.getMinutes())}`;
}
function _signoffPanel(o){
  const s=o&&o.signoff;
  if(!s||!(s.signature||s.stamp))return'';
  const ok=v=>typeof OrderDraft!=='undefined'?OrderDraft.imageOk(v):/^data:image\//.test(String(v||''));
  return`<div class="card" style="padding:10px 12px;margin-bottom:10px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">
    <span style="font-size:12px;font-weight:700">✍️ Signed by the outlet${s.name?': '+escH(s.name):''}</span>
    ${s.at?`<span style="font-size:11px;color:var(--tx3)">${escH(_ocWhen(s.at,true))}</span>`:''}
    <span style="margin-left:auto;display:flex;gap:6px">${ok(s.signature)?`<img src="${s.signature}" alt="Signature" style="height:40px;background:#fff;border-radius:6px;border:1px solid var(--bdr)">`:''}${ok(s.stamp)?`<img src="${s.stamp}" alt="Stamp" style="height:40px;border-radius:6px;border:1px solid var(--bdr)">`:''}</span></div>`;
}
async function _discountPanel(o){
  if(!(o.discount&&o.discount.amount>0)&&!(o.items||[]).some(it=>it.discount&&it.discount.amount>0))return'';
  const mins=isAdmin()?await loadMinPrices().catch(()=>({})):{};
  const {lines,total}=PriceFloor.discountLines(o,mins);
  if(!lines.length)return'';
  const st=o.discount&&o.discount.status||'pending';
  const stBadge=st==='approved'?'<span class="bdg bdg-grn" style="font-size:10px">Approved</span>':st==='rejected'?'<span class="bdg bdg-red" style="font-size:10px">Rejected</span>':'<span class="bdg bdg-ylw" style="font-size:10px">Waiting for approval</span>';
  const rows=lines.map(l=>`<tr style="border-top:1px solid var(--bdr)">
      <td style="padding:6px 4px;font-size:12px"><div style="font-weight:600">${escH(l.name)}</div><div style="font-size:10px;color:var(--tx3)">${escH(l.qtyDisplay)} · ${fmt(l.gross)}</div></td>
      <td style="padding:6px 4px;text-align:right;font-size:12px;white-space:nowrap"><div style="color:var(--red);font-weight:700">− ${fmt(l.amount)}</div><div style="font-size:10px;color:var(--tx3)">${l.type==='percent'?escH(String(l.value))+'%':l.pct!=null?escH(String(l.pct))+'%':''}</div></td>
      <td style="padding:6px 4px;text-align:right;font-size:12px;white-space:nowrap"><div>${l.netPrice==null?'—':fmt(l.netPrice)}<span style="font-size:10px;color:var(--tx3)">/pcs</span></div><div style="font-size:10px;color:var(--tx3)">was ${fmt(l.listPrice)}</div>${l.minPrice!=null?`<div style="font-size:10px;color:${l.belowMin?'var(--red)':'var(--tx3)'};font-weight:${l.belowMin?700:400}">🔒 min ${fmt(l.minPrice)}${l.belowMin?' ⚠️':''}</div>`:''}</td>
    </tr>`).join('');
  return `<div class="card" style="padding:12px;margin-bottom:10px">
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px"><span style="font-size:12px;font-weight:700">🏷️ Discount by product</span>${stBadge}<span style="margin-left:auto;font-size:12px;font-weight:700;color:var(--red)">− ${fmt(total)}</span></div>
    <div style="font-size:10px;color:var(--tx3);margin-bottom:4px">${lines.length} of ${(o.items||[]).length} product(s) · asked by ${escH(o.discount&&o.discount.requestedByName||userName(o.createdBy))}</div>
    <table style="width:100%;border-collapse:collapse"><thead><tr style="font-size:10px;color:var(--tx3);text-transform:uppercase;letter-spacing:.3px"><th style="text-align:left;padding:4px">Product</th><th style="text-align:right;padding:4px">Discount</th><th style="text-align:right;padding:4px">Price after</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}
// Step tracker in the order details.
function _deliveryTracker(o){
  const d=DeliveryStatus.deliveryInfo(o,todayStr());
  if(d.key==='cancelled')return'';
  const steps=DeliveryStatus.STEPS.map((s,i)=>{
    const on=i<=d.step, cur=i===d.step&&!d.done;
    const col=d.key==='failed'&&i===d.step?'var(--red)':on?'var(--acc)':'var(--bdr)';
    return `<div style="flex:1;min-width:0;text-align:center">
      <div style="height:4px;border-radius:2px;background:${col};margin-bottom:5px"></div>
      <div style="font-size:9px;line-height:1.2;color:${on?'var(--tx)':'var(--tx3)'};font-weight:${cur?'700':'500'}">${escH(i===5&&d.key==='partial'?'Partly delivered':i===4&&d.key==='failed'?'Failed':s)}</div></div>`;
  }).join('');
  const lines=[
    d.driver?`🧑‍✈️ Driver: <strong>${escH(d.driver)}</strong>`:'',
    d.date?`📅 Delivery date: <strong>${escH(d.date)}</strong>${d.late?' <span class="bdg bdg-red" style="font-size:9px">Late</span>':''}`:'',
    d.deliveredOn?`✅ Delivered on <strong>${escH(d.deliveredOn)}</strong>`:'',
    d.reason?`<span style="color:var(--red)">⚠️ ${escH(d.reason)}</span>`:'',
  ].filter(Boolean).join('<br>');
  return `<div class="card" style="padding:12px;margin-bottom:10px">
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"><span style="font-size:12px;font-weight:700">🚚 Delivery</span><span class="bdg ${d.cls}" style="font-size:10px">${d.icon} ${escH(d.label)}</span></div>
    <div style="display:flex;gap:4px">${steps}</div>
    ${lines?`<div style="font-size:12px;color:var(--tx2);margin-top:10px;line-height:1.7">${lines}</div>`:''}</div>`;
}

async function viewOrder(docId) {
  const _od=await window.__SF.getDoc(docRef('orders',docId));
  const o=_od.exists()?{_docId:_od.id,..._od.data()}:null;
  if(!o)return;
  const sBadge={Pending:'bdg-ylw',Confirmed:'bdg-blu',Assigned:'bdg-blu','In Transit':'bdg-acc',Delivered:'bdg-grn',Failed:'bdg-red',Cancelled:'bdg-red'};
  const outlet=allOutlets.find(x=>x.id===o.outletId)||{name:'Unknown',address:'',phone:''};
  const createdByUser=allUsers.find(u=>u.uid===o.createdBy)||{name:o.createdByName||'Unknown'};
  const discountInfo=o.discount&&o.discount.amount>0?o.discount:null;
  const company=await _invoiceCompany();
  const created=o.createdAt?.toDate?o.createdAt.toDate():(typeof o.createdAt==='string'?new Date(o.createdAt):null);
  const time=created&&!isNaN(created)?' '+created.toLocaleTimeString(LOC.locale,{hour:'numeric',minute:'2-digit',hour12:true}).toLowerCase():'';
  const invoiced=!!o.invoiceNo||o.type==='manual_invoice';
  const sheet=renderSalesInvoice({
    company, qrSvg:_einvoiceQrSvg(o),
    title:o.status==='Cancelled'?(invoiced?'Sales Invoice (CANCELLED)':'Sales Order (CANCELLED)'):invoiced?'Sales Invoice':'Sales Order',
    number:o.invoiceNo||o.id||o._docId, orderRef:o.invoiceNo&&o.id&&o.id!==o.invoiceNo?o.id:'',
    date:(o.date||'')+time, salesBy:createdByUser.name,
    customer:{id:outlet.code||outlet.customerCode||(outlet.id?String(outlet.id).slice(0,8).toUpperCase():''),name:outlet.name,address:outlet.address,mobile:outlet.phone},
    items:o.items||[], discountStatus:o.discount?o.discount.status:undefined, total:o.deliveredTotal!=null?o.deliveredTotal:o.total,
    sst:o.sst, transport:o.transportCost, paid:o.paidAmount, cashReturn:o.cashReturn, notes:o.notes,
  });
  // App-only status line, outside the printable invoice.
  const statusBar=`<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">
    <span class="bdg ${sBadge[o.status]||'bdg-gry'}">${escH(o.status||'')}</span>
    ${o.erpSynced?'<span class="bdg bdg-grn">✓ Synced to ERP</span>':'<span class="bdg bdg-ylw">⏳ Pending ERP sync</span>'}
    ${isAdmin()?VisitProof.badgeFor(o,{size:12}):''}
    <span id="ordSignedSlot"></span>
    ${discountInfo&&discountInfo.status!=='approved'?`<span class="bdg ${discountInfo.status==='rejected'?'bdg-red':'bdg-ylw'}">🏷️ Discount ${fmt(discountInfo.amount)} ${escH(discountInfo.status)}</span>`:''}
  </div>${(o.requestedItems||[]).length?`<div class="oc-req-box" style="margin-bottom:10px"><div class="oc-req-head">🔔 Requested if restocked <span>not on this invoice unless the office added it</span></div>
    ${o.requestedItems.map(r=>`<div style="font-size:12px;padding:3px 0">${escH(r.name)} — ${escH(r.qtyDisplay||String(r.qty))}</div>`).join('')}</div>`:''}`;
  const discPanel=await _discountPanel(o);
  const frBar=typeof fieldReturnBar==='function'?fieldReturnBar(o):'';
  const invoiceHtml=`${statusBar}${discPanel}${_signoffPanel(o)}${_deliveryTracker(o)}${frBar}<div id="invoiceContent" style="background:#fff">${sheet}</div>`;
  window.__currentInvoiceSheet=sheet;
  document.getElementById('mOrdDetTitle').textContent='Invoice — '+(o.invoiceNo||o.id||o._docId);
  document.getElementById('mOrdDetBody').innerHTML=invoiceHtml;
  window.__currentInvoiceOrder = o;
  openM('mOrderDetail');
  if(frBar&&typeof fieldReturnStatusFor==='function')fieldReturnStatusFor(o);
  if(typeof signedCopySlot==='function')signedCopySlot(o._docId,'ordSignedSlot');
}

// ── Invoice print / PDF / share ─────────────────────────────────────────
// Android app: Print opens Android's print screen (also "Save as PDF") via
// the StfmPrint plugin in MainActivity; PDF and Share build the PDF on the
// phone (html2canvas + jsPDF) and save it or hand it to the share sheet
// (Filesystem + Share plugins). Nothing opens a browser. In a web browser
// the same buttons use the browser's print, download and share.
function _invNative() { return !!window.Capacitor?.isNativePlatform?.(); }
function _invPlugin(name) {
  const C = window.Capacitor;
  if (!C?.isPluginAvailable?.(name)) return null;
  return C.Plugins?.[name] || (C.registerPlugin ? C.registerPlugin(name) : null);
}
function _invFileName() {
  const o = window.__currentInvoiceOrder || {};
  return String(o.invoiceNo || o.id || o._docId || 'invoice').replace(/[^A-Za-z0-9_-]+/g, '-') + '.pdf';
}
function _invDocHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${escH(_invFileName().replace(/\.pdf$/, ''))}</title><style>@page{size:A4;margin:17.5mm 10mm 12mm}body{margin:0;background:#fff}</style></head>
    <body>${window.__currentInvoiceSheet || ''}</body></html>`;
}
function _invNeedsUpdate(what) {
  showToast(`${what} needs the latest STSB app — install the new APK from your admin`, 'warn');
}

const _scriptLoads = {};
function _loadScriptOnce(src) {
  return _scriptLoads[src] || (_scriptLoads[src] = new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = src; el.onload = res;
    el.onerror = () => { delete _scriptLoads[src]; rej(new Error('Could not load ' + src)); };
    document.head.appendChild(el);
  }));
}

// Renders the invoice at A4 width off-screen and returns a jsPDF document.
async function _invBuildPdf() { return _pdfFromHtml(window.__currentInvoiceSheet || ''); }
// Any A4 sheet (516pt wide, white) as a jsPDF document: invoices, proformas.
async function _pdfFromHtml(html) {
  await Promise.all([_loadScriptOnce('vendor/html2canvas.js'), _loadScriptOnce('vendor/jspdf.js')]);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;background:#fff;z-index:-1';
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    if (document.fonts) await document.fonts.ready.catch(() => {});
    const canvas = await window.html2canvas(host, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
    // The sheet is 516pt wide and centred in the 794px (= A4 width) host,
    // so it goes on the page at 1:1 with its own side margins.
    const pageW = pdf.internal.pageSize.getWidth(), pageH = pdf.internal.pageSize.getHeight(), margin = 46;
    const imgW = pageW, imgH = canvas.height * imgW / canvas.width;
    const img = canvas.toDataURL('image/jpeg', 0.92);
    let shown = 0;
    while (shown < imgH) { // long invoices continue on further pages
      if (shown) pdf.addPage();
      pdf.addImage(img, 'JPEG', 0, margin - shown, imgW, imgH);
      shown += pageH - margin * 2;
    }
    return pdf;
  } finally { host.remove(); }
}

async function _invWriteFile(dir, path, pdf) {
  const fs = _invPlugin('Filesystem');
  const data = pdf.output('datauristring').split(',')[1];
  const r = await fs.writeFile({ path, data, directory: dir, recursive: true });
  return r.uri;
}

async function printInvoice() {
  if (!window.__currentInvoiceSheet) { showToast('No invoice open', 'warn'); return; }
  if (_invNative()) {
    const pr = _invPlugin('StfmPrint');
    if (!pr) { _invNeedsUpdate('Printing'); return; }
    try { await pr.print({ html: _invDocHtml(), name: _invFileName().replace(/\.pdf$/, '') }); }
    catch (e) { showToast('Could not print: ' + (e.message || e), 'error'); }
    return;
  }
  const print = document.getElementById('invoicePrintArea');
  print.innerHTML = `<div style="background:#fff">${window.__currentInvoiceSheet}</div>`;
  print.style.display = 'block';
  window.print();
  setTimeout(() => { print.style.display = 'none'; }, 1000);
}

async function downloadInvoicePDF() {
  if (!window.__currentInvoiceSheet) { showToast('No invoice open', 'warn'); return; }
  const name = _invFileName();
  showToast('Creating PDF…', 'info');
  try {
    const pdf = await _invBuildPdf();
    if (!_invNative()) { pdf.save(name); return; }
    if (!_invPlugin('Filesystem')) { _invNeedsUpdate('Saving PDFs'); return; }
    try {
      await _invWriteFile('DOCUMENTS', 'STSB/' + name, pdf);
      showToast(`PDF saved: Documents/STSB/${name}`, 'success');
    } catch (e) {
      // Some Android versions block shared Documents: offer it to save instead.
      const uri = await _invWriteFile('CACHE', name, pdf);
      const sh = _invPlugin('Share');
      if (sh) await sh.share({ title: name, files: [uri], dialogTitle: 'Save PDF to…' }).catch(() => {});
      else showToast('Could not save the PDF: ' + (e.message || e), 'error');
    }
  } catch (e) { showToast('Could not create the PDF: ' + (e.message || e), 'error'); }
}

async function shareInvoice() {
  const o = window.__currentInvoiceOrder;
  if (!o || !window.__currentInvoiceSheet) return;
  const co = _invoiceCompanyCache && _invoiceCompanyCache.name || INVOICE_DEFAULT_COMPANY.name;
  const text = `*${co}*\nInvoice: ${o.invoiceNo || o.id || o._docId}\nDate: ${o.date}\nOutlet: ${outletName(o.outletId)}\n*Total: ${fmt(o.deliveredTotal ?? o.total)}*`;
  const name = _invFileName();
  showToast('Preparing invoice…', 'info');
  try {
    const pdf = await _invBuildPdf();
    if (_invNative()) {
      const sh = _invPlugin('Share');
      if (!sh || !_invPlugin('Filesystem')) { _invNeedsUpdate('Sharing'); return; }
      const uri = await _invWriteFile('CACHE', name, pdf);
      await sh.share({ title: name, text, files: [uri], dialogTitle: 'Share invoice' });
      return;
    }
    const file = new File([pdf.output('blob')], name, { type: 'application/pdf' });
    if (navigator.canShare?.({ files: [file] })) { await navigator.share({ title: name, text, files: [file] }); return; }
    if (navigator.share) { await navigator.share({ title: name, text }); return; }
    pdf.save(name);
    navigator.clipboard?.writeText(text).catch(() => {});
    showToast('PDF downloaded and invoice details copied', 'success');
  } catch (e) {
    if (e && (e.name === 'AbortError' || /cancel/i.test(e.message || ''))) return; // closed the share sheet
    showToast('Could not share: ' + (e.message || e), 'error');
  }
}

// ═══════════════ MANUAL INVOICE BUILDER ═══════════════
// State for manual invoice items
let _manInvItems = [];  // { pid, name, sku, unit, price, ctnSize, ctnPrice, qty, ctnQty, pcsQty, qtyDisplay, lineTotal }

function openManualInvoice() {
  _manInvItems = [];
  // Reset form
  const outEl = document.getElementById('manInvOutlet');
  if(outEl){
    outEl.innerHTML='<option value="">Select outlet...</option>'+
      allOutlets.map(o=>`<option value="${o.id}">${o.name}${o.route?' ('+o.route+')':''}</option>`).join('');
  }
  const dateEl = document.getElementById('manInvDate');
  if(dateEl) dateEl.value = todayStr ? todayStr() : dayStr();
  const notesEl = document.getElementById('manInvNotes');
  if(notesEl) notesEl.value = '';
  _manInvRenderProducts('');
  _manInvRenderItems();
  openM('mManualInvoice');
}

function _manInvRenderProducts(srch) {
  const container = document.getElementById('manInvProductList');
  if(!container) return;
  const q = (srch||'').toLowerCase().trim();
  let prods = allProducts || [];
  if(q) prods = prods.filter(p =>
    (p.name||'').toLowerCase().includes(q) ||
    (p.sku||'').toLowerCase().includes(q) ||
    (p.category||'').toLowerCase().includes(q)
  );
  if(!prods.length){
    container.innerHTML='<div style="padding:16px;text-align:center;color:var(--tx3);font-size:12px">No products found</div>';
    return;
  }
  container.innerHTML = prods.map(p => {
    const inCart = _manInvItems.find(x=>x.pid===p.id);
    const ctnSz = p.ctnSize||p.ctn_size||0;
    const ctnPr = p.ctnPrice||p.ctn_price||0;
    const sqty  = p.stockQty??p.stock_qty??null;
    const stockLabel = sqty!==null
      ? `<span style="font-size:10px;color:${sqty<=0?'var(--red)':sqty<=(ctnSz||5)?'var(--ylw)':'var(--grn)'}">📦 ${sqty}pcs${ctnSz&&sqty>0?' / '+Math.floor(sqty/ctnSz)+'ctn':''}</span>`
      : '';
    return`<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--bdr);background:${inCart?'rgba(34,197,94,.06)':'transparent'}">
      ${p.photo?`<img src="${p.photo}" style="width:36px;height:36px;border-radius:7px;object-fit:cover;flex-shrink:0">`:`<div style="width:36px;height:36px;border-radius:7px;background:var(--s2);display:flex;align-items:center;justify-content:center;font-size:16px;flex-shrink:0">📦</div>`}
      <div style="flex:1;min-width:0">
        <div style="font-size:12px;font-weight:700;color:var(--tx)">${p.name}${p.sku?`<span style="font-size:10px;color:var(--tx3);margin-left:4px">[${p.sku}]</span>`:''}</div>
        <div style="font-size:11px;color:var(--tx3)">${p.category||''}${p.unit?' · '+p.unit:''}</div>
        <div style="display:flex;gap:8px;align-items:center;margin-top:2px">
          <span style="font-size:11px;font-weight:700;color:var(--acc)">${fmt(p.price)}/pcs</span>
          ${ctnPr&&ctnSz?`<span style="font-size:10px;color:var(--tx2)">${fmt(ctnPr)}/${ctnSz}pcs ctn</span>`:''}
          ${stockLabel}
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
        ${inCart
          ? `<span style="font-size:10px;color:var(--grn);font-weight:700">✓ Added</span>
             <button class="btn btn-ghost btn-xs" onclick="_manInvEditItem('${p.id}')">Edit</button>`
          : `<button class="btn btn-primary btn-xs" onclick="_manInvAddProduct('${p.id}')">+ Add</button>`}
      </div>
    </div>`;
  }).join('');
}

function _manInvAddProduct(pid) {
  const p = allProducts.find(x=>x.id===pid);
  if(!p) return;
  // Show inline qty picker inside the product row
  _manInvOpenQtyPanel(p, 0, 0);
}

function _manInvEditItem(pid) {
  const item = _manInvItems.find(x=>x.pid===pid);
  const p = allProducts.find(x=>x.id===pid);
  if(!p) return;
  _manInvOpenQtyPanel(p, item?.ctnQty||0, item?.pcsQty||0);
}

let _manInvPickerPid = null;
function _manInvOpenQtyPanel(p, initCtn=0, initPcs=0) {
  _manInvPickerPid = p.id;
  const panel = document.getElementById('manInvQtyPanel');
  if(!panel) return;
  const ctnSz = p.ctnSize||p.ctn_size||0;
  const ctnPr = p.ctnPrice||p.ctn_price||(p.price*(ctnSz||1));
  const sqty  = p.stockQty??p.stock_qty??null;
  panel.innerHTML = `
    <div style="background:var(--s1);border:1px solid var(--acc);border-radius:var(--r);padding:14px;margin-bottom:10px">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:10px">
        <div>
          <div style="font-size:13px;font-weight:700;color:var(--tx)">${p.name}</div>
          <div style="font-size:11px;color:var(--tx3)">${fmt(p.price)}/pcs${ctnSz?` · ${fmt(ctnPr)}/${ctnSz}pcs ctn`:''}</div>
          ${sqty!==null?`<div style="font-size:10px;color:${sqty<=0?'var(--red)':'var(--grn)'}">Stock: ${sqty} pcs</div>`:''}
        </div>
        <button onclick="document.getElementById('manInvQtyPanel').innerHTML=''" style="background:0 0;border:none;color:var(--tx3);cursor:pointer;font-size:16px">✕</button>
      </div>
      ${ctnSz?`
      <div style="margin-bottom:10px">
        <div style="font-size:11px;color:var(--tx2);margin-bottom:4px;font-weight:600">🗃️ Cartons (1 ctn = ${ctnSz} pcs · ${fmt(ctnPr)} each)</div>
        <div style="display:flex;align-items:center;gap:8px">
          <button onclick="var i=document.getElementById('manInvCtnQty');i.value=Math.max(0,(parseInt(i.value)||0)-1)" class="btn btn-ghost btn-sm" style="width:36px;height:36px;padding:0;font-size:18px">−</button>
          <input id="manInvCtnQty" type="number" min="0" value="${initCtn}" class="finp" style="flex:1;text-align:center;font-size:18px;font-weight:700;padding:6px">
          <button onclick="var i=document.getElementById('manInvCtnQty');i.value=(parseInt(i.value)||0)+1" class="btn btn-ghost btn-sm" style="width:36px;height:36px;padding:0;font-size:18px;color:var(--acc)">+</button>
        </div>
      </div>`:''}
      <div style="margin-bottom:12px">
        <div style="font-size:11px;color:var(--tx2);margin-bottom:4px;font-weight:600">📦 Pieces (${fmt(p.price)} each)</div>
        <div style="display:flex;align-items:center;gap:8px">
          <button onclick="var i=document.getElementById('manInvPcsQty');i.value=Math.max(0,(parseInt(i.value)||0)-1)" class="btn btn-ghost btn-sm" style="width:36px;height:36px;padding:0;font-size:18px">−</button>
          <input id="manInvPcsQty" type="number" min="0" value="${initPcs}" class="finp" style="flex:1;text-align:center;font-size:18px;font-weight:700;padding:6px">
          <button onclick="var i=document.getElementById('manInvPcsQty');i.value=(parseInt(i.value)||0)+1" class="btn btn-ghost btn-sm" style="width:36px;height:36px;padding:0;font-size:18px;color:var(--acc)">+</button>
        </div>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn btn-ghost btn-sm" style="flex:1" onclick="document.getElementById('manInvQtyPanel').innerHTML=''">Cancel</button>
        <button class="btn btn-primary btn-sm" style="flex:1" onclick="_manInvConfirmAdd()">✓ Add to Invoice</button>
      </div>
    </div>`;
  panel.scrollIntoView({behavior:'smooth',block:'nearest'});
}

function _manInvConfirmAdd() {
  const p = allProducts.find(x=>x.id===_manInvPickerPid);
  if(!p) return;
  const ctnSz = p.ctnSize||p.ctn_size||0;
  const ctnPr = p.ctnPrice||p.ctn_price||(p.price*(ctnSz||1));
  const ctnQty = parseInt(document.getElementById('manInvCtnQty')?.value||0)||0;
  const pcsQty = parseInt(document.getElementById('manInvPcsQty')?.value||0)||0;
  const totalPcs = (ctnQty * (ctnSz||1)) + pcsQty;

  if(totalPcs <= 0){ showToast('Enter a quantity','warn'); return; }

  const ctnTotal = ctnQty * ctnPr;
  const pcsTotal = pcsQty * p.price;
  const lineTotal = ctnTotal + pcsTotal;
  const qtyDisplay = ctnSz&&ctnQty>0
    ? (pcsQty>0?`${ctnQty}ctn+${pcsQty}pcs`:`${ctnQty}ctn`)
    : `${totalPcs}pcs`;

  _manInvItems = _manInvItems.filter(x=>x.pid!==p.id);
  _manInvItems.push({
    pid:p.id, name:p.name, sku:p.sku||'', unit:p.unit||'pcs',
    price:p.price, ctnPrice:ctnPr, ctnSize:ctnSz,
    qty:totalPcs, ctnQty, pcsQty, qtyDisplay, lineTotal
  });

  document.getElementById('manInvQtyPanel').innerHTML='';
  _manInvPickerPid=null;
  _manInvRenderProducts(document.getElementById('manInvSearch')?.value||'');
  _manInvRenderItems();
  showToast(`${p.name} added — ${qtyDisplay}`,'success');
}

function _manInvRenderItems() {
  const container = document.getElementById('manInvCartItems');
  if(!container) return;
  if(!_manInvItems.length){
    container.innerHTML='<div style="padding:16px;text-align:center;color:var(--tx3);font-size:12px">No items added yet</div>';
    document.getElementById('manInvTotal') && (document.getElementById('manInvTotal').textContent=LOC.money(0,{group:false}));
    return;
  }
  const total = _manInvItems.reduce((s,x)=>s+x.lineTotal,0);
  container.innerHTML = _manInvItems.map((item,i)=>`
    <div style="display:flex;align-items:center;gap:8px;padding:9px 12px;border-bottom:1px solid var(--bdr)">
      <div style="flex:1;min-width:0">
        <div style="font-size:12px;font-weight:700;color:var(--tx)">${item.name}${item.sku?`<span style="font-size:10px;color:var(--tx3);margin-left:4px">[${item.sku}]</span>`:''}</div>
        <div style="font-size:11px;color:var(--tx3)">${item.qtyDisplay}</div>
      </div>
      <div style="font-size:12px;font-weight:700;color:var(--acc);flex-shrink:0">${fmt(item.lineTotal)}</div>
      <button onclick="_manInvEditItem('${item.pid}')" style="background:0 0;border:none;color:var(--tx3);cursor:pointer;font-size:13px;padding:0 2px" title="Edit">✏️</button>
      <button onclick="_manInvItems.splice(${i},1);_manInvRenderItems();_manInvRenderProducts(document.getElementById('manInvSearch')?.value||'')" style="background:0 0;border:none;color:var(--tx3);cursor:pointer;font-size:13px;padding:0 2px" title="Remove">✕</button>
    </div>`).join('');
  if(document.getElementById('manInvTotal'))
    document.getElementById('manInvTotal').textContent=fmt(total);
}

async function saveManualInvoice() {
  const outletId = document.getElementById('manInvOutlet')?.value;
  if(!outletId){showToast('Select an outlet','error');return;}
  if(!_manInvItems.length){showToast('Add at least one product','error');return;}

  const date = document.getElementById('manInvDate')?.value || dayStr();
  const notes = document.getElementById('manInvNotes')?.value||'';
  const total = _manInvItems.reduce((s,x)=>s+x.lineTotal,0);
  const ordId = 'INV-'+uid6();

  try {
    // Save as a confirmed order (manual invoices skip approval)
    await sfAdd('orders',{
      id:ordId, outletId,
      items:_manInvItems.map(x=>({
        pid:x.pid, name:x.name, sku:x.sku, unit:x.unit,
        price:x.price, ctnPrice:x.ctnPrice, ctnSize:x.ctnSize,
        qty:x.qty, ctnQty:x.ctnQty, pcsQty:x.pcsQty,
        qtyDisplay:x.qtyDisplay, _lineTotal:x.lineTotal
      })),
      subtotal:total, total,
      discount:null,
      date, notes,
      status:'Confirmed',
      type:'manual_invoice',
      approvedBy:CU.uid, approvedAt:new Date().toISOString(), approvedByName:CU.name,
      erpSynced:false, erpHeld:false,
      createdBy:CU.uid, createdByName:CU.name,
      createdAt:window.__SF.serverTimestamp()
    });

    // ERP sync happens server-side (erpBridge) from the saved invoice items

    closeM('mManualInvoice');
    _manInvItems=[];
    showToast(`Manual Invoice ${ordId} created ✅ · Sent to ERP`,'success');
    invalidateDashCache();loadOrders();renderDashboard();updateBadges();
  } catch(e){
    showToast('Failed to save invoice: '+e.message,'error');
    console.error('[manualInvoice]',e);
  }
}
