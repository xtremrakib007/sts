// The RsSmart live demo: sample company, reset plan, demo sign-in, website section.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { buildDemo, ACCOUNTS, PASSWORD } = require('../saas/demo/data.js');
const { plan, demoTenant, todayMY, KEEP_DOCS } = require('../saas/demo/seed.js');

const TODAY = '2026-12-26';

test('the sample company: the same for a day, a month of orders up to today', () => {
  const a = buildDemo({ today: TODAY });
  const b = buildDemo({ today: TODAY });
  assert.deepEqual(a.orders.map((o) => o.id), b.orders.map((o) => o.id));
  assert.equal(a.outlets.length, 30);
  assert.equal(a.products.length, 20);
  assert.ok(a.orders.length > 100);
  assert.equal(new Set(a.orders.map((o) => o.id)).size, a.orders.length);
  assert.equal(new Set(a.collections.map((c) => c.id)).size, a.collections.length);
  const first = a.orders.reduce((m, o) => (o.date < m ? o.date : m), TODAY);
  assert.ok(first >= '2026-11-26');
  assert.ok(a.orders.every((o) => o.date <= TODAY));
  assert.ok(a.orders.some((o) => o.date === TODAY && o.status === 'Pending'));
  assert.ok(a.orders.some((o) => o.status === 'Delivered'));
  // Totals add up; every line is a real product; payments follow delivered orders.
  for (const o of a.orders) {
    assert.equal(o.total, Math.round(o.items.reduce((s, i) => s + i.total, 0) * 100) / 100);
    for (const i of o.items) assert.ok(a.products.some((p) => p.id === i.pid && p.sku === i.sku));
  }
  const delivered = new Set(a.orders.filter((o) => o.status === 'Delivered').map((o) => o.id));
  assert.ok(a.collections.every((c) => delivered.has(c.orderId) && c.date <= TODAY));
  // Opening stock covers what was sold, with some left.
  for (const inv of a.inventory) assert.ok(inv.opening >= inv.left && inv.left > 0);
  // No real brand names.
  assert.ok(!/milo|nescafe|coca|maggi|dutch lady|gardenia|jacob|kit ?kat|100plus/i.test(JSON.stringify(a.products)));
  assert.throws(() => buildDemo({ today: 'yesterday' }));
});

test('the logins: four roles to try, a public password, one owner', () => {
  assert.deepEqual(ACCOUNTS.map((a) => a.key), ['owner', 'rep', 'driver', 'store']);
  const d = buildDemo({ today: TODAY });
  assert.equal(d.users.filter((u) => u.isOwner).length, 1);
  assert.ok(d.users.every((u) => /@demo\.rssmart\.org$/.test(u.email) && u.status === 'active'));
  assert.ok(PASSWORD.length >= 8);
});

test('the reset plan: zone copy plus root mirror, stock before orders', () => {
  const w = plan(buildDemo({ today: TODAY }));
  const paths = w.map(([p]) => p);
  assert.equal(new Set(paths).size, paths.length);
  const o = w.find(([p]) => p.startsWith('orders/'));
  assert.equal(o[1]._zoneId, 'ipoh');
  assert.ok(paths.includes(`zones/ipoh/${o[0]}`));
  const inv = w.find(([p]) => p === 'stsb_inventory/inv-p01')[1];
  const led = w.find(([p]) => p === 'stsb_stock_ledger/demo-open-inv-p01')[1];
  assert.equal(led.type, 'opening');
  assert.equal(inv.qty, led.qtyAfter);
  assert.ok(!('opening' in inv) && !('left' in inv));
  assert.ok(paths.findIndex((p) => p.startsWith('stsb_inventory/')) < paths.findIndex((p) => p.startsWith('orders/')));
  // The plan the deploy wrote survives a reset; nothing else in config does.
  assert.ok(KEEP_DOCS.has('config/subscription'));
  assert.ok(!KEEP_DOCS.has('config/security'));
});

test('the reset refuses anything but a demo company', () => {
  assert.equal(demoTenant('rssmart-demo-app').id, 'rssmart-demo');
  const sairah = require('../saas/tenants/sairah.json');
  assert.throws(() => demoTenant(sairah.firebase.app.projectId), /not a demo/);
  assert.throws(() => demoTenant('no-such-project'), /No company profile/);
  assert.match(todayMY(new Date('2026-12-26T17:00:00Z')), /^2026-12-27$/);
});

test('demo sign-in goes into the demo company only', () => {
  const { demoMode } = require('../saas/rebrand.js');
  const page = '<html><head><title>x</title></head><body></body></html>';
  const out = demoMode('index.html', page, { demo: {} });
  assert.match(out, /window\.RS_DEMO_CONFIG=/);
  assert.match(out, /RsSmartDemo1/);
  assert.equal(demoMode('public/portal/index.html', page, {}), page);
  assert.equal(demoMode('js/auth.js', page, { demo: {} }), page);
  // The injected scripts are valid JavaScript.
  for (const m of out.match(/<script>([\s\S]*?)<\/script>/g)) new Function(m.slice(8, -9));
  assert.ok(require('../saas/tenants/rssmart-demo.json').demo);
  assert.ok(!require('../saas/tenants/sairah.json').demo);
  // Visitors' phones are all new: the Sales App skips device approval in the demo only.
  assert.match(fs.readFileSync(path.join(ROOT, 'js/auth.js'), 'utf8'), /if \(window\.RS_DEMO === true\) return true;/);
});

test('company pictures include the sign-in logo; the ERP shows the legal name', () => {
  assert.match(fs.readFileSync(path.join(ROOT, 'saas/icons.js'), 'utf8'), /'logo\.png', 'icon-192\.png'/);
  assert.ok(fs.existsSync(path.join(ROOT, 'saas/tenants/rssmart-demo/files/logo.png')));
  const { swaps, swapText } = require('../saas/rebrand.js');
  // The demo's projects don't exist yet: borrow the test company's settings.
  const dst = { ...require('../saas/tenants/rssmart-demo.json'), firebase: require('../saas/tenants/demo.json').firebase };
  const list = swaps(require('../saas/tenants/sairah.json'), dst);
  assert.equal(swapText('<div id="authCoName">STSB Trading Sdn Bhd</div>', list), '<div id="authCoName">Maju Jaya Distributors Sdn Bhd</div>');
});

test('website: the live demo section only when demoUrl is set', () => {
  const { build } = require('../rssmart-site/build.js');
  const base = JSON.parse(fs.readFileSync(path.join(ROOT, 'rssmart-site/site.json'), 'utf8'));
  const off = build(fs.mkdtempSync(path.join(os.tmpdir(), 'rsd-')), { ...base, demoUrl: '' });
  const on = build(fs.mkdtempSync(path.join(os.tmpdir(), 'rsd-')), { ...base, demoUrl: 'https://rssmart-demo-app.web.app/' });
  const html = (dir) => fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const dirOf = (d) => d;
  assert.ok(!html(dirOf(off)).includes('id="try"'));
  const h = html(dirOf(on));
  assert.ok(h.includes('href="https://rssmart-demo-app.web.app/portal/?demo=owner"'));
  assert.ok(h.includes('href="https://rssmart-demo-app.web.app/?demo=rep"'));
  assert.ok(h.includes('href="#try"'));
  // Not https: ignored.
  const bad = build(fs.mkdtempSync(path.join(os.tmpdir(), 'rsd-')), { ...base, demoUrl: 'javascript:alert(1)' });
  assert.ok(!html(dirOf(bad)).includes('id="try"'));
});
