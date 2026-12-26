// ═══════════════ DASHBOARD ═══════════════
function statC(ico,lbl,val,chg,color,onclick='') {
  return`<div class="scard" ${onclick?`onclick="${onclick}" style="cursor:pointer"`:''} title="${onclick?'Click to view details':''}">
    <div class="sc-bg" style="background:${color}"></div>
    <div class="sc-ico">${ico}</div>
    <div class="sc-lbl">${lbl}</div>
    <div class="sc-val">${val}</div>
    <div class="sc-chg neu">${chg}</div>
  </div>`;
}

// ★ FIX: Internal function accepting pre-loaded docs — used by bootApp to avoid double-fetching
function _renderDashboard(ordDocs, colDocs, attDocs) {
  if(!CU) return;
  const salesBody=document.getElementById('dashSalesBody'), delivBody=document.getElementById('dashDelivBody');
  if(isDeliveryMan()){ _renderDeliveryDashboard(ordDocs, attDocs, colDocs); return; }
  if(salesBody) salesBody.style.display='';
  if(delivBody) delivBody.style.display='none';
  const sub=document.getElementById('dashSub'); if(sub) sub.textContent='Sales overview & performance';
  const t=todayStr();
  const m=t.slice(0,7);

  const myOrders=ordDocs.map(d=>({id:d.id,...d.data()}))
    .filter(o=>isAdmin()||o.createdBy===CU.uid);
  const myCols=colDocs.map(d=>d.data())
    .filter(c=>isAdmin()||c.createdBy===CU.uid);

  const totalSales=myOrders.filter(o=>o.status!=='Cancelled').reduce((s,o)=>s+(o.total||0),0);
  const todaySales=myOrders.filter(o=>o.date===t&&o.status!=='Cancelled').reduce((s,o)=>s+(o.total||0),0);
  const pendingCount=myOrders.filter(o=>o.status==='Pending').length;
  const totalCollected=myCols.filter(payCounts).reduce((s,c)=>s+(c.amount||0),0);

  const myAttDocs=isAdmin()?attDocs:attDocs.filter(d=>d.data().userId===CU.uid);
  const todayAtt=myAttDocs.map(d=>d.data()).find(a=>a.date===t&&a.userId===CU.uid);
  const daysPresent=myAttDocs.filter(d=>d.data().month===m&&(isAdmin()?true:d.data().userId===CU.uid)).length;

  // A new company's owner: the setup list on top (js/setup-guide-ui.js).
  if(typeof renderSetupGuide==='function') renderSetupGuide(ordDocs).catch(e=>console.warn('[setup]',e.message));
  const ds=document.getElementById('dashStats');
  if(ds) ds.innerHTML=
    statC('💵','Today Sales',fmt(todaySales),'Today\'s orders','#22c55e',"goPage('orders')")+
    statC('📦','Total Sales',fmt(totalSales),'Active orders','#3b82f6',"goPage('orders')")+
    statC('💰','Collected',fmt(totalCollected),'All payments','#22c55e',"goPage('collection')")+
    statC('⏳','Pending',pendingCount,'Awaiting approval','#f59e0b',"goPage('orders')");

  const days=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
  const vals=days.map((_,i)=>{const d=new Date();d.setDate(d.getDate()-6+i);const ds2=dayStr(d);return myOrders.filter(o=>o.date===ds2&&o.status!=='Cancelled').reduce((s,o)=>s+(o.total||0),0);});
  const maxV=Math.max(...vals,1);
  document.getElementById('wkChart').innerHTML=vals.map((v,i)=>`<div class="bcol-w ${i===6?'bactive':''}"><div class="bcol" data-v="${fmt(v)}" style="height:${Math.max(5,(v/maxV)*100)}px"></div><div class="blbl">${days[i]}</div></div>`).join('');

  // Monthly target card (js/misc.js): this month's sales against the target.
  _targetOrders=ordDocs.map(d=>d.data());
  _renderTargetCard();
  // My earnings this month (js/earnings.js), under the target card
  _earn.cols=colDocs.map(d=>d.data());
  _earn.days=new Set(attDocs.map(d=>d.data()).filter(a=>a.userId===CU.uid&&String(a.date||'').startsWith(m)).map(a=>a.date)).size;
  loadMyEarnings();

  const da=document.getElementById('dashActivity');
  if(da){
    const attHtml=todayAtt?
      `<div style="background:rgba(34,197,94,.07);border:1px solid rgba(34,197,94,.2);border-radius:var(--r2);padding:12px;margin-bottom:10px;cursor:pointer" onclick="goPage('attendance')">
        <div style="font-size:12px;font-weight:700;color:var(--grn);margin-bottom:4px">✅ Checked In Today</div>
        <div style="font-size:11px;color:var(--tx2)">In: ${todayAtt.checkInTime||'—'} · Out: ${todayAtt.checkOutTime||'Still working'}</div>
      </div>`:
      `<div style="background:rgba(245,158,11,.07);border:1px solid rgba(245,158,11,.2);border-radius:var(--r2);padding:12px;margin-bottom:10px;cursor:pointer" onclick="goPage('attendance')">
        <div style="font-size:12px;font-weight:700;color:var(--ylw);margin-bottom:4px">⏰ Not Checked In Yet</div>
        <div style="font-size:11px;color:var(--tx2)">Remember to check in today!</div>
      </div>`;
    const recentOrders=_recentOrders(myOrders,5).map(o=>`
      <div style="display:flex;align-items:center;gap:12px;padding:8px 0;border-bottom:1px solid rgba(30,45,69,.4);cursor:pointer" onclick="goPage('orders')">
        <div title="${escH(o.status||'')}" style="width:7px;height:7px;border-radius:50%;background:${_statusDot(o.status)};flex-shrink:0"></div>
        <div style="flex:1;min-width:0">
          <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escH(_orderOutlet(o))}</div>
          <div style="font-size:10px;color:var(--tx3)">${escH(o._no)}${isAdmin()&&o._rep?' · '+escH(o._rep):''} · ${escH(o.status||'—')}${o._when?' · '+escH(o._when):''}</div>
        </div>
        <div style="font-size:11px;font-weight:700;color:var(--acc)">${fmt(_orderTotal(o))}</div>
      </div>`).join('');
    da.innerHTML=attHtml+(recentOrders||'<div style="color:var(--tx3);font-size:12px">No recent orders</div>');
  }

  const dto=document.getElementById('dashTopOutlets');
  const myOutletSales=allOutlets.map(o=>({...o,s:myOrders.filter(x=>x.outletId===o.id&&x.status!=='Cancelled').reduce((t,x)=>t+(x.total||0),0)})).filter(o=>o.s>0).sort((a,b)=>b.s-a.s).slice(0,4);
  if(dto)dto.innerHTML=myOutletSales.map(o=>`<div style="margin-bottom:11px;cursor:pointer" onclick="goPage('outlets')">
    <div style="display:flex;justify-content:space-between;margin-bottom:4px"><span style="font-size:12px;font-weight:600">${o.name}</span><span style="font-family:'Syne',sans-serif;font-size:12px;font-weight:700;color:var(--acc)">${fmt(o.s)}</span></div>
    <div class="pgbar"><div class="pgfill" style="width:${myOutletSales[0].s?Math.round(o.s/myOutletSales[0].s*100):0}%"></div></div>
  </div>`).join('')||'<div style="color:var(--tx3);font-size:12px">No outlet sales yet</div>';

  const pas=document.getElementById('pendingApprovalsSection');
  if(pas)pas.style.display='none';

  // ★ Owner cross-zone summary panel
  _renderOwnerZoneSummary();
}

