// PRD stage 4 wiring: delivery signature, ordering helpers, sync status and monitor.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('delivery: signature drawn, stored with the proof, shown in the ERP and to the customer', () => {
  const d = read('js/deliveries.js');
  assert.match(d, /<canvas id="cdSig"/);
  assert.match(d, /photo:_podPhoto\|\|'', signature, lat:/);
  assert.match(d, /const signature=_cdSigned&&outcome!=='failed'\?_cdSigData\(\):'';/);
  assert.match(read('firestore.rules'), /request\.resource\.data\.get\('signature', ''\)\.size\(\) < 100000/);
  assert.match(read('public/portal/index.html'), /alt="Customer signature"/);
  assert.match(read('functions/index.js'), /res\.json\(\{ photo, signature, receiverName/);
  assert.match(read('public/customer.html'), /p\.signature \? `<img src="\$\{esc\(p\.signature\)\}"/);
});

test('ordering: barcode scan and search, favourites, bought before, delivery date', () => {
  const o = read('js/orders.js'), m = read('js/misc.js'), h = read('index.html');
  assert.match(h, /onclick="openQRScanner\('product'\)"/);
  assert.match(m, /const formats=_qrMode==='product'\?\['ean_13'/);
  assert.match(m, /if\(_qrMode==='product'\)\{ if\(typeof ocScanResult==='function'\) ocScanResult\(raw\); return; \}/);
  assert.match(o, /_ocCodes\(p\)\.some\(c=>c\.includes\(q\)\)/);
  assert.match(o, /rootDocRef\('userPrefs',CU\.uid\)/);
  assert.match(o, /bought: \[\.\.\.new Set\(orders\.filter/);
  assert.match(h, /id="ordDelDate"/);
  assert.match(o, /\.\.\.\(deliveryDate\?\{deliveryDate\}:\{\}\)/);
  assert.match(read('firestore.rules'), /match \/userPrefs\/\{uid\}/);
});

test('sync: refused offline work listed with retry; ERP Sync Monitor', () => {
  const c = read('js/core.js');
  assert.match(c, /await _settleWrite\(main, _what\(colName\), \(\) => sfAdd\(colName, data\)\);/);
  assert.match(c, /function openSyncStatus\(\)/);
  const p = read('public/portal/index.html');
  assert.match(p, /data-page="syncMonitor"/);
  assert.match(p, /M\.missing\(pick\(ao\), new Set\(eo\.docs\.map\(d => d\.id\)\), \{ now, kind: 'order' \}\)/);
  assert.match(read('build.js'), /'js\/sync-monitor\.js': 'vendor\/sync-monitor\.js'/);
});
