const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../js/fixed-assets.js');
const A = require('../functions/accounting.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const van = (o = {}) => ({ name: 'Van', category: 'vehicle', cost: 60000, residual: 6000, purchaseDate: '2026-01-15', lifeMonths: 60, fundedBy: 'bank', status: 'active', ...o });
const net = (lines) => A.netByAccount(lines);

test('the server copy is the same file', () => {
  assert.equal(read('functions/fixed-assets.js'), read('js/fixed-assets.js'));
});

test('checks: name, category, cost, date, life, residual, how it was paid', () => {
  assert.equal(F.problem(van()), '');
  assert.match(F.problem(van({ name: ' ' })), /name/);
  assert.match(F.problem(van({ category: 'boat' })), /category/);
  assert.match(F.problem(van({ cost: 0 })), /cost/);
  assert.match(F.problem(van({ lifeMonths: 0 })), /life/);
  assert.match(F.problem(van({ residual: 60000 })), /residual/);
  assert.match(F.problem(van({ fundedBy: 'magic' })), /paid/);
  assert.match(F.problem(van({ startMonth: '2025-12' })), /before the purchase/);
});

test('straight line: equal months from the purchase month, totals exactly cost less residual', () => {
  const s = F.schedule(van({ cost: 1000, residual: 0, lifeMonths: 3 }));
  assert.deepEqual(s, [{ month: '2026-01', amount: 333.33 }, { month: '2026-02', amount: 333.33 }, { month: '2026-03', amount: 333.34 }]);
  assert.equal(F.schedule(van()).length, 60);
  assert.equal(F.schedule(van()).at(-1).month, '2030-12');
});

test('already owned: depreciation taken before, the rest spread over the remaining life', () => {
  const a = van({ fundedBy: 'opening', purchaseDate: '2024-01-01', startMonth: '2026-01', openingDepreciation: 21600 });
  const s = F.schedule(a);
  assert.equal(s.length, 36);
  assert.equal(s[0].amount, 900);
  assert.equal(F.valueAt(a, '2026-12').bookValue, 60000 - 21600 - 10800);
});

test('only finished months not yet posted are due; disposal stops it; void posts nothing', () => {
  assert.deepEqual(F.due(van(), ['2026-01'], '2026-03').map((x) => x.month), ['2026-02', '2026-03']);
  assert.equal(F.lastFinishedMonth('2026-01-05'), '2025-12');
  assert.equal(F.schedule(van({ status: 'disposed', disposedOn: '2026-04-10' })).length, 3);
  assert.deepEqual(F.due(van({ status: 'void' }), [], '2027-01'), []);
});

test('books: bought, opening, depreciation and disposal with gain or loss, always balanced', () => {
  const bought = A.postingsFor('fixed_asset', van());
  assert.deepEqual(net(bought.lines), { 1500: 60000, 1010: -60000 });
  const opening = A.postingsFor('fixed_asset', van({ fundedBy: 'opening', openingDepreciation: 5000 }));
  assert.deepEqual(net(opening.lines), { 1500: 60000, 3900: -55000, 1590: -5000 });
  assert.deepEqual(net(A.postingsFor('depreciation', { date: '2026-01-31', amount: 900 }).lines), { 6970: 900, 1590: -900 });
  const sold = A.postingsFor('fixed_asset', van({ status: 'disposed', disposedOn: '2027-01-10', accumulated: 10800, disposalProceeds: 50000, disposalMethod: 'bank' }));
  assert.ok(A.balanced(sold.lines));
  assert.deepEqual(net(sold.lines), { 1500: 0, 1010: -10000, 1590: 10800, 4900: -800 });
  const scrapped = A.postingsFor('fixed_asset', van({ status: 'disposed', disposedOn: '2027-01-10', accumulated: 10800, disposalProceeds: 0, disposalMethod: 'cash' }));
  assert.equal(net(scrapped.lines)[6975], 49200);
  assert.deepEqual(A.postingsFor('fixed_asset', van({ status: 'void' })).lines, []);
  assert.ok(A.CHART[1500] && A.CHART[1590] && A.CHART[6970] && A.CHART[6975]);
});

test('wiring: triggers, monthly run, rebuild, audit, rules, ERP page', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.ledgerFromAssets = _ledgerTrigger\(`\$\{erp\.erpCol\('assets'\)\}\/\{id\}`, 'fixed_asset'\)/);
  assert.match(idx, /exports\.ledgerFromDepreciation = _ledgerTrigger\(`\$\{erp\.erpCol\('asset_depreciation'\)\}\/\{id\}`, 'depreciation'\)/);
  assert.match(idx, /exports\.assetDepreciation = /);
  assert.match(idx, /exports\.depreciationMonthly = .*schedule\('15 3 1 \* \*'\)/);
  assert.match(idx, /\['assets', 'fixed_asset'\], \['asset_depreciation', 'depreciation'\]/);
  assert.match(idx, /exports\.auditTrailAssets = _auditTrigger\('Assets'\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_asset_depreciation\/\{entryId\} \{\s*allow read: if isStsbFinanceAdmin\(\) \|\| isStsbDirector\(\);\s*allow write: if false;/);
  assert.match(rules, /match \/stsb_assets\/\{assetId\} \{[\s\S]*?allow delete: if false;/);
  const erp = read('public/portal/index.html');
  assert.match(erp, /window\.fixedAssetsPage = async function/);
  assert.match(erp, /<script defer src="\/vendor\/fixed-assets\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('js/roles.js'), /'taxReport', 'fixedAssets'/);
});

test('website backups: the shop project is exported to its own bucket from the same settings', () => {
  const idx = read('functions/index.js');
  assert.match(idx, /async function _runShopBackup\(cfg, reason\)/);
  assert.match(idx, /cfg\.shopProject \|\| 'stfreshperak'/);
  assert.match(idx, /await _runShopBackup\(cfg, reason\);/);
  assert.match(read('public/portal/index.html'), /id="bkShopBucket"/);
});
