// Orders at the outlet (js/order-gate.js): when to ask for a check-in,
// phone orders, how the order was taken, the owner's rule, and the wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const G = require('../js/order-gate.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const open = { id: 'v1', outletId: 'o1', outletName: 'Kedai A' };

test('the rule: remind by default', () => {
  assert.equal(G.modeOf(null), 'remind');
  assert.equal(G.modeOf({ orderCheckIn: 'required' }), 'required');
  assert.equal(G.modeOf({ orderCheckIn: 'nonsense' }), 'remind');
});

test('when to ask', () => {
  assert.deepEqual(G.decide({ mode: 'remind', open, outletId: 'o1' }), { go: true, outletId: 'o1' });
  assert.deepEqual(G.decide({ mode: 'remind', open, outletId: '' }), { go: true, outletId: 'o1' }, 'checked in: that outlet is chosen');
  assert.deepEqual(G.decide({ mode: 'remind', open, outletId: 'o2' }), { ask: 'switch', outletId: 'o2', from: 'Kedai A', canSkip: true });
  assert.deepEqual(G.decide({ mode: 'required', open: null, outletId: 'o2' }), { ask: 'checkin', outletId: 'o2', canSkip: false });
  assert.deepEqual(G.decide({ mode: 'off', open: null, outletId: 'o2' }), { go: true });
  assert.deepEqual(G.decide({ mode: 'required', exempt: true, open: null }), { go: true }, 'admins are not asked');
});

test('phone orders need a reason; how the order was taken', () => {
  assert.equal(G.phoneError({ reason: 'x' }), 'Choose why it is a phone order');
  assert.equal(G.phoneError({ reason: 'Other', note: ' ' }), 'Say why it is a phone order');
  assert.equal(G.phoneError({ reason: 'Outlet called / WhatsApp' }), '');
  assert.deepEqual(G.channelFields({ open, outletId: 'o1' }), { orderChannel: 'visit' });
  assert.deepEqual(G.channelFields({ open, outletId: 'o2', phone: { reason: 'Other', note: 'shop closed early' } }), { orderChannel: 'phone', phoneReason: 'Other: shop closed early' });
  assert.deepEqual(G.channelFields({ open: null, outletId: 'o2' }), { orderChannel: 'no_checkin' });
  assert.deepEqual(G.channelFields({ open: null, outletId: 'o2', exempt: true }), {});
  assert.equal(G.saveError({ mode: 'required', fields: { orderChannel: 'no_checkin' } }), 'Check in at the outlet first, or mark it a phone order');
  assert.equal(G.saveError({ mode: 'remind', fields: { orderChannel: 'no_checkin' } }), '');
  assert.equal(G.saveError({ mode: 'required', fields: { orderChannel: 'phone' } }), '');
});

test('reports: badges and share taken at the outlet', () => {
  assert.equal(G.badge({ orderChannel: 'visit' }), '');
  assert.match(G.badge({ orderChannel: 'phone', phoneReason: '<b>x</b>' }), /📞 Phone/);
  assert.doesNotMatch(G.badge({ orderChannel: 'phone', phoneReason: '<b>x</b>' }), /<b>/);
  assert.match(G.badge({ orderChannel: 'no_checkin' }), /No check-in/);
  assert.deepEqual(G.summary([{ orderChannel: 'visit' }, { orderChannel: 'visit' }, { orderChannel: 'phone' }, { orderChannel: 'no_checkin' }, {}]),
    { visit: 2, phone: 1, no_checkin: 1, other: 1, atOutletPct: 50 });
});

test('the app: gate before the order, channel saved, visit bar, owner setting', () => {
  const orders = read('js/orders.js');
  assert.match(orders, /OrderGate\.decide\(/);
  assert.match(orders, /\.\.\.proof, \.\.\.channel,/);
  assert.match(orders, /OrderGate\.saveError\(/);
  const ov = read('js/outlet-visits.js');
  assert.match(ov, /onclick="openNewOrder\('\$\{id\}'\)"/);
  assert.match(ov, /actionsHtml\(_open\)/);
  assert.match(read('js/misc.js'), /setDoc\(SF\.doc\(SF\.db,'config','visitRules'\)/);
  const html = read('index.html');
  assert.ok(html.indexOf('js/outlet-visits.js') < html.indexOf('js/order-gate.js'));
  assert.match(read('build.js'), /\|outlet-visits\|order-gate\|/);
});
