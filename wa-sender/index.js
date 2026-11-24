// ═══════════════════════════════════════════════════════════════
// STSB WhatsApp sender — sends queued order updates to customers.
//
// Cloud Functions put each message in Firestore waOutbox (see
// functions/whatsapp.js). This program, kept running on an always-on
// phone (Termux) or computer, logs in to WhatsApp as a linked device and
// sends them one by one: a random pause between messages, a daily limit,
// nothing at night (held until morning), old messages skipped.
//
// ⚠️ Unofficial WhatsApp Web connection: WhatsApp may ban the number.
// Use a separate number, not your main business WhatsApp.
//
// Setup: see README.md.
// ═══════════════════════════════════════════════════════════════
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import pino from 'pino';
import makeWASocket, { useMultiFileAuthState, DisconnectReason, Browsers, fetchLatestWaWebVersion } from '@whiskeysockets/baileys';
import { initializeApp } from 'firebase/app';
import { getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, collection, query, where, limit, onSnapshot, doc, updateDoc, setDoc, getDoc, getDocs } from 'firebase/firestore';
import { getStorage } from 'firebase/storage';
import { isQuiet, isStale, gapMs, jidFor, myt, reconnectDelayMs, isUrgent, maxAgeHoursFor, sendRank, TIME_ZONE } from './lib.js';
import { startOrders } from './orders.js';

