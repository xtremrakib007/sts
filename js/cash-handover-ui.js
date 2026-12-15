// ═══════════════ DRIVER CASH HANDOVER (screens) ═══════════════
// On My Deliveries: what cash the delivery man holds today and the
// "💵 Hand over cash" form (cash payments, money spent on the road, the
// amount handed over). Saved to cashHandovers; the cashier confirms what
// was received in the ERP (💵 Cash Handover). Rules in js/cash-handover.js.

let _chState = { cash: { lines: [], total: 0 }, handovers: [], expenses: [] };

function _chEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }
function chCanUse() { return !!CU && CU.role === 'delivery_man'; }
function _chOutlet(id) { const o = (typeof allOutlets !== 'undefined' ? allOutlets : []).find(x => x.id === id); return o ? o.name : (id || '—'); }

/** Today's cash collections and handovers. */
async function _chLoad() {
  const SF = window.__SF, today = todayStr();
  const [cols, hs] = await Promise.all([
    sfGet('collections', [SF.where('createdBy', '==', CU.uid), SF.where('date', '==', today)]),
    SF.getDocs(SF.query(SF.collection(SF.db, 'cashHandovers'), SF.where('by', '==', CU.uid), SF.where('date', '==', today))),
  ]);
  const handovers = hs.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const cash = CashHandover.cashFor(cols.map(d => ({ id: d.id, ...d.data() })), CU.uid, today, CashHandover.handedIds(handovers));
  _chState = { cash, handovers, expenses: [] };
  return _chState;
}

/** The bar on My Deliveries. */
async function cashHandoverBar() {
  const el = document.getElementById('cashBar');
  if (!el) return;
  if (!chCanUse()) { el.innerHTML = ''; return; }
  try { await _chLoad(); } catch (e) { console.warn('[CashHandover]', e); el.innerHTML = ''; return; }
  const { cash, handovers } = _chState;
  if (!cash.lines.length && !handovers.length) { el.innerHTML = ''; return; }
  const H = CashHandover;
  const color = (s) => s === 'short' ? 'var(--red)' : s === 'submitted' ? 'var(--ylw)' : 'var(--grn)';
  el.innerHTML = `<div class="card" style="padding:12px 14px;margin-bottom:12px;border-left:4px solid ${cash.lines.length ? 'var(--ylw)' : 'var(--grn)'}">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div><div style="font-weight:700;font-size:14px">💵 Cash to hand over: ${fmt(cash.total)}</div>
        <div style="font-size:11px;color:var(--tx3)">${cash.lines.length ? `${cash.lines.length} cash payment${cash.lines.length > 1 ? 's' : ''} today not yet handed over` : 'All of today\'s cash is handed over'}</div></div>
      ${cash.lines.length ? '<button class="btn btn-primary btn-sm" onclick="openCashHandover()">💵 Hand over cash</button>' : ''}</div>
    ${handovers.map(h => `<div style="font-size:12px;margin-top:6px;color:${color(h.status)}">${_chEsc(H.statusLabel(h.status))} · handed ${fmt(h.declared)}${h.received != null ? ` · received ${fmt(h.received)}` : ''}${h.confirmedByName ? ' · ' + _chEsc(h.confirmedByName) : ''}</div>`).join('')}</div>`;
}

function _chModal() {
  let el = document.getElementById('mCashHandover');
  if (el) return el;
  el = document.createElement('div');
  el.className = 'moverlay'; el.id = 'mCashHandover'; el.style.display = 'none';
  el.innerHTML = `<div class="modal" style="max-width:480px"><div class="mhdr"><div class="mttl">💵 Hand over cash</div>
    <button class="mcls" onclick='closeM("mCashHandover")'>✕</button></div><div class="mbody" id="chBody"></div>
    <div class="mfoot"><button class="btn btn-ghost btn-sm" onclick='closeM("mCashHandover")'>Cancel</button>
    <button class="btn btn-primary btn-sm" id="chSave" onclick="saveCashHandover()">Hand over</button></div></div>`;
  document.body.appendChild(el);
  return el;
}

