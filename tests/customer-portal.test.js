const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../functions/customer-portal');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('only a 32-hex token is accepted', () => {
  assert.ok(P.isValidToken('0123456789abcdef0123456789abcdef'));
  for (const t of ['', 'x', '0123456789ABCDEF0123456789ABCDEF', '0123456789abcdef0123456789abcde', null, 42]) assert.ok(!P.isValidToken(t));
});

test('statement: delivered value, order-tied payments first, oldest first, cancelled shown but not owed', () => {
  const d = P.buildCustomerPortal({
    outlet: { name: 'Kedai A', address: 'Ipoh', balanceStatus: 'approved', openingBalance: 10, portalToken: 'secret', phone: '011' },
    orders: [
      { _docId: 'a', id: 'ORD-A', invoiceNo: 'INV-1', status: 'Delivered', total: 100, date: '2026-10-01', items: [{ name: 'Tea', qty: 2 }] },
      { _docId: 'b', id: 'ORD-B', status: 'Delivered', total: 100, deliveredTotal: 80, date: '2026-10-10' },
      { _docId: 'c', id: 'ORD-C', status: 'Cancelled', total: 50, date: '2026-10-12' },
      { _docId: 'd', id: 'ORD-D', status: 'In Transit', total: 60, date: '2026-10-20' },
    ],
    collections: [{ amount: 30, orderId: 'ORD-B', date: '2026-10-11', mode: 'Cash' }, { amount: 120, date: '2026-10-15', mode: 'Cheque' }, { amount: 999, status: 'rejected' }],
    company: { name: 'Sairah Trading', phone: '05-123' },
  });
  assert.equal(d.balance, 10 + 100 + 80 + 60 - 150);
  assert.deepEqual(d.orders.map((o) => [o.number, o.due, o.status]), [
    ['ORD-D', 60, 'On the way'], ['ORD-C', 0, 'Cancelled'], ['ORD-B', 40, 'Delivered'], ['INV-1', 0, 'Delivered']]);
  assert.equal(d.payments.length, 2, 'rejected payment left out');
  assert.equal(JSON.stringify(d).includes('secret'), false, 'the token never leaves the server');
  assert.equal(JSON.stringify(d).includes('011'), false, 'no outlet phone in the reply');
});