const CFG_FILE = new URL('./config.json', import.meta.url);
if (!fs.existsSync(CFG_FILE)) { console.error('Missing config.json — copy config.example.json to config.json and fill it in.'); process.exit(1); }
const cfg = { quietStart: 21, quietEnd: 8, dailyLimit: 250, minGapSeconds: 8, maxGapSeconds: 20, maxAgeHours: 24, ...JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')) };
// Only one sender at a time: two copies on the same WhatsApp login keep
// kicking each other off.
const LOCK = new URL('./sender.lock', import.meta.url);
try {
  const pid = Number(fs.readFileSync(LOCK, 'utf8'));
  if (pid && pid !== process.pid) { try { process.kill(pid, 0); console.error(`The sender is already running (process ${pid}). Stop it first (Ctrl+C in its window), or delete sender.lock if it is not running.`); process.exit(1); } catch (e) { /* stale lock */ } }
} catch (e) { /* no lock */ }
fs.writeFileSync(LOCK, String(process.pid));
process.on('exit', () => { try { if (Number(fs.readFileSync(LOCK, 'utf8')) === process.pid) fs.unlinkSync(LOCK); } catch (e) {} });
const log = (...a) => console.log(new Date().toLocaleString('en-GB', { timeZone: TIME_ZONE }), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Firebase (same public web config as the Sales App) ──
const app = initializeApp({
  apiKey: 'AIzaSyC0cO3x4Oqi8GBUhzON-InN3YZTm-RfMyA', authDomain: 'stfm-sales.firebaseapp.com',
  projectId: 'stfm-sales', storageBucket: 'stfm-sales.firebasestorage.app', appId: '1:53800678989:web:bce1be11a8beb92c084e04',
});
const db = getFirestore(app);
await signInWithEmailAndPassword(getAuth(app), cfg.email, cfg.password)
  .catch((e) => { console.error('Firebase login failed:', e.message); process.exit(1); });
log('Firebase: logged in as', cfg.email);

// ── WhatsApp ──
let sock = null, waReady = false, waNumber = '';
let waVersion = null, failures = 0, openedAt = 0;
async function connectWhatsApp() {
  const { state, saveCreds } = await useMultiFileAuthState(fileURLToPath(new URL('./wa-auth', import.meta.url)));
  let pairingAsked = false;
  // WhatsApp's current web version: an old one makes the server drop us.
  if (!waVersion) {
    try { const v = await fetchLatestWaWebVersion(); if (v && v.version) { waVersion = v.version; log('WhatsApp web version', waVersion.join('.')); } }
    catch (e) { log('Could not check the WhatsApp version, using the built-in one'); }
  }
  if (sock) { try { sock.ev.removeAllListeners(); sock.end(undefined); } catch (e) {} }
  sock = makeWASocket({
    auth: state, logger: pino({ level: 'error' }), browser: Browsers.macOS('Desktop'), ...(waVersion ? { version: waVersion } : {}),
    markOnlineOnConnect: false,
    // The sender only sends: no chat history. Processing it on a phone
    // stalls the program long enough for WhatsApp's keep-alive to time out
    // (error 408 every ~40 s).
    syncFullHistory: false, shouldSyncHistoryMessage: () => false,
    generateHighQualityLinkPreview: false, getMessage: async () => undefined,
    keepAliveIntervalMs: 25000, connectTimeoutMs: 60000, defaultQueryTimeoutMs: 60000,
  });
  sock.ev.on('creds.update', saveCreds);
  orders.attach(sock);
  sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (qr && !state.creds.registered && !pairingAsked) {
      pairingAsked = true;
      const phone = String(cfg.phone || '').replace(/\D/g, '');
      if (!phone) { console.error('Set "phone" in config.json (the WhatsApp number to send from, e.g. 60123456789).'); process.exit(1); }
      try {
        const code = await sock.requestPairingCode(phone);
        log(`\n\n  PAIRING CODE: ${code}\n\n  On the phone with WhatsApp ${phone}: Settings → Linked devices → Link a device → Link with phone number instead, then enter this code.\n`);
      } catch (e) { log('Could not get a pairing code:', e.message); }
    }
    if (connection === 'open') { waReady = true; openedAt = Date.now(); waNumber = (sock.user && sock.user.id || '').split(':')[0]; log('WhatsApp: connected as', waNumber); heartbeat(); }
    if (connection === 'close') {
      waReady = false;
      const err = lastDisconnect && lastDisconnect.error;
      const code = err && err.output && err.output.statusCode;
      // A connection that stayed up 2 minutes counts as healthy again.
      failures = openedAt && Date.now() - openedAt > 2 * 60 * 1000 ? 0 : failures + 1;
      openedAt = 0;
      if (code === DisconnectReason.loggedOut) {
        log('WhatsApp logged this device out. Delete the wa-auth folder and start again to link it.');
        await heartbeat('logged_out'); process.exit(1);
      }
      if (code === DisconnectReason.connectionReplaced) {
        log('WhatsApp: another copy of the sender (or WhatsApp Web) took over this login. Close the other one; retrying in 60 s.');
      }
      // 515 right after linking is normal: WhatsApp asks for one restart.
      const wait = code === DisconnectReason.restartRequired ? 1000 : code === DisconnectReason.connectionReplaced ? 60000 : reconnectDelayMs(failures);
      log(`WhatsApp: disconnected (${code || 'unknown'}${err && err.message ? ': ' + err.message : ''}), reconnecting in ${Math.round(wait / 1000)} s…`);
      setTimeout(() => connectWhatsApp().catch((e) => { log('reconnect failed', e.message); setTimeout(() => connectWhatsApp().catch(() => {}), 30000); }), wait);
    }
  });
}

// ── WhatsApp orders: carts, messages and the catalogue (orders.js) ──
const orders = startOrders({ db, storage: getStorage(app), getSock: () => sock, isReady: () => waReady, cfg, log });

// ── Queue ──
const queue = new Map();
const today = () => myt(new Date()).day;
let sentDay = today(), sentToday = 0, lastError = '';
try { const s = await getDoc(doc(db, 'waStatus', 'sender')); if (s.exists() && s.data().day === sentDay) sentToday = s.data().sentToday || 0; } catch (e) {}

// A message left "sending" by a crash goes back to the queue.
for (const d of (await getDocs(query(collection(db, 'waOutbox'), where('status', '==', 'sending')))).docs) {
  await updateDoc(d.ref, { status: 'pending', error: 'restarted while sending', attempts: (d.data().attempts || 0) + 1 }).catch(() => {});
}
onSnapshot(query(collection(db, 'waOutbox'), where('status', '==', 'pending'), limit(100)), (snap) => {
  snap.docChanges().forEach((ch) => { if (ch.type === 'removed') queue.delete(ch.doc.id); else queue.set(ch.doc.id, ch.doc.data()); });
}, (e) => { lastError = e.message; log('Queue listener error:', e.message, '— is this account role wa_sender?'); });

