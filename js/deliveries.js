// ═══════════════ DELIVERIES (Admin View) ═══════════════
async function loadDeliveries() {
  if(!seesZone()){showToast('Access denied','error');return;}
  const srch=(document.getElementById('delivAdminSrch')?.value||'').toLowerCase();
  const statusF=document.getElementById('delivAdminStatus')?.value||'';
  // NOTE: Delivery man filter removed — assignment is handled by ERP

  const {where}=window.__SF;
  const ordDocs=await sfGet('orders');
  let orders=ordDocs.map(d=>({_docId:d.id,...d.data()}))
    .filter(o=>['Confirmed','Assigned','In Transit','Delivered','Failed'].includes(o.status));

  if(srch)orders=orders.filter(o=>(o.id||o._docId).toLowerCase().includes(srch)||outletName(o.outletId).toLowerCase().includes(srch));
  if(statusF)orders=orders.filter(o=>o.status===statusF);
  orders.sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));

  // Stats
  const assigned=orders.filter(o=>o.status==='Assigned').length;
  const inTransit=orders.filter(o=>o.status==='In Transit').length;
  const delivered=orders.filter(o=>o.status==='Delivered').length;
  const failed=orders.filter(o=>o.status==='Failed').length;
  const statsEl=document.getElementById('delivAdminStats');
  if(statsEl)statsEl.innerHTML=
    statC('📋','Assigned',assigned,'Pending pickup','#f59e0b')+
    statC('🚚','In Transit',inTransit,'On the way','#3b82f6')+
    statC('✅','Delivered',delivered,'Completed','#22c55e')+
    statC('❌','Failed',failed,'Issues','#ef4444');

  const sBadge={Confirmed:'bdg-blu',Assigned:'bdg-ylw','In Transit':'bdg-acc',Delivered:'bdg-grn',Failed:'bdg-red'};
  const tbody=document.getElementById('delivAdminTbody');
  if(!tbody)return;
  tbody.innerHTML=orders.map(o=>{
    const outlet=allOutlets.find(x=>x.id===o.outletId)||{};
    // Stock status column
    const stockInfo = o.stockDeducted
      ? `<span class="bdg bdg-grn" style="font-size:10px">✅ Deducted</span>`
      : o.status==='Delivered'
        ? `<span class="bdg bdg-ylw" style="font-size:10px">⏳ Pending</span>`
        : `<span style="font-size:11px;color:var(--tx3)">—</span>`;
    // Tap a delivery to open its invoice (print, PDF, share).
    return`<tr onclick="viewOrder('${o._docId}')" style="cursor:pointer" title="Open invoice">
      <td><span style="font-family:'Syne',sans-serif;font-weight:700;font-size:12px;color:var(--acc);text-decoration:underline">${o.id||o._docId}</span>
          ${o.erpSynced?'<span class="bdg bdg-grn" style="font-size:9px;margin-left:3px">ERP✓</span>':''}</td>
      <td style="font-size:12px">${outletName(o.outletId)}</td>
      <td style="font-size:11px;color:var(--tx2)">${outlet.route?`<span class="bdg bdg-pur" style="font-size:10px">🗺️ ${outlet.route}</span>`:'—'}</td>
      <td><span style="font-family:'Syne',sans-serif;font-weight:700;color:var(--acc)">${fmt(o.total)}</span></td>
      <td><span class="bdg ${sBadge[o.status]||'bdg-gry'}">${o.status}</span></td>
      <td>${stockInfo}</td>
    </tr>`;
  }).join('')||'<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--tx3)">No deliveries found</td></tr>';

  // Badge: show count of Delivered orders with pending stock deduction
  const pendingStock=orders.filter(o=>o.status==='Delivered'&&!o.stockDeducted).length;
  const badge=document.getElementById('delivAdminBadge');
  if(badge){badge.textContent=pendingStock;badge.style.display=pendingStock?'':'none';}
}

// ── Delivery assignment is handled by ERP — these are stubs ──────────────────
function openAssignDelivery(ordDocId) {
  alert('🚚 Delivery assignment is managed by the ERP system.\n\nPlease log into the ERP portal to assign a delivery man and schedule the delivery for order ' + ordDocId + '.');
}

function saveDeliveryAssignment() {
  // No-op — ERP handles this
  if(typeof closeM === 'function') closeM('mAssignDelivery');
}

async function markDelivered(ordDocId) {
  if(!confirm('Mark this order as delivered? This will permanently deduct stock from ERP inventory.'))return;
  // Stock is deducted server-side (erpBridge) when the status becomes Delivered;
  // the order's stockDeducted flag turns on once that has happened.
  await sfUpdate('orders', ordDocId, {
    status: 'Delivered',
    deliveredAt: new Date().toISOString(),
    deliveredBy: CU.uid,
  });
  showToast('Order marked as Delivered ✅ — stock is being deducted in ERP', 'success');
  invalidateDashCache(); loadDeliveries(); renderDashboard();
}

async function markDeliveryFailed(ordDocId) {
  const reason=prompt('Reason for failed delivery (optional):');
  if(reason===null)return;
  await sfUpdate('orders',ordDocId,{
    status:'Failed',
    failureReason:reason||'',
    failedAt:new Date().toISOString(),
  });
  showToast('Delivery marked as failed','warn');
  loadDeliveries();
}

