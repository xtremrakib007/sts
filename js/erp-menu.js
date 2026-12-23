/* ErpMenu — the ERP sidebar in folders: related pages together, each folder
 * opens and closes, and a search finds any page. The page links themselves
 * are built per role in public/portal/index.html (buildSidebar); this only
 * decides where each goes. Tests: tests/erp-menu.test.js.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ErpMenu = api;
})(typeof self !== 'undefined' ? self : this, function () {
  // Always on top, outside the folders.
  const PINNED = ['myJobs', 'dashboard', 'salesDashboard', 'approvals', 'directorDash'];

  // The folders, in menu order, and the pages in each (in folder order).
  // A page belongs to one folder only.
  const FOLDERS = [
    { id: 'overview', icon: '📊', title: 'Overview & reports', pages: ['businessOverview', 'reports', 'finReports', 'salesmanOrdersReport', 'deliveryReport', 'routeProfit', 'priceHistory'] },
    { id: 'sales', icon: '🛒', title: 'Sales & customers', pages: ['salesOrders', 'myOrders', 'discounts', 'priceLists', 'priceChanges', 'repTargets', 'mustSell', 'quietOutlets', 'outletFeedback', 'shelfChecks', 'freeGoods', 'freezers', 'deliveryCases'] },
    { id: 'moneyIn', icon: '💰', title: 'Invoices & collections', pages: ['invoices', 'receivables', 'collections', 'myCollections', 'cashHandover', 'bankMatch', 'creditReview', 'creditApps', 'einvoiceRequests', 'writeOffs', 'statements'] },
    { id: 'delivery', icon: '🚚', title: 'Delivery', pages: ['deliveryPlanner', 'urgentDeliveries', 'dispatch', 'myDeliveries', 'returns', 'vans', 'coldChain'] },
    { id: 'stock', icon: '📦', title: 'Products & stock', pages: ['products', 'inventory', 'picking', 'stockLedger', 'stockTake', 'storeRequests', 'stockApprovals', 'warehouses', 'transfers', 'stockValue', 'clearance', 'reorder'] },
    { id: 'buying', icon: '🏭', title: 'Purchasing & suppliers', pages: ['suppliers', 'hqOrders', 'purchaseBills', 'paymentRun', 'supplierPrices'] },
    { id: 'accounts', icon: '📒', title: 'Accounting', pages: ['expenses', 'cashbook', 'dailyClose', 'journal', 'budgets', 'cashForecast', 'monthClose', 'taxReport', 'fixedAssets'] },
    { id: 'hr', icon: '👥', title: 'HR & payroll', pages: ['hrEmployees', 'hrPayroll', 'hrLeave', 'hrClaims', 'hrCashPay', 'staffAdvances', 'leavers', 'hrSettings'] },
    { id: 'online', icon: '🌐', title: 'Online shop & WhatsApp', pages: ['shopOffers', 'shopChats', 'waInbox', 'waCampaigns'] },
    { id: 'admin', icon: '⚙️', title: 'Admin & settings', pages: ['settings', 'staffRoles', 'approvalRules', 'approvalHistory', 'approvalDelays', 'accessReview', 'security', 'group', 'auditTrail', 'syncMonitor'] },
  ];
  // Sections left as they are, at the end (not folders).
  const KEEP = ['Team', 'Apps'];
  // A short menu stays as it is.
  const MIN_ITEMS = 13;

  const FOLDER_OF = {};
  FOLDERS.forEach((f) => f.pages.forEach((p) => { FOLDER_OF[p] = f.id; }));
  const slug = (s) => 'sec_' + String(s || 'more').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

  /**
   * Where each page goes.
   * @param {Array<{page: string, section: string}>} items the menu in order
   * @return {{flat: boolean, top: string[], folders: Array<{id, icon, title, pages: string[]}>}}
   *   flat: the menu is short, keep it as it is.
   */
  function group(items) {
    const list = (items || []).filter((i) => i && i.page && !KEEP.includes(i.section));
    if (list.length < MIN_ITEMS) return { flat: true, top: [], folders: [] };
    const seen = new Set();
    const top = [];
    const byFolder = new Map();
    const extra = new Map(); // pages no folder lists: a folder named after their old heading
    for (const { page, section } of list) {
      if (seen.has(page)) continue;
      seen.add(page);
      if (PINNED.includes(page)) { top.push(page); continue; }
      const f = FOLDER_OF[page];
      if (f) { if (!byFolder.has(f)) byFolder.set(f, []); byFolder.get(f).push(page); continue; }
      const id = slug(section);
      if (!extra.has(id)) extra.set(id, { id, icon: '📁', title: section || 'More', pages: [] });
      extra.get(id).pages.push(page);
    }
    top.sort((a, b) => PINNED.indexOf(a) - PINNED.indexOf(b));
    const folders = FOLDERS.filter((f) => byFolder.has(f.id))
      .map((f) => ({ id: f.id, icon: f.icon, title: f.title, pages: byFolder.get(f.id).sort((a, b) => f.pages.indexOf(a) - f.pages.indexOf(b)) }));
    return { flat: false, top, folders: folders.concat([...extra.values()]) };
  }

  /** The folder a page is in (or ''). */
  const folderOf = (layout, page) => ((layout && layout.folders) || []).find((f) => f.pages.includes(page))?.id || '';

  /** Which folders are open: the saved ones, plus the one with the page on screen. */
  function openFolders(saved, layout, page) {
    const ids = new Set(((layout && layout.folders) || []).map((f) => f.id));
    const out = (Array.isArray(saved) ? saved : []).filter((id) => ids.has(id));
    const cur = folderOf(layout, page);
    if (cur && !out.includes(cur)) out.push(cur);
    return out;
  }

  /** Pages whose name matches the search (every word, any order, case ignored). */
  function search(entries, q) {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    return (entries || []).filter((e) => { const t = String(e.text || '').toLowerCase() + ' ' + String(e.folder || '').toLowerCase(); return words.every((w) => t.includes(w)); }).map((e) => e.page);
  }

  /** The number to show on a closed folder: the sum of its pages' counters. */
  const badgeSum = (counts) => (counts || []).reduce((s, n) => s + (Number.isFinite(Number(n)) && Number(n) > 0 ? Number(n) : 0), 0);

  return { PINNED, FOLDERS, KEEP, MIN_ITEMS, group, folderOf, openFolders, search, badgeSum };
});
