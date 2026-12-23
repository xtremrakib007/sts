// ═══════════════ COLLECTIONS ═══════════════
// The list (grouped by day, quick filters, totals) and Record payment:
// customer → what they owe, invoice by invoice → how they paid → confirm.
// The money logic is js/collect.js (Collect).
// Four tiles over the dates chosen (Cash, Cheque, Online, QR); a tap lists
// the payments in it with their invoices (colKindOpen).
const _colRange='month';
const _COL_CHIP={green:'var(--grn)',yellow:'var(--ylw)',red:'var(--red)',blue:'var(--blu)'};
const _COL_KIND_CLR={cash:'var(--grn)',cheque:'var(--ylw)',online:'var(--blu)',qr:'var(--pur)'};
let _colKinds=null;

async function loadCollections() {
  const srch=document.getElementById('colSrch')?.value||'';
  const from=document.getElementById('colFrom')?.value||'';
  const to=document.getElementById('colTo')?.value||'';
  const {where:wh3}=window.__SF;
  const colDocs=seesZone()?await sfGet('collections'):await sfGet('collections',[wh3('createdBy','==',CU.uid)]);
  const all=colDocs.map(d=>({id:d.id,...d.data(),_docId:d.id}));
  window.__colRows=Object.fromEntries(all.map(c=>[c._docId,c]));
  const today=todayStr();
  // Rejected / voided payments stay listed, struck through, but do not count (payCounts).
  const cols=Collect.filter(all,{range:(from||to)?'all':_colRange,q:srch,from,to,today,nameOf:outletName});
  _colKinds=Collect.byKind(cols,payCounts);
  const shown=cols.filter(payCounts).reduce((s,c)=>s+(Number(c.amount)||0),0);
  loadOutletDues();
  loadCollectTarget(all);
  if(typeof cashHandoverBar==='function')cashHandoverBar('cashBarCol'); // reps hand over their cash here
  // The currency symbol smaller, so the amounts fit three across on a phone.
  const cur=v=>escH(fmt(v)).replace(/^([^\d\-]+?)\s*(?=[\d\-])/,'<span class="cs-cur">$1</span>');
  document.getElementById('colSummary').innerHTML=Object.entries(Collect.KINDS).map(([k,m])=>{const g=_colKinds[k];
    return `<button type="button" class="cs-card col-kind" onclick="colKindOpen('${k}')" title="See the ${m.label.toLowerCase()} payments and their invoices">
      <div class="cs-v" style="color:${_COL_KIND_CLR[k]}">${cur(g.total)}</div><div class="cs-l">${m.icon} ${m.label}${g.count?` · ${g.count}`:''}</div></button>`;}).join('');
  const groups=Collect.byDay(cols,payCounts);
  const dayName=d=>d===today?'Today':d===_colDayBefore(today)?'Yesterday':_colNiceDate(d);
  document.getElementById('colList').innerHTML=groups.length?`<div class="cx-shown">${cols.length} payment${cols.length===1?'':'s'} · ${fmt(shown)}</div>`+groups.map(g=>`
    <div class="cx-day"><div class="cx-day-h"><span>${dayName(g.date)}</span><span>${g.count} · <b>${fmt(g.total)}</b></span></div>
    ${g.items.map(_colCard).join('')}</div>`).join(''):'';
}
// A tile tapped: its payments, each with who submitted it, the reference and the invoices.
function colKindOpen(k){
  const m=Collect.KINDS[k], g=_colKinds&&_colKinds[k];
  if(!m||!g)return;
  const rows=g.items.map(c=>{
    const inv=Collect.invoiceRefs(c);
    const [st,clr]=Collect.statusChip(c);
    const line=[c.mode&&Collect.KINDS[k].methods.length>1?escH(c.mode):'',c.paymentRef?`Ref ${escH(c.paymentRef)}`:'',c.chequeBank?escH(c.chequeBank)+(c.chequeDate?' · '+escH(c.chequeDate):''):'',c.hasSlip?'📎 Slip':''].filter(Boolean).join(' · ');
    return `<div class="ck-row">
      <div class="ck-main"><div class="ck-n">${escH(outletName(c.outletId))}</div>
        <div class="ck-m">${escH(c.date||'')} · ${escH(c.id)} · by ${c.createdBy===CU.uid?'you':escH(c.createdByName||userName(c.createdBy))}</div>
        ${line?`<div class="ck-m">${line}</div>`:''}
        <div class="ck-inv">${inv.length?'Invoices: '+inv.map(x=>`<span>${escH(x)}</span>`).join(''):'<i>No invoice named</i>'}</div></div>
      <div class="ck-r"><div class="ck-a">${fmt(c.amount)}</div><span class="cx-st" style="color:${_COL_CHIP[clr]};border-color:${_COL_CHIP[clr]}">${st}</span>
        <button class="btn btn-ghost btn-xs" title="Receipt: print, share or WhatsApp" onclick="showPaymentReceipt((window.__colRows||{})['${c._docId}'])">🧾</button></div></div>`;
  }).join('')||'<div class="cx-empty">No payments in these dates.</div>';
  let el=document.getElementById('mColKind');
  if(el)el.remove();
  el=document.createElement('div');
  el.className='moverlay';el.id='mColKind';
  el.innerHTML=`<div class="modal"><div class="mhdr"><div class="mttl">${m.icon} ${m.label} · ${fmt(g.total)}</div><button class="mcls" onclick="closeM('mColKind')">✕</button></div>
    <div class="mbody"><div class="ck-sub">${g.count} payment${g.count===1?'':'s'} in the dates chosen</div>${rows}</div></div>`;
  document.body.appendChild(el);
  openM('mColKind');
}
function _colDayBefore(d){return Collect.addDays(d,-1);}
function _colNiceDate(d){const t=new Date(d+'T00:00:00Z');return Number.isFinite(t.getTime())?t.toLocaleDateString('en-GB',{weekday:'short',day:'numeric',month:'short',year:'numeric',timeZone:'UTC'}):d;}
function _colCard(c){
  const counts=payCounts(c), m=Collect.METHODS[Collect.methodOf(c.mode)];
  const [st,clr]=Collect.statusChip(c);
  const detail=[c.paymentRef?`Ref ${escH(c.paymentRef)}`:'',c.chequeBank?escH(c.chequeBank)+(c.chequeDate?' · '+escH(c.chequeDate):''):'',c.orderId?`For ${escH(c.orderId)}`:(c.invoices&&c.invoices.length?`For ${c.invoices.length} invoices`:''),seesZone()?escH(userName(c.createdBy)):'',c.hasSlip?'📎 Slip':''].filter(Boolean).join(' · ');
  return `<div class="cx-card${counts?'':' off'}">
    <div class="cx-card-ic">${m?m.icon:'💰'}</div>
    <div class="cx-card-main"><div class="cx-card-n">${escH(outletName(c.outletId))}</div>
      <div class="cx-card-m">${escH(c.id)} · ${escH(c.mode||'')}${detail?' · '+detail:''}${isAdmin()?VisitProof.badgeFor(c):''}</div>
      ${c.notes&&!/^For /.test(c.notes)?`<div class="cx-card-m">${escH(c.notes)}</div>`:''}${_colStatusBadge(c)}</div>
    <div class="cx-card-r"><div class="cx-card-a">${fmt(c.amount)}</div><span class="cx-st" style="color:${_COL_CHIP[clr]};border-color:${_COL_CHIP[clr]}">${st}</span>
      <div class="cx-card-b"><button class="btn btn-ghost btn-xs" title="Receipt: print, share or WhatsApp" onclick="showPaymentReceipt((window.__colRows||{})['${c._docId}'])">🧾</button>${_canAskVoid(c)?` <button class="btn btn-ghost btn-xs" title="Ask the office to void this payment" onclick="requestCollectionVoid('${c._docId}')">🚫</button>`:''}</div></div>
  </div>`;
}

