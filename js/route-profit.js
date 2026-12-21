// ═══════════════ ROUTE PROFIT: delivery cost per drop ═══════════════
// What each delivery route earns against what it costs to deliver, for a
// month. Normal orders go on the distribution schedule; this shows which
// routes pay for their trips.
//
// Earnings per route: the gross profit on what was delivered (delivered value
// minus the cost of goods from the stock ledger's sale entries), plus agreed
// urgent delivery charges.
// Delivery cost per route:
//   road     the delivery man's road spending on their cash handover (fuel,
//            toll, parking, repairs…), shared over the routes they delivered
//            that day;
//   vehicle  expenses on the delivery-cost accounts (default 6300 Transport &
//            fuel): to the route named on the expense, else shared by drops;
//   pay      delivery men's and drivers' payslips (employer cost), shared
//            over the routes they delivered that month;
//   rental   rented transport for urgent orders (its cost on the order).
// A drop is one delivered order.
//
// Smallest worthwhile order: the order whose gross profit covers the route's
// cost per drop (cost per drop ÷ the route's gross margin), rounded up to 10.
// The ERP can save these as minimum orders; the Sales App then warns the rep
// below them (belowMin).
//
// The server works the month out (functions/index.js _routeProfitRun) into
// stsb_route_profit/{YYYY-MM}; ERP → 🚚 Route profit shows it.
// One file for the app (js/), the server (functions/route-profit.js is an
// exact copy) and the ERP (vendor copy). Tested in tests/route-profit.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const NO_ROUTE = '— No route —';
  const DEFAULT_ACCOUNTS = [6300];
  const MALAYSIA_MIN = 480;

  const COSTS = {
    road: '⛽ Road spending (handovers)',
    vehicle: '🚚 Vehicle & transport expenses',
    pay: '🧑‍✈️ Delivery staff pay',
    rental: '⚡ Rented transport (urgent)',
  };

  /** First and last day of a month 'YYYY-MM'. */
  function monthRange(month) {
    if (!/^\d{4}-\d{2}$/.test(str(month))) return null;
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
  }

  /** The month before 'YYYY-MM'. */
  function prevMonth(month) {
    const [y, m] = month.split('-').map(Number);
    return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }

  /** Local day of a date (ISO text, Date or Firestore timestamp). */
  function dayOf(v, tzOffsetMin) {
    if (!v) return '';
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const d = typeof v.toDate === 'function' ? v.toDate() : new Date(v);
    if (Number.isNaN(d.getTime())) return '';
    const off = tzOffsetMin == null ? MALAYSIA_MIN : tzOffsetMin;
    return new Date(d.getTime() + off * 60000).toISOString().slice(0, 10);
  }

  const routeOf = (o) => str(o && o.outletRoute) || NO_ROUTE;
  const isDelivered = (o) => !!o && !o.appDeleted && o.status !== 'cancelled'
    && (o.status === 'delivered' || o.deliveryStatus === 'delivered' || o.deliveryStatus === 'partially_delivered');
  const deliveredValue = (o) => num(o.deliveredTotal != null ? o.deliveredTotal : o.total);
  // An expense counts when it is not void and its approval (if any) went through.
  const expenseCounts = (e) => !!e && e.status !== 'void' && !['pending', 'rejected'].includes(str(e.approval && e.approval.status));

  /** Share `amount` over keys by weight; returns {key: share}. Rounds, keeping the total. */
  function share(amount, weights) {
    const keys = Object.keys(weights).filter((k) => weights[k] > 0);
    const total = keys.reduce((s, k) => s + weights[k], 0);
    const out = {};
    if (!total || !amount) return out;
    let left = r2(amount);
    keys.forEach((k, i) => {
      const part = i === keys.length - 1 ? left : r2((amount * weights[k]) / total);
      out[k] = part;
      left = r2(left - part);
    });
    return out;
  }

  /**
   * The month's route profit.
   * @param {object} p
   * @param {string} p.month 'YYYY-MM'
   * @param {object[]} p.orders ERP orders (stsb_orders)
   * @param {object[]} [p.ledger] stock ledger entries (type 'sale', ref = order number, value negative)
   * @param {object[]} [p.handovers] cash handovers {by, date, status, expenses: [{kind, amount}]}
   * @param {object[]} [p.expenses] ERP expenses {date, amount, account, route?, status, approval?}
   * @param {object[]} [p.payslips] {uid, month, employerCost, gross, status}
   * @param {object} [p.cfg] {accounts: [6300]}
   * @param {number} [p.tzOffsetMin]
   */
  function build(p) {
    const range = monthRange(p.month);
    if (!range) throw new Error('month must be YYYY-MM');
    const inMonth = (d) => !!d && d >= range.from && d <= range.to;
    const tz = p.tzOffsetMin;
    const accounts = (p.cfg && Array.isArray(p.cfg.accounts) && p.cfg.accounts.length ? p.cfg.accounts : DEFAULT_ACCOUNTS).map(Number);

    const rows = {};
    const row = (k) => (rows[k] = rows[k] || {
      route: k, drops: 0, outlets: new Set(), sales: 0, cogs: 0, noCost: 0, urgentCharges: 0,
      costs: { road: 0, vehicle: 0, pay: 0, rental: 0 },
    });
    const unallocated = { road: 0, vehicle: 0, pay: 0 };

    // Cost of goods by order number (the ledger's sale entries).
    const cogsBy = {};
    (p.ledger || []).forEach((e) => {
      if (!e || e.type !== 'sale' || !e.ref) return;
      cogsBy[e.ref] = (cogsBy[e.ref] || 0) - num(e.value);
    });

    // Drops: per route, per person per day, per person in the month.
    const personDay = {}; // uid|day → {route: drops}
    const personMonth = {}; // uid → {route: drops}
    const routeDrops = {}; // route → drops
    const add = (m, k, route) => { m[k] = m[k] || {}; m[k][route] = (m[k][route] || 0) + 1; };
    const delivered = (p.orders || []).filter((o) => isDelivered(o) && inMonth(dayOf(o.deliveredAt || o.deliveryDate, tz)));
    delivered.forEach((o) => {
      const route = routeOf(o);
      const r = row(route);
      const ref = o.orderId || o.id;
      r.drops++;
      if (o.outletId) r.outlets.add(o.outletId);
      r.sales += deliveredValue(o);
      if (cogsBy[ref] != null) r.cogs += cogsBy[ref];
      else r.noCost++;
      routeDrops[route] = (routeDrops[route] || 0) + 1;
      // Urgent delivery by rented transport: its charge and its rental.
      if (o.urgentState === 'sent') {
        r.urgentCharges += Math.max(0, num(o.urgentCharge));
        r.costs.rental += Math.max(0, num(o.urgentCost));
      }
      const day = dayOf(o.deliveredAt || o.deliveryDate, tz);
      for (const uid of new Set([str(o.deliveryManId), str(o.driverId)].filter(Boolean))) {
        add(personDay, `${uid}|${day}`, route);
        add(personMonth, uid, route);
      }
    });

    // Road spending on cash handovers: the routes that person delivered that day.
    (p.handovers || []).forEach((h) => {
      if (!h || !inMonth(str(h.date)) || h.status === 'rejected') return;
      const spent = (Array.isArray(h.expenses) ? h.expenses : []).reduce((s, x) => s + Math.max(0, num(x && x.amount)), 0);
      if (!spent) return;
      const w = personDay[`${str(h.by)}|${h.date}`] || personMonth[str(h.by)];
      if (!w) { unallocated.road += spent; return; }
      Object.entries(share(spent, w)).forEach(([route, v]) => { row(route).costs.road += v; });
    });

    // Vehicle and transport expenses: the route named, else by drops.
    (p.expenses || []).forEach((e) => {
      if (!expenseCounts(e) || !inMonth(dayOf(e.date, tz)) || !accounts.includes(Number(e.account))) return;
      const amt = Math.max(0, num(e.amount));
      const named = str(e.route);
      if (named && rows[named]) { rows[named].costs.vehicle += amt; return; }
      if (!Object.keys(routeDrops).length) { unallocated.vehicle += amt; return; }
      Object.entries(share(amt, routeDrops)).forEach(([route, v]) => { row(route).costs.vehicle += v; });
    });

    // Delivery staff pay: each person's payslip over the routes they delivered.
    const slips = {};
    (p.payslips || []).forEach((s) => {
      if (!s || s.month !== p.month || s.status === 'void' || !s.uid) return;
      slips[s.uid] = (slips[s.uid] || 0) + Math.max(0, num(s.employerCost != null ? s.employerCost : s.gross));
    });
    Object.entries(slips).forEach(([uid, cost]) => {
      const w = personMonth[uid];
      if (!w) return; // not delivery staff this month
      Object.entries(share(cost, w)).forEach(([route, v]) => { row(route).costs.pay += v; });
    });

    const finish = (r) => {
      const cost = r.costs.road + r.costs.vehicle + r.costs.pay + r.costs.rental;
      const gross = r.sales - r.cogs;
      const marginPct = r.sales > 0 && r.cogs > 0 ? (gross / r.sales) * 100 : null;
      const costPerDrop = r.drops ? cost / r.drops : 0;
      const minOrder = marginPct && marginPct > 0 && costPerDrop > 0 ? Math.ceil(costPerDrop / (marginPct / 100) / 10) * 10 : null;
      const profit = gross + r.urgentCharges - cost;
      return {
        route: r.route, drops: r.drops, outlets: r.outlets instanceof Set ? r.outlets.size : num(r.outlets),
        sales: r2(r.sales), cogs: r2(r.cogs), gross: r2(gross), noCost: r.noCost, urgentCharges: r2(r.urgentCharges),
        costs: { road: r2(r.costs.road), vehicle: r2(r.costs.vehicle), pay: r2(r.costs.pay), rental: r2(r.costs.rental) },
        cost: r2(cost), costPerDrop: r2(costPerDrop), avgOrder: r.drops ? r2(r.sales / r.drops) : 0,
        marginPct: marginPct == null ? null : r2(marginPct),
        costPct: r.sales > 0 ? r2((cost / r.sales) * 100) : null,
        profit: r2(profit), losing: r.drops > 0 && profit < 0, minOrder,
      };
    };
    const list = Object.values(rows).map(finish).sort((a, b) => a.profit - b.profit || a.route.localeCompare(b.route));
    const t = Object.values(rows).reduce((s, r) => {
      s.drops += r.drops; s.sales += r.sales; s.cogs += r.cogs; s.noCost += r.noCost; s.urgentCharges += r.urgentCharges;
      r.outlets.forEach((x) => s.outlets.add(x));
      for (const k of Object.keys(COSTS)) s.costs[k] += r.costs[k];
      return s;
    }, { route: 'All routes', drops: 0, outlets: new Set(), sales: 0, cogs: 0, noCost: 0, urgentCharges: 0, costs: { road: 0, vehicle: 0, pay: 0, rental: 0 } });
    const totals = finish(t);
    return {
      month: p.month, routes: list, totals, accounts,
      unallocated: { road: r2(unallocated.road), vehicle: r2(unallocated.vehicle) },
      losing: list.filter((r) => r.losing).map((r) => r.route),
    };
  }

  /**
   * The saved minimum order for a route, when the order is below it (Sales App warning).
   * @param {object|null} cfg stsb_config/routeProfit {minOn, minOrders: {route: amount}}
   * @param {string} route the outlet's route
   * @param {number} total the order value
   * @return {number|null} the minimum, or null when fine
   */
  function belowMin(cfg, route, total) {
    if (!cfg || cfg.minOn !== true || !cfg.minOrders) return null;
    const min = num(cfg.minOrders[str(route) || NO_ROUTE]);
    return min > 0 && num(total) < min ? min : null;
  }

  /**
   * Clean minimum orders from the ERP form: positive amounts, at most 2 decimals, at most 200 routes.
   * @param {object} m {route: amount}
   * @return {object}
   */
  function cleanMinOrders(m) {
    const out = {};
    Object.entries(m || {}).slice(0, 200).forEach(([k, v]) => {
      const route = str(k).slice(0, 80);
      const amt = r2(v);
      if (route && amt > 0 && amt <= 100000) out[route] = amt;
    });
    return out;
  }

  /** The Director Dashboard line: delivery cost as a share of sales. */
  function dashLine(doc) {
    const t = doc && doc.totals;
    if (!t || !t.drops) return null;
    return {
      costPct: t.costPct, costPerDrop: t.costPerDrop, losing: (doc.losing || []).length,
      text: `${t.costPct == null ? '—' : t.costPct.toFixed(1) + '%'} of sales · ${t.drops} drops`,
    };
  }

  const api = { COSTS, NO_ROUTE, DEFAULT_ACCOUNTS, monthRange, prevMonth, dayOf, routeOf, isDelivered, share, build, belowMin, cleanMinOrders, dashLine };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RouteProfit = api;
})(typeof window !== 'undefined' ? window : globalThis);
