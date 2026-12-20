// ═══════════════ ACTING APPROVERS ═══════════════
// While an approver is away (leave, travel), a stand-in decides at their
// step of the chain of command (functions/approval-matrix.js), with the
// same limit, between two dates. Nothing else changes: the stand-in never
// decides their own request, a Regional Manager's stand-in only that zone,
// and the history says who acted for whom ("Ali for Siti").
//
// One record per stand-in and role: stsb_acting/{actingUid}_{role}
//   { uid, name, role, zoneId, actingUid, actingName, startMs, endMs,
//     from, to, reason, setBy, setByName, setAt }
// startMs / endMs: from 00:00 on the first day to 00:00 after the last day,
// Malaysia time (UTC+8). firestore.rules (_acting / _actingIn) look the
// record up by the stand-in's uid and the step's role, and check the time.
//
// Set by the person who is away (for their own role), the HR Manager or
// an ERP admin. Shared by the server (alerts), the ERP (/vendor/acting.js),
// the Sales App (js/acting.js, a copy) and tests/acting.test.js.
(function (root) {
  'use strict';
  const DAY = 864e5, TZ = 8 * 3600e3;
  const MAX_DAYS = 62;
  const COL = 'stsb_acting';
  // Roles that can hand their step to a stand-in (the owner never needs one).
  const ROLES = ['director', 'head_of_accounts', 'finance', 'head_of_sales', 'sub_admin', 'warehouse_manager', 'hr_manager'];
  const str = (v) => (v == null ? '' : String(v)).trim();
  const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(str(s)) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

  const docId = (actingUid, role) => `${str(actingUid)}_${str(role)}`;
  /** 00:00 Malaysia time of a day, in ms. */
  const dayStart = (day) => Date.parse(`${day}T00:00:00Z`) - TZ;
  /** 'YYYY-MM-DD' in Malaysia for a time in ms. */
  const pad = (n) => String(n).padStart(2, '0');
  const dayOf = (ms) => { const d = new Date(ms + TZ); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  /** The window for two days: from the start of the first to the start of the day after the last. */
  function window_(from, to) {
    if (!isDay(from) || !isDay(to)) return null;
    return { startMs: dayStart(from), endMs: dayStart(to) + DAY };
  }

  /**
   * Check a stand-in typed in; returns { error } or { record }. input:
   * { uid, name, role, zoneId, actingUid, actingName, from, to, reason };
   * setter: { uid, name }. todayStr: 'YYYY-MM-DD' (Malaysia).
   */
  function build(input, setter, todayStr, nowIso) {
    const x = input || {};
    if (!str(x.uid)) return { error: 'Choose who is away.' };
    if (!ROLES.includes(x.role)) return { error: 'That role does not approve anything.' };
    if (!str(x.actingUid)) return { error: 'Choose the stand-in.' };
    if (x.actingUid === x.uid) return { error: 'The stand-in must be someone else.' };
    if (!isDay(x.from) || !isDay(x.to)) return { error: 'Enter both dates.' };
    if (x.to < x.from) return { error: 'The last day is before the first.' };
    if (todayStr && x.to < todayStr) return { error: 'Those dates are over.' };
    const w = window_(x.from, x.to);
    if ((w.endMs - w.startMs) / DAY > MAX_DAYS) return { error: `At most ${MAX_DAYS} days at a time.` };
    if (x.role === 'sub_admin' && !str(x.zoneId)) return { error: 'A Regional Manager\'s stand-in needs the zone.' };
    const s = setter || {};
    return {
      record: {
        uid: str(x.uid), name: str(x.name).slice(0, 120), role: x.role, zoneId: x.role === 'sub_admin' ? str(x.zoneId) : '',
        actingUid: str(x.actingUid), actingName: str(x.actingName).slice(0, 120),
        startMs: w.startMs, endMs: w.endMs, from: x.from, to: x.to, reason: str(x.reason).slice(0, 200),
        setBy: str(s.uid), setByName: str(s.name).slice(0, 120), setAt: nowIso || new Date().toISOString(),
      },
      id: docId(x.actingUid, x.role),
    };
  }

  const isActive = (r, nowMs) => !!r && Number(r.startMs) <= nowMs && nowMs < Number(r.endMs);
  /** The steps this person stands in for now: [{ role, zoneId, forUid, forName }] (for ApprovalMatrix: person.acting). */
  function activeFor(records, uid, nowMs) {
    return (records || []).filter((r) => r && r.actingUid === uid && isActive(r, nowMs))
      .map((r) => ({ role: r.role, zoneId: r.zoneId || '', forUid: r.uid, forName: r.name || '' }));
  }
  /** Stand-ins at a step now (alerts): uids, a Regional Manager's only for that zone. */
  function standIns(records, role, zoneId, nowMs) {
    return [...new Set((records || []).filter((r) => r && r.role === role && isActive(r, nowMs)
      && (role !== 'sub_admin' || !zoneId || r.zoneId === zoneId)).map((r) => r.actingUid))];
  }
  /** Who is away and covered on a day, for the list: current and coming, soonest first. */
  function upcoming(records, nowMs) {
    return (records || []).filter((r) => r && Number(r.endMs) > nowMs).sort((a, b) => Number(a.startMs) - Number(b.startMs));
  }
  /** Does someone's leave (from..to) still need a stand-in? records: theirs. */
  function uncovered(records, uid, from, to) {
    const w = window_(from, to);
    if (!w) return false;
    return !(records || []).some((r) => r && r.uid === uid && Number(r.startMs) <= w.startMs && Number(r.endMs) >= w.endMs);
  }
  const label = (r) => `${str(r.actingName) || 'Someone'} for ${str(r.name) || 'someone'} · ${r.from} → ${r.to}`;

  const api = { COL, ROLES, MAX_DAYS, docId, dayStart, dayOf, window: window_, build, isActive, activeFor, standIns, upcoming, uncovered, label };
  root.Acting = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
