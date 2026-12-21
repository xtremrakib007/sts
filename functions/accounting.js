'use strict';
// ═══════════════ ACCOUNTING — double entry from the business records ═══════════════
// Each business record (invoice, payment, credit note, stock movement,
// supplier bill / payment / return, expense, payslip, staff advance)
// becomes journal lines. The server keeps the journal in step with the
// record: it posts only the difference between what the record should have
// posted and what is already posted (journalDelta), as a new entry. The
// journal is never edited, a change or a cancellation is a correcting
// entry, and posting twice is impossible.
// Shared by functions/index.js (ledgerFrom* triggers), the ERP portal
// (/vendor/accounting.js: chart, reports) and tests/accounting.test.js.
(function (root) {
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

  // Chart of accounts: code → [name, type]. Types: asset, liability, equity, income, cogs, expense.
  const CHART = {
    1000: ['Cash on hand', 'asset'], 1010: ['Bank', 'asset'], 1090: ['Payments received before accounting (to sort)', 'asset'],
    1100: ['Accounts receivable (customers)', 'asset'], 1150: ['Outlet (POS) customer accounts', 'asset'],
    1200: ['Inventory (stock)', 'asset'], 1300: ['Advances to suppliers', 'asset'], 1400: ['Staff advances', 'asset'],
    1500: ['Fixed assets (vehicles, freezers, equipment)', 'asset'], 1590: ['Accumulated depreciation', 'asset'],
    2000: ['Accounts payable (suppliers)', 'liability'], 2050: ['Goods received, not yet billed', 'liability'],
    2300: ['Due to / from HQ (transfers)', 'liability'], 2400: ['Salaries payable', 'liability'],
    2410: ['EPF / SOCSO / EIS payable', 'liability'], 2420: ['Income tax (PCB) & zakat payable', 'liability'], 2500: ['SST payable', 'liability'],
    2600: ['Gift cards, store credit & layby deposits owed (POS)', 'liability'],
    3000: ["Owner's capital", 'equity'], 3100: ['Retained earnings', 'equity'], 3900: ['Opening balances', 'equity'],
    4000: ['Sales', 'income'], 4100: ['Sales returns', 'income'], 4900: ['Other income', 'income'],
    5000: ['Cost of goods sold', 'cogs'], 5100: ['Stock write-offs & adjustments', 'cogs'],
    6000: ['Salaries & wages', 'expense'], 6010: ['Employer EPF / SOCSO / EIS', 'expense'], 6100: ['Rent', 'expense'],
    6200: ['Utilities (electricity, water, internet)', 'expense'], 6300: ['Transport & fuel', 'expense'], 6400: ['Marketing', 'expense'],
    6500: ['Bank charges', 'expense'], 6600: ['Repairs & maintenance', 'expense'], 6700: ['Office & supplies', 'expense'],
    6800: ['Licences, fees & insurance', 'expense'], 6900: ['Other expenses', 'expense'], 6950: ['Cash over / short', 'expense'],
    6960: ['Bad debts written off', 'expense'], 6970: ['Depreciation', 'expense'], 6975: ['Loss on disposal of assets', 'expense'],
    6980: ['Foreign exchange gains & losses', 'expense'],
  };
  const typeOf = (code) => (CHART[code] ? CHART[code][1] : String(code)[0] === '6' ? 'expense' : String(code)[0] === '4' ? 'income' : 'asset');
  const nameOf = (code, custom) => (custom && custom[code] && custom[code].name) || (CHART[code] ? CHART[code][0] : String(code));

  /** Money account for a payment method: cash in hand or the bank. */
  const moneyAccount = (method) => (/^(cash|tunai)$/i.test(String(method || '').trim()) ? 1000 : 1010);

  // An entry waiting for approval, or turned down (functions/approval-matrix.js), posts nothing.
  const waiting = (d) => !!(d && d.approval && ['pending', 'rejected'].includes(d.approval.status));

  const L = (account, debit, credit) => ({ account: Number(account), debit: r2(debit), credit: r2(credit) });
  const pair = (dr, cr, amount) => { const a = r2(amount); return a > 0 ? [L(dr, a, 0), L(cr, 0, a)] : a < 0 ? [L(cr, -a, 0), L(dr, 0, -a)] : []; };

  /**
   * What a record should have posted: { date, ref, memo, lines } (lines [] when nothing).
   * @param {string} kind
   * @param {object} d the record (null when deleted)
   */
  function postingsFor(kind, d) {
    const none = (date) => ({ date: date || '', ref: '', memo: '', lines: [] });
    if (!d || d._deleted) return none();
    switch (kind) {
      case 'invoice': { // Sale on credit: customers owe us
        if (['void', 'cancelled'].includes(d.status)) return none(d.date);
        // Marked paid by hand before payments were recorded: that money is
        // parked in 1090 until moved to cash or bank with a journal entry.
        const legacy = d.legacyPaid !== undefined ? num(d.legacyPaid) : d.status === 'paid' && d.paidAmount === undefined ? num(d.total) : 0;
        return { date: d.date || '', ref: d.invoiceNo || '', memo: `Invoice ${d.invoiceNo || ''} · ${d.customer || ''}`,
          lines: [...pair(1100, 4000, num(d.total)), ...pair(1090, 1100, legacy)] };
      }
      case 'collection': { // Money in from a customer
        if (d.status !== 'accepted') return none(d.date);
        // Received in a foreign currency (js/fx.js): the invoice is cleared at
        // its own rate, the money comes in at the day's rate; the difference is a gain or loss.
        const fx = d.cashAmount !== undefined ? num(d.fxGainLoss) : 0;
        return { date: d.date || '', ref: d.ref || d.invoiceNo || d.orderRef || '', memo: `Payment from ${d.customer || 'customer'} · ${d.method || ''}`,
          lines: [...pair(moneyAccount(d.method), 1100, num(d.amount)), ...pair(moneyAccount(d.method), 6980, fx)] };
      }
      case 'credit_note': { // Goods returned by a customer: less sales, less owed
        if (d.status === 'void') return none(d.date);
        return { date: d.date || String(d.createdAt || '').slice(0, 10), ref: d.creditNoteNo || d.orderId || '', memo: `Credit note · ${d.customer || ''}`,
          lines: pair(4100, 1100, num(d.amount)) };
      }
      case 'stock': { // A stock movement at cost (value is signed: + in, − out)
        const v = num(d.value), date = String(d.at || '').slice(0, 10);
        const other = { sale: 5000, pos_sale: 5000, pos_refund: 5000, pos_layby: 5000, pos_layby_cancel: 5000, pos_return: 5000, return_in: 5000, receipt: 2050, supplier_return: 2050, opening: 3900,
          transfer_in: 2300, transfer_out: 2300, free_goods: 6400 }[d.type] || 5100; // free samples → marketing; adjustments, damage, expiry, counts → write-offs
        return { date, ref: d.ref || '', memo: `${d.label || d.type} · ${d.name || ''} ${num(d.qty)}`, lines: pair(1200, other, v) };
      }
      case 'supplier_bill': { // Supplier invoice: the goods are now owed to them
        if (d.status === 'void' || waiting(d)) return none(d.date);
        return { date: d.date || '', ref: d.billNo || '', memo: `Bill ${d.billNo || ''} · ${d.supplierName || ''}`, lines: pair(2050, 2000, num(d.total)) };
      }
      case 'supplier_payment': { // Money out to a supplier; extra is an advance to them
        // One approved later counts once the server has spread it over the bills.
        if (waiting(d) || (d.approval && !d.approval.appliedAt)) return none(d.date);
        const out = num(d.amount), adv = num(d.unapplied);
        const lines = [...pair(2000, moneyAccount(d.method), r2(out - adv)), ...pair(1300, moneyAccount(d.method), adv)];
        // Paid in a foreign currency (js/fx.js): the bill is cleared at its own
        // rate, the bank pays at the day's rate; the difference is a gain or loss.
        const fx = num(d.fxGainLoss);
        if (d.cashAmount !== undefined && fx) lines.push(...pair(moneyAccount(d.method), 6980, fx));
        return { date: d.date || '', ref: d.ref || '', memo: `Payment to ${d.supplierName || 'supplier'} · ${d.method || ''}`, lines };
      }
      case 'supplier_return': // Debit note: we owe less (the goods leave stock separately)
        return { date: d.date || '', ref: d.billNo || '', memo: `Return to ${d.supplierName || 'supplier'} · ${d.reason || ''}`, lines: pair(2000, 2050, num(d.amount)) };
      case 'expense': { // A business cost paid from cash or the bank
        if (d.status === 'void' || waiting(d)) return none(d.date);
        return { date: d.date || '', ref: d.ref || '', memo: `${d.payee || 'Expense'}${d.description ? ' · ' + d.description : ''}`,
          lines: pair(num(d.account) || 6900, moneyAccount(d.method), num(d.amount)) };
      }
      case 'payslip': { // Payroll: the cost when approved, the money when paid
        if (!['approved', 'paid'].includes(d.status)) return none(d.month ? d.month + '-28' : '');
        const st = d.statutory || {};
        const gross = num(d.gross), net = num(d.net), employer = (d.employer || []).reduce((s, e) => s + num(e.amount), 0);
        const statEe = num(st.epfEe) + num(st.socsoEe) + num(st.eisEe), tax = num(st.pcb) + num(st.zakat);
        const other = r2(Math.max(0, num(d.totalDeductions) - statEe - tax)); // advance recoveries and other deductions
        const lines = [L(6000, gross, 0), L(6010, employer, 0), L(2400, 0, net), L(2410, 0, statEe + employer), L(2420, 0, tax), L(1400, 0, other)];
        const paid = d.status === 'paid' || !!d.cashPaidAt;
        if (paid) lines.push(L(2400, net, 0), L(d.payMethod === 'cash' ? 1000 : 1010, 0, net));
        const diff = r2(lines.reduce((s, l) => s + l.debit - l.credit, 0)); // net clamped at 0: the rest stays as a recovery
        if (diff) lines.push(L(1400, diff < 0 ? -diff : 0, diff > 0 ? diff : 0));
        const month = String(d.month || '');
        return { date: month ? month + '-28' : '', ref: `Payslip ${month} ${d.staffNo || ''}`.trim(), memo: `Salary ${month} · ${d.name || ''}`, lines: lines.filter((l) => l.debit || l.credit) };
      }
      case 'staff_advance': { // Advance paid out to staff (recovered through payroll)
        if (!['active', 'settled', 'completed'].includes(d.status) || !d.paidOutDate) return none(d.paidOutDate);
        return { date: d.paidOutDate, ref: d.ref || '', memo: `Staff advance · ${d.staffName || d.name || ''}`,
          lines: pair(1400, moneyAccount(d.paidOutMethod), num(d.approvedAmount || d.amount)) };
      }
      case 'bad_debt': { // A customer debt written off with approval (js/write-offs.js): an expense, owed no more
        if (d.status !== 'approved' || !d.appliedAt) return none(d.date);
        return { date: d.date || String(d.decidedAt || d.requestedAt || '').slice(0, 10), ref: d.invoiceNo || '', memo: `Bad debt written off · ${d.customer || ''}${d.reason ? ' · ' + String(d.reason).slice(0, 80) : ''}`,
          lines: pair(6960, 1100, num(d.amount)) };
      }
      case 'fixed_asset': { // An asset bought (or already owned), and its disposal (js/fixed-assets.js)
        const FA = typeof module === 'object' && module.exports ? require('./fixed-assets') : root.FixedAssets;
        if (!FA) return none(d.purchaseDate);
        return { date: d.purchaseDate || '', ref: d.assetNo || '', memo: `Fixed asset · ${d.name || ''}${d.status === 'disposed' ? ' · disposed ' + (d.disposedOn || '') : ''}`, lines: FA.postings(d) };
      }
      case 'depreciation': // One month's depreciation of one asset (server-written)
        return { date: d.date || '', ref: d.assetNo || '', memo: `Depreciation ${d.month || ''} · ${d.name || ''}`, lines: pair(6970, 1590, num(d.amount)) };
      case 'pos_day': // One day of the RsPOS tills' money (functions/pos-books.js, server-written)
        return { date: d.date || '', ref: `POS ${d.date || ''}`, memo: 'Outlet tills (RsPOS): takings, refunds, gift cards, layby',
          lines: (d.lines || []).map((l) => L(l.account, num(l.debit), num(l.credit))) };
      default: return none();
    }
  }

  /** Net per account of a set of lines (debit − credit). */
  function netByAccount(lines) {
    const m = {};
    for (const l of lines || []) m[l.account] = r2((m[l.account] || 0) + num(l.debit) - num(l.credit));
    return m;
  }

  /** The correcting lines to bring what is posted to what should be: [] when in step. */
  function journalDelta(postedLines, wantedLines) {
    const have = netByAccount(postedLines), want = netByAccount(wantedLines);
    const out = [];
    for (const a of new Set([...Object.keys(have), ...Object.keys(want)])) {
      const d = r2((want[a] || 0) - (have[a] || 0));
      if (d > 0) out.push(L(a, d, 0)); else if (d < 0) out.push(L(a, 0, -d));
    }
    return out.sort((x, y) => x.account - y.account);
  }

  const balanced = (lines) => Math.abs(r2(lines.reduce((s, l) => s + num(l.debit) - num(l.credit), 0))) < 0.005;

  // ── Reports (from journal entries [{ date, lines, ... }]) ──
  const inRange = (d, from, to) => (!from || d >= from) && (!to || d <= to);

  /** Balance per account: debit − credit, for entries in the dates (from optional). */
  function balances(entries, from, to) {
    const m = {};
    for (const e of entries) if (inRange(e.date, from, to)) for (const l of e.lines || []) m[l.account] = r2((m[l.account] || 0) + num(l.debit) - num(l.credit));
    return m;
  }

  function trialBalance(entries, to, custom) {
    const b = balances(entries, '', to);
    const rows = Object.keys(b).map(Number).sort((x, y) => x - y).filter((a) => Math.abs(b[a]) >= 0.005)
      .map((a) => ({ account: a, name: nameOf(a, custom), type: typeOf(a), debit: b[a] > 0 ? b[a] : 0, credit: b[a] < 0 ? -b[a] : 0 }));
    const debit = r2(rows.reduce((s, r) => s + r.debit, 0)), credit = r2(rows.reduce((s, r) => s + r.credit, 0));
    return { rows, debit, credit, balanced: Math.abs(debit - credit) < 0.01 };
  }

  function profitAndLoss(entries, from, to, custom) {
    const b = balances(entries, from, to);
    const group = (t, sign) => Object.keys(b).map(Number).filter((a) => typeOf(a) === t && Math.abs(b[a]) >= 0.005)
      .sort((x, y) => x - y).map((a) => ({ account: a, name: nameOf(a, custom), amount: r2(sign * b[a]) }));
    const income = group('income', -1), cogs = group('cogs', 1), expenses = group('expense', 1);
    const sum = (rows) => r2(rows.reduce((s, r) => s + r.amount, 0));
    const revenue = sum(income), costOfSales = sum(cogs), grossProfit = r2(revenue - costOfSales), opex = sum(expenses);
    return { income, cogs, expenses, revenue, costOfSales, grossProfit, opex, netProfit: r2(grossProfit - opex) };
  }

  function balanceSheet(entries, asAt, custom) {
    const b = balances(entries, '', asAt);
    const group = (t, sign) => Object.keys(b).map(Number).filter((a) => typeOf(a) === t && Math.abs(b[a]) >= 0.005)
      .sort((x, y) => x - y).map((a) => ({ account: a, name: nameOf(a, custom), amount: r2(sign * b[a]) }));
    const assets = group('asset', 1), liabilities = group('liability', -1), equity = group('equity', -1);
    const profit = profitAndLoss(entries, '', asAt, custom).netProfit; // all profit to date, not yet closed to retained earnings
    const sum = (rows) => r2(rows.reduce((s, r) => s + r.amount, 0));
    const totalAssets = sum(assets), totalLiabilities = sum(liabilities), totalEquity = r2(sum(equity) + profit);
    return { assets, liabilities, equity, profitToDate: profit, totalAssets, totalLiabilities, totalEquity,
      balanced: Math.abs(totalAssets - totalLiabilities - totalEquity) < 0.01 };
  }

  /** Lines of one account with a running balance (opening = before `from`). */
  function ledger(entries, account, from, to) {
    let run = 0;
    const rows = [];
    const sorted = entries.slice().sort((x, y) => String(x.date).localeCompare(String(y.date)) || String(x.createdAt || '').localeCompare(String(y.createdAt || '')));
    for (const e of sorted) {
      for (const l of e.lines || []) {
        if (Number(l.account) !== Number(account)) continue;
        const amt = num(l.debit) - num(l.credit);
        if (from && e.date < from) { run = r2(run + amt); continue; }
        if (!inRange(e.date, from, to)) continue;
        if (!rows.length) rows.opening = run;
        run = r2(run + amt);
        rows.push({ date: e.date, ref: e.sourceRef || e.ref || '', memo: e.memo || '', debit: num(l.debit), credit: num(l.credit), balance: run, id: e.id || '' });
      }
    }
    if (rows.opening === undefined) rows.opening = run;
    return { opening: rows.opening, rows, closing: run };
  }

  /** Cash and bank movements grouped as operating / investing / financing (direct method). */
  function cashFlow(entries, from, to) {
    const isCash = (a) => a === 1000 || a === 1010;
    const cat = (a) => (typeOf(a) === 'equity' ? 'financing' : 'operating');
    const out = { operating: {}, investing: {}, financing: {}, opening: 0, closing: 0 };
    for (const e of entries) {
      const cashNet = (e.lines || []).filter((l) => isCash(Number(l.account))).reduce((s, l) => s + num(l.debit) - num(l.credit), 0);
      if (!cashNet) continue;
      if (from && e.date < from) { out.opening = r2(out.opening + cashNet); continue; }
      if (!inRange(e.date, from, to)) continue;
      // Transfers between cash and bank are not a flow
      const others = (e.lines || []).filter((l) => !isCash(Number(l.account)));
      if (!others.length) continue;
      const main = others.reduce((m, l) => (Math.abs(num(l.debit) - num(l.credit)) > Math.abs(num(m.debit) - num(m.credit)) ? l : m), others[0]);
      const label = nameOf(Number(main.account));
      const g = out[cat(Number(main.account))];
      g[label] = r2((g[label] || 0) + cashNet);
    }
    const sum = (g) => r2(Object.values(g).reduce((s, v) => s + v, 0));
    out.net = r2(sum(out.operating) + sum(out.investing) + sum(out.financing));
    out.closing = r2(out.opening + out.net);
    return out;
  }

  // ── Month totals: the reports read these instead of the whole journal ──
  // The server adds every entry's net per account (in cents) to the total
  // of its month, in the same transaction that writes the entry. A report
  // then reads the month totals it can use whole, plus only the entries of
  // the dates it needs (journalPlan), and journalView turns the totals into
  // one summary entry per month, so the report functions above give the
  // same figures as from the whole journal. An entry whose date is not
  // YYYY-MM-DD has no month: it is kept whole in the "odd" list.
  const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
  /** 'YYYY-MM' of an entry date, or '' when the date is not YYYY-MM-DD. */
  const monthOf = (date) => (isDay(date) ? date.slice(0, 7) : '');
  const cents = (n) => Math.round(num(n) * 100);
  /** Net per account in cents (debit − credit), accounts with nothing left out. */
  function centsByAccount(lines) {
    const m = {};
    for (const l of lines || []) { const c = cents(l.debit) - cents(l.credit); if (c) m[l.account] = (m[l.account] || 0) + c; }
    for (const a of Object.keys(m)) if (!m[a]) delete m[a];
    return m;
  }
  /** { months: { 'YYYY-MM': { net: { account: cents }, count } }, odd: [entries without a month] } */
  function monthTotals(entries) {
    const months = {}, odd = [];
    for (const e of entries || []) {
      const m = monthOf(e.date);
      if (!m) { odd.push(e); continue; }
      const t = months[m] = months[m] || { net: {}, count: 0 };
      t.count++;
      for (const [a, c] of Object.entries(centsByAccount(e.lines))) t.net[a] = (t.net[a] || 0) + c;
    }
    for (const t of Object.values(months)) for (const a of Object.keys(t.net)) if (!t.net[a]) delete t.net[a];
    return { months, odd };
  }

  /**
   * Month totals from the docs of the month-totals collection ([{ id, v }]):
   * a month is kept in several docs (YYYY-MM_n) that are added up here.
   * Returns null until the server has built them (doc _status done).
   */
  function readMonthDocs(docs) {
    const by = new Map((docs || []).map((d) => [d.id, d.v || {}]));
    if ((by.get('_status') || {}).status !== 'done') return null;
    const months = {};
    for (const [id, v] of by) {
      if (!/^\d{4}-\d{2}_\d+$/.test(id) || !v.month) continue;
      const m = months[v.month] = months[v.month] || {};
      for (const [a, c] of Object.entries(v.net || {})) m[a] = (m[a] || 0) + (Number(c) || 0);
    }
    return { months, odd: (by.get('_odd') || {}).list || [] };
  }

  /**
   * Which month totals and which entry dates a report needs.
   *   asAt  (to):        everything up to `to` (trial balance, balance sheet)
   *   period (from, to): from `from` to `to` (profit & loss)
   *   since (from, to):  before `from` as an opening, then from..to (ledger, cash flow)
   *   range (from, to):  the entries from..to themselves, no totals (journal list)
   * Returns { all } when a date is not YYYY-MM-DD (read the whole journal), or
   * { after, before, none, ranges }: totals of the months m with after < m < before
   * (null = no limit; none = no months), and the entries dated in each [lo, hi]
   * (null = no limit). A month's entries are dated m-00 to m-99.
   */
  function journalPlan(kind, from, to) {
    from = from || ''; to = to || '';
    if ((from && !isDay(from)) || (to && !isDay(to))) return { all: true };
    const fm = from.slice(0, 7), tm = to.slice(0, 7);
    const none = { none: true, after: null, before: null };
    if (kind === 'range') return { ...none, ranges: from && to && from > to ? [] : [[from || null, to || null]] };
    if (kind === 'asAt' || (kind === 'period' && !from)) return to ? { after: null, before: tm, ranges: [[tm + '-00', to]] } : { after: null, before: null, ranges: [] };
    if (kind === 'period') {
      if (!to) return { after: fm, before: null, ranges: [[from, fm + '-99']] };
      if (from > to) return { ...none, ranges: [] };
      if (fm === tm) return { ...none, ranges: [[from, to]] };
      return { after: fm, before: tm, ranges: [[from, fm + '-99'], [tm + '-00', to]] };
    }
    // Entries of from's month before `from` make the opening, even when `to` is earlier
    if (kind === 'since') return from ? { after: null, before: fm, ranges: [[fm + '-00', !to ? null : to >= from ? to : from]] } : { ...none, ranges: [[null, to || null]] };
    return { all: true };
  }

  /** One entry standing for a month's total (dated m-00, before the month's first day). */
  function monthEntry(month, net) {
    const lines = Object.keys(net || {}).filter((a) => net[a]).map(Number).sort((x, y) => x - y)
      .map((a) => ({ account: a, debit: net[a] > 0 ? net[a] / 100 : 0, credit: net[a] < 0 ? -net[a] / 100 : 0 }));
    return { id: '', date: month + '-00', ref: '', memo: 'Month total ' + month, lines, monthTotal: true };
  }

  /**
   * The entries a report works from: month totals as plan says, the entries
   * read for its date ranges and the odd entries, each entry once.
   * @param {object} plan journalPlan()
   * @param {object} months { 'YYYY-MM': net } month totals
   * @param {object[]} entries entries read for plan.ranges (with id)
   * @param {object[]} odd entries without a month (with id)
   */
  function journalView(plan, months, entries, odd) {
    const out = [];
    if (!plan.none) {
      for (const m of Object.keys(months || {}).sort()) {
        if ((plan.after === null || m > plan.after) && (plan.before === null || m < plan.before)) out.push(monthEntry(m, months[m]));
      }
    }
    const seen = new Set();
    for (const e of [...(entries || []), ...(odd || [])]) {
      const k = e.id || JSON.stringify(e);
      if (seen.has(k)) continue;
      seen.add(k); out.push(e);
    }
    return out;
  }

  const api = { CHART, typeOf, nameOf, moneyAccount, postingsFor, netByAccount, journalDelta, balanced, balances, trialBalance, profitAndLoss, balanceSheet, ledger, cashFlow,
    isDay, monthOf, centsByAccount, monthTotals, readMonthDocs, journalPlan, monthEntry, journalView };
  root.Accounting = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