async function reopenFailedDelivery(ordDocId) {
  if(!isAdmin()){showToast('Admin only','error');return;}
  if(!confirm('Reopen this failed delivery? It will go back to Confirmed status and can be reassigned.'))return;
  await sfUpdate('orders',ordDocId,{
    status:'Confirmed',
    failureReason:'',
    failedAt:'',
    deliveryManId:'',
    deliveryManName:'',
    reopenedAt:new Date().toISOString(),
    reopenedBy:CU.uid,
  });
  showToast('Delivery reopened — ready to reassign 🔄','success');
  loadDeliveries();
  updateBadges();
}

// ═══════════════ DELIVERIES (Delivery Man View) ═══════════════
async function loadMyDeliveries() {
  const srch=(document.getElementById('delivSrch')?.value||'').toLowerCase();
  const statusF=document.getElementById('delivStatusFilter')?.value||'';
  const {where}=window.__SF;
  const ordDocs=await sfGet('orders',[where('deliveryManId','==',CU.uid)]);
  let orders=ordDocs.map(d=>({_docId:d.id,...d.data()}));
  _dmOrders=Object.fromEntries(orders.map(o=>[o._docId,o]));
  // Frozen / fresh goods on board today: temperature check first (js/cold-chain-ui.js).
  try{if(typeof coldChainBar==='function')coldChainBar(orders.filter(o=>(o.deliveryDate||o.date||'')<=todayStr()));}catch(e){console.warn('[ColdChain]',e);}
  // Cash taken today, to hand over to the cashier (js/cash-handover-ui.js).
  if(typeof cashHandoverBar==='function')cashHandoverBar();
  if(srch)orders=orders.filter(o=>(o.id||o._docId).toLowerCase().includes(srch)||outletName(o.outletId).toLowerCase().includes(srch));
  if(statusF)orders=orders.filter(o=>o.status===statusF);
  orders.sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));

  // Summary
  const total=orders.length;
  const pending=orders.filter(o=>o.status==='Assigned').length;
  const done=orders.filter(o=>o.status==='Delivered').length;
  const transit=orders.filter(o=>o.status==='In Transit').length;
  const summEl=document.getElementById('delivSummary');
  if(summEl)summEl.innerHTML=`
    <div class="cs-card"><div class="cs-v" style="color:var(--ylw)">${pending}</div><div class="cs-l">Assigned</div></div>
    <div class="cs-card"><div class="cs-v" style="color:var(--blu)">${transit}</div><div class="cs-l">In Transit</div></div>
    <div class="cs-card"><div class="cs-v" style="color:var(--grn)">${done}</div><div class="cs-l">Delivered</div></div>`;

  const list=document.getElementById('deliveryList');
  if(!list)return;

  // Update sidebar badge
  const badge=document.getElementById('delivBadge');
  if(badge){badge.textContent=pending;badge.style.display=pending?'':'none';}

  if(!orders.length){
    list.innerHTML=`<div style="text-align:center;padding:40px;color:var(--tx3)">
      <div style="font-size:40px;margin-bottom:12px">🚚</div>
      <div style="font-size:14px;font-weight:600">No deliveries assigned</div>
      <div style="font-size:12px;margin-top:6px">Your admin will assign orders to you</div>
    </div>`;
    return;
  }

  const sBadge={Assigned:'bdg-ylw','In Transit':'bdg-acc',Delivered:'bdg-grn',Failed:'bdg-red'};
  list.innerHTML=orders.map(o=>{
    const outlet=allOutlets.find(x=>x.id===o.outletId)||{name:'Unknown',address:'',phone:'',lat:null,lng:null};
    const hasPinned=!!(outlet.lat&&outlet.lng);
    return`<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);padding:16px;margin-bottom:12px">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:10px">
        <div>
          <div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:700">${o.id||o._docId}</div>
          <div style="font-size:12px;color:var(--tx2);margin-top:2px">📅 ${o.deliveryDate||o.date||'—'}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">
          <span class="bdg ${sBadge[o.status]||'bdg-gry'}">${o.status}</span>
          ${o.pickStatus==='packed'?'<span class="bdg bdg-grn" style="font-size:10px">📦 Packed</span>':o.pickStatus==='picking'?'<span class="bdg bdg-ylw" style="font-size:10px">🧺 Picking</span>':''}
        </div>
      </div>
      <div style="background:var(--s2);border-radius:var(--r2);padding:11px;margin-bottom:10px">
        <div style="font-weight:700;font-size:13px;margin-bottom:2px">🏪 ${outlet.name}</div>
        ${outlet.route?`<div style="font-size:11px;color:var(--pur)">🗺️ ${outlet.route}</div>`:''}
        ${outlet.phone?`<div style="font-size:11px;color:var(--tx2)">📞 ${outlet.phone}</div>`:''}
        ${outlet.address?`<div style="font-size:11px;color:var(--tx3)">📍 ${outlet.address}</div>`:''}
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
        <span style="font-size:12px;color:var(--tx2)">${(o.items||[]).length} item(s)</span>
        <span style="font-family:'Syne',sans-serif;font-size:18px;font-weight:800;color:var(--acc)">${fmt(o.total)}</span>
      </div>
      ${o.status==='Delivered'?`<div style="font-size:12px;margin-bottom:10px;color:var(--tx2)">${o.partial?'🟡 Partly delivered · '+fmt(o.deliveredTotal):'✅ Delivered in full'}${o.paymentMethod?` · ${PAY_METHODS[o.paymentMethod]||o.paymentMethod}${Number(o.paymentAmount)?' '+fmt(o.paymentAmount):''}`:''}</div>`:''}
      ${o.status==='Failed'?`<div style="font-size:12px;margin-bottom:10px;color:var(--red)">❌ Not delivered${o.failureReason?' · '+escH(o.failureReason):''}</div>`:''}
      ${o.deliveryNotes?`<div style="background:rgba(245,158,11,.07);border:1px solid rgba(245,158,11,.2);border-radius:var(--r2);padding:8px 10px;font-size:11px;color:var(--ylw);margin-bottom:10px">📝 ${o.deliveryNotes}</div>`:''}
      <div style="display:flex;gap:7px;flex-wrap:wrap">
        ${o.status==='Assigned'?`<button class="btn btn-blu btn-sm" style="flex:1" onclick="startDelivery('${o._docId}')">🚚 Start Delivery</button>`:''}
        ${o.status==='In Transit'?`<button class="btn btn-grn btn-sm" style="flex:1" onclick="openCompleteDelivery('${o._docId}')">✅ Complete Delivery</button>`:''}
        <button class="btn btn-ghost btn-sm" style="flex:1" onclick="_dmDirections('${o._docId}')" ${hasPinned||outlet.address?'':'disabled title="No location or address saved"'}>🗺️ Direction</button>
        <button class="btn btn-ghost btn-sm" style="flex:1" onclick="_dmWhatsApp('${o._docId}')" ${outlet.phone?'':'disabled title="No phone number saved"'}>💬 WhatsApp</button>
        ${outlet.phone?`<a class="btn btn-ghost btn-sm" href="tel:${escH(String(outlet.phone).replace(/[^\d+]/g,''))}">📞 Call</a>`:''}
        <button class="btn btn-ghost btn-sm" onclick="viewOrder('${o._docId}')">👁 Details</button>
      </div>
    </div>`;
  }).join('');
}

