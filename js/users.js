// ═══════════════ USERS ═══════════════
// Cards: who they are, Call / WhatsApp, zone, status, last seen, and the
// actions (reset password, disable, delete, pay, devices, zone, ID).
let _usrList = [], _usrQ = '', _usrRole = '';
// Role names and icons: js/roles.js (StaffRoles), shared with the ERP.
const _ROLE_LABEL = new Proxy({}, { get: (t, r) => StaffRoles.label(r, { withShort: true }) });
const _ROLE_ICON = new Proxy({}, { get: (t, r) => StaffRoles.icon(r) });

async function loadUsers() {
  if(!isAdmin()){showToast('Access denied','error');return;}
  // Zone admins see only their zone's staff (the query is zone-scoped, as the
  // rules require). The owner sees everyone on All Zones, or only the zone
  // picked in Zone View.
  const uSnpAll = await _fetchUsers();
  _usrList = _scopeUsers(uSnpAll.docs.map(d=>({...d.data()})), false)
    .sort((a,b)=>(a.uid===CU.uid?-1:b.uid===CU.uid?1:0)||String(a.name||'').localeCompare(String(b.name||'')));
  renderUserCards();
}

// Malaysian mobile → 60…, for tel: and WhatsApp links.
function _intlPhone(p){return LOC.intl(p);}
function _ago(v){
  const ms=v&&v.toMillis?v.toMillis():v&&v.seconds?v.seconds*1000:Date.parse(v||'');
  if(!Number.isFinite(ms))return'';
  const m=Math.round((Date.now()-ms)/60000);
  return m<2?'just now':m<60?`${m} min ago`:m<1440?`${Math.round(m/60)} h ago`:`${Math.round(m/1440)} d ago`;
}

