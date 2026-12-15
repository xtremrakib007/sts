// ═══════════════ OUTLET FEEDBACK (pure rules) ═══════════════
// At a visit the rep asks the outlet how we are doing: a 1–5 rating, what
// was good or bad (delivery, product quality, price, stock, rep service,
// payment terms), what it is (praise, complaint, request for a product,
// suggestion) and the outlet's words. A complaint or a rating of 2 or less
// needs follow-up: the admins are told (functions outletFeedbackCreated)
// and it stays open in the ERP (💬 Outlet Feedback) until someone resolves it.
//
// One file for the app (js/), the server (functions/outlet-feedback.js is
// an exact copy) and the ERP (vendor copy). Tested in
// tests/outlet-feedback.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

  const KINDS = {
    general: { label: 'General', icon: '💬' },
    praise: { label: 'Praise', icon: '👍' },
    complaint: { label: 'Complaint', icon: '⚠️' },
    product_request: { label: 'Wants a product', icon: '📦' },
    suggestion: { label: 'Suggestion', icon: '💡' },
  };
  const TOPICS = {
    delivery: 'Delivery on time',
    quality: 'Product quality',
    price: 'Price',
    stock: 'Stock / availability',
    rep: 'Rep service',
    payment: 'Payment terms',
    packaging: 'Packaging',
  };
  const RATING_WORDS = ['', 'Very unhappy', 'Unhappy', 'OK', 'Happy', 'Very happy'];
  const MAX_TEXT = 500;

  /** Needs someone in the office to act: a complaint or a low rating. */
  function needsFollowUp(f) {
    if (!f) return false;
    return f.kind === 'complaint' || (num(f.rating) > 0 && num(f.rating) <= 2);
  }

  /**
   * Check before saving. good / bad: topic keys.
   * @return {{error: string}|{rec: object}}
   */
  function validate(f) {
    if (!f || !f.outletId) return { error: 'Choose the outlet' };
    const rating = num(f.rating);
    if (!(rating >= 1 && rating <= 5 && Number.isInteger(rating))) return { error: 'Tap how happy the outlet is (1–5)' };
    const kind = KINDS[f.kind] ? f.kind : 'general';
    const clean = (a) => [...new Set((a || []).filter((t) => TOPICS[t]))];
    const good = clean(f.good), bad = clean(f.bad).filter((t) => !good.includes(t));
    const text = String(f.text || '').trim();
    const product = String(f.product || '').trim();
    if (text.length > MAX_TEXT) return { error: 'The comment is too long' };
    if (product.length > 120) return { error: 'The product name is too long' };
    if (kind === 'complaint' && !text && !bad.length) return { error: 'What is the complaint about?' };
    if (kind === 'product_request' && !product) return { error: 'Which product does the outlet want?' };
    const rec = { outletId: f.outletId, rating, kind, good, bad, text, product };
    return { rec: { ...rec, followUp: needsFollowUp(rec) } };
  }

  /**
   * ERP / report numbers: average rating, count by kind, the topics most
   * often bad, open follow-ups, and per outlet (latest rating, average).
   */
  function summary(list) {
    const L = list || [];
    const avg = (a) => (a.length ? Math.round((a.reduce((s, x) => s + num(x.rating), 0) / a.length) * 10) / 10 : null);
    const kinds = {};
    const bad = {};
    const outlets = {};
    for (const f of L) {
      kinds[f.kind] = (kinds[f.kind] || 0) + 1;
      for (const t of f.bad || []) bad[t] = (bad[t] || 0) + 1;
      const o = outlets[f.outletId] || (outlets[f.outletId] = { id: f.outletId, name: f.outletName || f.outletId, n: 0, sum: 0, last: null });
      o.n++; o.sum += num(f.rating);
      if (!o.last || String(f.at) > String(o.last.at)) o.last = f;
    }
    return {
      count: L.length,
      avg: avg(L),
      kinds,
      badTopics: Object.entries(bad).map(([k, n]) => ({ key: k, label: TOPICS[k] || k, n })).sort((a, b) => b.n - a.n),
      open: L.filter((f) => f.followUp && f.status !== 'resolved').length,
      outlets: Object.values(outlets).map((o) => ({ id: o.id, name: o.name, n: o.n, avg: Math.round((o.sum / o.n) * 10) / 10, lastRating: num(o.last.rating), lastAt: o.last.at }))
        .sort((a, b) => a.avg - b.avg || b.n - a.n),
    };
  }

  /** "⭐⭐⭐⭐☆" */
  const stars = (r) => '★★★★★'.slice(0, Math.max(0, Math.min(5, num(r)))) + '☆☆☆☆☆'.slice(0, 5 - Math.max(0, Math.min(5, num(r))));
  const label = (kind) => (KINDS[kind] ? `${KINDS[kind].icon} ${KINDS[kind].label}` : String(kind || ''));

  /** The push to the admins for a follow-up. */
  function alertText(f) {
    const who = String(f.outletName || 'An outlet').slice(0, 60);
    const what = f.kind === 'complaint' ? 'complaint' : `rated ${num(f.rating)}/5`;
    const about = (f.bad || []).map((t) => TOPICS[t] || t).join(', ');
    const words = String(f.text || '').slice(0, 120);
    return { title: `💬 ${who}: ${what}`, body: [about, words, f.byName ? `— ${String(f.byName).slice(0, 40)}` : ''].filter(Boolean).join(' · ').slice(0, 220) };
  }

  const api = { KINDS, TOPICS, RATING_WORDS, MAX_TEXT, needsFollowUp, validate, summary, stars, label, alertText };
  root.OutletFeedback = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
