// ⛔ Stop supply (functions/supply-stop.js) and stepped WhatsApp payment
// reminders (functions/payment-reminder.js steps).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const SS = require('../functions/supply-stop');
const P = require('../functions/payment-reminder');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('a stopped outlet: the order hold and the outlet fields', () => {
  const rec = { status: 'stopped', reason: 'Cheque bounced', stoppedAt: '2026-12-20T09:00:00Z', stoppedByName: 'Aina', auto: false };
  assert.ok(SS.isStopped(rec));
  assert.deepEqual(SS.orderHold(rec, 250), { status: 'pending', reason: 'stopped', stopReason: 'Cheque bounced', stoppedAt: '2026-12-20T09:00:00Z', stoppedByName: 'Aina', auto: false, orderTotal: 250, limit: 0, outstanding: 0, exceededBy: 0 });
  assert.deepEqual(SS.outletPatch(rec), { supplyStopped: true, supplyStopReason: 'Cheque bounced', supplyStoppedAt: '2026-12-20T09:00:00Z' });
  const rel = { ...rec, status: 'released' };
  assert.equal(SS.orderHold(rel, 250), null);
  assert.deepEqual(SS.outletPatch(rel), { supplyStopped: false, supplyStopReason: '', supplyStoppedAt: '' });
});

test('stopping by itself: long overdue, not already stopped, not just released', () => {
  const row = (id, days) => ({ outlet: { id, name: id.toUpperCase() }, od: { overdueDays: days, overdueAmount: 500 } });
  const rows = [row('a', 75), row('b', 30), row('c', 90), row('d', 61), row('e', 120)];
  const stops = { c: { status: 'stopped' }, d: { status: 'released', releasedAt: '2026-12-18T10:00:00Z' }, e: { status: 'released', releasedAt: '2026-12-01T10:00:00Z' } };
  assert.deepEqual(SS.autoPlan(rows, stops, { auto: false }, '2026-12-21'), [], 'off by default');
  const plan = SS.autoPlan(rows, stops, { auto: true, afterDays: 60, graceDays: 7 }, '2026-12-21');
  assert.deepEqual(plan.map((p) => p.outletId), ['e', 'a'], 'oldest first; c already stopped; d released 3 days ago');
  assert.match(plan[1].reason, /^Bills 75 days past the credit term/);
  assert.deepEqual(SS.config({ afterDays: 'x', graceDays: -3 }), { auto: false, afterDays: 60, graceDays: 0 });
});

test('payment reminders on set days get firmer', () => {
  const od = (days, oldest = '2026-12-01') => ({ overdueDays: days, overdueAmount: 100, oldest, overdueBills: 1, termDays: 7 });
  const c = { steps: '14, 3, 7' };
  assert.deepEqual(P.config(c).steps, [3, 7, 14]);
  assert.deepEqual(P.config({}).steps, [], 'none by default: every N days as before');
  assert.equal(P.decide(od(2), null, c, '2026-12-21').why, 'too_soon');
  assert.deepEqual(P.decide(od(4), null, c, '2026-12-21'), { send: true, why: 'due', count: 1, tone: 'friendly' });
  assert.deepEqual(P.decide(od(8), { oldest: '2026-12-01', count: 1, lastDay: '2026-12-17' }, c, '2026-12-21'), { send: true, why: 'due', count: 2, tone: 'second' });
  assert.equal(P.decide(od(8), { oldest: '2026-12-01', count: 2, lastDay: '2026-12-20' }, c, '2026-12-21').why, 'too_soon');
  assert.deepEqual(P.decide(od(15), { oldest: '2026-12-01', count: 2, lastDay: '2026-12-20' }, c, '2026-12-21'), { send: true, why: 'due', count: 3, tone: 'final' });
  assert.equal(P.decide(od(30), { oldest: '2026-12-01', count: 3, lastDay: '2026-12-20' }, c, '2026-12-21').why, 'max_reached');
  assert.equal(P.decide(od(15, '2026-12-05'), { oldest: '2026-12-01', count: 3 }, c, '2026-12-21').count, 1, 'a new oldest bill starts again');
  const text = (tone, lang) => P.buildText({ outlet: { name: 'Kedai Ali' }, od: od(15), total: 100, company: 'ST', lang, tone });
  assert.match(text('friendly', 'en'), /This is a friendly reminder from ST\./);
  assert.match(text('second', 'en'), /This is a second reminder from ST\./);
  assert.match(text('final', 'en'), /final reminder from ST\. Please pay now: supply may be stopped/);
  assert.match(text('final', 'ms'), /peringatan terakhir daripada ST\. Sila bayar sekarang: bekalan mungkin dihentikan/);
});

test('wiring: server, Sales App, ERP, rules', () => {
  const fn = read('functions/index.js');
  assert.match(fn, /const SS = require\('\.\/supply-stop'\);/);
  assert.match(fn, /const stopHold = stop && stop\.exists \? SS\.orderHold\(stop\.data\(\), after\.total\) : null;/);
  assert.match(fn, /exports\.supplyStopChanged = functions\.firestore\.document\(`\$\{erp\.erpCol\('supply_stops'\)\}\/\{outletId\}`\)\.onWrite/);
  assert.match(fn, /exports\.supplyStopDaily = [^\n]*schedule\('every day 07:40'\)/);
  const app = read('js/orders.js');
  assert.match(app, /if\(stopOutlet&&stopOutlet\.supplyStopped\)\{\s*if\(!isAdmin\(\)\)\{alert\(/, 'reps cannot place the order');
  assert.match(app, /if\(h\.reason==='stopped'\)lines\.push\(`Supply stopped by Finance:/);
  assert.match(app, /⛔ Supply stopped by Finance: \$\{escH\(stopO\.supplyStopReason/);
  const p = read('public/portal/index.html');
  assert.match(p, /\['stops', '⛔ Stop supply'\]/);
  assert.match(p, /setDoc\(doc\(_db, C\('supply_stops'\), o\.id\), \{ outletId: o\.id, outletName: o\.name, status: 'stopped', reason, auto: false, stoppedBy: me\.uid/);
  assert.match(p, /addDoc\(collection\(_db, C\('supply_stop_log'\)\), \{ outletId: id, outletName: s\.outletName \|\| id, action: 'released', reason/);
  assert.match(p, /id="prSteps"/);
  assert.match(p, /<script defer src="\/vendor\/supply-stop\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'functions\/supply-stop\.js': 'vendor\/supply-stop\.js'/);
  const rules = read('firestore.rules');
  assert.match(rules, /function _outletServerKeys\(\) \{ return \['writtenOff', 'writtenOffAt', 'supplyStopped', 'supplyStopReason', 'supplyStoppedAt'\]; \}/, 'reps cannot clear a stop on the outlet');
  assert.match(rules, /match \/stsb_supply_stops\/\{outletId\} \{/);
  assert.match(rules, /match \/stsb_supply_stop_log\/\{id\} \{[\s\S]*?allow update, delete: if false;/);
});
