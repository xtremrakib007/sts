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
      .filter((c) => c && c.createdBy === who && c.date === date && isCash(c) && c.status !== 'rejected' && num(c.amount) > 0 && !done.has(c.id))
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
    return { rec: { date: h.date, lines, collected, expenses: ex.list, expensesTotal, expected, declared, note } };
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

  const api = { EXPENSE_KINDS, STATUS, RESOLUTIONS, MAX_EXPENSE, MAX_EXPENSES, isCash, cashFor, handedIds, cleanExpenses, validate, confirm,
    expectedOf, summary, statusLabel, alertText };
  root.CashHandover = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
