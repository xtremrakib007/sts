// Month totals (functions/accounting.js): the reports read month totals plus
// only the entries of the dates they need, and must give exactly the same
// figures as from the whole journal.
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../functions/accounting.js');

// A seeded random journal over 15 months, with a few odd dates
function journal(seed, n) {
  let x = seed;
  const rnd = () => ((x = (x * 1103515245 + 12345) % 2147483648) / 2147483648);
  const accts = [1000, 1010, 1100, 1200, 2000, 2050, 3000, 3900, 4000, 4100, 5000, 6100, 6200, 6950];
  const odd = ['', '2026-1-5', '05/02/2026', undefined, '2026-03-1', 'not a date'];
  const out = [];
  for (let i = 0; i < n; i++) {
    const y = rnd() < 0.5 ? 2025 : 2026, m = 1 + Math.floor(rnd() * 12), d = 1 + Math.floor(rnd() * 28);
    const date = rnd() < 0.03 ? odd[Math.floor(rnd() * odd.length)] : `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const a = accts[Math.floor(rnd() * accts.length)];
    let b = accts[Math.floor(rnd() * accts.length)]; if (b === a) b = 1010;
    const amt = Math.round(rnd() * 100000) / 100;
    const lines = [{ account: a, debit: amt, credit: 0 }, { account: b, debit: 0, credit: amt }];
    if (rnd() < 0.3) { const c = Math.round(rnd() * 5000) / 100; lines.push({ account: 1000, debit: c, credit: 0 }, { account: 4900, debit: 0, credit: c }); }
    out.push({ id: 'e' + String(i).padStart(4, '0'), date, memo: 'entry ' + i, sourceRef: 'R' + i, createdAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z`,
      lines, accounts: [...new Set(lines.map((l) => l.account))] });
  }
  return out; // in document id order, as a whole-collection read returns them
}

// What Firestore returns for where('date' >= lo, <= hi [, accounts contains]): string dates only, by date then id
function query(all, lo, hi, accounts) {
  return all.filter((e) => typeof e.date === 'string' && (lo === null || e.date >= lo) && (hi === null || e.date <= hi)
    && (!accounts || accounts.some((a) => e.accounts.includes(a))))
    .sort((p, q) => (p.date < q.date ? -1 : p.date > q.date ? 1 : p.id < q.id ? -1 : 1));
}

// What the portal does: month totals + the planned ranges
function view(all, kind, from, to, accounts) {
  const T = A.monthTotals(all);
  const months = Object.fromEntries(Object.entries(T.months).map(([m, t]) => [m, t.net]));
  const plan = A.journalPlan(kind, from, to);
  if (plan.all) return { entries: all, plan };
  const read = plan.ranges.flatMap(([lo, hi]) => query(all, lo, hi, accounts));
  const odd = T.odd.slice().sort((p, q) => (p.id < q.id ? -1 : 1));
  return { entries: A.journalView(plan, months, read, odd), plan, reads: read.length };
}

const DATES = ['', '2025-01-01', '2025-03-15', '2025-06-30', '2025-07-01', '2025-12-31', '2026-01-01', '2026-02-14', '2026-02-28', '2026-06-15', '2026-12-31', '2027-02-01'];

test('month totals: net per month in cents, odd dates kept whole', () => {
  const T = A.monthTotals([
    { id: 'a', date: '2026-11-01', lines: [{ account: 1010, debit: 10.1, credit: 0 }, { account: 4000, debit: 0, credit: 10.1 }] },
    { id: 'b', date: '2026-11-30', lines: [{ account: 1010, debit: 0.2, credit: 0 }, { account: 4000, debit: 0, credit: 0.2 }] },
    { id: 'c', date: '2026-12-01', lines: [{ account: 1000, debit: 5, credit: 0 }, { account: 1010, debit: 0, credit: 5 }] },
    { id: 'd', date: '1/12/2026', lines: [{ account: 1000, debit: 1, credit: 0 }, { account: 3000, debit: 0, credit: 1 }] },
  ]);
  assert.deepEqual(T.months, { '2026-11': { net: { 1010: 1030, 4000: -1030 }, count: 2 }, '2026-12': { net: { 1000: 500, 1010: -500 }, count: 1 } });
  assert.deepEqual(T.odd.map((e) => e.id), ['d']);
  assert.equal(A.monthOf('2026-11-05'), '2026-11');
  assert.equal(A.monthOf('2026-1-5'), '');
  assert.equal(A.monthOf(undefined), '');
  assert.deepEqual(A.centsByAccount([{ account: 1000, debit: 1, credit: 0 }, { account: 1000, debit: 0, credit: 1 }]), {});
});

