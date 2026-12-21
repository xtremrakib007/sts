// ═══════════════ DELIVERY FEEDBACK: rate a delivery, report a problem ═══════════════
// After a delivery the customer's WhatsApp has a link to their page
// (customer.html &rate=ORDER). There they rate the delivery (1–5) and can
// report a problem with a photo. The server (functions/index.js
// customerPortal, POST) checks it and saves one entry per order in
// stsb_delivery_feedback/{orderId}. A problem, or a rating of 2 or less,
// opens a case for the department that fixes it, with a deadline: it shows
// in that department's ✅ My jobs and in ERP → 🚚 Customer problems until
// someone there resolves it with a note. Scorecards show the average rating
// and the cases still open.
//
// One file for the server and the ERP (build.js copies it to
// vendor/delivery-feedback.js). Tested in tests/delivery-feedback.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const str = (v) => (v == null ? '' : String(v));

  /** What can go wrong, and the department that puts it right. */
  const PROBLEMS = {
    missing: { label: 'Item missing', icon: '📦', dept: 'warehouse' },
    damaged: { label: 'Damaged or spoiled', icon: '💔', dept: 'warehouse' },
    wrong_item: { label: 'Wrong item', icon: '🔀', dept: 'warehouse' },
    late: { label: 'Late', icon: '⏰', dept: 'distribution' },
    driver: { label: 'The driver', icon: '🚚', dept: 'distribution' },
    wrong_price: { label: 'Wrong price or bill', icon: '🧾', dept: 'finance' },
    other: { label: 'Something else', icon: '💬', dept: 'sales' },
  };
  const DEPTS = {
    warehouse: 'Warehouse',
    distribution: 'Distribution',
    finance: 'Finance',
    sales: 'Sales',
  };
  /** A delivery can be rated for this many days. */
  const RATE_DAYS = 14;
  /** A case should be resolved within this many hours. */
  const DUE_HOURS = 48;
  const MAX_TEXT = 500;
  /** The photo, as a data URL (the page shrinks it first). */
  const MAX_PHOTO = 300000;
  const RATING_WORDS = ['', 'Very bad', 'Bad', 'OK', 'Good', 'Very good'];

  const PHOTO_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

  /**
   * Check what the customer sent.
   * @return {{error: string}|{rec: {rating, problem, text, photo}}}
   */
  function validate(input) {
    const f = input || {};
    const rating = num(f.rating);
    if (!(Number.isInteger(rating) && rating >= 1 && rating <= 5)) return { error: 'Tap the stars to rate the delivery.' };
    const problem = PROBLEMS[str(f.problem)] ? str(f.problem) : '';
    if (f.problem && !problem) return { error: 'Choose what went wrong.' };
    const text = str(f.text).trim();
    if (text.length > MAX_TEXT) return { error: 'The message is too long.' };
    const photo = str(f.photo);
    if (photo && (!PHOTO_RE.test(photo) || photo.length > MAX_PHOTO)) return { error: 'The photo could not be used. Try a smaller one.' };
    if (problem === 'other' && !text) return { error: 'Tell us what went wrong.' };
    return { rec: { rating, problem, text, photo } };
  }

  /** ms since 1970 of a string, Date or Firestore Timestamp (NaN if none). */
  function msOf(v) {
    if (!v) return NaN;
    if (typeof v === 'string') return Date.parse(v);
    if (typeof v.toDate === 'function') return v.toDate().getTime();
    if (v instanceof Date) return v.getTime();
    if (typeof v._seconds === 'number' || typeof v.seconds === 'number') return (v._seconds ?? v.seconds) * 1000;
    return NaN;
  }

  /** The customer can still rate this order: delivered, within RATE_DAYS. */
  function canRate(order, nowMs) {
    if (!order || order.status !== 'Delivered' || order.appDeleted) return false;
    const at = msOf(order.deliveredAt);
    return Number.isFinite(at) && nowMs - at <= RATE_DAYS * 864e5 && at <= nowMs + 60e3;
  }

  /** Someone has to act: a problem was reported or the rating is 2 or less. */
  const needsCase = (rec) => !!rec && (!!rec.problem || (num(rec.rating) > 0 && num(rec.rating) <= 2));

  /** The department a case goes to (a low rating alone: Distribution). */
  const deptOf = (rec) => (rec && PROBLEMS[rec.problem] ? PROBLEMS[rec.problem].dept : 'distribution');

  /**
   * The entry saved in stsb_delivery_feedback/{orderId}.
   * @param {{rec, order, orderId, outlet, outletId, driverName, nowIso}} p
   */
  function entry({ rec, order, orderId, outlet, outletId, driverName, nowIso }) {
    const o = order || {};
    const open = needsCase(rec);
    const out = {
      orderId: str(orderId).slice(0, 128),
      orderNo: str(o.invoiceNo || o.id || orderId).slice(0, 60),
      outletId: str(outletId).slice(0, 128),
      outletName: str((outlet && outlet.name) || o.outletName).slice(0, 120),
      zoneId: str(o.zoneId || o._zoneId || (outlet && (outlet.zoneId || outlet._zoneId))).slice(0, 60),
      driverId: str(o.deliveredBy || o.deliveryManId).slice(0, 128),
      driverName: str(driverName || o.deliveryManName).slice(0, 80),
      deliveredAt: Number.isFinite(msOf(o.deliveredAt)) ? new Date(msOf(o.deliveredAt)).toISOString() : '',
      rating: rec.rating,
      problem: rec.problem,
      text: rec.text,
      photo: rec.photo,
      at: nowIso,
      status: open ? 'open' : 'none',
    };
    if (open) {
      out.dept = deptOf(rec);
      out.dueAt = new Date(Date.parse(nowIso) + DUE_HOURS * 36e5).toISOString();
    }
    return out;
  }

  /** An open case past its deadline. */
  const overdue = (c, nowMs) => !!c && c.status === 'open' && Number.isFinite(Date.parse(c.dueAt)) && Date.parse(c.dueAt) < nowMs;

  /** The push to the department. */
  function alertText(c) {
    const p = PROBLEMS[c.problem];
    const title = p ? `${p.icon} Customer problem: ${p.label}` : `⚠️ Low delivery rating: ${num(c.rating)}/5`;
    const words = c.text ? ` “${str(c.text).slice(0, 80)}”` : '';
    return { title, body: `${str(c.outletName) || 'A customer'} · order ${str(c.orderNo)} · ${stars(c.rating)}${words}. Resolve within ${DUE_HOURS} hours.` };
  }

  const stars = (r) => '★'.repeat(Math.max(0, Math.min(5, num(r)))) + '☆'.repeat(5 - Math.max(0, Math.min(5, num(r))));

  /** Check the note that resolves a case. */
  function resolution(note) {
    const t = str(note).trim();
    if (t.length < 3) return { error: 'Say what was done (at least a few words).' };
    return { note: t.slice(0, 300) };
  }

  /**
   * Totals for the ERP page and scorecards.
   * @return {{count, avg, low, open, overdue, problems: [{key,label,icon,n}], drivers: [{name,n,avg}]}}
   */
  function summary(list, nowMs) {
    const l = (list || []).filter((f) => num(f.rating) > 0);
    const sum = l.reduce((s, f) => s + num(f.rating), 0);
    const pc = {};
    for (const f of l) if (PROBLEMS[f.problem]) pc[f.problem] = (pc[f.problem] || 0) + 1;
    const dr = {};
    for (const f of l) {
      const k = str(f.driverName) || '—';
      (dr[k] = dr[k] || { name: k, n: 0, sum: 0 }).n += 1;
      dr[k].sum += num(f.rating);
    }
    return {
      count: l.length,
      avg: l.length ? Math.round((sum / l.length) * 10) / 10 : null,
      low: l.filter((f) => num(f.rating) <= 2).length,
      open: (list || []).filter((f) => f.status === 'open').length,
      overdue: (list || []).filter((f) => overdue(f, nowMs)).length,
      problems: Object.entries(pc).map(([key, n]) => ({ key, label: PROBLEMS[key].label, icon: PROBLEMS[key].icon, n })).sort((a, b) => b.n - a.n),
      drivers: Object.values(dr).map((d) => ({ name: d.name, n: d.n, avg: Math.round((d.sum / d.n) * 10) / 10 })).sort((a, b) => a.avg - b.avg || b.n - a.n),
    };
  }

  const api = { PROBLEMS, DEPTS, RATE_DAYS, DUE_HOURS, MAX_TEXT, MAX_PHOTO, RATING_WORDS, validate, canRate, needsCase, deptOf, entry, overdue, alertText, stars, resolution, summary, msOf };
  root.DeliveryFeedback = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