// ── Recent Activity helpers ──
// An order's time: createdAt (ISO, Firestore Timestamp or millis), else its date.
function _orderMs(o) {
  const c = o.createdAt;
  const ms = c && c.toMillis ? c.toMillis() : c && c.seconds ? c.seconds * 1000 : Date.parse(c || '') || Date.parse(o.date || '') || 0;
  return Number.isFinite(ms) ? ms : 0;
}
// The newest orders first, with the number customers see (not the
// database id), the rep and a short time.
function _recentOrders(orders, n) {
  return [...orders].sort((a, b) => _orderMs(b) - _orderMs(a)).slice(0, n).map(o => {
    const ms = _orderMs(o);
    const d = ms ? new Date(ms) : null;
    return {
      ...o,
      _no: o.invoiceNo || o.orderNo || o.id || '—',
      _rep: o.createdByName || o.repName || '',
      // Malaysian time, like the rest of the app.
      _when: d ? (dayStr(d) === todayStr() ? d.toLocaleTimeString(LOC.locale, { hour: '2-digit', minute: '2-digit', timeZone: LOC.timeZone }) : d.toLocaleDateString(LOC.dateLocale, { day: 'numeric', month: 'short', timeZone: LOC.timeZone })) : '',
    };
  });
}
// The outlet's name: from the outlet list, else the name saved on the order
// (website orders and outlets this account cannot see).
function _orderOutlet(o) {
  const known = o.outletId && allOutlets.find(x => x.id === o.outletId);
  if (known) return known.name;
  return o.outletName || (o.customer && o.customer.name) || (o.outletId ? 'Outlet not in your list' : 'Walk-in / online shop');
}
// What the order is worth: its total, else its lines added up.
function _orderTotal(o) {
  if (Number(o.total) > 0) return Number(o.total);
  return (o.items || []).reduce((s, it) => s + (Number(it._lineTotal) || (Number(it.price) || 0) * (Number(it.qty) || 0)), 0);
}
function _statusDot(st) {
  return st === 'Delivered' ? 'var(--grn)' : st === 'Confirmed' || st === 'Assigned' || st === 'In Transit' ? 'var(--blu)' : st === 'Pending' ? 'var(--ylw)' : 'var(--red)';
}

