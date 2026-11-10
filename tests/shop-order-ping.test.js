// Website orders reach the ERP in seconds: the shop pings /api/shop-order-ping
// after checkout, which triggers one import (rate-capped).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('the ping URL is routed to the function', () => {
  assert.match(read('firebase.json'), /"source": "\/api\/shop-order-ping",\s*"function": "shopOrderPing"/);
});

test('a ping only requests an import, capped per minute', () => {
  const src = read('functions/index.js');
  const ping = src.slice(src.indexOf('exports.shopOrderPing ='), src.indexOf('exports.shopOrderPingRun'));
  assert.match(ping, /req\.method !== 'POST'/);
  assert.match(ping, /count >= PING_PER_MIN/);
  assert.doesNotMatch(ping, /req\.body/, 'the ping takes no input');
  assert.doesNotMatch(ping, /_importShopOrders/, 'the import runs in the trigger, not the request');
  const run = src.slice(src.indexOf('exports.shopOrderPingRun'), src.indexOf('// STOCK LEVELS'));
  assert.match(run, /after\.requestedAt === before\.requestedAt/);
  assert.match(run, /cfg\.ordersEnabled === false/);
  assert.match(run, /_importShopOrders\(cfg\)/);
});