function renderUserCards(){
  const box=document.getElementById('usersList');if(!box)return;
  const q=_usrQ;
  const list=_usrList.filter(u=>(!_usrRole||(_usrRole==='disabled'?u.status==='disabled':u.role===_usrRole&&u.status!=='disabled'))
    &&(!q||[u.name,u.email,u.phone,u.jobTitle].join(' ').toLowerCase().includes(q)));
  if(!list.length){box.innerHTML=`<div style="text-align:center;color:var(--tx3);padding:30px">${_usrList.length?'No users match':'No users in this zone yet'}</div>`;return;}
  box.innerHTML=list.map(u=>{
    const isMe=u.uid===CU.uid, isOwnerUser=u.isOwner===true, active=u.status!=='disabled';
    const canToggle=!isMe&&!isOwnerUser&&!(u.role==='admin'&&!isStrictAdmin());
    const canDelete=isStrictAdmin()&&!isOwnerUser&&!isMe;
    const canPay=(!isMe||isOwner())&&!isOwnerUser;
    const zone=allZones.find(z=>z.id===u.zoneId);
    const ini=String(u.name||'?').trim().split(/\s+/).slice(0,2).map(w=>w[0]).join('').toUpperCase();
    const tel=_intlPhone(u.phone);
    const seen=_ago(u.lastSeen||u.lastLocationAt);
    const nm=escH(String(u.name||'').replace(/['\\]/g,''));
    const pay=Payslip.payProfile(u);
    const cell=(l,v)=>`<div class="uc-cell"><div class="uc-l">${l}</div><div class="uc-v">${v}</div></div>`;
    return`<div class="ucard${active?'':' uc-off'}">
      <div class="uc-top">
        <div class="uc-ava${active?' on':''}">${escH(ini)}</div>
        <div style="flex:1;min-width:0">
          <div class="uc-name">${escH(u.name||'—')}${isOwnerUser?' <span class="bdg bdg-acc" style="font-size:9px">👑 Owner</span>':''}${isMe?' <span class="bdg bdg-gry" style="font-size:9px">You</span>':''}</div>
          <div class="uc-sub">${u.email?`✉️ ${escH(u.email)}`:''}${u.phone?` · 📞 ${escH(u.phone)}`:''}</div>
        </div>
      </div>
      <div class="uc-mid">
        <div style="flex:1"><div class="uc-l">Designation</div><div style="font-weight:700">${_ROLE_ICON[u.role]||'👤'} ${escH(_ROLE_LABEL[u.role]||u.role||'—')}</div>${u.jobTitle?`<div style="font-size:11px;color:var(--tx3)">${escH(u.jobTitle)}</div>`:''}</div>
        ${tel?`<a class="btn btn-ghost btn-sm" href="tel:+${tel}">📞 Call</a><a class="btn btn-ghost btn-sm" href="https://wa.me/${tel}" target="_blank" rel="noopener">💬 WA</a>`:''}
      </div>
      <div class="uc-grid">
        ${cell('ID',`<span title="${escH(u.uid)}">${escH(String(u.uid||'').slice(0,6).toUpperCase())}</span>`)}
        ${cell('Pay',pay?`<span title="${pay.type==='daily'?'Daily rate':'Monthly salary'}">${escH(LOC.symbol+Math.round(pay.rate).toLocaleString(LOC.locale))}/${pay.type==='daily'?'day':'mo'}</span>`:'—')}
        ${cell('Zone',escH(zone?zone.name:(u.zoneName||'—')))}
        ${cell('Status',`<span style="color:${active?'var(--grn)':'var(--red)'}">${active?'Active':'Disabled'}</span>`)}
      </div>
      <div class="uc-dev">📱 <span style="flex:1">${seen?`Last seen ${escH(seen)}`:'Not seen yet'}${u.deviceLock===false?' · device lock off':''}</span>
        ${u.role==='sales_rep'?`<button class="btn btn-ghost btn-xs" onclick="viewRepDevices('${escH(u.uid)}','${nm}')" title="Trusted devices">Devices</button>`:''}
        <button class="btn btn-ghost btn-xs" onclick="showUserId('${escH(u.uid)}','${nm}','${escH(u.role||'')}')" title="Full user ID">🪪</button>
        ${isOwner()&&!isOwnerUser&&!isMe?`<button class="btn btn-ghost btn-xs" onclick="reassignUserZone('${escH(u.uid)}','${nm}')" title="Change zone">🗂️</button>`:''}
        ${_canChangeRoleOf(u)?`<button class="btn btn-ghost btn-xs" onclick="changeUserRole('${escH(u.uid)}')" title="Change role">🔁 Role</button>`:''}
      </div>
      <div class="uc-act">
        <button class="btn btn-ghost btn-sm" style="border-color:var(--blu);color:var(--blu)" onclick="openAdminResetPassword('${nm}','${escH(u.email||'')}')">🔒 Reset Password</button>
        ${!seen&&!isMe&&u.email?`<button class="btn btn-ghost btn-sm" onclick="resendStaffInvite('${escH(u.uid)}')" title="Send the set-your-password email again, and the message with the app link">📨 Invite</button>`:''}
        ${isOwner()&&window.__adminOtpOn&&['admin','super_admin'].includes(u.role)?`<button class="btn btn-ghost btn-sm" onclick="resetAdminOtp('${escH(u.uid)}','${nm}')" title="Lost phone: they set up the authenticator app again at their next sign-in">🔐 Reset sign-in codes</button>`:''}
        ${canToggle?`<button class="btn btn-ghost btn-sm" style="border-color:${active?'var(--ylw)':'var(--grn)'};color:${active?'var(--ylw)':'var(--grn)'}" onclick="toggleUser('${escH(u.uid)}','${escH(u.status||'active')}')">${active?'🚫 Disable':'✅ Enable'}</button>`:''}
        ${canPay?`<button class="btn btn-ghost btn-sm" onclick="openPaySettings('${escH(u.uid)}')">💰 Pay</button>`:''}
        ${canDelete?`<button class="btn btn-ghost btn-sm uc-del" onclick="deleteUser('${escH(u.uid)}','${nm}')">🗑️ Delete</button>`:''}
      </div>
    </div>`;}).join('');
}

// ── 💰 Pay settings: what the payslip is worked out from (js/payslip.js) ──
function openPaySettings(uid){
  if(!isAdmin()){showToast('Admin only','error');return;}
  const u=_usrList.find(x=>x.uid===uid)||allUsers.find(x=>x.uid===uid);
  if(!u){showToast('User not found','error');return;}
  if(uid===CU.uid&&!isOwner()){showToast('Ask the owner to set your own pay','warn');return;}
  const p=u.pay||{};
  document.getElementById('paySetPop')?.remove();
  const el=document.createElement('div');
  el.id='paySetPop';
  el.style.cssText='position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:16px';
  el.innerHTML=`<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);padding:18px;width:100%;max-width:400px;box-shadow:var(--sh)">
    <div style="font-family:Syne,sans-serif;font-weight:800;margin-bottom:4px">💰 Pay — ${escH(u.name||'')}</div>
    <div style="font-size:11px;color:var(--tx3);margin-bottom:12px">Used for the payslip on the Attendance page.</div>
    <div class="fgrp"><label class="flbl">Paid</label><select class="finp" id="psType" onchange="document.getElementById('psMonthly').style.display=this.value==='monthly'?'':'none'">
      <option value="">Not set</option><option value="monthly"${p.type==='monthly'?' selected':''}>Monthly salary</option><option value="daily"${p.type==='daily'?' selected':''}>Daily rate</option></select></div>
    <div class="fgrp"><label class="flbl">Rate (RM)</label><input class="finp" id="psRate" type="number" min="0" step="0.01" value="${escH(p.rate||'')}" placeholder="e.g. 1800 a month or 70 a day"></div>
    <div class="fgrp"><label class="flbl">Fixed allowance a month (RM)</label><input class="finp" id="psAllow" type="number" min="0" step="0.01" value="${escH(p.allowance||'')}" placeholder="0"></div>
    <div id="psMonthly" style="${p.type==='monthly'?'':'display:none'}">
      <label style="display:flex;gap:8px;align-items:center;font-size:12px;margin-bottom:8px"><input type="checkbox" id="psPro"${p.proRate?' checked':''}> Cut the salary for days not present</label>
      <div class="fgrp"><label class="flbl">Working days a month</label><input class="finp" id="psDays" type="number" min="1" max="31" value="${escH(p.workDays||26)}"></div>
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:12px">
      <button class="btn btn-ghost btn-sm" onclick="document.getElementById('paySetPop').remove()">Cancel</button>
      <button class="btn btn-primary btn-sm" onclick="savePaySettings('${escH(uid)}')">Save</button>
    </div></div>`;
  el.addEventListener('click',e=>{if(e.target===el)el.remove();});
  document.body.appendChild(el);
}
async function savePaySettings(uid){
  const type=document.getElementById('psType').value;
  const rate=Math.round((parseFloat(document.getElementById('psRate').value)||0)*100)/100;
  const allowance=Math.max(0,Math.round((parseFloat(document.getElementById('psAllow').value)||0)*100)/100);
  if(type&&!(rate>0)){showToast('Enter the rate','error');return;}
  const days=Math.floor(Number(document.getElementById('psDays').value));
  const pay=type?{type,rate,allowance,proRate:type==='monthly'&&document.getElementById('psPro').checked,workDays:days>=1&&days<=31?days:26,updatedAt:new Date().toISOString(),updatedBy:CU.uid}:null;
  try{
    await window.__SF.updateDoc(rootDocRef('users',uid),{pay});
    document.getElementById('paySetPop')?.remove();
    showToast('Pay saved','success');
    await loadCachedData();loadUsers();
    if(document.getElementById('pageAttendance')?.classList.contains('active'))loadPayslip();
  }catch(e){showToast('Could not save: '+e.message,'error');}
}

// ── 📂 Bulk import staff from a CSV (js/user-import.js) ──
let _uimp=null;
function openUserImport(){
  if(!isAdmin()){showToast('Admin only','error');return;}
  _uimp=null;
  document.getElementById('userImportPop')?.remove();
  const el=document.createElement('div');
  el.id='userImportPop';
  el.style.cssText='position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;padding:12px';
  el.innerHTML=`<div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);width:100%;max-width:560px;max-height:92vh;display:flex;flex-direction:column;box-shadow:var(--sh)">
    <div style="padding:14px 16px;border-bottom:1px solid var(--bdr);display:flex;gap:10px;align-items:center"><div style="font-family:Syne,sans-serif;font-weight:800;flex:1">📂 Bulk Import Staff</div>
      <button class="btn btn-ghost btn-xs" onclick="document.getElementById('userImportPop').remove()" aria-label="Close">✕</button></div>
    <div style="padding:14px 16px;overflow:auto;flex:1">
      <div style="font-size:12px;color:var(--tx2);line-height:1.6;margin-bottom:10px">Columns: <strong>Name</strong>, <strong>Email</strong>, Phone, Role (Sales Rep, Delivery Man, Driver, DIC, Cashier${isStrictAdmin()?', Regional Manager':''}), Password${isOwner()?', Zone':''}. A blank password: the person gets an email to set their own. In Excel or Google Sheets use <em>Save as / Download → CSV</em>.</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
        <button class="btn btn-ghost btn-sm" onclick="_stsbTriggerDownload(new Blob(['\\uFEFF'+UserImport.templateCsv()],{type:'text/csv;charset=utf-8;'}),'staff-import-template.csv')">⬇️ Template</button>
        <label class="btn btn-primary btn-sm" style="cursor:pointer">📄 Choose CSV file<input type="file" accept=".csv,text/csv" style="display:none" onchange="_uimpRead(this.files[0])"></label>
      </div>
      ${isOwner()?`<div class="fgrp"><label class="flbl">Zone for rows without one</label><select class="finp" id="uimpZone"><option value="">No zone</option>${allZones.map(z=>`<option value="${escH(z.id)}"${z.id===_ownerZoneFilter?' selected':''}>${escH(z.name)}</option>`).join('')}</select></div>`:''}
      <div id="uimpPlan"></div>
    </div>
    <div style="padding:12px 16px;border-top:1px solid var(--bdr);display:flex;justify-content:flex-end;gap:8px">
      <button class="btn btn-primary" id="uimpGo" disabled onclick="_uimpRun()">Create accounts</button></div>
  </div>`;
  el.addEventListener('click',e=>{if(e.target===el)el.remove();});
  document.body.appendChild(el);
}
function _uimpRead(file){
  if(!file)return;
  if(!/\.csv$/i.test(file.name)&&file.type!=='text/csv'){showToast('Save the sheet as CSV first (Excel: Save As → CSV)','error');return;}
  const r=new FileReader();
  r.onload=e=>{
    const res=UserImport.plan(UserImport.parseCsv(e.target.result),{
      existingEmails:allUsers.map(u=>u.email).filter(Boolean),zones:allZones,canPickZone:isOwner(),canMakeSubAdmin:isStrictAdmin()});
    _uimp=res;
    const box=document.getElementById('uimpPlan');
    box.innerHTML=`<div style="font-size:13px;font-weight:700;margin:6px 0">${res.people.length} account(s) to create${res.errors.length?` · ${res.errors.length} row(s) skipped`:''}</div>
      ${res.people.map(p=>`<div style="font-size:12px;padding:5px 0;border-bottom:1px solid var(--bdr)">${_ROLE_ICON[p.role]} <strong>${escH(p.name)}</strong> · ${escH(p.email)}${p.phone?' · '+escH(p.phone):''}${p.zoneId?' · '+escH(zoneName(p.zoneId)):''}${p.sendReset?' · <span style="color:var(--tx3)">reset email</span>':''}</div>`).join('')}
      ${res.errors.length?`<div style="margin-top:10px;font-size:12px;color:var(--red)">${res.errors.map(escH).join('<br>')}</div>`:''}`;
    document.getElementById('uimpGo').disabled=!res.people.length;
  };
  r.readAsText(file);
}
// The company's plan: how many more staff accounts may be added (js/plan.js).
async function _planStaffRoom(n){
  if(!window.Plan||!window.__PLAN||window.__PLAN.userLimit===Infinity)return true;
  try{
    const snap=await window.__SF.getDocs(window.__SF.collection(window.__SF.db,'users'));
    const r=Plan.canAddStaff(window.__PLAN,snap.docs.map(d=>d.data()),n);
    if(!r.ok){showToast(`Your plan allows ${r.limit} staff accounts (${r.used} in use${r.left?`, ${r.left} left`:''}). Make inactive staff inactive, or ask your system provider for more.`,'error');return false;}
  }catch(e){/* offline: the server check (functions) still applies */}
  return true;
}
// RsSmart companies (project "<id>-app"): one email, one company, so staff can
// sign in to the RsSmart apps with only email and password (rssmart.org staff
// directory, functions/directory.js). Returns the reason it cannot be used, or ''.
async function _rsEmailTaken(email){
  try{
    const m=/^([a-z][a-z0-9-]{2,19})-app$/.exec(window.__SF.db.app.options.projectId||'');
    if(!m||!window.crypto||!crypto.subtle)return '';
    const h=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('rssmart-directory:'+String(email).trim().toLowerCase())))].map(b=>b.toString(16).padStart(2,'0')).join('');
    const r=await fetch('https://rssmart.org/api/directory/find?h='+h);
    if(!r.ok)return '';
    const j=await r.json();
    return (j.companies||[]).some(c=>c!==m[1])?'This email is already used in another company on RsSmart. Use a different email.':'';
  }catch(e){return '';}  // offline: rssmart.org keeps it with the first company anyway
}
async function _uimpRun(){
  if(!_uimp||!_uimp.people.length)return;
  if(!(await _planStaffRoom(_uimp.people.length)))return;
  if(!confirm(`Create ${_uimp.people.length} staff account(s)?`))return;
  const btn=document.getElementById('uimpGo');btn.disabled=true;
  const defZone=isOwner()?(document.getElementById('uimpZone')?.value||null):(CU.zoneId||null);
  const ok=[],failed=[];
  for(const p of _uimp.people){
    btn.textContent=`⏳ ${ok.length+failed.length+1}/${_uimp.people.length}…`;
    const zoneId=p.zoneId||defZone;
    try{
      // Same as + Add User: a second auth instance, so the admin stays signed in.
      const taken=await _rsEmailTaken(p.email);
      if(taken)throw new Error(taken);
      const cred=await window.__SF.createUserSafe(p.email,p.password||UserImport.randomPassword());
      await window.__SF.setDoc(rootDocRef('users',cred.user.uid),{uid:cred.user.uid,name:p.name,email:p.email,role:p.role,phone:p.phone,status:'active',
        deviceLock:true,zoneId:zoneId||null,zoneName:zoneName(zoneId)!=='—'?zoneName(zoneId):null,createdBy:CU.uid,createdAt:new Date().toISOString(),importedAt:new Date().toISOString()});
      if(p.sendReset){try{await window.__SF.sendPasswordResetEmail(window.__SF.auth,p.email);}catch(e){failed.push(`${p.name}: account made, but the password email failed (${e.message}) — use 🔒 Reset Password`);ok.push(p);continue;}}
      ok.push(p);
    }catch(e){
      const why={'auth/email-already-in-use':'email already registered','auth/invalid-email':'invalid email','auth/weak-password':'password too weak'}[e.code]||e.message;
      failed.push(`${p.name} (${p.email}): ${why}`);
    }
  }
  document.getElementById('uimpPlan').innerHTML=`<div style="font-size:13px;font-weight:700;color:var(--grn);margin:6px 0">✅ ${ok.length} account(s) created</div>${failed.length?`<div style="font-size:12px;color:var(--red)">${failed.map(escH).join('<br>')}</div>`:''}`;
  btn.textContent='Done';
  await loadCachedData();loadUsers();
}

