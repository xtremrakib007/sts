'use strict';
// Staff chat, end to end in the Firestore emulator: the real chat logic
// (js/staff-chat-core.js + js/staff-chat-crypto.js) run as several staff
// members against firestore.rules.
const { test, before, beforeEach, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const F = require('firebase/firestore');
const { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, addDoc, collection, query, orderBy, serverTimestamp, setLogLevel } = F;
const Core = require('../js/staff-chat-core.js');

setLogLevel('silent');
const root = path.join(__dirname, '..');
let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-stfm',
    firestore: { rules: fs.readFileSync(path.join(root, 'firestore.deploy.rules'), 'utf8') /* the copy Firebase gets: scripts/compact-rules.js */ },
  });
});
after(() => env.cleanup());

const USERS = {
  admin: { role: 'admin', name: 'Aminah' },
  sub: { role: 'sub_admin', name: 'Rahman RM' },
  rep: { role: 'sales_rep', name: 'Ali' },
  rep2: { role: 'sales_rep', name: 'Bala' },
  driver: { role: 'delivery_man', name: 'Chong' },
  gone: { role: 'sales_rep', name: 'Gone', status: 'inactive' },
  waSender: { role: 'wa_sender', name: 'WA' },
};
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const d = ctx.firestore();
    for (const [uid, u] of Object.entries(USERS)) await setDoc(doc(d, `users/${uid}`), { status: 'active', ...u });
    // A warehouse storeman who only has an ERP profile
    await setDoc(doc(d, 'stsb_users/store'), { role: 'storeman', name: 'Siti Store', status: 'active' });
  });
});

const as = (uid) => env.authenticatedContext(uid, { otpAt: 0 }).firestore(); // a sign-in confirmed with an authenticator code (functions/otp.js)
const phones = {};
// One "phone" per person (its own key store), unless a test makes a new one.
function phone(uid, store) {
  const mem = store || new Map();
  const u = USERS[uid] || { role: 'storeman', name: 'Siti Store' };
  return {
    fs: F, db: as(uid), me: { uid, name: u.name, role: u.role },
    keys: { get: async (k) => mem.get(k) || null, set: async (k, v) => { mem.set(k, v); }, del: async (k) => { mem.delete(k); } },
  };
}
async function ready(...uids) {
  const out = {};
  for (const u of uids) { out[u] = phones[u] = phone(u); await Core.setupIdentity(out[u], '135790'); }
  return out;
}
async function directory(ctx) {
  const s = await getDocs(collection(ctx.db, 'chatKeys'));
  return Object.fromEntries(s.docs.map((d) => [d.id, d.data()]));
}
const chatOf = async (ctx, id) => { const s = await getDoc(doc(ctx.db, 'staffChats', id)); return { id, ...s.data() }; };
async function texts(ctx, id) {
  const chat = await chatOf(ctx, id);
  const s = await getDocs(query(collection(ctx.db, 'staffChats', id, 'messages'), orderBy('at')));
  return Promise.all(s.docs.map((m) => Core.readText(ctx, chat, m.data())));
}

