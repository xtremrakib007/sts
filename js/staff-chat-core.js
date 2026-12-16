// ═══════════════ STAFF CHAT — what happens, without the screens ═══════════════
// Private (one-to-one) and group chats between staff, end-to-end encrypted
// with js/staff-chat-crypto.js. Shared by the Sales App, the ERP portal
// (/vendor/staff-chat-core.js) and the tests (emulator-tests run it for real).
//
// ctx = {
//   fs:   Firestore functions { collection, doc, getDoc, setDoc, updateDoc, writeBatch, serverTimestamp },
//   db:   the Firestore instance,
//   me:   { uid, name, role },
//   keys: where this phone keeps its private key { get(uid), set(uid, {priv, fp}), del(uid) },
//   st:   files (optional) { upload(path, Uint8Array), download(path) → Uint8Array }
// }
//
// Firestore (rules in firestore.rules):
//   chatKeys/{uid}          { pub, fp, name, role, updatedAt }    — everyone's public key (the staff list)
//   chatKeyBackups/{uid}    the private key locked with the chat PIN (only its owner reads it)
//   staffChats/{id}         { type:'dm'|'group', name, members[], memberNames{}, createdBy, kv,
//                             locks: { v<kv>: { <uid>: wrap } }, lastAt, lastBy, lastByName, readAt{} }
//   staffChats/{id}/messages/{m}  { by, byName, at, kv, iv, ct }   — no plain text anywhere
//                             edited: + editedAt (the sender, within EDIT_HOURS, same key version)
//                             deleted for everyone: iv = ct = '', deleted, deletedAt, deletedBy
// Storage: staffChatFiles/{chatId}/{id}   encrypted files (storage.rules)
(function (root) {
  'use strict';
  const C = root.StaffChatCrypto || (typeof require === 'function' ? require('./staff-chat-crypto.js') : null);
  const MANAGERS = ['admin', 'sub_admin', 'super_admin'];
  const MAX_TEXT = 4000;
  const MAX_FILE = 25 * 1024 * 1024;
  const EDIT_HOURS = 24;
  const canManageGroups = (role) => MANAGERS.includes(role);
  const dmId = (a, b) => [a, b].sort().join('_');
  const vk = (kv) => 'v' + kv;
  const ms = (t) => (t && typeof t.toMillis === 'function' ? t.toMillis() : t ? +new Date(t) || 0 : 0);

  const _cache = (ctx) => (ctx._chatKeys = ctx._chatKeys || new Map());

  // ── This person's key ──────────────────────────────────────────────
  /**
   * 'ready'  — this phone has the key that matches the published one
   * 'locked' — a key exists (another phone, or reinstalled): enter the PIN
   * 'new'    — no key yet: choose a PIN
   */
  async function identityState(ctx) {
    const { fs, db, me } = ctx;
    const [pubSnap, local] = await Promise.all([fs.getDoc(fs.doc(db, 'chatKeys', me.uid)), ctx.keys.get(me.uid)]);
    const pub = pubSnap.exists() ? pubSnap.data() : null;
    if (pub && local && local.fp === pub.fp) return 'ready';
    if (!pub) return 'new';
    const bk = await fs.getDoc(fs.doc(db, 'chatKeyBackups', me.uid));
    return bk.exists() && bk.data().pub === pub.pub ? 'locked' : 'new';
  }

  /** First time (or a reset after a forgotten PIN): a new key, locked with the PIN. */
  async function setupIdentity(ctx, pin) {
    const { fs, db, me } = ctx;
    const id = await C.newIdentity();
    const backup = await C.backupPrivate(id.privateKey, pin, id.pub);
    const b = fs.writeBatch(db);
    b.set(fs.doc(db, 'chatKeyBackups', me.uid), backup);
    b.set(fs.doc(db, 'chatKeys', me.uid), {
      pub: id.pub, fp: id.fp, name: String(me.name || 'Staff'), role: me.role || '',
      updatedAt: fs.serverTimestamp(),
    });
    await b.commit();
    await ctx.keys.set(me.uid, { priv: await C.lockPrivate(id.privateKey), fp: id.fp });
    _cache(ctx).clear();
    return id.fp;
  }

  /** On a new phone: the PIN unlocks the saved key. Throws Error('WRONG_PIN'). */
  async function restoreIdentity(ctx, pin) {
    const { fs, db, me } = ctx;
    const bk = await fs.getDoc(fs.doc(db, 'chatKeyBackups', me.uid));
    if (!bk.exists()) throw new Error('NO_BACKUP');
    const priv = await C.restorePrivate(bk.data(), pin);
    const fp = await C.fingerprint(bk.data().pub);
    await ctx.keys.set(me.uid, { priv, fp });
    _cache(ctx).clear();
    return fp;
  }

  async function changePin(ctx, oldPin, newPin) {
    const { fs, db, me } = ctx;
    const bk = (await fs.getDoc(fs.doc(db, 'chatKeyBackups', me.uid))).data();
    const priv = await C.restorePrivate(bk, oldPin, true);
    await fs.setDoc(fs.doc(db, 'chatKeyBackups', me.uid), await C.backupPrivate(priv, newPin, bk.pub));
  }

  /** Keep the name / role on the staff list current (my own entry only). */
  async function refreshProfile(ctx, entry) {
    const { fs, db, me } = ctx;
    const name = String(me.name || 'Staff'), role = me.role || '';
    if (entry && (entry.name !== name || entry.role !== role))
      await fs.updateDoc(fs.doc(db, 'chatKeys', me.uid), { name, role, updatedAt: fs.serverTimestamp() }).catch(() => {});
  }

  // ── Chat keys ──────────────────────────────────────────────────────
  /** The chat's key of version kv, opened with my private key: { key, raw }. */
  async function chatKey(ctx, chat, kv) {
    const k = `${chat.id}:${kv}`;
    const cache = _cache(ctx);
    if (cache.has(k)) return cache.get(k);
    const wrap = chat.locks && chat.locks[vk(kv)] && chat.locks[vk(kv)][ctx.me.uid];
    if (!wrap) throw new Error('NO_KEY');
    const local = await ctx.keys.get(ctx.me.uid);
    if (!local) throw new Error('LOCKED');
    const raw = await C.unwrapRaw(wrap, local.priv, C.wrapInfo(chat.id, kv, ctx.me.uid));
    const out = { key: await C.importChatKey(raw), raw };
    cache.set(k, out);
    return out;
  }

  async function _wrapAll(chatId, kv, raw, uids, dir) {
    const out = {};
    for (const u of uids) {
      const d = dir[u];
      if (!d || !d.pub) throw new Error('NO_PUBLIC_KEY:' + u);
      out[u] = await C.wrapFor(raw, d.pub, C.wrapInfo(chatId, kv, u), d.fp);
    }
    return out;
  }
  const _names = (uids, dir, me) => Object.fromEntries(uids.map((u) => [u, String((u === me.uid ? me.name : dir[u] && dir[u].name) || 'Staff').slice(0, 80)]));

  // ── Starting chats ─────────────────────────────────────────────────
  /** The private chat with one person (made the first time). Returns its id. */
  async function openDm(ctx, other, dir) {
    const { fs, db, me } = ctx;
    if (!other || other === me.uid) throw new Error('Choose someone else.');
    const id = dmId(me.uid, other);
    const ref = fs.doc(db, 'staffChats', id);
    if ((await fs.getDoc(ref)).exists()) return id;
    const members = [me.uid, other].sort();
    const raw = C.newChatKey();
    try {
      await fs.setDoc(ref, {
        type: 'dm', members, memberNames: _names(members, dir, me), createdBy: me.uid, createdAt: fs.serverTimestamp(),
        kv: 1, locks: { v1: await _wrapAll(id, 1, raw, members, dir) }, lastAt: fs.serverTimestamp(), readAt: {},
      });
    } catch (e) {
      // The other person opened it at the same moment.
      if (!(await fs.getDoc(ref)).exists()) throw e;
    }
    return id;
  }

  /** A group (Admin, Regional Manager, Owner). Returns its id. */
  async function createGroup(ctx, name, uids, dir) {
    const { fs, db, me } = ctx;
    if (!canManageGroups(me.role)) throw new Error('Only admins and Regional Managers create groups.');
    const title = String(name || '').trim().slice(0, 60);
    if (!title) throw new Error('Give the group a name.');
    const members = [...new Set([me.uid, ...uids])];
    if (members.length < 2) throw new Error('Add at least one person.');
    const ref = fs.doc(fs.collection(db, 'staffChats'));
    const raw = C.newChatKey();
    await fs.setDoc(ref, {
      type: 'group', name: title, members, memberNames: _names(members, dir, me), createdBy: me.uid, createdAt: fs.serverTimestamp(),
      kv: 1, locks: { v1: await _wrapAll(ref.id, 1, raw, members, dir) }, lastAt: fs.serverTimestamp(), readAt: {},
    });
    return ref.id;
  }

  /**
   * New member list for a group. Anyone removed → a new chat key, so they
   * cannot read anything sent after. Only added → they get the current key.
   */
  async function setMembers(ctx, chat, uids, dir) {
    const { fs, db, me } = ctx;
    const members = [...new Set(uids)];
    const removed = chat.members.filter((u) => !members.includes(u));
    const added = members.filter((u) => !chat.members.includes(u));
    if (!removed.length && !added.length) return;
    const ref = fs.doc(db, 'staffChats', chat.id);
    let current = null;
    if (!removed.length) current = await chatKey(ctx, chat, chat.kv).catch(() => null);
    if (current) {
      const wraps = await _wrapAll(chat.id, chat.kv, current.raw, added, dir);
      const upd = { members, memberNames: { ...chat.memberNames, ..._names(added, dir, me) } };
      for (const u of added) upd[`locks.${vk(chat.kv)}.${u}`] = wraps[u];
      return fs.updateDoc(ref, upd);
    }
    const kv = chat.kv + 1, raw = C.newChatKey();
    const names = _names(members, dir, me);
    return fs.updateDoc(ref, { members, memberNames: names, kv, [`locks.${vk(kv)}`]: await _wrapAll(chat.id, kv, raw, members, dir) });
  }

  /** Leave a group: the others get a new key without me. */
  async function leave(ctx, chat, dir) {
    const { fs, db, me } = ctx;
    const rest = chat.members.filter((u) => u !== me.uid);
    const kv = chat.kv + 1, raw = C.newChatKey();
    const names = { ...chat.memberNames }; delete names[me.uid];
    return fs.updateDoc(fs.doc(db, 'staffChats', chat.id), {
      members: rest, memberNames: names, kv, [`locks.${vk(kv)}`]: rest.length ? await _wrapAll(chat.id, kv, raw, rest, dir) : {},
    });
  }

  const rename = (ctx, chat, name) => ctx.fs.updateDoc(ctx.fs.doc(ctx.db, 'staffChats', chat.id), { name: String(name || '').trim().slice(0, 60) || chat.name });

  /**
   * Someone got a new key (new phone without the PIN) or has no copy of the
   * chat key: any member who holds it locks a fresh copy for them.
   */
  async function heal(ctx, chat, dir) {
    let cur;
    try { cur = await chatKey(ctx, chat, chat.kv); } catch (e) { return 0; }
    const have = (chat.locks && chat.locks[vk(chat.kv)]) || {};
    const upd = {};
    for (const u of chat.members) {
      const d = dir[u];
      if (!d || !d.pub || (have[u] && have[u].fp === d.fp)) continue;
      upd[`locks.${vk(chat.kv)}.${u}`] = await C.wrapFor(cur.raw, d.pub, C.wrapInfo(chat.id, chat.kv, u), d.fp);
    }
    const n = Object.keys(upd).length;
    if (n) await ctx.fs.updateDoc(ctx.fs.doc(ctx.db, 'staffChats', chat.id), upd);
    return n;
  }

  // ── Messages ───────────────────────────────────────────────────────
  // The encrypted body: { t: text, f?: file, p?: product }
  //   f = { p: storage path, n: name, m: type, s: size, k: file key, iv }
  //       (the bytes are in Storage, encrypted with k: staff-chat-crypto.js)
  //   p = { id, name, sku, unit, price, photo }   a Sales App product
  async function send(ctx, chat, text) {
    const t = String(text || '').trim();
    if (!t) return null;
    return _post(ctx, chat, { t });
  }

  async function _post(ctx, chat, body) {
    const { fs, db, me } = ctx;
    const t = String(body.t || '').trim();
    if (t.length > MAX_TEXT) throw new Error(`Message too long (most ${MAX_TEXT} characters).`);
    const { key } = await chatKey(ctx, chat, chat.kv);
    const e = await C.encryptMsg(key, { ...body, t }, chat.id, me.uid);
    const byName = String(me.name || 'Staff').slice(0, 80);
    const chatRef = fs.doc(db, 'staffChats', chat.id);
    const msgRef = fs.doc(fs.collection(db, 'staffChats', chat.id, 'messages'));
    const b = fs.writeBatch(db);
    b.set(msgRef, { by: me.uid, byName, at: fs.serverTimestamp(), kv: chat.kv, iv: e.iv, ct: e.ct });
    b.update(chatRef, { lastAt: fs.serverTimestamp(), lastBy: me.uid, lastByName: byName, [`readAt.${me.uid}`]: fs.serverTimestamp() });
    await b.commit();
    return msgRef.id;
  }

  const randomId = () => {
    const a = new Uint8Array(15);
    (root.crypto || globalThis.crypto).getRandomValues(a);
    return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
  };
  const filePrefix = (chat) => `staffChatFiles/${chat.id}/`;

  /**
   * Sends a file: encrypted here, the ciphertext uploaded with ctx.st.upload,
   * the key sent inside the encrypted message.
   * file = { bytes: Uint8Array, name, type }; caption optional.
   */
  async function sendFile(ctx, chat, file, caption) {
    if (!ctx.st || typeof ctx.st.upload !== 'function') throw new Error('Files cannot be sent from here.');
    const bytes = file && file.bytes;
    if (!bytes || !bytes.length) throw new Error('That file is empty.');
    if (bytes.length > MAX_FILE) throw new Error(`That file is too big (most ${Math.round(MAX_FILE / 1048576)} MB).`);
    await chatKey(ctx, chat, chat.kv); // no key: fail before uploading
    const path = filePrefix(chat) + randomId();
    const e = await C.encryptFile(bytes, chat.id, path);
    await ctx.st.upload(path, e.ct);
    const name = String(file.name || 'file').replace(/[\\/]/g, '_').slice(-120) || 'file';
    const f = { p: path, n: name, m: String(file.type || 'application/octet-stream').slice(0, 120), s: bytes.length, k: e.k, iv: e.iv };
    return _post(ctx, chat, { t: caption || '', f });
  }

  /** Sends a product card (a Sales App product). */
  function sendProduct(ctx, chat, product, caption) {
    const pr = product || {};
    if (!pr.id || !pr.name) throw new Error('Choose a product.');
    const p = {
      id: String(pr.id).slice(0, 100), name: String(pr.name).slice(0, 200), sku: String(pr.sku || '').slice(0, 60),
      unit: String(pr.unit || '').slice(0, 30), price: Number(pr.price) || 0,
      photo: typeof pr.photo === 'string' && /^https:\/\//.test(pr.photo) ? pr.photo.slice(0, 2000) : '',
    };
    return _post(ctx, chat, { t: caption || '', p });
  }

  // ── Editing and deleting ──
  /** The sender can change a message's text for EDIT_HOURS after sending it. */
  function canEdit(msg, uid, now) {
    if (!msg || msg.deleted || msg.by !== uid) return false;
    const at = ms(msg.at);
    return !at || (now == null ? Date.now() : now) - at < EDIT_HOURS * 3600 * 1000;
  }
  /** The sender deletes for everyone; in a group, admins and Regional Managers too. */
  function canDelete(msg, me, chat) {
    if (!msg || msg.deleted || !me) return false;
    return msg.by === me.uid || (!!chat && chat.type === 'group' && canManageGroups(me.role));
  }

  /** New text for one of my messages; a file or product in it stays. */
  async function edit(ctx, chat, msg, text) {
    const { fs, db, me } = ctx;
    if (!canEdit(msg, me.uid)) throw new Error(`Only your own messages, within ${EDIT_HOURS} hours, can be edited.`);
    const t = String(text || '').trim();
    if (t.length > MAX_TEXT) throw new Error(`Message too long (most ${MAX_TEXT} characters).`);
    const old = await readBody(ctx, chat, msg);
    if (!old) throw new Error('This phone cannot open that message.');
    if (!t && !old.f && !old.p) throw new Error('The message is empty — delete it instead.');
    if (t === old.t) return false;
    const { key } = await chatKey(ctx, chat, msg.kv);
    const body = { t };
    if (old.f) body.f = old.f;
    if (old.p) body.p = old.p;
    const e = await C.encryptMsg(key, body, chat.id, me.uid);
    await fs.updateDoc(fs.doc(db, 'staffChats', chat.id, 'messages', msg.id), { iv: e.iv, ct: e.ct, editedAt: fs.serverTimestamp() });
    return true;
  }

  /** Deletes a message for everyone: what it said (and its file's key) is wiped. */
  async function remove(ctx, chat, msg) {
    const { fs, db, me } = ctx;
    if (!canDelete(msg, me, chat)) throw new Error('You can only delete your own messages.');
    await fs.updateDoc(fs.doc(db, 'staffChats', chat.id, 'messages', msg.id),
      { iv: '', ct: '', deleted: true, deletedAt: fs.serverTimestamp(), deletedBy: me.uid });
  }

  /** A message's body { t, f?, p? }, { deleted } when deleted, or null when this phone cannot open it. */
  async function readBody(ctx, chat, msg) {
    if (msg && msg.deleted) return { t: '', deleted: true };
    try {
      const { key } = await chatKey(ctx, chat, msg.kv);
      const b = await C.decryptMsg(key, msg, chat.id);
      return { t: String((b && b.t) || ''), ...(b && b.f ? { f: b.f } : {}), ...(b && b.p ? { p: b.p } : {}) };
    } catch (e) { return null; }
  }

  /** The text of a message, or null when this phone cannot open it. */
  async function readText(ctx, chat, msg) {
    const b = await readBody(ctx, chat, msg);
    return b ? b.t : null;
  }

  /** A file's bytes, downloaded (ctx.st.download) and decrypted. */
  async function openFile(ctx, chat, f) {
    if (!f || typeof f.p !== 'string' || !f.p.startsWith(filePrefix(chat))) throw new Error('Not a file of this chat.');
    if (!ctx.st || typeof ctx.st.download !== 'function') throw new Error('Files cannot be opened here.');
    const ct = await ctx.st.download(f.p);
    return C.decryptFile(ct instanceof Uint8Array ? ct : new Uint8Array(ct), f.k, f.iv, chat.id, f.p);
  }

  const markRead = (ctx, chat) => ctx.fs.updateDoc(ctx.fs.doc(ctx.db, 'staffChats', chat.id), { [`readAt.${ctx.me.uid}`]: ctx.fs.serverTimestamp() });

  function isUnread(chat, uid) {
    if (!chat.lastBy || chat.lastBy === uid) return false;
    const r = chat.readAt && chat.readAt[uid];
    return !r || ms(r) < ms(chat.lastAt);
  }

  /** What the list shows for a chat: the group's name, or the other person's. */
  function title(chat, uid) {
    if (chat.type === 'group') return chat.name || 'Group';
    const other = (chat.members || []).find((u) => u !== uid);
    return (chat.memberNames && chat.memberNames[other]) || 'Staff';
  }

  /** Ask the server to rebuild the staff list (it only does so when it is old). */
  const requestDirectory = (ctx) => ctx.fs.setDoc(ctx.fs.doc(ctx.db, 'staffDirectoryRequests', ctx.me.uid), { at: ctx.fs.serverTimestamp() });

  /** A notification asking someone to set up Staff Chat (once an hour per person). */
  async function invite(ctx, to) {
    const { fs, db, me } = ctx;
    try {
      await fs.setDoc(fs.doc(db, 'chatInvites', `${me.uid}_${to}`), { from: me.uid, fromName: String(me.name || 'Staff').slice(0, 80), to, at: fs.serverTimestamp() });
      return true;
    } catch (e) {
      if (/permission/i.test(String(e.code || e.message))) return false; // invited in the last hour
      throw e;
    }
  }

  const api = { MANAGERS, MAX_TEXT, canManageGroups, dmId, identityState, setupIdentity, restoreIdentity, changePin, refreshProfile,
    chatKey, openDm, createGroup, setMembers, leave, rename, heal, send, sendFile, sendProduct, EDIT_HOURS, canEdit, canDelete, edit, remove, readBody, readText, openFile, MAX_FILE, markRead, isUnread, title, ms, requestDirectory, invite };
  root.StaffChatCore = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
