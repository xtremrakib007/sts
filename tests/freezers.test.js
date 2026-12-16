// Freezers at outlets (js/freezers.js): registering, the check at a visit,
// problems, what needs action, the ERP summary, and how the app, server,
// rules and ERP use it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../js/freezers.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('the server uses the same rules file', () => {
  assert.equal(read('functions/freezers.js'), read('js/freezers.js'));
});

test('registering a freezer', () => {
  assert.equal(F.validateFreezer({ serialNo: ' ' }).error, 'Enter the serial number');
  assert.equal(F.validateFreezer({ serialNo: 'a1', status: 'at_outlet' }).error, 'Choose the outlet the freezer is at');
  assert.equal(F.validateFreezer({ serialNo: 'a1', capacityL: -1 }).error, 'Check the size (litres)');
  const r = F.validateFreezer({ serialNo: ' sn-9 ', status: 'in_store', outletId: 'o1', outletName: 'X', capacityL: '300', condition: 'zzz' }).rec;
  assert.equal(r.serialNo, 'SN-9');
  assert.equal(r.outletId, '', 'only a freezer at an outlet keeps the outlet');
  assert.equal(r.condition, 'good');
  assert.equal(r.capacityL, 300);
  assert.equal(F.validateFreezer({ serialNo: 'x', status: 'nonsense' }).rec.status, 'in_store');
});

test('the check at a visit', () => {
  const base = { freezerId: 'f1', outletId: 'o1', present: true, working: true, ourStockOnly: true, clean: true, temp: '-18', photo: 'data:x' };
  assert.equal(F.validateCheck({ ...base, freezerId: '' }).error, 'Choose the freezer');
  assert.equal(F.validateCheck({ ...base, present: undefined }).error, 'Is the freezer at the outlet?');
  assert.equal(F.validateCheck({ ...base, working: undefined }).error, 'Answer: Working (cold, light on)');
  assert.equal(F.validateCheck({ ...base, photo: '' }).error, 'Take a photo of the open freezer');
  assert.equal(F.validateCheck({ ...base, temp: '99' }).error, 'Check the temperature (°C)');
  const ok = F.validateCheck(base).rec;
  assert.equal(ok.temp, -18);
  assert.deepEqual(ok.problems, []);
  assert.equal(F.validateCheck({ ...base, temp: '' }).rec.temp, null);
  // Missing: no photo needed, but say what the outlet said.
  assert.equal(F.validateCheck({ freezerId: 'f1', outletId: 'o1', present: false }).error, 'What did the outlet say about the freezer?');
  const gone = F.validateCheck({ freezerId: 'f1', outletId: 'o1', present: false, note: 'owner sold it', working: true }).rec;
  assert.equal(gone.working, null);
  assert.deepEqual(gone.problems, ['Freezer not at the outlet']);
});

test('problems and the condition they give', () => {
  assert.deepEqual(F.problems({ present: true, working: false, temp: -5, ourStockOnly: false, clean: false }),
    ['Not working', 'Too warm (-5°C)', 'Other brands inside', 'Dirty / door seal']);
  assert.deepEqual(F.problems({ present: true, working: true, temp: -12, ourStockOnly: true, clean: true }), []);
  assert.equal(F.conditionFrom({ present: true, working: false }), 'broken');
  assert.equal(F.conditionFrom({ present: true, working: true, temp: 0 }), 'needs_repair');
  assert.equal(F.conditionFrom({ present: true, working: true, ourStockOnly: false }), 'good', 'other brands is not a repair');
  assert.equal(F.conditionFrom({ present: false }), null);
});

test('check due, needs action, summary with sales', () => {
  const today = '2026-12-15';
  assert.equal(F.checkDue({ status: 'at_outlet' }, today), true);
  assert.equal(F.checkDue({ status: 'at_outlet', lastCheck: { date: '2026-12-01' } }, today), false);
  assert.equal(F.checkDue({ status: 'at_outlet', lastCheck: { date: '2026-11-10' } }, today), true);
  assert.equal(F.checkDue({ status: 'in_store' }, today), false);
  assert.equal(F.needsAction({ status: 'lost' }), true);
  assert.equal(F.needsAction({ status: 'at_outlet', condition: 'broken' }), true);
  assert.equal(F.needsAction({ status: 'repair', condition: 'broken' }), false, 'already away for repair');
  assert.equal(F.needsAction({ status: 'at_outlet', condition: 'good', lastCheck: { problems: ['Other brands inside'] } }), true);
  assert.equal(F.needsAction({ status: 'retired', condition: 'broken' }), false);
  const S = F.summary([
    { id: 'a', status: 'at_outlet', outletId: 'o1', capacityL: 200, value: 1500, condition: 'good', lastCheck: { date: '2026-12-10' } },
    { id: 'b', status: 'at_outlet', outletId: 'o1', capacityL: 0, value: 1500, condition: 'good', lastCheck: { date: '2026-12-10' } },
    { id: 'c', status: 'at_outlet', outletId: 'o2', capacityL: 300, value: 2000, condition: 'broken' },
    { id: 'd', status: 'retired', value: 999 },
  ], { o1: 1000 }, today);
  assert.equal(S.count, 4);
  assert.deepEqual(S.byStatus, { at_outlet: 3, retired: 1 });
  assert.equal(S.rows[0].sales, 500, 'two freezers share the outlet\'s sales');
  assert.equal(S.rows[0].perLitre, 2.5);
  assert.equal(S.rows[1].perLitre, null);
  assert.equal(S.rows[2].sales, 0);
  assert.equal(S.rows[3].sales, null);
  assert.equal(S.noSales, 1);
  assert.equal(S.action, 1);
  assert.equal(S.due, 1);
  assert.equal(S.value, 5000);
  const t = F.alertText({ serialNo: 'SN1', outletName: 'Kedai A', problems: ['Not working'], byName: 'Ali' });
  assert.equal(t.title, '🧊 Freezer SN1 at Kedai A');
  assert.equal(t.body, 'Not working · — Ali');
});

test('wired into the app, server, rules and ERP', () => {
  const html = read('index.html');
  assert.ok(html.indexOf('src="js/freezers.js"') > 0 && html.indexOf('src="js/freezers.js"') < html.indexOf('src="js/freezers-ui.js"'));
  const build = read('build.js');
  assert.match(build, /'js\/freezers\.js': 'vendor\/freezers\.js'/);
  assert.match(build, /\|freezers\|freezers-ui\|/);
  assert.match(read('js/outlet-visits.js'), /openFreezerCheck\(/);
  assert.match(read('js/outlets.js'), /openFreezerCheck\(/);
  assert.match(read('functions/index.js'), /exports\.freezerCheckCreated = functions\.firestore\.document\('freezerChecks\/\{id\}'\)/);
  const rules = read('firestore.rules');
  assert.match(rules, /match \/freezers\/\{id\}/);
  assert.match(rules, /match \/freezerChecks\/\{id\}/);
  const portal = read('public/portal/index.html');
  assert.match(portal, /<script defer src="\/vendor\/freezers\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(portal, /data-page="freezers"/);
  assert.match(portal, /freezers: \(\) => window\.freezers\(\)/);
});
