// ═══════════════════════════════════════════════════════════════
// POS BOOKS — one journal per day for the RsPOS tills, so the ERP's books
// carry the outlet's money as well as its stock (the stock side is posted
// movement by movement, functions/rspos-link.js).
//
//   Till sales        Dr money per payment method   Cr 4000 Sales, Cr 2500 SST
//   Till refunds      Dr 4100 Sales returns, Dr 2500 SST   Cr money per method
//   Gift cards sold / topped up   Dr money          Cr 2600 owed (goodwill: Dr 6400)
//   Gift card cancelled           Dr 2600           Cr 4900 Other income
//   Layby deposit / payment       Dr money          Cr 2600
//   Layby cancelled               Dr 2600           Cr cash (refunded) / 4900 (kept)
//   Return without a receipt      Dr 4100           Cr cash / 2600 (store credit)
//   Payment on a POS account      Dr money          Cr 1150 POS customer accounts
//
// Money per method: cash → 1000, card / e-wallet / DuitNow / other → 1010,
// on account → 1150, gift card / store credit / layby → 2600. A gift card
// spent or a layby collected moves 2600 into sales on the day of the sale.
//
// Pure: index.js reads RsPOS and writes stsb_pos_books/{date}, which
// accounting.js posts as kind 'pos_day'. Tested in tests/pos-books.test.js.
// ═══════════════════════════════════════════════════════════════
'use strict';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(num(v) * 100) / 100;
const str = (v) => (v == null ? '' : String(v));
const ms = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : t && t._seconds ? t._seconds * 1000 : typeof t === 'string' ? Date.parse(t) || 0 : num(t));

const ACCOUNTS = {
  cash: 1000, bank: 1010, posCustomers: 1150, sst: 2500, owed: 2600,
  sales: 4000, returns: 4100, otherIncome: 4900, marketing: 6400,
};

/** The account a payment method lands in. */
function accountFor(method) {
  const m = str(method).trim().toLowerCase();
  if (m === 'cash' || m === 'tunai') return ACCOUNTS.cash;
  if (m === 'credit' || m === 'account') return ACCOUNTS.posCustomers;
  if (m === 'giftcard' || m === 'store_credit' || m === 'layby') return ACCOUNTS.owed;
  if (m === 'goodwill') return ACCOUNTS.marketing;
  return ACCOUNTS.bank;
}

/** What a sale took, per payment method (split payments per part). */
function paidByMethod(sale) {
  const out = {};
  const add = (m, v) => { const k = str(m).toLowerCase() || 'cash'; out[k] = r2((out[k] || 0) + num(v)); };
  if (sale.paymentMethod === 'split' && Array.isArray(sale.splits)) sale.splits.forEach((sp) => add(sp.method, sp.amount));
  else add(sale.paymentMethod || 'cash', sale.total);
  return out;
}

/**
 * The day's journal.
 * @param {object} p
 * @param {string} p.date YYYY-MM-DD
 * @param {(ms:number)=>string} p.dayOf local day of a time
 * @param {object[]} [p.sales] RsPOS sales made around the day
 * @param {object[]} [p.refundSales] RsPOS sales refunded around the day (any age)
 * @param {object[]} [p.giftMoves] giftCardMoves
 * @param {object[]} [p.laybys] laybys touched since the day
 * @param {object[]} [p.returns] noReceiptReturns
 * @param {object[]} [p.creditTx] creditTransactions
 * @return {{date: string, lines: {account:number, debit:number, credit:number}[], summary: object}}
 */