describe('staff chat keys', () => {
  test('a PIN sets the key up; a new phone needs the PIN; nobody else reads the backup', async () => {
    const p = phone('rep');
    assert.equal(await Core.identityState(p), 'new');
    await Core.setupIdentity(p, '246810');
    assert.equal(await Core.identityState(p), 'ready');
    const p2 = phone('rep');
    assert.equal(await Core.identityState(p2), 'locked', 'new phone');
    await assert.rejects(Core.restoreIdentity(p2, '246811'), /WRONG_PIN/);
    await Core.restoreIdentity(p2, '246810');
    assert.equal(await Core.identityState(p2), 'ready');
    await Core.changePin(p2, '246810', '11223344');
    await assert.rejects(Core.restoreIdentity(phone('rep'), '246810'), /WRONG_PIN/);
    await Core.restoreIdentity(phone('rep'), '11223344');

    await assertSucceeds(getDoc(doc(as('driver'), 'chatKeys/rep')), 'staff list');
    await assertFails(getDoc(doc(as('admin'), 'chatKeyBackups/rep')), 'not even an admin');
    await assertFails(getDoc(doc(as('gone'), 'chatKeys/rep')), 'not inactive staff');
    await assertFails(getDoc(doc(as('waSender'), 'chatKeys/rep')), 'not the WhatsApp sender');
    const pub = (await getDoc(doc(as('rep'), 'chatKeys/rep'))).data();
    const mine = { pub: pub.pub, fp: pub.fp, name: 'Ali', role: 'sales_rep', updatedAt: serverTimestamp() };
    await assertFails(setDoc(doc(as('rep'), 'chatKeys/rep2'), { ...mine, name: 'Bala' }), 'someone else\'s key');
    await assertFails(setDoc(doc(as('rep'), 'chatKeys/rep'), { ...mine, name: 'Aminah' }), 'posing as the admin');
    await assertFails(setDoc(doc(as('rep'), 'chatKeys/rep'), { ...mine, role: 'admin' }), 'posing as an admin');
    await assertSucceeds(setDoc(doc(as('rep'), 'chatKeys/rep'), mine));
    // ERP-only staff (storeman) can set up too
    await Core.setupIdentity(phone('store'), '999000');
  });
});

describe('files and products', () => {
  test('a file is encrypted before upload; only the chat opens it; products travel in the message', async () => {
    const p = await ready('rep', 'driver', 'rep2');
    const dir = await directory(p.rep);
    const id = await Core.openDm(p.rep, 'driver', dir);
    // Storage stand-in: what the server would hold
    const bucket = new Map();
    const st = { upload: async (path, bytes) => { bucket.set(path, Uint8Array.from(bytes)); }, download: async (path) => bucket.get(path) };
    p.rep.st = st; p.driver.st = st; p.rep2.st = st;
    const pdf = new TextEncoder().encode('%PDF-1.4 delivery order DO-1001 for Kedai Ali');
    await Core.sendFile(p.rep, await chatOf(p.rep, id), { bytes: pdf, name: 'DO-1001.pdf', type: 'application/pdf' }, 'DO for tomorrow');
    await Core.sendProduct(p.rep, await chatOf(p.rep, id), { id: 'p1', name: 'Milo 1kg', sku: 'MILO1', unit: 'PCS', price: 21.5, photo: 'https://x/y.png' });

    const [path] = [...bucket.keys()];
    assert.match(path, new RegExp(`^staffChatFiles/${id}/[a-z0-9]{16,40}$`));
    const stored = Buffer.from(bucket.get(path)).toString('latin1');
    assert.ok(!stored.includes('Kedai Ali') && !stored.includes('PDF'), 'Storage holds ciphertext only');

    const chat = await chatOf(p.driver, id);
    const s = await getDocs(query(collection(p.driver.db, 'staffChats', id, 'messages'), orderBy('at')));
    const [fileMsg, prodMsg] = s.docs.map((m) => m.data());
    assert.ok(!JSON.stringify(fileMsg).includes('DO-1001'), 'not even the file name is readable in Firestore');
    const body = await Core.readBody(p.driver, chat, fileMsg);
    assert.equal(body.t, 'DO for tomorrow');
    assert.equal(body.f.n, 'DO-1001.pdf');
    assert.deepEqual(Buffer.from(await Core.openFile(p.driver, chat, body.f)), Buffer.from(pdf));
    assert.equal((await Core.readBody(p.driver, chat, prodMsg)).p.name, 'Milo 1kg');
    assert.equal(await Core.readText(p.driver, chat, fileMsg), 'DO for tomorrow', 'old screens still read the text');

    // Someone outside the chat cannot open the message, so has no key for the file
    assert.equal(await Core.readBody(p.rep2, chat, fileMsg), null);
    // A file key cannot open another chat's file, and a changed file is refused
    await assert.rejects(Core.openFile(p.driver, chat, { ...body.f, p: 'staffChatFiles/other/abc' }), /Not a file of this chat/);
    const bad = bucket.get(path).slice(); bad[bad.length - 1] ^= 1; bucket.set(path, bad);
    await assert.rejects(Core.openFile(p.driver, chat, body.f));
    // Too big, empty
    await assert.rejects(Core.sendFile(p.rep, chat, { bytes: new Uint8Array(0), name: 'x' }), /empty/);
    await assert.rejects(Core.sendFile(p.rep, chat, { bytes: { length: Core.MAX_FILE + 1 }, name: 'x' }), /too big/);
  });
});

