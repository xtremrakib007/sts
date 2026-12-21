'use strict';
// ═══════════════ SST TAX REPORT (for the SST-02 return) ═══════════════
// Malaysia's SST is two taxes: Sales Tax (5% / 10% on taxable goods) and
// Service Tax (on taxable services). The return is filed per taxable period
// (usually two months). This adds up, for the months chosen:
//   - RsPOS tills (read through the link): each sale line keeps its tax
//     category, rate, value and tax (RsPOS taxEngine). Grouped by tax and
//     rate; refunds made in the period take back their share of the value
//     and the tax, line by line.
//   - ERP invoices dated in the period (not void): the SST on them (`sst`),
//     less credit notes against invoiced orders.
//   - Orders delivered in the period that have no invoice (Sales App,
//     website, WhatsApp, office), net of returns: no SST is charged on them.
// Nothing here is posted to the books; it is a working paper for the
// return. ERP → Accounting → 🧾 SST Report; stsb_tax_reports/{YYYY-MM_YYYY-MM}.
// Used by functions/index.js (taxReportRefresh) and tests/tax-report.test.js.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
const str = (v) => (v == null ? '' : String(v));

/** Milliseconds from a Firestore Timestamp, Date, ISO text, {seconds} or a number. */
function ms(v) {
  if (v == null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (v instanceof Date) return v.getTime();
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v === 'object' && v.seconds != null) return num(v.seconds) * 1000;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : 0;
}

/**
 * A period from its id 'YYYY-MM_YYYY-MM' (first and last month, at most 12).
 * @return {{id:string, from:string, to:string, firstDay:string, lastDay:string, months:number}|null}
 */
function period(id) {
  const m = /^(\d{4})-(\d{2})_(\d{4})-(\d{2})$/.exec(str(id));
  if (!m) return null;
  const [y1, m1, y2, m2] = m.slice(1).map(Number);
  if (m1 < 1 || m1 > 12 || m2 < 1 || m2 > 12) return null;
  const months = (y2 - y1) * 12 + (m2 - m1) + 1;
  if (months < 1 || months > 12) return null;
  const last = new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  return { id: str(id), from: `${m[1]}-${m[2]}`, to: `${m[3]}-${m[4]}`, firstDay: `${m[1]}-${m[2]}-01`, lastDay: `${m[3]}-${m[4]}-${String(last).padStart(2, '0')}`, months };
}

/** The two-month period before the one this day is in (Jan–Feb, Mar–Apr, …). */
function lastPeriod(today) {
  const [y, mo] = str(today).split('-').map(Number);
  const start = Math.floor((mo - 1) / 2) * 2 + 1; // this period's first month
  let fy = y, fm = start - 2;
  if (fm < 1) { fm += 12; fy--; }
  const pad = (n) => String(n).padStart(2, '0');
  return `${fy}-${pad(fm)}_${fy}-${pad(fm + 1)}`;
}

const inPeriod = (day, p) => !!day && day >= p.firstDay && day <= p.lastDay;

/** The tax group of a POS line: 'sales:10', 'service:8' or 'exempt'. */
function groupOf(category, rate) {
  const r = r2(rate);
  if (!(r > 0)) return 'exempt';
  return `${category === 'service' ? 'service' : 'sales'}:${r}`;
}

/** Taxable value and tax of one POS sale line. */
function lineTax(l) {
  const value = r2(num(l.lineTotal) - num(l.promoDiscount));
  return { group: groupOf(str(l.taxCategory) || 'sales', num(l.taxRate)), value, tax: r2(l.taxAmount) };
}

/** A sale without lines (older records): one line from its totals. */
function linesOf(s) {
  if (Array.isArray(s.lines) && s.lines.length) return s.lines;
  const tax = num(s.tax), base = r2(num(s.subtotal || s.total) - (s.subtotal ? 0 : tax));
  return [{ lineTotal: base, promoDiscount: 0, taxCategory: 'sales', taxRate: base > 0 && tax > 0 ? r2((tax / base) * 100) : 0, taxAmount: tax, qty: 1 }];
}

/**
 * RsPOS for the period: value and tax per group, refunds taken back.
 * @param {{sales: object[], refundSales?: object[], period: object, dayOf: (ms:number)=>string, linked?: boolean, error?: string}} p
 */
