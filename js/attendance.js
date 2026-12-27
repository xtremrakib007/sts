// ═══════════════ ATTENDANCE ═══════════════
let checkinTime=null;

function _checkTodayAttendance(allAttDocs) {
  const t=todayStr();
  const m=t.slice(0,7);
  const allMyAtt=allAttDocs.filter(d=>d.data().userId===CU.uid);
  const todayRecs=allMyAtt.filter(d=>d.data().date===t);
  const monthRecs=allMyAtt.filter(d=>d.data().month===m);
  const el=document.getElementById('attPill');
  const cin=document.getElementById('btnCheckIn');
  const cout=document.getElementById('btnCheckOut');

  if(!todayRecs.length){
    el.textContent='● Offline';el.style.cssText='background:var(--s2);border:1px solid var(--bdr);color:var(--tx3);padding:6px 12px;border-radius:8px;font-size:11px;font-weight:700';
    if(cin)cin.style.display='inline-flex';
    if(cout)cout.style.display='none';
    checkinTime=null;
  } else {
    const rec=todayRecs[0].data();
    if(rec.checkInTime){document.getElementById('aIn').textContent=rec.checkInTime;}
    if(rec.checkOutTime){
      document.getElementById('aOut').textContent=rec.checkOutTime;
      el.textContent='● Completed';el.style.cssText='background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.25);color:#3b82f6;padding:6px 12px;border-radius:8px;font-size:11px;font-weight:700';
      if(cin)cin.style.display='none';
      if(cout)cout.style.display='none';
      checkinTime=null;
      calcAndShowHours(rec.checkInTime,rec.checkOutTime);
    } else {
      el.textContent='● Checked In';el.style.cssText='background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.25);color:#22c55e;padding:6px 12px;border-radius:8px;font-size:11px;font-weight:700';
      if(cin)cin.style.display='none';
      if(cout)cout.style.display='inline-flex';
      checkinTime=rec.checkInTime;
    }
  }
  const aDays=document.getElementById('aDays');
  if(aDays)aDays.textContent=monthRecs.length;
  // Admins and sub admins check in like everyone else, and can also see the team.
  if(isAdmin()){
    const adminAV=document.getElementById('adminAttView');
    if(adminAV)adminAV.style.display='';
    const uf=document.getElementById('attUserFilter');
    if(uf){
      const keep=uf.value;
      uf.innerHTML='<option value="">All Staff</option>'
        +`<option value="${escH(CU.uid)}">👤 Me (${escH(CU.name||'')})</option>`
        +allUsers.filter(u=>u.uid!==CU.uid).map(u=>`<option value="${escH(u.uid)}">${escH(u.name||u.uid)}</option>`).join('');
      if(keep&&[...uf.options].some(o=>o.value===keep))uf.value=keep;
    }
  }
}

// Public wrapper — fetches fresh data (used by page navigation)
async function checkTodayAttendance() {
  const {where}=window.__SF;
  const allAttDocs=await sfGet('attendance',[where('userId','==',CU.uid)]);
  _checkTodayAttendance(allAttDocs);
}

function startCheckIn() {
  // Only allow check-in on the current real date
  if(dayStr() !== todayStr()) {
    showToast('Check-in is only allowed on the current date','error');return;
  }
  selfieMode='checkin'; openSelfieModal('Check In Selfie','Look at the camera clearly');
}
function startCheckOut() {
  // Only allow check-out on the current real date
  if(dayStr() !== todayStr()) {
    showToast('Check-out is only allowed on the current date','error');return;
  }
  // Sales reps see their day first (js/day-summary.js), then the selfie.
  if(_daySumRep()&&typeof DaySummary!=='undefined'){_daySummaryFirst();return;}
  _startCheckOutSelfie();
}
function _startCheckOutSelfie(){
  selfieMode='checkout'; openSelfieModal('Check Out Selfie','Look at the camera clearly');
}

function openSelfieModal(title,inst) {
  document.getElementById('mSelfieTitle').textContent='📷 '+title;
  document.getElementById('mSelfieInst').textContent=inst;
  document.getElementById('mSelfiePreview').style.display='none';
  document.getElementById('mCamVideo').style.display='block';
  document.getElementById('mSelfieCapBtn').style.display='inline-flex';
  document.getElementById('mSelfieConfBtn').style.display='none';
  selfieData=null;
  const now=new Date();
  document.getElementById('mSelfieTs').textContent=now.toLocaleString('en-GB');
  selfieTimestamp=now;
  openM('mSelfie');
  startCamera();
}

async function startCamera() {
  stopCamera();
  try {
    const stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'user',width:320,height:240},audio:false});
    camStream=stream;
    const vid=document.getElementById('mCamVideo');
    vid.srcObject=stream;
    await vid.play();
  } catch(e) {
    showToast('Camera access denied. Enable camera permission.','error');
    closeM('mSelfie');
  }
}

function stopCamera() {
  if(camStream){camStream.getTracks().forEach(t=>t.stop());camStream=null;}
}

