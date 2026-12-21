// ═══════════════ DOWNLOAD ALL OUR DATA (ERP → Settings → ⚙️ System) ═══════════════
// The company's own records as one Excel workbook, a sheet per kind:
// customers, products, orders (and their lines), invoices, payments, stock,
// staff, suppliers, purchase invoices and expenses. Every field is kept
// (known columns first, the rest after, A–Z) except log-in secrets and
// pictures. The nightly database backup (§ Backups) is the restore copy;
// this is the copy people can open.
// Served to the portal as /vendor/data-export.js; tested by
// tests/data-export.test.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.DataExport = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // src: 'erp:x' is the company's stsb_x; 'root:x' is the Sales App's x.
  // Several sources are merged by id, the first one winning.
  const SETS = [
    { key: 'customers', sheet: 'Customers', src: ['root:outlets'], first: ['name', 'contact', 'phone', 'whatsapp', 'email', 'address', 'zoneId', 'assignedRepId', 'creditLimit', 'termDays', 'lat', 'lng'] },
    { key: 'products', sheet: 'Products', src: ['erp:products'], first: ['name', 'sku', 'barcode', 'category', 'unit', 'price', 'cost', 'maxDiscount'] },
    { key: 'orders', sheet: 'Orders', src: ['erp:orders'], first: ['date', 'invoiceNo', 'customerName', 'outletName', 'outletId', 'repName', 'repId', 'status', 'subtotal', 'discount', 'total'] },
    { key: 'invoices', sheet: 'Invoices', src: ['erp:invoices'], first: ['invoiceNo', 'date', 'dueDate', 'customerName', 'outletId', 'total', 'paid', 'balance', 'status'] },
    { key: 'payments', sheet: 'Payments', src: ['erp:collections'], first: ['date', 'customerName', 'outletName', 'outletId', 'amount', 'method', 'reference', 'status', 'repName'] },
    { key: 'stock', sheet: 'Stock', src: ['erp:inventory'], first: ['name', 'sku', 'productId', 'warehouseId', 'qty', 'unit', 'cost'] },
    { key: 'staff', sheet: 'Staff', src: ['root:users', 'erp:users'], first: ['name', 'email', 'phone', 'role', 'status', 'zoneId', 'joinDate'] },
    { key: 'suppliers', sheet: 'Suppliers', src: ['erp:suppliers'], first: ['name', 'contact', 'phone', 'email', 'address', 'termDays'] },
    { key: 'purchases', sheet: 'Purchase invoices', src: ['erp:purchase_invoices'], first: ['date', 'invoiceNo', 'supplierName', 'supplierId', 'total', 'paid', 'status'] },
    { key: 'expenses', sheet: 'Expenses', src: ['erp:expenses'], first: ['date', 'category', 'description', 'amount', 'method', 'status'] },
  ];

  // Never exported: log-in secrets and device tokens; pictures are replaced
  // by "[picture]" (they are kept in the app, and in the nightly backup).
  const SECRET = /(token|password|passcode|secret|^pin$|^pinHash$|otp|apikey|api_key|privatekey)/i;
  const MAX = 32000; // an Excel cell holds 32,767 characters

  const isTs = (v) => v && typeof v === 'object' && typeof v.toDate === 'function';
  const plain = (v) => {
    if (isTs(v)) return v.toDate().toISOString();
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) if (!SECRET.test(k)) o[k] = plain(v[k]);
      return o;
    }
    if (typeof v === 'string' && /^data:/.test(v)) return '[picture]';
    return v;
  };
  // No formulas from data: a value starting = + - @ is shown as text.
  // Numbers and phone numbers (-5, +60 12-345 6789) are left as they are.
  const safe = (s) => (/^[=+\-@\t\r]/.test(s) && !/^[-+]?[\d\s().-]+$/.test(s) ? "'" + s : s);
  const cut = (s) => (s.length > MAX ? s.slice(0, MAX) + '…' : s);

  /** One value as an Excel cell: number, text, or '' for nothing. */
  function cell(v) {
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'number') return Number.isFinite(v) ? v : '';
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (isTs(v) || v instanceof Date) return plain(v);
    if (typeof v === 'string') return /^data:/.test(v) ? '[picture]' : cut(safe(v));
    try { return cut(safe(JSON.stringify(plain(v)))); } catch (e) { return ''; }
  }

  /** Lists of {id, ...} merged by id, the first list winning. */
  function merge(lists) {
    const seen = new Map();
    for (const list of lists || []) for (const d of list || []) if (d && d.id != null && !seen.has(String(d.id))) seen.set(String(d.id), d);
    return [...seen.values()];
  }

  /** Records → [header, ...rows]: id, the known columns there are, then the rest A–Z. */
  function table(docs, first) {
    const have = new Set();
    for (const d of docs) for (const k of Object.keys(d)) if (k !== 'id' && !SECRET.test(k)) have.add(k);
    const lead = (first || []).filter((k) => have.has(k));
    const rest = [...have].filter((k) => !lead.includes(k)).sort((a, b) => a.localeCompare(b));
    const cols = ['id', ...lead, ...rest];
    const sorted = docs.slice().sort((a, b) => String(a.date || a.name || a.id).localeCompare(String(b.date || b.name || b.id)));
    return [cols, ...sorted.map((d) => cols.map((k) => cell(d[k])))];
  }

  /** Each order line on its own row. */
  function orderLines(orders) {
    const head = ['orderId', 'invoiceNo', 'date', 'customer', 'status', 'productId', 'product', 'qty', 'unit', 'price', 'discount', 'lineTotal', 'free'];
    const rows = [];
    for (const o of orders.slice().sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')))) {
      for (const it of Array.isArray(o.items) ? o.items : []) {
        if (!it || typeof it !== 'object') continue;
        const disc = it.discount && typeof it.discount === 'object' ? it.discount.amount : it.discount;
        rows.push([o.id, o.invoiceNo, o.date, o.customerName || o.outletName, o.status,
          it.productId || it.pid, it.name || it.productName, it.qty, it.unit, it.price, disc,
          it.total != null ? it.total : it._lineTotal, it.free || it.isFree ? 'yes' : ''].map(cell));
      }
    }
    return [head, ...rows];
  }

  /** e.g. acme-trading-data-2026-12-21 */
  function fileName(company, date) {
    const slug = String(company || 'company').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'company';
    return `${slug}-data-${date}`;
  }

  return { SETS, SECRET, MAX, cell, merge, table, orderLines, fileName };
});
