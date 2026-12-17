const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../functions/payment-reminder.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const today = '2026-12-17';
const outlet = (id, extra = {}) => ({ id, name: 'Kedai ' + id, contact: 'Pak ' + id, phone: '012-345 6789', paymentType: 'credit', creditTerm: '30',
  portalToken: 'a'.repeat(32), ...extra });
const order = (outletId, date, total) => ({ outletId, date, total, status: 'Delivered' });
const base = {
  today, company: 'Sairah Trading', sign: 'SAIRAH TRADING SDN BHD', portalBase: 'https://sales.example/customer?t=', now: 'T',
  cfg: { enabled: true, hour: 10, afterDays: 1, everyDays: 7, minAmount: 10, maxPerBill: 3 },
  outlets: [
    outlet('A'),                                               // 40 days old bill: 10 days overdue
    outlet('B'),                                               // paid
    outlet('C', { paymentType: 'cash' }),                      // not on credit
    outlet('D', { phone: '' }),                                // no number
    outlet('E', { whatsappOptOut: true }),                     // opted out
    outlet('F', { creditTerm: 'bill_to_bill' }),               // two bills: the older is overdue
    outlet('G'),                                               // only RM 5 overdue
  ],
  orders: [
    order('A', '2026-11-07', 300), order('A', '2026-12-10', 200),
    order('B', '2026-10-01', 100),
    order('C', '2026-10-01', 100), order('D', '2026-10-01', 100), order('E', '2026-10-01', 100),
    order('F', '2026-12-01', 80), order('F', '2026-12-15', 60),
    order('G', '2026-10-01', 5),
  ],
  collections: [{ outletId: 'B', amount: 100 }, { outletId: 'A', amount: 50 }],
  reminders: {},
};

test('who gets a reminder today', () => {
  const r = P.plan(base);
  assert.deepEqual(r.send.map((s) => s.outletId), ['A', 'F']);
  assert.deepEqual(r.skipped, { no_mobile: 1, opted_out: 1, small: 1 });
  assert.equal(r.overdue, 5);
  const a = r.send[0];
  assert.equal(a.to, '60123456789');
  assert.equal(a.id, 'payrem_A_2026-12-17');
  assert.equal(a.doc.event, 'payment_reminder');
  assert.equal(a.doc.overdueAmount, 250);
  assert.deepEqual(a.record, { lastDay: today, oldest: '2026-11-07', count: 1, lastAmount: 250, lastTo: '60123456789', at: 'T' });
});

test('the message: overdue amount, term, oldest bill, balance, portal link', () => {
  const t = P.plan(base).send[0].doc.text;
  assert.match(t, /^Hi Pak A,/);
  assert.match(t, /friendly reminder from Sairah Trading/);
  assert.match(t, /Overdue: \*RM 250\.00\*/);
  assert.match(t, /1 bill past your 30-day credit term, the oldest from 2026-11-07 \(40 days ago\)/);
  assert.match(t, /Total balance: RM 450\.00/);
  assert.match(t, /https:\/\/sales\.example\/customer\?t=a{32}/);
  assert.match(t, /If you have already paid/);
  assert.match(t, /— SAIRAH TRADING SDN BHD$/);
  const f = P.plan(base).send[1].doc.text;
  assert.match(f, /past your Bill to Bill term/);
  const ms = P.plan({ ...base, cfg: { ...base.cfg, lang: 'ms' } }).send[0].doc.text;
  assert.match(ms, /^Salam Pak A,/);
  assert.match(ms, /Tertunggak: \*RM 250\.00\*/);
  assert.match(ms, /terma kredit 30 hari/);
  const both = P.plan({ ...base, cfg: { ...base.cfg, lang: 'both' } }).send[0].doc.text;
  assert.ok(both.includes('Hi Pak A,') && both.includes('Salam Pak A,'));
});

test('repeats every N days, at most N times for the same oldest bill', () => {
  const od = { overdueDays: 10, overdueAmount: 250, oldest: '2026-11-07' };
  const c = base.cfg;
  assert.deepEqual(P.decide(od, null, c, today), { send: true, why: 'due', count: 1 });
  assert.equal(P.decide(od, { lastDay: '2026-12-14', oldest: '2026-11-07', count: 1 }, c, today).why, 'sent_recently');
  assert.deepEqual(P.decide(od, { lastDay: '2026-12-10', oldest: '2026-11-07', count: 1 }, c, today), { send: true, why: 'due', count: 2 });
  assert.equal(P.decide(od, { lastDay: '2026-12-01', oldest: '2026-11-07', count: 3 }, c, today).why, 'max_reached');
  // A newer bill is now the oldest unpaid: the count starts again
  assert.deepEqual(P.decide({ ...od, oldest: '2026-11-20' }, { lastDay: '2026-12-01', oldest: '2026-11-07', count: 3 }, c, today), { send: true, why: 'due', count: 1 });
  assert.equal(P.decide({ ...od, overdueDays: 2 }, null, { ...c, afterDays: 3 }, today).why, 'too_soon');
  assert.equal(P.decide(null, null, c, today).why, 'not_overdue');
});

test('once a day, at or after the hour; off by default', () => {
  assert.equal(P.runDue({}, { day: today, hour: 12 }), false);
  assert.equal(P.runDue({ enabled: true, hour: 10 }, { day: today, hour: 9 }), false);
  assert.equal(P.runDue({ enabled: true, hour: 10 }, { day: today, hour: 10 }), true);
  assert.equal(P.runDue({ enabled: true, hour: 10, lastRunDay: today }, { day: today, hour: 15 }), false);
  assert.deepEqual(P.config({ hour: 30, everyDays: 0, lang: 'xx' }).hour, 23);
  assert.equal(P.config({ everyDays: 0 }).everyDays, 1);
  assert.equal(P.config({ lang: 'xx' }).lang, 'en');
});

test('wired in: daily job, Send now, ERP settings, outbox and rules', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.paymentRemindersHourly = /);
  assert.match(idx, /exports\.paymentRemindersRunNow = /);
  assert.match(idx, /waOutbox\/\$\{m\.id\}/);
  const erp = read('public/portal/index.html');
  assert.ok(erp.includes("doc(_db, C('config'), 'paymentReminders')") && erp.includes('id="payRemCard"'));
  assert.ok(erp.includes("['payment_reminder', '💳 Payment reminder (overdue bills)']"));
  assert.match(erp, /loadDuesReminder\(\);loadPaymentReminders\(\)/);
  assert.match(read('firestore.rules'), /match \/payReminders\/\{outletId\} \{[\s\S]*?allow write: if false;/);
});
