// ═══════════════ PROMOTIONS: LOADING AND THE ADMIN SCREEN ═══════════════
// The rules are in js/promotions.js (shared with the Cloud Functions).
// Promotions live in the root `promotions` collection: every signed-in
// staff member reads them, only admins write them (firestore.rules).
//   PromoUI.load()   the promotions, cached for 5 minutes
//   PromoUI.list()   what was loaded last (sync, for the order cart)
//   openPromotions() the list: admins add, edit, pause and delete; the
//                    others see the offers running today
(function (root) {
  'use strict';
  const TTL = 5 * 60 * 1000;
  let _list = [];
  let _at = 0;
  let _loading = null;

  const esc = (s) => (typeof escH === 'function' ? escH(String(s == null ? '' : s)) : String(s == null ? '' : s));
  const today = () => todayStr();
  const canEdit = () => typeof CU !== 'undefined' && CU && ['admin', 'super_admin'].includes(CU.role);
  const productOf = (pid) => (typeof allProducts !== 'undefined' ? allProducts.find((p) => p.id === pid) : null) || null;
  const pName = (pid) => (productOf(pid) || {}).name || '(product removed)';

  async function load(force) {
    if (!force && _at && Date.now() - _at < TTL) return _list;
    if (_loading) return _loading;
    _loading = (async () => {
      try {
        const SF = window.__SF;
        const snap = await SF.getDocs(rootCol('promotions'));
        _list = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((p) => !p.deleted);
        _at = Date.now();
      } catch (e) {
        console.warn('[promotions]', e.message);
      } finally { _loading = null; }
      return _list;
    })();
    return _loading;
  }
  const list = () => _list;

  // ── The list ──
  const STATE = { live: ['Running', 'bdg-grn'], upcoming: ['Starts later', 'bdg-blu'], ended: ['Ended', 'bdg-gry'], off: ['Paused', 'bdg-ylw'] };
  function rowHtml(p) {
    const st = Promotions.state(p, today());
    const [lbl, cls] = STATE[st] || STATE.off;
    const when = [p.startDate ? 'from ' + p.startDate : '', p.endDate ? 'until ' + p.endDate : ''].filter(Boolean).join(' ') || 'No end date';
    const who = (p.outletIds || []).length ? `${p.outletIds.length} outlet${p.outletIds.length === 1 ? '' : 's'}` : 'All outlets';
    const btns = canEdit() ? `<div style="display:flex;gap:6px;margin-top:8px">
        <button class="btn btn-ghost btn-xs" onclick="openPromoForm('${p.id}')">✏️ Edit</button>
        <button class="btn btn-ghost btn-xs" onclick="togglePromo('${p.id}')">${p.active === false ? '▶️ Resume' : '⏸ Pause'}</button>
        <button class="btn btn-red btn-xs" onclick="deletePromo('${p.id}')">🗑</button></div>` : '';
    return `<div style="padding:12px;background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);margin-bottom:10px${st === 'live' ? '' : ';opacity:.75'}">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
        <div style="font-weight:700;font-size:14px">${p.type === 'discount' ? '🏷️' : '🎁'} ${esc(p.name)}</div>
        <span class="bdg ${cls}" style="font-size:10px;white-space:nowrap">${lbl}</span></div>
      <div style="font-size:12px;color:var(--acc);margin-top:4px">${esc(Promotions.describe(p, productOf))}</div>
      <div style="font-size:11px;color:var(--tx2);margin-top:2px">📦 ${esc(pName(p.buyPid))}</div>
      <div style="font-size:11px;color:var(--tx3);margin-top:2px">📅 ${esc(when)} · 🏪 ${esc(who)}</div>
      ${p.notes ? `<div style="font-size:11px;color:var(--tx3);margin-top:2px">${esc(p.notes)}</div>` : ''}
      ${btns}</div>`;
  }

  function modal(id, title, body, foot) {
    document.getElementById(id)?.remove();
    const el = document.createElement('div');
    el.className = 'moverlay'; el.id = id;
    el.innerHTML = `<div class="modal"><div class="mhdr"><div class="mttl">${title}</div><button class="mcls" onclick="closeM('${id}')">✕</button></div>
      <div class="mbody">${body}</div>${foot ? `<div class="mfoot">${foot}</div>` : ''}</div>`;
    document.body.appendChild(el);
    openM(id);
    return el;
  }

  async function openPromotions() {
    modal('mPromos', '🎁 Promotions & free goods', '<div id="promoList" style="text-align:center;color:var(--tx3);padding:20px">⏳ Loading…</div>',
      canEdit() ? `<button class="btn btn-ghost" onclick="closeM('mPromos')">Close</button><button class="btn btn-primary" onclick="openPromoForm()">+ New promotion</button>` : '');
    if (typeof allProducts !== 'undefined' && !allProducts.length && typeof loadCachedData === 'function') await loadCachedData();
    await load(true);
    drawList();
  }
  function drawList() {
    const box = document.getElementById('promoList');
    if (!box) return;
    const d = today();
    // Staff see only what runs today; admins see everything, running first.
    const order = { live: 0, upcoming: 1, off: 2, ended: 3 };
    const rows = _list.filter((p) => canEdit() || Promotions.state(p, d) === 'live')
      .sort((a, b) => order[Promotions.state(a, d)] - order[Promotions.state(b, d)] || String(a.name).localeCompare(String(b.name)));
    box.style.cssText = '';
    box.innerHTML = rows.length ? `<div style="font-size:11px;color:var(--tx3);margin-bottom:10px">The order cart adds free goods and promotion prices by itself.</div>` + rows.map(rowHtml).join('')
      : `<div style="text-align:center;color:var(--tx3);padding:24px">${canEdit() ? 'No promotions yet. Tap <strong>+ New promotion</strong>.' : 'No offers running today.'}</div>`;
  }

  // ── The form ──
  let _editing = null;
  function openPromoForm(id) {
    if (!canEdit()) return;
    const p = id ? _list.find((x) => x.id === id) : null;
    _editing = p ? p.id : null;
    const v = p || { type: 'free_goods', repeat: true, active: true, startDate: today(), outletIds: [] };
    const prods = (typeof allProducts !== 'undefined' ? allProducts : []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const opts = (sel, blank) => (blank ? `<option value="">${blank}</option>` : '') +
      prods.map((x) => `<option value="${esc(x.id)}"${x.id === sel ? ' selected' : ''}>${esc(x.name)}${x.sku ? ' · ' + esc(x.sku) : ''}</option>`).join('');
    const outlets = (typeof allOutlets !== 'undefined' ? allOutlets : []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const chosen = new Set(v.outletIds || []);
    const body = `
      <div class="fgrp"><label class="flbl">Name</label><input class="finp" id="pfName" maxlength="80" value="${esc(v.name || '')}" placeholder="e.g. Buy 10 ctn get 1 ctn free"></div>
      <div class="fgrp"><label class="flbl">Type</label><select class="finp" id="pfType" onchange="_promoFormType()">
        <option value="free_goods"${v.type === 'free_goods' ? ' selected' : ''}>🎁 Free goods (buy X get Y free)</option>
        <option value="discount"${v.type === 'discount' ? ' selected' : ''}>🏷️ % off from a quantity</option></select></div>
      <div class="fgrp"><label class="flbl">Product to buy</label><select class="finp" id="pfBuy">${opts(v.buyPid, 'Pick a product…')}</select></div>
      <div class="fgrp"><label class="flbl">Buy at least (pcs)</label><input class="finp" id="pfBuyQty" type="number" min="1" step="1" value="${esc(v.buyQty || '')}" placeholder="e.g. 24">
        <div id="pfCtnHint" style="font-size:10px;color:var(--tx3);margin-top:3px"></div></div>
      <div id="pfFree">
        <div class="fgrp"><label class="flbl">Free (pcs)</label><input class="finp" id="pfGetQty" type="number" min="1" step="1" value="${esc(v.getQty || '')}" placeholder="e.g. 2"></div>
        <div class="fgrp"><label class="flbl">Free product</label><select class="finp" id="pfGet">${opts(v.getPid && v.getPid !== v.buyPid ? v.getPid : '', 'The same product')}</select></div>
        <label style="display:flex;gap:8px;align-items:center;font-size:12px;margin-bottom:8px"><input type="checkbox" id="pfRepeat"${v.repeat === false ? '' : ' checked'}> Give it again for every full quantity (buy 48 → 2× free)</label>
        <div class="fgrp"><label class="flbl">Most free pcs on one order (0 = no limit)</label><input class="finp" id="pfMax" type="number" min="0" step="1" value="${esc(v.maxFree || 0)}"></div>
      </div>
      <div id="pfDisc"><div class="fgrp"><label class="flbl">% off</label><input class="finp" id="pfPct" type="number" min="1" max="${Promotions.MAX_PCT}" step="0.5" value="${esc(v.pct || '')}" placeholder="e.g. 5"></div></div>
      <div style="display:flex;gap:8px">
        <div class="fgrp" style="flex:1"><label class="flbl">Starts</label><input class="finp" id="pfStart" type="date" value="${esc(v.startDate || '')}"></div>
        <div class="fgrp" style="flex:1"><label class="flbl">Ends (empty = no end)</label><input class="finp" id="pfEnd" type="date" value="${esc(v.endDate || '')}"></div>
      </div>
      <div class="fgrp"><label class="flbl">Outlets</label>
        <label style="display:flex;gap:8px;align-items:center;font-size:12px;margin-bottom:6px"><input type="checkbox" id="pfAll"${chosen.size ? '' : ' checked'} onchange="document.getElementById('pfOutlets').style.display=this.checked?'none':''"> All outlets</label>
        <div id="pfOutlets" style="${chosen.size ? '' : 'display:none;'}max-height:180px;overflow:auto;border:1px solid var(--bdr);border-radius:var(--r2);padding:6px">
          <input class="finp" placeholder="🔍 Search outlets" oninput="_promoOutletFilter(this.value)" style="margin-bottom:6px">
          ${outlets.map((o) => `<label class="pf-out" data-n="${esc(String(o.name || '').toLowerCase())}" style="display:flex;gap:8px;align-items:center;font-size:12px;padding:3px 0"><input type="checkbox" value="${esc(o.id)}"${chosen.has(o.id) ? ' checked' : ''}> ${esc(o.name)}</label>`).join('')}
        </div></div>
      <div class="fgrp"><label class="flbl">Notes (optional)</label><input class="finp" id="pfNotes" maxlength="200" value="${esc(v.notes || '')}"></div>`;
    modal('mPromoForm', p ? '✏️ Edit promotion' : '🎁 New promotion', body,
      `<button class="btn btn-ghost" onclick="closeM('mPromoForm')">Cancel</button><button class="btn btn-primary" id="pfSave" onclick="savePromo()">Save</button>`);
    document.getElementById('pfBuy').addEventListener('change', ctnHint);
    _promoFormType();
    ctnHint();
  }
  function ctnHint() {
    const p = productOf(document.getElementById('pfBuy')?.value);
    const size = p ? Number(p.ctnSize ?? p.ctn_size) || 0 : 0;
    const el = document.getElementById('pfCtnHint');
    if (el) el.textContent = size > 1 ? `1 ctn = ${size} pcs` : '';
  }
  function _promoFormType() {
    const t = document.getElementById('pfType')?.value;
    document.getElementById('pfFree').style.display = t === 'free_goods' ? '' : 'none';
    document.getElementById('pfDisc').style.display = t === 'discount' ? '' : 'none';
  }
  function _promoOutletFilter(q) {
    q = String(q || '').toLowerCase();
    document.querySelectorAll('#pfOutlets .pf-out').forEach((l) => { l.style.display = !q || l.dataset.n.includes(q) ? 'flex' : 'none'; });
  }

  async function savePromo() {
    if (!canEdit()) return;
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const type = val('pfType');
    const all = document.getElementById('pfAll').checked;
    const data = {
      name: val('pfName'), type, buyPid: val('pfBuy'), buyQty: Math.floor(Number(val('pfBuyQty')) || 0),
      getPid: type === 'free_goods' ? (val('pfGet') || val('pfBuy')) : '',
      getQty: type === 'free_goods' ? Math.floor(Number(val('pfGetQty')) || 0) : 0,
      repeat: type === 'free_goods' ? document.getElementById('pfRepeat').checked : false,
      maxFree: type === 'free_goods' ? Math.max(0, Math.floor(Number(val('pfMax')) || 0)) : 0,
      pct: type === 'discount' ? Number(val('pfPct')) || 0 : 0,
      startDate: val('pfStart'), endDate: val('pfEnd'),
      outletIds: all ? [] : [...document.querySelectorAll('#pfOutlets input[type=checkbox]:checked')].map((c) => c.value),
      notes: val('pfNotes'),
    };
    const problems = Promotions.validate(data);
    if (!all && !data.outletIds.length) problems.push('Pick at least one outlet, or tick All outlets');
    if (problems.length) { showToast(problems[0], 'error'); return; }
    const btn = document.getElementById('pfSave');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
    const SF = window.__SF;
    const stamp = { updatedBy: CU.uid, updatedByName: CU.name || '', updatedAt: new Date().toISOString() };
    try {
      if (_editing) {
        await SF.updateDoc(SF.doc(SF.db, 'promotions', _editing), { ...data, ...stamp });
      } else {
        await SF.addDoc(rootCol('promotions'), { ...data, active: true, ...stamp,
          createdBy: CU.uid, createdByName: CU.name || '', createdAt: stamp.updatedAt });
      }
      closeM('mPromoForm');
      showToast(_editing ? 'Promotion updated ✓' : 'Promotion added ✓ — the order cart uses it now', 'success');
      if (typeof stsbAuditLog === 'function') stsbAuditLog(_editing ? 'promotion_updated' : 'promotion_added', { name: data.name, type });
      await load(true);
      drawList();
    } catch (e) {
      showToast('Could not save: ' + e.message, 'error');
      if (btn) { btn.disabled = false; btn.textContent = 'Save'; }
    }
  }

  async function togglePromo(id) {
    const p = _list.find((x) => x.id === id);
    if (!p || !canEdit()) return;
    const SF = window.__SF;
    try {
      await SF.updateDoc(SF.doc(SF.db, 'promotions', id), { active: p.active === false,
        updatedBy: CU.uid, updatedByName: CU.name || '', updatedAt: new Date().toISOString() });
      showToast(p.active === false ? 'Promotion running again' : 'Promotion paused', 'success');
      await load(true); drawList();
    } catch (e) { showToast('Could not change it: ' + e.message, 'error'); }
  }

  async function deletePromo(id) {
    const p = _list.find((x) => x.id === id);
    if (!p || !canEdit()) return;
    if (!confirm(`Delete the promotion "${p.name}"?\n\nOrders already placed keep their free goods.`)) return;
    const SF = window.__SF;
    try {
      await SF.deleteDoc(SF.doc(SF.db, 'promotions', id));
      if (typeof stsbAuditLog === 'function') stsbAuditLog('promotion_deleted', { name: p.name });
      showToast('Promotion deleted', 'success');
      await load(true); drawList();
    } catch (e) { showToast('Could not delete: ' + e.message, 'error'); }
  }

  root.PromoUI = { load, list };
  Object.assign(root, { openPromotions, openPromoForm, savePromo, togglePromo, deletePromo, _promoFormType, _promoOutletFilter });
})(typeof window !== 'undefined' ? window : globalThis);