function posTax(p) {
  const res = { linked: p.linked !== false, error: str(p.error), sales: 0, refundCount: 0, groups: {} };
  if (!res.linked || res.error) return res;
  const g = (k) => (res.groups[k] = res.groups[k] || { value: 0, tax: 0, refundValue: 0, refundTax: 0 });
  const seen = new Set();
  for (const s of p.sales || []) {
    if (!s || !['completed', 'refunded'].includes(s.status) || !inPeriod(p.dayOf(ms(s.createdAt)), p.period)) continue;
    seen.add(s.id);
    res.sales++;
    for (const l of linesOf(s)) {
      const t = lineTax(l), x = g(t.group);
      x.value = r2(x.value + t.value); x.tax = r2(x.tax + t.tax);
    }
  }
  const once = new Set();
  for (const s of [...(p.sales || []), ...(p.refundSales || [])]) {
    if (!s || once.has(s.id)) continue;
    once.add(s.id);
    const lines = linesOf(s);
    const back = (l, share) => { const t = lineTax(l), x = g(t.group); x.refundValue = r2(x.refundValue + t.value * share); x.refundTax = r2(x.refundTax + t.tax * share); };
    if (Array.isArray(s.refunds) && s.refunds.length) {
      for (const rf of s.refunds) {
        if (!inPeriod(p.dayOf(ms(rf.at)), p.period)) continue;
        res.refundCount++;
        for (const rl of rf.lines || []) {
          const l = lines[rl.index];
          if (l && num(l.qty) > 0) back(l, Math.min(1, num(rl.qty) / num(l.qty)));
        }
      }
    } else if (s.status === 'refunded' && inPeriod(p.dayOf(ms(s.refundedAt)), p.period)) {
      res.refundCount++; // refunded the old way: the whole sale
      lines.forEach((l) => back(l, 1));
    }
  }
  for (const x of Object.values(res.groups)) { x.netValue = r2(x.value - x.refundValue); x.netTax = r2(x.tax - x.refundTax); }
  return res;
}

/**
 * ERP invoices and credit notes in the period, and orders delivered in it
 * without an invoice (by channel).
 * @param {{invoices: object[], creditNotes: object[], orders: object[], period: object, dayOf: (ms:number)=>string, channelOf: (o:object)=>string}} p
 */
function erpSales(p) {
  const inv = { count: 0, value: 0, sst: 0, withSst: 0, taxedValue: 0, valueNoSst: 0 };
  const invoicedOrders = new Set();
  for (const i of p.invoices || []) {
    if (!i) continue;
    if (i.orderId) invoicedOrders.add(str(i.orderId));
    if (['void', 'cancelled'].includes(i.status) || !inPeriod(str(i.date).slice(0, 10), p.period)) continue;
    inv.count++;
    inv.value = r2(inv.value + num(i.total));
    if (num(i.sst) > 0) { inv.withSst++; inv.sst = r2(inv.sst + num(i.sst)); inv.taxedValue = r2(inv.taxedValue + num(i.total) - num(i.sst)); }
    else inv.valueNoSst = r2(inv.valueNoSst + num(i.total));
  }
  // Credit notes against invoiced orders (a return on an order without an
  // invoice is already in that order's returnedTotal).
  const cn = { count: 0, value: 0, sst: 0 };
  for (const c of p.creditNotes || []) {
    if (!c || c.status === 'void' || !invoicedOrders.has(str(c.orderId))) continue;
    if (!inPeriod(str(c.date).slice(0, 10) || p.dayOf(ms(c.createdAt)), p.period)) continue;
    cn.count++; cn.value = r2(cn.value + num(c.amount)); cn.sst = r2(cn.sst + num(c.sst));
  }
  const orders = {};
  for (const o of p.orders || []) {
    if (!o || o.status !== 'Delivered' || o._deleted || invoicedOrders.has(str(o.id)) || o.invoiceId) continue;
    const day = p.dayOf(ms(o.deliveredAt)) || str(o.date).slice(0, 10);
    if (!inPeriod(day, p.period)) continue;
    const ch = p.channelOf(o);
    const x = orders[ch] = orders[ch] || { count: 0, value: 0 };
    x.count++;
    x.value = r2(x.value + Math.max(0, num(o.deliveredTotal != null ? o.deliveredTotal : o.total) - num(o.returnedTotal)) + require('./urgent-delivery').chargeOf(o));
  }
  return { invoices: inv, creditNotes: cn, orders };
}

