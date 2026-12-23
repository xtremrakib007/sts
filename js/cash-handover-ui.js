// ═══════════════ DRIVER CASH HANDOVER (screens) ═══════════════
// On My Deliveries: what cash the delivery man holds today and the
// "💵 Hand over cash" form (cash payments, money spent on the road, the
// amount handed over). Saved to cashHandovers; the cashier confirms what
// was received in the ERP (💵 Cash Handover). Rules in js/cash-handover.js.

let _chState = { cash: { lines: [], total: 0 }, handovers: [], expenses: [], report: null, denoms: {} };

function _chEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }
// Delivery men (My Deliveries) and sales reps (Collection) hand over the cash they collected.
function chCanUse() { return !!CU && ['delivery_man', 'sales_rep'].includes(CU.role); }
// The bar is on My Deliveries (#cashBar) and on Collection (#cashBarCol).
const _CH_BARS = ['cashBar', 'cashBarCol'];
function _chOutlet(id) { const o = (typeof allOutlets !== 'undefined' ? allOutlets : []).find(x => x.id === id); return o ? o.name : (id || '—'); }

/** Today's cash collections and handovers. */
async function _chLoad() {
  const SF = window.__SF, today = todayStr();
  const [cols, hs, ords] = await Promise.all([
    sfGet('collections', [SF.where('createdBy', '==', CU.uid), SF.where('date', '==', today)]),
    SF.getDocs(SF.query(SF.collection(SF.db, 'cashHandovers'), SF.where('by', '==', CU.uid), SF.where('date', '==', today))),
    sfGet('orders', [SF.where('deliveryManId', '==', CU.uid)]),
  ]);
  const handovers = hs.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const collections = cols.map(d => ({ id: d.id, ...d.data() }));
  const cash = CashHandover.cashFor(collections, CU.uid, today, CashHandover.handedIds(handovers));
  const report = CashHandover.dayReport({ orders: ords.map(d => ({ _docId: d.id, ...d.data() })), collections, who: CU.uid, date: today });
  _chState = { cash, handovers, expenses: [], report, denoms: {} };
  return _chState;
}

/** The bar on My Deliveries. */
async function cashHandoverBar(elId) {
  const el = document.getElementById(elId || 'cashBar');
  if (!el) return;
  if (!chCanUse()) { el.innerHTML = ''; return; }
  try { await _chLoad(); } catch (e) { console.warn('[CashHandover]', e); el.innerHTML = ''; return; }
  const { cash, handovers } = _chState;
  if (!cash.lines.length && !handovers.length && !(_chState.report && _chState.report.deliveries.done)) { el.innerHTML = ''; return; }
  const H = CashHandover;
  const color = (s) => s === 'short' ? 'var(--red)' : s === 'submitted' ? 'var(--ylw)' : 'var(--grn)';
  el.innerHTML = `<div class="card" style="padding:12px 14px;margin-bottom:12px;border-left:4px solid ${cash.lines.length ? 'var(--ylw)' : 'var(--grn)'}">
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
      <div><div style="font-weight:700;font-size:14px">💵 Cash to hand over: ${fmt(cash.total)}</div>
        <div style="font-size:11px;color:var(--tx3)">${cash.lines.length ? `${cash.lines.length} cash payment${cash.lines.length > 1 ? 's' : ''} today not yet handed over` : 'All of today\'s cash is handed over'}</div>
        ${_chPayLine(_chState.report)}</div>
      ${cash.lines.length ? '<button class="btn btn-primary btn-sm" onclick="openCashHandover()">💵 Hand over cash</button>' : ''}</div>
    ${handovers.map(h => `<div style="font-size:12px;margin-top:6px;color:${color(h.status)}">${_chEsc(H.statusLabel(h.status))} · handed ${fmt(h.declared)}${h.received != null ? ` · received ${fmt(h.received)}` : ''}${h.confirmedByName ? ' · ' + _chEsc(h.confirmedByName) : ''}${window.Receipts && Receipts.handoverDone(h) ? ` <button class="btn btn-ghost btn-xs" onclick="showHandoverReceipt(_chState.handovers.find(x => x.id === '${_chEsc(h.id)}'))">🧾 Receipt</button>` : ''}</div>`).join('')}</div>`;
}

