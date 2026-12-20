// ═══════════════ APPROVAL DELAYS ═══════════════
// Where approvals get stuck (ERP → Approval Delays, the Director Dashboard
// card and the Monday summary). From the decisions in the Approval History
// (functions/approval-history.js), each step of the chain of command
// (functions/approval-matrix.js) is timed: how long a role or a person took
// to pass it up or decide, how often nobody acted and it passed up on its
// own, and how often a stand-in (functions/acting.js) decided. Plus what
// waits now, the oldest at each step, and this month against last month
// per chain.
//
// Shared by the ERP portal (/vendor/approval-delays.js), the server
// (functions/index.js, the Monday summary) and tests/approval-delays.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r1 = (n) => Math.round(num(n) * 10) / 10;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  /** The chain each decision kind of the Approval History goes up. */
  const CHAIN_OF = {
    supplier_bill: 'finance', supplier_payment: 'finance', expense: 'finance', journal: 'finance', credit_limit: 'finance', purchase_order: 'finance', write_off: 'finance',
    discount: 'sales', stock: 'warehouse', leave: 'hr', claim: 'hr', overtime: 'hr', advance: 'hr',
  };
  const CHAINS = ['finance', 'sales', 'warehouse', 'hr'];
  const CHAIN_LABELS = { finance: 'Finance', sales: 'Sales', warehouse: 'Warehouse', hr: 'HR' };
  const ROLE_LABELS = {
    finance: 'Finance', head_of_accounts: 'Head of Accounts', director: 'Director', super_admin: 'Owner',
    sub_admin: 'Regional Manager', head_of_sales: 'Head of Sales', warehouse_manager: 'Warehouse Manager',
    manager: 'Line manager', hr_manager: 'HR Manager', admin: 'ERP admin', '': 'No step (older record)',
  };
  const roleLabel = (r) => ROLE_LABELS[str(r)] || str(r).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

  /** Milliseconds from an ISO text, a number or a Firestore Timestamp; 0 when unknown. */
  function ms(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return Date.parse(v) || 0;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    return 0;
  }
  const hoursBetween = (a, b) => (a && b && b >= a ? (b - a) / 3600e3 : null);
  /** "Ali for Siti": a stand-in decided. The person is the one before " for ". */
  const isActing = (name) => / for /.test(str(name));
  const personOf = (name) => str(name).split(' for ')[0];

  /**
   * Each step a decided request went through, oldest first: who held it
   * (role, by, name), from when to when, how long, and how it left the step:
   * 'passed' (passed up), 'auto' (passed up on its own: nobody in the role or
   * waited too long) or 'decided' (the last step: approved or turned down).
   * row: an Approval History row ({ kind, askedMs, decidedMs, decidedBy,
   * decidedByName, outcome, steps, finalRole }).
   */
  function stages(row) {
    const r = row || {};
    const chain = CHAIN_OF[r.kind];
    if (!chain) return [];
    const out = [];
    let from = num(r.askedMs);
    for (const s of Array.isArray(r.steps) ? r.steps : []) {
      if (!s) continue;
      const at = ms(s.at);
      const auto = s.auto ? (s.auto === 'nobody' ? 'nobody' : 'waited') : '';
      out.push({ kind: r.kind, chain, role: str(s.role), by: auto ? '' : str(s.by), name: auto ? '' : personOf(s.name), acting: !auto && isActing(s.name),
        how: auto ? 'auto' : 'passed', auto, fromMs: from, toMs: at, hours: hoursBetween(from, at) });
      if (at) from = at;
    }
    const end = num(r.decidedMs);
    out.push({ kind: r.kind, chain, role: str(r.finalRole), by: str(r.decidedBy), name: personOf(r.decidedByName), acting: isActing(r.decidedByName),
      how: 'decided', outcome: r.outcome, auto: '', fromMs: from, toMs: end, hours: hoursBetween(from, end) });
    return out;
  }

  const median = (xs) => { const s = xs.slice().sort((a, b) => a - b); if (!s.length) return null; const m = Math.floor(s.length / 2); return r1(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2); };
  const avg = (xs) => (xs.length ? r1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const longest = (xs) => (xs.length ? r1(Math.max(...xs)) : null);

  /** Counts and times of a group of steps. */
  function tally(list) {
    const hrs = list.map((s) => s.hours).filter((h) => h !== null);
    return {
      count: list.length,
      decided: list.filter((s) => s.how === 'decided').length,
      passed: list.filter((s) => s.how === 'passed').length,
      auto: list.filter((s) => s.how === 'auto').length,
      nobody: list.filter((s) => s.auto === 'nobody').length,
      waited: list.filter((s) => s.auto === 'waited').length,
      acting: list.filter((s) => s.acting).length,
      avgHours: avg(hrs), medianHours: median(hrs), longestHours: longest(hrs),
      overDay: hrs.filter((h) => h >= 24).length,
    };
  }

  const inside = (t, p) => !!t && (!p || ((!p.fromMs || t >= p.fromMs) && (!p.toMs || t <= p.toMs)));

  /**
   * The report for the steps that ended in a period ({ fromMs, toMs }) and,
   * per chain, the whole wait (asked → decided) against the period before
   * ({ prevFromMs, prevToMs }). rows: Approval History rows.
   */
  function analyse(rows, period) {
    const p = period || {};
    const chainRows = (rows || []).filter((r) => r && CHAIN_OF[r.kind]);
    const all = [];
    for (const r of chainRows) for (const s of stages(r)) if (inside(s.toMs, p)) all.push(s);

    const group = (keyOf, make) => {
      const by = new Map();
      for (const s of all) { const k = keyOf(s); if (k === null) continue; if (!by.has(k)) by.set(k, { ...make(s), list: [] }); by.get(k).list.push(s); }
      return [...by.values()].map(({ list, ...g }) => ({ ...g, ...tally(list) }));
    };
    const slowFirst = (a, b) => num(b.avgHours) - num(a.avgHours) || b.count - a.count;
    const byRole = group((s) => `${s.chain}|${s.role}`, (s) => ({ chain: s.chain, chainLabel: CHAIN_LABELS[s.chain], role: s.role, label: roleLabel(s.role) })).sort(slowFirst);
    const byPerson = group((s) => (s.how === 'auto' || !s.by ? null : s.by), (s) => ({ uid: s.by, name: s.name || 'Unknown', roles: [] }))
      .map((g) => ({ ...g, roles: [...new Set(all.filter((s) => s.by === g.uid && s.how !== 'auto').map((s) => roleLabel(s.role)))] }))
      .sort(slowFirst);

    const whole = (r, a, b) => inside(r.decidedMs, a !== undefined ? { fromMs: a, toMs: b } : p);
    const waitsOf = (list) => list.map((r) => r.waitHours).filter((h) => h !== null && h !== undefined);
    const byChain = CHAINS.map((c) => {
      const now = chainRows.filter((r) => CHAIN_OF[r.kind] === c && whole(r));
      const before = p.prevFromMs ? chainRows.filter((r) => CHAIN_OF[r.kind] === c && whole(r, p.prevFromMs, p.prevToMs)) : [];
      const n = avg(waitsOf(now)), b = avg(waitsOf(before));
      return { chain: c, label: CHAIN_LABELS[c], count: now.length, avgHours: n, longestHours: longest(waitsOf(now)),
        prevCount: before.length, prevAvgHours: b, change: n !== null && b ? Math.round(((n - b) / b) * 100) : null };
    });

    const requests = chainRows.filter((r) => whole(r));
    const t = tally(all);
    return {
      steps: t.count, requests: requests.length, avgHours: avg(waitsOf(requests)), medianHours: median(waitsOf(requests)),
      longestHours: longest(waitsOf(requests)), auto: t.auto, nobody: t.nobody, waited: t.waited, acting: t.acting,
      slowest: byRole.find((g) => g.avgHours !== null && g.count - g.auto > 0) || null,
      byRole, byPerson, byChain,
    };
  }

  /**
   * What waits now, per step: how many, the oldest and how long it has
   * waited at that step (since the last pass up, else since asked). items:
   * Approvals Inbox rows ({ key, label, icon, page, title, amount, atMs,
   * atRole, steps }). Oldest first.
   */
  function waitingNow(items, nowMs) {
    const by = new Map();
    for (const it of items || []) {
      if (!it) continue;
      const steps = Array.isArray(it.steps) ? it.steps : [];
      const last = steps.length ? ms(steps[steps.length - 1] && steps[steps.length - 1].at) : 0;
      const since = last || num(it.atMs);
      const h = since ? Math.max(0, (nowMs - since) / 3600e3) : 0;
      const role = str(it.atRole);
      if (!by.has(role)) by.set(role, { role, label: role ? roleLabel(role) : 'Waiting (no step)', count: 0, amount: 0, oldestHours: 0, oldest: null, overDay: 0 });
      const g = by.get(role);
      g.count++; g.amount = Math.round((g.amount + num(it.amount)) * 100) / 100;
      if (h >= 24) g.overDay++;
      if (!g.oldest || h > g.oldestHours) { g.oldestHours = r1(h); g.oldest = { key: it.key, id: it.id, label: it.label, icon: it.icon, page: it.page, title: it.title, amount: num(it.amount), passedUp: steps.length }; }
    }
    return [...by.values()].sort((a, b) => b.oldestHours - a.oldestHours || b.count - a.count);
  }

  /** "45 min", "5.5 h", "3.2 days"; '—' when unknown. */
  function hoursText(h) {
    if (h === null || h === undefined) return '—';
    if (h < 1) return `${Math.max(1, Math.round(h * 60))} min`;
    if (h < 48) return `${Math.round(h * 10) / 10} h`;
    return `${Math.round((h / 24) * 10) / 10} days`;
  }

  /**
   * The approvals line of the Monday summary, from the server's alert
   * records (stsb_approval_alerts): waiting ({ atRole, sentAt }) and those
   * decided last week ({ firstAt|sentAt, decidedAt }).
   * "12 waiting, oldest 3 days at Head of Accounts · average 7 h".
   */
  function digestLine(waitingRecs, decidedRecs, nowMs) {
    const w = (waitingRecs || []).filter(Boolean);
    let oldest = null;
    for (const r of w) { const h = hoursBetween(ms(r.sentAt), nowMs); if (h !== null && (!oldest || h > oldest.h)) oldest = { h, role: str(r.atRole) }; }
    const waits = (decidedRecs || []).map((r) => hoursBetween(ms(r.firstAt || r.sentAt), ms(r.decidedAt))).filter((h) => h !== null);
    const a = avg(waits);
    const parts = [];
    if (w.length) parts.push(`${w.length} waiting for approval${oldest && oldest.h >= 1 ? `, oldest ${hoursText(oldest.h)}${oldest.role ? ` at ${roleLabel(oldest.role)}` : ''}` : ''}`);
    else parts.push('nothing waiting for approval');
    if (a !== null) parts.push(`approvals took ${hoursText(a)} on average`);
    return { text: parts.join(' · '), count: w.length, oldestHours: oldest ? r1(oldest.h) : 0, oldestRole: oldest ? oldest.role : '', avgHours: a,
      overDay: w.filter((r) => num(hoursBetween(ms(r.sentAt), nowMs)) >= 24).length };
  }

  /** This month ({ fromMs, toMs }) and last month ({ prevFromMs, prevToMs }) of a local date 'YYYY-MM-DD'. */
  function months(today) {
    const [y, m] = String(today).split('-').map(Number);
    const start = (yy, mm) => new Date(yy, mm - 1, 1).getTime();
    const thisStart = start(y, m), prevStart = start(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1), nextStart = start(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1);
    return { fromMs: thisStart, toMs: nextStart - 1, prevFromMs: prevStart, prevToMs: thisStart - 1, label: `${y}-${pad(m)}` };
  }

  const SHEET_HEADER = ['Chain', 'Step', 'Steps', 'Decided', 'Passed up', 'Passed up on its own', 'By a stand-in', 'Average (hours)', 'Median (hours)', 'Slowest (hours)', 'Over a day'];
  const PEOPLE_HEADER = ['Person', 'Roles', 'Steps', 'Decided', 'Passed up', 'As a stand-in', 'Average (hours)', 'Median (hours)', 'Slowest (hours)', 'Over a day'];
  const blank = (v) => (v === null || v === undefined ? '' : v);
  /** Spreadsheet sheets for the export: per step and per person (header first). */
  function sheets(report) {
    const R = report || { byRole: [], byPerson: [] };
    return {
      steps: [SHEET_HEADER, ...R.byRole.map((g) => [g.chainLabel, g.label, g.count, g.decided, g.passed, g.auto, g.acting, blank(g.avgHours), blank(g.medianHours), blank(g.longestHours), g.overDay])],
      people: [PEOPLE_HEADER, ...R.byPerson.map((g) => [g.name, g.roles.join(', '), g.count, g.decided, g.passed, g.acting, blank(g.avgHours), blank(g.medianHours), blank(g.longestHours), g.overDay])],
    };
  }

  const api = { CHAIN_OF, CHAINS, CHAIN_LABELS, ROLE_LABELS, roleLabel, ms, isActing, personOf, stages, tally, analyse, waitingNow, hoursText, digestLine, months, sheets, SHEET_HEADER, PEOPLE_HEADER };
  root.ApprovalDelays = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