describe('private chats', () => {
  test('two people read each other; nobody else; nothing in plain text', async () => {
    const p = await ready('rep', 'driver', 'rep2');
    const dir = await directory(p.rep);
    const id = await Core.openDm(p.rep, 'driver', dir);
    assert.equal(id, Core.dmId('rep', 'driver'));
    assert.equal(await Core.openDm(p.driver, 'rep', dir), id, 'the same chat from either side');
    await Core.send(p.rep, await chatOf(p.rep, id), 'Ambil 5 ctn Milo di gudang');
    await Core.send(p.driver, await chatOf(p.driver, id), 'OK');
    assert.deepEqual(await texts(p.driver, id), ['Ambil 5 ctn Milo di gudang', 'OK']);
    assert.deepEqual(await texts(p.rep, id), ['Ambil 5 ctn Milo di gudang', 'OK']);
    const chat = await chatOf(p.rep, id);
    assert.equal(Core.isUnread(chat, 'rep'), true, 'driver replied');
    await Core.markRead(p.rep, chat);
    assert.equal(Core.isUnread(await chatOf(p.rep, id), 'rep'), false);
    await env.withSecurityRulesDisabled(async (ctx) => {
      const raw = JSON.stringify((await getDocs(collection(ctx.firestore(), `staffChats/${id}/messages`))).docs.map((d) => d.data()));
      assert.ok(!raw.includes('Milo'), 'the database only has ciphertext');
    });
    await assertFails(getDoc(doc(as('rep2'), `staffChats/${id}`)));
    await assertFails(getDocs(collection(as('rep2'), `staffChats/${id}/messages`)));
    await assertFails(getDocs(collection(as('admin'), `staffChats/${id}/messages`)), 'admins cannot read private chats');
    const make = (members, cid) => setDoc(doc(as('rep2'), 'staffChats', cid), {
      type: 'dm', members, memberNames: {}, createdBy: 'rep2', createdAt: serverTimestamp(), kv: 1, locks: { v1: {} }, lastAt: serverTimestamp(), readAt: {},
    });
    await assertFails(make(['driver', 'rep'], 'driver_rep'), 'not a chat between two others');
    await assertFails(make(['rep2', 'driver'], 'rep2_driver'), 'id and members in order');
    await assertSucceeds(make(['driver', 'rep2'], 'driver_rep2'));
  });

  test('members cannot forge or wreck: sender, reads, old keys, key version', async () => {
    const p = await ready('rep', 'driver');
    const id = await Core.openDm(p.rep, 'driver', await directory(p.rep));
    const msg = { by: 'rep', byName: 'Ali', at: serverTimestamp(), kv: 1, iv: 'x', ct: 'y' };
    await assertFails(addDoc(collection(as('rep'), `staffChats/${id}/messages`), { ...msg, by: 'driver' }), 'as someone else');
    await assertFails(addDoc(collection(as('rep'), `staffChats/${id}/messages`), { ...msg, text: 'plain' }), 'no plain text field');
    await assertFails(addDoc(collection(as('rep'), `staffChats/${id}/messages`), { ...msg, kv: 0 }), 'current key only');
    await assertSucceeds(addDoc(collection(as('rep'), `staffChats/${id}/messages`), msg));
    const ref = doc(as('rep'), 'staffChats', id);
    await assertFails(updateDoc(ref, { 'readAt.driver': serverTimestamp() }), 'someone else\'s read mark');
    await assertFails(updateDoc(ref, { lastAt: serverTimestamp(), lastBy: 'driver' }));
    await assertFails(updateDoc(ref, { members: ['rep', 'rep2'] }));
    await assertFails(updateDoc(ref, { kv: 2 }));
    await assertFails(updateDoc(ref, { 'locks.v0': {} }), 'only the current version');
  });
});

