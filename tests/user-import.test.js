const test = require('node:test');
const assert = require('node:assert/strict');
const U = require('../js/user-import.js');

test('CSV: quotes, commas and line breaks in quotes, semicolon files, BOM', () => {
  assert.deepEqual(U.parseCsv('﻿Name,Email\r\n"Ali, Bin",a@x.my\r\n"Multi\nline",b@x.my\n\n'),
    [['Name', 'Email'], ['Ali, Bin', 'a@x.my'], ['Multi\nline', 'b@x.my']]);
  assert.deepEqual(U.parseCsv('Name;Email\nSiti;s@x.my'), [['Name', 'Email'], ['Siti', 's@x.my']]);
  assert.deepEqual(U.parseCsv('a,"say ""hi"""'), [['a', 'say "hi"']]);
});

test('roles from everyday words', () => {
  assert.equal(U.roleOf(''), 'sales_rep');
  assert.equal(U.roleOf('Sales Rep'), 'sales_rep');
  assert.equal(U.roleOf('driver'), 'driver');
  assert.equal(U.roleOf('Delivery Man'), 'delivery_man');
  assert.equal(U.roleOf('Regional Manager'), 'sub_admin');
  assert.equal(U.roleOf('RM'), 'sub_admin');
  assert.equal(U.roleOf('DIC'), 'dic');
  assert.equal(U.roleOf('Distribution In-charge'), 'dic');
  assert.equal(U.roleOf('Cashier'), 'cashier');
  assert.equal(U.roleOf('Sub-Admin'), 'sub_admin');
  assert.equal(U.roleOf('Owner'), '');
});

test('import plan: valid rows, clear errors, no duplicates', () => {
  const rows = U.parseCsv([
    'Full Name,E-mail,Mobile,Designation,Password,Zone',
    'Ali,ALI@x.my,0123,Sales Rep,,Perak',
    'Raju,raju@x.my,,Delivery,secret1,',
    ',noname@x.my,,,,',
    'Bad Mail,not-an-email,,,,',
    'Dup,ali@x.my,,,,',
    'Taken,old@x.my,,,,',
    'Boss,boss@x.my,,Owner,,',
    'Kumar,kumar@x.my,,Driver,,',
    'Lim,lim@x.my,,Cashier,,',
    'Sup,sup@x.my,,Sub Admin,,',
    'Short,short@x.my,,,abc,',
    'Lost,lost@x.my,,,,Johor',
    ',,,,,',
  ].join('\n'));
  const { people, errors } = U.plan(rows, { existingEmails: ['OLD@x.my'], zones: [{ id: 'z1', name: 'Perak' }], canPickZone: true, canMakeSubAdmin: false });
  assert.deepEqual(people.map((p) => [p.name, p.email, p.role, p.sendReset, p.zoneId]), [
    ['Ali', 'ali@x.my', 'sales_rep', true, 'z1'],
    ['Raju', 'raju@x.my', 'delivery_man', false, null],
    ['Kumar', 'kumar@x.my', 'driver', true, null],
    ['Lim', 'lim@x.my', 'cashier', true, null],
  ]);
  assert.equal(errors.length, 8);
  assert.match(errors.join('\n'), /Row 4: name is missing/);
  assert.match(errors.join('\n'), /not-an-email" is not an email/);
  assert.match(errors.join('\n'), /ali@x.my already has an account or is in the file twice/);
  assert.match(errors.join('\n'), /old@x.my already has an account/);
  assert.match(errors.join('\n'), /role "Owner"/);
  assert.match(errors.join('\n'), /only an admin can add Regional Managers/);
  assert.match(errors.join('\n'), /at least 6 characters/);
  assert.match(errors.join('\n'), /zone "Johor" not found/);
});

test('missing columns and the template', () => {
  assert.match(U.plan([['Phone'], ['1']]).errors[0], /"Name" and "Email"/);
  assert.match(U.plan([]).errors[0], /no staff rows/);
  const t = U.parseCsv(U.templateCsv());
  assert.deepEqual(t[0], U.HEADERS);
  assert.equal(U.plan(t, {}).people.length, 2, 'the template itself imports');
  const p = U.randomPassword(() => 0.5);
  assert.equal(p.length, 14);
});
