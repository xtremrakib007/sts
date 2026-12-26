// ═══════════════ SHOPS (OUTLETS) BULK IMPORT ═══════════════
// Reads a CSV (Excel / Google Sheets: Save as CSV) of shops to add:
//   Name, Category, Route, Area, Contact, Phone, Address,
//   Payment, Credit limit, Credit term, Opening balance, Latitude, Longitude, Rep email
// Name, Route and Phone are required. Route matches a route by name.
// Payment: Cash (default) or Credit. Credit term: 7, 14, 30, 45, 60 or
// "bill to bill". Opening balance: what the shop owes today, from the old
// system (approved at once: the person importing is an admin).
// A shop whose name is already in the app, or twice in the sheet, is skipped.
// Used by the Sales App (js/outlets.js: Outlets → 📂 Import) and
// tests/outlet-import.test.js.
(function (root) {
  'use strict';
  const HEADERS = ['Name', 'Category', 'Route', 'Area', 'Contact', 'Phone', 'Address', 'Payment', 'Credit limit', 'Credit term', 'Opening balance', 'Latitude', 'Longitude', 'Rep email'];
  const CATEGORIES = ['restaurant', 'mini_market', 'canteen', 'project_shop', 'wholesale', 'supermarket', 'hypermarket', 'fuel_station', 'others'];
  const TERMS = ['bill_to_bill', '7', '14', '30', '45', '60'];

  /** CSV text → rows of cells (quotes, line breaks in quotes, ";" files). */
  function parseCsv(text) {
    const s = String(text || '').replace(/^\uFEFF/, '');
    const head = s.split(/\r?\n/, 1)[0] || '';
    const sep = !head.includes(',') && head.includes(';') ? ';' : ',';
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') q = false;
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += ch;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
  }

  const key = (h) => String(h || '').toLowerCase().replace(/[^a-z]/g, '');
  const FIELD = {
    name: 'name', outlet: 'name', outletname: 'name', shop: 'name', shopname: 'name', customer: 'name', customername: 'name', kedai: 'name', namakedai: 'name',
    category: 'category', type: 'category', kategori: 'category',
    route: 'route', routename: 'route', laluan: 'route',
    area: 'area', kawasan: 'area', town: 'area', city: 'area',
    contact: 'contact', contactperson: 'contact', owner: 'contact', pic: 'contact',
    phone: 'phone', mobile: 'phone', phoneno: 'phone', tel: 'phone', telefon: 'phone',
    address: 'address', alamat: 'address',
    payment: 'payment', paymenttype: 'payment', terms: 'payment', bayaran: 'payment',
    creditlimit: 'limit', limit: 'limit', had: 'limit', hadkredit: 'limit',
    creditterm: 'term', term: 'term', creditdays: 'term', days: 'term', tempoh: 'term',
    openingbalance: 'opening', balance: 'opening', outstanding: 'opening', owing: 'opening', baki: 'opening', hutang: 'opening',
    latitude: 'lat', lat: 'lat', longitude: 'lng', lng: 'lng', long: 'lng', lon: 'lng',
    repemail: 'rep', rep: 'rep', salesrep: 'rep', salesman: 'rep',
  };

  const str = (v) => String(v == null ? '' : v).trim();
  const num = (v) => { const n = parseFloat(str(v).replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : NaN; };
  const r2 = (n) => Math.round(n * 100) / 100;
  /** Name as compared for duplicates (same as OutletDupes.outletKey when it is there). */
  const nameKey = (v) => (root.OutletDupes && root.OutletDupes.outletKey ? root.OutletDupes.outletKey(v) : str(v).toLowerCase().replace(/[^a-z0-9]/g, ''));

  /** 'Kedai Runcit', 'mini market', 'Pasaraya' … → category id ('others' when unknown). */
  function categoryOf(v) {
    const s = str(v).toLowerCase();
    if (!s) return 'others';
    const k = s.replace(/[^a-z]/g, '');
    if (CATEGORIES.includes(s.replace(/\s+/g, '_'))) return s.replace(/\s+/g, '_');
    if (/hyper|pasarayabesar/.test(k)) return 'hypermarket';
    if (/super|pasaraya/.test(k)) return 'supermarket';
    if (/mini|runcit|grocer|kedai|sundry|convenience|mart/.test(k)) return 'mini_market';
    if (/restoran|restaurant|cafe|kopitiam|makan|food|mamak/.test(k)) return 'restaurant';
    if (/canteen|kantin/.test(k)) return 'canteen';
    if (/wholesale|borong/.test(k)) return 'wholesale';
    if (/fuel|petrol|station|minyak/.test(k)) return 'fuel_station';
    if (/project|projek/.test(k)) return 'project_shop';
    return 'others';
  }
  /** 'credit', 'kredit', 'Credit 30 days' → 'credit'; anything else → 'cash'. */
  const paymentOf = (v) => (/kredit|credit|akaun|account/i.test(str(v)) ? 'credit' : 'cash');
  /** '30', '30 days', 'bill to bill', 'COD' → term id, or '' */
  function termOf(v) {
    const s = str(v).toLowerCase();
    if (!s) return '';
    if (/bill|b2b|cod/.test(s)) return 'bill_to_bill';
    const n = String(parseInt(s, 10));
    return TERMS.includes(n) ? n : '';
  }

  /**
   * Rows (first row the headers) → { outlets, errors, skipped }.
   * opts: routes [{id,name}], outlets [{name}] already in the app,
   *       users [{uid,name,email,role}] for "Rep email".
   * Each outlet: the fields js/outlets.js saves, without createdBy/zone (the app adds those).
   */
  function plan(rows, opts = {}) {
    const routes = opts.routes || [];
    const users = opts.users || [];
    const out = { outlets: [], errors: [], skipped: [] };
    if (!rows || rows.length < 2) { out.errors.push('The file has no shops: the first row must be the headers (Name, Route, Phone …).'); return out; }
    const cols = rows[0].map((h) => FIELD[key(h)] || null);
    for (const need of ['name', 'route', 'phone']) {
      if (!cols.includes(need)) out.errors.push(`Missing column: ${need === 'name' ? 'Name' : need === 'route' ? 'Route' : 'Phone'}`);
    }
    if (out.errors.length) return out;
    const routeBy = new Map(routes.map((r) => [str(r.name).toLowerCase(), r]));
    const userBy = new Map(users.filter((u) => u.email).map((u) => [str(u.email).toLowerCase(), u]));
    const seen = new Set((opts.outlets || []).map((o) => nameKey(o.name)));
    rows.slice(1).forEach((cells, i) => {
      const line = i + 2;
      const v = {};
      cols.forEach((f, c) => { if (f && v[f] === undefined) v[f] = str(cells[c]); });
      const name = (v.name || '').slice(0, 120);
      if (!name) { out.errors.push(`Row ${line}: no name`); return; }
      const route = routeBy.get(str(v.route).toLowerCase());
      if (!route) { out.errors.push(`Row ${line} (${name}): route "${v.route || ''}" not found — create it under Routes first`); return; }
      const phone = str(v.phone).replace(/[^\d+\-\s]/g, '').trim().slice(0, 30);
      if (!phone.replace(/\D/g, '')) { out.errors.push(`Row ${line} (${name}): no phone number`); return; }
      const k = nameKey(name);
      if (seen.has(k)) { out.skipped.push(`Row ${line}: ${name} (already in the app or twice in the sheet)`); return; }
      seen.add(k);
      const paymentType = paymentOf(v.payment);
      const limitN = num(v.limit);
      const term = termOf(v.term);
      const openN = num(v.opening);
      const lat = num(v.lat), lng = num(v.lng);
      const okPin = Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
      if ((v.lat || v.lng) && !okPin) out.errors.push(`Row ${line} (${name}): latitude/longitude not understood — saved without a map pin`);
      let rep = null;
      if (v.rep) {
        rep = userBy.get(v.rep.toLowerCase()) || null;
        if (!rep) out.errors.push(`Row ${line} (${name}): no staff with email ${v.rep} — saved without a rep`);
      }
      const category = categoryOf(v.category);
      out.outlets.push({
        name, nameKey: k, category, categoryOthers: category === 'others' ? str(v.category).slice(0, 60) : '', type: category,
        paymentType,
        creditTerm: paymentType === 'credit' ? (term || '30') : '',
        creditLimit: paymentType === 'credit' && Number.isFinite(limitN) && limitN > 0 ? r2(limitN) : 0,
        creditCustomDays: 0,
        creditStatus: paymentType === 'credit' ? 'approved' : 'none',
        area: str(v.area).slice(0, 80) || route.name, routeId: route.id, route: route.name,
        contact: str(v.contact).slice(0, 80), phone, address: str(v.address).slice(0, 300),
        roc: '', ethnicity: '', signboardPhoto: '', coverPhoto: '',
        assignedRepId: rep ? rep.uid : (route.repId || ''),
        assignedRepName: rep ? rep.name || '' : ((users.find((u) => u.uid === route.repId) || {}).name || ''),
        lat: okPin ? lat : null, lng: okPin ? lng : null,
        openingBalance: Number.isFinite(openN) && openN > 0 ? r2(openN) : 0,
        balanceStatus: Number.isFinite(openN) && openN > 0 ? 'approved' : 'none',
        source: 'import',
      });
    });
    return out;
  }

  function templateCsv() {
    return [
      HEADERS.join(','),
      'Kedai Runcit Maju,Mini market,Route A,Taman Jaya,Encik Ali,0123456789,"12, Jalan Jaya 1, 31400 Ipoh",Credit,5000,30,1250.50,4.6012,101.0901,rep@example.com',
      'Restoran Selera,Restaurant,Route A,Taman Jaya,Puan Siti,0198765432,"3, Jalan Selera, 31400 Ipoh",Cash,,,,,,',
    ].join('\r\n');
  }

  const api = { HEADERS, CATEGORIES, parseCsv, categoryOf, paymentOf, termOf, plan, templateCsv };
  root.OutletImport = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