describe('edit and delete', () => {
  const msgs = async (ctx, id) => (await getDocs(query(collection(ctx.db, 'staffChats', id, 'messages'), orderBy('at')))).docs.map((d) => ({ id: d.id, ...d.data() }));
  test('the sender edits (within 24 hours) and deletes for everyone; the other person cannot', async () => {
    const p = await ready('rep', 'driver', 'rep2');
    const id = await Core.openDm(p.rep, 'driver', await directory(p.rep));
    await Core.send(p.rep, await chatOf(p.rep, id), 'Ambil 5 ctn');
    await Core.send(p.driver, await chatOf(p.driver, id), 'OK');
    let [m1, m2] = await msgs(p.rep, id);
    const chat = await chatOf(p.rep, id);
    assert.equal(Core.canEdit(m1, 'rep'), true);
    assert.equal(Core.canEdit(m2, 'rep'), false, 'not someone else\'s');
    assert.equal(Core.canEdit(m1, 'rep', Core.ms(m1.at) + 25 * 3600 * 1000), false, 'not after 24 hours');
    assert.equal(Core.canDelete(m2, p.rep.me, chat), false, 'not someone else\'s in a private chat');

    assert.equal(await Core.edit(p.rep, chat, m1, 'Ambil 6 ctn'), true);
    assert.deepEqual(await texts(p.driver, id), ['Ambil 6 ctn', 'OK'], 'the other person reads the new text');
    [m1] = await msgs(p.rep, id);
    assert.ok(m1.editedAt, 'marked edited');
    assert.equal(await Core.edit(p.rep, chat, m1, 'Ambil 6 ctn'), false, 'no change, nothing written');
    await assert.rejects(Core.edit(p.rep, chat, m1, '  '), /delete it instead/);
    await assert.rejects(Core.edit(p.driver, await chatOf(p.driver, id), m1, 'x'), /Only your own/);

    const ref = doc(as('driver'), 'staffChats', id, 'messages', m1.id);
    await assertFails(updateDoc(ref, { iv: 'a', ct: 'b', editedAt: serverTimestamp() }), 'the driver cannot edit rep\'s message');
    await assertFails(updateDoc(ref, { iv: '', ct: '', deleted: true, deletedAt: serverTimestamp(), deletedBy: 'driver' }), 'nor delete it');
    const mine = doc(as('rep'), 'staffChats', id, 'messages', m1.id);
    await assertFails(updateDoc(mine, { iv: 'a', ct: 'b', editedAt: serverTimestamp(), kv: 2 }), 'not the key version');
    await assertFails(updateDoc(mine, { iv: 'a', ct: 'b', editedAt: serverTimestamp(), by: 'driver' }), 'not the sender');
    await assertFails(updateDoc(mine, { iv: '', ct: 'still here', deleted: true, deletedAt: serverTimestamp(), deletedBy: 'rep' }), 'a delete wipes it');
    await assertFails(deleteDoc(mine), 'never removed outright');
    await assertFails(getDoc(doc(as('rep2'), 'staffChats', id, 'messages', m1.id)));

    await Core.remove(p.rep, chat, m1);
    [m1] = await msgs(p.driver, id);
    assert.equal(m1.deleted, true);
    assert.equal(m1.ct, '');
    assert.deepEqual(await Core.readBody(p.driver, chat, m1), { t: '', deleted: true });
    assert.deepEqual(await texts(p.driver, id), ['', 'OK']);
    await assertFails(updateDoc(mine, { iv: 'a', ct: 'b', editedAt: serverTimestamp() }), 'a deleted message stays deleted');
    await assert.rejects(Core.edit(p.rep, chat, m1, 'back'), /Only your own/);

    // Over 24 hours old: the rules refuse an edit; deleting still works.
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'staffChats', id, 'messages', 'old'), { ...m2, by: 'rep', byName: 'Ali', at: new Date(Date.now() - 25 * 3600 * 1000) });
    });
    const oldRef = doc(as('rep'), 'staffChats', id, 'messages', 'old');
    await assertFails(updateDoc(oldRef, { iv: 'a', ct: 'b', editedAt: serverTimestamp() }), 'too late to edit');
    await assertSucceeds(updateDoc(oldRef, { iv: '', ct: '', deleted: true, deletedAt: serverTimestamp(), deletedBy: 'rep' }));
  });

  test('in a group, admins and Regional Managers delete anyone\'s message; members only their own', async () => {
    const p = await ready('sub', 'rep', 'rep2');
    const id = await Core.createGroup(p.sub, 'Team', ['rep', 'rep2'], await directory(p.sub));
    await Core.send(p.rep, await chatOf(p.rep, id), 'wrong group sorry');
    const [m] = await msgs(p.sub, id);
    assert.equal(Core.canDelete(m, p.rep2.me, await chatOf(p.rep2, id)), false);
    await assertFails(updateDoc(doc(as('rep2'), 'staffChats', id, 'messages', m.id), { iv: '', ct: '', deleted: true, deletedAt: serverTimestamp(), deletedBy: 'rep2' }));
    await assertFails(updateDoc(doc(as('sub'), 'staffChats', id, 'messages', m.id), { iv: 'a', ct: 'b', editedAt: serverTimestamp() }), 'managers do not edit others');
    const chat = await chatOf(p.sub, id);
    assert.equal(Core.canDelete(m, p.sub.me, chat), true);
    await Core.remove(p.sub, chat, m);
    assert.deepEqual(await texts(p.rep2, id), ['']);
  });
});