// ── Delivery man: today's run, outcomes and money collected ──
const _localDay = d => { const x = d ? new Date(d) : new Date(); return isNaN(x) ? '' : `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; };
const PAY_LABEL = { cash:'💵 Cash', cheque:'🧾 Cheque', online:'🏦 Online', pending:'⏳ Pending' };

function _renderDeliveryDashboard(ordDocs, attDocs, colDocs = []) {
  const salesBody=document.getElementById('dashSalesBody'), body=document.getElementById('dashDelivBody');
  if(salesBody) salesBody.style.display='none';
  if(!body) return;
  body.style.display='';
  const sub=document.getElementById('dashSub'); if(sub) sub.textContent='Your deliveries & collections';
  const today=_localDay();
  const mine=ordDocs.map(d=>({_docId:d.id,...d.data()})).filter(o=>o.deliveryManId===CU.uid);
  const doneOn=o=>_localDay(o.deliveredAt||o.failedAt);
  const open=mine.filter(o=>o.status==='Assigned'||o.status==='In Transit')
    .sort((a,b)=>(a.status==='In Transit'?-1:0)-(b.status==='In Transit'?-1:0)||String(a.deliveryDate||'').localeCompare(String(b.deliveryDate||'')));
  const doneToday=mine.filter(o=>(o.status==='Delivered'||o.status==='Failed')&&doneOn(o)===today);
  const full=doneToday.filter(o=>o.status==='Delivered'&&!o.partial);
  const part=doneToday.filter(o=>o.status==='Delivered'&&o.partial);
  const failed=doneToday.filter(o=>o.status==='Failed');
  const value=o=>Number(o.deliveredTotal??o.total)||0;
  const pay={cash:0,cheque:0,online:0};
  let delivered=0, collected=0;
  doneToday.filter(o=>o.status==='Delivered').forEach(o=>{
    delivered+=value(o);
    const a=Number(o.paymentAmount)||0;
    if(a>0&&pay[o.paymentMethod]!=null){pay[o.paymentMethod]+=a;collected+=a;}
  });
  const pendingPay=Math.max(0,Math.round((delivered-collected)*100)/100);

  const ds=document.getElementById('dashStats');
  if(ds) ds.innerHTML=
    statC('🚚','To deliver',open.length,`${open.filter(o=>o.status==='In Transit').length} on the way`,'#3b82f6',"goPage('delivery')")+
    statC('✅','Delivered today',full.length+part.length,`${full.length} full · ${part.length} partial`,'#22c55e',"goPage('delivery')")+
    statC('❌','Not delivered',failed.length,'Today','#ef4444',"goPage('delivery')")+
    statC('💰','Collected today',fmt(collected),`of ${fmt(delivered)} delivered`,'#22c55e',"goPage('delivery')")+
    statC('⏳','Payment pending',fmt(pendingPay),'Today, to collect later','#f59e0b',"goPage('delivery')");

  const todayAtt=attDocs.map(d=>d.data()).find(a=>a.date===todayStr()&&(a.userId===CU.uid||a.uid===CU.uid));
  const att=todayAtt
    ?`<div class="dd-note ok" onclick="goPage('attendance')">✅ Checked in ${escH(todayAtt.checkInTime||'')}${todayAtt.checkOutTime?' · out '+escH(todayAtt.checkOutTime):''}</div>`
    :`<div class="dd-note warn" onclick="goPage('attendance')">⏰ Not checked in yet — check in before you start</div>`;

  const stop=o=>{
    const out=allOutlets.find(x=>x.id===o.outletId)||{};
    return `<div class="dd-row" onclick="goPage('delivery')">
      <span class="bdg ${o.status==='In Transit'?'bdg-acc':'bdg-ylw'}">${o.status==='In Transit'?'On the way':'Assigned'}</span>
      <div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escH(out.name||outletName(o.outletId))}</div>
        <div style="font-size:11px;color:var(--tx3)">${escH(o.id||o._docId)}${out.route?' · '+escH(out.route):''}${o.deliveryDate?' · '+escH(o.deliveryDate):''}</div></div>
      <div style="font-weight:800;color:var(--acc);font-size:13px">${fmt(o.total)}</div></div>`;
  };
  const doneRow=o=>{
    const out=allOutlets.find(x=>x.id===o.outletId)||{};
    const st=o.status==='Failed'?['bdg-red','Not delivered']:o.partial?['bdg-ylw','Partial']:['bdg-grn','Full'];
    const payTxt=o.status==='Failed'?escH(o.failureReason||''):o.paymentMethod?`${PAY_LABEL[o.paymentMethod]||o.paymentMethod}${Number(o.paymentAmount)?' '+fmt(o.paymentAmount):''}`:'—';
    return `<div class="dd-row"><span class="bdg ${st[0]}">${st[1]}</span>
      <div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escH(out.name||outletName(o.outletId))}</div>
        <div style="font-size:11px;color:var(--tx3)">${payTxt}</div></div>
      <div style="font-weight:800;font-size:13px">${o.status==='Failed'?'—':fmt(value(o))}</div></div>`;
  };
  // Outlets he delivered to that still owe money (stay here after his day is closed)
  const owed={}, paidBy={};
  ordDocs.forEach(d=>{const o=d.data(); if(!o.outletId||o.status==='Cancelled')return; owed[o.outletId]=(owed[o.outletId]||0)+_orderAmountDue(o);});
  colDocs.forEach(d=>{const c=d.data(); if(c.outletId&&payCounts(c)) paidBy[c.outletId]=(paidBy[c.outletId]||0)+(Number(c.amount)||0);});
  const dues=allOutlets.map(o=>({o,due:Math.round(Math.max(0,(owed[o.id]||0)-(paidBy[o.id]||0)+(o.balanceStatus==='approved'?Number(o.openingBalance)||0:0)-outletWrittenOff(o))*100)/100}))
    .filter(r=>r.due>0.009).sort((a,b)=>b.due-a.due);
  const duesCard=`<div class="card" style="margin-bottom:12px"><div class="card-hdr"><div><div class="card-ttl">🧾 Dues to collect</div><div class="card-sub">${dues.length?`${dues.length} outlet${dues.length>1?'s':''} · ${fmt(dues.reduce((s,r)=>s+r.due,0))}`:'Nothing owed'}</div></div></div>
    ${dues.map(({o,due})=>`<div class="dd-row" style="cursor:default"><div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escH(o.name)}</div>
      <div style="font-size:11px;color:var(--tx3)">${o.route?escH(o.route)+' · ':''}${o.phone?`<a href="tel:${escH(o.phone)}">📞 Call</a>`:''}</div></div>
      <div style="font-weight:800;color:var(--red);font-size:13px">${fmt(due)}</div>
      <button class="btn btn-primary btn-xs" onclick="openNewCollection('${o.id}')">Collect</button></div>`).join('')||'<div style="color:var(--tx3);font-size:12px;padding:8px 0">All your outlets are paid up ✅</div>'}</div>`;
  // last 7 days: completed deliveries per day
  const days=[...Array(7)].map((_,i)=>{const d=new Date();d.setDate(d.getDate()-6+i);return _localDay(d);});
  const per=days.map(day=>mine.filter(o=>o.status==='Delivered'&&doneOn(o)===day).length);
  const maxV=Math.max(...per,1);
  body.innerHTML=`${att}
    ${duesCard}
    <div class="g2">
      <div class="card"><div class="card-hdr"><div><div class="card-ttl">🚚 Next stops</div><div class="card-sub">${open.length} to deliver</div></div>
        <button class="btn btn-primary btn-xs" onclick="goPage('delivery')">Open deliveries</button></div>
        ${open.slice(0,6).map(stop).join('')||'<div style="color:var(--tx3);font-size:12px;padding:8px 0">Nothing assigned right now 🎉</div>'}
        ${open.length>6?`<div style="font-size:11px;color:var(--tx3);padding-top:6px">+${open.length-6} more</div>`:''}</div>
      <div class="card"><div class="card-hdr"><div><div class="card-ttl">💰 Collected today</div><div class="card-sub">Hand over cash and cheques to the office</div></div></div>
        ${['cash','cheque','online'].map(k=>`<div class="dd-pay"><span>${PAY_LABEL[k]}</span><strong>${fmt(pay[k])}</strong></div>`).join('')}
        <div class="dd-pay pend"><span>${PAY_LABEL.pending} (not paid)</span><strong>${fmt(pendingPay)}</strong></div>
        <div class="dd-pay tot"><span>Total collected</span><strong>${fmt(collected)}</strong></div></div>
    </div>
    <div class="g2">
      <div class="card"><div class="card-hdr"><div><div class="card-ttl">📋 Done today</div><div class="card-sub">${full.length} full · ${part.length} partial · ${failed.length} not delivered</div></div></div>
        ${doneToday.map(doneRow).join('')||'<div style="color:var(--tx3);font-size:12px;padding:8px 0">No deliveries finished yet today</div>'}</div>
      <div class="card"><div class="card-hdr"><div><div class="card-ttl">📈 Last 7 days</div><div class="card-sub">Deliveries completed</div></div></div>
        <div class="bchart">${per.map((v,i)=>`<div class="bcol-w ${i===6?'bactive':''}"><div class="bcol" data-v="${v}" style="height:${Math.max(5,v/maxV*100)}px"></div><div class="blbl">${['Su','Mo','Tu','We','Th','Fr','Sa'][new Date(days[i]+'T00:00').getDay()]}</div></div>`).join('')}</div></div>
    </div>`;
  const oz=document.getElementById('ownerZoneSummary'); if(oz) oz.style.display='none';
}

// ── Owner-only: cross-zone summary ──
async function _renderOwnerZoneSummary() {
  const panel = document.getElementById('ownerZoneSummary');
  if(!panel) return;
  if(!isOwner()) { panel.style.display='none'; return; }
  if(!allZones.length) { panel.style.display='none'; return; }
  panel.style.display='';
  panel.innerHTML=`<div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:700;margin-bottom:12px;color:var(--tx)">👑 All Zones Overview</div>
    <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Loading zone data...</div>`;

  try {
    const rows = await Promise.all(allZones.map(async z=>{
      const [ordSnap,colSnap,ouSnap] = await Promise.all([
        window.__SF.getDocs(zoneColRef(z.id,'orders')),
        window.__SF.getDocs(zoneColRef(z.id,'collections')),
        window.__SF.getDocs(zoneColRef(z.id,'outlets')),
      ]);
      const orders=ordSnap.docs.map(d=>d.data());
      const cols=colSnap.docs.map(d=>d.data());
      const sales=orders.filter(o=>o.status!=='Cancelled').reduce((s,o)=>s+(o.total||0),0);
      const collected=cols.filter(payCounts).reduce((s,c)=>s+(c.amount||0),0);
      const pending=orders.filter(o=>o.status==='Pending').length;
      const outlets=ouSnap.docs.length;
      return {z,sales,collected,pending,outlets};
    }));

    const totalSales=rows.reduce((s,r)=>s+r.sales,0);
    const totalCol=rows.reduce((s,r)=>s+r.collected,0);
    const totalPend=rows.reduce((s,r)=>s+r.pending,0);

    panel.innerHTML=`
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;flex-wrap:wrap;gap:8px">
        <div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:700;color:var(--tx)">👑 All Zones Overview</div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <span style="font-size:11px;color:var(--tx3)">Total Sales: <strong style="color:var(--acc)">${fmt(totalSales)}</strong></span>
          <span style="font-size:11px;color:var(--tx3)">Collected: <strong style="color:var(--grn)">${fmt(totalCol)}</strong></span>
          <span style="font-size:11px;color:var(--tx3)">Pending: <strong style="color:var(--ylw)">${totalPend}</strong></span>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${rows.map(r=>`
          <div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:11px 14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
            <div style="flex:1;min-width:130px">
              <div style="font-size:13px;font-weight:700">${r.z.name}</div>
              <div style="font-size:10px;color:var(--tx3)">${r.outlets} outlet${r.outlets!==1?'s':''}</div>
            </div>
            <div style="display:flex;gap:14px;flex-wrap:wrap">
              <div style="text-align:center"><div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:800;color:var(--acc)">${fmt(r.sales)}</div><div style="font-size:9px;color:var(--tx3)">Sales</div></div>
              <div style="text-align:center"><div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:800;color:var(--grn)">${fmt(r.collected)}</div><div style="font-size:9px;color:var(--tx3)">Collected</div></div>
              <div style="text-align:center"><div style="font-family:'Syne',sans-serif;font-size:14px;font-weight:800;color:var(--ylw)">${r.pending}</div><div style="font-size:9px;color:var(--tx3)">Pending</div></div>
            </div>
          </div>`).join('')}
      </div>`;
  } catch(e) {
    panel.innerHTML=`<div style="font-size:12px;color:var(--red)">⚠️ Failed to load zone summary: ${e.message}</div>`;
  }
}

// Public wrapper — fetches fresh data on demand (page navigation)
let _dashOrdDocs=null,_dashColDocs=null,_dashAttDocs=null,_dashTs=0;
const _DASH_TTL=12000;
function invalidateDashCache(){_dashTs=0;}

async function renderDashboard() {
  if(!CU) return;
  const now=Date.now();
  if(!_dashTs||(now-_dashTs)>_DASH_TTL){
    [_dashOrdDocs,_dashColDocs,_dashAttDocs]=await Promise.all([
      sfGet('orders'),sfGet('collections'),sfGet('attendance')
    ]);
    _dashTs=Date.now();
  }
  _renderDashboard(_dashOrdDocs,_dashColDocs,_dashAttDocs);
}

