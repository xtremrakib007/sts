'use strict';
// SaaS: automatic reminders before a payment (functions/plan-reminder.js, planReminder).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const PR = require('../functions/plan-reminder.js');
const Plan = require('../js/plan.js');
const SP = require('../saas/plan.js');

const p = Plan.of({ status: 'active', dueDate: '2027-01-10', graceDays: 7, payUrl: 'https://pay.rssmart.org/k' });

test('7 days, 1 day, the day itself and the day before the lock; nothing else', () => {
  const tags = {};
  for (let d = 1; d <= 31; d++) { const day = `2027-01-${String(d).padStart(2, '0')}`; const r = PR.due(p, day); if (r) tags[day] = r.tag; }
  assert.deepEqual(tags, { '2027-01-03': 'd7', '2027-01-09': 'd1', '2027-01-10': 'd0', '2027-01-17': 'lock' });
  assert.equal(PR.due(Plan.of(null), '2027-01-03'), null, 'Sairah: no plan');
  assert.equal(PR.due(Plan.of({ status: 'suspended', dueDate: '2027-01-10' }), '2027-01-03'), null);
  assert.equal(PR.due(p, '2027-01-18'), null, 'locked by then');
});

test('messages: trial or payment, English or Malay, with the pay link', () => {
  const m = PR.message(p, PR.due(p, '2027-01-03'), { company: 'Kedai Maju', trial: true });
  assert.equal(m.title, '💳 RsSmart payment');
  assert.match(m.body, /^Your RsSmart free trial ends in 7 days \(10 January 2027\)\. Tap to pay\.$/);
  assert.match(m.text, /^\*Kedai Maju\*\nYour RsSmart free trial ends in 7 days \(10 January 2027\)\. If it is not paid, the app locks on 17 January 2027\.\nYour data stays safe\.\nPay here: https:\/\/pay\.rssmart\.org\/k\n— RsSmart$/);
  const lock = PR.message(p, PR.due(p, '2027-01-17'), { lang: 'ms' });
  assert.equal(lock.title, '⚠️ Aplikasi dikunci esok');
  assert.match(lock.text, /dikunci esok/);
  assert.match(PR.message(Plan.of({ dueDate: '2027-01-10' }), PR.due(Plan.of({ dueDate: '2027-01-10' }), '2027-01-09'), {}).text, /Your RsSmart subscription ends tomorrow[\s\S]*support@rssmart\.org/);
});

test('the profile says trial; a payment ends it; the job sends each once', () => {
  assert.equal(SP.subscriptionOf({ status: 'trial', plan: {} }).trial, true);
  assert.equal(SP.subscriptionOf({ status: 'active', plan: {} }).trial, false);
  assert.equal(SP.change({ status: 'trial', plan: { dueDate: '2027-01-10' } }, { status: 'active', due: '2027-02-10' }).status, 'active');
  assert.equal(SP.change({ status: 'trial', plan: {} }, { users: 5 }).status, 'trial');
  const idx = fs.readFileSync(path.join(__dirname, '..', 'functions/index.js'), 'utf8');
  assert.match(idx, /exports\.planReminder = functions\.pubsub\.schedule\('7 9 \* \* \*'\)/);
  assert.match(idx, /db\(\)\.doc\(`planReminders\/\$\{p\.dueDate\}_\$\{r\.tag\}`\)\.create\(/);
  assert.match(idx, /_waOut\(`plan_\$\{p\.dueDate\}_\$\{r\.tag\}_\$\{to\}`/);
});