async function openCashHandover() {
  if (!chCanUse()) { showToast('Only delivery staff hand over cash here', 'warn'); return; }
  try { await _chLoad(); } catch (e) { showToast('Could not load today\'s cash: ' + e.message, 'error'); return; }
  if (!_chState.cash.lines.length) { showToast('No cash to hand over today', 'info'); return; }
  _chModal();
  const { cash } = _chState;
  document.getElementById('chBody').innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:6px">Cash you took today (${_chEsc(todayStr())})</div>
    <div style="max-height:180px;overflow:auto;border:1px solid var(--bdr);border-radius:8px;padding:4px 10px;margin-bottom:10px">
      ${cash.lines.map(l => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:4px 0;border-bottom:1px solid var(--bdr)">
        <span>${_chEsc(_chOutlet(l.outletId))}${l.orderId ? ` <span style="color:var(--tx3)">${_chEsc(l.orderId)}</span>` : ''}</span><strong>${fmt(l.amount)}</strong></div>`).join('')}
      <div style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0"><span>Collected</span><strong>${fmt(cash.total)}</strong></div></div>
    <div class="fgrp"><label class="flbl">Paid out of this cash today (keep the receipts)</label>
      <div id="chExp"></div><button type="button" class="btn btn-ghost btn-sm" onclick="_chAddExp()">＋ Add expense</button></div>
    <div style="display:flex;justify-content:space-between;font-size:14px;padding:8px 0;border-top:1px solid var(--bdr)"><span>You should hold</span><strong id="chExpected"></strong></div>
    <div class="fgrp"><label class="flbl">Cash you are handing over *</label><input class="finp" id="chDeclared" type="number" inputmode="decimal" step="0.01" min="0" oninput="_chState.typed=true;_chDiff()"></div>
    <div id="chDiff" style="font-size:12px;min-height:16px"></div>
    <div class="fgrp"><label class="flbl" id="chNoteLbl">Note</label><textarea class="finp" id="chNote" rows="2" maxlength="300"></textarea></div>`;
  _chExpRender();
  openM('mCashHandover');
}

function _chExpected() {
  const t = _chState.expenses.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  return Math.round((_chState.cash.total - t) * 100) / 100;
}

function _chAddExp() { _chState.expenses.push({ kind: 'fuel', amount: '', note: '' }); _chExpRender(); }
function _chExpSet(i, k, v) { _chState.expenses[i][k] = v; if (k === 'amount') { _chTotals(); } }
function _chExpDel(i) { _chState.expenses.splice(i, 1); _chExpRender(); }

function _chExpRender() {
  const box = document.getElementById('chExp'); if (!box) return;
  box.innerHTML = _chState.expenses.map((e, i) => `<div style="display:flex;gap:6px;margin-bottom:6px">
    <select class="finp" style="flex:1.2" onchange="_chExpSet(${i},'kind',this.value)">${Object.entries(CashHandover.EXPENSE_KINDS).map(([k, l]) => `<option value="${k}"${k === e.kind ? ' selected' : ''}>${_chEsc(l)}</option>`).join('')}</select>
    <input class="finp" style="flex:1" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Amount" value="${_chEsc(e.amount)}" oninput="_chExpSet(${i},'amount',this.value)">
    <input class="finp" style="flex:1.4" maxlength="120" placeholder="Note" value="${_chEsc(e.note)}" oninput="_chExpSet(${i},'note',this.value)">
    <button type="button" class="btn btn-ghost btn-sm" onclick="_chExpDel(${i})">✕</button></div>`).join('');
  _chTotals();
}

function _chTotals() {
  const el = document.getElementById('chExpected'); if (el) el.textContent = fmt(_chExpected());
  // Until the driver types their own figure, it follows what they should hold.
  const d = document.getElementById('chDeclared'); if (d && !_chState.typed) d.value = _chExpected().toFixed(2);
  _chDiff();
}

function _chDiff() {
  const el = document.getElementById('chDiff'); if (!el) return;
  const v = document.getElementById('chDeclared').value;
  const d = Math.round(((Number(v) || 0) - _chExpected()) * 100) / 100;
  const off = v !== '' && Math.abs(d) > 0.009;
  el.innerHTML = !off ? '' : `<span style="color:${d < 0 ? 'var(--red)' : 'var(--ylw)'}">${d < 0 ? `⚠️ ${fmt(-d)} less than you should hold` : `${fmt(d)} more than you should hold`} — say why below</span>`;
  const lbl = document.getElementById('chNoteLbl'); if (lbl) lbl.textContent = off ? 'Why is it different? *' : 'Note';
}

async function saveCashHandover() {
  const ok = CashHandover.validate({ date: todayStr(), lines: _chState.cash.lines, expenses: _chState.expenses,
    declared: document.getElementById('chDeclared').value, note: document.getElementById('chNote').value });
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('chSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const SF = window.__SF;
  try {
    await SF.addDoc(SF.collection(SF.db, 'cashHandovers'), { ...ok.rec, status: 'submitted', at: new Date().toISOString(),
      by: CU.uid, byName: CU.name || CU.email || '', zoneId: CU.zoneId || null });
    closeM('mCashHandover');
    showToast(`💵 ${fmt(ok.rec.declared)} handed over — the cashier will confirm`, 'success');
    cashHandoverBar();
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Hand over'; } }
}
