// ═══════════════ OUTLET CHECK-IN / CHECK-OUT ═══════════════
// A sales rep (or regional manager) checks in on arrival at an outlet and
// checks out on leaving. Each visit is one outletVisits record:
//   open:   { outletId, outletName, date, checkInAt, status:'open',
//             gps, gpsError, outletDistM,            (js/visit-proof.js)
//             createdBy, createdByName, zoneId, createdAt }
//   closed: + { status:'closed', checkOutAt, durationMin,
//             outGps, outGpsError, outDistM, closeNote }
//   forgotten (still open the next day): status 'auto_closed', no
//             check-out time, closeNote 'Not checked out'.
// One visit is open at a time; checking in elsewhere checks out first.
// Orders, collections and NP visits made at the outlet while checked in
// carry its outletVisitId. Admins see the visits in Rep Monitoring.
// No order during the visit: the check-out asks why (the NP form, js/misc.js
// openNPVisit) and saves that as the visit's NP record before checking out.
// The rules let the rep add only the check-out, once (firestore.rules).
// Pure parts are tested in tests/outlet-visits.test.js.
(function (root) {
  'use strict';

  const OUT_FIELDS = ['status', 'checkOutAt', 'durationMin', 'outGps', 'outGpsError', 'outDistM', 'closeNote'];
  /** An open visit longer than this gets a reminder in the banner. */
  const LONG_MIN = 120;

  const ms = (iso) => { const t = Date.parse(iso || ''); return isNaN(t) ? null : t; };

  /** Whole minutes between two ISO times, or null. */
  function durationMin(inIso, outIso) {
    const a = ms(inIso), b = ms(outIso);
    if (a === null || b === null || b < a) return null;
    return Math.round((b - a) / 60000);
  }

  function fmtDuration(min) {
    if (min === null || min === undefined || isNaN(min)) return '—';
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60), m = min % 60;
    return m ? `${h} h ${String(m).padStart(2, '0')} min` : `${h} h`;
  }

  /** The fields the check-out adds (proof: from VisitProof.fields / capture). */
  function closeFields(visit, nowIso, proof, note) {
    const p = proof || {};
    return {
      status: 'closed',
      checkOutAt: nowIso,
      durationMin: durationMin(visit && visit.checkInAt, nowIso),
      outGps: Object.prototype.hasOwnProperty.call(p, 'gps') ? p.gps : null,
      outGpsError: p.gpsError || '',
      outDistM: p.outletDistM === undefined ? null : p.outletDistM,
      closeNote: note || '',
    };
  }

  /** A visit left open from an earlier day: closed without a check-out time. */
  function autoCloseFields() {
    return { status: 'auto_closed', checkOutAt: '', durationMin: null, outGps: null, outGpsError: '', outDistM: null, closeNote: 'Not checked out' };
  }

  /** Was this open visit started before `today` ('YYYY-MM-DD')? */
  /** The RECENT_DAYS days before today ('YYYY-MM-DD', calendar steps only). */
  function recentDays(today, n) {
    const k = n || (root.RouteAccess && root.RouteAccess.RECENT_DAYS) || 3;
    return Array.from({ length: k }, (_, i) => {
      const d = new Date(String(today) + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - (i + 1));
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    });
  }
  const isStale = (visit, today) => !!(visit && visit.status === 'open' && visit.date && visit.date < today);

  /** The check-out as a record VisitProof.verdict understands (null: none yet). */
  function outProofRec(v) {
    if (!v || v.status !== 'closed') return null;
    return { gps: v.outGps || null, gpsError: v.outGpsError || '', outletDistM: v.outDistM ?? null };
  }

  /** Per rep: { visits, closed, open, notOut, totalMin, avgMin } for a list of visits. */
  function summary(visits) {
    const s = { visits: 0, closed: 0, open: 0, notOut: 0, totalMin: 0, avgMin: null };
    for (const v of visits || []) {
      s.visits++;
      if (v.status === 'open') s.open++;
      else if (v.status === 'auto_closed') s.notOut++;
      else if (v.status === 'closed') {
        s.closed++;
        if (typeof v.durationMin === 'number') s.totalMin += v.durationMin;
      }
    }
    const timed = (visits || []).filter((v) => v.status === 'closed' && typeof v.durationMin === 'number').length;
    s.avgMin = timed ? Math.round(s.totalMin / timed) : null;
    return s;
  }

  const hhmm = (iso) => {
    const t = ms(iso); if (t === null) return '';
    const d = new Date(t);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };

  // ═══════════════ In the app ═══════════════
  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const KEY = () => { try { return 'stsb_openVisit_' + CU.uid; } catch (e) { return 'stsb_openVisit_'; } }; // eslint-disable-line no-undef
  let _open = null, _busy = false, _timer = null;
  // Outlets this person checked in at today: { date, map: { outletId: visitId } }.
  // Ordering there again later in the day needs no new check-in.
  const DAY_KEY = () => { try { return 'stsb_visitedToday_' + CU.uid; } catch (e) { return 'stsb_visitedToday_'; } }; // eslint-disable-line no-undef
  let _day = { date: '', map: {} };
  function _today() {
    try { return todayStr(); } catch (e) { // eslint-disable-line no-undef
      const d = new Date(), p = (x) => String(x).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
  }
  function _dayMap() {
    const t = _today();
    if (_day.date !== t) {
      _day = { date: t, map: {} };
      try { const s = JSON.parse(localStorage.getItem(DAY_KEY()) || 'null'); if (s && s.date === t && s.map) _day = s; } catch (e) { /* private mode */ }
    }
    return _day.map;
  }
  function _visited(outletId, visitId) {
    const m = _dayMap();
    if (!outletId || !visitId || m[outletId]) return;
    m[outletId] = visitId;
    try { localStorage.setItem(DAY_KEY(), JSON.stringify(_day)); } catch (e) { /* private mode */ }
  }
  /** The visit id when this person checked in at the outlet today (open or closed), else ''. */
  function visitedToday(outletId) { return (outletId && _dayMap()[outletId]) || ''; }
  // Outlets this person visited on the few days before today
  // (RouteAccess.RECENT_DAYS): { date: today, map: { outletId: 'YYYY-MM-DD' } }.
  // They stay open for a follow-up order without a new check-in.
  const RECENT_KEY = () => { try { return 'stsb_recentVisits_' + CU.uid; } catch (e) { return 'stsb_recentVisits_'; } }; // eslint-disable-line no-undef
  let _rec = { date: '', map: {} };
  function _recentMap() {
    const t = _today();
    if (_rec.date !== t) {
      _rec = { date: t, map: {} };
      try { const s = JSON.parse(localStorage.getItem(RECENT_KEY()) || 'null'); if (s && s.date === t && s.map) _rec = s; } catch (e) { /* private mode */ }
    }
    return _rec.map;
  }
  /** The day this person last visited the outlet in the days before today, else ''. */
  function visitedRecently(outletId) { return (outletId && !visitedToday(outletId) && _recentMap()[outletId]) || ''; }
  /** { outletId: date } visited before today (for New Order's "Visited lately"). */
  function recentMap() { return { ..._recentMap() }; }
  /** Order buttons for this outlet: reps after checking in there today (or lately); everyone else always. */
  function orderOk(outletId) { return !canUse() || isCheckedInAt(outletId) || !!visitedToday(outletId) || !!visitedRecently(outletId); }

  /** Sales reps and regional managers check in at outlets. */
  function canUse() {
    try { return !!CU && ['sales_rep', 'sub_admin'].includes(CU.role); } catch (e) { return false; } // eslint-disable-line no-undef
  }

  function _remember(v) {
    _open = v;
    try { if (v) localStorage.setItem(KEY(), JSON.stringify(v)); else localStorage.removeItem(KEY()); } catch (e) { /* private mode */ }
    renderBanner();
    _refreshViews();
  }

  function _refreshViews() {
    try { if (typeof refreshRoutePlan === 'function') refreshRoutePlan(); } catch (e) { /* page not open */ } // eslint-disable-line no-undef
    try {
      if (document.getElementById('pageOutlets')?.classList.contains('active') && typeof loadOutlets === 'function') loadOutlets(); // eslint-disable-line no-undef
    } catch (e) { /* page not open */ }
  }

  /** The open visit ({ id, outletId, outletName, checkInAt, date }) or null. */
  const current = () => _open;
  const isCheckedInAt = (outletId) => !!(_open && _open.outletId === outletId);

  /**
   * Does the check-out need a no-order reason? Not when an order was taken
   * during the visit (here or found on the server) or a reason is already given.
   */
  function needsNoOrderReason(visit, hasOrder) {
    return !!visit && !visit.ordered && !visit.npId && !hasOrder;
  }

  /** An order was saved at this outlet while checked in (js/orders.js). */
  function markOrdered(outletId) {
    if (_open && _open.outletId === outletId && !_open.ordered) _remember({ ..._open, ordered: true });
  }
  /** The no-order reason (NP visit) for the open visit is saved (js/misc.js). */
  function markNoOrder(visitId, npId) {
    if (_open && _open.id === visitId && _open.npId !== npId) _remember({ ..._open, npId });
  }

  /** An order on the server for this visit (one made on another screen or before a reload). */
  async function _orderOnServer(v) {
    try {
      const { where } = window.__SF;
      const docs = await sfGet('orders', [where('createdBy', '==', CU.uid), where('outletVisitId', '==', v.id)]); // eslint-disable-line no-undef
      return docs.some((d) => String((d.data() || {}).status || '').toLowerCase() !== 'cancelled');
    } catch (e) { return false; }
  }

  /** Link fields for an order / collection / NP visit at this outlet. */
  function linkFor(outletId) {
    if (_open && _open.outletId === outletId) return { outletVisitId: _open.id };
    const v = visitedToday(outletId);
    return v ? { outletVisitId: v } : {};
  }

  /** On sign-in: find this person's open visit (this phone, else the server). */
  async function restore() {
    if (!canUse()) { _open = null; renderBanner(); return; }
    try { const s = JSON.parse(localStorage.getItem(KEY()) || 'null'); if (s && s.id) _open = s; } catch (e) { /* ignore */ }
    try {
      const { where } = window.__SF;
      const docs = await sfGet('outletVisits', [where('createdBy', '==', CU.uid), where('status', '==', 'open')]); // eslint-disable-line no-undef
      const open = docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.checkInAt).localeCompare(String(a.checkInAt)));
      const today = todayStr(); // eslint-disable-line no-undef
      // Forgotten check-outs from earlier days (and any extra open visit) are closed without a time.
      for (const v of open) {
        if (isStale(v, today) || (open[0] && v.id !== open[0].id && !isStale(open[0], today))) {
          await sfUpdate('outletVisits', v.id, autoCloseFields()).catch((e) => console.warn('[OutletVisits] auto-close failed:', e.message)); // eslint-disable-line no-undef
        }
      }
      // Today's visits, open or closed: ordering there again needs no new
      // check-in; nor at outlets visited on the few days before.
      const before = recentDays(today);
      try {
        const td = await sfGet('outletVisits', [where('createdBy', '==', CU.uid), where('date', 'in', [today, ...before])]); // eslint-disable-line no-undef
        const rec = {};
        td.forEach((d) => {
          const x = d.data() || {};
          if (x.date === today) _visited(x.outletId, d.id);
          else if (x.outletId && before.includes(x.date) && !(rec[x.outletId] > x.date)) rec[x.outletId] = x.date;
        });
        _rec = { date: today, map: rec };
        try { localStorage.setItem(RECENT_KEY(), JSON.stringify(_rec)); } catch (e) { /* private mode */ }
      } catch (e) {
        try {
          const td = await sfGet('outletVisits', [where('createdBy', '==', CU.uid), where('date', '==', today)]); // eslint-disable-line no-undef
          td.forEach((d) => { const x = d.data() || {}; _visited(x.outletId, d.id); });
        } catch (e2) { /* the phone's own list still works */ }
      }
      const live = open.find((v) => !isStale(v, today));
      const keep = live && _open && _open.id === live.id ? _open : {};
      _remember(live ? { id: live.id, outletId: live.outletId, outletName: live.outletName, checkInAt: live.checkInAt, date: live.date,
        ...(keep.shelfCheckId ? { shelfCheckId: keep.shelfCheckId } : {}), ...(keep.ordered ? { ordered: true } : {}), ...(keep.npId ? { npId: keep.npId } : {}) } : null);
    } catch (e) {
      console.warn('[OutletVisits] restore failed:', e.message);
      if (_open && isStale(_open, todayStr())) _remember(null); // eslint-disable-line no-undef
      else renderBanner();
    }
  }

  /** Check in at an outlet (checks out of another open visit first). */
  async function checkIn(outletId) {
    if (!canUse()) { showToast('Only sales reps and regional managers check in at outlets', 'warn'); return; } // eslint-disable-line no-undef
    if (_busy) return false;
    const outlet = (allOutlets || []).find((o) => o.id === outletId); // eslint-disable-line no-undef
    if (!outlet) { showToast('Outlet not found', 'error'); return; } // eslint-disable-line no-undef
    if (_open && _open.outletId === outletId) { showToast(`Already checked in at ${outlet.name}`, 'info'); return true; } // eslint-disable-line no-undef
    if (_open) {
      if (!confirm(`You are checked in at ${_open.outletName}.\n\nCheck out there and check in at ${outlet.name}?`)) return false;
      const ok = await checkOut(`Checked in at ${outlet.name}`, outletId);
      if (!ok) return false;
    }
    _busy = true;
    try {
      showToast('📍 Checking your location…', 'info'); // eslint-disable-line no-undef
      const proof = await root.VisitProof.capture(outlet);
      const now = new Date().toISOString();
      const data = {
        ...proof,
        outletId, outletName: outlet.name || '', date: todayStr(), checkInAt: now, status: 'open', // eslint-disable-line no-undef
        createdBy: CU.uid, createdByName: CU.name || '', zoneId: CU.zoneId || null, // eslint-disable-line no-undef
        createdAt: window.__SF.serverTimestamp(),
      };
      const ref = await sfAdd('outletVisits', data); // eslint-disable-line no-undef
      _remember({ id: ref.id, outletId, outletName: data.outletName, checkInAt: now, date: data.date });
      _visited(outletId, ref.id);
      const v = root.VisitProof.verdict(proof, outlet);
      const where = v ? root.VisitProof.label(v) : '';
      showToast(`🏪 Checked in at ${outlet.name}${where ? ' · ' + where : ''}`, v && v.status === 'away' ? 'warn' : 'success'); // eslint-disable-line no-undef
      // An outlet without a map pin: offer to pin it here (a good GPS fix only).
      if (v && v.status === 'no_pin' && proof.gps && proof.gps.src === 'fresh' && (proof.gps.acc || 999) <= 50) {
        _offerPin(outlet, proof.gps);
      }
      return true;
    } catch (e) {
      showToast('Check-in failed: ' + e.message, 'error'); // eslint-disable-line no-undef
      return false;
    } finally { _busy = false; }
  }

  async function _offerPin(outlet, gps) {
    if (!confirm(`${outlet.name} has no map pin.\n\nSave where you are now (±${Math.round(gps.acc)} m) as the outlet's location?`)) return;
    try {
      const pin = { lat: gps.lat, lng: gps.lng, pinnedBy: CU.uid, pinnedByName: CU.name || '', pinnedAt: new Date().toISOString(), pinnedFrom: 'check-in' }; // eslint-disable-line no-undef
      await sfUpdate('outlets', outlet.id, pin); // eslint-disable-line no-undef
      Object.assign(outlet, pin);
      showToast(`📍 Location saved for ${outlet.name}`, 'success'); // eslint-disable-line no-undef
      _refreshViews();
    } catch (e) { showToast('Could not save the location: ' + e.message, 'error'); } // eslint-disable-line no-undef
  }

  /** The shelf check for the open visit is saved (js/shelf-check-ui.js). */
  function markShelfDone(visitId, checkId) {
    if (_open && _open.id === visitId && _open.shelfCheckId !== checkId) _remember({ ..._open, shelfCheckId: checkId });
  }

  /**
   * Check out of the open visit. Returns true when done.
   * The shelf check comes first: without one, its form opens and the
   * check-out (then the check-in at nextOutletId) follows once it is saved.
   */
  async function checkOut(note, nextOutletId) {
    if (!_open) { showToast('You are not checked in at an outlet', 'warn'); return false; } // eslint-disable-line no-undef
    if (_busy) return false;
    if (!_open.shelfCheckId && root.ShelfCheckUI) {
      const v0 = _open;
      showToast('🛒 Do the shelf check first', 'info'); // eslint-disable-line no-undef
      root.ShelfCheckUI.open(v0, async () => {
        if (!_open || _open.id !== v0.id) return;
        const ok = await checkOut(note);
        if (ok && nextOutletId) checkIn(nextOutletId);
      });
      return false;
    }
    // No order this visit: ask why (the NP form), then check out.
    if (needsNoOrderReason(_open, false) && typeof root.openNPVisit === 'function') {
      const v0 = _open;
      _busy = true;
      let hasOrder = false;
      try { hasOrder = await _orderOnServer(v0); } finally { _busy = false; }
      if (hasOrder) { if (_open && _open.id === v0.id) _remember({ ..._open, ordered: true }); }
      else {
        root.openNPVisit(v0.outletId, {
          visitId: v0.id,
          onSaved: async (npId) => {
            markNoOrder(v0.id, npId);
            if (!_open || _open.id !== v0.id) return;
            const ok = await checkOut(note);
            if (ok && nextOutletId) checkIn(nextOutletId);
          },
        });
        return false;
      }
    }
    _busy = true;
    const v = _open;
    try {
      const outlet = (allOutlets || []).find((o) => o.id === v.outletId) || null; // eslint-disable-line no-undef
      const proof = await root.VisitProof.capture(outlet);
      const f = closeFields(v, new Date().toISOString(), proof, typeof note === 'string' ? note : '');
      await sfUpdate('outletVisits', v.id, f); // eslint-disable-line no-undef
      _remember(null);
      const vd = root.VisitProof.verdict(outProofRec(f), outlet);
      showToast(`✅ Checked out of ${v.outletName} · ${fmtDuration(f.durationMin)}${vd && vd.status === 'away' ? ' · ' + root.VisitProof.label(vd) : ''}`, 'success'); // eslint-disable-line no-undef
      return true;
    } catch (e) {
      showToast('Check-out failed: ' + e.message, 'error'); // eslint-disable-line no-undef
      return false;
    } finally { _busy = false; }
  }

  /** Check-in / check-out button for an outlet (outlet cards, today's plan, outlet details). */
  function buttonHtml(outletId, style, before) {
    if (!canUse()) return '';
    const here = isCheckedInAt(outletId);
    const cls = style === 'card' ? `olx-btn ${here ? 'vout' : 'vin'}` : `btn ${here ? 'btn-red' : 'btn-grn'} ${style === 'sm' ? 'btn-sm' : 'btn-xs'}`;
    const act = here ? 'OutletVisits.checkOut()' : `OutletVisits.checkIn('${esc(outletId)}')`;
    const txt = here ? '✅ Check out' : '🏪 Check in';
    return `<button class="${cls}" onclick="event.stopPropagation();${before ? esc(before) + ';' : ''}${act}" title="${here ? 'Leaving the outlet' : 'Arrived at the outlet'}">${txt}</button>`;
  }

  /**
   * What the rep does at the outlet, on the visit bar: order (the outlet
   * already chosen), collect payment, free goods, feedback, shelf check.
   */
  function actionsHtml(v) {
    const id = esc(v.outletId);
    const btn = (fn, label, title) => `<button class="btn btn-ghost btn-xs" style="white-space:nowrap;background:var(--s1)" onclick="${fn}" title="${title}">${label}</button>`;
    const has = (n) => typeof root[n] === 'function';
    return [
      has('openNewOrder') ? `<button class="btn btn-primary btn-xs" style="white-space:nowrap" onclick="openNewOrder('${id}')" title="New order for this outlet">📦 Order</button>` : '',
      has('openNewCollection') ? btn(`openNewCollection('${id}')`, '💰 Collect', 'Payment from this outlet') : '',
      has('openFreeGoods') && has('fgCanUse') && root.fgCanUse() ? btn(`openFreeGoods('${id}')`, '🎁 Free', 'Free samples / display gifts') : '',
      has('openFreezerCheck') && has('fzCanUse') && root.fzCanUse() ? btn(`openFreezerCheck('${id}','${esc(v.id)}')`, '🧊 Freezer', 'Check our freezer at this outlet') : '',
      has('openOutletFeedback') ? btn(`openOutletFeedback('${id}','${esc(v.id)}')`, '💬 Feedback', 'Outlet feedback') : '',
      root.ShelfCheckUI && !v.shelfCheckId ? btn('OutletVisits.shelfCheck()', '🛒 Shelf', 'Shelf & competitor check') : '',
    ].filter(Boolean).join('');
  }

  /** The shelf check for the open visit (also asked at check-out). */
  function shelfCheck() {
    if (!_open || !root.ShelfCheckUI) return;
    root.ShelfCheckUI.open(_open, () => renderBanner());
  }

  /** The bar at the top of the app while checked in. */
  function renderBanner() {
    if (typeof document === 'undefined') return;
    let bar = document.getElementById('visitBanner');
    if (!_open) { if (bar) bar.remove(); if (_timer) { clearInterval(_timer); _timer = null; } return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'visitBanner';
      bar.style.cssText = 'position:sticky;top:0;z-index:100;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;padding:8px 14px;background:rgba(34,197,94,.12);border-bottom:1px solid rgba(34,197,94,.35);font-size:12.5px';
      const main = document.getElementById('mainContent');
      if (!main) return;
      const ticker = document.getElementById('broadcastTicker');
      if (ticker && ticker.parentNode === main) ticker.insertAdjacentElement('afterend', bar); else main.prepend(bar);
    }
    const min = durationMin(_open.checkInAt, new Date().toISOString()) || 0;
    const long = min >= LONG_MIN;
    bar.innerHTML = `<span style="font-size:16px">🏪</span>
      <div style="flex:1;min-width:0;line-height:1.3"><div style="font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">At ${esc(_open.outletName)}</div>
        <div style="font-size:11px;color:${long ? 'var(--red)' : 'var(--tx3)'}">Since ${esc(hhmm(_open.checkInAt))} · ${esc(fmtDuration(min))}${long ? ' · forgot to check out?' : ''}</div></div>
      <button class="btn btn-red btn-xs" onclick="OutletVisits.checkOut()">✅ Check out</button>
      <div style="flex-basis:100%;display:flex;gap:6px;overflow-x:auto;padding-top:2px">${actionsHtml(_open)}</div>`;
    if (!_timer) _timer = setInterval(renderBanner, 30000);
  }

  // ── Admin: Rep Monitoring "Outlet Visits" table ────────────────────────
  function rowsHtml(visits, outletOf) {
    const VP = root.VisitProof;
    const outCell = (v) => {
      if (v.status === 'open') return '<span class="bdg bdg-blu" style="font-size:10px">🏪 Still there</span>';
      if (v.status === 'auto_closed') return '<span class="bdg bdg-red" style="font-size:10px" title="The rep did not check out">⚠️ Not checked out</span>';
      return `${esc(hhmm(v.checkOutAt))}${VP.badgeHtml(VP.verdict(outProofRec(v), outletOf(v.outletId)))}`;
    };
    return visits.map((v) => `<tr>
      <td style="font-size:12px">${esc(v.date || '')}</td>
      <td style="font-size:12px;font-weight:600">${esc(v.createdByName || '')}</td>
      <td style="font-size:12px">${esc(v.outletName || '')}</td>
      <td style="font-size:12px;white-space:nowrap">${esc(hhmm(v.checkInAt))}${VP.badgeHtml(VP.verdict(v, outletOf(v.outletId)))}</td>
      <td style="font-size:12px;white-space:nowrap">${outCell(v)}</td>
      <td style="font-size:12px;font-weight:700;text-align:right">${v.status === 'closed' ? esc(fmtDuration(v.durationMin)) : '—'}</td>
    </tr>`).join('');
  }

  const api = {
    OUT_FIELDS, LONG_MIN, durationMin, fmtDuration, closeFields, autoCloseFields, isStale, outProofRec, summary, hhmm,
    canUse, current, isCheckedInAt, visitedToday, visitedRecently, recentMap, recentDays, orderOk, linkFor, restore, checkIn, checkOut, markShelfDone, markOrdered, markNoOrder, needsNoOrderReason, buttonHtml, renderBanner, rowsHtml, actionsHtml, shelfCheck,
  };
  root.OutletVisits = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
