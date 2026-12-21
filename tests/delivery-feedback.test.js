// Delivery ratings and customer problems (docs §74): the customer rates a
// delivery from their page, a problem opens a case for the department that
// fixes it, and it shows in My jobs, the scorecards and the ERP.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../functions/delivery-feedback.js');
const portal = require('../functions/customer-portal.js');
const JOBS = require('../functions/my-jobs.js');
const SC = require('../functions/scorecard.js');
const wa = require('../functions/whatsapp.js');
const R = require('../js/roles.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const NOW = Date.parse('2026-12-21T10:00:00Z');
const PNG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';

test('what the customer sends is checked', () => {
  assert.deepEqual(F.validate({ rating: 5 }).rec, { rating: 5, problem: '', text: '', photo: '' });
  assert.match(F.validate({}).error, /stars/);
  assert.match(F.validate({ rating: 6 }).error, /stars/);
  assert.match(F.validate({ rating: 2.5 }).error, /stars/);
  assert.match(F.validate({ rating: 3, problem: 'stolen' }).error, /what went wrong/i);
  assert.match(F.validate({ rating: 3, problem: 'other' }).error, /what went wrong/i);
  assert.equal(F.validate({ rating: 3, problem: 'other', text: 'Box was open' }).rec.text, 'Box was open');
  assert.match(F.validate({ rating: 3, text: 'x'.repeat(501) }).error, /too long/);
  assert.equal(F.validate({ rating: 2, problem: 'damaged', photo: PNG }).rec.photo, PNG);
  assert.match(F.validate({ rating: 2, photo: 'javascript:alert(1)' }).error, /photo/);
  assert.match(F.validate({ rating: 2, photo: 'data:image/svg+xml;base64,PHN2Zz4=' }).error, /photo/, 'no SVG');
  assert.match(F.validate({ rating: 2, photo: 'data:image/jpeg;base64,' + 'A'.repeat(F.MAX_PHOTO) }).error, /photo/);
});

test('only a delivered order, for 14 days', () => {
  const o = (status, at) => ({ status, deliveredAt: at });
  assert.equal(F.canRate(o('Delivered', '2026-12-20T08:00:00Z'), NOW), true);
  assert.equal(F.canRate(o('Delivered', { toDate: () => new Date('2026-12-08T10:00:00Z') }), NOW), true);
  assert.equal(F.canRate(o('Delivered', '2026-12-06T09:00:00Z'), NOW), false, 'too old');
  assert.equal(F.canRate(o('In Transit', '2026-12-20T08:00:00Z'), NOW), false);
  assert.equal(F.canRate(o('Delivered', ''), NOW), false);
  assert.equal(F.canRate({ ...o('Delivered', '2026-12-20T08:00:00Z'), appDeleted: true }, NOW), false);
});

test('a problem or a low rating is a case for the right department', () => {
  assert.equal(F.needsCase({ rating: 5 }), false);
  assert.equal(F.needsCase({ rating: 3 }), false);
  assert.equal(F.needsCase({ rating: 2 }), true);
  assert.equal(F.needsCase({ rating: 5, problem: 'late' }), true);
  assert.equal(F.deptOf({ problem: 'missing' }), 'warehouse');
  assert.equal(F.deptOf({ problem: 'damaged' }), 'warehouse');
  assert.equal(F.deptOf({ problem: 'late' }), 'distribution');
  assert.equal(F.deptOf({ problem: 'wrong_price' }), 'finance');
  assert.equal(F.deptOf({ problem: 'other' }), 'sales');
  assert.equal(F.deptOf({ rating: 1 }), 'distribution');
  for (const p of Object.values(F.PROBLEMS)) assert.ok(F.DEPTS[p.dept], p.label);

  const order = { id: 'ORD-9', invoiceNo: 'INV-9', status: 'Delivered', deliveredAt: '2026-12-21T08:00:00Z', deliveredBy: 'd1', zoneId: 'z1' };
  const e = F.entry({ rec: { rating: 2, problem: 'missing', text: 'No milk', photo: '' }, order, orderId: 'o9', outlet: { name: 'Kedai A' }, outletId: 'out1', driverName: 'Ali', nowIso: '2026-12-21T10:00:00.000Z' });
  assert.equal(e.status, 'open');
  assert.equal(e.dept, 'warehouse');
  assert.equal(e.dueAt, '2026-12-23T10:00:00.000Z', '48 hours');
  assert.deepEqual([e.orderNo, e.outletName, e.driverId, e.driverName, e.zoneId], ['INV-9', 'Kedai A', 'd1', 'Ali', 'z1']);
  const ok = F.entry({ rec: { rating: 5, problem: '', text: '', photo: '' }, order, orderId: 'o9', outletId: 'out1', nowIso: '2026-12-21T10:00:00.000Z' });
  assert.equal(ok.status, 'none');
  assert.ok(!('dept' in ok) && !('dueAt' in ok));
  assert.equal(F.overdue(e, Date.parse('2026-12-23T11:00:00Z')), true);
  assert.equal(F.overdue(e, NOW), false);
  assert.equal(F.overdue({ ...e, status: 'resolved' }, Date.parse('2026-12-30T00:00:00Z')), false);

  const a = F.alertText(e);
  assert.equal(a.title, '📦 Customer problem: Item missing');
  assert.match(a.body, /Kedai A · order INV-9 · ★★☆☆☆ “No milk”\. Resolve within 48 hours\./);
  assert.match(F.alertText({ rating: 1, orderNo: 'X' }).title, /Low delivery rating: 1\/5/);
  assert.match(F.resolution('ok').error, /few words/);
  assert.equal(F.resolution('  Sent the milk  ').note, 'Sent the milk');
});

test('summary: average, problems and drivers', () => {
  const S = F.summary([
    { rating: 5, driverName: 'Ali' }, { rating: 1, problem: 'late', driverName: 'Abu', status: 'open', dueAt: '2026-12-20T00:00:00Z' },
    { rating: 2, problem: 'late', driverName: 'Abu', status: 'resolved' }, { rating: 4, problem: 'missing', driverName: 'Ali', status: 'open', dueAt: '2026-12-25T00:00:00Z' },
  ], NOW);
  assert.equal(S.count, 4);
  assert.equal(S.avg, 3);
  assert.equal(S.low, 2);
  assert.equal(S.open, 2);
  assert.equal(S.overdue, 1);
  assert.deepEqual(S.problems.map((p) => [p.key, p.n]), [['late', 2], ['missing', 1]]);
  assert.deepEqual(S.drivers.map((d) => [d.name, d.avg]), [['Abu', 1.5], ['Ali', 4.5]]);
});

test('customer page data: a delivered order can be rated once', () => {
  const now = Date.parse('2026-12-21T10:00:00Z');
  const orders = [
    { _docId: 'a', id: 'A', status: 'Delivered', deliveredAt: '2026-12-20T10:00:00Z', outletId: 'o', date: '2026-12-20', items: [] },
    { _docId: 'b', id: 'B', status: 'Delivered', deliveredAt: '2026-12-19T10:00:00Z', outletId: 'o', date: '2026-12-19', items: [] },
    { _docId: 'c', id: 'C', status: 'In Transit', outletId: 'o', date: '2026-12-21', items: [] },
    { _docId: 'd', id: 'D', status: 'Delivered', deliveredAt: '2026-11-01T10:00:00Z', outletId: 'o', date: '2026-11-01', items: [] },
  ];
  const p = portal.buildCustomerPortal({ outlet: { name: 'K' }, orders, collections: [], feedback: { b: 4 }, nowMs: now });
  const by = Object.fromEntries(p.orders.map((o) => [o.number, o.rate]));
  assert.deepEqual(by.A, { id: 'a', rated: 0 });
  assert.deepEqual(by.B, { id: 'b', rated: 4 });
  assert.equal(by.C, null);
  assert.equal(by.D, null, 'too old to rate');
});

test('server: POST checks the order, saves once, and tells the department', () => {
  const idx = read('functions/index.js');
  const fn = idx.slice(idx.indexOf('async function _deliveryFeedback'), idx.indexOf('exports.customerPortal'));
  assert.match(fn, /DFB\.validate\(b\)/);
  assert.match(fn, /ord\.outletId !== od\.id/, 'only the outlet\'s own order');
  assert.match(fn, /DFB\.canRate\(ord, Date\.now\(\)\)/);
  assert.match(fn, /\.doc\(`\$\{erp\.erpCol\('delivery_feedback'\)\}\/\$\{oid\}`\)\.create\(e\)/, 'once per order');
  assert.match(fn, /status\(409\)/);
  assert.match(fn, /JOBS\.DEPARTMENTS\[e\.dept\]/);
  assert.match(fn, /screen: 'deliveryCases'/);
  assert.match(idx, /if \(req\.method !== 'GET' && req\.method !== 'POST'\)/);
  assert.match(idx, /if \(req\.method === 'POST'\) \{ await _deliveryFeedback\(req, res, od, outlet, zid\); return; \}/);
  assert.match(idx, /col\('delivery_feedback'\)\.where\('status', '==', 'open'\)/);
  assert.match(idx, /deliveryCases: rows\(cases\)/);
  assert.match(idx, /openCases: rows\(cases\)\.map\(\(\{ photo, \.\.\.x \}\) => x\)/, 'photos stay out of the scorecard facts');
});

test('WhatsApp: the delivered message links to rating', () => {
  const r = wa.outboxPlan({ cfg: { enabled: true, portalBase: 'https://x/customer?t=' }, event: 'delivered', orderId: 'abc',
    order: { id: 'ORD-1', total: 10, status: 'Delivered', outletId: 'o1' }, outlet: { name: 'Kedai', phone: '0123456789', portalToken: 'a'.repeat(32) }, company: 'Co' });
  assert.ok(r.doc, r.reason);
  assert.match(r.doc.text, /⭐ How was the delivery\? Rate it or tell us about a problem:\nhttps:\/\/x\/customer\?t=a{32}&rate=abc/);
});

test('My jobs and scorecards', () => {
  const today = '2026-12-21';
  const jobs = JOBS.build({ deliveryCases: [
    { status: 'open', dept: 'warehouse', at: '2026-12-18T10:00:00Z', dueAt: '2026-12-20T10:00:00Z' },
    { status: 'open', dept: 'warehouse', at: '2026-12-21T09:00:00Z', dueAt: '2026-12-23T09:00:00Z' },
    { status: 'open', dept: 'finance', at: '2026-12-21T09:00:00Z', dueAt: '2026-12-23T09:00:00Z' },
    { status: 'resolved', dept: 'sales', at: '2026-12-21T09:00:00Z' },
  ] }, today);
  const w = jobs.warehouse.find((j) => j.id === 'customerProblems');
  assert.deepEqual([w.count, w.late, w.page], [2, 1, 'deliveryCases']);
  assert.equal(jobs.finance.find((j) => j.id === 'customerProblems').count, 1);
  assert.ok(!(jobs.sales || []).some((j) => j.id === 'customerProblems'));

  const v = SC.compute({ feedback: [{ at: '2026-12-02T00:00:00Z', rating: 5 }, { at: '2026-12-10T00:00:00Z', rating: 4 }, { at: '2026-11-30T00:00:00Z', rating: 1 }],
    openCases: [{ status: 'open', dept: 'distribution' }, { status: 'open', dept: 'warehouse' }, { status: 'open', dept: 'warehouse' }] }, '2026-12', today);
  assert.equal(v.distribution.rating, 4.5);
  assert.equal(v.distribution.problemsOpen, 1);
  assert.equal(v.warehouse.problemsOpen, 2);
  assert.equal(v.finance.problemsOpen, 0);
  const past = SC.compute({ openCases: [{ status: 'open', dept: 'warehouse' }] }, '2026-11', today);
  assert.equal(past.warehouse.problemsOpen, null, 'only now');
  assert.equal(SC.grade(4.2, 4.5, 'higher'), 'amber');
});

test('rules: only the server writes; the department resolves with a note', () => {
  const r = read('firestore.rules');
  const m = r.slice(r.indexOf('match /stsb_delivery_feedback/{orderId}'), r.indexOf('match /stsb_payment_audit'));
  assert.match(m, /allow create, delete: if false;/);
  assert.match(m, /resource\.data\.get\('status', ''\) == 'open'/);
  assert.match(m, /affectedKeys\(\)\.hasOnly\(\['status', 'resolution', 'resolvedBy', 'resolvedByName', 'resolvedAt'\]\)/);
  assert.match(m, /request\.resource\.data\.resolvedBy == request\.auth\.uid/);
  assert.match(r, /\(dept == 'finance' && isStsbFinance\(\)\)/);
});

test('ERP page, roles and the customer page', () => {
  const p = read('public/portal/index.html');
  assert.match(p, /<script defer src="\/vendor\/delivery-feedback\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('build.js'), /'functions\/delivery-feedback\.js': 'vendor\/delivery-feedback\.js'/);
  for (const s of ['window.deliveryCases = async function', 'window.dcResolve = async function', 'window.dcPhoto = function', "deliveryCases: () => window.deliveryCases()", 'data-page="deliveryCases"', "unit === 'stars'"]) assert.ok(p.includes(s), s);
  for (const role of ['dic', 'finance', 'head_of_accounts', 'accounts_assistant', 'director', 'head_of_sales', 'warehouse_manager']) {
    assert.ok(R.PORTAL_MODES[role].pages.includes('deliveryCases'), role);
  }
  const c = read('public/customer.html');
  assert.match(c, /rateId = idOk\(qs\.get\('rate'\)\)/);
  assert.match(c, /fetch\('\/api\/customer-portal\?t=' \+ encodeURIComponent\(t\), \{method: 'POST'/);
  assert.match(c, /function shrink\(file\)/);
  for (const k of Object.keys(F.PROBLEMS)) assert.equal((c.match(new RegExp(`\\b${k}: '`, 'g')) || []).length, 2, `${k} in English and Malay`);
});
