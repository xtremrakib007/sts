// ═══════════════ COUNTRIES: money, dates, time zone, phone numbers ═══════════════
// One place for everything that differs by country. The Sales App, the ERP
// portal (/vendor/countries.js) and the functions (functions/countries.js, an
// exact copy, checked by tests/countries.test.js) all use L, the company's
// settings (global LOC):
//   LOC.money(1234.5)          'RM 1,234.50'   (Bangladesh '৳1,23,456.00' …)
//   LOC.money(5, {group:false}) 'RM 5.00'
//   LOC.dayStr(date)           '2026-11-18' — the company's calendar day
//   LOC.time(date)             '09:05'
//   LOC.phone('012-345 6789')  '60123456789' (for WhatsApp links); '' if not a mobile
// The company's country is set once per copy (saas/rebrand.js writes it into
// BUILD below); Sairah Trading is Malaysian.
(function (root) {
  'use strict';

  const COUNTRIES = {
    MY: {
      name: 'Malaysia', adj: 'Malaysian', mobileHint: '012-345 6789', currency: 'MYR', symbol: 'RM', symbolSpace: true, decimals: 2,
      locale: 'en-MY', dateLocale: 'en-GB', timeZone: 'Asia/Kuala_Lumpur',
      dial: '60', trunk: '0', mobile: /^1\d{8,9}$/, idLabel: 'IC / Passport',
      tax: { name: 'SST', rate: 0, regLabel: 'SST No.', regShort: 'SST', idLabel: 'TIN', idHint: 'C1234567890' }, eInvoice: true,
      restDays: [0], payroll: 'MY', words: ['Ringgit', 'Sen'],
      states: ['Kuala Lumpur', 'Selangor', 'Johor', 'Penang', 'Perak', 'Kedah', 'Kelantan', 'Terengganu', 'Pahang', 'Negeri Sembilan', 'Melaka', 'Sabah', 'Sarawak', 'Perlis'],
    },
    BD: {
      name: 'Bangladesh', adj: 'Bangladeshi', mobileHint: '01712-345678', currency: 'BDT', symbol: '৳', symbolSpace: false, decimals: 2,
      locale: 'en-IN', dateLocale: 'en-GB', timeZone: 'Asia/Dhaka',
      dial: '880', trunk: '0', mobile: /^1[3-9]\d{8}$/, idLabel: 'NID / Passport',
      tax: { name: 'VAT', rate: 15, regLabel: 'BIN', regShort: 'BIN', idLabel: 'TIN', idHint: '123456789012' }, eInvoice: false,
      restDays: [5], payroll: 'custom', words: ['Taka', 'Poisha'],
    },
    IN: {
      name: 'India', adj: 'Indian', mobileHint: '98765 43210', currency: 'INR', symbol: '₹', symbolSpace: false, decimals: 2,
      locale: 'en-IN', dateLocale: 'en-GB', timeZone: 'Asia/Kolkata',
      dial: '91', trunk: '0', mobile: /^[6-9]\d{9}$/, idLabel: 'Aadhaar / PAN',
      tax: { name: 'GST', rate: 18, regLabel: 'GSTIN', regShort: 'GSTIN', idLabel: 'PAN', idHint: 'ABCDE1234F' }, eInvoice: false,
      restDays: [0], payroll: 'custom', words: ['Rupees', 'Paise'],
    },
    SG: {
      name: 'Singapore', adj: 'Singapore', mobileHint: '8123 4567', currency: 'SGD', symbol: 'S$', symbolSpace: false, decimals: 2,
      locale: 'en-SG', dateLocale: 'en-GB', timeZone: 'Asia/Singapore',
      dial: '65', trunk: '', mobile: /^[89]\d{7}$/, idLabel: 'NRIC / FIN',
      tax: { name: 'GST', rate: 9, regLabel: 'GST Reg. No.', regShort: 'GST Reg.', idLabel: 'UEN', idHint: '201912345A' }, eInvoice: false,
      restDays: [0], payroll: 'custom', words: ['Dollars', 'Cents'],
    },
    NP: {
      name: 'Nepal', adj: 'Nepali', mobileHint: '98412 34567', currency: 'NPR', symbol: 'Rs.', symbolSpace: true, decimals: 2,
      locale: 'en-IN', dateLocale: 'en-GB', timeZone: 'Asia/Kathmandu',
      dial: '977', trunk: '0', mobile: /^9[678]\d{8}$/, idLabel: 'Citizenship No.',
      tax: { name: 'VAT', rate: 13, regLabel: 'VAT No.', regShort: 'VAT', idLabel: 'PAN', idHint: '123456789' }, eInvoice: false,
      restDays: [6], payroll: 'custom', words: ['Rupees', 'Paisa'],
    },
    PK: {
      name: 'Pakistan', adj: 'Pakistani', mobileHint: '0300 1234567', currency: 'PKR', symbol: 'Rs', symbolSpace: true, decimals: 2,
      locale: 'en-PK', dateLocale: 'en-GB', timeZone: 'Asia/Karachi',
      dial: '92', trunk: '0', mobile: /^3\d{9}$/, idLabel: 'CNIC',
      tax: { name: 'Sales Tax', rate: 18, regLabel: 'STRN', regShort: 'STRN', idLabel: 'NTN', idHint: '1234567-8' }, eInvoice: false,
      restDays: [0], payroll: 'custom', words: ['Rupees', 'Paisa'],
    },
    TH: {
      name: 'Thailand', adj: 'Thai', mobileHint: '081 234 5678', currency: 'THB', symbol: '฿', symbolSpace: false, decimals: 2,
      locale: 'en-US', dateLocale: 'en-GB', timeZone: 'Asia/Bangkok',
      dial: '66', trunk: '0', mobile: /^[689]\d{8}$/, idLabel: 'Thai ID / Passport',
      tax: { name: 'VAT', rate: 7, regLabel: 'VAT Reg. No.', regShort: 'VAT', idLabel: 'Tax ID', idHint: '0105500000000' }, eInvoice: false,
      restDays: [0], payroll: 'custom', words: ['Baht', 'Satang'],
    },
  };
  // tax: name and default rate; regLabel / regShort: the sales-tax registration
  // (form label / on documents); idLabel: the company's tax ID (Malaysia's TIN).
  // Anywhere else: set currency, symbol, time zone and dial code in the company profile.
  const GENERIC = {
    name: '', adj: '', mobileHint: '', currency: 'USD', symbol: '$', symbolSpace: false, decimals: 2,
    locale: 'en-US', dateLocale: 'en-GB', timeZone: 'UTC',
    dial: '', trunk: '0', mobile: /^\d{6,12}$/, idLabel: 'ID / Passport',
    tax: { name: 'Tax', rate: 0, regLabel: 'Tax Reg. No.', regShort: 'Tax Reg.', idLabel: 'Tax ID', idHint: '' }, eInvoice: false,
    restDays: [0], payroll: 'custom', words: ['Dollars', 'Cents'],
  };

  // The company's country and any changes to its defaults (saas/rebrand.js).
  const BUILD = { country: 'MY' };

  /** The company's settings: its country's defaults with its own changes. */
  function make(code, overrides) {
    const base = COUNTRIES[code] || { ...GENERIC };
    const c = { ...base, ...(overrides || {}), code: COUNTRIES[code] ? code : (code || 'XX') };
    if (overrides && overrides.tax) c.tax = { ...base.tax, ...overrides.tax };
    const numFmt = {};
    const nf = (group, dec) => {
      const k = `${group}|${dec}`;
      return numFmt[k] || (numFmt[k] = new Intl.NumberFormat(c.locale, { minimumFractionDigits: dec, maximumFractionDigits: dec, useGrouping: group }));
    };
    const dayFmt = new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    const timeFmt = new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, hour: '2-digit', minute: '2-digit', hour12: false });
    const toDate = (d) => (d == null ? new Date() : d && typeof d.toDate === 'function' ? d.toDate() : d instanceof Date ? d : new Date(d));
    const L = {
      ...c,
      /** Amount with the currency symbol: 'RM 1,234.50' */
      money(n, o = {}) {
        const v = Number.isFinite(Number(n)) ? Number(n) : 0;
        const dec = o.decimals != null ? o.decimals : c.decimals;
        return c.symbol + (c.symbolSpace ? ' ' : '') + nf(o.group !== false, dec).format(v);
      },
      /** Amount without the symbol: '1,234.50' */
      amount(n, o = {}) {
        const v = Number.isFinite(Number(n)) ? Number(n) : 0;
        return nf(o.group !== false, o.decimals != null ? o.decimals : c.decimals).format(v);
      },
      /** The company's calendar day 'YYYY-MM-DD' of a moment (now by default). */
      dayStr(d) {
        const dt = toDate(d);
        if (isNaN(dt)) return '';
        const p = {};
        dayFmt.formatToParts(dt).forEach((x) => { p[x.type] = x.value; });
        return `${p.year}-${p.month}-${p.day}`;
      },
      /** 'HH:MM' in the company's time zone. */
      time(d) {
        const dt = toDate(d);
        return isNaN(dt) ? '' : timeFmt.format(dt).replace(/^24:/, '00:');
      },
      /** Date (and time) for people to read, in the company's style and time zone. */
      date(d, opts) {
        const dt = toDate(d);
        return isNaN(dt) ? '' : dt.toLocaleString(c.dateLocale, { timeZone: c.timeZone, ...(opts || { day: '2-digit', month: 'short', year: 'numeric' }) });
      },
      /** Hour and minute of a moment in the company's time zone, and its day. */
      parts(d) {
        const dt = toDate(d);
        const p = {};
        new Intl.DateTimeFormat('en-GB', { timeZone: c.timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' })
          .formatToParts(dt).forEach((x) => { p[x.type] = x.value; });
        const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
        return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute), weekday: wd };
      },
      /**
       * Phone number in international digits for WhatsApp and calls: the
       * country code is added and a leading 0 dropped. '' when empty.
       */
      intl(raw) {
        let d = String(raw || '').replace(/\D/g, '');
        if (!d) return '';
        if (c.dial && d.startsWith(c.dial) && d.length > c.dial.length + 6) return d;
        if (c.trunk && d.startsWith(c.trunk)) d = d.slice(c.trunk.length);
        return (c.dial || '') + d;
      },
      /** A mobile number in international digits, or '' when it is not one. */
      phone(raw) {
        const d = L.intl(raw);
        if (!d) return '';
        const national = c.dial && d.startsWith(c.dial) ? d.slice(c.dial.length) : d;
        return c.mobile.test(national) ? d : '';
      },
    };
    return L;
  }

  const LOC = make(BUILD.country, BUILD);
  const api = { COUNTRIES, GENERIC, BUILD, make, LOC };
  root.Countries = api;
  root.LOC = LOC;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