/** Today's money by method, one line. */
function _chPayLine(r) {
  if (!r) return '';
  const p = r.pay, bits = [];
  if (p.cash.n) bits.push(`💵 Cash ${fmt(p.cash.amount)}`);
  if (p.cheque.n) bits.push(`🧾 Cheque ${fmt(p.cheque.amount)} (${p.cheque.n})`);
  if (p.online.n) bits.push(`🏦 Online ${fmt(p.online.amount)} (${p.online.n})`);
  if (p.credit.n) bits.push(`📒 Credit ${fmt(p.credit.amount)} (${p.credit.n})`);
  const open = r.deliveries.open.length ? ` · <span style="color:var(--red)">${r.deliveries.open.length} not marked yet</span>` : '';
  return `<div style="font-size:11px;color:var(--tx2);margin-top:3px">🚚 ${r.deliveries.done} done today${open}${bits.length ? ' · ' + bits.join(' · ') : ''}</div>`;
}

/** The day's figures in the handover form: deliveries, money by method, the cash sum. */
function _chReportHtml(r) {
  const d = r.deliveries, p = r.pay;
  const row = (l, v, b) => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:3px 0${b ? ';font-weight:700;border-top:1px solid var(--bdr)' : ''}"><span>${l}</span><span>${v}</span></div>`;
  return `<div style="border:1px solid var(--bdr);border-radius:8px;padding:8px 10px;margin-bottom:10px">
    <div style="font-weight:700;font-size:13px;margin-bottom:4px">📊 Today's deliveries</div>
    ${row('✅ Delivered in full', d.full)}${row('🟡 Partly delivered', d.partial)}${row('❌ Not delivered', d.failed)}
    ${row('Value delivered', fmt(d.value), true)}
    <div style="font-weight:700;font-size:13px;margin:8px 0 4px">💰 Payments taken</div>
    ${row(`💵 Cash (${p.cash.n})`, fmt(p.cash.amount))}
    ${row(`🧾 Cheque (${p.cheque.n}) — hand these over too`, fmt(p.cheque.amount))}
    ${r.cheques.map(c => `<div style="font-size:11px;color:var(--tx3);padding-left:14px">${_chEsc(c.no || 'no number')}${c.bank ? ' · ' + _chEsc(c.bank) : ''}${c.date ? ' · ' + _chEsc(c.date) : ''} · ${_chEsc(_chOutlet(c.outletId))} · ${fmt(c.amount)}</div>`).join('')}
    ${row(`🏦 Online (${p.online.n}) — already in the bank`, fmt(p.online.amount))}
    ${row(`📒 Credit / not paid (${p.credit.n})`, fmt(p.credit.amount))}
    ${row('Total taken', fmt(p.cash.amount + p.cheque.amount + p.online.amount + p.other.amount), true)}</div>`;
}

/** The notes-and-coins counter. */
function _chDenomHtml() {
  const H = CashHandover;
  const cell = (v) => `<div style="display:flex;align-items:center;gap:6px;font-size:12px">
    <span style="width:52px;font-weight:600">${_chEsc(H.denomLabel(v))}</span><span style="color:var(--tx3)">×</span>
    <input class="finp ch-denom" data-v="${v}" type="number" inputmode="numeric" min="0" step="1" style="width:70px;padding:6px" oninput="_chDenomSet(this)">
    <span class="ch-denom-amt" data-v="${v}" style="margin-left:auto;color:var(--tx2)"></span></div>`;
  return `<div style="border:1px solid var(--bdr);border-radius:8px;padding:8px 10px;margin-bottom:10px">
    <div style="font-weight:700;font-size:13px;margin-bottom:6px">🧮 Count your cash</div>
    <div style="font-size:11px;color:var(--tx3);margin-bottom:4px">Notes</div>
    <div style="display:grid;grid-template-columns:1fr;gap:4px">${H.NOTES.map(cell).join('')}</div>
    <div style="font-size:11px;color:var(--tx3);margin:6px 0 4px">Coins</div>
    <div style="display:grid;grid-template-columns:1fr;gap:4px">${H.COINS.map(cell).join('')}</div>
    <div id="chDenomTot" style="display:flex;justify-content:space-between;font-size:13px;font-weight:700;padding-top:6px;margin-top:6px;border-top:1px solid var(--bdr)"></div></div>`;
}

