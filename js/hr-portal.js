// ═══════════════ ERP PORTAL: HR & PAYROLL PAGES ═══════════════
// Employees, Payroll, Leave, Claims & Overtime and HR Settings in the ERP
// portal (public/portal/index.html → sidebar "HR & Payroll"). Served as
// /vendor/hr-portal.js; the portal hands over its Firestore helpers as
// window.ERP. The calculations live in hr-statutory.js, hr-payroll.js and
// hr-leave.js (tested); this file is screens and saving.
//
// Collections (tenant-prefixed, e.g. stsb_hr_employees):
//   hr_employees/{uid}         employee record (uid = Sales App user, or emp_… for office staff)
//   hr_leave/{id}              leave requests
//   hr_claims/{id}             expense claims (kind 'claim') and overtime (kind 'overtime')
//   hr_payroll/{YYYY-MM}       a month's run: draft → approved (locked) → paid
//   hr_payslips/{YYYY-MM_uid}  one payslip each; staff see their own once approved
//   config/hr                  HR settings
(function () {
  'use strict';
  const X = () => window.ERP;
  const F = () => window.ERP.fs;
  const esc = (v) => window.ERP.esc(v);
  const fmt = (n) => window.ERP.fmt(n);
  const col = (name) => F().collection(X().db(), X().C(name));
  const dref = (name, id) => F().doc(X().db(), X().C(name), id);
  const rootCol = (name) => F().collection(X().db(), name);
  const toast = (m, t) => window.showToast(m, t || 'success');
  const main = () => document.getElementById('mainContent');
  const loading = () => { main().innerHTML = '<div style="text-align:center;padding:40px;color:var(--tx3)">Loading…</div>'; };
  const failed = (e) => { main().innerHTML = `<div style="color:var(--red);padding:20px">Error: ${esc(e.message || e)}</div>`; };
  const by = () => ({ uid: X().uid(), name: (X().user() || {}).name || (X().user() || {}).email || '' });
  const nowIso = () => new Date().toISOString();
  // Today in the company's time zone (also works before the portal has set up window.ERP).
  const today = () => window.LOC.dayStr();
  const ymNow = () => today().slice(0, 7);
  const lastDay = (ym) => `${ym}-${String(new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5, 7), 0)).getUTCDate()).padStart(2, '0')}`;
  const docs = (snap) => (snap && snap.docs ? snap.docs.map((d) => ({ id: d.id, ...d.data() })) : []);
  const none = { docs: [] };
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
  const chk = (id) => { const el = document.getElementById(id); return !!(el && el.checked); };
  const sel = (v, opts) => opts.map(([k, l]) => `<option value="${esc(k)}"${String(v) === String(k) ? ' selected' : ''}>${esc(l)}</option>`).join('');
  const field = (label, html, hint) => `<div class="fgrp"><label class="flbl">${label}</label>${html}${hint ? `<div style="font-size:11px;color:var(--tx3);margin-top:3px">${hint}</div>` : ''}</div>`;
  const inp = (id, v, type = 'text', extra = '') => `<input class="finp" id="${id}" type="${type}" value="${esc(v == null ? '' : v)}" ${extra}>`;
  const small = 'style="padding:4px 10px;font-size:11px"';
  const L = () => window.HrLeave, P = () => window.HrPayroll, S = () => window.HrStatutory;
  // Outside Malaysia: the company's own deduction rules instead of EPF / SOCSO / EIS / PCB.
  const RULES = (cfg) => !!window.HrRules && window.HrRules.usesRules(cfg || window.__hrCfg || {}, window.LOC);
  const MY = () => !RULES();
  // Bands as text: "7500=0, 10000=175, =200" (up to = amount; blank = above the rest)
  const bandsToText = (list, k1, k2) => (list || []).map((b) => `${b[k1] == null || b[k1] === '' ? '' : b[k1]}=${k2.map((k) => b[k] ?? '').filter((x, i) => i === 0 || x !== '').join('/')}`).join(', ');
  const textToBands = (t, k1, k2) => String(t || '').split(/[,;\n]/).map((x) => x.trim()).filter(Boolean).map((x) => {
    const [a, b = ''] = x.split('='); const v = b.split('/');
    const o = { [k1]: a.trim() === '' ? null : num(a) }; k2.forEach((k, i) => { if (v[i] != null && v[i].trim() !== '') o[k] = num(v[i]); }); return o;
  });
  const ROLE = new Proxy({}, { get: (t, r) => (window.StaffRoles ? window.StaffRoles.label(r) : r) });

  function dl(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv' }));
    a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  /** Print an HTML document from a hidden frame (no pop-up needed). */
  function printHtml(html) {
    const f = document.createElement('iframe');
    f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    document.body.appendChild(f);
    f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
    setTimeout(() => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { toast('Printing failed: ' + e.message, 'error'); } setTimeout(() => f.remove(), 60000); }, 300);
  }
  const tabs = (cur, list, onclick) => `<div class="rtabs">${list.map(([k, l]) => `<div class="rtab ${cur === k ? 'active' : ''}" onclick="${onclick}('${k}')">${l}</div>`).join('')}</div>`;

  // ───────── Shared data ─────────
  async function hrConfig(force) {
    if (!force && window.__hrCfg) return window.__hrCfg;
    const [h, c] = await Promise.all([F().getDoc(dref('config', 'hr')).catch(() => null), F().getDoc(dref('config', 'company')).catch(() => null)]);
    const hr = h && h.exists() ? h.data() : {};
    const co = c && c.exists() ? c.data() : {};
    window.__hrCfg = {
      ...hr,
      company: {
        name: co.name || '', reg: co.regNo || '',
        address: [co.addr1, co.addr2, co.postcode, co.city, co.state].filter(Boolean).join(', '),
        eNo: (hr.employer || {}).eNo || '',
      },
    };
    return window.__hrCfg;
  }
  const policy = (cfg) => L().policyOf((cfg || {}).leavePolicy);

  async function employees() {
    return docs(await F().getDocs(col('hr_employees')).catch(() => none)).map((e) => ({ ...e, uid: e.id }))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }
  /** Sales App / ERP staff accounts by uid. */
  async function staffUsers() {
    const [a, b] = await Promise.all([F().getDocs(rootCol('users')).catch(() => none), F().getDocs(col('users')).catch(() => none)]);
    const out = {};
    [...a.docs, ...b.docs].forEach((d) => {
      const v = d.data();
      if (!v || v.role === 'customer' || v.portalUser) return;
      out[d.id] = { ...(out[d.id] || {}), ...v, uid: d.id };
    });
    return out;
  }
  const _liveUser = (u) => u.active !== false && !['inactive', 'disabled', 'deleted'].includes(u.status);
  const empName = (uid) => ((window.__hrEmps || []).find((e) => e.uid === uid) || {}).name || uid;

  // ═══════════════ EMPLOYEES ═══════════════
  window.__hrEmpTab = window.__hrEmpTab || 'active';
  async function hrEmployees() {
    loading();
    try {
      const [emps, users] = await Promise.all([employees(), staffUsers()]);
      window.__hrEmps = emps; window.__hrUsers = users;
      const missing = Object.values(users).filter((u) => _liveUser(u) && !emps.find((e) => e.uid === u.uid));
      const tab = window.__hrEmpTab;
      const active = emps.filter((e) => e.status !== 'left');
      const shown = tab === 'left' ? emps.filter((e) => e.status === 'left') : tab === 'missing' ? [] : active;
      const gaps = (e) => [!e.ic && (MY() ? 'IC' : LOC.idLabel.split(' ')[0]), !num((e.pay || {}).rate) && 'pay', e.payMethod !== 'cash' && !(e.bank || {}).account && 'bank', !e.joinDate && 'join date', !e.dob && 'birth date'].filter(Boolean);
      const monthly = active.reduce((s, e) => s + ((e.pay || {}).type === 'daily' ? num(e.pay.rate) * 26 : num((e.pay || {}).rate)) + ((e.pay || {}).allowances || []).reduce((t, a) => t + num(a.amount) * (a.per === 'day' ? 26 : 1), 0), 0);
      let body;
      if (tab === 'missing') {
        body = `<table id="hrEmpTbl"><thead><tr><th>Staff account</th><th>Role</th><th>Email</th><th>Pay in Sales App</th><th></th></tr></thead><tbody>${
          missing.map((u) => `<tr><td><strong>${esc(u.name || u.email || u.uid)}</strong></td><td>${esc(ROLE[u.role] || u.role || '')}</td><td style="font-size:12px">${esc(u.email || '')}</td>
            <td style="font-size:12px">${u.pay && u.pay.rate ? `${esc(u.pay.type)} ${fmt(u.pay.rate)}` : '—'}</td>
            <td><button class="btn btn-primary" ${small} onclick="hrEditEmp('${esc(u.uid)}')">Set up</button></td></tr>`).join('')
          || '<tr><td colspan="5" style="text-align:center;color:var(--tx3);padding:30px">Every staff account has an employee record</td></tr>'}</tbody></table>`;
      } else {
        body = `<table id="hrEmpTbl"><thead><tr><th>Staff no</th><th>Name</th><th>Position</th><th>Joined</th><th>Pay</th><th>Paid by</th><th>Statutory</th><th></th></tr></thead><tbody>${
          shown.map((e) => { const g = gaps(e); const p = e.pay || {};
            return `<tr><td style="font-family:'DM Mono',monospace;font-size:11px">${esc(e.staffNo || '—')}</td>
              <td><strong>${esc(e.name)}</strong><div style="font-size:10px;color:var(--tx3)">${esc(e.department || '')}</div></td>
              <td>${esc(e.position || '—')}</td><td style="font-size:12px">${esc(e.joinDate || '—')}</td>
              <td>${p.rate ? `${fmt(p.rate)}<span style="font-size:10px;color:var(--tx3)"> /${p.type === 'daily' ? 'day' : 'month'}</span>` : '<span class="badge badge-yellow">not set</span>'}</td>
              <td>${e.payMethod === 'cash' ? 'Cash' : esc((e.bank || {}).name || 'Bank')}</td>
              <td style="font-size:11px">${e.citizenship === 'foreign' ? 'Foreign · ' : ''}${g.length ? `<span class="badge badge-yellow" title="Missing: ${esc(g.join(', '))}">missing ${esc(g.join(', '))}</span>` : '<span class="badge badge-green">complete</span>'}</td>
              <td style="white-space:nowrap"><button class="btn btn-ghost" ${small} onclick="hrEditEmp('${esc(e.uid)}')">✏️ Edit</button></td></tr>`; }).join('')
          || `<tr><td colspan="8" style="text-align:center;color:var(--tx3);padding:30px">${tab === 'left' ? 'Nobody has left' : 'No employees yet — use “Import staff” to bring in your Sales App staff'}</td></tr>`}</tbody></table>`;
      }
      main().innerHTML = `
        <div class="pbar"><div><div class="page-title">Employees</div><div class="page-sub">Staff records, pay, bank and statutory details used by payroll</div></div>
          <div class="srch-bar"><input class="srch-inp" placeholder="Search name, staff no…" oninput="filterTable(this,'hrEmpTbl')"></div></div>
        <div class="kpi-grid">
          <div class="kpi" style="--kpi-color:var(--blu)"><div class="kpi-ico">👥</div><div class="kpi-val">${active.length}</div><div class="kpi-lbl">Active employees</div></div>
          <div class="kpi" style="--kpi-color:var(--grn)"><div class="kpi-ico">💰</div><div class="kpi-val">${fmt(monthly)}</div><div class="kpi-lbl">Basic + allowances a month (about)</div></div>
          <div class="kpi" style="--kpi-color:var(--ylw)" onclick="hrEmpTab('missing')"><div class="kpi-ico">🧩</div><div class="kpi-val">${missing.length}</div><div class="kpi-lbl">Staff accounts not set up</div></div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button class="btn btn-primary" onclick="hrEditEmp('')">+ Add employee</button>
          ${missing.length ? `<button class="btn btn-ghost" onclick="hrImportStaff()">⬇️ Import staff (${missing.length})</button>` : ''}
          <button class="btn btn-ghost" onclick="hrExportEmps()">📥 Export CSV</button>
        </div>
        ${tabs(tab, [['active', `Active (${active.length})`], ['missing', `Not set up (${missing.length})`], ['left', `Left (${emps.length - active.length})`]], 'hrEmpTab')}
        <div class="card"><div class="twrap">${body}</div></div>`;
    } catch (e) { failed(e); }
  }
  window.hrEmpTab = (t) => { window.__hrEmpTab = t; hrEmployees(); };

  /** A new employee record from a staff account (pay from the Sales App's pay settings). */
  function fromUser(u) {
    const pay = u.pay || {};
    return {
      name: u.name || u.email || '', email: u.email || '', phone: u.phone || '',
      position: ROLE[u.role] || u.role || '', department: ['delivery_man', 'driver', 'dic'].includes(u.role) ? 'Distribution' : u.role === 'sales_rep' ? 'Sales' : u.role === 'cashier' ? 'Finance' : u.role === 'sub_admin' ? 'Management' : '',
      joinDate: u.joinDate || '', status: 'active', citizenship: 'citizen',
      pay: { type: pay.type === 'daily' ? 'daily' : 'monthly', rate: num(pay.rate), normalHours: 8,
        allowances: num(pay.allowance) ? [{ label: 'Allowance', amount: num(pay.allowance), epf: true, socso: true, pcb: true }] : [] },
      payMethod: 'bank', bank: {}, epf: {}, tax: { resident: true, marital: 'single', children: 0 },
      zoneId: u.zoneId || null,
    };
  }

  window.hrImportStaff = async function () {
    const users = window.__hrUsers || {};
    const emps = window.__hrEmps || [];
    const missing = Object.values(users).filter((u) => _liveUser(u) && !emps.find((e) => e.uid === u.uid));
    if (!missing.length) return;
    if (!confirm(`Create employee records for ${missing.length} staff account(s)? Their pay settings from the Sales App are copied; fill in IC, bank and statutory details after.`)) return;
    try {
      const b = F().writeBatch(X().db());
      missing.forEach((u, i) => b.set(dref('hr_employees', u.uid), { ...fromUser(u), staffNo: '', createdAt: nowIso(), createdBy: by().uid }));
      await b.commit();
      toast(`${missing.length} employee(s) added ✓`); window.__hrEmpTab = 'active'; hrEmployees();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  window.hrExportEmps = function () {
    const rows = (window.__hrEmps || []).map((e) => [e.staffNo, e.name, e.ic, e.citizenship, e.dob, e.gender, e.position, e.department, e.joinDate, e.leaveDate, e.status,
      (e.pay || {}).type, (e.pay || {}).rate, e.payMethod, (e.bank || {}).name, (e.bank || {}).account, (e.epf || {}).no, e.socsoNo, (e.tax || {}).no, e.phone, e.email]);
    dl(`employees-${today()}.csv`, P().csv([['Staff no', 'Name', 'IC / Passport', 'Citizenship', 'Date of birth', 'Gender', 'Position', 'Department', 'Joined', 'Left', 'Status',
      'Pay type', 'Rate', 'Paid by', 'Bank', 'Account', 'EPF no', 'SOCSO no', 'Tax no', 'Phone', 'Email'], ...rows]));
  };

  // Employee editor
  // Common allowances: name → suggested treatment. Travel / fuel for work is
  // not EPF or SOCSO wages and is tax-exempt up to RM6,000 a year; meals and
  // housing are normally taxable wages. Untick if your case differs.
  const ALW_PRESETS = {
    'Food allowance': { per: 'day', amount: 10, epf: true, socso: true, pcb: true },
    'Motor fuel allowance': { per: 'day', epf: false, socso: false, pcb: false },
    'House rent allowance': { per: 'month', epf: true, socso: true, pcb: true },
  };
  const alwRow = (a = {}) => `<div class="hr-alw" style="display:grid;grid-template-columns:1.4fr .7fr .9fr auto auto auto auto;gap:6px;align-items:center;margin-bottom:6px">
    <input class="finp" placeholder="Allowance name" list="hrAlwNames" value="${esc(a.label || '')}" onchange="hrAlwPreset(this)"><input class="finp" type="number" step="0.01" min="0" placeholder="RM" value="${esc(a.amount || '')}">
    <select class="finp">${sel(a.per === 'day' ? 'day' : 'month', [['month', 'a month'], ['day', 'a day worked']])}</select>
    <label style="font-size:11px" title="${MY() ? 'EPF wages' : 'Counts for contributions worked out on wages'}"><input type="checkbox" ${a.epf !== false ? 'checked' : ''}> ${MY() ? 'EPF' : 'Contrib.'}</label>
    <label style="font-size:11px;${MY() ? '' : 'display:none'}"><input type="checkbox" ${a.socso !== false ? 'checked' : ''}> SOCSO</label>
    <label style="font-size:11px"><input type="checkbox" ${a.pcb !== false ? 'checked' : ''}> Tax</label>
    <button class="btn btn-ghost" style="padding:2px 8px" onclick="this.parentElement.remove()">✕</button></div>`;
  window.hrAlwPreset = (inputEl) => {
    const p = ALW_PRESETS[inputEl.value.trim()]; if (!p) return;
    const row = inputEl.parentElement, i = row.querySelectorAll('input');
    if (p.amount && !i[1].value) i[1].value = p.amount;
    row.querySelector('select').value = p.per;
    i[2].checked = p.epf; i[3].checked = p.socso; i[4].checked = p.pcb;
  };
  window.hrAddAlw = () => document.getElementById('hrAlwList').insertAdjacentHTML('beforeend', alwRow({}));
  // Employee documents (Firebase Storage hr_docs/{employee}/…; list kept on the employee)
  window.hrDocUpload = async () => {
    const id = window.__hrEditId; const f = document.getElementById('hrDocFile')?.files[0];
    if (!id || !f) { toast('Choose a file first', 'error'); return; }
    if (f.size > 10 * 1024 * 1024) { toast('Up to 10 MB', 'error'); return; }
    const safe = f.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(-80);
    const path = `hr_docs/${id}/${Date.now()}_${safe}`;
    try {
      await window.ERP.storage.put(path, f);
      const e = (await F().getDoc(dref('hr_employees', id))).data() || {};
      const docs = [...(e.docs || []), { name: f.name.slice(0, 120), path, type: document.getElementById('hrDocType').value, size: f.size, at: nowIso(), by: by().uid }];
      await F().updateDoc(dref('hr_employees', id), { docs });
      (window.__hrEmps || []).forEach((x) => { if (x.uid === id) x.docs = docs; });
      toast('Document saved ✓', 'success'); window.hrEditEmp(id); setTimeout(() => window.hrEmpSec('docs'), 50);
    } catch (err) { toast('Could not upload: ' + err.message, 'error'); }
  };
  window.hrDocOpen = async (i) => {
    const e = (window.__hrEmps || []).find((x) => x.uid === window.__hrEditId) || {};
    const d = (e.docs || [])[i]; if (!d) return;
    try { window.open(await window.ERP.storage.url(d.path), '_blank', 'noopener'); } catch (err) { toast('Could not open: ' + err.message, 'error'); }
  };
  window.hrDocRemove = async (i) => {
    const id = window.__hrEditId; const e = (window.__hrEmps || []).find((x) => x.uid === id) || {};
    const d = (e.docs || [])[i]; if (!d || !confirm(`Delete ${d.name}?`)) return;
    try {
      await window.ERP.storage.del(d.path).catch(() => {});
      const docs = (e.docs || []).filter((_, k) => k !== i);
      await F().updateDoc(dref('hr_employees', id), { docs }); e.docs = docs;
      window.hrEditEmp(id); setTimeout(() => window.hrEmpSec('docs'), 50);
    } catch (err) { toast('Error: ' + err.message, 'error'); }
  };
  window.hrEmpSec = (k) => {
    document.querySelectorAll('#mHrEmp .hr-sec').forEach((s) => { s.style.display = s.dataset.sec === k ? '' : 'none'; });
    document.querySelectorAll('#mHrEmp .hr-sectab').forEach((s) => s.classList.toggle('active', s.dataset.sec === k));
  };

  window.hrEditEmp = async function (id) {
    const cfg = await hrConfig();
    const users = window.__hrUsers || await staffUsers();
    let e = (window.__hrEmps || []).find((x) => x.uid === id);
    const isNew = !e;
    if (!e) e = id && users[id] ? fromUser(users[id]) : { status: 'active', citizenship: 'citizen', pay: { type: 'monthly', normalHours: 8, allowances: [] }, payMethod: 'bank', tax: { resident: true, marital: 'single' } };
    const p = e.pay || {}, t = e.tax || {}, ep = e.epf || {}, bk = e.bank || {}, cm = p.commission || {}, pe = e.prevEmployer || {};
    const free = Object.values(users).filter((u) => !(window.__hrEmps || []).find((x) => x.uid === u.uid));
    window.__hrEditId = id || '';
    const yr = Number(today().slice(0, 4));
    const rulesMode = RULES(cfg);
    const secs = [['personal', 'Personal'], ['job', 'Job'], ['pay', 'Pay'], ['bank', 'Bank'], ['statutory', rulesMode ? 'Deductions' : 'EPF / SOCSO / Tax'], ['leave', 'Leave'], ['docs', 'Documents']];
    const ruleList = ((cfg.rules || {}).contributions || []).filter((c) => !c.off);
    const ex = e.exempt || [];
    const body = `
      <div class="rtabs" style="margin-bottom:12px">${secs.map(([k, l], i) => `<div class="rtab hr-sectab ${i ? '' : 'active'}" data-sec="${k}" onclick="hrEmpSec('${k}')">${l}</div>`).join('')}</div>
      <div class="hr-sec" data-sec="personal">
        ${isNew && !id ? field('Staff account', `<select class="finp" id="hrEUser"><option value="">— Office staff (no Sales App account) —</option>${free.map((u) => `<option value="${esc(u.uid)}">${esc(u.name || u.email)} · ${esc(ROLE[u.role] || u.role || '')}</option>`).join('')}</select>`, 'Link to a Sales App account so their attendance, leave and claims come in automatically.') : ''}
        <div class="frow">${field('Full name (as in IC) *', inp('hrEName', e.name))}${field('Staff no', inp('hrEStaffNo', e.staffNo))}</div>
        <div class="frow">${field(MY() ? 'IC / Passport no' : `${esc(LOC.idLabel)} no`, inp('hrEIc', e.ic, 'text', MY() ? 'placeholder="900101-10-1234"' : ''))}${field('Citizenship', `<select class="finp" id="hrECit">${sel(e.citizenship || 'citizen', [['citizen', MY() ? 'Malaysian' : `Citizen${LOC.name ? ' of ' + esc(LOC.name) : ''}`], ['pr', 'Permanent resident'], ['foreign', 'Foreign worker']])}</select>`)}</div>
        <div class="frow">${field('Date of birth', inp('hrEDob', e.dob, 'date'))}${field('Gender', `<select class="finp" id="hrEGender">${sel(e.gender || '', [['', '—'], ['male', 'Male'], ['female', 'Female']])}</select>`)}</div>
        <div class="frow">${field('Phone', inp('hrEPhone', e.phone))}${field('Email', inp('hrEEmail', e.email, 'email'))}</div>
        ${field('Address', inp('hrEAddr', e.address))}
        <div class="frow">${field('Emergency contact', inp('hrEEmName', (e.emergency || {}).name))}${field('Emergency phone', inp('hrEEmPhone', (e.emergency || {}).phone))}</div>
      </div>
      <div class="hr-sec" data-sec="job" style="display:none">
        <div class="frow">${field('Position', inp('hrEPos', e.position))}${field('Department', inp('hrEDept', e.department))}</div>
        <div class="frow">${field('Joined on', inp('hrEJoin', e.joinDate, 'date'))}${field('Employment', `<select class="finp" id="hrEType">${sel(e.employmentType || 'permanent', [['permanent', 'Permanent'], ['contract', 'Contract'], ['probation', 'Probation'], ['part_time', 'Part time']])}</select>`)}</div>
        <div class="frow">${field('Status', `<select class="finp" id="hrEStatus">${sel(e.status || 'active', [['active', 'Working'], ['notice', 'Serving notice'], ['left', 'Left']])}</select>`)}${field('Last working day (serving notice or left)', inp('hrELeave', e.leaveDate, 'date'))}</div>
        <div class="frow">${field('Leaving: how', `<select class="finp" id="hrEExitType">${sel((e.exit || {}).type || 'resigned', [['resigned', 'Resigned'], ['terminated', 'Ended by the company'], ['contract_end', 'End of contract'], ['retired', 'Retired'], ['other', 'Other']])}</select>`)}${field('Notice given on', inp('hrENotice', (e.exit || {}).noticeDate, 'date'))}</div>
        ${field('Reason / notes (if leaving)', inp('hrEExitWhy', (e.exit || {}).reason))}
      </div>
      <div class="hr-sec" data-sec="docs" style="display:none">
        ${window.__hrEditId ? `<div style="font-size:12px;color:var(--tx3);margin-bottom:8px">Contracts, IC / passport copies, certificates, warning letters, resignation letters… (PDF or photo, up to 10 MB). Only HR and the owner can open them.</div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap"><select class="finp" id="hrDocType" style="width:auto">${sel('contract', [['contract', 'Contract'], ['id', 'IC / passport'], ['certificate', 'Certificate'], ['letter', 'Letter'], ['resignation', 'Resignation letter'], ['other', 'Other']])}</select>
            <input type="file" id="hrDocFile" accept="application/pdf,image/*" style="font-size:12px"><button class="btn btn-ghost" type="button" onclick="hrDocUpload()">⬆️ Upload</button></div>
          <div id="hrDocList">${(e.docs || []).map((d, i) => `<div style="display:flex;gap:8px;align-items:center;padding:6px 0;border-bottom:1px solid var(--bdr);font-size:12px"><span class="badge badge-gray">${esc(d.type || '')}</span><span style="flex:1">${esc(d.name)}</span><span style="color:var(--tx3)">${esc(String(d.at || '').slice(0, 10))}</span><button class="btn btn-ghost" type="button" style="padding:2px 8px;font-size:11px" onclick="hrDocOpen(${i})">Open</button><button class="btn btn-danger" type="button" style="padding:2px 8px;font-size:11px" onclick="hrDocRemove(${i})">✕</button></div>`).join('') || '<div style="font-size:12px;color:var(--tx3)">No documents yet.</div>'}</div>`
          : '<div style="font-size:12px;color:var(--tx3)">Save the employee first, then add documents here.</div>'}
      </div>
      <div class="hr-sec" data-sec="pay" style="display:none">
        <div class="frow">${field('Paid', `<select class="finp" id="hrEPayType" onchange="hrPayPreview()">${sel(p.type || 'monthly', [['monthly', 'Monthly salary'], ['daily', 'Daily rate']])}</select>`)}${field('Rate (RM)', inp('hrERate', p.rate || '', 'number', 'step="0.01" min="0" oninput="hrPayPreview()"'), 'Basic salary a month, or pay a day.')}</div>
        <div id="hrPayCalc" style="background:var(--bg3);border:1px solid var(--bdr);border-radius:8px;padding:10px 12px;font-size:12px;margin-bottom:12px"></div>
        <div class="frow">${field('Working on Sunday / rest day', `<select class="finp" id="hrESunMode" onchange="hrPayPreview()">${sel((p.sundayPay || {}).mode === 'days' ? 'days' + ((p.sundayPay || {}).mult || 1) : ((p.sundayPay || {}).mode || 'none'), [['none', 'No extra pay'], ['days1', '1 day\'s pay for each Sunday'], ['days1.5', '1½ days\' pay for each Sunday'], ['days2', '2 days\' pay for each Sunday (Employment Act)'], ['fixed', 'A fixed amount for each Sunday']])}</select>`, 'Sundays are not working days: not counted for salary or per-day allowances. Choose extra pay here if you pay for Sunday work.')}${field('Fixed RM for each Sunday', inp('hrESunAmt', (p.sundayPay || {}).amount || '', 'number', 'step="0.01" min="0" oninput="hrPayPreview()"'))}</div>
        ${field('Normal working hours a day', inp('hrEHours', p.normalHours || 8, 'number', 'step="0.5" min="1" max="12" oninput="hrPayPreview()"'), 'For overtime: hourly rate = (monthly ÷ 26) ÷ these hours.')}
        <div class="flbl" style="margin:10px 0 6px">Allowances</div>
        <datalist id="hrAlwNames">${Object.keys(ALW_PRESETS).map((k) => `<option value="${esc(k)}">`).join('')}</datalist>
        <div id="hrAlwList">${(p.allowances || []).map(alwRow).join('')}</div>
        <button class="btn btn-ghost" ${small} onclick="hrAddAlw()">+ Allowance</button>
        <div style="font-size:11px;color:var(--tx3);margin-top:4px">“A day worked” pays the rate × days with attendance that month (e.g. food RM10 a day). Untick EPF / SOCSO / Tax for allowances that are exempt (e.g. fuel or travel for work duties).</div>
        <div class="flbl" style="margin:14px 0 6px">Sales commission</div>
        <div class="frow">${field('Based on', `<select class="finp" id="hrECmBasis">${sel(cm.basis || '', [['', 'No commission'], ['sales', 'Sales (orders taken)'], ['delivered', 'Delivered sales'], ['collected', 'Payments collected']])}</select>`)}${field('Rate %', inp('hrECmPct', cm.pct || '', 'number', 'step="0.01" min="0"'))}</div>
        ${field('Higher rates (optional)', inp('hrECmSlabs', (cm.slabs || []).map((s) => `${s.from}=${s.pct}`).join(', '), 'text', 'placeholder="20000=1.5, 50000=2"'), 'From this monthly amount = this %. The highest one reached applies to the whole amount.')}
      </div>
      <div class="hr-sec" data-sec="bank" style="display:none">
        ${field('Pay by', `<select class="finp" id="hrEPayBy">${sel(e.payMethod || 'bank', [['bank', 'Bank transfer'], ['cash', 'Cash']])}</select>`)}
        <div class="frow">${field('Bank', inp('hrEBank', bk.name, 'text', 'placeholder="Maybank"'))}${field('Account no', inp('hrEAcc', bk.account))}</div>
        ${field('Account holder (if different)', inp('hrEHolder', bk.holder))}
      </div>
      ${rulesMode ? `<div class="hr-sec" data-sec="statutory" style="display:none">
        <div class="frow">${field('Income tax no', inp('hrETaxNo', t.no))}${field('Contribution member no (optional)', inp('hrEMemNo', e.memberNo))}</div>
        <div class="flbl" style="margin:8px 0 6px">Deductions that apply to this employee</div>
        ${ruleList.map((c) => `<label style="font-size:12px;display:block;margin-bottom:6px"><input type="checkbox" class="hrERule" value="${esc(c.id)}" ${ex.includes(c.id) ? '' : 'checked'}> ${esc(c.name)}</label>`).join('')}
        ${(cfg.rules || {}).tax ? `<label style="font-size:12px;display:block;margin-bottom:6px"><input type="checkbox" class="hrERule" value="tax" ${ex.includes('tax') ? '' : 'checked'}> ${esc(cfg.rules.tax.name || 'Income tax')}</label>` : ''}
        ${ruleList.length || (cfg.rules || {}).tax ? '' : '<div style="font-size:12px;color:var(--tx3)">No deduction rules yet: set them in HR Settings → Deductions.</div>'}
        <div style="font-size:11px;color:var(--tx3);margin-top:6px">Untick what this person is not covered by. Age and citizenship limits in the rules apply by themselves.</div>
      </div>` : `<div class="hr-sec" data-sec="statutory" style="display:none">
        <div class="frow">${field('EPF member no', inp('hrEEpfNo', ep.no))}${field('Employee EPF rate (optional)', inp('hrEEpfEe', ep.eeRate || '', 'number', 'step="0.5" min="0" placeholder="11"'), 'Only if the employee chose to pay more than the standard rate.')}</div>
        <label style="font-size:12px;display:block;margin-bottom:10px"><input type="checkbox" id="hrEEpfExempt" ${ep.exempt ? 'checked' : ''}> Not an EPF member (exempt)</label>
        <div class="frow">${field('SOCSO no', inp('hrESocsoNo', e.socsoNo))}${field('SOCSO category', `<select class="finp" id="hrESocsoCat">${sel(e.socsoCategory || 'auto', [['auto', 'Automatic (by age / citizenship)'], ['1', 'Category 1 — injury + invalidity'], ['2', 'Category 2 — injury only'], ['none', 'Not covered']])}</select>`)}</div>
        ${field('EIS', `<select class="finp" id="hrEEis">${sel(e.eis === true ? 'yes' : e.eis === false ? 'no' : (e.eis || 'auto'), [['auto', 'Automatic (18 – 59, not foreign)'], ['yes', 'Always'], ['no', 'Never']])}</select>`)}
        <div class="flbl" style="margin:12px 0 6px">Income tax (PCB) — from the employee's Form TP1</div>
        <div class="frow">${field('Income tax no', inp('hrETaxNo', t.no, 'text', 'placeholder="IG 12345678090"'))}${field('Tax resident', `<select class="finp" id="hrERes">${sel(t.resident === false ? 'no' : 'yes', [['yes', 'Resident (182+ days in Malaysia)'], ['no', 'Non-resident (30% flat)']])}</select>`)}</div>
        <div class="frow">${field('Marital status', `<select class="finp" id="hrEMar">${sel(t.marital || 'single', [['single', 'Single'], ['married', 'Married'], ['divorced', 'Divorced'], ['widowed', 'Widowed']])}</select>`)}${field('Spouse working?', `<select class="finp" id="hrESpW">${sel(t.spouseWorking ? 'yes' : 'no', [['no', 'No (claims spouse relief)'], ['yes', 'Yes']])}</select>`)}</div>
        <div class="frow">${field('Qualifying children', inp('hrEKids', t.children || 0, 'number', 'min="0" step="1"'), 'Count each child as LHDN does: under 18 = 1; studying 18+ (diploma and above) = 4; disabled = 4 (or 8 if studying).')}${field('Zakat a month (RM)', inp('hrEZakat', t.zakat || '', 'number', 'min="0" step="0.01"'))}</div>
        <div class="frow"><label style="font-size:12px"><input type="checkbox" id="hrEDis" ${t.disabled ? 'checked' : ''}> Employee is disabled (OKU)</label><label style="font-size:12px"><input type="checkbox" id="hrESpDis" ${t.spouseDisabled ? 'checked' : ''}> Spouse is disabled</label></div>
        ${field('Other TP1 reliefs a month (RM)', inp('hrELp', t.lp || '', 'number', 'min="0" step="0.01"'), 'Insurance, medical, lifestyle etc. the employee declared on Form TP1, spread per month.')}
        <div class="flbl" style="margin:12px 0 2px">Paid earlier this year, outside this payroll</div>
        <div style="font-size:11px;color:var(--tx3);margin-bottom:6px">From a previous employer (Form TP3), or what you paid this person before you started using this payroll. PCB needs it to spread the year's tax correctly.</div>
        <div class="frow">${field('Pay received', inp('hrEPrevY', pe.Y || '', 'number', 'min="0" step="0.01"'))}${field('EPF paid', inp('hrEPrevK', pe.K || '', 'number', 'min="0" step="0.01"'))}</div>
        <div class="frow">${field('PCB paid', inp('hrEPrevX', pe.X || '', 'number', 'min="0" step="0.01"'))}${field('Zakat paid', inp('hrEPrevZ', pe.Z || '', 'number', 'min="0" step="0.01"'))}</div>
        <div class="frow">${field('Year of these figures', inp('hrEPrevYear', pe.year || yr, 'number'))}<div></div></div>
      </div>`}
      <div class="hr-sec" data-sec="leave" style="display:none">
        <div id="hrEmpLeave" style="font-size:12px;color:var(--tx3)">Loading leave…</div>
        ${field(`Annual leave carried into ${yr} (optional)`, inp('hrECarry', (e.carryForward || {})[yr] ?? '', 'number', 'min="0" step="0.5"'), `Blank = worked out from last year (up to ${policy(cfg).carryForwardMax} days).`)}
      </div>`;
    X().modal('mHrEmp', `👤 ${isNew ? 'New employee' : esc(e.name)}`, body,
      `<button class="btn btn-ghost" onclick="closeModal('mHrEmp')">Cancel</button><button class="btn btn-primary" onclick="hrSaveEmp()">💾 Save</button>`, true);
    window.hrPayPreview();
    const u = document.getElementById('hrEUser');
    if (u) u.onchange = () => { const x = users[u.value]; if (x) { const f = fromUser(x); document.getElementById('hrEName').value = f.name; document.getElementById('hrEPhone').value = f.phone; document.getElementById('hrEEmail').value = f.email; document.getElementById('hrEPos').value = f.position; document.getElementById('hrERate').value = f.pay.rate || ''; } };
    if (id) {
      const reqs = docs(await F().getDocs(F().query(col('hr_leave'), F().where('uid', '==', id))).catch(() => none));
      const b = L().balances({ ...e, uid: id }, reqs, yr, policy(cfg));
      const el = document.getElementById('hrEmpLeave');
      if (el) el.innerHTML = `<table style="width:100%;margin-bottom:12px"><thead><tr><th>Leave ${yr}</th><th>Entitled</th><th>Carried</th><th>Taken</th><th>Pending</th><th>Left</th></tr></thead><tbody>${
        Object.entries(b).filter(([k, v]) => v.entitled || v.taken || v.pending).map(([k, v]) => `<tr><td>${esc(L().LEAVE_TYPES[k].label)}</td><td>${v.entitled ?? '—'}</td><td>${v.carried || ''}</td><td>${v.taken}</td><td>${v.pending || ''}</td><td><strong>${v.balance ?? '—'}</strong></td></tr>`).join('')}</tbody></table>`;
    } else { const el = document.getElementById('hrEmpLeave'); if (el) el.textContent = 'Balances show once the employee is saved.'; }
  };

  /** The Sunday pay choice in the employee form. */
  const sundayPayOf = () => {
    const m = val('hrESunMode') || 'none';
    if (m === 'fixed') return { mode: 'fixed', amount: num(val('hrESunAmt')) };
    if (m.startsWith('days')) return { mode: 'days', mult: num(m.slice(4)) || 1 };
    return { mode: 'none' };
  };

  /** Live breakdown of the salary typed in: this month's working days, day rate, hourly OT rate. */
  window.hrPayPreview = function () {
    const box = document.getElementById('hrPayCalc'); if (!box) return;
    const cfg = window.__hrCfg || {};
    const month = ymNow();
    const pay = { type: val('hrEPayType'), rate: num(val('hrERate')), normalHours: num(val('hrEHours')) || 8, sundayPay: sundayPayOf() };
    const amtField = document.getElementById('hrESunAmt');
    if (amtField) amtField.closest('.fgrp').style.display = pay.sundayPay.mode === 'fixed' ? '' : 'none';
    if (!pay.rate) { box.innerHTML = '<span style="color:var(--tx3)">Enter the rate to see the salary worked out.</span>'; return; }
    const v = P().payPreview(pay, month, cfg);
    const sun = P().restDayExtra(pay, 1, month, cfg).amount;
    const ml = P().monthLabel(month);
    box.innerHTML = pay.type === 'daily'
      ? `<strong>${esc(ml)}:</strong> ${v.workDays} working days (Sundays not counted) × ${fmt(pay.rate)} = <strong>${fmt(v.basic)}</strong> if present every working day.
         <div style="color:var(--tx3);margin-top:3px">Overtime hourly rate: ${fmt(v.hourly)} · Sunday work: ${sun ? fmt(sun) + ' a Sunday' : 'no extra pay'}</div>`
      : `<strong>${esc(ml)}:</strong> basic salary <strong>${fmt(pay.rate)}</strong> a month, paid in full whether the month has ${v.workDays} or any other number of working days (Sundays not counted). Day rate = salary ÷ ${v.divisor} = <strong>${fmt(v.dayRate)}</strong>.
         <div style="color:var(--tx3);margin-top:3px">One day of unpaid leave takes off ${fmt(v.dayRate)} · overtime hourly rate ${fmt(v.hourly)} (salary ÷ 26 ÷ ${pay.normalHours} h, Employment Act) · Sunday work: ${sun ? fmt(sun) + ' a Sunday' : 'no extra pay'}</div>`;
  };

  window.hrSaveEmp = async function () {
    const name = val('hrEName').trim();
    if (!name) { toast('Name is required', 'error'); window.hrEmpSec('personal'); return; }
    let id = window.__hrEditId || val('hrEUser') || '';
    if (!id) id = 'emp_' + Math.random().toString(36).slice(2, 10);
    const old = (window.__hrEmps || []).find((x) => x.uid === id) || {};
    const slabs = val('hrECmSlabs').split(/[,;]/).map((s) => s.split('=').map((x) => x.trim())).filter((x) => x.length === 2 && num(x[0]) > 0 && num(x[1]) >= 0).map(([f, p]) => ({ from: num(f), pct: num(p) }));
    const alw = [...document.querySelectorAll('#hrAlwList .hr-alw')].map((r) => { const i = r.querySelectorAll('input'); return { label: i[0].value.trim() || 'Allowance', amount: num(i[1].value), per: r.querySelector('select').value === 'day' ? 'day' : 'month', epf: i[2].checked, socso: i[3].checked, pcb: i[4].checked }; }).filter((a) => a.amount > 0);
    const yr = Number(today().slice(0, 4));
    const carry = { ...(old.carryForward || {}) };
    if (val('hrECarry') === '') delete carry[yr]; else carry[yr] = num(val('hrECarry'));
    const eis = val('hrEEis');
    const rulesMode = !document.getElementById('hrEEpfNo');
    const data = {
      ...old,
      name, staffNo: val('hrEStaffNo').trim(), ic: val('hrEIc').trim(), citizenship: val('hrECit'), dob: val('hrEDob'), gender: val('hrEGender'),
      phone: val('hrEPhone').trim(), email: val('hrEEmail').trim(), address: val('hrEAddr').trim(),
      emergency: { name: val('hrEEmName').trim(), phone: val('hrEEmPhone').trim() },
      position: val('hrEPos').trim(), department: val('hrEDept').trim(), joinDate: val('hrEJoin'), employmentType: val('hrEType'),
      status: val('hrEStatus'), leaveDate: val('hrELeave'),
      exit: val('hrEStatus') === 'active' ? null : { type: val('hrEExitType'), reason: val('hrEExitWhy').trim(), noticeDate: val('hrENotice'), recordedAt: (old.exit && old.exit.recordedAt) || nowIso(), recordedBy: (old.exit && old.exit.recordedBy) || by().uid },
      pay: { type: val('hrEPayType'), rate: num(val('hrERate')), normalHours: num(val('hrEHours')) || 8, allowances: alw, sundayPay: sundayPayOf(),
        commission: val('hrECmBasis') ? { basis: val('hrECmBasis'), pct: num(val('hrECmPct')), slabs } : null },
      payMethod: val('hrEPayBy'), bank: { name: val('hrEBank').trim(), account: val('hrEAcc').replace(/\s+/g, ''), holder: val('hrEHolder').trim() },
      ...(rulesMode ? {
        tax: { ...(old.tax || {}), no: val('hrETaxNo').trim() }, memberNo: val('hrEMemNo').trim(),
        exempt: [...document.querySelectorAll('#mHrEmp .hrERule')].filter((c) => !c.checked).map((c) => c.value),
      } : {
        epf: { no: val('hrEEpfNo').trim(), eeRate: val('hrEEpfEe') === '' ? null : num(val('hrEEpfEe')), exempt: chk('hrEEpfExempt') },
        socsoNo: val('hrESocsoNo').trim(), socsoCategory: val('hrESocsoCat'), eis: eis === 'yes' ? true : eis === 'no' ? false : 'auto',
        tax: { no: val('hrETaxNo').trim(), resident: val('hrERes') !== 'no', marital: val('hrEMar'), spouseWorking: val('hrESpW') === 'yes',
          children: Math.max(0, Math.floor(num(val('hrEKids')))), zakat: num(val('hrEZakat')), disabled: chk('hrEDis'), spouseDisabled: chk('hrESpDis'), lp: num(val('hrELp')) },
        prevEmployer: { Y: num(val('hrEPrevY')), K: num(val('hrEPrevK')), X: num(val('hrEPrevX')), Z: num(val('hrEPrevZ')), year: num(val('hrEPrevYear')) || yr },
      }),
      carryForward: carry,
      updatedAt: nowIso(), updatedBy: by().uid,
    };
    if (!old.createdAt) { data.createdAt = nowIso(); data.createdBy = by().uid; }
    delete data.id; delete data.uid;
    if (data.status === 'left' && !data.leaveDate) { toast('Enter the last day for someone who left', 'error'); window.hrEmpSec('job'); return; }
    try {
      await F().setDoc(dref('hr_employees', id), data);
      window.closeModal('mHrEmp'); toast('Employee saved ✓'); hrEmployees();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  // ═══════════════ HR SETTINGS ═══════════════
  async function hrSettings() {
    loading();
    try {
      const cfg = await hrConfig(true);
      const st = S().settings(cfg.statutory);
      const pol = policy(cfg);
      const emp = cfg.employer || {};
      const lt = L().LEAVE_TYPES;
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const holidays = (pol.holidays || []).map((d) => `${d}${(cfg.holidayNames || {})[d] ? ' ' + cfg.holidayNames[d] : ''}`).join('\n');
      const n = (id, v, step = '0.01') => inp(id, v, 'number', `step="${step}" min="0"`);
      const rulesMode = RULES(cfg);
      main().innerHTML = rulesMode ? rulesSettingsHtml(cfg, { pol, emp, lt, days, holidays, n }) : `
        <div class="pbar"><div><div class="page-title">HR Settings</div><div class="page-sub">Employer numbers, leave policy, overtime and statutory rates</div></div></div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:10px">🏢 Employer registration</div>
          <div class="frow">${field('EPF employer no', inp('hsEpf', emp.epfNo))}${field('SOCSO employer code', inp('hsSocso', emp.socsoNo))}</div>
          <div class="frow">${field('LHDN employer no (E)', inp('hsENo', emp.eNo, 'text', 'placeholder="E 1234567890"'))}${field('HRD Corp no (optional)', inp('hsHrd', emp.hrdNo))}</div>
          ${field('Payslip footer', inp('hsFooter', cfg.slipFooter || ''), 'Shown at the bottom of every payslip.')}
        </div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:10px">⏱️ Pay, absence and overtime</div>
          <div class="frow">${field('Day rate of a monthly salary', `<select class="finp" id="hsDiv">${sel(cfg.unpaidDivisor === 'workdays' ? 'workdays' : (Number(cfg.unpaidDivisor) || 26), [[26, 'Salary ÷ 26 days (every month)'], [30, 'Salary ÷ 30'], [22, 'Salary ÷ 22'], ['workdays', 'Salary ÷ working days in the month (24 – 27)']])}</select>`, 'Used for unpaid leave / absence and for joining or leaving mid-month. Overtime always uses ÷ 26 (Employment Act).')}
            ${field('Overtime method', `<select class="finp" id="hsOt">${sel(cfg.otMethod || 'act', [['act', 'Employment Act (rest day / holiday by day rate)'], ['simple', 'Simple: hours × 1.5 / 2 / 3']])}</select>`)}</div>
          <div class="frow">${field('Normal day ×', n('hsOtN', cfg.otNormal || 1.5, '0.25'))}${field('Rest day ×', n('hsOtR', cfg.otRest || 2, '0.25'))}${field('Public holiday ×', n('hsOtH', cfg.otHoliday || 3, '0.25'))}</div>
          ${field('Claim types', inp('hsClaimTypes', (cfg.claimTypes || ['Fuel', 'Toll & parking', 'Meals', 'Medical', 'Phone', 'Travel', 'Other']).join(', ')), 'Separated by commas.')}
        </div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:10px">🌴 Leave policy (days a year)</div>
          <table style="width:100%;max-width:640px"><thead><tr><th>Leave</th><th>Under 2 years</th><th>2 – 5 years</th><th>5 years +</th></tr></thead><tbody>
            ${Object.keys(lt).filter((k) => k !== 'unpaid').map((k) => `<tr><td>${esc(lt[k].label)}</td>${[0, 1, 2].map((i) => `<td><input class="finp" style="width:80px" type="number" min="0" step="0.5" id="hsL_${k}_${i}" value="${esc(pol[k][i] ?? '')}"></td>`).join('')}</tr>`).join('')}
          </tbody></table>
          <div style="font-size:11px;color:var(--tx3);margin:6px 0 12px">Employment Act minimum: annual 8 / 12 / 16, sick 14 / 18 / 22, hospitalisation 60, maternity 98, paternity 7. Annual leave is pro-rated in the joining year.</div>
          <div class="frow">${field('Annual leave carried to next year (max days)', n('hsCarry', pol.carryForwardMax, '0.5'))}<div></div></div>
          <div class="flbl">Rest days</div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">${days.map((d, i) => `<label style="font-size:12px"><input type="checkbox" class="hsRest" value="${i}" ${pol.restDays.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
          <div class="flbl">Half working days</div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">${days.map((d, i) => `<label style="font-size:12px"><input type="checkbox" class="hsHalf" value="${i}" ${(pol.halfDayDays || []).includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
          ${field('Public holidays (one per line: date then name)', `<textarea class="finp" id="hsHol" rows="7" placeholder="2026-01-01 New Year&#10;2026-08-31 Merdeka">${esc(holidays)}</textarea>`, 'Not counted as leave days; work on these days is public-holiday overtime.')}
        </div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:6px">🏛️ Statutory rates</div>
          <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Set to the 2026 rates (KWSP, PERKESO, LHDN MTD specification 2026). Change only when the government changes them.</div>
          <div class="flbl">EPF (KWSP) %</div>
          <div class="frow">${field('Employee', n('hsEpfEe', st.epf.eeRate))}${field('Employer (wage up to the limit)', n('hsEpfErL', st.epf.erRateLow))}${field('Employer (above)', n('hsEpfErH', st.epf.erRateHigh))}${field('Limit RM', n('hsEpfLim', st.epf.erHighAbove, '1'))}</div>
          <div class="frow">${field('Age 60+: employee', n('hsEpfSE', st.epf.senior.eeRate))}${field('Age 60+: employer', n('hsEpfSR', st.epf.senior.erRate))}${field('Foreign: employee', n('hsEpfFE', st.epf.foreign.eeRate))}${field('Foreign: employer', n('hsEpfFR', st.epf.foreign.erRate))}</div>
          <div class="flbl">SOCSO (PERKESO) % and EIS %</div>
          <div class="frow">${field('Wage ceiling RM', n('hsSoCeil', st.socso.ceiling, '1'))}${field('Cat 1 employer', n('hsSo1R', st.socso.cat1.erRate))}${field('Cat 1 employee', n('hsSo1E', st.socso.cat1.eeRate))}${field('Cat 2 employer', n('hsSo2R', st.socso.cat2.erRate))}</div>
          <div class="frow">${field('Foreign workers', `<select class="finp" id="hsSoF">${sel(st.socso.foreignCategory, [[1, 'Category 1'], [2, 'Category 2 (injury only)'], [0, 'Not covered']])}</select>`)}${field('EIS employer', n('hsEisR', st.eis.erRate))}${field('EIS employee', n('hsEisE', st.eis.eeRate))}${field('EIS for foreign', `<select class="finp" id="hsEisF">${sel(st.eis.foreign ? 'yes' : 'no', [['no', 'No'], ['yes', 'Yes']])}</select>`)}</div>
          <div class="flbl">PCB reliefs (RM a year)</div>
          <div class="frow">${field('Individual', n('hsD', st.pcb.D, '1'))}${field('Spouse', n('hsS', st.pcb.S, '1'))}${field('Each child', n('hsQ', st.pcb.Q, '1'))}${field('EPF relief limit', n('hsKL', st.pcb.epfLimit, '1'))}</div>
          <div class="frow">${field('Disabled individual', n('hsDU', st.pcb.DU, '1'))}${field('Disabled spouse', n('hsSU', st.pcb.SU, '1'))}${field('Non-resident %', n('hsNR', st.pcb.nonResidentRate))}<div></div></div>
          <button class="btn btn-ghost" ${small} onclick="hrResetStatutory()">↺ Reset statutory rates to 2026 defaults</button>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:30px"><button class="btn btn-primary" onclick="hrSaveSettings()">💾 Save HR settings</button></div>`;
    } catch (e) { failed(e); }
  }

  // ───────── Outside Malaysia: the company's own deduction rules ─────────
  function ruleCard(c, i) {
    const nb = (k, v, step = '0.01') => `<input class="finp" data-k="${k}" type="number" step="${step}" min="0" value="${esc(v ?? '')}">`;
    const f = (label, html, hint) => field(label, html, hint);
    return `<div class="hr-rule" style="border:1px solid var(--bdr);border-radius:8px;padding:10px 12px;margin-bottom:10px">
      <div class="frow">${f('Name', `<input class="finp" data-k="name" value="${esc(c.name || '')}" placeholder="e.g. Provident fund">`)}
        ${f('Worked out on', `<select class="finp" data-k="base">${sel(c.base || 'wages', [['basic', 'Basic pay only'], ['wages', 'Wages (basic + ticked allowances, commission)'], ['gross', 'All pay except claims']])}</select>`)}
        <label style="font-size:12px;align-self:center"><input type="checkbox" data-k="on" ${c.off ? '' : 'checked'}> In use</label>
        <button class="btn btn-ghost" style="padding:2px 8px;align-self:center" onclick="this.closest('.hr-rule').remove()">✕</button></div>
      <div class="frow">${f('Employee %', nb('eePct', c.eePct))}${f('Employer %', nb('erPct', c.erPct))}${f('Wage ceiling', nb('wageMax', c.wageMax, '1'), 'Worked out on at most this')}${f('Only when wage is up to', nb('onlyUpTo', c.onlyUpTo, '1'), 'e.g. India ESI 21,000')}</div>
      <div class="frow">${f('Lowest wage', nb('wageMin', c.wageMin, '0.01'), 'Nothing below this')}${f('Employer at least', nb('erMin', c.erMin))}${f('Fixed: employee', nb('eeFixed', c.eeFixed), 'Same amount every month')}${f('Fixed: employer', nb('erFixed', c.erFixed))}</div>
      <div class="frow">${f('Amount by wage band', `<input class="finp" data-k="bands" value="${esc(bandsToText(c.bands, 'upTo', ['ee', 'er']))}" placeholder="7500=0, 10000=175, =200">`, 'wage up to = employee[/employer]; blank = above. Replaces the %.')}
        ${f('Rates by age', `<input class="finp" data-k="ageRates" value="${esc(bandsToText(c.ageRates, 'upToAge', ['eePct', 'erPct']))}" placeholder="55=20/17, 60=18/16, =5/7.5">`, 'age up to = employee %/employer %')}</div>
      <div class="frow">${f('From age', nb('ageMin', c.ageMin, '1'))}${f('Up to age', nb('ageMax', c.ageMax, '1'))}
        <label style="font-size:12px;align-self:center"><input type="checkbox" data-k="localOnly" ${c.localOnly ? 'checked' : ''}> Citizens / PR only</label>
        <label style="font-size:12px;align-self:center"><input type="checkbox" data-k="taxDeductible" ${c.taxDeductible ? 'checked' : ''}> Lowers taxable pay</label></div>
      <input type="hidden" data-k="id" value="${esc(c.id || 'r' + i)}"></div>`;
  }
  function rulesSettingsHtml(cfg, { pol, emp, lt, days, holidays, n }) {
    const R = cfg.rules || { contributions: [], tax: null };
    const tx = R.tax || {};
    const has = window.HrRules.PRESETS[LOC.code];
    return `
        <div class="pbar"><div><div class="page-title">HR Settings</div><div class="page-sub">Employer details, leave policy, overtime and deductions</div></div></div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:10px">🏢 Employer</div>
          <div class="frow">${field('Employer tax / registration no', inp('hsENo', emp.eNo))}${field('Contribution employer no (optional)', inp('hsEpf', emp.epfNo))}</div>
          ${field('Payslip footer', inp('hsFooter', cfg.slipFooter || ''), 'Shown at the bottom of every payslip.')}
        </div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:10px">⏱️ Pay, absence and overtime</div>
          <div class="frow">${field('Day rate of a monthly salary', `<select class="finp" id="hsDiv">${sel(cfg.unpaidDivisor === 'workdays' ? 'workdays' : (Number(cfg.unpaidDivisor) || 26), [[26, 'Salary ÷ 26 days (every month)'], [30, 'Salary ÷ 30'], [22, 'Salary ÷ 22'], ['workdays', 'Salary ÷ working days in the month']])}</select>`, 'Used for unpaid leave / absence and for joining or leaving mid-month.')}
            ${field('Overtime method', `<select class="finp" id="hsOt">${sel(cfg.otMethod || 'simple', [['simple', 'Hours × the rates below'], ['act', 'Malaysian Employment Act']])}</select>`)}</div>
          <div class="frow">${field('Normal day ×', n('hsOtN', cfg.otNormal || 1.5, '0.25'))}${field('Rest day ×', n('hsOtR', cfg.otRest || 2, '0.25'))}${field('Public holiday ×', n('hsOtH', cfg.otHoliday || 3, '0.25'))}</div>
          ${field('Claim types', inp('hsClaimTypes', (cfg.claimTypes || ['Fuel', 'Toll & parking', 'Meals', 'Medical', 'Phone', 'Travel', 'Other']).join(', ')), 'Separated by commas.')}
        </div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:10px">🌴 Leave policy (days a year)</div>
          <table style="width:100%;max-width:640px"><thead><tr><th>Leave</th><th>Under 2 years</th><th>2 – 5 years</th><th>5 years +</th></tr></thead><tbody>
            ${Object.keys(lt).filter((k) => k !== 'unpaid').map((k) => `<tr><td>${esc(lt[k].label)}</td>${[0, 1, 2].map((i) => `<td><input class="finp" style="width:80px" type="number" min="0" step="0.5" id="hsL_${k}_${i}" value="${esc(pol[k][i] ?? '')}"></td>`).join('')}</tr>`).join('')}
          </tbody></table>
          <div style="font-size:11px;color:var(--tx3);margin:6px 0 12px">Set the days your country's labour law and your company give. Annual leave is pro-rated in the joining year.</div>
          <div class="frow">${field('Annual leave carried to next year (max days)', n('hsCarry', pol.carryForwardMax, '0.5'))}<div></div></div>
          <div class="flbl">Rest days</div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">${days.map((d, i) => `<label style="font-size:12px"><input type="checkbox" class="hsRest" value="${i}" ${pol.restDays.includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
          <div class="flbl">Half working days</div><div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px">${days.map((d, i) => `<label style="font-size:12px"><input type="checkbox" class="hsHalf" value="${i}" ${(pol.halfDayDays || []).includes(i) ? 'checked' : ''}> ${d}</label>`).join('')}</div>
          ${field('Public holidays (one per line: date then name)', `<textarea class="finp" id="hsHol" rows="7" placeholder="2026-12-16 Victory Day">${esc(holidays)}</textarea>`, 'Not counted as leave days; work on these days is public-holiday overtime.')}
        </div>
        <div class="card" style="padding:16px;margin-bottom:14px"><div class="card-title" style="margin-bottom:6px">🏛️ Deductions and contributions</div>
          <div style="font-size:12px;color:var(--tx3);margin-bottom:10px">Each contribution taken from salary or paid by the company (provident fund, social security, insurance…) and income tax.
            ${has ? `<button class="btn btn-ghost" ${small} onclick="hrLoadPreset()">📋 Fill in for ${esc(LOC.name)}</button>` : ''}</div>
          ${R.note ? `<div style="font-size:12px;background:var(--bg3);border:1px solid var(--bdr);border-radius:8px;padding:8px 10px;margin-bottom:10px">ℹ️ ${esc(R.note)} <strong>Check these against the official rates before paying salaries.</strong></div>` : ''}
          <div id="hsRules">${(R.contributions || []).map(ruleCard).join('')}</div>
          <button class="btn btn-ghost" ${small} onclick="hrAddRule()">+ Contribution</button>
          <div class="flbl" style="margin:16px 0 6px">Income tax deducted from salary</div>
          <div class="frow">${field('Name', inp('hsTaxName', tx.name || '', 'text', 'placeholder="Income tax (leave blank: none)"'))}
            ${field('Yearly tax bands', inp('hsTaxBands', bandsToText(tx.bands, 'upTo', ['pct']), 'text', 'placeholder="350000=0, 450000=5, =10"'), 'yearly income up to = %; blank = above the rest')}</div>
          <div class="frow">${field('Yearly allowance', n('hsTaxRelF', tx.reliefFixed, '1'))}${field('Plus % of income', n('hsTaxRelP', tx.reliefPct))}${field('… at most', n('hsTaxRelM', tx.reliefMax, '1'))}</div>
          <div class="frow">${field('No tax when taxable pay is up to', n('hsTaxReb', tx.rebateUpTo, '1'), 'a rebate, e.g. India 12 lakh')}${field('Surcharge / cess % on the tax', n('hsTaxCess', tx.cessPct))}
            <label style="font-size:12px;align-self:center"><input type="checkbox" id="hsTaxLocal" ${tx.localOnly ? 'checked' : ''}> Citizens / PR only</label></div>
          <div style="font-size:11px;color:var(--tx3)">Tax each month = this month's taxable pay × 12, less the allowances, through the bands, ÷ 12. A bonus adds the tax it brings to the year.</div>
        </div>
        <div style="display:flex;justify-content:flex-end;margin-bottom:30px"><button class="btn btn-primary" onclick="hrSaveSettings()">💾 Save HR settings</button></div>`;
  }
  window.hrAddRule = () => document.getElementById('hsRules').insertAdjacentHTML('beforeend', ruleCard({ base: 'wages' }, Date.now()));
  window.hrLoadPreset = async function () {
    const cfg = window.__hrCfg || {};
    if (((cfg.rules || {}).contributions || []).length && !confirm(`Replace the deductions with the ready-made ones for ${LOC.name}?`)) return;
    // Filled into the form only; nothing changes until Save.
    window.__hrCfg = { ...cfg, rules: window.HrRules.preset(LOC.code) };
    const pol = policy(window.__hrCfg), lt = L().LEAVE_TYPES, days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const holidays = (pol.holidays || []).map((d) => `${d}${(cfg.holidayNames || {})[d] ? ' ' + cfg.holidayNames[d] : ''}`).join('\n');
    const n = (id, v, step = '0.01') => inp(id, v, 'number', `step="${step}" min="0"`);
    main().innerHTML = rulesSettingsHtml(window.__hrCfg, { pol, emp: cfg.employer || {}, lt, days, holidays, n });
    toast(`Filled in for ${LOC.name} — check the rates, then Save`);
  };
  /** The rules as typed in HR Settings. */
  function rulesFromForm() {
    const old = (window.__hrCfg || {}).rules || {};
    const contributions = [...document.querySelectorAll('#hsRules .hr-rule')].map((card) => {
      const g = (k) => card.querySelector(`[data-k="${k}"]`);
      const v = (k) => (g(k) ? g(k).value.trim() : '');
      const o = { id: v('id') || ('r' + Date.now()), name: v('name') || 'Contribution', base: v('base') || 'wages' };
      if (!g('on').checked) o.off = true;
      for (const k of ['eePct', 'erPct', 'wageMax', 'onlyUpTo', 'wageMin', 'erMin', 'eeFixed', 'erFixed', 'ageMin', 'ageMax']) if (v(k) !== '' && num(v(k))) o[k] = num(v(k));
      if (v('bands')) o.bands = textToBands(v('bands'), 'upTo', ['ee', 'er']);
      if (v('ageRates')) o.ageRates = textToBands(v('ageRates'), 'upToAge', ['eePct', 'erPct']);
      if (g('localOnly').checked) o.localOnly = true;
      if (g('taxDeductible').checked) o.taxDeductible = true;
      return o;
    });
    const name = val('hsTaxName').trim();
    const tax = name ? { name, bands: textToBands(val('hsTaxBands'), 'upTo', ['pct']) } : null;
    if (tax) {
      // Every key written (null when blank): the settings are saved with merge.
      for (const [k, id] of [['reliefFixed', 'hsTaxRelF'], ['reliefPct', 'hsTaxRelP'], ['reliefMax', 'hsTaxRelM'], ['rebateUpTo', 'hsTaxReb'], ['cessPct', 'hsTaxCess']]) tax[k] = num(val(id)) || null;
      tax.localOnly = chk('hsTaxLocal');
    }
    return { contributions, tax, note: old.note || '', country: old.country || LOC.code };
  }

  window.hrResetStatutory = async function () {
    if (!confirm('Put every statutory rate back to the built-in 2026 values?')) return;
    try { await F().setDoc(dref('config', 'hr'), { statutory: null }, { merge: true }); await hrConfig(true); toast('Statutory rates reset ✓'); hrSettings(); }
    catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  window.hrSaveSettings = async function () {
    const lt = L().LEAVE_TYPES;
    const leavePolicy = {};
    Object.keys(lt).filter((k) => k !== 'unpaid').forEach((k) => { leavePolicy[k] = [0, 1, 2].map((i) => num(val(`hsL_${k}_${i}`))); });
    leavePolicy.carryForwardMax = num(val('hsCarry'));
    leavePolicy.restDays = [...document.querySelectorAll('.hsRest:checked')].map((c) => Number(c.value));
    leavePolicy.halfDayDays = [...document.querySelectorAll('.hsHalf:checked')].map((c) => Number(c.value));
    const holidayNames = {};
    const bad = [];
    leavePolicy.holidays = val('hsHol').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = l.match(/^(\d{4}-\d{2}-\d{2})\s*(.*)$/);
      if (!m) { bad.push(l); return null; }
      if (m[2]) holidayNames[m[1]] = m[2];
      return m[1];
    }).filter(Boolean).sort();
    if (bad.length) { toast(`Holiday lines need a date like 2026-08-31: “${bad[0]}”`, 'error'); return; }
    const rulesMode = !document.getElementById('hsEpfEe');
    if (rulesMode && val('hsTaxName').trim() && !textToBands(val('hsTaxBands'), 'upTo', ['pct']).length) { toast('Enter the yearly tax bands, e.g. 350000=0, 450000=5, =10', 'error'); return; }
    const statutory = rulesMode ? undefined : {
      epf: { eeRate: num(val('hsEpfEe')), erRateLow: num(val('hsEpfErL')), erRateHigh: num(val('hsEpfErH')), erHighAbove: num(val('hsEpfLim')),
        senior: { eeRate: num(val('hsEpfSE')), erRate: num(val('hsEpfSR')) }, foreign: { eeRate: num(val('hsEpfFE')), erRate: num(val('hsEpfFR')) } },
      socso: { ceiling: num(val('hsSoCeil')), cat1: { erRate: num(val('hsSo1R')), eeRate: num(val('hsSo1E')) }, cat2: { erRate: num(val('hsSo2R')), eeRate: 0 }, foreignCategory: num(val('hsSoF')) },
      eis: { ceiling: num(val('hsSoCeil')), erRate: num(val('hsEisR')), eeRate: num(val('hsEisE')), maxAge: 60, foreign: val('hsEisF') === 'yes' },
      pcb: { D: num(val('hsD')), S: num(val('hsS')), Q: num(val('hsQ')), epfLimit: num(val('hsKL')), DU: num(val('hsDU')), SU: num(val('hsSU')), nonResidentRate: num(val('hsNR')) },
    };
    const data = {
      employer: rulesMode ? { ...((window.__hrCfg || {}).employer || {}), epfNo: val('hsEpf').trim(), eNo: val('hsENo').trim() }
        : { epfNo: val('hsEpf').trim(), socsoNo: val('hsSocso').trim(), eNo: val('hsENo').trim(), hrdNo: val('hsHrd').trim() },
      slipFooter: val('hsFooter').trim(),
      unpaidDivisor: val('hsDiv') === 'workdays' ? 'workdays' : (num(val('hsDiv')) || 26), otMethod: val('hsOt'),
      otNormal: num(val('hsOtN')) || 1.5, otRest: num(val('hsOtR')) || 2, otHoliday: num(val('hsOtH')) || 3,
      claimTypes: val('hsClaimTypes').split(',').map((s) => s.trim()).filter(Boolean),
      leavePolicy, holidayNames,
      ...(rulesMode ? { rules: rulesFromForm() } : { statutory }),
      updatedAt: nowIso(), updatedBy: by().uid,
    };
    try { await F().setDoc(dref('config', 'hr'), data, { merge: true }); await hrConfig(true); toast('HR settings saved ✓'); }
    catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  // ═══════════════ PAYROLL ═══════════════
  window.__hrMonth = window.__hrMonth || ymNow();
  window.__hrPayTab = window.__hrPayTab || 'run';
  window.__hrYear = window.__hrYear || Number(ymNow().slice(0, 4));
  const RUN_BADGE = { draft: ['badge-yellow', 'Draft — can be changed'], approved: ['badge-blue', 'Approved — locked'], paid: ['badge-green', 'Paid'] };

  async function hrPayroll() {
    if (window.__hrPayTab === 'year') return hrPayrollYear();
    loading();
    try {
      const month = window.__hrMonth;
      const [runSnap, slipSnap, emps, cfg] = await Promise.all([
        F().getDoc(dref('hr_payroll', month)).catch(() => null),
        F().getDocs(F().query(col('hr_payslips'), F().where('month', '==', month))).catch(() => none),
        employees(), hrConfig(),
      ]);
      window.__hrEmps = emps;
      const run = runSnap && runSnap.exists() ? runSnap.data() : null;
      const slips = docs(slipSnap).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      window.__hrSlips = slips; window.__hrRun = run;
      const status = run ? run.status : '';
      const tot = P().statutoryTotals(slips);
      const sumF = (f) => slips.reduce((s, x) => s + num(f(x)), 0);
      const gross = sumF((s) => s.gross), net = sumF((s) => s.net), cost = sumF((s) => s.employerCost);
      const locked = status === 'approved' || status === 'paid';
      const [y, m] = month.split('-').map(Number);
      const due = `15 ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m % 12]} ${m === 12 ? y + 1 : y}`;
      const actions = !run
        ? `<button class="btn btn-primary" onclick="hrGenerate()">⚙️ Generate payroll for ${esc(P().monthLabel(month))}</button>`
        : status === 'draft'
          ? `<button class="btn btn-ghost" onclick="hrGenerate()">↻ Regenerate</button><button class="btn btn-primary" onclick="hrApprove()">✓ Approve &amp; lock</button>`
          : status === 'approved'
            ? `<button class="btn btn-ghost" onclick="hrReopen()">↩ Reopen</button><button class="btn btn-primary" onclick="hrMarkPaid()">💸 Mark as paid</button>`
            : '';
      const rulesMode = RULES(cfg);
      const rt = rulesMode ? P().ruleTotals(slips) : null;
      const rcols = rulesMode ? rt.contributions : [];
      const body = rulesMode && run ? `<table id="hrPayTbl"><thead><tr><th>Employee</th><th>Gross</th>${rcols.map((c) => `<th>${esc(c.name)}</th>`).join('')}${rt.tax.name ? `<th>${esc(rt.tax.name)}</th>` : ''}<th>Other ded.</th><th>Net pay</th><th>Paid by</th><th></th></tr></thead><tbody>${
          slips.map((s) => { const other = (s.deductions || []).filter((d) => !['contrib', 'tax'].includes(d.code)).reduce((t, d) => t + d.amount, 0);
            const ee = (id) => ((s.contributions || []).find((c) => c.id === id) || {}).ee || 0;
            return `<tr><td><strong>${esc(s.name)}</strong><div style="font-size:10px;color:var(--tx3)">${esc(s.staffNo || '')}${(s.notes || []).length ? ` · <span style="color:var(--ylw)" title="${esc(s.notes.join('; '))}">⚠ ${esc(s.notes[0])}</span>` : ''}</div></td>
            <td>${fmt(s.gross)}</td>${rcols.map((c) => `<td>${fmt(ee(c.id))}</td>`).join('')}${rt.tax.name ? `<td>${fmt((s.tax || {}).amount)}</td>` : ''}<td>${other ? fmt(other) : '—'}</td>
            <td><strong>${fmt(s.net)}</strong></td><td>${s.payMethod === 'cash' ? `Cash${s.cashPaidAt ? ' ✅' : ''}` : 'Bank'}</td>
            <td style="white-space:nowrap"><button class="btn btn-ghost" ${small} onclick="hrViewSlip('${esc(s.id)}')">👁 Slip</button>${locked ? '' : ` <button class="btn btn-ghost" ${small} onclick="hrEditSlip('${esc(s.id)}')">✏️</button>`}</td></tr>`; }).join('')
          || `<tr><td colspan="${6 + rcols.length + (rt.tax.name ? 1 : 0)}" style="text-align:center;color:var(--tx3);padding:30px">No employees were paid this month</td></tr>`}</tbody></table>`
        : !run
        ? `<div style="text-align:center;color:var(--tx3);padding:34px">No payroll for ${esc(P().monthLabel(month))} yet.<div style="font-size:12px;margin-top:6px">Generate it to work out every employee's pay from attendance, approved leave, overtime, claims, commission and advance instalments.</div></div>`
        : `<table id="hrPayTbl"><thead><tr><th>Employee</th><th>Gross</th><th>EPF</th><th>SOCSO</th><th>EIS</th><th>PCB</th><th>Other ded.</th><th>Net pay</th><th>Paid by</th><th></th></tr></thead><tbody>${
          slips.map((s) => { const other = (s.deductions || []).filter((d) => !['epf', 'socso', 'eis', 'pcb'].includes(d.code)).reduce((t, d) => t + d.amount, 0);
            return `<tr><td><strong>${esc(s.name)}</strong><div style="font-size:10px;color:var(--tx3)">${esc(s.staffNo || '')}${(s.notes || []).length ? ` · <span style="color:var(--ylw)" title="${esc(s.notes.join('; '))}">⚠ ${esc(s.notes[0])}</span>` : ''}</div></td>
            <td>${fmt(s.gross)}</td><td>${fmt(s.statutory.epfEe)}</td><td>${fmt(s.statutory.socsoEe)}</td><td>${fmt(s.statutory.eisEe)}</td><td>${fmt(s.statutory.pcb)}</td><td>${other ? fmt(other) : '—'}</td>
            <td><strong>${fmt(s.net)}</strong></td><td>${s.payMethod === 'cash' ? `Cash${s.cashPaidAt ? ' ✅' : ''}` : 'Bank'}</td>
            <td style="white-space:nowrap"><button class="btn btn-ghost" ${small} onclick="hrViewSlip('${esc(s.id)}')">👁 Slip</button>${locked ? '' : ` <button class="btn btn-ghost" ${small} onclick="hrEditSlip('${esc(s.id)}')">✏️</button>`}</td></tr>`; }).join('')
          || '<tr><td colspan="10" style="text-align:center;color:var(--tx3);padding:30px">No employees were paid this month</td></tr>'}</tbody></table>`;
      main().innerHTML = `
        <div class="pbar"><div><div class="page-title">Payroll</div><div class="page-sub">${rulesMode ? 'Monthly salaries with contributions and income tax' : 'Monthly salaries with EPF, SOCSO, EIS and PCB'}</div></div>
          <div class="srch-bar"><input class="srch-inp" placeholder="Search employee…" oninput="filterTable(this,'hrPayTbl')"></div></div>
        ${tabs('run', [['run', '🗓️ Monthly payroll'], ['year', rulesMode ? '📊 Year totals &amp; statements' : '📊 Year totals &amp; EA forms']], 'hrPayTab')}
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
          <label class="flbl" style="margin:0">Month</label><input type="month" class="finp" style="width:170px" value="${esc(month)}" onchange="window.__hrMonth=this.value;hrPayroll()">
          ${run ? `<span class="badge ${RUN_BADGE[status][0]}">${RUN_BADGE[status][1]}</span>` : ''}
          <span style="flex:1"></span>${actions}</div>
        ${run ? `<div class="kpi-grid">
          <div class="kpi" style="--kpi-color:var(--blu)"><div class="kpi-ico">👥</div><div class="kpi-val">${slips.length}</div><div class="kpi-lbl">Employees</div></div>
          <div class="kpi" style="--kpi-color:var(--grn)"><div class="kpi-ico">💰</div><div class="kpi-val">${fmt(gross)}</div><div class="kpi-lbl">Gross pay</div></div>
          <div class="kpi" style="--kpi-color:var(--acc)"><div class="kpi-ico">💸</div><div class="kpi-val">${fmt(net)}</div><div class="kpi-lbl">Net pay to staff</div></div>
          <div class="kpi" style="--kpi-color:var(--red)"><div class="kpi-ico">🏢</div><div class="kpi-val">${fmt(cost)}</div><div class="kpi-lbl">Total cost to company</div></div>
        </div>
        ${rulesMode ? `<div class="card" style="padding:14px;margin-bottom:12px"><div class="card-title" style="margin-bottom:8px">🏛️ Contributions and tax for ${esc(P().monthLabel(month))}</div>
          <div class="twrap"><table style="width:100%;font-size:13px"><thead><tr><th>Deduction</th><th>Employee</th><th>Employer</th><th>Total</th><th>Staff</th></tr></thead><tbody>
            ${rcols.map((c) => `<tr><td>${esc(c.name)}</td><td>${fmt(c.ee)}</td><td>${fmt(c.er)}</td><td><strong>${fmt(c.ee + c.er)}</strong></td><td>${c.people}</td></tr>`).join('')}
            ${rt.tax.name ? `<tr><td>${esc(rt.tax.name)}</td><td>${fmt(rt.tax.amount)}</td><td>—</td><td><strong>${fmt(rt.tax.amount)}</strong></td><td>${rt.tax.people}</td></tr>` : ''}
            ${rcols.length || rt.tax.name ? '' : '<tr><td colspan="5" style="color:var(--tx3)">No deduction rules: HR Settings → Deductions</td></tr>'}
          </tbody></table></div>
          <button class="btn btn-ghost" ${small} style="margin-top:8px" onclick="hrStatCsv('contrib')">📥 Contributions and tax CSV</button></div>` : `
        <div class="card" style="padding:14px;margin-bottom:12px"><div class="card-title" style="margin-bottom:8px">🏛️ To pay by ${esc(due)}</div>
          <div class="twrap"><table style="width:100%;font-size:13px"><thead><tr><th>Body</th><th>Employee</th><th>Employer</th><th>Total</th><th>Staff</th><th></th></tr></thead><tbody>
            <tr><td>EPF (KWSP)</td><td>${fmt(tot.epf.ee)}</td><td>${fmt(tot.epf.er)}</td><td><strong>${fmt(tot.epf.ee + tot.epf.er)}</strong></td><td>${tot.epf.people}</td><td><button class="btn btn-ghost" ${small} onclick="hrStatCsv('epf')">📥 CSV</button></td></tr>
            <tr><td>SOCSO (PERKESO)</td><td>${fmt(tot.socso.ee)}</td><td>${fmt(tot.socso.er)}</td><td><strong>${fmt(tot.socso.ee + tot.socso.er)}</strong></td><td>${tot.socso.people}</td><td rowspan="2"><button class="btn btn-ghost" ${small} onclick="hrStatCsv('socso')">📥 CSV</button></td></tr>
            <tr><td>EIS (SIP)</td><td>${fmt(tot.eis.ee)}</td><td>${fmt(tot.eis.er)}</td><td><strong>${fmt(tot.eis.ee + tot.eis.er)}</strong></td><td>${tot.eis.people}</td></tr>
            <tr><td>PCB (LHDN)${tot.pcb.zakat ? ` <span style="font-size:11px;color:var(--tx3)">+ zakat ${fmt(tot.pcb.zakat)}</span>` : ''}</td><td>${fmt(tot.pcb.amount)}</td><td>—</td><td><strong>${fmt(tot.pcb.amount)}</strong></td><td>${tot.pcb.people}</td><td><button class="btn btn-ghost" ${small} onclick="hrStatCsv('pcb')">📥 CSV</button></td></tr>
          </tbody></table></div></div>`}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
          <button class="btn btn-ghost" onclick="hrPrintSlips()">🖨️ Print all payslips</button>
          <button class="btn btn-ghost" onclick="hrBankCsv()">🏦 Bank transfer list</button>
          <button class="btn btn-ghost" onclick="hrCashList()">💵 Cash pay list</button>
          <button class="btn btn-ghost" onclick="hrRegisterCsv()">📒 Payroll register</button>
        </div>` : ''}
        <div class="card"><div class="twrap">${body}</div></div>
        ${run && run.log && run.log.length ? `<div style="font-size:11px;color:var(--tx3);margin-top:8px">${run.log.slice(-5).map((l) => `${esc(String(l.at).slice(0, 16).replace('T', ' '))} · ${esc(l.byName || l.by)} · ${esc(l.action)}${l.note ? ' — ' + esc(l.note) : ''}`).join('<br>')}</div>` : ''}`;
    } catch (e) { failed(e); }
  }
  window.hrPayTab = (t) => { window.__hrPayTab = t; hrPayroll(); };

  /** Everything payroll needs for a month, read once. */
  async function payrollData(month) {
    const from = `${month}-01`, to = lastDay(month);
    const cfg = await hrConfig(true);
    const year = Number(month.slice(0, 4));
    const all = await employees();
    const emps = all.filter((e) => (!e.joinDate || e.joinDate <= to) && !(e.status === 'left' && e.leaveDate && e.leaveDate < from));
    const needCommission = emps.some((e) => e.pay && e.pay.commission && e.pay.commission.basis);
    const q = F().query, w = F().where;
    const [att, lv, cl, adv, ys, ord, cols] = await Promise.all([
      F().getDocs(q(rootCol('attendance'), w('date', '>=', from), w('date', '<=', to))).catch(() => none),
      F().getDocs(q(col('hr_leave'), w('status', '==', 'approved'))).catch(() => none),
      F().getDocs(q(col('hr_claims'), w('status', '==', 'approved'))).catch(() => none),
      F().getDocs(col('staff_advances')).catch(() => none),
      F().getDocs(q(col('hr_payslips'), w('year', '==', year))).catch(() => none),
      needCommission ? F().getDocs(q(rootCol('orders'), w('date', '>=', from), w('date', '<=', to))).catch(() => none) : none,
      needCommission ? F().getDocs(q(rootCol('collections'), w('date', '>=', from), w('date', '<=', to))).catch(() => none) : none,
    ]);
    return { cfg, emps, from, to, attendance: docs(att), leave: docs(lv), claims: docs(cl), advances: docs(adv), yearSlips: docs(ys), orders: docs(ord), collections: docs(cols) };
  }

  /** One employee's payroll inputs for a month. */
  function inputsFor(e, month, d) {
    const pol = policy(d.cfg);
    // Days at work from attendance: working days count for pay and per-day
    // allowances; rest days (Sunday) only for the optional Sunday pay.
    const rest = pol.restDays || [0];
    const dates = [...new Set(d.attendance.filter((a) => a.userId === e.uid && a.checkInTime).map((a) => a.date))];
    const isRest = (ds) => rest.includes(new Date(Date.parse(ds + 'T00:00:00Z')).getUTCDay());
    const present = dates.filter((x) => !isRest(x)).length;
    const restDaysWorked = dates.length - present;
    const leave = L().monthLeave(d.leave.filter((r) => r.uid === e.uid), month, pol);
    const items = d.claims.filter((c) => c.uid === e.uid && !c.payrollMonth && String(c.date || '') <= d.to);
    const overtime = items.filter((c) => c.kind === 'overtime').map((c) => ({ id: c.id, date: c.date, dayType: c.dayType || 'normal', hours: num(c.hours) }));
    const claims = items.filter((c) => c.kind !== 'overtime').map((c) => ({ id: c.id, label: c.claimType || c.description || 'expense', amount: num(c.approvedAmount ?? c.amount) }));
    const advances = (window.deductionsForMonth ? window.deductionsForMonth(d.advances.filter((a) => a.uid === e.uid), month) : [])
      .map((r) => ({ id: r.advance.id, month: r.entry.month, label: ((window.ADVANCE_TYPES || {})[r.advance.type] || 'Advance') + ' repayment' + (r.entry.month !== month ? ` (due ${r.entry.month})` : ''), amount: r.entry.amount }));
    let commission = 0, commissionBase = 0, commissionPct = 0;
    const rule = e.pay && e.pay.commission;
    if (rule && rule.basis && window.RepReports) {
      const perf = window.RepReports.performance({ reps: [{ uid: e.uid }], orders: d.orders, collections: d.collections, visits: [], attendance: [], from: d.from, to: d.to })[0];
      const c = P().commission(rule, perf);
      commission = c.amount; commissionBase = c.base; commissionPct = c.pct;
    }
    const prev = e.prevEmployer && Number(e.prevEmployer.year) === Number(month.slice(0, 4)) ? e.prevEmployer : null;
    const ytd = P().ytdBefore(d.yearSlips.filter((s) => s.uid === e.uid && s.status !== 'draft'), month, prev);
    return { present, restDaysWorked, leave, absentDays: 0, overtime, claims, advances, commission, commissionBase, commissionPct, bonus: 0, extraEarnings: [], extraDeductions: [], zakat: num((e.tax || {}).zakat), ytd };
  }

  function slipDoc(e, month, inputs, cfg, extra) {
    const s = P().build({ month, emp: e, settings: cfg, ...inputs });
    return {
      ...s, ...extra, uid: e.uid, year: Number(month.slice(0, 4)), inputs, company: cfg.company || {},
      employee: { name: e.name, staffNo: e.staffNo || '', ic: e.ic || '', position: e.position || '', epf: { no: (e.epf || {}).no || '' }, socsoNo: e.socsoNo || '',
        tax: { no: (e.tax || {}).no || '' }, bank: { name: (e.bank || {}).name || '', account: (e.bank || {}).account || '', holder: (e.bank || {}).holder || '' } },
    };
  }

  window.hrGenerate = async function () {
    const month = window.__hrMonth;
    const run = window.__hrRun;
    if (run && run.status !== 'draft') { toast('This month is locked', 'error'); return; }
    if (run && !confirm(`Work out ${P().monthLabel(month)} again? Changes made by hand on the draft payslips are replaced.`)) return;
    loading();
    try {
      const d = await payrollData(month);
      const unpaid = d.emps.filter((e) => !num((e.pay || {}).rate));
      d.emps = d.emps.filter((e) => num((e.pay || {}).rate));
      if (!d.emps.length) { toast('No employees with a pay rate — set pay under Employees first', 'error'); hrPayroll(); return; }
      if (unpaid.length) toast(`Skipped ${unpaid.length} without a pay rate: ${unpaid.map((e) => e.name).join(', ')}`, 'error');
      const b = F().writeBatch(X().db());
      (window.__hrSlips || []).forEach((s) => b.delete(dref('hr_payslips', s.id)));
      const slips = d.emps.map((e) => slipDoc(e, month, inputsFor(e, month, d), d.cfg, { status: 'draft', createdAt: nowIso() }));
      slips.forEach((s) => b.set(dref('hr_payslips', `${month}_${s.uid}`), s));
      const log = [...((run && run.log) || []), { at: nowIso(), by: by().uid, byName: by().name, action: run ? 'regenerated' : 'generated' }];
      b.set(dref('hr_payroll', month), { month, year: Number(month.slice(0, 4)), status: 'draft', count: slips.length, ...totalsOf(slips), createdAt: (run && run.createdAt) || nowIso(), updatedAt: nowIso(), log });
      await b.commit();
      toast(`Payroll worked out for ${slips.length} employee(s) ✓`);
    } catch (e) { toast('Error: ' + e.message, 'error'); }
    hrPayroll();
  };

  const totalsOf = (slips) => {
    const t = (f) => Math.round(slips.reduce((s, x) => s + num(f(x)), 0) * 100) / 100;
    return { gross: t((s) => s.gross), net: t((s) => s.net), employerCost: t((s) => s.employerCost),
      epf: t((s) => s.statutory.epfEe + s.statutory.epfEr), socso: t((s) => s.statutory.socsoEe + s.statutory.socsoEr),
      eis: t((s) => s.statutory.eisEe + s.statutory.eisEr), pcb: t((s) => s.statutory.pcb),
      // Outside Malaysia: everything deducted from staff (contributions + tax) and the employer's share
      contribEe: t((s) => (s.contributions || []).reduce((a, c) => a + num(c.ee), 0) + num((s.tax || {}).amount)),
      contribEr: t((s) => (s.contributions || []).reduce((a, c) => a + num(c.er), 0)) };
  };

  // Adjust one draft payslip
  window.hrEditSlip = function (id) {
    const s = (window.__hrSlips || []).find((x) => x.id === id); if (!s) return;
    const i = s.inputs || {};
    const n = (fid, v, step = '0.01') => inp(fid, v, 'number', `step="${step}" min="0"`);
    const listRow = (kind, x, k) => `<label style="display:flex;gap:8px;align-items:center;font-size:12px;margin-bottom:4px"><input type="checkbox" class="hrSlipItem" data-kind="${kind}" data-i="${k}" checked>
      <span style="flex:1">${esc(x.label || (P().OT_DAY[x.dayType] + ' ' + x.date + ' · ' + x.hours + ' h'))}</span>${x.amount != null ? `<span>${fmt(x.amount)}</span>` : ''}</label>`;
    const items = [...(i.overtime || []).map((x, k) => listRow('overtime', x, k)), ...(i.claims || []).map((x, k) => listRow('claims', x, k)), ...(i.advances || []).map((x, k) => listRow('advances', x, k))].join('');
    X().modal('mHrSlip', `✏️ ${esc(s.name)} — ${esc(P().monthLabel(s.month))}`, `
      <div class="frow">${field('Days worked (attendance)', n('hsPresent', i.present, '0.5'), 'Working days only (not Sundays). Used for daily pay and per-day allowances.')}${field('Sundays worked', n('hsRest', i.restDaysWorked || 0, '0.5'), 'Paid extra only if set in the employee\'s pay.')}${field('Unpaid leave days', n('hsUnpaid', (i.leave || {}).unpaid, '0.5'))}${field('Absent without leave', n('hsAbsent', i.absentDays, '0.5'))}</div>
      <div class="frow">${field(`Commission (${esc(LOC.symbol)})`, n('hsComm', i.commission), i.commissionBase ? `${fmt(i.commissionBase)} × ${i.commissionPct}%` : '')}${field(`Bonus / incentive (${esc(LOC.symbol)})`, n('hsBonus', i.bonus), MY() ? 'Taxed as additional pay; no SOCSO.' : 'Taxed as additional pay.')}${MY() ? field('Zakat (RM)', n('hsZakat', i.zakat)) : ''}</div>
      <div class="frow">${field('Other earning', inp('hsXEL', ((i.extraEarnings || [])[0] || {}).label || '', 'text', 'placeholder="e.g. Arrears"'))}${field(esc(LOC.symbol), n('hsXEA', ((i.extraEarnings || [])[0] || {}).amount || ''))}</div>
      <div class="frow">${field('Other deduction', inp('hsXDL', ((i.extraDeductions || [])[0] || {}).label || '', 'text', 'placeholder="e.g. Uniform"'))}${field(esc(LOC.symbol), n('hsXDA', ((i.extraDeductions || [])[0] || {}).amount || ''))}</div>
      ${items ? `<div class="flbl" style="margin-top:8px">Included this month (untick to leave for a later month)</div>${items}` : ''}`,
      `<button class="btn btn-ghost" onclick="closeModal('mHrSlip')">Cancel</button><button class="btn btn-primary" onclick="hrSaveSlip('${esc(id)}')">💾 Recalculate &amp; save</button>`, true);
  };

  window.hrSaveSlip = async function (id) {
    const s = (window.__hrSlips || []).find((x) => x.id === id); if (!s) return;
    const e = (window.__hrEmps || []).find((x) => x.uid === s.uid);
    if (!e) { toast('Employee record not found', 'error'); return; }
    const i = { ...(s.inputs || {}) };
    const keep = { overtime: [], claims: [], advances: [] };
    document.querySelectorAll('.hrSlipItem').forEach((c) => { if (c.checked) keep[c.dataset.kind].push(Number(c.dataset.i)); });
    i.overtime = (i.overtime || []).filter((x, k) => keep.overtime.includes(k));
    i.claims = (i.claims || []).filter((x, k) => keep.claims.includes(k));
    i.advances = (i.advances || []).filter((x, k) => keep.advances.includes(k));
    i.present = num(val('hsPresent'));
    i.restDaysWorked = num(val('hsRest'));
    i.leave = { ...(i.leave || {}), unpaid: num(val('hsUnpaid')) };
    i.absentDays = num(val('hsAbsent'));
    i.commission = num(val('hsComm')); i.bonus = num(val('hsBonus')); i.zakat = num(val('hsZakat'));
    i.extraEarnings = num(val('hsXEA')) ? [{ label: val('hsXEL').trim() || 'Other earning', amount: num(val('hsXEA')), kind: 'other' }] : [];
    i.extraDeductions = num(val('hsXDA')) ? [{ label: val('hsXDL').trim() || 'Deduction', amount: num(val('hsXDA')) }] : [];
    try {
      const cfg = await hrConfig();
      const doc = slipDoc(e, s.month, i, cfg, { status: 'draft', createdAt: s.createdAt || nowIso(), editedAt: nowIso(), editedBy: by().uid });
      await F().setDoc(dref('hr_payslips', id), doc);
      const slips = (window.__hrSlips || []).map((x) => (x.id === id ? doc : x));
      await F().updateDoc(dref('hr_payroll', s.month), { ...totalsOf(slips), updatedAt: nowIso() });
      window.closeModal('mHrSlip'); toast('Payslip updated ✓'); hrPayroll();
    } catch (err) { toast('Error: ' + err.message, 'error'); }
  };

  const logEntry = (action, note) => ({ at: nowIso(), by: by().uid, byName: by().name, action, note: note || '' });

  window.hrApprove = async function () {
    const month = window.__hrMonth, slips = window.__hrSlips || [], run = window.__hrRun;
    if (!slips.length) return;
    const warn = slips.filter((s) => (s.notes || []).length).length;
    if (!confirm(`Approve and lock ${P().monthLabel(month)} for ${slips.length} employee(s), net ${fmt(slips.reduce((t, s) => t + s.net, 0))}?${warn ? `\n\n${warn} payslip(s) have a warning — check them first.` : ''}\n\nStaff can then see their payslips in the Sales App.`)) return;
    try {
      const b = F().writeBatch(X().db());
      slips.forEach((s) => b.update(dref('hr_payslips', s.id), { status: 'approved', approvedAt: nowIso() }));
      b.update(dref('hr_payroll', month), { status: 'approved', approvedAt: nowIso(), approvedBy: by().uid, ...totalsOf(slips), log: [...(run.log || []), logEntry('approved')] });
      await b.commit(); toast('Payroll approved and locked ✓'); hrPayroll();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  window.hrReopen = async function () {
    const month = window.__hrMonth, slips = window.__hrSlips || [], run = window.__hrRun;
    const why = prompt(`Reopen ${P().monthLabel(month)} to change it? Staff stop seeing these payslips until it is approved again.\n\nReason:`);
    if (!why) return;
    try {
      const b = F().writeBatch(X().db());
      slips.forEach((s) => b.update(dref('hr_payslips', s.id), { status: 'draft' }));
      b.update(dref('hr_payroll', month), { status: 'draft', log: [...(run.log || []), logEntry('reopened', why)] });
      await b.commit(); toast('Payroll reopened'); hrPayroll();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  window.hrMarkPaid = async function () {
    const month = window.__hrMonth, slips = window.__hrSlips || [], run = window.__hrRun;
    const claimIds = slips.flatMap((s) => [...((s.inputs || {}).claims || []), ...((s.inputs || {}).overtime || [])].map((c) => c.id)).filter(Boolean);
    const advIds = [...new Set(slips.flatMap((s) => ((s.inputs || {}).advances || []).map((a) => a.id)))];
    if (!confirm(`Mark ${P().monthLabel(month)} as paid?\n\nThis also marks ${claimIds.length} claim / overtime item(s) as paid and records ${advIds.length} advance instalment(s) as deducted from salary.`)) return;
    try {
      const b = F().writeBatch(X().db());
      const at = nowIso();
      slips.forEach((s) => b.update(dref('hr_payslips', s.id), { status: 'paid', paidAt: at }));
      claimIds.forEach((id) => b.update(dref('hr_claims', id), { status: 'paid', payrollMonth: month, paidAt: at }));
      if (advIds.length && window.applySalaryDeduction) {
        const advs = await Promise.all(advIds.map((id) => F().getDoc(dref('staff_advances', id)).catch(() => null)));
        advs.forEach((d) => {
          if (!d || !d.exists()) return;
          try { b.update(dref('staff_advances', d.id), window.applySalaryDeduction({ id: d.id, ...d.data() }, month, by())); } catch (e) { /* already deducted */ }
        });
      }
      b.update(dref('hr_payroll', month), { status: 'paid', paidAt: at, paidBy: by().uid, log: [...(run.log || []), logEntry('paid')] });
      await b.commit(); toast('Payroll marked as paid ✓'); hrPayroll(); X().updateBadges();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  const slipCtx = (s, cfg) => ({ company: cfg.company || s.company, employee: s.employee || {}, footer: cfg.slipFooter });
  window.hrViewSlip = async function (id) {
    const s = (window.__hrSlips || []).find((x) => x.id === id); if (!s) return;
    const cfg = await hrConfig();
    X().modal('mHrView', `🧾 Payslip — ${esc(s.name)}`, `<style>${P().SLIP_CSS.replace(/body\{[^}]*\}/, '').replace(/@media print\{[^}]*\}\}/, '')}</style><div style="background:#fff;color:#111;border-radius:6px">${P().slipHtml(s, slipCtx(s, cfg))}</div>`,
      `<button class="btn btn-ghost" onclick="closeModal('mHrView')">Close</button><button class="btn btn-primary" onclick="hrPrintSlips('${esc(id)}')">🖨️ Print / PDF</button>`, true);
  };
  window.hrPrintSlips = async function (id) {
    const cfg = await hrConfig();
    const slips = (window.__hrSlips || []).filter((s) => !id || s.id === id);
    printHtml(P().printDoc(`Payslips ${window.__hrMonth}`, slips.map((s) => P().slipHtml(s, slipCtx(s, cfg))).join('')));
  };
  const empsForCsv = () => (window.__hrSlips || []).map((s) => ({ uid: s.uid, ...(s.employee || {}) }));
  window.hrBankCsv = () => dl(`salary-bank-${window.__hrMonth}.csv`, P().bankCsv(window.__hrSlips || [], empsForCsv(), `Salary ${window.__hrMonth}`));
  window.hrRegisterCsv = () => dl(`payroll-register-${window.__hrMonth}.csv`, P().registerCsv(window.__hrSlips || []));
  window.hrStatCsv = (which) => dl(`${which === 'contrib' ? 'contributions-tax' : which}-${window.__hrMonth}.csv`,
    which === 'contrib' ? P().contributionsCsv(window.__hrSlips || [], empsForCsv()) : P().statutoryCsv(which, window.__hrSlips || [], empsForCsv()));
  window.hrCashList = async function () {
    const cfg = await hrConfig();
    const rows = P().cashList(window.__hrSlips || []);
    if (!rows.length) { toast('Nobody is paid in cash this month'); return; }
    const total = rows.reduce((t, r) => t + r.amount, 0);
    printHtml(P().printDoc('Cash pay list', `<div class="slip"><div class="hdr"><div><h1>${esc(cfg.company.name || '')}</h1></div><div><strong>CASH PAY LIST</strong><div>${esc(P().monthLabel(window.__hrMonth))}</div></div></div>
      <table><thead><tr><th>Staff no</th><th>Name</th><th class="r">Amount (RM)</th><th style="width:34%">Received by (signature &amp; date)</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.staffNo || '')}</td><td>${esc(r.name)}</td><td class="r">${r.amount.toFixed(2)}</td><td style="height:34px"></td></tr>`).join('')}
      <tr class="tot"><td></td><td>Total</td><td class="r">${total.toFixed(2)}</td><td></td></tr></tbody></table></div>`));
  };

  // Year totals and EA forms
  async function hrPayrollYear() {
    loading();
    try {
      const year = window.__hrYear;
      const [slipSnap, runSnap, emps, cfg] = await Promise.all([
        F().getDocs(F().query(col('hr_payslips'), F().where('year', '==', year))).catch(() => none),
        F().getDocs(F().query(col('hr_payroll'), F().where('year', '==', year))).catch(() => none),
        employees(), hrConfig(),
      ]);
      const slips = docs(slipSnap).filter((s) => s.status !== 'draft');
      window.__hrYearSlips = slips; window.__hrEmps = emps;
      const runs = docs(runSnap).sort((a, b) => a.month.localeCompare(b.month));
      const rulesMode = RULES(cfg);
      const people = [...new Set(slips.map((s) => s.uid))].map((uid) => { const e = emps.find((x) => x.uid === uid) || { uid, name: (slips.find((s) => s.uid === uid) || {}).name }; return { e, ea: P().eaForm(year, slips, e) }; })
        .sort((a, b) => String(a.e.name).localeCompare(String(b.e.name)));
      if (rulesMode) { main().innerHTML = yearRulesHtml(year, runs, people); return; }
      main().innerHTML = `
        <div class="pbar"><div><div class="page-title">Payroll</div><div class="page-sub">Year totals and EA forms (approved and paid months)</div></div></div>
        ${tabs('year', [['run', '🗓️ Monthly payroll'], ['year', '📊 Year totals &amp; EA forms']], 'hrPayTab')}
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px"><label class="flbl" style="margin:0">Year</label>
          <input type="number" class="finp" style="width:110px" value="${year}" onchange="window.__hrYear=Number(this.value);hrPayroll()">
          <span style="flex:1"></span>${people.length ? '<button class="btn btn-primary" onclick="hrPrintEA()">🖨️ Print all EA statements</button>' : ''}</div>
        <div class="card" style="margin-bottom:12px"><div class="twrap"><table><thead><tr><th>Month</th><th>Status</th><th>Staff</th><th>Gross</th><th>Net</th><th>EPF</th><th>SOCSO + EIS</th><th>PCB</th><th>Company cost</th></tr></thead><tbody>${
          runs.map((r) => `<tr><td>${esc(P().monthLabel(r.month))}</td><td><span class="badge ${(RUN_BADGE[r.status] || ['badge-gray'])[0]}">${esc(r.status)}</span></td><td>${r.count || ''}</td><td>${fmt(r.gross)}</td><td>${fmt(r.net)}</td><td>${fmt(r.epf)}</td><td>${fmt(num(r.socso) + num(r.eis))}</td><td>${fmt(r.pcb)}</td><td><strong>${fmt(r.employerCost)}</strong></td></tr>`).join('')
          || `<tr><td colspan="9" style="text-align:center;color:var(--tx3);padding:24px">No payroll in ${year}</td></tr>`}</tbody></table></div></div>
        <div class="card"><div class="twrap"><table id="hrEaTbl"><thead><tr><th>Employee</th><th>Months</th><th>Total pay</th><th>EPF</th><th>SOCSO</th><th>EIS</th><th>PCB</th><th>Zakat</th><th></th></tr></thead><tbody>${
          people.map(({ e, ea }) => `<tr><td><strong>${esc(e.name)}</strong></td><td>${ea.months}</td><td>${fmt(ea.grossTotal)}</td><td>${fmt(ea.epf)}</td><td>${fmt(ea.socso)}</td><td>${fmt(ea.eis)}</td><td>${fmt(ea.pcb)}</td><td>${ea.zakat ? fmt(ea.zakat) : '—'}</td>
            <td><button class="btn btn-ghost" ${small} onclick="hrPrintEA('${esc(e.uid)}')">🧾 EA</button></td></tr>`).join('')
          || '<tr><td colspan="9" style="text-align:center;color:var(--tx3);padding:24px">No approved payslips this year</td></tr>'}</tbody></table></div></div>`;
    } catch (e) { failed(e); }
  }
  /** Year totals outside Malaysia: each contribution and the tax, and yearly pay statements. */
  function yearRulesHtml(year, runs, people) {
    const names = [];
    people.forEach(({ ea }) => (ea.contributions || []).forEach((c) => { if (!names.some((x) => x.id === c.id)) names.push(c); }));
    const taxName = (people.find(({ ea }) => ea.tax && ea.tax.name) || { ea: { tax: {} } }).ea.tax.name;
    return `
        <div class="pbar"><div><div class="page-title">Payroll</div><div class="page-sub">Year totals and pay statements (approved and paid months)</div></div></div>
        ${tabs('year', [['run', '🗓️ Monthly payroll'], ['year', '📊 Year totals &amp; statements']], 'hrPayTab')}
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:12px"><label class="flbl" style="margin:0">Year</label>
          <input type="number" class="finp" style="width:110px" value="${year}" onchange="window.__hrYear=Number(this.value);hrPayroll()">
          <span style="flex:1"></span>${people.length ? '<button class="btn btn-primary" onclick="hrPrintEA()">🖨️ Print all yearly statements</button>' : ''}</div>
        <div class="card" style="margin-bottom:12px"><div class="twrap"><table><thead><tr><th>Month</th><th>Status</th><th>Staff</th><th>Gross</th><th>Net</th><th>Deducted (staff)</th><th>Employer contributions</th><th>Company cost</th></tr></thead><tbody>${
          runs.map((r) => `<tr><td>${esc(P().monthLabel(r.month))}</td><td><span class="badge ${(RUN_BADGE[r.status] || ['badge-gray'])[0]}">${esc(r.status)}</span></td><td>${r.count || ''}</td><td>${fmt(r.gross)}</td><td>${fmt(r.net)}</td><td>${fmt(r.contribEe)}</td><td>${fmt(r.contribEr)}</td><td><strong>${fmt(r.employerCost)}</strong></td></tr>`).join('')
          || `<tr><td colspan="8" style="text-align:center;color:var(--tx3);padding:24px">No payroll in ${year}</td></tr>`}</tbody></table></div></div>
        <div class="card"><div class="twrap"><table id="hrEaTbl"><thead><tr><th>Employee</th><th>Months</th><th>Total pay</th>${names.map((c) => `<th>${esc(c.name)}</th>`).join('')}${taxName ? `<th>${esc(taxName)}</th>` : ''}<th></th></tr></thead><tbody>${
          people.map(({ e, ea }) => `<tr><td><strong>${esc(e.name)}</strong></td><td>${ea.months}</td><td>${fmt(ea.grossTotal)}</td>${names.map((c) => `<td>${fmt(((ea.contributions || []).find((x) => x.id === c.id) || {}).ee)}</td>`).join('')}${taxName ? `<td>${fmt(ea.tax.amount)}</td>` : ''}
            <td><button class="btn btn-ghost" ${small} onclick="hrPrintEA('${esc(e.uid)}')">🧾 Statement</button></td></tr>`).join('')
          || `<tr><td colspan="${4 + names.length + (taxName ? 1 : 0)}" style="text-align:center;color:var(--tx3);padding:24px">No approved payslips this year</td></tr>`}</tbody></table></div></div>`;
  }
  window.hrPrintEA = async function (uid) {
    const cfg = await hrConfig();
    const year = window.__hrYear, slips = window.__hrYearSlips || [];
    const uids = uid ? [uid] : [...new Set(slips.map((s) => s.uid))];
    const blocks = uids.map((u) => {
      const e = (window.__hrEmps || []).find((x) => x.uid === u) || { uid: u, ...((slips.find((s) => s.uid === u) || {}).employee || {}) };
      return P().eaHtml(P().eaForm(year, slips, e), { company: cfg.company, employee: e });
    }).join('');
    printHtml(P().printDoc(`EA ${year}`, blocks));
  };

  // ═══════════════ LEAVE ═══════════════
  window.__hrLeaveTab = window.__hrLeaveTab || 'requests';
  window.__hrLeaveMonth = window.__hrLeaveMonth || ymNow();
  const LV_BADGE = { pending: 'badge-yellow', approved: 'badge-green', rejected: 'badge-red', cancelled: 'badge-gray' };
  const lvType = (t) => (L().LEAVE_TYPES[t] || {}).label || t;
  const lvDates = (r) => `${esc(r.from)}${r.to && r.to !== r.from ? ' → ' + esc(r.to) : ''}${r.half ? ` (${r.half.toUpperCase()})` : ''}`;

  async function hrLeave() {
    loading();
    try {
      const [snap, emps, cfg] = await Promise.all([F().getDocs(col('hr_leave')).catch(() => none), employees(), hrConfig()]);
      window.__hrEmps = emps;
      const all = docs(snap).sort((a, b) => String(b.createdAt || b.from || '').localeCompare(String(a.createdAt || a.from || '')));
      window.__hrLeaveRows = all;
      const pending = all.filter((r) => r.status === 'pending');
      const tab = window.__hrLeaveTab;
      const t0 = today();
      const offToday = all.filter((r) => r.status === 'approved' && r.from <= t0 && (r.to || r.from) >= t0);
      const pol = policy(cfg);
      const row = (r, actions) => `<tr><td><strong>${esc(r.staffName || empName(r.uid))}</strong></td><td>${esc(lvType(r.type))}</td><td style="font-size:12px">${lvDates(r)}</td><td>${r.days}</td>
        <td style="max-width:240px;font-size:12px">${esc(r.reason || '')}${r.note ? `<div style="color:var(--tx3)">↳ ${esc(r.note)}</div>` : ''}</td>
        <td><span class="badge ${LV_BADGE[r.status] || 'badge-gray'}">${esc(r.status)}</span></td><td style="white-space:nowrap">${actions(r)}</td></tr>`;
      const head = '<thead><tr><th>Employee</th><th>Leave</th><th>Dates</th><th>Days</th><th>Reason</th><th>Status</th><th></th></tr></thead>';
      let body;
      if (tab === 'requests') {
        body = `<table id="hrLvTbl">${head}<tbody>${pending.map((r) => row(r, (x) => `<button class="btn btn-primary" ${small} onclick="hrLeaveDecide('${esc(x.id)}','approved')">✓ Approve</button> <button class="btn btn-danger" ${small} onclick="hrLeaveDecide('${esc(x.id)}','rejected')">✕</button>`)).join('')
          || '<tr><td colspan="7" style="text-align:center;color:var(--tx3);padding:30px">No leave requests waiting</td></tr>'}</tbody></table>`;
      } else if (tab === 'calendar') {
        const month = window.__hrLeaveMonth;
        const cal = L().calendar(all, month);
        const first = new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1)).getUTCDay();
        const hol = new Set(pol.holidays || []);
        const cells = Array(first).fill('<div></div>').concat(Object.entries(cal).map(([d, rs]) => {
          const wd = new Date(Date.parse(d + 'T00:00:00Z')).getUTCDay();
          const off = pol.restDays.includes(wd) || hol.has(d);
          return `<div style="min-height:74px;border:1px solid var(--bdr);border-radius:6px;padding:4px;background:${off ? 'var(--bg3)' : 'var(--bg2)'}">
            <div style="font-size:11px;color:var(--tx3);display:flex;justify-content:space-between"><span>${+d.slice(8)}</span>${hol.has(d) ? `<span title="${esc((cfg.holidayNames || {})[d] || 'Public holiday')}">🎌</span>` : ''}</div>
            ${rs.map((r) => `<div style="font-size:10px;padding:1px 4px;border-radius:4px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;background:${r.status === 'pending' ? 'rgba(234,179,8,.18)' : 'rgba(34,197,94,.18)'}" title="${esc(r.staffName || empName(r.uid))} · ${esc(lvType(r.type))}${r.status === 'pending' ? ' (waiting)' : ''}">${esc(r.staffName || empName(r.uid))}</div>`).join('')}</div>`;
        }));
        body = `<div style="display:flex;gap:10px;align-items:center;margin-bottom:10px"><input type="month" class="finp" style="width:170px" value="${esc(month)}" onchange="window.__hrLeaveMonth=this.value;hrLeave()">
          <span style="font-size:11px;color:var(--tx3)">Green = approved · yellow = waiting · grey = rest day / holiday</span></div>
          <div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;font-size:11px;font-weight:600;color:var(--tx3);margin-bottom:4px">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div>${d}</div>`).join('')}</div>
          <div style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px">${cells.join('')}</div>`;
      } else if (tab === 'balances') {
        const yr = Number(t0.slice(0, 4));
        const types = ['annual', 'sick', 'hospital', 'unpaid'];
        body = `<table id="hrLvTbl"><thead><tr><th>Employee</th>${types.map((k) => `<th>${esc(lvType(k))}</th>`).join('')}</tr></thead><tbody>${
          emps.filter((e) => e.status !== 'left').map((e) => { const b = L().balances(e, all.filter((r) => r.uid === e.uid), yr, pol);
            return `<tr><td><strong>${esc(e.name)}</strong><div style="font-size:10px;color:var(--tx3)">joined ${esc(e.joinDate || '—')}</div></td>${types.map((k) => `<td>${b[k].balance == null ? `${b[k].taken} taken` : `<strong>${b[k].balance}</strong> <span style="font-size:10px;color:var(--tx3)">of ${b[k].entitled + b[k].carried}${b[k].pending ? ` · ${b[k].pending} waiting` : ''}</span>`}</td>`).join('')}</tr>`; }).join('')
          || '<tr><td colspan="5" style="text-align:center;color:var(--tx3);padding:30px">Add employees first</td></tr>'}</tbody></table>`;
      } else {
        body = `<table id="hrLvTbl">${head}<tbody>${all.map((r) => row(r, (x) => (x.status === 'approved' && x.from > t0 ? `<button class="btn btn-ghost" ${small} onclick="hrLeaveDecide('${esc(x.id)}','cancelled')">Cancel</button>` : ''))).join('')
          || '<tr><td colspan="7" style="text-align:center;color:var(--tx3);padding:30px">No leave yet</td></tr>'}</tbody></table>`;
      }
      main().innerHTML = `
        <div class="pbar"><div><div class="page-title">Leave</div><div class="page-sub">Requests from the Sales App, the leave calendar and balances</div></div>
          <div class="srch-bar"><input class="srch-inp" placeholder="Search…" oninput="filterTable(this,'hrLvTbl')"></div></div>
        <div class="kpi-grid">
          <div class="kpi" style="--kpi-color:var(--ylw)" onclick="hrLeaveTab('requests')"><div class="kpi-ico">📝</div><div class="kpi-val">${pending.length}</div><div class="kpi-lbl">Waiting approval</div></div>
          <div class="kpi" style="--kpi-color:var(--blu)" onclick="hrLeaveTab('calendar')"><div class="kpi-ico">🌴</div><div class="kpi-val">${offToday.length}</div><div class="kpi-lbl">On leave today</div><div class="kpi-sub" style="font-size:11px;color:var(--tx3)">${esc(offToday.map((r) => r.staffName || empName(r.uid)).join(', '))}</div></div>
        </div>
        <div style="margin-bottom:10px"><button class="btn btn-primary" onclick="hrAddLeave()">+ Record leave</button></div>
        ${tabs(tab, [['requests', `Requests (${pending.length})`], ['calendar', 'Calendar'], ['balances', 'Balances'], ['all', `All (${all.length})`]], 'hrLeaveTab')}
        <div class="card"><div class="twrap">${body}</div></div>`;
    } catch (e) { failed(e); }
  }
  window.hrLeaveTab = (t) => { window.__hrLeaveTab = t; hrLeave(); };

  window.hrLeaveDecide = async function (id, status) {
    const r = (window.__hrLeaveRows || []).find((x) => x.id === id); if (!r) return;
    let note = '';
    if (status === 'rejected') { note = prompt(`Reject ${r.staffName || ''}'s ${lvType(r.type).toLowerCase()}? Reason (the employee sees it):`); if (note === null) return; }
    if (status === 'cancelled' && !confirm('Cancel this approved leave?')) return;
    try {
      const cfg = await hrConfig();
      // Chain of command: above my step's limit, approving passes it up.
      const next = status === 'approved' && r.atRole && window._hrPassesTo ? await window._hrPassesTo('leave', r) : '';
      if (next && !confirm(`${r.days} day(s) is above your limit. Approve and pass it up to ${window.StaffRoles ? window.StaffRoles.label(next) : next}?`)) return;
      const patch = { status, decidedAt: nowIso(), decidedBy: by().uid, decidedByName: by().name, note: note || r.note || '' };
      if (status === 'approved') {
        patch.days = L().countDays(r, policy(cfg));
        const e = (window.__hrEmps || []).find((x) => x.uid === r.uid);
        if (e) {
          const b = L().balances(e, (window.__hrLeaveRows || []).filter((x) => x.uid === r.uid && x.id !== id), Number(r.from.slice(0, 4)), policy(cfg))[r.type];
          if (b && b.balance != null && patch.days > b.balance && !confirm(`${e.name} has ${b.balance} day(s) of ${lvType(r.type).toLowerCase()} left; this takes ${patch.days}. Approve anyway?`)) return;
        }
      }
      if (r.atRole && r.status === 'pending' && ['approved', 'rejected'].includes(status) && window._hrChain) {
        const res = await window._hrChain('hr_leave', 'leave', id, r, status === 'approved', patch.note, status === 'approved' && patch.days <= Number(r.days || 0) ? { days: patch.days } : null);
        toast(res && !res.final ? `Passed up to ${window.StaffRoles ? window.StaffRoles.label(res.next) : res.next} ✓` : `Leave ${status} ✓`); hrLeave(); X().updateBadges();
        return;
      }
      await F().updateDoc(dref('hr_leave', id), patch);
      toast(`Leave ${status} ✓`); hrLeave(); X().updateBadges();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  window.hrAddLeave = async function () {
    const emps = (window.__hrEmps || await employees()).filter((e) => e.status !== 'left');
    X().modal('mHrLv', '🌴 Record leave', `
      ${field('Employee', `<select class="finp" id="hlEmp">${emps.map((e) => `<option value="${esc(e.uid)}">${esc(e.name)}</option>`).join('')}</select>`)}
      ${field('Leave', `<select class="finp" id="hlType">${Object.entries(L().LEAVE_TYPES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}</select>`)}
      <div class="frow">${field('From', inp('hlFrom', today(), 'date'))}${field('To', inp('hlTo', today(), 'date'))}</div>
      ${field('Half day (one day only)', `<select class="finp" id="hlHalf">${sel('', [['', 'Full day'], ['am', 'Morning'], ['pm', 'Afternoon']])}</select>`)}
      ${field('Reason / note', inp('hlReason', ''))}`,
      `<button class="btn btn-ghost" onclick="closeModal('mHrLv')">Cancel</button><button class="btn btn-primary" onclick="hrSaveLeave()">💾 Save as approved</button>`);
  };
  window.hrSaveLeave = async function () {
    const cfg = await hrConfig();
    const e = (window.__hrEmps || []).find((x) => x.uid === val('hlEmp')); if (!e) return;
    const req = { uid: e.uid, type: val('hlType'), from: val('hlFrom'), to: val('hlTo') || val('hlFrom'), half: val('hlFrom') === val('hlTo') ? val('hlHalf') : '' };
    const err = L().validate(req, e, (window.__hrLeaveRows || []).filter((r) => r.uid === e.uid), policy(cfg));
    if (err && !(/^Not enough/.test(err) && confirm(err + '\n\nRecord it anyway?'))) { if (!/^Not enough/.test(err)) toast(err, 'error'); return; }
    try {
      await F().addDoc(col('hr_leave'), { ...req, days: L().countDays(req, policy(cfg)), staffName: e.name, reason: val('hlReason').trim(), status: 'approved',
        createdAt: nowIso(), createdBy: by().uid, decidedAt: nowIso(), decidedBy: by().uid, decidedByName: by().name, byAdmin: true });
      window.closeModal('mHrLv'); toast('Leave recorded ✓'); hrLeave();
    } catch (err2) { toast('Error: ' + err2.message, 'error'); }
  };

  // ═══════════════ CLAIMS & OVERTIME ═══════════════
  window.__hrClaimTab = window.__hrClaimTab || 'pending';
  const CL_BADGE = { pending: 'badge-yellow', approved: 'badge-blue', paid: 'badge-green', rejected: 'badge-red', cancelled: 'badge-gray' };
  const CL_LABEL = { pending: 'waiting', approved: 'approved — next payroll', paid: 'paid', rejected: 'rejected', cancelled: 'cancelled' };

  async function hrClaims() {
    loading();
    try {
      const [snap, emps, cfg] = await Promise.all([F().getDocs(col('hr_claims')).catch(() => none), employees(), hrConfig()]);
      window.__hrEmps = emps;
      const all = docs(snap).sort((a, b) => String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || '')));
      window.__hrClaimRows = all;
      const tab = window.__hrClaimTab;
      const pick = { pending: (r) => r.status === 'pending', approved: (r) => r.status === 'approved', paid: (r) => r.status === 'paid', all: () => true }[tab] || (() => true);
      const rows = all.filter(pick);
      const pend = all.filter((r) => r.status === 'pending');
      const waiting = all.filter((r) => r.status === 'approved');
      const otValue = (r) => { const e = emps.find((x) => x.uid === r.uid); return e ? P().overtimePay({ dayType: r.dayType, hours: r.hours }, e.pay || {}, cfg) : 0; };
      const amountOf = (r) => (r.kind === 'overtime' ? otValue(r) : num(r.approvedAmount ?? r.amount));
      const what = (r) => r.kind === 'overtime'
        ? `⏱️ Overtime · ${esc(P().OT_DAY[r.dayType] || 'Normal day')} · ${r.hours} h`
        : `🧾 ${esc(r.claimType || 'Claim')}${r.description ? `<div style="font-size:11px;color:var(--tx3)">${esc(r.description)}</div>` : ''}`;
      const actions = (r) => r.status === 'pending'
        ? `<button class="btn btn-primary" ${small} onclick="hrClaimDecide('${esc(r.id)}','approved')">✓</button> <button class="btn btn-danger" ${small} onclick="hrClaimDecide('${esc(r.id)}','rejected')">✕</button>`
        : r.status === 'approved' ? `<button class="btn btn-ghost" ${small} onclick="hrClaimDecide('${esc(r.id)}','pending')">Undo</button>` : '';
      main().innerHTML = `
        <div class="pbar"><div><div class="page-title">Claims &amp; Overtime</div><div class="page-sub">Approved items are paid with the next payroll</div></div>
          <div class="srch-bar"><input class="srch-inp" placeholder="Search…" oninput="filterTable(this,'hrClTbl')"></div></div>
        <div class="kpi-grid">
          <div class="kpi" style="--kpi-color:var(--ylw)" onclick="hrClaimTab('pending')"><div class="kpi-ico">📝</div><div class="kpi-val">${pend.length}</div><div class="kpi-lbl">Waiting approval</div></div>
          <div class="kpi" style="--kpi-color:var(--blu)" onclick="hrClaimTab('approved')"><div class="kpi-ico">💳</div><div class="kpi-val">${fmt(waiting.reduce((t, r) => t + amountOf(r), 0))}</div><div class="kpi-lbl">For next payroll (${waiting.length})</div></div>
        </div>
        <div style="display:flex;gap:8px;margin-bottom:10px"><button class="btn btn-primary" onclick="hrAddClaim('claim')">+ Claim</button><button class="btn btn-ghost" onclick="hrAddClaim('overtime')">+ Overtime</button></div>
        ${tabs(tab, [['pending', `Waiting (${pend.length})`], ['approved', `Approved (${waiting.length})`], ['paid', 'Paid'], ['all', `All (${all.length})`]], 'hrClaimTab')}
        <div class="card"><div class="twrap"><table id="hrClTbl"><thead><tr><th>Date</th><th>Employee</th><th>What</th><th>Amount</th><th>Receipt</th><th>Status</th><th></th></tr></thead><tbody>${
          rows.map((r) => `<tr><td style="font-size:12px">${esc(r.date || '')}</td><td><strong>${esc(r.staffName || empName(r.uid))}</strong></td><td>${what(r)}</td>
            <td><strong>${fmt(amountOf(r))}</strong>${r.kind === 'overtime' ? '<div style="font-size:10px;color:var(--tx3)">at current pay</div>' : ''}</td>
            <td>${r.receiptUrl ? `<a href="${esc(r.receiptUrl)}" target="_blank" rel="noopener">📎 View</a>` : '—'}</td>
            <td><span class="badge ${CL_BADGE[r.status] || 'badge-gray'}">${esc(CL_LABEL[r.status] || r.status)}</span>${r.payrollMonth ? `<div style="font-size:10px;color:var(--tx3)">${esc(r.payrollMonth)}</div>` : ''}${r.note ? `<div style="font-size:10px;color:var(--tx3)">↳ ${esc(r.note)}</div>` : ''}</td>
            <td style="white-space:nowrap">${actions(r)}</td></tr>`).join('')
          || '<tr><td colspan="7" style="text-align:center;color:var(--tx3);padding:30px">Nothing here</td></tr>'}</tbody></table></div></div>`;
    } catch (e) { failed(e); }
  }
  window.hrClaimTab = (t) => { window.__hrClaimTab = t; hrClaims(); };

  window.hrClaimDecide = async function (id, status) {
    const r = (window.__hrClaimRows || []).find((x) => x.id === id); if (!r) return;
    let note = r.note || '';
    if (status === 'rejected') { const n = prompt('Reason (the employee sees it):'); if (n === null) return; note = n; }
    try {
      if (r.atRole && r.status === 'pending' && ['approved', 'rejected'].includes(status) && window._hrChain) {
        const kind = r.kind === 'overtime' ? 'overtime' : 'claim';
        const next = status === 'approved' ? await window._hrPassesTo(kind, r) : '';
        if (next && !confirm(`Above your limit. Approve and pass it up to ${window.StaffRoles ? window.StaffRoles.label(next) : next}?`)) return;
        const res = await window._hrChain('hr_claims', kind, id, r, status === 'approved', note);
        toast(res && !res.final ? `Passed up to ${window.StaffRoles ? window.StaffRoles.label(res.next) : res.next} ✓` : `Marked ${status} ✓`); hrClaims(); X().updateBadges();
        return;
      }
      await F().updateDoc(dref('hr_claims', id), { status, note, decidedAt: nowIso(), decidedBy: by().uid, decidedByName: by().name });
      toast(status === 'pending' ? 'Back to waiting' : `Marked ${status} ✓`); hrClaims(); X().updateBadges();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };

  window.hrAddClaim = async function (kind) {
    const cfg = await hrConfig();
    const emps = (window.__hrEmps || await employees()).filter((e) => e.status !== 'left');
    const types = cfg.claimTypes || ['Fuel', 'Toll & parking', 'Meals', 'Medical', 'Phone', 'Travel', 'Other'];
    X().modal('mHrCl', kind === 'overtime' ? '⏱️ Record overtime' : '🧾 Record claim', `
      ${field('Employee', `<select class="finp" id="hcEmp">${emps.map((e) => `<option value="${esc(e.uid)}">${esc(e.name)}</option>`).join('')}</select>`)}
      ${field('Date', inp('hcDate', today(), 'date'))}
      ${kind === 'overtime'
        ? `<div class="frow">${field('Day', `<select class="finp" id="hcDay">${sel('normal', Object.entries(P().OT_DAY))}</select>`)}${field('Hours', inp('hcHours', '', 'number', 'min="0.5" step="0.5"'), 'Normal day: overtime hours only. Rest day / holiday: all hours worked.')}</div>`
        : `<div class="frow">${field('Type', `<select class="finp" id="hcType">${types.map((t) => `<option>${esc(t)}</option>`).join('')}</select>`)}${field('Amount (RM)', inp('hcAmt', '', 'number', 'min="0" step="0.01"'))}</div>`}
      ${field('Description', inp('hcDesc', ''))}`,
      `<button class="btn btn-ghost" onclick="closeModal('mHrCl')">Cancel</button><button class="btn btn-primary" onclick="hrSaveClaim('${kind}')">💾 Save as approved</button>`);
  };
  window.hrSaveClaim = async function (kind) {
    const e = (window.__hrEmps || []).find((x) => x.uid === val('hcEmp')); if (!e) return;
    const data = { uid: e.uid, staffName: e.name, kind, date: val('hcDate'), description: val('hcDesc').trim(), status: 'approved',
      createdAt: nowIso(), createdBy: by().uid, decidedAt: nowIso(), decidedBy: by().uid, decidedByName: by().name, byAdmin: true };
    if (kind === 'overtime') { data.dayType = val('hcDay'); data.hours = num(val('hcHours')); if (!(data.hours > 0)) { toast('Enter the hours', 'error'); return; } }
    else { data.claimType = val('hcType'); data.amount = num(val('hcAmt')); if (!(data.amount > 0)) { toast('Enter the amount', 'error'); return; } }
    try { await F().addDoc(col('hr_claims'), data); window.closeModal('mHrCl'); toast('Saved ✓'); hrClaims(); }
    catch (err) { toast('Error: ' + err.message, 'error'); }
  };

  // ───────── Sidebar badges ─────────
  window.hrBadges = async function () {
    try {
      const q = F().query, w = F().where;
      const [lv, cl] = await Promise.all([
        F().getDocs(q(col('hr_leave'), w('status', '==', 'pending'))).catch(() => ({ size: 0 })),
        F().getDocs(q(col('hr_claims'), w('status', '==', 'pending'))).catch(() => ({ size: 0 })),
      ]);
      return { leave: lv.size || 0, claims: cl.size || 0 };
    } catch (e) { return { leave: 0, claims: 0 }; }
  };

  // ═══════════════ CASH SALARIES (Cashier) ═══════════════
  // Staff paid in cash, once the month's payroll is approved: the cashier
  // hands the money over and ticks each person off (cashPaidAt). Nothing
  // else on the payslip can change.
  async function hrCashPay() {
    loading();
    try {
      const month = window.__hrMonth;
      const q = F().query, w = F().where;
      const cfg = await hrConfig().catch(() => ({ company: {} }));
      const slips = docs(await F().getDocs(q(col('hr_payslips'), w('month', '==', month), w('payMethod', '==', 'cash'), w('status', 'in', ['approved', 'paid']))).catch(() => none))
        .filter((x) => x.net > 0).sort((a, b) => String(a.name).localeCompare(String(b.name)));
      window.__hrCashSlips = slips; window.__hrCashCfg = cfg;
      const paid = slips.filter((x) => x.cashPaidAt);
      const total = slips.reduce((t, x) => t + num(x.net), 0), left = slips.filter((x) => !x.cashPaidAt).reduce((t, x) => t + num(x.net), 0);
      main().innerHTML = `
        <div class="pbar"><div><div class="page-title">Cash Salaries</div><div class="page-sub">Staff paid in cash for an approved payroll month</div></div>
          <div class="srch-bar"><input class="srch-inp" placeholder="Search staff…" oninput="filterTable(this,'hrCashTbl')"></div></div>
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
          <label class="flbl" style="margin:0">Month</label><input type="month" class="finp" style="width:170px" value="${esc(month)}" onchange="window.__hrMonth=this.value;hrCashPay()">
          <span style="flex:1"></span>${slips.length ? '<button class="btn btn-ghost" onclick="hrCashPrint()">🖨️ Print list with signatures</button>' : ''}</div>
        <div class="kpi-grid">
          <div class="kpi" style="--kpi-color:var(--blu)"><div class="kpi-ico">👥</div><div class="kpi-val">${slips.length}</div><div class="kpi-lbl">Paid in cash</div></div>
          <div class="kpi" style="--kpi-color:var(--ylw)"><div class="kpi-ico">💵</div><div class="kpi-val">${fmt(left)}</div><div class="kpi-lbl">Still to hand over</div></div>
          <div class="kpi" style="--kpi-color:var(--grn)"><div class="kpi-ico">✅</div><div class="kpi-val">${paid.length} / ${slips.length}</div><div class="kpi-lbl">Handed over · ${fmt(total)} in all</div></div>
        </div>
        <div class="card"><div class="twrap"><table id="hrCashTbl"><thead><tr><th>Staff no</th><th>Name</th><th>Net pay</th><th>Handed over</th><th></th></tr></thead><tbody>${
          slips.map((x) => `<tr><td style="font-size:11px">${esc(x.staffNo || '')}</td><td><strong>${esc(x.name)}</strong></td><td><strong>${fmt(x.net)}</strong></td>
            <td style="font-size:12px">${x.cashPaidAt ? `✅ ${esc(String(x.cashPaidAt).slice(0, 16).replace('T', ' '))}<div style="font-size:10px;color:var(--tx3)">by ${esc(x.cashPaidByName || '')}</div>` : '<span class="badge badge-yellow">not yet</span>'}</td>
            <td style="white-space:nowrap">${x.cashPaidAt ? '' : `<button class="btn btn-primary" ${small} onclick="hrCashGive('${esc(x.id)}')">💵 Mark handed over</button>`}</td></tr>`).join('')
          || `<tr><td colspan="5" style="text-align:center;color:var(--tx3);padding:30px">No cash salaries for ${esc(P().monthLabel(month))}.<div style="font-size:12px;margin-top:4px">They appear once the office approves the month's payroll.</div></td></tr>`}</tbody></table></div></div>`;
    } catch (e) { failed(e); }
  }
  window.hrCashGive = async function (id) {
    const x = (window.__hrCashSlips || []).find((r) => r.id === id); if (!x) return;
    if (!confirm(`Hand ${fmt(x.net)} cash salary to ${x.name}?`)) return;
    try {
      await F().updateDoc(dref('hr_payslips', id), { cashPaidAt: nowIso(), cashPaidBy: by().uid, cashPaidByName: by().name });
      toast('Recorded ✓'); hrCashPay();
    } catch (e) { toast('Error: ' + e.message, 'error'); }
  };
  window.hrCashPrint = function () {
    const rows = window.__hrCashSlips || [];
    const co = (window.__hrCashCfg || {}).company || {};
    const total = rows.reduce((t, r) => t + num(r.net), 0);
    printHtml(P().printDoc('Cash pay list', `<div class="slip"><div class="hdr"><div><h1>${esc(co.name || '')}</h1></div><div><strong>CASH PAY LIST</strong><div>${esc(P().monthLabel(window.__hrMonth))}</div></div></div>
      <table><thead><tr><th>Staff no</th><th>Name</th><th class="r">Amount (RM)</th><th style="width:34%">Received by (signature &amp; date)</th></tr></thead><tbody>
      ${rows.map((r) => `<tr><td>${esc(r.staffNo || '')}</td><td>${esc(r.name)}</td><td class="r">${num(r.net).toFixed(2)}</td><td style="height:34px"></td></tr>`).join('')}
      <tr class="tot"><td></td><td>Total</td><td class="r">${total.toFixed(2)}</td><td></td></tr></tbody></table></div>`));
  };

  Object.assign(window, { hrEmployees, hrSettings, hrPayroll, hrLeave, hrClaims, hrCashPay });
})();
