// ═══════════════════════════════════════════════════════════════
// Customer portal: what one outlet sees on its private link
// (https://sales.stfreshmart.my/customer?t=TOKEN). Pure logic, tested in
// tests/customer-portal.test.js; the HTTP function is in index.js.
//
// The outlet's portalToken (random, 32 hex characters) is the only key:
// nothing is returned without it, and only that outlet's own orders,
// payments and balance are returned.
// ═══════════════════════════════════════════════════════════════
const FB = require('./delivery-feedback');
const URG = require('./urgent-delivery');
const n = (v) => Number(v) || 0;
const r2 = (v) => Math.round(v * 100) / 100;

const TOKEN_RE = /^[a-f0-9]{32}$/;
const isValidToken = (t) => typeof t === 'string' && TOKEN_RE.test(t);

// Delivered value less returns (same as dues and the Sales App).
// Plus an urgent delivery charge the customer agreed to (functions/urgent-delivery.js).
const orderValue = (o) => Math.max(0, (o.deliveredTotal != null ? n(o.deliveredTotal) : n(o.total)) - n(o.returnedTotal)) + URG.chargeOf(o);
const dayOf = (o) => o.date || (typeof o.createdAt === 'string' ? o.createdAt.slice(0, 10) :
  o.createdAt && o.createdAt.toDate ? require('./countries').LOC.dayStr(o.createdAt.toDate()) : ''); // the company's date date

// Delivery progress shown as steps: Received → Confirmed → Packing → On the way → Delivered.
const STATUS_STEP = {
  'Pending': 0, 'Confirmed': 1, 'Assigned': 2, 'In Transit': 3, 'Failed': 3, 'Delivered': 4,
};

/**
 * Some outlets have their address saved twice ("A, B, A, B"): show it once.
 * @param {string} a
 * @return {string}
 */
function cleanAddress(a) {
  const s = String(a || '').replace(/\s+/g, ' ').replace(/\s*,(\s*,)+/g, ',').trim().replace(/^,|,$/g, '').trim();
  const parts = s.split(/\s*,\s*/);
  for (let n = 1; n <= parts.length / 2; n++) {
    if (parts.length % n) continue;
    const head = parts.slice(0, n).join(', ').toLowerCase();
    let rep = true;
    for (let i = n; i < parts.length; i += n) if (parts.slice(i, i + n).join(', ').toLowerCase() !== head) { rep = false; break; }
    if (rep && parts.length > n) return parts.slice(0, n).join(', ');
  }
  return s;
}

const STATUS_TEXT = {
  'Pending': 'Received', 'Confirmed': 'Confirmed', 'Assigned': 'Preparing for delivery',
  'In Transit': 'On the way', 'Delivered': 'Delivered', 'Failed': 'Delivery missed — will be rescheduled',
  'Cancelled': 'Cancelled',
};

/**
 * Builds the outlet's statement: orders newest first with what each still
 * owes (payments tied to an order go to it first, the rest to the opening
 * balance and the oldest orders), payments, and the balance.
 * @param {object} p
 * @param {object} p.outlet
 * @param {object[]} p.orders
 * @param {object[]} p.collections
 * @param {object} [p.company]
 * @param {object} [p.salesman] The outlet's salesman ({name, phone}).
 * @return {object}
 */