// ── Record payment ────────────────────────────────────────────────
let _cx={outletId:'',inv:null,picked:[],method:'cash',slip:'',step:'form',orders:[],pays:[],q:''};
async function openNewCollection(outletId='') {
  _cx={outletId:'',inv:null,picked:[],method:'cash',slip:'',step:'form',orders:[],pays:[],q:'',loaded:false};
  document.getElementById('mColTitle').textContent='💰 Record payment';
  document.getElementById('mColBody').innerHTML=`<div id="cxCust"></div><div id="cxInv"></div><div id="cxPay"></div>`;
  _cxFoot();
  openM('mCol');
  VisitProof.warmUp(); // GPS ready by the time it is saved
  // Orders and payments once: what each customer owes and the duplicate check.
  // allOutlets is already each role's own outlets (core.js _scopeOutlets).
  const pick=outletId&&allOutlets.some(o=>o.id===outletId)?outletId:'';
  _cxCustomer(pick?null:'');
  try {
    const [ordD,colD]=await Promise.all([sfGet('orders'),sfGet('collections')]);
    _cx.orders=ordD.map(d=>({_docId:d.id,...d.data()})); _cx.pays=colD.map(d=>({_docId:d.id,...d.data()})); _cx.loaded=true;
  } catch(e){ console.warn('[collect] load',e); _cx.loaded=true; }
  if(pick)cxPick(pick); else _cxCustomer(_cx.q);
}
function _cxDueOf(outletId){
  const o=allOutlets.find(x=>x.id===outletId)||{};
  return Collect.openInvoices({orders:_cx.orders.filter(x=>x.outletId===outletId),payments:_cx.pays.filter(x=>x.outletId===outletId),outlet:o,dueOf:_orderAmountDue,counts:payCounts,today:todayStr()});
}
function _cxCustomer(q){
  const box=document.getElementById('cxCust'); if(!box)return;
  if(_cx.outletId){
    const o=allOutlets.find(x=>x.id===_cx.outletId)||{};
    box.innerHTML=`<div class="cx-sec"><div class="cx-sec-h"><span class="cx-n">1</span> Customer</div>
      <div class="cx-cust"><div style="flex:1;min-width:0"><div class="cx-cust-n">${escH(o.name||'—')}</div>
        <div class="cx-cust-m">${[o.route?'🛣️ '+escH(o.route):'',o.phone?'📞 '+escH(o.phone):'',o.ownerName||o.contactPerson?escH(o.ownerName||o.contactPerson):''].filter(Boolean).join(' · ')}</div></div>
        <button class="btn btn-ghost btn-xs" onclick="cxChange()">Change</button></div></div>`;
    return;
  }
  if(q==null)q='';
  _cx.q=q;
  const s=q.trim().toLowerCase();
  const due=id=>_cx.loaded?_cxDueOf(id).total:0;
  let list=allOutlets.filter(o=>!s||[o.name,o.route,o.phone,o.ownerName,o.contactPerson].some(v=>String(v||'').toLowerCase().includes(s)));
  list=list.map(o=>({o,due:due(o.id)})).sort((a,b)=>(b.due>0)-(a.due>0)||b.due-a.due||String(a.o.name).localeCompare(String(b.o.name))).slice(0,s?40:12);
  const had=document.getElementById('cxQ');
  const rows=list.map(({o,due})=>`<button class="cx-res" onclick="cxPick('${escH(o.id)}')"><div style="flex:1;min-width:0;text-align:left"><div class="cx-res-n">${escH(o.name)}</div>
      <div class="cx-res-m">${[o.route?escH(o.route):'',o.phone?escH(o.phone):''].filter(Boolean).join(' · ')}</div></div>
      ${due>0?`<div class="cx-res-d">${fmt(due)}</div>`:'<div class="cx-res-ok">No dues</div>'}</button>`).join('')||'<div class="cx-hint">No customer found.</div>';
  const hint=_cx.loaded?'Customers who owe the most come first.':'Loading what each customer owes…';
  if(had){document.getElementById('cxRes').innerHTML=rows;const h=document.getElementById('cxQHint');if(h)h.textContent=hint;return;}
  box.innerHTML=`<div class="cx-sec"><div class="cx-sec-h"><span class="cx-n">1</span> Customer</div>
    <input id="cxQ" class="finp" placeholder="Search name, route or phone…" autocomplete="off" value="${escH(q)}" oninput="_cxCustomer(this.value)">
    <div class="cx-hint" id="cxQHint">${hint}</div>
    <div id="cxRes" class="cx-resl">${rows}</div></div>`;
  document.getElementById('cxInv').innerHTML=''; document.getElementById('cxPay').innerHTML='';
}
function cxChange(){ _cx.outletId=''; _cx.inv=null; _cx.picked=[]; _cx.step='form'; _cxCustomer(''); _cxFoot(); setTimeout(()=>document.getElementById('cxQ')?.focus(),50); }
function cxPick(id){
  _cx.outletId=id; _cx.inv=_cxDueOf(id); _cx.picked=[]; _cx.step='form';
  _cxCustomer(); _cxInvoices(); _cxPayment(); _cxFoot();
  // The oldest invoice is ticked, as it is what a customer usually pays first.
  if(_cx.inv.lines.length===1)cxTick(_cx.inv.lines[0].key);
}
function _cxInvoices(){
  const box=document.getElementById('cxInv'); if(!box)return;
  const inv=_cx.inv||{lines:[],total:0,credit:0};
  if(!inv.lines.length){box.innerHTML=`<div class="cx-sec"><div class="cx-sec-h"><span class="cx-n">2</span> What they owe</div>
    <div class="cx-clear">✅ Nothing owed${inv.credit>0?` · ${fmt(inv.credit)} paid in advance`:''}. A payment now is kept as paid in advance.</div></div>`;return;}
  const all=inv.lines.every(l=>_cx.picked.includes(l.key));
  box.innerHTML=`<div class="cx-sec"><div class="cx-sec-h"><span class="cx-n">2</span> What they owe <span class="cx-owed">${fmt(inv.total)}</span></div>
    <div class="cx-hint">Tick the invoices being paid. The amount fills itself.</div>
    <div class="cx-invl">${inv.lines.map(l=>`<label class="cx-inv${_cx.picked.includes(l.key)?' on':''}"><input type="checkbox" ${_cx.picked.includes(l.key)?'checked':''} onchange="cxTick('${escH(l.key)}')">
      <div style="flex:1;min-width:0"><div class="cx-inv-n">${escH(l.no)}</div><div class="cx-inv-m">${l.date?escH(l.date):''}${l.days!=null?` · <span style="color:${l.days>60?'var(--red)':l.days>30?'var(--ylw)':'var(--tx3)'}">${l.days} day${l.days===1?'':'s'}</span>`:''}${l.paid>0?` · ${fmt(l.paid)} of ${fmt(l.amount)} paid`:''}</div></div>
      <div class="cx-inv-a">${fmt(l.left)}</div></label>`).join('')}</div>
    <button class="btn btn-ghost btn-sm" style="width:100%;margin-top:6px" onclick="cxAll()">${all?'Untick all':`Pay all · ${fmt(inv.total)}`}</button></div>`;
}
function cxTick(key){
  const i=_cx.picked.indexOf(key); if(i>=0)_cx.picked.splice(i,1); else _cx.picked.push(key);
  const amt=Collect.pickedTotal(_cx.inv.lines,_cx.picked);
  const el=document.getElementById('cAmt'); if(el)el.value=amt>0?amt.toFixed(2):'';
  _cxInvoices(); _cxSpread();
}
function cxAll(){
  const all=_cx.inv.lines.every(l=>_cx.picked.includes(l.key));
  _cx.picked=all?[]:_cx.inv.lines.map(l=>l.key);
  const el=document.getElementById('cAmt'); if(el)el.value=all?'':_cx.inv.total.toFixed(2);
  _cxInvoices(); _cxSpread();
}
function _cxPayment(){
  const box=document.getElementById('cxPay'); if(!box)return;
  box.innerHTML=`<div class="cx-sec"><div class="cx-sec-h"><span class="cx-n">3</span> Payment</div>
    <label class="flbl">Amount (RM) *</label>
    <input type="number" id="cAmt" class="finp cx-amt" placeholder="0.00" min="0" step="0.01" inputmode="decimal" oninput="_cxSpread()">
    <div id="cxSpread" class="cx-hint"></div>
    <label class="flbl" style="margin-top:10px">How did they pay? *</label>
    <div class="cx-meth">${Object.entries(Collect.METHODS).map(([k,m])=>`<button type="button" class="cx-m${_cx.method===k?' on':''}" onclick="cxMethod('${k}')"><span>${m.icon}</span>${m.label}</button>`).join('')}</div>
    <div id="cxMethF"></div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px">
      <div><label class="flbl">Date</label><input type="date" id="cDate" class="finp" value="${todayStr()}" max="${todayStr()}"></div>
      <div><label class="flbl">Slip / cheque photo</label><label class="btn btn-ghost btn-sm cx-slip" id="cxSlipBtn">📷 ${_cx.slip?'Change photo':'Add photo'}<input type="file" accept="image/*" capture="environment" style="display:none" onchange="_cxSlipTake(this)"></label></div>
    </div>
    <img id="cxSlipPrev" class="cx-slip-prev" style="${_cx.slip?'':'display:none'}" src="${_cx.slip||''}" alt="">
    <label class="flbl" style="margin-top:10px">Note (optional)</label>
    <textarea id="cNotes" class="finp" rows="2" maxlength="${Collect.MAX_NOTE}" placeholder="Anything the office should know"></textarea></div>`;
  _cxMethodFields();
}
function cxMethod(k){
  _cx.method=k;
  document.querySelectorAll('.cx-m').forEach(b=>b.classList.toggle('on',b.getAttribute('onclick')===`cxMethod('${k}')`));
  _cxMethodFields();
}
function _cxMethodFields(){
  const box=document.getElementById('cxMethF'); if(!box)return;
  const m=Collect.METHODS[_cx.method];
  const keep=id=>escH(document.getElementById(id)?.value||'');
  box.innerHTML=m.ref?`<div class="cx-mf"><label class="flbl">${m.ref} *</label><input id="cxRef" class="finp" maxlength="${Collect.MAX_REF}" value="${keep('cxRef')}" placeholder="${m.cheque?'e.g. 001234':'From the customer\'s bank or app'}">
    ${m.cheque?`<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:8px"><div><label class="flbl">Bank *</label><input id="cxBank" class="finp" maxlength="60" value="${keep('cxBank')}" placeholder="e.g. Maybank"></div>
      <div><label class="flbl">Cheque date *</label><input type="date" id="cxChqDate" class="finp" value="${keep('cxChqDate')}"></div></div>
      <div class="cx-hint">A cheque counts once it clears in our bank.</div>`:'<div class="cx-hint">The office checks it against the bank.</div>'}</div>`
    :'<div class="cx-hint" style="margin-top:6px">💵 Cash goes in your cash to hand over.</div>';
}
function _cxSpread(){
  const el=document.getElementById('cxSpread'); if(!el||!_cx.inv)return;
  const amt=Number(document.getElementById('cAmt')?.value)||0;
  if(!(amt>0)){el.textContent='';return;}
  const sp=Collect.spread(amt,_cx.inv.lines,_cx.picked);
  const parts=sp.lines.map(l=>l.full?`${escH(l.no)} in full`:`${fmt(l.pay)} to ${escH(l.no)}`);
  const left=Math.max(0,Math.round((_cx.inv.total-amt)*100)/100);
  el.innerHTML=(parts.length?'Pays '+parts.join(', '):'')+(sp.extra>0?`${parts.length?' · ':''}<b>${fmt(sp.extra)} paid in advance</b>`:'')+(_cx.inv.total>0?` · still owed after: <b>${fmt(left)}</b>`:'');
}
function _cxSlipTake(inp){
  const f=inp.files&&inp.files[0]; if(!f)return;
  const img=new Image();
  img.onload=()=>{
    const sc=Math.min(1,1280/Math.max(img.width,img.height));
    const c=document.createElement('canvas'); c.width=Math.round(img.width*sc); c.height=Math.round(img.height*sc);
    c.getContext('2d').drawImage(img,0,0,c.width,c.height);
    let q=0.7, d=c.toDataURL('image/jpeg',q);
    while(d.length>Collect.MAX_SLIP&&q>0.25){q-=0.15;d=c.toDataURL('image/jpeg',q);}
    URL.revokeObjectURL(img.src);
    if(d.length>Collect.MAX_SLIP){showToast('The photo is too large — try again closer','error');return;}
    _cx.slip=d;
    const p=document.getElementById('cxSlipPrev'); if(p){p.src=d;p.style.display='';}
    const b=document.getElementById('cxSlipBtn'); if(b&&b.firstChild)b.firstChild.textContent='📷 Change photo';
  };
  img.src=URL.createObjectURL(f);
}
function _cxForm(){
  const v=id=>(document.getElementById(id)?.value||'').trim();
  return {outletId:_cx.outletId,amount:Number(v('cAmt'))||0,method:_cx.method,ref:v('cxRef'),chequeBank:v('cxBank'),chequeDate:v('cxChqDate'),date:v('cDate')||todayStr(),notes:v('cNotes'),picked:_cx.picked,lines:(_cx.inv||{}).lines||[]};
}
function _cxFoot(){
  const f=document.getElementById('mColFoot'); if(!f)return;
  if(_cx.step==='confirm'){f.innerHTML=`<button class="btn btn-ghost btn-sm" onclick="cxBack()">← Back</button> <button class="btn btn-primary btn-sm" id="cxSave" onclick="saveCollection()">✅ Confirm &amp; save</button>`;return;}
  f.innerHTML=`<button class="btn btn-ghost btn-sm" onclick='closeM("mCol")'>Cancel</button> <button class="btn btn-primary btn-sm" ${_cx.outletId?'':'disabled'} onclick="cxReview()">Review →</button>`;
}
// The confirm step: what will be saved, and any payment that looks the same.
let _cxRec=null;
function cxReview(){
  const form=_cxForm();
  const why=Collect.problem({...form,today:todayStr()});
  if(why){showToast(why,'error');return;}
  _cxRec=Collect.record(form);
  const dups=Collect.duplicates(_cxRec,_cx.pays,payCounts);
  const o=allOutlets.find(x=>x.id===_cx.outletId)||{};
  const m=Collect.METHODS[_cx.method];
  const sp=Collect.spread(_cxRec.amount,_cx.inv.lines,_cx.picked);
  const left=Math.max(0,Math.round((_cx.inv.total-_cxRec.amount)*100)/100);
  _cx.step='confirm';
  _cx.saved={html:document.getElementById('mColBody').innerHTML,form};
  const row=(k,v)=>v?`<div class="cx-cf-r"><span>${k}</span><b>${v}</b></div>`:'';
  document.getElementById('mColBody').innerHTML=`<div class="cx-cf">
    <div class="cx-cf-amt">${fmt(_cxRec.amount)}</div>
    <div class="cx-cf-w">${window.Receipts?escH(Receipts.words(_cxRec.amount)):''}</div>
    ${row('From',escH(o.name||''))}${row('Paid with',m.icon+' '+m.label)}${row(m.ref||'',escH(_cxRec.paymentRef))}${row('Bank',escH(_cxRec.chequeBank))}${row('Cheque date',escH(_cxRec.chequeDate))}
    ${row('Date',escH(_cxRec.date))}${row('Pays',sp.lines.map(l=>l.full?escH(l.no):`${escH(l.no)} (${fmt(l.pay)})`).join(', '))}${row('Paid in advance',sp.extra>0?fmt(sp.extra):'')}
    ${row('Still owed after',_cx.inv.total>0?fmt(left):'')}${row('Slip photo',_cx.slip?'📎 Attached':'')}${row('Note',escH(_cxRec.notes))}
  </div>
  ${dups.length?`<div class="cx-dup">⚠️ <b>This may be entered already:</b>${dups.slice(0,3).map(d=>`<div>${escH(d.c.id||'')} · ${fmt(d.c.amount)} · ${escH(d.c.date||'')} · ${escH(d.why)}</div>`).join('')}<div style="margin-top:4px">Save only if it is a different payment.</div></div>`:''}
  <div class="cx-hint" style="text-align:center">A receipt opens after saving, to print, share or WhatsApp.</div>`;
  _cxFoot();
}
function cxBack(){
  const s=_cx.saved; _cx.step='form';
  if(s){document.getElementById('mColBody').innerHTML=s.html;
    const set=(id,v)=>{const el=document.getElementById(id);if(el)el.value=v;};
    set('cAmt',s.form.amount||''); set('cxRef',s.form.ref); set('cxBank',s.form.chequeBank); set('cxChqDate',s.form.chequeDate); set('cDate',s.form.date); set('cNotes',s.form.notes);}
  _cxFoot();
}

