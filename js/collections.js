// ═══════════════ COLLECTIONS ═══════════════
async function loadCollections() {
  const srch=document.getElementById('colSrch')?.value.toLowerCase()||'';
  const from=document.getElementById('colFrom')?.value;
  const to=document.getElementById('colTo')?.value;
  const {where:wh3}=window.__SF;
  const colDocs=seesZone()?await sfGet('collections'):await sfGet('collections',[wh3('createdBy','==',CU.uid)]);
  let cols=colDocs.map(d=>({id:d.id,...d.data(),_docId:d.id}));
  window.__colRows=Object.fromEntries(cols.map(c=>[c._docId,c]));
  cols.sort((a,b)=>(b.createdAt?.seconds||0)-(a.createdAt?.seconds||0));
  if(srch)cols=cols.filter(c=>outletName(c.outletId).toLowerCase().includes(srch)||c.id.toLowerCase().includes(srch));
  if(from)cols=cols.filter(c=>c.date>=from);
  if(to)cols=cols.filter(c=>c.date<=to);
  const live=cols.filter(payCounts); // rejected / voided payments stay listed but do not count
  const total=live.reduce((s,c)=>s+c.amount,0);
  const today=todayStr();
  const todayT=live.filter(c=>c.date===today).reduce((s,c)=>s+c.amount,0);
  const cash=live.filter(c=>c.mode==='Cash').reduce((s,c)=>s+c.amount,0);
  loadOutletDues();
  if(typeof cashHandoverBar==='function')cashHandoverBar('cashBarCol'); // reps hand over their cash here
  document.getElementById('colSummary').innerHTML=`
    <div class="cs-card"><div class="cs-v" style="color:var(--acc)">${fmt(total)}</div><div class="cs-l">Total Collected</div></div>
    <div class="cs-card"><div class="cs-v" style="color:var(--grn)">${fmt(todayT)}</div><div class="cs-l">Today's Collection</div></div>
    <div class="cs-card"><div class="cs-v" style="color:var(--blu)">${fmt(cash)}</div><div class="cs-l">Cash Collected</div></div>`;
  const mC={Cash:'bdg-grn','Bank Transfer':'bdg-blu',bKash:'bdg-pur',Nagad:'bdg-acc',Cheque:'bdg-ylw'};
  document.getElementById('colTbody').innerHTML=cols.map(c=>`<tr>
    <td style="font-family:'Syne',sans-serif;font-size:12px;font-weight:700">${c.id}</td>
    <td style="font-size:12px">${outletName(c.outletId)}</td>
    <td style="font-size:12px;color:var(--tx2)">${userName(c.createdBy)}${isAdmin()?VisitProof.badgeFor(c):''}</td>
    <td><span style="font-family:'Syne',sans-serif;font-weight:800;color:${payCounts(c)?'var(--grn)':'var(--tx3)'};${payCounts(c)?'':'text-decoration:line-through'}">${fmt(c.amount)}</span>${_colStatusBadge(c)}</td>
    <td><span class="bdg ${mC[c.mode]||'bdg-gry'}">${c.mode}</span></td>
    <td style="font-size:12px;color:var(--tx2)">${c.date}</td>
    <td style="font-size:11px;color:var(--tx2);max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${c.notes||'—'}</td>
    <td style="white-space:nowrap"><button class="btn btn-ghost btn-xs" title="Receipt: print, share or WhatsApp" onclick="showPaymentReceipt((window.__colRows||{})['${c._docId}'])">🧾</button>${_canAskVoid(c)?` <button class="btn btn-ghost btn-xs" title="Ask the office to void this payment" onclick="requestCollectionVoid('${c._docId}')">🚫 Void</button>`:''}</td>
  </tr>`).join('')||'<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--tx3)">No collections found</td></tr>';
}

async function openNewCollection(outletId='') {
  // Outlets: admin sees all, rep sees only own
  // allOutlets is already each role's own outlets (core.js _scopeOutlets)
  const myOutlets = allOutlets;
  document.getElementById('cOutlet').innerHTML='<option value="">Select outlet...</option>'+
    myOutlets.map(o=>`<option value="${o.id}">${o.name}${o.route?' ['+o.route+']':''}</option>`).join('');
  document.getElementById('cDate').value=todayStr();
  document.getElementById('cAmt').value='';
  document.getElementById('cNotes').value='';
  document.getElementById('pendingBalanceInfo').style.display='none';
  if(outletId&&myOutlets.some(o=>o.id===outletId)){
    document.getElementById('cOutlet').value=outletId;
    loadOutletPendingBalance(outletId);
  }
  VisitProof.warmUp(); // GPS ready by the time it is saved
  openM('mCol');
}

