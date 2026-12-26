// Shops bulk import (js/outlet-import.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const OI = require('../js/outlet-import.js');

const routes = [{ id: 'r1', name: 'Route A', repId: 'u1' }, { id: 'r2', name: 'Menglembu' }];
const users = [{ uid: 'u1', name: 'Aiman', email: 'aiman@x.com' }, { uid: 'u2', name: 'Siti', email: 'siti@x.com' }];

test('the template imports cleanly', () => {
  const res = OI.plan(OI.parseCsv(OI.templateCsv()), { routes, users: [...users, { uid: 'u3', name: 'Rep', email: 'rep@example.com' }] });
  assert.deepEqual(res.errors, []);
  assert.equal(res.outlets.length, 2);
  const [a, b] = res.outlets;
  assert.equal(a.category, 'mini_market');
  assert.equal(a.paymentType, 'credit');
  assert.equal(a.creditTerm, '30');
  assert.equal(a.creditLimit, 5000);
  assert.equal(a.creditStatus, 'approved');
  assert.equal(a.openingBalance, 1250.5);
  assert.equal(a.balanceStatus, 'approved');
  assert.equal(a.lat, 4.6012);
  assert.equal(a.address, '12, Jalan Jaya 1, 31400 Ipoh');
  assert.equal(a.assignedRepId, 'u3');
  assert.equal(b.paymentType, 'cash');
  assert.equal(b.creditStatus, 'none');
  assert.equal(b.openingBalance, 0);
  assert.equal(b.balanceStatus, 'none');
  assert.equal(b.lat, null);
  assert.equal(b.assignedRepId, 'u1', "the route's rep when the sheet names none");
});

test('Malay headers, ";" files, and loose values', () => {
  const csv = 'Nama Kedai;Laluan;Telefon;Kategori;Bayaran;Tempoh;Baki\n"Kedai Pak Mat";menglembu;012-345 6789;Pasaraya;Kredit;bill to bill;RM 2,300.00\n';
  const res = OI.plan(OI.parseCsv(csv), { routes, users });
  assert.deepEqual(res.errors, []);
  const o = res.outlets[0];
  assert.equal(o.route, 'Menglembu');
  assert.equal(o.category, 'supermarket');
  assert.equal(o.creditTerm, 'bill_to_bill');
  assert.equal(o.openingBalance, 2300);
  assert.equal(o.area, 'Menglembu', 'the route name when there is no area');
});

test('rows with problems are reported, duplicates skipped', () => {
  const csv = [
    'Name,Route,Phone,Latitude,Longitude,Rep email,Category',
    'Kedai Maju,Route A,0123,,,,Kedai runcit',
    ',Route A,0123,,,,',
    'Kedai Baru,Nowhere,0123,,,,',
    'Kedai Tiada,Route A,,,,,',
    'KEDAI  MAJU,Route A,0123,,,,',
    'Kedai Lama,Route A,0123,,,,',
    'Kedai Pin,Route A,0123,abc,101,nobody@x.com,Hardware store',
  ].join('\n');
  const res = OI.plan(OI.parseCsv(csv), { routes, users, outlets: [{ name: 'Kedai Lama' }] });
  assert.deepEqual(res.outlets.map((o) => o.name), ['Kedai Maju', 'Kedai Pin']);
  assert.equal(res.skipped.length, 2);
  assert.ok(res.errors.some((e) => /Row 3: no name/.test(e)));
  assert.ok(res.errors.some((e) => /Row 4.*route "Nowhere" not found/.test(e)));
  assert.ok(res.errors.some((e) => /Row 5.*no phone/.test(e)));
  assert.ok(res.errors.some((e) => /Row 8.*latitude/.test(e)));
  assert.ok(res.errors.some((e) => /Row 8.*nobody@x.com/.test(e)));
  const pin = res.outlets[1];
  assert.equal(pin.lat, null);
  assert.equal(pin.category, 'others');
  assert.equal(pin.categoryOthers, 'Hardware store');
});

test('missing columns and empty files', () => {
  assert.match(OI.plan(OI.parseCsv('Name,Phone\nA,1'), { routes }).errors[0], /Missing column: Route/);
  assert.match(OI.plan([], {}).errors[0], /no shops/);
  assert.equal(OI.categoryOf('Restoran Nasi Kandar'), 'restaurant');
  assert.equal(OI.categoryOf('Petrol station'), 'fuel_station');
  assert.equal(OI.paymentOf('cash'), 'cash');
  assert.equal(OI.termOf('45 days'), '45');
  assert.equal(OI.termOf('90'), '');
});
