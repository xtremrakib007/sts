// ═══════════════ MONEY IN THE BANK → WHICH OUTLET PAID ═══════════════
// Bank statement lines with money in that nobody recorded (js/bank-import.js
// leaves them open) are matched to the outlet that most likely paid:
//   • an invoice number in the description or reference   +60
//   • the outlet's name in the description                 up to +50
//   • the outlet's phone number in it                      +30
//   • the amount is one open bill of the outlet            +25
//     or its oldest bills together                         +20
//     or no more than it owes                              +5  (more: −20)
// "Sure" is 70 or more with a clear lead over the next outlet; those can be
// recorded together. The rest are listed with the best guesses for Finance
// to pick, or left. Recording makes a normal bank-transfer payment for the
// outlet (stsb_collections, allocated to its bills as usual) with the bank
// reference, so the bank page then ticks the line by itself.
// ERP → 🏦 Bank deposits (/vendor/bank-match.js); tests/bank-match.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BankMatch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const cents = (v) => Math.round(num(v) * 100);
  const str = (v) => (v == null ? '' : String(v));
  const up = (s) => str(s).toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
  const digits = (s) => str(s).replace(/\D/g, '');
  // Words that say nothing about who it is.
  const NOISE = new Set(['SDN', 'BHD', 'ENTERPRISE', 'ENT', 'TRADING', 'KEDAI', 'RESTORAN', 'RESTAURANT', 'CAFE', 'STORE', 'MART', 'MINI', 'MARKET', 'THE', 'AND', 'DAN',
    'CO', 'COMPANY', 'PLT', 'BIN', 'BINTI', 'A/L', 'A/P', 'TRANSFER', 'TRF', 'IBG', 'GIRO', 'DUITNOW', 'FPX', 'INSTANT', 'PAYMENT', 'FROM', 'CR', 'DR', 'FUND', 'INTERBANK', 'ONLINE']);
  const SURE = 70, LEAD = 25, MIN = 30;

  const words = (s) => up(s).split(' ').filter((w) => w.length >= 3 && !NOISE.has(w) && !/^\d+$/.test(w));

  /** Open bills per outlet, oldest first: outletId → [{id, invoiceNo, date, balance}]. */
  function openBills(invoices) {
    const by = {};
    for (const v of invoices || []) {
      if (!v || !v.outletId || !(num(v.balance) > 0.005)) continue;
      (by[v.outletId] = by[v.outletId] || []).push({ id: v.id, invoiceNo: str(v.invoiceNo || v.id), date: str(v.date || v.invoiceDate), balance: num(v.balance) });
    }
    Object.values(by).forEach((l) => l.sort((a, b) => a.date.localeCompare(b.date) || a.invoiceNo.localeCompare(b.invoiceNo)));
    return by;
  }

  /** How well one outlet fits one line: { score, why: [] , bills: [invoiceId] } */
  function fit(line, outlet, bills) {
    const text = up(`${line.desc} ${line.ref}`), flat = text.replace(/ /g, ''), ds = digits(`${line.desc} ${line.ref}`);
    const amt = cents(line.amount);
    let score = 0; const why = []; let pick = [];
    const inv = (bills || []).find((b) => { const n = up(b.invoiceNo).replace(/ /g, ''); return n.length >= 4 && flat.includes(n); });
    if (inv) { score += 60; why.push(`Bill ${inv.invoiceNo} in the reference`); pick = [inv.id]; }
    const nm = [...new Set([...words(outlet.name), ...words(outlet.company)])];
    if (nm.length) {
      const hit = nm.filter((w) => text.split(' ').includes(w)).length;
      const part = Math.round((50 * hit) / nm.length);
      if (part >= 15) { score += part; why.push(`Name: ${hit} of ${nm.length} word(s)`); }
    }
    const ph = digits(outlet.phone || outlet.whatsapp).slice(-7);
    if (ph.length === 7 && ds.includes(ph)) { score += 30; why.push('Phone number'); }
    const owed = (bills || []).reduce((t, b) => t + cents(b.balance), 0);
    const one = (bills || []).find((b) => cents(b.balance) === amt);
    let run = 0, k = 0;
    for (const b of bills || []) { run += cents(b.balance); k++; if (run >= amt) break; }
    if (one) { score += 25; why.push(`Same as bill ${one.invoiceNo}`); if (!pick.length) pick = [one.id]; }
    else if (k > 1 && run === amt) { score += 20; why.push(`Same as the oldest ${k} bills`); if (!pick.length) pick = bills.slice(0, k).map((b) => b.id); }
    else if (owed > 0 && amt <= owed) { score += 5; why.push('No more than it owes'); }
    else if (score > 0) { score -= 20; why.push(owed > 0 ? 'More than it owes' : 'Owes nothing'); }
    return { score: Math.max(0, Math.min(100, score)), why, bills: pick, owed: owed / 100 };
  }

  /**
   * The best outlets for each open money-in line.
   * @return [{ line, best: [{outletId, name, score, why, bills, owed}], sure: bool }]
   */
  function suggest(lines, outlets, invoices) {
    const bills = openBills(invoices);
    return (lines || []).filter((l) => l && num(l.amount) > 0 && (l.status || 'open') === 'open').map((line) => {
      const best = (outlets || []).filter((o) => o && o.id && !o.deleted).map((o) => ({ outletId: o.id, name: str(o.name), ...fit(line, o, bills[o.id] || []) }))
        .filter((c) => c.score >= MIN).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, 3);
      const sure = !!best[0] && best[0].score >= SURE && (!best[1] || best[0].score - best[1].score >= LEAD);
      return { line, best, sure };
    }).sort((a, b) => (b.sure - a.sure) || ((b.best[0] || { score: 0 }).score - (a.best[0] || { score: 0 }).score) || str(a.line.date).localeCompare(str(b.line.date)));
  }

  /** The payment to record (stsb_collections) for a line and an outlet. */
  function payment(line, outlet, by, nowIso) {
    const ref = str(line.ref || line.desc).slice(0, 120);
    return { outletId: outlet.id, customer: str(outlet.name).slice(0, 120), amount: Math.round(num(line.amount) * 100) / 100, method: 'transfer', ref,
      date: str(line.date), notes: `From the bank statement: ${str(line.desc).slice(0, 160)}`, bankLineId: str(line.key || line.id),
      repId: str(outlet.assignedRepId), repName: str(outlet.assignedRepName), submittedBy: str(by && by.uid), submittedByName: str(by && by.name).slice(0, 80),
      source: 'bank_match', status: 'pending_erp', createdAt: nowIso || new Date().toISOString() };
  }

  return { SURE, LEAD, MIN, words, openBills, fit, suggest, payment };
});
