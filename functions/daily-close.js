'use strict';
// ═══════════════════════════════════════════════════════════════
// ERP DAILY CLOSE BY CHANNEL (pure rules; tested in tests/daily-close.test.js)
//
// One day on one page: what was sold through each channel (Sales App reps,
// website, WhatsApp, the office and the RsPOS tills), the money taken by
// method, the cash that should be in hand against what the cashier
// received from the drivers and reps, and the stock problems of the day.
//
// The server reads the records (functions/index.js _buildDailyClose,
// RsPOS through the link) and writes the report to stsb_daily_close/{date};
// the ERP (📊 Daily close) shows it and the admin closes the day.
// ═══════════════════════════════════════════════════════════════

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(num(v) * 100) / 100;
const str = (v) => String(v == null ? '' : v).trim();

const CHANNELS = {
  app: '📱 Sales App (reps)',
  website: '🛒 Website',
  whatsapp: '💬 WhatsApp',
  office: '🏢 Office (ERP)',
  pos: '🧾 POS (RsPOS)',
};
const POS_METHODS = { cash: 'Cash', card: 'Card', ewallet: 'e-Wallet', duitnow: 'DuitNow QR', credit: 'On account', giftcard: 'Gift card / store credit', layby: 'Layby (paid before)', store_credit: 'Given as store credit', other: 'Other' };
const MAX_LIST = 30;

/** Which channel an order came through. */
function channelOf(o) {
  const s = str(o && o.source).toLowerCase();
  if (s === 'shop' || s === 'website' || s === 'online_shop') return 'website';
  if (s === 'whatsapp' || /^WA-/.test(str(o && o.id))) return 'whatsapp';
  if (s === 'erp') return 'office';
  return 'app';
}

/** Milliseconds from a Firestore Timestamp, Date, ISO text or number. */
function ms(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v === 'object' && v.seconds != null) return num(v.seconds) * 1000 + Math.floor(num(v.nanoseconds) / 1e6);
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

const delivered = (o) => o.status === 'Delivered';
const valueOf = (o) => r2(delivered(o) && o.deliveredTotal != null ? o.deliveredTotal : o.total);
const empty = () => ({ orders: 0, value: 0, cod: 0, credit: 0, cancelled: 0, cancelledValue: 0, delivered: 0, deliveredValue: 0, failed: 0 });

/**
 * Orders by channel. An order counts on its order date (`date`);
 * deliveries and failures count on the day they happened.
 * @param {object[]} orders root `orders` records
 * @param {string} date YYYY-MM-DD
 * @param {(ms:number)=>string} dayOf the local day of a moment
 */
function ordersByChannel(orders, date, dayOf) {
  const out = { app: empty(), website: empty(), whatsapp: empty(), office: empty() };
  for (const o of orders || []) {
    if (!o) continue;
    const c = out[channelOf(o)];
    if (str(o.date).slice(0, 10) === date) {
      if (o.status === 'Cancelled') { c.cancelled++; c.cancelledValue = r2(c.cancelledValue + num(o.total)); }
      else {
        c.orders++;
        c.value = r2(c.value + num(o.total));
        if (str(o.payTerms).toLowerCase() === 'credit') c.credit = r2(c.credit + num(o.total));
        else c.cod = r2(c.cod + num(o.total));
      }
    }
    if (delivered(o) && dayOf(ms(o.deliveredAt)) === date) { c.delivered++; c.deliveredValue = r2(c.deliveredValue + valueOf(o)); }
    if (o.status === 'Failed' && dayOf(ms(o.failedAt)) === date) c.failed++;
  }
  return out;
}

const methodOf = (m) => (POS_METHODS[str(m).toLowerCase()] ? str(m).toLowerCase() : 'other');
/** What a till sale took, per method (split payments counted per part). */
function paidByMethod(sale) {
  const out = {};
  const add = (m, v) => { const k = methodOf(m); out[k] = r2((out[k] || 0) + num(v)); };
  if (sale.paymentMethod === 'split' && Array.isArray(sale.splits)) sale.splits.forEach((sp) => add(sp.method, sp.amount));
  else add(sale.paymentMethod || 'cash', sale.total);
  return out;
}

