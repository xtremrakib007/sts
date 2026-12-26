// ═══════════════ RsSmart live demo: the sample company ═══════════════
// "Maju Jaya Distributors (Demo)", a small FMCG distributor in Ipoh, Perak.
// buildDemo({ today }) returns everything the demo's Firestore and logins
// hold, the same shapes the Sales App and ERP write. Deterministic for a
// day (a seeded random), so a reset gives the same company, with the
// last 30 days of orders and payments moved up to today.
// Generic product names only: no real brands.
'use strict';

const { categoryOf } = require('../../js/outlet-import.js');

const ZONE = { id: 'ipoh', name: 'Ipoh' };

/** The logins shown on the website's demo page. Passwords are public on purpose. */
const ACCOUNTS = [
  { key: 'owner', uid: 'demo-owner', email: 'owner@demo.rssmart.org', name: 'Faridah (Owner)', role: 'admin', isOwner: true, app: 'erp',
    title: 'Owner', what: 'Everything: dashboard, ERP, approvals, reports' },
  { key: 'rep', uid: 'demo-rep', email: 'rep@demo.rssmart.org', name: 'Aiman (Sales rep)', role: 'sales_rep', app: 'sales',
    title: 'Sales rep', what: "Today's route, take orders, collect payments" },
  { key: 'driver', uid: 'demo-driver', email: 'driver@demo.rssmart.org', name: 'Hafiz (Driver)', role: 'delivery_man', app: 'sales',
    title: 'Driver', what: 'Deliveries, signed invoices, cash collected' },
  { key: 'store', uid: 'demo-store', email: 'store@demo.rssmart.org', name: 'Mei Ling (Storekeeper)', role: 'storeman', app: 'erp',
    title: 'Storekeeper', what: 'Stock, van loading, receiving goods' },
];
const PASSWORD = 'RsSmartDemo1';
const OTHER_STAFF = [
  { uid: 'demo-rep2', email: 'siti@demo.rssmart.org', name: 'Siti Nur', role: 'sales_rep' },
  { uid: 'demo-rep3', email: 'raj@demo.rssmart.org', name: 'Rajesh Kumar', role: 'sales_rep' },
];

const PRODUCTS = [
  // name, sku, category, unit, price per piece, cost, pieces per carton
  ['Chocolate Malt Drink 1kg', 'MJD-001', 'Beverages', 'tin', 24.9, 19.5, 12],
  ['3-in-1 Instant Coffee 30s', 'MJD-002', 'Beverages', 'pack', 15.5, 11.8, 24],
  ['Isotonic Drink 500ml', 'MJD-003', 'Beverages', 'bottle', 2.6, 1.7, 24],
  ['Cola Soft Drink 1.5L', 'MJD-004', 'Beverages', 'bottle', 4.2, 3.0, 12],
  ['UHT Full Cream Milk 1L', 'MJD-005', 'Dairy', 'carton', 7.4, 5.9, 12],
  ['Sweetened Condensed Milk 500g', 'MJD-006', 'Dairy', 'tin', 4.5, 3.4, 48],
  ['Evaporated Milk 390g', 'MJD-007', 'Dairy', 'tin', 3.6, 2.7, 48],
  ['White Bread 600g', 'MJD-008', 'Bakery', 'loaf', 4.3, 3.2, 20],
  ['Cream Crackers 400g', 'MJD-009', 'Biscuits', 'pack', 6.2, 4.6, 12],
  ['Chocolate Wafer Box 24s', 'MJD-010', 'Biscuits', 'box', 12.9, 9.6, 12],
  ['Instant Noodles Curry 5x80g', 'MJD-011', 'Noodles', 'pack', 5.9, 4.4, 8],
  ['Instant Noodles Chicken 5x80g', 'MJD-012', 'Noodles', 'pack', 5.9, 4.4, 8],
  ['Jasmine Fragrant Rice 10kg', 'MJD-013', 'Rice & Oil', 'bag', 38.5, 33.0, 1],
  ['Palm Cooking Oil 5kg', 'MJD-014', 'Rice & Oil', 'bottle', 31.9, 27.2, 4],
  ['Sardines in Tomato Sauce 425g', 'MJD-015', 'Canned', 'tin', 6.8, 5.0, 24],
  ['Chilli Sauce 340g', 'MJD-016', 'Sauces', 'bottle', 4.9, 3.5, 24],
  ['Soy Sauce 640ml', 'MJD-017', 'Sauces', 'bottle', 5.5, 3.9, 12],
  ['Laundry Detergent 2kg', 'MJD-018', 'Household', 'pack', 18.9, 14.6, 6],
  ['Dishwashing Liquid 900ml', 'MJD-019', 'Household', 'bottle', 7.9, 5.6, 12],
  ['Bath Tissue 10 rolls', 'MJD-020', 'Household', 'pack', 13.5, 10.1, 6],
];

