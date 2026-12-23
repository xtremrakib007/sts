// The ERP menu in folders (js/erp-menu.js, public/portal/index.html).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const M = require('../js/erp-menu.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const portal = read('public/portal/index.html');

/** The menu a role gets, as [{page, section}], read from the sidebar HTML. */
function erpMenu(mode) {
  const start = portal.indexOf(`if (_appRole === '${mode}') {\n    nav.innerHTML = \``);
  const html = portal.slice(start, portal.indexOf('`;', start));
  const out = [];
  let section = '';
  for (const m of html.matchAll(/<div class="sb-section">([^<]*)<\/div>|<div class="sb-item" data-page="([A-Za-z]+)"/g)) {
    if (m[1] != null) section = m[1].replace('&amp;', '&'); else out.push({ page: m[2], section });
  }
  return out;
}
const MODE_PAGES = eval('(' + portal.match(/const MODE_PAGES = (\{[\s\S]*?\n\});/)[1] + ')');

test('every page in the full ERP menu has a folder; none is lost or doubled', () => {
  const items = [{ page: 'myJobs', section: '' }, ...erpMenu('erp'), { page: 'staffChat', section: 'Team' }];
  assert.ok(items.length > 80, 'the full menu is read');
  const l = M.group(items);
  assert.equal(l.flat, false);
  assert.deepEqual(l.top, ['myJobs', 'dashboard', 'approvals', 'directorDash']);
  assert.deepEqual(l.folders.map((f) => f.id), M.FOLDERS.map((f) => f.id), 'only the named folders, in order');
  const placed = [...l.top, ...l.folders.flatMap((f) => f.pages)];
  const want = items.filter((i) => i.section !== 'Team').map((i) => i.page);
  assert.deepEqual([...placed].sort(), [...new Set(want)].sort(), 'each page once');
  // Related pages together
  const inF = (id) => l.folders.find((f) => f.id === id).pages;
  assert.deepEqual(inF('moneyIn'), ['invoices', 'receivables', 'collections', 'cashHandover', 'bankMatch', 'creditReview', 'creditApps', 'einvoiceRequests', 'writeOffs', 'statements']);
  assert.deepEqual(inF('buying'), ['suppliers', 'hqOrders', 'purchaseBills', 'paymentRun', 'supplierPrices']);
  assert.ok(inF('hr').includes('staffAdvances') && inF('online').includes('waInbox') && inF('admin').includes('settings'));
});

test('a page belongs to one folder; pinned pages are in none', () => {
  const all = M.FOLDERS.flatMap((f) => f.pages);
  assert.equal(new Set(all).size, all.length, 'no page in two folders');
  for (const p of M.PINNED) assert.ok(!all.includes(p), p);
  // Every page a folder names exists in the ERP
  const cfg = portal.slice(portal.indexOf('const pageConfig = {'));
  for (const p of all) assert.ok(new RegExp(`\\b${p}\\s*:`).test(cfg) || portal.includes(`data-page="${p}"`), p);
});

test('each department\'s menu: folders when it is long, as it is when short', () => {
  for (const [mode, pages] of Object.entries(MODE_PAGES)) {
    const items = pages.filter((p) => p !== 'staffChat').map((page) => ({ page, section: mode }));
    const l = M.group(items);
    if (items.length < M.MIN_ITEMS) { assert.equal(l.flat, true, mode); continue; }
    assert.equal(l.flat, false, mode);
    const placed = [...l.top, ...l.folders.flatMap((f) => f.pages)];
    assert.deepEqual([...placed].sort(), [...new Set(pages.filter((p) => p !== 'staffChat'))].sort(), mode);
    assert.ok(l.folders.every((f) => !f.id.startsWith('sec_')), `${mode}: every page has a named folder (${l.folders.filter((f) => f.id.startsWith('sec_')).map((f) => f.pages).join()})`);
  }
  assert.equal(M.group(erpMenu('store').map((i) => i)).flat, true, 'the storeman\'s short menu');
});

test('a page no folder names goes in a folder named after its heading', () => {
  const items = [...Array(13)].map((_, i) => ({ page: 'invoices', section: 'Finance' })).concat([{ page: 'newThing', section: 'Labs' }, { page: 'products', section: 'Main' }]);
  const l = M.group(items);
  assert.deepEqual(l.folders.map((f) => [f.id, f.pages]), [['moneyIn', ['invoices']], ['stock', ['products']], ['sec_labs', ['newThing']]]);
  assert.equal(l.folders[2].title, 'Labs');
});

test('open folders, search and counters', () => {
  const l = M.group([{ page: 'dashboard' }, ...M.FOLDERS.flatMap((f) => f.pages.map((page) => ({ page, section: 'x' })))]);
  assert.deepEqual(M.openFolders(['hr', 'gone'], l, 'collections'), ['hr', 'moneyIn'], 'the saved ones that exist, and the page on screen');
  assert.deepEqual(M.openFolders(null, l, 'dashboard'), []);
  assert.equal(M.folderOf(l, 'journal'), 'accounts');
  const entries = [{ page: 'collections', text: '💰 Collections 3', folder: 'Invoices & collections' }, { page: 'cashbook', text: '🏦 Cashbook & Bank', folder: 'Accounting' }, { page: 'bankMatch', text: '🏦 Bank deposits', folder: 'Invoices & collections' }];
  assert.equal(M.search(entries, '  '), null, 'no search: everything');
  assert.deepEqual(M.search(entries, 'BANK'), ['cashbook', 'bankMatch']);
  assert.deepEqual(M.search(entries, 'bank dep'), ['bankMatch'], 'every word');
  assert.deepEqual(M.search(entries, 'accounting'), ['cashbook'], 'the folder name finds its pages');
  assert.deepEqual(M.search(entries, 'zzz'), []);
  assert.equal(M.badgeSum(['3', '0', 'x', 2, '-1']), 5);
});

test('wired in: vendor script, sidebar, page changes, plan', () => {
  assert.match(portal, /<script defer src="\/vendor\/erp-menu\.js(\?v=\w+)?"><\/script>/);
  assert.ok(portal.indexOf('/vendor/erp-menu.js') < portal.indexOf('<script type="module"'), 'loaded before the ERP script runs');
  assert.ok(read('build.js').includes("'js/erp-menu.js': 'vendor/erp-menu.js'"));
  assert.match(portal, /_buildSidebarBase\(\);[\s\S]{0,1500}_sbFolderize\(\);/);
  assert.equal((portal.match(/if \(_sbLayout\) window\._sbReveal\(page\);/g) || []).length, 2, 'both page changes open the folder');
  assert.ok(portal.includes('if (_sbLayout) _sbBadges(); // empty folders go'));
  for (const fn of ['_sbToggle', '_sbReveal', '_sbSearch']) assert.match(portal, new RegExp(`window\\.${fn} = function`));
  assert.ok(portal.includes('.sb-folder.open>.sb-folder-b{display:block}'));
});
