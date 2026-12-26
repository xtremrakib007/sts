// ═══════════════ SALES INVOICE TEMPLATE ═══════════════
// One printable invoice layout for the Sales App and the ERP portal (the
// portal loads this file from /vendor/). renderSalesInvoice(inv) returns
// self-contained HTML (inline styles only) so it prints, converts to PDF
// and shares the same everywhere. Company details come from the company
// profile (ERP → Settings), falling back to the defaults below.
(function (global) {
  'use strict';
  const LOC = global.LOC || (typeof require === 'function' ? require('./countries.js').LOC : null);

  var DEFAULT_COMPANY = {
    name: 'SAIRAH TRADING (PERAK) SDN BHD',
    branchName: 'ST FRESH MART',
    address: 'BLOCK C & D, LOT 109116, HALA PERUSAHAAN MENGLEMBU 1, KAWASAN PERINDUSTRIAN MENGLEMBU, 31450 IPOH, PERAK, MALAYSIA',
    phone: '0102747874',
    email: 'sairahtradingperak@gmail.com',
    chequePayee: 'SAIRAH TRADING SDN BHD',
    bankAcc: '3817996519',
    bankName: 'PUBLIC BANK',
    terms: 'Goods sold are neither returnable nor refundable.',
    logo: 'data:image/jpeg;base64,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',
  };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function num(n) { n = Number(n); return isFinite(n) ? n : 0; }
  function money(n) { return num(n).toLocaleString(LOC.locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function qty(n) { n = num(n); return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000); }

  var ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
    'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
  var TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
  function below1000(n) {
    var out = [];
    if (n >= 100) { out.push(ONES[Math.floor(n / 100)] + ' Hundred'); n %= 100; }
    if (n >= 20) { out.push(TENS[Math.floor(n / 10)] + (n % 10 ? ' ' + ONES[n % 10] : '')); }
    else if (n > 0) out.push(ONES[n]);
    return out.join(' ');
  }
  // 254 → "Two Hundred Fifty Four only"; 12.5 → "Twelve and Fifty Sen only"
  function amountInWords(amount) {
    var a = Math.round(Math.abs(num(amount)) * 100), whole = Math.floor(a / 100), sen = a % 100;
    var scales = [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand']], parts = [], n = whole;
    scales.forEach(function (s) { if (n >= s[0]) { parts.push(below1000(Math.floor(n / s[0])) + ' ' + s[1]); n %= s[0]; } });
    if (n) parts.push(below1000(n));
    var words = parts.join(' ') || 'Zero';
    if (sen) words += ' and ' + below1000(sen) + ' ' + LOC.words[1];
    return words + ' only';
  }

  // A line's discount: the Sales App stores {type, value, amount}, the ERP a
  // number (with discountType / discountValue). status is the order's
  // discount status: 'pending' shows it as requested (not taken off yet),
  // 'rejected' shows none.
  function lineDiscount(it, status) {
    if (status === 'rejected') return null;
    var d = it && it.discount, obj = d && typeof d === 'object';
    var amount = obj ? num(d.amount) : num(d);
    if (!(amount > 0)) return null;
    var type = (obj ? d.type : '') || it.discountType || '';
    var value = obj ? d.value : it.discountValue;
    return { amount: amount, label: type === 'percent' && num(value) ? qty(num(value)) + '%' : '', pending: status === 'pending' };
  }

  // Order/invoice lines → printed rows. A line with cartons and loose
  // pieces prints as two rows (CTN at the carton price, then PCS).
  function invoiceRows(items, discountStatus) {
    var rows = [];
    (items || []).forEach(function (it) {
      var start = rows.length;
      // Free goods from a promotion (js/promotions.js) print at 0.00, marked FREE.
      var name = (it.name || '') + (it.free ? ' (FREE' + (it.promoName ? ': ' + it.promoName : '') + ')' : ''), unit = String(it.unit || 'PCS').toUpperCase();
      var ctnQty = num(it.ctnQty), ctnSize = num(it.ctnSize), pcsQty = num(it.pcsQty);
      if (ctnQty > 0 && ctnSize > 0) {
        var ctnPrice = num(it.ctnPrice) || num(it.price) * ctnSize;
        rows.push({ desc: name, qty: ctnQty, unit: 'CTN', price: ctnPrice, total: ctnQty * ctnPrice });
        if (pcsQty > 0) rows.push({ desc: name, qty: pcsQty, unit: unit === 'CTN' ? 'PCS' : unit, price: num(it.price), total: pcsQty * num(it.price) });
      } else {
        var q = pcsQty > 0 ? pcsQty : num(it.qty);
        rows.push({ desc: name, qty: q, unit: unit, price: num(it.price), total: q * num(it.price) });
      }
      // The line's discount shows on its last printed row.
      var disc = lineDiscount(it, discountStatus);
      rows.forEach(function (r, i) { if (i >= start) r.net = r.total; });
      if (disc && rows.length > start) {
        var last = rows[rows.length - 1];
        last.disc = disc;
        if (!disc.pending) last.net = Math.max(0, last.total - disc.amount);
      }
    });
    return rows;
  }

  // Tax names and labels (SST, VAT, GST…) and the e-Invoice QR (Malaysia
  // only) come from the company's country (js/countries.js).
  // An invoice billed in the customer's currency (js/fx.js): all amounts are
  // in that currency; this line says what it is worth in ours.
  function fxNote(fx) {
    return '<div style="margin-top:9pt"><strong>Amounts in ' + esc(fx.code) + '.</strong> Equivalent to ' + esc(fx.home) + ' ' + money(fx.homeTotal) +
      ' at 1 ' + esc(fx.code) + ' = ' + esc(String(fx.rate)) + ' ' + esc(fx.home) + '.</div>';
  }
  // Printed in the customer's language (inv.lang): the labels go through the
  // ERP's lists (js/i18n.js, loaded by the caller); anything not in them stays English.
  function labeller(lang) {
    var I = global.I18N;
    return function (s) {
      if (!lang || lang === 'en' || !I || !I.translate) return s;
      var v = I.translate(s, lang);
      return v == null ? s : v;
    };
  }
  function renderSalesInvoice(inv) {
    var T = labeller(inv.lang);
    var fx = inv.currency && inv.currency.code ? inv.currency : null;
    var c = {}, k;
    for (k in DEFAULT_COMPANY) c[k] = DEFAULT_COMPANY[k];
    var src = inv.company || {};
    for (k in src) if (src[k] != null && src[k] !== '') c[k] = src[k];
    if (!src.address && (src.addr1 || src.city)) {
      c.address = [src.addr1, src.addr2, [src.postcode, src.city].filter(Boolean).join(' '), src.state, (LOC.name || '').toUpperCase()].filter(Boolean).join(', ');
    }
    var rows = invoiceRows(inv.items, inv.discountStatus);
    var hasDisc = rows.some(function (r) { return r.disc; });
    var subtotal = rows.reduce(function (s, r) { return s + r.total; }, 0);
    var sst = num(inv.sst), transport = num(inv.transport);
    // Discount is whatever separates the line values from the invoice total
    // (line and order discounts together), so the summary always adds up.
    var total = inv.total != null ? num(inv.total) : subtotal + sst + transport;
    var discount = Math.max(0, Math.round((subtotal + sst + transport - total) * 100) / 100);
    var paid = num(inv.paid), cashReturn = num(inv.cashReturn);
    var due = Math.max(0, Math.round((total - paid) * 100) / 100);
    // Sizes are in print points, measured from the approved A4 sample
    // (Roboto; text 8.2pt, table 7.5pt, sheet 516pt wide = 40pt side margins
    // on A4), so the PC, the phone and the PDF all print the same size.
    var cell = 'border:0.75pt solid #111;padding:3.4pt 4.7pt;';
    var info = function (label, value) { return '<div style="margin:2.5pt 0"><strong>' + T(label) + ':</strong> ' + esc(value || '—') + '</div>'; };
    var sumRow = function (label, value, bold) {
      return '<tr><td style="font-weight:700">' + T(label) + '</td><td style="text-align:right;' + (bold ? 'font-weight:700' : '') + '">' + money(value) + '</td></tr>';
    };
    var terms = [];
    if (c.chequePayee || c.bankAcc) {
      terms.push(T('All cheques should be crossed and made payable to,') + ' <strong>' + esc(c.chequePayee || c.name) + '</strong>' +
        (c.bankAcc ? '<div style="margin:2pt 0 0 9pt;font-weight:700">' + esc(c.bankAcc) + '</div>' : '') +
        (c.bankName ? '<div style="margin:2pt 0 0 9pt;font-weight:700">' + esc(c.bankName) + '</div>' : ''));
    }
    String(c.terms || '').split(/\n+/).filter(function (t) { return t.trim(); }).forEach(function (t) { terms.push(esc(T(t.trim()))); });

    var font = "Roboto,Arial,Helvetica,sans-serif";
    // Scoped reset: the app's and portal's own table styles must not leak in.
    var reset = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;700&display=swap">' +
      '<style>.sales-invoice,.sales-invoice *{box-sizing:border-box}' +
      '.sales-invoice table{border-collapse:collapse!important;background:none!important;margin-left:0;margin-right:0}' +
      '.sales-invoice th,.sales-invoice td{color:#111!important;background:#fff!important;text-transform:none!important;letter-spacing:normal!important;' +
      'font-family:' + font + '!important;font-size:7.5pt!important;line-height:1.35!important;white-space:normal!important;vertical-align:middle}' +
      '.sales-invoice th{font-weight:700!important}.sales-invoice tr{background:#fff!important}' +
      '.sales-invoice .si-sum td{border:0!important;padding:0.9pt 0!important;font-size:8.2pt!important}</style>';
    return reset + '<div class="sales-invoice" style="background:#fff;color:#111;font-family:' + font + ';font-size:8.2pt;line-height:1.35;width:516pt;max-width:100%;margin:0 auto;padding:0">' +
      '<div style="display:flex;align-items:flex-start;gap:6pt">' +
        '<div style="width:65pt;flex-shrink:0;padding-top:5pt">' + (c.logo ? '<img src="' + esc(c.logo) + '" alt="" style="max-width:55pt;max-height:40pt">' : '') + '</div>' +
        '<div style="flex:1;text-align:center">' +
          '<div style="font-size:11.2pt;font-weight:700">' + esc(c.name) + '</div>' +
          (c.branchName ? '<div style="font-size:9pt;font-weight:700;margin-top:2pt">' + esc(c.branchName) + '</div>' : '') +
          '<div style="margin-top:3pt">' + esc(c.address) + '</div>' +
          (c.phone ? '<div>' + T('Phone') + ' ' + esc(c.phone) + '</div>' : '') +
          (c.email ? '<div>' + T('Email') + ' ' + esc(c.email) + '</div>' : '') +
          (c.regNo || c.tin || c.sstNo ? '<div style="font-size:7.5pt;margin-top:1.5pt">' + [c.regNo ? T('Reg. No.') + ' ' + esc(c.regNo) : '', c.tin ? esc(LOC.tax.idLabel) + ' ' + esc(c.tin) : '', c.sstNo ? esc(LOC.tax.regShort) + ' ' + esc(c.sstNo) : ''].filter(Boolean).join(' · ') + '</div>' : '') +
        '</div>' +
        '<div style="width:65pt;flex-shrink:0;text-align:center">' + (inv.qrSvg && LOC.eInvoice ? '<div style="width:60pt;margin:0 auto">' + inv.qrSvg + '</div><div style="font-size:6pt;margin-top:1pt">' + T('Scan for E-Invoice') + '</div>' : '') + '</div>' +
      '</div>' +
      '<div style="border-top:2.2pt double #111;margin-top:5pt"></div>' +
      '<div style="text-align:center;font-size:9.7pt;font-weight:700;padding:5.4pt 0">' + esc(T(inv.title || 'Sales Invoice')) + '</div>' +
      '<div style="border-top:1pt solid #111;margin-bottom:9pt"></div>' +
      '<div style="display:flex;justify-content:space-between;gap:11pt;flex-wrap:wrap">' +
        '<div>' + info('Customer Id', inv.customer && inv.customer.id) + info('Customer Name', inv.customer && inv.customer.name) +
          info('Customer Address', inv.customer && inv.customer.address) + info('Customer Mobile', inv.customer && inv.customer.mobile) + '</div>' +
        '<div style="width:45%">' + info('Sales by', inv.salesBy) + info(inv.title === 'Sales Order' ? 'Order No.' : 'Invoice No.', inv.number) +
          info('Sales Date', inv.date) + (inv.orderRef ? info('Order Ref.', inv.orderRef) : '') + '</div>' +
      '</div>' +
      '<table style="width:100%;border-collapse:collapse;margin-top:10pt"><thead><tr>' +
        '<th style="' + cell + 'width:25pt;text-align:left">' + T('Sl.') + '</th><th style="' + cell + 'text-align:left">' + T('Description') + '</th>' +
        '<th style="' + cell + 'width:36pt;text-align:right">' + T('Qnty') + '</th><th style="' + cell + 'width:42pt;text-align:center">' + T('Unit') + '</th>' +
        '<th style="' + cell + 'width:48pt;text-align:right">' + T('Unit Price') + '</th>' +
        (hasDisc ? '<th style="' + cell + 'width:56pt;text-align:right">' + T('Discount') + '</th>' : '') +
        '<th style="' + cell + 'width:48pt;text-align:right">' + T('Total') + '</th></tr></thead><tbody>' +
        rows.map(function (r, i) {
          var d = r.disc;
          var discCell = !hasDisc ? '' : '<td style="' + cell + 'text-align:right">' + (d
            ? '-' + money(d.amount) + (d.label || d.pending ? '<div style="font-size:6pt">' + [d.label, d.pending ? T('requested') : ''].filter(Boolean).join(' · ') + '</div>' : '')
            : '') + '</td>';
          return '<tr><td style="' + cell + 'text-align:center">' + (i + 1) + '</td><td style="' + cell + '">' + esc(r.desc) + '</td>' +
            '<td style="' + cell + 'text-align:right">' + qty(r.qty) + '</td><td style="' + cell + 'text-align:center">' + esc(r.unit) + '</td>' +
            '<td style="' + cell + 'text-align:right">' + money(r.price) + '</td>' + discCell +
            '<td style="' + cell + 'text-align:right">' + money(r.net != null ? r.net : r.total) + '</td></tr>';
        }).join('') +
      '</tbody></table>' +
      '<div style="display:flex;justify-content:flex-end;margin-top:7pt"><table class="si-sum" style="width:168pt;border-collapse:collapse">' +
        sumRow('Sub Total', subtotal) + sumRow(esc(LOC.tax.name), sst) + sumRow('Discount', discount) + sumRow('Transport Cost', transport) +
        '<tr><td colspan="2" style="border-top:1pt solid #111!important;padding:0!important;height:1.5pt"></td></tr>' +
        (fx ? sumRow(T('Total') + ' (' + esc(fx.code) + ')', total, true) : sumRow('Total', total, true)) + sumRow('Paid', paid) + (fx ? sumRow(T('Due') + ' (' + esc(fx.code) + ')', due, true) : sumRow('Due', due, true)) + sumRow('Cash Return', cashReturn) +
      '</table></div>' +
      (fx ? fxNote(fx) : (!inv.lang || inv.lang === 'en' ? '<div style="margin-top:9pt"><strong>In Word:</strong> ' + esc(amountInWords(total)) + '</div>' : '')) +
      (inv.notes ? '<div style="margin-top:5pt"><strong>' + T('Notes') + ':</strong> ' + esc(inv.notes) + '</div>' : '') +
      (terms.length ? '<ol style="margin:13pt 0 0;padding:0;list-style-position:inside;font-size:7.5pt">' + terms.map(function (t) { return '<li style="margin-bottom:8pt">' + t + '</li>'; }).join('') + '</ol>' : '') +
      '<div style="display:flex;justify-content:space-between;margin-top:57pt">' +
        '<div style="width:121pt;border-top:1pt solid #111;text-align:center;padding-top:3pt">' + T('Received by') + '</div>' +
        '<div style="width:121pt;border-top:1pt solid #111;text-align:center;padding-top:3pt">' + T('Authorized by') + '</div>' +
      '</div>' +
      POWERED +
    '</div>';
  }

  // The platform's line at the foot of every printed invoice (every company's copy).
  var POWERED = '<div style="margin-top:14pt;text-align:center;font-size:6.5pt;color:#777">Powered by RsSmart · rssmart.org</div>';

  // Small receipt for a portable thermal printer (58 mm or 80 mm roll).
  // Same invoice data as renderSalesInvoice; black text only, no logo,
  // one column, so it prints sharply on any ESC/POS printer driver.
  function renderThermalReceipt(inv, paperMm) {
    var T = labeller(inv.lang);
    var fx = inv.currency && inv.currency.code ? inv.currency : null;
    var mm = Number(paperMm) === 80 ? 80 : 58;
    var printMm = mm === 80 ? 72 : 48; // printable width of the roll
    var fs = mm === 80 ? 12 : 10.5;
    var c = {}, k;
    for (k in DEFAULT_COMPANY) c[k] = DEFAULT_COMPANY[k];
    var src = inv.company || {};
    for (k in src) if (src[k] != null && src[k] !== '') c[k] = src[k];
    if (!src.address && (src.addr1 || src.city)) {
      c.address = [src.addr1, src.addr2, [src.postcode, src.city].filter(Boolean).join(' '), src.state].filter(Boolean).join(', ');
    }
    var rows = invoiceRows(inv.items, inv.discountStatus);
    var subtotal = rows.reduce(function (s, r) { return s + r.total; }, 0);
    var sst = num(inv.sst), transport = num(inv.transport);
    var total = inv.total != null ? num(inv.total) : subtotal + sst + transport;
    var discount = Math.max(0, Math.round((subtotal + sst + transport - total) * 100) / 100);
    var paid = num(inv.paid), cashReturn = num(inv.cashReturn);
    var due = Math.max(0, Math.round((total - paid) * 100) / 100);
    var line = '<div style="border-top:1px dashed #000;margin:5px 0"></div>';
    var lr = function (l, r, bold) {
      return '<div style="display:flex;justify-content:space-between;gap:6px' + (bold ? ';font-weight:800' : '') + '"><span>' + l + '</span><span style="text-align:right;white-space:nowrap">' + r + '</span></div>';
    };
    var cust = inv.customer || {};
    return '<style>@page{size:' + mm + 'mm auto;margin:0}html,body{margin:0;padding:0;background:#fff}' +
      '.thermal-receipt,.thermal-receipt *{box-sizing:border-box;color:#000!important;background:#fff!important}' +
      '@media print{.thermal-receipt{-webkit-print-color-adjust:exact;print-color-adjust:exact}}</style>' +
      '<div class="thermal-receipt" style="width:' + printMm + 'mm;margin:0 auto;padding:3mm 0 6mm;font-family:Arial,Helvetica,sans-serif;font-size:' + fs + 'px;line-height:1.3;word-wrap:break-word">' +
        '<div style="text-align:center">' +
          '<div style="font-size:' + (fs + 2) + 'px;font-weight:800">' + esc(c.branchName || c.name) + '</div>' +
          (c.branchName ? '<div style="font-weight:700">' + esc(c.name) + '</div>' : '') +
          '<div>' + esc(c.address) + '</div>' +
          (c.phone ? '<div>' + T('Tel') + ' ' + esc(c.phone) + '</div>' : '') +
          (c.tin || c.sstNo ? '<div>' + [c.tin ? esc(LOC.tax.idLabel) + ' ' + esc(c.tin) : '', c.sstNo ? esc(LOC.tax.regShort) + ' ' + esc(c.sstNo) : ''].filter(Boolean).join(' · ') + '</div>' : '') +
        '</div>' + line +
        '<div style="text-align:center;font-weight:800;font-size:' + (fs + 1) + 'px">' + esc(T(inv.title || 'Sales Invoice')) + '</div>' +
        lr(T('No.'), esc(inv.number || '')) + lr(T('Date'), esc(inv.date || '')) +
        (inv.orderRef ? lr(T('Order'), esc(inv.orderRef)) : '') +
        (inv.salesBy ? lr(T('Sales by'), esc(inv.salesBy)) : '') + line +
        '<div style="font-weight:700">' + esc(cust.name || '') + '</div>' +
        (cust.address ? '<div>' + esc(cust.address) + '</div>' : '') +
        (cust.mobile ? '<div>' + T('Tel') + ' ' + esc(cust.mobile) + '</div>' : '') + line +
        rows.map(function (r) {
          return '<div style="margin-bottom:3px"><div style="font-weight:700">' + esc(r.desc) + '</div>' +
            lr(qty(r.qty) + ' ' + esc(r.unit) + ' x ' + money(r.price), money(r.total)) +
            (r.disc ? lr(T('Disc') + (r.disc.label ? ' ' + r.disc.label : '') + (r.disc.pending ? ' (' + T('requested') + ')' : ''), '-' + money(r.disc.amount)) +
              (r.disc.pending ? '' : lr('', money(r.net), true)) : '') + '</div>';
        }).join('') + line +
        lr(T('Sub Total'), money(subtotal)) +
        (sst ? lr(esc(LOC.tax.name), money(sst)) : '') +
        (discount ? lr(T('Discount'), '-' + money(discount)) : '') +
        (transport ? lr(T('Transport'), money(transport)) : '') +
        '<div style="font-size:' + (fs + 2) + 'px">' + lr(T('TOTAL') + ' (' + (fx ? esc(fx.code) : LOC.symbol) + ')', money(total), true) + '</div>' +
        lr(T('Paid'), money(paid)) + lr(T('Due'), money(due), true) +
        (cashReturn ? lr(T('Cash Return'), money(cashReturn)) : '') + line +
        (inv.notes ? '<div>' + T('Note') + ': ' + esc(inv.notes) + '</div>' + line : '') +
        (inv.qrSvg && LOC.eInvoice ? '<div style="text-align:center"><div style="width:' + (mm === 80 ? 30 : 24) + 'mm;margin:0 auto">' + inv.qrSvg + '</div><div style="font-size:' + (fs - 1.5) + 'px">' + T('Scan for E-Invoice') + '</div></div>' + line : '') +
        '<div style="text-align:center">' + esc(T(c.terms || '')) + '</div>' +
        '<div style="text-align:center;margin-top:4px;font-weight:700">' + T('Thank you!') + '</div>' +
        '<div style="text-align:center;margin-top:2px;font-size:0.8em">Powered by RsSmart · rssmart.org</div>' +
        '<div style="margin-top:16px;border-top:1px solid #000;text-align:center;padding-top:2px">' + T('Received by') + '</div>' +
      '</div>';
  }

  global.renderSalesInvoice = renderSalesInvoice;
  global.invoiceAmountInWords = amountInWords;
  global.invoiceRows = invoiceRows;
  global.renderThermalReceipt = renderThermalReceipt;
  global.INVOICE_DEFAULT_COMPANY = DEFAULT_COMPANY;
  if (typeof module === 'object' && module.exports) module.exports = { lineDiscount: lineDiscount, renderSalesInvoice: renderSalesInvoice, renderThermalReceipt: renderThermalReceipt, amountInWords: amountInWords, invoiceRows: invoiceRows, DEFAULT_COMPANY: DEFAULT_COMPANY };
})(typeof window !== 'undefined' ? window : globalThis);
