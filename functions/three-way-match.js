// ═══════════════ PURCHASE ORDERS & THREE-WAY MATCH ═══════════════
// A supplier bill is checked against what was ordered (the purchase order,
// stsb_hq_orders) and what arrived (its goods-received notes) before it can
// be paid. A unit cost above the order's price, goods received beyond what
// was ordered, or a bill above the received value (past a small tolerance)
// holds the bill: it stays out of payments and the payment run until the
// Head of Accounts or a Director approves the difference.
//
// Also: purchase order totals and approval (kind 'purchase_order' of the
// Approval Rules, finance chain), what is open, late or received but not
// billed, each supplier's on-time / in-full record, and the order as text
// (WhatsApp) or a printable page.
//
// Shared by the server (functions/index.js: billMatchCheck), the ERP portal
// (/vendor/three-way-match.js) and tests/three-way-match.test.js.
(function (root) {
  'use strict';
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (n) => Math.round(num(n) * 100) / 100;
  const str = (v) => String(v == null ? '' : v).trim();
  const norm = (s) => str(s).toLowerCase().replace(/\s+/g, ' ');
  const esc = (s) => str(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** stsb_config/threeWayMatch: tolerance (percent and amount) and whether every bill needs an order. */
  const DEFAULTS = { pricePct: 2, amount: 5, requirePo: false };
  function settings(raw) {
    const s = raw || {};
    const pct = Number(s.pricePct), amt = Number(s.amount);
    return {
      pricePct: Number.isFinite(pct) && pct >= 0 && pct <= 50 ? pct : DEFAULTS.pricePct,
      amount: Number.isFinite(amt) && amt >= 0 && amt <= 100000 ? amt : DEFAULTS.amount,
      requirePo: s.requirePo === true,
    };
  }

  /** Milliseconds from an ISO text, a number or a Firestore Timestamp; 0 when unknown. */
  function ms(v) {
    if (!v) return 0;
    if (typeof v === 'number') return v;
    if (typeof v === 'string') return Date.parse(v.length === 10 ? v + 'T00:00:00' : v) || 0;
    if (typeof v.toMillis === 'function') return v.toMillis();
    if (typeof v.seconds === 'number') return v.seconds * 1000;
    return 0;
  }

  /** A purchase order's value: ordered quantity × agreed unit price. */
  const lineValue = (it) => r2(num(it && it.qty) * num(it && it.unitCost));
  const total = (items) => r2((items || []).reduce((s, it) => s + lineValue(it), 0));

  /** The order line a received line belongs to (by stock item, else by name). */
  function lineFor(po, l) {
    const items = (po && po.items) || [];
    return items.find((it) => l.invId && it.invId === l.invId) || items.find((it) => norm(it.product) && norm(it.product) === norm(l.name)) || null;
  }

  /**
   * Check a bill against its order and the goods received on it.
   * bill: { total, extras (tax and delivery on the invoice), lines: the
   * received lines it bills ({ invId, name, qty, unitCost, amount }) }.
   * Returns { status: 'matched' | 'mismatch' | 'no_po', hold, expected,
   * received, billed, diff, diffPct, issues }.
   *  - expected: received quantity × the order's price (the received cost
   *    where the order has no price);
   *  - billed: the bill total less tax and delivery.
   */
  function check(po, bill, cfg) {
    const c = settings(cfg);
    const b = bill || {};
    const billed = r2(num(b.total) - num(b.extras));
    if (!po) {
      return { status: 'no_po', hold: c.requirePo, expected: 0, received: 0, billed, diff: 0, diffPct: null,
        issues: c.requirePo ? [{ type: 'no_po', text: 'No purchase order: every bill needs one' }] : [] };
    }
    const issues = [];
    let expected = 0, received = 0;
    for (const l of b.lines || []) {
      const it = lineFor(po, l);
      const poPrice = num(it && it.unitCost), cost = num(l.unitCost), qty = num(l.qty);
      received += num(l.amount) || qty * cost;
      expected += qty * (poPrice > 0 ? poPrice : cost);
      if (!it) issues.push({ type: 'not_ordered', name: str(l.name), qty, text: `${str(l.name) || 'An item'} was not on the order` });
      else if (poPrice > 0 && cost > poPrice * (1 + c.pricePct / 100) + 0.005) {
        issues.push({ type: 'price', name: str(l.name), poPrice: r2(poPrice), price: r2(cost), pct: Math.round(((cost - poPrice) / poPrice) * 1000) / 10,
          text: `${str(l.name)}: ${r2(cost).toFixed(2)} received against ${r2(poPrice).toFixed(2)} ordered` });
      }
    }
    for (const it of po.items || []) {
      const got = num(it.receivedQty), want = num(it.qty);
      if (want > 0 && got > want * (1 + c.pricePct / 100) + 1e-9) {
        issues.push({ type: 'over_received', name: str(it.product), ordered: want, received: got, text: `${str(it.product)}: ${got} received, ${want} ordered` });
      }
    }
    expected = r2(expected); received = r2(received);
    const diff = r2(billed - expected);
    const allowed = Math.max(c.amount, (expected * c.pricePct) / 100);
    if (diff > allowed + 0.005) issues.push({ type: 'total', diff, text: `Billed ${billed.toFixed(2)}, ${diff.toFixed(2)} above the ${expected.toFixed(2)} received at the order's prices` });
    const status = issues.length ? 'mismatch' : 'matched';
    return { status, hold: status === 'mismatch', expected, received, billed, diff, diffPct: expected > 0 ? Math.round((diff / expected) * 1000) / 10 : null, issues };
  }

  /** The fields the server keeps on the bill; a release stays while the figures are the same. */
  function matchDoc(result, prev, nowIso) {
    const p = prev || {};
    const same = p.released && p.billed === result.billed && p.expected === result.expected;
    const m = { status: result.status, expected: result.expected, received: result.received, billed: result.billed, diff: result.diff,
      diffPct: result.diffPct, issues: result.issues.map((i) => i.text).slice(0, 10), checkedAt: nowIso };
    if (same) m.released = p.released;
    return { match: m, matchHold: result.hold && !same };
  }

  /** Does the stored check differ from a new one (so the server writes only on a change)? */
  function changed(prev, next) {
    const p = prev || {};
    return !p.status || p.status !== next.match.status || p.expected !== next.match.expected || p.billed !== next.match.billed
      || JSON.stringify(p.issues || []) !== JSON.stringify(next.match.issues) || !!p.released !== !!next.match.released;
  }

  /** Who may approve the difference and release a held bill (not whoever entered it). */
  const RELEASERS = ['head_of_accounts', 'director', 'super_admin'];
  const mayRelease = (role, bill, uid) => RELEASERS.includes(role) && !!bill && bill.createdBy !== uid;

  const OPEN = ['ordered', 'partially_received'];
  const day = (v) => {
    const t = ms(v); if (!t) return '';
    const d = new Date(t); const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  /**
   * One row per order: ordered, received and billed value, what is still
   * to come, received but not billed, late. pos: [{ id, ...order }].
   */
  function orderRows(pos, today) {
    return (pos || []).filter(Boolean).map((o) => {
      const items = o.items || [];
      const ordered = total(items);
      const priced = items.some((it) => num(it.unitCost) > 0);
      const grns = Array.isArray(o.grns) ? o.grns : [];
      const recv = (g) => (g.lines || []).reduce((s, l) => s + (num(l.amount) || num(l.qty) * num(l.unitCost)), 0);
      const received = r2(grns.reduce((s, g) => s + recv(g), 0));
      const notBilled = r2(grns.filter((g) => !g.billId).reduce((s, g) => s + recv(g), 0));
      const toCome = r2(items.reduce((s, it) => s + Math.max(0, num(it.qty) - num(it.receivedQty)) * num(it.unitCost), 0));
      const status = o.status || 'ordered';
      const open = OPEN.includes(status);
      const late = open && /^\d{4}-\d{2}-\d{2}$/.test(str(o.expectedDelivery)) && o.expectedDelivery < today;
      return { id: o.id, ref: str(o.ref) || str(o.id).slice(-8), supplier: str(o.supplier), status, ordered, priced, received, notBilled, toCome,
        open, late, expected: str(o.expectedDelivery), daysLate: late ? Math.round((ms(today) - ms(o.expectedDelivery)) / 864e5) : 0 };
    });
  }

  /** Totals for the page and the Director Dashboard card. heldBills: bills with matchHold. */
  function summary(rows, heldBills) {
    const list = rows || [];
    const held = (heldBills || []).filter(Boolean);
    return {
      open: list.filter((r) => r.open).length,
      openValue: r2(list.filter((r) => r.open).reduce((s, r) => s + r.toCome, 0)),
      late: list.filter((r) => r.late).length,
      waiting: list.filter((r) => r.status === 'pending_approval').length,
      waitingValue: r2(list.filter((r) => r.status === 'pending_approval').reduce((s, r) => s + r.ordered, 0)),
      notBilled: r2(list.reduce((s, r) => s + r.notBilled, 0)),
      notBilledCount: list.filter((r) => r.notBilled > 0.005).length,
      held: held.length,
      heldValue: r2(held.reduce((s, b) => s + num(b.balance !== undefined ? b.balance : b.total), 0)),
    };
  }

  /**
   * Each supplier's record over orders with goods received: on time (first
   * delivery on or before the expected date), in full (everything in the
   * first delivery) and the average days from order to first delivery.
   */
  function supplierScores(pos) {
    const by = new Map();
    for (const o of pos || []) {
      const grns = (Array.isArray(o.grns) ? o.grns : []).filter((g) => g && g.at).sort((a, b) => ms(a.at) - ms(b.at));
      if (!grns.length) continue;
      const name = str(o.supplier) || '—';
      if (!by.has(name)) by.set(name, { supplier: name, orders: 0, onTime: 0, inFull: 0, timed: 0, leadDays: [] });
      const s = by.get(name);
      s.orders++;
      const first = grns[0];
      if (/^\d{4}-\d{2}-\d{2}$/.test(str(o.expectedDelivery))) { s.timed++; if (day(first.at) <= o.expectedDelivery) s.onTime++; }
      const firstQty = {};
      for (const l of first.lines || []) { const k = l.invId || norm(l.name); firstQty[k] = (firstQty[k] || 0) + num(l.qty); }
      if ((o.items || []).every((it) => num(it.qty) <= 0 || (firstQty[it.invId || norm(it.product)] || 0) >= num(it.qty) - 1e-9)) s.inFull++;
      const placed = ms(o.approvedAt) || ms(o.createdAt);
      if (placed) s.leadDays.push(Math.max(0, (ms(first.at) - placed) / 864e5));
    }
    return [...by.values()].map((s) => ({
      supplier: s.supplier, orders: s.orders,
      onTimePct: s.timed ? Math.round((s.onTime / s.timed) * 100) : null,
      inFullPct: Math.round((s.inFull / s.orders) * 100),
      leadDays: s.leadDays.length ? Math.round((s.leadDays.reduce((a, b) => a + b, 0) / s.leadDays.length) * 10) / 10 : null,
    })).sort((a, b) => num(a.onTimePct === null ? 101 : a.onTimePct) - num(b.onTimePct === null ? 101 : b.onTimePct) || b.orders - a.orders);
  }

  /** The order as a WhatsApp / email text. */
  function orderText(po, company, money) {
    const f = money || ((n) => num(n).toFixed(2));
    const o = po || {};
    const lines = (o.items || []).map((it, i) => `${i + 1}. ${str(it.product)} — ${num(it.qty)} ${str(it.unit) || 'pcs'}${num(it.unitCost) ? ` @ ${f(it.unitCost)} = ${f(lineValue(it))}` : ''}`);
    return [`Purchase order ${str(o.ref)}${company ? ` from ${str(company)}` : ''}`, o.expectedDelivery ? `Deliver by ${o.expectedDelivery}` : '', '', ...lines,
      '', total(o.items) ? `Total ${f(total(o.items))}` : '', o.notes ? `Notes: ${str(o.notes)}` : '', 'Please quote this order number on the delivery note and invoice.']
      .join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  /** A printable page for the order (print or save as PDF). */
  function orderHtml(po, company, money) {
    const f = money || ((n) => num(n).toFixed(2));
    const o = po || {}, c = company || {};
    const rows = (o.items || []).map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it.product)}${it.sku ? `<div class="s">${esc(it.sku)}</div>` : ''}</td><td class="r">${num(it.qty)} ${esc(it.unit || 'pcs')}</td><td class="r">${num(it.unitCost) ? f(it.unitCost) : ''}</td><td class="r">${num(it.unitCost) ? f(lineValue(it)) : ''}</td></tr>`).join('');
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Purchase order ${esc(o.ref)}</title><style>
body{font-family:Arial,sans-serif;color:#111;margin:32px;font-size:13px}h1{font-size:20px;margin:0 0 4px}table{width:100%;border-collapse:collapse;margin-top:16px}
th,td{border-bottom:1px solid #ccc;padding:6px;text-align:left}th{background:#f3f3f3}.r{text-align:right}.s{font-size:11px;color:#666}.top{display:flex;justify-content:space-between;gap:20px}
.tot{font-weight:bold;font-size:14px}@media print{body{margin:12mm}}</style></head><body>
<div class="top"><div><h1>${esc(c.name || 'Purchase order')}</h1><div class="s">${esc(c.address || '')}${c.phone ? ' · ' + esc(c.phone) : ''}</div></div>
<div style="text-align:right"><h1>PURCHASE ORDER</h1><div><b>${esc(o.ref)}</b></div><div class="s">${esc(day(o.approvedAt) || day(o.createdAt))}</div></div></div>
<p><b>To:</b> ${esc(o.supplier)}${o.expectedDelivery ? `<br><b>Deliver by:</b> ${esc(o.expectedDelivery)}` : ''}</p>
<table><thead><tr><th>#</th><th>Item</th><th class="r">Qty</th><th class="r">Unit price</th><th class="r">Amount</th></tr></thead><tbody>${rows}</tbody>
${total(o.items) ? `<tfoot><tr><td colspan="4" class="r tot">Total</td><td class="r tot">${f(total(o.items))}</td></tr></tfoot>` : ''}</table>
${o.notes ? `<p><b>Notes:</b> ${esc(o.notes)}</p>` : ''}<p class="s">Please quote this order number on the delivery note and invoice. Bills that do not match this order are held until checked.</p>
${o.approval && o.approval.decidedByName ? `<p class="s">Approved by ${esc(o.approval.decidedByName)}</p>` : o.approvedByName ? `<p class="s">Approved by ${esc(o.approvedByName)}</p>` : ''}
</body></html>`;
  }

  const api = { DEFAULTS, settings, ms, lineValue, total, lineFor, check, matchDoc, changed, RELEASERS, mayRelease, OPEN, orderRows, summary, supplierScores, orderText, orderHtml };
  root.ThreeWayMatch = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
