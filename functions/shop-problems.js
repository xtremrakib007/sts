// ═══════════════════════════════════════════════════════════════
// Problems customers report on delivered online-shop orders (the shop's
// Track your order → Report a problem, stfreshmart functions/order-problems.js).
//
//   shop orderProblems (status new)  → fetched with the shop's extras every
//     2 minutes into stsb_shop_problems (status open); the shop copy becomes
//     received.
//   An ERP admin accepts or turns it down (ERP → Returns):
//     credit   → a return (stsb_returns SP-<id>, goods written off) for a
//                second admin to approve; its credit note settles it.
//     replace  → a free replacement order (orders/shop_rp_<id>) on the
//                customer's account, delivered like any order.
//   Every step is copied back to the shop and the customer hears on WhatsApp.
//
// Pure logic, tested in tests/shop-problems.test.js; index.js does the I/O.
// ═══════════════════════════════════════════════════════════════
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(n(v) * 100) / 100;
const str = (v) => (v == null ? '' : String(v)).trim();
// Firestore rejects undefined values.
const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const REASONS = {
  damaged: 'Damaged', missing: 'Missing', wrong: 'Wrong item',
  expired: 'Expired or close to expiry', short: 'Fewer than ordered', quality: 'Poor quality',
};

/**
 * The ERP copy of a shop report.
 * @param {object} p shop orderProblems doc
 * @param {string} id
 * @param {string} nowIso
 * @return {object}
 */