test('the app shares the hosted link (never the app address); hosting serves page + function', () => {
  const html = read('index.html');
  assert.match(html, /const portalBase = \(\) => \(typeof PUBLIC_APP_URL !== 'undefined' \? PUBLIC_APP_URL : 'https:\/\/sales\.stfreshmart\.my'\) \+ '\/customer\?t=';/);
  assert.match(read('js/core.js'), /const PUBLIC_APP_URL = 'https:\/\/sales\.stfreshmart\.my';/);
  assert.doesNotMatch(html, /window\.location\.origin \+ window\.location\.pathname \+ '\?portal=1'/);
  const fb = JSON.parse(read('firebase.json'));
  assert.deepEqual(fb.hosting.rewrites.slice(0, 2), [{ source: '/api/customer-portal', function: 'customerPortal' }, { source: '/customer', destination: '/customer.html' }]);
  assert.match(read('functions/index.js'), /exports\.customerPortal = functions\.https\.onRequest/);
  assert.match(read('public/customer.html'), /fetch\('\/api\/customer-portal\?t=' \+ encodeURIComponent\(t\)/);
});

test('redesigned page data: address shown once, delivery step, line amounts, salesman first name', () => {
  assert.equal(P.cleanAddress('NO 5, JALAN A,, PERAK, NO 5, JALAN A,, PERAK'), 'NO 5, JALAN A, PERAK');
  assert.equal(P.cleanAddress('Teluk Intan, Perak'), 'Teluk Intan, Perak');
  const d = P.buildCustomerPortal({
    outlet: { name: 'Kedai', address: 'A, B, A, B', portalToken: 'secret' },
    orders: [{ id: 'O1', status: 'In Transit', total: 30, date: '2026-10-01', items: [{ name: 'Tea', qty: 2, price: 5 }, { name: 'Rice', qty: 1, price: 20, _lineTotal: 20 }] },
      { id: 'O2', status: 'Failed', total: 5, date: '2026-10-02', items: [] }],
    collections: [], company: { name: 'Sairah', phone: '05-1', logo: 'https://x/logo.png' }, salesman: { name: 'Hafiz Rahman', phone: '0123' },
  });
  assert.equal(d.outlet.address, 'A, B');
  const o1 = d.orders.find((o) => o.number === 'O1'), o2 = d.orders.find((o) => o.number === 'O2');
  assert.equal(o1.step, 3); assert.equal(o2.step, 3); assert.equal(o2.failed, true);
  assert.deepEqual(o1.items.map((i) => i.amount), [10, 20]);
  assert.deepEqual(d.salesman, { name: 'Hafiz', phone: '0123' });
  assert.equal(d.company.logo, 'https://x/logo.png');
  assert.equal(P.buildCustomerPortal({ outlet: {}, orders: [], collections: [] }).salesman, null);
  assert.equal(JSON.stringify(d).includes('secret'), false);
});

test('orders with a delivery photo say so; the photo is fetched on its own', () => {
  const P = require('../functions/customer-portal.js');
  const r = P.buildCustomerPortal({
    outlet: { name: 'Kedai Ali' },
    orders: [
      { _docId: 'd1', id: 'SO-1', status: 'Delivered', total: 10, hasProof: true, items: [] },
      { _docId: 'd2', id: 'SO-2', status: 'Delivered', total: 5, items: [] },
    ],
    collections: [],
  });
  assert.deepEqual(r.orders.map((o) => o.pod).sort(), ['', 'd1']);
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'functions', 'index.js'), 'utf8');
  assert.match(src, /ord\.outletId !== od\.id \|\| !proof\.exists/, 'only the outlet\'s own order');
});

test('order again: each order carries its lines for the website quick order page', () => {
  const P = require('../functions/customer-portal');
  assert.equal(P.reorderLines([
    {sku: 'mi lo 1', pid: 'x', ctnQty: 2, pcsQty: 3, name: 'Milo'},
    {pid: 'abc', qty: 4},
    {name: 'Teh  Tarik', qty: 1},
    {sku: 'Z9', ctnQty: 0, pcsQty: 0},
  ]), 'MI-LO-1\t2\tc\nMI-LO-1\t3\tp\nERP-ABC\t4\tp\nTeh Tarik\t1\tp', 'website product ids (shopSku), cartons and pieces apart, nothing for 0');
  assert.equal(P.cleanShopUrl('https://sairahtrading.my/'), 'https://sairahtrading.my');
  assert.equal(P.cleanShopUrl('javascript:alert(1)'), '');
  assert.equal(P.cleanShopUrl('http://x.my'), '', 'https only');
  const d = P.buildCustomerPortal({outlet: {name: 'Kedai'}, orders: [{id: 'O1', status: 'Delivered', date: '2026-12-01', total: 10, items: [{sku: 'A1', ctnQty: 1, pcsQty: 0, name: 'A'}]}],
    collections: [], shopUrl: 'https://sairahtrading.my'});
  assert.equal(d.shopUrl, 'https://sairahtrading.my');
  assert.equal(d.orders[0].reorder, 'A1\t1\tc');
  assert.equal(P.buildCustomerPortal({outlet: {}, orders: [], collections: []}).shopUrl, '', 'no website, no button');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public/customer.html'), 'utf8');
  assert.match(html, /data\.shopUrl \+ '\/quick-order\?lines=' \+ encodeURIComponent\(o\.reorder\)/);
  assert.match(html, /target="_top"/, 'leaves the account page frame');
  assert.match(html, /orderAgain: 'Order again'/);
  assert.match(html, /orderAgain: 'Pesan lagi'/);
  const idx = fs.readFileSync(path.join(__dirname, '..', 'functions/index.js'), 'utf8');
  assert.match(idx, /shopUrl: shopCfg && shopCfg\.enabled && shopCfg\.ordersEnabled !== false/);
});
