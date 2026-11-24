const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../js/sync-monitor.js');
const now = Date.parse('2026-11-24T10:00:00Z');
const iso = (minAgo) => new Date(now - minAgo * 60000).toISOString();

test('orders that should be in the ERP but are not, after 10 minutes', () => {
  const app = [
    { id: 'a', v: { id: 'ORD-A', createdAt: iso(60), status: 'Confirmed', total: 10 } },          // missing
    { id: 'b', v: { id: 'ORD-B', createdAt: iso(60), status: 'Confirmed' } },                     // in ERP
    { id: 'c', v: { id: 'ORD-C', createdAt: iso(3), status: 'Confirmed' } },                      // too new
    { id: 'd', v: { id: 'ORD-D', createdAt: iso(60), status: 'Pending', discount: { status: 'pending' } } }, // held on purpose
    { id: 'e', v: { id: 'ORD-E', createdAt: iso(60), status: 'Cancelled' } },
    { id: 'f', v: { id: 'ORD-F', createdAt: iso(60 * 24 * 30), status: 'Confirmed' } },           // too old to check
    { id: 'g', v: { id: 'ORD-G', createdAt: iso(60), status: 'Confirmed', creditHold: { status: 'pending' } } },
  ];
  const m = M.missing(app, new Set(['b']), { now, kind: 'order' });
  assert.deepEqual(m.map((x) => x.ref), ['ORD-A']);
  assert.equal(m[0].amount, 10);
  const c = M.missing([{ id: 'x', v: { createdAt: { toMillis: () => now - 3600e3 }, amount: 5 } }], new Set(), { now, kind: 'collection' });
  assert.equal(c.length, 1, 'collections are never held');
});

test('link health: working, failed, quiet, never ran', () => {
  assert.equal(M.health({ at: iso(5), ok: true }, now).level, 'ok');
  assert.deepEqual(M.health({ at: iso(5), ok: false, error: 'Shop project not found' }, now), { level: 'error', text: 'Shop project not found' });
  assert.equal(M.health({ at: iso(60 * 10), ok: true }, now).level, 'warn');
  assert.equal(M.health(null, now).level, 'off');
});