// What an order still counts for in the outlet balance: its delivered value
// (after a partial delivery) less goods returned on credit notes, plus an
// urgent delivery charge the customer agreed to (js/urgent-delivery.js).
function _orderAmountDue(o){
  const base=o.deliveredTotal!=null?Number(o.deliveredTotal):Number(o.total);
  return Math.max(0,(base||0)-(Number(o.returnedTotal)||0))+(window.UrgentDelivery?UrgentDelivery.chargeOf(o):0);
}

// ── Outlet dues: what each outlet still owes, largest first ──────────
// A salesman sees their own outlets; admins see every outlet with its rep.
let _duesShowAll = false;
async function loadOutletDues() {
  const box = document.getElementById('colDues');
  if (!box) return;
  const [ordD, colD] = await Promise.all([sfGet('orders'), sfGet('collections')]);
  const owed = {}, paid = {}, oldest = {};
  ordD.forEach(d => { const o = d.data(); if (!o.outletId || o.status === 'Cancelled') return;
    owed[o.outletId] = (owed[o.outletId] || 0) + _orderAmountDue(o);
    if (o.date && (!oldest[o.outletId] || o.date < oldest[o.outletId])) oldest[o.outletId] = o.date; });
  colD.forEach(d => { const c = d.data(); if (c.outletId && payCounts(c)) paid[c.outletId] = (paid[c.outletId] || 0) + (Number(c.amount) || 0); });
  const mine = isAdmin() ? allOutlets : allOutlets.filter(o => o.createdBy === CU.uid || o.assignedRepId === CU.uid);
  const rows = mine.map(o => ({ o, due: Math.round(Math.max(0, (owed[o.id] || 0) - (paid[o.id] || 0) + (o.balanceStatus === 'approved' ? Number(o.openingBalance) || 0 : 0) - outletWrittenOff(o)) * 100) / 100 }))
    .filter(r => r.due > 0).sort((a, b) => b.due - a.due);
  if (!rows.length) { box.innerHTML = '<div class="dues-box dues-clear">✅ No outlet dues — everything is collected.</div>'; return; }
  const total = rows.reduce((s, r) => s + r.due, 0);
  const shown = _duesShowAll ? rows : rows.slice(0, 5);
  const days = d => d ? Math.max(0, Math.round((Date.now() - Date.parse(d)) / 86400e3)) : null;
  box.innerHTML = `<div class="dues-box">
    <div class="dues-hd"><div><div class="dues-t">🧾 Outlet dues</div><div class="dues-s">${rows.length} outlet${rows.length > 1 ? 's' : ''} to collect from</div></div><div class="dues-tot">${fmt(total)}</div></div>
    ${shown.map(({ o, due }) => { const age = days(oldest[o.id]); return `<div class="dues-row">
      <div class="dues-info"><div class="dues-n">${escH(o.name)}</div>
        <div class="dues-m">${isAdmin() ? escH(userName(o.assignedRepId || o.createdBy)) + ' · ' : ''}${age != null ? `since ${age} day${age === 1 ? '' : 's'}` : ''}${o.phone ? ` · <a href="tel:${escH(o.phone)}">📞 Call</a>` : ''}</div></div>
      <div class="dues-amt">${fmt(due)}</div>
      <button class="btn btn-primary btn-xs" onclick="openNewCollection('${o.id}')">Collect</button></div>`; }).join('')}
    ${rows.length > 5 ? `<button class="btn btn-ghost btn-sm dues-more" onclick="_duesShowAll=!_duesShowAll;loadOutletDues()">${_duesShowAll ? 'Show less' : `Show all ${rows.length}`}</button>` : ''}
  </div>`;
}

// Pending balance state (and which outlet it is for, for the receipt)
let _pendingAmt = 0, _pendingFor = '';

async function loadOutletPendingBalance(outletId) {
  const info=document.getElementById('pendingBalanceInfo');
  if(!outletId){info.style.display='none';return;}
  // Calculate outstanding: total orders - total collections + approved opening balance
  const [ordD,colD]=await Promise.all([sfGet('orders'),sfGet('collections')]);
  const outlet=allOutlets.find(o=>o.id===outletId)||{};
  const oOrders=ordD.map(d=>d.data()).filter(x=>x.outletId===outletId&&x.status!=='Cancelled').reduce((s,x)=>s+_orderAmountDue(x),0);
  const oCols=colD.map(d=>d.data()).filter(x=>x.outletId===outletId&&payCounts(x)).reduce((s,x)=>s+x.amount,0);
  const approvedBal=outlet.balanceStatus==='approved'?outlet.openingBalance:0;
  const writtenOff=outletWrittenOff(outlet);
  const outstanding=Math.max(0,oOrders-oCols+approvedBal-writtenOff);
  _pendingAmt=outstanding; _pendingFor=outletId;
  if(outstanding>0){
    document.getElementById('pendingBalanceText').textContent=`Outstanding balance: ${fmt(outstanding)} (Total Orders: ${fmt(oOrders)} − Collected: ${fmt(oCols)}${approvedBal>0?' + Opening Balance: '+fmt(approvedBal):''}${writtenOff>0?' − Written off: '+fmt(writtenOff):''})`;
    info.style.display='';
  } else {
    info.style.display='none';
  }
}