let _colSaving=false;
async function saveCollection() {
  const outletId=_cx.outletId;
  if(!_cxRec||_cxRec.outletId!==outletId){showToast('Review the payment first','error');return;}
  const amount=_cxRec.amount;
  const colId='COL-'+uid6();
  if(_colSaving)return; // a second tap while the location is taken
  _colSaving=true;
  const btn=document.getElementById('cxSave'); if(btn){btn.disabled=true;btn.textContent='Saving…';}
  try {
  const proof=await VisitProof.proofFor(outletId); // was the rep at the outlet (js/visit-proof.js)
  // The slip or cheque photo is kept on its own (collectionSlips/{payment no}) so lists stay light.
  const slip=_cx.slip&&Collect.slipDoc({photo:_cx.slip,colId,outletId,zoneId:CU.zoneId||null,by:CU.uid,byName:CU.name||'',at:new Date().toISOString()});
  if(slip){const SF=window.__SF;SF.setDoc(SF.doc(SF.db,'collectionSlips',colId),slip).catch(e=>{console.warn('[collect] slip',e);showToast('The payment is saved, but the slip photo was not: '+e.message,'warn');});}
  const rec={
    ...proof,
    id:colId,..._cxRec,
    ...(slip?{hasSlip:true}:{}),
    createdBy:CU.uid,createdByName:CU.name,
    zoneId:CU.zoneId||null,
    ...(isDeliveryMan()?{source:'delivery'}:{}), // the rules let delivery men record delivery collections
  };
  await sfAdd('collections',{...rec,createdAt:window.__SF.serverTimestamp()});
  closeM('mCol');
  invalidateDashCache();showToast(`Payment of ${fmt(amount)} recorded 💰`,'success');
  loadCollections();renderDashboard();updateSidebarStats();
  // The receipt to print, share or WhatsApp (js/receipts-ui.js), with what is still owed.
  const left=_cx.inv?Math.max(0,Math.round((_cx.inv.total-amount)*100)/100):null;
  if(typeof showPaymentReceipt==='function')showPaymentReceipt({...rec,createdAt:new Date()},left);
  } catch(e){ showToast('Could not save: '+e.message,'error'); if(btn){btn.disabled=false;btn.textContent='✅ Confirm & save';} }
  finally { _colSaving=false; }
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
  const [ordD, colD, promises] = await Promise.all([sfGet('orders'), sfGet('collections'), typeof loadMyPromises === 'function' ? loadMyPromises() : {}]);
  const orders = ordD.map(d => ({ id: d.id, ...d.data() }));
  const collections = colD.map(d => ({ id: d.id, ...d.data() })).filter(payCounts);
  const mine = isAdmin() ? allOutlets : allOutlets.filter(o => o.createdBy === CU.uid || o.assignedRepId === CU.uid);
  // The ones to chase first: a promise to pay late or due today, a follow-up due, the longest overdue (js/followup.js).
  const rows = FollowUp.list({ outlets: mine, orders, collections, promises: promises || {}, today: todayStr() });
  window.__fuRows = Object.fromEntries(rows.map(r => [r.outlet.id, r]));
  if (!rows.length) { box.innerHTML = '<div class="dues-box dues-clear">✅ No outlet dues — everything is collected.</div>'; return; }
  const total = rows.reduce((s, r) => s + r.due, 0);
  const shown = _duesShowAll ? rows : rows.slice(0, 5);
  const tag = { red: 'var(--red)', yellow: 'var(--ylw)', blue: 'var(--blu)', green: 'var(--grn)' };
  const nice = d => _colNiceDate(d).replace(/ \d{4}$/, '');
  const meta = r => {
    const o = r.outlet, p = r.promise, bits = [];
    if (isAdmin()) bits.push(escH(userName(o.assignedRepId || o.createdBy)));
    if (r.overdue) bits.push(`<b style="color:var(--red)">${r.overdue.overdueDays} days overdue</b>`);
    else if (r.oldestDays != null) bits.push(`since ${r.oldestDays} day${r.oldestDays === 1 ? '' : 's'}`);
    if (p) bits.push(`🤝 ${fmt(p.left)} ${p.state === 'late' ? `was due ${nice(p.date)}` : p.state === 'today' ? 'today' : 'by ' + nice(p.date)}`);
    if (r.next && r.flag !== 'follow') bits.push(`📞 ${nice(r.next)}`);
    if (o.phone) bits.push(`<a href="tel:${escH(o.phone)}">📞 Call</a>`);
    return bits.join(' · ');
  };
  box.innerHTML = `<div class="dues-box">
    <div class="dues-hd"><div><div class="dues-t">🧾 Outlet dues</div><div class="dues-s">${rows.length} outlet${rows.length > 1 ? 's' : ''} to collect from · the ones to chase first</div></div><div class="dues-tot">${fmt(total)}</div></div>
    ${shown.map(r => { const o = r.outlet; return `<div class="dues-row${r.rank < 2 ? ' fu-hot' : ''}">
      <div class="dues-info">${r.label[0] ? `<span class="fu-flag" style="color:${tag[r.label[1]]};border-color:${tag[r.label[1]]}">${r.label[0]}</span>` : ''}<div class="dues-n">${escH(o.name)}</div>
        <div class="dues-m">${meta(r)}</div>
        ${r.followUp && r.followUp.note ? `<div class="dues-m fu-last">💬 ${escH(r.followUp.note)}</div>` : ''}</div>
      <div class="fu-side"><div class="dues-amt">${fmt(r.due)}</div>
      <div class="fu-btns"><button class="btn btn-ghost btn-xs" onclick="openFollowUp('${o.id}')">Follow up</button><button class="btn btn-primary btn-xs" onclick="openNewCollection('${o.id}')">Collect</button></div></div></div>`; }).join('')}
    ${rows.length > 5 ? `<button class="btn btn-ghost btn-sm dues-more" onclick="_duesShowAll=!_duesShowAll;loadOutletDues()">${_duesShowAll ? 'Show less' : `Show all ${rows.length}`}</button>` : ''}
  </div>`;
}

