// WhatsApp orders on the unofficial connection (ERP → Settings → WhatsApp
// orders → connection "This sender"). Two jobs next to sending:
//   1. Customers' carts and messages → waInbox. The ERP turns a cart into an
//      order (WA-…) and queues the confirmation; anyone who just says hello
//      gets the welcome with the catalogue, at most once a day.
//   2. waCatalog (written by the ERP: products, prices, in / out of stock)
//      → this number's WhatsApp Business catalogue.
// Only while the ERP has this connection switched on (waStatus/orders.web).
// The number must be a WhatsApp Business app account for the catalogue.
import { collection, doc, onSnapshot, query, where, limit, setDoc, updateDoc, getDocs } from 'firebase/firestore';
import { ref as storageRef, uploadBytes } from 'firebase/storage';
import { downloadMediaMessage } from '@whiskeysockets/baileys';
import { incomingKind, senderDigits, catalogAction, catalogProduct, mediaOf } from './lib.js';

export function startOrders({ db, storage, getSock, isReady, cfg, log }) {
  let on = false;
  const factor = Number(cfg.catalogPriceFactor) || 1000;
  onSnapshot(doc(db, 'waStatus', 'orders'), (s) => {
    const next = !!(s.exists() && s.data().web);
    if (next !== on) log('WhatsApp orders:', next ? 'on (carts, messages and the catalogue)' : 'off');
    on = next;
  }, (e) => log('WhatsApp orders settings:', e.message));

  // ── 1. Carts and messages ──
  const waIdByProduct = new Map(); // WhatsApp product id → retailer id (SKU)
  async function retailerIds() {
    if (waIdByProduct.size) return waIdByProduct;
    for (const d of (await getDocs(query(collection(db, 'waCatalog'), where('removed', '==', false)))).docs) {
      if (d.data().webProductId) waIdByProduct.set(String(d.data().webProductId), d.data().retailerId || d.id);
    }
    return waIdByProduct;
  }

  async function onMessage(msg) {
    const kind = incomingKind(msg);
    // Text messages always reach the ERP inbox; carts only when WhatsApp orders are on.
    if (!kind || (kind === 'order' && !on)) return;
    const k = msg.key;
    const from = senderDigits(k);
    const base = { kind, from, jid: String(k.remoteJid || ''), name: String(msg.pushName || '').slice(0, 120), waId: String(k.id || ''), at: new Date().toISOString(), status: 'new' };
    if (kind === 'text') {
      const mm = msg.message || {};
      base.note = String(mm.conversation || (mm.extendedTextMessage && mm.extendedTextMessage.text) || (mm.imageMessage && mm.imageMessage.caption) || '').slice(0, 1000);
      // A photo or file: put it in Storage for the ERP inbox (up to 15 MB)
      const media = mediaOf(mm);
      if (media && storage) {
        try {
          if (media.size > 15 * 1024 * 1024) throw new Error('too big');
          const buf = await downloadMediaMessage(msg, 'buffer', {}, { reuploadRequest: getSock().updateMediaMessage });
          const path = `wa_media/${from || 'unknown'}/${String(k.id || Date.now()).replace(/[^A-Za-z0-9_-]/g, '')}.${media.ext}`;
          await uploadBytes(storageRef(storage, path), buf, { contentType: media.mime });
          Object.assign(base, { mediaPath: path, mime: media.mime, fileName: media.fileName, mediaType: media.type });
        } catch (e) {
          Object.assign(base, { mediaType: media.type, fileName: media.fileName, mediaError: String(e.message || e).slice(0, 120) });
          log('Could not save a WhatsApp file:', e.message);
        }
      }
    }
    if (kind === 'order') {
      const om = msg.message.orderMessage;
      try {
        const details = await getSock().getOrderDetails(om.orderId, om.token);
        const ids = await retailerIds();
        base.waId = String(om.orderId);
        base.note = String(om.message || '').slice(0, 300);
        base.lines = (details.products || []).map((p) => ({ retailerId: ids.get(String(p.id)) || '', waProductId: String(p.id), name: String(p.name || '').slice(0, 150), qty: Number(p.quantity) || 0 }));
      } catch (e) {
        log('Could not read a WhatsApp cart:', e.message);
        return;
      }
    }
    await setDoc(doc(db, 'waInbox', `${kind}_${base.waId || Date.now()}`.replace(/[^A-Za-z0-9_-]/g, '_')), base)
      .then(() => log('WhatsApp', kind, 'from', from || base.jid))
      .catch((e) => log('waInbox:', e.message));
  }

  // Called by index.js for every new socket (after each reconnect).
  function attach(sock) {
    sock.ev.on('messages.upsert', ({ messages, type }) => {
      if (type !== 'notify') return;
      for (const m of messages || []) onMessage(m).catch((e) => log('incoming message:', e.message));
    });
  }

  // ── 2. Catalogue ──
  const todo = new Map();
  onSnapshot(query(collection(db, 'waCatalog'), where('webDirty', '==', true), limit(200)), (snap) => {
    snap.docChanges().forEach((ch) => { if (ch.type === 'removed') todo.delete(ch.doc.id); else todo.set(ch.doc.id, ch.doc.data()); });
  }, (e) => log('Catalogue listener:', e.message));

  async function syncOne(id, item) {
    todo.delete(id);
    const ref = doc(db, 'waCatalog', id);
    const { action, why } = catalogAction(item);
    const sock = getSock();
    try {
      if (action === 'create') {
        const p = await sock.productCreate({ ...catalogProduct(item, factor), originCountryCode: undefined });
        await updateDoc(ref, { webProductId: String(p.id), webDirty: false, webSyncedAt: new Date().toISOString(), webError: '' });
        waIdByProduct.set(String(p.id), item.retailerId);
      } else if (action === 'update' || action === 'hide') {
        await sock.productUpdate(item.webProductId, catalogProduct(item, factor));
        await updateDoc(ref, { webDirty: false, webSyncedAt: new Date().toISOString(), webError: '' });
      } else if (action === 'delete') {
        await sock.productDelete([item.webProductId]);
        await updateDoc(ref, { webProductId: '', webDirty: false, webSyncedAt: new Date().toISOString(), webError: '' });
      } else {
        await updateDoc(ref, { webDirty: false, webError: why === 'not for sale' || why === 'removed' ? '' : why });
      }
      return action !== 'skip';
    } catch (e) {
      log('Catalogue', item.retailerId, action, '—', e.message);
      await updateDoc(ref, { webDirty: false, webError: e.message.slice(0, 300) }).catch(() => {});
      return false;
    }
  }
  // One change every few seconds, only while connected.
  setInterval(async () => {
    if (!on || !isReady() || !todo.size || syncOne.busy) return;
    syncOne.busy = true;
    try { const [id, item] = todo.entries().next().value; await syncOne(id, item); } finally { syncOne.busy = false; }
  }, 4000);

  return { attach };
}
