// Getting started list for a new company (js/setup-guide.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const SG = require('../js/setup-guide.js');

const empty = {};
const full = {
  company: { name: 'Maju Sdn Bhd', addr1: 'Lot 1', phone: '05-1234567' },
  zones: 1, products: 20, routes: 3, staff: 4, outlets: 30, openingBalances: 5, stockItems: 20, orders: 9, delivered: 3,
};

test('a new company starts at the company details; steps tick from the data', () => {
  const list = SG.steps(empty, {}, {});
  assert.equal(list[0].key, 'company');
  assert.ok(list.every((s) => !s.done));
  const p = SG.progress(list);
  assert.equal(p.done, 0);
  assert.equal(p.next, 'company');
  const some = SG.steps({ ...empty, company: { name: 'A', address: 'B', phone: '1' }, zones: 1, products: 3 }, {}, {});
  assert.equal(SG.progress(some).done, 3);
  assert.equal(SG.progress(some).next, 'routes');
});

test('everything done except the hand-ticked phones step', () => {
  const list = SG.steps(full, {}, {});
  assert.equal(SG.progress(list).next, 'phones');
  assert.ok(SG.visible(list, {}, { isOwner: true }));
  const st = SG.apply({}, 'done', 'phones', '2026-12-26T00:00:00Z');
  const done = SG.steps(full, st, {});
  assert.equal(SG.progress(done).pct, 100);
  assert.equal(SG.progress(done).next, '');
  assert.ok(!SG.visible(done, st, { isOwner: true }));
});

test('optional steps can be skipped; required ones cannot', () => {
  let st = SG.apply({}, 'skip', 'opening');
  st = SG.apply(st, 'skip', 'products');
  const list = SG.steps(empty, st, {});
  assert.ok(list.find((s) => s.key === 'opening').skipped);
  assert.ok(!list.find((s) => s.key === 'products').skipped);
  st = SG.apply(st, 'unskip', 'opening');
  assert.ok(!SG.steps(empty, st, {}).find((s) => s.key === 'opening').skipped);
  // "Mark done": the phones and optional steps only.
  assert.ok(SG.apply({}, 'done', 'stock').done.stock);
  assert.ok(!SG.apply({}, 'done', 'orders').done.orders);
});

test('the warehouse step only with the ERP in the plan', () => {
  assert.ok(SG.steps(empty, {}, { modules: ['sales', 'erp'] }).some((s) => s.key === 'stock'));
  assert.ok(!SG.steps(empty, {}, { modules: ['sales'] }).some((s) => s.key === 'stock'));
});

test('only the owner sees it; Hide folds it away', () => {
  const list = SG.steps(empty, {}, {});
  assert.ok(!SG.visible(list, {}, { isOwner: false }));
  const hidden = SG.apply({}, 'hide');
  assert.ok(!SG.visible(list, hidden, { isOwner: true }));
  assert.ok(SG.visible(list, SG.apply(hidden, 'show'), { isOwner: true }));
});

test('the invite message names the company and the link', () => {
  const t = SG.inviteText('Maju Sdn Bhd', 'https://maju-app.web.app/');
  assert.match(t, /Maju Sdn Bhd/);
  assert.match(t, /https:\/\/maju-app\.web\.app\//);
  assert.match(SG.inviteText('', 'x'), /our company/);
});

test('wired in: dashboard card, Outlets → Import, the ERP opens ?go= pages, the build bundles it', () => {
  const fs = require('fs');
  const path = require('path');
  const R = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const app = R('index.html');
  assert.match(app, /<div id="dashSetup"><\/div>/);
  assert.match(app, /onclick="openOutletImport\(\)"/);
  assert.match(app, /<script src="js\/setup-guide-ui\.js"><\/script>/);
  assert.match(R('js/dashboard.js'), /renderSetupGuide\(ordDocs\)/);
  assert.match(R('public/portal/index.html'), /get\('go'\)[\s\S]{0,200}pageConfig\[go\]/);
  const build = R('build.js');
  for (const f of ['outlet-import', 'setup-guide', 'setup-guide-ui']) assert.ok(build.includes(`'js/${f}.js'`), f);
});
