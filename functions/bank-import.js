// ═══════════════════════════════════════════════════════════════
// Bank statement import (ERP → Cashbook & Bank → Bank).
//
// Finance uploads the bank's statement export (Excel or CSV from Maybank,
// CIMB, Public Bank, RHB or any bank with a date column and amount columns).
// Each line is matched with the bank lines in the books (account 1010) that
// are not yet ticked: the same amount, a date close by, and a reference that
// appears in both. Sure matches are ticked; likely ones are suggested; what is
// left is listed on both sides: bank charges and interest to post, money in
// nobody recorded, and cheques not yet cleared.
//
// Stored: stsb_bank_statements/{id} (one per upload), stsb_bank_lines/{key}
// (one per statement line; the key makes a second upload of the same lines
// add nothing), stsb_bank_recon/{entryId} (the tick, as before).
// Pure helpers, shared by the ERP page (/vendor/bank-import.js) and the tests
// (tests/bank-import.test.js).
// ═══════════════════════════════════════════════════════════════
(function (root) {
  'use strict';

  const BANK_ACCOUNT = 1010;
  const CHARGES_ACCOUNT = 6500;
  const INTEREST_ACCOUNT = 4900;
  const DATE_WINDOW = 4; // days either side for a match
  const MAX_GROUP = 4; // book lines one deposit may cover
  const REF_PREFIX = 'BANK-';

  const str = (v) => (v === null || v === undefined ? '' : String(v)).trim();
  const cents = (n) => Math.round(Number(n) * 100);
  const r2 = (n) => cents(n) / 100;

  // ── Reading the file ─────────────────────────────────────────
  // Header names banks use (lower case, spaces and dots removed).
  const HEADS = {
    date: ['date', 'transactiondate', 'txndate', 'trandate', 'postingdate', 'postdate', 'valuedate', 'entrydate', 'tarikh', 'transdate'],
    desc: ['description', 'transactiondescription', 'particulars', 'details', 'narrative', 'transactiondetails', 'keterangan', 'remarks', 'transaction', 'paymentdetails', 'description1'],
    desc2: ['description2', 'reference1', 'recipientreference', 'otherdetails', 'beneficiary', 'paymentreference', 'additionaldetails'],
    ref: ['reference', 'ref', 'refno', 'referenceno', 'referencenumber', 'chequeno', 'chequenumber', 'cheque', 'chqno', 'reference2', 'transactionref', 'transactionreference'],
    debit: ['debit', 'debits', 'withdrawal', 'withdrawals', 'withdrawalamount', 'moneyout', 'dr', 'debitamount', 'paidout', 'out', 'debitrm'],
    credit: ['credit', 'credits', 'deposit', 'deposits', 'depositamount', 'moneyin', 'cr', 'creditamount', 'paidin', 'in', 'creditrm'],
    amount: ['amount', 'transactionamount', 'amountrm', 'amt', 'txnamount'],
    sign: ['drcr', 'debitcredit', 'type', 'crdr', 'dc', 'indicator', 'transactiontype'],
    balance: ['balance', 'runningbalance', 'ledgerbalance', 'availablebalance', 'closingbalance', 'baki', 'balancerm'],
  };
  const norm = (h) => str(h).toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z0-9]/g, '');

  /** Which column holds what: { date, desc, desc2, ref, debit, credit, amount, sign, balance } (indexes, -1 when missing). */
  function detectColumns(header) {
    const h = (header || []).map(norm);
    const out = {};
    const used = new Set();
    for (const key of ['date', 'debit', 'credit', 'amount', 'balance', 'sign', 'ref', 'desc', 'desc2']) {
      let i = h.findIndex((x, j) => !used.has(j) && HEADS[key].includes(x));
      // "Transaction Date" style names that are not in the list
      if (i < 0 && key === 'date') i = h.findIndex((x, j) => !used.has(j) && /date|tarikh/.test(x));
      if (i < 0 && key === 'desc') i = h.findIndex((x, j) => !used.has(j) && /desc|particular|detail|narrat/.test(x));
      if (i < 0 && key === 'ref') i = h.findIndex((x, j) => !used.has(j) && /^(ref|cheque|chq)|refno$|reference$/.test(x));
      if (i < 0 && key === 'balance') i = h.findIndex((x, j) => !used.has(j) && /balance|baki/.test(x));
      if (i < 0 && key === 'amount') i = h.findIndex((x, j) => !used.has(j) && /amount|amaun/.test(x) && !/balance/.test(x));
      out[key] = i;
      if (i >= 0) used.add(i);
    }
    return out;
  }
  const usable = (c) => c.date >= 0 && (c.amount >= 0 || c.debit >= 0 || c.credit >= 0);

  /** The header row: the first of the top 30 rows naming a date and an amount column (exports start with account details). */
  function findHeader(rows) {
    const top = Math.min((rows || []).length, 30);
    for (let i = 0; i < top; i++) {
      const c = detectColumns(rows[i]);
      if (usable(c)) return { index: i, columns: c };
    }
    return null;
  }

  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
    januari: 1, februari: 2, mac: 3, mei: 5, jun_: 6, julai: 7, ogos: 8, okt: 10, dis: 12 };
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (y, m, d) => {
    if (y < 100) y += 2000;
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1990 && y <= 2100)) return '';
    const t = new Date(Date.UTC(y, m - 1, d));
    return t.getUTCMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : '';
  };

  /**
   * A statement date as YYYY-MM-DD, or ''. Malaysian banks put the day first
   * (31/12/2026, 31-12-26, 31 Dec 2026); ISO dates, Excel day numbers and
   * dates read from Excel (midnight UTC) work too.
   */
  function parseDate(v) {
    if (v === null || v === undefined || v === '') return '';
    if (v instanceof Date) return isNaN(v) ? '' : ymd(v.getUTCFullYear(), v.getUTCMonth() + 1, v.getUTCDate());
    if (typeof v === 'number') {
      if (v > 20000 && v < 80000) { const t = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000); return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()); }
      return '';
    }
    const s = str(v);
    let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return ymd(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})\b/);
    if (m) return ymd(+m[3], +m[2], +m[1]);
    m = s.match(/^(\d{1,2})[-\s/.]*([A-Za-z]{3,9})[-\s/.,]*(\d{2,4})\b/);
    if (m) { const mo = MONTHS[m[2].toLowerCase()] || MONTHS[m[2].toLowerCase().slice(0, 3)]; return mo ? ymd(+m[3], mo, +m[1]) : ''; }
    m = s.match(/^(\d{2})(\d{2})(\d{4})$/); // 31122026
    if (m) return ymd(+m[3], +m[2], +m[1]);
    return '';
  }

  /**
   * An amount from a statement cell: "1,234.56", "RM 1,234.56", "(1,234.56)",
   * "-1234.56", "1,234.56 DR", "1,234.56CR", "1.234,56" is not used in
   * Malaysia. NaN when the cell holds no amount.
   */
  function parseAmount(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? r2(v) : NaN;
    let s = str(v).toUpperCase();
    if (!s || s === '-') return NaN;
    let sign = 1;
    if (/\(.*\)/.test(s)) sign = -1;
    if (/\bDR\b|DR$|-$/.test(s)) sign = -1;
    s = s.replace(/RM|MYR|DR|CR|[()\s,]/g, '');
    if (s.endsWith('-')) { s = s.slice(0, -1); sign = -1; }
    if (s.startsWith('+')) s = s.slice(1);
    if (!/^-?\d+(\.\d+)?$/.test(s)) return NaN;
    const n = Number(s) * sign;
    return Number.isFinite(n) ? r2(n) : NaN;
  }

  /** A short, stable id for a text (FNV-1a, base 36). */
  function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36);
  }

  /**
   * The id of a statement line: the same line in a second upload gets the
   * same id (date, amount, balance, text). n counts identical lines on the
   * same day, so two equal transfers on one day stay two lines.
   */
  function lineKey(line, n = 0) {
    const base = [line.date, cents(line.amount), Number.isFinite(line.balance) ? cents(line.balance) : '', str(line.desc).toLowerCase().replace(/\s+/g, ' '), str(line.ref)].join('|');
    return `${line.date.replace(/-/g, '')}_${hash(base)}${hash(base + '#' + n).slice(0, 3)}${n ? '_' + n : ''}`;
  }

  /**
   * Read the rows of a statement ([[cell, ...], ...], header row anywhere in
   * the top 30). Lines: { key, date, desc, ref, amount (+ into the bank,
   * − out), balance (NaN when not given) }. Rows that are not transactions
   * (totals, blank, opening balance) are skipped with the reason.
   */
  function parse(rows) {
    const h = findHeader(rows);
    if (!h) return { ok: false, error: 'No header row with a date column and an amount (or debit / credit) column in the first 30 rows.', lines: [], skipped: [] };
    const c = h.columns;
    const cell = (r, i) => (i >= 0 ? r[i] : '');
    const lines = [], skipped = [];
    const seen = new Map();
    for (let i = h.index + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      if (!r.some((x) => str(x))) continue;
      const date = parseDate(cell(r, c.date));
      const desc = [str(cell(r, c.desc)), str(cell(r, c.desc2))].filter(Boolean).join(' · ').slice(0, 200);
      if (!date) { skipped.push({ row: i + 1, why: /total|balance|baki|b\/f|c\/f|brought|carried/i.test(r.map(str).join(' ')) ? 'total or balance line' : 'no date' }); continue; }
      if (/opening balance|balance b\/f|brought forward|beginning balance|baki awal/i.test(desc)) { skipped.push({ row: i + 1, why: 'opening balance' }); continue; }
      let amount = NaN;
      const dr = parseAmount(cell(r, c.debit)), cr = parseAmount(cell(r, c.credit));
      if (c.debit >= 0 || c.credit >= 0) {
        const d = Number.isFinite(dr) ? Math.abs(dr) : 0, k = Number.isFinite(cr) ? Math.abs(cr) : 0;
        if (d || k) amount = r2(k - d);
      }
      if (!Number.isFinite(amount) && c.amount >= 0) {
        amount = parseAmount(cell(r, c.amount));
        const sg = str(cell(r, c.sign)).toUpperCase();
        if (Number.isFinite(amount) && /^(DR|D|DEBIT|WITHDRAWAL|OUT)$/.test(sg)) amount = -Math.abs(amount);
        if (Number.isFinite(amount) && /^(CR|C|CREDIT|DEPOSIT|IN)$/.test(sg)) amount = Math.abs(amount);
      }
      if (!Number.isFinite(amount) || amount === 0) { skipped.push({ row: i + 1, why: 'no amount' }); continue; }
      const line = { date, desc, ref: str(cell(r, c.ref)).slice(0, 60), amount, balance: parseAmount(cell(r, c.balance)) };
      const sameKey = [date, cents(amount), desc.toLowerCase(), line.ref, Number.isFinite(line.balance) ? cents(line.balance) : ''].join('|');
      const n = seen.get(sameKey) || 0; seen.set(sameKey, n + 1);
      line.key = lineKey(line, n);
      lines.push(line);
    }
    lines.sort((a, b) => a.date.localeCompare(b.date));
    const withBal = lines.filter((l) => Number.isFinite(l.balance));
    return {
      ok: lines.length > 0, error: lines.length ? '' : 'No transactions found under the header row.',
      lines, skipped, columns: c, headerRow: h.index + 1,
      from: lines.length ? lines[0].date : '', to: lines.length ? lines[lines.length - 1].date : '',
      moneyIn: r2(lines.filter((l) => l.amount > 0).reduce((t, l) => t + l.amount, 0)),
      moneyOut: r2(lines.filter((l) => l.amount < 0).reduce((t, l) => t - l.amount, 0)),
      // The last balance printed (in file order: some banks list newest first).
      closingBalance: withBal.length ? closing(rows, h, withBal) : NaN,
    };
  }
  // The balance after the latest line: the last balance in date order, taking
  // the file's own order within that day.
  function closing(rows, h, withBal) {
    const last = withBal[withBal.length - 1].date;
    const sameDay = withBal.filter((l) => l.date === last);
    if (sameDay.length === 1) return sameDay[0].balance;
    // File order: newest-first files put the day's last line first.
    const firstDate = parseDate((rows[h.index + 1] || [])[h.columns.date]);
    const newestFirst = firstDate && firstDate > (withBal[0] && withBal[0].date);
    return newestFirst ? sameDay[0].balance : sameDay[sameDay.length - 1].balance;
  }

  // ── Matching ─────────────────────────────────────────────────
  const dayNo = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 86400000);
  const gap = (a, b) => Math.abs(dayNo(a) - dayNo(b));
  /** Words and numbers worth comparing: invoice, cheque and transfer numbers (4+ characters with a digit). */
  function tokens(s) {
    return new Set((str(s).toUpperCase().match(/[A-Z0-9][A-Z0-9-/]{2,}/g) || [])
      .flatMap((t) => [t, t.replace(/[-/]/g, '')])
      .filter((t) => t.length >= 4 && /\d/.test(t) && !/^\d{1,3}(\.\d+)?$/.test(t)));
  }
  function refHit(line, book) {
    const a = tokens(`${line.desc} ${line.ref}`), b = tokens(`${book.ref} ${book.memo}`);
    for (const t of b) if (a.has(t)) return true;
    // A long number on one side inside a token on the other (e.g. "IBG000123456" and "123456").
    for (const t of b) if (/^\d{5,}$/.test(t)) for (const u of a) if (u.includes(t)) return true;
    return false;
  }
  /** A book line's amount as it shows on the statement (+ in, − out). */
  const bookAmount = (b) => r2((Number(b.debit) || 0) - (Number(b.credit) || 0));

  /**
   * Match statement lines with book lines (rows of accounting.ledger for
   * 1010 that are not ticked). Returns
   *   sure:   [{ line, entries: [book], why }]  safe to tick now
   *   likely: [{ line, entries: [book], why }]  shown to Finance to accept
   *   lines:  statement lines left (with their candidates by amount)
   *   books:  book lines left (deposits in transit, cheques not yet cleared)
   * A book line is used once. Lines posted from this page carry their key
   * in the entry's reference (BANK-…) and always match.
   */
  function match(lines, books, opt = {}) {
    const days = opt.days === undefined ? DATE_WINDOW : opt.days;
    const used = new Set();
    // Posted from this page: they wait for their own entry only.
    const waiting = (lines || []).filter((l) => l.status === 'posted');
    const left = (lines || []).slice();
    const sure = [], likely = [];
    const free = () => (books || []).filter((b) => !used.has(b.id));
    const take = (arr, line, entries, why) => { entries.forEach((b) => used.add(b.id)); arr.push({ line, entries, why }); left.splice(left.indexOf(line), 1); };

    // 1. Posted from this page: the entry's reference names the line.
    for (const line of left.slice()) {
      const tag = REF_PREFIX + String(line.key || '').slice(0, 14);
      const b = free().find((x) => str(x.ref) === tag && cents(bookAmount(x)) === cents(line.amount));
      if (b) take(sure, line, [b], 'posted from the statement');
    }
    for (const l of waiting) if (left.includes(l)) left.splice(left.indexOf(l), 1);
    const cands = (line) => free().filter((b) => cents(bookAmount(b)) === cents(line.amount) && gap(b.date, line.date) <= days);
    // 2. Same amount and a reference in both.
    for (const line of left.slice()) {
      const c = cands(line).filter((b) => refHit(line, b)).sort((x, y) => gap(x.date, line.date) - gap(y.date, line.date));
      if (c.length) take(sure, line, [c[0]], 'same amount and reference');
    }
    // 3. Same amount, and the only pair either way within the window.
    let changed = true;
    while (changed) {
      changed = false;
      for (const line of left.slice()) {
        const c = cands(line);
        if (c.length !== 1) continue;
        const rivals = left.filter((l) => l !== line && cents(l.amount) === cents(line.amount) && gap(l.date, c[0].date) <= days);
        if (rivals.length) continue;
        take(sure, line, [c[0]], gap(c[0].date, line.date) ? `same amount, ${gap(c[0].date, line.date)} day(s) apart` : 'same amount and date');
        changed = true;
      }
    }
    // 4. Same amount, several possible: the closest date is suggested.
    for (const line of left.slice()) {
      const c = cands(line).sort((x, y) => gap(x.date, line.date) - gap(y.date, line.date));
      if (c.length) take(likely, line, [c[0]], `same amount, ${c.length} possible`);
    }
    // 5. One deposit for several receipts (or one transfer for several bills): up to 4 book lines adding up.
    for (const line of left.slice()) {
      const want = cents(line.amount);
      const pool = free().filter((b) => Math.sign(bookAmount(b)) === Math.sign(line.amount) && Math.abs(cents(bookAmount(b))) < Math.abs(want) && gap(b.date, line.date) <= days)
        .sort((x, y) => gap(x.date, line.date) - gap(y.date, line.date)).slice(0, 18);
      const combo = subset(pool, want, MAX_GROUP);
      if (combo) take(likely, line, combo, `${combo.length} entries adding up`);
    }
    return { sure, likely, lines: left.concat(waiting.filter((l) => !sure.some((p) => p.line === l))), books: free() };
  }
  function subset(pool, want, max) {
    const v = pool.map((b) => cents(bookAmount(b)));
    const pick = [];
    let found = null;
    (function go(start, sum) {
      if (found) return;
      if (sum === want && pick.length >= 2) { found = pick.map((i) => pool[i]); return; }
      if (pick.length === max) return;
      for (let i = start; i < pool.length && !found; i++) {
        const s = sum + v[i];
        if (Math.abs(s) > Math.abs(want)) continue;
        pick.push(i); go(i + 1, s); pick.pop();
      }
    })(0, 0);
    return found;
  }

  /** Book lines with the same amount as a statement line, any date (for picking by hand). */
  function sameAmount(line, books) {
    return (books || []).filter((b) => cents(bookAmount(b)) === cents(line.amount))
      .sort((x, y) => gap(x.date, line.date) - gap(y.date, line.date));
  }

  /** What a line left over probably is: { kind, account, label } or null. */
  function guess(line) {
    const d = `${line.desc} ${line.ref}`;
    if (line.amount < 0 && /charge|fee|comm(ission)?\b|stamp duty|service ch|svc ch|sms alert|annual fee|handling|levy|caj|yuran|duti setem|cheque book|chq book|cost of cheque/i.test(d))
      return { kind: 'charges', account: CHARGES_ACCOUNT, label: 'Bank charges' };
    if (line.amount > 0 && /interest|hibah|profit paid|dividend|faedah|keuntungan/i.test(d))
      return { kind: 'interest', account: INTEREST_ACCOUNT, label: 'Interest received' };
    return null;
  }

  /**
   * The journal entry for a statement line Finance posts from the page:
   * money out → debit the account, credit the bank; money in → the other way.
   * The reference names the line, so the posted entry matches it at once.
   */
  function entryFor(line, account, memo) {
    const amt = Math.abs(r2(line.amount));
    const acct = Number(account);
    const lines = line.amount < 0
      ? [{ account: acct, debit: amt, credit: 0 }, { account: BANK_ACCOUNT, debit: 0, credit: amt }]
      : [{ account: BANK_ACCOUNT, debit: amt, credit: 0 }, { account: acct, debit: 0, credit: amt }];
    return { date: line.date, ref: REF_PREFIX + String(line.key || '').slice(0, 14), memo: str(memo || line.desc || 'Bank statement line').slice(0, 200), lines, total: amt };
  }
  /** Accounts a line may be posted to: not the bank itself. */
  const postable = (account) => Number.isInteger(Number(account)) && Number(account) !== BANK_ACCOUNT && Number(account) >= 1000 && Number(account) <= 9999;

  /**
   * The reconciliation for a date: book balance, book lines not on the
   * statement (in transit), and the difference with the statement balance
   * (0 when reconciled).
   */
  function reconcile(bookBalance, unticked, statementBalance) {
    const inTransit = r2((unticked || []).reduce((t, b) => t + bookAmount(b), 0));
    const expected = r2(bookBalance - inTransit);
    const diff = Number.isFinite(statementBalance) ? r2(expected - statementBalance) : NaN;
    return { inTransit, expected, diff, ok: Number.isFinite(diff) && Math.abs(diff) < 0.005 };
  }

  /** Month-end Close: statement lines of these months not yet matched, posted or set aside. */
  function openInMonths(lines, month) {
    return (lines || []).filter((l) => (l.status || 'open') === 'open' && str(l.date).slice(0, 7) <= month);
  }

  /** The statement record for an upload. */
  function statementDoc(p, fileName, by) {
    return {
      fileName: str(fileName).slice(0, 120), from: p.from, to: p.to, lineCount: p.lines.length,
      moneyIn: p.moneyIn, moneyOut: p.moneyOut, closingBalance: Number.isFinite(p.closingBalance) ? p.closingBalance : null,
      importedBy: by.uid, importedByName: str(by.name).slice(0, 80), importedAt: by.at,
    };
  }
  /** A line as stored (stsb_bank_lines/{key}). */
  function lineDoc(line, statementId) {
    return { statementId, date: line.date, desc: line.desc, ref: line.ref, amount: line.amount,
      balance: Number.isFinite(line.balance) ? line.balance : null, status: 'open' };
  }

  const api = { BANK_ACCOUNT, CHARGES_ACCOUNT, INTEREST_ACCOUNT, DATE_WINDOW, MAX_GROUP, REF_PREFIX,
    detectColumns, findHeader, parseDate, parseAmount, hash, lineKey, parse, tokens, refHit, bookAmount, match, sameAmount,
    guess, entryFor, postable, reconcile, openInMonths, statementDoc, lineDoc };
  root.BankImport = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
