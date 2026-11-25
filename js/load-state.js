// ═══════════════ LOAD STATES: never show a failure as "nothing there" ═══════════════
// PRD (docs/product/SAIRAH-TRADING-MASTER-PRD.md §5.1): failed, refused and
// offline reads must look different from an empty list, offer Retry, and
// carry a reference the office can look up (error_log, field `ref`).
// Shared by the ERP portal (/vendor/load-state.js), the Sales App and
// tests/load-state.test.js.
(function (root) {
  'use strict';

  /** What went wrong, from a Firebase / network error: permission | offline | index | auth | other. */
  function errorKind(e) {
    const code = String((e && e.code) || '').replace(/^firestore\//, '').replace(/^functions\//, '');
    const msg = String((e && e.message) || e || '');
    if (code === 'permission-denied' || /insufficient permissions|permission[- ]denied/i.test(msg)) return 'permission';
    if (code === 'unauthenticated' || /unauthenticated|not signed in/i.test(msg)) return 'auth';
    if (code === 'failed-precondition' && /index/i.test(msg)) return 'index';
    if (code === 'unavailable' || code === 'deadline-exceeded' || /offline|network|failed to fetch|unavailable|timed? ?out/i.test(msg)) return 'offline';
    if (typeof navigator !== 'undefined' && navigator && navigator.onLine === false) return 'offline';
    return 'other';
  }

  const TEXT = {
    permission: { title: 'Not allowed', body: 'Your role cannot see this information. Ask the owner if you need it.' },
    auth: { title: 'Signed out', body: 'Your session has ended. Sign in again.' },
    offline: { title: 'No connection', body: 'Could not reach the server. Check the internet connection and try again.' },
    index: { title: 'Setting up', body: 'The database is still preparing this list. Try again in a few minutes; if it stays, tell the office.' },
    other: { title: 'Could not load', body: 'Something went wrong while loading. Try again; if it keeps happening, tell the office the reference below.' },
  };
  /** Words for the person, per kind. */
  const describe = (kind) => TEXT[kind] || TEXT.other;

  // No 0/O/1/I, so a reference read out over the phone is not mistaken.
  const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  /** A short reference for one failure, e.g. E-7K2QX9. */
  function newRef(rand) {
    const r = rand || Math.random;
    let s = '';
    for (let i = 0; i < 6; i++) s += ALPHA[Math.floor(r() * ALPHA.length) % ALPHA.length];
    return 'E-' + s;
  }

  /**
   * Failures during one page view, merged for one notice: the worst kind
   * (offline > auth > other > index > permission), how many reads failed,
   * and one reference for them all.
   */
  const RANK = { offline: 5, auth: 4, other: 3, index: 2, permission: 1 };
  function summarize(fails) {
    const list = (fails || []).filter(Boolean);
    if (!list.length) return null;
    const worst = list.reduce((a, b) => (RANK[b.kind] > RANK[a.kind] ? b : a));
    return { kind: worst.kind, count: list.length, ref: list[0].ref, what: [...new Set(list.map((f) => f.what).filter(Boolean))] };
  }

  /** The error_log entry for a failure (fields allowed by firestore.rules). */
  function logEntry({ e, ref, kind, where, app }) {
    return {
      kind: 'load', ref: String(ref || ''), app: String(app || ''),
      code: String((e && e.code) || '').slice(0, 60),
      message: `${String(ref || '')} ${kind}: ${String((e && e.message) || e || '')}`.slice(0, 1000),
      stack: String((e && e.stack) || '').slice(0, 2000),
      page: String(where || '').slice(0, 80),
    };
  }

  const api = { errorKind, describe, newRef, summarize, logEntry };
  root.LoadState = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
