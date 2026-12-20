// ═══════════════ MONTH-END CLOSE ═══════════════
// Once Accounts have checked a month, they close it: the books are then
// "closed up to and including" that month (stsb_period_close/state.through,
// 'YYYY-MM'). From then on nothing is dated into a closed month:
//   • the server never posts a journal entry into one — a change to an old
//     record (a late approval, a cancelled bill) is posted today, in the
//     open month, with the date it would have had kept as movedFrom;
//   • a manual journal entry dated in one is refused;
//   • firestore.rules refuse new bills, supplier payments and returns,
//     expenses and journal entries dated in one, and any change to the
//     amount, date or account of a bill or expense in one. Payments against
//     an old bill and cancelling one still work: they post in the open month.
// The Director or the Head of Accounts can reopen a month, with a reason;
// every close and reopen is kept in stsb_period_close_log (and reopenings
// show in Approval History).
//
// Shared by functions/index.js, the ERP portal (/vendor/period-close.js),
// tests/period-close.test.js and firestore.rules (keep the roles and the
// locked fields in step).
(function (root) {
  'use strict';
  const str = (v) => String(v == null ? '' : v).trim();
  const pad = (n) => String(n).padStart(2, '0');
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  // Who may close a month (an Accounts Assistant enters, but doesn't close),
  // and who may reopen one. ERP admins (owner, super admin) may do both.
  // Chain of command: Finance prepares the month; the Head of Accounts closes it.
  const CLOSE_ROLES = ['head_of_accounts'];
  const REOPEN_ROLES = ['director', 'head_of_accounts'];
  // A bill or expense in a closed month: these never change.
  const LOCKED_FIELDS = ['date', 'total', 'amount', 'account', 'method', 'supplierId', 'billNo', 'lines', 'subtotal', 'tax'];
  const MIN_REASON = 10;

  const isMonth = (m) => /^\d{4}-(0[1-9]|1[0-2])$/.test(str(m));
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(str(d));
  const monthOf = (d) => (isDay(d) ? str(d).slice(0, 7) : '');
  function addMonths(m, n) {
    if (!isMonth(m)) return '';
    const y = Number(m.slice(0, 4)), i = Number(m.slice(5, 7)) - 1 + n;
    const yy = y + Math.floor(i / 12), mm = ((i % 12) + 12) % 12;
    return `${yy}-${pad(mm + 1)}`;
  }
  const nextMonth = (m) => addMonths(m, 1);
  const prevMonth = (m) => addMonths(m, -1);
  /** "November 2026". */
  const label = (m) => (isMonth(m) ? `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : '');
  /** Number of days in a month. */
  const daysIn = (m) => (isMonth(m) ? new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).getUTCDate() : 0);
  /** Every day of a month, YYYY-MM-DD. */
  const daysOf = (m) => Array.from({ length: daysIn(m) }, (_, i) => `${m}-${pad(i + 1)}`);

  /** The closed-through month from the state doc ('' when nothing is closed). */
  const through = (state) => (state && isMonth(state.through) ? state.through : '');

  /** Is this date (YYYY-MM-DD) in a closed month? Unknown dates are not. */
  const isClosed = (date, thru) => !!(isMonth(thru) && isDay(date) && monthOf(date) <= thru);

  /**
   * The date a journal posting gets: its own when that month is open,
   * otherwise today (the open month), with the date it would have had.
   * @returns {{date: string, movedFrom: string}}
   */
  function postingDate(date, thru, today) {
    const d = str(date);
    if (!d) return { date: today, movedFrom: '' };
    return isClosed(d, thru) ? { date: today, movedFrom: d } : { date: d, movedFrom: '' };
  }

  const roleOf = (who) => str(who && (who.role || who)).toLowerCase();
  const erpAdmin = (who) => !!(who && who.erpAdmin);
  const mayClose = (who) => erpAdmin(who) || CLOSE_ROLES.includes(roleOf(who));
  const mayReopen = (who) => erpAdmin(who) || REOPEN_ROLES.includes(roleOf(who));

  /** '' when the books can be closed up to `month`; otherwise why not. */
  function closeProblem(month, thru, today) {
    if (!isMonth(month)) return 'Choose a month.';
    if (month >= monthOf(today)) return `${label(month)} hasn't ended yet.`;
    if (isMonth(thru) && month <= thru) return `${label(month)} is already closed.`;
    return '';
  }
  /** '' when `month` can be reopened; otherwise why not. Reopening a month reopens every later one too. */
  function reopenProblem(month, thru, reason) {
    if (!isMonth(month)) return 'Choose a month.';
    if (!isMonth(thru) || month > thru) return `${label(month)} isn't closed.`;
    if (str(reason).length < MIN_REASON) return `Say why it is being reopened (at least ${MIN_REASON} characters).`;
    return '';
  }
  /** The closed-through month after reopening `month` ('' when nothing stays closed). */
  const afterReopen = (month) => prevMonth(month);

  /**
   * The state doc and the log entry written together (the rules check they
   * match). action 'close' | 'reopen'.
   */
  function change(action, month, thru, who, reason, nowIso, logId) {
    const to = action === 'close' ? month : afterReopen(month);
    const by = { by: str(who && who.uid), byName: str(who && who.name), byRole: roleOf(who) };
    return {
      state: { through: to, prev: thru || '', action, month, ...by, at: nowIso, logId, ...(action === 'reopen' ? { reason: str(reason).slice(0, 300) } : {}) },
      log: { action, month, from: thru || '', to, ...by, at: nowIso, ...(action === 'reopen' ? { reason: str(reason).slice(0, 300) } : {}) },
    };
  }

  /**
   * What still needs doing in the months being closed (everything up to
   * `month` that isn't closed yet).
   * @param {{month: string, thru: string, pending: {label: string, date: string, page?: string}[], closedDays: string[]}} x
   *   pending: entries still waiting (for approval, or a payment to accept)
   *   closedDays: days with a day close
   * @returns {{items: {key: string, label: string, count: number, ok: boolean, page: string, detail: string}[], open: number}}
   */
  function checklist(x) {
    const month = str(x && x.month), thru = str(x && x.thru);
    const inScope = (d) => isDay(d) && monthOf(d) <= month && !isClosed(d, thru);
    const byLabel = new Map();
    for (const p of (x && x.pending) || []) {
      if (!inScope(p.date)) continue;
      const k = str(p.label) || 'Entry';
      const cur = byLabel.get(k) || { count: 0, page: str(p.page) };
      cur.count += 1; byLabel.set(k, cur);
    }
    const items = [...byLabel.entries()].sort((a, b) => b[1].count - a[1].count)
      .map(([k, v]) => ({ key: 'pending:' + k, label: `${k} still waiting`, count: v.count, ok: false, page: v.page, detail: 'Decide it first, or it will be posted in the open month when decided.' }));
    const closed = new Set(((x && x.closedDays) || []).map(str));
    const notClosed = isMonth(month) ? daysOf(month).filter((d) => !closed.has(d)) : [];
    items.push({ key: 'dayClose', label: notClosed.length ? `Days of ${label(month)} without a day close` : `Every day of ${label(month)} has a day close`,
      count: notClosed.length, ok: !notClosed.length, page: 'dailyClose',
      detail: notClosed.length ? (notClosed.length <= 6 ? notClosed.map((d) => Number(d.slice(8))).join(', ') : `${notClosed.length} days`) + ' — fine if there was no trading.' : '' });
    // Bank statements (functions/bank-import.js), when the page reads them:
    // imported up to the month's end, and every line matched or posted.
    const bank = x && x.bank;
    if (bank && isMonth(month)) {
      const end = daysOf(month).slice(-1)[0];
      const open = (bank.open || []).filter((l) => inScope(l.date) && (l.status || 'open') === 'open');
      if (str(bank.statementTo) < end) {
        items.push({ key: 'bankStatement', label: bank.statementTo ? `Bank statement imported only up to ${bank.statementTo}` : 'No bank statement imported yet',
          count: 1, ok: false, page: 'cashbook', detail: `Import the statement up to ${end} (Cashbook & Bank → Bank) to check the bank balance.` });
      }
      items.push({ key: 'bank', label: open.length ? 'Bank statement lines not matched' : 'Every bank statement line is matched',
        count: open.length, ok: !open.length, page: 'cashbook',
        detail: open.length ? 'Match them, post them (bank charges, interest) or set them aside on Cashbook & Bank → Bank.' : '' });
    }
    return { items, open: items.filter((i) => !i.ok).length };
  }

  /** "Books closed up to and including November 2026" or "No month is closed yet". */
  const statusText = (thru) => (isMonth(thru) ? `Books closed up to and including ${label(thru)}` : 'No month is closed yet');

  /** Why a date can't be used, for a form ('' when it can). */
  function dateProblem(date, thru) {
    if (!isClosed(date, thru)) return '';
    return `The books are closed up to ${label(thru)}. Use a date in ${label(nextMonth(thru))} or later, or ask the Head of Accounts or a Director to reopen the month.`;
  }

  const api = { CLOSE_ROLES, REOPEN_ROLES, LOCKED_FIELDS, MIN_REASON, isMonth, isDay, monthOf, addMonths, nextMonth, prevMonth, label, daysIn, daysOf,
    through, isClosed, postingDate, mayClose, mayReopen, closeProblem, reopenProblem, afterReopen, change, checklist, statusText, dateProblem };
  root.PeriodClose = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
