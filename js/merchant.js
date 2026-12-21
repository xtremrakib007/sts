// ═══════════════ COMPANY MERCHANT ACCOUNT (customer collections) ═══════════════
// How this company takes payments from its customers. One arrangement for
// the whole company (every outlet and every delivery uses it); the money
// settles straight into the company's own account, never the platform's.
//
// Saved in stsb_config/merchant (ERP → Settings → 💳 Collections). Only the
// provider's merchant id and the approval are kept here: never keys,
// passwords or card details. A bank account alone does not switch anything
// on: a method works only when the provider (or, for a plain DuitNow QR,
// the company's bank) has approved it and the status is "approved".
//
// Live today: the company's own DuitNow QR (a static QR from its bank). The
// customer pays; the payment waits for finance to confirm it reached the
// bank (js/payment-controls.js: awaitConfirm) and only then counts as paid.
// Card and wallet taps (n2Tap SoftPOS) and automatic debit (Curlec) are
// recorded here but not offered until their provider is confirmed.
//
// Identical copies: js/merchant.js (Sales App, ERP /vendor/merchant.js) and
// functions/merchant.js; tested by tests/merchant.test.js.
(function (root) {
  'use strict';

  const STATUSES = {
    not_started: 'Not started',
    submitted: 'Submitted to the provider',
    approved: 'Approved',
    rejected: 'Rejected',
    suspended: 'Suspended',
  };
  const PROVIDERS = {
    '': 'None yet',
    bank_qr: 'Our own bank QR (DuitNow)',
    n2tap: 'Neurogine n2Tap (cards and wallets)',
    curlec: 'Razorpay Curlec',
    billplz: 'Billplz',
    other: 'Other',
  };
  const METHODS = {
    qr: 'QR payment',
    card: 'Contactless card',
    wallet: 'Phone wallet (Google Pay / Apple Pay)',
  };
  // Methods the app can take today. Card and wallet need the provider's SDK.
  const LIVE_METHODS = ['qr'];
  const FIELDS = ['status', 'provider', 'merchantId', 'methods', 'qrName', 'qrImage', 'qrAccount', 'settlementBank', 'settlementLast4', 'note'];
  const DEFAULTS = { status: 'not_started', provider: '', merchantId: '', methods: [], qrName: 'DuitNow QR', qrImage: '', qrAccount: '', settlementBank: '', settlementLast4: '', note: '' };
  const MAX_IMAGE = 400000; // characters of a data URL (about 300 KB)

  const str = (v, n = 120) => String(v == null ? '' : v).trim().slice(0, n);
  const imageOk = (v) => /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https:\/\/[^\s"'<>]+$/.test(v);

  /** The saved settings with every field filled in. */
  function config(raw) {
    const r = raw || {};
    return {
      ...DEFAULTS,
      status: STATUSES[r.status] ? r.status : 'not_started',
      provider: Object.prototype.hasOwnProperty.call(PROVIDERS, r.provider) ? r.provider : '',
      merchantId: str(r.merchantId, 60),
      methods: (Array.isArray(r.methods) ? r.methods : []).filter((m, i, a) => METHODS[m] && a.indexOf(m) === i),
      qrName: str(r.qrName, 40) || DEFAULTS.qrName,
      qrImage: typeof r.qrImage === 'string' && imageOk(r.qrImage) && r.qrImage.length <= MAX_IMAGE ? r.qrImage : '',
      qrAccount: str(r.qrAccount, 80),
      settlementBank: str(r.settlementBank, 60),
      settlementLast4: /^\d{4}$/.test(String(r.settlementLast4 || '')) ? String(r.settlementLast4) : '',
      note: str(r.note, 300),
    };
  }

  /** Can delivery staff take a QR payment now? */
  function qrReady(raw) {
    const c = config(raw);
    return c.status === 'approved' && c.methods.includes('qr') && !!c.qrImage;
  }

  /** The methods the app offers now (approved, and built). */
  function liveMethods(raw) {
    const c = config(raw);
    if (c.status !== 'approved') return [];
    return c.methods.filter((m) => LIVE_METHODS.includes(m) && (m !== 'qr' || !!c.qrImage));
  }

  /**
   * Check the form. Returns { ok, errors, value } with value ready to save.
   * Card, wallet or approval need a provider; approval needs its merchant id
   * (except a plain bank QR); a QR needs the picture.
   */
  function validate(input) {
    const v = config(input);
    const errors = [];
    if (input && input.settlementLast4 && !v.settlementLast4) errors.push('Settlement account: the last 4 digits only.');
    if (input && input.qrImage && !v.qrImage) errors.push('QR picture: a PNG, JPG or WebP under about 300 KB.');
    if ((v.methods.includes('card') || v.methods.includes('wallet')) && v.provider !== 'n2tap' && v.provider !== 'other') errors.push('Cards and wallets need a card provider (n2Tap).');
    if (v.status === 'approved' && !v.provider) errors.push('Choose the provider that approved it.');
    if (v.status === 'approved' && v.provider && v.provider !== 'bank_qr' && !v.merchantId) errors.push('Enter the merchant id the provider gave you.');
    if (v.methods.includes('qr') && v.status === 'approved' && !v.qrImage) errors.push('Add the QR picture from your bank.');
    if (/^\d{8,}$/.test(String((input && input.merchantId) || '').replace(/\s/g, '')) && String(input.merchantId).replace(/\s/g, '').length >= 12) {
      errors.push('That looks like a bank account or card number. Enter the provider\'s merchant id, not an account number.');
    }
    return { ok: !errors.length, errors, value: v };
  }

  /** What changed between two saved versions (names only; pictures and ids masked). */
  function changes(before, after) {
    const a = config(before), b = config(after);
    const out = [];
    for (const k of FIELDS) {
      const x = JSON.stringify(a[k]), y = JSON.stringify(b[k]);
      if (x === y) continue;
      const show = (v) => (k === 'qrImage' ? (v ? 'a picture' : 'none') : k === 'merchantId' ? mask(v) : Array.isArray(v) ? v.join(', ') || 'none' : String(v || '—'));
      out.push({ field: k, from: show(a[k]), to: show(b[k]) });
    }
    return out;
  }

  /** An id shown with only its last 4 characters. */
  function mask(v) {
    const s = String(v || '');
    return s.length <= 4 ? (s ? '••' + s.slice(-2) : '—') : '••••' + s.slice(-4);
  }

  const api = { STATUSES, PROVIDERS, METHODS, LIVE_METHODS, FIELDS, DEFAULTS, MAX_IMAGE, config, qrReady, liveMethods, validate, changes, mask };
  root.Merchant = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