// Direction: the pinned spot, or the address when no pin was saved.
// WhatsApp: tells the shop which order is on the way.
let _dmOrders={};
function _dmOutlet(ordDocId){const o=_dmOrders[ordDocId]||{};return [o,allOutlets.find(x=>x.id===o.outletId)||{}];}
function _dmDirections(ordDocId){
  const [,out]=_dmOutlet(ordDocId);
  const dest=out.lat&&out.lng?`${out.lat},${out.lng}`:out.address?encodeURIComponent(out.address):'';
  if(!dest){showToast('No location or address saved for this outlet','warn');return;}
  window.open(`https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=driving`,'_blank');
}
function _dmWhatsApp(ordDocId){
  const [o,out]=_dmOutlet(ordDocId);
  const raw=String(out.phone||'').replace(/\D/g,'');
  if(!raw){showToast('No phone number saved for this outlet','warn');return;}
  const intl=LOC.intl(raw);
  const msg=`Hello ${out.name||''}, this is ${CU.name} from Sairah Trading. I am on the way with your order ${o.id||ordDocId} (${fmt(o.deliveredTotal??o.total)}).`;
  window.open(`https://wa.me/${intl}?text=${encodeURIComponent(msg)}`,'_blank');
}

async function startDelivery(ordDocId) {
  await sfUpdate('orders',ordDocId,{
    status:'In Transit',
    inTransitAt:new Date().toISOString(),
    inTransitBy:CU.uid,
  });
  showToast('Delivery started 🚚 — drive safe!','success');
  loadMyDeliveries();
}

// ── Complete a delivery: full, partial or failed, with proof ───────────────
// Partial deliveries record the quantity handed over per line; the server
// deducts only that from stock and releases the rest of the reservation.
// The proof (photo, receiver, GPS) is stored once in deliveryProofs/{order}.
const FAIL_REASONS=['Customer not available','Shop closed','Customer refused','Wrong address','Payment not ready','Other'];
const PAY_METHODS={cash:'💵 Cash',cheque:'🧾 Cheque',online:'🏦 Online',pending:'📒 Credit (not paid)'};
const PAY_MODE={cash:'Cash',cheque:'Cheque',online:'Online Transfer'}; // collection "mode", as in the Collection page
let _podPhoto='', _cdOrder=null, _cdSigned=false, _cdMerchant=null, _cdInvPhoto='';
// The company's own QR (js/merchant.js, ERP → Settings → 💳 Collections):
// offered only when approved. The customer pays into the company's account;
// finance confirms it reached the bank before it counts as paid.
async function _merchantCfg() {
  try { const s=await window.__SF.getDoc(rootDocRef('stsb_config','merchant')); return s.exists()?s.data():null; }
  catch(e){ return null; }
}
function _cdModeName(m) { return m==='qr' ? (window.Merchant?window.Merchant.config(_cdMerchant).qrName:'DuitNow QR') : PAY_MODE[m]; }
function _cdPayMethods() {
  const M=window.Merchant, qr=M&&M.qrReady(_cdMerchant);
  return qr ? {cash:PAY_METHODS.cash, qr:'📱 '+M.config(_cdMerchant).qrName, cheque:PAY_METHODS.cheque, online:PAY_METHODS.online, pending:PAY_METHODS.pending} : PAY_METHODS;
}