/**
 * RsPOS for the day: sales made that day, refunds handed back that day
 * (also for older sales), and the net per payment method.
 * @param {{sales: object[], refundSales?: object[], date: string, dayOf: (ms:number)=>string, linked?: boolean, error?: string}} p
 */
function posDay(p) {
  const res = { linked: p.linked !== false, sales: 0, gross: 0, refunds: 0, refundCount: 0, net: 0, byMethod: {}, branches: {}, error: str(p.error) };
  if (!res.linked || res.error) return res;
  const add = (k, v) => { res.byMethod[k] = r2((res.byMethod[k] || 0) + v); };
  const seen = new Set();
  for (const s of p.sales || []) {
    if (!s || !['completed', 'refunded'].includes(s.status) || p.dayOf(ms(s.createdAt)) !== p.date) continue;
    seen.add(s.id);
    res.sales++;
    res.gross = r2(res.gross + num(s.total));
    Object.entries(paidByMethod(s)).forEach(([k, v]) => add(k, v));
    const b = str(s.branchId) || 'main';
    res.branches[b] = r2((res.branches[b] || 0) + num(s.total));
  }
  const all = [...(p.sales || []), ...(p.refundSales || []).filter((s) => s && !seen.has(s.id))];
  const once = new Set();
  for (const s of all) {
    if (!s || once.has(s.id || s)) continue;
    once.add(s.id || s);
    const list = Array.isArray(s.refunds) ? s.refunds : [];
    if (list.length) {
      for (const r of list) {
        if (p.dayOf(ms(r.at)) !== p.date) continue;
        res.refundCount++;
        res.refunds = r2(res.refunds + num(r.amount));
        const by = r.byMethod && Object.keys(r.byMethod).length ? r.byMethod : { [s.paymentMethod === 'split' ? 'cash' : s.paymentMethod || 'cash']: num(r.amount) };
        Object.entries(by).forEach(([k, v]) => add(methodOf(k), -num(v)));
      }
    } else if (s.status === 'refunded' && p.dayOf(ms(s.refundedAt)) === p.date) {
      // Refunded the old way: the whole sale, no breakdown.
      res.refundCount++;
      res.refunds = r2(res.refunds + num(s.total));
      Object.entries(paidByMethod(s)).forEach(([k, v]) => add(k, -v));
    }
  }
  res.net = r2(res.gross - res.refunds);
  return res;
}

const modeOf = (c) => {
  const m = str(c && (c.mode || c.paymentMethod || c.method)).toLowerCase();
  return m === 'cash' ? 'cash' : m === 'cheque' ? 'cheque' : m.startsWith('online') || m === 'bank transfer' || m === 'transfer' ? 'online' : 'other';
};

/**
 * Money collected from customers (payments recorded that day) by method,
 * and the cash each driver / rep should hand over against what they did.
 * Payments recorded in the office (source 'erp') go straight to the cash
 * book and are not handed over.
 */
function money({ collections, handovers, date }) {
  const byMode = { cash: { n: 0, amount: 0 }, cheque: { n: 0, amount: 0 }, online: { n: 0, amount: 0 }, other: { n: 0, amount: 0 } };
  const people = {};
  let officeCash = 0;
  const person = (id, name) => (people[id] = people[id] || { id, name: name || id, collected: 0, handed: 0, expected: 0, received: 0, waiting: 0, short: 0, over: 0, handovers: 0 });
  for (const c of collections || []) {
    if (!c || c.date !== date || ['rejected', 'void'].includes(str(c.erpStatus || c.status)) || !(num(c.amount) > 0)) continue;
    const m = modeOf(c), amt = r2(c.amount);
    byMode[m].n++; byMode[m].amount = r2(byMode[m].amount + amt);
    if (m !== 'cash') continue;
    if (c.source === 'erp') { officeCash = r2(officeCash + amt); continue; }
    const p = person(str(c.createdBy) || '?', str(c.createdByName));
    p.collected = r2(p.collected + amt);
  }
  for (const h of handovers || []) {
    if (!h || h.date !== date) continue;
    const p = person(str(h.by) || '?', str(h.byName));
    if (p.name === p.id && h.byName) p.name = str(h.byName);
    const collected = r2(h.server && h.server.collected != null ? h.server.collected : h.collected);
    const expected = r2(h.server && h.server.expected != null ? h.server.expected : h.expected);
    p.handovers++;
    p.handed = r2(p.handed + collected);
    p.expected = r2(p.expected + expected);
    if (h.status === 'submitted') p.waiting = r2(p.waiting + expected);
    else {
      p.received = r2(p.received + num(h.received));
      const d = r2(num(h.received) - expected);
      if (h.status === 'short' || (h.status === 'resolved' && d < 0)) p.short = r2(p.short - d);
      else if (d > 0) p.over = r2(p.over + d);
    }
  }
  const list = Object.values(people).map((p) => ({ ...p, notHanded: r2(Math.max(0, p.collected - p.handed)) }))
    .sort((a, b) => b.collected - a.collected || String(a.name).localeCompare(String(b.name)));
  const sum = (k) => r2(list.reduce((s, p) => s + p[k], 0));
  return {
    byMode, officeCash,
    field: { collected: sum('collected'), handed: sum('handed'), expected: sum('expected'), received: sum('received'), waiting: sum('waiting'),
      short: sum('short'), over: sum('over'), notHanded: sum('notHanded') },
    people: list,
  };
}

