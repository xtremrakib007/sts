const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const core = read('js/core.js');
const fn = core.slice(core.indexOf('function dayStr('), core.indexOf('function todayStr()'));
const { LOC } = require('../js/countries.js');
const dayStr = new Function('LOC', fn + '; return dayStr;')(LOC);

test('dates are Malaysian, not UTC', () => {
  // 07:30 in Kuala Lumpur on 8 Nov is still 7 Nov in UTC
  assert.equal(dayStr(new Date('2026-11-07T23:30:00Z')), '2026-11-08');
  assert.equal(dayStr(new Date('2026-11-07T15:59:00Z')), '2026-11-07');
  assert.equal(dayStr(new Date('2026-11-07T16:00:00Z')), '2026-11-08', 'midnight in KL');
  assert.equal(dayStr('2026-12-31T16:30:00Z'), '2027-01-01');
  assert.equal(dayStr('not a date'), '');
  assert.match(dayStr(), /^\d{4}-\d{2}-\d{2}$/);
  assert.match(core, /function todayStr\(\) \{ return dayStr\(\); \}/);
});

test('no date key in the apps is taken from the UTC clock', () => {
  const files = ['index.html', 'public/portal/index.html',
    ...fs.readdirSync(path.join(__dirname, '..', 'js')).filter((f) => f.endsWith('.js') && f !== 'app.min.js').map((f) => 'js/' + f)];
  for (const f of files) {
    const bad = read(f).split('\n').filter((l) => /toISOString\(\)\.(split\('T'\)\[0\]|slice\(0, ?10\))/.test(l) && !/(\+ ?8 \* 3600e3|off \* 60000)/.test(l));
    assert.deepEqual(bad, [], f);
  }
});
