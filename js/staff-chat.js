// ═══════════════ STAFF CHAT — the screens ═══════════════
// Private and group chats between staff, end-to-end encrypted
// (js/staff-chat-core.js, js/staff-chat-crypto.js). The same screens run in
// the Sales App (page "Staff Chat") and the ERP portal (/vendor/staff-chat.js).
//
//   StaffChatUI.watch(ctx, onUnread)  live unread count (from sign-in)
//   StaffChatUI.mount(el, ctx, opts)  draw the chat into el
//   StaffChatUI.open(chatId)          open one chat (a notification tap)
//   StaffChatUI.idbKeyStore()         where this device keeps its private key
(function (root) {
  'use strict';
  const Core = () => root.StaffChatCore;
  const A = () => root.ChatAttach;
  // Photos up to this size open by themselves in the chat; bigger ones on a tap.
  const AUTO_IMG = 8 * 1024 * 1024;
  const S = {
    ctx: null, el: null, opts: {}, dir: {}, dirLoaded: false, chats: [], chatsLoaded: false,
    unsubDir: null, unsubChats: null, unsubMsgs: null, openId: '', msgs: [], texts: new Map(),
    state: '', search: '', onUnread: [], pendingOpen: '', healing: new Set(),
    people: {}, unsubPeople: null, askedPeople: false,
    files: new Map(), pending: null, sending: false, stamps: new Map(),
  };
  // A message's version: an edit or a delete changes it, so it is opened again.
  const stamp = (m) => (m.deleted ? 'deleted' : String(m.iv || ''));

  const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const $ = (sel) => (S.el ? S.el.querySelector(sel) : null);
  const toast = (m, t) => (S.opts.toast ? S.opts.toast(m, t) : console.log('[StaffChat]', m));
  const me = () => (S.ctx ? S.ctx.me : {});
  const roleLabel = (r) => (root.StaffRoles && typeof root.StaffRoles.label === 'function' ? root.StaffRoles.label(r) : String(r || '').replace(/_/g, ' '));
  const nameOf = (uid, chat) => (S.dir[uid] && S.dir[uid].name) || (chat && chat.memberNames && chat.memberNames[uid]) || 'Staff';
  const initials = (n) => String(n || '?').trim().split(/\s+/).slice(0, 2).map((w) => w[0] || '').join('').toUpperCase() || '?';
  const tms = (t) => Core().ms(t);

  function when(t) {
    const ms = tms(t);
    if (!ms) return '';
    const d = new Date(ms), now = new Date();
    const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === now.toDateString()) return hm;
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' ' + hm;
  }
  const dayOf = (t) => { const ms = tms(t); return ms ? new Date(ms).toDateString() : ''; };
  const dayLabel = (t) => {
    const d = new Date(tms(t)), now = new Date();
    if (d.toDateString() === now.toDateString()) return 'Today';
    if (d.toDateString() === new Date(now - 864e5).toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  };

  // ── Where this device keeps the private key (IndexedDB; memory if blocked) ──
  function idbKeyStore() {
    const mem = new Map();
    let dbp = null;
    const open = () => (dbp = dbp || new Promise((res) => {
      try {
        const r = indexedDB.open('stfm-staffchat', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('keys');
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      } catch (e) { res(null); }
    }));
    const tx = async (mode, fn) => {
      const db = await open();
      if (!db) return undefined;
      return new Promise((res) => {
        try {
          const t = db.transaction('keys', mode);
          const req = fn(t.objectStore('keys'));
          t.oncomplete = () => res(req && req.result);
          t.onerror = t.onabort = () => res(undefined);
        } catch (e) { res(undefined); }
      });
    };
    return {
      get: async (uid) => (await tx('readonly', (s) => s.get(uid))) || mem.get(uid) || null,
      set: async (uid, v) => { mem.set(uid, v); await tx('readwrite', (s) => s.put(v, uid)); },
      del: async (uid) => { mem.delete(uid); await tx('readwrite', (s) => s.delete(uid)); },
    };
  }

  // ── Live data: the staff list and my chats ──
  function watch(ctx, onUnread) {
    if (typeof onUnread === 'function' && !S.onUnread.includes(onUnread)) S.onUnread.push(onUnread);
    if (S.ctx && S.ctx.me.uid === ctx.me.uid && S.unsubChats) return;
    stopAll();
    S.ctx = ctx;
    const { fs, db } = ctx;
    S.unsubDir = fs.onSnapshot(fs.collection(db, 'chatKeys'), (snap) => {
      S.dir = Object.fromEntries(snap.docs.map((d) => [d.id, d.data({ serverTimestamps: 'estimate' })]));
      S.dirLoaded = true;
      healAll();
      if (typeof S.redrawPicker === 'function') S.redrawPicker();
      if (S.el && S.state === 'ready') { renderList(); if (S.openId) renderHead(); }
    }, () => { S.dirLoaded = true; });
    // Every active staff member (also those not set up yet), kept by the server.
    S.unsubPeople = fs.onSnapshot(fs.doc(db, 'staffDirectory', 'all'), (snap) => {
      const d = snap.exists() ? snap.data({ serverTimestamps: 'estimate' }) : null;
      S.people = (d && d.people) || {};
      const old = !d || !d.updatedAt || Date.now() - tms(d.updatedAt) > 6 * 3600 * 1000;
      if (old && !S.askedPeople) { S.askedPeople = true; Core().requestDirectory(ctx).catch(() => {}); }
      if (typeof S.redrawPicker === 'function') S.redrawPicker();
    }, () => {});
    S.unsubChats = fs.onSnapshot(fs.query(fs.collection(db, 'staffChats'), fs.where('members', 'array-contains', ctx.me.uid)), (snap) => {
      S.chats = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) }))
        .sort((a, b) => tms(b.lastAt) - tms(a.lastAt));
      S.chatsLoaded = true;
      const n = S.chats.filter((c) => Core().isUnread(c, ctx.me.uid) && c.id !== visibleOpenId()).length;
      S.onUnread.forEach((f) => { try { f(n); } catch (e) { /* screen gone */ } });
      healAll();
      if (S.el && S.state === 'ready') {
        renderList();
        if (S.openId) {
          if (!S.chats.some((c) => c.id === S.openId)) { closeChat(); toast('You are no longer in that chat.', 'warn'); }
          else { renderHead(); rerenderMsgs(); }
        }
      }
    }, (e) => console.warn('[StaffChat] chats', e.message));
  }
  function stopAll() {
    [S.unsubDir, S.unsubChats, S.unsubMsgs, S.unsubPeople].forEach((u) => { try { if (u) u(); } catch (e) { /* gone */ } });
    S.unsubDir = S.unsubChats = S.unsubMsgs = S.unsubPeople = null;
    S.people = {}; S.askedPeople = false;
    S.dir = {}; S.chats = []; S.texts.clear(); S.openId = ''; S.dirLoaded = S.chatsLoaded = false;
    forgetFiles();
  }
  function forgetFiles() {
    for (const v of S.files.values()) if (v && v.url) { try { URL.revokeObjectURL(v.url); } catch (e) { /* gone */ } }
    S.files.clear();
    S.pending = null;
  }
  // The chat on screen right now (counts as read).
  const visibleOpenId = () => (S.el && S.el.isConnected && S.openId && document.visibilityState !== 'hidden' ? S.openId : '');

  // Someone has a new key or no copy of a chat's key: give them one.
  async function healAll() {
    if (!S.dirLoaded || !S.chatsLoaded || S.state !== 'ready') return;
    const uid = me().uid;
    for (const c of S.chats) {
      const have = (c.locks && c.locks['v' + c.kv]) || {};
      if (!have[uid] || S.healing.has(c.id)) continue;
      const needs = (c.members || []).some((u) => S.dir[u] && (!have[u] || have[u].fp !== S.dir[u].fp));
      if (!needs) continue;
      S.healing.add(c.id);
      Core().heal(S.ctx, c, S.dir).catch((e) => console.warn('[StaffChat] heal', e.message)).finally(() => S.healing.delete(c.id));
    }
  }

  // ── Mount ──
  async function mount(el, ctx, opts) {
    S.opts = opts || {};
    watch(ctx);
    S.el = el;
    injectCss();
    el.innerHTML = '<div class="stc-wait">Loading…</div>';
    try { S.state = await Core().identityState(ctx); } catch (e) {
      el.innerHTML = `<div class="stc-wait">Could not open the chat: ${esc(e.message)}</div>`;
      return;
    }
    if (S.el !== el) return;
    if (S.state === 'ready') return showMain();
    showGate(S.state);
  }

  function showGate(state, reset) {
    const el = S.el;
    const isNew = state === 'new';
    el.innerHTML = `<div class="stc-gate">
      <div class="stc-lock">🔒</div>
      <h3>${isNew ? (reset ? 'Choose a new chat PIN' : 'Set your chat PIN') : 'Enter your chat PIN'}</h3>
      <p>${isNew
        ? 'Staff chat is end-to-end encrypted: only the people in a chat can read it — not the admin, not the server. Your PIN locks your key so you can use chat on a new phone. <b>Remember it.</b>'
        : 'Your chat key is locked on this phone. Enter the PIN you chose to unlock your messages.'}</p>
      <input id="stcPin" class="finp" type="password" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="6–12 digits">
      ${isNew ? '<input id="stcPin2" class="finp" type="password" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="Type it again">' : ''}
      <button id="stcGo" class="btn btn-primary">${isNew ? 'Start chatting' : 'Unlock'}</button>
      <div id="stcGateMsg" class="stc-err"></div>
      ${isNew ? '' : '<button id="stcForgot" class="stc-link">Forgot your PIN?</button>'}
    </div>`;
    const go = $('#stcGo'), msg = $('#stcGateMsg');
    const run = async () => {
      const pin = $('#stcPin').value.trim();
      msg.textContent = '';
      if (!/^\d{6,12}$/.test(pin)) { msg.textContent = 'The PIN is 6 to 12 digits.'; return; }
      if (isNew && pin !== $('#stcPin2').value.trim()) { msg.textContent = 'The two PINs are not the same.'; return; }
      go.disabled = true; go.textContent = isNew ? 'Making your key…' : 'Unlocking…';
      try {
        if (isNew) await Core().setupIdentity(S.ctx, pin);
        else await Core().restoreIdentity(S.ctx, pin);
        S.state = 'ready';
        showMain();
      } catch (e) {
        go.disabled = false; go.textContent = isNew ? 'Start chatting' : 'Unlock';
        msg.textContent = e.message === 'WRONG_PIN' ? 'Wrong PIN. Try again.' : 'Could not save: ' + e.message;
      }
    };
    go.onclick = run;
    el.querySelectorAll('input').forEach((i) => { i.onkeydown = (e) => { if (e.key === 'Enter') run(); }; });
    const f = $('#stcForgot');
    if (f) f.onclick = () => {
      if (!confirm('Start with a new key?\n\nMessages sent to you until now can no longer be opened — on any phone. New messages work as soon as someone in each chat opens it.')) return;
      showGate('new', true);
    };
    setTimeout(() => { const i = $('#stcPin'); if (i) i.focus(); }, 50);
  }

  // ── Main screen ──
  function showMain() {
    const mgr = Core().canManageGroups(me().role);
    S.el.innerHTML = `<div class="stc">
      <div class="stc-side">
        <div class="stc-tools">
          <input id="stcSearch" class="finp" placeholder="Search chats" value="${esc(S.search)}">
          <button class="btn btn-primary btn-sm" id="stcNew" title="New private chat">✏️ New</button>
          ${mgr ? '<button class="btn btn-ghost btn-sm" id="stcNewGroup" title="New group">👥</button>' : ''}
          <button class="btn btn-ghost btn-sm" id="stcSettings" title="Chat settings">⚙️</button>
        </div>
        <div class="stc-e2e">🔒 End-to-end encrypted</div>
        <div class="stc-rows" id="stcRows"></div>
      </div>
      <div class="stc-pane" id="stcPane"><div class="stc-empty">Choose a chat, or tap ✏️ New.</div></div>
      <div class="stc-modal" id="stcModal" hidden></div>
    </div>`;
    $('#stcSearch').oninput = (e) => { S.search = e.target.value; renderList(); };
    $('#stcNew').onclick = () => pickPeople({ title: 'New private chat', single: true });
    if (mgr) $('#stcNewGroup').onclick = () => pickPeople({ title: 'New group', group: true });
    $('#stcSettings').onclick = showSettings;
    renderList();
    healAll();
    Core().refreshProfile(S.ctx, S.dir[me().uid]).catch(() => {});
    const want = S.pendingOpen || S.openId;
    S.pendingOpen = '';
    S.openId = '';
    if (want) openChat(want);
  }

  function renderList() {
    const box = $('#stcRows');
    if (!box) return;
    const uid = me().uid, q = S.search.trim().toLowerCase();
    const rows = S.chats.filter((c) => !q || Core().title(c, uid).toLowerCase().includes(q));
    box.innerHTML = rows.map((c) => {
      const t = Core().title(c, uid);
      const other = c.type === 'dm' ? (c.members || []).find((u) => u !== uid) : '';
      const name = c.type === 'dm' ? nameOf(other, c) : t;
      const unread = Core().isUnread(c, uid) && c.id !== S.openId;
      const last = c.lastBy ? `${c.lastBy === uid ? 'You' : esc(nameOf(c.lastBy, c).split(' ')[0])}: 🔒 message` : (c.type === 'group' ? `${(c.members || []).length} people` : 'New chat');
      return `<div class="stc-row${c.id === S.openId ? ' on' : ''}" data-id="${esc(c.id)}">
        <div class="stc-av${c.type === 'group' ? ' grp' : ''}">${c.type === 'group' ? '👥' : esc(initials(name))}</div>
        <div class="stc-rmain"><div class="stc-rtop"><b translate="no">${esc(name)}</b><span>${esc(when(c.lastAt))}</span></div>
        <div class="stc-rsub">${last}${unread ? '<i class="stc-dot"></i>' : ''}</div></div></div>`;
    }).join('') || `<div class="stc-empty">${S.chatsLoaded ? (q ? 'No chats match.' : 'No chats yet. Tap ✏️ New to start one.') : 'Loading…'}</div>`;
    box.querySelectorAll('.stc-row').forEach((r) => { r.onclick = () => openChat(r.dataset.id); });
  }

  // ── One chat ──
  function openChat(id) {
    if (!S.el || S.state !== 'ready') { S.pendingOpen = id; return; }
    const chat = S.chats.find((c) => c.id === id);
    if (!chat) {
      if (!S.chatsLoaded) { S.pendingOpen = id; return; }
      // Just made: wait for it to arrive in the list.
      S.pendingOpen = id;
      setTimeout(() => { if (S.pendingOpen === id && S.chats.some((c) => c.id === id)) { S.pendingOpen = ''; openChat(id); } }, 600);
      return;
    }
    if (S.unsubMsgs) { try { S.unsubMsgs(); } catch (e) { /* gone */ } S.unsubMsgs = null; }
    S.openId = id; S.msgs = [];
    const wrap = S.el.querySelector('.stc');
    if (wrap) wrap.classList.add('chatting');
    renderList();
    const pane = $('#stcPane');
    pane.innerHTML = `<div class="stc-head" id="stcHead"></div>
      <div class="stc-msgs" id="stcMsgs"><div class="stc-empty">Loading…</div></div>
      <div id="stcPending"></div>
      <div class="stc-send">
        <div class="stc-attach"><button class="btn btn-ghost" id="stcAttach" title="Send a photo, file or product">📎</button></div>
        <textarea id="stcText" class="finp" rows="1" maxlength="${Core().MAX_TEXT}" placeholder="Message"></textarea>
        <button class="btn btn-primary" id="stcSendBtn" title="Send">➤</button>
      </div>`;
    renderHead();
    const ta = $('#stcText');
    ta.oninput = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; };
    ta.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send(); } };
    $('#stcSendBtn').onclick = send;
    $('#stcAttach').onclick = attachMenu;
    S.pending = null;
    if (A()) A().injectCss();
    const { fs, db } = S.ctx;
    S.unsubMsgs = fs.onSnapshot(fs.query(fs.collection(db, 'staffChats', id, 'messages'), fs.orderBy('at', 'desc'), fs.limit(200)), (snap) => {
      if (S.openId !== id) return;
      S.msgs = snap.docs.map((d) => ({ id: d.id, ...d.data({ serverTimestamps: 'estimate' }) })).reverse();
      rerenderMsgs();
      decryptPending(id);
      const c = S.chats.find((x) => x.id === id);
      if (c && Core().isUnread(c, me().uid) && document.visibilityState !== 'hidden') Core().markRead(S.ctx, c).catch(() => {});
    }, (e) => { const b = $('#stcMsgs'); if (b) b.innerHTML = `<div class="stc-empty">Could not load: ${esc(e.message)}</div>`; });
    if (Core().isUnread(chat, me().uid)) Core().markRead(S.ctx, chat).catch(() => {});
  }

  function closeChat() {
    S.pending = null;
    if (S.unsubMsgs) { try { S.unsubMsgs(); } catch (e) { /* gone */ } S.unsubMsgs = null; }
    S.openId = '';
    const wrap = S.el && S.el.querySelector('.stc');
    if (wrap) wrap.classList.remove('chatting');
    const pane = $('#stcPane');
    if (pane) pane.innerHTML = '<div class="stc-empty">Choose a chat, or tap ✏️ New.</div>';
    renderList();
  }

  function renderHead() {
    const h = $('#stcHead');
    const c = S.chats.find((x) => x.id === S.openId);
    if (!h || !c) return;
    const uid = me().uid;
    const other = c.type === 'dm' ? (c.members || []).find((u) => u !== uid) : '';
    const name = c.type === 'dm' ? nameOf(other, c) : Core().title(c, uid);
    const sub = c.type === 'dm' ? roleLabel(S.dir[other] && S.dir[other].role) : (c.members || []).map((u) => (u === uid ? 'You' : nameOf(u, c).split(' ')[0])).join(', ');
    h.innerHTML = `<button class="btn btn-ghost btn-sm stc-back" id="stcBack">←</button>
      <div class="stc-av${c.type === 'group' ? ' grp' : ''}">${c.type === 'group' ? '👥' : esc(initials(name))}</div>
      <div class="stc-htxt"><b translate="no">${esc(name)}</b><span translate="no">🔒 ${esc(sub)}</span></div>
      <button class="btn btn-ghost btn-sm" id="stcInfo" title="Details">ℹ️</button>`;
    $('#stcBack').onclick = closeChat;
    $('#stcInfo').onclick = showInfo;
  }

  async function decryptPending(id) {
    const c = S.chats.find((x) => x.id === id);
    if (!c) return;
    let changed = false;
    for (const m of S.msgs) {
      if (S.texts.has(m.id) && S.stamps.get(m.id) === stamp(m)) continue;
      const b = await Core().readBody(S.ctx, c, m);
      S.texts.set(m.id, b); S.stamps.set(m.id, stamp(m));
      if (b && b.f && isImage(b.f) && b.f.s <= AUTO_IMG) loadFile(c, m.id, b.f);
      changed = true;
    }
    if (changed && S.openId === id) rerenderMsgs();
  }

  function rerenderMsgs() {
    const box = $('#stcMsgs');
    const c = S.chats.find((x) => x.id === S.openId);
    if (!box || !c) return;
    const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    const uid = me().uid;
    let lastDay = '', lastBy = '';
    const html = S.msgs.map((m) => {
      const mine = m.by === uid;
      const day = dayOf(m.at);
      let out = '';
      if (day && day !== lastDay) { out += `<div class="stc-day">${esc(dayLabel(m.at))}</div>`; lastDay = day; lastBy = ''; }
      const b = S.texts.has(m.id) && S.stamps.get(m.id) === stamp(m) ? S.texts.get(m.id) : undefined;
      const body = m.deleted ? '<i class="stc-dim">🚫 This message was deleted</i>'
        : b === undefined ? '<i class="stc-dim">🔒 …</i>'
        : b === null ? '<i class="stc-dim">🔒 This message can\'t be opened on this phone</i>'
        : bodyHtml(m.id, b);
      const showName = c.type === 'group' && !mine && m.by !== lastBy;
      lastBy = m.by;
      const acts = !m.deleted && b && (Core().canEdit(m, uid) || Core().canDelete(m, me(), c));
      out += `<div class="stc-msg${mine ? ' mine' : ''}"><div class="stc-bub">
        ${showName ? `<div class="stc-from" translate="no">${esc(nameOf(m.by, c) || m.byName)}</div>` : ''}${body}
        <div class="stc-time">${m.editedAt && !m.deleted ? 'edited · ' : ''}${esc(when(m.at))}${acts ? ` <button class="stc-act" data-act="${esc(m.id)}" title="Edit or delete">⋯</button>` : ''}</div></div></div>`;
      return out;
    }).join('');
    box.innerHTML = html || '<div class="stc-empty">🔒 Messages here are end-to-end encrypted. Say hello!</div>';
    box.querySelectorAll('[data-file]').forEach((el) => { el.onclick = (e) => { e.preventDefault(); fileTap(el.dataset.file); }; });
    box.querySelectorAll('[data-act]').forEach((el) => { el.onclick = (e) => { e.preventDefault(); e.stopPropagation(); msgMenu(el.dataset.act); }; });
    if (nearBottom || !box.dataset.seen) { box.scrollTop = box.scrollHeight; box.dataset.seen = '1'; }
  }

  async function send() {
    const ta = $('#stcText');
    const text = (ta && ta.value || '').trim();
    const c = S.chats.find((x) => x.id === S.openId);
    const file = S.pending;
    if ((!text && !file) || !c || S.sending) return;
    const btn = $('#stcSendBtn');
    btn.disabled = true;
    S.sending = true;
    try {
      if (file) {
        drawPending('Encrypting and sending…');
        const bytes = new Uint8Array(await file.arrayBuffer());
        await Core().sendFile(S.ctx, c, { bytes, name: file.name, type: file.type }, text);
        if (A()) A().forgetPreview(file);
        S.pending = null;
        drawPending();
      } else await Core().send(S.ctx, c, text);
      ta.value = ''; ta.style.height = 'auto';
      const box = $('#stcMsgs'); if (box) box.dataset.seen = '';
    } catch (e) {
      toast(e.message === 'NO_KEY' ? 'This phone has no key for this chat yet. Ask someone in it to open the chat, then try again.'
        : 'Not sent: ' + e.message, 'error');
      drawPending();
    } finally { S.sending = false; btn.disabled = false; ta.focus(); }
  }

  // ── Edit and delete ──
  function msgMenu(id) {
    const c = S.chats.find((x) => x.id === S.openId);
    const m = S.msgs.find((x) => x.id === id);
    const b = S.texts.get(id);
    if (!c || !m || !b) return;
    const canE = Core().canEdit(m, me().uid), canD = Core().canDelete(m, me(), c);
    const other = m.by !== me().uid;
    const box = modal(`<div class="stc-mh"><b>Message</b><button class="btn btn-ghost btn-sm" data-close>✕</button></div>
      ${canE ? `<textarea id="stcEditTx" class="finp" rows="4" maxlength="${Core().MAX_TEXT}" placeholder="${b.f || b.p ? 'Caption' : 'Message'}">${esc(b.t)}</textarea>
        <button class="btn btn-primary btn-sm" id="stcEditGo" style="width:100%;margin-top:6px">✏️ Save changes</button>
        <p class="stc-note">Everyone in the chat sees it marked “edited”. You can edit for ${Core().EDIT_HOURS} hours after sending.</p>`
        : m.by === me().uid ? `<p class="stc-note">Messages can be edited for ${Core().EDIT_HOURS} hours after sending.</p>` : ''}
      ${canD ? `<button class="btn btn-ghost btn-sm" id="stcDelGo" style="width:100%;color:var(--red,#dc2626)">🗑️ Delete for everyone${other ? ` (${esc(nameOf(m.by, c) || m.byName)}'s message)` : ''}</button>` : ''}`);
    const save = box.querySelector('#stcEditGo');
    if (save) save.onclick = async () => {
      save.disabled = true;
      try {
        const changed = await Core().edit(S.ctx, c, m, box.querySelector('#stcEditTx').value);
        closeModal();
        if (changed) toast('Message edited.', 'success');
      } catch (e) { save.disabled = false; toast(/permission/i.test(String(e.code || e.message)) ? `Too late to edit (${Core().EDIT_HOURS} hours).` : e.message, 'error'); }
    };
    const del = box.querySelector('#stcDelGo');
    if (del) del.onclick = async () => {
      if (!(root.confirm ? root.confirm('Delete this message for everyone? This cannot be undone.') : true)) return;
      del.disabled = true;
      try {
        await Core().remove(S.ctx, c, m);
        const st = S.files.get(id);
        if (st && st.url) { try { URL.revokeObjectURL(st.url); } catch (e) { /* gone */ } }
        S.files.delete(id);
        closeModal(); toast('Message deleted.', 'success');
      } catch (e) { del.disabled = false; toast(e.message, 'error'); }
    };
  }

  // ── Files and products ──
  const isImage = (f) => /^image\/(jpeg|png|webp|gif)$/i.test(String(f && f.m || ''));
  const kindOf = (f) => (A() ? A().kindOf(f && f.m) : 'doc');
  const sizeText = (n) => (A() ? A().sizeText(n) : `${n} B`);

  function bodyHtml(id, b) {
    let out = '';
    if (b.f) {
      const f = b.f, st = S.files.get(id);
      const icon = A() ? A().iconFor(f.m, f.n) : '📄';
      if (isImage(f) && st && st.url) out += `<a class="cha-img" href="#" data-file="${esc(id)}"><img src="${esc(st.url)}" alt="${esc(f.n)}"></a>`;
      else if (kindOf(f) === 'video' && st && st.url) out += `<video class="cha-vid" src="${esc(st.url)}" controls></video>`;
      else if (kindOf(f) === 'audio' && st && st.url) out += `<audio class="cha-aud" src="${esc(st.url)}" controls></audio>`;
      else {
        const note = st && st.busy ? 'Opening…' : st && st.err ? '⚠️ ' + st.err : `${sizeText(f.s)} · tap to open`;
        out += `<a class="cha-doc" href="#" data-file="${esc(id)}"><span class="cha-ico">${icon}</span><span class="cha-dn"><b translate="no">${esc(f.n)}</b><small>🔒 ${esc(note)}</small></span></a>`;
      }
    }
    if (b.p) {
      const p = b.p;
      const img = /^https:\/\//.test(String(p.photo || '')) ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : '<span class="cha-ico">🛒</span>';
      const money = (n) => (root.LOC && typeof root.LOC.money === 'function' ? root.LOC.money(n) : Number(n).toFixed(2));
      const price = Number(p.price) > 0 ? `${money(Number(p.price))}${p.unit ? ' / ' + p.unit : ''}` : '';
      out += `<div class="cha-card">${img}<span class="cha-dn"><b translate="no">${esc(p.name)}</b><small>${esc([p.sku, price].filter(Boolean).join(' · '))}</small></span></div>`;
    }
    if (b.t) out += `<span class="stc-txt" translate="no">${esc(b.t)}</span>`;
    return out || '<i class="stc-dim">(empty)</i>';
  }

  /** Downloads and decrypts one file; shown when ready. */
  async function loadFile(chat, id, f) {
    if (S.files.has(id) && !S.files.get(id).err) return S.files.get(id);
    S.files.set(id, { busy: true });
    try {
      const bytes = await Core().openFile(S.ctx, chat, f);
      const url = URL.createObjectURL(new Blob([bytes], { type: f.m || 'application/octet-stream' }));
      S.files.set(id, { url });
    } catch (e) {
      S.files.set(id, { err: /permission|unauthorized/i.test(String(e.code || e.message)) ? 'not allowed' : 'could not open' });
    }
    if (S.openId === chat.id) rerenderMsgs();
    return S.files.get(id);
  }

  async function fileTap(id) {
    const c = S.chats.find((x) => x.id === S.openId);
    const b = S.texts.get(id);
    if (!c || !b || !b.f) return;
    const st = S.files.get(id);
    if (st && st.url) {
      // Photos open full screen inside the app, fitted (js/chat-attach.js).
      if (isImage(b.f) && A() && A().viewMedia) { A().viewMedia(st.url, 'image', b.f.n); return; }
      if (kindOf(b.f) === 'doc' || isImage(b.f)) {
        const a = document.createElement('a');
        a.href = st.url; a.target = '_blank'; a.rel = 'noopener';
        if (!isImage(b.f) && !/pdf/i.test(b.f.m)) a.download = b.f.n;
        document.body.appendChild(a); a.click(); a.remove();
      }
      return;
    }
    if (st && st.busy) return;
    const done = await loadFile(c, id, b.f);
    if (done && done.url && kindOf(b.f) === 'doc') fileTap(id);
  }

  function drawPending(note) {
    const box = $('#stcPending');
    if (!box) return;
    const f = S.pending;
    if (!f) { box.innerHTML = ''; return; }
    const pv = A() ? A().previewHtml(f) : '📄';
    box.innerHTML = `<div class="cha-bar${note ? ' cha-busy' : ''}">${pv}<span class="cha-pvtx"><b translate="no">${esc(f.name)}</b><span>${esc(sizeText(f.size))}${note ? ' · ' + esc(note) : ' · add a caption, then ➤'}</span></span>
      <button class="btn btn-ghost btn-sm cha-x" id="stcPendX" title="Remove">✕</button></div>`;
    const x = $('#stcPendX');
    if (x) x.onclick = () => { if (A()) A().forgetPreview(S.pending); S.pending = null; drawPending(); };
    const img = box.querySelector('.cha-pv');
    if (img && A()) img.onclick = () => A().zoomPreview(f);
  }

  async function chooseFile(accept) {
    if (!A()) return;
    let f = await A().pickFile(accept);
    if (!f) return;
    const bad = A().staffProblem(f);
    if (bad) { toast(bad, 'error'); return; }
    f = await A().shrinkImage(f);
    if (S.pending) A().forgetPreview(S.pending);
    S.pending = f;
    drawPending();
    const ta = $('#stcText'); if (ta) ta.focus();
  }

  function attachMenu() {
    const wrap = S.el.querySelector('.stc-attach');
    const old = wrap.querySelector('.cha-menu');
    if (old) { old.remove(); return; }
    const canProducts = typeof S.opts.products === 'function';
    const menu = document.createElement('div');
    menu.className = 'cha-menu';
    menu.innerHTML = `<button data-a="media">📷 Photo or video</button><button data-a="file">📄 Document or file</button>${canProducts ? '<button data-a="product">🛒 Product</button>' : ''}`;
    wrap.appendChild(menu);
    const close = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', close, true); } };
    setTimeout(() => document.addEventListener('click', close, true), 0);
    menu.querySelectorAll('button').forEach((b) => {
      b.onclick = () => {
        menu.remove(); document.removeEventListener('click', close, true);
        if (b.dataset.a === 'media') chooseFile('image/*,video/*');
        else if (b.dataset.a === 'file') chooseFile('');
        else pickProduct();
      };
    });
  }

  async function pickProduct() {
    let all = [];
    try { all = ((await S.opts.products()) || []).filter((p) => p && p.id && p.name); } catch (e) { toast('Could not load products: ' + e.message, 'error'); return; }
    const m = modal(`<div class="stc-mh"><b>Send a product</b><button class="btn btn-ghost btn-sm" data-close>✕</button></div>
      <input id="stcProdQ" class="finp" placeholder="Search by name or SKU">
      <div class="cha-pick" id="stcProds"></div>`);
    const draw = () => {
      const q = m.querySelector('#stcProdQ').value.trim().toLowerCase();
      const list = all.filter((p) => !q || String(p.name).toLowerCase().includes(q) || String(p.sku || '').toLowerCase().includes(q)).slice(0, 60);
      m.querySelector('#stcProds').innerHTML = list.map((p) => `<div class="cha-card" data-id="${esc(p.id)}">${/^https:\/\//.test(String(p.photo || '')) ? `<img src="${esc(p.photo)}" alt="" loading="lazy">` : '<span class="cha-ico">🛒</span>'}
        <span class="cha-dn"><b translate="no">${esc(p.name)}</b><small>${esc(p.sku || '')}</small></span></div>`).join('') || '<div class="stc-empty">No products match.</div>';
      m.querySelectorAll('#stcProds .cha-card').forEach((row) => {
        row.onclick = async () => {
          const p = all.find((x) => String(x.id) === row.dataset.id);
          const c = S.chats.find((x) => x.id === S.openId);
          if (!p || !c) return;
          closeModal();
          const ta = $('#stcText');
          try {
            await Core().sendProduct(S.ctx, c, p, ta ? ta.value.trim() : '');
            if (ta) { ta.value = ''; ta.style.height = 'auto'; }
          } catch (e) { toast('Not sent: ' + e.message, 'error'); }
        };
      });
    };
    m.querySelector('#stcProdQ').oninput = draw;
    draw();
    setTimeout(() => { const i = m.querySelector('#stcProdQ'); if (i) i.focus(); }, 50);
  }

  // ── Windows over the chat ──
  function modal(html) {
    const m = $('#stcModal');
    m.innerHTML = `<div class="stc-card">${html}</div>`;
    m.hidden = false;
    m.onclick = (e) => { if (e.target === m) closeModal(); };
    m.querySelectorAll('[data-close]').forEach((b) => { b.onclick = closeModal; });
    return m;
  }
  function closeModal() { S.redrawPicker = null; const m = $('#stcModal'); if (m) { m.hidden = true; m.innerHTML = ''; } }

  /** Pick staff: one (private chat), several (new group / add to group). */
  function pickPeople({ title, single, group, chat }) {
    const uid = me().uid;
    const skip = new Set([uid, ...((chat && chat.members) || [])]);
    // Everyone: set up (has a chat key) or not yet (can be invited).
    const everyone = () => {
      const all = { ...S.people };
      for (const [u, d] of Object.entries(S.dir)) all[u] = { ...(all[u] || {}), name: d.name, role: d.role };
      return Object.entries(all).filter(([u]) => !skip.has(u))
        .map(([u, d]) => [u, { ...d, ready: !!(S.dir[u] && S.dir[u].pub) }])
        .sort((a, b) => Number(b[1].ready) - Number(a[1].ready) || String(a[1].name).localeCompare(String(b[1].name)));
    };
    const chosen = new Set();
    const m = modal(`<div class="stc-mh"><b>${esc(title)}</b><button class="btn btn-ghost btn-sm" data-close>✕</button></div>
      ${group ? '<input id="stcGName" class="finp" maxlength="60" placeholder="Group name">' : ''}
      <input id="stcPSearch" class="finp" placeholder="Search staff">
      <div class="stc-people" id="stcPeople"></div>
      <p class="stc-note">🔒 Staff who haven't opened Staff Chat yet have no key, so messages can't be locked for them. Tap Invite: they get a notification to set it up.</p>
      ${single ? '' : `<button class="btn btn-primary" id="stcPickGo" style="width:100%">${group ? 'Create group' : 'Add'}</button>`}`);
    const draw = () => {
      const q = m.querySelector('#stcPSearch').value.trim().toLowerCase();
      const list = everyone().filter(([, d]) => !q || String(d.name).toLowerCase().includes(q) || roleLabel(d.role).toLowerCase().includes(q));
      m.querySelector('#stcPeople').innerHTML = list.map(([u, d]) => `<label class="stc-person${d.ready ? '' : ' off'}" data-uid="${esc(u)}" data-ready="${d.ready ? 1 : ''}">
        ${single ? '' : `<input type="checkbox" ${chosen.has(u) ? 'checked' : ''} ${d.ready ? '' : 'disabled'}>`}
        <div class="stc-av">${esc(initials(d.name))}</div>
        <div style="flex:1;min-width:0"><b translate="no">${esc(d.name)}</b><div class="stc-dim">${esc(roleLabel(d.role))}${d.ready ? '' : ' · not set up yet'}</div></div>
        ${d.ready ? '' : '<button class="btn btn-ghost btn-sm" data-invite>Invite</button>'}</label>`).join('')
        || `<div class="stc-empty">${q ? 'Nobody matches.' : 'Loading staff…'}</div>`;
      m.querySelectorAll('.stc-person').forEach((row) => {
        const u = row.dataset.uid;
        const inv = row.querySelector('[data-invite]');
        if (inv) {
          inv.onclick = async (e) => {
            e.preventDefault(); e.stopPropagation();
            inv.disabled = true;
            try {
              const sent = await Core().invite(S.ctx, u);
              inv.textContent = sent ? 'Invited ✓' : 'Invited';
              toast(sent ? 'Invite sent. You can chat once they open Staff Chat.' : 'Already invited in the last hour.', sent ? 'success' : 'warn');
            } catch (err) { inv.disabled = false; toast('Could not invite: ' + err.message, 'error'); }
          };
          row.onclick = (e) => { if (e.target !== inv) e.preventDefault(); };
          return;
        }
        if (single) row.onclick = async () => {
          row.style.opacity = '.5';
          try { const id = await Core().openDm(S.ctx, u, S.dir); closeModal(); openChat(id); }
          catch (e) { toast('Could not start the chat: ' + e.message, 'error'); row.style.opacity = ''; }
        };
        else row.querySelector('input').onchange = (e) => { if (e.target.checked) chosen.add(u); else chosen.delete(u); };
      });
    };
    m.querySelector('#stcPSearch').oninput = draw;
    S.redrawPicker = draw;
    draw();
    const go = m.querySelector('#stcPickGo');
    if (go) go.onclick = async () => {
      if (!chosen.size) return toast('Choose at least one person.', 'warn');
      go.disabled = true;
      try {
        if (group) {
          const id = await Core().createGroup(S.ctx, m.querySelector('#stcGName').value, [...chosen], S.dir);
          closeModal(); openChat(id);
        } else {
          await Core().setMembers(S.ctx, chat, [...chat.members, ...chosen], S.dir);
          closeModal(); toast('Added.', 'success');
        }
      } catch (e) { go.disabled = false; toast(e.message, 'error'); }
    };
  }

  function showInfo() {
    const c = S.chats.find((x) => x.id === S.openId);
    if (!c) return;
    const uid = me().uid;
    const mgr = c.type === 'group' && Core().canManageGroups(me().role);
    const rows = (c.members || []).map((u) => {
      const d = S.dir[u] || {};
      return `<div class="stc-person"><div class="stc-av">${esc(initials(nameOf(u, c)))}</div>
        <div style="flex:1;min-width:0"><b translate="no">${esc(nameOf(u, c))}${u === uid ? ' (you)' : ''}</b>
        <div class="stc-dim">${esc(roleLabel(d.role))}</div>
        <div class="stc-code" title="Safety code">${esc(d.fp || 'no key yet')}</div></div>
        ${mgr && u !== uid ? `<button class="btn btn-ghost btn-sm" data-remove="${esc(u)}">Remove</button>` : ''}</div>`;
    }).join('');
    const m = modal(`<div class="stc-mh"><b>${c.type === 'group' ? esc(c.name) : 'Chat details'}</b><button class="btn btn-ghost btn-sm" data-close>✕</button></div>
      <p class="stc-note">🔒 End-to-end encrypted. To be sure nobody is in the middle, compare the safety code with the person (in person or by phone): the codes on both phones must match.</p>
      ${mgr ? `<div style="display:flex;gap:6px"><input id="stcRename" class="finp" maxlength="60" value="${esc(c.name)}"><button class="btn btn-ghost btn-sm" id="stcRenameGo">Rename</button></div>
        <button class="btn btn-ghost btn-sm" id="stcAdd" style="width:100%">➕ Add people</button>` : ''}
      <div class="stc-people">${rows}</div>
      ${c.type === 'group' ? '<button class="btn btn-red btn-sm" id="stcLeave" style="width:100%">Leave group</button>' : ''}`);
    m.querySelectorAll('[data-remove]').forEach((b) => {
      b.onclick = async () => {
        const u = b.dataset.remove;
        if (!confirm(`Remove ${nameOf(u, c)} from the group? They will not see new messages.`)) return;
        b.disabled = true;
        try { await Core().setMembers(S.ctx, c, c.members.filter((x) => x !== u), S.dir); closeModal(); toast('Removed.', 'success'); }
        catch (e) { b.disabled = false; toast(e.message, 'error'); }
      };
    });
    const rn = m.querySelector('#stcRenameGo');
    if (rn) rn.onclick = () => Core().rename(S.ctx, c, m.querySelector('#stcRename').value).then(() => { closeModal(); }).catch((e) => toast(e.message, 'error'));
    const add = m.querySelector('#stcAdd');
    if (add) add.onclick = () => pickPeople({ title: 'Add people', chat: c });
    const lv = m.querySelector('#stcLeave');
    if (lv) lv.onclick = async () => {
      if (!confirm('Leave this group? You will not see new messages.')) return;
      lv.disabled = true;
      try { await Core().leave(S.ctx, c, S.dir); closeModal(); closeChat(); }
      catch (e) { lv.disabled = false; toast(e.message, 'error'); }
    };
  }

  function showSettings() {
    const mine = S.dir[me().uid] || {};
    const m = modal(`<div class="stc-mh"><b>Chat settings</b><button class="btn btn-ghost btn-sm" data-close>✕</button></div>
      <p class="stc-note">Your safety code (others see this next to your name):</p>
      <div class="stc-code big">${esc(mine.fp || '…')}</div>
      <p class="stc-note"><b>Change PIN</b></p>
      <input id="stcOld" class="finp" type="password" inputmode="numeric" maxlength="12" placeholder="Current PIN">
      <input id="stcNew1" class="finp" type="password" inputmode="numeric" maxlength="12" placeholder="New PIN (6–12 digits)">
      <button class="btn btn-primary btn-sm" id="stcPinGo" style="width:100%">Change PIN</button>
      <p class="stc-note">Shared phone? Lock the chat here; the PIN opens it again.</p>
      <button class="btn btn-ghost btn-sm" id="stcLock" style="width:100%">🔒 Lock chat on this phone</button>`);
    m.querySelector('#stcPinGo').onclick = async (e) => {
      const o = m.querySelector('#stcOld').value.trim(), n = m.querySelector('#stcNew1').value.trim();
      if (!/^\d{6,12}$/.test(n)) return toast('The new PIN is 6 to 12 digits.', 'warn');
      e.target.disabled = true;
      try { await Core().changePin(S.ctx, o, n); closeModal(); toast('PIN changed.', 'success'); }
      catch (err) { e.target.disabled = false; toast(err.message === 'WRONG_PIN' ? 'The current PIN is wrong.' : err.message, 'error'); }
    };
    m.querySelector('#stcLock').onclick = async () => {
      await S.ctx.keys.del(me().uid);
      S.ctx._chatKeys && S.ctx._chatKeys.clear();
      S.texts.clear();
      closeModal(); closeChat();
      S.state = 'locked';
      showGate('locked');
    };
  }

  /** Open a chat from a notification (now, or once the chat screen is ready). */
  function open(chatId) {
    if (!chatId) return;
    if (S.el && S.el.isConnected && S.state === 'ready') openChat(chatId);
    else S.pendingOpen = chatId;
  }

  function injectCss() {
    if (document.getElementById('stc-css')) return;
    const st = document.createElement('style');
    st.id = 'stc-css';
    st.textContent = `
.stc{display:grid;grid-template-columns:minmax(240px,320px) 1fr;gap:12px;position:relative;min-height:calc(100vh - 190px)}
.stc-side,.stc-pane{background:var(--s1);border:1px solid var(--bdr);border-radius:14px;display:flex;flex-direction:column;min-height:0;overflow:hidden}
.stc-side{max-height:calc(100vh - 170px)}
.stc-tools{display:flex;gap:6px;padding:10px;border-bottom:1px solid var(--bdr)}.stc-tools .finp{flex:1;min-width:0;margin:0}
.stc-e2e{font-size:11px;color:var(--tx3);padding:6px 12px 0}
.stc-rows{overflow:auto;padding:6px;flex:1}
.stc-row{display:flex;gap:10px;align-items:center;padding:9px;border-radius:10px;cursor:pointer}
.stc-row:hover{background:var(--s2)}.stc-row.on{background:var(--s2);outline:1px solid var(--acc)}
.stc-av{width:38px;height:38px;border-radius:50%;background:var(--acc);color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:14px;flex-shrink:0}
.stc-av.grp{background:var(--s3,var(--s2));color:var(--tx)}
.stc-rmain{flex:1;min-width:0}.stc-rtop{display:flex;justify-content:space-between;gap:6px;font-size:13px}
.stc-rtop b{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.stc-rtop span{font-size:10px;color:var(--tx3);flex-shrink:0}
.stc-rsub{font-size:12px;color:var(--tx3);display:flex;align-items:center;gap:6px;white-space:nowrap;overflow:hidden}
.stc-dot{width:9px;height:9px;border-radius:50%;background:#ef4444;margin-left:auto;flex-shrink:0;display:inline-block}
.stc-head{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--bdr)}
.stc-htxt{flex:1;min-width:0;display:flex;flex-direction:column}.stc-htxt span{font-size:11px;color:var(--tx3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.stc-back{display:none}
.stc-msgs{flex:1;overflow:auto;padding:12px;min-height:200px}
.stc-msg{display:flex;margin-bottom:5px}.stc-msg.mine{justify-content:flex-end}
.stc-bub{max-width:78%;padding:7px 10px;border-radius:14px 14px 14px 4px;background:var(--s2);color:var(--tx);font-size:14px;word-break:break-word}
.stc-txt{white-space:pre-wrap}
.stc-msg.mine .stc-bub{background:var(--acc);color:#fff;border-radius:14px 14px 4px 14px}
.stc-from{font-size:11px;font-weight:700;color:var(--acc);margin-bottom:2px}
.stc-time{font-size:10px;opacity:.7;text-align:right;margin-top:2px}
.stc-act{border:0;background:none;color:inherit;font-size:14px;line-height:1;padding:0 2px 0 6px;cursor:pointer;opacity:.9}
.stc-day{text-align:center;font-size:11px;color:var(--tx3);margin:10px 0 6px}
.stc-dim{color:var(--tx3);font-size:12px}.stc-msg.mine .stc-dim{color:rgba(255,255,255,.8)}
.stc-send{display:flex;gap:8px;padding:10px;border-top:1px solid var(--bdr);align-items:flex-end}
.stc-send textarea{flex:1;resize:none;margin:0;min-height:40px;max-height:120px}
.stc-attach{position:relative}
.stc-msg.mine .cha-doc,.stc-msg.mine .cha-card{background:rgba(255,255,255,.18)}
.stc-empty,.stc-wait{color:var(--tx3);font-size:13px;padding:24px;text-align:center;margin:auto}
.stc-gate{max-width:380px;margin:24px auto;padding:24px;background:var(--s1);border:1px solid var(--bdr);border-radius:16px;display:flex;flex-direction:column;gap:10px;text-align:center}
.stc-gate h3{margin:0;font-size:18px}.stc-gate p{font-size:13px;color:var(--tx2);margin:0;line-height:1.5}.stc-gate .finp{text-align:center;letter-spacing:4px;font-size:18px}
.stc-lock{font-size:40px}.stc-err{color:var(--red);font-size:13px;min-height:16px}
.stc-link{background:none;border:none;color:var(--tx3);text-decoration:underline;cursor:pointer;font-size:12px}
.stc-modal{position:absolute;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-start;justify-content:center;padding:16px;z-index:50;border-radius:14px}
.stc-modal[hidden]{display:none}
.stc-card{background:var(--s1);border:1px solid var(--bdr);border-radius:14px;padding:14px;width:100%;max-width:440px;max-height:calc(100% - 20px);overflow:auto;display:flex;flex-direction:column;gap:8px}
.stc-card .finp{margin:0}.stc-mh{display:flex;justify-content:space-between;align-items:center}
.stc-people{display:flex;flex-direction:column;gap:2px;max-height:50vh;overflow:auto}
.stc-person{display:flex;align-items:center;gap:10px;padding:7px;border-radius:10px;cursor:pointer}.stc-person:hover{background:var(--s2)}
.stc-person.off{cursor:default}.stc-person.off .stc-av{opacity:.45}
.stc-note{font-size:12px;color:var(--tx3);margin:0;line-height:1.5}
.stc-code{font-family:monospace;font-size:11px;color:var(--tx2);letter-spacing:.5px}.stc-code.big{font-size:15px;line-height:1.6;text-align:center}
@media(max-width:760px){
  .stc{grid-template-columns:1fr;min-height:calc(100vh - 150px)}
  .stc-side{max-height:none}
  .stc .stc-pane{display:none}
  .stc.chatting .stc-side{display:none}
  .stc.chatting .stc-pane{display:flex;height:calc(100vh - 150px)}
  .stc-back{display:inline-flex}
}`;
    document.head.appendChild(st);
  }

  root.StaffChatUI = { watch, mount, open, idbKeyStore, stop: stopAll, _state: S };
})(typeof window !== 'undefined' ? window : globalThis);