async function openCompleteDelivery(ordDocId) {
  const snap=await window.__SF.getDoc(docRef('orders',ordDocId));
  if(!snap.exists()){showToast('Order not found','error');return;}
  const o=snap.data();
  _podPhoto=''; _cdOrder=o; _cdSigned=false; _cdInvPhoto='';
  _cdMerchant=await _merchantCfg();
  const credit=o.payTerms&&!/^(cod|cash)$/i.test(String(o.payTerms));
  document.getElementById('mCompleteDelivery')?.remove();
  const el=document.createElement('div');
  el.className='moverlay'; el.id='mCompleteDelivery';
  el.innerHTML=`<div class="modal"><div class="mhdr"><div class="mttl">🚚 Complete ${o.id||ordDocId}</div><button class="mcls" onclick="closeM('mCompleteDelivery')">✕</button></div>
    <div class="mbody">
      <div class="fgrp"><label class="flbl">Outcome</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <label class="bdg bdg-grn" style="cursor:pointer;padding:8px 10px"><input type="radio" name="cdOutcome" value="full" checked onchange="_cdOutcome()"> Delivered in full</label>
          <label class="bdg bdg-ylw" style="cursor:pointer;padding:8px 10px"><input type="radio" name="cdOutcome" value="partial" onchange="_cdOutcome()"> Partly delivered</label>
          <label class="bdg bdg-red" style="cursor:pointer;padding:8px 10px"><input type="radio" name="cdOutcome" value="failed" onchange="_cdOutcome()"> Not delivered</label>
        </div></div>
      <div id="cdPartial" style="display:none">
        <div class="flbl" style="margin-bottom:6px">Quantity handed over</div>
        ${(o.items||[]).map((it,i)=>`<div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
          <div style="flex:1;font-size:12px">${it.name||'Item'} <span style="color:var(--tx3)">(ordered ${it.qty})</span></div>
          <input class="finp cd-qty" data-i="${i}" data-max="${Number(it.qty)||0}" type="number" min="0" max="${Number(it.qty)||0}" step="any" value="${Number(it.qty)||0}" style="width:90px" oninput="_cdDue()">
        </div>`).join('')}
      </div>
      <div id="cdFailed" style="display:none" class="fgrp"><label class="flbl">Reason *</label>
        <select class="finp" id="cdReason">${FAIL_REASONS.map(r=>`<option>${r}</option>`).join('')}</select></div>
      <div id="cdPay" class="cd-pay">
        <div class="flbl" style="margin-bottom:6px">💰 Payment <span id="cdDue" style="float:right;color:var(--acc)"></span></div>
        <div class="cd-pay-opts">${Object.entries(_cdPayMethods()).map(([k,l])=>`<label><input type="radio" name="cdPayM" value="${k}" ${k===(credit?'pending':'cash')?'checked':''} onchange="_cdPayM()"><span>${l}</span></label>`).join('')}</div>
        <div id="cdAmtRow" class="fgrp" style="margin:10px 0 0"><label class="flbl">Amount received (RM)</label><input class="finp" id="cdAmt" type="number" min="0" step="0.01" inputmode="decimal"></div>
        <div id="cdChq" style="display:none;margin-top:8px"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <input class="finp" id="cdChqNo" placeholder="Cheque no. *"><input class="finp" id="cdChqBank" placeholder="Bank"></div>
          <label class="flbl" style="margin-top:6px">Cheque date</label><input class="finp" id="cdChqDate" type="date"></div>
        <div id="cdOnl" style="display:none;margin-top:8px"><input class="finp" id="cdRef" placeholder="Transfer reference / TNG / DuitNow ID *"></div>
        <div id="cdQr" style="display:none;margin-top:8px;text-align:center">${window.Merchant&&window.Merchant.qrReady(_cdMerchant)?`<img src="${escH(window.Merchant.config(_cdMerchant).qrImage)}" alt="" style="width:220px;max-width:100%;border-radius:10px;background:#fff;padding:6px">
          <div style="font-size:12px;color:var(--tx2);margin:6px 0">${escH(window.Merchant.config(_cdMerchant).qrAccount)}</div>
          <div style="font-size:12px;color:var(--tx3);margin-bottom:6px">The customer scans and pays the amount above. Enter the reference from their banking app. Finance confirms it reached the bank before it counts as paid.</div>
          <input class="finp" id="cdQrRef" placeholder="Payment reference from the customer's app *">`:''}</div>
        <div id="cdPayHint" style="font-size:11px;color:var(--tx3);margin-top:6px"></div>
      </div>
      <div class="fgrp"><label class="flbl" id="cdReceiverLbl">Received by *</label><input class="finp" id="cdReceiver" placeholder="Name of person who received the goods"></div>
      <div class="fgrp"><label class="flbl">Note</label><input class="finp" id="cdNote" placeholder="Optional"></div>
      <div class="fgrp"><label class="flbl">Photo proof</label>
        <input type="file" accept="image/*" capture="environment" id="cdPhotoInp" onchange="_cdPhoto(this)" style="font-size:12px">
        <img id="cdPhotoPrev" style="display:none;margin-top:8px;max-width:100%;max-height:160px;border-radius:8px">
      </div>
      <div class="fgrp" id="cdSigWrap"><label class="flbl">Customer signature <button type="button" class="btn btn-ghost btn-xs" style="float:right" onclick="_cdSigClear()">Clear</button></label>
        <canvas id="cdSig" width="600" height="200" style="width:100%;height:130px;background:#fff;border:1px dashed var(--bdr);border-radius:8px;touch-action:none"></canvas>
        <div style="font-size:11px;color:var(--tx3);margin-top:4px">The customer signs with a finger.</div>
      </div>
      <div class="fgrp" id="cdInvWrap" style="display:none;border:1px solid var(--ylw);border-radius:8px;padding:10px">
        <label class="flbl">📄 Invoice copy with the customer's chop and signature *</label>
        <div style="font-size:11px;color:var(--tx3);margin-bottom:6px">On credit: take a clear photo of our invoice copy after the customer chops and signs it. The office uses it to ask for payment.</div>
        <input type="file" accept="image/*" capture="environment" id="cdInvInp" onchange="_cdInvPhotoTake(this)" style="font-size:12px">
        <img id="cdInvPrev" alt="Signed invoice copy" style="display:none;margin-top:8px;max-width:100%;max-height:200px;border-radius:8px">
        <label style="display:flex;gap:6px;align-items:center;font-size:12px;margin-top:8px"><input type="checkbox" id="cdInvMissing" onchange="_cdInvShow()"> Could not get it chopped and signed</label>
        <select class="finp" id="cdInvReason" style="display:none;margin-top:6px">${(window.Receipts?Receipts.MISSING_REASONS:['Other']).map(r=>`<option>${escH(r)}</option>`).join('')}</select>
      </div>
      <div style="font-size:11px;color:var(--tx3)">${typeof _userLat==='number'&&_userLat?'📍 Your location will be attached':'📍 Location unavailable — turn on GPS for proof of location'}</div>
    </div>
    <div class="mfoot"><button class="btn btn-ghost" onclick="closeM('mCompleteDelivery')">Cancel</button><button class="btn btn-primary" id="cdSave" onclick="saveCompleteDelivery('${ordDocId}')">Save</button></div></div>`;
  document.body.appendChild(el);
  _cdDue(true);
  _cdPayM();
  openM('mCompleteDelivery');
  setTimeout(_cdSigInit,0);
}