function captureSelfie() {
  const vid=document.getElementById('mCamVideo');
  const cvs=document.getElementById('mCamCanvas');
  cvs.width=240;cvs.height=180;
  const ctx=cvs.getContext('2d');
  ctx.drawImage(vid,0,0,240,180);
  ctx.fillStyle='rgba(0,0,0,0.55)';
  ctx.fillRect(0,cvs.height-28,cvs.width,28);
  ctx.fillStyle='#ffffff';
  ctx.font='bold 11px monospace';
  ctx.fillText(selfieTimestamp.toLocaleString('en-GB'),8,cvs.height-10);
  selfieData=cvs.toDataURL('image/jpeg',0.55);
  document.getElementById('mSelfieImg').src=selfieData;
  document.getElementById('mSelfiePreview').style.display='block';
  document.getElementById('mCamVideo').style.display='none';
  document.getElementById('mSelfieCapBtn').style.display='none';
  document.getElementById('mSelfieConfBtn').style.display='inline-flex';
}

function retakeSelfie() {
  selfieData=null;
  document.getElementById('mSelfiePreview').style.display='none';
  document.getElementById('mCamVideo').style.display='block';
  document.getElementById('mSelfieCapBtn').style.display='inline-flex';
  document.getElementById('mSelfieConfBtn').style.display='none';
  selfieTimestamp=new Date();
  document.getElementById('mSelfieTs').textContent=selfieTimestamp.toLocaleString('en-GB');
  startCamera();
}

async function confirmSelfie() {
  if(!selfieData){showToast('Capture selfie first','warn');return;}
  stopCamera();closeM('mSelfie');
  if(selfieMode==='checkin') await doCheckIn();
  else if(selfieMode==='checkout') await doCheckOut();
}

function cancelSelfie() { stopCamera(); closeM('mSelfie'); }

// ── Selfie storage and location ─────────────────────────────────────────────
// Selfies go to Firebase Storage (attendance/{uid}/…); the record keeps the
// link and path, so attendance lists stay small and fast. If the upload
// fails (no signal, Storage down) the photo is kept on the record as before,
// so checking in never fails because of the photo.
async function _saveSelfie(kind, dataUrl) {
  if (!dataUrl) return { url: '', path: '' };
  try {
    const { storage, storageRef, uploadBytes, getDownloadURL } = window.__SF;
    if (!storage || !storageRef || !uploadBytes) throw new Error('Storage not available');
    // Offline the upload would keep retrying for minutes: keep the photo on the record.
    if (typeof _isOffline === 'function' && _isOffline()) throw new Error('offline');
    const path = `attendance/${CU.uid}/${todayStr()}_${kind}_${Date.now()}.jpg`;
    const blob = await (await fetch(dataUrl)).blob();
    const ref = storageRef(storage, path);
    // A weak signal can stall an upload for minutes: give up after a while.
    const capped = (p, ms) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('upload too slow')), ms); })]).finally(() => clearTimeout(t)); };
    await capped(uploadBytes(ref, blob, { contentType: 'image/jpeg' }), 20000);
    return { url: await capped(getDownloadURL(ref), 10000), path };
  } catch (e) {
    console.warn('[attendance] selfie upload failed, keeping it on the record:', e.message);
    return { url: dataUrl, path: '' };
  }
}

// Where the person is when they check in or out ({} when GPS is off or slow).
async function _attLocation() {
  try {
    const pos = await Promise.race([
      _getPositionNative(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('GPS timeout')), 8000)),
    ]);
    const c = pos && pos.coords;
    if (c && typeof c.latitude === 'number') {
      _userLat = c.latitude; _userLng = c.longitude;
      return { lat: c.latitude, lng: c.longitude, accuracy: Math.round(c.accuracy || 0) };
    }
  } catch (e) { /* fall back to the last known position */ }
  return typeof _userLat === 'number' && _userLat && typeof _userLng === 'number'
    ? { lat: _userLat, lng: _userLng, accuracy: null } : {};
}

function _attMapLink(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return '';
  return `<a href="https://www.google.com/maps?q=${lat},${lng}" target="_blank" rel="noopener" title="Where they were" style="text-decoration:none;font-size:12px">📍</a>`;
}

async function doCheckIn() {
  const t=todayStr();
  // Hard guard: timestamp must match today's date (prevents backdating if date changes mid-session)
  const realToday=dayStr();
  if(realToday!==t){showToast('Check-in not allowed — date mismatch. Please refresh the app.','error');return;}
  const {where:wh5}=window.__SF;
  const allAttDocs=await sfGet('attendance',[wh5('userId','==',CU.uid)]);
  if(allAttDocs.some(d=>d.data().date===t)){showToast('Already checked in today','warn');return;}
  const now=new Date();
  const timeStr=now.toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hour12:false});
  const m=t.slice(0,7);
  showToast('Saving check-in…','info');
  const [photo,loc]=await Promise.all([_saveSelfie('in',selfieData),_attLocation()]);
  await sfAdd('attendance',{
    userId:CU.uid,userName:CU.name,date:t,month:m,
    checkInTime:timeStr,checkInPhoto:photo.url,checkInPhotoPath:photo.path,
    checkInTimestamp:selfieTimestamp.toISOString(),
    checkInLat:loc.lat??null,checkInLng:loc.lng??null,checkInAccuracy:loc.accuracy??null,
    checkOutTime:'',checkOutPhoto:'',checkOutTimestamp:'',
    status:'Present',createdAt:window.__SF.serverTimestamp()
  });
  checkinTime=timeStr;
  document.getElementById('aIn').textContent=timeStr;
  document.getElementById('btnCheckIn').style.display='none';
  document.getElementById('btnCheckOut').style.display='inline-flex';
  document.getElementById('attPill').textContent='● Checked In';
  document.getElementById('attPill').style.cssText='background:rgba(34,197,94,.1);border:1px solid rgba(34,197,94,.25);color:#22c55e;padding:6px 12px;border-radius:8px;font-size:11px;font-weight:700';
  showToast(`Checked in at ${timeStr} ✅`,'success');
  loadAttHistory();
  loadMyAttReport();
}

