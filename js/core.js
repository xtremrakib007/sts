'use strict';
// ═══════════════ GLOBALS ═══════════════
let CU = null; // current user

// ★ DEVICE GATE — persisted in sessionStorage so it survives the
// onAuthStateChanged(null) → showLoginPage() cycle that happens after signOut.
// Key: 'stfm_device_gate' → 'pending' | 'rejected' | null
function _getDeviceGate()      { return sessionStorage.getItem('stfm_device_gate'); }
function _setDeviceGate(state) { sessionStorage.setItem('stfm_device_gate', state); }
function _clearDeviceGate()    { sessionStorage.removeItem('stfm_device_gate'); }
// Public addresses (custom domains on the stfm-sales Firebase site).
// Links customers and staff open — outlet QR, customer portal, e-Invoice,
// "Open the ERP" — use these. App updates (OTA_BASE, js/boot.js) stay on
// stfm-sales.web.app, which always works, so phones are never cut off.
const PUBLIC_APP_URL = 'https://sales.stfreshmart.my';
const PUBLIC_ERP_URL = 'https://erp.stfreshmart.my';
const COLORS=['#22c55e','#3b82f6','#22c55e','#a855f7','#f59e0b','#ef4444','#06b6d4','#ec4899'];
const MONTHLY_TARGET = 500000;

// Owner zone filter: null = all zones (root mirror), zoneId string = specific zone
let _ownerZoneFilter = null;

let ordItems = [];
let ordRequests = []; // out-of-stock products asked for with an order (not charged)
let selfieMode = null;
let selfieData = null;
let selfieTimestamp = null;
let camStream = null;
let allOutlets = [];
let allUsers = [];
let allProducts = [];
let allRoutes = [];
let allZones  = [];

// Shared GPS Globals
let _userLat  = null;
let _userLng  = null;
let _gpsGranted = false;

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ═══════════════ ZONE HELPERS ═══════════════
function zoneName(id) { return (allZones.find(z=>z.id===id)||{name:'—'}).name; }
function getActiveZoneId() { return (CU&&!isOwner())?CU.zoneId:null; }
// Root-level col refs (bypass zone routing) — used by migration and zone-admin ops
function rootCol(c)         { return window.__SF.collection(db(), c); }
function rootDocRef(c,id)   { return window.__SF.doc(db(), c, id); }
function zoneColRef(zid,c)  { return window.__SF.collection(db(), `zones/${zid}/${c}`); }
function zoneDocRef(zid,c,id){ return window.__SF.doc(db(), `zones/${zid}/${c}`, id); }
// ── User query helper ──────────────────────────────────────────────────────
// Always use this instead of getDocs(rootCol('users')) for non-owner reads.
// Unfiltered getDocs on users is rejected by Firestore rules for field users
// because the rule has a per-doc resource.data.zoneId check.
// Owner gets full unfiltered access; everyone else is zone-scoped.
function _usersRef() {
  const ref = rootCol('users');
  if (isOwner()) return ref;
  if (CU && CU.zoneId) return window.__SF.query(ref, window.__SF.where('zoneId','==',CU.zoneId));
  return ref;
}
async function _fetchUsers() {
  return window.__SF.getDocs(_usersRef());
}
// Which zone's staff to show: the zone admin's own zone, or the zone the
// owner picked in Zone View (null = owner on All Zones = everyone).
function _userScopeZone() {
  if (!CU) return null;
  if (isOwner()) return _ownerZoneFilter || null;
  return CU.zoneId || '__none__';
}
// Keep only the users of the active zone. keepOwner keeps the owner's own
// record (for name lookups), never shown in a zone's user list.
function _scopeUsers(list, keepOwner) {
  const zid = _userScopeZone();
  if (!zid) return list;
  return list.filter(u => u.uid === CU.uid || u.zoneId === zid || (keepOwner && u.isOwner));
}

let csvParsedRows = [];

// ═══════════════ HELPERS ═══════════════
const db  = () => window.__SF.db;

// ── Zone-prefixed path helpers ──
// Superadmin (isOwner) sees root collections — full cross-zone access
// Every other user is routed to zones/ZONE_ID/collection based on CU.zoneId
// Shared collections (zones, users) are always at root
const SHARED_COLS = new Set(['zones','users']);
// ── Zone product override helpers ─────────────────────────────────────────────
// Zone admins store per-zone price/cost/stockStatus in productOverrides sub-col.
// allProducts carries merged data: zone copy fields + productOverrides on top.