async function heartbeat(state) {
  if (today() !== sentDay) { sentDay = today(); sentToday = 0; }
  await setDoc(doc(db, 'waStatus', 'sender'), {
    state: state || (waReady ? (isQuiet(new Date(), cfg.quietStart, cfg.quietEnd) ? 'night' : 'online') : 'connecting'),
    number: waNumber, at: new Date().toISOString(), day: sentDay, sentToday, pending: queue.size, dailyLimit: cfg.dailyLimit, lastError,
  }, { merge: true }).catch((e) => log('heartbeat', e.message));
}
setInterval(() => heartbeat(), 60 * 1000);

async function sendOne(id, m) {
  const ref = doc(db, 'waOutbox', id);
  queue.delete(id);
  if (isStale(m.createdAt, new Date(), maxAgeHoursFor(m, cfg.maxAgeHours))) { await updateDoc(ref, { status: 'expired' }); log('Skipped (too old):', id); return false; }
  await updateDoc(ref, { status: 'sending', lockedAt: new Date().toISOString() });
  try {
    let target = '';
    // A reply to someone who just wrote to us: their chat id (may be a privacy id, @lid).
    if (typeof m.jid === 'string' && /@(s\.whatsapp\.net|lid)$/.test(m.jid)) target = m.jid;
    else {
      const [r] = await sock.onWhatsApp(m.to);
      if (!r || !r.exists) { await updateDoc(ref, { status: 'invalid_number', error: 'not on WhatsApp' }); log('Not on WhatsApp:', m.to, id); return false; }
      target = r.jid || jidFor(m.to);
    }
    const res = await sock.sendMessage(target, { text: m.text });
    await updateDoc(ref, { status: 'sent', sentAt: new Date().toISOString(), waId: (res && res.key && res.key.id) || '' });
    sentToday++; lastError = '';
    log('Sent', m.event, 'to', m.to, '(' + (m.outletName || '') + ')', id);
    return true;
  } catch (e) {
    const attempts = (m.attempts || 0) + 1;
    lastError = e.message;
    await updateDoc(ref, { status: attempts >= 3 ? 'failed' : 'pending', attempts, error: String(e.message || e).slice(0, 300) }).catch(() => {});
    log('Send failed', id, e.message);
    return false;
  }
}

// While the ERP sends through the official Cloud API, this sender pauses
// (waStatus/outbox.sender, set from ERP → Settings → WhatsApp).
let outboxSender = 'web';
onSnapshot(doc(db, 'waStatus', 'outbox'), (s) => {
  const next = (s.exists() && s.data().sender) || 'web';
  if (next !== outboxSender) log(next === 'cloud' ? 'The Cloud API is sending now: this sender is paused.' : 'This sender is sending again.');
  outboxSender = next;
}, () => {});

async function worker() {
  for (;;) {
    try {
      if (outboxSender === 'cloud') { await heartbeat('paused (Cloud API sends)'); await sleep(30000); continue; }
      if (today() !== sentDay) { sentDay = today(); sentToday = 0; }
      if (!waReady || !queue.size) { await sleep(5000); continue; }
      // Shop login codes and ERP test messages go first and ignore night
      // hours and the daily limit (a customer is waiting for them).
      const quiet = isQuiet(new Date(), cfg.quietStart, cfg.quietEnd), capped = sentToday >= cfg.dailyLimit;
      const entries = [...queue.entries()], tests = entries.filter(([, x]) => isUrgent(x));
      const pool = tests.length ? tests : (quiet || capped ? [] : entries);
      if (!pool.length) { await sleep(quiet || capped ? 15000 : 5000); continue; }
      const [id, m] = pool.sort((a, b) => sendRank(a[1]) - sendRank(b[1]) || String(a[1].createdAt).localeCompare(String(b[1].createdAt)))[0];
      const sent = await sendOne(id, m);
      await heartbeat();
      // A short pause after a login code, so the next waiting code is not held up.
      await sleep(sent ? (m.event === 'login_code' ? 2000 : gapMs(cfg.minGapSeconds, cfg.maxGapSeconds)) : 2000);
    } catch (e) { log('worker', e.message); await sleep(10000); }
  }
}

process.on('SIGINT', async () => { await heartbeat('offline'); process.exit(0); });
await connectWhatsApp();
worker();
