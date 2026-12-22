// Backup check (js/backup-check.js = functions/backup-check.js) and wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const BK = require('../js/backup-check.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const NOW = '2026-12-22T08:15:00.000Z';
const run = { at: '2026-12-21T18:30:00.000Z', ok: true, to: 'gs://stfm-backups/firestore/2026-12-21T18-30-00-000Z', operation: 'projects/x/databases/(default)/operations/abc' };
const files = BK.summarize([
  { name: 'firestore/2026-12-21T18-30-00-000Z/2026-12-21T18-30-00-000Z.overall_export_metadata', size: 900 },
  { name: 'firestore/2026-12-21T18-30-00-000Z/all_namespaces/all_kinds/all_namespaces_all_kinds.export_metadata', size: 4000 },
  { name: 'firestore/2026-12-21T18-30-00-000Z/all_namespaces/all_kinds/output-0', size: 6 * 1048576 },
  { name: 'firestore/2026-12-21T18-30-00-000Z/all_namespaces/all_kinds/output-1', size: 4 * 1048576 },
]);

test('paths and files', () => {
  assert.deepEqual(BK.pathOf(run.to), { bucket: 'stfm-backups', prefix: 'firestore/2026-12-21T18-30-00-000Z/' });
  assert.equal(BK.pathOf('s3://x/y'), null);
  assert.equal(files.files, 4);
  assert.equal(files.dataFiles, 2);
  assert.equal(files.hasSummary, true);
  assert.equal(BK.mb(files.bytes), '10.0 MB');
});

test('a good backup', () => {
  const r = BK.evaluate({ label: 'ERP', enabled: true, run, op: { done: true, documents: 123456 }, files, prevBytes: 9 * 1048576, now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.note, 'ERP: ✅ 123,456 documents, 4 files, 10.0 MB');
  assert.equal(BK.evaluate({ label: 'Website', enabled: false, now: NOW }).note, 'Website: off');
  const running = BK.evaluate({ label: 'ERP', enabled: true, run: { ...run, at: '2026-12-22T06:00:00.000Z' }, op: { done: false }, now: NOW });
  assert.equal(running.ok, true, 'still running two hours on is fine');
  assert.equal(running.note, 'ERP: export still running');
});

test('problems', () => {
  const p = (x) => BK.evaluate({ label: 'ERP', enabled: true, run, op: { done: true }, files, now: NOW, ...x }).problems;
  assert.deepEqual(p({ run: null }), ['ERP: no backup has run yet']);
  assert.match(p({ run: { ...run, at: '2026-12-20T18:30:00.000Z' } })[0], /no backup in the last 26 hours \(last 2026-12-20 18:30\)/);
  assert.match(p({ run: { ...run, ok: false, error: 'bucket not found' } })[0], /did not start: bucket not found/);
  assert.match(p({ op: null })[0], /could not be checked/);
  assert.match(p({ op: { done: true, error: 'PERMISSION_DENIED' } })[0], /export failed: PERMISSION_DENIED/);
  assert.match(p({ op: { done: false } })[0], /still not finished after 13 hours/);
  assert.match(p({ files: null })[0], /no export files/);
  assert.match(p({ files: null, filesError: '403' })[0], /could not read the backup bucket .*Storage Object Viewer.*403/);
  assert.deepEqual(p({ files: BK.summarize([{ name: 'a/output-0', size: 5 }]) }), ["ERP: the export's summary file is missing"]);
  assert.deepEqual(p({ files: BK.summarize([{ name: 'a/b.overall_export_metadata', size: 5 }]) }), ['ERP: the export has no data files']);
  assert.match(p({ prevBytes: 30 * 1048576 })[0], /much smaller than the last good one \(10\.0 MB against 30\.0 MB\)/);
});

test('both projects together', () => {
  const good = BK.evaluate({ label: 'ERP', enabled: true, run, op: { done: true }, files, now: NOW });
  const bad = BK.evaluate({ label: 'Website', enabled: true, run: null, now: NOW });
  const c = BK.combine([good, bad], NOW);
  assert.equal(c.ok, false);
  assert.deepEqual(c.problems, ['Website: no backup has run yet']);
  assert.equal(c.notes.length, 2);
  assert.equal(BK.combine([good], NOW).ok, true);
});

test('wiring', () => {
  assert.equal(read('functions/backup-check.js'), read('js/backup-check.js'));
  const idx = read('functions/index.js');
  assert.match(idx, /exports\.backupCheckDaily = functions\.pubsub\.schedule\('15 8 \* \* \*'\)/);
  assert.match(idx, /exports\.backupCheckNow = /);
  assert.match(idx, /client\.checkExportDocumentsProgress\(run\.operation\)/);
  assert.match(read('firestore.rules'), /match \/stsb_backup_checks\/\{day\} \{\s*allow read: if isStsbERPAdmin\(\);\s*allow write: if false;/);
  const p = read('public/portal/index.html');
  assert.match(p, /\$\{_bkCheckLine\(b\.check\)\}/);
  assert.match(p, /window\.bkCheckNow = async function/);
});
