// ═══════════════ SHOP CHATS (Sales App) ═══════════════
// The online shop's "Chat with us" messages, for the Admin, Regional
// Managers and the Owner — the same people who get the "new shop chat"
// notification. The ERP's shop pull copies each chat into shopChats; a reply
// written here goes to shopChats/{id}/messages and the ERP's shopChatReply
// sends it back to the customer on the shop. Lists and messages update live.
(function () {
  'use strict';
  let _listUnsub = null, _chatUnsubs = [], _openId = '', _pending = null, _sending = false;
  const A = () => window.ChatAttach;
  const F = () => window.__SF;
  const stopChat = () => { _chatUnsubs.forEach((u) => { try { u(); } catch (e) { /* gone */ } }); _chatUnsubs = []; };
  // Local date and time (the app's own helpers); the raw text if unreadable.
  const when = (iso) => {
    const d = new Date(iso || '');
    if (!iso || isNaN(d)) return String(iso || '').replace('T', ' ').slice(0, 16);
    return typeof fmtD === 'function' ? `${fmtD(d)} ${fmtT(d)}` : d.toLocaleString();
  };
  const esc = (s) => (typeof escH === 'function' ? escH(s) : String(s ?? ''));

  /** Who may read and answer shop chats (matches firestore.rules shopChats). */
  function canShopChat() {
    return !!(CU && ['admin', 'sub_admin', 'super_admin', 'owner'].includes(CU.role));
  }

  function setBadge(n) {
    const b = document.getElementById('shopChatBadge');
    if (b) { b.textContent = n; b.style.display = n ? '' : 'none'; }
    // The home tile's badge, if the home screen is drawn
    const tile = document.querySelector('.home-tile[data-page="shopChats"]');
    if (tile) {
      let tb = tile.querySelector('.home-tile-badge');
      if (n && !tb) { tb = document.createElement('div'); tb.className = 'home-tile-badge'; tile.appendChild(tb); }
      if (tb) { if (n) tb.textContent = n; else tb.remove(); }
    }
  }

  function loadShopChats(openId) {
    const list = document.getElementById('scList');
    if (!list || !canShopChat()) return;
    if (!_listUnsub) {
      const f = F();
      _listUnsub = f.onSnapshot(
        f.query(rootCol('shopChats'), f.orderBy('syncedAt', 'desc'), f.limit(100)),
        (snap) => {
          const el = document.getElementById('scList');
          setBadge(snap.docs.filter((d) => d.data().staffUnread).length);
          if (!el) return;
          el.innerHTML = snap.docs.map((d) => {
            const c = d.data();
            return `<div class="sc-row${d.id === _openId ? ' on' : ''}" data-id="${esc(d.id)}" onclick="openShopChat('${esc(d.id)}')">
              <div style="display:flex;justify-content:space-between;gap:8px">
                <strong translate="no" style="font-size:13px">${esc(c.name || 'Customer')}</strong>
                ${c.staffUnread ? '<span class="sc-dot"></span>' : ''}
              </div>
              <div style="font-size:12px;color:var(--tx2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" translate="no">${c.lastFrom === 'staff' ? '↩ ' : ''}${esc(c.lastText || '')}</div>
              <div style="font-size:10px;color:var(--tx3)">${esc(when(c.lastAt || c.syncedAt))}${c.status === 'closed' ? ' · closed' : ''}</div>
            </div>`;
          }).join('') || '<div style="color:var(--tx3);padding:16px;font-size:13px">No shop chats yet.</div>';
        },
        (e) => {
          const el = document.getElementById('scList');
          if (el) el.innerHTML = `<div style="color:var(--red);padding:16px;font-size:13px">Could not load chats: ${esc(e.message)}</div>`;
          _listUnsub = null;
        });
    }
    if (openId) openShopChat(openId);
  }

  function openShopChat(id) {
    if (!id) return;
    _openId = id;
    stopChat();
    const page = document.getElementById('pageShopChats');
    if (page) page.classList.add('sc-chatting');
    document.querySelectorAll('#scList .sc-row').forEach((r) => r.classList.toggle('on', r.dataset.id === id));
    const pane = document.getElementById('scPane');
    if (!pane) return;
    pane.innerHTML = `<div id="scHead" class="sc-head"></div>
      <div id="scMsgs" class="sc-msgs"><div style="color:var(--tx3);font-size:13px">Loading…</div></div>
      <div id="scPending"></div>
      <div class="sc-send">
        <div style="position:relative"><button class="btn btn-ghost" id="scAttach" title="Send a photo, file or product" onclick="shopChatAttach(this)">📎</button></div>
        <textarea id="scReply" class="finp" rows="2" maxlength="1000" placeholder="Type your reply…" style="flex:1;resize:none"
          onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();sendShopChat()}"></textarea>
        <button class="btn btn-primary" onclick="sendShopChat()">Send</button>
      </div>`;
    _pending = null;
    if (A()) A().injectCss();
    const f = F();
    _chatUnsubs.push(f.onSnapshot(rootDocRef('shopChats', id), (d) => {
      const c = d.data() || {};
      const wa = String(c.phone || '').replace(/\D/g, '');
      const h = document.getElementById('scHead');
      if (h) h.innerHTML = `<button class="btn btn-ghost btn-sm sc-back" onclick="closeShopChat()">←</button>
        <div style="min-width:0;flex:1"><strong translate="no">${esc(c.name || 'Customer')}</strong>
        <div translate="no" style="font-size:11px;color:var(--tx3)">${esc(c.phone || '')}${c.loggedIn ? ' · logged in' : ''}</div></div>
        ${wa.length >= 8 ? `<a class="btn btn-ghost btn-sm" target="_blank" rel="noopener" href="https://wa.me/${wa}">WhatsApp</a>` : ''}`;
      if (c.staffUnread) f.updateDoc(d.ref, { staffUnread: false, erpReadAt: new Date().toISOString() }).catch(() => {});
    }));
    _chatUnsubs.push(f.onSnapshot(f.query(f.collection(db(), 'shopChats', id, 'messages'), f.orderBy('at', 'asc')), (snap) => {
      const box = document.getElementById('scMsgs');
      if (!box) return;
      box.innerHTML = snap.docs.map((d) => {
        const m = d.data(); const mine = m.from === 'staff';
        return `<div style="display:flex;${mine ? 'justify-content:flex-end' : ''};margin-bottom:6px">
          <div class="sc-bub${mine ? ' mine' : ''}">${A() ? A().fileHtml(m.file) + A().cardHtml(m.card) : ''}${m.text ? `<span translate="no" style="white-space:pre-wrap">${esc(m.text)}</span>` : ''}
          <div style="font-size:10px;opacity:.75;margin-top:2px">${mine && m.by ? esc(m.by) + ' · ' : ''}${esc(when(m.at))}${m.error ? ' · ⚠️ ' + esc(m.error) : ''}</div></div></div>`;
      }).join('') || '<div style="color:var(--tx3);font-size:13px">No messages.</div>';
      box.scrollTop = box.scrollHeight;
    }));
  }

  function closeShopChat() {
    stopChat();
    _openId = '';
    const page = document.getElementById('pageShopChats');
    if (page) page.classList.remove('sc-chatting');
    document.querySelectorAll('#scList .sc-row').forEach((r) => r.classList.remove('on'));
    const pane = document.getElementById('scPane');
    if (pane) pane.innerHTML = '<div style="margin:auto;color:var(--tx3);font-size:13px">Choose a chat.</div>';
  }

  // A reply: text, and/or a file (uploaded here, shopChatFiles/) or a product
  // card. The ERP's shopChatReply sends it to the customer on the shop.
  async function _post(extra) {
    const t = document.getElementById('scReply');
    const text = (t?.value || '').trim();
    const f = F();
    await f.addDoc(f.collection(db(), 'shopChats', _openId, 'messages'), {
      from: 'staff', text: text.slice(0, 1000), by: String(CU?.name || CU?.email || 'Staff').slice(0, 80),
      byUid: CU.uid, at: new Date().toISOString(), ...extra,
    });
    if (t) t.value = '';
  }

  async function sendShopChat() {
    const t = document.getElementById('scReply');
    const text = (t?.value || '').trim();
    if ((!text && !_pending) || !_openId || _sending) return;
    _sending = true;
    try {
      let extra = {};
      if (_pending) {
        _drawPending('Uploading…');
        const f = F();
        const file = await A().uploadShopFile({
          put: (path, blob, type) => f.uploadBytes(f.storageRef(f.storage, path), blob, { contentType: type }),
          url: (path) => f.getDownloadURL(f.storageRef(f.storage, path)),
        }, _openId, _pending);
        extra = { file };
      }
      await _post(extra);
      if (_pending) A().forgetPreview(_pending);
      _pending = null;
      _drawPending();
    } catch (e) { showToast('Could not send: ' + e.message, 'error'); _drawPending(); }
    finally { _sending = false; }
  }

  function _drawPending(note) {
    const box = document.getElementById('scPending');
    if (!box) return;
    if (!_pending || !A()) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="cha-bar${note ? ' cha-busy' : ''}">${A().previewHtml(_pending)}<span class="cha-pvtx"><b translate="no">${esc(_pending.name)}</b><span>${esc(A().sizeText(_pending.size))}${note ? ' · ' + esc(note) : ' · add a message, then Send'}</span></span>
      <button class="btn btn-ghost btn-sm cha-x" onclick="shopChatClearFile()">✕</button></div>`;
    const pv = box.querySelector('.cha-pv');
    if (pv) { const f = _pending; pv.onclick = () => A().zoomPreview(f); }
  }

  async function _chooseFile(accept) {
    let file = await A().pickFile(accept);
    if (!file) return;
    file = await A().shrinkImage(file);
    const bad = A().shopProblem(file);
    if (bad) { showToast(bad, 'error'); return; }
    if (_pending) A().forgetPreview(_pending);
    _pending = file;
    _drawPending();
    document.getElementById('scReply')?.focus();
  }

  /** 📎: a photo or video, a document, a product or the Promotions page. */
  function shopChatAttach(btn) {
    if (!A() || !_openId) return;
    A().menu(btn, [
      { label: '📷 Photo or video', run: () => _chooseFile('image/*,video/*') },
      { label: '📄 Document', run: () => _chooseFile(A().SHOP_ACCEPT) },
      { label: '🛒 Product', run: async () => {
        const p = await A().pickProduct((typeof allProducts !== 'undefined' ? allProducts : []).filter((x) => x.status !== 'inactive'));
        if (!p) return;
        try { await _post({ card: A().productCard(p) }); } catch (e) { showToast('Could not send: ' + e.message, 'error'); }
      } },
      { label: '🏷️ Promotions page', run: async () => {
        try { await _post({ card: { type: 'promotions' } }); } catch (e) { showToast('Could not send: ' + e.message, 'error'); }
      } },
    ]);
  }
  function shopChatClearFile() { if (A()) A().forgetPreview(_pending); _pending = null; _drawPending(); }

  // Unread count on the home tile from the start, for the people who answer.
  function watchShopChatBadge() { if (canShopChat() && document.getElementById('scList')) loadShopChats(); }

  Object.assign(window, { canShopChat, loadShopChats, openShopChat, closeShopChat, sendShopChat, watchShopChatBadge, shopChatAttach, shopChatClearFile });
})();
