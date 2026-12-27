// ═══════════════ GETTING STARTED CARD + SHOP IMPORT (Sales App) ═══════════════
// The owner's dashboard shows the setup list (js/setup-guide.js) until every
// step is done; "Hide" folds it into one line. Outlets → 📂 Import adds shops
// from a CSV (js/outlet-import.js), with what they owe today.
let _setupState = null;      // config/setup
let _setupStock = null;      // ERP stock items (null: the Sales App cannot tell)
let _setupLoaded = 0;

async function _setupLoad() {
  if (_setupState && Date.now() - _setupLoaded < 60000) return;
  const SF = window.__SF;
  try {
    const d = await SF.getDoc(SF.doc(SF.db, 'config', 'setup'));
    _setupState = d.exists() ? d.data() : {};
  } catch (e) { _setupState = _setupState || {}; }
  try {
    const s = await SF.getDocs(SF.query(SF.collection(SF.db, 'stsb_inventory'), SF.limit(1)));
    _setupStock = s.size;
  } catch (e) { _setupStock = null; }
  _setupLoaded = Date.now();
}

function _setupFacts(ordDocs) {
  const orders = (ordDocs || []).map((d) => (typeof d.data === 'function' ? d.data() : d));
  const company = (typeof _invoiceCompanyCache !== 'undefined' && _invoiceCompanyCache) || {};
  return {
    company,
    zones: (typeof allZones !== 'undefined' ? allZones : []).length,
    products: (allProducts || []).length,
    routes: (allRoutes || []).length,
    staff: (allUsers || []).filter((u) => !u.isOwner && u.uid !== CU.uid && u.status !== 'inactive').length,
    outlets: (allOutlets || []).length,
    openingBalances: (allOutlets || []).filter((o) => Number(o.openingBalance) > 0).length,
    stockItems: _setupStock || 0,
    orders: orders.filter((o) => o.status !== 'Cancelled').length,
    delivered: orders.filter((o) => o.status === 'Delivered').length,
  };
}

// How far along, kept in config/setup (progress) for the RsSmart owner console
// (saas/status.js reads it): saved only when it changes.
function _setupSaveProgress(p) {
  const cur = (_setupState && _setupState.progress) || {};
  if (cur.done === p.done && cur.total === p.total) return;
  const progress = { done: p.done, total: p.total, pct: p.pct, at: new Date().toISOString() };
  _setupState = { ...(_setupState || {}), progress };
  window.__SF.setDoc(window.__SF.doc(window.__SF.db, 'config', 'setup'), { progress }, { merge: true }).catch(() => {});
}

function _setupModules() {
  return window.__PLAN && Array.isArray(window.__PLAN.modules) ? window.__PLAN.modules : undefined;
}

async function renderSetupGuide(ordDocs) {
  const box = document.getElementById('dashSetup');
  if (!box) return;
  if (typeof isOwner !== 'function' || !isOwner() || typeof SetupGuide === 'undefined') { box.innerHTML = ''; return; }
  await _setupLoad();
  if (typeof _invoiceCompany === 'function') await _invoiceCompany().catch(() => {});
  const list = SetupGuide.steps(_setupFacts(ordDocs), _setupState, { modules: _setupModules() });
  const p = SetupGuide.progress(list);
  _setupSaveProgress(p);
  if (!p.next) { box.innerHTML = ''; _setupFinished(); return; }
  if (!SetupGuide.visible(list, _setupState, { isOwner: true })) {
    box.innerHTML = `<button class="btn btn-ghost btn-sm" style="margin-bottom:12px" onclick="_setupTap('show')">🚀 Getting started · ${p.done} of ${p.total} done</button>`;
    return;
  }
  const row = (s) => {
    const open = s.key === p.next;
    const state = s.done ? '<span class="sg-tick" aria-label="Done">✓</span>'
      : s.skipped ? `<button class="sg-link" onclick="_setupTap('unskip','${s.key}')">Skipped · undo</button>`
      : `<button class="btn ${open ? 'btn-primary' : 'btn-ghost'} btn-xs" onclick="_setupGo('${s.key}')">${escH(s.action)}</button>`;
    const extra = !s.done && !s.skipped
      ? (s.optional ? `<button class="sg-link" onclick="_setupTap('skip','${s.key}')">Skip</button>` : '') +
        (s.manual || (s.optional && s.key === 'stock') ? `<button class="sg-link" onclick="_setupTap('done','${s.key}')">Mark done</button>` : '')
      : (s.manual && s.done && !s.auto ? `<button class="sg-link" onclick="_setupTap('undone','${s.key}')">Undo</button>` : '');
    return `<div class="sg-row${s.done ? ' sg-done' : ''}${open ? ' sg-open' : ''}">
      <div class="sg-ico">${s.icon}</div>
      <div class="sg-body"><div class="sg-title">${escH(s.title)}${s.optional ? ' <span class="sg-opt">optional</span>' : ''}</div>
        ${open || !s.done ? `<div class="sg-hint">${escH(s.hint)}</div>` : ''}
        ${extra ? `<div class="sg-extra">${extra}</div>` : ''}</div>
      <div class="sg-act">${state}</div></div>`;
  };
  box.innerHTML = `<div class="sg-card">
    <div class="sg-head"><div><div class="sg-h">🚀 Getting started</div>
      <div class="sg-sub">${p.done} of ${p.total} done — set up the app with your own products, staff and shops.</div></div>
      <button class="sg-link" onclick="_setupTap('hide')" title="Fold this list into one line">Hide</button></div>
    <div class="sg-bar"><div style="width:${p.pct}%"></div></div>
    ${list.map(row).join('')}
  </div>`;
}

