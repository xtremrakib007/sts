// My earnings this month (js/earnings.js): salary, allowances, commission
// with the payroll's own rule, next slab, month end, and the home card.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../js/earnings.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const orders = [
  { createdBy: 'r1', date: '2026-12-02', total: 6000, status: 'Delivered' },
  { createdBy: 'r1', date: '2026-12-10', total: 3000, status: 'Pending' },
  { createdBy: 'r1', date: '2026-12-11', total: 999, status: 'Cancelled' },
  { createdBy: 'r2', date: '2026-12-11', total: 5000, status: 'Delivered' },
  { createdBy: 'r1', date: '2026-11-30', total: 7000, status: 'Delivered' },
];
const emp = { pay: { type: 'monthly', rate: 1800, allowances: [{ label: 'Phone', amount: 50, per: 'month' }, { label: 'Meal', amount: 10, per: 'day' }],
  commission: { basis: 'sales', pct: 1, slabs: [{ from: 10000, pct: 2 }, { from: 20000, pct: 3 }] } } };

test('so far: salary, allowances, commission on this month\'s own sales, approved claims', () => {
  const e = E.estimate({ uid: 'r1', emp, orders, daysWorked: 12, month: '2026-12', today: '2026-12-15',
    claims: [{ status: 'approved', amount: 40 }, { status: 'approved', amount: 99, payrollMonth: '2026-11' }, { status: 'approved', kind: 'overtime', amount: 5 }] });
  assert.equal(e.base, 9000);
  assert.equal(e.pct, 1);
  assert.equal(e.commission, 90);
  assert.equal(e.basic, 1800);
  assert.equal(e.allowances, 170);
  assert.equal(e.claimsDue, 40);
  assert.equal(e.soFar, 2100);
  assert.deepEqual(e.next, { from: 10000, pct: 2, need: 1000, gain: 110 });
  // pace: 9000 in 15 of 31 days → 18600 → 2%
  assert.equal(e.projectedBase, 18600);
  assert.equal(e.projectedCommission, 372);
  assert.equal(e.projectedTotal, 2382);
});

test('basis delivered or collected; daily pay; no pay set up', () => {
  const d = E.estimate({ uid: 'r1', emp: { pay: { ...emp.pay, commission: { basis: 'delivered', pct: 2 } } }, orders, month: '2026-12', today: '2026-12-15' });
  assert.equal(d.base, 6000);
  assert.equal(d.commission, 120);
  assert.equal(d.next, null);
  const c = E.estimate({ uid: 'r1', emp: { pay: { commission: { basis: 'collected', pct: 5 } } }, collections: [{ createdBy: 'r1', date: '2026-12-03', amount: 400 }], month: '2026-12', today: '2026-12-15' });
  assert.equal(c.commission, 20);
  const daily = E.estimate({ uid: 'r1', emp: { pay: { type: 'daily', rate: 80 } }, daysWorked: 10, month: '2026-12', today: '2026-12-15' });
  assert.equal(daily.basic, 800);
  assert.equal(daily.hasRule, false);
  assert.equal(E.estimate({ uid: 'r1', emp: null, month: '2026-12', today: '2026-12-15' }).hasPay, false);
});

test('the app: card under the target, hidden amounts, script order', () => {
  const misc = read('js/misc.js');
  assert.match(misc, /MyEarnings\.estimate\(/);
  assert.match(misc, /_earn\.show\?fmt\(v\):'RM •••'/);
  assert.match(read('js/dashboard.js'), /loadMyEarnings\(\)/);
  const html = read('index.html');
  assert.ok(html.indexOf('js/hr-payroll.js') < html.indexOf('js/earnings.js'));
  assert.match(html, /id="earnBox"/);
  assert.match(read('build.js'), /\|hr-payroll\|earnings\|/);
});
