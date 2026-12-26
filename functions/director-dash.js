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

  /**
   * The owner's weekly report on WhatsApp: one message, in English or Malay.
   * d: { invoices, collections, inventory } as plain records; today: 'YYYY-MM-DD';
   * o: { company, lang: 'en'|'ms', fmt, wait: { count, overDay }, cash, link }.
   * Returns { week, text, figures }.
   */
  const OR_TEXT = {
    en: { title: 'Weekly report', sales: 'Sales', vs: 'vs', collected: 'Collected', overdue: 'Overdue', from: (n) => `from ${n} customer${n === 1 ? '' : 's'}`,
      none: 'nothing overdue', days: (n) => `${n} d late`, reps: 'Top reps', noSales: 'no sales last week', low: 'Low stock', left: 'left',
      cash: 'Cash + bank', wait: (n, o) => `${n} waiting for your approval${o ? ` (${o} over a day)` : ''}`, noWait: 'Nothing waiting for approval',
      open: 'Open the dashboard', more: (n) => `+${n} more`, stop: 'Reply STOP ALL to stop these messages.' },
    ms: { title: 'Laporan mingguan', sales: 'Jualan', vs: 'berbanding', collected: 'Kutipan', overdue: 'Tertunggak', from: (n) => `daripada ${n} pelanggan`,
      none: 'tiada tunggakan', days: (n) => `lewat ${n} hari`, reps: 'Wakil jualan terbaik', noSales: 'tiada jualan minggu lalu', low: 'Stok rendah', left: 'tinggal',
      cash: 'Tunai + bank', wait: (n, o) => `${n} menunggu kelulusan anda${o ? ` (${o} lebih sehari)` : ''}`, noWait: 'Tiada yang menunggu kelulusan',
      open: 'Buka papan pemuka', more: (n) => `+${n} lagi`, stop: 'Balas STOP ALL untuk berhenti menerima mesej ini.' },
  };
  const MS_MONTHS = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ogo', 'Sep', 'Okt', 'Nov', 'Dis'];
  function ownerReport(d, today, o) {
    const opt = o || {};
    const L = opt.lang === 'ms' ? 'ms' : 'en', T = OR_TEXT[L];
    const f = opt.fmt || ((n) => num(n).toFixed(2));
    const w = weekly(d, today);
    const inWeek = (v) => inRange(day(v.date), w.week);
    // Overdue by customer, oldest due date first counts most
    const owed = {};
    for (const v of d.invoices || []) {
      if (!live(v)) continue;
      const bal = v.balance !== undefined ? num(v.balance) : v.status === 'paid' ? 0 : num(v.total);
      const due = day(v.dueDate || v.date);
      if (bal <= 0.005 || !due || due >= today) continue;
      const k = v.outletId || v.customer || '?';
      const c = owed[k] = owed[k] || { name: v.customer || v.outletName || '—', amount: 0, oldest: due };
      c.amount = r2(c.amount + bal); if (due < c.oldest) c.oldest = due;
    }
    const overdue = Object.values(owed).sort((a, b) => b.amount - a.amount).map((c) => ({ ...c, daysLate: Math.round((parse(today) - parse(c.oldest)) / 864e5) }));
    // Reps by last week's sales
    const reps = {};
    for (const v of d.invoices || []) {
      if (!live(v) || !inWeek(v)) continue;
      const name = v.repName || v.createdByName || '';
      if (!name) continue;
      reps[name] = r2((reps[name] || 0) + num(v.total));
    }
    const topReps = Object.entries(reps).map(([name, sales]) => ({ name, sales })).sort((a, b) => b.sales - a.sales).slice(0, 3);
    const low = (d.inventory || []).filter((v) => v && !v._deleted && num(v.minStock) > 0 && num(v.qty) <= num(v.minStock))
      .map((v) => ({ name: v.name || v.sku || '—', qty: num(v.qty) })).sort((a, b) => a.qty - b.qty || a.name.localeCompare(b.name));
    const M = L === 'ms' ? MS_MONTHS : null;
    const label = M ? weekLabel(w.week).replace(/[A-Z][a-z]{2}/g, (m) => M[['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'].indexOf(m)] || m) : weekLabel(w.week);
    const arrow = w.growth === null ? '' : ` ${w.growth >= 0 ? '▲' : '▼'}${Math.abs(w.growth).toFixed(0)}%`;
    const lines = [
      `📊 *${T.title}* · ${label}`,
      opt.company ? `*${String(opt.company).slice(0, 80)}*` : '',
      '',
      `💰 ${T.sales}: *${f(w.sales)}*${arrow}${w.salesBefore ? ` (${T.vs} ${f(w.salesBefore)})` : ''}`,
      `💵 ${T.collected}: *${f(w.collected)}*`,
      opt.cash != null ? `🏦 ${T.cash}: ${f(opt.cash)}` : '',
      overdue.length ? `⏰ ${T.overdue}: *${f(w.overdue)}* ${T.from(overdue.length)}` : `⏰ ${T.overdue}: ${T.none}`,
      ...overdue.slice(0, 3).map((c, i) => `   ${i + 1}. ${c.name} · ${f(c.amount)} · ${T.days(c.daysLate)}`),
      overdue.length > 3 ? `   ${T.more(overdue.length - 3)}` : '',
      '',
      topReps.length ? `🏆 ${T.reps}: ${topReps.map((r) => `${r.name} ${f(r.sales)}`).join(' · ')}` : `🏆 ${T.reps}: ${T.noSales}`,
      low.length ? `📦 ${T.low} (${low.length}): ${low.slice(0, 4).map((x) => `${x.name} (${x.qty} ${T.left})`).join(', ')}${low.length > 4 ? `, ${T.more(low.length - 4)}` : ''}` : '',
      opt.wait ? (opt.wait.count ? `⏳ ${T.wait(opt.wait.count, opt.wait.overDay)}` : `✅ ${T.noWait}`) : '',
      opt.link ? `\n👉 ${T.open}: ${opt.link}` : '',
      '',
      `_${T.stop}_`,
    ];
    const text = lines.filter((l, i, a) => l !== '' || (a[i - 1] !== '' && i > 0)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    return { week: w.week, text: text.slice(0, 4000), figures: { ...w, overdueCustomers: overdue.length, topReps, low: low.length } };
  }

  /**
   * Who gets the WhatsApp report: the numbers set on the Director Dashboard
   * (cfg.waTo), or else the mobile numbers of the owner and the Directors.
   * norm: the country's phone normaliser (digits with country code, or '').
   */
  function ownerReportTo(cfg, heads, norm) {
    const n = norm || ((p) => String(p || '').replace(/\D/g, ''));
    const set = Array.isArray(cfg && cfg.waTo) && cfg.waTo.length ? cfg.waTo : (heads || []).map((p) => p.phone || p.mobile || '');
    return [...new Set(set.map((p) => n(p)).filter(Boolean))].slice(0, 5);
  }

  const api = { CASH, BANK, UNSORTED, money, moneyFromMonths, waiting, ageText, expiring, weeks, weekly, weekLabel, digest, ownerReport, ownerReportTo, addDays };
  root.DirectorDash = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