async function doCheckOut() {
  const t=todayStr();
  const realToday=dayStr();
  if(realToday!==t){showToast('Check-out not allowed — date mismatch. Please refresh the app.','error');return;}
  const {where:wh6}=window.__SF;
  const allCoDocs=await sfGet('attendance',[wh6('userId','==',CU.uid)]);
  const todayDocs=allCoDocs.filter(d=>d.data().date===t);
  if(!todayDocs.length){showToast('No check-in found','error');return;}
  const docId=todayDocs[0].id;
  const inTime=todayDocs[0].data().checkInTime;
  const now=new Date();
  const timeStr=now.toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hour12:false});
  showToast('Saving check-out…','info');
  const [photo,loc]=await Promise.all([_saveSelfie('out',selfieData),_attLocation()]);
  await sfUpdate('attendance',docId,{
    checkOutTime:timeStr,checkOutPhoto:photo.url,checkOutPhotoPath:photo.path,checkOutTimestamp:now.toISOString(),
    checkOutLat:loc.lat??null,checkOutLng:loc.lng??null,checkOutAccuracy:loc.accuracy??null,
    // "Your day", as the rep saw it: the route plan is worked out only on the phone (functions/rep-day.js reads it).
    ...(_myDaySum&&_myDaySum.date===t?{daySummary:{orders:_myDaySum.orders.count,value:_myDaySum.orders.value,collected:_myDaySum.collections.total,
      ...(_myDaySum.plan?{plan:{planned:_myDaySum.plan.planned,visited:_myDaySum.plan.visited,pct:_myDaySum.plan.pct}}:{})}}:{}),
  });
  document.getElementById('aOut').textContent=timeStr;
  document.getElementById('btnCheckOut').style.display='none';
  document.getElementById('attPill').textContent='● Completed';
  document.getElementById('attPill').style.cssText='background:rgba(59,130,246,.1);border:1px solid rgba(59,130,246,.25);color:#3b82f6;padding:6px 12px;border-radius:8px;font-size:11px;font-weight:700';
  calcAndShowHours(inTime,timeStr);
  checkinTime=null;
  showToast(`Checked out at ${timeStr} — Great work!`,'success');
  loadAttHistory();
  loadMyAttReport();
}

function updateLiveHours() {
  if(!checkinTime||!document.getElementById('aHrs'))return;
  const [ch,cm]=checkinTime.split(':').map(Number);
  const now=new Date();
  const mins=(now.getHours()*60+now.getMinutes())-(ch*60+cm);
  if(mins>0)document.getElementById('aHrs').textContent=`${Math.floor(mins/60)}h ${mins%60}m`;
}

function calcAndShowHours(ci,co) {
  const [ch,cm]=ci.split(':').map(Number);
  const [oh,om]=co.split(':').map(Number);
  const m=(oh*60+om)-(ch*60+cm);
  if(m>0&&document.getElementById('aHrs'))document.getElementById('aHrs').textContent=`${Math.floor(m/60)}h ${m%60}m`;
}

let _attExport = { label: '', rows: [] };

// 📊 Export: the attendance history on screen (period and staff as picked) as a CSV.
function exportAttendance() {
  if (!_attExport.rows.length) { showToast('No attendance in this period to export', 'warn'); return; }
  const csv = Payslip.attendanceCsv(_attExport.rows);
  const name = `attendance-${String(_attExport.label).replace(/[^\w-]/g, '')}.csv`;
  _stsbTriggerDownload(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }), name);
}

