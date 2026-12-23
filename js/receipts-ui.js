// ═══════════════ RECEIPTS (screens, Sales App) ═══════════════
// The payment receipt shown after a payment is recorded (and from 🧾 on
// Collections), the "collection received" receipt of a cash handover, and
// the signed invoice copy. Print, Share or WhatsApp. The server also sends
// the payment receipt to the customer's WhatsApp by itself (functions
// collectionReceipt). Text and rules in js/receipts.js.

function _rcEsc(s) { return typeof escH === 'function' ? escH(s) : String(s == null ? '' : s); }

let _rcCompanyCache = null;
async function _rcCompany() {
  if (_rcCompanyCache) return _rcCompanyCache;
  try {
    const d = await window.__SF.getDoc(window.__SF.doc(window.__SF.db, 'config', 'company'));
    _rcCompanyCache = d.exists() ? d.data() : {};
  } catch (e) { _rcCompanyCache = {}; }
  return _rcCompanyCache;
}

/** Print a whole HTML page through a hidden frame (works in the app too). */
function rcPrint(html) {
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(f);
  f.contentDocument.open(); f.contentDocument.write(html); f.contentDocument.close();
  setTimeout(() => {
    try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { showToast('Printing failed: ' + e.message, 'error'); }
    setTimeout(() => f.remove(), 60000);
  }, 300);
}

/** Share text with the phone's share sheet, or copy it. */
async function rcShare(title, text) {
  try {
    if (navigator.share) { await navigator.share({ title, text }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); showToast('Receipt copied — paste it anywhere', 'success'); }
  catch (e) { showToast('Could not share: ' + e.message, 'error'); }
}

/** WhatsApp a text to a number (or let the person choose the chat). */
function rcWhatsApp(phone, text) {
  const to = window.LOC && LOC.phone ? LOC.phone(phone || '') : '';
  window.open(`https://wa.me/${to}?text=${encodeURIComponent(text)}`, '_blank');
}

// The receipt on screen: a preview of the printed page and its buttons.
function _rcModal(id, title, html, buttons, foot) {
  document.getElementById(id)?.remove();
  const el = document.createElement('div');
  el.className = 'moverlay'; el.id = id;
  el.innerHTML = `<div class="modal"><div class="mhdr"><div class="mttl">${_rcEsc(title)}</div><button class="mcls" onclick="closeM('${id}')">✕</button></div>
    <div class="mbody"><iframe title="${_rcEsc(title)}" style="width:100%;height:420px;border:1px solid var(--bdr);border-radius:8px;background:#fff"></iframe>
      ${foot ? `<div style="font-size:11px;color:var(--tx3);margin-top:6px">${foot}</div>` : ''}</div>
    <div class="mfoot" style="flex-wrap:wrap">${buttons}</div></div>`;
  document.body.appendChild(el);
  el.querySelector('iframe').srcdoc = html;
  openM(id);
}

let _rcLast = null;
/**
 * The receipt of one payment.
 * @param {object} c collection (as saved)
 * @param {number|null} balance what the outlet still owes after it, if known
 */
async function showPaymentReceipt(c, balance) {
  const R = window.Receipts; if (!R || !c) return;
  const outlet = (typeof allOutlets !== 'undefined' ? allOutlets : []).find(o => o.id === c.outletId) || {};
  const company = await _rcCompany();
  const r = R.paymentReceipt(c, { company, outletName: outlet.name || (typeof outletName === 'function' ? outletName(c.outletId) : ''),
    collectorName: c.createdByName || (typeof userName === 'function' ? userName(c.createdBy) : ''), balance });
  _rcLast = { r, phone: outlet.whatsapp || outlet.phone || '', text: R.paymentText(r) };
  const auto = outlet.whatsappOptOut ? 'This customer has turned off WhatsApp messages: give them the printed or shared receipt.'
    : (outlet.whatsapp || outlet.phone) ? `The customer also gets this receipt on WhatsApp (${_rcEsc(outlet.whatsapp || outlet.phone)}) automatically, when WhatsApp messages are on.`
    : 'No phone number saved for this outlet: print or share the receipt.';
  _rcModal('mReceipt', `🧾 Receipt ${r.no}`, R.paymentHtml(r),
    `<button class="btn btn-ghost" onclick="closeM('mReceipt')">Close</button>
     <button class="btn btn-ghost" onclick="rcPrint(Receipts.paymentHtml(_rcLast.r))">🖨️ Print</button>
     <button class="btn btn-ghost" onclick="rcShare('Receipt '+_rcLast.r.no,_rcLast.text)">📤 Share</button>
     <button class="btn btn-grn" onclick="rcWhatsApp(_rcLast.phone,_rcLast.text)">💬 WhatsApp</button>`, auto);
}

/** The "collection received" receipt of a cash handover (after the cashier counted it). */
async function showHandoverReceipt(h) {
  const R = window.Receipts; if (!R || !h) return;
  if (!R.handoverDone(h)) { showToast('The cashier has not counted this handover yet', 'info'); return; }
  const company = await _rcCompany();
  const r = R.handoverReceipt(h, { company, outletName: (id) => (typeof outletName === 'function' ? outletName(id) : id) });
  _rcLast = { r, phone: (CU && (CU.whatsapp || CU.phone)) || '', text: R.handoverText(r) };
  _rcModal('mReceipt', `💵 Collection received ${r.no}`, R.handoverHtml(r),
    `<button class="btn btn-ghost" onclick="closeM('mReceipt')">Close</button>
     <button class="btn btn-ghost" onclick="rcPrint(Receipts.handoverHtml(_rcLast.r))">🖨️ Print</button>
     <button class="btn btn-ghost" onclick="rcShare('Collection received '+_rcLast.r.no,_rcLast.text)">📤 Share</button>`);
}

/** A signed invoice copy (photo of the invoice with the customer's chop and signature). */
async function showSignedCopy(orderDocId) {
  try {
    const SF = window.__SF;
    const s = await SF.getDoc(SF.doc(SF.db, 'signedInvoices', orderDocId));
    if (!s.exists()) { showToast('No signed copy for this invoice', 'info'); return; }
    const d = s.data();
    if (!d.missing) { const f = await SF.getDoc(SF.doc(SF.db, 'signedInvoices', orderDocId, 'files', 'photo')); d.photo = f.exists() ? f.data().photo : ''; }
    document.getElementById('mSigned')?.remove();
    const el = document.createElement('div');
    el.className = 'moverlay'; el.id = 'mSigned';
    el.innerHTML = `<div class="modal"><div class="mhdr"><div class="mttl">📄 Signed invoice ${_rcEsc(d.orderId)}</div><button class="mcls" onclick="closeM('mSigned')">✕</button></div>
      <div class="mbody">${d.photo && /^data:image\//.test(d.photo) ? `<img src="${d.photo}" alt="Signed invoice" style="width:100%;border-radius:8px">`
        : `<div style="padding:14px;color:var(--ylw)">⚠️ No signed copy: ${_rcEsc(d.reason || 'not given')}</div>`}
        <div style="font-size:12px;color:var(--tx3);margin-top:6px">${_rcEsc(d.byName || '')} · ${_rcEsc(String(d.at || '').replace('T', ' ').slice(0, 16))}</div></div>
      <div class="mfoot"><button class="btn btn-ghost" onclick="closeM('mSigned')">Close</button></div></div>`;
    document.body.appendChild(el);
    openM('mSigned');
  } catch (e) { showToast('Could not open the signed copy: ' + e.message, 'error'); }
}
