// ═══════════════ COLLECTION FOLLOW-UPS ═══════════════
// The Sales App's Collection page lists the outlets that owe money, the ones
// to chase first on top: a promise to pay that is late or due today (the
// existing Promise to pay, js/promises.js, stsb_promises), a follow-up due,
// then the longest overdue. A rep records each follow-up there: what the
// customer said and when to try again. The server pushes each rep the
// follow-ups due that morning (followUpReminderDaily).
//
// Kept on the outlet itself, which reps may already update (no new rules):
//   followUp  {note, next, at, by, byName}         the last follow-up
//   followUps [{note, next, at, by, byName}]       the last 10, newest first
//
// Also the collection target: targets/{uid}-{YYYY-MM}.collect against the
// month's payments (collectProgress), next to the sales target.
//
// Used by js/collections.js, the ERP (/vendor/followup.js) and the server
// (functions/followup.js, an exact copy; tests/followup.test.js).
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.FollowUp = api;
})(typeof window !== 'undefined' ? window : globalThis, function (root) {
  'use strict';
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(n(v) * 100) / 100;
  const str = (v) => (v == null ? '' : String(v).trim());
  const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(str(v)) && !Number.isNaN(Date.parse(str(v) + 'T00:00:00Z'));
  const pad = (v) => String(v).padStart(2, '0');
  // A calendar day moved by whole days (plain YYYY-MM-DD, worked on at UTC midnight).
  const addDays = (ymd, k) => {
    const [y, m, d] = str(ymd).split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + k));
    return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
  };
  const account = () => root.OutletAccount || (typeof require === 'function' ? require('./outlet-account') : null);

  const MAX_NOTE = 300;
  const MAX_AHEAD = 60; // days: the furthest a next date or a promise may be
  const HISTORY = 10;

  /** A payment that counts: not rejected, void or deleted, and confirmed when it waits for that. */
  function counts(c) {
    if (!c || c._deleted) return false;
    const st = str(c.erpStatus || c.status);
    if (st === 'rejected' || st === 'void') return false;
    if (c.awaitConfirm === true && st !== 'accepted') return false;
    return true;
  }

  /** The rep in charge of an outlet. */
  const repOf = (o) => (o && (o.assignedRepId || o.repId || o.assignedTo || o.createdBy)) || '';

  /**
   * Where an open promise to pay (stsb_promises) stands today: late, today or
   * upcoming; null when none or no longer open.
   * @param {object|null} p {amount, dueDate, paid, status}
   */
  function promiseState(p, today) {
    if (!p || (p.status && p.status !== 'open') || !isDay(p.dueDate) || !(n(p.amount) > 0)) return null;
    const left = r2(Math.max(0, n(p.amount) - n(p.paid)));
    const state = p.dueDate === today ? 'today' : p.dueDate < today ? 'late' : 'upcoming';
    return { state, left, amount: r2(p.amount), date: p.dueDate, id: p.id || '' };
  }

  // The order the list is in: what to do first.
  const RANK = { late: 0, today: 1, follow: 2, overdue: 3, upcoming: 4, other: 5 };
  const LABEL = {
    late: ['⚠️ Promise late', 'red'], today: ['🤝 Promised today', 'yellow'], follow: ['📞 Follow up today', 'blue'],
    overdue: ['⏰ Overdue', 'red'], upcoming: ['🤝 Promised', 'green'], other: ['', ''],
  };

  /**
   * The outlets that owe money, the ones to chase first.
   * @param {{outlets: object[], orders: object[], collections: object[], creditNotes?: object[],
   *   promises?: Object<string, object>, today: string}} p promises: the open promise per outlet id
   * @return {object[]} {outlet, due, overdue, oldestDays, promise, followUp, next, flag, rank}
   */
  function list({ outlets = [], orders = [], collections = [], creditNotes = [], promises = {}, today }) {
    const A = account();
    const by = (rows) => { const m = {}; rows.forEach((r) => { if (r && r.outletId) (m[r.outletId] = m[r.outletId] || []).push(r); }); return m; };
    const O = by(orders), P = by(collections), CN = by(creditNotes);
    const out = [];
    for (const o of outlets) {
      if (!o || !o.id) continue;
      const ords = O[o.id] || [], pays = P[o.id] || [];
      const bills = A.unpaidBills({ orders: ords, collections: pays, creditNotes: CN[o.id] || [], outlet: o, today });
      const due = r2(bills.reduce((s, b) => s + b.left, 0));
      if (due <= 0.009) continue;
      const overdue = A.overdue({ orders: ords, collections: pays, creditNotes: CN[o.id] || [], outlet: o, today });
      const promise = promiseState(promises[o.id], today);
      const next = o.followUp && isDay(o.followUp.next) ? o.followUp.next : '';
      const flag = promise && (promise.state === 'late' || promise.state === 'today') ? promise.state
        : next && next <= today ? 'follow'
          : overdue ? 'overdue'
            : promise && promise.state === 'upcoming' ? 'upcoming' : 'other';
      const oldest = bills[0] && bills[0].age !== 999 ? bills[0].age : null;
      out.push({ outlet: o, due, overdue, oldestDays: oldest, promise, followUp: o.followUp || null, next, flag, rank: RANK[flag], label: LABEL[flag] });
    }
    return out.sort((a, b) => a.rank - b.rank
      || ((b.overdue && b.overdue.overdueDays) || b.oldestDays || 0) - ((a.overdue && a.overdue.overdueDays) || a.oldestDays || 0)
      || b.due - a.due);
  }

  /**
   * A follow-up to save on the outlet: {patch} or {error}.
   * @param {{outlet: object, note: string, next?: string, by: string, byName: string, now: string, today: string}} p
   */
  function entry({ outlet = {}, note, next, by, byName, now, today }) {
    const t = str(note), nx = str(next);
    const limit = addDays(today, MAX_AHEAD);
    if (!t && !nx) return { error: 'Write what the customer said, or when to follow up again' };
    if (t.length > MAX_NOTE) return { error: `The note is too long (${MAX_NOTE} characters at most)` };
    if (nx && (!isDay(nx) || nx < today || nx > limit)) return { error: `The next follow-up must be between today and ${limit}` };
    const followUp = { note: t, next: nx, at: str(now), by: str(by), byName: str(byName).slice(0, 80) };
    return { patch: { followUp, followUps: [followUp, ...(Array.isArray(outlet.followUps) ? outlet.followUps : [])].slice(0, HISTORY) } };
  }

  /**
   * The morning pushes, one per rep: the outlets they said they would follow
   * up today (and earlier ones not yet done) that still owe money.
   * @param {{rows: object[], today: string}} p rows from list()
   * @return {{repId: string, zoneId: string|null, title: string, body: string, outlets: string[]}[]}
   */
  function reminders({ rows = [], today }) {
    const byRep = {};
    for (const r of rows) {
      if (!r.next || r.next > today) continue;
      const o = r.outlet, rep = str(o.followUp && o.followUp.by) || repOf(o);
      if (!rep) continue;
      (byRep[rep] = byRep[rep] || { repId: rep, zoneId: o._zoneId || o.zoneId || null, list: [] }).list.push(r);
    }
    return Object.values(byRep).map((x) => {
      const k = x.list.length;
      const names = x.list.slice(0, 3).map((r) => str(r.outlet.name) || 'Outlet').join(', ') + (k > 3 ? ` and ${k - 3} more` : '');
      return { repId: x.repId, zoneId: x.zoneId, title: `📞 ${k} outlet${k > 1 ? 's' : ''} to follow up today`, body: names.slice(0, 200), outlets: x.list.map((r) => r.outlet.id) };
    });
  }

  /**
   * A rep's (or the team's) collections this month against a collection target,
   * with the same pace maths as the sales target (SalesTargets.progress).
   */
  function collectProgress({ collections = [], target, month, today, uid }) {
    const T = root.SalesTargets || (typeof require === 'function' ? (() => { try { return require('./targets'); } catch (e) { return null; } })() : null);
    const rows = collections.filter(counts).map((c) => ({ total: n(c.amount), date: str(c.date), createdBy: c.createdBy, status: '' }));
    return T.progress({ orders: rows, target, month, today, uid });
  }

  return { counts, repOf, promiseState, list, entry, reminders, collectProgress, addDays, MAX_NOTE, MAX_AHEAD, HISTORY, RANK, LABEL };
});