function erpProblemDoc(p, id, nowIso) {
  const c = p.customer || {};
  return {
    shopProblemId: str(id),
    shopOrderId: str(p.orderId),
    orderRef: str(p.orderRef).slice(0, 20),
    // The Sales App / ERP order number (WEB-…).
    erpOrderId: str(p.erpOrderId || p.orderRef).slice(0, 40),
    customer: { name: str(c.name).slice(0, 120), phone: str(c.phone).slice(0, 30) },
    lines: (Array.isArray(p.lines) ? p.lines : []).slice(0, 60).map((l) => ({
      sku: str(l.sku).slice(0, 100), name: str(l.name).slice(0, 200), unit: str(l.unit).slice(0, 30),
      byCarton: l.byCarton === true, qty: n(l.qty), pieces: n(l.pieces) || n(l.qty),
      price: r2(l.price), reason: REASONS[l.reason] ? l.reason : 'damaged',
    })),
    resolution: p.resolution === 'replace' ? 'replace' : 'refund',
    note: str(p.note).slice(0, 500),
    photos: (Array.isArray(p.photos) ? p.photos : []).slice(0, 3)
      .map((x) => str(x && x.url)).filter((u) => /^https:\/\//.test(u)),
    value: r2(p.value),
    status: 'open',
    receivedAt: nowIso,
  };
}

/** The shop's key for an ERP order line (see shop-sync shopSku). */
function lineSku(it) {
  const sku = str(it.sku).toUpperCase().replace(/[^A-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
  return sku || ('ERP-' + str(it.productId).toUpperCase().replace(/[^A-Z0-9._-]/g, '-'));
}

/**
 * Return lines for a credit: each reported product on the ERP order, in
 * pieces, written off (nothing comes back into stock).
 * @param {object} problem stsb_shop_problems doc
 * @param {object} order stsb_orders doc
 * @return {{lines?: object[], error?: string}}
 */
function returnLines(problem, order) {
  if (!order) return { error: 'The order is not in the ERP.' };
  const items = Array.isArray(order.items) ? order.items : [];
  const want = {};
  for (const l of problem.lines || []) {
    const i = items.findIndex((it) => lineSku(it) === str(l.sku).toUpperCase());
    // Matched by name when the SKU changed since.
    const at = i >= 0 ? i : items.findIndex((it) => str(it.name).toLowerCase() === str(l.name).toLowerCase());
    if (at < 0) return { error: `${l.name || l.sku} is not on order ${order.orderId || problem.erpOrderId}.` };
    want[at] = n(want[at]) + n(l.pieces || l.qty);
  }
  const lines = Object.entries(want).map(([line, qty]) => ({ line: Number(line), qty, condition: 'damaged' }));
  return lines.length ? { lines } : { error: 'Nothing to credit.' };
}

/** The reason on the return and credit note. */
function returnReason(problem) {
  const what = (problem.lines || []).map((l) => `${l.name} ${n(l.qty)} ${l.unit}: ${REASONS[l.reason] || l.reason}`).join('; ');
  return `Online shop problem report ${problem.orderRef}: ${what}${problem.note ? ' — ' + problem.note : ''}`.slice(0, 500);
}

/**
 * The free replacement: a Sales App order on the same customer, address and
 * rep as the original, with the reported items at no charge (in pieces, as
 * the original lines), confirmed, no delivery day yet (the office plans it).
 * @param {object} p
 * @param {object} p.appOrder the original Sales App order (orders/shop_<id>)
 * @param {object} p.problem stsb_shop_problems doc
 * @param {string} p.problemId
 * @param {{line: number, qty: number}[]} p.lines from returnLines
 * @param {{uid: string, name: string}} p.by who accepted it
 * @param {string} p.day the company's calendar day (YYYY-MM-DD)
 * @param {string} p.nowIso
 * @return {object}
 */
function replacementAppOrder({ appOrder, problem, problemId, lines, by, day, nowIso }) {
  const o = appOrder || {};
  const items = lines.map((l) => {
    const it = (o.items || [])[l.line] || {};
    return clean({
      pid: it.pid || it.productId || '', name: it.name || '', sku: it.sku || '',
      qty: n(l.qty), pcsQty: n(l.qty), ctnQty: 0, ctnSize: n(it.ctnSize) || 1,
      unit: it.unit || 'pcs', price: 0, ctnPrice: 0, _lineTotal: 0, freeReplacement: true,
    });
  });
  return clean({
    id: replacementId(problemId),
    source: 'shop_replacement',
    // Not shopOrderId: that would copy this order's status onto the original shop order.
    replacementForShopOrderId: o.shopOrderId || problem.shopOrderId || '',
    shopProblemId: problemId,
    replacementFor: o.id || problem.erpOrderId,
    outletId: o.outletId || '',
    outletName: o.outletName || '',
    zoneId: o.zoneId || undefined,
    customer: o.customer || problem.customer || {},
    deliveryMethod: o.deliveryMethod || '',
    deliveryAddress: o.deliveryAddress || '',
    items,
    requestedItems: [],
    subtotal: 0,
    total: 0,
    payTerms: o.payTerms || 'COD',
    date: day,
    status: 'Confirmed',
    notes: [`Free replacement for ${o.id || problem.erpOrderId} (online shop problem report)`,
      returnReason(problem), o.customer && o.customer.phone ? `Phone: ${o.customer.phone}` : ''].filter(Boolean).join(' · ').slice(0, 900),
    outletRepId: o.outletRepId || undefined,
    outletRepName: o.outletRepName || undefined,
    createdBy: '', createdByName: 'Online shop', repName: 'Online shop',
    approvedBy: by.uid || '', approvedByName: by.name || '', approvedAt: nowIso,
    erpSynced: false, erpHeld: false, creditHold: null, discount: null,
  });
}

/** The replacement order's number. */
const replacementId = (problemId) => 'RPL-' + str(problemId).slice(0, 10).toUpperCase();

/**
 * What the shop copy should show for the ERP's state, or null when the
 * same as now.
 * @param {object} p stsb_shop_problems doc
 * @param {object} cur the shop doc
 * @return {object|null}
 */
function shopPatch(p, cur = {}) {
  const status = { open: 'received', accepted: 'accepted', done: 'done', rejected: 'rejected' }[p.status];
  if (!status) return null;
  const patch = { status };
  if (p.status === 'rejected') patch.decisionNote = str(p.decisionNote).slice(0, 300) || 'We could not accept this report.';
  else if (p.decisionNote) patch.decisionNote = str(p.decisionNote).slice(0, 300);
  if (p.creditNoteNo) { patch.creditNoteNo = str(p.creditNoteNo); patch.creditAmount = r2(p.creditAmount); }
  if (p.replacementOrderNo) patch.replacementOrderNo = str(p.replacementOrderNo);
  const same = Object.entries(patch).every(([k, v]) => cur[k] === v);
  return same ? null : patch;
}

/**
 * The WhatsApp text for the customer, or '' for none.
 * @param {object} p stsb_shop_problems doc (after)
 * @param {string} company
 * @param {function(number): string} money the company's money format (LOC.money)
 * @return {string}
 */
function customerMessage(p, company, money = (v) => 'RM ' + r2(v).toFixed(2)) {
  const hi = `${company || 'We'}: about your problem report for order ${p.orderRef}.`;
  if (p.status === 'done' && p.creditNoteNo)
    return `${hi} We credited ${money(r2(p.creditAmount))} to your account (credit note ${p.creditNoteNo}). Sorry for the trouble.`;
  if (p.status === 'done' && p.replacementOrderNo)
    return `${hi} We are sending replacements at no charge (order ${p.replacementOrderNo}). We will let you know the delivery day. Sorry for the trouble.`;
  if (p.status === 'rejected')
    return `${hi} We could not accept it: ${str(p.decisionNote) || 'please contact us for details'}. Reply here if you have questions.`;
  return '';
}

/**
 * The problem's state after its return changed (approved and posted,
 * turned down, failed), or null.
 * @param {object} ret stsb_returns doc
 * @return {object|null}
 */
function fromReturn(ret) {
  if (ret.status === 'posted' && ret.creditNoteNo)
    return { status: 'done', creditNoteNo: ret.creditNoteNo, creditAmount: r2(ret.amount) };
  if (ret.status === 'rejected')
    return { status: 'rejected', decisionNote: str(ret.decisionNote) || 'The credit was not approved.' };
  if (ret.status === 'failed') return { error: str(ret.error) || 'The credit could not be made.' };
  return null;
}

module.exports = {
  REASONS, erpProblemDoc, lineSku, returnLines, returnReason, replacementAppOrder, replacementId,
  shopPatch, customerMessage, fromReturn,
};
