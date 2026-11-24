// ═══════════════ NOTIFICATION TAP → WHAT TO OPEN ═══════════════
// A push carries data { screen, type, orderId, outletId, collectionId … }.
// resolveNotifTarget() turns it into the page to show and the record to
// open there, for the person's role, so a tap opens exactly what the
// notification is about. Pages this app does not have (e.g. the ERP's
// "inventory") map to the nearest one, never to an empty screen.
// Used by js/fcm.js and tests/notif-target.test.js.
(function (root) {
  const ALIASES = { inventory: 'products', stock: 'products', stockApprovals: 'products', lowStock: 'products',
    collections: 'collection', order: 'orders', outlet: 'outlets', visits: 'monitoring', broadcast: 'dashboard', shopChat: 'shopChats', chats: 'shopChats', staff_chat: 'staffChat' };
  const ADMIN_ONLY = new Set(['users', 'products', 'deliveries', 'monitoring', 'zones', 'liveLocations', 'auditLog', 'dataExport', 'errorLog', 'notifications', 'shopChats']);

  /**
   * @param {object} data push data (all values are strings)
   * @param {{role:string, admin:boolean, hasPage:(pg:string)=>boolean}} ctx
   * @return {{page:string, action:string, id:string}}
   */
  function resolveNotifTarget(data, ctx) {
    const d = data || {};
    const c = ctx || {};
    const has = typeof c.hasPage === 'function' ? c.hasPage : () => true;
    const s = (v) => (v === undefined || v === null ? '' : String(v).trim());
    let page = s(d.screen) || 'dashboard';
    page = ALIASES[page] || page;
    const isDm = c.role === 'delivery_man';
    if (page === 'delivery' || page === 'deliveries') page = isDm ? 'delivery' : c.admin ? 'deliveries' : 'orders';
    if (ADMIN_ONLY.has(page) && !c.admin) page = 'dashboard';

    let action = '', id = '';
    const orderId = s(d.orderId), outletId = s(d.outletId);
    if (d.type === 'device_request' && c.admin) { page = 'users'; action = 'deviceRequests'; }
    else if (page === 'shopChats' && s(d.chatId)) { action = 'shopChat'; id = s(d.chatId); }
    else if (page === 'staffChat' && s(d.chatId)) { action = 'staffChat'; id = s(d.chatId); }
    else if (orderId) {
      action = 'order'; id = orderId;
      page = isDm ? 'delivery' : 'orders';
    } else if (outletId && (d.type === 'outlet' || page === 'outlets')) { action = 'outlet'; id = outletId; page = 'outlets'; }
    if (!has(page)) page = isDm ? 'delivery' : 'dashboard';
    return { page, action, id };
  }

  // What a tap passes along: only plain fields, so it fits in a URL.
  function notifParams(data) {
    const out = {};
    ['screen', 'type', 'orderId', 'outletId', 'collectionId', 'notifId', 'chatId'].forEach((k) => {
      if (data && data[k] !== undefined && data[k] !== null && String(data[k]) !== '') out[k] = String(data[k]).slice(0, 200);
    });
    return out;
  }

  const api = { resolveNotifTarget, notifParams };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  Object.assign(root, { NotifTarget: api });
})(typeof self !== 'undefined' ? self : typeof window !== 'undefined' ? window : globalThis);