async function _loadZoneProductOverrides(zoneIdOverride) {
  // Determine which zone's overrides to load:
  // - Owner viewing a specific zone → use that zone
  // - Zone admin/sub-admin → use their own zone
  // - Owner viewing All Zones or no zone → no overrides (global prices)
  const zid = zoneIdOverride || (isOwner() ? _ownerZoneFilter : CU?.zoneId) || null;
  if (!zid) return {};
  try {
    const snap = await window.__SF.getDocs(
      window.__SF.collection(db(), `zones/${zid}/productOverrides`)
    );
    const map = {};
    snap.docs.forEach(d => { map[d.id] = d.data(); });
    return map;
  } catch(e) { console.warn('[productOverrides]', e.message); return {}; }
}

function _applyProductOverrides(prDocs, overrideMap) {
  return prDocs.map(d => {
    const base = { id: d.id, ...d.data() };
    const ov   = overrideMap[d.id];
    if (!ov) return base;
    return {
      ...base,
      price:       ov.price       ?? base.price,
      cost:        ov.cost        ?? base.cost,
      stockStatus: ov.stockStatus ?? base.stockStatus,
      _zoneOverride: true,
    };
  }).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
}

// Which outlets each role sees in the Sales App (every page uses
// allOutlets): admins all; a sales rep only their own (assigned to them,
// or created by them when no one is assigned); a delivery man only the
// outlets on orders assigned to him. Storemen don't use the Sales App.
function _scopeOutlets(list, orders) {
  if (!CU || seesZone()) return list;
  const me = CU.uid;
  if (CU.role === 'sales_rep') {
    return list.filter(o => o.assignedRepId ? o.assignedRepId === me : (o.createdBy === me || o.repId === me || o.assignedTo === me));
  }
  if (CU.role === 'delivery_man') {
    const ids = new Set((orders || []).filter(o => o.deliveryManId === me).map(o => o.outletId));
    return list.filter(o => ids.has(o.id));
  }
  return [];
}

