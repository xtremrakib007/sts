'use strict';
// Group view: several companies (each its own copy) as one (functions/group.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../functions/group.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('link codes: project and key, nothing else', () => {
  const key = 'ab'.repeat(32);
  const code = G.makeCode('acme-sg-1', key);
  assert.match(code, /^G1\.[A-Za-z0-9_-]+$/);
  assert.deepEqual(G.parseCode(code), { projectId: 'acme-sg-1', key });
  assert.deepEqual(G.parseCode('  ' + code + '\n'), { projectId: 'acme-sg-1', key }, 'pasted with spaces');
  assert.equal(G.parseCode('G1.' + Buffer.from('evil.com/x:' + key).toString('base64url')), null, 'only a project id');
  assert.equal(G.parseCode('G1.' + Buffer.from('acme-sg-1:short').toString('base64url')), null);
  assert.equal(G.parseCode('G1.' + Buffer.from(`acme-sg-1:${key}:x`).toString('base64url')), null);
  assert.equal(G.parseCode('hello'), null);
  assert.throws(() => G.makeCode('Bad_Project', key));
  assert.throws(() => G.makeCode('acme-sg-1', 'x'));
});

test('periods and figures from the month totals', () => {
  assert.deepEqual(G.period('2026-01', '2026-12'), { from: '2026-01', to: '2026-12', months: 12 });
  assert.throws(() => G.period('2026-12', '2026-01'), /after/);
  assert.throws(() => G.period('2023-01', '2026-12'), /36 months/);
  assert.throws(() => G.period('2026-1', '2026-12'), /Choose/);
  assert.equal(G.lastDay('2026-02'), '2026-02-28');
  assert.equal(G.lastDay('2028-02'), '2028-02-29');
  const months = { '2026-10': { 1010: 100000, 3000: -100000 }, '2026-11': { 1100: 20000, 4000: -20000 }, '2026-12': { 1100: 5000, 4000: -5000 }, '2027-01': { 4000: -999 } };
  assert.deepEqual(G.figuresFromMonths(months, '2026-11', '2026-12'), {
    pl: { 1100: 250, 4000: -250 },
    bs: { 1010: 1000, 3000: -1000, 1100: 250, 4000: -250 },
  });
});

test('rates: the period\'s average for profit, the last day\'s for balances', () => {
  const rates = [{ currency: 'SGD', date: '2026-11-30', rate: 3.2 }, { currency: 'SGD', date: '2026-12-01', rate: 3.3 }, { currency: 'SGD', date: '2026-12-31', rate: 3.4 }];
  assert.equal(G.averageRate(rates, 'SGD', '2026-12', '2026-12'), 3.35);
  assert.equal(G.closingRate(rates, 'SGD', '2026-12'), 3.4);
  assert.equal(G.averageRate(rates, 'SGD', '2027-01', '2027-01'), 3.4, 'none in the period: the latest');
  assert.equal(G.closingRate(rates, 'USD', '2026-12'), null);
});

const SG = () => ({ id: 'sg', name: 'Acme SG', currency: 'SGD',
  ...G.figuresFromMonths({ '2026-11': { 1010: 100000, 3000: -100000 }, '2026-12': { 1100: 50000, 4000: -50000, 5000: 20000, 1200: -20000 } }, '2026-12', '2026-12'),
  ic: { sales: 100, receivable: 100, payable: 0 }, kpi: { sales: 500, cash: 1000, receivable: 500, overdue: 50, payable: 0, waiting: 2 } });
const MY = () => ({ id: 'my', name: 'Acme MY', currency: 'MYR',
  pl: { 4000: -2000, 5000: 800, 6100: 300 }, bs: { 1010: 5000, 1200: -800, 4000: -2000, 5000: 800, 6100: 300, 2000: -430, 3000: -2870 },
  ic: { sales: 0, receivable: 0, payable: 330 }, kpi: { sales: 2000, cash: 5000, receivable: 0, overdue: 0, payable: 430, waiting: 1 } });
const RATES = [{ currency: 'SGD', date: '2026-12-01', rate: 3.3 }, { currency: 'SGD', date: '2026-12-31', rate: 3.4 }];