function _chDenomSet(inp) {
  _chState.denoms[inp.dataset.v] = inp.value;
  const c = CashHandover.countCash(_chState.denoms);
  document.querySelectorAll('.ch-denom-amt').forEach(el => {
    const l = c.lines && c.lines.find(x => String(x.v) === el.dataset.v); el.textContent = l ? fmt(l.amount) : '';
  });
  const tot = document.getElementById('chDenomTot');
  if (tot) tot.innerHTML = c.error ? `<span style="color:var(--red)">${_chEsc(c.error)}</span>`
    : `<span>Counted${c.pieces ? ` <span style="font-weight:400;color:var(--tx3)">(notes ${fmt(c.notes)} · coins ${fmt(c.coins)})</span>` : ''}</span><span>${fmt(c.total)}</span>`;
  // The amount handed over is what was counted.
  const d = document.getElementById('chDeclared');
  if (d && !c.error && c.pieces) { d.value = c.total.toFixed(2); d.readOnly = true; _chState.typed = true; }
  else if (d && !c.pieces) { d.readOnly = false; _chState.typed = false; _chTotals(); return; }
  _chDiff();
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
  const { cash, report } = _chState;
  const open = report.deliveries.open;
  if (open.length) {
    // Every delivery is marked before the money goes to the office.
    document.getElementById('chBody').innerHTML = `<div style="font-size:13px;color:var(--red);font-weight:700;margin-bottom:6px">🚚 Mark these deliveries first</div>
      <div style="font-size:12px;color:var(--tx2);margin-bottom:8px">Each one needs its outcome and payment (delivered / partly / not delivered; cash, cheque, online or credit) before you hand over the money.</div>
      ${open.map(o => `<div style="display:flex;justify-content:space-between;font-size:12px;padding:5px 0;border-top:1px solid var(--bdr)"><span>${_chEsc(_chOutlet(o.outletId))} <span style="color:var(--tx3)">${_chEsc(o.id)}</span></span><span>${_chEsc(o.status)}</span></div>`).join('')}`;
    const btn = document.getElementById('chSave'); if (btn) btn.style.display = 'none';
    openM('mCashHandover');
    return;
  }
  { const btn = document.getElementById('chSave'); if (btn) btn.style.display = ''; }
  document.getElementById('chBody').innerHTML = _chReportHtml(report) + `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:6px">Cash you took today (${_chEsc(todayStr())})</div>
    <div style="max-height:180px;overflow:auto;border:1px solid var(--bdr);border-radius:8px;padding:4px 10px;margin-bottom:10px">
      ${cash.lines.map(l => `<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:4px 0;border-bottom:1px solid var(--bdr)">
        <span>${_chEsc(_chOutlet(l.outletId))}${l.orderId ? ` <span style="color:var(--tx3)">${_chEsc(l.orderId)}</span>` : ''}</span><strong>${fmt(l.amount)}</strong></div>`).join('')}
      <div style="display:flex;justify-content:space-between;font-size:13px;padding:6px 0"><span>Collected</span><strong>${fmt(cash.total)}</strong></div></div>
    <div class="fgrp"><label class="flbl">Paid out of this cash today (keep the receipts)</label>
      <div id="chExp"></div><button type="button" class="btn btn-ghost btn-sm" onclick="_chAddExp()">＋ Add expense</button></div>
    <div style="font-size:12px;border-top:1px solid var(--bdr);padding-top:6px">
      <div style="display:flex;justify-content:space-between"><span>Cash from deliveries</span><span>${fmt(report.cash.deliveries)}</span></div>
      ${report.cash.other ? `<div style="display:flex;justify-content:space-between"><span>Cash from old dues</span><span>${fmt(report.cash.other)}</span></div>` : ''}
      ${cash.total !== report.cash.total ? `<div style="display:flex;justify-content:space-between;color:var(--tx3)"><span>Already handed over today</span><span>− ${fmt(Math.round((report.cash.total - cash.total) * 100) / 100)}</span></div>` : ''}
      <div style="display:flex;justify-content:space-between"><span>Spent on the road</span><span id="chSpent"></span></div></div>
    <div style="display:flex;justify-content:space-between;font-size:14px;padding:8px 0;border-top:1px solid var(--bdr)"><span>You should hold</span><strong id="chExpected"></strong></div>
    ${_chDenomHtml()}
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
  const sp = document.getElementById('chSpent'); if (sp) sp.textContent = '− ' + fmt(Math.round((_chState.cash.total - _chExpected()) * 100) / 100);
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
    declared: document.getElementById('chDeclared').value, note: document.getElementById('chNote').value,
    denoms: _chState.denoms, report: _chState.report, openDeliveries: _chState.report ? _chState.report.deliveries.open.length : 0 });
  if (ok.error) { showToast(ok.error, 'error'); return; }
  const btn = document.getElementById('chSave'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Saving…'; }
  const SF = window.__SF;
  try {
    await SF.addDoc(SF.collection(SF.db, 'cashHandovers'), { ...ok.rec, status: 'submitted', at: new Date().toISOString(),
      by: CU.uid, byName: CU.name || CU.email || '', zoneId: CU.zoneId || null });
    closeM('mCashHandover');
    showToast(`💵 ${fmt(ok.rec.declared)} handed over — the cashier will confirm`, 'success');
    _CH_BARS.forEach((id) => cashHandoverBar(id));
  } catch (e) {
    showToast('Could not save: ' + e.message, 'error');
  } finally { if (btn) { btn.disabled = false; btn.textContent = 'Hand over'; } }
}
