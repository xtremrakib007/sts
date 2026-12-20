// ═══════════════ MUST-SELL ITEMS: THE ADMIN SCREEN ═══════════════
// The rules are in js/must-sell.js. The list is config/mustSell
// { items: [{ pid, name, types, minQty, from, to, note }], updatedAt, updatedBy }:
// every signed-in field user reads it; admins write it (firestore.rules).
//   openMustSell()  the list: admins add, change and remove; others see it
(function (root) {
  'use strict';

  const esc = (s) => (typeof escH === 'function' ? escH(String(s == null ? '' : s)) : String(s == null ? '' : s));
  const canEdit = () => typeof CU !== 'undefined' && CU && ['admin', 'super_admin'].includes(CU.role);
  // The outlet types the outlet form offers (index.html #oCategory).
  const TYPES = { restaurant: '🍽️ Restaurant', mini_market: '🛒 Mini market', canteen: '🥘 Canteen', project_shop: '🏗️ Project shop',
    wholesale: '📦 Wholesale', supermarket: '🏬 Supermarket', hypermarket: '🏪 Hypermarket', fuel_station: '⛽ Fuel station', others: '🔖 Others' };
  let _items = [];
  let _editing = -1;

  function modal(id, title, body, foot) {
    document.getElementById(id)?.remove();
    const el = document.createElement('div');
    el.className = 'moverlay'; el.id = id;
    el.innerHTML = `<div class="modal"><div class="mhdr"><div class="mttl">${title}</div><button class="mcls" onclick="closeM('${id}')">✕</button></div>
      <div class="mbody">${body}</div>${foot ? `<div class="mfoot">${foot}</div>` : ''}</div>`;
    document.body.appendChild(el);
    openM(id);
  }
  const pName = (pid) => ((typeof allProducts !== 'undefined' ? allProducts : []).find((p) => p.id === pid) || {}).name || '';

  async function openMustSell() {
    modal('mMustSell', '⭐ Must-sell items', '<div id="mustList" style="text-align:center;color:var(--tx3);padding:20px">⏳ Loading…</div>',
      canEdit() ? `<button class="btn btn-ghost" onclick="closeM('mMustSell')">Close</button><button class="btn btn-primary" onclick="openMustForm(-1)">+ Add product</button>` : '');
    if (typeof allProducts !== 'undefined' && !allProducts.length && typeof loadCachedData === 'function') await loadCachedData();
    try {
      const d = await window.__SF.getDoc(window.__SF.doc(window.__SF.db, 'config', 'mustSell'));
      _items = MustSell.clean(d.exists() ? d.data() : {}).items;
    } catch (e) { _items = []; showToast('Could not load the list: ' + e.message, 'error'); }
    draw();
  }

  function draw() {
    const box = document.getElementById('mustList');
    if (!box) return;
    const today = todayStr();
    box.style.cssText = '';
    if (!_items.length) {
      box.innerHTML = `<div style="text-align:center;color:var(--tx3);padding:24px;font-size:13px">${canEdit() ? 'No must-sell items yet. Tap <strong>+ Add product</strong>.' : 'No must-sell items.'}</div>`;
      return;
    }
    box.innerHTML = `<div style="font-size:11px;color:var(--tx3);margin-bottom:10px">New Order marks these ⭐, counts them on the order bar and asks the rep why one is missing. The ERP's ⭐ Must-sell report shows how often they are sold.</div>` +
      _items.map((it, i) => {
        const on = MustSell.live(it, today);
        const when = it.from || it.to ? `${it.from || '…'} → ${it.to || '…'}` : 'Always';
        return `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-top:1px solid var(--bdr)">
          <div style="flex:1;min-width:0"><div style="font-weight:700;font-size:13px">${esc(pName(it.pid) || it.name || '(product removed)')} ${on ? '' : '<span class="bdg bdg-gry" style="font-size:10px">Not running today</span>'}</div>
            <div style="font-size:11px;color:var(--tx3)">${it.types.length ? it.types.map((t) => esc(TYPES[t] || t)).join(', ') : 'All outlets'} · min ${it.minQty} pcs · ${esc(when)}${it.note ? ' · ' + esc(it.note) : ''}</div></div>
          ${canEdit() ? `<button class="btn btn-ghost btn-xs" onclick="openMustForm(${i})">✏️</button><button class="btn btn-ghost btn-xs" onclick="mustRemove(${i})" aria-label="Remove">🗑</button>` : ''}</div>`;
      }).join('');
  }

  function openMustForm(i) {
    if (!canEdit()) return;
    if (i < 0 && _items.length >= MustSell.MAX_ITEMS) { showToast(`At most ${MustSell.MAX_ITEMS} must-sell items`, 'warn'); return; }
    _editing = i;
    const v = i >= 0 ? _items[i] : { pid: '', types: [], minQty: 1 };
    const taken = new Set(_items.filter((_, k) => k !== i).map((x) => x.pid));
    const prods = (typeof allProducts !== 'undefined' ? allProducts : []).filter((p) => !taken.has(p.id))
      .slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    modal('mMustForm', i >= 0 ? '✏️ Must-sell item' : '⭐ Add a must-sell item', `
      <div class="fgrp"><label class="flbl">Product</label><select class="finp" id="msPid"><option value="">Choose…</option>${prods.map((p) => `<option value="${esc(p.id)}"${p.id === v.pid ? ' selected' : ''}>${esc(p.name)}${p.sku ? ' · ' + esc(p.sku) : ''}</option>`).join('')}</select></div>
      <div class="fgrp"><label class="flbl">Outlet types <span style="font-weight:400;color:var(--tx3)">(none ticked = all outlets)</span></label>
        <div style="display:flex;flex-wrap:wrap;gap:6px 14px">${Object.entries(TYPES).map(([k, l]) => `<label style="font-size:13px;display:flex;align-items:center;gap:5px"><input type="checkbox" class="msType" value="${k}"${v.types.includes(k) ? ' checked' : ''}> ${esc(l)}</label>`).join('')}</div></div>
      <div class="fgrp"><label class="flbl">Minimum per order (pieces)</label><input type="number" class="finp" id="msMin" min="1" step="1" value="${v.minQty || 1}"></div>
      <div style="display:flex;gap:10px"><div class="fgrp" style="flex:1"><label class="flbl">From <span style="font-weight:400;color:var(--tx3)">(optional)</span></label><input type="date" class="finp" id="msFrom" value="${esc(v.from || '')}"></div>
        <div class="fgrp" style="flex:1"><label class="flbl">To <span style="font-weight:400;color:var(--tx3)">(optional)</span></label><input type="date" class="finp" id="msTo" value="${esc(v.to || '')}"></div></div>
      <div class="fgrp"><label class="flbl">Note for reps <span style="font-weight:400;color:var(--tx3)">(optional)</span></label><input class="finp" id="msNote" maxlength="140" placeholder="e.g. New launch — put it at eye level" value="${esc(v.note || '')}"></div>`,
      `<button class="btn btn-ghost" onclick="closeM('mMustForm')">Cancel</button><button class="btn btn-primary" onclick="mustSave()">Save</button>`);
  }

  async function write(items) {
    const SF = window.__SF;
    await SF.setDoc(SF.doc(SF.db, 'config', 'mustSell'), { items: MustSell.clean({ items }).items, updatedAt: new Date().toISOString(), updatedBy: CU.uid, updatedByName: CU.name || '' });
    if (typeof _mustLoad === 'function') _mustLoad(true);
  }

  async function mustSave() {
    const g = (id) => document.getElementById(id)?.value || '';
    const x = { pid: g('msPid'), minQty: Number(g('msMin')), from: g('msFrom'), to: g('msTo'), note: g('msNote').trim(),
      types: [...document.querySelectorAll('.msType:checked')].map((b) => b.value) };
    const err = MustSell.itemError(x);
    if (err) { showToast(err, 'warn'); return; }
    x.name = pName(x.pid);
    const next = _items.slice();
    if (_editing >= 0) next[_editing] = x; else next.push(x);
    try {
      await write(next);
      _items = MustSell.clean({ items: next }).items;
      closeM('mMustForm'); draw();
      showToast('⭐ Saved', 'success');
    } catch (e) { showToast('Could not save: ' + e.message, 'error'); }
  }

  async function mustRemove(i) {
    if (!canEdit() || !_items[i]) return;
    if (!confirm(`Remove ${pName(_items[i].pid) || _items[i].name || 'this product'} from the must-sell list?`)) return;
    const next = _items.filter((_, k) => k !== i);
    try { await write(next); _items = next; draw(); showToast('Removed', 'success'); }
    catch (e) { showToast('Could not save: ' + e.message, 'error'); }
  }

  Object.assign(root, { openMustSell, openMustForm, mustSave, mustRemove });
})(typeof window !== 'undefined' ? window : globalThis);