const ROUTES = [
  { id: 'r-garden', name: 'Ipoh Garden', days: ['mon', 'thu'], rep: 'demo-rep' },
  { id: 'r-menglembu', name: 'Menglembu', days: ['tue', 'fri'], rep: 'demo-rep2' },
  { id: 'r-bercham', name: 'Bercham & Tasek', days: ['wed', 'sat'], rep: 'demo-rep3' },
];

// name, category, area, route, lat, lng, payment
const OUTLETS = [
  ['Kedai Runcit Maju', 'Grocery', 'Ipoh Garden', 'r-garden', 4.6205, 101.1084, 'credit'],
  ['Pasar Mini Aman', 'Mini market', 'Ipoh Garden', 'r-garden', 4.6189, 101.1121, 'credit'],
  ['Kedai Ah Seng', 'Grocery', 'Ipoh Garden', 'r-garden', 4.6231, 101.1047, 'cash'],
  ['Mini Mart Jaya', 'Mini market', 'Ipoh Garden', 'r-garden', 4.6168, 101.1063, 'credit'],
  ['Restoran Selera Kampung', 'Restaurant', 'Ipoh Garden', 'r-garden', 4.6247, 101.1102, 'cash'],
  ['Kedai Makan Mak Long', 'Restaurant', 'Ipoh Garden', 'r-garden', 4.6212, 101.1139, 'cash'],
  ['Cafe Ipoh Lama', 'Cafe', 'Ipoh Garden', 'r-garden', 4.6196, 101.1018, 'credit'],
  ['Pasaraya Garden Fresh', 'Supermarket', 'Ipoh Garden', 'r-garden', 4.6254, 101.1071, 'credit'],
  ['Kedai Serbaneka Sri', 'Grocery', 'Ipoh Garden', 'r-garden', 4.6177, 101.1095, 'cash'],
  ['Kedai Runcit Hj Osman', 'Grocery', 'Ipoh Garden', 'r-garden', 4.6223, 101.1158, 'credit'],
  ['Menglembu Mini Market', 'Mini market', 'Menglembu', 'r-menglembu', 4.5671, 101.0466, 'credit'],
  ['Kedai Kopi Hup Kee', 'Cafe', 'Menglembu', 'r-menglembu', 4.5652, 101.0491, 'cash'],
  ['Pasar Mini Seri Menglembu', 'Mini market', 'Menglembu', 'r-menglembu', 4.5689, 101.0438, 'credit'],
  ['Kedai Runcit Lim', 'Grocery', 'Menglembu', 'r-menglembu', 4.5643, 101.0452, 'cash'],
  ['Restoran Nasi Kandar Al-Amin', 'Restaurant', 'Menglembu', 'r-menglembu', 4.5664, 101.0507, 'credit'],
  ['Kedai Serbaguna Murni', 'Grocery', 'Menglembu', 'r-menglembu', 4.5698, 101.0479, 'cash'],
  ['Mart 24 Menglembu', 'Convenience', 'Menglembu', 'r-menglembu', 4.5635, 101.0484, 'credit'],
  ['Kedai Ali Bistari', 'Grocery', 'Menglembu', 'r-menglembu', 4.5706, 101.0451, 'cash'],
  ['Kantin Sekolah Seri', 'Canteen', 'Menglembu', 'r-menglembu', 4.5658, 101.0423, 'credit'],
  ['Kedai Runcit Pak Mat', 'Grocery', 'Menglembu', 'r-menglembu', 4.5681, 101.0517, 'cash'],
  ['Bercham Fresh Mart', 'Supermarket', 'Bercham', 'r-bercham', 4.6402, 101.1351, 'credit'],
  ['Kedai Runcit Chong', 'Grocery', 'Bercham', 'r-bercham', 4.6387, 101.1329, 'cash'],
  ['Pasar Mini Tasek Indah', 'Mini market', 'Tasek', 'r-bercham', 4.6513, 101.1276, 'credit'],
  ['Restoran Tomyam Bercham', 'Restaurant', 'Bercham', 'r-bercham', 4.6419, 101.1372, 'cash'],
  ['Kedai Kak Yah', 'Grocery', 'Tasek', 'r-bercham', 4.6528, 101.1298, 'cash'],
  ['Mini Market Sinar', 'Mini market', 'Bercham', 'r-bercham', 4.6371, 101.1388, 'credit'],
  ['Kedai Serbaneka Tasek', 'Grocery', 'Tasek', 'r-bercham', 4.6497, 101.1254, 'cash'],
  ['Cafe Bercham Corner', 'Cafe', 'Bercham', 'r-bercham', 4.6431, 101.1314, 'credit'],
  ['Kedai Runcit Ravi', 'Grocery', 'Bercham', 'r-bercham', 4.6395, 101.1407, 'cash'],
  ['Pasaraya Tasek Jaya', 'Supermarket', 'Tasek', 'r-bercham', 4.6541, 101.1269, 'credit'],
];

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** A small seeded random (mulberry32), so the same day gives the same data. */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const r2 = (n) => Math.round(n * 100) / 100;
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (day, n) => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const code = (rand) => Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(rand() * 32)]).join('');

