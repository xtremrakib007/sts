// ═══════════════ URGENT DELIVERY: rented transport, charge quoted each time ═══════════════
// Normal orders go on the distribution schedule (ERP → Delivery Planner).
// An urgent order goes by rented transport and the customer pays for it:
//   1. The customer (website checkout) or the rep (Sales App) asks for it,
//      with the reason and when it is needed.            urgentState 'requested'
//   2. The Distribution In-charge asks the transporter and enters the charge
//      in ERP → ⚡ Urgent deliveries.                       'quoted'
//      The customer gets a WhatsApp with the charge and a link to their page.
//   3. The customer agrees or says no there.               'accepted' / 'declined'
//      (No: the order goes on the normal schedule, nothing is charged.)
//   4. The DIC books the transport and records it with the rental cost.  'sent'
// The DIC can also say it is not possible ('withdrawn'): normal schedule.
// The charge counts only once the customer agreed: in the order's amount
// owed (Sales App, customer page, ERP) and as its own line on the invoice.
//
// One file for the Sales App (js/), the server (functions/urgent-delivery.js
// is an exact copy) and the ERP (vendor copy). Tested in
// tests/urgent-delivery.test.js.
(function (root) {
  'use strict';

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const r2 = (v) => Math.round(num(v) * 100) / 100;
  const str = (v) => (v == null ? '' : String(v));

  const STATES = {
    requested: { label: 'Waiting for a quote', icon: '⏳' },
    quoted: { label: 'Quote sent: waiting for the customer', icon: '💬' },
    accepted: { label: 'Customer agreed: book the transport', icon: '✅' },
    declined: { label: 'Customer said no: normal schedule', icon: '↩️' },
    withdrawn: { label: 'Not possible: normal schedule', icon: '🚫' },
    sent: { label: 'Sent by rented transport', icon: '🚚' },
  };
  /** States where the charge is owed. */
  const CHARGED = ['accepted', 'sent'];
  const CANCELLED = ['Cancelled', 'Rejected'];
  const MAX_CHARGE = 10000;
  const MAX_TEXT = 200;
  /** Fields only the ERP (the DIC) and the server write. */
  const QUOTE_FIELDS = ['urgentState', 'urgentCharge', 'urgentTransporter', 'urgentVehicle', 'urgentCost', 'urgentNote',
    'urgentQuotedAt', 'urgentQuotedBy', 'urgentQuotedByName', 'urgentRespondedAt', 'urgentDeclineReason',
    'urgentSentAt', 'urgentSentBy', 'urgentSentByName', 'urgentWithdrawnReason'];

  /** The order asked for urgent delivery (Sales App flag, or the website's method). */
  const isUrgent = (o) => !!o && (o.urgent === true || /URGENT/i.test(str(o.deliveryMethod)));

  /** Where it is ('' when not urgent). */
  const stateOf = (o) => (isUrgent(o) ? (STATES[o.urgentState] ? o.urgentState : 'requested') : '');

  /** The urgent charge the customer owes (0 until they agreed). */
  const urgentOf = (o) => (CHARGED.includes(stateOf(o)) ? Math.max(0, r2(o.urgentCharge)) : 0);

  /** The online shop's delivery fee, paid with the order (functions/shop-sync.js). */
  const shopFeeOf = (o) => (o && !CANCELLED.includes(str(o.status)) ? Math.max(0, r2(o.shopDeliveryFee)) : 0);

  /** Charges on top of the goods: the agreed urgent charge and the shop's delivery fee. */
  const chargeOf = (o) => r2(urgentOf(o) + shopFeeOf(o));

  /** An amount owed for the order's goods, plus its charges. */
  const withCharge = (amount, o) => r2(num(amount) + chargeOf(o));

  /** The rep's or customer's request. neededBy: 'YYYY-MM-DD' or 'YYYY-MM-DDTHH:MM'. */
  function validateRequest(input) {
    const f = input || {};
    const reason = str(f.reason).trim();
    if (!reason) return { error: 'Why is it urgent?' };
    if (reason.length > MAX_TEXT) return { error: 'The reason is too long.' };
    const neededBy = str(f.neededBy).trim();
    if (neededBy && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/.test(neededBy)) return { error: 'When is it needed?' };
    return { value: { urgent: true, urgentReason: reason, ...(neededBy ? { urgentNeededBy: neededBy } : {}) } };
  }

  /** The DIC's quote. cost: what the transporter charges (optional now). */
  function validateQuote(input) {
    const f = input || {};
    const charge = r2(f.charge);
    if (!(charge > 0)) return { error: 'Enter the charge for the customer.' };
    if (charge > MAX_CHARGE) return { error: `The charge is more than ${MAX_CHARGE}.` };
    const transporter = str(f.transporter).trim();
    if (!transporter) return { error: 'Which transporter?' };
    if (transporter.length > 80 || str(f.vehicle).length > 30 || str(f.note).length > MAX_TEXT) return { error: 'Too long.' };
    const cost = f.cost === '' || f.cost == null ? null : r2(f.cost);
    if (cost != null && !(cost >= 0)) return { error: 'The rental cost cannot be negative.' };
    return {
      value: { urgentState: 'quoted', urgentCharge: charge, urgentTransporter: transporter, urgentVehicle: str(f.vehicle).trim(),
        urgentCost: cost, urgentNote: str(f.note).trim() },
      below: cost != null && cost > charge,
    };
  }

  /** Booked and on its way: the transporter, vehicle and what it cost. */
  function validateSent(input) {
    const f = input || {};
    const transporter = str(f.transporter).trim();
    if (!transporter) return { error: 'Which transporter?' };
    const cost = r2(f.cost);
    if (f.cost === '' || f.cost == null || !(cost >= 0)) return { error: 'Enter the rental cost.' };
    if (transporter.length > 80 || str(f.vehicle).length > 30) return { error: 'Too long.' };
    return { value: { urgentState: 'sent', urgentTransporter: transporter, urgentVehicle: str(f.vehicle).trim(), urgentCost: cost } };
  }

  /** What the DIC can do now. */
  function actions(o) {
    const st = stateOf(o);
    if (['requested', 'declined', 'withdrawn'].includes(st)) return st === 'requested' ? ['quote', 'withdraw'] : ['quote'];
    if (st === 'quoted') return ['quote', 'withdraw'];
    if (st === 'accepted') return ['sent', 'withdraw'];
    return [];
  }

  /** The customer can answer: a quote is waiting. */
  const canRespond = (o) => stateOf(o) === 'quoted' && r2(o.urgentCharge) > 0;

  /** The customer's answer, as a patch. */
  function respond(answer, reason, nowIso) {
    if (answer !== 'accept' && answer !== 'decline') return { error: 'Choose yes or no.' };
    const why = str(reason).trim().slice(0, MAX_TEXT);
    return { patch: { urgentState: answer === 'accept' ? 'accepted' : 'declined', urgentRespondedAt: nowIso, urgentDeclineReason: answer === 'decline' ? why : '' } };
  }

  /** The push to the DIC when the customer answers. */
  function answerAlert(o) {
    const yes = stateOf(o) === 'accepted';
    return {
      title: yes ? `✅ Urgent delivery agreed: ${str(o.invoiceNo || o.orderId || o.id)}` : `↩️ Urgent delivery declined: ${str(o.invoiceNo || o.orderId || o.id)}`,
      body: `${str(o.customer || o.outletName) || 'The customer'} ${yes ? `agreed to ${r2(o.urgentCharge).toFixed(2)}. Book the transport.` : 'said no. It goes on the normal schedule.'}${!yes && o.urgentDeclineReason ? ` “${str(o.urgentDeclineReason).slice(0, 80)}”` : ''}`,
    };
  }

  /** The invoice line for the urgent charge (no product, no stock). */
  const invoiceLine = (o) => ({ productId: '', sku: '', name: 'Urgent delivery charge (rented transport)', unit: 'trip', qty: 1, pcsQty: 1, ctnQty: 0, ctnSize: 0,
    price: urgentOf(o), total: urgentOf(o), charge: true });

  /** Invoice lines for every charge on the order: urgent transport and the shop's delivery fee. */
  const invoiceLines = (o) => [
    ...(urgentOf(o) > 0 ? [invoiceLine(o)] : []),
    ...(shopFeeOf(o) > 0 ? [{ productId: '', sku: '', name: `Delivery fee${o.shopDeliveryZone ? ' (' + str(o.shopDeliveryZone).slice(0, 60) + ')' : ''}`,
      unit: 'trip', qty: 1, pcsQty: 1, ctnQty: 0, ctnSize: 0, price: shopFeeOf(o), total: shopFeeOf(o), charge: true }] : []),
  ];

  /**
   * Urgent orders over a period: how many, what customers were charged and
   * what the transport cost.
   */
  function report(orders) {
    const list = (orders || []).filter(isUrgent);
    const by = {};
    for (const k of Object.keys(STATES)) by[k] = 0;
    let charged = 0, cost = 0, costed = 0;
    for (const o of list) {
      by[stateOf(o)] += 1;
      charged += urgentOf(o);
      if (stateOf(o) === 'sent' && o.urgentCost != null) { cost += num(o.urgentCost); costed += urgentOf(o); }
    }
    return { count: list.length, by, charged: r2(charged), cost: r2(cost), margin: r2(costed - cost) };
  }

  const api = { STATES, CHARGED, MAX_CHARGE, QUOTE_FIELDS, isUrgent, stateOf, urgentOf, shopFeeOf, chargeOf, withCharge, validateRequest, validateQuote, validateSent,
    actions, canRespond, respond, answerAlert, invoiceLine, invoiceLines, report };
  root.UrgentDelivery = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