// Delivery man's working outlets: stops still to deliver, plus stops he
// finished since the office last closed his day (ERP → Delivery Report →
// Close day; users/{uid}.deliveryClosedAt). Before any close, today's.
// Everything else drops off his outlet list until a new assignment;
// outlets that still owe money stay in his dues list.
function _dmActiveOutletIds(orders) {
  const closed = CU && CU.deliveryClosedAt || '';
  const today = (d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`)(new Date());
  const localDay = iso => { const d = new Date(iso); return isNaN(d) ? '' : `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
  const ids = new Set();
  for (const o of orders) {
    if (o.deliveryManId !== CU.uid) continue;
    if (!['Delivered', 'Failed', 'Cancelled'].includes(o.status)) { ids.add(o.outletId); continue; } // still to deliver
    const done = (o.status === 'Delivered' || o.status === 'Failed') && (o.deliveredAt || o.failedAt || '');
    if (done && (closed ? done > closed : localDay(done) === today)) ids.add(o.outletId);
  }
  return ids;
}

// Write path — owner always writes to root; zone users write to their zone
function _zonePath(c) {
  if(SHARED_COLS.has(c)) return c;
  if(!CU || !CU.zoneId || isOwner()) return c;  // owner/no-zone → root
  return `zones/${CU.zoneId}/${c}`;
}
// Read path — owner can filter to a specific zone for viewing; others same as write path
function _zoneReadPath(c) {
  if(SHARED_COLS.has(c)) return c;
  if(isOwner() && _ownerZoneFilter) return `zones/${_ownerZoneFilter}/${c}`;
  return _zonePath(c);
}
const col    = (c)    => window.__SF.collection(db(), _zonePath(c));
const docRef = (c,id) => window.__SF.doc(db(), _zonePath(c), id);
// Read-only collection reference respecting the owner zone filter
const colR   = (c)    => window.__SF.collection(db(), _zoneReadPath(c));

// ── Mirror-write helpers ──────────────────────────────────────────
// When a zone user writes data, we ALSO write a copy to the root path
// so the owner dashboard always sees live data from every zone.
// Only applies when the user is in a zone (not owner, not no-zone).
// Collections that are already shared at root (zones, users) are skipped.
const MIRROR_COLS = new Set(['orders','outlets','collections','attendance','visits','products','routes','broadcasts','targets','deleteRequests']);

// The owner normally writes to root. With a zone picked in the Zone View
// bar, the owner works on that zone's copy (what the page shows), so new
// and edited docs go to the zone and are mirrored to root like a zone
// user's. Products stay in the global (root) catalogue.
function _ownerWriteZone(colName) {
  return isOwner() && _ownerZoneFilter && MIRROR_COLS.has(colName) && colName !== 'products' ? _ownerZoneFilter : null;
}
const _zoneName = (zid) => (allZones.find(z=>z.id===zid)||{}).name||zid;

// ── Owner, all zones: root copies plus records that exist only in a zone ──
// Zone users' records are mirrored to root, but some (created before the
// mirror existed, imported or copied into a zone) live only in their zone.
// With no zone picked, the owner's reads add those, so every zone shows.
// Root and zone copies share the doc id; the root copy wins.
const _ownerZoneOf = new Map(); // 'col/id' → zone, for zone-only records
function _ownerAllZones(colName) {
  return !!(isOwner() && !_ownerZoneFilter && MIRROR_COLS.has(colName) && colName !== 'products');
}
async function _knownZoneIds() {
  if (allZones.length) return allZones.map(z => z.id);
  const s = await window.__SF.getDocs(rootCol('zones'));
  return s.docs.map(d => d.id);
}
function _zoneOnlyDoc(d, zid) {
  const data = d.data();
  return { id: d.id, ref: d.ref, exists: () => true, data: () => ({ ...data, _zoneId: data._zoneId || zid, zoneId: data.zoneId || zid }) };
}
async function _withZoneOnlyDocs(colName, rootDocs, getter, constraints = []) {
  if (!_ownerAllZones(colName)) return rootDocs;
  let zids = [];
  try { zids = await _knownZoneIds(); } catch (e) { return rootDocs; }
  const seen = new Set(rootDocs.map(d => d.id));
  const out = [...rootDocs];
  const snaps = await Promise.all(zids.map(z => {
    const ref = constraints.length ? window.__SF.query(zoneColRef(z, colName), ...constraints) : zoneColRef(z, colName);
    return getter(ref).catch(() => ({ docs: [] }));
  }));
  snaps.forEach((snap, i) => snap.docs.forEach(d => {
    if (seen.has(d.id)) return;
    seen.add(d.id);
    _ownerZoneOf.set(colName + '/' + d.id, zids[i]);
    out.push(_zoneOnlyDoc(d, zids[i]));
  }));
  return out;
}

// ── Working offline ──────────────────────────────────────────────────────────
// Firestore keeps a copy of the data on the phone (persistentLocalCache), so
// a write made with no signal is stored there at once and sent by itself
// when the connection is back — even if the app is closed in between. A
// write only "finishes" when the server confirms it, so instead of waiting
// for that (forever, offline) we wait a few seconds and then carry on: the
// order, visit or collection is already safe on the phone. If the server
// later refuses a queued write, the person is told.
const _SERVER_WAIT_MS = 4000;
let _queuedWrites = 0;
const _isOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
async function _settleWrite(promise, what) {
  let queued = false;
  const watched = promise.then(
    () => { if (queued) { _queuedWrites = Math.max(0, _queuedWrites - 1); _renderNetBanner(true); } },
    e => {
      if (!queued) throw e;
      _queuedWrites = Math.max(0, _queuedWrites - 1); _renderNetBanner();
      showToast(`⚠️ ${what} saved offline was refused by the server: ${e.message}`, 'error');
      console.warn('[offline] queued write refused:', what, e);
    });
  const timer = new Promise(res => setTimeout(() => res('queued'), _isOffline() ? 0 : _SERVER_WAIT_MS));
  const r = await Promise.race([watched.then(() => 'done'), timer]);
  if (r === 'queued') { queued = true; _queuedWrites++; _renderNetBanner(); }
  return r;
}
const _what = col => ({ orders: 'An order', collections: 'A collection', visits: 'A visit', attendance: 'An attendance record', outlets: 'An outlet' }[col] || 'A change');

// Offline banner: "saved on this phone, sent when back online", how many
// changes are waiting, and a short "all sent" once they have gone.
let _netSentTimer = null;
function _renderNetBanner(justSent) {
  if (typeof document === 'undefined' || !document.body) return;
  let el = document.getElementById('netBanner');
  if (!el) {
    el = document.createElement('div'); el.id = 'netBanner';
    el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);top:calc(env(safe-area-inset-top,0px) + 6px);z-index:9998;max-width:92vw;padding:6px 12px;border-radius:999px;font-size:12px;font-weight:600;box-shadow:0 4px 14px rgba(0,0,0,.3);display:none';
    document.body.appendChild(el);
  }
  const off = _isOffline();
  if (off || _queuedWrites > 0) {
    clearTimeout(_netSentTimer);
    el.style.display = ''; el.style.background = off ? '#7c2d12' : '#1e3a8a'; el.style.color = '#fff';
    el.textContent = off
      ? `📴 Offline — work is saved on this phone${_queuedWrites ? ` (${_queuedWrites} waiting)` : ''} and sent when you're back online`
      : `⏳ Sending ${_queuedWrites} saved change${_queuedWrites === 1 ? '' : 's'}…`;
  } else if (justSent) {
    el.style.display = ''; el.style.background = '#14532d'; el.style.color = '#fff';
    el.textContent = '✅ All saved work has been sent';
    clearTimeout(_netSentTimer); _netSentTimer = setTimeout(() => { el.style.display = 'none'; }, 3500);
  } else el.style.display = 'none';
}
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => _renderNetBanner());
  window.addEventListener('offline', () => _renderNetBanner());
  window.addEventListener('load', () => _renderNetBanner());
}

