// Who can use the temperature check and free goods (js/feature-access.js):
// defaults, roles, people added / left out, and the wiring in the app,
// the ERP and the rules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const FA = require('../js/feature-access.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('defaults: temperature check for the store team, free goods for reps and managers', () => {
  assert.equal(FA.can(null, 'coldChain', { uid: 's1', role: 'storeman' }), true);
  assert.equal(FA.can(null, 'coldChain', { uid: 'w1', role: 'warehouse_manager' }), true);
  assert.equal(FA.can(null, 'coldChain', { uid: 'r1', role: 'sales_rep' }), false, 'not sales reps');
  assert.equal(FA.can(null, 'coldChain', { uid: 'd1', role: 'driver' }), false);
  assert.equal(FA.can(null, 'freeGoods', { uid: 'r1', role: 'sales_rep' }), true);
  assert.equal(FA.can(null, 'freeGoods', { uid: 'd1', role: 'delivery_man' }), false);
  assert.equal(FA.can(null, 'nope', { uid: 'r1', role: 'admin' }), false);
});

test('the admin\'s choice: roles, people added, people left out', () => {
  const cfg = { freeGoods: { roles: ['sales_rep'], users: ['d1'], blocked: ['r2'] }, coldChain: { roles: [], users: ['s1'] } };
  assert.equal(FA.can(cfg, 'freeGoods', { uid: 'r1', role: 'sales_rep' }), true);
  assert.equal(FA.can(cfg, 'freeGoods', { uid: 'r2', role: 'sales_rep' }), false, 'left out');
  assert.equal(FA.can(cfg, 'freeGoods', { uid: 'd1', role: 'delivery_man' }), true, 'added by name');
  assert.equal(FA.can(cfg, 'freeGoods', { uid: 'a1', role: 'admin' }), false, 'admin role not ticked');
  assert.equal(FA.can(cfg, 'coldChain', { uid: 's2', role: 'storeman' }), false);
  assert.equal(FA.can(cfg, 'coldChain', { uid: 's1', role: 'storeman' }), true);
  assert.equal(FA.stateOf(cfg, 'freeGoods', { uid: 'r2', role: 'sales_rep' }), 'left_out');
  assert.equal(FA.stateOf(cfg, 'freeGoods', { uid: 'd1', role: 'driver' }), 'added');
  assert.equal(FA.describe(cfg, 'freeGoods'), 'Sales Rep + 1 person · 1 left out');
  assert.deepEqual(FA.clean({ roles: ['sales_rep', 'hacker', 'sales_rep'], users: ['a', 'b', 'a', 7], blocked: ['b'] }), { roles: ['sales_rep'], users: ['a'], blocked: ['b'] });
});

test('the app, the ERP and the rules use it', () => {
  assert.match(read('js/cold-chain-ui.js'), /FeatureAccess\.can\(window\.__featureCfg, 'coldChain', CU\)/);
  assert.match(read('js/free-goods-ui.js'), /FeatureAccess\.can\(window\.__featureCfg, 'freeGoods', CU\)/);
  assert.match(read('js/boot.js'), /'config', 'featureAccess'/);
  const html = read('index.html');
  assert.ok(html.indexOf('src="js/feature-access.js"') < html.indexOf('src="js/cold-chain-ui.js"'));
  assert.match(read('build.js'), /'js\/feature-access\.js': 'vendor\/feature-access\.js'/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /editFeatureAccess\('coldChain'\)/);
  assert.match(portal, /editFeatureAccess\('freeGoods'\)/);
  assert.match(portal, /forDriver: sel\.value/);
  assert.match(portal, /store: \['myJobs', 'picking', 'coldChain',/);
  const rules = read('firestore.rules');
  assert.match(rules, /featureOk\('coldChain', \['storeman', 'warehouse_manager'\]\)/);
  assert.match(rules, /featureOk\('freeGoods', \['sales_rep', 'sub_admin', 'admin'\]\)/);
  assert.equal(require('../js/cold-chain.js').latestBy([{ date: 'd', by: 's1', forDriver: 'd1', at: '1' }], 'd').d1.by, 's1', 'the top sheet shows it on the driver\'s line');
});