async function loadAttHistory() {
  const periodEl = document.getElementById('attPeriod');
  const periodVal = periodEl?.value || 'today';
  const monthEl = document.getElementById('attMonth');
  const today = todayStr();
  // Show/hide custom month picker
  if (monthEl) monthEl.style.display = periodVal === 'custom' ? '' : 'none';
  // Compute date filter
  let filterFn;
  if (periodVal === 'today') {
    filterFn = d => d.date === today;
  } else if (periodVal === 'week') {
    const weekAgo = new Date(); weekAgo.setDate(weekAgo.getDate() - 6);
    const weekStr = dayStr(weekAgo);
    filterFn = d => d.date >= weekStr && d.date <= today;
  } else if (periodVal === 'month') {
    const month = today.slice(0, 7);
    filterFn = d => (d.month === month || (d.date && d.date.startsWith(month)));
  } else {
    // custom
    const month = monthEl?.value || today.slice(0, 7);
    filterFn = d => (d.month === month || (d.date && d.date.startsWith(month)));
  }
  const repFilter = document.getElementById('attUserFilter')?.value;
  const {where:wh4} = window.__SF;
  const attDocs = isAdmin() && repFilter ? await sfGet('attendance', [wh4('userId','==',repFilter)])
    : isAdmin() ? await sfGet('attendance')
    : await sfGet('attendance', [wh4('userId','==',CU.uid)]);
  const recs = attDocs.map(d=>({id:d.id,...d.data()})).filter(filterFn).sort((a,b)=>b.date.localeCompare(a.date));
  // A day without a check-out is still running today, missed on earlier days.
  const statusOf = r => r.checkOutTime ? 'Present' : r.date === today ? 'Working' : 'No check-out';
  const statusBdg = { Present: 'bdg-grn', Working: 'bdg-blu', 'No check-out': 'bdg-ylw' };
  // Kept for 📊 Export (exportAttendance): exactly the rows on screen.
  _attExport = {
    label: periodVal === 'custom' ? (monthEl?.value || today.slice(0, 7)) : periodVal === 'month' ? today.slice(0, 7) : periodVal === 'week' ? 'last-7-days' : today,
    rows: recs.map(r => ({ date: r.date, name: r.userName || '', checkInTime: r.checkInTime || '', checkOutTime: r.checkOutTime || '',
      hours: r.checkInTime && r.checkOutTime ? calcH(r.checkInTime, r.checkOutTime) : '', status: statusOf(r) })),
  };
  const tbody = document.getElementById('attTbody');
  const photoThumb = src => src ? `<img src="${escH(src)}" class="att-hist-photo" loading="lazy" onclick="viewPhoto(this.src)" style="cursor:pointer" title="Click to enlarge">` : '—';
  const emptyMsg = periodVal === 'today' ? 'No attendance records for today' : 'No records in this period';
  tbody.innerHTML = recs.map(r => `<tr>
    <td style="font-size:12px">${r.date}</td>
    <td style="font-size:12px;font-weight:600">${escH(r.userName||'—')}</td>
    <td>${r.checkInTime||'—'} ${_attMapLink(r.checkInLat,r.checkInLng)}</td>
    <td>${photoThumb(r.checkInPhoto)}</td>
    <td>${r.checkOutTime||'—'} ${_attMapLink(r.checkOutLat,r.checkOutLng)}</td>
    <td>${photoThumb(r.checkOutPhoto)}</td>
    <td style="font-size:12px">${r.checkInTime&&r.checkOutTime?calcH(r.checkInTime,r.checkOutTime):'—'}</td>
    <td><span class="bdg ${statusBdg[statusOf(r)]}">${statusOf(r)}</span></td>
    ${isStrictAdmin()?`<td><button class="btn btn-red btn-xs" onclick="deleteAttendanceRecord('${escH(r.id)}','${escH(String(r.userName||r.date).replace(/['\\]/g,''))}')" title="Delete record">🗑</button></td>`:'<td></td>'}
  </tr>`).join('') || `<tr><td colspan="${isStrictAdmin()?9:8}" style="text-align:center;padding:24px;color:var(--tx3)">${emptyMsg}</td></tr>`;
}

// Full-screen photo inside the app (a new window has no way back in the APK).
// Closes with ✕, a tap outside the photo, Escape or the phone's back button.
function viewPhoto(src) {
  if(window.ChatAttach&&typeof ChatAttach.viewMedia==='function'&&ChatAttach.viewMedia(src,'image','photo.jpg'))return;
  closePhotoViewer();
  const el=document.createElement('div');
  el.id='photoViewer';
  el.style.cssText='position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.94);display:flex;align-items:center;justify-content:center;padding:56px 12px 24px';
  el.innerHTML=`<button type="button" aria-label="Close" onclick="closePhotoViewer()" style="position:absolute;top:calc(env(safe-area-inset-top,0px) + 12px);right:12px;width:44px;height:44px;border-radius:50%;border:0;background:rgba(255,255,255,.18);color:#fff;font-size:22px;line-height:44px;cursor:pointer">✕</button>
    <img alt="" style="max-width:100%;max-height:100%;border-radius:8px;object-fit:contain">`;
  el.querySelector('img').src=src;
  el.addEventListener('click',e=>{if(e.target===el)closePhotoViewer();});
  document.body.appendChild(el);
}
function closePhotoViewer(){if(window.ChatAttach&&typeof ChatAttach.closeViewer==='function')return ChatAttach.closeViewer();const el=document.getElementById('photoViewer');if(el){el.remove();return true;}return false;}
document.addEventListener('keydown',e=>{if(e.key==='Escape')closePhotoViewer();});

function calcH(ci,co){const[ch,cm]=ci.split(':').map(Number);const[oh,om]=co.split(':').map(Number);const m=(oh*60+om)-(ch*60+cm);return`${Math.floor(m/60)}h ${m%60}m`;}
function calcMins(ci,co){const[ch,cm]=ci.split(':').map(Number);const[oh,om]=co.split(':').map(Number);return(oh*60+om)-(ch*60+cm);}