const GROUP_LABEL = (k) => (k === 'exempt' ? 'Exempt / no tax' : `${k.startsWith('service') ? 'Service Tax' : 'Sales Tax'} ${k.split(':')[1]}%`);

/**
 * The report: per tax and rate, what was sold and the tax charged, plus
 * the sales with no SST, the totals for the return and what to check.
 */
function build({ period: p, pos, erp, company = {} }) {
  const lines = [];
  for (const [k, x] of Object.entries(pos.groups || {}).sort(([a], [b]) => (a === 'exempt') - (b === 'exempt') || a.localeCompare(b))) {
    lines.push({ source: 'POS', group: k, label: GROUP_LABEL(k), value: x.netValue, tax: x.netTax, gross: x.value, refunds: x.refundValue });
  }
  if (erp.invoices.withSst || erp.creditNotes.sst) {
    lines.push({ source: 'Invoices', group: 'sales:invoice', label: 'Sales Tax on ERP invoices', value: erp.invoices.taxedValue, tax: r2(erp.invoices.sst - erp.creditNotes.sst), gross: erp.invoices.taxedValue, refunds: 0 });
  }
  const sum = (f) => r2(lines.reduce((s, l) => s + (f(l) || 0), 0));
  const salesTax = sum((l) => (l.group.startsWith('sales') ? l.tax : 0));
  const serviceTax = sum((l) => (l.group.startsWith('service') ? l.tax : 0));
  const taxableValue = sum((l) => (l.group !== 'exempt' ? l.value : 0));
  const posExempt = sum((l) => (l.group === 'exempt' ? l.value : 0));
  const ordersNoSst = r2(Object.values(erp.orders).reduce((s, x) => s + x.value, 0));
  const invoicesNoSst = r2(erp.invoices.valueNoSst - erp.creditNotes.value);
  const checks = [];
  if (!pos.linked) checks.push('RsPOS is not linked: till sales are not included.');
  if (pos.error) checks.push(`RsPOS could not be read (${pos.error}): till sales are missing.`);
  if (!company.sstNo) checks.push('No SST registration number in Settings → Company.');
  if (salesTax + serviceTax > 0 && (ordersNoSst > 0 || (erp.invoices.count && !erp.invoices.withSst))) {
    checks.push('Wholesale invoices and orders carried no SST while the tills charged it. If those goods are taxable, the tax was not charged on them.');
  }
  if (erp.creditNotes.count && !erp.creditNotes.sst && erp.invoices.withSst) checks.push('Credit notes carry no SST: check whether tax should be adjusted for returns.');
  return {
    period: { id: p.id, from: p.from, to: p.to, firstDay: p.firstDay, lastDay: p.lastDay },
    company: { name: str(company.name), sstNo: str(company.sstNo), tin: str(company.tin) },
    lines,
    noSst: { posExempt, invoices: Math.max(0, invoicesNoSst), orders: erp.orders, ordersTotal: ordersNoSst },
    invoices: erp.invoices, creditNotes: erp.creditNotes,
    pos: { linked: pos.linked, error: pos.error, sales: pos.sales, refunds: pos.refundCount },
    totals: { salesTax, serviceTax, tax: r2(salesTax + serviceTax), taxableValue, exemptValue: r2(posExempt + Math.max(0, invoicesNoSst) + ordersNoSst) },
    checks,
  };
}

/** Rows for a spreadsheet: one per line, then the totals. */
function rows(rep) {
  const out = [['Source', 'Tax and rate', 'Sales (net of refunds)', 'Tax'], ...rep.lines.map((l) => [l.source, l.label, l.value, l.tax])];
  out.push(['Invoices', 'No SST charged', rep.noSst.invoices, 0]);
  for (const [ch, x] of Object.entries(rep.noSst.orders)) out.push(['Orders without invoice', `${ch} — no SST charged`, x.value, 0]);
  out.push(['', 'Sales Tax payable', null, rep.totals.salesTax], ['', 'Service Tax payable', null, rep.totals.serviceTax], ['', 'Total SST payable', null, rep.totals.tax]);
  return out;
}

module.exports = { ms, period, lastPeriod, inPeriod, groupOf, lineTax, posTax, erpSales, build, rows, GROUP_LABEL };
