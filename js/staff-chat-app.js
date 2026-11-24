// ═══════════════ STAFF CHAT in the Sales App ═══════════════
// Connects the shared chat screens (js/staff-chat.js) to this app: who is
// signed in, its Firestore, the home tile badge and notification taps.
(function () {
  'use strict';
  let _keys = null;
  function _staffChatCtx() {
    if (!CU || !window.__SF) return null;
    _keys = _keys || StaffChatUI.idbKeyStore();
    return { fs: window.__SF, db: db(), me: { uid: CU.uid, name: CU.name || 'Staff', role: CU.role }, keys: _keys };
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
    StaffChatUI.mount(el, ctx, { toast: (m, t) => showToast(m, t || 'info') });
  }
  function openStaffChat(id) {
    StaffChatUI.open(id);
    if (!document.getElementById('pageStaffChat')?.classList.contains('active')) goPage('staffChat');
  }
  Object.assign(window, { watchStaffChat, loadStaffChat, openStaffChat });
})();