test('plans read only the months and dates a report needs', () => {
  assert.deepEqual(A.journalPlan('asAt', '', '2026-03-15'), { after: null, before: '2026-03', ranges: [['2026-03-00', '2026-03-15']] });
  assert.deepEqual(A.journalPlan('period', '2026-01-10', '2026-03-15'), { after: '2026-01', before: '2026-03', ranges: [['2026-01-10', '2026-01-99'], ['2026-03-00', '2026-03-15']] });
  assert.deepEqual(A.journalPlan('period', '2026-03-01', '2026-03-31').ranges, [['2026-03-01', '2026-03-31']]);
  assert.deepEqual(A.journalPlan('since', '2026-03-10', '2026-04-30'), { after: null, before: '2026-03', ranges: [['2026-03-00', '2026-04-30']] });
  assert.deepEqual(A.journalPlan('since', '', '2026-04-30').ranges, [[null, '2026-04-30']]);
  assert.deepEqual(A.journalPlan('range', '2026-03-10', '2026-03-01').ranges, []);
  assert.deepEqual(A.journalPlan('asAt', '', '15/03/2026'), { all: true });
});

for (const seed of [1, 7, 42]) {
  test(`reports from month totals equal reports from the whole journal (journal ${seed})`, () => {
    const all = journal(seed, 900);
    let reads = 0, checks = 0;
    for (const from of DATES) {
      for (const to of DATES) {
        // Trial balance and balance sheet (as at), profit & loss (period)
        let v = view(all, 'asAt', '', to);
        assert.deepEqual(A.trialBalance(v.entries, to), A.trialBalance(all, to), `TB ${to}`);
        assert.deepEqual(A.balanceSheet(v.entries, to), A.balanceSheet(all, to), `BS ${to}`);
        reads += v.reads || 0;
        v = view(all, 'period', from, to);
        assert.deepEqual(A.profitAndLoss(v.entries, from, to), A.profitAndLoss(all, from, to), `P&L ${from}..${to}`);
        // Ledger of one account, cash flow (opening before `from`)
        for (const acct of [1000, 1010, 4000]) {
          v = view(all, 'since', from, to, [acct]);
          assert.deepEqual(A.ledger(v.entries, acct, from, to), A.ledger(all, acct, from, to), `GL ${acct} ${from}..${to}`);
        }
        v = view(all, 'since', from, to, [1000, 1010]);
        assert.deepEqual(A.cashFlow(v.entries, from, to), A.cashFlow(all, from, to), `CF ${from}..${to}`);
        // Journal list: the entries in the dates, nothing else
        v = view(all, 'range', from, to);
        const pick = (J) => J.filter((e) => e.date >= from && e.date <= to).map((e) => e.id).sort();
        assert.deepEqual(pick(v.entries), pick(all), `list ${from}..${to}`);
        checks++;
      }
    }
    assert.equal(checks, DATES.length * DATES.length);
    // The as-at reports read far fewer entries than the whole journal
    assert.ok(reads / DATES.length < all.length / 3, `as-at reads ${reads / DATES.length} of ${all.length}`);
  });
}

test('month docs: a month split over several docs is added up; nothing until built', () => {
  const docs = [
    { id: '2026-11_0', v: { month: '2026-11', net: { 1010: 1000, 4000: -1000 }, count: 1 } },
    { id: '2026-11_7', v: { month: '2026-11', net: { 1010: 250, 4000: -250 }, count: 1 } },
    { id: '2026-12_3', v: { month: '2026-12', net: { 1000: 500, 1010: -500 }, count: 1 } },
    { id: '_odd', v: { list: [{ id: 'x', date: '', lines: [] }] } },
  ];
  assert.equal(A.readMonthDocs(docs), null, 'not built yet');
  assert.equal(A.readMonthDocs([...docs, { id: '_status', v: { status: 'running' } }]), null);
  const M = A.readMonthDocs([...docs, { id: '_status', v: { status: 'done' } }]);
  assert.deepEqual(M.months, { '2026-11': { 1010: 1250, 4000: -1250 }, '2026-12': { 1000: 500, 1010: -500 } });
  assert.deepEqual(M.odd.map((e) => e.id), ['x']);
  // Totals of a month that net to nothing add no line
  assert.deepEqual(A.monthEntry('2026-10', { 1000: 0, 1010: 5 }).lines, [{ account: 1010, debit: 0.05, credit: 0 }]);
});
