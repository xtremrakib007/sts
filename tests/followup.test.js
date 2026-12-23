// Collection follow-ups, promises to pay and collection targets (js/followup.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
global.OutletAccount = require('../js/outlet-account.js');
global.SalesTargets = require('../js/targets.js');
const F = require('../js/followup.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const today = '2026-12-23';

test('the server copy is the same file', () => {
  assert.equal(read('functions/followup.js'), read('js/followup.js'));
});

test('an open promise to pay (stsb_promises): late, today, upcoming', () => {
  assert.equal(F.promiseState(null, today), null);
  assert.equal(F.promiseState({ amount: 100, dueDate: today, status: 'kept' }, today), null, 'only open ones');
  assert.deepEqual(F.promiseState({ id: 'p1', amount: 500, paid: 120, dueDate: '2026-12-20', status: 'open' }, today), { state: 'late', left: 380, amount: 500, date: '2026-12-20', id: 'p1' });
  assert.equal(F.promiseState({ amount: 100, dueDate: today, status: 'open' }, today).state, 'today');
  assert.equal(F.promiseState({ amount: 100, dueDate: '2026-12-30', status: 'open' }, today).state, 'upcoming');
});

test('the list: late promises, promises today and follow-ups due first, then the longest overdue', () => {
  const credit = { paymentType: 'credit', creditTerm: '30' };
  const outlets = [
    { id: 'a', name: 'A', ...credit },
    { id: 'b', name: 'B', ...credit },
    { id: 'c', name: 'C', ...credit },
    { id: 'd', name: 'D', ...credit, followUp: { note: 'Call back', next: today } },
    { id: 'e', name: 'E', ...credit },
    { id: 'f', name: 'F (paid)', ...credit },
    { id: 'g', name: 'G', ...credit },
  ];
  const orders = [
    { outletId: 'a', date: '2026-10-01', total: 100 }, { outletId: 'e', date: '2026-11-01', total: 900 },
    { outletId: 'b', date: '2026-12-10', total: 100 }, { outletId: 'c', date: '2026-12-10', total: 100 },
    { outletId: 'd', date: '2026-12-10', total: 100 }, { outletId: 'f', date: '2026-10-01', total: 100 },
    { outletId: 'g', date: '2026-12-15', total: 80 },
  ];
  const collections = [{ outletId: 'f', amount: 100, date: '2026-12-01' }];
  const promises = {
    b: { amount: 100, dueDate: '2026-12-21', status: 'open' }, c: { amount: 100, dueDate: today, status: 'open' },
    g: { amount: 50, dueDate: '2026-12-28', status: 'open' },
  };
  const rows = F.list({ outlets, orders, collections, promises, today });
  assert.deepEqual(rows.map((r) => [r.outlet.id, r.flag]), [['b', 'late'], ['c', 'today'], ['d', 'follow'], ['a', 'overdue'], ['e', 'overdue'], ['g', 'upcoming']]);
  assert.equal(rows[3].overdue.overdueDays, 83);
  assert.equal(rows[0].label[0], '⚠️ Promise late');
});

test('a follow-up entry: checked, kept on the outlet with the last 10', () => {
  const base = { by: 'u1', byName: 'Ali', now: '2026-12-23T04:00:00Z', today };
  assert.match(F.entry({ ...base, note: '' }).error, /Write what the customer said/);
  assert.match(F.entry({ ...base, note: 'x'.repeat(301) }).error, /too long/);
  assert.match(F.entry({ ...base, note: 'ok', next: '2026-12-01' }).error, /next follow-up/);
  assert.match(F.entry({ ...base, note: 'ok', next: '2027-06-01' }).error, /next follow-up/);
  const old = Array.from({ length: 10 }, (_, i) => ({ note: 'n' + i }));
  const { patch } = F.entry({ ...base, outlet: { followUps: old }, note: 'Owner away', next: '2026-12-26' });
  assert.deepEqual(patch.followUp, { note: 'Owner away', next: '2026-12-26', at: base.now, by: 'u1', byName: 'Ali' });
  assert.equal(patch.followUps.length, 10);
  assert.equal(patch.followUps[0].note, 'Owner away');
  assert.equal(patch.followUps[9].note, 'n8');
  assert.deepEqual(Object.keys(patch).sort(), ['followUp', 'followUps'], 'only these outlet fields (reps may update outlets; no server-only field)');
  assert.ok(F.entry({ ...base, next: '2026-12-24' }).patch, 'a date alone is fine');
});

test('the morning push: one per rep, the follow-ups due today or earlier', () => {
  const credit = { paymentType: 'credit', creditTerm: '30' };
  const outlets = [
    { id: 'a', name: 'Kedai A', ...credit, assignedRepId: 'r1', followUp: { next: today, by: 'r1' } },
    { id: 'b', name: 'Kedai B', ...credit, assignedRepId: 'r1', followUp: { next: '2026-12-20' } },
    { id: 'c', name: 'Kedai C', ...credit, assignedRepId: 'r2', followUp: { next: '2026-12-29' } },
    { id: 'd', name: 'Kedai D', ...credit, assignedRepId: 'r2', followUp: { next: today } },
  ];
  const orders = ['a', 'b', 'c', 'd'].map((id) => ({ outletId: id, date: '2026-12-01', total: 50 }));
  const collections = [{ outletId: 'd', amount: 50, date: '2026-12-22' }];
  const rows = F.list({ outlets, orders, collections, today });
  const r = F.reminders({ rows, today });
  assert.equal(r.length, 1, 'C is later; D has paid');
  assert.deepEqual(r[0], { repId: 'r1', zoneId: null, title: '📞 2 outlets to follow up today', body: 'Kedai A, Kedai B', outlets: ['a', 'b'] });
});

test('wired in: Sales App, ERP, server; promises are the existing Promise to pay', () => {
  const col = read('js/collections.js');
  assert.ok(col.includes('FollowUp.list({ outlets: mine, orders, collections, promises: promises || {}, today: todayStr() })'));
  assert.ok(col.includes("sfUpdate('outlets', outletId, res.patch)") && col.includes("openPromise('${o.id}')"));
  assert.ok(!/stsb_promises|outlet\.promise\b/.test(col), 'no second promise store');
  assert.ok(col.includes('FollowUp.collectProgress({ collections: all, target: Number(t.collect)'));
  const html = read('index.html');
  assert.ok(html.indexOf('js/followup.js') > html.indexOf('js/collect.js') && html.indexOf('js/followup.js') < html.indexOf('js/collections.js'));
  assert.ok(html.includes('id="colTarget"') && html.includes('id="targetCollect"'));
  assert.ok(read('build.js').includes("'js/followup.js': 'vendor/followup.js'") && read('build.js').includes('|collect|statement|followup|'));
  assert.ok(read('js/misc.js').includes('const _tdata={userId,month,amount,collect,lines,'));
  const erp = read('public/portal/index.html');
  assert.match(erp, /<script defer src="\/vendor\/followup\.js(\?v=[0-9a-f]+)?"><\/script>/);
  assert.ok(erp.includes("id=\"rtCollect\"") && erp.includes('const data = { userId: who, month: D.m, amount, collect, lines,'));
  assert.ok(erp.includes('Rank by collection'));
  const fn = read('functions/index.js');
  assert.ok(fn.includes("exports.followUpReminderDaily = functions.pubsub.schedule('35 8 * * *').timeZone(LOC.timeZone)"));
  assert.ok(read('js/promises-ui.js').includes("document.getElementById('pageCollection')?.classList.contains('active'))loadOutletDues()"));
  assert.ok(!read('firestore.rules').includes('followUps'), 'no rules change: reps already update outlets');
});

test('collection target: this month\'s counted payments against it, with the pace', () => {
  const cols = [
    { amount: 400, date: '2026-12-02', createdBy: 'r1' }, { amount: 600, date: '2026-12-20', createdBy: 'r1' },
    { amount: 500, date: '2026-12-20', createdBy: 'r1', status: 'rejected' }, { amount: 900, date: '2026-12-20', createdBy: 'r2' },
    { amount: 100, date: '2026-11-30', createdBy: 'r1' },
  ];
  const p = F.collectProgress({ collections: cols, target: 2000, month: '2026-12', today, uid: 'r1' });
  assert.equal(p.achieved, 1000);
  assert.equal(p.pct, 50);
  assert.equal(p.pace, 'behind');
  assert.equal(F.collectProgress({ collections: cols, target: 0, month: '2026-12', today }).achieved, 1900);
});
