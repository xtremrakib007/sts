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
  const tbody = document.getElementById('attTbody');
  const photoThumb = src => src ? `<img src="${escH(src)}" class="att-hist-photo" loading="lazy" onclick="viewPhoto(this.src)" style="cursor:pointer" title="Click to enlarge">` : '—';
  const emptyMsg = periodVal === 'today' ? 'No attendance records for today' : 'No records in this period';
  tbody.innerHTML = recs.map(r => `<tr>
    <td style="font-size:12px">${r.date}</td>
    <td style="font-size:12px;font-weight:600">${r.userName||'—'}</td>
    <td>${r.checkInTime||'—'} ${_attMapLink(r.checkInLat,r.checkInLng)}</td>
    <td>${photoThumb(r.checkInPhoto)}</td>
    <td>${r.checkOutTime||'—'} ${_attMapLink(r.checkOutLat,r.checkOutLng)}</td>
    <td>${photoThumb(r.checkOutPhoto)}</td>
    <td style="font-size:12px">${r.checkInTime&&r.checkOutTime?calcH(r.checkInTime,r.checkOutTime):'—'}</td>
    <td><span class="bdg bdg-grn">Present</span></td>
    ${isStrictAdmin()?`<td><button class="btn btn-red btn-xs" onclick="deleteAttendanceRecord('${r.id}','${r.userName||r.date}')" title="Delete record">🗑</button></td>`:'<td></td>'}
  </tr>`).join('') || `<tr><td colspan="${isStrictAdmin()?9:8}" style="text-align:center;padding:24px;color:var(--tx3)">${emptyMsg}</td></tr>`;
}

// Full-screen photo inside the app (a new window has no way back in the APK).
// Closes with ✕, a tap outside the photo, Escape or the phone's back button.
function viewPhoto(src) {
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
function closePhotoViewer(){const el=document.getElementById('photoViewer');if(el){el.remove();return true;}return false;}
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
