// ═══════════════ CUSTOM CONFIRM MODAL (replaces all native confirm() dialogs) ═══════════════
function _customConfirm(message, { title = 'Confirm', okText = 'OK', cancelText = 'Cancel', danger = false, icon = '❓' } = {}) {
  return new Promise((resolve) => {
    document.getElementById('_customConfirmModal')?.remove();
    const modal = document.createElement('div');
    modal.id = '_customConfirmModal';
    modal.style.cssText = [
      'position:fixed','inset:0','z-index:99999',
      'display:flex','align-items:center','justify-content:center',
      'background:rgba(0,0,0,0.5)','backdrop-filter:blur(3px)',
      'padding:20px','box-sizing:border-box'
    ].join(';');
    modal.innerHTML = `
      <div style="
        background:var(--bg,#fff);border-radius:18px;padding:28px 22px 20px;
        max-width:320px;width:100%;box-shadow:0 12px 40px rgba(0,0,0,0.22);
        font-family:'Syne',sans-serif;text-align:center;
        animation:_ccSlide .18s cubic-bezier(.34,1.56,.64,1) both;
      ">
        <div style="font-size:36px;margin-bottom:10px;line-height:1">${icon}</div>
        <div style="font-size:15px;font-weight:700;color:var(--tx,#111);margin-bottom:8px">${title}</div>
        <div style="font-size:13px;color:var(--tx2,#666);line-height:1.65;margin-bottom:22px;white-space:pre-line">${message}</div>
        <div style="display:flex;gap:10px">
          <button id="_ccCancel" style="
            flex:1;padding:12px 8px;border-radius:10px;
            border:1px solid var(--bdr,#ddd);background:var(--s2,#f4f4f4);
            color:var(--tx2,#555);font-size:13px;font-weight:600;cursor:pointer;
            font-family:'Syne',sans-serif;
          ">${cancelText}</button>
          <button id="_ccOk" style="
            flex:1;padding:12px 8px;border-radius:10px;border:none;
            background:${danger ? 'linear-gradient(135deg,#ef4444,#b91c1c)' : 'linear-gradient(135deg,#22c55e,#15803d)'};
            color:#fff;font-size:13px;font-weight:700;cursor:pointer;
            font-family:'Syne',sans-serif;
          ">${okText}</button>
        </div>
      </div>
      <style>
        @keyframes _ccSlide {
          from { transform:translateY(24px) scale(.97); opacity:0; }
          to   { transform:translateY(0)     scale(1);   opacity:1; }
        }
      </style>`;
    document.body.appendChild(modal);
    const cleanup = (result) => { modal.remove(); resolve(result); };
    modal.querySelector('#_ccOk').onclick     = () => cleanup(true);
    modal.querySelector('#_ccCancel').onclick  = () => cleanup(false);
    modal.addEventListener('click', e => { if (e.target === modal) cleanup(false); });
  });
}

// ═══════════════ CLOCK ═══════════════
let clockIv;
function startClock() {
  clearInterval(clockIv);
  clockIv = setInterval(()=>{
    const now=new Date();
    const ts=now.toLocaleTimeString('en-US',{hour12:false});
    document.getElementById('liveClock').textContent=ts;
    const ae=document.getElementById('attClk');
    if(ae)ae.textContent=ts;
    const ad=document.getElementById('attDateStr');
    if(ad)ad.textContent=now.toLocaleDateString('en-US',{weekday:'long',year:'numeric',month:'long',day:'numeric'});
    updateLiveHours();
  },1000);
}

