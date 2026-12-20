// ═══════════════ OUTLETS GOING QUIET ═══════════════
// Catch a regular outlet that stops ordering before it is lost. From the
// Sales App orders (outletId, order day, total, status):
//
//   usual gap   the median number of days between its order days over the
//               last 180 days (it needs 3+ order days in the last year)
//   😴 quiet    no order for at least `factor` × the usual gap (default 2)
//               and at least `minDays` (14)
//   💤 lost     no order for `lostDays` (60) or more
//   at risk     its usual sales a month (last 90 days of orders before it
//               went quiet, a month's worth)
//
// Every morning the server (functions/index.js quietOutletsDaily) keeps one
// record per quiet or lost outlet (stsb_quiet_outlets/{outletId}). One that
// orders again is "won back" (stsb_quiet_wins). On Mondays each rep gets one
// push with their quiet outlets and the Head of Sales a summary. Reps say why
// at the visit (stsb_quiet_reasons), shown on the record and in the reports.
//
// Settings: stsb_config/quietOutlets { on, minDays, factor, lostDays, tellRep, tellHead }.
// Shared by functions/index.js, the ERP portal (/vendor/quiet-outlets.js),
// the Sales App (js/quiet-outlets.js is an identical copy) and
// tests/quiet-outlets.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const DEFAULTS = { on: true, minDays: 14, factor: 2, lostDays: 60, tellRep: true, tellHead: true };
  const MIN_ORDERS = 3, GAP_WINDOW = 180, HISTORY = 365, AT_RISK_DAYS = 90;
  const REASONS = {
    closed: '🚪 Shop closed / closing',
    competitor: '🏷️ Buying from a competitor',
    price: '💰 Our prices',
    stock: '📦 We were out of stock',
    service: '🚚 Delivery / service problem',
    owner_away: '✈️ Owner away / renovating',
    slow: '🐢 Slow sales, still has stock',
    other: '✏️ Other',
  };
  const DEAD = ['Cancelled', 'cancelled', 'Rejected', 'rejected', 'void'];

  function dayNum(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(s));
    if (!m) return NaN;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCMonth() === +m[2] - 1 ? d.getTime() / 864e5 : NaN;
  }
  const dayStr = (n) => { const d = new Date(n * 864e5); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const weekday = (s) => { const n = dayNum(s); return Number.isNaN(n) ? 0 : ((new Date(n * 864e5).getUTCDay() + 6) % 7) + 1; }; // Mon 1 … Sun 7

  function settings(raw) {
    const x = raw || {};
    const p = (v, d, lo, hi) => { const n = Number(v); return v !== undefined && v !== null && v !== '' && Number.isFinite(n) && n >= lo && n <= hi ? n : d; };
    return {
      on: x.on !== false, minDays: Math.round(p(x.minDays, DEFAULTS.minDays, 7, 60)), factor: p(x.factor, DEFAULTS.factor, 1.5, 5),
      lostDays: Math.round(p(x.lostDays, DEFAULTS.lostDays, 30, 180)), tellRep: x.tellRep !== false, tellHead: x.tellHead !== false,
    };
  }
  function settingsError(x) {
    const n = (v) => Number(v);
    if (!(n(x.minDays) >= 7 && n(x.minDays) <= 60)) return 'At least … days must be between 7 and 60.';
    if (!(n(x.factor) >= 1.5 && n(x.factor) <= 5)) return 'Times the usual gap must be between 1.5 and 5.';
    if (!(n(x.lostDays) >= 30 && n(x.lostDays) <= 180)) return 'Lost after must be between 30 and 180 days.';
    if (n(x.lostDays) <= n(x.minDays)) return 'Lost after must be more than the quiet days.';
    return '';
  }

  const median = (a) => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

  /**
   * Per outlet with enough history: usual gap, days since the last order, level.
   * @param {{outletId:string, day:string, total:number, status?:string, repId?:string, repName?:string}[]} orders
   * @param {{today:string, settings?:object, outlets?:Object<string,{name?:string, repId?:string, repName?:string, routeId?:string, route?:string, paymentType?:string, status?:string}>}} o
   * @return {object[]} quiet and lost first (biggest at risk first), then active
   */
  function analyse(orders, o) {
    const cfg = settings(o.settings), t = dayNum(o.today), outlets = o.outlets || {};
    const by = new Map();
    for (const x of orders || []) {
      if (!x || !x.outletId || DEAD.includes(x.status)) continue;
      const d = dayNum(x.day);
      if (Number.isNaN(d) || d > t || t - d > HISTORY) continue;
      const p = by.get(x.outletId) || { days: new Map(), repId: '', repName: '', repDay: -1 };
      p.days.set(d, r2((p.days.get(d) || 0) + num(x.total)));
      if (x.repId && d >= p.repDay) { p.repId = str(x.repId); p.repName = str(x.repName); p.repDay = d; }
      by.set(x.outletId, p);
    }
    const out = [];
    for (const [id, p] of by) {
      const ol = outlets[id] || {};
      if (ol.status === 'inactive' || ol._deleted) continue;
      const days = [...p.days.keys()].sort((a, b) => a - b);
      if (days.length < MIN_ORDERS) continue;
      const last = days[days.length - 1];
      const recent = days.filter((d) => last - d <= GAP_WINDOW);
      const gaps = [];
      for (let i = 1; i < recent.length; i++) gaps.push(recent[i] - recent[i - 1]);
      // Too few orders in the last 180 days: the last 3 gaps of the year.
      if (gaps.length < 2) { gaps.length = 0; for (let i = Math.max(1, days.length - 3); i < days.length; i++) gaps.push(days[i] - days[i - 1]); }
      const usual = Math.max(1, Math.round(median(gaps)));
      const since = t - last;
      const atRiskFrom = last - AT_RISK_DAYS;
      let sum = 0;
      for (const [d, v] of p.days) if (d > atRiskFrom) sum += v;
      const monthly = r2(sum * 30 / AT_RISK_DAYS);
      const level = since >= cfg.lostDays ? 'lost' : since >= Math.max(cfg.minDays, Math.ceil(cfg.factor * usual)) ? 'quiet' : 'active';
      out.push({
        outletId: id, outletName: str(ol.name) || id, repId: str(ol.repId) || p.repId, repName: str(ol.repName) || p.repName,
        routeId: str(ol.routeId), route: str(ol.route), usual, since, lastOrder: dayStr(last), orders: days.length, monthly, level,
      });
    }
    const rank = { quiet: 0, lost: 1, active: 2 };
    return out.sort((a, b) => rank[a.level] - rank[b.level] || b.monthly - a.monthly || b.since - a.since);
  }

  /** The record the Sales App and the ERP read (stsb_quiet_outlets/{outletId}); `quietSince` and the reason kept. */
  function record(h, prev, today, nowIso) {
    const keep = prev && prev.lastOrder === h.lastOrder;
    return {
      outletId: h.outletId, outletName: h.outletName, repId: h.repId, repName: h.repName, routeId: h.routeId, route: h.route,
      level: h.level, usual: h.usual, since: h.since, lastOrder: h.lastOrder, monthly: h.monthly,
      quietSince: keep && prev.quietSince ? prev.quietSince : today,
      reason: keep ? str(prev.reason) : '', reasonNote: keep ? str(prev.reasonNote) : '', reasonBy: keep ? str(prev.reasonBy) : '', reasonAt: keep ? str(prev.reasonAt) : '',
      updatedAt: nowIso,
    };
  }
  /** An outlet that was quiet or lost and ordered again. */
  const wonBack = (prev, h) => !!prev && ['quiet', 'lost'].includes(prev.level) && !!h && h.level === 'active' && h.lastOrder > str(prev.lastOrder);
  function winDoc(prev, h, today) {
    return {
      outletId: h.outletId, outletName: h.outletName, repId: h.repId || prev.repId || '', repName: h.repName || prev.repName || '',
      wasLevel: prev.level, quietDays: Math.max(0, dayNum(h.lastOrder) - dayNum(prev.lastOrder)), monthly: num(prev.monthly),
      reason: str(prev.reason), orderedOn: h.lastOrder, wonOn: today,
    };
  }

  const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
  /** "No order in 18 days (usually every 7)". */
  function quietText(h) {
    if (!h) return '';
    return `No order in ${days(num(h.since))} (usually every ${days(num(h.usual))})`;
  }
  /** Monday push to a rep. */
  function repMessage(list, money) {
    const m = money || ((n) => num(n).toFixed(2));
    if (!list || !list.length) return null;
    const q = list.filter((h) => h.level === 'quiet').length, l = list.length - q;
    const top = list.slice(0, 3).map((h) => `${h.outletName} (${h.since} d)`).join(', ');
    const risk = r2(list.reduce((s, h) => s + num(h.monthly), 0));
    return {
      title: `😴 ${list.length} of your outlets stopped ordering`,
      body: `${[q && `${q} quiet`, l && `${l} lost`].filter(Boolean).join(', ')} · about ${m(risk)} a month. ${top}${list.length > 3 ? ` and ${list.length - 3} more` : ''}. Visit and ask why.`,
      data: { type: 'quiet_outlets', screen: 'outlets' },
    };
  }
  /** Monday summary for the Head of Sales. */
  function headSummary(list, wins, money) {
    const m = money || ((n) => num(n).toFixed(2));
    const quiet = (list || []).filter((h) => h.level !== 'active');
    if (!quiet.length && !(wins || []).length) return null;
    const risk = r2(quiet.reduce((s, h) => s + num(h.monthly), 0));
    const reps = {};
    quiet.forEach((h) => { const k = h.repName || 'No rep'; reps[k] = (reps[k] || 0) + 1; });
    const worst = Object.entries(reps).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, c]) => `${n} ${c}`).join(', ');
    return {
      title: `😴 ${quiet.length} outlet${quiet.length === 1 ? '' : 's'} stopped ordering`,
      body: `About ${m(risk)} a month at risk.${worst ? ` Most: ${worst}.` : ''}${(wins || []).length ? ` ${wins.length} won back last week.` : ''}`,
      data: { type: 'quiet_outlets', page: 'quietOutlets' },
    };
  }
  /** Totals by reason and by rep for the report. */
  function totals(records, wins) {
    const byReason = {}, byRep = {};
    for (const h of records || []) {
      if (h.level === 'active') continue;
      const k = h.reason || '—';
      const r = byReason[k] || (byReason[k] = { reason: k, label: REASONS[k] || 'Not asked yet', count: 0, monthly: 0 });
      r.count++; r.monthly = r2(r.monthly + num(h.monthly));
      const p = byRep[h.repId || '-'] || (byRep[h.repId || '-'] = { repId: h.repId || '-', repName: h.repName || 'No rep', quiet: 0, lost: 0, asked: 0, monthly: 0, won: 0 });
      p[h.level === 'lost' ? 'lost' : 'quiet']++; if (h.reason) p.asked++; p.monthly = r2(p.monthly + num(h.monthly));
    }
    for (const w of wins || []) {
      const p = byRep[w.repId || '-'] || (byRep[w.repId || '-'] = { repId: w.repId || '-', repName: w.repName || 'No rep', quiet: 0, lost: 0, asked: 0, monthly: 0, won: 0 });
      p.won++;
    }
    return {
      byReason: Object.values(byReason).sort((a, b) => b.count - a.count),
      byRep: Object.values(byRep).sort((a, b) => (b.quiet + b.lost) - (a.quiet + a.lost) || b.won - a.won),
    };
  }
  /** What is wrong with a reason a rep gives ('' when fine). */
  function reasonError(x) {
    if (!x || !str(x.outletId)) return 'Choose the outlet.';
    if (!REASONS[x.reason]) return 'Choose why they stopped ordering.';
    if (x.reason === 'other' && !str(x.note)) return 'Say why in the note.';
    if (str(x.note).length > 200) return 'The note can be at most 200 characters.';
    return '';
  }

  const api = {
    DEFAULTS, REASONS, settings, settingsError, analyse, record, wonBack, winDoc, quietText, repMessage, headSummary, totals, reasonError,
    weekday, dayNum, dayStr,
  };
  root.QuietOutlets = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