/** Stock problems to look at before closing. */
function stockExceptions({ orders, inventory, posSkipped, date }) {
  const unmatched = [], syncErrors = [];
  for (const o of orders || []) {
    if (!o || o.status === 'Cancelled') continue;
    const day = str(o.date).slice(0, 10);
    if (Array.isArray(o.stockUnmatched) && o.stockUnmatched.length && day === date) {
      unmatched.push({ id: str(o.id || o._docId), outlet: str(o.outletName), items: o.stockUnmatched.map(str).slice(0, 10) });
    }
    if (o.stockSyncError) syncErrors.push({ id: str(o.id || o._docId), outlet: str(o.outletName), error: str(o.stockSyncError).slice(0, 160), date: day });
  }
  const negative = [], overReserved = [];
  for (const i of inventory || []) {
    if (!i || i.active === false) continue;
    const q = num(i.qty), res = num(i.reservedQty);
    const row = { id: str(i.id), name: str(i.name), sku: str(i.sku), qty: r2(q), reserved: r2(res) };
    if (q < 0) negative.push(row);
    else if (res > q + 0.0005) overReserved.push(row);
  }
  const pos = (posSkipped || []).map((m) => ({ product: str(m.productName || m.productId), type: str(m.type), reason: str(m.skipped), saleId: str(m.saleId) }));
  const byName = (a, b) => a.name.localeCompare(b.name);
  return {
    count: unmatched.length + syncErrors.length + negative.length + overReserved.length + pos.length,
    unmatched: unmatched.slice(0, MAX_LIST),
    syncErrors: syncErrors.slice(0, MAX_LIST),
    negative: negative.sort(byName).slice(0, MAX_LIST), negativeCount: negative.length,
    overReserved: overReserved.sort(byName).slice(0, MAX_LIST), overReservedCount: overReserved.length,
    posSkipped: pos.slice(0, MAX_LIST), posSkippedCount: pos.length,
  };
}

/**
 * The day's report.
 * @param {{date: string, dayOf: (ms:number)=>string, orders: object[], collections: object[], handovers: object[],
 *   pos: object, inventory: object[], posSkipped?: object[], cashbook?: object|null}} p
 *   pos: posDay(...) result; cashbook: stsb_day_closes/{date} (the cash count), if done
 */