/**
 * Everything the demo holds, for `today` (YYYY-MM-DD, Malaysia time).
 * Returns { zone, accounts, password, users, routes, products, outlets, orders, collections, inventory, company }.
 */
function buildDemo({ today }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))) throw new Error('today must be YYYY-MM-DD');
  const rand = rng(20261226);
  // A time on `day` in Malaysia (UTC+8), for hours 8–23.
  const at = (day, hour, min = 0) => `${day}T${String(hour - 8).padStart(2, '0')}:${String(min).padStart(2, '0')}:00.000Z`;
  const created = `${addDays(today, -120)}T01:00:00.000Z`;

  const staff = [...ACCOUNTS, ...OTHER_STAFF].map((a) => ({
    uid: a.uid, name: a.name, email: a.email, role: a.role,
    ...(a.isOwner ? { isOwner: true, zoneId: null, zoneName: null } : { zoneId: ZONE.id, zoneName: ZONE.name }),
    phone: '', status: 'active', createdAt: created, demo: true,
  }));
  const repName = Object.fromEntries(staff.map((s) => [s.uid, s.name]));

  const routes = ROUTES.map((r) => ({
    id: r.id, name: r.name, description: `${r.name} shops`, days: r.days,
    repId: r.rep, delivManId: 'demo-driver', zoneId: ZONE.id, createdBy: 'demo-owner', createdAt: created, updatedAt: created,
  }));
  const routeName = Object.fromEntries(routes.map((r) => [r.id, r.name]));
  const routeRep = Object.fromEntries(ROUTES.map((r) => [r.id, r.rep]));

  const products = PRODUCTS.map(([name, sku, category, unit, price, cost, ctnSize], i) => ({
    id: `p${String(i + 1).padStart(2, '0')}`, name, sku, category, unit, price, cost,
    ctnSize, ctnPrice: r2(price * ctnSize * 0.97), stockStatus: 'in_stock', description: '', photo: '',
    createdAt: created, updatedAt: created, updatedBy: 'demo-owner',
  }));

  const COLORS = ['#22c55e', '#3b82f6', '#a855f7', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899'];
  const outlets = OUTLETS.map(([name, category, area, route, lat, lng, pay], i) => ({
    id: `o${String(i + 1).padStart(2, '0')}`, name, category: categoryOf(category), categoryOthers: '', type: categoryOf(category),
    paymentType: pay, creditTerm: pay === 'credit' ? '30' : '', creditLimit: pay === 'credit' ? 3000 + 500 * (i % 5) : 0, creditCustomDays: 0,
    creditStatus: pay === 'credit' ? 'approved' : 'none', creditApprovedBy: pay === 'credit' ? 'demo-owner' : undefined,
    area, routeId: route, route: routeName[route],
    contact: ['Encik Rahman', 'Puan Aminah', 'Mr Tan', 'Mr Lee', 'Puan Salmah', 'Mr Kumar'][i % 6],
    phone: `01${2 + (i % 7)}-${String(3000000 + i * 7919).slice(0, 3)} ${String(4000 + i * 37).slice(-4)}`,
    address: `${10 + i}, Jalan ${area} ${1 + (i % 9)}, ${area}, ${i % 2 ? 31400 : 31650} Ipoh, Perak`,
    roc: '', ethnicity: '', signboardPhoto: '', coverPhoto: '',
    assignedRepId: routeRep[route], assignedRepName: repName[routeRep[route]],
    color: COLORS[i % COLORS.length], lat, lng, zoneId: ZONE.id,
    createdBy: routeRep[route], createdByName: repName[routeRep[route]], createdAt: created,
    openingBalance: 0, balanceStatus: 'none', demo: true,
  }));
  for (const o of outlets) if (o.creditApprovedBy === undefined) delete o.creditApprovedBy;

  // ── Orders: the last 30 days, Monday to Saturday, each route on its days. ──
  const orders = [];
  const collections = [];
  for (let back = 30; back >= 0; back--) {
    const day = addDays(today, -back);
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (dow === 0) continue;
    for (const route of ROUTES) {
      if (!route.days.includes(DAY_KEYS[dow]) && rand() > 0.25) continue;
      const shops = outlets.filter((o) => o.routeId === route.id);
      const visits = back === 0 ? 3 : 4 + Math.floor(rand() * 4);
      for (let v = 0; v < visits; v++) {
        const o = shops[Math.floor(rand() * shops.length)];
        const lines = 2 + Math.floor(rand() * 4);
        const picked = new Set();
        const items = [];
        for (let l = 0; l < lines; l++) {
          const p = products[Math.floor(rand() * products.length)];
          if (picked.has(p.id)) continue;
          picked.add(p.id);
          const ctnQty = p.ctnSize > 1 && rand() < 0.45 ? 1 + Math.floor(rand() * 2) : 0;
          const pcsQty = ctnQty ? 0 : (p.ctnSize === 1 ? 1 + Math.floor(rand() * 4) : 3 + Math.floor(rand() * 10));
          const qty = ctnQty * p.ctnSize + pcsQty;
          const total = r2(ctnQty * p.ctnPrice + pcsQty * p.price);
          items.push({ pid: p.id, name: p.name, sku: p.sku, price: p.price, ctnPrice: p.ctnPrice, qty, ctnQty, pcsQty, ctnSize: p.ctnSize, unit: p.unit, total });
        }
        const subtotal = r2(items.reduce((s, i) => s + i.total, 0));
        const status = back >= 3 ? (rand() < 0.04 ? 'Cancelled' : 'Delivered') : back >= 1 ? (rand() < 0.5 ? 'Delivered' : 'Confirmed') : 'Pending';
        const hour = 9 + Math.floor(rand() * 8);
        const createdAt = at(day, hour, Math.floor(rand() * 60));
        const rep = route.rep;
        const id = `ORD-${code(rand)}`;
        orders.push({
          docId: `demo-${id}`, id, outletId: o.id, items, subtotal, total: subtotal,
          requestedItems: [], discount: null, date: day, status, notes: '',
          createdBy: rep, createdByName: repName[rep],
          approvedBy: rep, approvedAt: createdAt, approvedByName: 'Auto (no discount)',
          erpSynced: false, erpHeld: false, creditHold: null, zoneId: ZONE.id,
          createdAt,
          ...(status === 'Delivered' ? { deliveredAt: at(addDays(day, 1), 11), deliveredBy: 'demo-driver', deliveredByName: repName['demo-driver'] } : {}),
          demo: true,
        });
        // Most delivered orders are paid: cash shops at once, credit shops within a few weeks.
        if (status === 'Delivered') {
          const paidLater = o.paymentType === 'credit' ? 7 + Math.floor(rand() * 21) : 1;
          const payDay = addDays(day, paidLater);
          if (payDay <= today && rand() < 0.85) {
            const mode = o.paymentType === 'credit' ? (rand() < 0.6 ? 'bank_transfer' : 'cheque') : 'cash';
            const colId = `COL-${code(rand)}`;
            collections.push({
              docId: `demo-${colId}`, id: colId, outletId: o.id, amount: subtotal, mode, date: payDay,
              paymentRef: mode === 'bank_transfer' ? `DN${code(rand)}` : '', chequeBank: mode === 'cheque' ? 'Maybank' : '',
              chequeDate: mode === 'cheque' ? payDay : '', notes: '', orderId: id, orderDocId: `demo-${id}`,
              createdBy: o.paymentType === 'credit' ? rep : 'demo-driver',
              createdByName: o.paymentType === 'credit' ? repName[rep] : repName['demo-driver'],
              zoneId: ZONE.id, createdAt: at(payDay, 15, Math.floor(rand() * 60)),
              ...(o.paymentType === 'credit' ? {} : { source: 'delivery' }), demo: true,
            });
          }
        }
      }
    }
  }

  // ── Warehouse stock: enough for about two weeks, a few items low. ──
  const sold = {};
  for (const o of orders) if (o.status !== 'Cancelled') for (const i of o.items) sold[i.pid] = (sold[i.pid] || 0) + i.qty;
  const inventory = products.map((p, i) => {
    const perDay = (sold[p.id] || 10) / 26;
    const low = [3, 9, 16].includes(i);
    // Delivered orders take stock off as they are written (the ERP bridge), so the opening
    // covers what the last 30 days sold plus what should be left: ~2 weeks, a few items low.
    const left = Math.max(p.ctnSize, Math.round(perDay * (low ? 3 : 14 + (i % 5) * 3) / p.ctnSize) * p.ctnSize);
    const opening = (sold[p.id] || 0) + left;
    return {
      id: `inv-${p.id}`, name: p.name, sku: p.sku, barcode: `95500${String(1000000 + i * 7331).slice(-7)}`,
      category: p.category, unit: p.unit, ctnSize: p.ctnSize,
      minStock: Math.round(perDay * 5), maxStock: Math.round(perDay * 30),
      costPrice: p.cost, sellingPrice: p.price, supplier: i % 2 ? 'Perak Wholesale Sdn Bhd' : 'Northern Foods Supply',
      notes: '', opening, left, createdAt: created, updatedAt: created, demo: true,
    };
  });

  const company = {
    name: 'Maju Jaya Distributors (Demo)', legalName: 'Maju Jaya Distributors Sdn Bhd (Demo)',
    phone: '05-000 0000', email: 'owner@demo.rssmart.org', address: 'Lot 12, Kawasan Perindustrian Tasek, 31400 Ipoh, Perak',
    demo: true,
  };

  return {
    zone: { ...ZONE, createdAt: created }, accounts: ACCOUNTS, password: PASSWORD,
    users: staff, routes, products, outlets, orders, collections, inventory, company,
  };
}

module.exports = { buildDemo, ACCOUNTS, PASSWORD, ZONE, addDays, rng };