function openNewUser() {
  ['uName','uEmail','uPwd','uPhone','uJobTitle'].forEach(id=>{const el=document.getElementById(id);if(el)el.value='';});
  // Roles this person may give (js/roles.js). Storemen get ERP-wide order
  // and stock access: only the owner creates them.
  const roleSel=document.getElementById('uRole');
  roleSel.innerHTML=StaffRoles.options(StaffRoles.assignable(CU.role,isOwner()).filter(r=>!StaffRoles.OWNER_ONLY.includes(r)||isOwner()),'sales_rep');
  roleSel.value='sales_rep';
  document.getElementById('uEditId').value='';
  // Zone dropdown — owner sees all zones; zone-users auto-assign their zone
  const uZoneSel=document.getElementById('uZone');
  const uZoneRow=document.getElementById('uZoneRow');
  if(uZoneSel){
    if(isOwner()){
      uZoneSel.innerHTML='<option value="">No Zone</option>'+
        allZones.map(z=>`<option value="${z.id}">${z.name}</option>`).join('');
      if(uZoneRow)uZoneRow.style.display='';
    } else {
      // Zone admin: auto-assign to their zone, hide the picker
      const myZone=allZones.find(z=>z.id===CU.zoneId);
      uZoneSel.innerHTML=`<option value="${CU.zoneId||''}" selected>${myZone?myZone.name:(CU.zoneId||'—')}</option>`;
      if(uZoneRow)uZoneRow.style.display='none';
    }
  }
  openM('mUser');
}