describe('groups', () => {
  test('RM makes a group; members chat; removed and leaving members lose new messages', async () => {
    const p = await ready('sub', 'rep', 'rep2', 'driver');
    p.store = phones.store = phone('store'); await Core.setupIdentity(p.store, '445566');
    const dir = await directory(p.sub);
    await assert.rejects(Core.createGroup(p.rep, 'Reps', ['rep2'], dir), /Only admins and Regional Managers/);
    await assertFails(setDoc(doc(as('rep'), 'staffChats/g0'), {
      type: 'group', name: 'Reps', members: ['rep', 'rep2'], memberNames: {}, createdBy: 'rep', createdAt: serverTimestamp(),
      kv: 1, locks: { v1: {} }, lastAt: serverTimestamp(), readAt: {},
    }), 'a rep cannot make a group');
    const id = await Core.createGroup(p.sub, 'Zone 1 team', ['rep', 'rep2', 'driver', 'store'], dir);
    await Core.send(p.sub, await chatOf(p.sub, id), 'Meeting 8am');
    for (const u of ['rep', 'rep2', 'driver', 'store']) assert.deepEqual(await texts(p[u], id), ['Meeting 8am'], u);
    await assertFails(updateDoc(doc(as('rep'), 'staffChats', id), { name: 'Mine' }), 'only managers rename');

    await Core.setMembers(p.sub, await chatOf(p.sub, id), ['sub', 'rep', 'driver', 'store'], dir);
    let chat = await chatOf(p.sub, id);
    assert.equal(chat.kv, 2, 'new key after a removal');
    await assertFails(getDoc(doc(as('rep2'), 'staffChats', id)), 'removed');
    await Core.send(p.rep, await chatOf(p.rep, id), 'Bala dah keluar');
    assert.deepEqual(await texts(p.driver, id), ['Meeting 8am', 'Bala dah keluar']);
    // Even holding the old key, version 1 cannot open version 2 messages
    const old = await Core.chatKey(p.rep2, { id, locks: chat.locks, kv: 1 }, 1);
    assert.ok(old.key, 'rep2 still holds the old key');
    const m2 = (await getDocs(query(collection(as('rep'), `staffChats/${id}/messages`), orderBy('at')))).docs[1].data();
    assert.equal(m2.kv, 2);
    assert.equal(chat.locks.v2.rep2, undefined, 'no copy of the new key for rep2');

    await Core.leave(p.rep, await chatOf(p.rep, id), dir);
    chat = await chatOf(p.sub, id);
    assert.deepEqual(chat.members.sort(), ['driver', 'store', 'sub']);
    assert.equal(chat.kv, 3);
    await assertFails(getDoc(doc(as('rep'), 'staffChats', id)), 'left');

    // Added later: gets the current key (sees messages from now on)
    await Core.setMembers(p.sub, chat, [...chat.members, 'rep2'], dir);
    assert.equal((await chatOf(p.sub, id)).kv, 3, 'adding keeps the key');
    await Core.send(p.store, await chatOf(p.store, id), 'Stock masuk');
    assert.deepEqual(await texts(p.rep2, id), ['Meeting 8am', null, 'Stock masuk'],
      'what they had before stays readable; what was sent while they were out stays closed');
  });

  test('a new phone without the PIN: a new key, and the others hand over the chat key', async () => {
    const p = await ready('sub', 'driver');
    const dir = await directory(p.sub);
    const id = await Core.createGroup(p.sub, 'Lorry', ['driver'], dir);
    await Core.send(p.sub, await chatOf(p.sub, id), 'Before');
    const fresh = phone('driver');
    assert.equal(await Core.identityState(fresh), 'locked');
    await Core.setupIdentity(fresh, '777888'); // forgot the PIN: reset
    assert.deepEqual(await texts(fresh, id), [null], 'cannot open yet');
    assert.equal(await Core.heal(p.sub, await chatOf(p.sub, id), await directory(p.sub)), 1);
    await Core.send(p.sub, await chatOf(p.sub, id), 'After');
    assert.deepEqual(await texts(fresh, id), ['Before', 'After'], 'same key version, so earlier messages open too');
    assert.equal(await Core.heal(p.sub, await chatOf(p.sub, id), await directory(p.sub)), 0, 'nothing left to fix');
  });
});