// "Order again" (customer.html): the website's quick order page with an
// order's lines filled in (?lines=). One line per product and unit:
// "CODE<tab>qty<tab>c" (cartons) or "…<tab>p" (pieces). The website reads this
// exact form (stfreshmart src/lib/quick-order.ts readReorder) and checks the
// products, prices and stock as usual. The code is the website's product id
// (shop-sync.js shopSku), else the product name.
function reorderLines(items) {
  const out = [];
  for (const it of items || []) {
    const code = it.sku || it.pid ? require('./shop-sync').shopSku({sku: it.sku, id: it.pid}) : String(it.name || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    if (!code) continue;
    const hasSplit = it.ctnQty != null || it.pcsQty != null;
    const ctn = hasSplit ? Math.max(0, Math.floor(n(it.ctnQty))) : 0;
    const pcs = hasSplit ? Math.max(0, Math.floor(n(it.pcsQty))) : Math.max(0, Math.floor(n(it.qty)));
    if (ctn) out.push(`${code}\t${ctn}\tc`);
    if (pcs) out.push(`${code}\t${pcs}\tp`);
  }
  return out.slice(0, 80).join('\n');
}

/** The website's address for "Order again" links: https only, no trailing slash. */
const cleanShopUrl = (u) => (/^https:\/\/[A-Za-z0-9.-]+(\/[^\s"'<>]*)?$/.test(String(u || '')) ? String(u).replace(/\/+$/, '') : '');

// feedback: { orderDocId: rating } the outlet already gave (functions/delivery-feedback.js).
function buildCustomerPortal({outlet, orders, collections, company = {}, salesman = null, shopUrl = '', feedback = {}, signed = null, nowMs = Date.now()}) {
  const live = orders.filter((o) => o.status !== 'Cancelled' && !o.appDeleted)
    .sort((a, b) => String(dayOf(a)).localeCompare(String(dayOf(b))));
  const opening = outlet.balanceStatus === 'approved' ? n(outlet.openingBalance) : 0;
  const lines = live.map((o) => ({o, amount: r2(orderValue(o)), paid: 0}));
  if (opening > 0) lines.unshift({opening: true, amount: r2(opening), paid: 0});
  // A payment the ERP rejected or voided does not count (js/payment-controls.js).
  const counted = (c) => !!c && !c._deleted && !['rejected', 'void'].includes(String(c.erpStatus || c.status || ''))
    // A QR payment still being checked is not paid yet.
    && !(c.awaitConfirm === true && String(c.erpStatus || c.status || '') !== 'accepted');
  // Bad debt written off with approval (js/write-offs.js) clears the oldest bills.
  const writtenOff = Math.max(0, n(outlet.writtenOff));
  let free = 0;
  for (const c of collections) {
    const amt = n(c.amount);
    if (amt <= 0 || !counted(c)) continue;
    const ln = c.orderId && lines.find((l) => l.o && (l.o.id === c.orderId || l.o._docId === c.orderId));
    if (ln) {
      const take = Math.min(amt, ln.amount - ln.paid); ln.paid += take; free += amt - take;
    } else free += amt;
  }
  free += writtenOff;
  for (const ln of lines) {
    if (free <= 0) break;
    const take = Math.min(free, ln.amount - ln.paid); ln.paid += take; free -= take;
  }
  const byOrder = new Map(lines.filter((l) => l.o).map((l) => [l.o, l]));
  const sales = r2(live.reduce((s, o) => s + orderValue(o), 0));
  const paid = r2(collections.filter(counted).reduce((s, c) => s + n(c.amount), 0));
  return {
    outlet: {name: outlet.name || '', address: cleanAddress(outlet.address), route: outlet.route || ''},
    company: {
      name: company.name || 'Sairah Trading Sdn Bhd', phone: company.phone || '',
      // Only a hosted image or a small embedded one (keeps the reply light).
      logo: typeof company.logo === 'string' && (company.logo.startsWith('https://') || company.logo.length < 200000) ? company.logo : '',
    },
    salesman: salesman && (salesman.name || salesman.phone) ?
      {name: String(salesman.name || '').split(' ')[0], phone: String(salesman.phone || '')} : null,
    updatedAt: new Date().toISOString(),
    shopUrl: cleanShopUrl(shopUrl),
    balance: r2(Math.max(0, sales + opening - paid - writtenOff)),
    credit: r2(free),
    writtenOff: r2(writtenOff),
    opening: r2(opening),
    orders: [...orders].filter((o) => !o.appDeleted)
      .sort((a, b) => String(dayOf(b)).localeCompare(String(dayOf(a)))).slice(0, 50)
      .map((o) => {
        const ln = byOrder.get(o);
        return {
          number: o.invoiceNo || o.id || '', date: dayOf(o), status: STATUS_TEXT[o.status] || o.status || '',
          step: STATUS_STEP[o.status] != null ? STATUS_STEP[o.status] : -1,
          failed: o.status === 'Failed', partial: !!o.partial,
          cancelled: o.status === 'Cancelled', total: r2(orderValue(o)),
          // The driver's delivery photo, fetched on its own (?pod=).
          pod: o.hasProof === true && !!o._docId ? String(o._docId) : '',
          // The invoice copy with the customer's chop and signature (?signed=).
          signed: !!o._docId && !!signed && signed.has(String(o._docId)) ? String(o._docId) : '',
          // Rate the delivery or report a problem (&rate=): rated: the stars given.
          rate: o._docId && (feedback[o._docId] || FB.canRate(o, nowMs)) ? {id: String(o._docId), rated: n(feedback[o._docId])} : null,
          // ⚡ Urgent delivery: where it is, and the charge to agree to (&urgent=).
          urgent: o._docId && URG.isUrgent(o) && o.status !== 'Cancelled' ? {id: String(o._docId), state: URG.stateOf(o), charge: r2(n(o.urgentCharge)),
            neededBy: String(o.urgentNeededBy || ''), transporter: URG.stateOf(o) === 'sent' ? String(o.urgentVehicle || '') : ''} : null,
          due: ln ? r2(ln.amount - ln.paid) : 0,
          reorder: reorderLines(o.items || o.deliveredItems || []),
          items: (o.deliveredItems || o.items || []).slice(0, 40).map((it) => ({
            name: it.name || '', qty: n(it.qty), display: it.qtyDisplay || '',
            amount: r2(it._lineTotal != null ? n(it._lineTotal) : n(it.qty) * n(it.price)),
          })),
        };
      }),
    payments: [...collections].filter(counted)
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || ''))).slice(0, 50)
      .map((c) => ({date: c.date || '', amount: r2(n(c.amount)), method: c.mode || c.method || '',
        // Its receipt (?rcpt=), for payments recorded by staff.
        receipt: /^[A-Za-z0-9_-]{1,128}$/.test(String(c._docId || '')) ? String(c._docId) : ''})),
  };
}

module.exports = {isValidToken, buildCustomerPortal, reorderLines, cleanShopUrl, orderValue, cleanAddress, STATUS_TEXT, STATUS_STEP};
