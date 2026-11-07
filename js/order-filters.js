// ═══════════════ ERP ORDER FOLDERS + FILTERS: shared logic ═══════════════
// The ERP's Sales Orders page sorts orders into folders and filters them by
// salesman, route and date. Loaded by the portal from /vendor/order-filters.js
// and by tests/order-filters.test.js.
//   open      — not yet given to a delivery man
//   ready     — delivery man assigned (ready to go / out for delivery)
//   delivered — delivered
//   cancelled — cancelled
(function (root) {
  'use strict';

  var FOLDERS = [
    { key: 'open', label: 'Open', icon: '📥' },
    { key: 'ready', label: 'Assigned · Ready to go', icon: '🚚' },
    { key: 'delivered', label: 'Delivered', icon: '✅' },
    { key: 'cancelled', label: 'Cancelled', icon: '❌' },
    { key: 'all', label: 'All', icon: '📋' },
  ];

  function orderFolder(o) {
    o = o || {};
    if (o.status === 'cancelled' || o.deliveryStatus === 'cancelled') return 'cancelled';
    if (o.status === 'delivered' || o.deliveryStatus === 'delivered') return 'delivered';
    if (o.deliveryManId) return 'ready';
    return 'open';
  }

  function day(v) {
    if (!v) return '';
    if (typeof v === 'string') return v.slice(0, 10);
    var d = typeof v.toDate === 'function' ? v.toDate() : v instanceof Date ? v : null;
    if (!d && typeof v.seconds === 'number') d = new Date(v.seconds * 1000);
    if (!d || isNaN(d)) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  // Salesman of an order: the rep who took it, or for an online-shop order
  // the rep of the customer's outlet.
  function orderRep(o) {
    o = o || {};
    var id = o.repId || o.outletRepId || '';
    var name = o.repName || o.outletRepName || '';
    return { id: id || (name ? 'name:' + name : ''), name: name || id };
  }
  function orderRoute(o) { return String((o && o.outletRoute) || '').trim(); }
  function orderDay(o, by) {
    o = o || {};
    return by === 'delivery' ? day(o.deliveryDate) : (day(o.date) || day(o.createdAt));
  }

  // f: { folder, rep, route, from, to, dateBy, status }
  function matchOrder(o, f) {
    f = f || {};
    if (f.status && (o.status || 'pending') !== f.status) return false;
    if (f.rep && orderRep(o).id !== f.rep) return false;
    if (f.route) {
      if (f.route === '_none' ? orderRoute(o) !== '' : orderRoute(o) !== f.route) return false;
    }
    if (f.from || f.to) {
      var d = orderDay(o, f.dateBy);
      if (!d) return false;
      if (f.from && d < f.from) return false;
      if (f.to && d > f.to) return false;
    }
    return true;
  }

  // Orders passing the salesman/route/date filters, the count in each folder,
  // and the orders in the chosen folder.
  function filterOrders(list, f) {
    f = f || {};
    var counts = { open: 0, ready: 0, delivered: 0, cancelled: 0, all: 0 };
    var rows = [];
    (list || []).forEach(function (o) {
      if (!matchOrder(o, f)) return;
      var k = orderFolder(o);
      counts[k]++; counts.all++;
      if (!f.folder || f.folder === 'all' || f.folder === k) rows.push(o);
    });
    return { rows: rows, counts: counts };
  }

  // Salesmen and routes to offer in the filter dropdowns.
  function filterOptions(list) {
    var reps = {}, routes = {};
    (list || []).forEach(function (o) {
      var r = orderRep(o);
      if (r.id && !reps[r.id]) reps[r.id] = r.name;
      var rt = orderRoute(o);
      if (rt) routes[rt] = true;
    });
    var byName = function (a, b) { return a.name.localeCompare(b.name); };
    return {
      reps: Object.keys(reps).map(function (id) { return { id: id, name: reps[id] }; }).sort(byName),
      routes: Object.keys(routes).sort(function (a, b) { return a.localeCompare(b); }),
    };
  }

  var api = { FOLDERS: FOLDERS, orderFolder: orderFolder, orderRep: orderRep, orderRoute: orderRoute,
    orderDay: orderDay, matchOrder: matchOrder, filterOrders: filterOrders, filterOptions: filterOptions };
  root.OrderFilters = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
