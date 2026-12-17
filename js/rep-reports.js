// ═══════════════ REP REPORTS: performance and a day's timeline ═══════════════
// Pure logic for Reports → 👤 Rep Perf and 🕘 Timeline (js/reports.js),
// tested in tests/rep-reports.test.js.
//
// Records used (as the Sales App stores them):
//   orders      { createdBy, date, total, status, outletId, outletName, createdAt, id }
//   collections { createdBy, date, amount, mode, outletId, createdAt }
//   visits      { createdBy, date, reason, outletId, outletName, createdAt }   (no-order visits)
//   attendance  { userId, date, checkInTime, checkOutTime }
(function (root) {
  'use strict';
  // The company's country: money, dates, time zone (js/countries.js).
  const LOC = root.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);
  const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : 0);
  const rm = (n) => Math.round(num(n) * 100) / 100;
  const inRange = (d, from, to) => !!d && d >= from && d <= to;
  const live = (o) => o.status !== 'Cancelled';

  /**
   * Each rep's numbers for a period: orders, sales, delivered sales,
   * collections, no-order visits, outlets reached, days worked, strike rate
   * (orders ÷ calls, a call being an order or a no-order visit).
   * Sorted by sales, highest first.
   */
  function performance({ reps, orders = [], collections = [], visits = [], attendance = [], from, to }) {
    return (reps || []).map((u) => {
      const id = u.uid;
      const ord = orders.filter((o) => o.createdBy === id && inRange(o.date, from, to));
      const liveOrd = ord.filter(live);
      const col = collections.filter((c) => c.createdBy === id && inRange(c.date, from, to));
      const vis = visits.filter((v) => v.createdBy === id && inRange(v.date, from, to));
      const days = new Set(attendance.filter((a) => a.userId === id && inRange(a.date, from, to)).map((a) => a.date));
      const sales = rm(liveOrd.reduce((s, o) => s + num(o.total), 0));
      const outlets = new Set([...liveOrd, ...vis].map((x) => x.outletId).filter(Boolean));
      const calls = liveOrd.length + vis.length;
      return {
        rep: u,
        orders: liveOrd.length,
        cancelled: ord.length - liveOrd.length,
        sales,
        delivered: rm(liveOrd.filter((o) => o.status === 'Delivered').reduce((s, o) => s + num(o.total), 0)),
        avgOrder: liveOrd.length ? rm(sales / liveOrd.length) : 0,
        // Rejected or voided by the ERP: no collection credit (js/payment-controls.js).
        collected: rm(col.filter((c) => !['rejected', 'void'].includes(String(c.erpStatus || c.status || ''))).reduce((s, c) => s + num(c.amount), 0)),
        noOrderVisits: vis.length,
        outlets: outlets.size,
        daysWorked: days.size,
        strikeRate: calls ? Math.round((liveOrd.length / calls) * 100) : null,
      };
    }).sort((a, b) => b.sales - a.sales || b.orders - a.orders || String(a.rep.name || '').localeCompare(String(b.rep.name || '')));
  }

  // The company's local time (not the phone's own zone).
  /** 'HH:MM' (Malaysian time) from a record's createdAt (ISO text, Firestore Timestamp or millis), or ''. */
  function timeOf(x) {
    const c = x && x.createdAt;
    const ms = c && typeof c.toMillis === 'function' ? c.toMillis() : c && c.seconds ? c.seconds * 1000 : typeof c === 'number' ? c : Date.parse(c || '');
    if (!Number.isFinite(ms)) return '';
    // Malaysian time, like every date in the apps (not the phone's own zone).
    return LOC.time(new Date(ms));
  }

  /**
   * One rep's day in time order: check-in, orders, no-order visits,
   * collections, check-out. Events without a time go last, in that order.
   * @param {(id: string) => string} [outletName] for records that only carry an id
   */
  function timeline({ uid, date, orders = [], collections = [], visits = [], attendance = [], outletName = () => '' }) {
    const ev = [];
    const name = (x) => x.outletName || outletName(x.outletId) || '';
    attendance.filter((a) => a.userId === uid && a.date === date).forEach((a) => {
      if (a.checkInTime) ev.push({ time: a.checkInTime, kind: 'checkin', title: 'Checked in', photo: a.checkInPhoto || '' });
      if (a.checkOutTime) ev.push({ time: a.checkOutTime, kind: 'checkout', title: 'Checked out', photo: a.checkOutPhoto || '' });
    });
    orders.filter((o) => o.createdBy === uid && o.date === date).forEach((o) => ev.push({
      time: timeOf(o), kind: o.status === 'Cancelled' ? 'cancelled' : 'order', title: name(o),
      detail: `${o.id || ''}${o.status ? ' · ' + o.status : ''}`, amount: num(o.total),
    }));
    visits.filter((v) => v.createdBy === uid && v.date === date).forEach((v) => ev.push({
      time: timeOf(v), kind: 'visit', title: name(v), detail: v.reason || 'Visited, no order',
    }));
    collections.filter((c) => c.createdBy === uid && c.date === date).forEach((c) => ev.push({
      time: timeOf(c), kind: 'collection', title: name(c), detail: c.mode || '', amount: num(c.amount),
    }));
    const order = { checkin: 0, order: 1, cancelled: 1, visit: 1, collection: 1, checkout: 2 };
    return ev.sort((a, b) => (!a.time) - (!b.time) || (a.time || '').localeCompare(b.time || '') || order[a.kind] - order[b.kind]);
  }

  /** A day's totals from its timeline. */
  function daySummary(events) {
    const orders = events.filter((e) => e.kind === 'order');
    const timed = events.filter((e) => e.time).map((e) => e.time).sort();
    return {
      orders: orders.length,
      sales: rm(orders.reduce((s, e) => s + num(e.amount), 0)),
      visits: events.filter((e) => e.kind === 'visit').length,
      collected: rm(events.filter((e) => e.kind === 'collection').reduce((s, e) => s + num(e.amount), 0)),
      first: timed[0] || '',
      last: timed[timed.length - 1] || '',
    };
  }

  const api = { performance, timeline, timeOf, daySummary };
  root.RepReports = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
