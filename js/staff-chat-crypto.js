// ═══════════════ STAFF CHAT — END-TO-END ENCRYPTION ═══════════════
// Browser WebCrypto only (no library). Shared by the Sales App, the ERP
// portal (/vendor/staff-chat-crypto.js) and tests/staff-chat-crypto.test.js.
//
//  • Each person has an ECDH P-256 key pair. The public key is published
//    (chatKeys/{uid}); the private key stays on the phone (IndexedDB, not
//    exportable) and, locked with the person's chat PIN, in
//    chatKeyBackups/{uid} so a new phone can restore it.
//  • Each chat has a random AES-256-GCM key, "wrapped" for every member with
//    their public key (ECIES: a one-off ECDH key + HKDF + AES-GCM). When a
//    member leaves or is removed, the chat gets a new key (a new version).
//  • Each message is AES-GCM encrypted with the chat key; the chat id and
//    the sender are bound in as associated data, so a message cannot be
//    moved to another chat or passed off as someone else's.
// The server, the database and the admins only ever see ciphertext.
(function (root) {
  'use strict';
  const subtle = () => {
    const c = root.crypto || (typeof globalThis !== 'undefined' && globalThis.crypto);
    if (!c || !c.subtle) throw new Error('This device cannot encrypt (needs a secure https page).');
    return c.subtle;
  };
  const rnd = (n) => (root.crypto || globalThis.crypto).getRandomValues(new Uint8Array(n));
  const enc = new TextEncoder(), dec = new TextDecoder();

  // ── base64 ──
  function b64(bytes) {
    const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(s) {
    const bin = atob(String(s || ''));
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
  const PIN_ITER = 600000; // PBKDF2-SHA256 (OWASP 2023)
  const PIN_RE = /^\d{6,12}$/;

  /** A new key pair; the private key is exportable once, for the PIN backup. */
  async function newIdentity() {
    const kp = await subtle().generateKey(ECDH, true, ['deriveBits']);
    const pub = b64(await subtle().exportKey('raw', kp.publicKey));
    return { privateKey: kp.privateKey, pub, fp: await fingerprint(pub) };
  }

  /** Safety code: 12 groups of 4 digits from SHA-256 of the public key. Equal codes = same key. */
  async function fingerprint(pubB64) {
    const h = new Uint8Array(await subtle().digest('SHA-256', unb64(pubB64)));
    const out = [];
    for (let i = 0; i < 12; i++) out.push(String(((h[i * 2] << 8) | h[i * 2 + 1]) % 10000).padStart(4, '0'));
    return out.join(' ');
  }

  async function _pinKey(pin, salt, iter) {
    const base = await subtle().importKey('raw', enc.encode(String(pin)), 'PBKDF2', false, ['deriveKey']);
    return subtle().deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, base,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  /** The private key locked with the PIN (stored in chatKeyBackups/{uid}). */
  async function backupPrivate(privateKey, pin, pub) {
    if (!PIN_RE.test(String(pin))) throw new Error('The chat PIN must be 6 to 12 digits.');
    const salt = rnd(16), iv = rnd(12);
    const pkcs8 = await subtle().exportKey('pkcs8', privateKey);
    const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode('staffchat-backup|' + pub) },
      await _pinKey(pin, salt, PIN_ITER), pkcs8);
    return { v: 1, kdf: 'PBKDF2-SHA256', iter: PIN_ITER, salt: b64(salt), iv: b64(iv), ct: b64(ct), pub };
  }

  /** Unlocks a backup. Throws 'WRONG_PIN' when the PIN does not open it. */
  async function restorePrivate(backup, pin, extractable = false) {
    let pkcs8;
    try {
      pkcs8 = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(backup.iv), additionalData: enc.encode('staffchat-backup|' + backup.pub) },
        await _pinKey(pin, unb64(backup.salt), backup.iter || PIN_ITER), unb64(backup.ct));
    } catch (e) { throw new Error('WRONG_PIN'); }
    return subtle().importKey('pkcs8', pkcs8, ECDH, extractable, ['deriveBits']);
  }

  /** The same private key, no longer exportable (what is kept on the phone). */
  async function lockPrivate(privateKey) {
    return subtle().importKey('pkcs8', await subtle().exportKey('pkcs8', privateKey), ECDH, false, ['deriveBits']);
  }

  const _pub = (pubB64) => subtle().importKey('raw', unb64(pubB64), ECDH, false, []);

  async function _kek(privateKey, publicKey, info) {
    const bits = await subtle().deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
    const hk = await subtle().importKey('raw', bits, 'HKDF', false, ['deriveKey']);
    return subtle().deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode(info) }, hk,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  /** What the wrap of a chat key is bound to. */
  const wrapInfo = (chatId, kv, uid) => `staffchat-wrap|${chatId}|${kv}|${uid}`;

  /** A new random chat key (raw bytes, kept only in memory). */
  const newChatKey = () => rnd(32);

  /** The chat key locked for one member: { epk, iv, ct, fp }. */
  async function wrapFor(chatKeyRaw, memberPubB64, info, memberFp) {
    const eph = await subtle().generateKey(ECDH, true, ['deriveBits']);
    const iv = rnd(12);
    const ct = await subtle().encrypt({ name: 'AES-GCM', iv }, await _kek(eph.privateKey, await _pub(memberPubB64), info), chatKeyRaw);
    return { epk: b64(await subtle().exportKey('raw', eph.publicKey)), iv: b64(iv), ct: b64(ct), fp: memberFp || await fingerprint(memberPubB64) };
  }

  /** Opens a wrap with my private key; returns the raw chat key. */
  async function unwrapRaw(wrap, myPrivateKey, info) {
    const raw = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(wrap.iv) },
      await _kek(myPrivateKey, await _pub(wrap.epk), info), unb64(wrap.ct));
    return new Uint8Array(raw);
  }

  const importChatKey = (raw) => subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
  const aadFor = (chatId, by) => enc.encode(`staffchat-msg|${chatId}|${by}`);

  /** Encrypts a message body ({ t: text } as JSON). */
  async function encryptMsg(chatKey, body, chatId, by) {
    const iv = rnd(12);
    const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: aadFor(chatId, by) }, chatKey, enc.encode(JSON.stringify(body)));
    return { iv: b64(iv), ct: b64(ct) };
  }
  async function decryptMsg(chatKey, msg, chatId) {
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(msg.iv), additionalData: aadFor(chatId, msg.by) }, chatKey, unb64(msg.ct));
    return JSON.parse(dec.decode(pt));
  }

  // ── Files ──
  // Each file has its own random AES-256-GCM key. The key and iv travel inside
  // the (encrypted) message, so only the chat's members can open the file;
  // Storage holds ciphertext only. The chat id and the file's path are bound
  // in, so a stored file cannot be passed off as another.
  const fileAad = (chatId, path) => enc.encode(`staffchat-file|${chatId}|${path}`);
  /** Encrypts file bytes: { ct: Uint8Array, k: base64 key, iv: base64 }. */
  async function encryptFile(bytes, chatId, path) {
    const raw = rnd(32), iv = rnd(12);
    const key = await subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt']);
    const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: fileAad(chatId, path) }, key, bytes);
    return { ct: new Uint8Array(ct), k: b64(raw), iv: b64(iv) };
  }
  /** The file's bytes back; throws if anything was changed. */
  async function decryptFile(ct, k, iv, chatId, path) {
    const key = await subtle().importKey('raw', unb64(k), { name: 'AES-GCM' }, false, ['decrypt']);
    return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: unb64(iv), additionalData: fileAad(chatId, path) }, key, ct));
  }

  const api = { PIN_RE, PIN_ITER, b64, unb64, newIdentity, fingerprint, backupPrivate, restorePrivate, lockPrivate, wrapInfo,
    newChatKey, wrapFor, unwrapRaw, importChatKey, encryptMsg, decryptMsg, encryptFile, decryptFile };
  root.StaffChatCrypto = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
