// ═══════════════ MY HR ═══════════════
// Hidden from staff: only admins and regional managers see the page (menu,
// home tile and goPage guard). Apply for leave and see balances, claim expenses with
// a receipt photo, record overtime, and open payslips once the ERP has
// approved the month's payroll (ERP → HR & Payroll). Admins and sub admins
// also get a Team tab to approve their staff's leave and claims.
// Logic shared with the ERP: js/hr-leave.js, js/hr-payroll.js.
const HR_COL = { emp: 'stsb_hr_employees', leave: 'stsb_hr_leave', claims: 'stsb_hr_claims', slips: 'stsb_hr_payslips', config: 'stsb_config' };
const HR_LV_BADGE = { pending: 'bdg-ylw', approved: 'bdg-grn', rejected: 'bdg-red', cancelled: 'bdg-gry' };
const HR_CL_BADGE = { pending: 'bdg-ylw', approved: 'bdg-blu', paid: 'bdg-grn', rejected: 'bdg-red', cancelled: 'bdg-gry' };
const HR_CL_LABEL = { pending: 'Waiting', approved: 'Approved — next salary', paid: 'Paid', rejected: 'Rejected', cancelled: 'Cancelled' };
let _hrTab = 'leave';
let _hrMe = { emp: null, policy: null, leave: [], claims: [], slips: [], cfg: {} };
let _hrReceipt = '';

// Chain of command (js/approval-matrix.js, chain 'hr'): a request starts
// with the requester's line manager, then HR Manager → Director → Owner.
const _hrFirstStep = (kind) => (window.ApprovalMatrix ? { atRole: ApprovalMatrix.startRole(kind, (CU && CU.role) || ''), steps: [] } : {});
const _hrRoleName = (r) => ({ sub_admin: 'Regional Manager', head_of_sales: 'Head of Sales', warehouse_manager: 'Warehouse Manager', purchase_manager: 'Purchase Manager', head_of_accounts: 'Head of Accounts', hr_manager: 'HR Manager', director: 'Director', super_admin: 'Owner' })[r] || r;
const _hrDates = (r) => `${fmtD(r.from)}${r.to && r.to !== r.from ? ' – ' + fmtD(r.to) : ''}${r.half ? ` (${r.half === 'am' ? 'morning' : 'afternoon'})` : ''}`;

async function loadMyHr() {
  const box = document.getElementById('hrBody');
  if (!box) return;
  document.querySelectorAll('#hrTabs .rtab').forEach((t) => t.classList.toggle('active', t.dataset.tab === _hrTab));
  const team = document.querySelector('#hrTabs [data-tab="team"]');
  if (team) team.style.display = isAdmin() ? '' : 'none';
  box.innerHTML = '<div style="text-align:center;padding:30px;color:var(--tx3)">Loading…</div>';
  const { collection, query, where, getDocs, getDoc, doc } = window.__SF;
  const mine = (c, extra = []) => getDocs(query(collection(db(), c), where('uid', '==', CU.uid), ...extra)).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch((e) => { noteLoadFail(e, c); return []; });
  try {
    const [empSnap, cfgSnap, leave, claims, slips] = await Promise.all([
      getDoc(doc(db(), HR_COL.emp, CU.uid)).catch(() => null),
      getDoc(doc(db(), HR_COL.config, 'hr')).catch(() => null),
      mine(HR_COL.leave), mine(HR_COL.claims),
      mine(HR_COL.slips, [where('status', 'in', ['approved', 'paid'])]),
    ]);
    const cfg = cfgSnap && cfgSnap.exists() ? cfgSnap.data() : {};
    _hrMe = {
      emp: empSnap && empSnap.exists() ? { uid: CU.uid, ...empSnap.data() } : null,
      cfg, policy: HrLeave.policyOf(cfg.leavePolicy),
      leave: leave.sort((a, b) => String(b.from).localeCompare(String(a.from))),
      claims: claims.sort((a, b) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date))),
      slips: slips.sort((a, b) => String(b.month).localeCompare(String(a.month))),
    };
  } catch (e) {
    box.innerHTML = `<div style="text-align:center;padding:30px;color:var(--red)">Could not load: ${escH(e.message)}</div>`;
    return;
  }
  if (_hrTab === 'team') return _hrTeam(box);
  box.innerHTML = _hrTab === 'claims' ? _hrClaimsView() : _hrTab === 'payslips' ? _hrSlipsView() : _hrLeaveView();
}

