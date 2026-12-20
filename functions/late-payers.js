// ═══════════════ LATE PAYER ALERT ═══════════════
// Catch an outlet that starts paying later than it usually does, before the
// debt grows. From the ERP invoices (stsb_invoices: outletId, repId, dueDate,
// paidAt, balance):
//
//   usual   how many days after the due date the outlet paid, on average
//           (weighted by amount), for invoices paid 45 days to 6 months ago;
//           with fewer than 2 of those, the company's average.
//   recent  the average days late of its last 3 invoices that fell due in
//           the last 90 days: paid ones count the days they took, unpaid
//           overdue ones the days so far (it can only get worse).
//   level   'slipping' when recent is at least `extraDays` (default 14)
//           more than usual, with 2 such invoices or 1 still unpaid;
//           'watch' from half of that; else 'ok'.
//
// Every morning the server (functions/index.js latePayersDaily) writes one
// record per outlet that owes or paid lately (stsb_pay_habits/{outletId}),
// tells the rep about outlets that just started slipping and sends the Head of
// Sales a summary. The Sales App shows a badge from the record; with
// holdOrders on, a credit order for a slipping outlet waits for approval
// (the credit hold). The ERP Receivables page works it out live.
//
// Settings: stsb_config/latePayers { on, extraDays, tellRep, tellHead, holdOrders }.
// Shared by functions/index.js, the ERP portal (/vendor/late-payers.js) and
// tests/late-payers.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const DEFAULTS = { on: true, extraDays: 14, tellRep: true, tellHead: true, holdOrders: false };
  const RECENT_DAYS = 90, RECENT_COUNT = 3, USUAL_FROM = 45, USUAL_TO = 183, MAX_LATE = 365;

  function dayNum(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
    if (!m) return NaN;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 ? d.getTime() / 864e5 : NaN;
  }
  const dayStr = (n) => { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const live = (v) => v && !['void', 'cancelled'].includes(v.status);
  function balanceOf(v) {
    if (!live(v)) return 0;
    if (v.balance !== undefined) return r2(v.balance);
    return v.status === 'paid' ? 0 : r2(v.total);
  }

  function settings(raw) {
    const x = raw || {};
    const extra = Math.round(num(x.extraDays));
    return {
      on: x.on !== false,
      extraDays: extra >= 3 && extra <= 90 ? extra : DEFAULTS.extraDays,
      tellRep: x.tellRep !== false, tellHead: x.tellHead !== false, holdOrders: x.holdOrders === true,
    };
  }
  function settingsError(x) {
    const e = Math.round(num(x && x.extraDays));
    if (!(e >= 3 && e <= 90)) return 'Days later than usual must be between 3 and 90.';
    return '';
  }

  function levelOf(usual, recent, n, unpaid, extra) {
    if (recent === null) return 'ok';
    const gap = recent - usual;
    if (gap >= extra && (n >= 2 || unpaid > 0)) return 'slipping';
    if (gap >= Math.ceil(extra / 2)) return 'watch';
    return 'ok';
  }

  /**
   * Per outlet: usual and recent days late, what is overdue now, the level.
   * @param {{id:string, v:object}[]} invoices
   * @param {{today:string, extraDays?:number}} o
   * @return {object[]} outlets with something to say (owing or paid lately), slipping first
   */
  function analyse(invoices, o) {
    const today = o.today, t = dayNum(today), extra = settings({ extraDays: o.extraDays }).extraDays;
    const per = new Map();
    let coW = 0, coS = 0;
    const get = (v) => {
      const k = v.outletId || 'name:' + str(v.customer);
      if (!per.has(k)) per.set(k, { outletId: v.outletId || '', outletName: str(v.customer) || '—', nameAt: '', repId: '', repName: '', repAt: '', uw: 0, us: 0, un: 0, recent: [], overdue: 0, open: 0, oldestDue: '' });
      return per.get(k);
    };
    for (const { v } of invoices || []) {
      if (!live(v)) continue;
      const due = dayNum(v.dueDate || v.date);
      if (Number.isNaN(due)) continue;
      const p = get(v);
      const when = str(v.date || v.dueDate);
      if (v.repId && when >= p.repAt) { p.repId = str(v.repId); p.repName = str(v.repName); p.repAt = when; }
      if (v.customer && when >= p.nameAt) { p.outletName = str(v.customer); p.nameAt = when; }
      const bal = balanceOf(v), w = Math.max(1, num(v.total));
      const paidDay = v.status === 'paid' && v.paidAt ? dayNum(v.paidAt) : NaN;
      if (!Number.isNaN(paidDay)) {
        const late = Math.min(MAX_LATE, Math.max(0, paidDay - due));
        const ago = t - paidDay;
        if (ago >= USUAL_FROM && ago <= USUAL_TO) { p.uw += w; p.us += late * w; p.un++; coW += w; coS += late * w; }
        if (t - due <= RECENT_DAYS && due <= t) p.recent.push({ due, late, unpaid: false });
      } else if (bal > 0.005) {
        p.open = r2(p.open + bal);
        if (due < t) {
          p.overdue = r2(p.overdue + bal);
          if (!p.oldestDue || dayStr(due) < p.oldestDue) p.oldestDue = dayStr(due);
          if (t - due <= RECENT_DAYS) p.recent.push({ due, late: Math.min(MAX_LATE, t - due), unpaid: true });
        }
      }
    }
    const company = coW ? Math.round(coS / coW) : 0;
    const out = [];
    for (const p of per.values()) {
      const recentList = p.recent.sort((a, b) => b.due - a.due).slice(0, RECENT_COUNT);
      if (!recentList.length && !(p.open > 0)) continue;
      const usual = p.un >= 2 ? Math.round(p.us / p.uw) : company;
      const recent = recentList.length ? Math.round(recentList.reduce((s, x) => s + x.late, 0) / recentList.length) : null;
      const unpaid = recentList.filter((x) => x.unpaid).length;
      const level = levelOf(usual, recent, recentList.length, unpaid, extra);
      const lateNow = p.oldestDue ? t - dayNum(p.oldestDue) : 0;
      out.push({
        outletId: p.outletId, outletName: p.outletName, repId: p.repId, repName: p.repName,
        usual, usualKnown: p.un >= 2, recent, recentCount: recentList.length, unpaidRecent: unpaid,
        gap: recent === null ? null : recent - usual, level, overdue: p.overdue, open: p.open, lateNow, oldestDue: p.oldestDue,
      });
    }
    const rank = { slipping: 0, watch: 1, ok: 2 };
    return out.sort((a, b) => rank[a.level] - rank[b.level] || (b.gap || 0) - (a.gap || 0) || b.overdue - a.overdue);
  }

  /** The record the Sales App reads (stsb_pay_habits/{outletId}); `since` kept while slipping. */
  function habitDoc(h, cfg, prev, today, nowIso) {
    const c = settings(cfg);
    const slipping = h.level === 'slipping';
    return {
      outletId: h.outletId, outletName: h.outletName, repId: h.repId, repName: h.repName,
      usual: h.usual, recent: h.recent, level: h.level, overdue: h.overdue, lateNow: h.lateNow,
      since: slipping ? (prev && prev.level === 'slipping' && prev.since ? prev.since : today) : '',
      hold: c.on && c.holdOrders && slipping,
      updatedAt: nowIso,
    };
  }
  /** Outlets that started slipping since the last check (to tell their rep once). */
  const newlySlipping = (list, prevById) => (list || []).filter((h) => h.level === 'slipping' && h.outletId && !(prevById && prevById[h.outletId] && prevById[h.outletId].level === 'slipping'));

  const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
  /** One line about an outlet: "usually pays 5 days late, lately 27". */
  function habitText(h) {
    if (!h || h.recent === null || h.recent === undefined) return '';
    const u = h.usual > 0 ? `usually pays ${days(h.usual)} late` : 'usually pays on time';
    return `${u}, lately ${days(h.recent)}`;
  }
  /** The push to a rep about one outlet. */
  function repMessage(h, money) {
    const m = money || ((n) => num(n).toFixed(2));
    return {
      title: `⚠️ ${h.outletName} is paying later than usual`,
      body: `${habitText(h)}.${h.overdue > 0 ? ` ${m(h.overdue)} overdue, oldest ${days(h.lateNow)}.` : ''} Please follow up on your next visit.`,
      data: { type: 'late_payer', outletId: h.outletId },
    };
  }
  /** The Head of Sales' summary (null when nobody is slipping). */
  function headSummary(list, money) {
    const m = money || ((n) => num(n).toFixed(2));
    const s = (list || []).filter((h) => h.level === 'slipping');
    if (!s.length) return null;
    const overdue = r2(s.reduce((a, h) => a + num(h.overdue), 0));
    const top = s.slice(0, 4).map((h) => `${h.outletName} (${h.recent} vs ${h.usual} d${h.repName ? ', ' + h.repName : ''})`).join('; ');
    return {
      title: `⚠️ ${s.length} outlet${s.length === 1 ? '' : 's'} paying later than usual`,
      body: `${m(overdue)} overdue between them. ${top}${s.length > 4 ? ` and ${s.length - 4} more` : ''}.`,
      data: { type: 'late_payers', page: 'receivables' },
    };
  }
  /** Badge text for the Sales App and the ERP: '' when nothing to say. */
  function badge(h) {
    if (!h) return '';
    if (h.level === 'slipping') return '⚠️ Paying later than usual';
    if (h.level === 'watch') return '👀 Paying a bit later';
    return '';
  }
  /** The credit hold a slipping outlet's order gets (with holdOrders on). */
  function holdFields(h) {
    return { slipping: true, usualLate: num(h.usual), recentLate: num(h.recent) };
  }

  const api = {
    DEFAULTS, RECENT_DAYS, RECENT_COUNT, settings, settingsError, levelOf, analyse, habitDoc, newlySlipping,
    habitText, repMessage, headSummary, badge, holdFields,
  };
  root.LatePayers = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
