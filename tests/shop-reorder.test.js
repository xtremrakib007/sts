// Reorder reminders from the online shop: the ERP sends them by WhatsApp.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const SRO = require('../functions/shop-reorder.js');

test('the message and the link', () => {
  const link = SRO.reorderLink('https://shop.example.my/', '/quick-order?lines=A%092%09c');
  assert.equal(link, 'https://shop.example.my/quick-order?lines=A%092%09c');
  assert.equal(SRO.reorderLink('http://x.my', '/quick-order?lines=a'), '', 'https only');
  assert.equal(SRO.reorderLink('https://x.my', '/account'), '', 'only a Quick order link');
  assert.equal(SRO.reorderLink('', '/quick-order?lines=a'), '');
  const text = SRO.reorderMessage({ name: 'Kedai Ali', days: 6.6, link, company: 'ST Freshmart' });
  assert.equal(text, `Hi Kedai Ali, time to restock? You usually order every 7 days. Your last order is ready to check and order again: ${link}\n\nST Freshmart`);
  assert.match(SRO.reorderMessage({ link }), /^Hi, time to restock\? Your last order/);
});

test('wiring: part of the 2-minute shop run; one WhatsApp per nudge', () => {
  const src = fs.readFileSync(path.join(__dirname, '../functions/index.js'), 'utf8');
  assert.match(src, /\['reorder', \(s\) => _sendShopReorderNudges\(s, cfg\)\]/);
  assert.match(src, /waOutbox\/shop_reorder_\$\{d\.id\}`\)\.create\(/);
  assert.match(src, /await d\.ref\.update\(\{ status: 'queued', at: nowIso \}\);/);
});