async function saveUser() {
  if(!isAdmin()){showToast('Only admin can create users','error');return;}
  const name=document.getElementById('uName').value.trim();
  const email=document.getElementById('uEmail').value.trim();
  const pwd=document.getElementById('uPwd').value;
  const role=document.getElementById('uRole').value;
  const phone=document.getElementById('uPhone').value.trim();
  // Job title: what the company calls the job (shown with the name); the role decides access.
  const jobTitle=(document.getElementById('uJobTitle')?.value||'').trim().slice(0,60);
  const deviceLock=document.getElementById('uDeviceLock')?.checked!==false;
  if(!name||!email){showToast('Name and email required','error');return;}
  // No password: invite by email. A random password, and they choose their own from the email.
  const invite=!pwd;
  // The company's password length (ERP → 🔒 Security, js/security.js).
  if(!invite){const why=window.Security?Security.passwordProblem(window.__SEC_POLICY,pwd):(pwd.length<6?'At least 6 characters':'');if(why){showToast('Password: '+why,'error');return;}}

  // Determine zoneId: owner picks from dropdown; zone admin assigns their own zone
  const uZoneSel=document.getElementById('uZone');
  const assignedZoneId=isOwner()?(uZoneSel?.value||null):(CU.zoneId||null);
  const assignedZone=allZones.find(z=>z.id===assignedZoneId);

  if(!(await _planStaffRoom(1)))return;
  const saveBtn=document.querySelector('#mUser .btn-primary');
  if(saveBtn){saveBtn.disabled=true;saveBtn.textContent='⏳ Creating...';}

  try {
    // ── Use secondary Firebase app so admin stays logged in ──
    // createUserWithEmailAndPassword on the main auth auto-signs in the new
    // user and kicks the admin out. createUserSafe uses a separate auth
    // instance that is immediately signed out after creation.
    const taken=await _rsEmailTaken(email);
    if(taken){showToast(taken,'error');if(saveBtn){saveBtn.disabled=false;saveBtn.textContent='Create User';}return;}
    const cred=await window.__SF.createUserSafe(email,invite?UserImport.randomPassword():pwd);

    // Users always stored at root — use rootDocRef
    await window.__SF.setDoc(rootDocRef('users',cred.user.uid),{
      uid:cred.user.uid,
      name,
      email,
      role,
      phone,
      ...(jobTitle?{jobTitle}:{}),
      status:'active',
      deviceLock:deviceLock,
      zoneId:assignedZoneId||null,
      zoneName:assignedZone?.name||null,
      createdBy:CU.uid,
      createdAt:new Date().toISOString()
    });

    closeM('mUser');
    let emailed=false;
    if(invite){try{await window.__SF.sendPasswordResetEmail(window.__SF.auth,email);emailed=true;}catch(e){showToast(`Account made, but the password email failed (${e.message}) — use 📨 Invite again`,'error');}}
    showToast(`✅ User ${name} created as ${StaffRoles.label(role)}. Admin session unchanged.`,'success');
    await loadCachedData();
    loadUsers();
    // How they start: the message to send them (WhatsApp, share or copy).
    openStaffInvite({name,email,role,phone,emailed:invite?emailed:false});
  } catch(err) {
    const msgs={
      'auth/email-already-in-use':'That email is already registered.',
      'auth/weak-password':'Password is too weak (min 6 characters).',
      'auth/invalid-email':'Invalid email address.',
      'auth/network-request-failed':'Network error — check your connection.'
    };
    showToast(msgs[err.code]||err.message,'error');
  } finally {
    if(saveBtn){saveBtn.disabled=false;saveBtn.textContent='Create User';}
  }
}