async function _setupTap(what, key) {
  const next = SetupGuide.apply(_setupState || {}, what, key, new Date().toISOString());
  _setupState = next;
  renderSetupGuide(typeof _dashOrdDocs !== 'undefined' ? _dashOrdDocs : []);
  try { await window.__SF.setDoc(window.__SF.doc(window.__SF.db, 'config', 'setup'), next, { merge: true }); }
  catch (e) { showToast('Could not save: ' + e.message, 'error'); }
}

async function _setupFinished() {
  if (!_setupState || _setupState.finishedAt) return;
  _setupState = { ..._setupState, finishedAt: new Date().toISOString() };
  showToast('🎉 Setup complete — your team is ready to go', 'success');
  try { await window.__SF.setDoc(window.__SF.doc(window.__SF.db, 'config', 'setup'), { finishedAt: _setupState.finishedAt }, { merge: true }); } catch (e) { /* shown again next time: harmless */ }
}

function _setupErp(page) {
  const url = '/portal/?go=' + encodeURIComponent(page);
  const w = window.open(url, '_blank', 'noopener');
  if (!w) location.href = url;
}

function _setupGo(key) {
  switch (key) {
    case 'company': return _setupErp('settings');
    case 'zone': return goPage('zones');
    case 'products': return goPage('products');
    case 'routes': return goPage('routes');
    case 'staff': return goPage('users');
    case 'outlets': case 'opening': return openOutletImport();
    case 'stock': return _setupErp('inventory');
    case 'order': case 'invoice': return goPage('orders');
    case 'phones': {
      const co = (typeof _invoiceCompanyCache !== 'undefined' && _invoiceCompanyCache && _invoiceCompanyCache.name) || '';
      const text = SetupGuide.inviteText(co, location.origin + '/');
      if (navigator.share) return navigator.share({ text }).then(() => _setupTap('done', 'phones')).catch(() => {});
      window.open('https://wa.me/?text=' + encodeURIComponent(text), '_blank', 'noopener');
      return _setupTap('done', 'phones');
    }
  }
}

// ── Shop import (Outlets → 📂 Import) ──
let _oimp = null;
function openOutletImport() {
  if (!isAdmin()) { showToast('Only admins can import shops', 'error'); return; }
  if (isOwner() && !CU.zoneId && typeof allZones !== 'undefined' && !allZones.length) { showToast('Add a zone first (Zones), then import shops into it', 'warn'); goPage('zones'); return; }
  if (!(allRoutes || []).length) { showToast('Create your routes first: each shop in the sheet names its route', 'warn'); goPage('routes'); return; }
  document.getElementById('outletImportPop')?.remove();
  _oimp = null;
  const el = document.createElement('div');
  el.id = 'outletImportPop';
  el.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:14px';
  el.innerHTML = `<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);width:100%;max-width:620px;max-height:92vh;display:flex;flex-direction:column;box-shadow:var(--sh)">
    <div style="padding:14px 16px;border-bottom:1px solid var(--bdr);display:flex;gap:10px;align-items:center"><div style="font-family:Syne,sans-serif;font-weight:800;flex:1">📂 Import shops</div>
      <button class="btn btn-ghost btn-xs" onclick="document.getElementById('outletImportPop').remove()" aria-label="Close">✕</button></div>
    <div style="padding:14px 16px;overflow:auto;flex:1">
      <div style="font-size:12px;color:var(--tx2);line-height:1.6;margin-bottom:10px">Columns: <strong>Name</strong>, <strong>Route</strong>, <strong>Phone</strong>, Category, Area, Contact, Address, Payment (Cash or Credit), Credit limit, Credit term (7, 14, 30, 45, 60 or bill to bill), <strong>Opening balance</strong> (what the shop owes today), Latitude, Longitude, Rep email.
        The route must already exist: ${(allRoutes || []).map((r) => escH(r.name)).slice(0, 8).join(', ')}${allRoutes.length > 8 ? '…' : ''}.
        In Excel or Google Sheets use <em>Save as / Download → CSV</em>.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <button class="btn btn-ghost btn-sm" onclick="_stsbTriggerDownload(new Blob(['\\uFEFF'+OutletImport.templateCsv()],{type:'text/csv;charset=utf-8;'}),'shops-import-template.csv')">⬇️ Template</button>
        <label class="btn btn-primary btn-sm" style="cursor:pointer">📄 Choose CSV file<input type="file" accept=".csv,text/csv" style="display:none" onchange="_oimpRead(this.files[0])"></label>
      </div>
      <div id="oimpPlan"></div>
    </div>
    <div style="padding:12px 16px;border-top:1px solid var(--bdr);display:flex;justify-content:flex-end;gap:8px">
      <button class="btn btn-primary" id="oimpGo" disabled onclick="_oimpRun()">Add shops</button></div>
  </div>`;
  el.addEventListener('click', (e) => { if (e.target === el) el.remove(); });
  document.body.appendChild(el);
}

