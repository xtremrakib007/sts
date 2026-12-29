// Staff invites (js/staff-invite.js): + Add User with no password, 📨 Invite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SI = require('../js/staff-invite.js');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('an RsSmart company: the RsSmart app from the Play Store, sign in with the email, no company ID', () => {
  assert.equal(SI.rsCompany('satulink-app.web.app'), 'satulink');
  assert.equal(SI.rsCompany('satulink-app.firebaseapp.com'), 'satulink');
  assert.equal(SI.rsCompany('stfm-sales.web.app'), '');
  assert.equal(SI.rsCompany('evil.com'), '');
  const m = SI.message({ name: 'Raju Kumar', email: 'raju@x.my', role: 'sales_rep', roleLabel: 'Sales Rep', company: 'SATULINK', url: 'https://satulink-app.web.app/', host: 'satulink-app.web.app', emailed: true });
  assert.match(m, /^Hi Raju! SATULINK has added you to our sales system as Sales Rep\./);
  assert.match(m, /1\. Check your email \(raju@x\.my\) for the link to set your password/);
  assert.match(m, /2\. Install RsSmart Sales: https:\/\/play\.google\.com\/store\/apps\/details\?id=org\.rssmart\.sales/);
  assert.match(m, /No Play Store\? Open https:\/\/satulink-app\.web\.app\/ in your phone's browser/);
  assert.match(m, /3\. Sign in with raju@x\.my and your password\. No company ID is needed\./);
  // office roles get RsSmart ERP
  for (const r of ['admin', 'finance', 'storeman', 'director']) assert.equal(SI.appFor(r), 'erp', r);
  for (const r of ['sales_rep', 'delivery_man', 'driver', 'sub_admin']) assert.equal(SI.appFor(r), 'sales', r);
  assert.match(SI.message({ email: 'a@x.my', role: 'finance', url: 'https://satulink-app.web.app/', host: 'satulink-app.web.app' }), /Install RsSmart ERP: .*org\.rssmart\.erp/);
});

test('any other company (STSB, own branding): its own address; with a password typed, no email step', () => {
  const m = SI.message({ name: '', email: 'a@x.my', company: '', url: 'https://stfm-sales.web.app/', host: 'stfm-sales.web.app', emailed: false });
  assert.match(m, /^Hi! our company has added you/);
  assert.doesNotMatch(m, /Check your email|play\.google|company ID/);
  assert.match(m, /1\. Open https:\/\/stfm-sales\.web\.app\/ on your phone and tap "Add to Home screen"/);
  assert.match(m, /2\. Sign in with a@x\.my/);
});

test('WhatsApp: to the person\'s number in full, or to anyone', () => {
  assert.equal(SI.whatsapp('hi there', '0123456789', '60'), 'https://wa.me/60123456789?text=hi%20there');
  assert.equal(SI.whatsapp('hi', '60123456789'), 'https://wa.me/60123456789?text=hi');
  assert.equal(SI.whatsapp('hi', ''), 'https://wa.me/?text=hi');
});

test('the Users page: password optional, invite email, the message, 📨 Invite for someone not seen yet', () => {
  const users = read('js/users.js'); const html = read('index.html');
  assert.match(html, /Password \(optional\)<\/label><input type="password" id="uPwd"[^>]*placeholder="Leave blank to invite by email"/);
  assert.match(html, /id="mInvite"[\s\S]*id="invText"[\s\S]*staffInviteWhatsApp\(\)[\s\S]*staffInviteShare\(\)[\s\S]*staffInviteCopy\(\)/);
  assert.match(users, /const invite=!pwd;/);
  assert.match(users, /createUserSafe\(email,invite\?UserImport\.randomPassword\(\):pwd\)/);
  assert.match(users, /if\(invite\)\{try\{await window\.__SF\.sendPasswordResetEmail\(window\.__SF\.auth,email\)/);
  assert.match(users, /openStaffInvite\(\{name,email,role,phone,emailed:invite\?emailed:false\}\)/);
  assert.match(users, /!seen&&!isMe&&u\.email\?`<button[^`]*resendStaffInvite/);
  // bundled into the app, before users.js is used
  assert.match(read('build.js'), /'js\/staff-invite\.js'/);
  assert.ok(html.indexOf('js/staff-invite.js') > 0 && html.indexOf('js/staff-invite.js') < html.indexOf('js/users.js'));
});