// ── Follow up: what the customer said and when to try again; a promise to pay (js/promises-ui.js) ──
function openFollowUp(outletId) {
  const r = (window.__fuRows || {})[outletId];
  if (!r) return;
  const o = r.outlet, p = r.promise, today = todayStr(), max = FollowUp.addDays(today, FollowUp.MAX_AHEAD);
  const hist = (o.followUps || []).map(h => `<div class="fu-h"><div class="fu-h-m">${escH(_colNiceDate(String(h.at || '').slice(0, 10)))} · ${escH(h.byName || '')}${h.next ? ` · next ${escH(h.next)}` : ''}</div>${h.note ? `<div>${escH(h.note)}</div>` : ''}</div>`).join('');
  const canPromise = typeof openPromise === 'function';
  let el = document.getElementById('mFollowUp');
  if (el) el.remove();
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mFollowUp';
  el.innerHTML = `<div class="modal"><div class="mhdr"><div class="mttl">📞 ${escH(o.name)}</div><button class="mcls" onclick="closeM('mFollowUp')">✕</button></div>
    <div class="mbody">
      <div class="fu-sum"><div><div class="fu-sum-l">Owes</div><div class="fu-sum-v">${fmt(r.due)}</div></div>
        <div><div class="fu-sum-l">Overdue</div><div class="fu-sum-v">${r.overdue ? `${fmt(r.overdue.overdueAmount)} · ${r.overdue.overdueDays} days` : '—'}</div></div></div>
      ${p ? `<div class="fu-prom fu-${p.state}">🤝 Promised ${fmt(p.amount)} by ${escH(p.date)} — ${p.state === 'late' ? `late, ${fmt(p.left)} left` : p.state === 'today' ? `due today, ${fmt(p.left)} left` : `${fmt(p.left)} left`}</div>` : ''}
      <div class="fu-acts">${o.phone ? `<a class="btn btn-ghost btn-sm" href="tel:${escH(o.phone)}">📞 Call</a>` : ''}${typeof openStatement === 'function' && typeof stmtCanUse === 'function' && stmtCanUse() ? `<button class="btn btn-ghost btn-sm" onclick="closeM('mFollowUp');openStatement('${o.id}')">📄 Statement / WhatsApp</button>` : ''}${canPromise && !p ? `<button class="btn btn-ghost btn-sm" onclick="closeM('mFollowUp');openPromise('${o.id}')">🤝 Promise to pay</button>` : ''}<button class="btn btn-ghost btn-sm" onclick="closeM('mFollowUp');openNewCollection('${o.id}')">💰 Collect</button></div>
      <div class="fgrp"><label class="flbl">What the customer said</label><textarea class="finp" id="fuNote" rows="2" maxlength="${FollowUp.MAX_NOTE}" placeholder="e.g. Owner away, call back Monday"></textarea></div>
      <div class="fgrp"><label class="flbl">Follow up again on</label><input class="finp" type="date" id="fuNext" min="${today}" max="${max}" value="${FollowUp.addDays(today, 3)}"></div>
      ${hist ? `<div class="fu-hist-t">Earlier follow-ups</div>${hist}` : ''}
    </div>
    <div class="mfoot"><button class="btn btn-ghost" onclick="closeM('mFollowUp')">Close</button><button class="btn btn-primary" id="fuSave" onclick="saveFollowUp('${o.id}')">💾 Save</button></div></div>`;
  document.body.appendChild(el);
  openM('mFollowUp');
}
async function saveFollowUp(outletId) {
  const r = (window.__fuRows || {})[outletId];
  if (!r) return;
  const v = id => document.getElementById(id)?.value || '';
  const res = FollowUp.entry({ outlet: r.outlet, note: v('fuNote'), next: v('fuNext'), by: CU.uid, byName: CU.name || '', now: new Date().toISOString(), today: todayStr() });
  if (res.error) { showToast(res.error, 'error'); return; }
  const btn = document.getElementById('fuSave');
  if (btn) btn.disabled = true;
  try {
    await sfUpdate('outlets', outletId, res.patch);
    Object.assign(r.outlet, res.patch);
    closeM('mFollowUp');
    showToast(res.patch.followUp.next ? `Saved. You'll be reminded on ${res.patch.followUp.next}.` : 'Follow-up saved', 'success');
    loadOutletDues();
  } catch (e) { showToast('Could not save: ' + e.message, 'error'); if (btn) btn.disabled = false; }
}