// addDoc with mirror: returns the zone doc ref (primary). The zone copy and
// the root mirror are both started before waiting, so offline both are queued.
async function sfAdd(colName, data) {
  const SF = window.__SF;
  const oz = _ownerWriteZone(colName);
  if(oz){
    const zData = {...data, zoneId: data.zoneId || oz};
    const ref = SF.doc(SF.collection(db(), `zones/${oz}/${colName}`));
    const main = SF.setDoc(ref, zData);
    SF.setDoc(rootDocRef(colName, ref.id), {...zData, _zoneId: oz, _zoneName: _zoneName(oz)})
      .catch(e => console.warn('[mirror] owner addDoc root failed:', e.message));
    await _settleWrite(main, _what(colName));
    invalidateCache();
    return ref;
  }
  const ref = SF.doc(col(colName));
  const main = SF.setDoc(ref, data);
  if(CU && CU.zoneId && !isOwner() && MIRROR_COLS.has(colName)){
    SF.setDoc(rootDocRef(colName, ref.id), {...data, _zoneId: CU.zoneId, _zoneName: _zoneName(CU.zoneId)})
      .catch(e => console.warn('[mirror] addDoc root failed:', e.message));
  }
  await _settleWrite(main, _what(colName));
  invalidateCache();
  return ref;
}

// Owner edits and deletes reach both copies: root, and the zone the doc
// belongs to (the picked zone, or the zone recorded on the root copy).
async function _ownerDocZone(colName, docId) {
  const oz = _ownerWriteZone(colName);
  if(oz) return oz;
  if(!isOwner() || !MIRROR_COLS.has(colName) || colName === 'products') return null;
  try {
    const s = await window.__SF.getDoc(rootDocRef(colName, docId));
    if (s.exists()) return s.data()._zoneId || s.data().zoneId || _ownerZoneOf.get(colName + '/' + docId) || null;
  } catch(e){}
  // A record that exists only in its zone (see _withZoneOnlyDocs).
  return _ownerZoneOf.get(colName + '/' + docId) || null;
}

// updateDoc with mirror
async function sfUpdate(colName, docId, data) {
  if(isOwner()){
    const zid = await _ownerDocZone(colName, docId);
    if(zid){
      const zRef = window.__SF.doc(db(), `zones/${zid}/${colName}`, docId);
      let done = false;
      try { await window.__SF.updateDoc(zRef, data); done = true; } catch(e){ if(e.code !== 'not-found') throw e; }
      try { await window.__SF.updateDoc(rootDocRef(colName, docId), data); done = true; }
      catch(e){ if(!done) throw e; }
      invalidateCache();
      return;
    }
  }
  const main = window.__SF.updateDoc(docRef(colName, docId), data);
  if(CU && CU.zoneId && !isOwner() && MIRROR_COLS.has(colName)){
    // Started now (queued offline); not waited for.
    window.__SF.updateDoc(rootDocRef(colName, docId), data).catch(() =>
      window.__SF.setDoc(rootDocRef(colName, docId), {...data, _zoneId: CU.zoneId}, {merge: true})
        .catch(e2 => console.warn('[mirror] updateDoc root failed:', e2.message)));
  }
  await _settleWrite(main, _what(colName));
  invalidateCache();
}

