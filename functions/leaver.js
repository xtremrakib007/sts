// ═══════════════ LEAVER CHECKLIST ═══════════════
// When HR sets a last working day (ERP → Employees → Job: Serving notice /
// Left), the ERP shows what the person still holds or owes, so it is handed
// back before they go:
//   💵 cash collected and not handed over     ⚠️ cash shortages still open
//   💳 staff advance still owed               🏪 outlets they look after
//   🗺️ routes they run or deliver             📦 open orders they took
//   🚚 the van assigned to them               📥 approvals waiting on them
//   🧰 company assets they hold (phone, freezer, vehicle…)
// Outlets, routes, the van and assets are handed to someone else in one
// press; the rest is settled on its own page, or HR ticks it with a note
// (e.g. "taken from the final pay").
//
// The server (functions leaverDaily) reminds HR and the Directors 3 days
// before the last day while anything is open, and on the day after the last
// day switches the account off and signs the person out everywhere.
//
// One file for the ERP (/vendor/leaver.js) and the server
// (functions/leaver.js is an exact copy). Tested in tests/leaver.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Leaver = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => (v == null ? '' : String(v));
  const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(str(d));
  const dayMs = (d) => Date.parse(str(d) + 'T00:00:00Z');

  // key → icon, label, the ERP page that settles it, how, and whether it can
  // be handed to someone else here.
  const ITEMS = [
    { key: 'cash', icon: '💵', label: 'Cash not handed over', page: 'cashHandover', how: 'They hand it to the cashier (Sales App → Cash handover).' },
    { key: 'shortage', icon: '⚠️', label: 'Cash shortages still open', page: 'cashHandover', how: 'Resolve each shortage: paid back, taken from the final pay, found or written off.' },
    { key: 'advance', icon: '💳', label: 'Staff advance still owed', page: 'staffAdvances', how: 'Collect it, or take it from the final pay (HR → Payroll).' },
    { key: 'outlets', icon: '🏪', label: 'Outlets they look after', page: '', how: 'Give them to another rep.', handover: true },
    { key: 'routes', icon: '🗺️', label: 'Routes they run or deliver', page: '', how: 'Give them to someone else.', handover: true },
    { key: 'orders', icon: '📦', label: 'Open orders they took', page: 'salesOrders', how: 'Make sure each is delivered or cancelled; the outlets go to the new rep.' },
    { key: 'van', icon: '🚚', label: 'Van assigned to them', page: 'vans', how: 'Count the van stock back in (Vans), then give the van to someone else.', handover: true },
    { key: 'approvals', icon: '📥', label: 'Approvals waiting on them', page: 'approvals', how: 'Decide them, name an acting approver, or give the role to someone else (👥 Staff roles).' },
    { key: 'assets', icon: '🧰', label: 'Company assets they hold', page: 'fixedAssets', how: 'Get them back, then give them to someone else.', handover: true },
  ];
  const HANDOVER = ITEMS.filter((i) => i.handover).map((i) => i.key);
  // Roles that can take over outlets and routes.
  const FIELD_ROLES = ['sales_rep', 'sub_admin', 'delivery_man', 'driver', 'dic', 'admin'];
  const REMIND_DAYS = 3;
  const CLOSE_WITHIN = 14;
  const MAX_NOTE = 200;

  /** Days from today to the last day (negative once it has passed). */
  function daysLeft(lastDay, today) {
    if (!isDay(lastDay) || !isDay(today)) return null;
    return Math.round((dayMs(lastDay) - dayMs(today)) / 864e5);
  }

  /** An employee record that is leaving: serving notice or left, with a last day. */
  const isLeaving = (e) => !!e && ['notice', 'left'].includes(str(e.status)) && isDay(e.leaveDate);

  /** Order still on its way (not delivered, cancelled, rejected or failed). */
  function isOpenOrder(o) {
    if (!o || o.appDeleted) return false;
    const s = str(o.status).toLowerCase(), d = str(o.deliveryStatus).toLowerCase();
    return !['delivered', 'cancelled', 'canceled', 'rejected', 'failed', 'returned'].includes(s)
      && !['delivered', 'partially_delivered', 'failed', 'cancelled'].includes(d);
  }

  /** Cash collections by this person not in any of their handovers. */
  function cashNotHanded(collections, handovers, uid) {
    const handed = new Set((handovers || []).flatMap((h) => (h.lines || []).map((l) => l.id)).filter(Boolean));
    const dropped = (c) => c.appDeleted || ['rejected', 'void', 'voided', 'bounced'].includes(str(c.status).toLowerCase());
    const lines = (collections || []).filter((c) => c && c.createdBy === uid && /^cash$/i.test(str(c.mode)) && !dropped(c)
      && num(c.amount) > 0 && !handed.has(c.id));
    const days = [...new Set(lines.map((c) => str(c.date)))].sort();
    return { amount: r2(lines.reduce((s, c) => s + num(c.amount), 0)), count: lines.length, days };
  }

  /** Outstanding balance of an advance (approved or repaying). */
  function advanceOwed(a) {
    if (!a || !['approved', 'active'].includes(a.status)) return 0;
    const principal = num(a.approvedAmount != null ? a.approvedAmount : a.amount);
    const repaid = (a.repayments || []).reduce((s, r) => s + num(r.amount), 0);
    return r2(Math.max(0, principal - repaid));
  }

  /**
   * The checklist.
   * p: { uid, cash: {amount, count, days}, shortages: [handover], advances: [advance],
   *      outlets: [outlet], routes: [route], orders: [order], van: warehouse|null,
   *      vanStock: [{name, qty}], approvals: {count, onlyThem}, assets: [asset],
   *      ticks: { key: {by, byName, at, note} } }
   * @return {{items, open, owed}}
   */
  function build(p) {
    p = p || {};
    const ticks = p.ticks || {};
    const out = {};
    const cash = p.cash || { amount: 0, count: 0, days: [] };
    out.cash = { count: cash.count || 0, amount: r2(cash.amount),
      lines: (cash.days || []).length ? [`${cash.count} cash collection(s) from ${cash.days[0]}${cash.days.length > 1 ? ' to ' + cash.days[cash.days.length - 1] : ''}`] : [] };
    const sh = (p.shortages || []).filter((h) => h && h.status === 'short');
    out.shortage = { count: sh.length, amount: r2(sh.reduce((s, h) => s + Math.abs(Math.min(0, num(h.diff))), 0)),
      lines: sh.map((h) => `${str(h.date)}: short ${r2(Math.abs(num(h.diff))).toFixed(2)}`) };
    const adv = (p.advances || []).map((a) => ({ a, owed: advanceOwed(a) })).filter((x) => x.owed > 0);
    out.advance = { count: adv.length, amount: r2(adv.reduce((s, x) => s + x.owed, 0)),
      lines: adv.map((x) => `${str(x.a.type || 'advance')}: ${x.owed.toFixed(2)} still owed`) };
    const outlets = p.outlets || [];
    out.outlets = { count: outlets.length, amount: 0, ids: outlets.map((o) => o.id), lines: outlets.slice(0, 50).map((o) => str(o.name || o.shopName || o.id)) };
    const routes = p.routes || [];
    out.routes = { count: routes.length, amount: 0, ids: routes.map((r) => r.id), lines: routes.map((r) => str(r.name || r.id)) };
    const orders = (p.orders || []).filter(isOpenOrder);
    out.orders = { count: orders.length, amount: r2(orders.reduce((s, o) => s + num(o.total), 0)),
      lines: orders.slice(0, 50).map((o) => `${str(o.date)} ${str(o.outletName || o.customer || o.id)}: ${r2(o.total).toFixed(2)}`) };
    const stock = (p.vanStock || []).filter((l) => num(l.qty) > 0);
    out.van = { count: p.van ? 1 : 0, amount: 0, ids: p.van ? [p.van.id] : [],
      lines: p.van ? [`${str(p.van.name || p.van.id)}${stock.length ? `: ${stock.length} product(s) still on the van` : ''}`] : [] };
    const ap = p.approvals || { count: 0, onlyThem: 0 };
    out.approvals = { count: num(ap.count), amount: 0,
      lines: num(ap.count) ? [`${num(ap.count)} waiting${num(ap.onlyThem) ? `, ${num(ap.onlyThem)} with nobody else to decide` : ''}`] : [] };
    const assets = (p.assets || []).filter((a) => a && a.status !== 'disposed');
    out.assets = { count: assets.length, amount: 0, ids: assets.map((a) => a.id), lines: assets.map((a) => `${str(a.name)}${a.serialNo ? ' (' + str(a.serialNo) + ')' : ''}`) };

    const items = ITEMS.map((i) => {
      const v = out[i.key];
      const has = v.count > 0 || v.amount > 0;
      const tick = ticks[i.key] || null;
      return { ...i, ...v, has, tick, open: has && !tick };
    });
    return { items, open: items.filter((i) => i.open).length, owed: r2(out.advance.amount + out.shortage.amount + out.cash.amount) };
  }

  /** Why someone cannot take over this kind of item ('' when they can). */
  function handoverProblem(kind, from, to) {
    if (!HANDOVER.includes(kind)) return 'This cannot be handed over here.';
    if (!to || !to.uid) return 'Choose who takes it over.';
    if (to.uid === (from && from.uid)) return 'Choose someone else.';
    if (['disabled', 'inactive', 'left'].includes(str(to.status))) return 'They are not working any more.';
    if (['outlets', 'routes', 'van'].includes(kind) && !FIELD_ROLES.includes(str(to.role))) return 'Choose a rep, delivery man, driver or manager.';
    return '';
  }

  /** Why HR cannot tick this item ('' when they can). */
  function tickProblem(key, note) {
    if (!ITEMS.some((i) => i.key === key)) return 'Unknown item.';
    if (str(note).trim().length < 3) return 'Say how it was settled.';
    if (str(note).length > MAX_NOTE) return `At most ${MAX_NOTE} characters.`;
    return '';
  }

  /** Remind HR and the Directors today? (3 days before, once, while anything is open.) */
  function remindToday(emp, today, rec) {
    if (!isLeaving(emp)) return false;
    const d = daysLeft(emp.leaveDate, today);
    return d != null && d <= REMIND_DAYS && d >= 0 && str((rec || {}).remindedFor) !== str(emp.leaveDate);
  }

  /**
   * Switch the account off today? From the day after the last day, once.
   * Only last days in the past CLOSE_WITHIN days: people marked Left long
   * ago are not switched off suddenly (the owner does that in Who has access).
   */
  function closeToday(emp, today, rec) {
    if (!isLeaving(emp)) return false;
    const d = daysLeft(emp.leaveDate, today);
    return d != null && d < 0 && d >= -CLOSE_WITHIN && str((rec || {}).closedFor) !== str(emp.leaveDate);
  }

  function reminderText(name, lastDay, open) {
    return { title: `🚪 ${name} leaves on ${lastDay}`, body: `${open.length} thing(s) still to hand back: ${open.map((i) => i.label.toLowerCase()).join(', ')}. ERP → Leavers.` };
  }

  return { ITEMS, HANDOVER, FIELD_ROLES, REMIND_DAYS, CLOSE_WITHIN, MAX_NOTE, daysLeft, isLeaving, isOpenOrder, cashNotHanded, advanceOwed,
    build, handoverProblem, tickProblem, remindToday, closeToday, reminderText };
});