// ═══════════════ PAGE NAV ═══════════════
const PAGE_META={
  dashboard:{title:'Dashboard',sub:'Overview of your sales performance'},
  attendance:{title:'Attendance',sub:'Daily check-in / check-out with selfie'},
  orders:{title:'Orders',sub:'Manage customer orders'},
  outlets:{title:'Outlets',sub:'Manage customer outlets'},
  myDay:{title:'My day',sub:'Your end-of-day summary'},
  routeAccess:{title:'Route permission',sub:'Open more routes or outlets for today'},
  routes:{title:'Routes',sub:'Manage delivery routes — outlets must belong to a route'},
  collection:{title:'Collection',sub:'Track payment collections'},
  reports:{title:'Reports',sub:'Analytics & business insights'},
  users:{title:'Users',sub:'Manage sales representatives & admins'},
  products:{title:'Products',sub:'Manage product catalogue, stock & pricing'},
  delivery:{title:'My Deliveries',sub:'Orders assigned to you for delivery'},
  deliveries:{title:'Delivery Management',sub:'Assign and track all deliveries'},
  monitoring:{title:'Rep Monitoring',sub:'Track rep activity, NP visits, orders & attendance'},
  zones:{title:'Zone Management',sub:'Manage zones — scope data access by region or territory'},
  outletstructure:{title:'Outlet Structure',sub:'Sales rep → route → outlets hierarchy'},
  advances:{title:'My Advances',sub:'Salary / cash advances and staff loans'},
  myhr:{title:'My HR',sub:'Leave, claims, overtime and payslips'},
  mytrips:{title:'My Trips',sub:'Deliveries you drive'},
  catalogue:{title:'Catalogue',sub:'Products, prices and photos'},
  liveLocations:{title:'Live Locations',sub:'Where field staff are now'},
  auditLog:{title:'Audit Log',sub:'Who did what, and when'},
  errorLog:{title:'Error Log',sub:'Errors staff hit in the app'},
  dataExport:{title:'Data Export',sub:'Download data as CSV or Excel'},
  shopChats:{title:'Shop Chats',sub:'Messages from the online shop'},
  staffChat:{title:'Staff Chat',sub:'Private and group chats, end-to-end encrypted'},
};
function goPage(pg) {
  if((pg==='users'||pg==='products')&&!isAdmin()){showToast('Access denied','error');return;}
  if(pg==='deliveries'&&!seesZone()){showToast('Access denied','error');return;}
  if(pg==='shopChats'&&!(typeof canShopChat==='function'&&canShopChat())){showToast('Access denied','error');return;}
  if(pg==='mytrips'&&!isDriver()&&!isAdmin()){showToast('Access denied','error');return;}
  // My HR is hidden from staff: admins and regional managers only (js/my-hr.js)
  if(pg==='myhr'&&!(isAdmin()||CU?.role==='super_admin')){showToast('Access denied','error');return;}
  if(window.Plan&&window.__PLAN&&!Plan.appPageAllowed(window.__PLAN,pg)){showToast('Not included in your company\'s plan','error');return;}
  if(pg==='delivery'&&CU.role!=='delivery_man'&&!isAdmin()){showToast('Access denied','error');return;}
  // Zone guard: non-owner without zone can only access zones page + dashboard
  if(!isOwner()&&!CU.zoneId&&pg!=='dashboard'&&pg!=='zones'&&pg!=='catalogue'&&pg!=='staffChat'){
    showToast('You have no zone assigned. Contact the Owner.','error');return;
  }
  // ★ Persist last page across accidental exits
  try{sessionStorage.setItem('stfm_lastPage',pg);}catch(e){}
  document.querySelectorAll('.page').forEach(p=>p.classList.remove('active'));
  document.querySelectorAll('.nitem').forEach(n=>n.classList.remove('active'));
  const pel=document.getElementById('page'+pg.charAt(0).toUpperCase()+pg.slice(1));
  if(pel)pel.classList.add('active');
  const nitems=[...document.querySelectorAll('.nitem')];
  const ni=nitems.find(n=>{const t=n.textContent.toLowerCase().trim();return t.startsWith(pg.slice(0,4));});
  if(ni)ni.classList.add('active');
  document.getElementById('tbTitle').textContent=PAGE_META[pg]?.title||pg;
  document.getElementById('tbSub').textContent=PAGE_META[pg]?.sub||'';
  if(pg==='dashboard')renderDashboard();
  if(pg==='attendance'){checkTodayAttendance();loadAttHistory();loadMyAttReport();loadPayslip();}
  if(pg==='orders')loadOrders();
  if(pg==='outlets')loadOutlets();
  if(pg==='routes'){if(typeof _routeTab!=='undefined'&&_routeTab!=='list')_renderRouteStats().catch(()=>{});else loadRoutes();}
  if(pg==='routeAccess')loadRoutePermission();
  if(pg==='myDay')loadMyDay();
  if(pg==='collection')loadCollections();
  if(pg==='reports')renderReports();
  if(pg==='users')loadUsers();
  if(pg==='products')loadProducts();
  if(pg==='delivery')loadMyDeliveries();
  if(pg==='deliveries')loadDeliveries();
  if(pg==='monitoring')loadMonitoring();
  if(pg==='outletstructure')loadOutletStructure();
  if(pg==='zones')loadZones();
  if(pg==='advances')loadMyAdvances();
  if(pg==='myhr')loadMyHr();
  if(pg==='mytrips')loadMyTrips();
  if(pg==='catalogue')loadCatalogue();
  if(pg==='shopChats')loadShopChats();
  if(pg==='staffChat')loadStaffChat();
  // Update zone bar visibility for owner
  _updateOwnerZoneBar(pg);
  // close mobile sidebar
  closeSidebar();
  _tabScrollHints();
}

