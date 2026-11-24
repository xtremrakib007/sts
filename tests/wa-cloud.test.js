const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../functions/wa-cloud.js');
const now = Date.parse('2026-11-24T10:00:00Z');

test('free text inside the 24-hour window, a template outside it', () => {
  const m = { to: '+60 12-345 6789', text: 'Order ORD-1 is on the way.\nThank you', event: 'dispatched' };
  const inWin = W.cloudPayload(m, { contact: { lastInboundAt: '2026-11-24T02:00:00Z' }, now, cfg: {} });
  assert.deepEqual(inWin.body.text.body, m.text);
  assert.equal(inWin.body.to, '60123456789');
  const noTpl = W.cloudPayload(m, { contact: { lastInboundAt: '2026-11-20T02:00:00Z' }, now, cfg: {} });
  assert.match(noTpl.error, /template is needed/);
  const tpl = W.cloudPayload(m, { now, cfg: { cloudTemplate: { name: 'order_update', lang: 'en' } } });
  assert.equal(tpl.body.template.name, 'order_update');
  assert.equal(tpl.body.template.components[0].parameters[0].text, 'Order ORD-1 is on the way. · Thank you', 'no new lines in template text');
  const own = W.cloudPayload({ ...m, event: 'promo' }, { now, cfg: { cloudTemplate: { name: 'a' }, cloudTemplates: { promo: { name: 'promo_ms', lang: 'ms' } } } });
  assert.deepEqual([own.body.template.name, own.body.template.language.code], ['promo_ms', 'ms']);
});

test('retries: rate limits and outages yes, bad numbers no; growing waits', () => {
  assert.equal(W.retryable(429, 0), true);
  assert.equal(W.retryable(400, 130429), true);
  assert.equal(W.retryable(503, 0), true);
  assert.equal(W.retryable(400, 131026), false, 'undeliverable');
  assert.equal(W.retryable(400, 132000), false, 'template mismatch');
  assert.equal(W.nextAttemptAt(1, now), new Date(now + 2 * 60000).toISOString());
  assert.equal(W.nextAttemptAt(4, now), new Date(now + 16 * 60000).toISOString());
});

test('webhook: statuses and incoming messages', () => {
  const body = { entry: [{ changes: [{ value: {
    contacts: [{ wa_id: '60123', profile: { name: 'Ah Seng' } }],
    messages: [{ id: 'm1', from: '60123', type: 'text', text: { body: 'Ada stok Milo?' }, timestamp: '1795000000' },
      { id: 'm2', from: '60123', type: 'image', image: { id: 'media9', caption: 'Rosak' }, timestamp: '1795000001' }],
    statuses: [{ id: 'wamid.1', status: 'delivered', timestamp: '1795000002' }, { id: 'wamid.2', status: 'failed', errors: [{ code: 131026, title: 'Undeliverable' }] }],
  } }] }] };
  assert.deepEqual(W.cloudInbound(body).map((m) => [m.from, m.name, m.text, m.mediaId]), [['60123', 'Ah Seng', 'Ada stok Milo?', ''], ['60123', 'Ah Seng', 'Rosak', 'media9']]);
  assert.deepEqual(W.cloudStatuses(body).map((s) => [s.id, s.status, s.error]), [['wamid.1', 'delivered', ''], ['wamid.2', 'failed', '131026: Undeliverable']]);
});

test('consent: STOP / BERHENTI / START; promotions need agreement', () => {
  assert.equal(W.consentCommand(' stop '), 'promo_off');
  assert.equal(W.consentCommand('Berhenti'), 'promo_off');
  assert.equal(W.consentCommand('STOP ALL'), 'all_off');
  assert.equal(W.consentCommand('mula'), 'on');
  assert.equal(W.consentCommand('stop the order please'), '');
  assert.equal(W.allowed('promo', {}, {}), false, 'no consent yet');
  assert.equal(W.allowed('promo', { optIn: true }, {}), true);
  assert.equal(W.allowed('promo', {}, { waPromoConsent: true }), true);
  assert.equal(W.allowed('promo', { optIn: true, promoOptOut: true }, {}), false);
  assert.equal(W.allowed('dispatched', { promoOptOut: true }, {}), true, 'order updates still go');
  assert.equal(W.allowed('dispatched', { allOptOut: true }, {}), false);
});

test('campaign audience: zone, category, rep, ordered recently; inactive outlets left out', () => {
  const o = [
    { id: 'a', v: { zoneId: 'z1', category: 'Retail', assignedRepId: 'r1' } },
    { id: 'b', v: { zoneId: 'z1', category: 'Wholesale', assignedRepId: 'r2' } },
    { id: 'c', v: { zoneId: 'z2', category: 'Retail', status: 'inactive' } },
  ];
  assert.deepEqual(W.campaignAudience(o, { zone: 'z1' }, {}, now).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(W.campaignAudience(o, { category: 'Retail' }, {}, now).map((x) => x.id), ['a']);
  assert.deepEqual(W.campaignAudience(o, { rep: 'r2' }, {}, now).map((x) => x.id), ['b']);
  assert.deepEqual(W.campaignAudience(o, { orderedWithinDays: 30 }, { a: '2026-11-01T00:00:00Z', b: '2026-09-01T00:00:00Z' }, now).map((x) => x.id), ['a']);
});