function switchHrTab(t) { _hrTab = t; loadMyHr(); }

// ── Leave ──
function _hrLeaveView() {
  const { emp, leave, policy } = _hrMe;
  const yr = Number(todayStr().slice(0, 4));
  const b = HrLeave.balances(emp || { uid: CU.uid, joinDate: '' }, leave, yr, policy);
  const tile = (k, color) => `<div class="cs-card"><div class="cs-v" style="color:${color}">${b[k].balance ?? '—'}</div><div class="cs-l">${escH(HrLeave.LEAVE_TYPES[k].label)} left${b[k].pending ? ` · ${b[k].pending} waiting` : ''}</div></div>`;
  return `${emp ? '' : '<div class="card" style="padding:12px;font-size:12px;color:var(--ylw);margin-bottom:10px">Your HR record is not set up yet, so balances are estimates. Ask the office to add you under ERP → Employees.</div>'}
    <div class="col-sum">${tile('annual', 'var(--grn)')}${tile('sick', 'var(--blu)')}${tile('hospital', 'var(--acc)')}</div>
    <div style="display:flex;justify-content:flex-end;margin:6px 0 10px"><button class="btn btn-primary btn-sm" onclick="openLeaveRequest()">+ Apply for leave</button></div>
    ${leave.length ? leave.map((r) => `<div class="card" style="padding:12px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
        <div><div style="font-weight:700">${escH(HrLeave.LEAVE_TYPES[r.type]?.label || r.type)} · ${r.days} day${r.days === 1 ? '' : 's'}</div>
          <div style="font-size:12px;color:var(--tx2)">${_hrDates(r)}</div></div>
        <span class="bdg ${HR_LV_BADGE[r.status] || 'bdg-gry'}">${escH(r.status)}</span></div>
      ${r.reason ? `<div style="font-size:12px;color:var(--tx3);margin-top:6px">“${escH(r.reason)}”</div>` : ''}
      ${r.note ? `<div style="font-size:12px;margin-top:4px;color:${r.status === 'rejected' ? 'var(--red)' : 'var(--tx2)'}">Admin: ${escH(r.note)}</div>` : ''}
      ${r.status === 'pending' ? `<div style="text-align:right;margin-top:8px"><button class="btn btn-ghost btn-sm" onclick="cancelMyHr('leave','${escH(r.id)}')">Cancel</button></div>` : ''}
    </div>`).join('') : '<div style="text-align:center;padding:30px;color:var(--tx3)">No leave yet. Tap <strong>+ Apply for leave</strong>.</div>'}`;
}

function openLeaveRequest() {
  const sel = document.getElementById('lvType');
  sel.innerHTML = Object.entries(HrLeave.LEAVE_TYPES).map(([k, v]) => `<option value="${k}">${escH(v.label)}</option>`).join('');
  document.getElementById('lvFrom').value = todayStr();
  document.getElementById('lvTo').value = todayStr();
  document.getElementById('lvHalf').value = '';
  document.getElementById('lvReason').value = '';
  _lvPreview();
  openM('mLeave');
}

function _lvReq() {
  const from = document.getElementById('lvFrom').value;
  const to = document.getElementById('lvTo').value || from;
  return { uid: CU.uid, type: document.getElementById('lvType').value, from, to, half: from === to ? document.getElementById('lvHalf').value : '' };
}

function _lvPreview() {
  const el = document.getElementById('lvPreview');
  if (!el) return;
  const req = _lvReq();
  document.getElementById('lvHalfRow').style.display = req.from && req.from === req.to ? '' : 'none';
  const err = HrLeave.validate(req, _hrMe.emp || { uid: CU.uid }, _hrMe.leave, _hrMe.policy);
  const days = HrLeave.countDays(req, _hrMe.policy);
  el.innerHTML = err ? `<span style="color:var(--red)">${escH(err)}</span>` : `This takes <strong>${days}</strong> day${days === 1 ? '' : 's'} of ${escH(HrLeave.LEAVE_TYPES[req.type].label.toLowerCase())}.`;
}

