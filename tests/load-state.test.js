// Failed loads are shown, not hidden as empty lists (PRD §5.1): js/load-state.js and its wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const LS = require('../js/load-state.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('what went wrong, from Firebase errors', () => {
  assert.equal(LS.errorKind({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }), 'permission');
  assert.equal(LS.errorKind({ code: 'firestore/permission-denied' }), 'permission');
  assert.equal(LS.errorKind({ code: 'unavailable', message: 'Failed to get document because the client is offline.' }), 'offline');
  assert.equal(LS.errorKind(new TypeError('Failed to fetch')), 'offline');
  assert.equal(LS.errorKind({ code: 'failed-precondition', message: 'The query requires an index.' }), 'index');
  assert.equal(LS.errorKind({ code: 'unauthenticated' }), 'auth');
  assert.equal(LS.errorKind({ code: 'internal', message: 'boom' }), 'other');
  for (const k of ['permission', 'offline', 'index', 'auth', 'other']) assert.ok(LS.describe(k).title && LS.describe(k).body, k);
});

test('references are short and easy to read out', () => {
  let i = 0; const seq = [0, 0.99, 0.5, 0.1, 0.3, 0.7];
  const r = LS.newRef(() => seq[i++ % seq.length]);
  assert.match(r, /^E-[A-Z2-9]{6}$/);
  assert.doesNotMatch(r, /[01IO]/);
  assert.notEqual(LS.newRef(), LS.newRef());
});

test('several failures on one page: one notice, the worst kind, one reference', () => {
  assert.equal(LS.summarize([]), null);
  const s = LS.summarize([{ kind: 'permission', ref: 'E-AAAAAA', what: 'zones' }, { kind: 'offline', ref: 'E-BBBBBB', what: 'orders' }]);
  assert.deepEqual(s, { kind: 'offline', count: 2, ref: 'E-AAAAAA', what: ['zones', 'orders'] });
  const e = LS.logEntry({ e: { code: 'permission-denied', message: 'x'.repeat(2000) }, ref: 'E-AAAAAA', kind: 'permission', where: 'invoices', app: 'erp' });
  assert.equal(e.kind, 'load'); assert.equal(e.ref, 'E-AAAAAA'); assert.ok(e.message.length <= 1000);
});

test('ERP: no silent empty lists; notice with Retry and reference', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/load-state\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'js\/load-state\.js': 'vendor\/load-state\.js'/);
  // The old silent fallbacks are gone (badge counters only warn in the console)
  assert.doesNotMatch(p, /\.catch\(\s*\(\)\s*=>\s*\(\s*\{\s*docs:\s*\[\]\s*\}\s*\)\s*\)/);
  assert.doesNotMatch(p, /\.catch\(none\)/);
  assert.doesNotMatch(p, /\.catch\(\(\) => \[\]\)/);
  assert.doesNotMatch(p, /\.catch\(\(\)=>\(\{forEach/);
  assert.doesNotMatch(p, /padding:20px">Error: \$\{/, 'whole-page errors use _errBox');
  assert.ok((p.match(/_soft\(/g) || []).length > 50);
  assert.match(p, /window\.__loadFails = \[\]; clearTimeout\(window\.__loadBannerT\);/, 'each page starts clean');
  assert.match(p, /goPage\(window\.__curPage\)">↻ Retry/);
  assert.match(p, /addDoc\(collection\(_db, 'error_log'\)/);
  // A failed count never numbers a purchase order
  assert.match(p, /Could not number the new purchase order/);
});

test('Sales App: failed reads are reported, with the reference in the Error Log', () => {
  const core = read('js/core.js');
  assert.match(core, /\} catch\(e\) \{\s*noteLoadFail\(e, colName\);\s*return \[\];/);
  assert.match(core, /stsbLogError\('load', `\$\{ref\} \$\{kind\} \$\{what\}/);
  for (const f of ['js/core.js', 'js/products.js', 'js/orders.js', 'js/my-hr.js']) assert.doesNotMatch(read(f), /\.catch\(\(\) => \(\{ docs: \[\] \}\)\)|\.catch\(\(\) => \[\]\)|\.catch\(\(\)=>\[\]\)/, f);
  assert.match(read('index.html'), /<script src="js\/load-state\.js"><\/script>/);
  const rules = read('firestore.rules');
  assert.match(rules, /'ts_client','ref','app','code'\]\)/);
  assert.match(rules, /in \['error','promise','console','toast','load'\]/);
});

test('customer portal photo: Escape, tap outside, Close always there, focus returns', () => {
  const c = read('public/customer.html');
  assert.match(c, /if \(e\.key === 'Escape'\) \{ e\.preventDefault\(\); close\(\); \}/);
  assert.match(c, /shade\.setAttribute\('role', 'dialog'\)/);
  assert.match(c, /data-close>\$\{l\.close\}<\/button><\/div>`;/, 'Close is there from the start');
  assert.match(c, /if \(opener && opener\.focus\) opener\.focus\(\);/);
  assert.match(c, /shade\.onclick = \(e\) => \{ if \(e\.target === shade\) close\(\); \};/);
});

test('ERP products: stock is added through the stock ledger, from the product too', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /title="Add stock \(goods received, opening stock\)" onclick="openStockMove\('\$\{st\.id\}','receipt'\)"/);
  assert.match(p, /if \(isNew && confirm\(`\$\{name\} is saved\. Add its opening stock now\?`\)\) openStockMove\(id, 'receipt'\);/);
  assert.match(p, /_appRole !== 'store' \? \['opening','receipt'/);
  assert.match(p, /Stock is not typed here: use <strong>📥<\/strong>/);
});
