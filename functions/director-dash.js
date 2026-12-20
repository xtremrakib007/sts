// ═══════════════ DIRECTOR DASHBOARD ═══════════════
// The figures the MD / CEO looks at first (ERP → Director Dashboard) and the
// Monday summary pushed to Directors and the owner. Sales, profit, top reps
// and outlets come from the Business Overview (js/mgmt-dashboard.js); this
// adds money in cash and bank, what waits for approval and for how long,
// stock about to expire, and the weekly summary.
//
// Shared by the server (functions/index.js), the ERP portal
// (/vendor/director-dash.js) and tests/director-dash.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const pct = (now, before) => (before > 0 ? r2(((now - before) / before) * 100) : null);
  const live = (inv) => inv && !['void', 'cancelled'].includes(inv.status);
  const day = (v) => String(v || '').slice(0, 10);

  /** The money accounts of the books (functions/accounting.js). */
  const CASH = 1000, BANK = 1010, UNSORTED = 1090;

  /**
   * Cash, bank and payments not sorted yet, from account balances
   * ({ account: debit − credit }, as Accounting.balances gives them).
   */
  function money(balances) {
    const b = balances || {};
    const cash = r2(b[CASH]), bank = r2(b[BANK]), unsorted = r2(b[UNSORTED]);
    return { cash, bank, unsorted, total: r2(cash + bank + unsorted) };
  }

  /**
   * The same from the journal's month totals (stsb_journal_months, in cents)
   * plus the entries without a month: what the server reads for the Monday
   * summary. months: { 'YYYY-MM': { account: cents } }.
   */
  function moneyFromMonths(months, odd) {
    const b = {};
    for (const m of Object.values(months || {})) for (const [a, c] of Object.entries(m || {})) b[a] = (b[a] || 0) + num(c) / 100;
    for (const e of odd || []) for (const l of e.lines || []) b[l.account] = (b[l.account] || 0) + num(l.debit) - num(l.credit);
    return money(b);
  }

  /**
   * What waits for a decision: items as the Approvals Inbox builds them
   * ({ key, label, icon, page, amount, atMs }). How many, the money, how
   * many waited a day or more, the oldest, and per kind (most first).
   */
  function waiting(items, nowMs) {
    const list = (items || []).filter(Boolean);
    const hours = (it) => (it.atMs ? Math.max(0, (nowMs - it.atMs) / 3600e3) : 0);
    const by = {};
    for (const it of list) {
      const k = by[it.key] = by[it.key] || { key: it.key, label: it.label, icon: it.icon, page: it.page, count: 0, amount: 0, oldestHours: 0 };
      k.count++; k.amount = r2(k.amount + num(it.amount)); k.oldestHours = Math.max(k.oldestHours, Math.floor(hours(it)));
    }
    return {
      count: list.length,
      amount: r2(list.reduce((s, it) => s + num(it.amount), 0)),
      overDay: list.filter((it) => hours(it) >= 24).length,
      oldestHours: Math.floor(list.reduce((m, it) => Math.max(m, hours(it)), 0)),
      kinds: Object.values(by).sort((a, b) => b.count - a.count || b.amount - a.amount),
    };
  }

  /** "45 min", "5 h", "3 days" from hours. */
  function ageText(h) {
    const x = num(h);
    if (x < 1) return 'under 1 h';
    if (x < 48) return `${Math.floor(x)} h`;
    return `${Math.floor(x / 24)} days`;
  }

  /**
   * Stock batches that are expired or expire within `days` (default 30),
   * with stock left, soonest first. batches: stsb_batches records
   * { name, batchNo, expiryDate, qty }.
   */
  function expiring(batches, today, days) {
    const until = addDays(today, days == null ? 30 : days);
    return (batches || [])
      .filter((b) => b && num(b.qty) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(day(b.expiryDate)) && day(b.expiryDate) <= until)
      .map((b) => {
        const left = Math.round((parse(day(b.expiryDate)) - parse(today)) / 864e5);
        return { name: b.name || b.invId || '—', batchNo: b.batchNo || '', expiryDate: day(b.expiryDate), qty: num(b.qty), daysLeft: left, expired: left < 0 };
      })
      .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.name.localeCompare(b.name));
  }

  /** Last week (Monday to Sunday before `today`) and the week before it. */
  function weeks(today) {
    const back = (parse(today).getDay() + 6) % 7; // days since Monday
    const thisMon = addDays(today, -back);
    const last = { from: addDays(thisMon, -7), to: addDays(thisMon, -1) };
    return { last, before: { from: addDays(last.from, -7), to: addDays(last.from, -1) } };
  }

  const inRange = (d, p) => !!d && d >= p.from && d <= p.to;

  /**
   * The Monday summary's figures. d: { invoices, collections } as plain
   * records (v of each), today: 'YYYY-MM-DD'.
   */
  function weekly(d, today) {
    const W = weeks(today);
    const sales = (p) => r2((d.invoices || []).filter((v) => live(v) && inRange(day(v.date), p)).reduce((s, v) => s + num(v.total), 0));
    const collected = (p) => r2((d.collections || []).filter((v) => v.status === 'accepted' && !v._deleted && inRange(day(v.date), p)).reduce((s, v) => s + num(v.amount), 0));
    let receivable = 0, overdue = 0;
    for (const v of d.invoices || []) {
      if (!live(v)) continue;
      const bal = v.balance !== undefined ? num(v.balance) : v.status === 'paid' ? 0 : num(v.total);
      receivable += bal;
      if (bal > 0 && day(v.dueDate || v.date) < today) overdue += bal;
    }
    const s = sales(W.last), sb = sales(W.before);
    return { week: W.last, sales: s, salesBefore: sb, growth: pct(s, sb), collected: collected(W.last), receivable: r2(receivable), overdue: r2(overdue) };
  }

  /** "14–20 Dec" for a week. */
  function weekLabel(p) {
    const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const a = parse(p.from), b = parse(p.to);
    return a.getMonth() === b.getMonth() ? `${a.getDate()}–${b.getDate()} ${M[b.getMonth()]}` : `${a.getDate()} ${M[a.getMonth()]}–${b.getDate()} ${M[b.getMonth()]}`;
  }

  /**
   * The Monday push. w: weekly(), m: money(), wait: { count, overDay } or
   * the Approval Delays line ({ text }),
   * low: how many items are at or below their reorder level.
   */
  function digest(w, m, wait, low, fmt) {
    const f = fmt || ((n) => num(n).toFixed(2));
    const g = w.growth === null ? '' : ` (${w.growth >= 0 ? '▲' : '▼'}${Math.abs(w.growth).toFixed(0)}%)`;
    const parts = [
      `Sales ${f(w.sales)}${g}`,
      `collected ${f(w.collected)}`,
      `overdue ${f(w.overdue)}`,
      `cash + bank ${f(r2(m.cash + m.bank))}`,
      // wait.text: the Approval Delays line (functions/approval-delays.js digestLine).
      wait && wait.text ? wait.text : wait && wait.count ? `${wait.count} waiting for approval${wait.overDay ? ` (${wait.overDay} over a day)` : ''}` : 'nothing waiting for approval',
      low ? `${low} item${low === 1 ? '' : 's'} low on stock` : '',
    ].filter(Boolean);
    return {
      title: `📊 Weekly summary · ${weekLabel(w.week)}`,
      body: parts.join(' · ').slice(0, 230),
      data: { screen: 'directorDash', type: 'weekly_summary', notifId: `weekly_${w.week.from}` },
    };
  }

  const api = { CASH, BANK, UNSORTED, money, moneyFromMonths, waiting, ageText, expiring, weeks, weekly, weekLabel, digest, addDays };
  root.DirectorDash = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