async function toggleUser(uid,currentStatus) {
  if(!isAdmin())return;
  // Find target user
  const target=allUsers.find(u=>u.uid===uid);
  if(target?.isOwner){showToast('The Owner account cannot be disabled','error');return;}
  if(target?.role==='admin'&&!isStrictAdmin()){showToast('Only the Owner/Admin can disable another admin','error');return;}
  const newStatus=currentStatus==='active'?'disabled':'active';
  await window.__SF.updateDoc(rootDocRef('users',uid),{status:newStatus,updatedBy:CU.uid});
  showToast(`User ${newStatus==='active'?'enabled':'disabled'}`,'info');
  loadUsers();
}

// ═══════════════ SUPERADMIN (Owner) DELETE FUNCTIONS ═══════════════
async function deleteUser(uid, name) {
  if(!isStrictAdmin()){showToast('Only superadmin can delete users','error');return;}
  const target=allUsers.find(u=>u.uid===uid);
  if(target?.isOwner){showToast('The Owner account cannot be deleted','error');return;}
  if(uid===CU.uid){showToast('You cannot delete your own account','error');return;}
  if(!confirm(`⚠️ PERMANENTLY DELETE user "${name}"?\n\nThis removes their profile from the system. Their Firebase Auth account must be deleted separately in Firebase Console.\n\nThis cannot be undone!`))return;
  try{
    await window.__SF.deleteDoc(rootDocRef('users',uid));
    showToast(`User "${name}" deleted from system`,'warn');
    await loadCachedData();loadUsers();
  }catch(e){showToast('Failed to delete user: '+e.message,'error');}
}

