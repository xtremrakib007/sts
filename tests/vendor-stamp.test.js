// The ERP portal's /vendor/ addresses get a version (scripts/vendor-stamp.js),
// so browsers holding year-old cached copies fetch the new files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const VS = require('../scripts/vendor-stamp.js');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const page = `<script defer src="/vendor/accounting.js"></script>
<script defer src="/vendor/plan.js?v=0ld"></script>
<script defer src="/vendor/not-ours.js"></script>
<script src="https://cdn.example.com/vendor/x.js"></script>
<script>var f=['/vendor/i18n.js'];if(l!=='en')f.push('/vendor/i18n/'+l+'.js','/vendor/i18n/erp-'+l+'.js');</script>`;
const versions = { 'vendor/accounting.js': 'aaaa111111', 'vendor/plan.js': 'bbbb222222' };

test('each vendor script gets its own version; an old one is replaced; others untouched', () => {
  const out = VS.stamp(page, versions, 'cccc333333');
  assert.match(out, /src="\/vendor\/accounting\.js\?v=aaaa111111"/);
  assert.match(out, /src="\/vendor\/plan\.js\?v=bbbb222222"/);
  assert.ok(!out.includes('0ld'));
  assert.match(out, /src="\/vendor\/not-ours\.js"/, 'not a vendor file of the build: left alone');
  assert.match(out, /src="https:\/\/cdn\.example\.com\/vendor\/x\.js"/, 'other sites: left alone');
  assert.match(out, /'\/vendor\/i18n\.js\?v=cccc333333'/);
  assert.match(out, /'\/vendor\/i18n\/'\+l\+'\.js\?v=cccc333333','\/vendor\/i18n\/erp-'\+l\+'\.js\?v=cccc333333'/);
  assert.equal(VS.stamp(out, versions, 'cccc333333'), out, 'running it again changes nothing');
  const next = VS.stamp(out, { ...versions, 'vendor/accounting.js': 'dddd444444' }, 'eeee555555');
  assert.match(next, /accounting\.js\?v=dddd444444"/, 'a changed file gets a new address');
  assert.match(next, /i18n\.js\?v=eeee555555'/);
});

test('the hash follows the contents', () => {
  assert.equal(VS.hash(Buffer.from('a')), VS.hash(Buffer.from('a')));
  assert.notEqual(VS.hash(Buffer.from('a')), VS.hash(Buffer.from('b')));
  assert.match(VS.hash(Buffer.from('a')), /^[0-9a-f]{10}$/);
});

test('every vendor script in the portal is one the build versions', () => {
  const build = read('build.js');
  assert.match(build, /require\('\.\/scripts\/vendor-stamp\.js'\)/);
  const tags = [...read('public/portal/index.html').matchAll(/src="\/(vendor\/[^"?]+\.js)/g)].map((m) => m[1]);
  assert.ok(tags.length > 30);
  for (const t of tags) assert.ok(build.includes(`'${t}'`), `${t} is in VENDOR_FILES`);
});