// Value of what is being handed over: the order total, or for a partial
// delivery the share delivered. Sets the amount box to it unless edited.
function _cdDeliveredValue() {
  const o=_cdOrder||{}, items=o.items||[];
  const v=document.querySelector('input[name="cdOutcome"]:checked')?.value;
  if(v!=='partial') return Number(o.total)||0;
  const qtys=[...document.querySelectorAll('.cd-qty')].map(i=>({qty:Math.max(0,Math.min(Number(i.value)||0,Number(i.dataset.max)||0))}));
  return _deliveredTotal(items,qtys,o.total);
}
function _cdDue(init) {
  const due=_cdDeliveredValue(), amt=document.getElementById('cdAmt');
  const d=document.getElementById('cdDue'); if(d) d.textContent='Due '+fmt(due);
  if(amt&&(init||!amt.dataset.edited)) amt.value=due.toFixed(2);
  if(amt&&!amt.__wired){ amt.__wired=true; amt.addEventListener('input',()=>{amt.dataset.edited='1';_cdPayHint();}); }
  _cdPayHint();
}
function _cdPayM() {
  const m=document.querySelector('input[name="cdPayM"]:checked')?.value||'cash';
  document.getElementById('cdAmtRow').style.display=m==='pending'?'none':'';
  document.getElementById('cdChq').style.display=m==='cheque'?'':'none';
  document.getElementById('cdOnl').style.display=m==='online'?'':'none';
  const q=document.getElementById('cdQr'); if(q) q.style.display=m==='qr'?'':'none';
  _cdPayHint();
}
// Goods left on credit (nothing paid, or part paid) need the signed and
// chopped invoice copy (js/receipts.js signedCopyNeeded).
function _cdInvNeeded() {
  const outcome=document.querySelector('input[name="cdOutcome"]:checked')?.value||'full';
  const m=document.querySelector('input[name="cdPayM"]:checked')?.value||'pending';
  const amt=m==='pending'?0:Number(document.getElementById('cdAmt')?.value)||0;
  return !!window.Receipts&&Receipts.signedCopyNeeded({outcome,method:m,paid:amt,due:_cdDeliveredValue()});
}
function _cdInvShow() {
  const w=document.getElementById('cdInvWrap'); if(!w) return;
  w.style.display=_cdInvNeeded()?'':'none';
  const miss=document.getElementById('cdInvMissing')?.checked;
  const r=document.getElementById('cdInvReason'); if(r) r.style.display=miss?'':'none';
}
// The invoice photo is kept sharper than the delivery photo (the text and
// the chop must be readable), but under Receipts.MAX_PHOTO.
function _cdInvPhotoTake(input) {
  const f=input.files&&input.files[0]; if(!f)return;
  const img=new Image();
  img.onload=()=>{
    const max=window.Receipts?Receipts.MAX_PHOTO:450000;
    let side=1600, q=0.7, out='';
    for(let i=0;i<6;i++){
      const scale=Math.min(1,side/Math.max(img.width,img.height));
      const c=document.createElement('canvas');
      c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
      c.getContext('2d').drawImage(img,0,0,c.width,c.height);
      out=c.toDataURL('image/jpeg',q);
      if(out.length<=max)break;
      side=Math.round(side*0.8); q=Math.max(0.4,q-0.1);
    }
    _cdInvPhoto=out.length<=max?out:'';
    if(!_cdInvPhoto)showToast('The photo is too large — take it again','error');
    const prev=document.getElementById('cdInvPrev'); if(prev){prev.src=_cdInvPhoto;prev.style.display=_cdInvPhoto?'':'none';}
    URL.revokeObjectURL(img.src);
  };
  img.src=URL.createObjectURL(f);
}

function _cdPayHint() {
  _cdInvShow();
  const h=document.getElementById('cdPayHint'); if(!h) return;
  const m=document.querySelector('input[name="cdPayM"]:checked')?.value||'cash';
  const due=_cdDeliveredValue(), amt=Number(document.getElementById('cdAmt')?.value)||0;
  h.textContent=m==='pending'?`Nothing collected — ${fmt(due)} stays on the outlet's dues.`
    :m==='qr'?'⏳ Counts as paid once finance confirms it reached the bank.'
    :amt<due?`Part payment — ${fmt(due-amt)} stays on the outlet's dues.`
    :amt>due?'⚠️ More than the delivered value — check the amount.':'Paid in full ✅';
}

