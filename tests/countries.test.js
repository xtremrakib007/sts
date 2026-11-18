// Money, dates, time zone and phone numbers by country (js/countries.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../js/countries.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('Malaysia (Sairah) is unchanged: same money, dates and phone numbers as before', () => {
  const L = C.LOC;
  assert.equal(L.code, 'MY');
  const old = (n) => 'RM ' + Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  for (const v of [0, 1, 12.5, 1234.5, -99.999, 1e7, 0.005]) assert.equal(L.money(v), old(v), String(v));
  assert.equal(L.money(1234.5, { group: false }), 'RM 1234.50', 'the ERP\'s old fmt()');
  assert.equal(L.dayStr(new Date('2026-11-07T15:59:00Z')), '2026-11-07');
  assert.equal(L.dayStr(new Date('2026-11-07T16:00:00Z')), '2026-11-08', 'midnight in Kuala Lumpur');
  assert.equal(L.time('2026-01-01T16:30:00Z'), '00:30');
  // Same results as the old functions/whatsapp.js normPhone
  const oldPhone = (raw) => { let d = String(raw || '').replace(/\D/g, ''); if (!d) return ''; if (d.startsWith('0')) d = '6' + d; else if (!d.startsWith('60')) d = '60' + d; return /^601\d{8,9}$/.test(d) ? d : ''; };
  for (const p of ['012-345 6789', '0123456789', '60123456789', '+60 11-2345 6789', '123456789', '0312345678', '', '12', '6012']) assert.equal(L.phone(p), oldPhone(p), p);
  assert.equal(L.intl('012-345 6789'), '60123456789');
});

test('Bangladesh, India, Singapore and others', () => {
  const bd = C.make('BD'), inn = C.make('IN'), sg = C.make('SG');
  assert.equal(bd.money(123456), '৳1,23,456.00');
  assert.equal(inn.money(123456.5), '₹1,23,456.50', 'Indian grouping');
  assert.equal(sg.money(1234.56), 'S$1,234.56');
  assert.equal(C.make('NP').money(1500), 'Rs. 1,500.00');
  assert.equal(C.make('TH').money(99), '฿99.00');
  // Days roll over at each company's own midnight
  assert.equal(bd.dayStr(new Date('2026-11-07T17:59:00Z')), '2026-11-07');
  assert.equal(bd.dayStr(new Date('2026-11-07T18:00:00Z')), '2026-11-08', 'Dhaka is UTC+6');
  assert.equal(inn.dayStr(new Date('2026-11-07T18:30:00Z')), '2026-11-08', 'India is UTC+5:30');
  assert.equal(C.make('NP').time('2026-11-07T00:00:00Z'), '05:45', 'Nepal is UTC+5:45');
  // WhatsApp numbers
  assert.equal(bd.phone('01712-345678'), '8801712345678');
  assert.equal(inn.phone('98765 43210'), '919876543210');
  assert.equal(sg.phone('8123 4567'), '6581234567');
  assert.equal(C.make('PK').phone('0300-1234567'), '923001234567');
  assert.equal(bd.phone('12345'), '', 'not a mobile');
  // Tax and documents
  assert.deepEqual([bd.tax.name, inn.tax.regLabel, sg.tax.rate], ['VAT', 'GSTIN', 9]);
  assert.equal(C.COUNTRIES.MY.eInvoice, true);
  assert.equal(bd.eInvoice, false);
  // A company's own changes
  const custom = C.make('BD', { timeZone: 'Asia/Dubai', tax: { rate: 5 } });
  assert.equal(custom.timeZone, 'Asia/Dubai');
  assert.deepEqual([custom.tax.name, custom.tax.rate], ['VAT', 5]);
  // Any other country: generic, with its own settings
  const ke = C.make('KE', { currency: 'KES', symbol: 'KSh', symbolSpace: true, timeZone: 'Africa/Nairobi', dial: '254' });
  assert.equal(ke.money(1000), 'KSh 1,000.00');
  assert.equal(ke.intl('0712345678'), '254712345678');
});

test('the functions use an exact copy of the country list', () => {
  assert.equal(read('functions/countries.js'), read('js/countries.js'));
});