async function saveLeaveRequest() {
  const req = _lvReq();
  const err = HrLeave.validate(req, _hrMe.emp || { uid: CU.uid }, _hrMe.leave, _hrMe.policy);
  if (err) { showToast(err, 'error'); return; }
  const reason = document.getElementById('lvReason').value.trim();
  if (['sick', 'hospital'].includes(req.type) && !reason) { showToast('Add a short note (clinic / MC)', 'error'); return; }
  const btn = document.getElementById('lvSaveBtn');
  btn.disabled = true;
  try {
    const { addDoc, collection } = window.__SF;
    await addDoc(collection(db(), HR_COL.leave), {
      ...req, days: HrLeave.countDays(req, _hrMe.policy), reason: reason.slice(0, 500),
      staffName: CU.name || '', zoneId: CU.zoneId || null, status: 'pending', createdAt: new Date().toISOString(),
      ..._hrFirstStep('leave'),
    });
    closeM('mLeave');
    showToast('Leave request sent ✅', 'success');
    loadMyHr();
  } catch (e) { showToast('Could not send: ' + e.message, 'error'); }
  finally { btn.disabled = false; }
}

// ── Claims and overtime ──
function _hrClaimsView() {
  const { claims } = _hrMe;
  const pend = claims.filter((c) => c.status === 'pending').length;
  const next = claims.filter((c) => c.status === 'approved' && c.kind !== 'overtime').reduce((t, c) => t + Number(c.amount || 0), 0);
  return `<div class="col-sum"><div class="cs-card"><div class="cs-v" style="color:var(--ylw)">${pend}</div><div class="cs-l">Waiting approval</div></div>
      <div class="cs-card"><div class="cs-v" style="color:var(--blu)">${fmt(next)}</div><div class="cs-l">Claims in next salary</div></div></div>
    <div style="display:flex;justify-content:flex-end;gap:7px;margin:6px 0 10px"><button class="btn btn-ghost btn-sm" onclick="openClaim('overtime')">+ Overtime</button><button class="btn btn-primary btn-sm" onclick="openClaim('claim')">+ Claim</button></div>
    ${claims.length ? claims.map((c) => `<div class="card" style="padding:12px;margin-bottom:8px">
      <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
        <div><div style="font-weight:700">${c.kind === 'overtime' ? `⏱️ Overtime · ${c.hours} h` : `🧾 ${escH(c.claimType || 'Claim')} · ${fmt(c.amount)}`}</div>
          <div style="font-size:12px;color:var(--tx2)">${fmtD(c.date)}${c.kind === 'overtime' ? ' · ' + escH(HrPayroll.OT_DAY[c.dayType] || 'Normal day') : ''}</div></div>
        <span class="bdg ${HR_CL_BADGE[c.status] || 'bdg-gry'}">${escH(HR_CL_LABEL[c.status] || c.status)}</span></div>
      ${c.description ? `<div style="font-size:12px;color:var(--tx3);margin-top:6px">${escH(c.description)}</div>` : ''}
      ${c.receiptUrl ? `<a href="${escH(c.receiptUrl)}" target="_blank" rel="noopener" style="font-size:12px">📎 Receipt</a>` : ''}
      ${c.payrollMonth ? `<div style="font-size:11px;color:var(--tx3)">Paid with ${escH(HrPayroll.monthLabel(c.payrollMonth))} salary</div>` : ''}
      ${c.note ? `<div style="font-size:12px;margin-top:4px;color:${c.status === 'rejected' ? 'var(--red)' : 'var(--tx2)'}">Admin: ${escH(c.note)}</div>` : ''}
      ${c.status === 'pending' ? `<div style="text-align:right;margin-top:8px"><button class="btn btn-ghost btn-sm" onclick="cancelMyHr('claims','${escH(c.id)}')">Cancel</button></div>` : ''}
    </div>`).join('') : '<div style="text-align:center;padding:30px;color:var(--tx3)">No claims or overtime yet.</div>'}`;
}

