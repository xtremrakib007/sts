// ═══════════════ BUDGET VS ACTUAL ═══════════════
// Finance sets a monthly budget per cost account (expense and cost-of-sales
// accounts of the chart, functions/accounting.js); the actual is what the
// books say was spent on that account in the month (the journal's month
// totals: debit − credit), so payroll, depreciation, write-offs and every
// expense count, as in the Profit & Loss. A closed month (Month-end Close)
// never changes, so its comparison never shifts either.
//
// Budgets: stsb_budgets/{YYYY} { year, lines: { account: [12 amounts, Jan..Dec] },
//   alertAt (percent, default 90), whatsapp (bool), updatedBy, updatedByName, updatedAt }.
// Alerts (functions/index.js budgetAlerts): once per account and month when
// spending passes alertAt %, and again when it passes 100 %, to Finance, the
// Head of Accounts, the Directors and the owner.
//
// Shared by functions/index.js, the ERP portal (/vendor/budget.js) and
// tests/budget.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');

  const DEFAULT_ALERT_AT = 90;
  const NEAR_AT = 80; // amber on the page from here; red from 100
  const MAX_AMOUNT = 1e9;
  const ALERT_ROLES = ['finance', 'head_of_accounts', 'director'];

  const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(str(m));
  const yearOf = (m) => (isMonth(m) ? m.slice(0, 4) : '');
  const monthIndex = (m) => (isMonth(m) ? Number(m.slice(5, 7)) - 1 : -1);
  const monthsOfYear = (year) => Array.from({ length: 12 }, (_, i) => `${year}-${pad(i + 1)}`);

  /** Can this account have a budget? Expense (6xxx) and cost-of-sales (5xxx) accounts. */
  function budgetable(account, chart) {
    const a = Number(account);
    if (!Number.isInteger(a)) return false;
    const t = chart && chart[a] ? chart[a][1] : '';
    return t ? t === 'expense' || t === 'cogs' : a >= 5000 && a <= 6999;
  }

  /** The 12 amounts of an account in a year's budget doc (zeros when none). */
  function amountsFor(doc, account) {
    const l = doc && doc.lines && doc.lines[account];
    return Array.from({ length: 12 }, (_, i) => r2(Array.isArray(l) ? l[i] : 0));
  }
  /** Budget of an account for a month ('YYYY-MM'). */
  const budgetFor = (doc, account, month) => (isMonth(month) ? amountsFor(doc, account)[monthIndex(month)] : 0);

  /** What was spent on an account from a month's net (account → cents, debit − credit). */
  const actualFrom = (net, account) => r2(num(net && net[account]) / 100);

  /** 'ok' | 'near' | 'over' for the share of the budget used; 'none' when there's no budget. */
  function level(spent, budget) {
    if (!(budget > 0)) return spent > 0 ? 'none' : 'ok';
    const pct = (spent / budget) * 100;
    return pct >= 100 ? 'over' : pct >= NEAR_AT ? 'near' : 'ok';
  }
  const pctOf = (spent, budget) => (budget > 0 ? Math.round((spent / budget) * 1000) / 10 : null);

  /**
   * Budget against actual for one month.
   * @param {object} doc the year's budget doc
   * @param {string} month 'YYYY-MM'
   * @param {object} net the month's net per account in cents
   * @param {(a:number)=>string} nameOf account name
   * @param {object} [opt] { chart, today: 'YYYY-MM-DD' } — today gives the pace (how far through the month)
   * @returns {{rows: object[], total: {budget:number, actual:number, left:number, pct:number|null, level:string}, unbudgeted: number, elapsed: number|null}}
   */
  function compare(doc, month, net, nameOf, opt) {
    const o = opt || {};
    const accounts = new Set();
    for (const a of Object.keys((doc && doc.lines) || {})) if (budgetFor(doc, a, month) > 0) accounts.add(Number(a));
    for (const [a, c] of Object.entries(net || {})) if (num(c) > 0 && budgetable(a, o.chart)) accounts.add(Number(a));
    // How far through the month we are (1 when it has ended, null when it hasn't started).
    let elapsed = null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(str(o.today)) && isMonth(month)) {
      const t = o.today.slice(0, 7);
      const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
      elapsed = t > month ? 1 : t < month ? null : Math.round((Number(o.today.slice(8, 10)) / days) * 1000) / 1000;
    }
    const rows = [...accounts].sort((x, y) => x - y).map((a) => {
      const budget = budgetFor(doc, a, month), actual = actualFrom(net, a);
      const row = { account: a, name: nameOf ? nameOf(a) : String(a), budget, actual, left: r2(budget - actual), pct: pctOf(actual, budget), level: level(actual, budget) };
      // Ahead of pace: more of the budget used than of the month gone (by over 10 points).
      row.ahead = elapsed !== null && elapsed < 1 && budget > 0 && row.pct !== null && row.pct - elapsed * 100 > 10;
      return row;
    }).sort((x, y) => (y.pct ?? (y.actual > 0 ? 1e9 : -1)) - (x.pct ?? (x.actual > 0 ? 1e9 : -1)) || y.actual - x.actual);
    const b = r2(rows.reduce((s, r) => s + r.budget, 0));
    const a = r2(rows.reduce((s, r) => s + (r.budget > 0 ? r.actual : 0), 0));
    const unbudgeted = r2(rows.reduce((s, r) => s + (r.budget > 0 ? 0 : r.actual), 0));
    return { rows, total: { budget: b, actual: a, left: r2(b - a), pct: pctOf(a, b), level: level(a, b) }, unbudgeted, elapsed };
  }

  /**
   * A year: per account, budget and actual for each month up to `upTo`
   * ('YYYY-MM', the last month to count), and the year-to-date totals.
   * monthsNet: { 'YYYY-MM': { account: cents } }.
   */
  function yearView(doc, year, monthsNet, nameOf, upTo, opt) {
    const months = monthsOfYear(year).filter((m) => !upTo || m <= upTo);
    const o = opt || {};
    const accounts = new Set(Object.keys((doc && doc.lines) || {}).filter((a) => amountsFor(doc, a).some((x) => x > 0)).map(Number));
    for (const m of months) for (const [a, c] of Object.entries((monthsNet && monthsNet[m]) || {})) if (num(c) > 0 && budgetable(a, o.chart)) accounts.add(Number(a));
    const rows = [...accounts].sort((x, y) => x - y).map((a) => {
      const cells = months.map((m) => ({ month: m, budget: budgetFor(doc, a, m), actual: actualFrom(monthsNet && monthsNet[m], a) }));
      const budget = r2(cells.reduce((s, c) => s + c.budget, 0)), actual = r2(cells.reduce((s, c) => s + c.actual, 0));
      return { account: a, name: nameOf ? nameOf(a) : String(a), cells, budget, actual, left: r2(budget - actual), pct: pctOf(actual, budget), level: level(actual, budget) };
    });
    const budget = r2(rows.reduce((s, r) => s + r.budget, 0)), actual = r2(rows.reduce((s, r) => s + (r.budget > 0 ? r.actual : 0), 0));
    return { months, rows, total: { budget, actual, left: r2(budget - actual), pct: pctOf(actual, budget), level: level(actual, budget) } };
  }

  /**
   * The budget lines to save, from what was typed: { account: [12] }.
   * Amounts are rounded to cents; negative, unreadable or huge ones are refused.
   * @returns {{lines: object, error: string}}
   */
  function clean(input, chart) {
    const lines = {};
    for (const [a, list] of Object.entries(input || {})) {
      if (!budgetable(a, chart)) return { lines: {}, error: `Account ${a} can't have a budget (only expense and cost accounts).` };
      const v = Array.from({ length: 12 }, (_, i) => (Array.isArray(list) ? list[i] : 0));
      if (v.some((x) => x !== '' && x != null && (!Number.isFinite(Number(x)) || Number(x) < 0 || Number(x) > MAX_AMOUNT))) {
        return { lines: {}, error: `Account ${a}: amounts must be 0 or more.` };
      }
      const n = v.map((x) => r2(x));
      if (n.some((x) => x > 0)) lines[a] = n;
    }
    return { lines, error: '' };
  }
  /** The same amount every month. */
  const sameEveryMonth = (amount) => Array.from({ length: 12 }, () => r2(amount));

  const alertAtOf = (doc) => {
    const v = num(doc && doc.alertAt);
    return v >= 50 && v <= 100 ? v : DEFAULT_ALERT_AT;
  };

  /**
   * The alerts due for a month's comparison: one per account when it passes
   * alertAt %, and one when it passes 100 %. `sent`: keys already sent.
   * @returns {{key: string, row: object, kind: 'near'|'over'}[]}
   */
  function alertsDue(cmp, month, alertAt, sent) {
    const done = new Set(sent || []);
    const out = [];
    for (const r of (cmp && cmp.rows) || []) {
      if (!(r.budget > 0) || r.pct === null) continue;
      const kind = r.pct >= 100 ? 'over' : r.pct >= alertAt ? 'near' : '';
      if (!kind) continue;
      const key = `${month}_${r.account}_${kind}`;
      if (!done.has(key)) out.push({ key, row: r, kind });
    }
    return out;
  }
  /** Push / WhatsApp text for one alert. money: n → 'RM 1,234.00'. */
  function alertMessage(a, month, money) {
    const r = a.row, m = money || ((n) => r2(n).toFixed(2));
    const title = a.kind === 'over' ? `🔴 Over budget: ${r.name}` : `🟠 ${Math.floor(r.pct)}% of budget used: ${r.name}`;
    const body = a.kind === 'over'
      ? `${month}: spent ${m(r.actual)} of a ${m(r.budget)} budget (${m(-r.left)} over).`
      : `${month}: spent ${m(r.actual)} of ${m(r.budget)} — ${m(r.left)} left.`;
    return { title, body, data: { type: 'budget_alert', page: 'budgets', month, account: String(r.account) } };
  }
  /** Who gets the alerts: Finance, the Head of Accounts, the Directors and the owner (active staff). */
  function recipients(staff) {
    return (staff || []).filter((p) => p && p.uid && p.status !== 'inactive' && p.active !== false
      && (ALERT_ROLES.includes(str(p.role)) || p.isOwner === true || str(p.role) === 'super_admin')).map((p) => p.uid);
  }

  const api = { DEFAULT_ALERT_AT, NEAR_AT, ALERT_ROLES, MAX_AMOUNT, isMonth, yearOf, monthIndex, monthsOfYear, budgetable, amountsFor, budgetFor,
    actualFrom, level, pctOf, compare, yearView, clean, sameEveryMonth, alertAtOf, alertsDue, alertMessage, recipients };
  root.Budget = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