function build(p) {
  const ch = ordersByChannel(p.orders, p.date, p.dayOf);
  const pos = p.pos || posDay({ sales: [], date: p.date, dayOf: p.dayOf, linked: false });
  const rows = ['app', 'website', 'whatsapp', 'office'].map((k) => ({ key: k, label: CHANNELS[k], ...ch[k] }));
  rows.push({ key: 'pos', label: CHANNELS.pos, orders: pos.sales, value: pos.net, cod: 0, credit: r2(pos.byMethod.credit || 0),
    cancelled: pos.refundCount, cancelledValue: pos.refunds, delivered: 0, deliveredValue: 0, failed: 0, linked: pos.linked });
  const m = money({ collections: p.collections, handovers: p.handovers, date: p.date });
  const posCash = r2(pos.byMethod.cash || 0);
  const stock = stockExceptions({ orders: p.orders, inventory: p.inventory, posSkipped: p.posSkipped, date: p.date });
  const cb = p.cashbook || null;
  const checks = [];
  if (m.field.waiting > 0) checks.push({ level: 'warn', text: `Handovers waiting for the cashier: ${m.field.waiting.toFixed(2)}` });
  if (m.field.notHanded > 0) checks.push({ level: 'warn', text: `Cash collected but not handed over yet: ${m.field.notHanded.toFixed(2)}` });
  if (m.field.short > 0) checks.push({ level: 'bad', text: `Short at handover: ${m.field.short.toFixed(2)}` });
  if (!cb) checks.push({ level: 'warn', text: 'The cash count in Cashbook (🔒 Close the day) is not done yet' });
  else if (Math.abs(num(cb.difference)) > 0.005) checks.push({ level: 'bad', text: `Cashbook count ${num(cb.difference) > 0 ? 'over' : 'short'} by ${Math.abs(num(cb.difference)).toFixed(2)}` });
  if (stock.count) checks.push({ level: 'warn', text: `${stock.count} stock problem${stock.count === 1 ? '' : 's'} to check` });
  if (pos.error) checks.push({ level: 'bad', text: `RsPOS could not be read: ${pos.error}` });
  const pb = p.posBooks || null;
  if (pb && pb.error) checks.push({ level: 'bad', text: `POS takings not posted to the books: ${pb.error}` });
  const pbs = pb && pb.summary ? pb.summary : null;
  if (pbs && pbs.notPosted && pbs.notPosted.length) checks.push({ level: 'warn', text: `${pbs.notPosted.length} POS account adjustment${pbs.notPosted.length === 1 ? '' : 's'} to post by hand (Journal)` });
  return {
    date: p.date,
    channels: rows,
    total: { orders: r2(rows.reduce((s, r) => s + r.orders, 0)), value: r2(rows.reduce((s, r) => s + r.value, 0)),
      delivered: r2(rows.reduce((s, r) => s + r.delivered, 0)), deliveredValue: r2(rows.reduce((s, r) => s + r.deliveredValue, 0)) },
    pos,
    money: { ...m, posCash, posByMethod: pos.byMethod },
    cash: {
      // Cash the office should hold: handed-over cash (less road expenses), cash
      // not handed over yet, and cash taken at the office. Till cash stays with
      // RsPOS (its own cash-up) and shows separately.
      expected: r2(m.field.expected + m.field.notHanded + m.officeCash),
      received: r2(m.field.received + m.officeCash),
      field: m.field, office: m.officeCash, pos: posCash,
      cashbook: cb ? { book: r2(cb.bookCash), counted: r2(cb.countedCash), difference: r2(cb.difference), by: str(cb.byName) } : null,
    },
    stock,
    // The tills' money as posted to the books (functions/pos-books.js), or null.
    posBooks: pbs ? { ...pbs, lines: pb.lines || [] } : null,
    checks,
  };
}

/** A short text of the day (shared on WhatsApp from the ERP). */
function text(rep, money = (v) => r2(v).toFixed(2)) {
  const L = [`📊 Daily close ${rep.date}`];
  for (const r of rep.channels) {
    if (r.key === 'pos' && r.linked === false) continue;
    L.push(`${r.label}: ${r.orders} · ${money(r.value)}`);
  }
  L.push(`Total: ${rep.total.orders} · ${money(rep.total.value)}`);
  L.push(`Delivered: ${rep.total.delivered} · ${money(rep.total.deliveredValue)}`);
  const c = rep.cash;
  L.push(`💵 Cash expected ${money(c.expected)} · received ${money(c.received)}${c.field.waiting ? ` · waiting ${money(c.field.waiting)}` : ''}${c.field.short ? ` · short ${money(c.field.short)}` : ''}`);
  if (rep.pos.linked && c.pos) L.push(`🧾 Cash at the tills ${money(c.pos)}`);
  const pb = rep.posBooks;
  if (pb && (pb.giftCardsSold || pb.laybyTaken)) L.push(`🎁 Gift cards sold ${money(pb.giftCardsSold)} · layby taken ${money(pb.laybyTaken)}`);
  if (rep.stock.count) L.push(`📦 Stock problems: ${rep.stock.count}`);
  return L.join('\n');
}

module.exports = { CHANNELS, POS_METHODS, channelOf, ms, ordersByChannel, paidByMethod, posDay, money, stockExceptions, build, text };