test('no Malaysian time zone, +8 hours or "60" phone rule outside the country list', () => {
  const files = ['index.html', 'public/portal/index.html', 'wa-sender/index.js',
    ...fs.readdirSync(path.join(ROOT, 'js')).filter((f) => f.endsWith('.js') && f !== 'app.min.js' && f !== 'countries.js').map((f) => 'js/' + f),
    ...fs.readdirSync(path.join(ROOT, 'functions')).filter((f) => f.endsWith('.js') && f !== 'countries.js').map((f) => 'functions/' + f)];
  for (const f of files) {
    const bad = read(f).split('\n').filter((l) =>
      /\.timeZone\('Asia\/|timeZone: 'Asia\/Kuala_Lumpur'|\+ ?8 ?\* ?3600|'en-MY'|startsWith\('60'\)|'60' \+ d|\^601\\d/.test(l));
    assert.deepEqual(bad, [], f);
  }
});

test('the browser files load the country list first', () => {
  const b = read('build.js');
  assert.ok(b.indexOf("'js/countries.js'") < b.indexOf("'js/invoice-template.js'"), 'before the invoice');
  assert.match(b, /'js\/countries\.js': 'vendor\/countries\.js'/);
  const p = read('public/portal/index.html');
  assert.ok(p.indexOf('/vendor/countries.js') < p.indexOf('/vendor/invoice-template.js'));
  const h = read('index.html');
  assert.ok(h.indexOf('js/countries.js') < h.indexOf('js/invoice-template.js'));
});

// ── L2: tax and documents ──
const invoiceFor = (code) => {
  const prev = globalThis.LOC;
  globalThis.LOC = C.make(code);
  const f = require.resolve('../js/invoice-template.js');
  delete require.cache[f];
  const T = require(f);
  delete require.cache[f];
  globalThis.LOC = prev;
  return T;
};
const INV = { number: 'INV1', date: '2026-11-18', items: [{ name: 'A', qty: 2, price: 10.5 }], sst: 3, total: 24, qrSvg: '<svg id="qr"/>',
  company: { tin: 'T-1', sstNo: 'R-1', addr1: 'Road 1', city: 'City' }, customer: { name: 'X' } };

test('invoices: Malaysia keeps SST, TIN and the e-Invoice QR', () => {
  const T = invoiceFor('MY');
  const a4 = T.renderSalesInvoice(INV), slip = T.renderThermalReceipt(INV, 58);
  assert.match(a4, /TIN T-1 · SST R-1/);
  assert.match(a4, />SST<\/td>/);
  assert.match(a4, /Road 1, City, MALAYSIA/);
  assert.match(a4, /Scan for E-Invoice/);
  assert.match(slip, /Scan for E-Invoice/);
  assert.match(T.amountInWords(12.5), /Fifty Sen only/);
});

test('invoices: other countries get their own tax names and no LHDN e-Invoice', () => {
  const bd = invoiceFor('BD'), inn = invoiceFor('IN'), sg = invoiceFor('SG');
  const a = bd.renderSalesInvoice(INV);
  assert.match(a, /TIN T-1 · BIN R-1/);
  assert.match(a, />VAT<\/td>/);
  assert.match(a, /Road 1, City, BANGLADESH/);
  assert.doesNotMatch(a, /E-Invoice|SST/);
  assert.doesNotMatch(bd.renderThermalReceipt(INV, 80), /E-Invoice|SST/);
  assert.match(bd.renderThermalReceipt(INV, 80), /TOTAL \(৳\)/);
  assert.match(bd.amountInWords(12.5), /Fifty Poisha only/);
  assert.match(inn.renderSalesInvoice(INV), /PAN T-1 · GSTIN R-1/);
  assert.match(sg.renderSalesInvoice(INV), /UEN T-1 · GST Reg\. R-1/);
  // Any other country: no country name added to the address
  assert.match(invoiceFor('KE').renderSalesInvoice(INV), /Road 1, City<\/div>/);
});

test('every country has the tax, phone and label fields the screens use', () => {
  for (const [code, c] of Object.entries(C.COUNTRIES)) {
    for (const k of ['name', 'regLabel', 'regShort', 'idLabel']) assert.ok(c.tax[k], `${code} tax.${k}`);
    assert.ok(c.adj && c.mobileHint, code);
    assert.ok(C.make(code).phone(c.mobileHint), `${code}: its example number is a mobile number`);
  }
  assert.equal(C.COUNTRIES.MY.states.length, 14);
  const msg = C.LOC;
  assert.equal(`Enter a ${msg.adj} mobile number, e.g. ${msg.mobileHint.replace(/\D/g, '')}`, 'Enter a Malaysian mobile number, e.g. 0123456789', 'same ERP message as before');
});

test('the ERP and the app show LHDN e-Invoice only where it applies', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /if \(!LOC\.eInvoice\) \{ document\.querySelector\('\.sb-item\[data-page="einvoiceRequests"\]'\)\?\.remove\(\)/);
  assert.match(p, /const einvQr = LOC\.eInvoice &&/);
  assert.match(p, /LOC\.eInvoice \? getDocs\(query\(collection\(_db, C\('einvoice_requests'\)\)/);
  assert.match(read('js/orders.js'), /if \(!LOC\.eInvoice \|\| !o\.invoiceNo/);
});

test('the online shop uses an exact copy of the country list', (t) => {
  const shop = path.join(ROOT, '..', 'stfreshmart');
  if (!fs.existsSync(path.join(shop, 'src'))) { t.skip('shop repo not next to this one'); return; }
  for (const f of ['src/lib/countries.js', 'functions/countries.js']) assert.equal(fs.readFileSync(path.join(shop, f), 'utf8'), read('js/countries.js'), f);
});