function _cdOutcome() {
  const v=document.querySelector('input[name="cdOutcome"]:checked').value;
  document.getElementById('cdPartial').style.display=v==='partial'?'':'none';
  document.getElementById('cdFailed').style.display=v==='failed'?'':'none';
  document.getElementById('cdReceiverLbl').textContent=v==='failed'?'Spoke to':'Received by *';
  document.getElementById('cdPay').style.display=v==='failed'?'none':'';
  const sw=document.getElementById('cdSigWrap'); if(sw) sw.style.display=v==='failed'?'none':'';
  _cdDue();
}

// Shrink the photo to ~1024px JPEG so the proof stays small.
function _cdPhoto(input) {
  const f=input.files&&input.files[0]; if(!f)return;
  const img=new Image();
  img.onload=()=>{
    const scale=Math.min(1,1024/Math.max(img.width,img.height));
    const c=document.createElement('canvas');
    c.width=Math.round(img.width*scale); c.height=Math.round(img.height*scale);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    _podPhoto=c.toDataURL('image/jpeg',0.6);
    if(_podPhoto.length>380000)_podPhoto=c.toDataURL('image/jpeg',0.4);
    const prev=document.getElementById('cdPhotoPrev'); prev.src=_podPhoto; prev.style.display='';
    URL.revokeObjectURL(img.src);
  };
  img.src=URL.createObjectURL(f);
}