// ═══════════════ MY ATTENDANCE REPORT ═══════════════
// Every role sees their own month: days present, hours, check-in times and a
// day-by-day list. Admins see the same card for themselves above the team list.
function _attMonthDays(month) {
  const [y,mo]=month.split('-').map(Number);
  return new Date(Date.UTC(y,mo,0)).getUTCDate();
}
function _fmtMins(m){m=Math.max(0,Math.round(m||0));return `${Math.floor(m/60)}h ${m%60}m`;}

// Pure summary of one user's records for a month (also used by tests).
function summarizeMyAttendance(recs, month, today) {
  const byDate={};
  recs.forEach(r=>{
    if(!r||!r.date||!(r.month===month||r.date.startsWith(month)))return;
    // one record per day: keep the earliest check-in
    const cur=byDate[r.date];
    if(!cur||(r.checkInTime||'99:99')<(cur.checkInTime||'99:99'))byDate[r.date]=r;
  });
  const days=Object.keys(byDate).sort();
  let totalMins=0,fullDays=0,missedOut=0,inMinsSum=0,inCount=0;
  const rows=days.map(date=>{
    const r=byDate[date];
    let mins=0,status='Present';
    if(r.checkInTime&&r.checkOutTime){
      mins=calcMins(r.checkInTime,r.checkOutTime);
      if(mins>0){totalMins+=mins;fullDays++;}
    } else if(date===today){status='Working';}
    else {status='No check-out';missedOut++;}
    if(r.checkInTime&&/^\d{1,2}:\d{2}$/.test(r.checkInTime)){
      const [h,m]=r.checkInTime.split(':').map(Number);inMinsSum+=h*60+m;inCount++;
    }
    return {date,checkInTime:r.checkInTime||'',checkOutTime:r.checkOutTime||'',mins:mins>0?mins:0,status,
      checkInPhoto:r.checkInPhoto||'',checkOutPhoto:r.checkOutPhoto||''};
  });
  // days of the month so far (or the whole month if it is in the past)
  const nDays=_attMonthDays(month);
  const daysSoFar=month<today.slice(0,7)?nDays:month===today.slice(0,7)?Number(today.slice(8,10)):0;
  const avgIn=inCount?Math.round(inMinsSum/inCount):null;
  return {
    present:days.length,daysSoFar,fullDays,missedOut,totalMins,
    avgMins:fullDays?Math.round(totalMins/fullDays):0,
    avgCheckIn:avgIn==null?'—':`${String(Math.floor(avgIn/60)).padStart(2,'0')}:${String(avgIn%60).padStart(2,'0')}`,
    rows:rows.reverse()
  };
}

async function loadMyAttReport() {
  const box=document.getElementById('myAttReport');
  if(!box||!CU)return;
  const monthEl=document.getElementById('myAttMonth');
  const today=todayStr();
  if(monthEl&&!monthEl.value)monthEl.value=today.slice(0,7);
  if(monthEl)monthEl.max=today.slice(0,7);
  const month=monthEl?.value||today.slice(0,7);
  const {where}=window.__SF;
  const docs=await sfGet('attendance',[where('userId','==',CU.uid)]);
  const recs=docs.map(d=>d.data()).filter(r=>r.userId===CU.uid);
  const s=summarizeMyAttendance(recs,month,today);
  const photo=src=>src?`<img src="${src}" class="att-hist-photo" onclick="viewPhoto(this.src)" style="cursor:pointer" alt="">`:'—';
  const bdg={Present:'bdg-grn',Working:'bdg-blu','No check-out':'bdg-ylw'};
  const wd=d=>new Date(d+'T00:00:00Z').toLocaleDateString('en-GB',{weekday:'short',timeZone:'UTC'});
  const stat=(v,l)=>`<div class="att-info"><div class="att-iv">${v}</div><div class="att-il">${l}</div></div>`;
  box.innerHTML=`
    <div class="att-row" style="margin:4px 0 14px">
      ${stat(`${s.present}<span style="font-size:12px;color:var(--tx3)">/${s.daysSoFar}</span>`,'Days Present')}
      ${stat(_fmtMins(s.totalMins),'Total Hours')}
      ${stat(_fmtMins(s.avgMins),'Avg / Day')}
      ${stat(s.avgCheckIn,'Avg Check In')}
      ${stat(s.missedOut,'Missed Check-out')}
    </div>
    <div class="twrap"><table>
      <thead><tr><th>Date</th><th>Check In</th><th>In Photo</th><th>Check Out</th><th>Out Photo</th><th>Hours</th><th>Status</th></tr></thead>
      <tbody>${s.rows.map(r=>`<tr>
        <td style="font-size:12px">${escH(r.date)} <span style="color:var(--tx3)">${wd(r.date)}</span></td>
        <td>${escH(r.checkInTime||'—')}</td><td>${photo(r.checkInPhoto)}</td>
        <td>${escH(r.checkOutTime||'—')}</td><td>${photo(r.checkOutPhoto)}</td>
        <td style="font-size:12px">${r.mins?_fmtMins(r.mins):'—'}</td>
        <td><span class="bdg ${bdg[r.status]||'bdg-grn'}">${r.status}</span></td>
      </tr>`).join('')||'<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--tx3)">No attendance in this month</td></tr>'}</tbody>
    </table></div>`;
}