async function deleteOrder(docId, label, zoneId) {
  if(!isStrictAdmin()){showToast('Superadmin only','error');return;}
  if(!confirm('⚠️ PERMANENTLY DELETE ' + label + '? This cannot be undone.'))return;
  try{
    const effectiveZone = zoneId || _ownerZoneFilter || ((!isOwner() && CU.zoneId) ? CU.zoneId : null);
    const dels = [window.__SF.deleteDoc(window.__SF.doc(window.__SF.db,'orders',docId)).catch(e=>console.warn('[deleteOrder] root:',e.message))];
    if(effectiveZone) dels.push(window.__SF.deleteDoc(window.__SF.doc(window.__SF.db,'zones',effectiveZone,'orders',docId)).catch(e=>console.warn('[deleteOrder] zone:',e.message)));
    await Promise.all(dels);
    showToast(label + ' permanently deleted','warn');
    loadOrders();renderDashboard();updateBadges();
  }catch(e){showToast('Failed: '+e.message,'error');}
}

async function deleteAttendanceRecord(docId, label) {
  if(!isStrictAdmin()){showToast('Superadmin only','error');return;}
  if(!confirm('⚠️ DELETE attendance record for ' + label + '? This cannot be undone.'))return;
  try{
    let _aZone=_ownerZoneFilter||((!isOwner()&&CU.zoneId)?CU.zoneId:null);
    try{const _as=await window.__SF.getDoc(window.__SF.doc(window.__SF.db,'attendance',docId));if(_as.exists()&&_as.data()._zoneId)_aZone=_as.data()._zoneId;}catch(_){}
    await Promise.all([
      window.__SF.deleteDoc(window.__SF.doc(window.__SF.db,'attendance',docId)).catch(()=>{}),
      _aZone?window.__SF.deleteDoc(window.__SF.doc(window.__SF.db,'zones',_aZone,'attendance',docId)).catch(()=>{}):Promise.resolve()
    ]);
    showToast('Attendance record deleted','warn');
    loadAttHistory();
  }catch(e){showToast('Failed: '+e.message,'error');}
}

async function deleteNPVisit(docId, label) {
  if(!isStrictAdmin()){showToast('Superadmin only','error');return;}
  if(!confirm(`⚠️ DELETE NP visit record for ${label}? This cannot be undone.`))return;
  try{
    await sfDelete('visits',docId);
    showToast('NP visit deleted','warn');
  }catch(e){showToast('Failed: '+e.message,'error');}
}

