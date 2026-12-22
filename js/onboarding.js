// ═══════════════ NEW OUTLET CREDIT APPLICATION ═══════════════
// An outlet that wants to buy on credit applies first. The rep (or an admin
// approving a shop sign-up) fills in the business details, the owner's IC,
// how long they have traded, the limit and term they want, and photos of
// the shop front, the SSM certificate and the owner's IC. Until Finance
// decides, the outlet's credit orders are held for approval like an order
// over the limit (creditHold reason 'not_approved').
//
// ERP → 🆕 Credit applications (Finance, the Head of Accounts, the Director)
// shows a score, the recommended limit and anything known about the same
// business (another outlet with the same SSM no., IC or phone: what it owes,
// what is overdue, what was written off). Finance approves (with the limit
// and term), switches the outlet to cash, or turns it down. The server
// (functions creditApplicationDecided) changes the outlet and tells the rep.
//
// stsb_credit_applications/{outletId}. One file for the Sales App, the ERP
// (/vendor/onboarding.js) and the server (functions/onboarding.js is an
// exact copy). Tested in tests/onboarding.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Onboarding = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => (v == null ? '' : String(v)).trim();
  const digits = (v) => str(v).replace(/\D/g, '');
  const TERMS = ['bill_to_bill', '7', '14', '30', '45', '60'];
  const PHOTOS = { shop: 'Shop front', ssm: 'SSM certificate', ic: "Owner's IC" };
  // Starting limit by kind of business, before the score.
  const BASE = { grocery: 5000, minimart: 5000, restaurant: 3000, cafe: 2000, hotel: 8000, caterer: 4000, wholesaler: 10000, other: 2000 };
  const MAX_LIMIT = 200000;

  /** What is missing or wrong in an application before it can be sent ('' when fine). */
  function problem(a) {
    a = a || {};
    if (str(a.company).length < 2) return 'Enter the business name.';
    if (!/^[A-Za-z0-9-]{5,20}$/.test(str(a.regNo).replace(/\s/g, ''))) return 'Enter the SSM registration no.';
    if (digits(a.ownerIc).length !== 12) return "Enter the owner's IC no. (12 digits).";
    if (!(num(a.requestedLimit) >= 100 && num(a.requestedLimit) <= MAX_LIMIT)) return `The limit asked for must be 100 to ${MAX_LIMIT}.`;
    if (!TERMS.includes(str(a.requestedTerm))) return 'Choose the credit term.';
    if (!(num(a.yearsTrading) >= 0 && num(a.yearsTrading) <= 100)) return 'Enter how many years they have traded.';
    const missing = Object.keys(PHOTOS).filter((k) => !str((a.photos || {})[k]));
    if (missing.length) return `Add the photo of the ${missing.map((k) => PHOTOS[k].toLowerCase()).join(', ')}.`;
    return '';
  }

  /** Other outlets that look like the same business (same SSM no., owner IC or phone). */
  function sameBusiness(a, outlets, outletId) {
    const reg = str(a.regNo).replace(/\s/g, '').toUpperCase(), ic = digits(a.ownerIc), ph = digits(a.phone).replace(/^0/, '60');
    return (outlets || []).filter((o) => o && o.id !== outletId && (
      (reg && str(o.regNo).replace(/\s/g, '').toUpperCase() === reg)
      || (ic && digits(o.ownerIc) === ic)
      || (ph.length >= 9 && digits(o.phone).replace(/^0/, '60') === ph)));
  }

  /**
   * The score (0–100), the reasons and the recommended limit.
   * history: what the same business's other outlets show { owes, overdue, writtenOff, outlets }.
   */
  function score(a, history) {
    a = a || {}; const h = history || {};
    let s = 50; const why = [];
    const yrs = num(a.yearsTrading);
    if (yrs >= 5) { s += 20; why.push('Trading 5+ years (+20)'); } else if (yrs >= 2) { s += 10; why.push('Trading 2–5 years (+10)'); } else { s -= 10; why.push('Trading under 2 years (−10)'); }
    if (str(a.ownership) === 'owned') { s += 10; why.push('Owns the premises (+10)'); }
    if (str(a.bankRef)) { s += 5; why.push('Bank reference given (+5)'); }
    if (num(h.writtenOff) > 0) { s -= 40; why.push(`Same business had ${num(h.writtenOff).toFixed(2)} written off (−40)`); }
    if (num(h.overdue) > 0) { s -= 25; why.push(`Same business is overdue ${num(h.overdue).toFixed(2)} now (−25)`); }
    else if (num(h.outlets) > 0 && !(num(h.writtenOff) > 0)) { s += 10; why.push('Same business already buys and is up to date (+10)'); }
    s = Math.max(0, Math.min(100, s));
    const base = BASE[str(a.businessType)] || BASE.other;
    const factor = s >= 80 ? 1.5 : s >= 60 ? 1 : s >= 40 ? 0.5 : 0;
    const rec = Math.min(num(a.requestedLimit), Math.floor((base * factor) / 100) * 100);
    const band = s >= 60 ? 'good' : s >= 40 ? 'fair' : 'poor';
    return { score: s, band, why, recommendedLimit: rec, recommendedTerm: s >= 80 ? str(a.requestedTerm) : s >= 40 ? (['bill_to_bill', '7', '14'].includes(str(a.requestedTerm)) ? str(a.requestedTerm) : '14') : 'bill_to_bill' };
  }

  /** Finance's decision ('' when it can be saved). d: { decision: 'approve'|'cash'|'reject', limit, term, note } */
  function decisionProblem(d) {
    d = d || {};
    if (!['approve', 'cash', 'reject'].includes(d.decision)) return 'Choose a decision.';
    if (d.decision === 'approve') {
      if (!(num(d.limit) >= 100 && num(d.limit) <= MAX_LIMIT)) return `The limit must be 100 to ${MAX_LIMIT}.`;
      if (!TERMS.includes(str(d.term))) return 'Choose the term.';
    }
    if (d.decision !== 'approve' && str(d.note).length < 5) return 'Say why (at least 5 characters).';
    return '';
  }

  /** The outlet change for a decision. */
  function outletPatch(d, by, nowIso) {
    const base = { creditDecidedBy: by, creditDecidedAt: nowIso, creditApplication: d.decision };
    if (d.decision === 'approve') return { ...base, paymentType: 'credit', creditStatus: 'approved', creditApprovedBy: by, creditLimit: Math.round(num(d.limit)), creditTerm: str(d.term) };
    return { ...base, paymentType: 'cash', creditStatus: 'none', creditLimit: 0 };
  }

  /** The order hold for an outlet whose credit is not approved yet (null when it is). */
  function pendingHold(outlet, orderTotal, nowIso) {
    if (!outlet || outlet.paymentType !== 'credit' || outlet.creditStatus !== 'pending') return null;
    return { status: 'pending', reason: 'not_approved', limit: num(outlet.creditLimit), outstanding: 0, orderTotal: num(orderTotal), exceededBy: 0, at: nowIso || '' };
  }

  return { TERMS, PHOTOS, BASE, MAX_LIMIT, problem, sameBusiness, score, decisionProblem, outletPatch, pendingHold };
});
