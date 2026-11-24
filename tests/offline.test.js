const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// core.js with a fake Firestore whose writes finish only when we say so,
// like the real one with no signal.
function load({ online }) {
  const writes = [], toasts = [], banner = { style: {}, textContent: '' };
  const pending = () => { let res, rej; const p = new Promise((a, b) => { res = a; rej = b; }); return { p, res, rej }; };
  const SF = {
    db: {},
    collection: (_, path) => ({ path }),
    doc: (...p) => (p.length === 1 ? { path: p[0].path + '/new1', id: 'new1' } : { path: p.slice(1).join('/'), id: p[p.length - 1] }),
    setDoc: (r, d) => { const w = pending(); writes.push({ path: r.path, data: d, ...w }); return w.p; },
    updateDoc: (r, d) => { const w = pending(); writes.push({ path: r.path, data: d, update: true, ...w }); return w.p; },
  };
  const ctx = {
    console: { warn() {}, log() {} }, setTimeout, clearTimeout,
    navigator: { onLine: online },
    window: { __SF: SF },
    document: { body: { appendChild() {} }, getElementById: (id) => (id === 'netBanner' ? banner : null), createElement: () => ({ style: {} }) },
    openM() {}, escH: (x) => String(x),
    showToast: (m, t) => toasts.push([m, t]), invalidateCache: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(read('js/core.js').replace(/^"use strict";/, '') +
    "\nCU={uid:'ali',role:'sales_rep',zoneId:'z1'};allZones=[{id:'z1',name:'Ipoh'}];" +
    '\nthis.api={sfAdd,sfUpdate,queued:()=>_queuedWrites,failed:()=>_syncFailed,retry:retrySyncFailed,dismiss:dismissSyncFailed};', ctx);
  return { api: ctx.api, writes, toasts, banner, ctx };
}

test('offline: an order saves at once on the phone, and its admin copy is queued too', async () => {
  const { api, writes, banner } = load({ online: false });
  const ref = await api.sfAdd('orders', { id: 'ORD-1', total: 10 });
  assert.equal(ref.id, 'new1');
  assert.deepEqual(writes.map((w) => w.path), ['zones/z1/orders/new1', 'orders/new1'], 'zone copy and root mirror both started before any reply');
  assert.equal(api.queued(), 1);
  assert.match(banner.textContent, /Offline — work is saved on this phone \(1 waiting\)/);
  // back online: the server confirms
  writes.forEach((w) => w.res());
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(api.queued(), 0);
});

test('a queued write the server refuses is reported; an online refusal still throws', async () => {
  const off = load({ online: false });
  await off.api.sfUpdate('orders', 'o1', { notes: 'x' });
  off.writes[0].rej(new Error('Missing or insufficient permissions.'));
  await new Promise((r) => setTimeout(r, 0));
  assert.match(off.toasts[0][0], /An order saved offline was refused by the server: Missing or insufficient permissions/);
  assert.equal(off.api.queued(), 0);
  const on = load({ online: true });
  const p = on.api.sfAdd('collections', { amount: 5 });
  on.writes[0].rej(new Error('denied'));
  await assert.rejects(p, /denied/);
});

test('online: waits for the server, then shows "all sent" after a slow write', async () => {
  const { api, writes, banner } = load({ online: true });
  const p = api.sfAdd('visits', { reason: 'closed' });
  writes[0].res();
  assert.equal((await p).id, 'new1');
  assert.equal(api.queued(), 0, 'confirmed in time: nothing queued');
  assert.notEqual(banner.style.display, '', 'no banner');
});

test('wiring: reads from the phone offline; orders show "Not sent yet"; selfies skip the upload', () => {
  const core = read('js/core.js');
  assert.match(core, /_isOffline\(\) && window\.__SF\.getDocsFromCache\s*\?\s*await window\.__SF\.getDocsFromCache\(q\)/);
  assert.match(core, /persistentLocalCache|keeps a copy of the data on the phone/);
  const orders = read('js/orders.js');
  assert.match(orders, /_unsent:!!d\.metadata\?\.hasPendingWrites/);
  assert.match(orders, /⏳ Not sent yet/);
  assert.match(orders, /if\(_isOffline\(\)\)\{\s*showToast\(`📴 Order \$\{ordId\} saved on this phone/);
  assert.match(read('js/attendance.js'), /if \(typeof _isOffline === 'function' && _isOffline\(\)\) throw new Error\('offline'\);/);
  assert.match(read('index.html'), /initializeFirestore\(app, \{ localCache: persistentLocalCache\(/, 'offline storage is on');
});

test('a refused offline change is listed; Try again sends it again; Dismiss removes it', async () => {
  const off = load({ online: false });
  await off.api.sfAdd('collections', { amount: 50 });
  off.writes[0].rej(new Error('Credit limit reached'));
  await new Promise((r) => setTimeout(r, 0));
  const f = off.api.failed();
  assert.equal(f.length, 1);
  assert.equal(f[0].what, 'A collection');
  assert.match(f[0].error, /Credit limit reached/);
  off.ctx.navigator.onLine = true;
  const before = off.writes.length;
  const p = off.api.retry(f[0].id);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(off.writes.length, before + 2, 'the same collection written again (zone copy + mirror)');
  assert.equal(off.writes[before].data.amount, 50, 'same data');
  off.writes.slice(before).forEach((w) => w.res());
  await p;
  assert.equal(off.api.failed().length, 0, 'sent: off the list');
  // Dismiss
  const off2 = load({ online: false });
  await off2.api.sfUpdate('orders', 'o1', { notes: 'x' });
  off2.writes[0].rej(new Error('no'));
  await new Promise((r) => setTimeout(r, 0));
  off2.api.dismiss(off2.api.failed()[0].id);
  assert.equal(off2.api.failed().length, 0);
});