function showUserId(uid, name, role) {
  if(!isAdmin()){showToast('Admin only','error');return;}
  const roleLabel=new Proxy({},{get:(t,r)=>StaffRoles.label(r)});
  const roleBadge=new Proxy({},{get:(t,r)=>StaffRoles.color(r)});
  // Build inline popup over the page
  const existing=document.getElementById('uidPopup');
  if(existing)existing.remove();
  const el=document.createElement('div');
  el.id='uidPopup';
  el.style.cssText='position:fixed;inset:0;z-index:9000;background:rgba(0,0,0,.65);display:flex;align-items:center;justify-content:center;padding:20px;backdrop-filter:blur(4px)';
  el.innerHTML=`
    <div style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r);padding:24px;max-width:420px;width:100%;box-shadow:var(--sh)">
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:18px">
        <div class="ava" style="background:${roleBadge[role]||'var(--tx3)'}">${name[0]}</div>
        <div>
          <div style="font-family:'Syne',sans-serif;font-size:15px;font-weight:700">${name}</div>
          <div style="font-size:11px;color:var(--tx3)">${roleLabel[role]||role}</div>
        </div>
      </div>
      <div style="margin-bottom:6px;font-size:11px;color:var(--tx3);font-weight:600;letter-spacing:.4px;text-transform:uppercase">User ID (UID)</div>
      <div style="background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);padding:12px 14px;margin-bottom:14px;display:flex;align-items:center;gap:10px">
        <code style="flex:1;font-size:12px;color:var(--acc);word-break:break-all;font-family:monospace;line-height:1.5">${uid}</code>
        <button id="uidCopyBtn" onclick="
          navigator.clipboard.writeText('${uid}').then(()=>{
            document.getElementById('uidCopyBtn').textContent='✅';
            setTimeout(()=>document.getElementById('uidCopyBtn').textContent='📋',1500);
          }).catch(()=>{showToast('Copy failed — long-press to select manually','warn')})
        " style="background:var(--s3);border:1px solid var(--bdr);border-radius:var(--r2);padding:7px 10px;cursor:pointer;color:var(--tx);font-size:14px;flex-shrink:0" title="Copy UID">📋</button>
      </div>
      <div style="font-size:11px;color:var(--tx3);margin-bottom:18px">
        💡 Use this UID to reference this user in Firestore queries, route assignments, or integrations.
      </div>
      <button onclick="document.getElementById('uidPopup').remove()"
        style="width:100%;padding:11px;background:var(--s2);border:1px solid var(--bdr);border-radius:var(--r2);cursor:pointer;color:var(--tx2);font-size:13px;font-weight:600">
        Close
      </button>
    </div>`;
  el.addEventListener('click',e=>{if(e.target===el)el.remove();});
  document.body.appendChild(el);
}


// The owner removes an admin's authenticator codes (js/admin-otp.js): they set
// the app up again at their next sign-in. Also for the owner's own account.
async function resetAdminOtp(uid,name){
  if(!confirm(`Reset the sign-in codes of ${name}?\n\nUse this when they lost their phone. They set up the authenticator app again at their next sign-in.`))return;
  try{
    const SF=window.__SF;
    await AdminOtp.reset(SF.auth.currentUser,SF.db.app.options.projectId,uid);
    showToast(`Sign-in codes reset for ${name}`,'success');
  }catch(e){showToast('Could not reset: '+e.message,'error');}
}

// The signed-in owner or admin resets their own authenticator codes
// (js/admin-otp.js resetSelf): signed out, then a new QR code at next sign-in.
async function resetMyOtp(){
  try{
    const SF=window.__SF;
    await AdminOtp.resetSelf({user:SF.auth.currentUser,projectId:SF.db.app.options.projectId,signOut:()=>doLogout()});
  }catch(e){showToast('Could not reset: '+e.message,'error');}
}

