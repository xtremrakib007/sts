// ═══════════════ FX — supplier bills in a foreign currency ═══════════════
// The books are kept in the company's own currency (LOC.currency). A bill
// from a supplier who invoices in another currency keeps the supplier's
// amount (fxTotal), the rate on the bill date (fxRate: home per 1 unit) and
// its value at home (total = fxTotal × fxRate), which everything else uses.
// A payment in that currency is made at the rate on the payment day:
//   amount     — what it clears of the bill, at the bill's rate (home)
//   cashAmount — the money that leaves the bank (home)
//   fxGainLoss — amount − cashAmount: + gain, − loss (account 6980)
// Rates are kept in stsb_fx_rates (one per currency and day).
// Sales invoices to a customer billed in another currency (stsb_config/
// customerCurrencies) are priced at home as usual and carry the customer's
// currency, the rate on the invoice date and the amount in that currency
// (fxTotal = total ÷ rate). A payment in that currency at the day's rate:
//   amount     — what it clears of the invoice, at the invoice's rate (home)
//   cashAmount — the money received (home)
//   fxGainLoss — cashAmount − amount: + gain, − loss (account 6980)
// Shared by the ERP portal (/vendor/fx.js), the functions (functions/fx.js,
// an exact copy) and tests/fx.test.js.
(function (root) {
  'use strict';
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const r6 = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);

  // Currencies a supplier may invoice in (ISO 4217).
  const CURRENCIES = {
    USD: 'US dollar', EUR: 'Euro', GBP: 'British pound', CNY: 'Chinese yuan', JPY: 'Japanese yen', SGD: 'Singapore dollar',
    MYR: 'Malaysian ringgit', IDR: 'Indonesian rupiah', THB: 'Thai baht', VND: 'Vietnamese dong', PHP: 'Philippine peso',
    INR: 'Indian rupee', BDT: 'Bangladeshi taka', PKR: 'Pakistani rupee', NPR: 'Nepalese rupee', LKR: 'Sri Lankan rupee',
    AUD: 'Australian dollar', NZD: 'New Zealand dollar', HKD: 'Hong Kong dollar', TWD: 'Taiwan dollar', KRW: 'South Korean won',
    AED: 'UAE dirham', SAR: 'Saudi riyal', QAR: 'Qatari riyal', CHF: 'Swiss franc', CAD: 'Canadian dollar',
  };
  const ACCOUNT = 6980; // Foreign exchange gains & losses
  const isCode = (c) => typeof c === 'string' && Object.prototype.hasOwnProperty.call(CURRENCIES, c);
  const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);

  /** Is this a foreign-currency bill or payment (for a company whose currency is `home`)? */
  const foreign = (d, home) => !!(d && d.currency && d.currency !== home);

  /** Home value of a foreign amount. */
  const toHome = (amount, rate) => r2(num(amount) * num(rate));

  /** A rate is home per 1 unit: positive, finite, not absurd. */
  function rateProblem(rate) {
    const r = Number(rate);
    if (!Number.isFinite(r) || r <= 0) return 'Enter the exchange rate';
    if (r > 1e6) return 'That rate is too large';
    return '';
  }

  /** Doc id of a rate: 'USD_2026-12-20'. */
  const rateId = (currency, date) => `${currency}_${date}`;

  /**
   * The rate to use for a currency on a day: the latest one on or before it.
   * @param {Array<{currency,date,rate}>} rates
   * @returns {{rate:number,date:string}|null}
   */
  function rateOn(rates, currency, date) {
    let best = null;
    for (const r of rates || []) {
      if (!r || r.currency !== currency || !isDay(r.date) || !(num(r.rate) > 0)) continue;
      if (date && r.date > date) continue;
      if (!best || r.date > best.date) best = { rate: num(r.rate), date: r.date };
    }
    return best;
  }

  /** A new bill's money fields from the supplier's amount and the rate. */
  function billFields(currency, fxTotal, rate) {
    const t = r2(fxTotal), x = r6(rate);
    return { currency, fxTotal: t, fxRate: x, total: toHome(t, x) };
  }

  /** A new sales invoice's currency fields: the home total in the customer's currency. */
  function invoiceFields(total, currency, rate) {
    const x = r6(rate);
    return { currency, fxRate: x, fxTotal: r2(num(total) / x) };
  }

  /** Receiving `fxAmount` of a foreign invoice at `rate` (gain when we receive more than it is worth in the books). */
  function receipt(inv, fxAmount, rate) {
    const p = payment(inv, fxAmount, rate);
    return p.error ? p : { ...p, fxGainLoss: r2(p.cashAmount - p.amount) };
  }

  /** The currency a customer (outlet) is billed in, '' for our own. */
  function customerCurrency(cfg, outletId, home) {
    const c = cfg && cfg.map && outletId ? cfg.map[outletId] : '';
    return isCode(c) && c !== home ? c : '';
  }

  /** What is still owed on a foreign bill, in its currency. */
  function fxBalance(bill) {
    if (!bill || !num(bill.fxRate)) return 0;
    const bal = num(bill.balance !== undefined ? bill.balance : bill.total);
    if (bal <= 0.005) return 0;
    if (Math.abs(bal - num(bill.total)) <= 0.005) return r2(bill.fxTotal); // nothing paid yet: exactly the bill
    return r2(bal / num(bill.fxRate));
  }

  /**
   * Paying `fxAmount` of a foreign bill at `payRate`.
   * @returns {{amount:number, cashAmount:number, fxGainLoss:number, error:string}}
   *   amount: cleared from the bill (home, at the bill's rate); cashAmount: money out (home)
   */
  function payment(bill, fxAmount, payRate) {
    const out = { amount: 0, cashAmount: 0, fxGainLoss: 0, error: '' };
    const owed = fxBalance(bill), a = r2(fxAmount);
    const rp = rateProblem(payRate);
    if (rp) return { ...out, error: rp };
    if (!(a > 0)) return { ...out, error: 'Enter the amount' };
    if (a - owed > 0.005) return { ...out, error: `More than the bill's balance (${bill.currency} ${owed.toFixed(2)})` };
    // Paying it off: clear exactly what is left, so no cents stay behind.
    const amount = Math.abs(a - owed) <= 0.005 ? r2(bill.balance) : Math.min(r2(bill.balance), toHome(a, bill.fxRate));
    const cashAmount = toHome(a, payRate);
    return { amount, cashAmount, fxGainLoss: r2(amount - cashAmount), error: '' };
  }

  /**
   * What the foreign bills still owed are worth at today's rates (not posted:
   * a working paper for month-end).
   * @param {Array<{id,v}>} bills
   * @param {Array} rates
   * @param {string} asAt 'YYYY-MM-DD'
   */
  function revaluation(bills, rates, asAt, home, o) {
    const owedToUs = !!(o && o.receivable); // customer invoices: a higher rate is a gain
    const rows = [];
    const byCur = {};
    for (const { id, v } of bills || []) {
      if (!foreign(v, home) || v.status === 'void' || (v.approval && ['pending', 'rejected'].includes(v.approval.status))) continue;
      const fx = fxBalance(v);
      if (fx <= 0.005) continue;
      const now = rateOn(rates, v.currency, asAt);
      const booked = r2(v.balance !== undefined ? v.balance : v.total);
      const today = now ? toHome(fx, now.rate) : null;
      // We owe more at home when the rate goes up: a loss (negative);
      // a customer owes us more: a gain.
      const diff = today === null ? null : r2(owedToUs ? today - booked : booked - today);
      rows.push({ id, billNo: v.billNo || v.invoiceNo || id, supplierName: v.supplierName || v.customer || '', currency: v.currency, fxBalance: fx, billRate: num(v.fxRate),
        booked, rate: now ? now.rate : null, rateDate: now ? now.date : '', today, diff });
      const c = byCur[v.currency] = byCur[v.currency] || { currency: v.currency, fxBalance: 0, booked: 0, today: 0, diff: 0, missing: 0 };
      c.fxBalance = r2(c.fxBalance + fx); c.booked = r2(c.booked + booked);
      if (today === null) c.missing++; else { c.today = r2(c.today + today); c.diff = r2(c.diff + diff); }
    }
    const total = r2(Object.values(byCur).reduce((t, c) => t + c.diff, 0));
    return { rows: rows.sort((a, b) => a.currency.localeCompare(b.currency) || String(a.billNo).localeCompare(String(b.billNo))), byCurrency: Object.values(byCur), total };
  }

  /** A rate to save: { currency, date, rate, by, byName, at }, or throws. */
  function rateDoc(currency, date, rate, home, who) {
    if (!isCode(currency)) throw new Error('Choose the currency');
    if (currency === home) throw new Error(`${currency} is the company's own currency`);
    if (!isDay(date)) throw new Error('Choose the date');
    const p = rateProblem(rate);
    if (p) throw new Error(p);
    return { currency, date, rate: r6(rate), by: who.uid, byName: who.name || '', at: who.at };
  }

  const api = { CURRENCIES, ACCOUNT, isCode, foreign, toHome, rateProblem, rateId, rateOn, billFields, invoiceFields, receipt, customerCurrency, fxBalance, payment, revaluation, rateDoc };
  root.FX = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
