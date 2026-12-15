// Batch numbers and expiry dates: first-expiry-first-out (FEFO) picking
// and recall. Pure functions: the ERP picking page (vendor copy) and
// tests/batches.test.js use them.
//
// A batch is one received lot of a stock item: stsb_batches
// {invId, name, batchNo, expiryDate, qty, receivedAt}. Written by the
// goods-received note (or added by hand for stock that was already there).
// When an order is packed its lines get the batches taken
// (order.pickBatches) and order.batchNos lists them for the recall search.
(function (root) {
  'use strict';

  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const key = (s) => String(s || '').toLowerCase().trim();
  const WARN_DAYS = 30;

  /** The stock item of an order line: by id, then SKU, then name. */
  function matchInv(item, inventory) {
    const it = item || {};
    const list = inventory || [];
    const id = it.invId || it.productId;
    return (id && list.find((v) => v.id === id))
      || (it.sku && list.find((v) => key(v.sku) === key(it.sku)))
      || list.find((v) => key(v.name) && key(v.name) === key(it.name))
      || null;
  }

  /** FEFO order: earliest expiry first, no expiry last, then oldest received. */
  function fefoSort(layers) {
    return [...(layers || [])].sort((a, b) =>
      (a.expiryDate ? 0 : 1) - (b.expiryDate ? 0 : 1)
      || String(a.expiryDate || '').localeCompare(String(b.expiryDate || ''))
      || String(a.receivedAt || '').localeCompare(String(b.receivedAt || '')));
  }

  /**
   * The batches still on the shelf. What has left the warehouse is taken to
   * be the oldest receipts, so the on-hand qty is covered from the newest
   * receipt backwards. Stock not covered by any batch (opening stock, before
   * batches were recorded) is one "untracked" layer at the end.
   * @return {Array<{batchNo, expiryDate, receivedAt, qty, untracked?}>} FEFO order
   */
  function onShelf(batches, onHand) {
    let left = Math.max(0, num(onHand));
    const newest = [...(batches || [])].filter((b) => num(b.qty) > 0)
      .sort((a, b) => String(b.receivedAt || '').localeCompare(String(a.receivedAt || '')));
    const out = [];
    for (const b of newest) {
      if (left <= 0) break;
      const q = Math.min(num(b.qty), left);
      out.push({ batchNo: b.batchNo || '', expiryDate: b.expiryDate || '', receivedAt: b.receivedAt || '', qty: q });
      left -= q;
    }
    const sorted = fefoSort(out);
    if (left > 0) sorted.push({ batchNo: '', expiryDate: '', receivedAt: '', qty: left, untracked: true });
    return sorted;
  }

  /**
   * Take qty from the layers in FEFO order (layers are reduced in place).
   * @return {{picks: Array<{batchNo, expiryDate, qty}>, short: number}}
   */
  function take(layers, qty) {
    let need = Math.max(0, num(qty));
    const picks = [];
    for (const l of layers || []) {
      if (need <= 0) break;
      if (l.qty <= 0) continue;
      const q = Math.min(l.qty, need);
      l.qty -= q;
      need -= q;
      if (l.untracked) picks.push({ batchNo: '', expiryDate: '', qty: q, untracked: true });
      else picks.push({ batchNo: l.batchNo, expiryDate: l.expiryDate, qty: q });
    }
    return { picks, short: need };
  }

  /** Remove batches already given to an order (packed earlier) from the layers. */
  function reserve(layers, picks) {
    for (const p of picks || []) {
      let q = num(p.qty);
      for (const l of layers) {
        if (q <= 0) break;
        if (l.untracked ? !p.batchNo && !p.expiryDate : (l.batchNo === (p.batchNo || '') && l.expiryDate === (p.expiryDate || ''))) {
          const t = Math.min(l.qty, q);
          l.qty -= t; q -= t;
        }
      }
    }
  }

  /**
   * Which batches to take for every open order. Packed orders keep the
   * batches saved on them; the rest are filled in order, earliest expiry
   * first, so two orders are never told to take the same cartons. Stock
   * held for orders not on the list (already out with a driver) is taken
   * as the earliest-expiring lots too.
   * @param {Array} orders ERP orders ({_id, items, pickStatus, pickBatches}), in picking order
   * @param {Array} inventory [{id, name, sku, qty, reservations}]
   * @param {Array} batches stsb_batches docs
   * @return {Object} {orderId: [{i, invId, picks, short}]} per order line
   */
  function plan(orders, inventory, batches) {
    const shelf = {};
    const listed = new Set((orders || []).map((o) => o._id));
    const layersOf = (inv) => {
      if (!shelf[inv.id]) {
        shelf[inv.id] = onShelf((batches || []).filter((b) => b.invId === inv.id), inv.qty);
        const away = Object.entries(inv.reservations || {}).filter(([id]) => !listed.has(id)).reduce((s, [, q]) => s + num(q), 0);
        if (away > 0) take(shelf[inv.id], away);
      }
      return shelf[inv.id];
    };
    const out = {};
    const packed = (orders || []).filter((o) => o.pickStatus === 'packed' && Array.isArray(o.pickBatches));
    for (const o of packed) {
      for (const line of o.pickBatches) {
        const inv = (inventory || []).find((v) => v.id === line.invId);
        if (inv) reserve(layersOf(inv), line.picks);
      }
      out[o._id] = o.pickBatches;
    }
    for (const o of orders || []) {
      if (out[o._id]) continue;
      out[o._id] = (o.items || []).map((it, i) => {
        const inv = matchInv(it, inventory);
        if (!inv || num(it.qty) <= 0) return { i, invId: inv ? inv.id : '', picks: [], short: 0 };
        const r = take(layersOf(inv), it.qty);
        return { i, invId: inv.id, picks: r.picks, short: r.short };
      });
    }
    return out;
  }

  /** expired | soon (within WARN_DAYS) | ok | '' (no date). Dates are YYYY-MM-DD. */
  function status(expiryDate, today, warnDays) {
    if (!expiryDate) return '';
    if (expiryDate < today) return 'expired';
    const [y, m, d] = String(today).split('-').map(Number);
    const lim = new Date(y, m - 1, d + (warnDays == null ? WARN_DAYS : warnDays));
    const limit = `${lim.getFullYear()}-${String(lim.getMonth() + 1).padStart(2, '0')}-${String(lim.getDate()).padStart(2, '0')}`;
    return expiryDate <= limit ? 'soon' : 'ok';
  }

  /** The words for one pick: "Batch B123 · exp 2027-03-01". */
  function label(p) {
    if (!p) return '';
    if (p.untracked) return 'No batch recorded';
    const parts = [];
    parts.push(p.batchNo ? `Batch ${p.batchNo}` : 'No batch no.');
    if (p.expiryDate) parts.push(`exp ${p.expiryDate}`);
    return parts.join(' · ');
  }

  /**
   * The words saved on the order for the recall search: the batch number
   * (lower case), and "exp:YYYY-MM-DD" with the item id for lots that have
   * only an expiry date.
   */
  function searchKeys(pickBatches) {
    const s = new Set();
    for (const line of pickBatches || []) {
      for (const p of line.picks || []) {
        if (p.batchNo) s.add(key(p.batchNo));
        else if (p.expiryDate) s.add(`exp:${line.invId || ''}:${p.expiryDate}`);
      }
    }
    return [...s].slice(0, 100);
  }

  /** Lines of the found orders that hold the batch (for the recall list). */
  function recallRows(orders, batchNo, invId, expiryDate) {
    const k = key(batchNo);
    const rows = [];
    for (const o of orders || []) {
      for (const line of o.pickBatches || []) {
        const item = (o.items || [])[line.i] || {};
        for (const p of line.picks || []) {
          const hit = k ? key(p.batchNo) === k
            : (!p.batchNo && p.expiryDate === expiryDate && (!invId || line.invId === invId));
          if (!hit) continue;
          rows.push({ orderId: o.orderId || o._id, customer: o.customer || '', outletAddress: o.outletAddress || '',
            deliveryDate: o.deliveryDate || '', status: o.status || '', driver: o.deliveryManName || '',
            item: item.name || '', batchNo: p.batchNo || '', expiryDate: p.expiryDate || '', qty: num(p.qty) });
        }
      }
    }
    return rows.sort((a, b) => String(a.deliveryDate).localeCompare(String(b.deliveryDate)) || String(a.orderId).localeCompare(String(b.orderId)));
  }

  /** Check a batch typed by hand (or from the goods-received note). */
  function validate(b) {
    if (!b || !b.invId) return 'Choose the stock item';
    if (!(num(b.qty) > 0)) return 'Enter the quantity';
    if (!b.batchNo && !b.expiryDate) return 'Enter a batch number or an expiry date';
    if (b.expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(b.expiryDate)) return 'Expiry date must be a date';
    if (String(b.batchNo || '').length > 40) return 'Batch number is too long';
    return '';
  }

  const api = { WARN_DAYS, matchInv, fefoSort, onShelf, take, reserve, plan, status, label, searchKeys, recallRows, validate };
  root.Batches = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