async function saveCompleteDelivery(ordDocId) {
  const outcome=document.querySelector('input[name="cdOutcome"]:checked').value;
  const receiver=document.getElementById('cdReceiver').value.trim();
  const note=document.getElementById('cdNote').value.trim();
  if(outcome!=='failed'&&!receiver){showToast('Enter who received the goods','error');return;}
  const snap=await window.__SF.getDoc(docRef('orders',ordDocId));
  const o=snap.data()||{};
  const now=new Date().toISOString();
  let patch;
  if(outcome==='failed'){
    const reason=document.getElementById('cdReason').value;
    patch={status:'Failed',failureReason:note?`${reason} — ${note}`:reason,failedAt:now,failedBy:CU.uid,deliveryOutcome:'failed'};
  } else {
    patch={status:'Delivered',deliveredAt:now,deliveredBy:CU.uid,receiverName:receiver,deliveryOutcome:outcome,partial:false};
    if(outcome==='partial'){
      const qtys=[...document.querySelectorAll('.cd-qty')].map(i=>Math.max(0,Math.min(Number(i.value)||0,Number(i.dataset.max)||0)));
      const items=o.items||[];
      if(qtys.every((q,i)=>q>=(Number(items[i]?.qty)||0))){showToast('All items delivered — choose "Delivered in full"','warn');return;}
      if(qtys.every(q=>q<=0)){showToast('Nothing handed over — choose "Not delivered"','warn');return;}
      patch.partial=true;
      patch.deliveredItems=items.map((it,i)=>({...it,qty:qtys[i]}));
      patch.deliveredTotal=_deliveredTotal(items,patch.deliveredItems,o.total);
    }
    if(note)patch.deliveryNote=note;
    const due=patch.deliveredTotal??(Number(o.total)||0);
    const m=document.querySelector('input[name="cdPayM"]:checked')?.value||'pending';
    const amt=m==='pending'?0:Math.round((Number(document.getElementById('cdAmt').value)||0)*100)/100;
    if(m!=='pending'&&!(amt>0)){showToast('Enter the amount received, or choose "Credit"','error');return;}
    if(amt>due+0.009){showToast(`Amount is more than the delivered value (${fmt(due)})`,'error');return;}
    const ref=m==='cheque'?document.getElementById('cdChqNo').value.trim():m==='online'?document.getElementById('cdRef').value.trim():m==='qr'?(document.getElementById('cdQrRef')?.value||'').trim():'';
    if(m==='cheque'&&!ref){showToast('Enter the cheque number','error');return;}
    if(m==='qr'&&!ref){showToast('Enter the payment reference from the customer\'s app','error');return;}
    if(m==='online'&&!ref){showToast('Enter the transfer reference','error');return;}
    // The same cheque or transfer entered before (js/collect.js duplicates): ask first.
    if(ref&&window.Collect&&Collect.refKey(ref).length>=3){
      try {
        const seen=(await sfGet('collections',[window.__SF.where('paymentRef','==',ref)])).map(d=>d.data());
        const dup=Collect.duplicates({paymentRef:ref,outletId:o.outletId,amount:amt,date:_localDay(now),mode:_cdModeName(m)},seen,payCounts)[0];
        if(dup&&!confirm(`A payment with reference ${ref} is already recorded (${dup.c.id||''}, ${fmt(dup.c.amount)}, ${dup.c.date||''}).\n\nSave this one too?`))return;
      } catch(e){ console.warn('[collect] duplicate check',e); }
    }
    Object.assign(patch,{paymentMethod:m,paymentAmount:amt,paymentAt:now,
      // A QR payment is not paid until finance has seen it in the bank.
      paymentStatus:amt<=0?'pending':m==='qr'?'to_confirm':amt+0.009<due?'part_paid':'paid'});
    if(ref)patch.paymentRef=ref;
    if(m==='cheque'){patch.chequeBank=document.getElementById('cdChqBank').value.trim();patch.chequeDate=document.getElementById('cdChqDate').value||'';}
  }
  // On credit: the invoice copy with the customer's chop and signature, or why not.
  const invNeeded=outcome!=='failed'&&!!window.Receipts&&Receipts.signedCopyNeeded({outcome,method:patch.paymentMethod||'pending',
    paid:Number(patch.paymentAmount)||0,due:patch.deliveredTotal??(Number(o.total)||0)});
  const invMissing=!!document.getElementById('cdInvMissing')?.checked;
  const invReason=document.getElementById('cdInvReason')?.value||'';
  if(invNeeded){
    const why=Receipts.signedCopyProblem({needed:true,photo:_cdInvPhoto,missing:invMissing,reason:invReason});
    if(why){showToast(why,'error');document.getElementById('cdInvWrap')?.scrollIntoView({block:'center'});return;}
  }
  const btn=document.getElementById('cdSave'); if(btn){btn.disabled=true;btn.textContent='Saving…';}
  try {
    const hasGps=typeof _userLat==='number'&&_userLat&&typeof _userLng==='number';
    const signature=_cdSigned&&outcome!=='failed'?_cdSigData():'';
    if(_podPhoto||receiver||hasGps||signature){
      await window.__SF.setDoc(window.__SF.doc(window.__SF.db,'deliveryProofs',ordDocId),{
        orderId:o.id||ordDocId, outcome, receiverName:receiver, note,
        photo:_podPhoto||'', signature, lat:hasGps?_userLat:null, lng:hasGps?_userLng:null,
        deliveredBy:CU.uid, deliveredByName:CU.name, at:now,
      });
      patch.hasProof=true;
    }
    await sfUpdate('orders',ordDocId,patch);
    // The signed and chopped invoice copy, kept to ask for payment later (signedInvoices/{order}).
    if(invNeeded){
      try {
        const SF=window.__SF, sc=Receipts.signedCopyDocs({
          order:o, orderDocId:ordDocId, photo:_cdInvPhoto, missing:invMissing||!_cdInvPhoto, reason:invMissing?invReason:'No photo',
          due:Math.max(0,(patch.deliveredTotal??(Number(o.total)||0))-(Number(patch.paymentAmount)||0)),
          by:CU.uid, byName:CU.name||'', at:now, lat:hasGps?_userLat:undefined, lng:hasGps?_userLng:undefined, source:'delivery'});
        const b=SF.writeBatch(SF.db);
        b.set(SF.doc(SF.db,'signedInvoices',ordDocId),sc.meta);
        if(sc.file)b.set(SF.doc(SF.db,'signedInvoices',ordDocId,'files','photo'),sc.file);
        await b.commit();
      } catch(e){ showToast('Delivery saved, but the signed invoice copy could not be kept: '+e.message,'warn'); }
    }
    // Money taken at the door is a collection like any other: it reduces
    // the outlet's dues and reaches the ERP for acceptance.
    let paid=null;
    if(patch.paymentAmount>0){
      try {
        const rec={
          id:'COL-'+uid6(), outletId:o.outletId, amount:patch.paymentAmount, mode:_cdModeName(patch.paymentMethod),
          ...(patch.paymentMethod==='qr'?{awaitConfirm:true,payChannel:'qr'}:{}),
          date:_localDay(now), notes:`Delivery ${o.id||ordDocId}${patch.paymentRef?' · ref '+patch.paymentRef:''}`,
          orderId:o.id||ordDocId, orderDocId:ordDocId, source:'delivery',
          paymentRef:patch.paymentRef||'', chequeBank:patch.chequeBank||'', chequeDate:patch.chequeDate||'',
          createdBy:CU.uid, createdByName:CU.name, zoneId:CU.zoneId||null,
        };
        await sfAdd('collections',{...rec,createdAt:window.__SF.serverTimestamp()});
        paid=rec;
      } catch(e){ showToast('Delivery saved, but the payment could not be recorded: '+e.message+' — tell your admin','warn'); }
    }
    invalidateDashCache();
    closeM('mCompleteDelivery');
    showToast(outcome==='failed'?'Issue reported. Admin has been notified.':(outcome==='partial'?`Partial delivery saved — ${fmt(patch.deliveredTotal)} delivered`:'Delivery confirmed ✅')+(patch.paymentAmount>0?` · ${fmt(patch.paymentAmount)} ${_cdModeName(patch.paymentMethod).toLowerCase()} ${patch.paymentMethod==='qr'?'— waiting for finance to confirm':'received'}`:' · payment pending'),outcome==='failed'?'warn':'success');
    loadMyDeliveries();
    // The payment receipt for the customer (print, share, WhatsApp), js/receipts-ui.js.
    if(paid&&typeof showPaymentReceipt==='function')showPaymentReceipt({...paid,createdAt:new Date(now)},null);
  } catch(e) {
    showToast('Could not save: '+e.message,'error');
    if(btn){btn.disabled=false;btn.textContent='Save';}
  }
}

// Same rule as functions/returns.js deliveredTotal: the order total scaled by
// the share of line value delivered, so any order discount is kept.
function _deliveredTotal(items, delivered, orderTotal) {
  let full=0, got=0;
  items.forEach((it,i)=>{
    const q=Number(it.qty)||0; if(q<=0)return;
    const line=(it._lineTotal!=null?Number(it._lineTotal):(Number(it.price)||0)*q)-(Number(it.discount?.amount)||0);
    full+=line; got+=(line/q)*Math.min(Number(delivered[i]?.qty)||0,q);
  });
  return full>0?Math.round((Number(orderTotal)||0)*got/full*100)/100:0;
}

