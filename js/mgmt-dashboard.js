// ═══════════════ BUSINESS OVERVIEW — the management figures ═══════════════
// PRD §3.1, calculated from the records themselves (invoices, payments,
// credit notes, orders, the stock file), never from stored counters.
// Shared by the ERP portal (/vendor/mgmt-dashboard.js) and
// tests/mgmt-dashboard.test.js.
(function (root) {
  'use strict';
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return ymd(d); };
  const span = (from, to) => Math.round((parse(to) - parse(from)) / 864e5) + 1;

  /** The dates of a quick period, from today (YYYY-MM-DD). */
  function period(kind, today) {
    const t = parse(today);
    if (kind === 'today') return { from: today, to: today };
    if (kind === 'yesterday') { const y = addDays(today, -1); return { from: y, to: y }; }
    if (kind === 'week') { const back = (t.getDay() + 6) % 7; return { from: addDays(today, -back), to: today }; } // Monday first
    if (kind === 'month') return { from: ymd(new Date(t.getFullYear(), t.getMonth(), 1)), to: today };
    if (kind === 'prevMonth') return { from: ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), to: ymd(new Date(t.getFullYear(), t.getMonth(), 0)) };
    return null;
  }
  /** The period just before, of the same length (for comparison). */
  function previous(p) { const n = span(p.from, p.to); return { from: addDays(p.from, -n), to: addDays(p.from, -1) }; }

  const live = (inv) => inv && !['void', 'cancelled'].includes(inv.status);
  const pct = (now, before) => (before > 0 ? r2(((now - before) / before) * 100) : null);
  const inRange = (day, p) => !!day && day >= p.from && day <= p.to;

  /**
   * @param {object} d { invoices, collections, creditNotes, orders, inventory, outlets, payables?, expenses? }
   *   invoices    [{ id, v }]   v.date YYYY-MM-DD, v.items[{ productId, sku, name, qty, total }]
   *   collections [{ id, v }]   v.date, v.status, v.amount
   *   creditNotes [{ id, v, day }]
   *   orders      [{ id, v, day }]
   *   inventory   [{ id, v }]   v.qty, v.avgCost / costPrice, v.minStock, v.sku, v.name, v.category
   *   outlets     { [outletId]: { zoneId } }
   * @param {object} f { from, to, today, rep, outlet, category, zone }
   */
  function summarize(d, f) {
    const P = { from: f.from, to: f.to };
    const Prev = previous(P);
    const outlets = d.outlets || {};
    // Stock file lookups: product id, SKU, then name
    const inv = d.inventory || [];
    const byId = new Map(), bySku = new Map(), byName = new Map();
    inv.forEach(({ id, v }) => {
      byId.set(id, v);
      if (v.productId) byId.set(v.productId, v);
      if (v.sku) bySku.set(String(v.sku).toLowerCase(), v);
      if (v.name) byName.set(String(v.name).trim().toLowerCase(), v);
    });
    const stockOf = (it) => byId.get(it.productId) || bySku.get(String(it.sku || '').toLowerCase()) || byName.get(String(it.name || '').trim().toLowerCase()) || null;
    const costOf = (s) => (s ? num(s.avgCost) || num(s.costPrice) : 0);

    const zoneOf = (x) => x.zoneId || (outlets[x.outletId] && outlets[x.outletId].zoneId) || '';
    const passes = (x) => (!f.rep || (f.rep === '-' ? !x.repId : x.repId === f.rep))
      && (!f.outlet || x.outletId === f.outlet)
      && (!f.zone || zoneOf(x) === f.zone);
    const catOk = (it) => !f.category || ((stockOf(it) || {}).category || '') === f.category;

    // One pass per invoice: its sales lines that pass the category filter
    function sales(p) {
      const out = { gross: 0, discount: 0, net: 0, cost: 0, costedLines: 0, lines: 0, count: 0, reps: {}, products: {}, customers: {} };
      for (const { v } of d.invoices || []) {
        if (!live(v) || !inRange(String(v.date || '').slice(0, 10), p) || !passes(v)) continue;
        const items = (v.items || []).filter(catOk);
        if (f.category && !items.length) continue;
        let net = 0, gross = 0;
        for (const it of items) {
          const t = num(it.total), g = it.price != null ? num(it.price) * num(it.qty) : t;
          net += t; gross += Math.max(g, t);
          const s = stockOf(it), c = costOf(s);
          out.lines++;
          if (c > 0) { out.cost += c * num(it.qty); out.costedLines++; }
          const pk = (s && (s.sku || s.name)) || it.sku || it.name || '—';
          const pr = out.products[pk] = out.products[pk] || { name: (s && s.name) || it.name || pk, qty: 0, amount: 0 };
          pr.qty += num(it.qty); pr.amount = r2(pr.amount + t);
        }
        // Without items (older invoices), the invoice total is the sale
        if (!items.length) { net = num(v.total); gross = num(v.subtotal) || net; }
        // An invoice-level discount on top of the lines
        if (!f.category && num(v.discount) > 0 && num(v.total) < net) net = num(v.total);
        out.gross += gross; out.net += net; out.count++;
        const rk = v.repId || '-';
        const rp = out.reps[rk] = out.reps[rk] || { name: v.repName || (rk === '-' ? 'Office / walk-in' : 'Rep'), net: 0, count: 0, collected: 0 };
        rp.net = r2(rp.net + net); rp.count++;
        const ck = v.outletId || 'name:' + (v.customer || '—');
        const cu = out.customers[ck] = out.customers[ck] || { name: v.customer || '—', net: 0, count: 0 };
        cu.net = r2(cu.net + net); cu.count++;
      }
      out.gross = r2(out.gross); out.net = r2(out.net); out.discount = r2(Math.max(0, out.gross - out.net)); out.cost = r2(out.cost);
      return out;
    }
    const credit = (p) => r2((d.creditNotes || []).filter(({ v, day }) => inRange(day, p) && passes(v)).reduce((s, { v }) => s + num(v.amount || v.total), 0));

    const S = sales(P), SP = sales(Prev);
    const cn = credit(P), cnPrev = credit(Prev);
    const netSales = r2(S.net - (f.category ? 0 : cn)), prevNet = r2(SP.net - (f.category ? 0 : cnPrev));

    // This month to today vs the same days of last month, and last month in full
    const tm = period('month', f.today), lm = period('prevMonth', f.today);
    const sameDays = { from: lm.from, to: [lm.to, addDays(lm.from, span(tm.from, tm.to) - 1)].sort()[0] };
    const month = { now: sales(tm).net, lastSameDays: sales(sameDays).net, lastFull: sales(lm).net };
    month.growth = pct(month.now, month.lastSameDays);

    // Payments taken in the period
    let collected = 0;
    for (const { v } of d.collections || []) {
      if (v.status !== 'accepted' || v._deleted || !inRange(String(v.date || '').slice(0, 10), P) || !passes(v)) continue;
      collected += num(v.amount);
      const rk = v.repId || '-';
      if (S.reps[rk]) S.reps[rk].collected = r2(S.reps[rk].collected + num(v.amount));
      else if (!f.category) S.reps[rk] = { name: v.repName || 'Rep', net: 0, count: 0, collected: r2(num(v.amount)) };
    }

    // Owed by customers now (not a period figure)
    let receivable = 0, overdue = 0;
    for (const { v } of d.invoices || []) {
      if (!live(v) || !passes(v)) continue;
      const bal = v.balance !== undefined ? num(v.balance) : v.status === 'paid' ? 0 : num(v.total);
      receivable += bal;
      if (bal > 0 && String(v.dueDate || v.date || '').slice(0, 10) < f.today) overdue += bal;
    }

    // Orders: placed in the period; waiting now
    let ordersInPeriod = 0, pendingOrders = 0, pendingDeliveries = 0;
    for (const { v, day } of d.orders || []) {
      if (!passes(v)) continue;
      if (inRange(day, P)) ordersInPeriod++;
      const st = v.status || 'pending';
      if (st === 'pending') pendingOrders++;
      else if (!['delivered', 'cancelled', 'rejected'].includes(st) && v.deliveryStatus !== 'delivered') pendingDeliveries++;
    }

    // Stock value and low stock (category filter applies)
    let stockValue = 0;
    const low = [];
    for (const { v } of inv) {
      if (f.category && (v.category || '') !== f.category) continue;
      stockValue += Math.max(0, num(v.qty)) * costOf(v);
      if (num(v.minStock) > 0 && num(v.qty) <= num(v.minStock)) low.push({ name: v.name || v.sku || '—', qty: num(v.qty), min: num(v.minStock) });
    }

    // From purchasing and accounting when those exist (empty lists → 0)
    const payable = r2((d.payables || []).reduce((s, { v }) => s + Math.max(0, num(v.balance !== undefined ? v.balance : v.total)), 0));
    const expenses = r2((d.expenses || []).filter(({ v }) => inRange(String(v.date || '').slice(0, 10), P)).reduce((s, { v }) => s + num(v.amount), 0));

    const grossProfit = r2(S.net - S.cost);
    const top = (o, k, n = 5) => Object.entries(o).map(([key, x]) => ({ key, ...x })).sort((a, b) => b[k] - a[k]).slice(0, n);
    return {
      period: P, previous: Prev,
      sales: { gross: S.gross, discount: S.discount, invoices: S.net, creditNotes: f.category ? 0 : cn, net: netSales, count: S.count,
        prevNet, growth: pct(netSales, prevNet) },
      month,
      orders: { inPeriod: ordersInPeriod, pending: pendingOrders, pendingDeliveries },
      collected: r2(collected),
      receivable: r2(receivable), overdue: r2(overdue),
      payable, expenses,
      profit: { cost: S.cost, gross: grossProfit, margin: S.net > 0 ? r2((grossProfit / S.net) * 100) : null,
        costCoverage: S.lines ? r2((S.costedLines / S.lines) * 100) : null, net: r2(grossProfit - expenses) },
      stock: { value: r2(stockValue), low: low.sort((a, b) => a.qty - b.qty) },
      top: { reps: top(S.reps, 'net'), products: top(S.products, 'amount'), customers: top(S.customers, 'net') },
    };
  }

  const api = { period, previous, summarize, ymd, addDays };
  root.MgmtDashboard = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
