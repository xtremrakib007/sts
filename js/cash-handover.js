// ═══════════════ DRIVER CASH HANDOVER (pure rules) ═══════════════
// At the end of the day the delivery man hands the cash they collected to the
// cashier. The app shows what they should hold: cash taken at deliveries (and
// any cash collection they recorded) that is not in an earlier handover, minus
// what they paid out of it on the road (fuel, toll, parking, …). They say how
// much they are handing over; the cashier counts it in the ERP (💵 Cash
// Handover) and confirms what was received. A shortage stays open, and the
// admins are told (functions cashHandoverUpdated), until an admin resolves
// it: paid back, deducted from salary, found, or written off.
//
// The server works out the cash again from the collections when a handover
// is made (functions cashHandoverCreated), so the cashier counts against
// the server's figure, not the phone's.
//
// One file for the app (js/), the server (functions/cash-handover.js is an
// exact copy) and the ERP (vendor copy). Tested in tests/cash-handover.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  // Rejected or voided by the ERP (status on the ERP record, erpStatus on the app copy).
  const dropped = (c) => ['rejected', 'void'].includes(str(c && (c.erpStatus || c.status)));

  const EXPENSE_KINDS = {
    fuel: '⛽ Fuel',
    toll: '🛣️ Toll',
    parking: '🅿️ Parking',
    food: '🍱 Meal',
    repair: '🔧 Vehicle repair',
    other: '📝 Other',
  };
  const STATUS = {
    submitted: { label: 'Waiting for cashier', icon: '⏳' },
    ok: { label: 'Received in full', icon: '✅' },
    over: { label: 'More than expected', icon: '➕' },
    short: { label: 'Short', icon: '⚠️' },
    resolved: { label: 'Short — resolved', icon: '☑️' },
  };
  const RESOLUTIONS = {
    paid_back: 'Paid back',
    salary: 'Deducted from salary',
    found: 'Found / counting error',
    written_off: 'Written off',
  };
  // Ringgit notes and coins, largest first, for counting the cash.
  const NOTES = [100, 50, 20, 10, 5, 1];
  const COINS = [0.5, 0.2, 0.1, 0.05];
  const DENOMS = NOTES.concat(COINS);
  const MAX_PIECES = 5000;
  // Orders still to be delivered.
  const OPEN = ['Assigned', 'In Transit'];
  const MAX_EXPENSE = 1000;
  const MAX_EXPENSES = 10;

  const isCash = (c) => /^cash$/i.test(str(c && c.mode));

  /**
   * The cash this person holds for a day: their cash collections on that
   * date, leaving out rejected ones and those already in a handover.
   * handedIds: collection ids in earlier handovers that day.
   */
  function cashFor(collections, who, date, handedIds) {
    const done = new Set(handedIds || []);
    const lines = (collections || [])
      .filter((c) => c && c.createdBy === who && c.date === date && isCash(c) && !dropped(c) && num(c.amount) > 0 && !done.has(c.id))
      .map((c) => ({ id: c.id, outletId: c.outletId || '', amount: r2(c.amount), orderId: c.orderId || '', source: c.source || '' }));
    return { lines, total: r2(lines.reduce((s, l) => s + l.amount, 0)) };
  }

  /** Collection ids already handed over in these handovers. */
  const handedIds = (handovers) => (handovers || []).flatMap((h) => (h.lines || []).map((l) => l.id)).filter(Boolean);

  function cleanExpenses(list) {
    const out = [];
    for (const e of list || []) {
      if (!e) continue;
      const amount = r2(e.amount);
      if (!(amount > 0)) continue;
      if (amount > MAX_EXPENSE) return { error: `An expense over ${MAX_EXPENSE} needs the office` };
      const kind = EXPENSE_KINDS[e.kind] ? e.kind : 'other';
      const note = str(e.note).slice(0, 120);
      if (kind === 'other' && !note) return { error: 'Say what the other expense was' };
      out.push({ kind, amount, note });
    }
    if (out.length > MAX_EXPENSES) return { error: 'Too many expenses' };
    return { list: out };
  }

  /**
   * The driver's handover before saving.
   * h: { date, lines (from cashFor), expenses: [{kind, amount, note}], declared, note }
   * @return {{error}|{rec}}
   */
  function validate(h) {
    if (!h || !/^\d{4}-\d{2}-\d{2}$/.test(str(h.date))) return { error: 'No date' };
    const lines = (h.lines || []).map((l) => ({ id: str(l.id), outletId: str(l.outletId), amount: r2(l.amount), orderId: str(l.orderId) }));
    const collected = r2(lines.reduce((s, l) => s + l.amount, 0));
    const ex = cleanExpenses(h.expenses);
    if (ex.error) return { error: ex.error };
    const expensesTotal = r2(ex.list.reduce((s, e) => s + e.amount, 0));
    if (expensesTotal > collected + 0.009) return { error: 'Expenses are more than the cash collected' };
    const expected = r2(collected - expensesTotal);
    if (h.declared === '' || h.declared == null || !Number.isFinite(Number(h.declared)) || Number(h.declared) < 0) return { error: 'Enter the cash you are handing over' };
    const declared = r2(h.declared);
    const note = str(h.note).slice(0, 300);
    if (Math.abs(declared - expected) > 0.009 && !note) return { error: 'The amount is different from what you should hold — say why' };
    if (!lines.length && !(declared > 0)) return { error: 'No cash to hand over today' };
    if (num(h.openDeliveries) > 0) return { error: `Mark ${num(h.openDeliveries)} open deliver${num(h.openDeliveries) === 1 ? 'y' : 'ies'} first (delivered or not delivered)` };
    const rec = { date: h.date, lines, collected, expenses: ex.list, expensesTotal, expected, declared, note };
    if (h.denoms != null) {
      const cnt = countCash(h.denoms);
      if (cnt.error) return { error: cnt.error };
      if (cnt.pieces && Math.abs(cnt.total - declared) > 0.009) return { error: `The notes and coins add up to ${cnt.total.toFixed(2)}, not ${declared.toFixed(2)}` };
      if (cnt.pieces) { rec.denoms = cnt.list; rec.counted = cnt.total; }
    }
    if (h.report) rec.report = reportRec(h.report);
    return { rec };
  }

  const denomLabel = (v) => (v >= 1 ? `RM ${v}` : `${Math.round(v * 100)} sen`);

  /**
   * Notes and coins counted. counts: { '100': 3, '0.5': 4 } or [{ v, c }].
   * @return {{error}|{lines, list, total, notes, coins, pieces}}
   *   list: [{ v, c }] (only the ones counted), what is saved.
   */
  function countCash(counts) {
    const map = {};
    if (Array.isArray(counts)) counts.forEach((x) => { if (x) map[String(num(x.v))] = x.c; });
    else Object.assign(map, counts || {});
    const lines = [], list = [];
    let total = 0, notes = 0, coins = 0, pieces = 0;
    for (const v of DENOMS) {
      const raw = map[String(v)];
      if (raw === '' || raw == null) continue;
      const c = Number(raw);
      if (!Number.isInteger(c) || c < 0) return { error: `Count of ${denomLabel(v)} must be a whole number` };
      if (!c) continue;
      if (c > MAX_PIECES) return { error: `Too many ${denomLabel(v)}` };
      const amount = r2(v * c);
      lines.push({ v, c, amount, label: denomLabel(v), coin: v < 1 });
      list.push({ v, c });
      total += amount; pieces += c;
      if (v < 1) coins += amount; else notes += amount;
    }
    return { lines, list, total: r2(total), notes: r2(notes), coins: r2(coins), pieces };
  }

  const localDay = (v) => {
    if (!v) return '';
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const d = typeof v.toDate === 'function' ? v.toDate() : typeof v.seconds === 'number' ? new Date(v.seconds * 1000) : new Date(v);
    if (isNaN(d)) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };
  const modeOf = (c) => {
    const m = str(c && c.mode).toLowerCase();
    return m === 'cash' ? 'cash' : m === 'cheque' ? 'cheque' : m.startsWith('online') || m === 'bank transfer' ? 'online' : 'other';
  };

  /**
   * The driver's day, for the handover screen and the cashier.
   * orders: the driver's orders (deliveryManId == who); collections: theirs.
   * deliveries: done today (delivered in full / partly, not delivered) and
   *   still open (due today or before, not marked yet).
   * pay: money taken today by method; credit = delivered but not paid.
   * cash: from deliveries and from other collections (old dues).
   */
  function dayReport({ orders, collections, who, date } = {}) {
    const mine = (orders || []).filter(Boolean);
    const doneToday = mine.filter((o) => (o.status === 'Delivered' && localDay(o.deliveredAt) === date)
      || (o.status === 'Failed' && localDay(o.failedAt) === date));
    const open = mine.filter((o) => OPEN.includes(o.status) && str(o.deliveryDate || o.date).slice(0, 10) <= date);
    const delivered = doneToday.filter((o) => o.status === 'Delivered');
    const value = (o) => num(o.deliveredTotal != null ? o.deliveredTotal : o.total);
    const deliveries = {
      done: doneToday.length,
      full: delivered.filter((o) => !o.partial).length,
      partial: delivered.filter((o) => o.partial).length,
      failed: doneToday.filter((o) => o.status === 'Failed').length,
      open: open.map((o) => ({ id: str(o.id || o._docId), outletId: str(o.outletId), status: o.status })),
      value: r2(delivered.reduce((s, o) => s + value(o), 0)),
    };
    const pay = { cash: { n: 0, amount: 0 }, cheque: { n: 0, amount: 0 }, online: { n: 0, amount: 0 }, other: { n: 0, amount: 0 }, credit: { n: 0, amount: 0 } };
    const cheques = [];
    let cashDeliveries = 0, cashOther = 0;
    for (const c of collections || []) {
      if (!c || c.createdBy !== who || c.date !== date || dropped(c) || !(num(c.amount) > 0)) continue;
      const m = modeOf(c), amt = r2(c.amount);
      pay[m].n++; pay[m].amount = r2(pay[m].amount + amt);
      if (m === 'cheque') cheques.push({ no: str(c.paymentRef || c.chequeNo).slice(0, 40), bank: str(c.chequeBank).slice(0, 40), date: str(c.chequeDate).slice(0, 10), amount: amt, outletId: str(c.outletId) });
      if (m === 'cash') { if (c.source === 'delivery' || c.orderId) cashDeliveries += amt; else cashOther += amt; }
    }
    for (const o of delivered) {
      const unpaid = r2(value(o) - num(o.paymentAmount));
      if (unpaid > 0.009) { pay.credit.n++; pay.credit.amount = r2(pay.credit.amount + unpaid); }
    }
    return { date, deliveries, pay, cheques, cash: { deliveries: r2(cashDeliveries), other: r2(cashOther), total: r2(cashDeliveries + cashOther) } };
  }

  /** What is saved with the handover: numbers only, small. */
  function reportRec(rep) {
    if (!rep) return null;
    const d = rep.deliveries, p = rep.pay;
    const pick = (x) => ({ n: x.n, amount: x.amount });
    return { deliveries: { done: d.done, full: d.full, partial: d.partial, failed: d.failed, open: d.open.length, value: d.value },
      pay: { cash: pick(p.cash), cheque: pick(p.cheque), online: pick(p.online), credit: pick(p.credit) },
      cheques: rep.cheques.slice(0, 50), cash: rep.cash };
  }

  /** What the cashier's count means. expected: the server's figure when there is one. */
  function confirm(expected, received) {
    const diff = r2(num(received) - num(expected));
    return { diff, status: Math.abs(diff) <= 0.009 ? 'ok' : diff < 0 ? 'short' : 'over' };
  }

  /** The figure to count against: the server's check, or the driver's own. */
  const expectedOf = (h) => r2(h && h.server && h.server.expected != null ? h.server.expected : h && h.expected);

  /** ERP numbers: waiting, open shortages, and per person. */
  function summary(list) {
    const L = list || [];
    const people = {};
    for (const h of L) {
      const p = people[h.by] || (people[h.by] = { id: h.by, name: h.byName || h.by, n: 0, handed: 0, short: 0, open: 0 });
      p.n++;
      p.handed = r2(p.handed + num(h.received != null ? h.received : 0));
      if (h.status === 'short' || h.status === 'resolved') p.short = r2(p.short - Math.min(0, num(h.diff)));
      if (h.status === 'short') p.open = r2(p.open - Math.min(0, num(h.diff)));
    }
    return {
      waiting: L.filter((h) => h.status === 'submitted').length,
      waitingAmount: r2(L.filter((h) => h.status === 'submitted').reduce((s, h) => s + num(h.declared), 0)),
      openShort: L.filter((h) => h.status === 'short').length,
      openShortAmount: r2(L.filter((h) => h.status === 'short').reduce((s, h) => s - Math.min(0, num(h.diff)), 0)),
      received: r2(L.reduce((s, h) => s + num(h.received != null ? h.received : 0), 0)),
      people: Object.values(people).sort((a, b) => b.open - a.open || b.short - a.short || String(a.name).localeCompare(String(b.name))),
    };
  }

  const statusLabel = (s) => (STATUS[s] ? `${STATUS[s].icon} ${STATUS[s].label}` : str(s));

  /** Push to the admins about a shortage. */
  function alertText(h) {
    return { title: `💵 Cash short: ${str(h.byName || 'A driver').slice(0, 40)}`,
      body: `${str(h.date)} · expected ${r2(expectedOf(h)).toFixed(2)}, received ${r2(h.received).toFixed(2)} (short ${Math.abs(r2(h.diff)).toFixed(2)})${h.cashierNote ? ' · ' + str(h.cashierNote).slice(0, 100) : ''}` };
  }

  const api = { EXPENSE_KINDS, STATUS, RESOLUTIONS, MAX_EXPENSE, MAX_EXPENSES, NOTES, COINS, DENOMS, MAX_PIECES, OPEN, denomLabel, countCash, localDay, dayReport, reportRec, isCash, cashFor, handedIds, cleanExpenses, validate, confirm,
    expectedOf, summary, statusLabel, alertText };
  root.CashHandover = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