// ═══════════════ MY TRIPS (Driver) ═══════════════
// A driver drives the lorry; the delivery man hands over the goods. The
// Distribution In-charge picks both in ERP → Delivery Planner, which writes
// driverId on the ERP order (stsb_orders); the driver reads those directly.
async function loadMyTrips() {
  const box = document.getElementById('tripsBody');
  if (!box) return;
  box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--tx3)">Loading…</div>';
  let rows = [];
  try {
    const { collection, query, where, getDocs } = window.__SF;
    const snap = await getDocs(query(collection(db(), 'stsb_orders'), where('driverId', '==', CU.uid)));
    rows = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => o.status !== 'cancelled' && !o.appDeleted);
  } catch (e) {
    box.innerHTML = `<div style="text-align:center;padding:30px;color:var(--red)">Could not load trips: ${escH(e.message)}</div>`;
    return;
  }
  const today = todayStr();
  const open = rows.filter(o => o.status !== 'delivered' && o.deliveryStatus !== 'delivered');
  const done = rows.filter(o => !open.includes(o) && String(o.deliveredAt && (o.deliveredAt.toDate ? dayStr(o.deliveredAt.toDate()) : String(o.deliveredAt).slice(0, 10)) || '') >= today);
  const byDay = {};
  open.forEach(o => { const d = o.deliveryDate || today; (byDay[d] = byDay[d] || []).push(o); });
  const days = Object.keys(byDay).sort();
  // The stop order the Distribution In-charge saved (js/load-order.js).
  Object.values(byDay).forEach(l => l.sort((a, b) => LoadOrder.stopKey(a) - LoadOrder.stopKey(b)));
  const stop = (o) => {
    const map = o.outletAddress ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.outletAddress)}` : '';
    const st = o.status === 'dispatched' ? '<span class="bdg bdg-acc">On the way</span>' : o.deliveryStatus === 'failed' ? '<span class="bdg bdg-red">Failed</span>' : '<span class="bdg bdg-ylw">To load</span>';
    return `<div class="card" style="padding:12px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
        <div><div style="font-weight:700">${o.stopNo ? `<span class="bdg bdg-acc">Stop ${o.stopNo}</span> ` : ''}${escH(o.customer || '—')}</div>
          <div style="font-size:12px;color:var(--tx2)">${escH(o.invoiceNo || o.orderId || o.id)}${o.outletRoute ? ' · 🗺️ ' + escH(o.outletRoute) : ''} · ${(o.items || []).length} item(s)</div>
          ${o.outletAddress ? `<div style="font-size:12px;color:var(--tx3);margin-top:4px">${escH(o.outletAddress)}</div>` : ''}
          ${o.deliveryManName ? `<div style="font-size:12px;color:var(--tx3)">🚚 With ${escH(o.deliveryManName)}</div>` : ''}</div>
        ${st}</div>
      <div style="display:flex;gap:7px;justify-content:flex-end;margin-top:8px">
        ${o.outletPhone ? `<a class="btn btn-ghost btn-sm" href="tel:${escH(o.outletPhone)}">📞 Call</a>` : ''}
        ${map ? `<a class="btn btn-primary btn-sm" href="${map}" target="_blank" rel="noopener">🧭 Directions</a>` : ''}</div>
    </div>`;
  };
  box.innerHTML = `<div class="col-sum">
      <div class="cs-card"><div class="cs-v" style="color:var(--ylw)">${(byDay[today] || []).length + days.filter(d => d < today).reduce((t, d) => t + byDay[d].length, 0)}</div><div class="cs-l">Stops today</div></div>
      <div class="cs-card"><div class="cs-v" style="color:var(--grn)">${done.length}</div><div class="cs-l">Delivered today</div></div></div>
    ${days.length ? days.map(d => `<div style="font-weight:700;margin:12px 0 6px">${d < today ? '⚠️ ' : ''}${d === today ? 'Today' : fmtD(d)} · ${byDay[d].length} stop(s)</div>${byDay[d].map(stop).join('')}`).join('')
      : '<div style="text-align:center;padding:40px 20px;color:var(--tx3)">No trips assigned to you.<br>The Distribution In-charge assigns trips in the ERP.</div>'}`;
}

// ── Customer signature on delivery (stored with the delivery proof) ──
// A finger-drawn signature on a white canvas, saved as a small JPEG.
function _cdSigInit(){
  const c=document.getElementById('cdSig'); if(!c||c.__wired) return;
  c.__wired=true;
  const g=c.getContext('2d');
  g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height);
  g.lineWidth=3; g.lineCap='round'; g.lineJoin='round'; g.strokeStyle='#111';
  let down=false;
  const at=e=>{const r=c.getBoundingClientRect();return [(e.clientX-r.left)*c.width/r.width,(e.clientY-r.top)*c.height/r.height];};
  c.addEventListener('pointerdown',e=>{down=true;c.setPointerCapture(e.pointerId);const [x,y]=at(e);g.beginPath();g.moveTo(x,y);});
  c.addEventListener('pointermove',e=>{if(!down)return;const [x,y]=at(e);g.lineTo(x,y);g.stroke();_cdSigned=true;});
  ['pointerup','pointercancel','pointerleave'].forEach(t=>c.addEventListener(t,()=>{down=false;}));
}
function _cdSigClear(){
  const c=document.getElementById('cdSig'); if(!c) return;
  const g=c.getContext('2d'); g.fillStyle='#fff'; g.fillRect(0,0,c.width,c.height); _cdSigned=false;
}
function _cdSigData(){
  const c=document.getElementById('cdSig'); if(!c) return '';
  let d=c.toDataURL('image/jpeg',0.7);
  if(d.length>90000) d=c.toDataURL('image/jpeg',0.4);
  return d.length<95000?d:'';
}
