const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const QO = require('../functions/quiet-outlets.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const TODAY = '2026-12-21'; // a Monday
const day = (ago) => QO.dayStr(QO.dayNum(TODAY) - ago);
// Orders every `gap` days, the last one `last` days ago, `n` of them.
const every = (outletId, gap, last, n, total = 300, x = {}) => Array.from({ length: n }, (_, i) => ({ outletId, day: day(last + i * gap), total, status: 'Delivered', repId: 'rep1', repName: 'Ali', ...x }));

const ORDERS = [
  ...every('A', 7, 3, 20),          // weekly, ordered 3 days ago -> active
  ...every('Q', 7, 18, 20),         // weekly, nothing for 18 days -> quiet
  ...every('S', 14, 20, 10),        // fortnightly, 20 days -> active (needs 28)
  ...every('S2', 14, 30, 10),       // fortnightly, 30 days -> quiet
  ...every('L', 10, 75, 8, 500),    // nothing for 75 days -> lost
  ...every('T', 3, 10, 2),          // only 2 orders -> not counted
  { outletId: 'Q', day: day(5), total: 999, status: 'Cancelled' }, // cancelled: doesn't count
];

test('weekday: Monday is 1', () => {
  assert.equal(QO.weekday('2026-12-21'), 1);
  assert.equal(QO.weekday('2026-12-27'), 7);
});

test('analyse: usual gap, days since, quiet / lost / active', () => {
  const L = QO.analyse(ORDERS, { today: TODAY, outlets: { Q: { name: 'Kedai Q', repId: 'rep9', repName: 'Bee', route: 'R1' } } });
  const by = Object.fromEntries(L.map((h) => [h.outletId, h]));
  assert.deepEqual(L.map((h) => h.level), ['quiet', 'quiet', 'lost', 'active', 'active']);
  assert.deepEqual([by.Q.usual, by.Q.since, by.Q.level, by.Q.outletName, by.Q.repName, by.Q.route], [7, 18, 'quiet', 'Kedai Q', 'Bee', 'R1']);
  assert.equal(by.Q.lastOrder, day(18));
  assert.deepEqual([by.S.usual, by.S.level], [14, 'active']);
  assert.deepEqual([by.S2.since, by.S2.level], [30, 'quiet']);
  assert.equal(by.L.level, 'lost');
  assert.equal(by.T, undefined, 'too few orders');
  assert.equal(by.Q.monthly, Math.round(300 * 13 * 30 / 90 * 100) / 100, '90 days of orders before it went quiet, a month\'s worth');
  // a slower setting: Q is not quiet at 3× (21 days)
  assert.equal(QO.analyse(ORDERS, { today: TODAY, settings: { factor: 3 } }).find((h) => h.outletId === 'Q').level, 'active');
  // the minimum days: a daily outlet 5 days quiet is not yet quiet (14 minimum)
  assert.equal(QO.analyse(every('D', 1, 5, 30), { today: TODAY })[0].level, 'active');
  assert.equal(QO.analyse(every('D', 1, 15, 30), { today: TODAY })[0].level, 'quiet');
  // inactive outlets are skipped
  assert.equal(QO.analyse(ORDERS, { today: TODAY, outlets: { Q: { status: 'inactive' } } }).find((h) => h.outletId === 'Q'), undefined);
});

test('record keeps quietSince and the reason while the last order is the same', () => {
  const q = QO.analyse(ORDERS, { today: TODAY }).find((h) => h.outletId === 'Q');
  const r1 = QO.record(q, null, TODAY, 'now');
  assert.deepEqual([r1.quietSince, r1.reason, r1.level], [TODAY, '', 'quiet']);
  const r2 = QO.record(q, { ...r1, quietSince: '2026-12-15', reason: 'price', reasonNote: '5% cheaper', reasonBy: 'Ali' }, TODAY, 'now');
  assert.deepEqual([r2.quietSince, r2.reason, r2.reasonNote], ['2026-12-15', 'price', '5% cheaper']);
  const r3 = QO.record(q, { ...r1, lastOrder: '2026-01-01', reason: 'price' }, TODAY, 'now');
  assert.deepEqual([r3.reason, r3.quietSince], ['', TODAY], 'a new quiet spell starts fresh');
});

test('won back: was quiet or lost, ordered again', () => {
  const prev = { outletId: 'Q', level: 'quiet', lastOrder: day(18), monthly: 1300, reason: 'stock', repId: 'rep1', repName: 'Ali' };
  const now = QO.analyse([...ORDERS, { outletId: 'Q', day: TODAY, total: 300, status: 'Pending' }], { today: TODAY }).find((h) => h.outletId === 'Q');
  assert.equal(now.level, 'active');
  assert.equal(QO.wonBack(prev, now), true);
  const w = QO.winDoc(prev, now, TODAY);
  assert.deepEqual([w.wasLevel, w.quietDays, w.monthly, w.reason, w.orderedOn, w.wonOn], ['quiet', 18, 1300, 'stock', TODAY, TODAY]);
  assert.equal(QO.wonBack({ ...prev, level: 'active' }, now), false);
  assert.equal(QO.wonBack(prev, undefined), false, 'an outlet no longer analysed is not a win');
});

test('messages, totals and reasons', () => {
  const L = QO.analyse(ORDERS, { today: TODAY });
  const quiet = L.filter((h) => h.level !== 'active');
  const m = QO.repMessage(quiet, (n) => 'RM ' + Math.round(n));
  assert.equal(m.title, '😴 3 of your outlets stopped ordering');
  assert.match(m.body, /2 quiet, 1 lost · about RM \d+ a month/);
  assert.equal(QO.repMessage([]), null);
  const h = QO.headSummary(quiet, [{ outletId: 'x' }], (n) => 'RM ' + Math.round(n));
  assert.match(h.title, /3 outlets stopped ordering/);
  assert.match(h.body, /Most: Ali 3\. 1 won back last week\./);
  assert.equal(QO.headSummary([], []), null);
  assert.equal(QO.quietText({ since: 18, usual: 7 }), 'No order in 18 days (usually every 7 days)');
  const T = QO.totals([{ level: 'quiet', reason: 'price', monthly: 100, repId: 'r1', repName: 'Ali' }, { level: 'lost', monthly: 50, repId: 'r1', repName: 'Ali' }], [{ repId: 'r2', repName: 'Bee' }]);
  assert.deepEqual(T.byReason.map((r) => [r.reason, r.count]), [['price', 1], ['—', 1]]);
  assert.deepEqual(T.byRep.map((r) => [r.repName, r.quiet, r.lost, r.asked, r.won]), [['Ali', 1, 1, 1, 0], ['Bee', 0, 0, 0, 1]]);
  assert.equal(QO.reasonError({ outletId: 'Q', reason: 'price', note: '' }), '');
  assert.match(QO.reasonError({ outletId: 'Q', reason: 'nope' }), /why/);
  assert.match(QO.reasonError({ outletId: 'Q', reason: 'other', note: '' }), /note/);
  assert.deepEqual(QO.settings(), QO.DEFAULTS);
  assert.match(QO.settingsError({ minDays: 14, factor: 2, lostDays: 10 }), /between 30 and 180/);
  assert.match(QO.settingsError({ minDays: 40, factor: 2, lostDays: 35 }), /more than/);
  assert.equal(QO.settingsError({ minDays: 14, factor: 2, lostDays: 60 }), '');
});

test('wiring: copy, server, rules, Sales App, ERP', () => {
  assert.equal(read('js/quiet-outlets.js'), read('functions/quiet-outlets.js'), 'js/quiet-outlets.js is an identical copy');
  const idx = read('functions/index.js');
  for (const f of ['quietOutletsDaily', 'quietOutletsSettings', 'quietReasonAdded']) assert.match(idx, new RegExp(`exports\\.${f} = `));
  assert.match(idx, /QO\.weekday\(today\) === 1/, 'pushes on Mondays');
  const rules = read('firestore.rules');
  assert.match(rules, /match \/stsb_quiet_outlets\/\{outletId\} \{[\s\S]*?resource\.data\.repId == request\.auth\.uid[\s\S]*?allow write: if false;/);
  assert.match(rules, /match \/stsb_quiet_reasons\/\{reasonId\} \{[\s\S]*?allow update, delete: if false;/);
  const reasons = Object.keys(QO.REASONS).map((k) => `'${k}'`).join(', ');
  assert.ok(rules.includes(`request.resource.data.reason in [${reasons}]`), 'the rules list the same reasons');
  assert.match(read('build.js'), /'js\/quiet-outlets\.js', 'js\/quiet-ui\.js'/);
  assert.match(read('build.js'), /'functions\/quiet-outlets\.js': 'vendor\/quiet-outlets\.js'/);
  assert.match(read('index.html'), /<script src="js\/quiet-ui\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(read('js/outlets.js'), /quietBadge\(o\.id\)/);
  const ord = read('js/orders.js');
  assert.match(ord, /quietLineHtml\(a\.outletId\)/);
  assert.match(ord, /quiet\(a\.outlet\)-quiet\(b\.outlet\)/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/quiet-outlets\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /quietOutlets: \(\) => window\.quietOutletsPage\(\)/);
  assert.match(portal, /\$\{qoCard\}\n\s*\$\{crCard\}/);
  assert.match(read('js/roles.js'), /head_of_sales: \{ mode: 'saleshead', pages: \[[^\]]*'quietOutlets'/);
});