// ── Collection target: this month's payments against it (targets/{uid}-{month}.collect) ──
async function loadCollectTarget(all) {
  const box = document.getElementById('colTarget');
  if (!box) return;
  const month = todayStr().slice(0, 7), mineOnly = !isAdmin();
  let t = null;
  try { const d = await window.__SF.getDoc(docRef('targets', `${mineOnly ? CU.uid : '__all__'}-${month}`)); t = d.exists() ? d.data() : null; } catch (e) { t = null; }
  if (!t || !(Number(t.collect) > 0)) { box.innerHTML = ''; return; }
  const p = FollowUp.collectProgress({ collections: all, target: Number(t.collect), month, today: todayStr(), uid: mineOnly ? CU.uid : undefined });
  const clr = p.pace === 'done' ? 'var(--grn)' : p.pace === 'behind' ? 'var(--red)' : 'var(--grn)';
  box.innerHTML = `<div class="ct-box"><div class="ct-top"><div><div class="ct-t">🎯 ${mineOnly ? 'My collection target' : 'Team collection target'}</div>
      <div class="ct-s">${fmt(p.achieved)} of ${fmt(p.target)}${p.pace === 'done' ? ' · 🎉 reached' : p.perDay ? ` · ${fmt(p.perDay)} a day to go` : ''}</div></div>
      <div class="ct-pct" style="color:${clr}">${p.pct}%</div></div>
    <div class="ct-bar"><span style="width:${Math.min(100, p.pct)}%;background:${clr}"></span></div>
    <div class="ct-s">${p.pace === 'behind' ? `⚠️ Behind by ${fmt(-p.gap)}` : p.pace === 'on_track' ? '✅ On track' : ''}${p.daysLeft ? ` · ${p.daysLeft} day${p.daysLeft === 1 ? '' : 's'} left` : ''}</div></div>`;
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