// ── Tab bars (.rtabs) that scroll sideways on a phone ──
// A faded edge shows there are more tabs that way; the chosen tab scrolls
// into view. _activateTab marks a tab active within its own bar only.
function _tabEdges(bar) {
  const more = bar.scrollWidth - bar.clientWidth > 2;
  bar.classList.toggle('rt-more-l', more && bar.scrollLeft > 2);
  bar.classList.toggle('rt-more-r', more && bar.scrollLeft < bar.scrollWidth - bar.clientWidth - 2);
}
function _tabScrollHints() {
  document.querySelectorAll('.rtabs').forEach(bar => {
    if (!bar._rtHint) {
      bar._rtHint = true;
      bar.addEventListener('scroll', () => _tabEdges(bar), { passive: true });
      if (window.ResizeObserver) new ResizeObserver(() => _tabEdges(bar)).observe(bar);
    }
    _tabEdges(bar);
  });
}
function _activateTab(el) {
  if (!el) return;
  const bar = el.closest('.rtabs');
  (bar ? bar.querySelectorAll('.rtab') : [el]).forEach(x => x.classList.remove('active'));
  el.classList.add('active');
  try { el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); } catch (e) {}
  if (bar) setTimeout(() => _tabEdges(bar), 350);
}

// The window opened last always sits on top (e.g. an invoice opened from
// the outlet details), whatever its place in the page.
let _mTop=1000;
function openM(id){const el=document.getElementById(id);if(!el)return;if(!document.querySelector('.moverlay.show'))_mTop=1000;el.style.removeProperty('display');el.style.zIndex=String(++_mTop);el.classList.add('show');}
function closeM(id){const el=document.getElementById(id);if(!el)return;el.classList.remove('show');el.style.setProperty('display','none');}

function openSidebar(){
  document.getElementById('sidebar').classList.add('open');
  document.getElementById('sidebarBackdrop').classList.add('show');
  document.body.style.overflow='hidden';
}
function closeSidebar(){
  document.getElementById('sidebar').classList.remove('open');
  document.getElementById('sidebarBackdrop').classList.remove('show');
  document.body.style.overflow='';
}

// ═══════════════ PHONE-FRIENDLY TABLES ═══════════════
// On phones (see app.css) each table row is shown as a card, with the
// column heading beside every value: copy the headings onto the cells.
function _labelTables() {
  document.querySelectorAll('.twrap table').forEach(t => {
    const heads = [...t.querySelectorAll('thead th')].map(th => th.textContent.trim());
    if (!heads.length) return;
    t.querySelectorAll('tbody tr').forEach(tr => {
      [...tr.children].forEach((td, i) => { if (td.dataset.label === undefined && heads[i] !== undefined) td.dataset.label = heads[i]; });
    });
  });
}
let _labelTablesQueued = false;
new MutationObserver(() => {
  if (_labelTablesQueued) return;
  _labelTablesQueued = true;
  requestAnimationFrame(() => { _labelTablesQueued = false; _labelTables(); });
}).observe(document.documentElement, { childList: true, subtree: true });

// ═══════════════ ANDROID BACK BUTTON (Capacitor) ═══════════════
// The back button first closes a full-screen photo (#photoViewer: js/attendance.js
// viewPhoto, js/chat-attach.js viewMedia) and does nothing else. The app has more
// than one back handler (this one, index.html's page history and popstate), and
// all of them run on one press: the first to close the photo notes the time, and
// the others see it and stop, so the page behind the photo stays as it was.
// fromHistory: called from popstate, where the browser already went back.
window.__backPhoto=function(fromHistory){
  if(Date.now()-(window.__photoClosedAt||0)<600)return true;
  const el=document.getElementById('photoViewer');
  if(!el)return false;
  if(window.ChatAttach&&typeof ChatAttach.closeViewer==='function')ChatAttach.closeViewer(!!fromHistory);
  else el.remove();
  window.__photoClosedAt=Date.now();
  return true;
};
window.addEventListener('load',()=>{
  if(!window.Capacitor?.isNativePlatform?.())return;
  const {App}=window.Capacitor.Plugins;
  App.addListener('backButton',()=>{
    // A full-screen photo closes first
    if(window.__backPhoto())return;
    // If a modal is open, close it first
    const openModal=document.querySelector('.modal.show,.moverlay.show');
    if(openModal){openModal.classList.remove('show');return;}
    // If sidebar is open, close it
    if(document.getElementById('sidebar')?.classList.contains('open')){closeSidebar();return;}
    // If not on dashboard, go back to dashboard
    const activePage=document.querySelector('.page.active');
    if(activePage&&activePage.id!=='pageDashboard'){goPage('dashboard');return;}
    // On dashboard — do nothing (prevent app close)
  });
});