describe('staff list and invites', () => {
  test('staff read the list (server-written only), ask for a refresh, invite once an hour', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), 'staffDirectory/all'), { people: { rep: { name: 'Ali', role: 'sales_rep' } } });
    });
    await assertSucceeds(getDoc(doc(as('driver'), 'staffDirectory/all')));
    await assertFails(getDoc(doc(as('gone'), 'staffDirectory/all')), 'not inactive staff');
    await assertFails(setDoc(doc(as('admin'), 'staffDirectory/all'), { people: {} }), 'only the server writes it');
    const p = phone('rep');
    await assertSucceeds(Core.requestDirectory(p));
    await assertFails(setDoc(doc(as('rep'), 'staffDirectoryRequests/driver'), { at: serverTimestamp() }), 'only for yourself');
    assert.equal(await Core.invite(p, 'driver'), true);
    assert.equal(await Core.invite(p, 'driver'), false, 'again within the hour: refused quietly');
    assert.equal(await Core.invite(p, 'rep2'), true, 'someone else is fine');
    await assertFails(setDoc(doc(as('rep'), 'chatInvites/rep2_driver'), { from: 'rep2', fromName: 'Bala', to: 'driver', at: serverTimestamp() }), 'not in someone else\'s name');
    await assertFails(setDoc(doc(as('gone'), 'chatInvites/gone_driver'), { from: 'gone', fromName: 'Gone', to: 'driver', at: serverTimestamp() }), 'not inactive staff');
  });
});