// ═══════════════ PAYSLIP ═══════════════
// Logic: js/payslip.js. Everyone sees their own; admins pick a staff member.
// Pay comes from users/{uid}.pay (Users → 💰 Pay). Advance instalments due
// that month are deducted when this account may read them (the person
// themself, or an ERP admin).
const _PAYSLIP_ROLES = ['sales_rep', 'delivery_man', 'driver', 'dic', 'cashier', 'sub_admin', 'admin', 'storeman'];
async function loadPayslip() {
  const box = document.getElementById('payslipBox');
  if (!box || !CU) return;
  const today = todayStr();
  const monthEl = document.getElementById('payslipMonth');
  if (monthEl && !monthEl.value) monthEl.value = today.slice(0, 7);
  if (monthEl) monthEl.max = today.slice(0, 7);
  const month = monthEl?.value || today.slice(0, 7);
  const sel = document.getElementById('payslipUser');
  if (sel && isAdmin()) {
    const keep = sel.value || CU.uid;
    const staff = _scopeUsers(allUsers, true).filter(u => _PAYSLIP_ROLES.includes(u.role))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    if (!staff.some(u => u.uid === CU.uid)) staff.unshift(CU);
    sel.innerHTML = staff.map(u => `<option value="${escH(u.uid)}"${u.uid === keep ? ' selected' : ''}>${escH(u.uid === CU.uid ? (u.name || 'Me') + ' (me)' : u.name || u.email || u.uid)}</option>`).join('');
    sel.style.display = '';
  }
  const uid = (isAdmin() && sel?.value) || CU.uid;
  const person = uid === CU.uid ? { ...(allUsers.find(u => u.uid === uid) || {}), ...CU } : (allUsers.find(u => u.uid === uid) || { uid });
  box.innerHTML = '<div style="text-align:center;padding:16px;color:var(--tx3);font-size:12px">Loading...</div>';
  const { where, collection, query, getDocs } = window.__SF;
  let recs = [];
  try {
    recs = (await sfGet('attendance', [where('userId', '==', uid)])).map(d => d.data()).filter(r => r.userId === uid);
  } catch (e) { box.innerHTML = `<div style="padding:16px;color:var(--red);font-size:12px">Could not load attendance: ${escH(e.message)}</div>`; return; }
  const att = summarizeMyAttendance(recs, month, today);
  let deductions = [], advNote = '';
  try {
    const snap = await getDocs(query(collection(db(), ADV_COL), where('uid', '==', uid)));
    deductions = Payslip.advanceDeductions(deductionsForMonth(snap.docs.map(d => ({ id: d.id, ...d.data() })), month));
  } catch (e) {
    advNote = 'Advance repayments could not be read with this account (ERP admins can); none are deducted here.';
  }
  const slip = Payslip.build({ month, attendance: att, profile: Payslip.payProfile(person), deductions });
  _lastPayslip = { slip, person };
  const line = (l, v, strong) => `<div style="display:flex;justify-content:space-between;gap:10px;padding:5px 0;${strong ? 'font-weight:800' : ''}"><span>${escH(l)}</span><span style="font-family:'DM Mono',monospace">${fmt(v)}</span></div>`;
  const roleLabel = new Proxy({}, { get: (t, r) => StaffRoles.label(r) });
  box.innerHTML = `
    <div id="payslipPaper" style="background:var(--s1);border:1px solid var(--bdr);border-radius:var(--r2);padding:14px;font-size:13px">
      <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;border-bottom:1px solid var(--bdr);padding-bottom:10px;margin-bottom:10px">
        <div><div style="font-family:Syne,sans-serif;font-weight:800">SAIRAH TRADING SDN BHD</div><div style="font-size:11px;color:var(--tx3)">Payslip · ${escH(_monthLabel(month))}</div></div>
        <div style="text-align:right"><div style="font-weight:700">${escH(person.name || '—')}</div><div style="font-size:11px;color:var(--tx3)">${escH(roleLabel[person.role] || person.role || '')}${person.phone ? ' · ' + escH(person.phone) : ''}</div></div>
      </div>
      <div class="att-row" style="margin:0 0 10px">
        <div class="att-info"><div class="att-iv">${att.present}<span style="font-size:12px;color:var(--tx3)">/${att.daysSoFar}</span></div><div class="att-il">Days present</div></div>
        <div class="att-info"><div class="att-iv">${_fmtMins(att.totalMins)}</div><div class="att-il">Hours</div></div>
        <div class="att-info"><div class="att-iv">${att.missedOut}</div><div class="att-il">Missed check-out</div></div>
      </div>
      <div style="font-size:11px;font-weight:700;color:var(--tx3);text-transform:uppercase;letter-spacing:.4px">Earnings</div>
      ${slip.earnings.map(e => line(e.label, e.amount)).join('') || `<div style="font-size:12px;color:var(--ylw);padding:5px 0">${escH(slip.note)}</div>`}
      ${line('Gross pay', slip.gross, true)}
      <div style="font-size:11px;font-weight:700;color:var(--tx3);text-transform:uppercase;letter-spacing:.4px;margin-top:8px">Deductions</div>
      ${slip.deductions.map(d => line(d.label, d.amount)).join('') || '<div style="font-size:12px;color:var(--tx3);padding:5px 0">None</div>'}
      ${advNote ? `<div style="font-size:11px;color:var(--ylw)">${escH(advNote)}</div>` : ''}
      <div style="border-top:2px solid var(--bdr);margin-top:8px;padding-top:6px;font-size:15px">${line('Net pay', slip.net, true)}</div>
      ${month === today.slice(0, 7) ? `<div style="font-size:11px;color:var(--blu);margin-top:6px">📅 This month is still running: the figures cover attendance up to today.</div>` : ''}
      <div style="font-size:10px;color:var(--tx3);margin-top:6px">Worked out from attendance in the Sales App. The office confirms the final pay.</div>
    </div>
    <div style="display:flex;gap:7px;justify-content:flex-end;margin-top:10px;flex-wrap:wrap">
      ${isAdmin() && uid !== CU.uid ? `<button class="btn btn-ghost btn-sm" onclick="openPaySettings('${escH(uid)}')">⚙️ Pay settings</button>` : ''}
      <button class="btn btn-ghost btn-sm" onclick="sharePayslip()">💬 Share</button>
      <button class="btn btn-ghost btn-sm" onclick="printPayslip()">🖨 Print / PDF</button>
    </div>`;
}
let _lastPayslip = null;

