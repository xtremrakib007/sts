// ═══════════════ REORDER SUGGESTIONS ═══════════════
// What to buy, from how fast each stock item sells. For every stsb_inventory
// item: net sales per day over the last `days` (stock ledger: 'sale' out,
// less 'return_in'), stock available (on hand − reserved for open orders),
// stock already on open HQ purchase orders, and days of stock left. The
// suggestion tops stock up to cover the supplier's lead time plus `coverDays`
// of sales — at least the reorder level, at most the maximum stock when set —
// rounded up to whole cartons. Loaded by the ERP (/vendor/reorder.js) and by
// tests/reorder.test.js.
(function (root) {
  'use strict';
  // The company's country: money, dates, time zone (js/countries.js).
  const LOC = root.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r1 = (v) => Math.round(v * 10) / 10;
  const key = (s) => String(s || '').toLowerCase().trim();
  const day = (v) => {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    const d = typeof v.toDate === 'function' ? v.toDate() : typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : null;
    return d ? LOC.dayStr(d) : '';
  };
  // Calendar arithmetic on a 'YYYY-MM-DD' day (no clock involved).
  const minusDays = (date, k) => {
    const d = new Date(Date.parse(date + 'T00:00:00Z') - k * 86400e3);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  };
  const OPEN_PO = ['draft', 'pending_approval', 'ordered', 'partially_received'];

  // Units still to arrive per stock item from open HQ orders (lines carry
  // invId when drafted from here; older lines are matched by SKU or name).
  function onOrder(items, hqOrders) {
    const bySku = {}, byName = {}, out = {};
    items.forEach((v) => { if (key(v.sku)) bySku[key(v.sku)] = v.id; if (key(v.name)) byName[key(v.name)] = v.id; });
    (hqOrders || []).filter((o) => OPEN_PO.includes(o.status || 'ordered')).forEach((o) => (o.items || []).forEach((it) => {
      const id = it.invId || bySku[key(it.product)] || byName[key(it.product)];
      const pcs = Math.max(0, n(it.qty) - n(it.receivedQty)) * (it.unit === 'carton' && n(it.ctnSize) > 1 ? n(it.ctnSize) : 1);
      if (id && pcs > 0) out[id] = (out[id] || 0) + pcs;
    }));
    return out;
  }

  /**
   * @param {{items: object[], ledger: object[], hqOrders?: object[], today: string,
   *   days?: number, leadDays?: number, coverDays?: number}} p
   */
  function suggest({ items = [], ledger = [], hqOrders = [], today, days = 30, leadDays = 7, coverDays = 14 }) {
    const from = minusDays(today, days - 1);
    const sold = {};
    ledger.forEach((e) => {
      const d = day(e.at || e.createdAt);
      if (!e.invId || !d || d < from || d > today) return;
      if (e.type === 'sale') sold[e.invId] = (sold[e.invId] || 0) - n(e.qty);
      else if (e.type === 'return_in') sold[e.invId] = (sold[e.invId] || 0) - n(e.qty);
    });
    const coming = onOrder(items, hqOrders);
    const rows = items.filter((v) => !v.archived && !v.inactive).map((v) => {
      const net = Math.max(0, sold[v.id] || 0);
      const perDay = net / days;
      const available = n(v.qty) - n(v.reservedQty);
      const incoming = coming[v.id] || 0;
      const min = n(v.minStock), max = n(v.maxStock);
      let target = Math.max(min, perDay * (leadDays + coverDays));
      if (max > 0) target = Math.max(min, Math.min(target, max));
      const short = target - available - incoming;
      const size = n(v.ctnSize) > 1 ? n(v.ctnSize) : 1;
      const qty = short > 0 ? Math.ceil(short / size) * size : 0;
      const daysLeft = perDay > 0 ? Math.max(0, available) / perDay : null;
      const urgency = available <= 0 && (perDay > 0 || min > 0) ? 'out'
        : daysLeft != null && daysLeft <= leadDays ? 'urgent'
        : min > 0 && available <= min ? 'low' : 'ok';
      const reason = urgency === 'out' ? 'Out of stock'
        : urgency === 'urgent' ? `Runs out in ${Math.floor(daysLeft)} day${Math.floor(daysLeft) === 1 ? '' : 's'} — before a new delivery`
        : urgency === 'low' ? 'At or below the reorder level'
        : `${daysLeft == null ? 'No recent sales' : r1(daysLeft) + ' days of stock'}`;
      return { id: v.id, name: v.name || '', sku: v.sku || '', unit: v.unit || 'pcs', supplier: v.supplier || '',
        ctnSize: size, sold: r1(net), perDay: r1(perDay), available: r1(available), incoming: r1(incoming),
        daysLeft: daysLeft == null ? null : r1(daysLeft), target: Math.ceil(target), qty, cartons: size > 1 ? qty / size : null,
        unitCost: n(v.avgCost) || n(v.costPrice), urgency, reason };
    }).filter((r) => r.qty > 0);
    const rank = { out: 0, urgent: 1, low: 2, ok: 3 };
    rows.sort((a, b) => rank[a.urgency] - rank[b.urgency] || (a.daysLeft ?? 1e9) - (b.daysLeft ?? 1e9) || a.name.localeCompare(b.name));
    return rows;
  }

  // Draft purchase orders, one per supplier ('' = no supplier set). Quantities
// are in the stock unit (pcs); the carton count is kept alongside.
  function draftOrders(rows) {
    const by = {};
    rows.filter((r) => r.qty > 0).forEach((r) => {
      // In the stock unit: goods received are posted to stock as entered.
      (by[r.supplier] = by[r.supplier] || []).push({ product: r.name, sku: r.sku, invId: r.id,
        qty: r.qty, unit: r.unit || 'pcs', cartons: r.cartons, ctnSize: r.ctnSize > 1 ? r.ctnSize : 0, unitCost: r.unitCost });
    });
    return Object.entries(by).map(([supplier, items]) => ({ supplier, items }));
  }

  const api = { suggest, draftOrders, onOrder, OPEN_PO };
  root.Reorder = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