function openClaim(kind) {
  document.getElementById('clKind').value = kind;
  document.getElementById('clTitle').textContent = kind === 'overtime' ? '⏱️ Record overtime' : '🧾 Claim an expense';
  document.getElementById('clClaimRows').style.display = kind === 'overtime' ? 'none' : '';
  document.getElementById('clOtRows').style.display = kind === 'overtime' ? '' : 'none';
  const types = _hrMe.cfg.claimTypes || ['Fuel', 'Toll & parking', 'Meals', 'Medical', 'Phone', 'Travel', 'Other'];
  document.getElementById('clType').innerHTML = types.map((t) => `<option>${escH(t)}</option>`).join('');
  document.getElementById('clDay').innerHTML = Object.entries(HrPayroll.OT_DAY).map(([k, v]) => `<option value="${k}">${escH(v)}</option>`).join('');
  ['clAmt', 'clHours', 'clDesc'].forEach((id) => { document.getElementById(id).value = ''; });
  document.getElementById('clDate').value = todayStr();
  document.getElementById('clReceiptFile').value = '';
  document.getElementById('clReceiptPrev').innerHTML = '';
  _hrReceipt = '';
  openM('mClaim');
}

/** Receipt photo, made small enough to upload quickly. */
function _clReceipt(input) {
  const f = input.files && input.files[0];
  if (!f) return;
  const img = new Image();
  img.onload = () => {
    const max = 1400, k = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas');
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    _hrReceipt = c.toDataURL('image/jpeg', 0.7);
    document.getElementById('clReceiptPrev').innerHTML = `<img src="${_hrReceipt}" style="max-width:100%;max-height:160px;border-radius:8px;margin-top:6px">`;
    URL.revokeObjectURL(img.src);
  };
  img.src = URL.createObjectURL(f);
}

async function _uploadReceipt() {
  if (!_hrReceipt) return '';
  const { storage, storageRef, uploadBytes, getDownloadURL } = window.__SF;
  const ref = storageRef(storage, `claims/${CU.uid}/${Date.now()}.jpg`);
  await uploadBytes(ref, await (await fetch(_hrReceipt)).blob(), { contentType: 'image/jpeg' });
  return getDownloadURL(ref);
}

async function saveClaim() {
  const kind = document.getElementById('clKind').value;
  const date = document.getElementById('clDate').value;
  if (!date || date > todayStr()) { showToast('Pick the date (not in the future)', 'error'); return; }
  const data = { uid: CU.uid, staffName: CU.name || '', zoneId: CU.zoneId || null, kind, date, description: document.getElementById('clDesc').value.trim().slice(0, 500), status: 'pending', createdAt: new Date().toISOString() };
  if (kind === 'overtime') {
    data.dayType = document.getElementById('clDay').value;
    data.hours = Math.round((parseFloat(document.getElementById('clHours').value) || 0) * 2) / 2;
    if (!(data.hours > 0 && data.hours <= 24)) { showToast('Enter the hours (up to 24)', 'error'); return; }
  } else {
    data.claimType = document.getElementById('clType').value;
    data.amount = Math.round((parseFloat(document.getElementById('clAmt').value) || 0) * 100) / 100;
    if (!(data.amount > 0 && data.amount <= 50000)) { showToast('Enter the amount', 'error'); return; }
    if (!_hrReceipt && !confirm('No receipt photo. Send the claim anyway?')) return;
  }
  const btn = document.getElementById('clSaveBtn');
  btn.disabled = true;
  try {
    if (kind !== 'overtime') data.receiptUrl = await _uploadReceipt();
    const { addDoc, collection } = window.__SF;
    await addDoc(collection(db(), HR_COL.claims), { ...data, ..._hrFirstStep(kind === 'overtime' ? 'overtime' : 'claim') });
    closeM('mClaim');
    showToast(kind === 'overtime' ? 'Overtime sent ✅' : 'Claim sent ✅', 'success');
    _hrTab = 'claims'; loadMyHr();
  } catch (e) { showToast('Could not send: ' + e.message, 'error'); }
  finally { btn.disabled = false; }
}