// Plain-text payslip for WhatsApp (works on the phone, where printing may not).
function sharePayslip() {
  if (!_lastPayslip) return;
  const { slip, person } = _lastPayslip;
  const m = n => LOC.money(Number(n || 0), { group: false });
  const text = [`*Payslip — ${_monthLabel(slip.month)}*`, `${person.name || ''}`, '',
    `Days present: ${slip.attendance.present}/${slip.attendance.daysSoFar}`, `Hours: ${_fmtMins(slip.attendance.totalMins)}`, '',
    ...slip.earnings.map(e => `${e.label}: ${m(e.amount)}`), `*Gross: ${m(slip.gross)}*`,
    ...slip.deductions.map(d => `- ${d.label}: ${m(d.amount)}`), `*Net pay: ${m(slip.net)}*`, '', '— SAIRAH TRADING SDN BHD'].join('\n');
  const phone = LOC.intl(person.phone);
  window.open(`https://wa.me/${phone}?text=${encodeURIComponent(text)}`, '_blank');
}

// Print only the payslip (Save as PDF from the print dialog).
function printPayslip() {
  if (!document.getElementById('payslipPaper')) return;
  document.body.classList.add('printing-payslip');
  const done = () => { document.body.classList.remove('printing-payslip'); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 1500);
}


// ═══════════════ 📋 MY DAY: the rep's end-of-day summary ═══════════════
// Logic: js/day-summary.js. Shown before a sales rep checks out, and on the
// "My day" home tile (any time of day, any earlier day).
let _myDayDate=null, _myDaySum=null;
const _daySumRep=()=>!!CU&&CU.role==='sales_rep';

async function _loadDaySummary(date){
  const {where}=window.__SF;
  const q=c=>sfGet(c,[where('createdBy','==',CU.uid),where('date','==',date)]).then(ds=>ds.map(d=>d.data()));
  const [orders,collections,visits,checkins]=await Promise.all([q('orders'),q('collections'),q('visits'),q('outletVisits')]);
  return DaySummary.summarize({date,uid:CU.uid,orders,collections,visits,checkins,routes:allRoutes,outlets:allOutlets,
    queued:typeof _queuedWrites==='number'?_queuedWrites:0});
}

