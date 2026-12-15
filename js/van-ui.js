// ═══════════════ VAN STOCK (screens) ═══════════════
// Menu → 🚚 My Van for the rep or driver a van is assigned to: what is on
// the van, loads to confirm, and the evening count (everything then goes
// back to the warehouse). New orders get "Sell from my van": the order is
// delivered on the spot and the stock comes off the van (server:
// functions/index.js _vanSale). Rules in js/van-stock.js.

let _myVan = null;
function _vanSF() { return window.__SF; }
function _vanEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }

// At sign-in: is a van assigned to this person? Shows the menu item.
async function loadMyVan() {
  _myVan = null;
  const nav = document.getElementById('myVanNav');
  try {
    const SF = _vanSF();
    const q = SF.query(SF.collection(SF.db, 'van_stock'), SF.where('assignedTo', '==', CU.uid), SF.limit(1));
    const d = (await SF.getDocs(q)).docs[0];
    if (d) _myVan = { id: d.id, ...d.data() };
  } catch (e) { /* offline or no access: no van */ }
  if (nav) nav.style.display = _myVan ? '' : 'none';
  return _myVan;
}

function _vanItems() { return (_myVan && _myVan.items) || {}; }
function _vanRows(items) {
  return Object.entries(items).map(([id, v]) => ({ id, ...v })).filter((v) => Number(v.qty) !== 0)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

function _vanModal(id) {
  let el = document.getElementById(id);
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = id; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:560px"><div class="mhdr"><div class="mttl" data-v="title"></div>
    <button class="mcls" onclick='closeM("${id}")'>✕</button></div><div class="mbody" data-v="body"></div><div class="mfoot" data-v="foot"></div></div>`;
  document.body.appendChild(el);
  return el;
}

async function openMyVan() {
  const el = _vanModal('mMyVan');
  el.querySelector('[data-v="title"]').textContent = '🚚 My Van';
  el.querySelector('[data-v="body"]').innerHTML = '<div style="text-align:center;padding:30px;color:var(--tx3)">Loading…</div>';
  el.querySelector('[data-v="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mMyVan")'>Close</button>`;
  openM('mMyVan');
  await loadMyVan();
  if (!_myVan) { el.querySelector('[data-v="body"]').innerHTML = '<div style="padding:24px;color:var(--tx3);text-align:center">No van is assigned to you.</div>'; return; }
  const SF = _vanSF();
  let loads = [], counts = [];
  try {
    loads = (await SF.getDocs(SF.query(SF.collection(SF.db, 'van_loads'), SF.where('assignedTo', '==', CU.uid), SF.limit(50)))).docs.map(d => ({ id: d.id, ...d.data() }));
    counts = (await SF.getDocs(SF.query(SF.collection(SF.db, 'van_counts'), SF.where('countedBy', '==', CU.uid), SF.limit(50)))).docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) { /* show what we have */ }
  const open = loads.filter(l => !l.receivedAt).sort((a, b) => String(b.postedAt).localeCompare(String(a.postedAt)));
  counts.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const lastCount = counts[0];
  const countOpen = lastCount && ['submitted', 'pending_receipt', 'received'].includes(lastCount.status);
  const rows = _vanRows(_vanItems());
  el.querySelector('[data-v="title"]').textContent = '🚚 ' + (_myVan.name || 'My Van') + (_myVan.vehicleNo ? ' · ' + _myVan.vehicleNo : '');
  el.querySelector('[data-v="body"]').innerHTML = `
    ${open.map(l => `<div style="border:1px solid var(--acc);border-radius:10px;padding:10px;margin-bottom:10px">
      <div style="font-weight:700;font-size:13px">📦 New load · ${_vanEsc(String(l.postedAt || '').slice(0, 16).replace('T', ' '))}</div>
      <div style="font-size:12px;margin:4px 0">${(l.lines || []).map(x => `${_vanEsc(x.name)} × ${x.qty}`).join('<br>')}</div>
      <div style="font-size:11px;color:var(--tx3);margin-bottom:6px">Loaded by ${_vanEsc(l.loadedByName || 'the warehouse')}. Check the goods, then confirm.</div>
      <button class="btn btn-primary btn-sm" onclick="confirmVanLoad('${_vanEsc(l.id)}')">✅ I received this load</button></div>`).join('')}
    ${lastCount ? (() => { const s = VanStock.statusLabel(lastCount.status); return `<div style="font-size:12px;margin-bottom:10px">Last count: <span class="bdg ${s.cls}">${_vanEsc(s.text)}</span> ${_vanEsc(String(lastCount.createdAt || '').slice(0, 10))}
      ${lastCount.decisionNote ? `<div style="font-size:11px;color:var(--tx3)">Warehouse: ${_vanEsc(lastCount.decisionNote)}</div>` : ''}${lastCount.error ? `<div style="font-size:11px;color:var(--red)">${_vanEsc(lastCount.error)}</div>` : ''}</div>`; })() : ''}
    <div style="font-weight:700;font-size:13px;margin-bottom:6px">On the van now</div>
    ${rows.length ? `<div>${rows.map(v => `<div style="display:flex;justify-content:space-between;padding:6px 2px;border-bottom:1px solid var(--bdr);font-size:13px">
      <span>${_vanEsc(v.name)}</span><strong style="font-family:'DM Mono',monospace${Number(v.qty) < 0 ? ';color:var(--red)' : ''}">${v.qty}${v.unit ? ' ' + _vanEsc(v.unit) : ''}</strong></div>`).join('')}</div>`
      : '<div style="color:var(--tx3);font-size:12px;padding:10px 0">The van is empty.</div>'}`;
  el.querySelector('[data-v="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mMyVan")'>Close</button>
    ${rows.length && !countOpen ? `<button class="btn btn-primary btn-sm" onclick="openVanCount()">🌙 End of day: count & unload</button>` : ''}`;
}

async function confirmVanLoad(id) {
  try {
    const SF = _vanSF();
    await SF.updateDoc(SF.doc(SF.db, 'van_loads', id), { receivedAt: new Date().toISOString(), receivedBy: CU.uid });
    showToast('Load confirmed', 'success');
    openMyVan();
  } catch (e) { showToast('Could not confirm: ' + e.message, 'error'); }
}

// Evening: count what is left. Everything then goes back to the warehouse.
function openVanCount() {
  const rows = _vanRows(_vanItems());
  const el = _vanModal('mVanCount');
  el.querySelector('[data-v="title"]').textContent = '🌙 Count the van';
  el.querySelector('[data-v="body"]').innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Count what is physically on the van now. The warehouse checks it, then everything goes back into the warehouse.</div>
    ${rows.map(v => `<div style="display:flex;align-items:center;gap:10px;padding:7px 2px;border-bottom:1px solid var(--bdr)">
      <div style="flex:1;font-size:13px">${_vanEsc(v.name)}<div style="font-size:11px;color:var(--tx3)">Should be ${v.qty}</div></div>
      <input class="finp vc-qty" data-id="${_vanEsc(v.id)}" type="number" inputmode="decimal" min="0" step="any" placeholder="Count" style="width:96px"></div>`).join('')}
    <div class="fgrp" style="margin-top:10px"><label class="flbl">Note</label><input class="finp" id="vcNote" maxlength="300" placeholder="e.g. 2 packs torn, left at the shop"></div>`;
  el.querySelector('[data-v="foot"]').innerHTML = `<button class="btn btn-ghost btn-sm" onclick='closeM("mVanCount")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="vcSave" onclick="saveVanCount()">Send to the warehouse</button>`;
  closeM('mMyVan');
  openM('mVanCount');
}

async function saveVanCount() {
  if (!_myVan) return;
  const counted = {};
  for (const i of document.querySelectorAll('#mVanCount .vc-qty')) {
    if (i.value === '') { showToast('Enter a count for every item (0 if none left)', 'error'); i.focus(); return; }
    counted[i.dataset.id] = Number(i.value);
  }
  const ok = VanStock.validateCount({ vanId: _myVan.id, counted });
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const diffs = VanStock.countResult(_vanItems(), ok.counted);
  if ((diffs.short || diffs.over) && !confirm(`${diffs.short + diffs.over} item(s) differ from what the van should hold:\n\n` +
    diffs.lines.filter(l => l.diff).map(l => `${l.name}: counted ${l.counted}, should be ${l.expected}`).join('\n') + '\n\nSend this count?')) return;
  const btn = document.getElementById('vcSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Sending…'; }
  try {
    const SF = _vanSF();
    await SF.addDoc(SF.collection(SF.db, 'van_counts'), { vanId: _myVan.id, counted: ok.counted, note: document.getElementById('vcNote').value.trim(),
      status: 'submitted', countedBy: CU.uid, countedByName: CU.name || CU.email || '', createdAt: new Date().toISOString() });
    closeM('mVanCount');
    showToast('Count sent — hand the goods to the warehouse', 'success');
  } catch (e) { showToast('Could not send: ' + e.message, 'error'); }
  finally { if (btn) { btn.disabled = false; btn.textContent = 'Send to the warehouse'; } }
}

// ── New order: "Sell from my van" ──
function vanSaleSetup() {
  const wrap = document.getElementById('ordVanWrap'), box = document.getElementById('ordVanSale');
  if (!wrap || !box) return;
  box.checked = false;
  wrap.style.display = _myVan ? '' : 'none';
  const nm = document.getElementById('ordVanName'); if (nm && _myVan) nm.textContent = _myVan.name || 'my van';
}
function vanSaleChecked() { const b = document.getElementById('ordVanSale'); return !!(_myVan && b && b.checked); }
/** Empty when the van has every line; else a message for the rep. */
function vanSaleProblem(items, held) {
  if (held) return 'A van sale cannot have a discount or go over the credit limit. Untick "Sell from my van" to send it to the office.';
  const short = VanStock.shortfall(items, _vanItems());
  return short.length ? 'Not enough on the van: ' + short.map(s => `${s.name} (need ${s.need}, van has ${s.have})`).join(', ') : '';
}