async function cancelMyHr(which, id) {
  if (!confirm('Cancel this request?')) return;
  try {
    const { updateDoc, doc } = window.__SF;
    await updateDoc(doc(db(), which === 'leave' ? HR_COL.leave : HR_COL.claims, id), { status: 'cancelled', cancelledAt: new Date().toISOString() });
    showToast('Cancelled', 'success');
    loadMyHr();
  } catch (e) { showToast('Could not cancel: ' + e.message, 'error'); }
}

// ── Payslips ──
function _hrSlipsView() {
  const { slips } = _hrMe;
  return `<div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Payslips appear here once the office approves the month's payroll. For this month so far, see Attendance → Payslip.</div>
    ${slips.length ? slips.map((s) => `<div class="card" style="padding:12px;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;gap:10px">
      <div><div style="font-weight:700">${escH(HrPayroll.monthLabel(s.month))}</div>
        <div style="font-size:12px;color:var(--tx2)">Gross ${fmt(s.gross)} · deductions ${fmt(s.totalDeductions)}</div></div>
      <div style="text-align:right"><div style="font-weight:800;font-size:16px;color:var(--grn)">${fmt(s.net)}</div>
        <button class="btn btn-ghost btn-sm" style="margin-top:4px" onclick="openMySlip('${escH(s.id)}')">View</button></div>
    </div>`).join('') : '<div style="text-align:center;padding:30px;color:var(--tx3)">No payslips yet.</div>'}`;
}

function openMySlip(id) {
  const s = _hrMe.slips.find((x) => x.id === id);
  if (!s) return;
  const ctx = { company: s.company || {}, employee: s.employee || {}, footer: _hrMe.cfg.slipFooter };
  window.__mySlipHtml = HrPayroll.printDoc(`Payslip ${s.month}`, HrPayroll.slipHtml(s, ctx));
  document.getElementById('mySlipBody').innerHTML = `<style>${HrPayroll.SLIP_CSS.replace(/body\{[^}]*\}/, '')}</style><div style="background:#fff;color:#111;border-radius:8px;overflow:auto">${HrPayroll.slipHtml(s, ctx)}</div>`;
  document.getElementById('mySlipTitle').textContent = '🧾 ' + HrPayroll.monthLabel(s.month);
  window.__mySlipName = `payslip-${s.month}.html`;
  openM('mMySlip');
}

function saveMySlip() {
  const html = window.__mySlipHtml;
  if (!html) return;
  const blob = new Blob([html], { type: 'text/html' });
  if (typeof window._stsbTriggerDownload === 'function') window._stsbTriggerDownload(blob, window.__mySlipName);
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = window.__mySlipName; a.click(); }
}