function _oimpRead(file) {
  if (!file) return;
  if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') { showToast('Save the sheet as CSV first (Excel: Save As → CSV)', 'error'); return; }
  const r = new FileReader();
  r.onload = (e) => {
    const res = OutletImport.plan(OutletImport.parseCsv(e.target.result), { routes: allRoutes, outlets: allOutlets, users: allUsers });
    _oimp = res;
    const owed = res.outlets.reduce((s, o) => s + (o.openingBalance || 0), 0);
    const box = document.getElementById('oimpPlan');
    box.innerHTML = `<div style="font-size:13px;font-weight:700;margin:6px 0">${res.outlets.length} shop(s) to add${owed ? ` · owing ${fmt(owed)} in total` : ''}${res.skipped.length ? ` · ${res.skipped.length} already there` : ''}</div>
      ${res.outlets.slice(0, 200).map((o) => `<div style="font-size:12px;padding:5px 0;border-bottom:1px solid var(--bdr)">🏪 <strong>${escH(o.name)}</strong> · ${escH(o.route)} · ${escH(o.phone)}${o.paymentType === 'credit' ? ` · credit ${o.creditTerm === 'bill_to_bill' ? 'bill to bill' : o.creditTerm + ' days'}${o.creditLimit ? ' / ' + fmt(o.creditLimit) : ''}` : ''}${o.openingBalance ? ` · <span style="color:var(--amb,#f59e0b)">owes ${fmt(o.openingBalance)}</span>` : ''}${o.lat != null ? ' · 📍' : ''}</div>`).join('')}
      ${res.outlets.length > 200 ? `<div style="font-size:12px;color:var(--tx3);padding:5px 0">… and ${res.outlets.length - 200} more</div>` : ''}
      ${res.errors.length ? `<div style="margin-top:10px;font-size:12px;color:var(--red)">${res.errors.map(escH).join('<br>')}</div>` : ''}
      ${res.skipped.length ? `<div style="margin-top:8px;font-size:12px;color:var(--tx3)">${res.skipped.slice(0, 20).map(escH).join('<br>')}</div>` : ''}`;
    document.getElementById('oimpGo').disabled = !res.outlets.length;
  };
  r.readAsText(file);
}

async function _oimpRun() {
  if (!_oimp || !_oimp.outlets.length) return;
  if (!confirm(`Add ${_oimp.outlets.length} shop(s)?`)) return;
  const btn = document.getElementById('oimpGo');
  btn.disabled = true;
  const now = new Date().toISOString();
  let ok = 0;
  const failed = [];
  for (const [i, o] of _oimp.outlets.entries()) {
    btn.textContent = `⏳ ${i + 1}/${_oimp.outlets.length}…`;
    const data = {
      ...o, color: COLORS[(allOutlets.length + i) % COLORS.length], zoneId: CU.zoneId || null,
      createdBy: CU.uid, createdByName: CU.name || '', createdAt: now, importedAt: now,
      ...(o.creditStatus === 'approved' ? { creditApprovedBy: CU.uid } : {}),
      ...(o.balanceStatus === 'approved' ? { balanceApprovedBy: CU.uid, balanceApprovedAt: now } : {}),
    };
    try { await sfAdd('outlets', data); ok++; } catch (e) { failed.push(`${o.name}: ${e.message}`); }
  }
  document.getElementById('outletImportPop')?.remove();
  showToast(`${ok} shop(s) added${failed.length ? ` · ${failed.length} failed` : ''}`, failed.length ? 'warn' : 'success');
  if (failed.length) alert('Not added:\n' + failed.slice(0, 30).join('\n'));
  await loadCachedData();
  if (typeof loadOutlets === 'function') loadOutlets();
  if (typeof updateBadges === 'function') updateBadges();
  if (document.getElementById('dashSetup')) renderSetupGuide(typeof _dashOrdDocs !== 'undefined' ? _dashOrdDocs : []);
}

// ❓ Help: the help centre at the topic for the page you are on (SetupGuide.helpUrl).
window.openHelp = function () {
  let page = 'dashboard', lang = 'en';
  try { page = sessionStorage.getItem('stfm_lastPage') || page; lang = localStorage.getItem('stfm_lang') || lang; } catch (e) { /* private mode */ }
  window.open(SetupGuide.helpUrl(page, lang), '_blank', 'noopener');
};
