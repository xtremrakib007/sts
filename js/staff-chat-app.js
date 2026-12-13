// ═══════════════ STAFF CHAT in the Sales App ═══════════════
// Connects the shared chat screens (js/staff-chat.js) to this app: who is
// signed in, its Firestore, the home tile badge and notification taps.
(function () {
  'use strict';
  let _keys = null;
  function _staffChatCtx() {
    if (!CU || !window.__SF) return null;
    _keys = _keys || StaffChatUI.idbKeyStore();
    const F = window.__SF;
    // Staff Chat files: encrypted before they leave the phone (js/staff-chat-core.js).
    const st = F.storage && F.getBytes ? {
      upload: (path, bytes) => F.uploadBytes(F.storageRef(F.storage, path), bytes, { contentType: 'application/octet-stream' }),
      download: async (path) => new Uint8Array(await F.getBytes(F.storageRef(F.storage, path))),
    } : null;
    return { fs: F, db: db(), me: { uid: CU.uid, name: CU.name || 'Staff', role: CU.role }, keys: _keys, st };
  }
  function _staffChatBadge(n) {
    const b = document.getElementById('staffChatBadge');
    if (b) { b.textContent = n; b.style.display = n ? '' : 'none'; }
    const tile = document.querySelector('.home-tile[data-page="staffChat"]');
    if (tile) {
      let tb = tile.querySelector('.home-tile-badge');
      if (n && !tb) { tb = document.createElement('div'); tb.className = 'home-tile-badge'; tile.appendChild(tb); }
      if (tb) { if (n) tb.textContent = n; else tb.remove(); }
    }
  }
  /** From sign-in: unread count on the tile. */
  function watchStaffChat() {
    const ctx = _staffChatCtx();
    if (ctx) StaffChatUI.watch(ctx, _staffChatBadge);
  }
  function loadStaffChat(openId) {
    const ctx = _staffChatCtx();
    const el = document.getElementById('staffChatRoot');
    if (!ctx || !el) return;
    if (openId) StaffChatUI.open(openId);
    StaffChatUI.mount(el, ctx, {
      toast: (m, t) => showToast(m, t || 'info'),
      // Products for the 🛒 card: the catalogue this app already has.
      products: () => (typeof allProducts !== 'undefined' ? allProducts : []).map((p) => ({ id: p.id, name: p.name, sku: p.sku, unit: p.unit, price: p.price, photo: p.photo })),
    });
  }
  function openStaffChat(id) {
    StaffChatUI.open(id);
    if (!document.getElementById('pageStaffChat')?.classList.contains('active')) goPage('staffChat');
  }
  Object.assign(window, { watchStaffChat, loadStaffChat, openStaffChat });
})();
