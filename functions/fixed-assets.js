// ═══════════════ FIXED ASSETS AND DEPRECIATION ═══════════════
// Vans, freezers, chillers and other equipment the business owns. Each
// asset is depreciated in equal monthly amounts (straight line) over its
// useful life, down to its residual value. The server posts one entry per
// month (stsb_asset_depreciation/{assetId}_{YYYY-MM}: Dr 6970 Depreciation,
// Cr 1590 Accumulated depreciation) and the asset itself (Dr 1500 Fixed
// assets, Cr cash / bank / supplier / opening balances); a disposal takes
// the asset out at its book value, with the gain or loss.
// ERP → Accounting → 🚚 Fixed Assets. Shared by public/portal/index.html
// (/vendor/fixed-assets.js), functions/index.js (functions/fixed-assets.js,
// an identical copy), functions/accounting.js and tests/fixed-assets.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.FixedAssets = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const str = (v) => (v == null ? '' : String(v));

  // Category → [label, default useful life in months]
  const CATEGORIES = {
    vehicle: ['🚚 Vehicle', 60], freezer: ['🧊 Freezer / chiller', 60], equipment: ['⚙️ Equipment', 60],
    computer: ['💻 Computer / phone', 36], furniture: ['🪑 Furniture & fittings', 120], building: ['🏢 Renovation', 120], other: ['📦 Other', 60],
  };
  // How it was paid for → the account credited when it is recorded
  const FUNDED = { cash: 1000, bank: 1010, supplier: 2000, opening: 3900 };

  const monthOf = (day) => str(day).slice(0, 7);
  const validMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(str(m));
  const monthIndex = (m) => { const [y, mo] = str(m).split('-').map(Number); return y * 12 + (mo - 1); };
  const monthAt = (i) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
  const lastDay = (m) => { const [y, mo] = str(m).split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}`; };

  /** What is wrong with an asset record ('' when fine). */
  function problem(a) {
    if (!str(a.name).trim()) return 'A name is needed.';
    if (!CATEGORIES[a.category]) return 'Choose a category.';
    if (!(num(a.cost) > 0)) return 'The cost must be more than 0.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(str(a.purchaseDate))) return 'The purchase date is needed.';
    const life = num(a.lifeMonths);
    if (!(Number.isInteger(life) && life >= 1 && life <= 600)) return 'Useful life: 1 to 600 months.';
    if (num(a.residual) < 0 || num(a.residual) >= num(a.cost)) return 'The residual value must be less than the cost.';
    if (num(a.openingDepreciation) < 0 || num(a.openingDepreciation) > num(a.cost) - num(a.residual)) return 'Depreciation already taken cannot be more than cost less residual value.';
    if (!(a.fundedBy in FUNDED)) return 'Say how it was paid for.';
    if (a.startMonth && (!validMonth(a.startMonth) || a.startMonth < monthOf(a.purchaseDate))) return 'Depreciation cannot start before the purchase month.';
    return '';
  }

  /**
   * The depreciation schedule: [{month, amount}], equal amounts from the
   * start month, the last one rounded so the total is exact. Stops before
   * the month the asset was disposed of.
   */
  function schedule(a) {
    if (problem(a)) return [];
    const start = a.startMonth || monthOf(a.purchaseDate);
    const used = monthIndex(start) - monthIndex(monthOf(a.purchaseDate));
    const n = Math.max(1, num(a.lifeMonths) - used);
    const base = r2(num(a.cost) - num(a.residual) - num(a.openingDepreciation));
    if (!(base > 0)) return [];
    const each = r2(base / n);
    const out = [];
    let sum = 0;
    const endBefore = a.status === 'disposed' && a.disposedOn ? monthIndex(monthOf(a.disposedOn)) : Infinity;
    for (let i = 0; i < n; i++) {
      const mi = monthIndex(start) + i;
      if (mi >= endBefore) break;
      const amount = i === n - 1 ? r2(base - sum) : each;
      sum = r2(sum + amount);
      out.push({ month: monthAt(mi), amount });
    }
    return out;
  }

  /** Months due up to and including `upTo` (the last finished month) that are not posted yet. */
  function due(a, posted, upTo) {
    if (a.status === 'void') return [];
    const done = new Set(posted || []);
    return schedule(a).filter((x) => x.month <= upTo && !done.has(x.month));
  }

  /** Accumulated depreciation and book value at the end of a month. */
  function valueAt(a, month) {
    const dep = r2(num(a.openingDepreciation) + schedule(a).filter((x) => x.month <= month).reduce((s, x) => s + x.amount, 0));
    return { accumulated: dep, bookValue: r2(num(a.cost) - dep) };
  }

  /** The month before the one this day is in. */
  function lastFinishedMonth(today) { return monthAt(monthIndex(monthOf(today)) - 1); }

  /**
   * The asset's own journal lines: bought (Dr 1500, Cr how it was paid),
   * already depreciated before it was entered (Dr 3900, Cr 1590) and,
   * when disposed of, out at book value with the gain or loss.
   * `accumulated` is the depreciation posted so far (server-kept).
   */
  function postings(a) {
    if (!a || a._deleted || a.status === 'void' || problem(a)) return [];
    const L = (account, debit, credit) => ({ account, debit: r2(debit), credit: r2(credit) });
    const cost = r2(a.cost), opening = r2(a.openingDepreciation);
    const lines = [L(1500, cost, 0), L(FUNDED[a.fundedBy], 0, cost)];
    if (opening > 0) lines.push(L(3900, opening, 0), L(1590, 0, opening));
    if (a.status === 'disposed') {
      const acc = r2(opening + num(a.accumulated));
      const proceeds = r2(a.disposalProceeds);
      const gain = r2(proceeds - (cost - acc));
      lines.push(L(1590, acc, 0), L(1500, 0, cost));
      if (proceeds > 0) lines.push(L(a.disposalMethod === 'cash' ? 1000 : 1010, proceeds, 0));
      if (gain > 0) lines.push(L(4900, 0, gain));
      if (gain < 0) lines.push(L(6975, -gain, 0));
    }
    return lines.filter((l) => l.debit || l.credit);
  }

  const label = (category) => (CATEGORIES[category] ? CATEGORIES[category][0] : str(category));

  return { CATEGORIES, FUNDED, problem, schedule, due, valueAt, lastFinishedMonth, postings, label, lastDay, monthOf };
});
