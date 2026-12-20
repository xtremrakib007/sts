const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ACT = require('../functions/acting.js');
const AM = require('../functions/approval-matrix.js');
const AA = require('../functions/approval-alerts.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const D = 864e5;

const base = { uid: 'hoa', name: 'Siti', role: 'head_of_accounts', actingUid: 'fin', actingName: 'Ali', from: '2026-12-21', to: '2026-12-23', reason: 'leave' };

test('build: the record, its id and the Malaysia-time window', () => {
  const r = ACT.build(base, { uid: 'hoa', name: 'Siti' }, '2026-12-20', 'now');
  assert.equal(r.id, 'fin_head_of_accounts');
  assert.equal(r.record.startMs, Date.parse('2026-12-20T16:00:00Z'), '00:00 on the 21st in Malaysia');
  assert.equal(r.record.endMs, Date.parse('2026-12-23T16:00:00Z'), '00:00 after the 23rd');
  assert.equal(r.record.zoneId, '');
  assert.equal(r.record.setBy, 'hoa');
  assert.equal(ACT.dayOf(r.record.startMs), '2026-12-21');
});

test('build: the mistakes it refuses', () => {
  const e = (x) => ACT.build({ ...base, ...x }, { uid: 'hoa' }, '2026-12-20').error;
  assert.match(e({ actingUid: 'hoa' }), /someone else/);
  assert.match(e({ role: 'sales_rep' }), /does not approve/);
  assert.match(e({ to: '2026-12-19', from: '2026-12-18' }), /over/);
  assert.match(e({ to: '2026-12-20' }), /before the first/);
  assert.match(e({ to: '2027-03-30' }), /62 days/);
  assert.match(e({ role: 'sub_admin' }), /zone/);
  assert.equal(e({ role: 'sub_admin', zoneId: 'z1' }), undefined);
});

test('who stands in now, and which leave still needs one', () => {
  const now = Date.parse('2026-12-22T04:00:00Z');
  const recs = [
    { uid: 'hoa', name: 'Siti', role: 'head_of_accounts', actingUid: 'fin', startMs: now - D, endMs: now + D },
    { uid: 'rm1', name: 'Rina', role: 'sub_admin', zoneId: 'z1', actingUid: 'rm2', startMs: now - D, endMs: now + D },
    { uid: 'dir', name: 'Danial', role: 'director', actingUid: 'fin', startMs: now + D, endMs: now + 3 * D },
  ];
  assert.deepEqual(ACT.activeFor(recs, 'fin', now), [{ role: 'head_of_accounts', zoneId: '', forUid: 'hoa', forName: 'Siti' }], 'the Director\'s starts tomorrow');
  assert.deepEqual(ACT.standIns(recs, 'sub_admin', 'z1', now), ['rm2']);
  assert.deepEqual(ACT.standIns(recs, 'sub_admin', 'z2', now), []);
  assert.equal(ACT.upcoming(recs, now).length, 3);
  assert.equal(ACT.uncovered(recs, 'hoa', '2026-12-22', '2026-12-22'), false);
  assert.equal(ACT.uncovered(recs, 'hoa', '2026-12-22', '2026-12-30'), true, 'covers only part of it');
  assert.equal(ACT.uncovered(recs, 'rm9', '2026-12-22', '2026-12-22'), true);
});

test('the chain: a stand-in decides at the step with that step\'s limit; the history names both', () => {
  const cfg = { supplier_bill: { limits: { finance: 100, head_of_accounts: 1000, director: -1 } } };
  const ali = { uid: 'fin', name: 'Ali', role: 'finance', status: 'active', acting: [{ role: 'head_of_accounts', zoneId: '', forName: 'Siti' }] };
  const item = { amount: 500, requestedBy: 'aa', atRole: 'head_of_accounts' };
  assert.equal(AM.mayApprove(cfg, 'supplier_bill', item, ali), true);
  assert.equal(AM.finalises(cfg, 'supplier_bill', item, ali), true, 'the Head of Accounts\' limit, not Finance\'s');
  const a = AM.decide(cfg, 'supplier_bill', { status: 'pending', requestedBy: 'aa', atRole: 'head_of_accounts', steps: [] }, 500, ali, true, '', 'now');
  assert.equal(a.decidedByName, 'Ali for Siti');
  const up = AM.decide(cfg, 'supplier_bill', { status: 'pending', requestedBy: 'aa', atRole: 'head_of_accounts', steps: [] }, 5000, ali, true, '', 'now');
  assert.equal(up.atRole, 'director');
  assert.equal(up.steps[0].name, 'Ali for Siti');
  assert.equal(AM.mayApprove(cfg, 'supplier_bill', { ...item, requestedBy: 'fin' }, ali), false, 'never their own');
  assert.equal(AM.mayApprove(cfg, 'supplier_bill', { ...item, atRole: 'director' }, ali), false, 'only the step they cover');
  const rm2 = { uid: 'rm2', name: 'Ravi', role: 'sub_admin', zoneId: 'z2', status: 'active', acting: [{ role: 'sub_admin', zoneId: 'z1', forName: 'Rina' }] };
  assert.equal(AM.mayApprove({}, 'leave', { amount: 1, requestedBy: 'rep', atRole: 'sub_admin', zoneId: 'z1' }, rm2), true, 'the absent RM\'s zone');
  assert.equal(AM.actingName(rm2, { atRole: 'sub_admin', zoneId: 'z2' }), 'Ravi', 'their own step: their own name');
});

test('alerts go to the stand-in too, so nothing moves up while someone covers', () => {
  const now = Date.now();
  const acting = [{ uid: 'hoa', role: 'head_of_accounts', actingUid: 'fin', startMs: now - 1000, endMs: now + D }];
  const d = { total: 900, approval: { status: 'pending', requestedBy: 'aa', atRole: 'head_of_accounts', steps: [] } };
  assert.deepEqual(AA.recipients({}, 'supplier_bill', d, [], [], now), [], 'nobody: it would move up');
  assert.deepEqual(AA.recipients({}, 'supplier_bill', d, [], acting, now), ['fin']);
  assert.deepEqual(AA.recipients({}, 'supplier_bill', { ...d, approval: { ...d.approval, requestedBy: 'fin' } }, [], acting, now), [], 'not about their own');
});

test('wiring: rules, server, ERP and Sales App', () => {
  const rules = read('firestore.rules');
  for (const f of ['_actPath', '_acting', '_actingIn', '_actOk']) assert.match(rules, new RegExp(`function ${f}\\(`), f);
  assert.match(rules, /match \/stsb_acting\/\{id\}/);
  assert.match(rules, /stsb_acting\/\$\(request\.auth\.uid \+ '_' \+ at\)/);
  assert.match(rules, new RegExp(`d\\.role in \\[${ACT.ROLES.map((r) => `'${r}'`).join(', ')}\\]`), 'the same roles as the module');
  assert.match(rules, /d\.endMs - d\.startMs <= 62 \* 86400000/);
  const idx = read('functions/index.js');
  assert.match(idx, /AA\.recipients\(cfg, kind, d, staff, acting, Date\.now\(\)\)/);
  assert.match(idx, /ACT\.standIns\(acting, at, zone, Date\.now\(\)\)/);
  assert.match(idx, /_actingNudge\(by, d\)/);
  assert.match(read('build.js'), /'functions\/acting\.js': 'vendor\/acting\.js'/);
  assert.match(read('build.js'), /'js\/acting\.js', 'js\/approval-matrix\.js'/);
  assert.match(read('index.html'), /<script src="js\/acting\.js(?:\?v=\w+)?"><\/script>/);
  const erp = read('public/portal/index.html');
  assert.match(erp, /<script defer src="\/vendor\/acting\.js(?:\?v=\w+)?"><\/script>/);
  assert.match(erp, /acting: window\.Acting \? window\.Acting\.activeFor\(window\.__actingRecs, uid\(\), Date\.now\(\)\) : \[\]/);
  assert.match(erp, /window\.openActing = async function/);
  assert.match(read('js/discount-chain.js'), /acting:window\.Acting\?Acting\.activeFor/);
  assert.match(read('js/my-hr.js'), /async function openMyActing\(\)/);
  assert.equal(read('js/acting.js'), read('functions/acting.js'));
  assert.equal(read('js/approval-matrix.js'), read('functions/approval-matrix.js'));
  assert.match(read('package.json'), /npm run test:acting/);
});