// ── 🔁 Change a person's role (js/role-change.js) ──
// The owner, a Director, the HR Manager and admins ask with a reason; the
// server (functions roleChange) checks it, sets the role and signs the
// person out so it applies at their next sign-in.
function _canChangeRoleOf(u){
  if(typeof RoleChange==='undefined'||!CU||u.uid===CU.uid||u.isOwner===true)return false;
  const me={...CU,uid:CU.uid};
  if(!RoleChange.canChange(me))return false;
  if(RoleChange.OWNER_ONLY.includes(u.role)&&!RoleChange.isOwner(me))return false;
  return !(CU.role==='hr_manager'&&u.role==='hr_manager');
}
function changeUserRole(id){
  const u=_usrList.find(x=>x.uid===id);if(!u)return;
  const can=RoleChange.grantable({...CU,uid:CU.uid}).filter(r=>r!==u.role);
  if(!document.getElementById('mRoleChange')){
    document.body.insertAdjacentHTML('beforeend',`<div class="moverlay" id="mRoleChange" style="display:none"><div class="modal"><div class="mhdr"><div class="mttl" id="rcTitle">🔁 Change role</div><button class="mcls" onclick="closeM('mRoleChange')">✕</button></div><div class="mbody" id="rcBody"></div></div></div>`);
  }
  document.getElementById('rcTitle').textContent='🔁 Change role: '+(u.name||'');
  document.getElementById('rcBody').innerHTML=`
    <div style="font-size:12px;color:var(--tx3);margin-bottom:8px">Now: ${StaffRoles.icon(u.role)} ${escH(StaffRoles.label(u.role,{owner:u.isOwner===true}))}</div>
    <div class="fgrp"><label class="flbl">New role</label><select class="finp" id="rcRole" onchange="document.getElementById('rcZoneGrp').style.display=RoleChange.ZONE_ROLES.includes(this.value)&&!${JSON.stringify(!!u.zoneId)}?'':'none'">${StaffRoles.options(can,'')}</select></div>
    <div class="fgrp" id="rcZoneGrp" style="display:none"><label class="flbl">Zone</label><select class="finp" id="rcZone"><option value="">Choose…</option>${allZones.map(z=>`<option value="${escH(z.id)}">${escH(z.name)}</option>`).join('')}</select></div>
    <div class="fgrp"><label class="flbl">Reason</label><input class="finp" id="rcReason" maxlength="200" placeholder="e.g. Promoted to Head of Sales from 1 January"></div>
    <div style="font-size:12px;color:var(--tx3);margin:6px 0 10px">They are signed out everywhere and see their new pages at their next sign-in.</div>
    <button class="btn btn-primary" style="width:100%" onclick="saveUserRole('${escH(id)}')">💾 Change role</button>`;
  document.getElementById('rcRole').dispatchEvent(new Event('change'));
  openM('mRoleChange');
}
async function saveUserRole(id){
  const u=_usrList.find(x=>x.uid===id);if(!u)return;
  const role=document.getElementById('rcRole').value;
  const reason=document.getElementById('rcReason').value.trim();
  const zoneId=document.getElementById('rcZone').value||'';
  const why=RoleChange.problem({...CU,uid:CU.uid},{...u,uid:id},role,{reason,zoneId});
  if(why){showToast(why,'error');return;}
  try{
    await window.__SF.addDoc(window.__SF.collection(db(),'stsb_role_changes'),{uid:id,role,zoneId,reason:reason.slice(0,200),by:CU.uid,byName:String(CU.name||'').slice(0,80),requestedAt:new Date().toISOString()});
    closeM('mRoleChange');
    showToast(`Changing the role of ${u.name||'this person'}…`,'info');
    setTimeout(()=>loadUsers(),4000);
  }catch(e){showToast(e.code==='permission-denied'?'Not allowed: only the owner, a Director, the HR Manager or an admin.':'Could not ask: '+e.message,'error');}
}

// ═══════════════ STAFF INVITES (js/staff-invite.js) ═══════════════
// After + Add User, and 📨 Invite on someone who has not signed in yet: the
// message that tells them how to start, to send on WhatsApp, share or copy.
let _invText='',_invPhone='';
function openStaffInvite(p){
  const co=(typeof _invoiceCompanyCache!=='undefined'&&_invoiceCompanyCache&&_invoiceCompanyCache.name)||'';
  const text=StaffInvite.message({...p,roleLabel:StaffRoles.label(p.role),company:co,url:location.origin+'/',host:location.hostname});
  _invText=text;_invPhone=p.phone||'';
  const m=document.getElementById('mInvite');
  if(!m){showToast('Account ready. Send them the app link.','info');return;}
  document.getElementById('invWho').textContent=p.emailed?`📧 ${p.email} has an email to set their password. Now send them this:`:`Send ${p.name||p.email} this message:`;
  document.getElementById('invText').value=text;
  const wa=document.getElementById('invWa');
  if(wa)wa.textContent=_invPhone?'💬 WhatsApp '+_invPhone:'💬 WhatsApp';
  const sh=document.getElementById('invShare');
  if(sh)sh.style.display=navigator.share?'':'none';
  openM('mInvite');
}
function staffInviteWhatsApp(){
  // The number in full (LOC: the company's country, js/countries.js); none: WhatsApp asks who to send to.
  const to=window.LOC&&LOC.phone?LOC.phone(_invPhone||''):_invPhone;
  window.open(StaffInvite.whatsapp(document.getElementById('invText').value||_invText,to,(window.LOC&&LOC.dial)||'60'),'_blank','noopener');
}
function staffInviteShare(){
  const text=document.getElementById('invText').value||_invText;
  if(navigator.share)navigator.share({text}).catch(()=>{});
}
async function staffInviteCopy(){
  const text=document.getElementById('invText').value||_invText;
  try{await navigator.clipboard.writeText(text);showToast('Copied ✅','success');}
  catch(e){const t=document.getElementById('invText');t.select();document.execCommand&&document.execCommand('copy');showToast('Copied ✅','success');}
}
async function resendStaffInvite(uid){
  if(!isAdmin())return;
  const u=allUsers.find(x=>x.uid===uid);
  if(!u||!u.email)return;
  let emailed=false;
  try{await window.__SF.sendPasswordResetEmail(window.__SF.auth,u.email);emailed=true;}
  catch(e){showToast(`The password email failed (${e.message})`,'error');}
  openStaffInvite({name:u.name,email:u.email,role:u.role,phone:u.phone,emailed});
}