// ═══════════════ ONLINE SHOP TAB (sairahtrading.my) ═══════════════
// The Catalogue's second tab (the native product list is js/catalogue.js).
// Loaded once, on first opening the tab, and kept between visits.
const CATALOGUE_URL='https://sairahtrading.my/';
function loadShopWeb(force){
  const f=document.getElementById('catalogueFrame'),msg=document.getElementById('catalogueMsg');
  if(!f)return;
  if(f.dataset.loaded&&!force)return;
  if(!navigator.onLine){
    if(msg){msg.style.display='flex';msg.innerHTML='📡 No internet. Connect and tap 🔄 to load the catalogue.';}
    return;
  }
  if(msg){msg.style.display='flex';msg.textContent='⏳ Loading the catalogue…';}
  f.onload=()=>{if(msg)msg.style.display='none';};
  f.dataset.loaded='1';
  const url=CATALOGUE_URL+(force?'?r='+Date.now():'');
  // Sales reps, sub-admins and admins are logged in to the shop as staff:
  // a one-time ticket in the URL fragment (never sent to a server, removed
  // by the shop at once). Anyone else, or on any failure: shop as a guest.
  _catalogueTicket().then(t=>{f.src=t?url+'#sso='+t:url;},()=>{f.src=url;});
}
const _CATALOGUE_SSO_ROLES=['sales_rep','sub_admin','admin','super_admin'];
async function _catalogueTicket(){
  if(!CU||!_CATALOGUE_SSO_ROLES.includes(CU.role))return null;
  try{
    const idToken=await window.__SF.auth.currentUser.getIdToken();
    // The APK is served from https://localhost: call the hosted endpoint.
    const native=window.Capacitor&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform();
    const ep=(native?'https://stfm-sales.web.app':'')+'/api/shop-sso';
    const ctl=typeof AbortController==='function'?new AbortController():null;
    const tm=ctl?setTimeout(()=>ctl.abort(),10000):null;
    const r=await fetch(ep,{method:'POST',headers:{Authorization:'Bearer '+idToken},...(ctl?{signal:ctl.signal}:{})});
    if(tm)clearTimeout(tm);
    const j=await r.json().catch(()=>({}));
    if(!r.ok||!j.ticket)throw new Error(j.error||('HTTP '+r.status));
    return j.ticket;
  }catch(e){
    console.warn('[catalogue] auto-login',e.message);
    showToast('Catalogue opened as a guest — automatic shop login failed','warn');
    return null;
  }
}
function reloadCatalogue(){
  if(typeof _catTab!=='undefined'&&_catTab==='shop'){loadShopWeb(true);return;}
  loadCachedData(true).then(()=>{if(typeof _stockLoaded!=='undefined')_stockLoaded=false;loadCatalogue();}).catch(e=>showToast('Could not refresh: '+e.message,'error'));
}
function openCatalogueExternal(){window.open(CATALOGUE_URL,'_blank','noopener');}
async function shareCatalogue(){
  const data={title:'ST Fresh Mart',text:'Order online from ST Fresh Mart:',url:CATALOGUE_URL};
  try{
    const Sh=window.Capacitor&&window.Capacitor.Plugins&&window.Capacitor.Plugins.Share;
    if(Sh&&window.Capacitor.isNativePlatform&&window.Capacitor.isNativePlatform()){await Sh.share({...data,dialogTitle:'Share catalogue'});return;}
    if(navigator.share){await navigator.share(data);return;}
    await navigator.clipboard.writeText(CATALOGUE_URL);showToast('Link copied ✅','success');
  }catch(e){if(e&&e.name!=='AbortError')showToast('Could not share: '+e.message,'error');}
}
