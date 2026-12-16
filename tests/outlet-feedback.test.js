// Outlet feedback at visits (js/outlet-feedback.js): checks, follow-up,
// summary, the alert, and how the app, server, rules and ERP use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../js/outlet-feedback.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the server uses the same rules file', () => {
  assert.equal(read('functions/outlet-feedback.js'), read('js/outlet-feedback.js'));
});

test('checks before saving, and what needs follow-up', () => {
  const base = { outletId: 'o1', rating: 4, kind: 'general', good: ['delivery'], bad: [], text: '', product: '' };
  assert.equal(F.validate({ ...base, outletId: '' }).error, 'Choose the outlet');
  assert.equal(F.validate({ ...base, rating: 0 }).error, 'Tap how happy the outlet is (1–5)');
  assert.equal(F.validate({ ...base, rating: 3.5 }).error, 'Tap how happy the outlet is (1–5)');
  assert.equal(F.validate({ ...base, kind: 'complaint', good: [] }).error, 'What is the complaint about?');
  assert.equal(F.validate({ ...base, kind: 'product_request' }).error, 'Which product does the outlet want?');
  const r = F.validate({ ...base, good: ['delivery', 'nonsense'], bad: ['delivery', 'price'], kind: 'x', text: '  ok  ' }).rec;
  assert.deepEqual(r, { outletId: 'o1', rating: 4, kind: 'general', good: ['delivery'], bad: ['price'], text: 'ok', product: '', followUp: false });
  assert.equal(F.validate({ ...base, rating: 2 }).rec.followUp, true);
  assert.equal(F.validate({ ...base, kind: 'complaint', bad: ['quality'] }).rec.followUp, true);
});

test('summary: average, what goes wrong most, least happy outlets, open follow-ups', () => {
  const S = F.summary([
    { outletId: 'o1', outletName: 'A', rating: 2, kind: 'complaint', bad: ['delivery'], followUp: true, status: 'open', at: '2' },
    { outletId: 'o1', outletName: 'A', rating: 4, kind: 'general', bad: ['delivery', 'price'], at: '3' },
    { outletId: 'o2', outletName: 'B', rating: 5, kind: 'praise', at: '1' },
    { outletId: 'o2', outletName: 'B', rating: 1, kind: 'general', followUp: true, status: 'resolved', at: '0' },
  ]);
  assert.equal(S.avg, 3);
  assert.equal(S.open, 1);
  assert.deepEqual(S.badTopics.map((t) => [t.key, t.n]), [['delivery', 2], ['price', 1]]);
  assert.deepEqual(S.outlets.map((o) => [o.name, o.avg, o.lastRating]), [['A', 3, 4], ['B', 3, 5]]);
  assert.equal(F.stars(3), '★★★☆☆');
  const a = F.alertText({ outletName: 'Kedai A', kind: 'complaint', rating: 3, bad: ['delivery'], text: 'late again', byName: 'Ali' });
  assert.equal(a.title, '💬 Kedai A: complaint');
  assert.equal(a.body, 'Delivery on time · late again · — Ali');
});

test('the app, the server, the rules and the ERP', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('js/outlet-feedback.js') < html.indexOf('js/outlet-feedback-ui.js'));
  assert.match(read('js/outlet-visits.js'), /openOutletFeedback\(/);
  assert.match(read('js/outlets.js'), /openOutletFeedback\('\$\{o\.id\}'\)/);
  assert.match(read('build.js'), /\|outlet-feedback\|outlet-feedback-ui\|/);
  assert.match(read('build.js'), /'js\/outlet-feedback\.js': 'vendor\/outlet-feedback\.js'/);
  assert.match(read('functions/index.js'), /exports\.outletFeedbackCreated = functions\.firestore\.document\('outletFeedback\/\{id\}'\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/outletFeedback\/\{id\}/);
  assert.match(rules, /request\.resource\.data\.rating is int/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/outlet-feedback\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /data-page="outletFeedback"/);
  assert.match(read('js/outlet-feedback-ui.js'), /delete rec\.followUp/);
});