function fillPendingAmount() {
  if(_pendingAmt>0){
    document.getElementById('cAmt').value=_pendingAmt.toFixed(2);
    showToast('Amount pre-filled with outstanding balance','info');
  }
}

let _colSaving=false;
async function saveCollection() {
  const outletId=document.getElementById('cOutlet').value;
  const amount=parseFloat(document.getElementById('cAmt').value);
  if(!outletId){showToast('Select an outlet','error');return;}
  if(!amount||amount<=0){showToast('Enter valid amount','error');return;}
  const colId='COL-'+uid6();
  if(_colSaving)return; // a second tap while the location is taken
  _colSaving=true;
  try {
  const proof=await VisitProof.proofFor(outletId); // was the rep at the outlet (js/visit-proof.js)
  const rec={
    ...proof,
    id:colId,outletId,amount,
    mode:document.getElementById('cMode').value,
    date:document.getElementById('cDate').value,
    notes:document.getElementById('cNotes').value,
    createdBy:CU.uid,createdByName:CU.name,
    zoneId:CU.zoneId||null,
    ...(isDeliveryMan()?{source:'delivery'}:{}), // the rules let delivery men record delivery collections
  };
  await sfAdd('collections',{...rec,createdAt:window.__SF.serverTimestamp()});
  closeM('mCol');
  invalidateDashCache();showToast(`Collection of ${fmt(amount)} recorded 💰`,'success');
  loadCollections();renderDashboard();updateSidebarStats();
  // The receipt to print, share or WhatsApp (js/receipts-ui.js), with what is still owed.
  const left=_pendingFor===outletId?Math.max(0,Math.round((_pendingAmt-amount)*100)/100):null;
  if(typeof showPaymentReceipt==='function')showPaymentReceipt({...rec,createdAt:new Date()},left);
  } finally { _colSaving=false; }
}

// ── Collections audit (js/payment-controls.js) ──
// A payment is never deleted or edited. A wrong one is voided in the ERP:
// the person who recorded it, or an admin, asks here with a reason; the
// office rejects it (still waiting) or an ERP admin approves the void.
// Once rejected or voided it stays listed, struck through, and no longer
// counts in balances, reminders or the day's cash.
const _COL_STATUS={pending_erp:['⏳','Waiting for the office','var(--ylw)'],accepted:['✅','Accepted','var(--grn)'],rejected:['✕','Rejected','var(--red)'],void:['🚫','Void','var(--red)']};
function _colStatusBadge(c){
  const st=_COL_STATUS[c.erpStatus];
  const parts=[];
  if(st)parts.push(`<span style="color:${st[2]}">${st[0]} ${st[1]}${c.erpReason?': '+escH(c.erpReason):''}</span>`);
  if(c.voidRequestStatus==='pending'||(c.voidRequest&&c.voidRequest.status==='pending'&&!['rejected','void'].includes(c.erpStatus)))parts.push('<span style="color:var(--ylw)">🚫 Void asked</span>');
  if(c.voidRequestStatus==='rejected')parts.push('<span style="color:var(--tx3)">Void turned down</span>');
  return parts.length?`<div style="font-size:10px;margin-top:2px">${parts.join(' · ')}</div>`:'';
}
function _canAskVoid(c){
  if(!c||['rejected','void'].includes(c.erpStatus))return false;
  if(c.voidRequestStatus==='pending'||(c.voidRequest&&c.voidRequest.status==='pending'))return false;
  return isAdmin()||c.createdBy===CU.uid;
}
async function requestCollectionVoid(docId) {
  const c=(window.__colRows||{})[docId];
  if(!_canAskVoid(c)){showToast('This payment cannot be voided from here','warn');return;}
  const why=prompt(`Ask the office to void the payment of ${fmt(c.amount)} from ${outletName(c.outletId)}?\n\nPayments are never deleted. Reason (required):`);
  if(why===null)return;
  if(!why.trim()){showToast('A reason is needed','warn');return;}
  try {
    await sfUpdate('collections',docId,{voidRequest:{status:'pending',reason:why.trim().slice(0,200),by:CU.uid,byName:CU.name||'',at:new Date().toISOString()}});
    showToast('Void asked — the office decides in the ERP','success');
    loadCollections();
  } catch(e){showToast('Could not ask: '+e.message,'error');}
}

