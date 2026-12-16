// Staff chat wiring: Sales App, ERP portal, build, rules, push.
// The chat itself runs for real in emulator-tests/staff-chat.test.js; the
// encryption in tests/staff-chat-crypto.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('Sales App: tile for all staff, page, scripts in order, notification tap', () => {
  const html = read('index.html');
  assert.match(html, /\{ page:'staffChat',[^}]*roles:\[\.\.\.R_ALL,'storeman'\]/);
  assert.match(html, /id="pageStaffChat"[\s\S]*?id="staffChatRoot"/);
  const order = ['staff-chat-crypto', 'staff-chat-core', 'staff-chat', 'staff-chat-app'].map((f) => html.indexOf(`<script src="js/${f}.js"></script>`));
  assert.ok(order.every((i) => i > 0) && order.every((i, k) => !k || i > order[k - 1]), 'crypto → core → screens → app');
  const build = read('build.js');
  for (const f of ['staff-chat-crypto', 'staff-chat-core', 'staff-chat', 'staff-chat-app']) assert.match(build, new RegExp(`'js/${f}\\.js',`), f);
  assert.match(build, /\|staff-chat-crypto\|staff-chat-core\|staff-chat\|staff-chat-app\|/);
  const ui = read('js/ui.js');
  assert.match(ui, /if\(pg==='staffChat'\)loadStaffChat\(\);/);
  assert.match(ui, /pg!=='staffChat'\)\{/, 'no zone needed');
  assert.match(read('js/boot.js'), /watchStaffChat\(\)/);
  assert.match(read('js/fcm.js'), /t\.action === 'staffChat'\) later\(\(\) => openStaffChat\(t\.id\)\)/);
  const N = require('../js/notif-target.js');
  const t = N.resolveNotifTarget({ screen: 'staffChat', type: 'staff_chat', chatId: 'a_b' }, { role: 'sales_rep', admin: false, hasPage: () => true });
  assert.deepEqual([t.page, t.action, t.id], ['staffChat', 'staffChat', 'a_b'], 'reps too');
});

test('ERP portal: Staff Chat in every mode, shared scripts from /vendor', () => {
  const portal = read('public/portal/index.html');
  for (const f of ['staff-chat-crypto', 'staff-chat-core', 'staff-chat']) {
    assert.match(portal, new RegExp(`<script defer src="/vendor/${f}\\.js(?:\\?v=\\w+)?"></script>`));
    assert.match(read('build.js'), new RegExp(`'js/${f}\\.js': 'vendor/${f}\\.js'`));
  }
  assert.match(portal, /function buildSidebar\(\) \{\n  _buildSidebarBase\(\);/);
  assert.match(portal, /data-page="staffChat"/);
  for (const m of ['store', 'dic', 'cashier']) assert.match(portal, new RegExp(`${m}: \\[[^\\]]*'staffChat'\\]`), m);
  assert.match(portal, /staffChat: \(\) => window\.staffChat\(\)/);
});

test('no plain text leaves the phone: messages, previews and notifications', () => {
  const core = read('js/staff-chat-core.js');
  assert.match(core, /b\.set\(msgRef, \{ by: me\.uid, byName, at: fs\.serverTimestamp\(\), kv: chat\.kv, iv: e\.iv, ct: e\.ct \}\)/);
  assert.doesNotMatch(core, /lastText/);
  const fn = read('functions/index.js');
  const push = fn.slice(fn.indexOf('exports.staffChatMessage'), fn.indexOf('exports.shopChatReply'));
  assert.match(push, /🔒 New message/);
  assert.doesNotMatch(push, /m\.ct|m\.text|decrypt/);
  const rules = read('firestore.rules');
  const blk = rules.slice(rules.indexOf('match /staffChats/{chatId}'), rules.indexOf('// ── ', rules.indexOf('match /staffChats/{chatId}')) >>> 0 || undefined);
  assert.match(blk, /hasOnly\(\['by', 'byName', 'at', 'kv', 'iv', 'ct'\]\)/);
  assert.match(rules, /match \/chatKeyBackups\/\{uid\} \{\n      allow read: if chatStaff\(\) && request\.auth\.uid == uid;/);
});

test('staff list: everyone active (ERP profile first), invites, rebuild on request', () => {
  const fn = read('functions/index.js');
  for (const f of ['staffDirectoryUser', 'staffDirectoryErpUser', 'staffDirectoryRefresh', 'staffChatInvite']) assert.match(fn, new RegExp(`exports\\.${f} =`), f);
  assert.match(fn, /u\.docs\.forEach\(\(d\) => \{ if \(stsb\.has\(d\.id\)\) return;/, 'the ERP profile wins, as in chatStaff()');
  assert.match(fn, /people: \{ \[uid\]: e \|\| FieldValue\.delete\(\) \}/, 'deactivated staff drop off');
  const ui = read('js/staff-chat.js');
  assert.match(ui, /fs\.doc\(db, 'staffDirectory', 'all'\)/);
  assert.match(ui, /data-invite/);
  assert.match(ui, /Core\(\)\.requestDirectory\(ctx\)/);
});