function _daySummaryHtml(s){
  const tile=(ico,lbl,val,sub='')=>`<div style="background:var(--s2);border-radius:12px;padding:10px 12px"><div style="font-size:11px;color:var(--tx3)">${ico} ${lbl}</div>
    <div style="font-family:Syne,sans-serif;font-size:18px;font-weight:700;margin-top:2px">${val}</div>${sub?`<div style="font-size:11px;color:var(--tx3);margin-top:2px">${sub}</div>`:''}</div>`;
  const ico={open_visit:'🏪',queued:'⏳',missed:'⭕',held:'🕒',cash:'💵'};
  const sec=(t,body)=>`<div style="font-weight:700;font-size:13px;margin:14px 0 6px">${t}</div>${body}`;
  const row=(a,b)=>`<div style="display:flex;justify-content:space-between;gap:8px;font-size:12px;padding:5px 0;border-top:1px solid var(--bdr)"><span>${a}</span><span style="font-weight:600;white-space:nowrap">${b}</span></div>`;
  return `${s.todo.length?`<div style="border:1px solid var(--ylw);border-radius:12px;padding:8px 12px;margin-bottom:10px">${s.todo.map(t=>`<div style="font-size:12px;padding:3px 0">${ico[t.kind]||'•'} ${escH(t.text)}${t.kind==='cash'?`: <strong>${fmt(s.collections.cash)}</strong>`:''}</div>`).join('')}</div>`:'<div style="font-size:12px;color:var(--grn);margin-bottom:10px">✅ Nothing left open.</div>'}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
      ${tile('📦','Orders',s.orders.count,fmt(s.orders.value)+(s.orders.count?` · avg ${fmt(s.orders.avg)}`:''))}
      ${tile('💰','Collected',fmt(s.collections.total),s.collections.cash?`Cash ${fmt(s.collections.cash)}`:'No cash')}
      ${tile('🏪','Outlets visited',s.outlets.visited,`${s.outlets.ordered} ordered${s.outlets.strikeRate!=null?` · ${s.outlets.strikeRate}%`:''}`)}
      ${tile('📍','Check-ins',s.checkins.count,s.checkins.avgMin!=null?`avg ${s.checkins.avgMin} min · ${Math.floor(s.checkins.minutes/60)}h ${s.checkins.minutes%60}m in all`:'')}
    </div>
    ${s.plan?sec(`🗺️ Today's plan · ${escH(s.plan.routes.join(', '))}`,`<div style="font-size:12px">${s.plan.visited}/${s.plan.planned} visited (${s.plan.pct}%)</div>
      <div style="height:6px;border-radius:3px;background:var(--s2);margin:6px 0;overflow:hidden"><div style="height:100%;width:${s.plan.pct}%;background:var(--acc)"></div></div>
      ${s.plan.missed.length?`<div style="font-size:12px;color:var(--tx3)">⭕ Not visited: ${s.plan.missed.map(escH).join(', ')}</div>`:''}`):''}
    ${s.orders.list.length?sec('📦 Orders',s.orders.list.map(o=>row(`${escH(o.outlet||'—')}${o.van?' 🚚':''}${o.status==='Pending'?' <span class="bdg bdg-ylw" style="font-size:9px">Waiting approval</span>':''}`,fmt(o.total))).join('')):''}
    ${s.collections.count?sec('💰 Collections by method',Object.entries(s.collections.byMode).map(([k,v])=>row(escH(k),fmt(v))).join('')):''}
    ${s.noOrder.count?sec(`📝 No order (${s.noOrder.count})`,s.noOrder.reasons.map(([r,n])=>row(escH(r),n)).join('')):''}`;
}

// Home tile: any day, with a date picker and Share.
async function loadMyDay(){
  const box=document.getElementById('myDayBody');if(!box)return;
  const date=_myDayDate||todayStr();
  box.innerHTML=`<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px">
      <input type="date" class="finp" value="${escH(date)}" max="${todayStr()}" style="width:160px" onchange="_myDayDate=this.value||null;loadMyDay()">
      <button class="btn btn-ghost btn-sm" style="margin-left:auto" onclick="shareMyDay()">📤 Share</button></div>
    <div id="myDayInner" style="padding:20px;text-align:center;color:var(--tx3)">Loading…</div>`;
  try{
    await loadCachedData();
    _myDaySum=await _loadDaySummary(date);
    const el=document.getElementById('myDayInner');if(el){el.style.cssText='';el.innerHTML=_daySummaryHtml(_myDaySum);}
  }catch(e){const el=document.getElementById('myDayInner');if(el)el.innerHTML=`<div style="color:var(--red)">${escH(e.message)}</div>`;}
}
async function shareMyDay(){
  if(!_myDaySum)return;
  const text=DaySummary.text(_myDaySum,CU.name||'',fmt);
  try{ if(navigator.share){await navigator.share({title:'My day',text});return;} }catch(e){if(e&&e.name==='AbortError')return;}
  window.open('https://wa.me/?text='+encodeURIComponent(text),'_blank');
}

// Before a sales rep checks out: their day, and what is still open.
function _myDayModal(){
  let el=document.getElementById('mMyDay');
  if(el)return el;
  el=document.createElement('div');el.className='moverlay';el.id='mMyDay';el.style.display='none';
  el.innerHTML=`<div class="modal" style="max-width:480px"><div class="mhdr"><div class="mttl">📋 Your day</div>
    <button class="mcls" onclick='closeM("mMyDay")'>✕</button></div><div class="mbody" id="myDayModalBody"></div></div>`;
  document.body.appendChild(el);
  return el;
}
async function _daySummaryFirst(){
  _myDayModal();
  const body=document.getElementById('myDayModalBody');
  body.innerHTML='<div style="padding:20px;text-align:center;color:var(--tx3)">Adding up your day…</div>';
  openM('mMyDay');
  let s=null;
  try{await loadCachedData();s=await _loadDaySummary(todayStr());_myDaySum=s;}catch(e){console.warn('[my day]',e.message);}
  const openVisit=s&&s.todo.some(t=>t.kind==='open_visit');
  body.innerHTML=`${s?_daySummaryHtml(s):'<div style="font-size:12px;color:var(--tx3)">Could not add up your day (offline?). You can still check out.</div>'}
    <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">
      ${s?'<button class="btn btn-ghost" onclick="shareMyDay()">📤 Share</button>':''}
      ${openVisit&&window.OutletVisits?'<button class="btn btn-ghost" onclick="closeM(\'mMyDay\');OutletVisits.checkOut()">🏪 Check out of the outlet</button>':''}
      <button class="btn btn-red" style="flex:1" onclick="closeM('mMyDay');_startCheckOutSelfie()">📷 Check out for the day</button></div>`;
}