function dayBooks(p) {
  const { date, dayOf } = p;
  const onDay = (t) => !!t && dayOf(ms(t)) === date;
  const net = {}; // account → debit − credit
  const post = (dr, cr, amount) => {
    const a = r2(amount);
    if (!a) return;
    net[dr] = r2((net[dr] || 0) + a);
    net[cr] = r2((net[cr] || 0) - a);
  };
  const s = {
    sales: 0, salesValue: 0, salesTax: 0, refunds: 0, refundValue: 0,
    giftCardsSold: 0, giftCardsGoodwill: 0, giftCardsCancelled: 0,
    laybyTaken: 0, laybyRefunded: 0, laybyKept: 0,
    returnsNoReceipt: 0, accountPayments: 0, notPosted: [],
  };

  // Till sales made that day.
  const seen = new Set();
  for (const sale of p.sales || []) {
    if (!sale || !['completed', 'refunded'].includes(sale.status) || !onDay(sale.createdAt)) continue;
    seen.add(sale.id);
    const by = paidByMethod(sale);
    const paid = r2(Object.values(by).reduce((a, v) => a + v, 0));
    const tax = Math.min(r2(sale.tax), paid);
    for (const [m, v] of Object.entries(by)) post(accountFor(m), ACCOUNTS.sales, v);
    post(ACCOUNTS.sales, ACCOUNTS.sst, tax);
    s.sales++; s.salesValue = r2(s.salesValue + paid); s.salesTax = r2(s.salesTax + tax);
  }

  // Refunds handed back that day (also for older sales).
  const once = new Set();
  for (const sale of [...(p.sales || []), ...(p.refundSales || []).filter((x) => x && !seen.has(x.id))]) {
    if (!sale || once.has(sale.id)) continue;
    once.add(sale.id);
    const total = num(sale.total), tax = num(sale.tax);
    const back = (amount, byMethod) => {
      const a = r2(amount);
      if (!(a > 0)) return;
      const taxBack = total > 0 ? Math.min(a, r2((tax * a) / total)) : 0;
      const by = byMethod && Object.keys(byMethod).length ? byMethod : { [sale.paymentMethod === 'split' ? 'cash' : sale.paymentMethod || 'cash']: a };
      const sum = r2(Object.values(by).reduce((x, v) => x + num(v), 0));
      for (const [m, v] of Object.entries(by)) post(ACCOUNTS.returns, accountFor(m), v);
      // Whatever the methods don't cover (rounding) comes off cash.
      if (Math.abs(r2(a - sum)) >= 0.01) post(ACCOUNTS.returns, ACCOUNTS.cash, r2(a - sum));
      post(ACCOUNTS.sst, ACCOUNTS.returns, taxBack);
      s.refunds++; s.refundValue = r2(s.refundValue + a);
    };
    const list = Array.isArray(sale.refunds) ? sale.refunds : [];
    if (list.length) { for (const r of list) if (onDay(r.at)) back(r.amount, r.byMethod); }
    else if (sale.status === 'refunded' && onDay(sale.refundedAt)) back(total, paidByMethod(sale));
  }

  // Gift cards: sold, topped up, given, cancelled. A card issued as store
  // credit (a refund, a return, a cancelled layby) has no method: that money
  // is in the refund / return / layby above.
  for (const m of p.giftMoves || []) {
    if (!m || !onDay(m.createdAt)) continue;
    const a = Math.abs(r2(m.amount));
    if ((m.type === 'issue' || m.type === 'topup') && m.method) {
      post(accountFor(m.method), ACCOUNTS.owed, a);
      if (m.method === 'goodwill') s.giftCardsGoodwill = r2(s.giftCardsGoodwill + a);
      else s.giftCardsSold = r2(s.giftCardsSold + a);
    } else if (m.type === 'void') {
      post(ACCOUNTS.owed, ACCOUNTS.otherIncome, a);
      s.giftCardsCancelled = r2(s.giftCardsCancelled + a);
    }
  }

  // Layby: money taken that day, and laybys cancelled that day.
  for (const l of p.laybys || []) {
    if (!l) continue;
    for (const pay of l.payments || []) {
      if (!onDay(pay.at)) continue;
      post(accountFor(pay.method), ACCOUNTS.owed, pay.amount);
      s.laybyTaken = r2(s.laybyTaken + r2(pay.amount));
    }
    if (l.status === 'cancelled' && onDay(l.cancelledAt)) {
      const paid = r2((l.payments || []).reduce((a, x) => a + num(x.amount), 0));
      if (l.refund === 'cash') { post(ACCOUNTS.owed, ACCOUNTS.cash, num(l.refundAmount) || paid); s.laybyRefunded = r2(s.laybyRefunded + (num(l.refundAmount) || paid)); }
      else if (l.refund === 'keep') { post(ACCOUNTS.owed, ACCOUNTS.otherIncome, paid); s.laybyKept = r2(s.laybyKept + paid); }
      // store_credit: still owed, now on a card (2600 either way).
    }
  }

  // Returns without a receipt.
  for (const r of p.returns || []) {
    if (!r || !onDay(r.createdAt)) continue;
    post(ACCOUNTS.returns, r.method === 'store_credit' ? ACCOUNTS.owed : ACCOUNTS.cash, r.amount);
    s.returnsNoReceipt = r2(s.returnsNoReceipt + r2(r.amount));
  }

  // Payments on POS customer accounts. Manual adjustments are not posted
  // (their reason decides the account): listed for the accountant instead.
  for (const t of p.creditTx || []) {
    if (!t || !onDay(t.createdAt)) continue;
    if (t.kind === 'payment') { post(accountFor(t.method || 'cash'), ACCOUNTS.posCustomers, t.amount); s.accountPayments = r2(s.accountPayments + r2(t.amount)); }
    else s.notPosted.push({ what: 'POS account adjustment', customer: str(t.customerName), amount: r2(t.amount), reason: str(t.reason).slice(0, 120) });
  }

  const lines = Object.keys(net).map(Number).sort((a, b) => a - b)
    .filter((a) => Math.abs(net[a]) >= 0.005)
    .map((a) => ({ account: a, debit: net[a] > 0 ? net[a] : 0, credit: net[a] < 0 ? -net[a] : 0 }));
  s.cashIn = r2(net[ACCOUNTS.cash] || 0);
  s.owedChange = r2(-(net[ACCOUNTS.owed] || 0));
  return { date, lines, summary: s };
}

/** True when the lines balance. */
const balanced = (lines) => Math.abs((lines || []).reduce((a, l) => a + num(l.debit) - num(l.credit), 0)) < 0.005;

module.exports = { ACCOUNTS, accountFor, paidByMethod, dayBooks, balanced };
