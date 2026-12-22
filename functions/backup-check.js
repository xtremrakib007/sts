// ═══════════════ BACKUP CHECK ═══════════════
// The nightly backup (functions firestoreBackupDaily) only starts a
// Firestore export; this checks every morning (functions backupCheckDaily,
// 08:15, or "Check now" in ERP → Settings → Backups) that it really
// finished and is complete:
//   • a backup ran in the last 26 hours and started without an error
//   • the export finished, without an error, and how many documents it wrote
//   • its files are in the bucket: the export's summary file and the data
//     files, with their size
//   • it is not much smaller than the last good one (half or less: something
//     may be missing)
// The same for the website's project when its backup is on. The result is
// stsb_config/backup.check (shown on the backup card) and one record a day
// in stsb_backup_checks/{day}; a problem is pushed to the owner and admins.
// A restore test into a spare project is the step after this
// (docs/OPERATIONS.md).
// Used by the server (functions/backup-check.js, an exact copy of
// js/backup-check.js). Tested in tests/backup-check.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BackupCheck = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => (v == null ? '' : String(v));
  const MAX_AGE_H = 26, STILL_RUNNING_H = 6, SHRINK = 0.5;

  /** gs://bucket/path → { bucket, prefix } (null when not a gs:// path). */
  function pathOf(to) {
    const m = /^gs:\/\/([^/]+)\/(.+?)\/?$/.exec(str(to));
    return m ? { bucket: m[1], prefix: m[2] + '/' } : null;
  }

  /** The export's files: [{name, size}] → { files, bytes, hasSummary, dataFiles }. */
  function summarize(files) {
    const list = (files || []).filter((f) => f && f.name);
    return {
      files: list.length,
      bytes: list.reduce((t, f) => t + num(f.size), 0),
      hasSummary: list.some((f) => /\.overall_export_metadata$/.test(f.name)),
      dataFiles: list.filter((f) => /\/output-\d+$/.test(f.name)).length,
    };
  }

  const mb = (b) => `${(num(b) / 1048576).toFixed(1)} MB`;

  /**
   * One project's backup.
   * p: { label, enabled, run: lastRun / lastShopRun, op: {done, error, documents} | null, files: summarize() | null, filesError, prevBytes, now }
   * @return { ok, problems: [], note }
   */
  function evaluate(p) {
    const label = str(p.label || 'Backup');
    if (!p.enabled) return { ok: true, off: true, problems: [], note: `${label}: off` };
    const problems = [];
    const r = p.run || null;
    const now = Date.parse(p.now || new Date().toISOString());
    const age = r && r.at ? (now - Date.parse(r.at)) / 36e5 : Infinity;
    if (!r) problems.push(`${label}: no backup has run yet`);
    else if (age > MAX_AGE_H) problems.push(`${label}: no backup in the last ${MAX_AGE_H} hours (last ${str(r.at).slice(0, 16).replace('T', ' ')})`);
    else if (r.ok === false) problems.push(`${label}: the backup did not start: ${str(r.error).slice(0, 160)}`);
    else {
      const op = p.op;
      if (!op) problems.push(`${label}: the export could not be checked`);
      else if (op.error) problems.push(`${label}: the export failed: ${str(op.error).slice(0, 160)}`);
      else if (!op.done) { if (age > STILL_RUNNING_H) problems.push(`${label}: the export is still not finished after ${Math.floor(age)} hours`); }
      const f = p.files;
      if (op && op.done && !op.error) {
        if (p.filesError) problems.push(`${label}: could not read the backup bucket (give the functions' account Storage Object Viewer on it): ${str(p.filesError).slice(0, 120)}`);
        else if (!f || !f.files) problems.push(`${label}: no export files in the bucket`);
        else {
          if (!f.hasSummary) problems.push(`${label}: the export's summary file is missing`);
          if (!f.dataFiles) problems.push(`${label}: the export has no data files`);
          if (num(p.prevBytes) > 0 && f.bytes < num(p.prevBytes) * SHRINK) problems.push(`${label}: the export is much smaller than the last good one (${mb(f.bytes)} against ${mb(p.prevBytes)})`);
        }
      }
    }
    const f = p.files, op = p.op;
    const note = problems.length ? problems[0]
      : op && !op.done ? `${label}: export still running`
      : `${label}: ✅ ${op && op.documents ? num(op.documents).toLocaleString('en') + ' documents, ' : ''}${f ? f.files + ' files, ' + mb(f.bytes) : ''}`;
    return { ok: !problems.length, problems, note };
  }

  /** The day's result for both projects. */
  function combine(parts, now) {
    const list = (parts || []).filter(Boolean);
    const problems = [].concat(...list.map((x) => x.problems));
    return { at: now, ok: !problems.length, problems, notes: list.map((x) => x.note) };
  }

  return { MAX_AGE_H, STILL_RUNNING_H, SHRINK, pathOf, summarize, evaluate, combine, mb };
});
