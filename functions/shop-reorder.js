// Reorder reminders from the online shop (stfreshmart functions/reorder.js):
// the shop queues reorderNudges for businesses late for their usual order;
// the ERP sends each one by WhatsApp (waOutbox) with the link to their last
// order in the shop's Quick order.

/** The WhatsApp text. */
function reorderMessage({ name = '', days = 0, link = '', company = '' }) {
  const hi = name ? `Hi ${String(name).slice(0, 80)},` : 'Hi,';
  const usual = days > 0 ? ` You usually order every ${Math.round(days)} days.` : '';
  return `${hi} time to restock?${usual} Your last order is ready to check and order again: ${link}${company ? `\n\n${company}` : ''}`;
}

/** The full link: the shop's address and the path the shop made (a Quick order link only). */
function reorderLink(shopUrl, path) {
  const base = String(shopUrl || '').replace(/\/+$/, '');
  const p = String(path || '');
  if (!/^https:\/\/[^\s/]+$/.test(base) || !p.startsWith('/quick-order?')) return '';
  return base + p.slice(0, 1800);
}

module.exports = { reorderMessage, reorderLink };
