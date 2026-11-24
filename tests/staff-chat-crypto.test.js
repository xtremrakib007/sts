// Staff chat encryption (js/staff-chat-crypto.js) with Node's WebCrypto.
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../js/staff-chat-crypto.js');

test('a PIN backup restores the same key; a wrong PIN does not', async () => {
  const id = await C.newIdentity();
  assert.match(id.fp, /^(\d{4} ){11}\d{4}$/, 'safety code');
  assert.equal(id.fp, await C.fingerprint(id.pub));
  const bk = await C.backupPrivate(id.privateKey, '482913', id.pub);
  assert.equal(bk.iter, 600000);
  assert.ok(!JSON.stringify(bk).includes('482913'));
  const back = await C.restorePrivate(bk, '482913');
  assert.equal(back.extractable, false, 'kept on the phone, not exportable');
  await assert.rejects(C.restorePrivate(bk, '482914'), /WRONG_PIN/);
  await assert.rejects(C.restorePrivate({ ...bk, pub: (await C.newIdentity()).pub }, '482913'), /WRONG_PIN/, 'bound to its public key');
  await assert.rejects(C.backupPrivate(id.privateKey, '1234', id.pub), /6 to 12 digits/);
  // The restored key opens what was locked for the original.
  const raw = C.newChatKey();
  const w = await C.wrapFor(raw, id.pub, C.wrapInfo('c1', 1, 'u1'));
  assert.deepEqual(await C.unwrapRaw(w, back, C.wrapInfo('c1', 1, 'u1')), raw);
});

test('a chat key is wrapped per member; only that member, for that chat, opens it', async () => {
  const a = await C.newIdentity(), b = await C.newIdentity();
  const raw = C.newChatKey();
  const wa = await C.wrapFor(raw, a.pub, C.wrapInfo('chat', 2, 'a'), a.fp);
  assert.equal(wa.fp, a.fp);
  assert.deepEqual(await C.unwrapRaw(wa, a.privateKey, C.wrapInfo('chat', 2, 'a')), raw);
  await assert.rejects(C.unwrapRaw(wa, b.privateKey, C.wrapInfo('chat', 2, 'a')), 'not someone else');
  await assert.rejects(C.unwrapRaw(wa, a.privateKey, C.wrapInfo('other', 2, 'a')), 'not moved to another chat');
  await assert.rejects(C.unwrapRaw(wa, a.privateKey, C.wrapInfo('chat', 1, 'a')), 'not another version');
});

test('messages: encrypted, bound to the chat and the sender, tamper-proof', async () => {
  const key = await C.importChatKey(C.newChatKey());
  const m = await C.encryptMsg(key, { t: 'Stok Milo habis 🙏' }, 'c1', 'u1');
  assert.ok(!m.ct.includes('Milo'));
  assert.deepEqual(await C.decryptMsg(key, { ...m, by: 'u1' }, 'c1'), { t: 'Stok Milo habis 🙏' });
  await assert.rejects(C.decryptMsg(key, { ...m, by: 'u2' }, 'c1'), 'another sender');
  await assert.rejects(C.decryptMsg(key, { ...m, by: 'u1' }, 'c2'), 'another chat');
  const bad = C.unb64(m.ct); bad[0] ^= 1;
  await assert.rejects(C.decryptMsg(key, { ...m, ct: C.b64(bad), by: 'u1' }, 'c1'), 'changed');
  const other = await C.importChatKey(C.newChatKey());
  await assert.rejects(C.decryptMsg(other, { ...m, by: 'u1' }, 'c1'), 'old key after a member left');
  const m2 = await C.encryptMsg(key, { t: 'x' }, 'c1', 'u1');
  assert.notEqual(m2.iv, m.iv, 'fresh IV each time');
});
