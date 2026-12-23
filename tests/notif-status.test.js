// Send Notification: each message in the history shows what happened to it,
// and a slow server no longer looks like a missing deployment.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const src = html.match(/function notifStatusTag\(t, a\) \{[\s\S]*?\} async function loadNotifHistory/)[0]
  .replace(/ async function loadNotifHistory$/, '');
// eslint-disable-next-line no-new-func
const notifStatusTag = new Function(`${src}; return notifStatusTag;`)();
const esc = (x) => String(x || '').replace(/</g, '&lt;');
const at = (msAgo) => ({ toDate: () => new Date(Date.now() - msAgo) });

test('history shows delivered, no devices, failed, sending and never picked up', () => {
  assert.match(notifStatusTag({ status: 'sent', tokenCount: 4, sentAt: at(0) }, esc), /Delivered to 4 device/);
  assert.match(notifStatusTag({ status: 'sent', tokenCount: 0, sentAt: at(0) }, esc), /No devices/);
  assert.match(notifStatusTag({ status: 'error', error: '<b>x', sentAt: at(0) }, esc), /Failed: &lt;b>x/);
  assert.match(notifStatusTag({ status: 'pending', sentAt: at(10000) }, esc), /Sending/);
  assert.match(notifStatusTag({ status: 'pending', sentAt: at(600000) }, esc), /never picked it up/);
});

test('a slow server is not reported as an undeployed function', () => {
  assert.doesNotMatch(html, /Cloud Function did not respond/);
  assert.match(html, /The server is still sending it; check its status in the history below\./);
});
