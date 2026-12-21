// Temperature check at loading (js/cold-chain.js): what must be checked,
// ok / too warm, the checks before saving, and how the app, the server,
// the rules, the ERP and the top sheet use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CC = require('../js/cold-chain.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the server uses the same rules file', () => {
  assert.equal(read('functions/cold-chain.js'), read('js/cold-chain.js'));
});

test('what to check: frozen and / or fresh goods on board', () => {
  const st = { Nuggets: 'frozen', Yoghurt: 'fresh', Rice: 'other' };
  const of = (it) => st[it.name];
  assert.deepEqual(CC.needs([{ items: [{ name: 'Rice' }] }], of), { frozen: false, fresh: false });
  assert.deepEqual(CC.needs([{ items: [{ name: 'Rice' }, { name: 'Nuggets' }] }, { items: [{ name: 'Yoghurt' }] }], of), { frozen: true, fresh: true });
});

test('ok or too warm, with the default or the company\'s limits', () => {
  assert.deepEqual(CC.verdict({ frozenTemp: -18, chilledTemp: 3 }), { ok: true, problems: [] });
  assert.match(CC.verdict({ frozenTemp: -10 }).problems[0], /Freezer -10 °C is warmer than -15 °C/);
  assert.match(CC.verdict({ chilledTemp: 8 }).problems[0], /Chiller 8 °C/);
  assert.match(CC.verdict({ chilledTemp: -2 }).problems[0], /may freeze/);
  assert.equal(CC.verdict({ frozenTemp: -16 }, { frozenMax: -18 }).ok, false, 'stricter company limit');
  assert.deepEqual(CC.limits({ frozenMax: '', chilledMax: 4 }), { frozenMax: -15, chilledMin: 0, chilledMax: 4 });
});

test('checks before saving', () => {
  const both = { frozen: true, fresh: true };
  assert.match(CC.validate({ chilledTemp: 3 }, both, 100).error, /freezer/);
  assert.match(CC.validate({ frozenTemp: -18 }, both, 100).error, /chiller/);
  assert.match(CC.validate({ frozenTemp: -18, chilledTemp: 3 }, both, 0).error, /photo/);
  assert.match(CC.validate({ frozenTemp: -99, chilledTemp: 3 }, both, 100).error, /between -40 and 30/);
  assert.match(CC.validate({}, { frozen: false, fresh: false }, 100).error, /at least one/);
  assert.deepEqual(CC.validate({ frozenTemp: '-18.5', chilledTemp: '', note: ' seal ok ', vehicleNo: 'WXY 1' }, { frozen: true }, 100).rec,
    { frozenTemp: -18.5, chilledTemp: null, note: 'seal ok', vehicleNo: 'WXY 1' });
});

test('the latest check of each driver on a day, and the label', () => {
  const checks = [{ by: 'd1', date: '2026-12-16', at: '2026-12-16T07:00:00Z', frozenTemp: -12 }, { by: 'd1', date: '2026-12-16', at: '2026-12-16T07:30:00Z', frozenTemp: -19 },
    { by: 'd2', date: '2026-12-15', at: '2026-12-15T07:00:00Z', frozenTemp: -20 }];
  const l = CC.latestBy(checks, '2026-12-16');
  assert.deepEqual(Object.keys(l), ['d1']); assert.equal(l.d1.frozenTemp, -19, 'checked again after fixing it');
  assert.equal(CC.label({ frozenTemp: -19, chilledTemp: 3 }), '❄️ -19 °C · 🥬 3 °C');
});

test('wiring: app, server, rules, ERP, top sheet', () => {
  const html = read('index.html');
  assert.match(html, /<script src="js\/cold-chain\.js"><\/script>\n    <script src="js\/cold-chain-ui\.js"><\/script>/);
  assert.match(html, /<div id="coldBar"><\/div>/);
  assert.match(html, /id="coldNav"[^>]*onclick="openColdCheck\(\)/);
  assert.match(read('js/deliveries.js'), /coldChainBar\(orders/);
  assert.match(read('js/boot.js'), /coldNav/);
  assert.match(read('js/cold-chain-ui.js'), /SF\.collection\(SF\.db, 'coldChecks'\)/);
  const build = read('build.js');
  assert.match(build, /'js\/cold-chain\.js',/); assert.match(build, /\|cold-chain\|cold-chain-ui\|/); assert.match(build, /'js\/cold-chain\.js': 'vendor\/cold-chain\.js'/);
  const fn = read('functions/index.js');
  assert.match(fn, /exports\.coldCheckCreated = functions\.firestore\.document\('coldChecks\/\{id\}'\)\.onCreate/);
  assert.match(fn, /status: v\.ok \? 'ok' : 'warm'/);
  assert.match(fn, /_getAdminTokens\(c\.zoneId/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/coldChecks\/\{id\}/);
  assert.match(rules, /request\.resource\.data\.frozenTemp is number/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/cold-chain\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /data-page="coldChain"/);
  assert.match(portal, /coldChain: \(\) => window\.coldChain\(\)/);
  assert.match(portal, /warehouse: \['myJobs', (?:'approvals', )?'inventory', 'stockTake', 'warehouses', 'vans', 'picking', 'coldChain'/);
  assert.match(portal, /ColdChain\.latestBy\(/, 'top sheet shows each driver\'s check');
  assert.match(portal, /Temp: NOT CHECKED/);
  assert.match(read('docs/OPERATIONS.md'), /Temperature check at loading/);
});
