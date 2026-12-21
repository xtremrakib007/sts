// ═══════════════ GROUP — several companies, one view ═══════════════
// A group (a parent and its subsidiaries, each its own copy of the system
// in its own Firebase project) seen as one: profit & loss, balance sheet and
// head-office figures in the parent's currency.
//   • Each company answers with its own figures in its own currency
//     (functions groupApi /figures, with the link key it gave the parent).
//   • The parent converts them with its exchange rates (js/fx.js, stsb_fx_rates):
//     profit & loss at the period's average rate, the balance sheet at the
//     rate on the last day (profit to date included, so it still balances).
//   • Sales to other group companies and what they owe each other are
//     taken out (eliminations): sales against cost of sales, receivables
//     against payables; a difference between the two is shown to be checked.
// Shared by the functions (index.js) and the ERP portal (/vendor/group.js).
(function (root) {
  'use strict';
  const isNode = typeof module === 'object' && module.exports;
  const ACC = isNode ? require('./accounting') : root.Accounting;
  const FX = isNode ? require('./fx') : root.FX;
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const isMonth = (m) => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);

  const MAX_COMPANIES = 30;

  // ── The link code a company gives its parent ──
  // 'G1.' + base64url('<projectId>:<key>'); the key is 64 hex characters.
  const b64u = (s) => (typeof Buffer !== 'undefined' ? Buffer.from(s, 'utf8').toString('base64') : btoa(s)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = (s) => { const t = String(s).replace(/-/g, '+').replace(/_/g, '/'); return typeof Buffer !== 'undefined' ? Buffer.from(t, 'base64').toString('utf8') : atob(t); };
  const isProject = (p) => typeof p === 'string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(p);
  const isKey = (k) => typeof k === 'string' && /^[0-9a-f]{64}$/.test(k);
  function makeCode(projectId, key) {
    if (!isProject(projectId) || !isKey(key)) throw new Error('bad link');
    return 'G1.' + b64u(`${projectId}:${key}`);
  }
  /** { projectId, key } or null. */
  function parseCode(code) {
    const s = String(code || '').trim();
    if (!/^G1\.[A-Za-z0-9_-]{20,200}$/.test(s)) return null;
    let raw = '';
    try { raw = unb64u(s.slice(3)); } catch (e) { return null; }
    const [projectId, key, extra] = raw.split(':');
    return extra === undefined && isProject(projectId) && isKey(key) ? { projectId, key } : null;
  }

  /** The months of a period, 'YYYY-MM' to 'YYYY-MM' (at most 36), or throws. */
  function period(from, to) {
    if (!isMonth(from) || !isMonth(to)) throw new Error('Choose the months');
    if (from > to) throw new Error('The first month is after the last');
    const [fy, fm] = from.split('-').map(Number), [ty, tm] = to.split('-').map(Number);
    const n = (ty - fy) * 12 + (tm - fm) + 1;
    if (n > 36) throw new Error('At most 36 months at a time');
    return { from, to, months: n };
  }
  const lastDay = (m) => { const [y, mo] = m.split('-').map(Number); const d = new Date(Date.UTC(y, mo, 0)).getUTCDate(); return `${m}-${String(d).padStart(2, '0')}`; };

  /**
   * One company's figures from its journal month totals ({ 'YYYY-MM': { account: cents } }):
   * pl — the period, bs — everything up to the last month (debit − credit).
   */
  function figuresFromMonths(months, from, to) {
    const pl = {}, bs = {};
    for (const [m, net] of Object.entries(months || {})) {
      if (!isMonth(m) || m > to) continue;
      for (const [a, c] of Object.entries(net || {})) {
        bs[a] = (bs[a] || 0) + num(c);
        if (m >= from) pl[a] = (pl[a] || 0) + num(c);
      }
    }
    const toMoney = (o) => { const r = {}; for (const [a, c] of Object.entries(o)) if (c) r[a] = r2(c / 100); return r; };
    return { pl: toMoney(pl), bs: toMoney(bs) };
  }

  /** Average of the rates dated in the period, else the rate on its last day. */
  function averageRate(rates, currency, from, to) {
    const end = lastDay(to), start = `${from}-01`;
    const inP = (rates || []).filter((r) => r && r.currency === currency && r.date >= start && r.date <= end && num(r.rate) > 0);
    if (inP.length) return Math.round((inP.reduce((t, r) => t + num(r.rate), 0) / inP.length) * 1e6) / 1e6;
    const c = FX.rateOn(rates, currency, end);
    return c ? c.rate : null;
  }
  function closingRate(rates, currency, to) {
    const c = FX.rateOn(rates, currency, lastDay(to));
    return c ? c.rate : null;
  }

  const SIGN = { income: -1, cogs: 1, expense: 1, asset: 1, liability: -1, equity: -1 };
  const typeOf = (a) => ACC.typeOf(Number(a));

  /**
   * The group: companies [{ id, name, currency, pl, bs, ic: { sales, receivable, payable }, kpi, error }]
   * in their own currencies → rows in the parent's currency.
   */
  function consolidate(companies, o) {
    const home = o.currency, rates = o.rates || [];
    const P = period(o.from, o.to);
    const used = [], skipped = [];
    for (const c of companies || []) {
      if (c.error) { skipped.push({ id: c.id, name: c.name, why: c.error }); continue; }
      const same = !c.currency || c.currency === home;
      const avg = same ? 1 : averageRate(rates, c.currency, P.from, P.to);
      const close = same ? 1 : closingRate(rates, c.currency, P.to);
      if (!avg || !close) { skipped.push({ id: c.id, name: c.name, why: `No ${c.currency} rate (💱 Exchange rates)` }); continue; }
      used.push({ ...c, avg, close });
    }
    const conv = (map, rate, types) => {
      const out = {};
      for (const [a, v] of Object.entries(map || {})) {
        const t = typeOf(a);
        if (!types.includes(t)) continue;
        const x = r2(SIGN[t] * num(v) * rate);
        if (x) out[a] = x;
      }
      return out;
    };
    const plTypes = ['income', 'cogs', 'expense'], bsTypes = ['asset', 'liability', 'equity'];
    for (const c of used) {
      c.plc = conv(c.pl, c.avg, plTypes);
      c.bsc = conv(c.bs, c.close, bsTypes);
      // Profit to date (not yet closed to retained earnings), at the closing rate.
      const ptd = Object.entries(c.bs || {}).filter(([a]) => plTypes.includes(typeOf(a))).reduce((t, [, v]) => t - num(v), 0);
      c.profitToDate = r2(ptd * c.close);
      c.icc = { sales: r2(num(c.ic && c.ic.sales) * c.avg), receivable: r2(num(c.ic && c.ic.receivable) * c.close), payable: r2(num(c.ic && c.ic.payable) * c.close) };
    }
    const icSales = r2(used.reduce((t, c) => t + c.icc.sales, 0));
    const icRecv = r2(used.reduce((t, c) => t + c.icc.receivable, 0));
    const icPay = r2(used.reduce((t, c) => t + c.icc.payable, 0));
    // Eliminations (amounts as shown: income and liabilities positive)
    const elim = { 4000: -icSales, 5000: -icSales, 1100: -icRecv, 2000: -icPay };
    const icDifference = r2(icRecv - icPay);

    const rowsOf = (key, types) => {
      const accts = new Set();
      for (const c of used) for (const a of Object.keys(c[key])) accts.add(Number(a));
      for (const a of Object.keys(elim)) if (elim[a] && types.includes(typeOf(a))) accts.add(Number(a));
      return [...accts].filter((a) => types.includes(typeOf(a))).sort((x, y) => x - y).map((a) => {
        const values = {};
        for (const c of used) values[c.id] = num(c[key][a]);
        const e = num(elim[a]);
        const group = r2(Object.values(values).reduce((t, v) => t + v, 0) + e);
        return { account: a, name: ACC.nameOf(a), type: typeOf(a), values, elim: e, group };
      }).filter((r) => r.group || r.elim || Object.values(r.values).some(Boolean));
    };
    const pl = rowsOf('plc', plTypes), bs = rowsOf('bsc', bsTypes);
    const tot = (rows, type) => {
      const t = { values: {}, elim: 0, group: 0 };
      for (const c of used) t.values[c.id] = r2(rows.filter((r) => r.type === type).reduce((s, r) => s + num(r.values[c.id]), 0));
      t.elim = r2(rows.filter((r) => r.type === type).reduce((s, r) => s + r.elim, 0));
      t.group = r2(rows.filter((r) => r.type === type).reduce((s, r) => s + r.group, 0));
      return t;
    };
    const combine = (a, b, sign) => {
      const t = { values: {}, elim: r2(a.elim + sign * b.elim), group: r2(a.group + sign * b.group) };
      for (const c of used) t.values[c.id] = r2(num(a.values[c.id]) + sign * num(b.values[c.id]));
      return t;
    };
    const revenue = tot(pl, 'income'), costOfSales = tot(pl, 'cogs'), opex = tot(pl, 'expense');
    const grossProfit = combine(revenue, costOfSales, -1), netProfit = combine(grossProfit, opex, -1);
    const assets = tot(bs, 'asset'), liabilities = tot(bs, 'liability'), equityAcc = tot(bs, 'equity');
    const profitToDate = { values: {}, elim: 0, group: r2(used.reduce((t, c) => t + c.profitToDate, 0)) };
    for (const c of used) profitToDate.values[c.id] = c.profitToDate;
    const icLine = { values: {}, elim: -icDifference, group: -icDifference };
    for (const c of used) icLine.values[c.id] = 0;
    const equity = combine(combine(equityAcc, profitToDate, 1), icLine, 1);
    // Rounding from converting each account: kept visible, never hidden in another line.
    const rounding = r2(assets.group - liabilities.group - equity.group);

    const kpi = used.map((c) => {
      const k = c.kpi || {};
      return { id: c.id, name: c.name, currency: c.currency || home, avg: c.avg, close: c.close,
        sales: r2(num(k.sales) * c.avg), cash: r2(num(k.cash) * c.close), receivable: r2(num(k.receivable) * c.close),
        overdue: r2(num(k.overdue) * c.close), payable: r2(num(k.payable) * c.close), waiting: num(k.waiting),
        own: { sales: num(k.sales), cash: num(k.cash), receivable: num(k.receivable), overdue: num(k.overdue), payable: num(k.payable) } };
    });
    const sumK = (f) => r2(kpi.reduce((t, k) => t + k[f], 0));
    return {
      currency: home, from: P.from, to: P.to,
      companies: used.map((c) => ({ id: c.id, name: c.name, currency: c.currency || home, avg: c.avg, close: c.close })),
      skipped,
      pl: { rows: pl, revenue, costOfSales, grossProfit, opex, netProfit },
      bs: { rows: bs, assets, liabilities, equityAccounts: equityAcc, profitToDate, intercompany: icLine, equity, rounding },
      ic: { sales: icSales, receivable: icRecv, payable: icPay, difference: icDifference },
      kpi, kpiTotal: { sales: sumK('sales'), cash: sumK('cash'), receivable: sumK('receivable'), overdue: sumK('overdue'), payable: sumK('payable'), waiting: kpi.reduce((t, k) => t + k.waiting, 0) },
    };
  }

  /** The figures a company sends (checked on arrival: numbers only, nothing extra). */
  function cleanFigures(x) {
    const map = (o) => {
      const r = {};
      for (const [a, v] of Object.entries(o && typeof o === 'object' ? o : {})) if (/^\d{3,5}$/.test(a) && Number.isFinite(Number(v))) r[a] = r2(v);
      return r;
    };
    const n = (v) => (Number.isFinite(Number(v)) ? r2(v) : 0);
    const k = (x && x.kpi) || {}, ic = (x && x.ic) || {};
    return {
      name: String((x && x.name) || '').slice(0, 80),
      currency: FX.isCode(x && x.currency) ? x.currency : (typeof (x && x.currency) === 'string' && /^[A-Z]{3}$/.test(x.currency) ? x.currency : ''),
      pl: map(x && x.pl), bs: map(x && x.bs),
      ic: { sales: n(ic.sales), receivable: n(ic.receivable), payable: n(ic.payable) },
      kpi: { sales: n(k.sales), cash: n(k.cash), receivable: n(k.receivable), overdue: n(k.overdue), payable: n(k.payable), waiting: Math.max(0, Math.round(num(k.waiting))) },
      odd: Math.max(0, Math.round(num(x && x.odd))),
    };
  }

  /** CSV of the group report (for Excel). */
  function csv(R) {
    const q = (v) => { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const head = ['Section', 'Account', 'Name', ...R.companies.map((c) => c.name), 'Eliminations', `Group (${R.currency})`];
    const line = (sec, r) => [sec, r.account || '', r.name, ...R.companies.map((c) => num(r.values[c.id]).toFixed(2)), num(r.elim).toFixed(2), num(r.group).toFixed(2)];
    const out = [head];
    for (const r of R.pl.rows) out.push(line('Profit & loss', r));
    out.push(line('Profit & loss', { name: 'Net profit', ...R.pl.netProfit }));
    for (const r of R.bs.rows) out.push(line('Balance sheet', r));
    out.push(line('Balance sheet', { name: 'Profit to date', ...R.bs.profitToDate }));
    out.push(line('Balance sheet', { name: 'Intercompany difference', ...R.bs.intercompany }));
    return out.map((r) => r.map(q).join(',')).join('\n');
  }

  const api = { MAX_COMPANIES, makeCode, parseCode, isProject, isKey, period, lastDay, figuresFromMonths, averageRate, closingRate, consolidate, cleanFigures, csv };
  root.Group = api;
  if (isNode) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