// ── Team (admins and sub admins) ──
// Chain of command: only what waits at my step (a Regional Manager: their
// zone); requests from before the chain as before. Above my limit,
// Approve passes it up.
let _hrTeamRows = {};
const _hrKindOf = (which, r) => (which === 'leave' ? 'leave' : which === 'advance' ? 'advance' : r.kind === 'overtime' ? 'overtime' : 'claim');
const _hrAmountOf = (kind, r) => Number(kind === 'leave' ? r.days : kind === 'overtime' ? r.hours : r.amount) || 0;
const _hrItem = (kind, r) => ({ amount: _hrAmountOf(kind, r), requestedBy: r.uid, atRole: r.atRole || '', zoneId: r.zoneId || '' });
function _hrTeamMine(which, r) {
  if (!r.atRole) return true;
  const cfg = window._dcCfg || {};
  return !!window.ApprovalMatrix && ApprovalMatrix.mayApprove(cfg, _hrKindOf(which, r), _hrItem(_hrKindOf(which, r), r), { ...discountPerson(), zoneId: CU.zoneId || '' });
}
function _hrTeamNext(which, r) {
  if (!r.atRole || !window.ApprovalMatrix) return '';
  const kind = _hrKindOf(which, r), item = _hrItem(kind, r);
  return ApprovalMatrix.finalises(window._dcCfg || {}, kind, item, discountPerson()) ? '' : ApprovalMatrix.nextRole(kind, r.atRole);
}
async function _hrTeam(box) {
  const { collection, query, where, getDocs } = window.__SF;
  if (typeof discountChainCfg === 'function') window._dcCfg = await discountChainCfg();
  const zone = isOwner() ? [] : CU.zoneId ? [where('zoneId', '==', CU.zoneId)] : [];
  const pending = (c, extra = []) => getDocs(query(collection(db(), c), where('status', '==', 'pending'), ...zone, ...extra)).then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch((e) => { noteLoadFail(e, c); return []; });
  const [lv0, cl0, adv0] = await Promise.all([pending(HR_COL.leave), pending(HR_COL.claims),
    // Advances: a Regional Manager sees those at their step (admins decide them in the ERP).
    CU.role === 'sub_admin' && CU.zoneId ? pending('stsb_staff_advances', [where('atRole', '==', 'sub_admin')]) : Promise.resolve([])]);
  // Standing in for an absent Regional Manager (js/acting.js): their zone's requests at their step.
  const acts = discountPerson().acting.filter((a) => a.role === 'sub_admin' && a.zoneId && a.zoneId !== CU.zoneId);
  const actQ = (c, a) => getDocs(query(collection(db(), c), where('status', '==', 'pending'), where('zoneId', '==', a.zoneId), where('atRole', '==', 'sub_admin')))
    .then((s) => s.docs.map((d) => ({ id: d.id, ...d.data() }))).catch((e) => { console.warn('[acting]', c, e.code || e.message); return []; });
  for (const a of acts) {
    const [l2, c2, a2] = await Promise.all([actQ(HR_COL.leave, a), actQ(HR_COL.claims, a), actQ('stsb_staff_advances', a)]);
    lv0.push(...l2); cl0.push(...c2); adv0.push(...a2);
  }
  const lv = lv0.filter((r) => _hrTeamMine('leave', r)), cl = cl0.filter((r) => _hrTeamMine('claims', r)), adv = adv0.filter((r) => _hrTeamMine('advance', r));
  _hrTeamRows = { leave: lv, claims: cl, advance: adv };
  const trail = (r) => (r.steps || []).length ? `<div style="font-size:11px;color:var(--tx3);margin-top:3px">🪜 Passed up by ${(r.steps || []).map((x) => escH(x.name || _hrRoleName(x.role))).join(' → ')}</div>` : '';
  const btns = (which, id) => { const r = (_hrTeamRows[which] || []).find((x) => x.id === id) || {}; const next = _hrTeamNext(which, r);
    return `${trail(r)}<div style="display:flex;gap:7px;justify-content:flex-end;margin-top:8px"><button class="btn btn-ghost btn-sm" onclick="decideTeamHr('${which}','${escH(id)}','rejected')">Reject</button><button class="btn btn-primary btn-sm" onclick="decideTeamHr('${which}','${escH(id)}','approved')">${next ? `Approve → ${escH(_hrRoleName(next))}` : 'Approve'}</button></div>`; };
  box.innerHTML = `<div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Requests from your team waiting for approval. Payroll is run in the ERP.</div>
    ${CU.role === 'sub_admin' ? `<div style="display:flex;justify-content:flex-end;margin-bottom:8px"><button class="btn btn-ghost btn-sm" onclick="openMyActing()">🙋 Acting approver while I'm away</button></div>` : ''}
    <div style="font-weight:700;margin:8px 0">🌴 Leave (${lv.length})</div>
    ${lv.map((r) => `<div class="card" style="padding:12px;margin-bottom:8px"><div style="font-weight:700">${escH(r.staffName || '')}</div>
      <div style="font-size:12px;color:var(--tx2)">${escH(HrLeave.LEAVE_TYPES[r.type]?.label || r.type)} · ${r.days} day(s) · ${_hrDates(r)}</div>
      ${r.reason ? `<div style="font-size:12px;color:var(--tx3);margin-top:4px">“${escH(r.reason)}”</div>` : ''}${btns('leave', r.id)}</div>`).join('') || '<div style="color:var(--tx3);font-size:12px;padding:6px 0">Nothing waiting</div>'}
    <div style="font-weight:700;margin:14px 0 8px">🧾 Claims &amp; overtime (${cl.length})</div>
    ${cl.map((c) => `<div class="card" style="padding:12px;margin-bottom:8px"><div style="font-weight:700">${escH(c.staffName || '')}</div>
      <div style="font-size:12px;color:var(--tx2)">${c.kind === 'overtime' ? `Overtime ${c.hours} h · ${escH(HrPayroll.OT_DAY[c.dayType] || '')}` : `${escH(c.claimType || 'Claim')} · ${fmt(c.amount)}`} · ${fmtD(c.date)}</div>
      ${c.description ? `<div style="font-size:12px;color:var(--tx3);margin-top:4px">${escH(c.description)}</div>` : ''}
      ${c.receiptUrl ? `<a href="${escH(c.receiptUrl)}" target="_blank" rel="noopener" style="font-size:12px">📎 Receipt</a>` : ''}${btns('claims', c.id)}</div>`).join('') || '<div style="color:var(--tx3);font-size:12px;padding:6px 0">Nothing waiting</div>'}
    ${adv0.length || CU.role === 'sub_admin' ? `<div style="font-weight:700;margin:14px 0 8px">💵 Advances (${adv.length})</div>
    ${adv.map((a) => `<div class="card" style="padding:12px;margin-bottom:8px"><div style="font-weight:700">${escH(a.staffName || '')}</div>
      <div style="font-size:12px;color:var(--tx2)">${fmt(a.amount)} · repay over ${a.instalments} month(s)</div>
      ${a.reason ? `<div style="font-size:12px;color:var(--tx3);margin-top:4px">“${escH(a.reason)}”</div>` : ''}${btns('advance', a.id)}</div>`).join('') || '<div style="color:var(--tx3);font-size:12px;padding:6px 0">Nothing waiting</div>'}` : ''}`;
}

async function decideTeamHr(which, id, status) {
  let note = '';
  if (status === 'rejected') { note = prompt('Reason (the employee sees it):'); if (note === null) return; }
  const col = which === 'leave' ? HR_COL.leave : which === 'advance' ? 'stsb_staff_advances' : HR_COL.claims;
  const r = (_hrTeamRows[which] || []).find((x) => x.id === id) || {};
  try {
    const { updateDoc, doc } = window.__SF;
    const nowIso = new Date().toISOString();
    const next = status === 'approved' ? _hrTeamNext(which, r) : '';
    if (next) {
      const kind = _hrKindOf(which, r);
      const n = ApprovalMatrix.decide(window._dcCfg || {}, kind, { atRole: r.atRole, steps: r.steps || [] }, _hrAmountOf(kind, r), discountPerson(), true, '', nowIso);
      await updateDoc(doc(db(), col, id), { atRole: n.atRole, steps: n.steps, updatedAt: nowIso });
      showToast(`Above your limit · passed up to ${_hrRoleName(n.atRole)}`, 'success');
      loadMyHr();
      return;
    }
    const patch = { status, note: note || '', decidedAt: nowIso, decidedBy: CU.uid,
      decidedByName: r.atRole && window.ApprovalMatrix ? ApprovalMatrix.actingName(discountPerson(), _hrItem(_hrKindOf(which, r), r)) : CU.name || '' };
    if (which === 'advance') { patch.adminNote = note || ''; delete patch.note; }
    await updateDoc(doc(db(), col, id), patch);
    showToast(status === 'approved' ? 'Approved ✅' : 'Rejected', 'success');
    loadMyHr();
  } catch (e) { showToast('Could not save: ' + e.message, 'error'); }
}

// ── Acting approver (js/acting.js): a Regional Manager away names who
// decides for their zone between two dates (discounts and team requests).
async function openMyActing() {
  const { getDocs, collection, query, where } = window.__SF;
  let staff = [], mine = [];
  try { staff = (await getDocs(collection(db(), 'chatKeys'))).docs.map((d) => ({ uid: d.id, name: d.data().name || d.id, role: d.data().role || '' })).filter((p) => p.uid !== CU.uid).sort((a, b) => a.name.localeCompare(b.name)); } catch (e) { console.warn('[acting] staff', e.code || e.message); }
  try { mine = (await getDocs(query(collection(db(), 'stsb_acting'), where('uid', '==', CU.uid)))).docs.map((d) => ({ id: d.id, ...d.data() })); } catch (e) { console.warn('[acting] mine', e.code || e.message); }
  const now = Date.now(), list = Acting.upcoming(mine, now);
  let el = document.getElementById('mMyActing');
  if (!el) {
    el = document.createElement('div'); el.className = 'moverlay'; el.id = 'mMyActing'; el.style.display = 'none';
    el.innerHTML = `<div class="modal" style="max-width:440px"><div class="mhdr"><div class="mttl">🙋 Acting approver</div><button class="mcls" onclick='closeM("mMyActing")'>✕</button></div><div class="mbody" id="myActBody"></div></div>`;
    document.body.appendChild(el);
  }
  document.getElementById('myActBody').innerHTML = `
    <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">While you are away, your stand-in decides your zone's discounts and team requests with your limit, only between the dates.</div>
    ${list.map((r) => `<div class="card" style="padding:8px;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center"><span style="font-size:13px">${escH(Acting.label(r))}</span><button class="btn btn-ghost btn-xs" onclick="removeMyActing('${escH(r.id)}')">Remove</button></div>`).join('')}
    <div class="fgrp"><label class="flbl">Stand-in</label><select id="myActBy" class="finp"><option value="">Choose…</option>${staff.map((p) => `<option value="${escH(p.uid)}" data-name="${escH(p.name)}">${escH(p.name)}${p.role ? ' · ' + escH(p.role.replace(/_/g, ' ')) : ''}</option>`).join('')}</select></div>
    <div style="display:flex;gap:8px"><div class="fgrp" style="flex:1"><label class="flbl">First day</label><input id="myActFrom" type="date" class="finp" value="${todayStr()}"></div>
      <div class="fgrp" style="flex:1"><label class="flbl">Last day</label><input id="myActTo" type="date" class="finp" value="${todayStr()}"></div></div>
    <div class="fgrp"><label class="flbl">Why</label><input id="myActWhy" class="finp" maxlength="200" placeholder="annual leave"></div>
    <button class="btn btn-primary" style="width:100%" onclick="saveMyActing()">Save</button>`;
  openM('mMyActing');
}
async function saveMyActing() {
  const by = document.getElementById('myActBy').selectedOptions[0];
  const r = Acting.build({ uid: CU.uid, name: CU.name || '', role: 'sub_admin', zoneId: CU.zoneId || '', actingUid: by ? by.value : '', actingName: by ? by.dataset.name : '',
    from: document.getElementById('myActFrom').value, to: document.getElementById('myActTo').value, reason: document.getElementById('myActWhy').value }, { uid: CU.uid, name: CU.name || '' }, todayStr());
  if (r.error) { showToast(r.error, 'warn'); return; }
  try {
    const { setDoc, doc } = window.__SF;
    await setDoc(doc(db(), 'stsb_acting', r.id), r.record);
    showToast('Saved ✅ ' + Acting.label(r.record), 'success');
    closeM('mMyActing');
  } catch (e) { showToast('Could not save: ' + (e.code === 'permission-denied' ? 'that person already stands in for someone else, or the dates are over' : e.message), 'error'); }
}
async function removeMyActing(id) {
  if (!confirm('Remove this stand-in?')) return;
  try { const { deleteDoc, doc } = window.__SF; await deleteDoc(doc(db(), 'stsb_acting', id)); showToast('Removed', 'success'); openMyActing(); }
  catch (e) { showToast('Could not remove: ' + e.message, 'error'); }
}
