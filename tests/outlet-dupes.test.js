const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = require('../js/outlet-dupes.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('same name ignoring case, spaces and punctuation', () => {
  assert.equal(D.outletKey('RESTORAN AL-SAKIN'), D.outletKey('Restoran  Al Sakin'));
  assert.equal(D.outletKey('Kedai A & B'), D.outletKey('kedai a and b'));
  assert.notEqual(D.outletKey('Kedai A1'), D.outletKey('Kedai A2'));
  const list = [{ id: '1', name: 'RESTORAN AL SAKIN' }, { id: '2', name: 'Kedai Ali' }, { id: '3', name: 'Old', deleted: true }];
  assert.equal(D.findDuplicate(list, 'Restoran Al-Sakin').id, '1');
  assert.equal(D.findDuplicate(list, 'Restoran Al-Sakin', '1'), null, 'editing the same outlet');
  assert.equal(D.findDuplicate(list, 'old'), null, 'deleted outlets do not count');
  assert.equal(D.findDuplicate(list, '  '), null);
});

test('duplicate groups for the admin list', () => {
  const g = D.duplicateGroups([
    { id: 'a', name: 'Kedai Ali', createdAt: '2026-10-02' }, { id: 'b', name: 'KEDAI ALI', createdAt: '2026-10-01' },
    { id: 'c', name: 'Solo' }, { id: 'd', name: 'kedai-ali', createdAt: '2026-10-03' }, { id: 'e', name: 'X Y' }, { id: 'f', name: 'xy' },
  ]);
  assert.deepEqual(g.map((x) => x.map((o) => o.id)), [['b', 'a', 'd'], ['e', 'f']], 'biggest first, oldest first in each');
});

test('saving an outlet checks every outlet in the zone first', () => {
  const js = read('js/outlets.js');
  assert.match(js, /const dup=await _findOutletByName\(name,editId\);\s*if\(dup\)\{_showDuplicateOutlet\(dup,name\);return;\}/);
  assert.match(js, /_sfMemo\.delete\(_zoneReadPath\('outlets'\)\)/, 'fresh list, not the cache');
  assert.match(js, /OutletDupes\.findDuplicate\(\[\.\.\.list, \.\.\.allOutlets\], name, excludeId\)/);
  assert.match(js, /data\.nameKey=OutletDupes\.outletKey\(name\);/);
  const html = read('index.html');
  assert.match(html, /onclick="openDuplicateOutlets\(\)"/);
  assert.match(html, /<script src="js\/outlet-dupes\.js"><\/script>\s*<script src="js\/outlets\.js"><\/script>/);
  assert.match(read('build.js'), /'js\/outlet-dupes\.js',\s*'js\/outlets\.js',/);
});