// deleteDoc with mirror
async function sfDelete(colName, docId) {
  const ozid = isOwner() ? await _ownerDocZone(colName, docId) : null;
  if(ozid){
    await window.__SF.deleteDoc(window.__SF.doc(db(), `zones/${ozid}/${colName}`, docId));
  }
  await window.__SF.deleteDoc(docRef(colName, docId));
  if(CU && CU.zoneId && !isOwner() && MIRROR_COLS.has(colName)){
    try {
      await window.__SF.deleteDoc(rootDocRef(colName, docId));
    } catch(e){ console.warn('[mirror] deleteDoc root failed:', e.message); }
  }
  invalidateCache();
}

// Whole-collection reads are shared for a short time, so moving between
// pages does not download the same collections again. Any write through
// sfAdd/sfUpdate/sfDelete, and live order changes, clear it.
const _sfMemo = new Map();
const _SF_MEMO_MS = 30000;
function _sfMemoSet(colName, docs) { _sfMemo.set(_zoneReadPath(colName), { t: Date.now(), docs }); }

async function sfGet(colName, constraints=[]) {
  try {
    const {getDocs, query} = window.__SF;
    const key = constraints.length ? null : _zoneReadPath(colName);
    const hit = key && _sfMemo.get(key);
    if (hit && Date.now() - hit.t < _SF_MEMO_MS) return hit.docs;
    const ref = colR(colName); // colR respects _ownerZoneFilter for reads
    const q = constraints.length ? query(ref, ...constraints) : ref;
    // Offline: read the phone's copy now instead of waiting for the network.
    const snap = _isOffline() && window.__SF.getDocsFromCache
      ? await window.__SF.getDocsFromCache(q).catch(() => getDocs(q))
      : await getDocs(q);
    const docs = await _withZoneOnlyDocs(colName, snap.docs, getDocs, constraints);
    if (key) _sfMemo.set(key, { t: Date.now(), docs });
    return docs;
  } catch(e) {
    console.warn('sfGet', colName, e.message);
    return [];
  }
}
async function sfGetOne(colName, docId) {
  try {
    const snap = await window.__SF.getDoc(docRef(colName, docId));
    return snap.exists() ? {id:snap.id,...snap.data()} : null;
  } catch(e) { return null; }
}
function escH(s) { return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
function fmt(n) { return 'RM '+Number(n||0).toLocaleString('en-MY',{minimumFractionDigits:2,maximumFractionDigits:2}); }
function fmtD(d) { if(!d) return '—'; const dt=d.toDate?d.toDate():new Date(d); return dt.toLocaleDateString('en-GB',{day:'2-digit',month:'short',year:'numeric'}); }
function fmtT(d) { if(!d) return '--:--'; const dt=d.toDate?d.toDate():new Date(d); return dt.toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hour12:false}); }
// Calendar dates are Malaysian (Asia/Kuala_Lumpur, UTC+8) wherever the
// phone is set: toISOString() gives the UTC date, which before 8 am is
// still yesterday. dayStr(date) → 'YYYY-MM-DD'; todayStr() is today's.
const _MY_DATE_FMT = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' });
function dayStr(d) {
  const dt = d == null ? new Date() : d instanceof Date ? d : new Date(d);
  if (isNaN(dt)) return '';
  const p = {}; _MY_DATE_FMT.formatToParts(dt).forEach(x => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day}`;
}
function todayStr() { return dayStr(); }
function uid6() { return Date.now().toString(36).toUpperCase()+Math.random().toString(36).slice(2,5).toUpperCase(); }
function isAdmin() { return CU && (CU.role==='admin'||CU.role==='sub_admin'); }
function isStrictAdmin() { return CU && CU.role==='admin'; }
function isDeliveryMan() { return CU && CU.role==='delivery_man'; }
// Distribution In-charge and Cashier see their whole zone's outlets, orders
// and collections (read), without admin powers.
function seesZone() { return isAdmin() || (CU && ['dic','cashier'].includes(CU.role)); }
function isDriver() { return CU && CU.role==='driver'; }
function isOwner() { return CU && CU.role==='admin' && CU.isOwner===true; }


