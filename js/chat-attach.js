// ═══════════════ CHAT ATTACHMENTS — photos, videos, documents, products ═══════════════
// Shared by Staff Chat (js/staff-chat.js, end-to-end encrypted files), Shop
// Chats in the Sales App (js/shop-chats.js) and the ERP portal
// (/vendor/chat-attach.js). Tested in tests/chat-attach.test.js.
//
// A shop chat message may carry, besides (or instead of) its text:
//   file: { url, name, type, size, kind }   kind = image | video | audio | doc
//   card: { type: 'product', id, name, imageUrl }   id = the shop's product id
//         { type: 'promotions' }                     the shop's Promotions page
// The same shapes are checked on the server (functions/shop-extras.js) and in
// the rules (firestore.rules, and the shop's own rules).
(function (root) {
  'use strict';

  const MB = 1024 * 1024;
  /** Largest file in a shop chat (customers and staff). */
  const SHOP_MAX = 20 * MB;
  /** Largest file in Staff Chat (encrypted, any kind). */
  const STAFF_MAX = 25 * MB;
  /** Photos bigger than this, or wider than MAX_SIDE, are made smaller before sending. */
  const SHRINK_OVER = 1.5 * MB;
  const MAX_SIDE = 2048;

  // What a shop chat accepts (the same list is in storage.rules and the shop's).
  const SHOP_TYPES = /^(image\/(jpeg|png|webp|gif|heic|heif)|video\/(mp4|quicktime|webm|3gpp)|audio\/(mpeg|mp4|aac|ogg|webm|wav|x-m4a)|application\/(pdf|zip|msword|vnd\.ms-excel|vnd\.ms-powerpoint|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))|text\/(plain|csv))$/;
  /** What the file picker offers in a shop chat. */
  const SHOP_ACCEPT = 'image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip';

  // Some phones give no type for a file: guess it from the name.
  const BY_EXT = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', heic: 'image/heic', heif: 'image/heif',
    mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp',
    mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', wav: 'audio/wav',
    pdf: 'application/pdf', zip: 'application/zip', doc: 'application/msword', xls: 'application/vnd.ms-excel', ppt: 'application/vnd.ms-powerpoint',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    txt: 'text/plain', csv: 'text/csv',
  };
  function typeOf(name, type) {
    const t = String(type || '').toLowerCase().trim();
    if (t && t !== 'application/octet-stream') return t;
    const ext = String(name || '').toLowerCase().split('.').pop();
    return BY_EXT[ext] || t || 'application/octet-stream';
  }

  /** image | video | audio | doc */
  function kindOf(type) {
    const t = String(type || '').toLowerCase();
    if (/^image\//.test(t)) return 'image';
    if (/^video\//.test(t)) return 'video';
    if (/^audio\//.test(t)) return 'audio';
    return 'doc';
  }

  const ICONS = { image: '🖼️', video: '🎬', audio: '🎵', doc: '📄' };
  function iconFor(type, name) {
    const t = typeOf(name, type);
    if (/pdf$/.test(t)) return '📕';
    if (/sheet|excel|csv/.test(t)) return '📊';
    if (/presentation|powerpoint/.test(t)) return '📽️';
    if (/zip/.test(t)) return '🗜️';
    return ICONS[kindOf(t)];
  }

  function sizeText(n) {
    const b = Math.max(0, Number(n) || 0);
    if (b < 1024) return `${b} B`;
    if (b < MB) return `${Math.round(b / 1024)} KB`;
    return `${(b / MB).toFixed(b < 10 * MB ? 1 : 0)} MB`;
  }

  /** A safe file name to show and download as (no paths, no control characters). */
  function cleanName(name) {
    const n = String(name || '').replace(/[\\/]/g, '_').replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim();
    return (n || 'file').slice(-120);
  }

  /** Why a file cannot go into a shop chat ('' when it can). */
  function shopProblem(file) {
    if (!file) return 'No file chosen.';
    const t = typeOf(file.name, file.type);
    if (!SHOP_TYPES.test(t)) return `"${cleanName(file.name)}" can't be sent here. Send photos, videos, voice notes, PDF, Word, Excel, PowerPoint, text or ZIP files.`;
    if (!(file.size > 0)) return 'That file is empty.';
    if (file.size > SHOP_MAX) return `"${cleanName(file.name)}" is ${sizeText(file.size)}. The most is ${sizeText(SHOP_MAX)}.`;
    return '';
  }
  /** Why a file cannot go into Staff Chat ('' when it can). Any kind is fine. */
  function staffProblem(file) {
    if (!file) return 'No file chosen.';
    if (!(file.size > 0)) return 'That file is empty.';
    if (file.size > STAFF_MAX) return `"${cleanName(file.name)}" is ${sizeText(file.size)}. The most is ${sizeText(STAFF_MAX)}.`;
    return '';
  }

  /** Only Firebase Storage download links are shown or followed. */
  const URL_RE = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[A-Za-z0-9._-]+\/o\/[^\s"'<>]+$/;
  const isFileUrl = (u) => typeof u === 'string' && u.length <= 2000 && URL_RE.test(u);
  const ID_RE = /^[A-Za-z0-9._-]{1,100}$/;

  /** A file description fit to store, or null. */
  function fileOf(f) {
    if (!f || typeof f !== 'object' || !isFileUrl(f.url)) return null;
    const type = typeOf(f.name, f.type);
    if (!SHOP_TYPES.test(type)) return null;
    const size = Math.floor(Number(f.size) || 0);
    if (!(size > 0 && size <= SHOP_MAX)) return null;
    return { url: f.url, name: cleanName(f.name), type, size, kind: kindOf(type) };
  }

  /** A product or Promotions card fit to store, or null. */
  function cardOf(c) {
    if (!c || typeof c !== 'object') return null;
    if (c.type === 'promotions') return { type: 'promotions' };
    if (c.type !== 'product' || !ID_RE.test(String(c.id || ''))) return null;
    const name = String(c.name || '').trim().slice(0, 200);
    if (!name) return null;
    const img = typeof c.imageUrl === 'string' && /^https:\/\//.test(c.imageUrl) && c.imageUrl.length <= 2000 ? c.imageUrl : '';
    return { type: 'product', id: String(c.id), name, imageUrl: img };
  }

  /** The line a chat list shows for a message. */
  function summary(m) {
    const t = String((m && m.text) || '').trim();
    if (t) return t.slice(0, 140);
    const f = m && m.file;
    if (f) return ({ image: '📷 Photo', video: '🎬 Video', audio: '🎵 Voice note' }[f.kind || kindOf(f.type)] || `📄 ${cleanName(f.name)}`).slice(0, 140);
    const c = m && m.card;
    if (c && c.type === 'product') return `🛒 ${c.name}`.slice(0, 140);
    if (c && c.type === 'promotions') return '🏷️ Promotions';
    return '';
  }

  /**
   * The shop's id for an ERP product (its upper-case SKU, or ERP-<id>).
   * The same as shopSku in functions/shop-sync.js (tests/chat-attach.test.js checks).
   */
  function shopId(p) {
    const sku = String((p && p.sku) || '').trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
    return (sku || ('ERP-' + String((p && p.id) || '').toUpperCase().replace(/[^A-Z0-9._-]/g, '-'))).slice(0, 100);
  }
  /** A card for an ERP product, as the shop shows it. */
  function productCard(p) {
    return cardOf({ type: 'product', id: shopId(p), name: p && p.name, imageUrl: p && p.photo });
  }

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  /** A file in a chat bubble (shop chats: by its download link). */
  function fileHtml(f) {
    const ok = fileOf(f);
    if (!ok) return '';
    const u = esc(ok.url), n = esc(ok.name);
    if (ok.kind === 'image') return `<a class="cha-img" href="${u}" target="_blank" rel="noopener" data-n="${n}" onclick="return !(window.ChatAttach&&ChatAttach.viewLink(this))"><img src="${u}" alt="${n}" loading="lazy"></a>`;
    if (ok.kind === 'video') return `<video class="cha-vid" src="${u}" controls preload="metadata"></video>`;
    if (ok.kind === 'audio') return `<audio class="cha-aud" src="${u}" controls preload="none"></audio>`;
    return `<a class="cha-doc" href="${u}" target="_blank" rel="noopener" download="${n}"><span class="cha-ico">${iconFor(ok.type, ok.name)}</span><span class="cha-dn"><b translate="no">${n}</b><small>${esc(sizeText(ok.size))}</small></span></a>`;
  }

  /** A product / Promotions card in a chat bubble. shopUrl: the shop's address, if known. */
  function cardHtml(c, shopUrl) {
    const ok = cardOf(c);
    if (!ok) return '';
    const base = /^https:\/\/[^\s"'<>]+$/.test(String(shopUrl || '')) ? String(shopUrl).replace(/\/+$/, '') : '';
    if (ok.type === 'promotions') {
      const inner = '<span class="cha-ico">🏷️</span><span class="cha-dn"><b>Promotions</b><small>Our current deals</small></span>';
      return base ? `<a class="cha-card" href="${esc(base)}/promotions" target="_blank" rel="noopener">${inner}</a>` : `<div class="cha-card">${inner}</div>`;
    }
    const img = ok.imageUrl ? `<img src="${esc(ok.imageUrl)}" alt="" loading="lazy">` : '<span class="cha-ico">🛒</span>';
    const inner = `${img}<span class="cha-dn"><b translate="no">${esc(ok.name)}</b><small>Product · ${esc(ok.id)}</small></span>`;
    return base ? `<a class="cha-card" href="${esc(base)}/product?id=${encodeURIComponent(ok.id)}" target="_blank" rel="noopener">${inner}</a>` : `<div class="cha-card">${inner}</div>`;
  }

  const CSS = `.cha-img img{display:block;max-width:240px;max-height:260px;border-radius:10px;margin:2px 0}
.cha-vid{display:block;max-width:260px;max-height:260px;border-radius:10px;margin:2px 0;background:#000}
.cha-aud{display:block;width:240px;max-width:100%;margin:2px 0}
.cha-doc,.cha-card{display:flex;align-items:center;gap:8px;padding:7px 9px;border-radius:10px;background:rgba(127,127,127,.14);color:inherit;text-decoration:none;margin:2px 0;max-width:260px}
.cha-card img{width:44px;height:44px;object-fit:cover;border-radius:8px;flex:none;background:#fff}
.cha-ico{font-size:22px;flex:none}.cha-dn{display:flex;flex-direction:column;min-width:0}
.cha-dn b{font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cha-dn small{font-size:11px;opacity:.75}
.cha-bar{display:flex;align-items:center;gap:8px;padding:6px 10px;border-top:1px solid var(--bdr);font-size:12px;color:var(--tx2)}
.cha-bar .cha-x{margin-left:auto}.cha-busy{opacity:.6;pointer-events:none}
.cha-pv{width:96px;height:96px;object-fit:cover;border-radius:10px;flex:none;background:#000;cursor:zoom-in}
.cha-pv-ico{font-size:22px;flex:none}.cha-bar .cha-pvtx{display:flex;flex-direction:column;gap:2px;min-width:0}
.cha-bar .cha-pvtx b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cha-zoom{position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.94);display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:calc(env(safe-area-inset-top,0px) + 64px) 10px calc(env(safe-area-inset-bottom,0px) + 24px)}
.cha-zoom img,.cha-zoom video{display:block;max-width:100%;max-height:100%;width:auto;height:auto;object-fit:contain;border-radius:8px}
.cha-zbtn{position:absolute;top:calc(env(safe-area-inset-top,0px) + 12px);width:44px;height:44px;border-radius:50%;border:0;background:rgba(255,255,255,.18);color:#fff;font-size:22px;line-height:44px;text-align:center;text-decoration:none;cursor:pointer;padding:0}
.cha-zx{right:12px}.cha-zsave{right:66px;font-size:20px}
.cha-menu{position:absolute;bottom:100%;left:0;margin-bottom:6px;background:var(--s1);border:1px solid var(--bdr);border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.25);padding:4px;z-index:20;min-width:190px}
.cha-menu button{display:flex;gap:8px;width:100%;padding:9px 10px;border:0;background:none;color:var(--tx);font-size:14px;text-align:left;border-radius:8px;cursor:pointer}
.cha-menu button:hover{background:var(--s2)}
.cha-pick{display:flex;flex-direction:column;gap:2px;max-height:50vh;overflow:auto}
.cha-pick .cha-card{max-width:none;cursor:pointer;background:none}.cha-pick .cha-card:hover{background:var(--s2)}`;
  function injectCss() {
    if (typeof document === 'undefined' || document.getElementById('chaCss')) return;
    const st = document.createElement('style');
    st.id = 'chaCss';
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  /** Lets the person choose a file; resolves with a File, or null. */
  function pickFile(accept) {
    return new Promise((resolve) => {
      const i = document.createElement('input');
      i.type = 'file';
      if (accept) i.accept = accept;
      i.style.display = 'none';
      i.onchange = () => { resolve((i.files && i.files[0]) || null); i.remove(); };
      // Closed without choosing: some browsers never fire change.
      window.addEventListener('focus', () => setTimeout(() => { if (!i.files || !i.files.length) { resolve(null); i.remove(); } }, 800), { once: true });
      document.body.appendChild(i);
      i.click();
    });
  }

  /**
   * A big photo made smaller (JPEG, longest side MAX_SIDE) before it is sent.
   * Anything else, or a browser that cannot, gets the file back as it was.
   */
  async function shrinkImage(file) {
    try {
      if (!file || !/^image\/(jpeg|png|webp)$/.test(typeOf(file.name, file.type)) || typeof createImageBitmap !== 'function') return file;
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
      if (scale === 1 && file.size <= SHRINK_OVER) { if (bmp.close) bmp.close(); return file; }
      const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
      const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.85));
      if (!blob || blob.size >= file.size) return file;
      const name = cleanName(file.name).replace(/\.[^.]+$/, '') + '.jpg';
      return new File([blob], name, { type: 'image/jpeg' });
    } catch (e) { return file; }
  }

  /** A random id for a stored file (letters and digits). */
  function fileId() {
    const a = new Uint8Array(15);
    (root.crypto || globalThis.crypto).getRandomValues(a);
    return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 24);
  }

  /**
   * A small menu above a button. items: [{ label, run }]. Tap outside closes it.
   */
  function menu(anchor, items) {
    injectCss();
    const host = anchor.parentElement;
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    const old = host.querySelector('.cha-menu');
    if (old) { old.remove(); return; }
    const m = document.createElement('div');
    m.className = 'cha-menu';
    m.innerHTML = items.map((it, i) => `<button type="button" data-i="${i}">${esc(it.label)}</button>`).join('');
    host.appendChild(m);
    const close = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('click', close, true); } };
    setTimeout(() => document.addEventListener('click', close, true), 0);
    m.querySelectorAll('button').forEach((b) => {
      b.onclick = () => { m.remove(); document.removeEventListener('click', close, true); items[+b.dataset.i].run(); };
    });
  }

  /**
   * Choose a product from a list; resolves with the product or null.
   * list: [{ id, name, sku, photo }] (or a Promise of it).
   */
  async function pickProduct(list, title) {
    injectCss();
    const all = ((await list) || []).filter((p) => p && p.id && p.name);
    return new Promise((resolve) => {
      const ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9000;display:flex;align-items:flex-start;justify-content:center;padding:16px';
      ov.innerHTML = `<div style="background:var(--s1);color:var(--tx);border:1px solid var(--bdr);border-radius:14px;padding:14px;width:100%;max-width:440px;max-height:calc(100vh - 32px);overflow:auto;display:flex;flex-direction:column;gap:8px">
        <div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(title || 'Send a product')}</b><button type="button" class="btn btn-ghost btn-sm" data-x>✕</button></div>
        <input class="finp" placeholder="Search by name or SKU" style="margin:0">
        <div class="cha-pick"></div></div>`;
      document.body.appendChild(ov);
      const done = (v) => { ov.remove(); resolve(v); };
      ov.onclick = (e) => { if (e.target === ov) done(null); };
      ov.querySelector('[data-x]').onclick = () => done(null);
      const q = ov.querySelector('input'), box = ov.querySelector('.cha-pick');
      const draw = () => {
        const t = q.value.trim().toLowerCase();
        const rows = all.filter((p) => !t || String(p.name).toLowerCase().includes(t) || String(p.sku || '').toLowerCase().includes(t)).slice(0, 60);
        box.innerHTML = rows.map((p) => `<div class="cha-card" data-id="${esc(p.id)}">${/^https:\/\//.test(String(p.photo || '')) ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : '<span class="cha-ico">🛒</span>'}
          <span class="cha-dn"><b translate="no">${esc(p.name)}</b><small>${esc(p.sku || '')}</small></span></div>`).join('')
          || '<div style="padding:12px;color:var(--tx3);font-size:13px">No products match.</div>';
        box.querySelectorAll('.cha-card').forEach((row) => { row.onclick = () => done(all.find((p) => String(p.id) === row.dataset.id) || null); });
      };
      q.oninput = draw;
      draw();
      setTimeout(() => q.focus(), 50);
    });
  }

  /**
   * Uploads a file for a shop chat and returns what the message stores.
   * st = { put(path, file, contentType), url(path) } (the app's Storage).
   */
  async function uploadShopFile(st, chatId, file) {
    const bad = shopProblem(file);
    if (bad) throw new Error(bad);
    const type = typeOf(file.name, file.type);
    const path = `shopChatFiles/${chatId}/${fileId()}`;
    await st.put(path, file, type);
    const url = await st.url(path);
    const f = fileOf({ url, name: file.name, type, size: file.size });
    if (!f) throw new Error('The file was saved but its link is not valid.');
    return f;
  }

  // ── Preview of a chosen file before it is sent ──
  // Photos and videos show as they will look; other files as an icon.
  // The local address is made once per file and freed with forgetPreview.
  function previewUrl(file) {
    if (!file || typeof URL === 'undefined' || !URL.createObjectURL) return '';
    const k = kindOf(file.type);
    if (k !== 'image' && k !== 'video') return '';
    if (!file.__chaUrl) { try { file.__chaUrl = URL.createObjectURL(file); } catch (e) { return ''; } }
    return file.__chaUrl;
  }
  function forgetPreview(file) {
    if (file && file.__chaUrl) { try { URL.revokeObjectURL(file.__chaUrl); } catch (e) { /* gone */ } file.__chaUrl = ''; }
  }
  const escA = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  /** The thumbnail (photo or video) or icon for the bar above the message box. */
  function previewHtml(file) {
    const url = previewUrl(file);
    if (!url) return `<span class="cha-pv-ico">${iconFor(file && file.type, file && file.name)}</span>`;
    return kindOf(file.type) === 'video'
      ? `<video class="cha-pv" src="${escA(url)}" muted playsinline preload="metadata"></video>`
      : `<img class="cha-pv" src="${escA(url)}" alt="${escA(file.name || 'photo')}">`;
  }

  // ── Full-screen viewer ─────────────────────────────────────────────
  // Photos and videos open inside the app, fitted to the screen. A new window
  // (target=_blank) has no way back in the Android app. Closes with ✕, a tap
  // beside the photo, Escape, or the back button (the app's back button
  // closes #photoViewer: js/ui.js, js/attendance.js closePhotoViewer).
  let _viewerHist = false;
  function closeViewer(fromHistory) {
    if (typeof document === 'undefined') return false;
    const el = document.getElementById('photoViewer');
    if (!el) return false;
    el.remove();
    document.removeEventListener('keydown', _viewerKey);
    // The app's back handlers (js/ui.js __backPhoto, index.html) skip the
    // back step this close makes, so the page behind stays.
    root.__photoClosedAt = Date.now();
    if (_viewerHist) { _viewerHist = false; if (!fromHistory) { try { history.back(); } catch (e) { /* ignore */ } } }
    return true;
  }
  function _viewerKey(e) { if (e.key === 'Escape') closeViewer(); }
  function _onPop() { if (_viewerHist) { _viewerHist = false; closeViewer(true); } }

  /** Opens a photo or video full screen, fitted. kind: 'image' | 'video'. */
  function viewMedia(url, kind, name) {
    if (!url || typeof document === 'undefined') return false;
    closeViewer();
    const el = document.createElement('div');
    el.id = 'photoViewer';
    el.className = 'cha-zoom';
    const media = kind === 'video'
      ? `<video src="${escA(url)}" controls autoplay playsinline></video>`
      : `<img src="${escA(url)}" alt="${escA(name || '')}">`;
    const save = kind === 'video' ? '' : `<a class="cha-zbtn cha-zsave" href="${escA(url)}" download="${escA(name || 'photo.jpg')}" aria-label="Save">⬇</a>`;
    el.innerHTML = `${media}<button type="button" class="cha-zbtn cha-zx" aria-label="Close">✕</button>${save}`;
    el.querySelector('.cha-zx').onclick = (e) => { e.stopPropagation(); closeViewer(); };
    el.onclick = (e) => { if (e.target === el) closeViewer(); };
    document.body.appendChild(el);
    document.addEventListener('keydown', _viewerKey);
    // In a browser the back button closes the photo, not the page.
    const native = root.Capacitor && root.Capacitor.isNativePlatform && root.Capacitor.isNativePlatform();
    if (!native && root.history && root.history.pushState) {
      try {
        root.history.pushState({ chaViewer: 1 }, '');
        _viewerHist = true;
        root.removeEventListener('popstate', _onPop);
        root.addEventListener('popstate', _onPop);
      } catch (e) { /* ignore */ }
    }
    return true;
  }

  /** A photo link in a chat bubble: opens in the viewer (onclick returns false). */
  function viewLink(a) {
    return !!(a && a.href && viewMedia(a.href, 'image', a.getAttribute('data-n') || ''));
  }

  /** Full-size look at a chosen file before sending. */
  function zoomPreview(file) {
    const url = previewUrl(file);
    if (!url) return;
    viewMedia(url, kindOf(file.type) === 'video' ? 'video' : 'image', file.name);
  }

  const api = {
    previewUrl, previewHtml, forgetPreview, zoomPreview, viewMedia, viewLink, closeViewer,
    menu, pickProduct, uploadShopFile,
    SHOP_MAX, STAFF_MAX, SHRINK_OVER, MAX_SIDE, SHOP_TYPES, SHOP_ACCEPT,
    typeOf, kindOf, iconFor, sizeText, cleanName, shopProblem, staffProblem, isFileUrl,
    fileOf, cardOf, summary, shopId, productCard, esc, fileHtml, cardHtml, injectCss, pickFile, shrinkImage, fileId,
  };
  root.ChatAttach = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