test('consolidation: converted, eliminated, and the balance sheet still balances', () => {
  const R = G.consolidate([SG(), MY()], { currency: 'MYR', from: '2026-12', to: '2026-12', rates: RATES });
  assert.deepEqual(R.companies.map((c) => [c.id, c.avg, c.close]), [['sg', 3.35, 3.4], ['my', 1, 1]]);
  const sales = R.pl.rows.find((r) => r.account === 4000);
  assert.deepEqual([sales.values.sg, sales.values.my, sales.elim, sales.group], [1675, 2000, -335, 3340], 'SGD 500 at 3.35; group sales of 335 taken out');
  const cogs = R.pl.rows.find((r) => r.account === 5000);
  assert.deepEqual([cogs.values.sg, cogs.elim, cogs.group], [670, -335, 1135]);
  assert.equal(R.pl.netProfit.group, 1005 + 900, 'eliminations do not change the profit');
  assert.equal(R.pl.netProfit.values.sg, 1005);
  const ar = R.bs.rows.find((r) => r.account === 1100), ap = R.bs.rows.find((r) => r.account === 2000);
  assert.deepEqual([ar.values.sg, ar.elim, ar.group], [1700, -340, 1360]);
  assert.deepEqual([ap.values.my, ap.elim, ap.group], [430, -330, 100]);
  assert.deepEqual(R.ic, { sales: 335, receivable: 340, payable: 330, difference: 10 });
  assert.equal(R.bs.intercompany.group, -10, 'the difference is shown, to be checked');
  assert.equal(R.bs.profitToDate.values.sg, 1020, 'profit to date at the closing rate');
  assert.equal(R.bs.rounding, 0);
  assert.equal(R.bs.assets.group, r(R.bs.liabilities.group + R.bs.equity.group), 'balances');
  assert.deepEqual(R.kpi.find((k) => k.id === 'sg'), { id: 'sg', name: 'Acme SG', currency: 'SGD', avg: 3.35, close: 3.4, sales: 1675, cash: 3400, receivable: 1700, overdue: 170, payable: 0, waiting: 2,
    own: { sales: 500, cash: 1000, receivable: 500, overdue: 50, payable: 0 } });
  assert.deepEqual(R.kpiTotal, { sales: 3675, cash: 8400, receivable: 1700, overdue: 170, payable: 430, waiting: 3 });
  const csv = G.csv(R).split('\n');
  assert.equal(csv[0], 'Section,Account,Name,Acme SG,Acme MY,Eliminations,Group (MYR)');
  assert.ok(csv.some((l) => l.startsWith('Profit & loss,,Net profit,1005.00,900.00,0.00,1905.00')));
});
const r = (n) => Math.round(n * 100) / 100;

test('a company without a rate, or that did not answer, is left out and named', () => {
  const R = G.consolidate([SG(), MY(), { id: 'bd', name: 'Acme BD', error: 'did not answer in time' }], { currency: 'MYR', from: '2026-12', to: '2026-12', rates: [] });
  assert.deepEqual(R.companies.map((c) => c.id), ['my']);
  assert.deepEqual(R.skipped, [{ id: 'sg', name: 'Acme SG', why: 'No SGD rate (💱 Exchange rates)' }, { id: 'bd', name: 'Acme BD', why: 'did not answer in time' }]);
  // what arrives from another company is cleaned: numbers only, nothing extra
  const c = G.cleanFigures({ name: 'X'.repeat(100), currency: 'SGD', pl: { 4000: '-12.346', evil: 1, 1010: 'x' }, bs: {}, ic: { sales: 'a' }, kpi: { waiting: -3 }, extra: 'drop' });
  assert.equal(c.name.length, 80);
  assert.deepEqual(c.pl, { 4000: -12.35 });
  assert.equal(c.ic.sales, 0);
  assert.equal(c.kpi.waiting, 0);
  assert.equal('extra' in c, false);
});

test('server: key only as a hash, owner adds, Director and owner read', () => {
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.groupApi = functions\.runWith\(\{ timeoutSeconds: 120 \}\)\.https\.onRequest/);
  assert.match(fn, /keyHash: _sha\(key\)/);
  assert.match(fn, /crypto\.timingSafeEqual\(Buffer\.from\(want\), Buffer\.from\(got\)\)/);
  assert.match(fn, /https:\/\/us-central1-\$\{projectId\}\.cloudfunctions\.net\/groupApi\/figures/);
  assert.match(fn, /if \(!who\.owner\) \{ res\.status\(403\)\.json\(\{ error: 'Only the owner adds or removes group companies\.' \}\)/);
  assert.match(fn, /if \(!who\.owner && !who\.director\)/);
  assert.match(fn, /await _grpKeys\(\)\.doc\(L\.projectId\)\.set\(\{ key: L\.key, at: nowIso \}\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_group_keys\/\{id\} \{\s*allow read, write: if false;/);
  assert.match(rules, /match \/stsb_group_link\/\{id\} \{\s*allow read, write: if false;/);
  assert.match(rules, /match \/stsb_group_members\/\{id\} \{\s*allow read: if isStsbERPAdmin\(\) \|\| isStsbDirector\(\);\s*allow write: if false;/);
  assert.match(rules, /configId == 'groupParties' && isStsbDirector\(\)/);
});

test('ERP: the Group page for the Director and the owner', () => {
  const p = read('public/portal/index.html');
  assert.ok(p.indexOf('/vendor/group.js') > 0);
  assert.match(read('build.js'), /'functions\/group\.js': 'vendor\/group\.js'/);
  assert.match(p, /group: \(\) => window\.groupPage\(\)/);
  assert.match(p, /data-page="group" onclick="goPage\('group'\)"/);
  assert.match(p, /window\.groupPage = async function/);
  assert.match(read('js/roles.js'), /'security', 'group'/);
  assert.match(read('js/plan.js'), /'security', 'group'/);
});
